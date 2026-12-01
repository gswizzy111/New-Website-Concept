import { ORDER_STATUSES } from "@/lib/constants";

/**
 * A new payment link for an order (the owner, Nov 28 2026: "make it so I can
 * send the customer another payment link if canceled by mistake"). Pure
 * helpers, safe in the browser: which orders can take one, how much it
 * charges, which status a paid link gives back, and the Stripe metadata that
 * identifies the link's checkout to the webhook. The server side is
 * lib/payment-links.ts; the webhook branch is handleRepay in
 * app/api/webhooks/stripe/route.ts; the table is order_payment_links
 * (supabase/migrations/20261128_order_payment_links.sql).
 *
 * Two kinds of order can take a link:
 * - "refunded": paid, then refunded in full (lib/refunds.ts made it cancelled +
 *   refunded). The link's payment is recorded like added cards or an upgrade:
 *   it is added to orders.total_cents and logged as a "payment_link_paid"
 *   event, so refunds split across it (lib/order-payments.ts) and the
 *   dashboard and reports count it on the day it was paid. The order gets the
 *   status it had before it was cancelled.
 * - "unpaid": never paid (its 60-minute Stripe checkout expired, or it was
 *   cancelled before paying). The link's payment is the order's own payment:
 *   the webhook runs the normal paid-checkout steps (gift card, prepaid label,
 *   confirmation email) and the order becomes Awaiting Cards.
 */

/** metadata.type of a payment link's Stripe Checkout session. */
export const REPAY_SESSION_TYPE = "order_repay";
/** Customer-visible order event for money a payment link brought back to a refunded order; the dashboard and reports count it like added cards. */
export const PAYMENT_LINK_PAID_EVENT = "payment_link_paid";
/** Staff-only notes about payment links (sent, replaced, paid). */
export const PAYMENT_LINK_NOTE_EVENT = "payment_link";
/** A link must charge more than $0.50 (Stripe's minimum is $0.50). */
export const REPAY_MIN_CENTS = 51;
/** How long a link works: Stripe's longest Checkout session, and its default. */
export const PAYMENT_LINK_HOURS = 24;

export type RepayKind = "refunded" | "unpaid";
export type PaymentLinkStatus = "created" | "paid" | "expired" | "void";

/** What a paid link can put a refunded order back to (every order status but Awaiting Payment and Cancelled). */
export const RESTORABLE_STATUSES = ["awaiting_cards", "received", "in_progress", "completed", "shipped_back", "delivered"] as const;
export type RestorableStatus = (typeof RESTORABLE_STATUSES)[number];

export const isRestorable = (s: unknown): s is RestorableStatus =>
  typeof s === "string" && (RESTORABLE_STATUSES as readonly string[]).includes(s);

export const statusLabelOf = (s: string) => ORDER_STATUSES[s as keyof typeof ORDER_STATUSES]?.label ?? s;

const UNPAID = new Set<string | null>([null, "pending", "failed"]);
export const isUnpaid = (paymentStatus: string | null | undefined) => UNPAID.has(paymentStatus ?? null);

/** Which kind of payment link the order can take, or null. */
export function repayKind(o: { status: string | null | undefined; payment_status: string | null | undefined }): RepayKind | null {
  if (o.status === "cancelled" && o.payment_status === "refunded") return "refunded";
  if (isUnpaid(o.payment_status) && (o.status === "awaiting_payment" || o.status === "cancelled")) return "unpaid";
  return null;
}

/**
 * What a link charges by default, and the most it may charge.
 * - unpaid: the order's total. orders.total_cents is already what Stripe was
 *   to charge: the checkout took the gift card off it (app/api/checkout,
 *   totalCents = before gift card - gift card) and holds the tip, and the
 *   webhook takes the gift card's part off its balance when the link is paid.
 * - refunded: what was refunded, net of anything still paid: the order's price
 *   (its total less earlier links' payments, which total_cents also holds)
 *   less what Stripe still holds on it. Never more than that, so a link can't
 *   charge more than the order total (tip included).
 * `refundedCents`: the larger of the order's refunded_cents and its refund
 * ledger (refundedSoFar in lib/refund-ledger.ts); `repaidCents`: earlier paid
 * links (repaidCentsFromEvents); `keptRefundsCents`: refunds of cards that
 * were refunded on their own and stay refunded (keptCardRefunds), which the
 * link doesn't charge again.
 */
export function repayAmounts(i: { kind: RepayKind; totalCents: number | null; refundedCents: number | null; repaidCents: number; keptRefundsCents?: number }): { defaultCents: number; maxCents: number } {
  const total = Math.max(0, i.totalCents ?? 0);
  if (i.kind === "unpaid") return { defaultCents: total, maxCents: total };
  const price = Math.max(0, total - Math.max(0, i.repaidCents));
  const stillPaid = Math.max(0, total - Math.max(0, i.refundedCents ?? 0));
  const owed = Math.max(0, price - stillPaid - Math.max(0, i.keptRefundsCents ?? 0));
  return { defaultCents: owed, maxCents: owed };
}

