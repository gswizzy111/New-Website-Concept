import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminSession } from "@/lib/admin-auth";
import { runRefundAction } from "@/lib/refund-action";
import { formatCurrency } from "@/lib/utils";
import { MAX_REASON_TEXT, REFUND_REASON_CODES } from "@/lib/refund-options";
import type { RefundRequest } from "@/lib/refund-requests";

const Body = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    // The "Refund or cancel" panel's choices (lib/refund-action.ts): 'full' everything left,
    // 'minus_shipping' all but the shipping and handling, 'amount' an amount on the order,
    // 'cards' an amount for each chosen card
    mode: z.enum(["full", "minus_shipping", "amount", "cards"]),
    cards: z.array(z.object({ cardId: z.string().uuid(), amountCents: z.number().int().min(1) })).max(100).optional(),
    amountCents: z.number().int().min(1).optional(),
    outcome: z.enum(["cancel", "keep"]),
    keepInsurance: z.boolean().optional(),
    keepTip: z.boolean().optional(),
    expectedCents: z.number().int().min(0).optional(),
    reasonCode: z.enum(REFUND_REASON_CODES),
    reasonText: z.string().max(MAX_REASON_TEXT).optional(),
    sendEmail: z.boolean().default(true),
    // For support (they see it with the decision)
    note: z.string().max(1000).optional(),
    // What the page showed as refunded: after a reload it counts this request's earlier refunds
    seenRefundedCents: z.number().int().min(0).optional(),
  }),
  z.object({ action: z.literal("deny"), note: z.string().trim().min(1).max(1000) }),
  // A request left "processing" (the server stopped mid-refund): back to pending,
  // after the admin has checked Stripe that nothing went out
  z.object({ action: z.literal("reset") }),
]);

/**
 * The Stripe request key of an approval: the same for every try of one
 * request (and card), so a retry after a failure, a timeout or a reset finds
 * what the earlier try refunded and refunds only the rest (lib/refunds.ts).
 */
const requestKey = (requestId: string, cardId?: string) =>
  cardId ? `refund-request-${requestId}-${cardId}` : `refund-request-${requestId}`;

/**
 * An admin approves (and issues) or denies a support refund request. The
 * request is claimed first (pending → processing), so two clicks or two
 * admins can't refund it twice; if every refund fails it goes back to
 * pending with the error.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession();
  if (session?.role !== "admin") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return Response.json({ error: "Not found" }, { status: 404 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const body = parsed.data;
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const who = session.username;

  if (body.action === "reset") {
    const { data } = await admin
      .from("refund_requests")
      .update({ status: "pending", last_error: `Reset by ${who} after it stopped mid-refund.` })
      .eq("id", id)
      .eq("status", "processing")
      .select("id")
      .maybeSingle();
    if (!data) return Response.json({ error: "This request isn't stuck." }, { status: 409 });
    return Response.json({ ok: true });
  }

  if (body.action === "deny") {
    const { data } = await admin
      .from("refund_requests")
      .update({ status: "denied", decided_by: who, decided_at: now, decision_note: body.note })
      .eq("id", id)
      .eq("status", "pending")
      .select("order_id")
      .maybeSingle();
    if (!data) return Response.json({ error: "This request was already handled." }, { status: 409 });
    const { error: eventErr } = await admin.from("order_events").insert({
      order_id: data.order_id,
      event_type: "refund_request_denied",
      description: `Refund request denied by ${who}: ${body.note}`,
      is_customer_visible: false,
      created_by: who,
    });
    if (eventErr) console.error("[refund request] event insert failed:", eventErr.message, "request:", id);
    return Response.json({ ok: true });
  }

  if (body.mode === "amount" && !body.amountCents) return Response.json({ error: "Enter the amount to refund." }, { status: 400 });
  if (body.mode === "cards" && !body.cards?.length) return Response.json({ error: "Pick at least one card." }, { status: 400 });

  // Claim it, so it can only be refunded once
  const { data: claimed } = await admin
    .from("refund_requests")
    .update({ status: "processing", last_error: null })
    .eq("id", id)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();
  if (!claimed) return Response.json({ error: "This request was already handled." }, { status: 409 });
  const req = claimed as RefundRequest;

  const reason = `Refund request from ${req.requested_by}: ${req.reason}`.slice(0, 500);
  const done: { amountCents: number; refundIds: string[] }[] = [];
  const errors: string[] = [];
  let failStatus = 502;
  // The same refund as the order page's panel; the request's key (and each card's) makes a retry finish it, never repeat it
  const result = await runRefundAction(admin, req.order_id, {
    kind: body.mode === "amount" || body.mode === "cards" ? "partial" : body.mode,
    outcome: body.outcome,
    amountCents: body.mode === "amount" ? body.amountCents : undefined,
    cards: body.mode === "cards" ? body.cards : undefined,
    keepInsurance: body.keepInsurance,
    keepTip: body.keepTip,
    expectedCents: body.expectedCents,
    reasonCode: body.reasonCode,
    reasonText: body.reasonText,
    note: reason,
    sendEmail: body.sendEmail,
    seenRefundedCents: body.seenRefundedCents,
  }, who, { requestId: requestKey(req.id), cardKey: (cardId) => requestKey(req.id, cardId) });
  if (result.ok) {
    done.push(result);
    errors.push(...result.failed);
  } else {
    // Nothing, or only part, went back: the request waits again with the error. Approving it
    // again finishes the same refund (its key finds what went) and only then tells the customer
    const went = result.partial && result.partial.amountCents > 0
      ? ` (${formatCurrency(result.partial.amountCents)} went back before it stopped.)`
      : "";
    errors.push(result.error + went);
    failStatus = result.status;
  }

  if (done.length === 0) {
    const { error: backErr } = await admin.from("refund_requests").update({ status: "pending", last_error: errors.join(" · ") }).eq("id", id);
    if (backErr) console.error("[refund request] could not put it back to pending:", backErr.message, "request:", id);
    return Response.json({ error: errors.join(" · ") || "The refund failed." }, { status: failStatus });
  }

  const total = done.reduce((s, d) => s + d.amountCents, 0);
  const note = [body.note?.trim(), errors.length ? `Some cards weren't refunded: ${errors.join(" · ")}` : null].filter(Boolean).join(" ") || null;
  const { error: saveErr } = await admin
    .from("refund_requests")
    .update({
      status: "approved",
      decided_by: who,
      decided_at: new Date().toISOString(),
      decision_note: note,
      refunded_cents: total,
      stripe_refund_ids: done.flatMap((d) => d.refundIds),
      last_error: errors.length ? errors.join(" · ") : null,
    })
    .eq("id", id);
  // The refund went out; the request stays "processing" and can be reset and approved again without refunding twice
  if (saveErr) console.error("[refund request] approval not saved:", saveErr.message, "request:", id);
  return Response.json({ ok: true, amountCents: total, failed: errors, cancelled: result.ok && result.cancelled });
}
