/**
 * Telnyx webhook (lib/sms/webhook.ts, lib/sms/inbound.ts): Ed25519
 * signatures over "timestamp|body", reading message.received / sent /
 * finalized, what an inbound text means (STOP / START / HELP / a real reply)
 * and the email that forwards it to the shop. Pure: no network, no database.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  TELNYX_TIMESTAMP_TOLERANCE_SECONDS, decideInbound, keywordWord, parseTelnyxEvent, telnyxPublicKey, verifyTelnyxSignature,
} from "@/lib/sms/webhook";
import { inboundAnswer, inboundBody, inboundForwardEmail, inboundPhone, needsOptEventOnRetry, pickConsent, type ConsentRow } from "@/lib/sms/inbound";

// ─── Keys and signatures ───────────────────────────────────────────────────

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return {
    privateKey,
    /** As Telnyx shows it: base64 of the raw 32-byte key */
    rawB64: spki.subarray(spki.length - 32).toString("base64"),
    spkiB64: spki.toString("base64"),
    pem: publicKey.export({ format: "pem", type: "spki" }) as string,
  };
}

function signBody(privateKey: KeyObject, timestamp: string, body: string | Buffer): string {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  return sign(null, Buffer.concat([Buffer.from(`${timestamp}|`), bytes]), privateKey).toString("base64");
}

const NOW = Date.UTC(2026, 10, 28, 15, 0, 0);
const TS = String(Math.floor(NOW / 1000));
const BODY = JSON.stringify({ data: { event_type: "message.received", id: "evt-1", payload: { id: "msg-1", text: "Hi" } } });

test("signature: a good one passes, with the key as Telnyx shows it, as SPKI DER or as PEM", () => {
  const k = keyPair();
  const sig = signBody(k.privateKey, TS, BODY);
  assert.equal(k.rawB64.length, 44, "32 bytes in base64");
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, k.rawB64, NOW), { ok: true });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, k.spkiB64, NOW), { ok: true });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, k.pem, NOW), { ok: true });
  // Pasted with quotes, spaces or a newline
  assert.deepEqual(verifyTelnyxSignature(BODY, ` ${sig} `, ` ${TS}\n`, `"${k.rawB64}"\n`, NOW), { ok: true });
  // The raw bytes work the same as the decoded text
  assert.deepEqual(verifyTelnyxSignature(new Uint8Array(Buffer.from(BODY)), sig, TS, k.rawB64, NOW), { ok: true });
});

