import { createAdminClient } from "@/lib/supabase/admin";
import { cachedTrackingStatus } from "@/lib/tracking-cache";
import { formatCurrency } from "@/lib/utils";
import { fetchAll } from "@/lib/fetch-all";
import Link from "next/link";
import { after } from "next/server";
import { ReturnLabelButton } from "./return-label-button";
import { InternationalLabelButton } from "./international-label-button";
import { KitStatusUpdater } from "./status-updater";
import { KitCustomerEditor } from "./kit-customer-editor";
import { KitTrackingEditor } from "./kit-tracking-editor";
import { RefundButton } from "../orders/[id]/refund-button";
import { RevenueChart } from "../revenue-chart";
import { getRevenueSeries } from "@/lib/dashboard-metrics";
import { syncRefundsQuietly } from "@/lib/refund-ledger";
import { SyncKitOrdersButton } from "./sync-kit-orders-button";
import { SyncShopDeliveredButton } from "./sync-shop-delivered-button";
import { requireAdmin } from "@/lib/admin-auth";
import { trackingCarrier } from "@/lib/tracking-carrier";
import { isKitToShip, kitShipBreakdown, type KitProduct } from "@/lib/kit-ship-breakdown";
import { KitsToShip } from "./kits-to-ship";

export const dynamic = "force-dynamic";

// The columns this page shows or passes on (everything but subtotal_cents,
// affiliate_code and shipped_at). Add one here before reading it below.
// OrderCard also reads international_labels, which the international label
// route writes but shop_orders doesn't have yet (Nov 18, 2026): naming it here
// would fail the whole list. Add it here in the same change that adds the
// column, or its labels won't show on this page.
const KIT_ORDER_COLUMNS = "id, order_number, created_at, status, customer_name, customer_email, customer_phone, shipping_address, items, shipping_cents, total_cents, refunded_cents, stripe_session_id, tracking_number, carrier, labels, return_label_url";

const STATUS_COLORS: Record<string, string> = {
  paid:       "bg-blue-100 text-blue-700",
  processing: "bg-yellow-100 text-yellow-700",
  shipped:    "bg-purple-100 text-purple-700",
  delivered:  "bg-emerald-100 text-emerald-700",
};

type ShopOrderItem = {
  product_id: string;
  product_name: string;
  quantity: number;
  price_cents: number;
  size?: string | null;
};

