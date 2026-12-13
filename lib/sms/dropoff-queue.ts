import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { smsConfigured } from "@/lib/sms/config";
import { isMissingTable } from "@/lib/sms/db";
import { toE164, maskPhone } from "@/lib/sms/phone";
import { isOptedOut, recordOptEvent } from "@/lib/sms/opt-outs";
import { nextSendTime, type SendWindow } from "@/lib/sms/quiet-hours";
import { sendSms } from "@/lib/sms/telnyx";
import { gsm } from "@/lib/sms/templates";
import { ORDER_TEXT_MAX_AGE_MS, outcomeForSend } from "@/lib/sms/outbox";

/**
 * Drop-off and pickup texts held for texting hours (docs/dropoff/SPEC.md,
 * migration 20261214_dropoff_sms_queue.sql).
 *
 * The owner's rule: drop-off texts go out 9:00 AM to 8:00 PM New York time
 * (the customer comes to Ridgewood, NJ). lib/dropoff/notify.ts sends at once
 * inside those hours; outside them queueDropoffSms() saves the text (kind
 * 'dropoff', its exact body, send_after = the next 9:00 AM) and the send job
 * (/api/cron/sms-send, every 5 minutes) runs processDropoffSmsQueue(), which
 * claims due rows with claim_dropoff_sms() and sends each after checking
 * again: the number hasn't opted out, the text is under 24 hours old, and an
 * approval's appointment is still approved with its time still ahead.
 */

/** 9:00 AM to 8:00 PM New York time. */
export const DROPOFF_TEXT_WINDOW: SendWindow = { zones: ["America/New_York"], openHour: 9, closeHour: 20, known: true };

/** null when a drop-off text may go now, else when texting hours open next. */
export function dropoffNextSendTime(now: Date = new Date()): Date | null {
  return nextSendTime(now, DROPOFF_TEXT_WINDOW);
}

export type QueueDropoffSmsInput = {
  to: string;
  text: string;
  sendAfter: Date;
  orderId: string | null;
  appointmentId: string | null;
  /** "dropoff:dropoff_approved", "dropoff:pickup_approved" ... */
  createdBy: string;
};

const NOT_SET_UP =
  "The text is outside texting hours (9 AM to 8 PM Eastern) and the text queue isn't set up: apply supabase/migrations/20261214_dropoff_sms_queue.sql.";

/** Saves a text to go at `sendAfter`. Never throws. */
export async function queueDropoffSms(i: QueueDropoffSmsInput): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const to = toE164(i.to);
    if (!to) return { ok: false, error: "That isn't a US or Canada phone number." };
    const body = gsm(String(i.text ?? "")).trim();
    if (!body) return { ok: false, error: "The text is empty." };
    if (await isOptedOut(to)) return { ok: false, error: "This number opted out of texts (replied STOP)." };
    const { error } = await createAdminClient().from("sms_messages").insert({
      kind: "dropoff",
      to_phone: to,
      body,
      status: "queued",
      send_after: i.sendAfter.toISOString(),
      attempts: 0,
      order_id: i.orderId,
      dropoff_appointment_id: i.appointmentId,
      created_by: i.createdBy,
    });
    if (error) {
      // 23514: the kind check doesn't know 'dropoff'; 42703: no dropoff_appointment_id column
      if (isMissingTable(error) || error.code === "23514" || error.code === "42703" || error.code === "PGRST204") return { ok: false, error: NOT_SET_UP };
      return { ok: false, error: `Couldn't queue the text: ${error.message}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Couldn't queue the text: ${err instanceof Error ? err.message : String(err)}` };
  }
}

type QueuedRow = {
  id: string;
  to_phone: string;
  body: string | null;
  order_id: string | null;
  dropoff_appointment_id: string | null;
  created_by: string | null;
  attempts: number;
  created_at: string;
};

export type DropoffQueueResult = { sent: number; held: number; skipped: number; failed: number; expired: number; notSetUp?: boolean };