test("signature: the exact bytes are checked (non-ASCII text, whitespace)", () => {
  const k = keyPair();
  const body = JSON.stringify({ data: { event_type: "message.received", payload: { text: "Thanks! 🙌 café" } } }, null, 2);
  const sig = signBody(k.privateKey, TS, body);
  assert.deepEqual(verifyTelnyxSignature(Buffer.from(body, "utf8"), sig, TS, k.rawB64, NOW), { ok: true });
  // Re-serialised JSON is a different body
  assert.deepEqual(verifyTelnyxSignature(JSON.stringify(JSON.parse(body)), sig, TS, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
});

test("signature: tampered body, wrong key, other timestamp and junk are refused", () => {
  const k = keyPair();
  const other = keyPair();
  const sig = signBody(k.privateKey, TS, BODY);
  assert.deepEqual(verifyTelnyxSignature(BODY.replace("Hi", "Hi!"), sig, TS, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, other.rawB64, NOW), { ok: false, reason: "bad_signature" });
  // The timestamp is part of what's signed
  const ts2 = String(Number(TS) + 1);
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, ts2, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifyTelnyxSignature(BODY, "not base64 at all!", TS, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifyTelnyxSignature(BODY, Buffer.alloc(64).toString("base64"), TS, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig.slice(0, 40), TS, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
});

test("signature: a list of signatures passes when one of them matches", () => {
  const k = keyPair();
  const other = keyPair();
  const good = signBody(k.privateKey, TS, BODY);
  const bad = signBody(other.privateKey, TS, BODY);
  assert.deepEqual(verifyTelnyxSignature(BODY, `${bad} ${good}`, TS, k.rawB64, NOW), { ok: true });
  assert.deepEqual(verifyTelnyxSignature(BODY, `v1,${good}`, TS, k.rawB64, NOW), { ok: true });
  assert.deepEqual(verifyTelnyxSignature(BODY, `${bad},${bad}`, TS, k.rawB64, NOW), { ok: false, reason: "bad_signature" });
});

test("signature: timestamps more than 5 minutes off are stale, either way", () => {
  const k = keyPair();
  const at = (offsetSeconds: number) => String(Math.floor(NOW / 1000) + offsetSeconds);
  for (const offset of [-TELNYX_TIMESTAMP_TOLERANCE_SECONDS + 1, -60, 0, 60, TELNYX_TIMESTAMP_TOLERANCE_SECONDS - 1]) {
    const ts = at(offset);
    assert.deepEqual(verifyTelnyxSignature(BODY, signBody(k.privateKey, ts, BODY), ts, k.rawB64, NOW), { ok: true }, `offset ${offset}`);
  }
  for (const offset of [-TELNYX_TIMESTAMP_TOLERANCE_SECONDS - 1, -3600, TELNYX_TIMESTAMP_TOLERANCE_SECONDS + 1, 86400]) {
    const ts = at(offset);
    assert.deepEqual(verifyTelnyxSignature(BODY, signBody(k.privateKey, ts, BODY), ts, k.rawB64, NOW), { ok: false, reason: "stale" }, `offset ${offset}`);
  }
  // Milliseconds, ISO dates and junk are not Unix seconds
  for (const ts of [String(NOW), "2026-11-28T15:00:00Z", "abc", "-1"]) {
    assert.deepEqual(verifyTelnyxSignature(BODY, signBody(k.privateKey, ts, BODY), ts, k.rawB64, NOW), { ok: false, reason: "stale" }, ts);
  }
});

test("signature: missing headers and missing or wrong keys", () => {
  const k = keyPair();
  const sig = signBody(k.privateKey, TS, BODY);
  assert.deepEqual(verifyTelnyxSignature(BODY, null, TS, k.rawB64, NOW), { ok: false, reason: "missing" });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, null, k.rawB64, NOW), { ok: false, reason: "missing" });
  assert.deepEqual(verifyTelnyxSignature(BODY, "", "", k.rawB64, NOW), { ok: false, reason: "missing" });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, null, NOW), { ok: false, reason: "no_key" });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, "  ", NOW), { ok: false, reason: "no_key" });
  // An API key pasted by mistake, or a key of the wrong length
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, "KEY0192A3B4C5D6E7F8_abcdefghijklmnop", NOW), { ok: false, reason: "bad_key" });
  assert.deepEqual(verifyTelnyxSignature(BODY, sig, TS, Buffer.alloc(31, 1).toString("base64"), NOW), { ok: false, reason: "bad_key" });
  assert.equal(telnyxPublicKey("not a key"), null);
  assert.ok(telnyxPublicKey(k.rawB64));
  // An RSA key in PEM is not an Ed25519 key
  const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({ format: "pem", type: "spki" }) as string;
  assert.equal(telnyxPublicKey(rsa), null);
});

// ─── Events (payloads as in developers.telnyx.com "Receiving Webhooks for Messaging") ───

const envelope = (event_type: string, payload: unknown, id = "b301ed3f-1490-491f-995f-6e64e69674d4") =>
  JSON.stringify({ data: { event_type, id, occurred_at: "2026-11-28T20:16:07.588+00:00", payload, record_type: "event" }, meta: { attempt: 1, delivered_to: "https://thecarddoc1.com/api/webhooks/telnyx" } });

const RECEIVED = {
  completed_at: null,
  cost: { amount: "0.0000", currency: "USD" },
  direction: "inbound",
  encoding: "GSM-7",
  errors: [],
  from: { carrier: "T-Mobile USA", line_type: "long_code", phone_number: "+13125550001" },
  id: "84cca175-9755-4859-b67f-4730d7f58aa3",
  media: [],
  messaging_profile_id: "740572b6-099c-44a1-89b9-6c92163bc68d",
  parts: 1,
  received_at: "2026-11-28T20:16:07.503+00:00",
  record_type: "message",
  sent_at: null,
  tags: [],
  text: "Hello from Telnyx!",
  to: [{ carrier: "Telnyx", line_type: "Wireless", phone_number: "+17735550002", status: "webhook_delivered" }],
  type: "SMS",
};

const SENT = {
  direction: "outbound",
  errors: [],
  from: { carrier: "Telnyx", line_type: "Wireless", phone_number: "+13125550001" },
  id: "ac012cbf-5e09-46af-a69a-7c0e2d90993c",
  media: [],
  sent_at: "2026-11-28T21:32:13.596+00:00",
  text: "Hello there!",
  to: [{ carrier: "T-MOBILE USA, INC.", line_type: "Wireless", phone_number: "+13125550002", status: "sent" }],
  type: "SMS",
};

