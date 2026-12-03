import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";
import { unpaidFields, usd } from "@/lib/unpaid-orders";

const Body = z.object({
  order_id: z.string().max(40).nullish(),
  customer_name: z.string().max(400).nullish(),
  customer_email: z.string().max(400).nullish(),
  customer_phone: z.string().max(80).nullish(),
  description: z.string().max(1000).nullish(),
  amount: z.string().max(40),
  due_date: z.string().max(20).nullish(),
  notes: z.string().max(4000).nullish(),
});

/** Add an order to Unpaid / To Be Paid: one on the site (order_id) or one placed off the site. */
export async function POST(request: Request) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const checked = unpaidFields(parsed.data);
  if (!checked.ok) return Response.json({ error: checked.error }, { status: 400 });
  const fields = { ...checked.fields };
  const admin = createAdminClient();
  const by = await adminActor();

  // An order on the site: its customer is copied onto the row (blanks only)
  let orderNumber: string | null = null;
  if (fields.order_id) {
    const { data: order, error } = await admin
      .from("orders")
      .select("id, order_number, customer_name, customer_email, customer_phone")
      .eq("id", fields.order_id)
      .maybeSingle();
    if (error) return Response.json({ error: error.message }, { status: 500 });
    if (!order) return Response.json({ error: "That order can't be found." }, { status: 404 });
    orderNumber = order.order_number ?? null;
    fields.customer_name ??= order.customer_name ?? null;
    fields.customer_email ??= order.customer_email?.toLowerCase() ?? null;
    fields.customer_phone ??= order.customer_phone ?? null;
  }

  const { data: row, error } = await admin
    .from("unpaid_orders")
    .insert({ ...fields, status: "unpaid", created_by: by, updated_by: by })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") return Response.json({ error: `${orderNumber ?? "That order"} is already on the unpaid list.` }, { status: 409 });
    if (error.code === "42P01") return Response.json({ error: "Unpaid orders aren't set up in the database yet." }, { status: 503 });
    return Response.json({ error: error.message }, { status: 500 });
  }
  if (fields.order_id) {
    await logStaffEvent(admin, {
      orderId: fields.order_id,
      eventType: "unpaid_added",
      description: `Added to Unpaid / To Be Paid by ${actorText(by)}: ${usd(fields.amount_cents)} owed${fields.due_date ? `, due ${fields.due_date}` : ""}`,
      by,
    });
  }
  return Response.json({ ok: true, id: row.id });
}
