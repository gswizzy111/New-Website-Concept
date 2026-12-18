import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { manychatApiKey } from "@/lib/instagram/config";
import { sendInstagramDm } from "@/lib/instagram/manychat";
import { decideInstagramDm, type DmRow, type DmOrder } from "@/lib/instagram/decide";

/**
 * Sends the Instagram DMs that are due (instagram_messages, queued by the
 * triggers in supabase/migrations/20261218_instagram_updates.sql). Runs every
 * 5 minutes from /api/cron/instagram-send. Each DM is claimed ('sending')
 * before it goes, so two runs never send one twice; one stuck in 'sending'
 * (the run died mid-send) is never resent, it turns 'failed'. Does nothing
 * until MANYCHAT_API_KEY is set.
 */

const STUCK_MS = 10 * 60_000;
const RETRY_AFTER_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;

export type InstagramOutboxResult = {
  notSetUp?: true;
  due: number;
  sent: number;
  skipped: number;
  windowClosed: number;
  failed: number;
  retrying: number;
};

export async function processInstagramOutbox({ limit = 40, budgetMs = 8_000 } = {}): Promise<InstagramOutboxResult> {
  const result: InstagramOutboxResult = { due: 0, sent: 0, skipped: 0, windowClosed: 0, failed: 0, retrying: 0 };
  if (!manychatApiKey()) return { ...result, notSetUp: true };
  const started = Date.now();
  const admin = createAdminClient();

  // A run that died mid-send: never send it again (it may have gone)
  await admin
    .from("instagram_messages")
    .update({ status: "failed", error: "Stopped mid-send; not sent again in case it went" })
    .eq("status", "sending")
    .lt("claimed_at", new Date(Date.now() - STUCK_MS).toISOString());

  const { data: due, error } = await admin
    .from("instagram_messages")
    .select("id, order_id, subscriber_id, kind, step, round, attempts, created_at")
    .eq("status", "queued")
    .lte("send_after", new Date().toISOString())
    .order("id", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`instagram_messages: ${error.message}`);
  result.due = due?.length ?? 0;

  for (const row of (due ?? []) as DmRow[]) {
    if (Date.now() - started > budgetMs) break;

    // Claim it
    const { data: claimed } = await admin
      .from("instagram_messages")
      .update({ status: "sending", claimed_at: new Date().toISOString(), attempts: row.attempts + 1 })
      .eq("id", row.id)
      .eq("status", "queued")
      .select("id");
    if (!claimed?.length) continue;

    const [{ data: order }, { data: contact }, { data: newer }] = await Promise.all([
      admin
        .from("orders")
        .select("id, order_number, status, payment_status, return_method, tracking_number, outbound_tracking_number, outbound_carrier, outbound_tracking_url")
        .eq("id", row.order_id)
        .maybeSingle(),
      admin.from("instagram_contacts").select("subscriber_id, opted_out_at").eq("subscriber_id", row.subscriber_id).maybeSingle(),
      admin
        .from("instagram_messages")
        .select("id")
        .eq("order_id", row.order_id)
        .eq("subscriber_id", row.subscriber_id)
        .eq("status", "queued")
        .gt("id", row.id)
        .limit(1),
    ]);

    const decision = decideInstagramDm(row, (order as DmOrder | null) ?? null, {
      optedOut: !!contact?.opted_out_at,
      contactGone: !contact,
      newerQueued: (newer?.length ?? 0) > 0,
      now: new Date(),
    });

    if (decision.action === "skip") {
      await admin.from("instagram_messages").update({ status: "skipped", skip_reason: decision.reason }).eq("id", row.id);
      result.skipped++;
      continue;
    }

    const sent = await sendInstagramDm(row.subscriber_id, decision.text);
    if (sent.ok) {
      await admin
        .from("instagram_messages")
        .update({ status: "sent", sent_at: new Date().toISOString(), body: decision.text, error: null })
        .eq("id", row.id);
      result.sent++;
    } else if (sent.windowClosed) {
      // Their next UPDATES gets where the order is now
      await admin.from("instagram_messages").update({ status: "window_closed", body: decision.text, error: sent.error }).eq("id", row.id);
      result.windowClosed++;
    } else if (sent.retry && row.attempts + 1 < MAX_ATTEMPTS) {
      await admin
        .from("instagram_messages")
        .update({ status: "queued", send_after: new Date(Date.now() + RETRY_AFTER_MS).toISOString(), error: sent.error })
        .eq("id", row.id);
      result.retrying++;
    } else {
      await admin.from("instagram_messages").update({ status: "failed", body: decision.text, error: sent.error }).eq("id", row.id);
      result.failed++;
    }
  }
  return result;
}
