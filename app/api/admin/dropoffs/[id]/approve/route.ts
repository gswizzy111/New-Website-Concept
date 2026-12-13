import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";
import { logCheckoutError } from "@/lib/checkout-error-log";
import { approveAppointment } from "@/lib/dropoff/booking";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { sendDropoffApproved } from "@/lib/dropoff/notify";
import { slotText } from "@/app/admin/dropoffs/time";
import { deliveryReport, failureOf, loadAppointment } from "../../shared";

/**
 * Approve a drop-off request: online requests only once the order is paid,
 * cash requests at once. Then email (and text) the customer the exact
 * address. The admin sees exactly what went out: `sent` ("Email sent to
 * x@y.com.", "Text sent to (201) 555-1234.") and, for anything that failed,
 * the same lines in `warnings`.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const admin = createAdminClient();

  const { data: row, error: readError } = await loadAppointment(admin, id);
  if (readError) return Response.json({ error: readError.message }, { status: 500 });
  if (!row) return Response.json({ error: "Not found" }, { status: 404 });
  if (row.status !== "requested") return Response.json({ error: `This request is already ${row.status}.` }, { status: 409 });
  if (row.payment === "online" && row.orders?.payment_status !== "paid") {
    return Response.json({ error: "Awaiting payment: approve once the order is paid online." }, { status: 409 });
  }

  const by = await adminActor();
  const who = actorText(by);
  let result: unknown;
  try {
    result = await approveAppointment(id, who);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't approve" }, { status: 500 });
  }
  const failed = failureOf(result, "Couldn't approve this request.");
  if (failed) return Response.json({ error: failed }, { status: 409 });

  // The saved row is the truth, whatever the booking call returned
  const { data: approved, error: reloadError } = await loadAppointment(admin, id);
  if (reloadError || !approved) return Response.json({ error: reloadError?.message ?? "Approved, but couldn't read it back to send the email." }, { status: 500 });
  if (approved.status !== "approved") return Response.json({ error: `Couldn't approve: the request is ${approved.status}.` }, { status: 409 });

  const warnings: string[] = [];

  // A customer switched this order from shipping (lib/dropoff/switch.ts): it
  // becomes a drop-off appointment order now, only if it still ships the way it
  // did when they asked. A prepaid label is left alone (the admin decides).
  const switchedFrom = typeof approved.switched_from === "string" ? approved.switched_from : null;
  if (switchedFrom && approved.order_id) {
    const { data: moved, error: moveErr } = await admin
      .from("orders")
      .update({ inbound_method: "dropoff_appt" })
      .eq("id", approved.order_id)
      .eq("inbound_method", switchedFrom)
      .select("id");
    if (moveErr) warnings.push(`The order couldn't be changed to a drop-off appointment: ${moveErr.message}`);
    else if (!moved?.length) warnings.push("The order's shipping method changed since the customer asked, so it was left as it is.");
    else if (switchedFrom === "buy_label") warnings.push("This order had a prepaid inbound label. It wasn't voided or refunded: decide on the order page.");
  }

  if (!getDropoffAddress()) {
    warnings.push("DROPOFF_ADDRESS isn't set, so the customer was told the exact address will be sent separately. Send it to them yourself.");
    await logCheckoutError({
      ref: `DROPOFF_ADDRESS_MISSING-${Date.now().toString(36).toUpperCase()}`,
      timestamp: new Date().toISOString(),
      code: "DROPOFF_ADDRESS_MISSING",
      actual_error: `${approved.kind === "pickup" ? "Pickup" : "Drop-off"} ${id} approved by ${who} for ${slotText(approved.slot_start)} without DROPOFF_ADDRESS set; the customer needs the address sent separately.`,
      customer_name: approved.customer_name,
      customer_email: approved.customer_email,
      customer_phone: approved.customer_phone ?? undefined,
      shipping_method: "dropoff",
    }).catch(() => {});
  }

  let sent: string[] = [];
  try {
    const result = await sendDropoffApproved(approved as unknown as Parameters<typeof sendDropoffApproved>[0]);
    const report = deliveryReport(result);
    sent = report.lines;
    if (!report.ok) warnings.push(...report.lines);
    if (result?.email === "ok" || result?.sms === "queued" || result?.sms === "held") {
      await admin.from("dropoff_appointments").update({ approval_sent_at: new Date().toISOString() }).eq("id", id);
    }
  } catch (e) {
    warnings.push(`The approval message couldn't be sent: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (approved.order_id) {
    await logStaffEvent(admin, {
      orderId: approved.order_id,
      eventType: "dropoff_approved",
      description: `${approved.kind === "pickup" ? "Pickup" : "Drop-off"} for ${slotText(approved.slot_start)} approved by ${who}. ${sent.join(" ")}`.trim(),
      by,
    });
  }

  return Response.json({ ok: true, sent, warnings });
}
