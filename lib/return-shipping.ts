import { effectiveTier, isDngTier, normalizeTier, tierRank } from "@/lib/intake/codes";
import { returnShipMode, type ReturnShipMode } from "@/lib/intake/shipping/types";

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

/** "dropoff": a drop-off appointment (stored as inbound_method 'dropoff_appt'); priced like "self_ship" */
export type ShippingMethod = "buy_label" | "self_ship" | "dropoff";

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
 * charged (rate × 2, or rate × 1). `pickup`: the cards are picked up in
 * Ridgewood, so no trip back is charged (a prepaid label's trip to us still is).
 */
export function shippingCharge(method: ShippingMethod, tripCents: number, returnShipments = 1, pickup = false): ShippingCharge {
  const trip = Math.max(0, Math.round(tripCents));
  const inboundCents = method === "buy_label" ? trip : 0;
  // Picked up in Ridgewood (lib/pickup.ts): nothing ships back, so only the prepaid label's trip to us is charged
  if (pickup) return { tripCents: trip, returnShipments: 0, inboundCents, returnCents: 0, totalCents: inboundCents };
  const returns = Number.isFinite(returnShipments) ? Math.max(1, Math.floor(returnShipments)) : 1;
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
 * show drop-off ('dropoff') or an order entered by hand). Rounded down, never up.
 */
export function chargedTripCents(order: { inbound_method?: string | null; shipping_cents?: number | null }, returnShipments = 1): number {
  const shipping = order.shipping_cents ?? 0;
  if (!(shipping > 0)) return 0;
  const returns = Number.isFinite(returnShipments) ? Math.max(1, Math.floor(returnShipments)) : 1;
  if (order.inbound_method === "buy_label") return Math.floor(shipping / (returns + 1));
  if (order.inbound_method === "self_ship" || order.inbound_method === "dropoff_appt") return Math.floor(shipping / returns);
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

// ─── Ship together or separately (the owner, Dec 1 2026) ────────────────────
//
// "I want there to be an option to ship gold and silver orders or bronze and
// silver, etc... together instead of only seperate. should be options for
// both". An order whose cards would come back in 2+ packages (cards on 2+
// tiers) lets the customer choose at checkout: each tier as soon as it's done
// (one package per tier, the default, priced as before) or everything
// together once all of it is done (one package, return shipping charged
// once). Stored as orders.return_ship_mode (supabase/migrations/
// 20261201_ship_together.sql); returnShipMode() reads it ('separate' when the
// column is missing or empty). An order on one tier never sees the choice.

export { returnShipMode, type ReturnShipMode };

/** Whether the customer gets the choice: cards that would come back in 2+ packages. */
export function offersShipTogether(tiers: readonly (string | null | undefined)[]): boolean {
  return returnGroups(tiers).length > 1;
}

/**
 * The mode that applies to these cards: 'together' only when asked for and
 * the cards are on 2+ tiers; anything else is 'separate' (the default, and
 * what every order on one tier is).
 */
export function chosenReturnShipMode(requested: unknown, tiers: readonly (string | null | undefined)[]): ReturnShipMode {
  return requested === "together" && offersShipTogether(tiers) ? "together" : "separate";
}

/** The packages back charged: one for 'together', else one per tier group (returnShipmentCount). */
export function returnShipmentsCharged(tiers: readonly (string | null | undefined)[], mode: ReturnShipMode): number {
  return mode === "together" ? 1 : returnShipmentCount(tiers);
}

/** The checkout's question and its two answers (customer wording). */
export const RETURN_SHIP_QUESTION = "How should we send your cards back?";
export const RETURN_SHIP_OPTION_TITLE: Record<ReturnShipMode, string> = {
  separate: "Each tier as soon as it's done",
  together: "Everything together when all of it is done",
};

/** Under each answer: "2 packages (Gold bag, Silver bag). Each one ships as soon as its tier is done." */
export function returnShipOptionDetail(mode: ReturnShipMode, packages: number, bags: string): string {
  if (mode === "together") return "1 package, shipped once every tier is done. Return shipping is charged once.";
  return `${packages} packages${bags ? ` (${bags})` : ""}. Each one ships as soon as its tier is done.`;
}

/** The charge's name in the order summary: "Return shipping, 1 package (everything together)". */
export const RETURN_TOGETHER_NAME = "Return shipping, 1 package (everything together)";

/** The customer's order pages: what they chose, in plain words. */
export function returnShipModeSummary(mode: ReturnShipMode): { title: string; detail: string } {
  return mode === "together"
    ? { title: "Everything together", detail: "Your cards come back in one package once every tier is done." }
    : { title: "Each tier separately", detail: "Each tier comes back in its own package as soon as it's done." };
}

/**
 * What the customer's order pages say about return shipping, or null to say
 * nothing (as before): only for cards on 2+ tiers (refunded cards aside) whose
 * customer chose everything together, or paid for one package per tier
 * (orders.return_shipments_charged past one). Orders on one tier, and mixed
 * orders from before per-tier return shipping, show nothing new.
 */
export function orderReturnShipNote(
  order: { return_ship_mode?: string | null; return_shipments_charged?: number | null; restoration_tier?: string | null },
  cards: readonly { tier?: string | null; status?: string | null }[],
): { title: string; detail: string } | null {
  const tiers = cards.filter((c) => c.status !== "refunded").map((c) => effectiveTier(c.tier, order.restoration_tier));
  if (!offersShipTogether(tiers)) return null;
  const mode = returnShipMode(order);
  if (mode !== "together" && !((order.return_shipments_charged ?? 1) > 1)) return null;
  return returnShipModeSummary(mode);
}
