import { DNG_TIER_NAME, TIER_NAMES, isDngTier } from "@/lib/intake/codes";
import { keepableLines, type CardRefundAmount, type RefundFacts } from "@/lib/refund-options";

/**
 * The order's per-card breakdown (owner, Dec 11 2026: "For the customer view
 * and our view on the website I want a per card breakdown viewable to the
 * customer. Customers like to track how much they spent on each card."): a
 * small spreadsheet at the bottom of the order page with each card's name,
 * photo, service level and price, then the order's other charges and its
 * total (components/orders/card-price-sheet.tsx draws it; pure: safe in tests).
 *
 * A card's price is what the order paid for it, as the refund panel works it
 * out (lib/refund-options.ts cardRefundAmounts): exact when saved with the
 * card (checkout, manual orders), else worked out from the order's total
 * (`estimated`). The rows and lines always add up to the order's total: what
 * doesn't belong to a card or a charge is one "Discounts and credits" (or
 * "Other charges") line.
 *
 * DO NOT WORK / DNG cards are $0 and named for staff as staff see them
 * ("DO NOT WORK / DNG"); the customer reads "DNG (not being worked on)".
 */

export type SheetAudience = "customer" | "staff";

/** A card row as the order pages read it (cards.*). */
export type SheetCard = {
  id: string;
  card_name: string | null;
  card_set?: string | null;
  card_year?: string | null;
  card_number?: string | null;
  tier?: string | null;
  status?: string | null;
  created_at?: string | null;
  photo_urls?: readonly string[] | null;
  receiving_photo_urls?: readonly string[] | null;
  catalog_image_url?: string | null;
};

export type SheetImage = {
  /** What the cell shows (a thumbnail once the loader has sized it) */
  src: string;
  /** The full photo, opened from the cell */
  href: string;
  /** The customer's or our photo of their card, or (staff only) the catalog's picture of that card */
  kind: "photo" | "reference";
};

export type CardSheetRow = {
  id: string;
  name: string;
  /** Year, set and number, when the card has them */
  detail: string | null;
  image: SheetImage | null;
  /** The service level: "Gold Restoration", "PSA Prep", the DNG name */
  service: string;
  /** Add-ons the card's price includes: "Slab removal", "Pre-grade" */
  addOns: string[];
  /** What the card cost (null: nothing says) */
  priceCents: number | null;
  /** Refunded on this card so far */
  refundedCents: number;
  /** Refunded in full */
  refunded: boolean;
  /** Worked out from the order's total, not saved with the card */
  estimated: boolean;
  dng: boolean;
};

export type CardSheetLine = { key: string; label: string; cents: number };

export type CardSheet = {
  rows: CardSheetRow[];
  /** The rows' prices together */
  cardsCents: number;
  /** The order's other charges (shipping, signature, insurance, tip, Instagram), then any difference */
  lines: CardSheetLine[];
  /** The order's total: what it cost (a payment link's payment after a refund is not more of the order) */
  totalCents: number;
  refundedCents: number;
  /** Paid again by payment link after a refund */
  repaidCents: number;
  /** What the order has kept: its total, less refunds, plus payments again */
  netCents: number;
  /** Any row worked out from the order's total */
  estimated: boolean;
  /** The order isn't paid (yet): its prices, not payments */
  unpaid: boolean;
};

/** The customer's name for a DO NOT WORK / DNG card's service (never the staff tier name alone). */
export const CUSTOMER_DNG_SERVICE = "DNG (not being worked on)";

/** A card's service level: its tier's (else the order's), as each audience reads it. */
export function sheetServiceLabel(tier: string | null | undefined, audience: SheetAudience): string {
  const t = (tier ?? "").trim().toLowerCase();
  if (isDngTier(t)) return audience === "staff" ? DNG_TIER_NAME : CUSTOMER_DNG_SERVICE;
  if (t === "prep" || t === "prep_standard") return "PSA Prep";
  const name = TIER_NAMES[t];
  return name ? `${name} Restoration` : "Restoration";
}

