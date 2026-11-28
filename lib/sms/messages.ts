import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { isMissingTable } from "@/lib/sms/db";

/**
 * Reading the text log for admin pages, and recording delivery status from
 * Telnyx's webhooks. "setUp" means the SMS migration is applied (its tables
 * exist); whether Telnyx keys are set is smsSetupStatus() in lib/sms/config.ts.
 * Phones are E.164 ("+12015551234"): show them with formatPhone().
 */

export type SmsMessageKind = "intro" | "confirmed" | "received" | "progress" | "completed" | "shipped" | "waitlist_confirm" | "waitlist_open" | "reply";
export type SmsMessageStatus = "queued" | "sending" | "sent" | "delivered" | "failed" | "unknown" | "skipped" | "expired";

export type SmsMessageRow = {
  id: string;
  order_id: string | null;
  kind: SmsMessageKind;
  to_phone: string;
  body: string | null;
  status: SmsMessageStatus;
  skip_reason: string | null;
  send_after: string | null;
  claimed_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  attempts: number;
  telnyx_message_id: string | null;
  error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string | null;
  /** Step texts ('progress'): the restoration step, the card's round and the stage event. */
  step?: string | null;
  round?: number | null;
  event_id?: string | null;
};

export type SmsInboundRow = {
  id: string;
  from_phone: string;
  to_phone: string | null;
  body: string | null;
  telnyx_message_id: string | null;
  keyword: string | null;
  order_id: string | null;
  forwarded_at: string | null;
  handled_at: string | null;
  created_at: string;
};

/** Words for the admin pages. */
export const SMS_STATUS_LABELS: Record<SmsMessageStatus, string> = {
  queued: "Waiting",
  sending: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
  unknown: "Unconfirmed",
  skipped: "Not sent",
  expired: "Expired",
};

export const SMS_SKIP_REASON_LABELS: Record<string, string> = {
  order_missing: "The order no longer exists",
  order_cancelled: "Order cancelled",
  order_refunded: "Order refunded",
  status_changed: "The order's status went back",
  superseded: "A later update replaced it",
  no_consent: "No text consent",
  not_us_number: "Not a US or Canada number",
  opted_out: "Opted out (STOP)",
  already_sent: "Already sent in the last 24 hours",
  not_paid: "The order isn't paid",
  step_removed: "The step was taken back",
  no_text: "No text to send",
  older_than_24h: "Over 24 hours old, so not sent",
};

/**
 * Which statuses a delivery update may replace. Webhooks can arrive out of
 * order: "sent" never replaces a final status, a delivery receipt wins over
 * anything but itself, and a failure never replaces "delivered". Pure.
 */
export function deliveryUpdateFrom(status: "sent" | "delivered" | "failed"): SmsMessageStatus[] {
  if (status === "sent") return ["sending", "unknown"];
  if (status === "delivered") return ["sending", "sent", "unknown", "failed"];
  return ["sending", "sent", "unknown"];
}

/** Records Telnyx's delivery news for a text we sent. Never throws. */
export async function markDelivery(telnyxMessageId: string, status: "sent" | "delivered" | "failed", error?: string | null): Promise<void> {
  if (PREVIEW_MODE || !telnyxMessageId) return;
  try {
    const now = new Date().toISOString();
    const patch: Record<string, unknown> =
      status === "sent"
        ? { status: "sent", sent_at: now }
        : status === "delivered"
          ? { status: "delivered", delivered_at: now, error: null }
          : { status: "failed", error: (error ?? "Not delivered.").slice(0, 1000) };
    const { error: dbError } = await createAdminClient()
      .from("sms_messages")
      .update(patch)
      .eq("telnyx_message_id", telnyxMessageId)
      .in("status", deliveryUpdateFrom(status));
    if (dbError && !isMissingTable(dbError)) console.error("[sms] delivery status not saved:", dbError.message);
  } catch (err) {
    console.error("[sms] delivery status not saved:", err instanceof Error ? err.message : String(err));
  }
}

