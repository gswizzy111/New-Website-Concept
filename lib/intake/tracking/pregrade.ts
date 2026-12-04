import type { TrackCardPregrade, TrackOrderPregrade } from "@/lib/intake/tracking/types";

/**
 * Pre-grades on the Scan page and the scan landing (owner, Dec 1 2026: "when
 * I pull up the scan page and scan on an order I need to be able to see if it
 * needs a pregrade"). Pure: no database, safe in client components and tests.
 *
 * The data (lib/pregrade.ts): a card the customer paid a pre-grade for is
 * flagged `cards.pregrade_selected` (at checkout, or marked by staff on the
 * order page); it is done once `pregrade_submitted_at` is set (the admin
 * pre-grade route also writes `pregrade_result` and an order_events
 * "pregrade_submitted" line). Older orders have only the count on their
 * service line (`order_services` 'pregrade' / 'pre_grade_assessment',
 * quantity N) and no card flagged: the order page says "Mark which cards
 * below", and here the list says "This order paid for N pre-grades: check
 * which cards."
 *
 * Nothing here changes a card, an order or a flow: it only words what was read.
 */

/** What a card's pre-grade columns read (lib/pregrade.ts PregradeFlags, plus the result). */
export type PregradeCardRow = {
  pregrade_selected?: boolean | null;
  pregrade_submitted_at?: string | null;
  pregrade_result?: string | null;
  status?: string | null;
};

/** The card columns the Scan page also reads for this (only its reads: loadOrdersContext `pregrade`). */
export const TRACK_CARD_PREGRADE_COLUMNS = "pregrade_selected, pregrade_result, pregrade_submitted_at";

/**
 * One card's pre-grade: "done" once it was submitted (with its result, when
 * one was given), "needed" when it was paid for (flagged) and not done yet,
 * else null (no pre-grade on this card). A refunded card is never "needed":
 * it isn't worked on (a pre-grade already submitted still says "done").
 */
export function cardPregrade(card: PregradeCardRow): TrackCardPregrade | null {
  if (card.pregrade_submitted_at) {
    const result = typeof card.pregrade_result === "string" && card.pregrade_result.trim() ? card.pregrade_result.trim() : null;
    return { status: "done", result };
  }
  if (card.pregrade_selected && card.status !== "refunded") return { status: "needed", result: null };
  return null;
}

/**
 * An order's pre-grades, counted as the order page counts them (lib/pregrade.ts
 * pregradeCount: owed = the larger of what was paid for and how many cards
 * are flagged; done = flagged cards submitted), plus how many cards are
 * marked. `paidFor`: the quantities of its pre-grade service lines; `cards`:
 * every card of the order. Null when the order has none.
 */
export function orderPregrade(paidFor: number, cards: readonly PregradeCardRow[]): TrackOrderPregrade | null {
  const marked = cards.filter((c) => c.pregrade_selected).length;
  const done = cards.filter((c) => c.pregrade_selected && c.pregrade_submitted_at).length;
  const owed = Math.max(Math.max(0, paidFor || 0), marked);
  return owed > 0 ? { owed, marked, done } : null;
}

/** Pre-grades paid for that no card is marked with yet (an older order: only the count). */
export function unmarkedPregrades(order: TrackOrderPregrade | null | undefined): number {
  return order ? Math.max(0, order.owed - order.marked) : 0;
}

// ─── Words ──────────────────────────────────────────────────────────────

/** The badge on a card that still needs its pre-grade. */
export const PREGRADE_BADGE = "PREGRADE";
/** The badge on a card whose pre-grade is done (with its result: pregradeBadgeText). */
export const PREGRADE_DONE_BADGE = "Pregrade done";

