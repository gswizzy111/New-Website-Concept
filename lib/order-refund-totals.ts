import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * What has been refunded on each listed order, for the admin lists' refund
 * badges (lib/order-refund-badge.ts). The refund ledger (`refunds`) is the
 * record: its live refunds (succeeded, pending, requires_action, as the
 * dashboard SQL counts them). An order the ledger has nothing for at all falls
 * back to its own `orders.refunded_cents` (refunds from before the ledger).
 *
 * One query per 100 orders (the order with its ledger rows embedded), a few
 * at a time, never one per order. A chunk that can't be read is logged and
 * left out: its orders show no amount (a payment_status 'refunded' or a
 * cancelled status still shows its badge).
 */

/** Ledger statuses that count as refunded (pending ones included, failed and canceled ones not). */
export const LIVE_REFUND_STATUSES = ["succeeded", "pending", "requires_action"] as const;
/** Order ids per query: keeps the request URL short. */
export const REFUND_CHUNK = 100;
const PARALLEL = 4;

export type LedgerRow = { amount_cents: number | null; status: string | null };
export type OrderRefundRow = { id: string; refunded_cents: number | null; refunds: LedgerRow[] | null };

/** One order's refunded cents: its live ledger refunds, or its own figure when the ledger has no row for it. */
export function refundedCentsOf(row: { refunded_cents: number | null; refunds: LedgerRow[] | null }): number {
  const ledger = row.refunds ?? [];
  if (ledger.length === 0) return Math.max(0, row.refunded_cents ?? 0);
  return ledger
    .filter((r) => (LIVE_REFUND_STATUSES as readonly string[]).includes(r.status ?? ""))
    .reduce((s, r) => s + Math.max(0, r.amount_cents ?? 0), 0);
}

/** Refunded cents per order id (orders with nothing refunded are left out). */
export async function loadRefundedCents(admin: SupabaseClient, orderIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = [...new Set(orderIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += REFUND_CHUNK) chunks.push(ids.slice(i, i + REFUND_CHUNK));
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      let res: { data: unknown[] | null; error: { message: string } | null };
      try {
        res = await admin
          .from("orders")
          .select("id, refunded_cents, refunds(amount_cents, status)")
          .in("id", chunk);
      } catch (e) {
        res = { data: null, error: { message: e instanceof Error ? e.message : String(e) } };
      }
      const { data, error } = res;
      if (error) {
        console.error("[refund badges] could not read refunds:", error.message);
        continue;
      }
      for (const row of (data ?? []) as OrderRefundRow[]) {
        const refunded = refundedCentsOf(row);
        if (refunded > 0) out.set(row.id, refunded);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, chunks.length) }, worker));
  return out;
}
