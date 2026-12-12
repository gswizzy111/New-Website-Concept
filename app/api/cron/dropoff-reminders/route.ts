import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { CHECKOUT_SESSION_MINUTES } from "@/lib/tier-slots";
import { sendDropoffReminder, type DropoffNotifyAppointment } from "@/lib/dropoff/notify";

// Runs every 5 minutes via netlify/functions/cron-dropoff-reminders.mjs
// (docs/dropoff/SPEC.md):
// 1. Expires online-pay drop-off requests whose order is still unpaid
//    CHECKOUT_SESSION_MINUTES + 5 minutes after the request, freeing the slot.
// 2. Sends the 30-minute reminder (email, and a text with consent) to approved
//    appointments starting within the next 35 minutes. Each row is claimed
//    first (reminder_sent_at set only where it was null), so two runs at once
//    never send one twice.
export const dynamic = "force-dynamic";

const REMINDER_LEAD_MS = 35 * 60_000;
const STALE_HOLD_MS = (CHECKOUT_SESSION_MINUTES + 5) * 60_000;

type Admin = ReturnType<typeof createAdminClient>;

async function expireStaleOnlineHolds(admin: Admin): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_HOLD_MS).toISOString();
  const { data: holds, error } = await admin
    .from("dropoff_appointments")
    .select("id, order_id")
    .eq("status", "requested")
    .eq("payment", "online")
    .lt("created_at", cutoff)
    .limit(500);
  if (error) throw new Error(`stale holds: ${error.message}`);
  if (!holds?.length) return 0;

  const orderIds = [...new Set(holds.map((h) => h.order_id).filter((id): id is string => !!id))];
  const paid = new Set<string>();
  if (orderIds.length) {
    const { data: orders, error: ordersErr } = await admin.from("orders").select("id, payment_status").in("id", orderIds);
    if (ordersErr) throw new Error(`stale hold orders: ${ordersErr.message}`);
    for (const o of orders ?? []) if (o.payment_status === "paid") paid.add(String(o.id));
  }
  const stale = holds.filter((h) => !h.order_id || !paid.has(String(h.order_id))).map((h) => h.id);
  if (!stale.length) return 0;

  const { data: expired, error: updErr } = await admin
    .from("dropoff_appointments")
    .update({ status: "expired" })
    .in("id", stale)
    .eq("status", "requested")
    .select("id");
  if (updErr) throw new Error(`expire holds: ${updErr.message}`);
  return expired?.length ?? 0;
}

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Preview deploys send and write nothing
  if (PREVIEW_MODE) return Response.json({ preview: true, expired: 0, reminded: 0 });

  const admin = createAdminClient();
  const result = { expired: 0, reminded: 0, emailFailed: 0, texted: 0, textFailed: 0, errors: [] as string[] };

  try {
    result.expired = await expireStaleOnlineHolds(admin);
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
  }

  try {
    const now = new Date();
    const { data: due, error } = await admin
      .from("dropoff_appointments")
      .select("id")
      .eq("status", "approved")
      .is("reminder_sent_at", null)
      .gt("slot_start", now.toISOString())
      .lte("slot_start", new Date(now.getTime() + REMINDER_LEAD_MS).toISOString())
      .order("slot_start", { ascending: true })
      .limit(50);
    if (error) throw new Error(`due reminders: ${error.message}`);

    for (const { id } of due ?? []) {
      // Claim it: only one run gets the row back
      const { data: claimed, error: claimErr } = await admin
        .from("dropoff_appointments")
        .update({ reminder_sent_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "approved")
        .is("reminder_sent_at", null)
        .select("*")
        .maybeSingle();
      if (claimErr) {
        result.errors.push(`claim ${id}: ${claimErr.message}`);
        continue;
      }
      if (!claimed) continue;
      const r = await sendDropoffReminder(claimed as DropoffNotifyAppointment);
      result.reminded++;
      if (r.email === "error") result.emailFailed++;
      // Nothing reached them: let the next run try again
      if (r.email === "error" && r.sms !== "queued") await admin.from("dropoff_appointments").update({ reminder_sent_at: null }).eq("id", id);
      if (r.sms === "queued") result.texted++;
      if (r.sms === "error") result.textFailed++;
    }
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
  }

  console.log("[cron/dropoff-reminders]", JSON.stringify(result));
  return Response.json(result, { status: result.errors.length && !result.reminded && !result.expired ? 500 : 200 });
}
