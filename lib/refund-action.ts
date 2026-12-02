import type { createAdminClient } from "@/lib/supabase/admin";
import { resend, fromEmail } from "@/lib/resend";
import { escapeHtml, orderLabel } from "@/lib/card-inquiries";
import { refundActionEmail } from "@/lib/refund-email";
import { cancelOrderAfterRefund, refundCard, refundOrder, type RefundResult, type RefundWhy } from "@/lib/refunds";
import { refundedSoFar } from "@/lib/refund-ledger";
import { ledgerRefundsOf } from "@/lib/refund-facts";
import { historyLine, reasonSentence, refundEmailWords, usd, type OrderOutcome, type RefundKind, type RefundReasonCode } from "@/lib/refund-options";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * One tap of the "Refund or cancel" panel (the order page and the Refund
 * Requests tab): the money (lib/refunds.ts, split across the order's
 * payments, every refund in the ledger, `requestId` the Stripe idempotency
 * key), the order's outcome, and what the customer is told, once:
 * - a customer-visible line in the order's history ("Refunded $25.00 for
 *   Charizard: <reason>"), and
 * - if asked, one email (lib/refund-email.ts refundActionEmail), sent with an
 *   idempotency key made from the request id.
 * Both are tied to the request id ("refund_explained" entries carry it), so a
 * retry of the same tap never tells the customer twice. They are written only
 * once the refund went through: a refund that failed part way answers 502 and
 * the panel retries the same request, which finishes it and then tells them.
 */

export type RefundActionInput = {
  kind: RefundKind;
  outcome: OrderOutcome;
  /** partial, for the order */
  amountCents?: number;
  /** partial, for chosen cards: each card's amount */
  cards?: { cardId: string; amountCents: number }[];
  keepInsurance?: boolean;
  keepTip?: boolean;
  /** The amount the admin confirmed (full, minus shipping, partial). */
  expectedCents?: number;
  reasonCode?: RefundReasonCode;
  reasonText?: string;
  /** Staff only (the refund's reason in the ledger and the history). */
  note?: string;
  sendEmail: boolean;
  /** What the admin's page showed as refunded: amounts are read relative to it (lib/refunds.ts). */
  seenRefundedCents?: number;
};

export type RefundActionResult =
  | {
    ok: true;
    amountCents: number;
    refundIds: string[];
    cancelled: boolean;
    emailed: boolean;
    emailFailed: boolean;
    /** Cards that couldn't be refunded (the rest were), with why. */
    failed: string[];
  }
  | { ok: false; error: string; status: number; partial?: { amountCents: number; refundIds: string[] } };

export const EXPLAINED_EVENT = "refund_explained";

const fail = (error: string, status: number): RefundActionResult => ({ ok: false, error, status });

/** Cancel without giving money back (an unpaid order, or one agreed with the customer). */
async function cancelOnly(admin: Admin, orderId: string, input: RefundActionInput, by: string): Promise<RefundActionResult> {
  const { data: order, error } = await admin.from("orders").select("id, status").eq("id", orderId).single();
  if (error || !order) return fail("Order not found", 404);
  if (order.status === "cancelled") return fail("This order is already cancelled.", 409);
  const c = await cancelOrderAfterRefund(admin, orderId, { emailCustomer: input.sendEmail, by });
  if (!c.ok) return fail(c.error, c.status);
  const note = input.note?.trim();
  const { error: eventErr } = await admin.from("order_events").insert({
    order_id: orderId,
    event_type: "order_cancelled",
    description: `Cancelled without a refund by ${by}${note ? `: ${note}` : ""}.`,
    is_customer_visible: false,
    created_by: by,
  });
  if (eventErr) console.error("[refund action] cancel note not saved:", eventErr.message, "order:", orderId);
  return { ok: true, amountCents: 0, refundIds: [], cancelled: true, emailed: input.sendEmail && !c.emailFailed, emailFailed: c.emailFailed, failed: [] };
}

/**
 * What the records show as refunded by earlier tries of these card refunds
 * (their "refund_issued" entries carry the request id and the Stripe refunds).
 */