/** One order's text consent, opt-out state and texts, for the admin order page. Never throws. */
export async function smsForOrder(orderId: string): Promise<{
  setUp: boolean;
  consent: { phone: string; source: string; createdAt: string } | null;
  optedOut: boolean;
  messages: SmsMessageRow[];
}> {
  const empty = { setUp: false, consent: null, optedOut: false, messages: [] as SmsMessageRow[] };
  try {
    const db = createAdminClient();
    const [consentRes, messagesRes] = await Promise.all([
      db.from("sms_consents").select("phone_e164, source, created_at").eq("order_id", orderId)
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1),
      db.from("sms_messages").select("*").eq("order_id", orderId).order("created_at", { ascending: false }).limit(50),
    ]);
    if (isMissingTable(consentRes.error) || isMissingTable(messagesRes.error)) return empty;
    if (consentRes.error) console.error("[sms] order consent read failed:", consentRes.error.message);
    if (messagesRes.error) console.error("[sms] order texts read failed:", messagesRes.error.message);
    const c = consentRes.data?.[0];
    const consent = c ? { phone: String(c.phone_e164), source: String(c.source), createdAt: String(c.created_at) } : null;
    let optedOut = false;
    if (consent) {
      const { data, error } = await db.from("sms_opt_events").select("event").eq("phone_e164", consent.phone)
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
      if (error && !isMissingTable(error)) console.error("[sms] opt-out read failed:", error.message);
      optedOut = data?.[0]?.event === "opt_out";
    }
    return { setUp: true, consent, optedOut, messages: (messagesRes.data ?? []) as SmsMessageRow[] };
  } catch (err) {
    console.error("[sms] order texts read failed:", err instanceof Error ? err.message : String(err));
    return empty;
  }
}

/** Phones whose latest event is an opt-out, newest first, from events newest first. Pure. */
export function currentOptOuts(
  events: { phone_e164: string; event: string; keyword: string | null; created_at: string }[],
): { phone: string; at: string; keyword: string | null }[] {
  const seen = new Set<string>();
  const out: { phone: string; at: string; keyword: string | null }[] = [];
  for (const e of events) {
    if (seen.has(e.phone_e164)) continue;
    seen.add(e.phone_e164);
    if (e.event === "opt_out") out.push({ phone: e.phone_e164, at: e.created_at, keyword: e.keyword });
  }
  return out;
}

/** Recent texts, replies and current opt-outs, for /admin/texts. Never throws. */
export async function recentSms(o?: { limit?: number }): Promise<{
  setUp: boolean;
  messages: SmsMessageRow[];
  inbound: SmsInboundRow[];
  optOuts: { phone: string; at: string; keyword: string | null }[];
}> {
  const empty = { setUp: false, messages: [] as SmsMessageRow[], inbound: [] as SmsInboundRow[], optOuts: [] };
  const limit = Math.max(1, Math.min(o?.limit ?? 100, 500));
  try {
    const db = createAdminClient();
    const [messagesRes, inboundRes, eventsRes] = await Promise.all([
      db.from("sms_messages").select("*").order("created_at", { ascending: false }).limit(limit),
      db.from("sms_inbound").select("*").order("created_at", { ascending: false }).limit(limit),
      db.from("sms_opt_events").select("phone_e164, event, keyword, created_at")
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1000),
    ]);
    if ([messagesRes, inboundRes, eventsRes].some((r) => isMissingTable(r.error))) return empty;
    for (const [what, r] of [["texts", messagesRes], ["replies", inboundRes], ["opt-outs", eventsRes]] as const) {
      if (r.error) console.error(`[sms] ${what} read failed:`, r.error.message);
    }
    return {
      setUp: true,
      messages: (messagesRes.data ?? []) as SmsMessageRow[],
      inbound: (inboundRes.data ?? []) as SmsInboundRow[],
      optOuts: currentOptOuts((eventsRes.data ?? []) as { phone_e164: string; event: string; keyword: string | null; created_at: string }[]),
    };
  } catch (err) {
    console.error("[sms] texts read failed:", err instanceof Error ? err.message : String(err));
    return empty;
  }
}