test("events: message.received", () => {
  const e = parseTelnyxEvent(envelope("message.received", RECEIVED));
  assert.deepEqual(e, {
    type: "message.received",
    eventId: "b301ed3f-1490-491f-995f-6e64e69674d4",
    occurredAt: "2026-11-28T20:16:07.588+00:00",
    messageId: "84cca175-9755-4859-b67f-4730d7f58aa3",
    from: "+13125550001",
    to: "+17735550002",
    text: "Hello from Telnyx!",
    messageType: "SMS",
    media: [],
    autoresponseType: null,
  });
  // A keyword Telnyx answered itself, and an MMS
  const stop = parseTelnyxEvent(envelope("message.received", { ...RECEIVED, text: "STOP", autoresponse_type: "STOP" }));
  assert.equal(stop?.type === "message.received" && stop.autoresponseType, "STOP");
  const mms = parseTelnyxEvent(envelope("message.received", {
    ...RECEIVED, type: "MMS", text: "",
    media: [{ url: "https://media.telnyx.com/example-image.png", content_type: "image/png", sha256: "ab1c", size: 102400 }, { url: "javascript:alert(1)" }],
  }));
  assert.ok(mms?.type === "message.received");
  if (mms?.type === "message.received") {
    assert.equal(mms.text, "");
    assert.deepEqual(mms.media, [{ url: "https://media.telnyx.com/example-image.png", contentType: "image/png" }], "only https links");
  }
});

test("events: message.sent and message.finalized map to sent / delivered / failed", () => {
  const sent = parseTelnyxEvent(envelope("message.sent", SENT));
  assert.deepEqual(sent, {
    type: "message.sent", eventId: "b301ed3f-1490-491f-995f-6e64e69674d4", occurredAt: "2026-11-28T20:16:07.588+00:00",
    messageId: "ac012cbf-5e09-46af-a69a-7c0e2d90993c", to: "+13125550002", status: "sent", telnyxStatus: "sent",
    error: null, errorCodes: [], blockedByOptOut: false,
  });
  const finalized = (status: string, errors: unknown[] = []) =>
    parseTelnyxEvent(envelope("message.finalized", { ...SENT, completed_at: "2026-11-28T21:32:14.148+00:00", errors, to: [{ ...SENT.to[0], status }] }));
  const delivered = finalized("delivered");
  assert.ok(delivered?.type === "message.finalized" && delivered.status === "delivered" && delivered.error === null);
  const unconfirmed = finalized("delivery_unconfirmed");
  assert.ok(unconfirmed?.type === "message.finalized" && unconfirmed.status === "sent", "no receipt: it still went out");

  const failed = finalized("delivery_failed", [{ code: "40002", title: "Blocked as spam (temporary)", detail: "The message was flagged by a SPAM filter.", source: { pointer: "/to/0/phone_number" } }]);
  assert.ok(failed?.type === "message.finalized");
  if (failed?.type === "message.finalized") {
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "40002 Blocked as spam (temporary): The message was flagged by a SPAM filter.");
    assert.deepEqual(failed.errorCodes, ["40002"]);
    assert.equal(failed.blockedByOptOut, false);
  }
  const sendingFailed = finalized("sending_failed");
  assert.ok(sendingFailed?.type === "message.finalized" && sendingFailed.status === "failed" && sendingFailed.error === "Telnyx: sending_failed");

  // 40300 is an opt-out only when Telnyx says it's the STOP block
  const blocked = finalized("delivery_failed", [{ code: 40300, title: "Blocked due to STOP message", detail: "Messages cannot be sent from '+1' to '+1' due to an existing block rule." }]);
  assert.ok(blocked?.type === "message.finalized" && blocked.blockedByOptOut === true);
  const unreachable = finalized("delivery_failed", [{ code: "40300", title: "Destination number unreachable" }]);
  assert.ok(unreachable?.type === "message.finalized" && unreachable.blockedByOptOut === false);
});

test("events: other events, junk and incomplete messages", () => {
  assert.deepEqual(parseTelnyxEvent(envelope("messaging_profile.spend_limit_reached", {}, "e2")), { type: "other", eventType: "messaging_profile.spend_limit_reached", eventId: "e2" });
  assert.equal(parseTelnyxEvent("not json"), null);
  assert.equal(parseTelnyxEvent("[]"), null);
  assert.equal(parseTelnyxEvent(JSON.stringify({ data: {} })), null);
  assert.equal(parseTelnyxEvent(envelope("message.received", { ...RECEIVED, id: undefined })), null, "no message id");
  assert.equal(parseTelnyxEvent(envelope("message.received", { ...RECEIVED, from: {} })), null, "no sender");
  assert.equal(parseTelnyxEvent(envelope("message.finalized", null)), null);
});

