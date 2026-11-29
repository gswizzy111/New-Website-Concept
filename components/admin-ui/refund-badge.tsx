import { REFUND_BADGE_CLASSES, refundBadge, type RefundBadgeInput } from "@/lib/order-refund-badge";
import { cardRefundBadge, type CardRefundInput } from "@/lib/card-refund-badge";

/**
 * An order's refund badge in an admin list ("Refunded", "Partly refunded $X",
 * "Cancelled", "Cancelled · refunded"; lib/order-refund-badge.ts), or nothing.
 * One line, so in a wrapping row it moves down whole and stays readable at
 * phone width. Lists that show the status pill show this instead of it for a
 * cancelled order (refundBadgeShowsStatus).
 */
export function RefundBadge({ className = "", ...input }: RefundBadgeInput & { className?: string }) {
  const badge = refundBadge(input);
  if (!badge) return null;
  return (
    <span
      data-refund-badge={badge.tone}
      className={`inline-block text-xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${REFUND_BADGE_CLASSES[badge.tone]} ${className}`}
    >
      {badge.label}
    </span>
  );
}

/**
 * One card's refund pill, in the order badge's look and colours
 * (lib/card-refund-badge.ts): "Refunded" (red) or "Partly refunded $X"
 * (amber), or nothing. The order page's card list shows it where the done
 * toggle sits.
 */
export function CardRefundBadge({ card, className = "" }: { card: CardRefundInput; className?: string }) {
  const badge = cardRefundBadge(card);
  if (!badge) return null;
  return (
    <span
      data-card-refund-badge={badge.tone}
      className={`inline-block text-xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${REFUND_BADGE_CLASSES[badge.tone]} ${className}`}
    >
      {badge.label}
    </span>
  );
}
