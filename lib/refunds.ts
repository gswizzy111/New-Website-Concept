import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { resend, fromEmail, businessName } from "@/lib/resend";
import { refundEmailHtml } from "@/lib/refund-email";
import { escapeHtml } from "@/lib/card-inquiries";
import { cardGate, gateFacts, nonRefundableText, type GateCard } from "@/lib/work-gates";
import { recordRefund, refundedSoFar, shippingPartOf } from "@/lib/refund-ledger";
import {
  catchUpRefunds, orderPayments, planRefund, refundAcrossPayments, refundableCents, refundHistory, unloggedRefunds,
  type OrderPayment, type RefundHistory,
} from "@/lib/order-payments";
import { loadCardAmounts, loadRefundFacts } from "@/lib/refund-facts";
import { quoteRefund, reasonLabel, splitShippingPart, usd, type OrderOutcome, type RefundChoice } from "@/lib/refund-options";
import { setOrderStatus } from "@/lib/order-status";

/**
 * Restoration and prep refunds through Stripe: the order Refund button
 * (/api/admin/orders/[id]/refund), a card's refund (/api/admin/cards/[id]/refund)
 * and an approved support refund request (/api/admin/refund-requests/[id]) all
 * run these, so every refund is recorded the same way: the refund ledger, the
 * order's refunded_cents and status, an activity entry and, if asked, the
 * customer email. `by` is the admin who issued it.
 *
 * The money comes back from the order's payments, the original checkout
 * first, then any add-cards or upgrade payments (lib/order-payments.ts).
 * `requestId` (one per admin click, or one per refund request and card) is the
 * Stripe idempotency key and is stamped on each refund, so a retry of the same
 * request finds what its earlier try refunded and refunds only the rest, and
 * logs and emails only what wasn't logged. Refunds Stripe holds that the
 * records lack are recorded first and the refund stops with 409.
 */
type Admin = ReturnType<typeof createAdminClient>;

export type RefundResult =
  | {
    ok: true;
    /** The Stripe refund IDs, comma separated (one per payment refunded). */
    refundId: string;
    refundIds: string[];
    amountCents: number;
    newRefundedCents: number;
    isFullRefund: boolean;
    /** The customer email was asked for and Resend refused it. */
    emailFailed: boolean;
    /** Refunded by this call and logged now (a retry's earlier refunds were logged by its earlier try). */
    freshCents: number;
    /** The order was cancelled by this refund (its outcome "cancel", or a full refund before outcomes). */
    cancelled: boolean;
  }
  | {
    ok: false;
    error: string;
    status: number;
    /** Some of the money went back before Stripe failed: it is recorded, and this is what went. */
    partial?: { amountCents: number; refundIds: string[] };
  };

const fail = (error: string, status: number): RefundResult => ({ ok: false, error, status });

/** The reason the customer is told (lib/refund-options.ts REFUND_REASONS), stamped on the Stripe refunds. */
export type RefundWhy = { code: string; sentence: string };

// Stripe allows 500 characters in a metadata value
const metaText = (s: string) => (s.length > 480 ? `${s.slice(0, 479)}…` : s);

/** The Stripe metadata naming the reason: its code and the sentence the customer read. */
function whyMetadata(why: RefundWhy | undefined): Record<string, string> {
  return why ? { refund_reason: why.code, customer_reason: metaText(why.sentence) } : {};
}

/** The staff-side reason on the refund: the reason picked, then the staff note. */
const staffReason = (why: RefundWhy | undefined, note: string | undefined) =>
  [why ? reasonLabel(why.code) : null, note?.trim() || null].filter(Boolean).join(" · ");

/**
 * Cancel an order after (or without) a refund, as the status buttons do
 * (lib/order-status.ts: the order, the customer-visible "Status updated to:
 * Cancelled" line, the customer email only when asked). An order whose money
 * has all gone back is marked refunded too (payment links can then bring it
 * back, lib/payment-links.ts); one with money still paid stays paid.
 */
