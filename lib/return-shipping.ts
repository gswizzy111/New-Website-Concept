import { isDngTier, normalizeTier, tierRank } from "@/lib/intake/codes";

/**
 * Return shipping, one package per tier bag. The owner (Nov 28, 2026): "make
 * it so it charges customers for multiple shipping labels if they mix tiers
 * and for preps and retorations seperately".
 *
 * Each tier is worked and shipped back in its own bag (tier_bags: one per tier
 * per order, PSA prep its own bag, letter R), so an order whose cards span N
 * tiers comes back in N packages and pays for N trips back. The trip to us is
 * still one package, so it is charged once. An order on one tier is charged
 * exactly as before: the prepaid label's rate twice (to us and back), or with
 * the customer's own shipping, the rate back once.
 *
 * Insurance is not per package: it is priced on the amount insured (1.5%, $2.50
 * minimum, plus 10%), which the per-bag labels split across the bags, so it
 * stays one charge (app/api/checkout/route.ts).
 *
 * Pure: used by the checkout routes and the order builder alike.
 */

/**
 * The tier groups that each ship back in their own package, in bag order
 * (fastest tier first, prep last). DO NOT WORK / DNG is never a group: its
 * cards go back in another bag's package (staff only; never in a checkout).
 */
export function returnGroups(tiers: readonly (string | null | undefined)[]): string[] {
  const groups = new Set<string>();
  for (const t of tiers) {
    const tier = normalizeTier(t);
    if (tier && !isDngTier(tier)) groups.add(tier);
  }
  return [...groups].sort((a, b) => tierRank(a) - tierRank(b) || a.localeCompare(b));
}

/** How many packages ship back: one per tier group, and always at least one. */
export function returnShipmentCount(tiers: readonly (string | null | undefined)[]): number {
  return Math.max(1, returnGroups(tiers).length);
}

export type ShippingMethod = "buy_label" | "self_ship";

export interface ShippingCharge {
  /** One trip's price: the prepaid label's rate (charged for the trip to us and each trip back), or the self-ship rate back */
  tripCents: number;
  /** Packages coming back (one per tier group) */
  returnShipments: number;
  /** The trip to us: the prepaid label, or nothing when the customer sends the cards their own way */
  inboundCents: number;
  /** Every trip back */
  returnCents: number;
  totalCents: number;
}

/**
 * What shipping costs: with a prepaid label, the rate for the trip to us plus
 * the same rate for each package back; shipping your own way, the rate back
 * for each package. `returnShipments` 1 gives exactly what checkout always
 * charged (rate × 2, or rate × 1).
 */
export function shippingCharge(method: ShippingMethod, tripCents: number, returnShipments = 1): ShippingCharge {
  const trip = Math.max(0, Math.round(tripCents));
  const returns = Number.isFinite(returnShipments) ? Math.max(1, Math.floor(returnShipments)) : 1;
  const inboundCents = method === "buy_label" ? trip : 0;
  const returnCents = trip * returns;
  return { tripCents: trip, returnShipments: returns, inboundCents, returnCents, totalCents: inboundCents + returnCents };
}

/** "Gold bag, Silver bag": the bags coming back, by the tiers' names (`nameOf`, else the tier id). */
export function returnBagsLabel(groups: readonly string[], nameOf: (tier: string) => string | null | undefined): string {
  return groups.map((g) => `${nameOf(g) || g} bag`).join(", ");
}

/** "Return shipping × 2 (Gold bag, Silver bag)" */
export function returnShippingName(returnShipments: number, bags: string): string {
  return `Return shipping × ${returnShipments}${bags ? ` (${bags})` : ""}`;
}

/**
 * Whether cards added to an existing order open a tier bag the order doesn't
 * have yet, so one more package comes back. `existing` are the effective
 * tiers of the cards already on the order (the card's own, else the order's).
 * Unknown when any of them has no tier: then nothing more is charged.
 */
export function addsReturnShipment(existing: readonly (string | null | undefined)[], addedTier: string): boolean {
  const added = normalizeTier(addedTier);
  if (!added) return false;
  if (existing.length === 0) return false; // an order with no cards yet: its first package is already paid for
  if (existing.some((t) => !normalizeTier(t))) return false;
  // Only DO NOT WORK / DNG cards so far: their one package is the one the added cards go in
  if (isDngTier(added) || existing.every((t) => isDngTier(t))) return false;
  return !returnGroups(existing).includes(added);
}

/**
 * The price of one trip back as an order was charged at checkout: its
 * shipping divided by the trips paid for (the prepaid label's trip to us plus
 * each package back, or each package back for self-ship). `returnShipments`
 * is how many packages back checkout charged (1 for every order before this
 * rule, and for one tier). 0 when it can't be told (no shipping paid, a
 * drop-off or an order entered by hand). Rounded down, never up.
 */
export function chargedTripCents(order: { inbound_method?: string | null; shipping_cents?: number | null }, returnShipments = 1): number {
  const shipping = order.shipping_cents ?? 0;
  if (!(shipping > 0)) return 0;
  const returns = Number.isFinite(returnShipments) ? Math.max(1, Math.floor(returnShipments)) : 1;
  if (order.inbound_method === "buy_label") return Math.floor(shipping / (returns + 1));
  if (order.inbound_method === "self_ship") return Math.floor(shipping / returns);
  return 0;
}

/**
 * A database error saying `column` doesn't exist yet (PostgREST's schema cache
 * or Postgres itself), so a write can be retried without it until
 * supabase/migrations/20261128_return_shipments.sql is applied.
 */
export function isMissingColumnError(err: { code?: string | null; message?: string | null } | null | undefined, column: string): boolean {
  if (!err) return false;
  const message = err.message ?? "";
  return (err.code === "PGRST204" || err.code === "42703" || /column/i.test(message)) && message.includes(column);
}
