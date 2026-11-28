import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { smsConfigured } from "@/lib/sms/config";
import { isMissingTable } from "@/lib/sms/db";
import { toE164, maskPhone } from "@/lib/sms/phone";
import { nextSendTime, sendWindowForState, UNKNOWN_STATE_WINDOW, type SendWindow } from "@/lib/sms/quiet-hours";
import { sendSms, TELNYX_OPTED_OUT_CODE, type SendSmsResult } from "@/lib/sms/telnyx";
import { gsm, orderSmsText, progressSmsText, SMS_WAITLIST_CONFIRM_TEXT, type OrderSmsKind } from "@/lib/sms/templates";
import { trackingLink } from "@/lib/tracking-carrier";
import { isOptedOut, recordOptEvent } from "@/lib/sms/opt-outs";

/**
 * The send side of texts (docs/sms.md).
 *
 * Order texts (confirmed, received, each restoration step, completed,
 * shipped) and waitlist confirmations are queued in sms_messages by the
 * database triggers
 * (migration 20261128_sms_texts.sql) and sent by processSmsOutbox(), which
 * the scheduled job /api/cron/sms-send runs every 5 minutes. Before each
 * order text goes out it checks, at that moment: the order still exists and
 * isn't cancelled or refunded (a confirmation also needs it paid), its
 * status still fits the text, the order has a consent (the phone is the
 * latest consent's), the phone is a US/Canada number and hasn't opted out,
 * no later text for the order makes this one pointless, the text is under
 * 24 hours old, and it's 9:00-20:00 for the customer (else it waits for the
 * next opening). A step text ('progress') also needs the order still in the
 * shop and its stage event still there, and only the newest of an order's
 * waiting step texts goes (the older ones are 'superseded'), so a customer
 * never gets a burst of steps. An existing order's intro text goes before
 * any other text for that order (the others wait while it's queued or
 * sending). A waitlist confirmation needs a waitlist consent, no
 * opt-out and none sent to that phone in the last 24 hours; with no state
 * to go by it goes 12:00-20:00 Eastern, like every text without a state.
 *
 * Telnyx's answer decides the rest: taken -> 'sent' (the delivery webhook
 * later makes it 'delivered' or 'failed'); a clear refusal -> 'failed' (and
 * an opt-out event when the refusal is "Blocked (STOP)"); busy (429, queue
 * full) -> back in the queue for 2 minutes; an account problem (bad key,
 * spend limit, number not on the profile ...) -> back in the queue for 30
 * minutes, so texts go out once it's fixed (or expire after 24 hours);
 * no answer, a 5xx or a timeout -> 'unknown', never retried (it may have
 * gone out).
 *
 * sendOneOffSms() sends a reply or a waitlist text at once and logs it. A
 * waitlist text outside texting hours (12:00-20:00 Eastern) is queued with
 * its text for the next opening instead; the send job then sends it after
 * checking the opt-out, the consent and the 24-hour rule again (one waitlist
 * text of each kind per phone per 24 hours, whatever its wording: the text
 * differs by first name, and one phone can be on several parts of a blast)
 * (and expires it after 24 hours, like order texts).
 */

export type ProcessSmsOutboxResult = { sent: number; held: number; skipped: number; failed: number; expired: number; notSetUp?: boolean };

export const ORDER_TEXT_MAX_AGE_MS = 24 * 3_600_000;
export const RETRY_LATER_MS = 2 * 60_000;
export const ACCOUNT_PROBLEM_WAIT_MS = 30 * 60_000;
/** A 'sending' row older than this was cut off mid-send: 'unknown'. */
export const STALE_SENDING_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 12;
/** How long an order's other texts wait for its intro text before looking again. */
export const INTRO_WAIT_MS = 5 * 60_000;

/** Telnyx refusals about the account or number, not this text or customer. */
const ACCOUNT_PROBLEM_CODES = new Set([
  "10009", "20001", "20006", "20008", // authentication
  "40100", // number not messaging-enabled
  "40305", // from number not on the messaging profile
  "40311", "40312", "40313", "40314", // profile secret, profile or messaging disabled
  "40315", "40320", "40321", // unhealthy, pending or no usable sender
  "40329", "40330", "40331", // toll-free not verified / provisioned, missing whitelist
  "40333", // spend limit reached
]);

