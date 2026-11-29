import { formatCurrency } from "@/lib/utils";
import { isDngTier } from "@/lib/intake/codes";
import type { RefundBadge } from "@/lib/order-refund-badge";

/**
 * One card's refund state, as staff and the customer see it (owner, Nov 29
 * 2026: "when refunding a single card mark that card as refunded in bottom
 * where we normally mark it as complete. Then on the customer end mark it as
 * refunded when they look at the card status on their side of things").
 * Pure: safe in client components and tests.
 *
 * Only `cards.status` and `cards.refunded_cents` are read (the refund code,
 * lib/refunds.ts, sets them): 'refunded' is a card whose whole price went
 * back (what went back may be more than the price: still "Refunded"); any
 * other status with money back is partly refunded. How a card's price is
 * worked out is the refund code's business, never this file's.
 *
 * - "Refunded" (tone `refunded`, the order badge's red): not worked on, no
 *   step, no Done; it still goes back to the customer in its bag.
 * - "Partly refunded $X" (tone `partial`, amber): worked on as any card.
 * - nothing: no money back on the card.
 *
 * The admin pills use the order badge's colours (REFUND_BADGE_CLASSES in
 * lib/order-refund-badge.ts; components/admin-ui/refund-badge.tsx
 * CardRefundBadge).
 */

export type CardRefundInput = { status?: string | null; refunded_cents?: number | null };

export const CARD_REFUNDED_LABEL = "Refunded";

/** The card's whole price went back (cards.status 'refunded'). */
export function isCardRefunded(card: Pick<CardRefundInput, "status"> | null | undefined): boolean {
  return card?.status === "refunded";
}

/** What went back on the card so far (cards.refunded_cents), never below 0. */
export function cardRefundedCents(card: Pick<CardRefundInput, "refunded_cents"> | null | undefined): number {
  const n = card?.refunded_cents;
  return typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

/** "Refunded", "Partly refunded $25.00", or null. */
export function cardRefundBadge(card: CardRefundInput | null | undefined): RefundBadge | null {
  if (!card) return null;
  if (isCardRefunded(card)) return { label: CARD_REFUNDED_LABEL, tone: "refunded" };
  const cents = cardRefundedCents(card);
  return cents > 0 ? { label: `Partly refunded ${formatCurrency(cents)}`, tone: "partial" } : null;
}

export type CardDoneCount = {
  /** Cards worked on: not fully refunded and not DO NOT WORK / DNG. */
  total: number;
  /** Of those, the ones marked done. */
  done: number;
  /** Fully refunded cards, counted apart. */
  refunded: number;
  /** DO NOT WORK / DNG cards (cards.tier 'dng', not refunded), counted apart. */
  dng: number;
  /** Every card worked on is done (and there is one). */
  allDone: boolean;
  /** "3/3 done · 1 refunded", "3/3 done · 1 DNG", "0/2 done", "Every card refunded", "Every card DNG"; "" for no cards. */
  text: string;
};

/**
 * The order page's "N/M done" pill: fully refunded cards and DO NOT WORK /
 * DNG cards aren't worked on, so they are counted apart ("3/3 done · 1
 * refunded", "3/3 done · 1 DNG") and the pill turns green once every card
 * that is worked on is done. No card worked on: "Every card refunded",
 * "Every card DNG", or both counts ("1 refunded · 2 DNG").
 */
export function cardDoneCount(cards: readonly { completed?: boolean | null; status?: string | null; tier?: string | null }[]): CardDoneCount {
  const refunded = cards.filter((c) => isCardRefunded(c)).length;
  const dng = cards.filter((c) => !isCardRefunded(c) && isDngTier(c.tier)).length;
  const live = cards.filter((c) => !isCardRefunded(c) && !isDngTier(c.tier));
  const done = live.filter((c) => !!c.completed).length;
  const allDone = live.length > 0 && done === live.length;
  const apart = [refunded ? `${refunded} refunded` : "", dng ? `${dng} DNG` : ""].filter(Boolean).join(" · ");
  const text = cards.length === 0
    ? ""
    : live.length === 0
      ? !dng ? "Every card refunded" : !refunded ? "Every card DNG" : apart
      : `${done}/${live.length} done${apart ? ` · ${apart}` : ""}`;
  return { total: live.length, done, refunded, dng, allDone, text };
}

/** Under a refunded card on the staff pages: it isn't worked on, and it still goes back in its bag. */
export const REFUNDED_CARD_NOTE = "Refunded: it isn't worked on. It still goes back to the customer in its bag.";
