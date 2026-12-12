import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { sendPickupLink } from "@/lib/pickup-server";

/**
 * Send the customer a fresh "Your cards are ready for pickup" link (email,
 * and a text with consent) for an order picked up in Ridgewood (lib/pickup.ts).
 * The earlier link stops working. The same message goes on its own when the
 * order becomes Completed.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const r = await sendPickupLink(createAdminClient(), id);
  if (!r.ok) {
    const message = {
      not_pickup: "This order isn't a pickup order.",
      not_found: "Order not found.",
      already_sent: "The link was already sent.",
      no_email: "The order has no email address, so the link was made but not sent.",
      preview: "Not available in preview mode.",
      error: `Couldn't send the link${r.error ? ` (${r.error})` : ""}.`,
    }[r.reason];
    return Response.json({ error: message }, { status: r.reason === "not_found" ? 404 : r.reason === "error" ? 500 : 409 });
  }
  const warnings = [
    ...(r.sent.email === "error" ? ["The email didn't send (see Email problems)."] : []),
    ...(r.sent.sms === "error" ? ["The text didn't send."] : []),
  ];
  return Response.json({ ok: true, texted: r.sent.sms === "queued", warnings });
}