async function recordedForKeys(admin: Admin, orderId: string, keys: ReadonlySet<string>): Promise<number> {
  const { data, error } = await admin.from("order_events").select("metadata").eq("order_id", orderId).eq("event_type", "refund_issued");
  if (error) throw new Error(`order history: ${error.message}`);
  const ids = new Set<string>();
  for (const e of data ?? []) {
    const m = (e.metadata ?? null) as { request_id?: unknown; stripe_refund_ids?: unknown } | null;
    if (typeof m?.request_id === "string" && keys.has(m.request_id) && Array.isArray(m.stripe_refund_ids)) {
      for (const id of m.stripe_refund_ids) if (typeof id === "string") ids.add(id);
    }
  }
  if (!ids.size) return 0;
  return (await ledgerRefundsOf(admin, orderId)).filter((r) => r.stripe_refund_id && ids.has(r.stripe_refund_id)).reduce((s, r) => s + r.amount_cents, 0);
}

const staleCardsText = (nowCents: number, seenCents: number) =>
  `This order's refunds changed since the page loaded: ${usd(nowCents)} has gone back, the page showed ${usd(seenCents)}. Nothing was refunded. Reload the page and check before refunding.`;

/** Whether this request already told the customer (its "refund_explained" line). Unreadable: treated as told, never twice. */
async function alreadyExplained(admin: Admin, orderId: string, requestId: string): Promise<boolean> {
  const { data, error } = await admin.from("order_events").select("metadata").eq("order_id", orderId).eq("event_type", EXPLAINED_EVENT);
  if (error) {
    console.error("[refund action] history unreadable, the customer isn't told again:", error.message, "order:", orderId);
    return true;
  }
  return (data ?? []).some((e) => (e.metadata as { request_id?: unknown } | null)?.request_id === requestId);
}