/** Sends the drop-off texts that are due. Never throws. */
export async function processDropoffSmsQueue(o?: { limit?: number; budgetMs?: number }): Promise<DropoffQueueResult> {
  const result: DropoffQueueResult = { sent: 0, held: 0, skipped: 0, failed: 0, expired: 0 };
  if (PREVIEW_MODE || !smsConfigured()) return { ...result, notSetUp: true };
  const db = createAdminClient();
  const deadline = Date.now() + (o?.budgetMs ?? 5_000);
  const update = async (id: string, patch: Record<string, unknown>) => {
    const { error } = await db.from("sms_messages").update(patch).eq("id", id);
    if (error) console.error(`[sms] couldn't save drop-off text ${id}:`, error.message);
  };

  const { data, error } = await db.rpc("claim_dropoff_sms", { p_limit: Math.max(1, Math.min(o?.limit ?? 20, 50)) });
  if (error) {
    if (isMissingTable(error)) return { ...result, notSetUp: true };
    console.error("[sms] claim_dropoff_sms failed:", error.message);
    return result;
  }
  const rows = (data ?? []) as QueuedRow[];

  for (let n = 0; n < rows.length; n++) {
    const row = rows[n];
    if (Date.now() >= deadline) {
      // Not tried: back in the queue as they were
      await db.from("sms_messages").update({ status: "queued", claimed_at: null }).in("id", rows.slice(n).map((r) => r.id)).eq("status", "sending");
      break;
    }
    try {
      const now = new Date();
      const to = toE164(row.to_phone);
      const body = (row.body ?? "").trim();
      if (!to || !body) {
        await update(row.id, { status: "skipped", skip_reason: !to ? "not_us_number" : "no_text" });
        result.skipped++;
        continue;
      }
      const created = Date.parse(row.created_at);
      if (!Number.isFinite(created) || now.getTime() - created > ORDER_TEXT_MAX_AGE_MS) {
        await update(row.id, { status: "expired", skip_reason: "older_than_24h" });
        result.expired++;
        continue;
      }
      const next = dropoffNextSendTime(now);
      if (next) {
        await update(row.id, { status: "queued", claimed_at: null, send_after: next.toISOString() });
        result.held++;
        continue;
      }
      if (await isOptedOut(to)) {
        await update(row.id, { status: "skipped", skip_reason: "opted_out" });
        result.skipped++;
        continue;
      }
      // An approval only while the appointment is still approved and ahead
      if (row.dropoff_appointment_id && /_approved$/.test(row.created_by ?? "")) {
        const { data: appt, error: apptError } = await db
          .from("dropoff_appointments")
          .select("status, slot_start")
          .eq("id", row.dropoff_appointment_id)
          .maybeSingle();
        if (apptError) throw new Error(`appointment: ${apptError.message}`);
        if (!appt || appt.status !== "approved" || Date.parse(String(appt.slot_start)) <= now.getTime()) {
          await update(row.id, { status: "skipped", skip_reason: "status_changed" });
          result.skipped++;
          continue;
        }
      }
      const r = await sendSms(to, body);
      const out = outcomeForSend(r, { body, attempts: row.attempts, now });
      await update(row.id, out.patch);
      if (out.kind === "sent") result.sent++;
      else if (out.kind === "retry") result.held++;
      else {
        result.failed++;
        if (out.kind === "failed" && out.optOut) await recordOptEvent(to, "opt_out", null, "carrier");
      }
      if (out.kind !== "sent") console.error(`[sms] drop-off text ${row.id} to ${maskPhone(to)}: ${out.kind}: ${r.error}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[sms] couldn't check drop-off text ${row.id}:`, message);
      await update(row.id, { status: "queued", claimed_at: null, send_after: new Date(Date.now() + 5 * 60_000).toISOString(), error: message.slice(0, 500) });
      result.held++;
    }
  }
  return result;
}