export type SkipReason =
  | "order_missing"
  | "order_cancelled"
  | "order_refunded"
  | "status_changed"
  | "no_consent"
  | "not_us_number"
  | "opted_out"
  | "superseded"
  | "already_sent"
  | "no_text"
  | "not_paid"
  | "step_removed";

export type OutboxRow = {
  id: string;
  order_id: string | null;
  kind: string;
  to_phone: string;
  /** Waitlist texts carry their text from the start; order texts get it when sent. */
  body?: string | null;
  /** Step texts: the restoration step, the card's round and the stage event that started it. */
  step?: string | null;
  round?: number | null;
  event_id?: string | null;
  attempts: number;
  created_at: string;
};

export type OutboxOrder = {
  id: string;
  order_number: string | null;
  status: string | null;
  payment_status: string | null;
  tracking_number: string | null;
  outbound_tracking_number: string | null;
  outbound_carrier: string | null;
  outbound_tracking_url: string | null;
  ship_from_address: unknown;
};

const ORDER_KINDS: ReadonlySet<string> = new Set(["intro", "confirmed", "received", "progress", "completed", "shipped"]);
type OrderTextKind = OrderSmsKind | "progress";
/** Texts that aren't about an order: sent on the phone's waitlist consent. */
export const WAITLIST_KINDS: ReadonlySet<string> = new Set(["waitlist_confirm", "waitlist_open"]);
const STATUS_RANK: Record<string, number> = {
  awaiting_payment: 0, awaiting_cards: 1, received: 2, in_progress: 3, completed: 4, shipped_back: 5, delivered: 6,
};
/** The order statuses each text fits: below, the status went back; above, the text is out of date. */
const KIND_RANKS: Record<OrderTextKind, [number, number]> = {
  // An existing order's intro fits until it's delivered (the shipped text still follows it)
  intro: [0, 5],
  confirmed: [0, 1], received: [2, 3], progress: [2, 3], completed: [4, 4], shipped: [5, 5],
};
/** Texts that make an earlier one pointless when both are waiting. */
const LATER_KINDS: Record<OrderTextKind, OrderTextKind[]> = {
  intro: [],
  confirmed: ["received", "completed", "shipped"],
  received: ["completed", "shipped"],
  // Step texts give way to a newer step text (newerProgress) and need the order in the shop
  progress: ["completed", "shipped"],
  completed: ["shipped"],
  shipped: [],
};

/** The state on the order's address (where the customer is). */
export function orderState(order: Pick<OutboxOrder, "ship_from_address">): string | null {
  const a = order.ship_from_address;
  if (!a || typeof a !== "object") return null;
  const s = (a as Record<string, unknown>).state;
  return typeof s === "string" && s.trim() ? s.trim() : null;
}

/** The return tracking link exactly as the order pages build it. */
export function orderTrackingUrl(order: Pick<OutboxOrder, "tracking_number" | "outbound_tracking_number" | "outbound_carrier" | "outbound_tracking_url">): string | null {
  const n = order.tracking_number?.trim();
  if (!n) return null;
  return order.outbound_tracking_number === order.tracking_number
    ? trackingLink(n, order.outbound_carrier ?? null, order.outbound_tracking_url ?? null)
    : trackingLink(n);
}

export type OrderTextDecision =
  | { action: "send"; to: string; text: string }
  | { action: "hold"; sendAfter: Date }
  | { action: "skip"; reason: SkipReason }
  | { action: "expire" };

