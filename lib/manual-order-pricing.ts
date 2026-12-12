import { isDngTier } from "@/lib/intake/codes";
import { DNG_CARD_CENTS } from "@/lib/staff-tiers";
import { RESTORATION_TIERS, getCardPriceCents, type RestorationTier, type RestorationTierId } from "@/lib/restoration-tiers";

/**
 * Prices of the admin's Create Manual Order (drop-off, show drop-off, online)
 * form and its route, POST /api/admin/orders (pure: safe in client components
 * and tests). A manual order has no declared values, so Diamond (a share of
 * value) is $0, as before. There is no bulk discount on a manual order.
 *
 * PSA Prep is PSA Prep's price ($25, store_config prep_standard_price_cents),
 * never the order's custom price (owner, Dec 11 2026: "PSA prep as an option
 * when I am creating an order should be $25").
 *
 * The admin can type a card's own price over its tier's (owner, Dec 11 2026:
 * "I should be able to choose prep and then adjust it to $20 for a specific
 * card or $100"): `price_override_cents` wins over every other price, except
 * on a DO NOT WORK / DNG card.
 *
 * DO NOT WORK / DNG (tier 'dng', lib/intake/codes.ts) is $0, whatever custom
 * or typed price the form or the order has: it adds nothing to the order's
 * total and is never in its order_services lines.
 */

/** A card as the route gets it: its tier (a restoration tier, 'prep', 'dng' or none), custom price and typed price. */
export type ManualCard = { tier?: string | null; price_per_card_cents?: number | null; price_override_cents?: number | null };
export type ManualOrder = {
  restoration_tier?: RestorationTierId | null;
  price_per_card_cents?: number | null;
  cards: readonly ManualCard[];
};
export type ManualPrices = {
  /** A restoration tier's per-card price, as the admin set it (restoration_settings over the defaults) */
  tierCents: (id: RestorationTierId) => number;
  /** PSA Prep's per-card price, for a Prep card with no price of its own */
  prepCents: number;
};

/** The route's per-card price: DNG $0, else the admin's typed price, else its tier's, else the custom price. */
export function manualCardCents(card: ManualCard, order: Omit<ManualOrder, "cards">, prices: ManualPrices): number {
  if (isDngTier(card.tier)) return DNG_CARD_CENTS;
  if (card.price_override_cents != null) return card.price_override_cents;
  // A Prep card is PSA Prep's price: never the order's restoration tier or its custom price
  if (card.tier === "prep") return card.price_per_card_cents ?? prices.prepCents;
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
 * A card's service line name, as the reports read it (lib/intake/tier-guess.ts
 * tiersOfService, lib/sales-report.ts): "PSA Prep", "Gold Restoration", or
 * "Manual Restoration Order" for a card with no tier.
 */
export function manualServiceName(card: ManualCard, order: Omit<ManualOrder, "cards">): string {
  if (card.tier === "prep") return "PSA Prep";
  const tier = (card.tier || order.restoration_tier || null) as RestorationTierId | null;
  const known = tier ? RESTORATION_TIERS[tier] : undefined;
  return known ? `${known.name} Restoration` : "Manual Restoration Order";
}

export type ManualServiceLine = { service_name: string; price_cents: number; quantity: number };

/**
 * The order's order_services lines, none when the total is $0 (as before: no
 * line): one per service and price, in card order, so they add up to the
 * order's total once cards can have their own prices. DO NOT WORK / DNG cards
 * are left out, so the lines never count a card that isn't worked on
 * (order_card_count and the reports read their quantities when an order has
 * no card rows).
 */
export function manualServiceLines(order: ManualOrder, prices: ManualPrices): ManualServiceLine[] {
  if (manualOrderTotalCents(order, prices) <= 0) return [];
  const lines: ManualServiceLine[] = [];
  for (const card of order.cards) {
    if (isDngTier(card.tier)) continue;
    const price_cents = manualCardCents(card, order, prices);
    const service_name = manualServiceName(card, order);
    const line = lines.find((l) => l.service_name === service_name && l.price_cents === price_cents);
    if (line) line.quantity += 1;
    else lines.push({ service_name, price_cents, quantity: 1 });
  }
  return lines;
}

/**
 * The form's price for a card's pick before the admin types over it: a
 * restoration tier at its price, PSA Prep at Prep's price, DO NOT WORK / DNG
 * $0, anything else (the order's, Custom) the custom price per card.
 */
export function manualFormCardCents(tiers: readonly RestorationTier[], tier: string, customPriceCents: number, prepCents: number): number {
  if (isDngTier(tier)) return DNG_CARD_CENTS;
  if (tier === "prep") return prepCents;
  if (tier && tier !== "custom") {
    const t = tiers.find((x) => x.id === tier);
    if (t) return getCardPriceCents(t);
  }
  return customPriceCents;
}

/** A form card: its pick, and the price the admin typed for it (null or absent: its pick's price). */
export type ManualFormCard = { tier: string; overrideCents?: number | null };

/** The form's price for a card: DNG $0, else the admin's typed price, else its pick's. */
export function manualFormPriceCents(tiers: readonly RestorationTier[], card: ManualFormCard, customPriceCents: number, prepCents: number): number {
  if (isDngTier(card.tier)) return DNG_CARD_CENTS;
  if (card.overrideCents != null) return card.overrideCents;
  return manualFormCardCents(tiers, card.tier, customPriceCents, prepCents);
}

/** The form's total: every named card at manualFormPriceCents. */
export function manualFormTotalCents(tiers: readonly RestorationTier[], cards: readonly ManualFormCard[], customPriceCents: number, prepCents: number): number {
  return cards.reduce((sum, c) => sum + manualFormPriceCents(tiers, c, customPriceCents, prepCents), 0);
}

/** A typed dollar amount ("20", "$1,250.5") in cents, or null when it isn't one. */
export function dollarsToCents(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(clean)) return null;
  return Math.round(parseFloat(clean) * 100);
}
