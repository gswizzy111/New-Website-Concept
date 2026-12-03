import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";
import { paidMethod, unpaidFields, usd } from "@/lib/unpaid-orders";

const Body = z.discriminatedUnion("action", [
  // Change the details (the linked order stays as it is)
  z.object({
    action: z.literal("edit"),
    customer_name: z.string().max(400).nullish(),
    customer_email: z.string().max(400).nullish(),
    customer_phone: z.string().max(80).nullish(),
    description: z.string().max(1000).nullish(),
    amount: z.string().max(40),
    due_date: z.string().max(20).nullish(),
    notes: z.string().max(4000).nullish(),
  }),
  z.object({ action: z.literal("paid"), method: z.string().max(60), other: z.string().max(120).nullish() }),
  z.object({ action: z.literal("unpaid") }),
]);

type Row = { id: string; order_id: string | null; amount_cents: number; status: string; paid_method: string | null };

async function load(admin: ReturnType<typeof createAdminClient>, id: string) {
  return admin.from("unpaid_orders").select("id, order_id, amount_cents, status, paid_method").eq("id", id).maybeSingle<Row>();
}

/** Edit a row, mark it paid, or move it back to unpaid. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { id } = await params;
  const admin = createAdminClient();
  const by = await adminActor();
  const who = actorText(by);
  const { data: row, error: readError } = await load(admin, id);
  if (readError) return Response.json({ error: readError.message }, { status: 500 });
  if (!row) return Response.json({ error: "Not found" }, { status: 404 });
  const now = new Date().toISOString();
  const body = parsed.data;

  if (body.action === "edit") {
    const checked = unpaidFields({ ...body, order_id: row.order_id });
    if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
    const { order_id: _keep, ...fields } = checked.fields;
    void _keep;
    const { error } = await admin.from("unpaid_orders").update({ ...fields, updated_by: by, updated_at: now }).eq("id", id);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    if (row.order_id && fields.amount_cents !== row.amount_cents) {
      await logStaffEvent(admin, {
        orderId: row.order_id,
        eventType: "unpaid_changed",
        description: `Unpaid amount changed from ${usd(row.amount_cents)} to ${usd(fields.amount_cents)} by ${who}`,
        by,
      });
    }
    return Response.json({ ok: true });
  }

  if (body.action === "paid") {
    const method = paidMethod(body.method, body.other);
    if (!method) return Response.json({ error: "Pick how it was paid." }, { status: 400 });
    // Only an unpaid row turns paid (two clicks at once mark it once)
    const { data: done, error } = await admin
      .from("unpaid_orders")
      .update({ status: "paid", paid_at: now, paid_method: method, paid_by: by, updated_by: by, updated_at: now })
      .eq("id", id)
      .eq("status", "unpaid")
      .select("id");
    if (error) return Response.json({ error: error.message }, { status: 500 });
    if (!done?.length) return Response.json({ error: "It's already marked paid." }, { status: 409 });
    if (row.order_id) {
      await logStaffEvent(admin, {
        orderId: row.order_id,
        eventType: "unpaid_paid",
        description: `Marked paid (${method}) on Unpaid / To Be Paid by ${who}: ${usd(row.amount_cents)}`,
        by,
      });
    }
    return Response.json({ ok: true });
  }

  // Back to unpaid
  const { data: done, error } = await admin
    .from("unpaid_orders")
    .update({ status: "unpaid", paid_at: null, paid_method: null, paid_by: null, updated_by: by, updated_at: now })
    .eq("id", id)
    .eq("status", "paid")
    .select("id");
  if (error) {
    if (error.code === "23505") return Response.json({ error: "That order is already on the unpaid list again." }, { status: 409 });
    return Response.json({ error: error.message }, { status: 500 });
  }
  if (!done?.length) return Response.json({ error: "It's already unpaid." }, { status: 409 });
  if (row.order_id) {
    await logStaffEvent(admin, {
      orderId: row.order_id,
      eventType: "unpaid_reopened",
      description: `Moved back to unpaid on Unpaid / To Be Paid by ${who}${row.paid_method ? ` (was marked paid: ${row.paid_method})` : ""}`,
      by,
    });
  }
  return Response.json({ ok: true });
}

/** Take a row off the list (added by mistake). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const admin = createAdminClient();
  const by = await adminActor();
  const { data: row, error: readError } = await load(admin, id);
  if (readError) return Response.json({ error: readError.message }, { status: 500 });
  if (!row) return Response.json({ ok: true });
  const { error } = await admin.from("unpaid_orders").delete().eq("id", id);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (row.order_id) {
    await logStaffEvent(admin, {
      orderId: row.order_id,
      eventType: "unpaid_removed",
      description: `Removed from Unpaid / To Be Paid by ${actorText(by)} (${usd(row.amount_cents)}, ${row.status})`,
      by,
    });
  }
  return Response.json({ ok: true });
}