/** "1999 · Base Set · #4", or null when the card has none of them. */
export function cardDetail(card: Pick<SheetCard, "card_year" | "card_set" | "card_number">): string | null {
  const number = card.card_number?.trim();
  const parts = [card.card_year?.trim(), card.card_set?.trim(), number ? (number.startsWith("#") ? number : `#${number}`) : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * The card's picture: the customer's own photo, else ours from receiving it;
 * staff also see the catalog's picture of that card, marked as a reference
 * (it never shows to the customer, so nobody takes it for their own card).
 */
export function sheetImage(card: SheetCard, audience: SheetAudience): SheetImage | null {
  const first = (urls: readonly string[] | null | undefined) => (urls ?? []).find((u) => typeof u === "string" && u.trim()) ?? null;
  const photo = first(card.photo_urls) ?? first(card.receiving_photo_urls);
  if (photo) return { src: photo, href: photo, kind: "photo" };
  const ref = audience === "staff" ? card.catalog_image_url?.trim() : null;
  return ref ? { src: ref, href: ref, kind: "reference" } : null;
}

export function buildCardSheet(input: {
  audience: SheetAudience;
  /** The order's cards, in the order the sheet lists them */
  cards: readonly SheetCard[];
  /** Each card's figure (lib/refund-facts.ts loadCardAmounts) */
  amounts: readonly CardRefundAmount[];
  orderTier?: string | null;
  facts: Pick<RefundFacts, "paidCents" | "refundedCents" | "charges">;
  /** Payment links' payments after a refund (lib/refund-facts.ts repaidCents) */
  repaidCents: number;
  /** The shipping line's name (lib/refund-facts.ts shippingLineLabel) */
  shippingLabel: string;
  instagramCents?: number;
  /** orders.gift_card_discount_cents: names the difference when it is the gift card */
  giftCardCents?: number;
  unpaid?: boolean;
}): CardSheet {
  const byId = new Map(input.amounts.map((a) => [a.id, a]));
  const rows: CardSheetRow[] = input.cards.map((card) => {
    const a = byId.get(card.id);
    const tier = card.tier ?? input.orderTier ?? null;
    const dng = isDngTier(tier);
    return {
      id: card.id,
      name: card.card_name?.trim() || "Card",
      detail: cardDetail(card),
      image: sheetImage(card, input.audience),
      service: sheetServiceLabel(tier, input.audience),
      addOns: [
        ...(a?.addOnOffers.slab?.included ? ["Slab removal"] : []),
        ...(a?.addOnOffers.pregrade?.included ? ["Pre-grade"] : []),
      ],
      priceCents: a?.fullCents ?? (dng ? 0 : null),
      refundedCents: a?.refundedCents ?? 0,
      refunded: !!a?.refunded,
      estimated: !!a?.estimated && (a.fullCents ?? 0) > 0,
      dng,
    };
  });
  const cardsCents = rows.reduce((s, r) => s + (r.priceCents ?? 0), 0);

  const charges = input.facts.charges;
  const lines: CardSheetLine[] = [
    // Shipping and the packages back added cards paid for, together
    ...(charges.shippingCents + charges.packagesCents > 0 ? [{ key: "shipping", label: input.shippingLabel, cents: charges.shippingCents + charges.packagesCents }] : []),
    ...keepableLines({ ...charges, shippingCents: 0, packagesCents: 0 }).map((l) => ({ key: l.key, label: l.label, cents: l.cents })),
    ...((input.instagramCents ?? 0) > 0 ? [{ key: "instagram", label: "Instagram Feature", cents: input.instagramCents! }] : []),
  ];

  const repaid = Math.max(0, Math.round(input.repaidCents));
  const totalCents = Math.max(0, input.facts.paidCents - repaid);
  // What no card or charge accounts for: a gift card, discounts, credits, or older add-ons
  const diff = totalCents - cardsCents - lines.reduce((s, l) => s + l.cents, 0);
  if (diff !== 0) {
    const gift = Math.max(0, input.giftCardCents ?? 0);
    lines.push({
      key: "difference",
      label: diff > 0 ? "Other charges" : gift > 0 && -diff === gift ? "Gift card" : "Discounts and credits",
      cents: diff,
    });
  }

  const refundedCents = Math.max(0, input.facts.refundedCents);
  return {
    rows,
    cardsCents,
    lines,
    totalCents,
    refundedCents,
    repaidCents: repaid,
    netCents: totalCents - refundedCents + repaid,
    estimated: rows.some((r) => r.estimated),
    unpaid: !!input.unpaid,
  };
}