/**
 * Cards refunded on their own (lib/refunds.ts refundCard: status 'refunded',
 * each refund in the ledger with its card_id) stay refunded when a link brings
 * the order back: the ledger, the card's work gates and the backlog history
 * all say so, and undoing that would make them disagree. So the link leaves
 * their refunds out of what it charges, and an order whose every card was
 * refunded can't take a link (it would come back with nothing to work on).
 * `ledger`: live ledger refunds (succeeded, pending, requires action) by card.
 */
export function keptCardRefunds(
  cards: { id: string; status: string | null; refunded_cents: number | null }[],
  ledger: { card_id: string | null; amount_cents: number | null }[],
): { allRefunded: boolean; refundedCards: number; keptCents: number } {
  const refunded = cards.filter((c) => c.status === "refunded");
  let keptCents = 0;
  for (const c of refunded) {
    const inLedger = ledger.filter((r) => r.card_id === c.id).reduce((n, r) => n + (r.amount_cents ?? 0), 0);
    keptCents += Math.max(c.refunded_cents ?? 0, inLedger);
  }
  return { allRefunded: cards.length > 0 && refunded.length === cards.length, refundedCards: refunded.length, keptCents };
}

/**
 * An order whose checkout never reached the order row (the checkout saves the
 * Stripe session id only after Stripe made it) may still have an open
 * checkout until its 60 minutes (CHECKOUT_SESSION_MINUTES) are up. A link
 * then could be paid twice, so none is sent until this long after the order
 * was placed: the checkout's own hour plus a few minutes for the session to
 * have been made after the order.
 */
