import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/lib/fetch-all";
import { requireAdmin } from "@/lib/admin-auth";
import { KITS_TO_SHIP_FILTER, kitShipBreakdown, type KitProduct, type KitShipOrder } from "@/lib/kit-ship-breakdown";
import { KitsToShip, kitOrderAnchor } from "../shop-orders/kits-to-ship";
import { KIT_ORDER_COLUMNS, OrderCard, type ShippingAddress, type ShopOrderItem } from "../shop-orders/order-card";
import { OpenOnHash } from "./open-on-hash";

export const dynamic = "force-dynamic";

/**
 * Kits That Have to Go Out (owner, Dec 15 2026: "another page in the left
 * side ... all of the kits that have not been shipped yet ... a breakdown of
 * the amount of each kits that have to go out and then also make the ability
 * to see each individual order"). The same orders as the Kit Orders page's To
 * Ship tab and the Ship Queue's Kits tab (KITS_TO_SHIP_FILTER): the breakdown
 * on top, then every order, oldest first, each opening to its full Kit Orders
 * card (status, ship-to, label, tracking, refund).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type KitRow = KitShipOrder & Record<string, any>;

const DAY_MS = 86_400_000;

function orderLabel(order: KitRow): string {
  return order.order_number != null && order.order_number !== "" ? `K${order.order_number}` : `#${String(order.id).slice(0, 8)}`;
}

/** Where the order stands on its way out. */
function stage(order: KitRow): { text: string; tone: string } {
  const hasLabel = !!order.return_label_url || !!order.tracking_number || (Array.isArray(order.labels) && order.labels.length > 0);
  if (!hasLabel) return { text: "Needs a label", tone: "bg-red-100 text-red-700" };
  return { text: "Label bought", tone: "bg-yellow-100 text-yellow-800" };
}

function itemsText(items: ShopOrderItem[]): string {
  return items.map((i) => `${i.quantity ?? 1}× ${i.product_name}${i.size && !i.product_name?.endsWith(i.size) ? ` (${i.size})` : ""}`).join(", ");
}

function shipToText(address: ShippingAddress | null): string {
  if (!address) return "No address on file";
  const place = [address.city, address.state].filter(Boolean).join(", ");
  return address.country && address.country !== "US" ? `${place} · ${address.country}` : place;
}

/** "Ordered Dec 9, 6 days ago" */
function orderedText(createdAt: string | null | undefined, now: number): string {
  if (!createdAt) return "Order date unknown";
  const at = new Date(createdAt);
  const days = Math.max(0, Math.floor((now - at.getTime()) / DAY_MS));
  const ago = days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
  return `Ordered ${at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })}, ${ago}`;
}

/** The kits waiting to ship (oldest first), what they add up to, and the time they were read at. */
async function loadKitsToGoOut() {
  const admin = createAdminClient();
  const [{ orders, loadError }, productsQuery] = await Promise.all([
    fetchAll((from, to) =>
      admin
        .from("shop_orders")
        .select(KIT_ORDER_COLUMNS)
        .or(KITS_TO_SHIP_FILTER)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to))
      .then((rows) => ({ orders: rows as KitRow[], loadError: null }))
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        console.error("[kits to go out] list:", message);
        return { orders: null, loadError: message };
      }),
    admin.from("products").select("id, name, category, display_order"),
  ]);
  if (productsQuery.error) console.error("[kits to go out] products:", productsQuery.error.message);
  const breakdown = orders ? kitShipBreakdown(orders, (productsQuery.data ?? []) as KitProduct[]) : null;
  return { orders, loadError, breakdown, now: Date.now() };
}

export default async function KitsToGoOutPage() {
  await requireAdmin();
  const { orders, loadError, breakdown, now } = await loadKitsToGoOut();

  return (
    <div className="min-h-screen bg-secondary/30">
      <OpenOnHash />
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
        <div className="mb-6">
          <h1 className="font-heading font-black text-3xl text-foreground">Kits That Have to Go Out</h1>
          <p className="text-muted-foreground text-sm mt-1">Every kit order that hasn&apos;t shipped yet, oldest first.</p>
        </div>

        {loadError && (
          <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            Kit orders could not be loaded: {loadError}. Reload the page to try again.
          </div>
        )}

        {breakdown && <KitsToShip breakdown={breakdown} linkOrders />}

        {orders && orders.length > 0 && (
          <section aria-labelledby="kits-orders" className="mt-8">
            <div className="flex items-baseline justify-between gap-3 mb-3">
              <h2 id="kits-orders" className="font-heading font-black text-xl text-foreground">Orders</h2>
              <span className="text-sm font-semibold text-muted-foreground tabular-nums">{orders.length} to ship</span>
            </div>
            <ul className="flex flex-col gap-2">
              {orders.map((order) => {
                const label = orderLabel(order);
                const items = (Array.isArray(order.items) ? order.items : []) as ShopOrderItem[];
                const s = stage(order);
                return (
                  <li key={order.id}>
                    <details id={kitOrderAnchor(label)} data-kit-order={label} className="group scroll-mt-20 rounded-xl border border-border bg-white open:border-primary/40">
                      <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3 sm:items-center [&::-webkit-details-marker]:hidden">
                        <span className="mt-0.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 sm:mt-0" aria-hidden>›</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-heading font-black text-base text-muted-foreground">{label}</span>
                            <span className="font-bold text-foreground">{order.customer_name || "No name"}</span>
                            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${s.tone}`}>{s.text}</span>
                          </div>
                          <p data-kit-order-items className="mt-1 text-sm text-foreground break-words">{itemsText(items) || "No items saved"}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {shipToText(order.shipping_address as ShippingAddress | null)} · {orderedText(order.created_at, now)}
                          </p>
                        </div>
                        <span className="hidden shrink-0 text-sm font-bold text-primary sm:inline sm:group-open:hidden">Open</span>
                        <span className="hidden shrink-0 text-sm font-bold text-primary sm:group-open:inline">Close</span>
                      </summary>
                      <div className="border-t border-border p-2 sm:p-3">
                        <OrderCard order={order} />
                      </div>
                    </details>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
