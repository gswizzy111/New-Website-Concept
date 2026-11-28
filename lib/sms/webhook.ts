/**
 * Telnyx messaging webhooks (app/api/webhooks/telnyx/route.ts): checking the
 * signature, reading the event and deciding what an inbound text means. Pure:
 * no network, no database, no clock (the caller passes `now`).
 *
 * Signatures (developers.telnyx.com, "Receiving Webhooks for Messaging"):
 * Telnyx signs `${telnyx-timestamp}|${raw body}` with the account's Ed25519
 * key; the signature is base64 in the telnyx-signature-ed25519 header and
 * the timestamp is Unix seconds. The public key (Mission Control, Keys &
 * Credentials, Public Key) is base64 of the raw 32-byte key and goes in
 * TELNYX_PUBLIC_KEY. Requests more than 5 minutes off are refused (replays).
 *
 * Keywords: Telnyx answers STOP, START and HELP itself from the messaging
 * profile's opt-in/out settings and marks the inbound webhook with
 * `autoresponse_type` when it did. We reply to HELP only when that mark is
 * missing, so a customer never gets two answers (docs/sms.md).
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";
import { parseKeyword } from "@/lib/sms/opt-outs";

/** Telnyx refuses replays older than this; so do we, both ways (clock drift). */
export const TELNYX_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: "no_key" | "bad_key" | "missing" | "stale" | "bad_signature" };