export async function runRefundAction(
  admin: Admin,
  orderId: string,
  input: RefundActionInput,
  by: string,
  keys: { requestId: string; cardKey?: (cardId: string) => string },
): Promise<RefundActionResult> {
  if (input.kind === "none") {
    if (input.outcome !== "cancel") return fail("Pick a refund, or cancel the order.", 400);
    return cancelOnly(admin, orderId, input, by);
  }
  const sentence = reasonSentence(input.reasonCode, input.reasonText);
  if (!sentence) return fail(input.reasonCode === "other" ? "Type the reason the customer will read." : "Pick the reason the customer will be told.", 400);
  const why: RefundWhy = { code: input.reasonCode!, sentence };

  const { data: order, error: orderErr } = await admin.from("orders").select("id, order_number, status, customer_email, refunded_cents").eq("id", orderId).single();
  if (orderErr || !order) return fail("Order not found", 404);
  const statusBefore = order.status as string | null;

  const refundIds: string[] = [];
  const failed: string[] = [];
  const names: string[] = [];
  const cardIds: string[] = [];
  let amount = 0;
  let cancelled = false;

  if (input.kind === "partial" && input.cards?.length) {
    // Chosen cards: each its own refund, recorded against that card (lib/refunds.ts refundCard)
    const ids = input.cards.map((c) => c.cardId);
    if (new Set(ids).size !== ids.length) return fail("A card is listed twice.", 400);
    const { data: own, error: cardsErr } = await admin.from("cards").select("id, card_name").eq("order_id", orderId).in("id", ids);
    if (cardsErr) return fail("Could not read the order's cards. Nothing was refunded.", 502);
    const nameOf = new Map((own ?? []).map((c) => [c.id as string, (c.card_name as string | null) ?? "Card"]));
    if (ids.some((id) => !nameOf.has(id))) return fail("A card isn't on this order.", 400);
    const total = input.cards.reduce((s, c) => s + c.amountCents, 0);
    if (input.expectedCents != null && input.expectedCents !== total) return fail("The amounts changed. Nothing was refunded. Check them and try again.", 409);
    const cardKey = (cardId: string) => (keys.cardKey ? keys.cardKey(cardId) : `${keys.requestId}-${cardId}`);

    // The page's view: everything recorded (amounts come on top of this tap's earlier refunds), or
    // everything but this tap's earlier refunds (the same page, retried). Anything else changed
    let onTopOfRecorded = false;
    if (input.seenRefundedCents != null) {
      let now: number;
      let earlier: number;
      try {
        [now, earlier] = await Promise.all([
          refundedSoFar(admin, orderId, (order.refunded_cents as number | null) ?? null),
          recordedForKeys(admin, orderId, new Set(ids.map(cardKey))),
        ]);
      } catch (e) {
        console.error("[refund action] refunds unreadable:", e instanceof Error ? e.message : e, "order:", orderId);
        return fail("Could not check the refunds already made. Nothing was refunded. Try again.", 502);
      }
      if (input.seenRefundedCents === now) onTopOfRecorded = true;
      else if (!(earlier > 0 && input.seenRefundedCents === now - earlier)) return fail(staleCardsText(now, input.seenRefundedCents), 409);
    }

    let serverError: RefundResult | null = null;
    for (const c of input.cards) {
      const r = await refundCard(admin, c.cardId, {
        amountCents: c.amountCents, outcome: input.outcome, why, reason: input.note, sendEmail: false,
        requestId: cardKey(c.cardId), onTopOfRecorded,
      }, by);
      if (r.ok) {
        amount += r.amountCents;
        refundIds.push(...r.refundIds);
        if (r.amountCents > 0) { names.push(nameOf.get(c.cardId)!); cardIds.push(c.cardId); }
      } else {
        if (r.partial && r.partial.amountCents > 0) {
          amount += r.partial.amountCents;
          refundIds.push(...r.partial.refundIds);
        }
        failed.push(`${nameOf.get(c.cardId)}: ${r.error}`);
        if (r.status >= 500) serverError = r;
      }
    }
    // A Stripe or server failure: the panel retries the same request, which finishes it (and tells the customer then)
    if (serverError) {
      return { ok: false, error: failed.join(" · "), status: 502, ...(amount > 0 ? { partial: { amountCents: amount, refundIds } } : {}) };
    }
    if (amount === 0) return fail(failed.join(" · ") || "Nothing was refunded.", 400);
    if (input.outcome === "cancel" && failed.length === 0) {
      const c = await cancelOrderAfterRefund(admin, orderId, { by });
      if (c.ok) cancelled = true;
      else failed.push(`The order wasn't cancelled: ${c.error}`);
    }
  } else {
    const r = await refundOrder(admin, orderId, {
      choice: { kind: input.kind, amountCents: input.amountCents, keepInsurance: input.keepInsurance, keepTip: input.keepTip },
      expectedCents: input.expectedCents,
      outcome: input.outcome,
      why,
      reason: input.note,
      sendEmail: false,
      requestId: keys.requestId,
      seenRefundedCents: input.seenRefundedCents,
    }, by);
    if (!r.ok) return { ok: false, error: r.error, status: r.status, ...(r.partial ? { partial: r.partial } : {}) };
    amount = r.amountCents;
    refundIds.push(...r.refundIds);
    cancelled = r.cancelled;
  }

  // Tell the customer once for this request: the history line, then the email. What happens to
  // the order is what did happen (a cancel that didn't go through isn't announced)
  const outcome: OrderOutcome = cancelled ? "cancel" : "keep";
  let emailed = false;
  let emailFailed = false;
  if (amount > 0 && !(await alreadyExplained(admin, orderId, keys.requestId))) {
    const willEmail = input.sendEmail && !!order.customer_email?.trim();
    const { error: lineErr } = await admin.from("order_events").insert({
      order_id: orderId,
      event_type: EXPLAINED_EVENT,
      description: historyLine(amount, names, sentence),
      is_customer_visible: true,
      created_by: by,
      metadata: { request_id: keys.requestId, reason_code: why.code, amount_cents: amount, card_ids: cardIds, outcome, outcome_asked: input.outcome, emailed: willEmail },
    });
    if (lineErr) console.error("[refund action] history line not saved:", lineErr.message, "order:", orderId);
    if (willEmail) {
      const words = refundEmailWords({ orderLabel: orderLabel(order.order_number), amountCents: amount, cardNames: names, sentence, outcome, statusBefore });
      const { html, text } = refundActionEmail({ lines: words.lines, escape: escapeHtml });
      try {
        const { error } = await resend.emails.send(
          { from: fromEmail, to: order.customer_email as string, subject: words.subject, html, text },
          { idempotencyKey: `refund-action/${keys.requestId}`.slice(0, 256) },
        );
        if (error) {
          emailFailed = true;
          console.error("[refund action] email failed:", error.message, "order:", orderId);
        } else emailed = true;
      } catch (e) {
        emailFailed = true;
        console.error("[refund action] email failed:", e instanceof Error ? e.message : e, "order:", orderId);
      }
      if (emailFailed) {
        const { error: noteErr } = await admin.from("order_events").insert({
          order_id: orderId,
          event_type: "email_failed",
          description: `The refund email (${usd(amount)}) to ${order.customer_email} failed. Tell the customer another way.`,
          is_customer_visible: false,
          created_by: by,
        });
        if (noteErr) console.error("[refund action] email failure not noted:", noteErr.message, "order:", orderId);
      }
    }
  }
  return { ok: true, amountCents: amount, refundIds, cancelled, emailed, emailFailed, failed };
}
