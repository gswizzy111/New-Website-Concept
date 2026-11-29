import { formatCurrency } from "@/lib/utils";

/**
 * The refund badge the admin order lists show beside an order's status
 * (owner: "make it show on the orders page when looking through that they
 * have been refunded"). Pure: safe in client components and tests.
 *
 * - "Refunded": the whole order was refunded (payment_status 'refunded', or
 *   refunds that reach its total).
 * - "Partly refunded $X": some of it was refunded ($X so far).
 * - "Cancelled": cancelled with nothing refunded.
 * - "Cancelled · refunded" / "Cancelled · partly refunded $X": cancelled and
 *   refunded, in full or in part.
 * - nothing: neither cancelled nor refunded.
 *
 * A cancelled order's badge says "Cancelled" itself, so a list that shows the
 * status pill shows the badge in its place for cancelled orders
 * (refundBadgeShowsStatus): one pill, never "Cancelled" twice.
 *
 * `refundedCents` is what has gone back so far: the refund ledger's live
 * refunds, else the order's own refunded_cents (lib/order-refund-totals.ts).
 */

export type RefundBadgeTone = "refunded" | "partial" | "cancelled";
export type RefundBadge = { label: string; tone: RefundBadgeTone };
export type RefundBadgeInput = {
  status: string | null | undefined;
  paymentStatus?: string | null;
  refundedCents?: number | null;
  totalCents?: number | null;
};

/** The badge colours, as the admin's other pills: refunded red, partly amber, cancelled grey. */
export const REFUND_BADGE_CLASSES: Record<RefundBadgeTone, string> = {
  refunded: "bg-red-100 text-red-700 ring-1 ring-inset ring-red-200",
  partial: "bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-200",
  // a shade darker than the grey tier and payment pills beside it (Silver, "stripe")
  cancelled: "bg-gray-200 text-gray-800 ring-1 ring-inset ring-gray-300",
};

const cents = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);

export function refundBadge({ status, paymentStatus, refundedCents, totalCents }: RefundBadgeInput): RefundBadge | null {
  const refunded = cents(refundedCents);
  const total = cents(totalCents);
  const full = paymentStatus === "refunded" || (refunded > 0 && refunded >= total);
  // (payment_status only allows pending/paid/refunded/failed; "partially_refunded" is read defensively)
  const partial = !full && (refunded > 0 || paymentStatus === "partially_refunded");
  const amount = refunded > 0 ? ` ${formatCurrency(refunded)}` : "";
  if (status === "cancelled") {
    if (full) return { label: "Cancelled · refunded", tone: "refunded" };
    if (partial) return { label: `Cancelled · partly refunded${amount}`, tone: "partial" };
    return { label: "Cancelled", tone: "cancelled" };
  }
  if (full) return { label: "Refunded", tone: "refunded" };
  if (partial) return { label: `Partly refunded${amount}`, tone: "partial" };
  return null;
}

/** True when the order's refund badge also says its status (a cancelled order): show the badge instead of the status pill. */
export function refundBadgeShowsStatus(status: string | null | undefined): boolean {
  return status === "cancelled";
}
