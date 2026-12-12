import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";
import { siteUrl } from "@/lib/site-url";
import { declineAppointment } from "@/lib/dropoff/booking";
import { sendDropoffDeclined } from "@/lib/dropoff/notify";
import { slotText } from "@/app/admin/dropoffs/time";
import { failureOf, loadAppointment, sendProblems } from "../../shared";

const Body = z.object({ note: z.string().trim().max(1000).optional() });

/** The reschedule link the decline made (its one-time token is only known now). */
function rescheduleUrlFrom(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  for (const key of ["rescheduleUrl", "reschedule_url", "url"]) {
    if (typeof r[key] === "string" && r[key]) return r[key] as string;
  }
  for (const key of ["rescheduleToken", "reschedule_token", "token"]) {
    if (typeof r[key] === "string" && r[key]) return `${siteUrl()}/dropoff/reschedule?token=${encodeURIComponent(r[key] as string)}`;
  }
  return null;
}

/**
 * Decline a drop-off request (frees the slot) with an optional note, then
 * email (and text) the customer a link to pick a new time. Refunds stay a
 * manual action on the order page. Send problems come back as `warnings`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const note = parsed.data.note || undefined;
  const { id } = await params;
  const admin = createAdminClient();

  const { data: row, error: readError } = await loadAppointment(admin, id);
  if (readError) return Response.json({ error: readError.message }, { status: 500 });
  if (!row) return Response.json({ error: "Not found" }, { status: 404 });
  if (row.status !== "requested") return Response.json({ error: `This request is already ${row.status}.` }, { status: 409 });

  const by = await adminActor();
  const who = actorText(by);
  let result: unknown;
  try {
    result = await declineAppointment(id, who, note);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Couldn't decline" }, { status: 500 });
  }
  const failed = failureOf(result, "Couldn't decline this request.");
  if (failed) return Response.json({ error: failed }, { status: 409 });

  const { data: declined, error: reloadError } = await loadAppointment(admin, id);
  if (reloadError || !declined) return Response.json({ error: reloadError?.message ?? "Declined, but couldn't read it back to send the email." }, { status: 500 });
  if (declined.status !== "declined") return Response.json({ error: `Couldn't decline: the request is ${declined.status}.` }, { status: 409 });

  const warnings: string[] = [];
  let rescheduleUrl = rescheduleUrlFrom(result);
  if (!rescheduleUrl) {
    rescheduleUrl = `${siteUrl()}/dropoff/reschedule`;
    warnings.push("No reschedule link was made, so the customer's link won't open a new time for this order. Reach out to them to rebook.");
  }
  // A pickup (lib/pickup.ts): the same page, worded for a pickup
  if (declined.kind === "pickup") rescheduleUrl += `${rescheduleUrl.includes("?") ? "&" : "?"}for=pickup`;

  try {
    const sent = await sendDropoffDeclined(declined as unknown as Parameters<typeof sendDropoffDeclined>[0], rescheduleUrl);
    warnings.push(...sendProblems(sent, "decline message"));
  } catch (e) {
    warnings.push(`The decline message couldn't be sent: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (declined.order_id) {
    await logStaffEvent(admin, {
      orderId: declined.order_id,
      eventType: "dropoff_declined",
      description: `${declined.kind === "pickup" ? "Pickup" : "Drop-off"} for ${slotText(declined.slot_start)} declined by ${who}${note ? `: ${note}` : ""}${warnings.length ? " (message problems: see Drop-offs)" : ""}`,
      by,
    });
  }

  return Response.json({ ok: true, warnings });
}
