import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { sendDropoffApproved } from "@/lib/dropoff/notify";
import { slotText } from "@/app/admin/dropoffs/time";
import { deliveryReport, loadAppointment } from "../../shared";

/**
 * Resend confirmation: sends an approved appointment's confirmation (the
 * approval email and text, with the exact address) again. Answers like the
 * approve route: `sent` lines for what went out, `warnings` for what didn't.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const admin = createAdminClient();

  const { data: appt, error: readError } = await loadAppointment(admin, id);
  if (readError) return Response.json({ error: readError.message }, { status: 500 });
  if (!appt) return Response.json({ error: "Not found" }, { status: 404 });
  if (appt.status !== "approved") return Response.json({ error: `Only approved appointments can be resent (this one is ${appt.status}).` }, { status: 409 });
  if (Date.parse(appt.slot_start) < Date.now()) return Response.json({ error: "This appointment's time has already passed." }, { status: 409 });

  const warnings: string[] = [];
  if (!getDropoffAddress()) {
    warnings.push("DROPOFF_ADDRESS isn't set, so the customer was told the exact address will be sent separately. Send it to them yourself.");
  }

  let sent: string[] = [];
  try {
    const result = await sendDropoffApproved(appt as unknown as Parameters<typeof sendDropoffApproved>[0]);
    const report = deliveryReport(result);
    sent = report.lines;
    if (!report.ok) warnings.push(...report.lines);
    if (result?.email === "ok" || result?.sms === "queued" || result?.sms === "held") {
      await admin.from("dropoff_appointments").update({ approval_sent_at: new Date().toISOString() }).eq("id", id);
    }
  } catch (e) {
    return Response.json({ error: `The confirmation couldn't be sent: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 });
  }

  if (appt.order_id) {
    const by = await adminActor();
    await logStaffEvent(admin, {
      orderId: appt.order_id,
      eventType: "dropoff_confirmation_resent",
      description: `${appt.kind === "pickup" ? "Pickup" : "Drop-off"} confirmation for ${slotText(appt.slot_start)} resent by ${actorText(by)}. ${sent.join(" ")}`.trim(),
      by,
    });
  }

  return Response.json({ ok: true, sent, warnings });
}
