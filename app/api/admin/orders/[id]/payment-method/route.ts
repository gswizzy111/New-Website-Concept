import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";
import { paymentMethodLabel } from "@/app/api/admin/_lib/history";

const VALID_METHODS = ["card", "gift_card", "cash", "venmo", "zelle", "check", "other"] as const;
type PaymentMethod = typeof VALID_METHODS[number];

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const method: PaymentMethod | null = body.paymentMethod ?? null;

  if (method !== null && !VALID_METHODS.includes(method)) {
    return Response.json({ error: "Invalid payment method" }, { status: 400 });
  }

  const admin = createAdminClient();
  // "*": the method before (the column is read loosely here, as it's written)
  const { data: before } = await admin.from("orders").select("*").eq("id", id).maybeSingle();
  const { error } = await admin
    .from("orders")
    .update({ payment_method: method } as any)
    .eq("id", id);

  if (error) {
    console.error("[payment-method PATCH]", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }

  const previous = (before as { payment_method?: string | null } | null)?.payment_method ?? null;
  if (before && previous !== method) {
    const by = await adminActor();
    await logStaffEvent(admin, {
      orderId: id,
      eventType: "payment_method_changed",
      description: `Paid via changed by ${actorText(by)}: ${paymentMethodLabel(previous)} → ${paymentMethodLabel(method)}`,
      by,
      metadata: { from: previous, to: method },
    });
  }

  return Response.json({ ok: true });
}