// ─── What an inbound text means ────────────────────────────────────────────

test("keywords: Telnyx's mark wins, and it means Telnyx already replied", () => {
  assert.deepEqual(decideInbound({ text: "STOP", autoresponseType: "STOP" }), { keyword: "STOP", kind: "opt_out", optEvent: "opt_out", telnyxReplied: true, sendHelp: false, forward: false });
  assert.deepEqual(decideInbound({ text: "start", autoresponseType: "START" }), { keyword: "START", kind: "opt_in", optEvent: "opt_in", telnyxReplied: true, sendHelp: false, forward: false });
  assert.deepEqual(decideInbound({ text: "Help", autoresponseType: "HELP" }), { keyword: "HELP", kind: "help", optEvent: null, telnyxReplied: true, sendHelp: false, forward: false });
  // Telnyx's AI opt-out detection marks a sentence as STOP
  const ai = decideInbound({ text: "please stop texting me", autoresponseType: "STOP" });
  assert.equal(ai.optEvent, "opt_out");
  assert.equal(ai.forward, false);
  // A custom keyword Telnyx answered: the shop still sees it, we never reply
  const custom = decideInbound({ text: "HOURS", autoresponseType: "SOMETHING_NEW" });
  assert.deepEqual(custom, { keyword: null, kind: null, optEvent: null, telnyxReplied: true, sendHelp: false, forward: true });
});

test("keywords: without Telnyx's mark, STOP words still opt out and HELP gets our reply", () => {
  for (const text of ["STOP", "stop", " Stop. ", "Unsubscribe", "CANCEL", "stop all", "Opt-Out", "QUIT!"]) {
    const d = decideInbound({ text, autoresponseType: null });
    assert.equal(d.optEvent, "opt_out", text);
    assert.equal(d.telnyxReplied, false, text);
    assert.equal(d.sendHelp, false, text);
    assert.equal(d.forward, false, text);
  }
  for (const text of ["HELP", "help", "Info", "help?"]) {
    const d = decideInbound({ text, autoresponseType: null });
    assert.equal(d.kind, "help", text);
    assert.equal(d.sendHelp, true, text);
    assert.equal(d.forward, false, text);
  }
  // A HELP Telnyx answered is never answered again
  assert.equal(decideInbound({ text: "HELP", autoresponseType: "help" }).sendHelp, false);
});

test("keywords: opt-in needs START / UNSTOP (Telnyx's own words); yes or subscribe is a normal reply", () => {
  assert.equal(decideInbound({ text: "START", autoresponseType: null }).optEvent, "opt_in");
  assert.equal(decideInbound({ text: "unstop", autoresponseType: null }).optEvent, "opt_in");
  for (const text of ["Yes", "YES!", "subscribe", "opt in"]) {
    const d = decideInbound({ text, autoresponseType: null });
    assert.equal(d.optEvent, null, text);
    assert.equal(d.kind, null, text);
    assert.equal(d.forward, true, `${text} goes to the shop`);
  }
});

test("keywords: real messages are forwarded, never answered automatically", () => {
  for (const text of ["When will my cards ship?", "please stop texting me", "Stop by tomorrow?", "help me find my tracking number", "", "👍"]) {
    const d = decideInbound({ text, autoresponseType: null });
    assert.deepEqual(d, { keyword: null, kind: null, optEvent: null, telnyxReplied: false, sendHelp: false, forward: true }, JSON.stringify(text));
  }
  assert.equal(keywordWord("  stop   all!! "), "STOP ALL");
  assert.equal(keywordWord("\"Help\""), "HELP");
});

// ─── Inbound storage and the shop's email ──────────────────────────────────

