import { cardRefundBadge, isCardRefunded, type CardRefundInput } from "@/lib/card-refund-badge";
import { CUSTOMER_DNG_PILL, isDngCard } from "@/lib/intake/no-work";

/**
 * A card's pill on the customer's order pages (pure: safe in client
 * components and tests): "Refunded" for a card refunded in full
 * (lib/card-refund-badge.ts), else, for a DO NOT WORK / DNG card (cards.tier
 * 'dng', owner Nov 29 2026), "Not being worked on" (CUSTOMER_DNG_PILL), else
 * "Partly refunded $X" when part of it went back, else nothing. Never a
 * price and never the staff tier name "DO NOT WORK / DNG": the customer only
 * reads that the card isn't being worked on.
 */
export type CustomerCardPill = { label: string; tone: "refunded" | "partial" | "dng" };

export function customerCardPill(card: (CardRefundInput & { tier?: string | null }) | null | undefined): CustomerCardPill | null {
  if (!card) return null;
  // Refunded in full wins; then DO NOT WORK (it isn't worked on, whatever went back); then a part refund
  if (isCardRefunded(card)) return { label: cardRefundBadge(card)!.label, tone: "refunded" };
  if (isDngCard(card)) return { label: CUSTOMER_DNG_PILL, tone: "dng" };
  const refund = cardRefundBadge(card);
  return refund?.tone === "partial" ? { label: refund.label, tone: "partial" } : null;
}

/** The card's row is quiet (ink-soft name): refunded in full, or not being worked on. */
export function customerCardQuiet(card: (CardRefundInput & { tier?: string | null }) | null | undefined): boolean {
  const pill = customerCardPill(card);
  return pill?.tone === "refunded" || pill?.tone === "dng";
}