/** What to do with one claimed order text, from what's true right now. Pure. */
export function decideOrderText(i: {
  row: OutboxRow;
  order: OutboxOrder | null;
  /** The latest consent's phone for the order, null when there's none. */
  consentPhone: string | null;
  /** Whether that phone's latest opt event is an opt-out. */
  optedOut: boolean;
  /** Kinds of this order's other texts that are waiting or went out. */
  otherKinds: string[];
  /** Step texts: a newer step text for the order is waiting or went out. */
  newerProgress?: boolean;
  /** Step texts: the stage event that started it was removed. */
  stageEventGone?: boolean;
  /**
   * The order's intro text (existing orders) hasn't gone out or been skipped
   * yet: when it is due (its send_after). Everything else waits for it.
   */
  introPendingUntil?: Date | null;
  now: Date;
}): OrderTextDecision {
  const { row, order, now } = i;
  const kind = row.kind as OrderTextKind;
  if (!ORDER_KINDS.has(kind) || !order) return { action: "skip", reason: "order_missing" };
  if (order.status === "cancelled") return { action: "skip", reason: "order_cancelled" };
  if (order.payment_status === "refunded") return { action: "skip", reason: "order_refunded" };
  if (kind === "confirmed" && order.payment_status !== "paid") return { action: "skip", reason: "not_paid" };
  const rank = STATUS_RANK[order.status ?? ""];
  if (rank === undefined || rank < KIND_RANKS[kind][0]) return { action: "skip", reason: "status_changed" };
  if (rank > KIND_RANKS[kind][1]) return { action: "skip", reason: "superseded" };
  if (!i.consentPhone) return { action: "skip", reason: "no_consent" };
  const to = toE164(i.consentPhone);
  if (!to) return { action: "skip", reason: "not_us_number" };
  if (i.optedOut) return { action: "skip", reason: "opted_out" };
  if (LATER_KINDS[kind].some((k) => i.otherKinds.includes(k))) return { action: "skip", reason: "superseded" };
  if (kind === "progress") {
    if (i.newerProgress) return { action: "skip", reason: "superseded" };
    if (i.stageEventGone) return { action: "skip", reason: "step_removed" };
  }
  const created = Date.parse(row.created_at);
  if (!Number.isFinite(created) || now.getTime() - created > ORDER_TEXT_MAX_AGE_MS) return { action: "expire" };
  // The intro goes first; the rest look again in a few minutes
  if (kind !== "intro" && i.introPendingUntil) {
    return { action: "hold", sendAfter: new Date(Math.max(now.getTime() + INTRO_WAIT_MS, i.introPendingUntil.getTime() + INTRO_WAIT_MS)) };
  }
  const next = nextSendTime(now, sendWindowForState(orderState(order)));
  if (next) return { action: "hold", sendAfter: next };
  const text = kind === "progress"
    ? progressSmsText(row.step ?? "", { orderNumber: order.order_number ?? "" })
    : orderSmsText(kind, {
      orderNumber: order.order_number ?? "",
      trackingUrl: kind === "shipped" ? orderTrackingUrl(order) : null,
    });
  if (!text) return { action: "skip", reason: "no_text" };
  return { action: "send", to, text };
}

/** A waitlist row's text: the "we're open" text it was saved with, or the signup confirmation. */
export function waitlistRowText(row: Pick<OutboxRow, "kind" | "body">): string {
  const body = (row.body ?? "").trim();
  if (row.kind === "waitlist_confirm") return body || SMS_WAITLIST_CONFIRM_TEXT;
  return body;
}

/**
 * What to do with a claimed waitlist text: the signup confirmation or a
 * "we're open" text queued outside texting hours. Neither has a state to go
 * by: both go 12:00-20:00 Eastern. Pure.
 */
export function decideWaitlistText(i: {
  row: OutboxRow;
  optedOut: boolean;
  hasConsent: boolean;
  /** A waitlist text of this kind already went (or may have gone) to this phone in the last 24 hours. */
  duplicate: boolean;
  now: Date;
}): OrderTextDecision {
  const { row, now } = i;
  if (!WAITLIST_KINDS.has(row.kind)) return { action: "skip", reason: "no_text" };
  const to = toE164(row.to_phone);
  if (!to) return { action: "skip", reason: "not_us_number" };
  const text = waitlistRowText(row);
  if (!text) return { action: "skip", reason: "no_text" };
  if (i.optedOut) return { action: "skip", reason: "opted_out" };
  if (!i.hasConsent) return { action: "skip", reason: "no_consent" };
  if (i.duplicate) return { action: "skip", reason: "already_sent" };
  const created = Date.parse(row.created_at);
  if (!Number.isFinite(created) || now.getTime() - created > ORDER_TEXT_MAX_AGE_MS) return { action: "expire" };
  const next = nextSendTime(now, WAITLIST_WINDOW);
  if (next) return { action: "hold", sendAfter: next };
  return { action: "send", to, text };
}

export type SendOutcome =
  | { kind: "sent"; patch: Record<string, unknown> }
  | { kind: "retry"; patch: Record<string, unknown>; stopRun: boolean }
  | { kind: "failed"; patch: Record<string, unknown>; optOut: boolean }
  | { kind: "unknown"; patch: Record<string, unknown> };