test("inbound: phone, body and best consent", () => {
  assert.equal(inboundPhone("+13125550001"), "+13125550001");
  assert.equal(inboundPhone("(312) 555-0001"), "+13125550001");
  assert.equal(inboundPhone("+447700900123"), "+447700900123", "other countries stay as Telnyx sent them");
  assert.equal(inboundBody({ text: "Hi", media: [] }), "Hi");
  assert.equal(inboundBody({ text: "", media: [{ url: "https://m/1", contentType: "image/png" }] }), "[1 attachment: see the forwarded email]");
  assert.equal(inboundBody({ text: "Look", media: [{ url: "https://m/1", contentType: null }, { url: "https://m/2", contentType: null }] }), "Look\n[2 attachments: see the forwarded email]");
  assert.equal(inboundBody({ text: "x".repeat(5000), media: [] }).length, 2000);

  const c = (created_at: string, extra: Partial<ConsentRow>): ConsentRow => ({ order_id: null, waitlist_id: null, email: null, source: "restoration_checkout", created_at, ...extra });
  assert.equal(pickConsent([]), null);
  const rows = [
    c("2026-11-01T00:00:00Z", { order_id: "old-order" }),
    c("2026-11-20T00:00:00Z", { waitlist_id: "w1", source: "waitlist" }),
    c("2026-11-10T00:00:00Z", { order_id: "new-order" }),
  ];
  assert.equal(pickConsent(rows)?.order_id, "new-order", "the latest order, even over a newer waitlist sign-up");
  assert.equal(pickConsent([rows[1]])?.waitlist_id, "w1");
  assert.equal(pickConsent([c("2026-11-01T00:00:00Z", { email: "a@b.co" })])?.email, "a@b.co");
});

test("inbound: the forwarding email names the customer and order, escapes the text, links to admin", () => {
  const email = inboundForwardEmail({
    from: "+13125550001",
    text: "When do they ship? <script>alert(1)</script>\nThanks",
    media: [{ url: "https://media.telnyx.com/a.png", contentType: "image/png" }],
    receivedAt: "2026-11-28T20:16:07.588+00:00",
    match: { orderId: "4f0c8f9e-1111-2222-3333-444455556666", orderNumber: "TCD-1042", name: "Sam Lee", email: "sam@example.com", source: "restoration_checkout" },
    site: "https://thecarddoc1.com",
  });
  assert.equal(email.subject, "Text from Sam Lee (order TCD-1042)");
  assert.ok(!email.html.includes("<script>"), "customer text is escaped");
  assert.ok(email.html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(email.html.includes("https://thecarddoc1.com/admin/texts"));
  assert.ok(email.html.includes("https://thecarddoc1.com/admin/orders/4f0c8f9e-1111-2222-3333-444455556666"));
  assert.ok(email.html.includes("(312) 555-0001"));
  assert.ok(email.html.includes("https://media.telnyx.com/a.png"));
  assert.ok(email.html.includes("Nov 28, 2026"), "time in New York");
  assert.ok(email.text.includes("When do they ship? <script>alert(1)</script>\nThanks"), "plain text keeps the message as sent");
  assert.ok(email.text.includes("Replying to this email writes to sam@example.com by email, not by text."));
  assert.ok(!/[—–]/.test(email.html + email.text + email.subject), "no em or en dashes");

  const unknown = inboundForwardEmail({ from: "+13125550001", text: "Who is this?", media: [], receivedAt: null, match: null, site: "https://thecarddoc1.com" });
  assert.equal(unknown.subject, "Text from (312) 555-0001");
  assert.ok(unknown.html.includes("No text sign-up matches this number."));
  assert.ok(!unknown.text.includes("Replying to this email writes to"));

  // A name can't break the subject line
  const sneaky = inboundForwardEmail({ from: "+13125550001", text: "hi", media: [], receivedAt: null, match: { orderId: null, orderNumber: null, name: "A\r\nBcc: x@y.z", email: null, source: "waitlist" }, site: "https://x.co" });
  assert.ok(!/[\r\n]/.test(sneaky.subject));
});

// ─── Against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs) ───

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let mock: Mock | null = null;
/** While true, saving an opt event fails (a database blip). */
let optBlip = false;
let inbound: typeof import("@/lib/sms/inbound");
const sentEmails: Row[] = [];
const ORDER_ID = "00000000-0000-4000-8000-0000000041a0";
const PAT = "+13125550001";

before(async () => {
  // Loaded at run time, not bundled (as in services.test.ts). Its own port:
  // emails are caught below, so this file can run beside services.test.ts.
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock, SCHEMA } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock>; SCHEMA: Record<string, unknown> };
  // The migration's unique telnyx_message_id (only this test's copy of the mock knows it)
  SCHEMA.sms_inbound = { unique: [{ name: "sms_inbound_telnyx_message_id_key", cols: ["telnyx_message_id"] }] };
  SCHEMA.sms_opt_events = { checks: { test_db_blip: () => !optBlip } };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.TELNYX_API_KEY;
  delete process.env.TELNYX_FROM_NUMBER;
  mock.store.load({
    tables: {
      orders: [{ id: ORDER_ID, order_number: "CD-4100", customer_name: "Pat Collector", customer_email: "pat@example.com", status: "received" }],
      sms_consents: [
        { id: "c1", phone_e164: PAT, email: "pat@example.com", order_id: ORDER_ID, waitlist_id: null, source: "restoration_checkout", consent_text: "x", consent_version: "2026-11-28", created_at: "2026-11-20T15:00:00Z" },
      ],
      sms_inbound: [], sms_opt_events: [], sms_messages: [], restoration_waitlist: [],
    },
  });
  const { resend } = await import("@/lib/resend");
  resend.emails.send = (async (payload: Row) => {
    sentEmails.push(payload);
    return { data: { id: `email-${sentEmails.length}` }, error: null, headers: null };
  }) as unknown as typeof resend.emails.send;
  inbound = await import("@/lib/sms/inbound");
});

