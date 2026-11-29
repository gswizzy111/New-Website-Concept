import type { createAdminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/lib/fetch-all";
import { TIER_MAX_SLOTS } from "@/lib/site-config";
import { isDngTier } from "@/lib/intake/codes";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * A checkout still pending in Stripe this long holds its slots; older ones are
 * abandoned. Restoration and prep Stripe pages close after the same time
 * (CHECKOUT_SESSION_MINUTES), so nobody can pay after their slot was let go.
 */
export const SLOT_HOLD_MINUTES = 60;

/** How long a restoration or prep Stripe payment page stays open (Stripe's minimum is 30). */
export const CHECKOUT_SESSION_MINUTES = SLOT_HOLD_MINUTES;

/**
 * A tier's slot limit in orders: the admin's max_slots (restoration_settings),
 * else the site-config fallback, else none (null).
 */
export function tierMaxSlots(tierId: string, dbMaxSlots: number | null | undefined): number | null {
  return dbMaxSlots ?? TIER_MAX_SLOTS[tierId] ?? null;
}

/**
 * Does this tier take tier slots? Every tier but DO NOT WORK / DNG ('dng', a
 * staff-only card tier, $0, not worked on; lib/intake/codes.ts): an order's
 * DNG cards never take a slot or put the order in a "dng" count.
 */
export function takesTierSlot(tier: string | null | undefined): tier is string {
  return !!tier && !isDngTier(tier);
}

/**
 * The tiers one order counts in: its tier (orders.restoration_tier), else
 * each of its cards' tiers once, DO NOT WORK / DNG never.
 */
export function slotTiersOfOrder(restorationTier: string | null | undefined, cardTiers: readonly (string | null | undefined)[]): string[] {
  if (restorationTier) return takesTierSlot(restorationTier) ? [restorationTier] : [];
  return [...new Set(cardTiers.filter(takesTierSlot))];
}

/**
 * The slots each restoration tier has taken. One slot is one order, whatever
 * its card count. An order counts in its tier (orders.restoration_tier); an
 * order with cards on several tiers (no restoration_tier) counts once in each
 * of its cards' tiers. Counted: paid orders (fully refunded ones are no longer
 * 'paid') and, unless `paidOnly`, checkouts still in progress (pending, not
 * cancelled, started in the last SLOT_HOLD_MINUTES), placed since the slots last
 * opened (store_config slots_opened_at; null: all time). A tier's max_slots
 * (restoration_settings) is a number of orders. DO NOT WORK / DNG cards take
 * no slot (takesTierSlot). Throws if it can't be read.
 */
export async function tierSlotUsage(
  admin: Admin,
  slotsOpenedAt: string | null,
  { paidOnly = false }: { paidOnly?: boolean } = {},
): Promise<Record<string, number>> {
  const pendingSinceMs = Date.now() - SLOT_HOLD_MINUTES * 60 * 1000;
  const pendingSince = paidOnly ? null : new Date(pendingSinceMs).toISOString();

  // One grouped count in the database (supabase/migrations/20261027_checkout.sql).
  // POST: a GET would send a null p_pending_since as the text 'null'.
  const { data, error } = await admin.rpc("tier_slot_orders", { p_since: slotsOpenedAt, p_pending_since: pendingSince });
  if (!error) {
    const usage: Record<string, number> = {};
    for (const row of (data ?? []) as { tier: string; orders: number }[]) {
      // tier_slot_orders lists a card tier of an order without restoration_tier, DNG too: never a slot
      if (takesTierSlot(row.tier)) usage[row.tier] = Number(row.orders) || 0;
    }
    return usage;
  }
  console.warn("tier_slot_orders unavailable, counting orders directly:", error.message);

  // Before the migration: the same count, read order by order
  type Row = { id: string; restoration_tier: string | null; payment_status: string | null; status: string | null; created_at: string; cards: { tier: string | null }[] | null };
  const rows = await fetchAll<Row>((from, to) => {
    let q = admin
      .from("orders")
      .select("id, restoration_tier, payment_status, status, created_at, cards(tier)")
      .in("payment_status", paidOnly ? ["paid"] : ["paid", "pending"]);
    if (slotsOpenedAt) q = q.gte("created_at", slotsOpenedAt);
    return q.order("id").range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>;
  });
  const usage: Record<string, number> = {};
  for (const order of rows) {
    const holds = order.payment_status === "paid"
      || (!paidOnly && order.payment_status === "pending" && order.status !== "cancelled" && new Date(order.created_at).getTime() >= pendingSinceMs);
    if (!holds) continue;
    for (const tier of slotTiersOfOrder(order.restoration_tier, (order.cards ?? []).map((c) => c.tier))) usage[tier] = (usage[tier] ?? 0) + 1;
  }
  return usage;
}
