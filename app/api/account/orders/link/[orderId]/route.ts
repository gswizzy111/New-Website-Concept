import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { confirmedEmail, isOwnEmail } from "@/lib/order-account-links";

// Removes an order the customer added (lib/order-account-links.ts). Orders
// placed with the account's own email are always there and can't be removed.
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !confirmedEmail(user)) return Response.json({ error: "Please log in again." }, { status: 401 });

  const { orderId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return Response.json({ error: "Order not found" }, { status: 404 });

  const admin = createAdminClient();
  const { data: order } = await admin.from("orders").select("id, customer_email").eq("id", orderId).maybeSingle();
  if (order && isOwnEmail(user, order.customer_email)) {
    return Response.json({ error: "Orders placed with your account's email can't be removed." }, { status: 400 });
  }

  const { data: removed, error } = await admin
    .from("order_account_links")
    .delete()
    .eq("user_id", user.id)
    .eq("order_id", orderId)
    .select("id");
  if (error) {
    console.error("Removing an added order failed:", error.message);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
  if (!removed?.length) return Response.json({ error: "Order not found" }, { status: 404 });
  return Response.json({ ok: true });
}