after(async () => {
  await mock?.close();
});

const received = (text: string, extra: Record<string, unknown> = {}) => {
  const e = parseTelnyxEvent(envelope("message.received", { ...RECEIVED, from: { phone_number: PAT }, text, id: `msg-${Math.random().toString(36).slice(2)}`, ...extra }));
  assert.ok(e?.type === "message.received");
  return e as Extract<NonNullable<typeof e>, { type: "message.received" }>;
};
const inboundRows = () => mock!.store.table("sms_inbound");
const optEvents = () => mock!.store.table("sms_opt_events");

test("flow: a customer's reply is saved once, matched to their order and emailed to the shop", async () => {
  const e = received("When will my cards ship?");
  const decision = decideInbound(e);
  const stored = await inbound.storeInbound(e, decision);
  assert.ok(stored.id, stored.error ?? "saved");
  assert.equal(stored.duplicate, false);
  // Telnyx retries a slow answer: the same message is a duplicate
  const again = await inbound.storeInbound(e, decision);
  assert.deepEqual(again, { id: null, duplicate: true, notSetUp: false, error: null });

  const before = sentEmails.length;
  await inbound.applyInboundOptEvent(e, decision, stored);
  await inbound.finishInbound(e, decision, stored);
  await inbound.finishInbound(e, decision, again);
  assert.equal(sentEmails.length, before + 1, "one email, never one for the duplicate");
  const email = sentEmails.at(-1)!;
  const { replyToAddress } = await import("@/lib/resend");
  assert.equal(email.to, replyToAddress);
  assert.equal(email.replyTo, "pat@example.com");
  assert.equal(email.subject, "Text from Pat Collector (order CD-4100)");
  assert.ok(String(email.html).includes(`https://thecarddoc1.com/admin/orders/${ORDER_ID}`));

  const row = inboundRows().find((r) => r.id === stored.id)!;
  assert.equal(row.from_phone, PAT);
  assert.equal(row.to_phone, "+17735550002");
  assert.equal(row.body, "When will my cards ship?");
  assert.equal(row.keyword, null);
  assert.equal(row.order_id, ORDER_ID);
  assert.ok(row.forwarded_at, "forwarding time noted");
  assert.equal(inboundRows().filter((r) => r.telnyx_message_id === e.messageId).length, 1);
  assert.equal(optEvents().length, 0);
});

test("flow: STOP (answered by Telnyx) is an opt-out, recorded once, never emailed or answered", async () => {
  const e = received("STOP", { autoresponse_type: "STOP" });
  const decision = decideInbound(e);
  const stored = await inbound.storeInbound(e, decision);
  await inbound.applyInboundOptEvent(e, decision, stored);
  const before = sentEmails.length;
  await inbound.finishInbound(e, decision, stored);
  // A retry of the same STOP
  const again = await inbound.storeInbound(e, decision);
  await inbound.applyInboundOptEvent(e, decision, again);
  assert.equal(sentEmails.length, before);
  const events = optEvents().filter((r) => r.phone_e164 === PAT);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "opt_out");
  assert.equal(events[0].keyword, "STOP");
  assert.equal(events[0].source, "keyword");
  assert.equal(inboundRows().find((r) => r.id === stored.id)?.keyword, "opt_out");
  assert.equal(mock!.store.table("sms_messages").length, 0, "no text of ours");

  // START answered by Telnyx: back in
  const start = received("Start", { autoresponse_type: "START" });
  const d2 = decideInbound(start);
  await inbound.applyInboundOptEvent(start, d2, await inbound.storeInbound(start, d2));
  assert.deepEqual(optEvents().filter((r) => r.phone_e164 === PAT).map((r) => r.event), ["opt_out", "opt_in"]);
});