/** sms_messages changes for Telnyx's answer. Pure. */
export function outcomeForSend(r: SendSmsResult, i: { body: string; attempts: number; now: Date }): SendOutcome {
  const nowIso = i.now.toISOString();
  const base = { body: i.body };
  if (r.id) {
    return { kind: "sent", patch: { ...base, status: "sent", telnyx_message_id: r.id, sent_at: nowIso, error: null } };
  }
  const err = r.error ?? "Telnyx refused the text.";
  const withCode = r.code && !/^http_/.test(r.code) && !err.includes(r.code) ? `${err} (${r.code})` : err;
  if (r.definite && (r.retryLater || r.httpStatus === 401 || ACCOUNT_PROBLEM_CODES.has(r.code ?? ""))) {
    if (i.attempts >= MAX_ATTEMPTS) {
      return { kind: "failed", optOut: false, patch: { ...base, status: "failed", error: `Gave up after ${i.attempts} tries: ${withCode}` } };
    }
    const wait = r.retryLater ? RETRY_LATER_MS : ACCOUNT_PROBLEM_WAIT_MS;
    return {
      kind: "retry",
      stopRun: true,
      patch: { status: "queued", claimed_at: null, send_after: new Date(i.now.getTime() + wait).toISOString(), error: withCode },
    };
  }
  if (r.definite) {
    return { kind: "failed", optOut: r.code === TELNYX_OPTED_OUT_CODE, patch: { ...base, status: "failed", error: withCode } };
  }
  return { kind: "unknown", patch: { ...base, status: "unknown", error: `${withCode} Not retried: it may have gone out.` } };
}

/** Everything processSmsOutbox reads and writes, so tests can stand in for the database. */
export interface OutboxStore {
  /** 'sending' rows claimed before `before` -> 'unknown'. */
  sweepStale(before: Date): Promise<void>;
  /** claim_sms_messages(limit); "not_set_up" when the migration isn't applied. */
  claim(limit: number): Promise<OutboxRow[] | "not_set_up">;
  order(orderId: string): Promise<OutboxOrder | null>;
  consentPhone(orderId: string): Promise<string | null>;
  optedOut(phone: string): Promise<boolean>;
  /** Kinds of the order's other texts that are queued, sending, sent or delivered. */
  otherKinds(orderId: string, exceptId: string): Promise<string[]>;
  /** A step text for the order newer than this one is waiting or went (or may have gone) out. */
  newerProgress(orderId: string, row: Pick<OutboxRow, "id" | "created_at">): Promise<boolean>;
  /** The stage event (order_events row) still exists. */
  stageEventExists(eventId: string): Promise<boolean>;
  /** When the order's intro text still waiting or being sent (queued / sending) is due, or null when there's none. */
  introPending(orderId: string, exceptId: string): Promise<Date | null>;
  /** The phone has a waitlist text consent. */
  waitlistConsent(phone: string): Promise<boolean>;
  /** Another row of this kind went (or may have gone) to the phone in the last 24 hours, whatever its text. */
  sentRecently(phone: string, kind: string, exceptId: string): Promise<boolean>;
  update(id: string, patch: Record<string, unknown>): Promise<void>;
  /** Claimed rows that weren't tried: back to 'queued' as they were. */
  release(ids: string[], patch?: Record<string, unknown>): Promise<void>;
  recordOptOut(phone: string): Promise<void>;
}

/**
 * Sends one text. No Idempotency-Key: a text is never sent again after an
 * unclear answer, and a key reused on a later try (a busy retry, a text whose
 * tracking link changed) could replay the old refusal or be refused.
 */
export type Sender = (to: string, text: string) => Promise<SendSmsResult>;