export async function cancelOrderAfterRefund(
  admin: Admin,
  orderId: string,
  { emailCustomer = false, by }: { emailCustomer?: boolean; by: string | null },
): Promise<{ ok: true; changed: boolean; emailFailed: boolean } | { ok: false; error: string; status: number }> {
  const { data: order, error } = await admin.from("orders").select("id, status, payment_status, total_cents, refunded_cents").eq("id", orderId).single();
  if (error || !order) return { ok: false, error: `Couldn't read the order (${error?.message ?? "no data"}).`, status: 502 };
  let changed = false;
  let emailFailed = false;
  if (order.status !== "cancelled") {
    const r = await setOrderStatus({ orderId, status: "cancelled", by, ...(emailCustomer ? {} : { customerEmail: false as const }) }, admin);
    if (!r.ok) return { ok: false, error: r.error, status: r.httpStatus };
    changed = true;
    emailFailed = !!r.emailFailed;
  }
  const refunded = await refundedSoFar(admin, orderId, order.refunded_cents as number | null);
  if (order.payment_status === "paid" && (order.total_cents ?? 0) > 0 && refunded >= (order.total_cents ?? 0)) {
    const { error: payErr } = await admin.from("orders").update({ payment_status: "refunded" }).eq("id", orderId);
    if (payErr) console.error("[refund] payment status not set to refunded:", payErr.message, "order:", orderId);
  }
  return { ok: true, changed, emailFailed };
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function kindOf(tier: string | null) {
  return tier === "prep" || tier === "prep_standard" ? "prep" : "restoration";
}

const caughtUpError = (total: number) =>
  `This order has ${dollars(total)} refunded in all, more than was recorded here. It's recorded now. Reload the page and check the balance before refunding again.`;

/** The admin's page showed a different refunded total than the records now hold. */
const staleText = (nowCents: number, seenCents: number) =>
  `This order's refunds changed since the page loaded: ${dollars(nowCents)} has gone back, the page showed ${dollars(seenCents)}. Nothing was refunded. Reload the page and check before refunding.`;

/** After part of a refund went through: finish it with the same tap, so nothing goes back twice and the customer hears about all of it. */
const finishText = (made: number, asked: number, why: string) =>
  `Refunded ${dollars(made)} of ${dollars(asked)}. The rest failed: ${why}. Press Confirm again without reloading the page: that finishes this same refund (what went back isn't refunded again) and the customer is told about all of it.`;

/**
 * A cancelled order whose money has all gone back is marked refunded (the
 * payment status payment links and tier slots read), whichever refund got it
 * there: a refund that keeps a cancelled order cancelled, a card's.
 */
export async function markRefundedIfCancelled(admin: Admin, orderId: string): Promise<void> {
  const { data: order, error } = await admin.from("orders").select("status, payment_status, total_cents, refunded_cents").eq("id", orderId).single();
  if (error || !order) {
    console.error("[refund] could not check the payment status:", error?.message, "order:", orderId);
    return;
  }
  if (order.status !== "cancelled" || order.payment_status !== "paid" || (order.total_cents ?? 0) <= 0) return;
  const refunded = await refundedSoFar(admin, orderId, order.refunded_cents as number | null);
  if (refunded < (order.total_cents ?? 0)) return;
  const { error: payErr } = await admin.from("orders").update({ payment_status: "refunded" }).eq("id", orderId).eq("status", "cancelled");
  if (payErr) console.error("[refund] payment status not set to refunded:", payErr.message, "order:", orderId);
}

/** Sends the refund email; true when it failed. */
async function sendRefundEmail(to: string, orderNumber: unknown, html: string, tag: string): Promise<boolean> {
  try {
    const { error } = await resend.emails.send({
      from: fromEmail,
      to,
      subject: `Your refund from ${businessName} — Order #${orderNumber}`,
      html,
    });
    if (error) {
      console.error(tag, error.message);
      return true;
    }
    return false;
  } catch (e) {
    console.error(tag, e);
    return true;
  }
}

/** A refund of `amountCents` (or everything left) on an order. */
export async function refundOrder(
  admin: Admin,
  orderId: string,
  opts: {
    amountCents?: number;
    reason?: string;
    sendEmail?: boolean;
    customerMessage?: string;
    requestId?: string | null;
    /**
     * The "Refund or cancel" panel's choice (lib/refund-options.ts): the server
     * works out the amount (full, minus shipping & handling, or a custom one)
     * and the shipping part stamped on each refund. Without it, `amountCents`
     * (or everything left), as before.
     */
    choice?: RefundChoice & { kind: "full" | "minus_shipping" | "partial" };
    /** The amount the admin confirmed: refused (nothing refunded) when it is no longer what the choice gives. */
    expectedCents?: number;
    /** cancel: the order is cancelled once the refund went through; keep: only the money. Without it, a full refund cancels (as before). */
    outcome?: OrderOutcome;
    /** The reason the customer is told. */
    why?: RefundWhy;
    /**
     * What the admin's page showed as refunded (RefundFacts.refundedCents).
     * Amounts are read relative to it: a page loaded after an earlier,
     * unfinished try of this same request counts that try's refunds as
     * refunded, one that wasn't reloaded doesn't. Anything else changed: 409.
     */
    seenRefundedCents?: number;
  },
  by: string,
): Promise<RefundResult> {
  const { data: order, error: orderErr } = await admin
    .from("orders")
    .select("id, order_number, status, total_cents, stripe_session_id, stripe_payment_intent_id, payment_status, refunded_cents, restoration_tier, customer_name, customer_email, created_at, shipping_cents, inbound_method, add_signature_confirmation, insurance_declared_value_cents, insurance_type")
    .eq("id", orderId)
    .single();

  if (orderErr || !order) {
    console.error("[refund] order lookup failed:", orderErr?.message, "id:", orderId);
    return fail(`Order not found (${orderErr?.message ?? "no data"})`, 404);
  }
  // A retried request may already have refunded (and cancelled) it all: its refund history decides
  const paid = order.payment_status === "paid" || order.payment_status === "partially_refunded"
    || (!!opts.requestId && order.payment_status === "refunded");
  if (!paid) {
    return fail("Order has not been paid", 400);
  }
  if (!order.stripe_session_id) return fail("No Stripe session on this order", 400);

  // The original checkout and any add-cards or upgrade payments (separate Stripe payments)
  let payments: OrderPayment[];
  try {
    payments = await orderPayments(order, admin);
  } catch (e) {
    console.error("Stripe payment lookup failed:", e);
    return fail("Could not retrieve Stripe payment. Check the session ID.", 502);
  }
  if (payments.length === 0) {
    return fail("No payment intent found on this Stripe session (subscription orders use a different flow)", 400);
  }

  const kind = kindOf(order.restoration_tier as string | null);

  // What was refunded before, and what this same request already refunded on an earlier try
  const requestId = opts.requestId ?? null;
  let history: RefundHistory;
  try {
    history = await refundHistory(admin, { orderId, orderRecordedCents: order.refunded_cents as number | null }, payments, requestId);
  } catch (e) {
    console.error("[refund] refund history lookup failed:", e instanceof Error ? e.message : e, "order:", orderId);
    return fail("Could not check the refunds already made. Nothing was refunded. Try again.", 502);
  }
  // Refunds the records missed (a request that timed out before saving, the Stripe Dashboard): catch up, then stop
  if (history.unrecorded.length || history.ledgerAhead) {
    const total = await catchUpRefunds(admin, { orderId, orderRecordedCents: order.refunded_cents as number | null, kind }, history.unrecorded);
    return fail(caughtUpError(total), 409);
  }

  // Partial refunds made before the ledger existed may be missing from refunded_cents
  const alreadyRefunded = history.orderRefundedBefore;
  const maxRefundable = (order.total_cents as number) - alreadyRefunded;
  if (maxRefundable <= 0) return fail("Order is already fully refunded", 400);

  // The admin's view: before this request (the same page, retried), or with this request's
  // recorded earlier refunds in it (a page loaded after them). Anything else: it changed
  let seenPrior = 0;
  if (opts.seenRefundedCents != null && opts.seenRefundedCents !== alreadyRefunded) {
    if (history.priorInOrderCents > 0 && opts.seenRefundedCents === alreadyRefunded + history.priorInOrderCents) seenPrior = history.priorInOrderCents;
    else return fail(staleText(alreadyRefunded + history.priorInOrderCents, opts.seenRefundedCents), 409);
  }

  // The panel's choice: its amount and shipping part, from what the admin's page showed as refunded.
  // This request's whole amount adds the earlier refunds that page already counted
  let refundAmount = opts.amountCents != null ? opts.amountCents + seenPrior : maxRefundable;
  let shippingPart: number | null = null;
  let keptCents = 0;
  if (opts.choice) {
    let facts;
    try {
      facts = await loadRefundFacts(admin, order, {
        exclude: seenPrior > 0 ? new Set<string>() : new Set(history.prior.map((r) => r.id)),
        refundedCents: alreadyRefunded + seenPrior,
      });
    } catch (e) {
      console.error("[refund] order charges unreadable:", e instanceof Error ? e.message : e, "order:", orderId);
      return fail("Could not read the order's charges. Nothing was refunded. Try again.", 502);
    }
    const quote = quoteRefund(facts, opts.choice);
    if (quote.problem) return fail(quote.problem, 400);
    if (opts.expectedCents != null && opts.expectedCents !== quote.amountCents) {
      return fail(`The refund is now ${dollars(quote.amountCents)} (it was ${dollars(opts.expectedCents)} when you checked it): the order changed. Nothing was refunded. Reload the page and check it again.`, 409);
    }
    refundAmount = seenPrior + quote.amountCents;
    shippingPart = quote.shippingPartCents;
    keptCents = quote.keptCents;
  } else if (opts.expectedCents != null && opts.expectedCents !== refundAmount - seenPrior) {
    return fail(`The refund is now ${dollars(refundAmount - seenPrior)} (it was ${dollars(opts.expectedCents)} when you checked it): the order changed. Nothing was refunded. Reload the page and check it again.`, 409);
  }
  if (refundAmount > maxRefundable) {
    return fail(`Cannot refund more than ${maxRefundable / 100} (remaining balance)`, 400);
  }

  // A retried request refunds only what its earlier try didn't
  const toRefund = Math.max(0, refundAmount - history.priorCents);
  const plan = toRefund > 0 ? planRefund(payments, toRefund) : [];
  if (!plan) {
    return fail(
      `Stripe can refund only ${dollars(refundableCents(payments))} more through the payments found for this order. Refund up to that here, and anything else from the Stripe Dashboard.`,
      400,
    );
  }
  // Each Stripe refund carries its share of the shipping part. The quote's part is the new amount's
  // when the page counted the earlier try's refunds; otherwise the whole request's, less theirs
  const steps = shippingPart == null ? plan : (() => {
    const priorShipping = seenPrior > 0 ? 0 : history.prior.reduce((s, r) => s + (shippingPartOf(r) ?? 0), 0);
    const parts = splitShippingPart(plan.map((p) => p.amountCents), Math.max(0, shippingPart - priorShipping));
    return plan.map((p, i) => ({ ...p, metadata: { shipping_cents: String(parts[i]) } }));
  })();

  const { refunds: made, error: stripeError } = steps.length
    ? await refundAcrossPayments(steps, {
      metadata: {
        order_id: orderId,
        order_number: String(order.order_number),
        admin_reason: opts.choice || opts.why ? staffReason(opts.why, opts.reason) : opts.reason ?? "",
        ...(opts.choice ? { refund_kind: opts.choice.kind } : {}),
        ...whyMetadata(opts.why),
      },
      requestKey: requestId,
    })
    : { refunds: [] as Stripe.Refund[], error: null };
  const refunds = [...history.prior, ...made];
  if (refunds.length === 0) return fail(stripeError ?? "Stripe refund failed", 502);

  // Saving is idempotent (one ledger row per Stripe refund), so a retry saves anything its earlier try didn't
  for (const r of refunds) {
    await recordRefund(admin, r, { orderId, kind }, by);
  }

  const totalThisRequest = refunds.reduce((s, r) => s + r.amount, 0);
  const newRefundedCents = alreadyRefunded + totalThisRequest;
  const isFullRefund = newRefundedCents >= (order.total_cents as number);

  // A partial refund leaves the order paid (payment_status allows only pending/paid/refunded/failed).
  // Without an outcome a full refund cancels, as before; with one, the outcome decides (below)
  const legacyCancel = !opts.outcome && isFullRefund;
  const { error: updateErr } = await admin
    .from("orders")
    .update({
      refunded_cents: newRefundedCents,
      ...(legacyCancel ? { status: "cancelled", payment_status: "refunded" } : {}),
    })
    .eq("id", orderId);
  if (updateErr) console.error("[refund] order update failed:", updateErr.message, "order:", orderId);

  // Cancelled once the whole refund went through (a part that failed is retried first)
  let cancelled = legacyCancel;
  if (opts.outcome === "cancel" && !stripeError) {
    const c = await cancelOrderAfterRefund(admin, orderId, { by });
    if (c.ok) cancelled = true;
    else console.error("[refund] the order was refunded but not cancelled:", c.error, "order:", orderId);
  }
  // A cancelled order whose money has all gone back is refunded, whatever the outcome picked
  if (opts.outcome && isFullRefund) await markRefundedIfCancelled(admin, orderId);

  // Logged and emailed once: a retry adds only refunds its earlier try didn't log
  const fresh = await unloggedRefunds(admin, orderId, history.prior, made);
  const refundedNow = fresh.reduce((s, r) => s + r.amount, 0);
  if (fresh.length) {
    const kindNote = opts.choice?.kind === "full" ? " (full refund)"
      : opts.choice?.kind === "minus_shipping" ? ` (minus shipping & handling: ${usd(keptCents)} kept)`
      : opts.choice?.kind === "partial" ? " (partial refund)" : "";
    const note = opts.choice || opts.why ? staffReason(opts.why, opts.reason) : opts.reason ?? "";
    const { error: eventErr } = await admin.from("order_events").insert({
      order_id: orderId,
      event_type: "refund_issued",
      description: `Refund of $${(refundedNow / 100).toFixed(2)} issued by ${by}${kindNote}${note ? ` — ${note}` : ""}${cancelled && opts.outcome === "cancel" ? ". Order cancelled" : ""}. Stripe refund ID${fresh.length > 1 ? "s" : ""}: ${fresh.map((r) => r.id).join(", ")}`,
      is_customer_visible: false,
      created_by: by,
      ...(opts.choice ? {
        metadata: {
          request_id: requestId, refund_kind: opts.choice.kind, outcome: opts.outcome ?? null, kept_cents: keptCents,
          shipping_cents: shippingPart, reason_code: opts.why?.code ?? null, customer_reason: opts.why?.sentence ?? null,
          stripe_refund_ids: fresh.map((r) => r.id),
        },
      } : {}),
    });
    if (eventErr) console.error("[refund] event insert failed:", eventErr.message, "order:", orderId);
  }

  // Send customer email if requested (once: not again for a retried request)
  let emailFailed = false;
  if (opts.sendEmail && order.customer_email && refundedNow > 0) {
    const name = (order.customer_name as string | null)?.split(" ")[0] || "there";
    const customNote = opts.customerMessage?.trim();
    const html = refundEmailHtml({
      orderNumber: String(order.order_number),
      firstName: escapeHtml(name),
      amountFormatted: dollars(refundedNow),
      isFullRefund,
      customNote: customNote ? escapeHtml(customNote) : undefined,
    });
    emailFailed = await sendRefundEmail(order.customer_email as string, order.order_number, html, "[refund email]");
  }

  const refundIds = refunds.map((r) => r.id);
  if (stripeError) {
    return {
      ok: false,
      error: finishText(totalThisRequest, refundAmount, stripeError),
      status: 502,
      partial: { amountCents: totalThisRequest, refundIds },
    };
  }

  return { ok: true, refundId: refundIds.join(", "), refundIds, amountCents: totalThisRequest, newRefundedCents, isFullRefund, emailFailed, freshCents: refundedNow, cancelled };
}

/**
 * Refund one card's service fee (with its share of discount and tax, and the
 * slab fee if its holder wasn't opened) while work on it hasn't started.
 * After cleaning starts it's refused (Terms Section 11).
 *
 * With `amountCents` (a partial refund for chosen cards, the "Refund or
 * cancel" panel): that amount for the card, any amount up to what's left on
 * the order; the panel starts it at what the customer paid for the card
 * (lib/refund-options.ts cardRefundAmounts). The shop may give it back after
 * work started (the reason says why). The card is marked refunded once what
 * went back for it reaches that figure; less keeps it in the work, and more
 * (the rest coming off the order) is fine. `outcome` given: the order's status
 * is left to the caller (lib/refund-action.ts); without it, a refund that
 * empties the order cancels it, as before.
 */
export async function refundCard(
  admin: Admin,
  cardId: string,
  opts: {
    sendEmail?: boolean;
    requestId?: string | null;
    amountCents?: number;
    outcome?: OrderOutcome;
    why?: RefundWhy;
    reason?: string;
    /**
     * `amountCents` comes on top of this request's earlier refunds of the card
     * that the records show (the admin's page was loaded after them). Without
     * it, `amountCents` is the request's whole amount for the card (the same
     * page, retried). lib/refund-action.ts decides which from what the page saw.
     */
    onTopOfRecorded?: boolean;
  },
  by: string,
): Promise<RefundResult> {
  const { data: card } = await admin.from("cards").select("*").eq("id", cardId).single();
  if (!card) return fail("Card not found", 404);
  const { data: order } = await admin.from("orders")
    .select("id, order_number, status, total_cents, refunded_cents, payment_status, restoration_tier, subtotal_cents, discount_cents, discount_percent, stripe_session_id, stripe_payment_intent_id, customer_name, customer_email, created_at, shipping_cents, inbound_method, add_signature_confirmation, insurance_declared_value_cents, insurance_type, instagram_feature, slab_crack_count")
    .eq("id", card.order_id).single();
  if (!order) return fail("Order not found", 404);
  const chosen = opts.amountCents != null;
  if (chosen && (!Number.isInteger(opts.amountCents) || (opts.amountCents ?? 0) <= 0)) return fail("Enter the amount to refund for this card.", 400);

  const facts = await gateFacts(admin, card.order_id);
  // A request with an id may be a retry whose earlier try already refunded the card
  // (and marked it, and maybe the order, refunded): the request's refund history
  // below decides what is left, so the early checks only apply without one.
  const requestId = opts.requestId ?? null;
  if (!requestId && !chosen) {
    const firstGate = cardGate(card as GateCard, facts);
    if (firstGate.nonRefundableNote && firstGate.refundableCents === 0) return fail(nonRefundableText(), 409);
    if (firstGate.refundableCents <= 0) return fail("Nothing left to refund for this card.", 409);
  }
  const paid = order.payment_status === "paid" || order.payment_status === "partially_refunded"
    || (!!requestId && order.payment_status === "refunded");
  if (!paid) {
    return fail("This order hasn't been paid.", 400);
  }
  if (!order.stripe_payment_intent_id && !order.stripe_session_id) return fail("No Stripe payment on this order.", 400);

  // The original checkout and any add-cards or upgrade payments (separate Stripe payments)
  let payments: OrderPayment[];
  try {
    payments = await orderPayments(order, admin);
  } catch (e) {
    console.error("[card refund] Stripe payment lookup failed:", e instanceof Error ? e.message : e, "card:", cardId);
    return fail("Could not read the order's Stripe payments. Nothing was refunded.", 502);
  }
  if (payments.length === 0) return fail("No payment found on the Stripe session.", 400);

  const kind = kindOf(order.restoration_tier);

  // What was refunded before, and what this same request already refunded on an earlier try
  let history: RefundHistory;
  try {
    history = await refundHistory(admin, {
      orderId: order.id,
      orderRecordedCents: order.refunded_cents,
      cardId: card.id,
      cardRecordedCents: card.refunded_cents,
    }, payments, requestId);
  } catch (e) {
    console.error("[card refund] refund history lookup failed:", e instanceof Error ? e.message : e, "card:", cardId);
    return fail("Could not check the refunds already made. Nothing was refunded. Try again.", 502);
  }
  // Refunds the records missed (a request that timed out before saving, the Stripe Dashboard): catch up, then stop
  if (history.unrecorded.length || history.ledgerAhead) {
    const total = await catchUpRefunds(admin, { orderId: order.id, orderRecordedCents: order.refunded_cents, kind }, history.unrecorded);
    return fail(caughtUpError(total), 409);
  }

  // An earlier try of this request may have marked the card refunded: judge it as before that try
  const retried = history.prior.length > 0;
  const gate = cardGate({
    ...(card as GateCard),
    refunded_cents: history.cardRefundedBefore,
    ...(retried && card.status === "refunded" ? { status: null } : {}),
  }, facts);
  const remaining = (order.total_cents ?? 0) - history.orderRefundedBefore;
  // A chosen amount: at most what's left of the card's whole price (any amount up to the order's when its fee isn't on record)
  let cardFullCents: number | null = null;
  let amount: number;
  if (chosen) {
    if (!retried && card.status === "refunded") return fail(`${card.card_name} is already refunded.`, 409);
    let full: number | null;
    try {
      // All the order's cards (their signed add-on prices are matched by name), this one as before this request
      const all = await loadCardAmounts(admin, order, { patch: { [card.id]: { refunded_cents: history.cardRefundedBefore, status: retried ? null : card.status } } });
      full = all.find((a) => a.id === card.id)?.fullCents ?? null;
    } catch (e) {
      console.error("[card refund] card price unreadable:", e instanceof Error ? e.message : e, "card:", cardId);
      return fail("Could not read the card's price. Nothing was refunded.", 502);
    }
    cardFullCents = full;
    // The request's whole amount for the card: the page's amount, plus its earlier refunds that page counted.
    // Any amount up to what's left on the order (the owner: "autofill for what the customer payed but then
    // allow us to edit"): more than the card's figure comes off the rest of the order
    const seenPrior = opts.onTopOfRecorded ? history.priorInCardCents : 0;
    const asked = (opts.amountCents ?? 0) + seenPrior;
    // Never quietly less than asked: what's left on the order changed since the page loaded
    if (asked > remaining) {
      return fail(`Only ${dollars(Math.max(0, remaining - seenPrior))} is left to refund on this order, less than the ${dollars(asked - seenPrior)} asked for ${card.card_name}: it changed since the page loaded. Nothing more was refunded. Reload the page and check before refunding.`, 409);
    }
    amount = asked;
  } else {
    if (!retried) {
      if (gate.nonRefundableNote && gate.refundableCents === 0) return fail(nonRefundableText(), 409);
      if (gate.refundableCents <= 0) return fail("Nothing left to refund for this card.", 409);
    }
    amount = Math.min(gate.refundableCents, remaining);
  }
  if (amount <= 0) return fail("The order is already fully refunded.", 409);

  // A retried request refunds only what its earlier try didn't
  const toRefund = Math.max(0, amount - history.priorCents);
  const plan = toRefund > 0 ? planRefund(payments, toRefund) : [];
  if (!plan) {
    return fail(
      `Stripe can refund only ${dollars(refundableCents(payments))} more through the payments found for this order. Refund this card from the Stripe Dashboard.`,
      400,
    );
  }
  // A card's refund gives back none of the shipping (shipping_cents 0, for the reports)
  const { refunds: made, error: stripeError } = plan.length
    ? await refundAcrossPayments(plan, {
      metadata: {
        order_id: order.id, order_number: String(order.order_number), card_id: card.id, shipping_cents: "0",
        ...(chosen ? { refund_kind: "card", admin_reason: staffReason(opts.why, opts.reason) } : {}),
        ...whyMetadata(opts.why),
      },
      requestKey: requestId,
    })
    : { refunds: [] as Stripe.Refund[], error: null };
  const refunds = [...history.prior, ...made];
  if (refunds.length === 0) return fail(stripeError ?? "Stripe refund failed", 502);

  for (const r of refunds) {
    await recordRefund(admin, r, { orderId: order.id, cardId: card.id, kind }, by);
  }

  const refundedThisRequest = refunds.reduce((s, r) => s + r.amount, 0);
  // Without a chosen amount the card's refundable fee went back in full; with one, the card is
  // refunded once its whole price has (a fee not on record: never marked, it stays in the work)
  const complete = !stripeError && (chosen
    ? cardFullCents != null && history.cardRefundedBefore + refundedThisRequest >= cardFullCents
    : refundedThisRequest >= amount);
  const newRefunded = history.orderRefundedBefore + refundedThisRequest;
  const full = newRefunded >= (order.total_cents ?? 0);
  // A partial refund leaves the order paid (payment_status allows only pending/paid/refunded/failed);
  // with an outcome the caller decides the order's status
  const legacyCancel = !opts.outcome && full;
  const { error: orderErr } = await admin.from("orders").update({
    refunded_cents: newRefunded,
    ...(legacyCancel ? { status: "cancelled", payment_status: "refunded" } : {}),
  }).eq("id", order.id);
  if (orderErr) console.error("[card refund] order update failed:", orderErr.message, "order:", order.id);
  // A cancelled order whose money has all gone back is refunded
  if (opts.outcome && full) await markRefundedIfCancelled(admin, order.id);

  // Logged and emailed once: a retry adds only refunds its earlier try didn't log
  const fresh = await unloggedRefunds(admin, order.id, history.prior, made);
  const refundedNow = fresh.reduce((s, r) => s + r.amount, 0);
  if (fresh.length) {
    const note = staffReason(opts.why, opts.reason);
    const { error: eventErr } = await admin.from("order_events").insert({
      order_id: order.id,
      event_type: "refund_issued",
      description: chosen
        ? `Refund of $${(refundedNow / 100).toFixed(2)} for ${card.card_name} by ${by}${note ? ` — ${note}` : ""}. Stripe refund ID${fresh.length > 1 ? "s" : ""}: ${fresh.map((r) => r.id).join(", ")}`
        : `Refund of $${(refundedNow / 100).toFixed(2)} for ${card.card_name} (cancelled before work started) by ${by}. Stripe refund ID${fresh.length > 1 ? "s" : ""}: ${fresh.map((r) => r.id).join(", ")}`,
      is_customer_visible: false,
      created_by: by,
      ...(chosen ? {
        metadata: {
          request_id: requestId, refund_kind: "card", card_id: card.id, reason_code: opts.why?.code ?? null,
          customer_reason: opts.why?.sentence ?? null, shipping_cents: 0, amount_cents: refundedNow, stripe_refund_ids: fresh.map((r) => r.id),
        },
      } : {}),
    });
    if (eventErr) console.error("[card refund] event insert failed:", eventErr.message, "order:", order.id);
  }

  // The card is marked refunded once all of it went back; a part refund only counts on it
  const { error: cardErr } = await admin.from("cards").update({
    refunded_cents: history.cardRefundedBefore + refundedThisRequest,
    ...(complete ? { status: "refunded", refunded_at: new Date().toISOString() } : {}),
  }).eq("id", cardId);
  if (cardErr) console.error("[card refund] card update failed:", cardErr.message, "card:", cardId);

  let emailFailed = false;
  if (opts.sendEmail && order.customer_email && refundedNow > 0) {
    emailFailed = await sendRefundEmail(order.customer_email, order.order_number, refundEmailHtml({
      orderNumber: String(order.order_number),
      firstName: escapeHtml((order.customer_name ?? "").split(" ")[0] || "there"),
      amountFormatted: dollars(refundedNow),
      isFullRefund: full,
      customNote: escapeHtml(`This refunds the service fee for ${card.card_name}, cancelled before work began.`),
    }), "[card refund email]");
  }

  const refundIds = refunds.map((r) => r.id);
  if (stripeError) {
    return {
      ok: false,
      error: finishText(refundedThisRequest, amount, stripeError),
      status: 502,
      partial: { amountCents: refundedThisRequest, refundIds },
    };
  }
  return { ok: true, refundId: refundIds.join(", "), refundIds, amountCents: refundedThisRequest, newRefundedCents: newRefunded, isFullRefund: full, emailFailed, freshCents: refundedNow, cancelled: legacyCancel };
}