test("flow: an unknown number's text is emailed without a customer; HELP with texts off sends nothing", async () => {
  const stranger = parseTelnyxEvent(envelope("message.received", { ...RECEIVED, from: { phone_number: "+13125550009" }, id: "msg-stranger", text: "Do you fix slabs?" }));
  assert.ok(stranger?.type === "message.received");
  if (stranger?.type !== "message.received") return;
  const d = decideInbound(stranger);
  const stored = await inbound.storeInbound(stranger, d);
  const before = sentEmails.length;
  await inbound.finishInbound(stranger, d, stored);
  assert.equal(sentEmails.length, before + 1);
  const email = sentEmails.at(-1)!;
  assert.equal(email.subject, "Text from (312) 555-0009");
  assert.equal(email.replyTo, undefined, "the shop's default reply-to applies");
  assert.ok(String(email.html).includes("No text sign-up matches this number."));
  assert.equal(inboundRows().find((r) => r.id === stored.id)?.order_id ?? null, null);

  // HELP Telnyx didn't answer: our reply goes through sendOneOffSms, which
  // does nothing while Telnyx isn't set up (no key here); no email either
  const help = received("help");
  const hd = decideInbound(help);
  assert.equal(hd.sendHelp, true);
  const hs = await inbound.storeInbound(help, hd);
  const n = sentEmails.length;
  await inbound.finishInbound(help, hd, hs);
  assert.equal(sentEmails.length, n);
  assert.equal(inboundRows().find((r) => r.id === hs.id)?.keyword, "help");
});

// ─── Opt events that didn't save: Telnyx's retry records them ───────────────

test("needsOptEventOnRetry: only what's missing, never undoing a newer event", () => {
  const at = (iso: string) => iso;
  // Already recorded (the first try worked): nothing more
  assert.equal(needsOptEventOnRetry({ event: "opt_out", at: at("2026-11-28T20:00:05Z") }, "opt_out", "2026-11-28T20:00:00Z"), false);
  // The first try failed: the latest event is an older, different one
  assert.equal(needsOptEventOnRetry({ event: "opt_in", at: at("2026-11-01T00:00:00Z") }, "opt_out", "2026-11-28T20:00:00Z"), true);
  assert.equal(needsOptEventOnRetry({ event: "opt_out", at: at("2026-11-01T00:00:00Z") }, "opt_in", "2026-11-28T20:00:00Z"), true);
  // Something newer happened since this text (they texted START after this STOP): leave it
  assert.equal(needsOptEventOnRetry({ event: "opt_in", at: at("2026-11-28T20:05:00Z") }, "opt_out", "2026-11-28T20:00:00Z"), false);
  assert.equal(needsOptEventOnRetry({ event: "opt_out", at: at("2026-11-28T20:05:00Z") }, "opt_in", "2026-11-28T20:00:00Z"), false);
  // No events: an opt-out is recorded, an opt-in changes nothing
  assert.equal(needsOptEventOnRetry(null, "opt_out", "2026-11-28T20:00:00Z"), true);
  assert.equal(needsOptEventOnRetry(null, "opt_in", "2026-11-28T20:00:00Z"), false);
  // No time on the text: only the safe direction
  assert.equal(needsOptEventOnRetry({ event: "opt_in", at: at("2026-11-01T00:00:00Z") }, "opt_out", null), true);
  assert.equal(needsOptEventOnRetry({ event: "opt_out", at: at("2026-11-01T00:00:00Z") }, "opt_in", null), false);
});

test("inboundAnswer: 500 when an opt event didn't save; the slow part runs once", () => {
  const saved = { id: "row-1", duplicate: false, notSetUp: false, error: null };
  const unsaved = { id: null, duplicate: false, notSetUp: false, error: "timeout" };
  const dup = { id: null, duplicate: true, notSetUp: false, error: null };
  assert.deepEqual(inboundAnswer(saved, null), { status: 200, body: { ok: true }, finishNow: true });
  assert.deepEqual(inboundAnswer(dup, null), { status: 200, body: { ok: true, duplicate: true }, finishNow: false });
  assert.equal(inboundAnswer(saved, "blip").status, 500);
  assert.equal(inboundAnswer(saved, "blip").finishNow, true, "saved now: the retry is a duplicate and skips it");
  assert.equal(inboundAnswer(unsaved, "blip").finishNow, false, "not saved: the retry saves it and runs it");
  assert.deepEqual(inboundAnswer(dup, "blip"), { status: 500, body: { error: "The opt-out or opt-in wasn't saved. Send it again." }, finishNow: false });
  // A normal text that couldn't be saved is still emailed (as before)
  assert.deepEqual(inboundAnswer(unsaved, null), { status: 200, body: { ok: true }, finishNow: true });
});

