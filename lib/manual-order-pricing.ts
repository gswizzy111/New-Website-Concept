import { isDngTier } from "@/lib/intake/codes";
import { DNG_CARD_CENTS } from "@/lib/staff-tiers";
import { getCardPriceCents, type RestorationTier, type RestorationTierId } from "@/lib/restoration-tiers";

/**
 * Prices of the admin's Create Manual Order (drop-off, show drop-off, online)
 * form and its route, POST /api/admin/orders (pure: safe in client components
 * and tests). A manual order has no declared values, so Diamond (a share of
 * value) is $0, as before. There is no bulk discount on a manual order.
 *
 * DO NOT WORK / DNG (tier 'dng', lib/intake/codes.ts) is $0, whatever custom
 * price the form or the order has: it adds nothing to the order's total and is
 * never in its order_services line (its quantity counts the priced cards only).
 */

/** A card as the route gets it: its tier (a restoration tier, 'prep', 'dng' or none) and custom price. */
export type ManualCard = { tier?: string | null; price_per_card_cents?: number | null };
export type ManualOrder = {
  restoration_tier?: RestorationTierId | null;
  price_per_card_cents?: number | null;
  cards: readonly ManualCard[];
};
export type ManualPrices = {
  /** A restoration tier's per-card price, as the admin set it (restoration_settings over the defaults) */
  tierCents: (id: RestorationTierId) => number;
  /** PSA Prep's per-card price, for a Prep card with no price of its own or the order's */
  prepCents: number;
};

/** The route's per-card price (as /api/admin/orders priced it before DNG, with DNG at $0). */
export function manualCardCents(card: ManualCard, order: Omit<ManualOrder, "cards">, prices: ManualPrices): number {
  if (isDngTier(card.tier)) return DNG_CARD_CENTS;
  // A Prep card is never priced at the order's restoration tier
  if (card.tier === "prep") return card.price_per_card_cents ?? order.price_per_card_cents ?? prices.prepCents;
  if (card.tier) return prices.tierCents(card.tier as RestorationTierId);
  if (card.price_per_card_cents) return card.price_per_card_cents;
  if (order.restoration_tier) return prices.tierCents(order.restoration_tier);
  if (order.price_per_card_cents) return order.price_per_card_cents;
  return 0;
}

/** The order's total: every card at manualCardCents (DNG cards add $0). */
export function manualOrderTotalCents(order: ManualOrder, prices: ManualPrices): number {
  return order.cards.reduce((sum, c) => sum + manualCardCents(c, order, prices), 0);
}

/**
 * The order's one order_services line, or null when the total is $0 (as
 * before: no line). Priced at the first priced card's price, quantity the
 * priced cards: DO NOT WORK / DNG cards are left out, so the line never counts
 * a card that isn't worked on (order_card_count and the reports read it when
 * an order has no card rows). Without DNG cards: exactly the line as before
 * (the first card's price, every card).
 */
export function manualServiceLine(order: ManualOrder, prices: ManualPrices): { price_cents: number; quantity: number } | null {
  if (manualOrderTotalCents(order, prices) <= 0) return null;
  const priced = order.cards.filter((c) => !isDngTier(c.tier));
  if (!priced.length) return null;
  return { price_cents: manualCardCents(priced[0], order, prices), quantity: priced.length };
}

/**
 * The form's per-card price for a card's pick: a restoration tier at its
 * price, DO NOT WORK / DNG $0, anything else (the order's, Custom, PSA Prep)
 * the custom price per card.
 */
export function manualFormCardCents(tiers: readonly RestorationTier[], tier: string, customPriceCents: number): number {
  if (isDngTier(tier)) return DNG_CARD_CENTS;
  if (tier && tier !== "custom" && tier !== "prep") {
    const t = tiers.find((x) => x.id === tier);
    if (t) return getCardPriceCents(t);
  }
  return customPriceCents;
}

/** The form's total: every named card at manualFormCardCents. */
export function manualFormTotalCents(tiers: readonly RestorationTier[], cards: readonly { tier: string }[], customPriceCents: number): number {
  return cards.reduce((sum, c) => sum + manualFormCardCents(tiers, c.tier, customPriceCents), 0);
}
