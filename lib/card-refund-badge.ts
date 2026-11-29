import { formatCurrency } from "@/lib/utils";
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
  /** Cards not fully refunded: the ones worked on. */
  total: number;
  /** Of those, the ones marked done. */
  done: number;
  /** Fully refunded cards, counted apart. */
  refunded: number;
  /** Every card worked on is done (and there is one). */
  allDone: boolean;
  /** "3/3 done · 1 refunded", "0/2 done", "Every card refunded"; "" for no cards. */
  text: string;
};

/**
 * The order page's "N/M done" pill: fully refunded cards are counted apart
 * ("3/3 done · 1 refunded"), so the pill turns green once every card that is
 * worked on is done. Every card refunded: "Every card refunded".
 */
export function cardDoneCount(cards: readonly { completed?: boolean | null; status?: string | null }[]): CardDoneCount {
  const live = cards.filter((c) => !isCardRefunded(c));
  const refunded = cards.length - live.length;
  const done = live.filter((c) => !!c.completed).length;
  const allDone = live.length > 0 && done === live.length;
  const text = cards.length === 0
    ? ""
    : live.length === 0
      ? "Every card refunded"
      : `${done}/${live.length} done${refunded ? ` · ${refunded} refunded` : ""}`;
  return { total: live.length, done, refunded, allDone, text };
}

/** Under a refunded card on the staff pages: it isn't worked on, and it still goes back in its bag. */
export const REFUNDED_CARD_NOTE = "Refunded: it isn't worked on. It still goes back to the customer in its bag.";