const keywordFrom = (phone: string, text: string, occurredAt: string, autoresponse: string | null) => {
  const raw = JSON.stringify({
    data: {
      event_type: "message.received", id: `evt-${Math.random().toString(36).slice(2)}`, occurred_at: occurredAt, record_type: "event",
      payload: { ...RECEIVED, from: { phone_number: phone }, text, id: `msg-${Math.random().toString(36).slice(2)}`, ...(autoresponse ? { autoresponse_type: autoresponse } : {}) },
    },
  });
  const e = parseTelnyxEvent(raw);
  assert.ok(e?.type === "message.received");
  return e as Extract<NonNullable<typeof e>, { type: "message.received" }>;
};

test("flow: a STOP that didn't save is recorded on Telnyx's retry, once, and never undoes a later START", async () => {
  const P = "+13125550077";
  const events = () => optEvents().filter((r) => r.phone_e164 === P).map((r) => r.event);
  const stop = keywordFrom(P, "STOP", new Date(Date.now() - 60_000).toISOString(), "STOP");
  const d = decideInbound(stop);

  optBlip = true;
  const stored = await inbound.storeInbound(stop, d);
  assert.ok(stored.id);
  const first = await inbound.applyInboundOptEvent(stop, d, stored);
  assert.ok(first.error, "the blip is reported");
  assert.equal(inboundAnswer(stored, first.error).status, 500);
  assert.deepEqual(events(), []);
  optBlip = false;

  // Telnyx sends it again: a duplicate text, but the opt-out is recorded now
  const retry = await inbound.storeInbound(stop, d);
  assert.equal(retry.duplicate, true);
  assert.deepEqual(await inbound.applyInboundOptEvent(stop, d, retry), { error: null });
  assert.deepEqual(events(), ["opt_out"]);
  // Another retry: nothing more
  await inbound.applyInboundOptEvent(stop, d, retry);
  assert.deepEqual(events(), ["opt_out"]);

  // They text START later; a late retry of the old STOP leaves them opted in
  const start = keywordFrom(P, "START", new Date().toISOString(), "START");
  const ds = decideInbound(start);
  assert.deepEqual(await inbound.applyInboundOptEvent(start, ds, await inbound.storeInbound(start, ds)), { error: null });
  await new Promise((r) => setTimeout(r, 5));
  await inbound.applyInboundOptEvent(stop, d, retry);
  assert.deepEqual(events(), ["opt_out", "opt_in"]);
});

test("flow: a START that didn't save is recorded on the retry; an unsaved START waits for it", async () => {
  const P = "+13125550078";
  const events = () => optEvents().filter((r) => r.phone_e164 === P).map((r) => r.event);
  const stop = keywordFrom(P, "STOP", new Date(Date.now() - 120_000).toISOString(), "STOP");
  const dStop = decideInbound(stop);
  await inbound.applyInboundOptEvent(stop, dStop, await inbound.storeInbound(stop, dStop));
  assert.deepEqual(events(), ["opt_out"]);

  // Texted after the STOP was recorded
  await new Promise((r) => setTimeout(r, 5));
  const start = keywordFrom(P, "START", new Date().toISOString(), "START");
  const d = decideInbound(start);
  // The text itself couldn't be saved: no opt-in yet, and an error so Telnyx retries
  const unsaved = { id: null, duplicate: false, notSetUp: false, error: "timeout" };
  assert.ok((await inbound.applyInboundOptEvent(start, d, unsaved)).error);
  assert.equal(inboundAnswer(unsaved, "x").finishNow, false);
  assert.deepEqual(events(), ["opt_out"]);

  optBlip = true;
  const stored = await inbound.storeInbound(start, d);
  assert.ok((await inbound.applyInboundOptEvent(start, d, stored)).error);
  optBlip = false;
  const retry = await inbound.storeInbound(start, d);
  assert.deepEqual(await inbound.applyInboundOptEvent(start, d, retry), { error: null });
  assert.deepEqual(events(), ["opt_out", "opt_in"]);
  await inbound.applyInboundOptEvent(start, d, retry);
  assert.deepEqual(events(), ["opt_out", "opt_in"], "not twice");
});