/** The send job's loop, on any store and sender. */
export async function runOutbox(deps: {
  store: OutboxStore;
  send: Sender;
  now?: () => Date;
  limit?: number;
  budgetMs?: number;
}): Promise<ProcessSmsOutboxResult> {
  const now = deps.now ?? (() => new Date());
  const result: ProcessSmsOutboxResult = { sent: 0, held: 0, skipped: 0, failed: 0, expired: 0 };
  const limit = Math.max(1, Math.min(deps.limit ?? 50, 200));
  const started = Date.now();
  const deadline = started + (deps.budgetMs ?? 8_000);
  const { store } = deps;

  await store.sweepStale(new Date(now().getTime() - STALE_SENDING_MS));

  let left = limit;
  let stop = false;
  while (left > 0 && !stop && Date.now() < deadline) {
    const rows = await store.claim(Math.min(10, left));
    if (rows === "not_set_up") return { ...result, notSetUp: true };
    if (!rows.length) break;
    left -= rows.length;

    for (let n = 0; n < rows.length; n++) {
      const row = rows[n];
      if (stop || Date.now() >= deadline) {
        await store.release(rows.slice(n).map((r) => r.id));
        stop = true;
        break;
      }
      try {
        let d: OrderTextDecision;
        let order: OutboxOrder | null = null;
        if (WAITLIST_KINDS.has(row.kind)) {
          const phone = toE164(row.to_phone);
          const body = waitlistRowText(row);
          const optedOut = phone ? await store.optedOut(phone) : false;
          const hasConsent = phone ? await store.waitlistConsent(phone) : false;
          const duplicate = phone && body ? await store.sentRecently(phone, row.kind, row.id) : false;
          d = decideWaitlistText({ row, optedOut, hasConsent, duplicate, now: now() });
        } else {
          order = row.order_id ? await store.order(row.order_id) : null;
          const consentPhone = row.order_id ? await store.consentPhone(row.order_id) : null;
          const phone = toE164(consentPhone);
          const optedOut = phone ? await store.optedOut(phone) : false;
          const otherKinds = row.order_id ? await store.otherKinds(row.order_id, row.id) : [];
          const progress = row.kind === "progress" && !!row.order_id;
          const newerProgress = progress ? await store.newerProgress(row.order_id!, row) : false;
          const stageEventGone = progress && row.event_id ? !(await store.stageEventExists(row.event_id)) : false;
          const introPendingUntil = row.kind !== "intro" && row.order_id ? await store.introPending(row.order_id, row.id) : null;
          d = decideOrderText({ row, order, consentPhone, optedOut, otherKinds, newerProgress, stageEventGone, introPendingUntil, now: now() });
        }

        if (d.action === "skip") {
          await store.update(row.id, { status: "skipped", skip_reason: d.reason });
          result.skipped++;
        } else if (d.action === "expire") {
          await store.update(row.id, { status: "expired", skip_reason: "older_than_24h" });
          result.expired++;
        } else if (d.action === "hold") {
          await store.update(row.id, { status: "queued", claimed_at: null, send_after: d.sendAfter.toISOString() });
          result.held++;
        } else {
          const patchTo = d.to !== row.to_phone ? { to_phone: d.to } : {};
          const r = await deps.send(d.to, d.text);
          const o = outcomeForSend(r, { body: d.text, attempts: row.attempts, now: now() });
          await store.update(row.id, { ...patchTo, ...o.patch });
          if (o.kind === "sent") result.sent++;
          else if (o.kind === "retry") {
            result.held++;
            if (o.stopRun) stop = true;
          } else if (o.kind === "failed") {
            result.failed++;
            if (o.optOut) await store.recordOptOut(d.to);
          } else {
            // 'unknown' is counted with failed: it needs a person to look
            result.failed++;
          }
          if (o.kind !== "sent") console.error(`[sms] ${row.kind} text${row.order_id ? ` for order ${order?.order_number ?? row.order_id}` : ""} to ${maskPhone(d.to)}: ${o.kind}: ${r.error}`);
        }
      } catch (err) {
        // A read failed: nothing went out; try again at the next run
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[sms] couldn't check text ${row.id}:`, message);
        await store
          .release([row.id], { send_after: new Date(now().getTime() + 5 * 60_000).toISOString(), error: message.slice(0, 500) })
          .catch(() => {});
        result.held++;
      }
    }
  }
  return result;
}

type Db = ReturnType<typeof createAdminClient>;

function check(error: { code?: string; message?: string } | null, what: string): void {
  if (error) throw new Error(`${what}: ${error.message ?? error.code ?? "unknown error"}`);
}

