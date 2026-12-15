import { formatCurrency } from "@/lib/utils";
import { ReturnLabelButton } from "./return-label-button";
import { InternationalLabelButton } from "./international-label-button";
import { KitStatusUpdater } from "./status-updater";
import { KitCustomerEditor } from "./kit-customer-editor";
import { KitTrackingEditor } from "./kit-tracking-editor";
import { RefundButton } from "../orders/[id]/refund-button";

/**
 * One kit order with everything staff can do to it (status, ship-to, label,
 * tracking, refund). Moved unchanged out of the Kit Orders page so the Kits
 * That Have to Go Out page shows the same card.
 */

// The columns the Kit Orders page (and Kits That Have to Go Out) shows or passes on (everything but subtotal_cents,
// affiliate_code and shipped_at). Add one here before reading it below.
// OrderCard also reads international_labels, which the international label
// route writes but shop_orders doesn't have yet (Nov 18, 2026): naming it here
// would fail the whole list. Add it here in the same change that adds the
// column, or its labels won't show on these pages.
export const KIT_ORDER_COLUMNS = "id, order_number, created_at, status, customer_name, customer_email, customer_phone, shipping_address, items, shipping_cents, total_cents, refunded_cents, stripe_session_id, tracking_number, carrier, labels, return_label_url";

const STATUS_COLORS: Record<string, string> = {
  paid:       "bg-blue-100 text-blue-700",
  processing: "bg-yellow-100 text-yellow-700",
  shipped:    "bg-purple-100 text-purple-700",
  delivered:  "bg-emerald-100 text-emerald-700",
};

export type ShopOrderItem = {
  product_id: string;
  product_name: string;
  quantity: number;
  price_cents: number;
  size?: string | null;
};

export type ShippingAddress = {
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

export function OrderCard({ order }: { order: Record<string, any> }) {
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