/** "PREGRADE", "Pregrade done", "Pregrade done · 9"; null: no pre-grade on the card. */
export function pregradeBadgeText(p: TrackCardPregrade | null | undefined): string | null {
  if (!p) return null;
  if (p.status === "needed") return PREGRADE_BADGE;
  return p.result ? `${PREGRADE_DONE_BADGE} · ${p.result}` : PREGRADE_DONE_BADGE;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "This order paid for 3 pre-grades: check which cards." */
export function pregradeBannerTitle(owed: number): string {
  return `This order paid for ${plural(owed, "pre-grade", "pre-grades")}: check which cards.`;
}

/** Under the banner: "1 of 3 done. Marked on 2 cards so far." (null: none marked yet). */
export function pregradeBannerSub(order: TrackOrderPregrade): string | null {
  const parts: string[] = [];
  if (order.done > 0) parts.push(`${order.done} of ${order.owed} done.`);
  if (order.marked > 0) parts.push(`Marked on ${plural(order.marked, "card", "cards")} so far.`);
  return parts.length ? parts.join(" ") : null;
}

/** The link under the banner: the order page is where staff mark which cards. */
export const PREGRADE_MARK_LINK = "Mark them on the order page";

/**
 * The heading's line for a list of cards: "2 cards need a pregrade", with
 * " · 1 done" when some are done; "Pregrade done on 2 cards" when every one
 * is done; null when no card in the list has one.
 */
export function pregradeHeadline(needed: number, done: number): string | null {
  if (needed > 0) return `${plural(needed, "card needs", "cards need")} a pregrade${done > 0 ? ` · ${done} done` : ""}`;
  if (done > 0) return `Pregrade done on ${plural(done, "card", "cards")}`;
  return null;
}

/** What a list of cards (a bag, an order) shows about pre-grades at its top. */
export type PregradeListView = {
  /** Cards in the list that still need their pre-grade. */
  needed: number;
  /** Cards in the list whose pre-grade is done. */
  done: number;
  /** pregradeHeadline: "2 cards need a pregrade"; null for none. */
  headline: string | null;
  /**
   * The order paid for pre-grades no card is marked with (an older order:
   * only the count): "This order paid for 3 pre-grades: check which cards.",
   * with how many are done and marked; null when every one is on a card.
   */
  banner: { title: string; sub: string | null; orderId: string | null } | null;
};

/**
 * The view model of a bag's or order's list: how many of its cards need a
 * pre-grade or have one done (the heading's line), and the order-level
 * banner when the order paid for more pre-grades than cards are marked.
 * `order`: the order's pre-grades (orderPregrade); `orderId` for the
 * banner's link to the order page.
 */
export function pregradeListView(
  cards: readonly { pregrade?: TrackCardPregrade | null }[],
  order: TrackOrderPregrade | null | undefined,
  orderId: string | null = null,
): PregradeListView {
  const needed = cards.filter((c) => c.pregrade?.status === "needed").length;
  const done = cards.filter((c) => c.pregrade?.status === "done").length;
  const banner = order && unmarkedPregrades(order) > 0
    ? { title: pregradeBannerTitle(order.owed), sub: pregradeBannerSub(order), orderId }
    : null;
  return { needed, done, headline: pregradeHeadline(needed, done), banner };
}

/**
 * The Scan page's list (cards from GET resolve, each carrying its order's
 * pre-grades in `orderPregrade`): pregradeListView with the order read off
 * the first card that has it (a bag's or order's cards share one order).
 */
export function cardsPregradeView(
  cards: readonly { pregrade?: TrackCardPregrade | null; orderPregrade?: TrackOrderPregrade | null; orderId?: string }[],
): PregradeListView {
  const withOrder = cards.find((c) => c.orderPregrade);
  return pregradeListView(cards, withOrder?.orderPregrade ?? null, withOrder?.orderId ?? null);
}

/** The order page, where staff mark which cards have the pre-grade (lib/pregrade.ts). */
export function orderPagePath(orderId: string): string {
  return `/admin/orders/${encodeURIComponent(orderId)}`;
}

// ─── Entering a pre-grade on the Scan page ──────────────────────────────
// (owner, Dec 4 2026: "can you make it so that in the scan page when I pull up
// a card that needs a pregrade I can enter the pregrade in the same scan
// page"). components/intake/scan/pregrade-entry.tsx posts to the order page's
// route (/api/admin/cards/[id]/pregrade, action "submit": saved, logged for the
// customer and emailed, exactly as the order page's "Submit Pre-Grade").

type EntryCard = { pregrade?: TrackCardPregrade | null; orderPregrade?: TrackOrderPregrade | null; refunded?: boolean; dng?: boolean };

/**
 * Whether the picked card offers "Enter pregrade": its pre-grade is still to
 * do, or (an older order: only the count paid for) it has none marked and its
 * order still has pre-grades no card is marked with. Never on a refunded or
 * DO NOT WORK / DNG card, and never once it is done (corrections stay on the
 * order page, with the notes).
 */
export function canEnterPregrade(card: EntryCard): boolean {
  if (card.refunded || card.dng) return false;
  if (card.pregrade) return card.pregrade.status === "needed";
  return unmarkedPregrades(card.orderPregrade) > 0;
}

export const PREGRADE_RESULT_MAX = 100;

/**
 * Why a typed estimated grade can't be sent, or null. A scanned code that
 * landed in the box (the scanner types into whatever box has focus) is
 * refused, so it never goes to a customer as their grade.
 */
export function pregradeResultProblem(text: string): string | null {
  const t = String(text ?? "").trim();
  if (!t) return "Enter the estimated grade.";
  if (t.length > PREGRADE_RESULT_MAX) return `Keep the grade under ${PREGRADE_RESULT_MAX} characters.`;
  if (/CD[-\s]?\d{3,}/i.test(t) || /LOC-/i.test(t)) return "That looks like a scanned code, not a grade.";
  return null;
}

/** The card as it is once its pre-grade was submitted (shown until it is read again). */
export function withPregradeDone<T extends EntryCard>(card: T, result: string): T {
  const wasMarked = !!card.pregrade;
  const o = card.orderPregrade;
  const marked = o ? o.marked + (wasMarked ? 0 : 1) : 0;
  return {
    ...card,
    pregrade: { status: "done", result: result.trim() || null },
    orderPregrade: o ? { owed: Math.max(o.owed, marked), marked, done: o.done + 1 } : o,
  };
}
