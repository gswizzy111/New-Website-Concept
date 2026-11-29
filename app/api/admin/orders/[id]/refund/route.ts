import { createAdminClient } from "@/lib/supabase/admin";
import { z } from "zod";
import { getAdminSession } from "@/lib/admin-auth";
import { refundOrder } from "@/lib/refunds";
import { runRefundAction } from "@/lib/refund-action";
import { MAX_REASON_TEXT, REFUND_REASON_CODES } from "@/lib/refund-options";

const RequestId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

const Body = z.object({
  amountCents: z.number().int().min(1).optional(),
  reason: z.string().max(500).optional(),
  sendEmail: z.boolean().optional(),
  customerMessage: z.string().max(1000).optional(),
  // One per click of Confirm Refund, so a retried request can't refund twice
  requestId: RequestId.optional(),
  // The "Refund or cancel" panel (lib/refund-action.ts): what to give back, and what happens to the order
  kind: z.enum(["full", "minus_shipping", "partial", "none"]).optional(),
  outcome: z.enum(["cancel", "keep"]).optional(),
  cards: z.array(z.object({ cardId: z.string().uuid(), amountCents: z.number().int().min(1) })).max(100).optional(),
  keepInsurance: z.boolean().optional(),
  keepTip: z.boolean().optional(),
  expectedCents: z.number().int().min(0).optional(),
  reasonCode: z.enum(REFUND_REASON_CODES).optional(),
  reasonText: z.string().max(MAX_REASON_TEXT).optional(),
  note: z.string().max(500).optional(),
  // What the page showed as refunded: the amounts are relative to it (lib/refunds.ts)
  seenRefundedCents: z.number().int().min(0).optional(),
});

// The order page's "Refund or cancel" panel (lib/refund-action.ts), and the
// older Refund button's body (amountCents, or everything left; lib/refunds.ts)
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminSession = await getAdminSession();
  if (adminSession?.role !== "admin") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return Response.json({ error: "Order not found" }, { status: 404 });
  const body = await request.json().catch(() => ({}));
  const parsed = Body.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Invalid data" }, { status: 400 });
  const data = parsed.data;

  if (data.kind) {
    if (!data.outcome) return Response.json({ error: "Pick what happens to the order." }, { status: 400 });
    // Every refund tap carries its id: the Stripe idempotency key, and what ties the customer's email to it
    if (data.kind !== "none" && !data.requestId) return Response.json({ error: "Invalid data" }, { status: 400 });
    const result = await runRefundAction(createAdminClient(), id, {
      kind: data.kind,
      outcome: data.outcome,
      amountCents: data.amountCents,
      cards: data.cards,
      keepInsurance: data.keepInsurance,
      keepTip: data.keepTip,
      expectedCents: data.expectedCents,
      reasonCode: data.reasonCode,
      reasonText: data.reasonText,
      note: data.note,
      sendEmail: data.sendEmail ?? true,
      seenRefundedCents: data.seenRefundedCents,
    }, adminSession.username, { requestId: data.requestId ?? `cancel-${crypto.randomUUID()}` });
    if (!result.ok) {
      return Response.json({
        error: result.error,
        ...(result.partial ? { partial: true, amountCents: result.partial.amountCents } : {}),
      }, { status: result.status });
    }
    return Response.json({
      ok: true,
      amountCents: result.amountCents,
      refundId: result.refundIds.join(", "),
      cancelled: result.cancelled,
      emailed: result.emailed,
      ...(result.emailFailed ? { emailFailed: true } : {}),
      ...(result.failed.length ? { failed: result.failed } : {}),
    });
  }

  const { amountCents, reason, sendEmail, customerMessage, requestId } = data;
  const result = await refundOrder(createAdminClient(), id, { amountCents, reason, sendEmail, customerMessage, requestId }, adminSession.username);
  if (!result.ok) {
    return Response.json({
      error: result.error,
      ...(result.partial ? { partial: true, amountCents: result.partial.amountCents } : {}),
    }, { status: result.status });
  }
  return Response.json({
    ok: true,
    refundId: result.refundId,
    amountCents: result.amountCents,
    newRefundedCents: result.newRefundedCents,
    isFullRefund: result.isFullRefund,
    ...(result.emailFailed ? { emailFailed: true } : {}),
  });
}