/** The real store: Supabase with the service role. */
export function supabaseOutboxStore(db: Db = createAdminClient()): OutboxStore {
  return {
    async sweepStale(before) {
      const { error } = await db
        .from("sms_messages")
        .update({ status: "unknown", error: "The send job stopped while sending this text; it may or may not have gone out. Not retried." })
        .eq("status", "sending")
        .lt("claimed_at", before.toISOString());
      if (error && !isMissingTable(error)) console.error("[sms] stale sweep failed:", error.message);
    },
    async claim(limit) {
      const { data, error } = await db.rpc("claim_sms_messages", { p_limit: limit });
      if (error) {
        if (isMissingTable(error)) return "not_set_up";
        throw new Error(`claim_sms_messages: ${error.message}`);
      }
      return (data ?? []) as OutboxRow[];
    },
    async order(orderId) {
      const { data, error } = await db
        .from("orders")
        .select("id, order_number, status, payment_status, tracking_number, outbound_tracking_number, outbound_carrier, outbound_tracking_url, ship_from_address")
        .eq("id", orderId)
        .maybeSingle();
      check(error, "order");
      return (data as OutboxOrder | null) ?? null;
    },
    async consentPhone(orderId) {
      const { data, error } = await db
        .from("sms_consents")
        .select("phone_e164")
        .eq("order_id", orderId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);
      check(error, "consent");
      return (data?.[0]?.phone_e164 as string | undefined) ?? null;
    },
    async optedOut(phone) {
      const { data, error } = await db
        .from("sms_opt_events")
        .select("event")
        .eq("phone_e164", phone)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);
      check(error, "opt-out check");
      return data?.[0]?.event === "opt_out";
    },
    async otherKinds(orderId, exceptId) {
      const { data, error } = await db
        .from("sms_messages")
        .select("kind")
        .eq("order_id", orderId)
        .neq("id", exceptId)
        .in("status", ["queued", "sending", "sent", "delivered"]);
      check(error, "order texts");
      return (data ?? []).map((r) => String(r.kind));
    },
    async newerProgress(orderId, row) {
      // Newer: created later, or at the same moment with a larger id (a bulk move)
      const { data, error } = await db
        .from("sms_messages")
        .select("id, created_at")
        .eq("order_id", orderId)
        .eq("kind", "progress")
        .neq("id", row.id)
        .gte("created_at", row.created_at)
        .in("status", ["queued", "sending", "sent", "delivered", "unknown"])
        .limit(50);
      check(error, "step texts");
      const at = Date.parse(row.created_at);
      return (data ?? []).some((r) => {
        const t = Date.parse(String(r.created_at));
        return t > at || (t === at && String(r.id) > row.id);
      });
    },
    async introPending(orderId, exceptId) {
      const { data, error } = await db
        .from("sms_messages")
        .select("id, send_after")
        .eq("order_id", orderId)
        .eq("kind", "intro")
        .neq("id", exceptId)
        .in("status", ["queued", "sending"])
        .limit(1);
      check(error, "intro text");
      const row = data?.[0] as { send_after?: string | null } | undefined;
      if (!row) return null;
      const at = row.send_after ? new Date(row.send_after) : new Date();
      return Number.isFinite(at.getTime()) ? at : new Date();
    },
    async stageEventExists(eventId) {
      const { data, error } = await db.from("order_events").select("id").eq("id", eventId).limit(1);
      check(error, "stage event");
      return (data?.length ?? 0) > 0;
    },
    async waitlistConsent(phone) {
      const { data, error } = await db.from("sms_consents").select("id").eq("phone_e164", phone).eq("source", "waitlist").limit(1);
      check(error, "waitlist consent");
      return (data?.length ?? 0) > 0;
    },
    async sentRecently(phone, kind, exceptId) {
      const { data, error } = await db
        .from("sms_messages")
        .select("id")
        .eq("to_phone", phone)
        .eq("kind", kind)
        .neq("id", exceptId)
        // Not 'sending': two claimed in one run would skip each other (the first sends, the next sees it sent)
        .in("status", ["sent", "delivered", "unknown"])
        .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString())
        .limit(1);
      check(error, "recent texts");
      return (data?.length ?? 0) > 0;
    },
    async update(id, patch) {
      const { error } = await db.from("sms_messages").update(patch).eq("id", id);
      if (error) console.error(`[sms] couldn't save text ${id}:`, error.message);
    },
    async release(ids, patch) {
      if (!ids.length) return;
      const { error } = await db
        .from("sms_messages")
        .update({ status: "queued", claimed_at: null, ...(patch ?? {}) })
        .in("id", ids)
        .eq("status", "sending");
      if (error) console.error("[sms] couldn't release texts:", error.message);
    },
    async recordOptOut(phone) {
      await recordOptEvent(phone, "opt_out", null, "carrier");
    },
  };
}

/** The send job: due order texts out, within Telnyx and quiet-hour rules. */
export async function processSmsOutbox(o?: { limit?: number; budgetMs?: number }): Promise<ProcessSmsOutboxResult> {
  if (PREVIEW_MODE || !smsConfigured()) return { sent: 0, held: 0, skipped: 0, failed: 0, expired: 0, notSetUp: true };
  return runOutbox({ store: supabaseOutboxStore(), send: sendSms, limit: o?.limit, budgetMs: o?.budgetMs });
}