type ShippingAddress = {
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

function OrderCard({ order }: { order: Record<string, any> }) {
  const address = order.shipping_address as ShippingAddress | null;
  const items = (order.items ?? []) as ShopOrderItem[];
  const isSubscription = items.some((i) => i.product_id === "subscription");
  const isInternational = address?.country && address.country !== "US";
  const refundedCents: number = order.refunded_cents ?? 0;
  // Manual kit orders (manual_sub_…) have no Stripe payment to refund
  const hasStripePayment = /^(cs_|in_)/.test(order.stripe_session_id ?? "") && (order.total_cents ?? 0) > 0;

  return (
    <div className="bg-white rounded-xl border border-border p-6">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-5">
        <div>
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            {order.order_number && (
              <span className="font-heading font-black text-base text-muted-foreground">K{order.order_number}</span>
            )}
            <p className="font-heading font-black text-lg text-foreground">{order.customer_name}</p>
            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${STATUS_COLORS[order.status] ?? "bg-gray-100 text-gray-600"}`}>
              {order.status}
            </span>
            {isSubscription && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-purple-100 text-purple-700">Subscription</span>
            )}
            {isInternational && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">🌍 {address?.country}</span>
            )}
            {refundedCents > 0 && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                {refundedCents >= (order.total_cents ?? 0) ? "Refunded" : `Partly refunded (${formatCurrency(refundedCents)})`}
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{order.customer_email}</p>
          {order.customer_phone && <p className="text-sm text-muted-foreground">{order.customer_phone}</p>}
        </div>
        <div className="text-left sm:text-right shrink-0">
          <p className="font-heading font-black text-xl text-primary">{formatCurrency(order.total_cents)}</p>
          <p className="text-xs text-muted-foreground">{new Date(order.created_at).toLocaleString("en-US", { timeZone: "America/New_York" })}</p>
        </div>
      </div>

      <KitStatusUpdater orderId={order.id} currentStatus={order.status} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 border-t border-border pt-5">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-2">Items Ordered</p>
          <div className="flex flex-col gap-1">
            {items.map((item, i) => (
              <div key={i} className="flex justify-between text-sm">
                <span className="text-foreground">{item.product_name} <span className="text-muted-foreground">x{item.quantity}</span></span>
                <span className="font-medium text-foreground">{formatCurrency(item.price_cents * item.quantity)}</span>
              </div>
            ))}
            <div className="flex justify-between text-sm text-muted-foreground pt-1 border-t border-border mt-1">
              <span>Shipping</span>
              <span>{formatCurrency(order.shipping_cents ?? 599)}</span>
            </div>
          </div>
        </div>

        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-2">Ship To</p>
          <KitCustomerEditor
            orderId={order.id}
            name={order.customer_name ?? ""}
            email={order.customer_email ?? ""}
            phone={order.customer_phone ?? ""}
            address={address}
          />
          {address && !isInternational && (
            <ReturnLabelButton
              orderId={order.id}
              existingLabels={
                Array.isArray(order.labels) && order.labels.length > 0
                  ? order.labels
                  : order.return_label_url
                    ? [{ labelUrl: order.return_label_url, trackingNumber: order.tracking_number ?? null, createdAt: "" }]
                    : []
              }
            />
          )}
          {address && isInternational && (
            <InternationalLabelButton
              orderId={order.id}
              existingLabels={
                Array.isArray(order.international_labels) && order.international_labels.length > 0
                  ? order.international_labels
                  : order.return_label_url
                    ? [{ label_url: order.return_label_url, customs_url: null, tracking_number: order.tracking_number ?? null, tracking_url: null, created_at: "" }]
                    : []
              }
              orderValueCents={order.total_cents ?? 0}
            />
          )}
          <KitTrackingEditor
            orderId={order.id}
            initialTracking={order.tracking_number ?? null}
            initialCarrier={order.carrier ?? null}
          />
        </div>
      </div>

      {hasStripePayment && (
        <div className="border-t border-border pt-4 mt-5">
          <RefundButton
            orderId={order.id}
            totalCents={order.total_cents ?? 0}
            alreadyRefundedCents={refundedCents}
            customerEmail={order.customer_email ?? ""}
            refundUrl={`/api/admin/shop-orders/${order.id}/refund`}
            defaultMessage="We noticed there's no address on file for your order, so we've gone ahead and issued a full refund. If you'd like to reorder, simply place a new order at thecarddoc1.com and add your shipping address — we'll get it shipped out as soon as possible!"
          />
        </div>
      )}
    </div>
  );
}

export default async function ShopOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireAdmin();
  const { tab } = await searchParams;
  const activeTab = tab === "not-scanned" ? "not-scanned" : tab === "to-ship" ? "to-ship" : "all";

  const admin = createAdminClient();
  // No sync from Stripe here: the Stripe webhook creates kit orders (and buys the
  // label, takes stock and gift-card balance, sends the emails); a row made here
  // first would make it skip all of that. "Sync All Orders" fills in older gaps.
  // Refunds made in the Stripe Dashboard are synced after the page is sent (and
  // every 10 minutes by netlify/functions/cron-refund-sync.mjs).
  if (activeTab === "all") after(() => syncRefundsQuietly(admin));

  // The revenue chart and every kit order, at once (the orders in pages: the API
  // returns at most 1,000 rows per request)
  const [revenueSeries, { orders, loadError }, productsQuery] = await Promise.all([
    activeTab === "all"
      ? getRevenueSeries(admin).catch((e) => {
          console.error("[kit orders] revenue_series:", e);
          return null;
        })
      : null,
    fetchAll((from, to) =>
      admin
        .from("shop_orders")
        .select(KIT_ORDER_COLUMNS)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to))
      .then((rows) => ({ orders: rows, loadError: null }))
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        console.error("[kit orders] list:", message);
        return { orders: null, loadError: message };
      }),
    // The To Ship tab names each product as the shop does now (orders keep the name at checkout)
    activeTab === "to-ship" ? admin.from("products").select("id, name, category, display_order") : null,
  ]);
  if (productsQuery?.error) console.error("[kit orders] products:", productsQuery.error.message);
  // To Ship: what the Ship Queue's kit orders add up to, by kit and item
  const toShip =
    activeTab === "to-ship" && orders
      ? kitShipBreakdown(orders.filter(isKitToShip), (productsQuery?.data ?? []) as KitProduct[])
      : null;

  // For "not-scanned" tab: check Shippo tracking on recently-shipped orders
  type NotScannedRow = { order: Record<string, any>; daysSince: number; labelCreatedAt: string | null };
  let notScanned: NotScannedRow[] = [];

  if (activeTab === "not-scanned") {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);

    // Orders with a label, shipped or still being packed (label bought at
    // checkout), within last 30 days
    const candidates = (orders ?? []).filter((o) => {
      const tracking = o.tracking_number ?? (Array.isArray(o.labels) && o.labels.length > 0 ? o.labels[0]?.trackingNumber : null);
      return tracking && (o.status === "shipped" || o.status === "processing") && new Date(o.created_at) > cutoff;
    });

    // Check Shippo tracking in parallel (cap at 20 to keep load fast)
    const toCheck = candidates.slice(0, 20);
    const results = await Promise.allSettled(
      toCheck.map(async (order) => {
        const tracking = order.tracking_number ??
          (Array.isArray(order.labels) ? order.labels[0]?.trackingNumber : null);
        // The carrier saved with this number's label, else the one saved with the
        // order (tracking entered by hand), else told from the number
        const label = Array.isArray(order.labels)
          ? order.labels.find((l: { trackingNumber?: string | null }) => l?.trackingNumber && l.trackingNumber === tracking)
          : null;
        const carrier = trackingCarrier(tracking ?? "", label?.carrier ?? order.carrier ?? null).token;
        // Cached up to 10 minutes (lib/tracking-cache.ts). If the tracking call
        // fails (null), assume not yet scanned
        const track = await cachedTrackingStatus(tracking, carrier);
        const status = track?.trackingStatus?.status ?? "UNKNOWN";
        return { order, status };
      })
    );

    notScanned = results
      .filter((r) => r.status === "fulfilled" &&
        ["PRE_TRANSIT", "UNKNOWN"].includes((r as PromiseFulfilledResult<any>).value.status))
      .map((r) => {
        const { order } = (r as PromiseFulfilledResult<any>).value;
        const labels = Array.isArray(order.labels) ? order.labels : [];
        const labelCreatedAt = labels[0]?.createdAt || null;
        const daysSince = labelCreatedAt
          ? Math.floor((Date.now() - new Date(labelCreatedAt).getTime()) / 86400000)
          : Math.floor((Date.now() - new Date(order.created_at).getTime()) / 86400000);
        return { order, daysSince, labelCreatedAt };
      })
      .sort((a, b) => b.daysSince - a.daysSince); // oldest first — most urgent
  }

  const tabs = [
    { id: "all", label: "All Orders", href: "/admin/shop-orders" },
    { id: "to-ship", label: "To Ship", href: "/admin/shop-orders?tab=to-ship" },
    { id: "not-scanned", label: "Not Picked Up", href: "/admin/shop-orders?tab=not-scanned" },
  ];

  return (
    <div className="min-h-screen bg-secondary/30">
      <div className="max-w-5xl mx-auto px-6 py-10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="font-heading font-black text-3xl text-foreground">Kit Orders</h1>
            <p className="text-muted-foreground text-sm mt-1">{orders?.length ?? 0} total</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <SyncShopDeliveredButton />
            <SyncKitOrdersButton />
            <Link href="/admin/shop-orders/new" prefetch={false} className="text-sm font-bold px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors whitespace-nowrap">
              + New Order
            </Link>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 mb-6 bg-secondary/60 rounded-xl p-1 w-fit">
          {tabs.map((t) => (
            <Link
              key={t.id}
              href={t.href}
              prefetch={false}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition-colors ${
                activeTab === t.id
                  ? "bg-white text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </div>

        {loadError && (
          <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            Kit orders could not be loaded: {loadError}. Reload the page to try again.
          </div>
        )}

        {activeTab === "all" && (
          <>
            <div className="mb-8">
              {revenueSeries && <RevenueChart series={revenueSeries} label="Kit Sales" kitsOnly />}
            </div>
            {orders && orders.length === 0 && (
              <div className="bg-white rounded-xl border border-border p-12 text-center text-muted-foreground">
                No kit orders found.
              </div>
            )}
            <div className="flex flex-col gap-4">
              {orders?.map((order) => <OrderCard key={order.id} order={order as any} />)}
            </div>
          </>
        )}

        {toShip && <KitsToShip breakdown={toShip} />}

        {activeTab === "not-scanned" && (
          <div className="flex flex-col gap-4">
            {notScanned.length === 0 ? (
              <div className="bg-white rounded-xl border border-border p-12 text-center">
                <p className="text-2xl mb-2">✅</p>
                <p className="font-bold text-foreground">All labels have been scanned by the carrier</p>
                <p className="text-sm text-muted-foreground mt-1">No recently shipped orders are stuck in pre-transit.</p>
              </div>
            ) : (
              <>
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-center gap-3">
                  <span className="text-xl">⚠️</span>
                  <p className="text-sm text-amber-900 font-medium">
                    {notScanned.length} label{notScanned.length !== 1 ? "s" : ""} created but not yet scanned by the carrier. Reprint and hand to carrier if needed.
                  </p>
                </div>
                {notScanned.map(({ order, daysSince, labelCreatedAt }) => {
                  const address = order.shipping_address as ShippingAddress | null;
                  const labels = Array.isArray(order.labels) ? order.labels : [];
                  const tracking = order.tracking_number ?? labels[0]?.trackingNumber ?? null;
                  const labelUrl = labels[0]?.labelUrl ?? order.return_label_url ?? null;

                  return (
                    <div key={order.id} className={`bg-white rounded-xl border p-5 ${daysSince >= 3 ? "border-amber-300" : "border-border"}`}>
                      <div className="flex items-start justify-between gap-4 mb-4">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap mb-1">
                            {order.order_number && (
                              <span className="font-heading font-black text-sm text-muted-foreground">K{order.order_number}</span>
                            )}
                            <p className="font-heading font-black text-base text-foreground">{order.customer_name}</p>
                            {daysSince >= 3 && (
                              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                {daysSince}d since label created
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-muted-foreground">{order.customer_email}</p>
                        </div>
                        <Link
                          href={`/admin/shop-orders`}
                          prefetch={false}
                          className="text-xs text-primary hover:underline shrink-0"
                        >
                          View order →
                        </Link>
                      </div>

                      {/* Items ordered */}
                      {(() => {
                        const items = (order.items ?? []) as ShopOrderItem[];
                        return items.length > 0 ? (
                          <div className="mb-4">
                            <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1.5">Items to Pack</p>
                            <div className="flex flex-col gap-0.5">
                              {items.map((item, i) => (
                                <div key={i} className="flex items-center gap-2 text-sm">
                                  <span className="font-bold text-foreground w-5 text-center">{item.quantity}×</span>
                                  <span className="text-foreground">{item.product_name}</span>
                                  {item.size && <span className="text-xs text-muted-foreground">({item.size})</span>}
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null;
                      })()}

                      {/* Tracking + address */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm mb-4">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1">Tracking #</p>
                          {tracking ? (
                            <p className="font-mono font-semibold text-foreground">{tracking}</p>
                          ) : (
                            <p className="text-muted-foreground italic">No tracking number</p>
                          )}
                          {labelCreatedAt && (
                            <p className="text-xs text-muted-foreground mt-0.5">
                              Label created {new Date(labelCreatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                            </p>
                          )}
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1">Ship To</p>
                          {address ? (
                            <p className="text-foreground">
                              {address.street1}{address.street2 ? `, ${address.street2}` : ""}<br />
                              {address.city}, {address.state} {address.zip}
                            </p>
                          ) : (
                            <p className="text-muted-foreground italic">No address on file</p>
                          )}
                        </div>
                      </div>

                      {/* Reprint button */}
                      {labelUrl && (
                        <ReturnLabelButton
                          orderId={order.id}
                          existingLabels={labels.length > 0 ? labels : [{ labelUrl, trackingNumber: tracking, createdAt: "" }]}
                          labelName="Shipping"
                        />
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