export const UNSAVED_CHECKOUT_GRACE_MINUTES = 5;
export function unsavedCheckoutOpenUntil(createdAt: string, checkoutMinutes: number): number {
  return Date.parse(createdAt) + (checkoutMinutes + UNSAVED_CHECKOUT_GRACE_MINUTES) * 60_000;
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Why an amount can't be charged, or null. */
export function repayAmountProblem(cents: unknown, maxCents: number): string | null {
  if (typeof cents !== "number" || !Number.isInteger(cents)) return "Enter the amount in dollars and cents.";
  if (cents < REPAY_MIN_CENTS) return "The amount must be more than $0.50.";
  if (cents > maxCents) return `The most this link can charge is ${usd(maxCents)}.`;
  return null;
}

/** "12.34", "$1,342.92" or "50" to cents; null if it isn't an amount. */
export function dollarsToCents(text: string): number | null {
  const t = text.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

// ── Status before the cancellation ───────────────────────────────────────────

export type StatusChange = { status: string; at: string };

/**
 * Status texts of the order history ('Status updated to: <label>' and the
 * auto-ship / delivered lines), read the way the dashboard reads them
 * (backlog_compute in 20261023_dashboard_metrics.sql).
 */
export function statusFromEventText(eventType: string, description: string | null | undefined): string | null {
  const d = description ?? "";
  if (eventType === "payment_received") return "awaiting_cards";
  if (eventType === "refund_issued") return null;
  if (eventType !== "status_updated") return null;
  const m = /^Status updated to: (.+?)(?: — .*)?$/.exec(d);
  if (m) {
    const found = Object.entries(ORDER_STATUSES).find(([, v]) => v.label === m[1].trim());
    if (found) return found[0];
  }
  if (/Shipped Back/i.test(d)) return "shipped_back";
  if (/^Marked Delivered/i.test(d)) return "delivered";
  return null;
}

/**
 * The order's status history: backlog_events order_status rows (every change
 * since Oct 23, 2026, written by a trigger) and, for older orders, the
 * history's status lines. A full refund (refund_issued) marks a cancellation,
 * since the refund changes the status without a status line.
 */
export function statusHistory(
  backlog: { status: string | null; at: string | null }[],
  events: { event_type: string; description: string | null; created_at: string | null; full_refund?: boolean }[],
): StatusChange[] {
  const out: StatusChange[] = [];
  for (const b of backlog) if (b.status && b.at) out.push({ status: b.status, at: b.at });
  for (const e of events) {
    if (!e.created_at) continue;
    if (e.event_type === "refund_issued") {
      if (e.full_refund) out.push({ status: "cancelled", at: e.created_at });
      continue;
    }
    const s = statusFromEventText(e.event_type, e.description);
    if (s) out.push({ status: s, at: e.created_at });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * The status a paid link gives the order: for an unpaid order, Awaiting Cards
 * (as a normal paid checkout does); for a refunded one, the last status it had
 * before its latest cancellation, else Awaiting Cards.
 */
export function restoreStatusFor(kind: RepayKind, history: StatusChange[]): RestorableStatus {
  if (kind === "unpaid") return "awaiting_cards";
  const sorted = [...history].filter((h) => !Number.isNaN(Date.parse(h.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let lastCancel = -1;
  sorted.forEach((h, i) => { if (h.status === "cancelled") lastCancel = i; });
  const before = lastCancel >= 0 ? sorted.slice(0, lastCancel) : sorted;
  for (let i = before.length - 1; i >= 0; i--) {
    if (isRestorable(before[i].status)) return before[i].status as RestorableStatus;
  }
  return "awaiting_cards";
}

// ── Stripe metadata ──────────────────────────────────────────────────────────

export type RepayMeta = {
  orderId: string;
  orderNumber: string;
  linkId: string;
  amountCents: number;
  kind: RepayKind;
  restoreStatus: RestorableStatus;
};

/**
 * The unpaid order's own checkout keys the webhook's paid-order steps read
 * (paidOrderPayload and fulfilPaidOrder in the webhook), copied from its
 * expired Stripe session so the link's payment is fulfilled the same way.
 */
export const REPAY_COPIED_KEYS = [
  "service_type", "shipping_rate_object_id", "is_international", "gift_card_id", "gift_card_discount_cents",
  "insurance_declared_value_cents", "insurance_type", "add_signature_confirmation", "slab_crack_count",
  "pregrade_count", "instagram_feature", "loyalty_discount_percent", "bulk_discount_percent",
  // One package back per tier (app/api/checkout/route.ts): the confirmation
  // email's packages sentence (fulfilPaidOrder). The amount is the order's
  // total, which already holds them; nothing here charges for them. Or
  // everything together in one package (return_ship_mode, return_tiers).
  "return_shipments", "return_bags", "return_ship_mode", "return_tiers",
] as const;

/**
 * The checkout keys to copy from the order's own (expired) session. A gift
 * card whose balance that session already took is left out, so it can't be
 * taken twice. Without a session (a checkout that never reached Stripe) only a
 * prep order's service type is known.
 */
export function copiedCheckoutKeys(
  original: Record<string, string> | null | undefined,
  { giftCardTaken, isPrep }: { giftCardTaken: boolean; isPrep: boolean },
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of REPAY_COPIED_KEYS) {
    const v = original?.[key];
    if (typeof v === "string" && v !== "" && v.length <= 500) out[key] = v;
  }
  if (giftCardTaken) {
    delete out.gift_card_id;
    delete out.gift_card_discount_cents;
  }
  if (!original && isPrep) out.service_type = "prep";
  return out;
}

/** The payment link's Stripe metadata (on the session; `base` is copiedCheckoutKeys for an unpaid order). */
export function repayMetadata(m: RepayMeta, base: Record<string, string> = {}): Record<string, string> {
  return {
    ...base,
    type: REPAY_SESSION_TYPE,
    order_id: m.orderId,
    order_number: m.orderNumber,
    repay_link_id: m.linkId,
    repay_amount_cents: String(m.amountCents),
    repay_kind: m.kind,
    repay_restore_status: m.restoreStatus,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A payment link's metadata, checked; null if anything is missing or wrong. */
export function parseRepayMetadata(md: Record<string, string> | null | undefined): RepayMeta | null {
  if (!md || md.type !== REPAY_SESSION_TYPE) return null;
  const orderId = md.order_id ?? "";
  const linkId = md.repay_link_id ?? "";
  if (!UUID.test(orderId) || !UUID.test(linkId)) return null;
  if (!/^\d+$/.test(md.repay_amount_cents ?? "")) return null;
  const amountCents = Number(md.repay_amount_cents);
  if (!Number.isSafeInteger(amountCents) || amountCents < REPAY_MIN_CENTS) return null;
  const kind = md.repay_kind;
  if (kind !== "refunded" && kind !== "unpaid") return null;
  const restoreStatus = md.repay_restore_status;
  if (!isRestorable(restoreStatus)) return null;
  if (kind === "unpaid" && restoreStatus !== "awaiting_cards") return null;
  return { orderId, orderNumber: md.order_number ?? "", linkId, amountCents, kind, restoreStatus };
}

// ── What the webhook does with a paid link ───────────────────────────────────

export type RepayLinkRow = {
  id: string;
  order_id: string;
  stripe_session_id: string;
  amount_cents: number;
  status: PaymentLinkStatus | string;
};

export type RepayOrderState = { status: string | null; payment_status: string | null };

export type RepayDecision =
  /** A refunded order, still cancelled and refunded: mark it paid, give its status back, add the payment to its total. */
  | { action: "restore" }
  /** An unpaid order, still unpaid: the normal paid-checkout steps. keepStatus: it is no longer Awaiting Payment or Cancelled (changed by hand), so its status stays. */
  | { action: "first_payment"; keepStatus: boolean }
  /** The order was paid again some other way first: the money is recorded on it (so it can be refunded) and the admin is told. */
  | { action: "extra_payment"; why: string }
  /** This link's payment is already recorded. */
  | { action: "already_recorded" }
  /** The session can't be matched to a link this site made: nothing is recorded, the admin is told. */
  | { action: "reject"; why: string };

/**
 * Decides a paid payment link session. Only a session whose saved link
 * (order_payment_links, written when the admin sent it) names the same
 * session, order, link and amount as its metadata, and whose Stripe amount
 * matches, can change an order; anything else is rejected.
 */
export function decideRepay(input: {
  meta: RepayMeta;
  session: { id: string; amount_total: number | null; currency: string | null; mode: string | null; payment_status: string | null };
  link: RepayLinkRow | null;
  order: RepayOrderState | null;
  /** An order event already names this session (the payment was recorded, even if the link row wasn't updated). */
  recordedInHistory: boolean;
}): RepayDecision {
  const { meta, session, link, order } = input;
  if (session.mode !== "payment") return { action: "reject", why: `the session's mode is ${session.mode ?? "unknown"}, not payment` };
  if (session.payment_status !== "paid") return { action: "reject", why: `the session's payment status is ${session.payment_status ?? "unknown"}` };
  if ((session.currency ?? "").toLowerCase() !== "usd") return { action: "reject", why: `the session was paid in ${session.currency ?? "an unknown currency"}` };
  if (session.amount_total !== meta.amountCents) {
    return { action: "reject", why: `Stripe took ${usd(session.amount_total ?? 0)} but the link was for ${usd(meta.amountCents)}` };
  }
  if (!link) return { action: "reject", why: "this site has no record of the payment link (order_payment_links)" };
  if (link.stripe_session_id !== session.id || link.id !== meta.linkId || link.order_id !== meta.orderId || link.amount_cents !== meta.amountCents) {
    return { action: "reject", why: "the saved payment link doesn't match the session's order, link or amount" };
  }
  if (link.status === "paid" || input.recordedInHistory) return { action: "already_recorded" };
  if (!order) return { action: "reject", why: "the order no longer exists" };
  const state = `${order.status ?? "no status"}, payment ${order.payment_status ?? "none"}`;
  if (meta.kind === "refunded") {
    if (order.status === "cancelled" && order.payment_status === "refunded") return { action: "restore" };
    return { action: "extra_payment", why: `the order was no longer cancelled and refunded (${state}) when this payment arrived` };
  }
  if (isUnpaid(order.payment_status)) {
    return { action: "first_payment", keepStatus: order.status !== "awaiting_payment" && order.status !== "cancelled" };
  }
  return { action: "extra_payment", why: `the order was already paid (${state}) when this payment arrived` };
}

// ── Reading paid links back ──────────────────────────────────────────────────

/** The amount in an event's description ("... $12.34 ..."), as the dashboard reads it (first "$"). */
export function amountInText(description: string | null | undefined): number {
  const m = description?.match(/\$([0-9,]+\.[0-9]{2})/);
  return m ? Math.round(parseFloat(m[1].replace(/,/g, "")) * 100) : 0;
}

/**
 * What payment links brought back to refunded orders, from the order's
 * "payment_link_paid" events: in total_cents, but not part of what the order
 * costs, so pages that show the order's total take it off.
 */
export function repaidCentsFromEvents(events: { event_type: string; description?: string | null; metadata?: unknown }[] | null | undefined): number {
  let sum = 0;
  for (const e of events ?? []) {
    if (e.event_type !== PAYMENT_LINK_PAID_EVENT) continue;
    // The dashboard counts the amount in the text, so that's what counts here too
    sum += amountInText(e.description);
  }
  return sum;
}

/** A link's status as the admin should read it: an unpaid link past its expiry is expired. */
export function effectiveLinkStatus(link: { status: string; expires_at: string | null }, now = Date.now()): PaymentLinkStatus {
  if (link.status === "created" && link.expires_at && Date.parse(link.expires_at) <= now) return "expired";
  return (["created", "paid", "expired", "void"].includes(link.status) ? link.status : "void") as PaymentLinkStatus;
}

/** How the order number reads in a customer email and on the Stripe line: "CD-2434" (older numeric numbers: "R1234"). */
export function orderLabel(orderNumber: string | number | null | undefined): string {
  const n = String(orderNumber ?? "").trim();
  return /^\d+$/.test(n) ? `R${n}` : n;
}
