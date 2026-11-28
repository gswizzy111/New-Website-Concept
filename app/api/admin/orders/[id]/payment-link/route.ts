import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminSession } from "@/lib/admin-auth";
import { createPaymentLink } from "@/lib/payment-links";

const Body = z.object({
  amountCents: z.number().int(),
  // A refunded order's status once paid (the panel offers the one it had before)
  restoreStatus: z.string().max(40).nullable().optional(),
  // One per click of Send: a retried request makes the same link and one email
  requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
});

// The order page's Send payment link (lib/payment-links.ts makes, saves and emails it)
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminSession = await getAdminSession();
  if (adminSession?.role !== "admin") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const parsed = Body.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Invalid data" }, { status: 400 });

  const result = await createPaymentLink(createAdminClient(), {
    orderId: id,
    amountCents: parsed.data.amountCents,
    restoreStatus: parsed.data.restoreStatus ?? null,
    requestId: parsed.data.requestId,
    by: adminSession.username,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result);
}
