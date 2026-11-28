/**
 * Refunded orders still get their bag label (owner, Nov 28 2026: "can you
 * make it so i can still print baggy labels even if refunded"). An order is
 * sometimes refunded (by mistake, too) while its cards are still in the shop:
 * staff still need the bag label to keep those cards together and ship them
 * back. Pure: safe in client components and tests.
 *
 * - "Print labels" / "Print baggy label" (lib/intake/prepare-labels.ts) bags
 *   every card of a refunded order that is here (not flagged awaiting_arrival),
 *   refunded cards included, through the Historical Order Setup's guarded fills
 *   (lib/intake/migration.ts, `refundedOrder`): no status change, no customer
 *   email, no stage events, no awaiting flags, never through Receiving.
 * - Its bag labels (lib/intake/labels/data.ts) list every card in the bag,
 *   refunded ones too, and print REFUNDED_MARK beside the tier
 *   (lib/intake/labels/layout.ts).
 * - It stays out of the work: the backlog never counts a cancelled order or a
 *   refunded card (backlog_now), the Bags board leaves it out (its bags have
 *   no live card), and bagging writes nothing the backlog triggers log.
 *
 * An order cancelled WITHOUT a refund, and one awaiting payment, still get no
 * labels.
 */

/**
 * A refunded order, for labels: its payment was refunded (a full refund also
 * sets the status to 'cancelled', lib/refunds.ts), or every card on it was
 * refunded (card by card, while something else, such as shipping, was kept).
 */
export function isRefundedOrder(
  order: { payment_status?: string | null },
  cards: readonly { status?: string | null }[],
): boolean {
  if (order.payment_status === "refunded") return true;
  return cards.length > 0 && cards.every((c) => c.status === "refunded");
}

/** What a refunded order's bag label says beside the tier. */
export const REFUNDED_MARK = "REFUNDED";

/** The note "Print labels" shows for a refunded order (PreparePlan.reason). */
export const REFUNDED_LABELS_NOTE = "Refunded order: its labels list every card here, refunded ones too, and say REFUNDED.";