// ── One-off texts (replies, waitlist) ────────────────────────────────────────

/**
 * Texting hours for waitlist texts (no state to go by): 12:00-20:00
 * Eastern, 9:00-17:00 Pacific, the same as any text without a state.
 * Outside them a waitlist text waits for noon Eastern in the queue.
 */
export const WAITLIST_WINDOW: SendWindow = UNKNOWN_STATE_WINDOW;

export type OneOffInput = {
  to: string;
  text: string;
  kind: "reply" | "waitlist_open";
  orderId?: string | null;
  createdBy?: string | null;
  /** The admin "Send a test text" only: skips the consent check (never the opt-out check). */
  allowWithoutConsent?: boolean;
};

export type OneOffResult = {
  ok: boolean;
  error: string | null;
  /** A waitlist text outside texting hours: saved, and goes out at the next opening (noon Eastern). */
  queued?: boolean;
};

export interface OneOffStore {
  optedOut(phone: string): Promise<boolean>;
  /** reply: the phone texted us (last 60 days) or has any consent. waitlist_open: a waitlist consent. */
  hasConsent(phone: string, kind: OneOffInput["kind"]): Promise<boolean>;
  /**
   * A text of this kind to this phone in the last 24 hours that went, may
   * have gone or is waiting to go out, whatever its wording. Throws when it
   * can't tell (nothing is sent then).
   */
  sentRecently(phone: string, kind: OneOffInput["kind"]): Promise<boolean>;
  insert(row: Record<string, unknown>): Promise<{ id: string } | { error: string; notSetUp: boolean }>;
  update(id: string, patch: Record<string, unknown>): Promise<void>;
  recordOptOut(phone: string): Promise<void>;
}

const NOT_SET_UP = "Texts aren't set up yet.";

/** Sends one text now and logs it in sms_messages. Never throws. */
export async function runOneOff(
  i: OneOffInput,
  deps: { store: OneOffStore; send: Sender; now?: () => Date; retryWaitMs?: number },
): Promise<OneOffResult> {
  const now = deps.now ?? (() => new Date());
  const { store } = deps;
  const to = toE164(i.to);
  if (!to) return { ok: false, error: "That isn't a US or Canada phone number." };
  const text = gsm(String(i.text ?? "")).trim();
  if (!text) return { ok: false, error: "The text is empty." };
  if (text.length > 1000) return { ok: false, error: "The text is too long (1,000 characters at most)." };
  if (i.kind !== "reply" && i.kind !== "waitlist_open") return { ok: false, error: "Unknown text type." };

  const base = { kind: i.kind, to_phone: to, order_id: i.orderId ?? null, created_by: i.createdBy ?? null };
  const logSkip = async (reason: SkipReason, error: string) => {
    const r = await store.insert({ ...base, body: text, status: "skipped", skip_reason: reason });
    if ("error" in r && r.notSetUp) return { ok: false, error: NOT_SET_UP };
    return { ok: false, error };
  };

  if (await store.optedOut(to)) return logSkip("opted_out", "This number opted out of texts (replied STOP). They can text START to opt back in.");
  if (!i.allowWithoutConsent && !(await store.hasConsent(to, i.kind))) {
    return logSkip("no_consent", i.kind === "waitlist_open"
      ? "No waitlist text consent for this number."
      : "This number hasn't texted us or agreed to texts.");
  }
  if (i.kind === "waitlist_open" && (await store.sentRecently(to, i.kind))) {
    return logSkip("already_sent", "This number already got a waitlist text in the last 24 hours.");
  }

  const nowIso = now().toISOString();
  // Outside texting hours a waitlist text waits in the queue for the next
  // opening; the send job checks it all again then
  if (i.kind === "waitlist_open") {
    const next = nextSendTime(now(), WAITLIST_WINDOW);
    if (next) {
      const queued = await store.insert({ ...base, body: text, status: "queued", send_after: next.toISOString(), attempts: 0 });
      if ("error" in queued) return { ok: false, error: queued.notSetUp ? NOT_SET_UP : `Couldn't queue the text: ${queued.error}` };
      return { ok: true, error: null, queued: true };
    }
  }
  const inserted = await store.insert({ ...base, body: text, status: "sending", claimed_at: nowIso, attempts: 1 });
  if ("error" in inserted) return { ok: false, error: inserted.notSetUp ? NOT_SET_UP : `Couldn't log the text, so it wasn't sent: ${inserted.error}` };

  let r = await deps.send(to, text);
  let attempts = 1;
  if (!r.id && r.retryLater) {
    // Busy: a clear refusal, so one more try is safe
    await new Promise((res) => setTimeout(res, deps.retryWaitMs ?? 1500));
    r = await deps.send(to, text);
    attempts = 2;
  }
  const o = outcomeForSend(r, { body: text, attempts: 0, now: now() });
  // One-offs are never re-queued: a refusal of any kind is final here
  const patch = o.kind === "retry" ? { body: text, status: "failed", error: o.patch.error } : o.patch;
  await store.update(inserted.id, { ...patch, attempts });
  if (o.kind === "sent") return { ok: true, error: null };
  if (o.kind === "failed" && o.optOut) await store.recordOptOut(to);
  console.error(`[sms] ${i.kind} text to ${maskPhone(to)}: ${o.kind}: ${r.error}`);
  if (o.kind === "unknown") return { ok: false, error: `${r.error ?? "Telnyx didn't answer."} It may have gone out, so it won't be retried.` };
  return { ok: false, error: r.error ?? "Telnyx refused the text." };
}