// DER header of an Ed25519 SubjectPublicKeyInfo: the raw 32-byte key follows it
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** A base64 (or base64url) string -> bytes, or null when it isn't one. */
function fromBase64(value: string): Buffer | null {
  const s = value.trim().replace(/^["']|["']$/g, "").replace(/\s+/g, "");
  if (!s || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return null;
  const bytes = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return bytes.length ? bytes : null;
}

/**
 * The webhook public key as Telnyx shows it (base64 of the raw 32-byte key),
 * or the same key as base64 SPKI DER or a PEM block. Null when it is none of
 * those (a pasted API key, say).
 */
export function telnyxPublicKey(publicKeyB64: string | null | undefined): KeyObject | null {
  const raw = (publicKeyB64 ?? "").trim().replace(/^["']|["']$/g, "");
  if (!raw) return null;
  try {
    if (raw.includes("-----BEGIN")) {
      const key = createPublicKey(raw.replace(/\\n/g, "\n"));
      return key.asymmetricKeyType === "ed25519" ? key : null;
    }
    const bytes = fromBase64(raw);
    if (!bytes) return null;
    let der: Buffer;
    if (bytes.length === 32) der = Buffer.concat([ED25519_SPKI_PREFIX, bytes]);
    else if (bytes.length === 44 && bytes.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) der = bytes;
    else return null;
    return createPublicKey({ key: der, format: "der", type: "spki" });
  } catch {
    return null;
  }
}

/**
 * Checks a webhook's signature against the raw body exactly as received
 * (bytes, or the text decoded from them). `now` is in milliseconds.
 * The header normally holds one base64 signature; a list (spaces or commas,
 * an optional "v1," prefix) is accepted when any one of them matches.
 */
export function verifyTelnyxSignature(
  rawBody: string | Uint8Array,
  signatureB64: string | null | undefined,
  timestamp: string | null | undefined,
  publicKeyB64: string | null | undefined,
  now: number,
): SignatureCheck {
  if (!(publicKeyB64 ?? "").trim()) return { ok: false, reason: "no_key" };
  const key = telnyxPublicKey(publicKeyB64);
  if (!key) return { ok: false, reason: "bad_key" };
  const ts = (timestamp ?? "").trim();
  const sig = (signatureB64 ?? "").trim();
  if (!ts || !sig) return { ok: false, reason: "missing" };
  if (!/^\d{1,12}$/.test(ts)) return { ok: false, reason: "stale" };
  if (Math.abs(now / 1000 - Number(ts)) > TELNYX_TIMESTAMP_TOLERANCE_SECONDS) return { ok: false, reason: "stale" };

  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  const signed = Buffer.concat([Buffer.from(`${ts}|`, "utf8"), body]);
  const candidates = sig
    .split(/[\s,]+/)
    .filter((part) => part && !/^v\d+[a-z]?$/i.test(part))
    .map(fromBase64)
    .filter((b): b is Buffer => !!b && b.length === 64);
  for (const candidate of candidates) {
    try {
      if (verifySignature(null, signed, key, candidate)) return { ok: true };
    } catch {
      // A malformed signature is just a mismatch
    }
  }
  return { ok: false, reason: "bad_signature" };
}

// ─── Events ────────────────────────────────────────────────────────────────

export type DeliveryStatus = "sent" | "delivered" | "failed";

export type TelnyxEvent =
  | {
      type: "message.received";
      eventId: string | null;
      occurredAt: string | null;
      messageId: string;
      /** The customer's number as Telnyx gives it (E.164 for US numbers). */
      from: string;
      /** Our number the text came to. */
      to: string | null;
      text: string;
      /** "SMS" or "MMS" */
      messageType: string | null;
      media: { url: string; contentType: string | null }[];
      /** Set when Telnyx matched an opt-in/out or help keyword (and sent its auto-reply). */
      autoresponseType: string | null;
    }
  | {
      type: "message.sent" | "message.finalized";
      eventId: string | null;
      occurredAt: string | null;
      messageId: string;
      to: string | null;
      status: DeliveryStatus;
      /** Telnyx's own word for it: sent, delivered, delivery_failed, delivery_unconfirmed ... */
      telnyxStatus: string | null;
      error: string | null;
      errorCodes: string[];
      /** The recipient has a STOP block (Telnyx error 40300): an opt-out we should know about. */
      blockedByOptOut: boolean;
    }
  | { type: "other"; eventType: string; eventId: string | null };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function firstRecipient(payload: Obj): Obj | null {
  const to = payload.to;
  if (Array.isArray(to)) return to.find(isObj) ?? null;
  return isObj(to) ? to : null;
}

function phoneOf(v: unknown): string | null {
  if (typeof v === "string") return str(v);
  return isObj(v) ? str(v.phone_number) : null;
}

function errorsOf(payload: Obj): { code: string | null; title: string | null; detail: string | null }[] {
  const list = Array.isArray(payload.errors) ? payload.errors : [];
  return list.filter(isObj).map((e) => ({
    code: e.code == null ? null : String(e.code).trim() || null,
    title: str(e.title),
    detail: str(e.detail),
  }));
}

/**
 * A Telnyx API v2 messaging webhook body -> the event, or null when the body
 * isn't one (not JSON, no data, a message event without a message ID).
 * Events other than message.received / sent / finalized come back as
 * { type: "other" } so the route can answer 200 and ignore them.
 */
export function parseTelnyxEvent(body: string): TelnyxEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObj(json) || !isObj(json.data)) return null;
  const data = json.data;
  const eventType = str(data.event_type);
  if (!eventType) return null;
  const eventId = str(data.id);
  const occurredAt = str(data.occurred_at);
  const payload = isObj(data.payload) ? data.payload : null;

  if (eventType !== "message.received" && eventType !== "message.sent" && eventType !== "message.finalized") {
    return { type: "other", eventType, eventId };
  }
  if (!payload) return null;
  const messageId = str(payload.id);
  if (!messageId) return null;

  if (eventType === "message.received") {
    const from = phoneOf(payload.from);
    if (!from) return null;
    const media = (Array.isArray(payload.media) ? payload.media : [])
      .filter(isObj)
      .map((m) => ({ url: str(m.url) ?? "", contentType: str(m.content_type) }))
      .filter((m) => /^https:\/\//i.test(m.url));
    return {
      type: "message.received",
      eventId,
      occurredAt,
      messageId,
      from,
      to: phoneOf(firstRecipient(payload)),
      text: typeof payload.text === "string" ? payload.text : "",
      messageType: str(payload.type),
      media,
      autoresponseType: str(payload.autoresponse_type),
    };
  }

  const recipient = firstRecipient(payload);
  const telnyxStatus = recipient ? str(recipient.status) : null;
  const errors = errorsOf(payload);
  let status: DeliveryStatus;
  if (eventType === "message.sent") {
    status = telnyxStatus === "sending_failed" || telnyxStatus === "delivery_failed" ? "failed" : "sent";
  } else if (telnyxStatus === "delivered") {
    status = "delivered";
  } else if (telnyxStatus === "sending_failed" || telnyxStatus === "delivery_failed") {
    status = "failed";
  } else {
    // delivery_unconfirmed (no receipt from the carrier) and anything new: it left Telnyx
    status = "sent";
  }
  const error = status === "failed"
    ? (errors.map((e) => [e.code, [e.title, e.detail].filter(Boolean).join(": ")].filter(Boolean).join(" ")).filter(Boolean).join("; ")
      || (telnyxStatus ? `Telnyx: ${telnyxStatus}` : "Telnyx reported a failure")).slice(0, 500)
    : null;
  return {
    type: eventType,
    eventId,
    occurredAt,
    messageId,
    to: recipient ? phoneOf(recipient) : null,
    status,
    telnyxStatus,
    error,
    errorCodes: errors.map((e) => e.code).filter((c): c is string => !!c),
    // 40300 is "Blocked due to STOP message" in Telnyx's error catalog (one
    // older page calls it "unreachable", so the wording must say so too)
    blockedByOptOut: errors.some((e) => e.code === "40300" && /stop|block rule|opt.?out/i.test(`${e.title ?? ""} ${e.detail ?? ""}`)),
  };
}

// ─── Inbound texts ─────────────────────────────────────────────────────────

/** The message as a keyword would be read: trimmed, one space, upper case, no end punctuation. */
export function keywordWord(text: string): string {
  return String(text ?? "")
    .trim()
    .replace(/[.!?,;:"'‘’“”]+$/g, "")
    .replace(/^["'‘’“”]+/g, "")
    .replace(/\s+/g, " ")
    .toUpperCase();
}

/** Telnyx's built-in opt-in words: it always lifts its block for these, settings or not. */
const TELNYX_OPT_IN_WORDS = new Set(["START", "UNSTOP"]);

/** Telnyx's autoresponse_type -> what it did. Anything unknown still means Telnyx replied. */
function autoresponseKind(value: string | null): "opt_out" | "opt_in" | "help" | "other" | null {
  const v = (value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (!v) return null;
  if (v === "STOP" || v === "OPT_OUT" || v === "OPTOUT") return "opt_out";
  if (v === "START" || v === "OPT_IN" || v === "OPTIN" || v === "UNSTOP") return "opt_in";
  if (v === "HELP" || v === "INFO") return "help";
  return "other";
}

export type InboundDecision = {
  /** The keyword as typed ("STOP", "UNSUBSCRIBE"), for sms_opt_events.keyword; null for a normal text. */
  keyword: string | null;
  /** What sms_inbound.keyword stores: 'opt_out' | 'opt_in' | 'help', or null for a normal text. */
  kind: "opt_out" | "opt_in" | "help" | null;
  /** Record this in sms_opt_events (source 'keyword'). */
  optEvent: "opt_out" | "opt_in" | null;
  /** Telnyx already auto-replied (its autoresponse_type is set): we never reply. */
  telnyxReplied: boolean;
  /** We text SMS_HELP_TEXT back (HELP that Telnyx didn't answer). */
  sendHelp: boolean;
  /** Email it to the shop: a real message, not a bare keyword. */
  forward: boolean;
};

/**
 * What an inbound text means and what to do with it. Mirrors what Telnyx did:
 * - Telnyx's mark (autoresponse_type) wins: STOP -> opt-out, START -> opt-in,
 *   HELP -> nothing more (it already answered).
 * - Without the mark, an opt-out word still opts out (the safe direction).
 *   An opt-in counts only for START / UNSTOP, which Telnyx always honours;
 *   "yes" or "subscribe" didn't lift Telnyx's block, so they are ordinary
 *   replies (the shop sees them). HELP / INFO get our help text.
 * - Everything else is forwarded to the shop.
 */
export function decideInbound(i: { text: string; autoresponseType: string | null }): InboundDecision {
  const word = keywordWord(i.text);
  const marked = autoresponseKind(i.autoresponseType);
  const parsed = parseKeyword(i.text);
  // A long sentence Telnyx read as a keyword (its AI opt-out detection) is logged by its type
  const keywordText = (word && word.length <= 20 ? word : (i.autoresponseType ?? "").trim().toUpperCase()).slice(0, 20) || null;

  if (marked === "opt_out" || (marked !== "opt_in" && marked !== "help" && parsed === "opt_out")) {
    return { keyword: keywordText, kind: "opt_out", optEvent: "opt_out", telnyxReplied: marked !== null, sendHelp: false, forward: false };
  }
  if (marked === "opt_in" || (marked === null && parsed === "opt_in" && TELNYX_OPT_IN_WORDS.has(word))) {
    return { keyword: keywordText, kind: "opt_in", optEvent: "opt_in", telnyxReplied: marked !== null, sendHelp: false, forward: false };
  }
  if (marked === "help") {
    return { keyword: keywordText, kind: "help", optEvent: null, telnyxReplied: true, sendHelp: false, forward: false };
  }
  if (marked === null && parsed === "help") {
    return { keyword: keywordText, kind: "help", optEvent: null, telnyxReplied: false, sendHelp: true, forward: false };
  }
  // A normal text (or a custom Telnyx keyword it answered itself): the shop reads it
  return { keyword: null, kind: null, optEvent: null, telnyxReplied: marked !== null, sendHelp: false, forward: true };
}
