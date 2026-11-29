import { createAdminClient } from "@/lib/supabase/admin";
import { orderLabel } from "@/lib/card-inquiries";
import { loadRefundPanel, type RefundPanelData, type RefundPanelOrder } from "@/lib/refund-facts";
import { REQUEST_STATUS_LABELS, SCOPE_LABELS, type RefundRequest } from "@/lib/refund-requests";
import { formatCurrency } from "@/lib/utils";
import { RefundRequestReview } from "./refund-request-review";
import { DashboardLink } from "./dashboard-link";

// What the Refund or cancel panel reads of an order (lib/refund-facts.ts)
const PANEL_ORDER_COLUMNS = "id, order_number, status, payment_status, customer_email, stripe_session_id, total_cents, refunded_cents, shipping_cents, inbound_method, add_signature_confirmation, insurance_declared_value_cents, insurance_type, restoration_tier, subtotal_cents, discount_cents, discount_percent, instagram_feature, slab_crack_count";

const et = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The Refund Requests tab on /admin: refunds customer support asked for,
 * waiting for an admin to approve (and issue) or deny, then the last few
 * decided. Approving is the order page's own "Refund or cancel" panel.
 */
export async function RefundRequestsTab() {
  const admin = createAdminClient();
  // Each request comes with its order (one request each, not a second round trip)
  const withOrder = "*, orders(id, order_number, customer_name, customer_email, status, total_cents, refunded_cents, payment_status)";
  type RequestOrder = {
    id: string;
    order_number: number;
    customer_name: string | null;
    customer_email: string | null;
    status: string;
    total_cents: number | null;
    refunded_cents: number | null;
    payment_status: string | null;
  };
  type RequestRow = RefundRequest & { orders: RequestOrder | null };
  const [{ data: openRows }, { data: doneRows }] = await Promise.all([
    admin.from("refund_requests").select(withOrder).in("status", ["pending", "processing"]).order("created_at", { ascending: true }),
    admin.from("refund_requests").select(withOrder).in("status", ["approved", "denied"]).order("decided_at", { ascending: false }).limit(15),
  ]);
  const open = (openRows ?? []) as RequestRow[];
  const done = (doneRows ?? []) as RequestRow[];

  const orderById = new Map([...open, ...done].flatMap((r) => (r.orders ? [[r.order_id, r.orders] as const] : [])));

  // For each open request: the Refund or cancel panel's figures for its order
  const panels = await Promise.all(
    open.map(async (r): Promise<RefundPanelData | null> => {
      try {
        const { data: order, error } = await admin.from("orders").select(PANEL_ORDER_COLUMNS).eq("id", r.order_id).single();
        if (error || !order) throw new Error(error?.message ?? "order not found");
        return await loadRefundPanel(admin, order as unknown as RefundPanelOrder);
      } catch (e) {
        console.error("[refund requests] panel not read:", e instanceof Error ? e.message : e, "request:", r.id);
        return null;
      }
    })
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="bg-white rounded-xl border border-border overflow-hidden">
        <div className="px-5 py-4 border-b border-border">
          <h2 className="font-heading font-black text-lg text-foreground">Waiting for approval</h2>
          <p className="text-xs text-muted-foreground mt-0.5">Refunds your support team asked for, oldest first. Nothing is refunded until you approve it here.</p>
        </div>
        {open.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted-foreground">No refund requests waiting.</p>
        ) : (
          <ul className="divide-y divide-border">
            {open.map((r, i) => {
              const order = orderById.get(r.order_id);
              return (
                <li key={r.id} className="px-5 py-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
                    <div>
                      <p className="font-heading font-black text-base text-foreground">
                        Order {orderLabel(order?.order_number)} · {SCOPE_LABELS[r.scope]}
                      </p>
                      <p className="text-sm text-muted-foreground">{order?.customer_name ?? "—"} · {order?.customer_email}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">Asked by <span className="font-semibold text-foreground">{r.requested_by}</span> · {et(r.created_at)}</p>
                    </div>
                    <DashboardLink href={`/admin/orders/${r.order_id}`} className="text-sm font-semibold text-primary hover:underline">Open order →</DashboardLink>
                  </div>
                  <p className="text-sm text-foreground whitespace-pre-wrap bg-secondary/40 rounded-lg p-3 mb-3">{r.reason}</p>
                  <RefundRequestReview
                    requestId={r.id}
                    status={r.status}
                    scope={r.scope}
                    cardIds={r.card_ids}
                    lastError={r.last_error}
                    panel={panels[i]}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {done.length > 0 && (
        <div className="bg-white rounded-xl border border-border overflow-hidden">
          <div className="px-5 py-4 border-b border-border">
            <h2 className="font-heading font-black text-base text-foreground">Recently decided</h2>
          </div>
          <ul className="divide-y divide-border">
            {done.map((r) => {
              const order = orderById.get(r.order_id);
              const s = REQUEST_STATUS_LABELS[r.status];
              return (
                <li key={r.id} className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <DashboardLink href={`/admin/orders/${r.order_id}`} className="font-semibold text-foreground hover:text-primary w-20">{orderLabel(order?.order_number)}</DashboardLink>
                  <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${s.cls}`}>{r.status === "approved" ? "Approved" : "Denied"}</span>
                  {r.refunded_cents ? <span className="font-semibold">{formatCurrency(r.refunded_cents)}</span> : null}
                  <span className="text-muted-foreground flex-1 min-w-[12rem] truncate">{r.reason}</span>
                  <span className="text-xs text-muted-foreground">{r.requested_by} → {r.decided_by} · {r.decided_at ? et(r.decided_at) : ""}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