export function supabaseOneOffStore(db: Db = createAdminClient()): OneOffStore {
  return {
    async optedOut(phone) {
      return isOptedOut(phone);
    },
    async hasConsent(phone, kind) {
      if (kind === "waitlist_open") {
        const { data, error } = await db.from("sms_consents").select("id").eq("phone_e164", phone).eq("source", "waitlist").limit(1);
        if (error) return false;
        return (data?.length ?? 0) > 0;
      }
      const since = new Date(Date.now() - 60 * 24 * 3_600_000).toISOString();
      const [inbound, consent] = await Promise.all([
        db.from("sms_inbound").select("id").eq("from_phone", phone).gte("created_at", since).limit(1),
        db.from("sms_consents").select("id").eq("phone_e164", phone).limit(1),
      ]);
      return (!inbound.error && (inbound.data?.length ?? 0) > 0) || (!consent.error && (consent.data?.length ?? 0) > 0);
    },
    async sentRecently(phone, kind) {
      const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
      const { data, error } = await db
        .from("sms_messages")
        .select("id")
        .eq("to_phone", phone)
        .eq("kind", kind)
        .in("status", ["queued", "sending", "sent", "delivered", "unknown"])
        .gte("created_at", since)
        .limit(1);
      // Can't tell: send nothing (sendOneOffSms answers with the error)
      check(error, "recent texts");
      return (data?.length ?? 0) > 0;
    },
    async insert(row) {
      const { data, error } = await db.from("sms_messages").insert(row).select("id").single();
      if (error || !data) return { error: error?.message ?? "no row", notSetUp: isMissingTable(error) };
      return { id: String(data.id) };
    },
    async update(id, patch) {
      const { error } = await db.from("sms_messages").update(patch).eq("id", id);
      if (error) console.error(`[sms] couldn't save text ${id}:`, error.message);
    },
    async recordOptOut(phone) {
      await recordOptEvent(phone, "opt_out", null, "carrier");
    },
  };
}

/**
 * Sends one reply or waitlist text now, logged in sms_messages. Refuses
 * opted-out numbers (logged as skipped) and, unless allowWithoutConsent (the
 * admin test text), numbers without consent: a waitlist consent for
 * waitlist_open; for a reply, a text from that number in the last 60 days or
 * any consent. A number that got (or is waiting for) a waitlist text in the
 * last 24 hours isn't sent another, whatever its wording. Outside texting hours
 * (12:00-20:00 Eastern) a waitlist text is queued for noon Eastern and the
 * answer is { ok: true, queued: true }. `error` carries Telnyx's own words
 * on a refusal.
 */
export async function sendOneOffSms(i: OneOffInput): Promise<OneOffResult> {
  if (PREVIEW_MODE || !smsConfigured()) return { ok: false, error: NOT_SET_UP };
  try {
    return await runOneOff(i, { store: supabaseOneOffStore(), send: sendSms });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sms] one-off text failed:", message);
    return { ok: false, error: `The text couldn't be sent: ${message}` };
  }
}
