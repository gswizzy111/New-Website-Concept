/**
 * Texts core (lib/sms/*): phone numbers, the exact message texts, STOP /
 * START / HELP words, quiet hours, reading Telnyx's answers, what the send
 * job does with each queued text (on an in-memory store and a fake Telnyx),
 * one-off texts (replies, waitlist), and static checks of the migration.
 * No network, no database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { formatPhone, maskPhone, toE164 } from "@/lib/sms/phone";
import { smsConfigured, smsSetupStatus } from "@/lib/sms/config";
import { gsm, isGsm7, orderSmsText, progressSmsText, smsSegments, SMS_HELP_TEXT, SMS_STOP_TEXT, SMS_START_TEXT, SMS_WAITLIST_CONFIRM_TEXT, withStopLine } from "@/lib/sms/templates";
import { STAGES, STAGE_INFO } from "@/lib/restoration-stages";
import { orderSmsConsent } from "@/lib/sms-checkout";
import { SMS_EXISTING_ORDER_TEXT, SMS_MANUAL_CONSENT_TEXT, SMS_ORDER_NOTICE_TEXT } from "@/lib/sms/consent-text";
import { existingOrderConsentRows, planExistingOrders, type ExistingOrderRow } from "@/lib/sms/existing-orders";
import { parseKeyword } from "@/lib/sms/opt-outs";
import { insideWindow, nextSendTime, sendWindowForState } from "@/lib/sms/quiet-hours";
import { parseTelnyxSendResponse, telnyxErrorText, type SendSmsResult } from "@/lib/sms/telnyx";
import { isMissingTable } from "@/lib/sms/db";
import { currentOptOuts, deliveryUpdateFrom } from "@/lib/sms/messages";
import {
  decideOrderText,
  decideWaitlistText,
  MAX_ATTEMPTS,
  orderTrackingUrl,
  outcomeForSend,
  runOneOff,
  runOutbox,
  type OneOffStore,
  type OutboxOrder,
  type OutboxRow,
  type OutboxStore,
} from "@/lib/sms/outbox";

// ─── Phones ──────────────────────────────────────────────────────────────────

test("toE164 takes US and Canada numbers in the usual shapes", () => {
  for (const raw of ["(201) 555-1234", "201-555-1234", "201.555.1234", "2015551234", "1 201 555 1234", "+1 (201) 555-1234", "+12015551234", " 201 555 1234 "]) {
    assert.equal(toE164(raw), "+12015551234", raw);
  }
  assert.equal(toE164("416-555-0199"), "+14165550199"); // Toronto
});

test("toE164 refuses everything else", () => {
  for (const raw of [null, undefined, "", "   ", "555-1234", "+44 20 7946 0958", "+52 55 1234 5678", "012-555-1234", "201-155-1234",
    "911-555-1234", "201555123", "220155512345", "201-555-1234 ext 5", "201-555-1234 x5", "call me", "201-555-12a4"]) {
    assert.equal(toE164(raw as string | null | undefined), null, String(raw));
  }
});

test("formatPhone and maskPhone", () => {
  assert.equal(formatPhone("+12015551234"), "(201) 555-1234");
  assert.equal(formatPhone("+447700900123"), "+447700900123");
  assert.equal(maskPhone("+12015551234"), "(201) ***-1234");
  assert.equal(maskPhone("junk"), "(unknown number)");
});

// ─── Config ──────────────────────────────────────────────────────────────────

test("smsConfigured needs the key and a valid from number, and never in preview", () => {
  const saved = { ...process.env };
  try {
    delete process.env.TELNYX_API_KEY;
    delete process.env.TELNYX_FROM_NUMBER;
    delete process.env.NEXT_PUBLIC_PREVIEW_MODE;
    assert.equal(smsConfigured(), false);
    process.env.TELNYX_API_KEY = "KEYsecret123";
    assert.equal(smsConfigured(), false);
    process.env.TELNYX_FROM_NUMBER = "2015551234"; // not E.164
    assert.equal(smsConfigured(), false);
    process.env.TELNYX_FROM_NUMBER = "+12015551234";
    assert.equal(smsConfigured(), true);
    const status = smsSetupStatus();
    assert.deepEqual(status, { apiKey: true, fromNumber: "+12015551234", profileId: false, publicKey: false, preview: false });
    assert.ok(!JSON.stringify(status).includes("KEYsecret123"), "the key's value never shows");
    process.env.NEXT_PUBLIC_PREVIEW_MODE = "true";
    assert.equal(smsConfigured(), false);
    assert.equal(smsSetupStatus().preview, true);
  } finally {
    process.env = saved;
  }
});

// ─── Texts ───────────────────────────────────────────────────────────────────

test("order texts word for word", () => {
  assert.equal(orderSmsText("intro", { orderNumber: "CD-12345" }),
    "The Card Doc: We now send updates by text. You'll get one as order CD-12345 moves along. Msg & data rates may apply. Reply STOP to opt out.");
  assert.equal(orderSmsText("confirmed", { orderNumber: "TCD-1042" }),
    "The Card Doc: Thanks for order TCD-1042! We'll text when your cards arrive, are done and ship. Msg & data rates may apply. Reply HELP for help, STOP to cancel.");
  assert.equal(orderSmsText("received", { orderNumber: "TCD-1042" }),
    "The Card Doc: We received your cards for order TCD-1042. We'll text you when they're done. Reply STOP to opt out.");
  assert.equal(orderSmsText("completed", { orderNumber: "TCD-1042" }),
    "The Card Doc: Your cards for order TCD-1042 are done! We'll text you tracking when they ship. Reply STOP to opt out.");
  assert.equal(orderSmsText("shipped", { orderNumber: "TCD-1042", trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490" }),
    "The Card Doc: Order TCD-1042 shipped! Track it: https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490 Reply STOP to opt out.");
  assert.equal(orderSmsText("shipped", { orderNumber: "TCD-1042" }),
    "The Card Doc: Order TCD-1042 shipped and is on its way back to you. Reply STOP to opt out.");
  // Not a link: left out
  assert.equal(orderSmsText("shipped", { orderNumber: "TCD-1042", trackingUrl: "javascript:alert(1)" }),
    "The Card Doc: Order TCD-1042 shipped and is on its way back to you. Reply STOP to opt out.");
});

test("HELP, STOP and waitlist confirmation texts", () => {
  assert.equal(SMS_WAITLIST_CONFIRM_TEXT, "The Card Doc: You're on the restoration waitlist. We'll text you when spots open. Msg & data rates may apply. Reply HELP for help, STOP to cancel.");
  assert.equal(SMS_HELP_TEXT, "The Card Doc: order updates by text. Questions? Email thecarddoc1@gmail.com. Msg & data rates may apply. Reply STOP to opt out.");
  assert.equal(SMS_STOP_TEXT, "The Card Doc: You're unsubscribed and won't get more texts. Reply START to opt back in.");
});

test("every text is plain GSM-7 and one segment with real values", () => {
  // Order numbers look like CD-1043 today; a 22-digit USPS number makes a 75-character link
  const order = "CD-12345";
  const usps = "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490";
  assert.equal(usps.length, 75);
  const texts = [
    orderSmsText("intro", { orderNumber: order }),
    orderSmsText("confirmed", { orderNumber: order }),
    orderSmsText("received", { orderNumber: order }),
    orderSmsText("completed", { orderNumber: order }),
    orderSmsText("shipped", { orderNumber: order, trackingUrl: usps }),
    orderSmsText("shipped", { orderNumber: order }),
    SMS_WAITLIST_CONFIRM_TEXT, SMS_HELP_TEXT, SMS_STOP_TEXT, SMS_START_TEXT,
    // Every restoration step's text
    ...STAGES.map((stage) => progressSmsText(stage, { orderNumber: order })!),
  ];
  assert.equal(texts.filter((t) => t.includes("Update on order")).length, STAGES.length);
  for (const t of texts) {
    assert.ok(isGsm7(t), t);
    assert.ok(t.length <= 160, `${t.length}: ${t}`);
    assert.equal(smsSegments(t), 1, t);
    // Everything but the STOP confirmation itself says how to stop
    if (t !== SMS_STOP_TEXT) assert.match(t, /STOP/, t);
  }
  assert.equal(isGsm7("Don’t"), false);
  assert.equal(smsSegments("Don’t"), 1);
  assert.equal(smsSegments("x".repeat(161)), 2);
  assert.equal(smsSegments("’".repeat(71)), 2);
});

test("gsm() swaps typographic characters; withStopLine adds the opt-out once", () => {
  assert.equal(gsm("“We’re open” — book…"), "\"We're open\" - book...");
  assert.equal(withStopLine("We're open! Book: https://x.test/tier-selection"), "We're open! Book: https://x.test/tier-selection. Reply STOP to opt out.");
  assert.equal(withStopLine("We're open."), "We're open. Reply STOP to opt out.");
  assert.equal(withStopLine("We're open. Text STOP to end."), "We're open. Text STOP to end.");
});

// ─── Keywords ────────────────────────────────────────────────────────────────

test("parseKeyword reads the whole message as one word", () => {
  for (const t of ["STOP", "stop", " Stop. ", "STOPALL", "Unsubscribe", "cancel", "END", "quit", "opt out", "\"STOP\"", "Stop!"]) assert.equal(parseKeyword(t), "opt_out", t);
  for (const t of ["START", "start", "Unstop", "subscribe"]) assert.equal(parseKeyword(t), "opt_in", t);
  for (const t of ["HELP", "help?", "Info"]) assert.equal(parseKeyword(t), "help", t);
  for (const t of ["", "   ", "Please stop texting me", "stop it", "yes", "When will my cards ship?", "Thanks!"]) assert.equal(parseKeyword(t), null, t);
});

// ─── Quiet hours ─────────────────────────────────────────────────────────────

test("state -> send window", () => {
  assert.deepEqual(sendWindowForState("NJ"), { zones: ["America/New_York"], openHour: 9, closeHour: 20, known: true });
  assert.deepEqual(sendWindowForState(" california "), { zones: ["America/Los_Angeles"], openHour: 9, closeHour: 20, known: true });
  assert.deepEqual(sendWindowForState("tx").zones, ["America/Chicago", "America/Denver"]);
  assert.deepEqual(sendWindowForState("Puerto Rico").zones, ["America/Puerto_Rico"]);
  // No state: 12:00-20:00 Eastern, 9:00-17:00 Pacific
  assert.deepEqual(sendWindowForState(null), { zones: ["America/New_York"], openHour: 12, closeHour: 20, known: false });
  assert.deepEqual(sendWindowForState("Narnia"), { zones: ["America/New_York"], openHour: 12, closeHour: 20, known: false });
});

test("insideWindow and nextSendTime", () => {
  const ny = sendWindowForState("NY");
  const ca = sendWindowForState("CA");
  // Nov 28 2026 is standard time: New York UTC-5, Los Angeles UTC-8
  assert.equal(insideWindow(new Date("2026-11-28T14:00:00Z"), ny), true); // 9:00 ET
  assert.equal(insideWindow(new Date("2026-11-28T13:59:00Z"), ny), false); // 8:59 ET
  assert.equal(insideWindow(new Date("2026-11-29T00:59:00Z"), ny), true); // 19:59 ET
  assert.equal(insideWindow(new Date("2026-11-29T01:00:00Z"), ny), false); // 20:00 ET
  // 21:00 ET -> 9:00 ET next morning
  assert.equal(nextSendTime(new Date("2026-11-28T02:00:00Z"), ny)?.toISOString(), "2026-11-28T14:00:00.000Z");
  // 6:03 PT -> 9:00 PT
  assert.equal(nextSendTime(new Date("2026-11-28T14:03:00Z"), ca)?.toISOString(), "2026-11-28T17:00:00.000Z");
  assert.equal(nextSendTime(new Date("2026-11-28T18:00:00Z"), ca), null);
  // Unknown state: noon ET (9:00 PT), never 7:00 on the Pacific coast
  const unknown = sendWindowForState("");
  assert.equal(nextSendTime(new Date("2026-11-28T15:00:00Z"), unknown)?.toISOString(), "2026-11-28T17:00:00.000Z"); // 10:00 ET -> 12:00
  assert.equal(insideWindow(new Date("2026-11-28T17:00:00Z"), unknown), true);
  assert.equal(insideWindow(new Date("2026-11-29T00:59:00Z"), unknown), true); // 19:59 ET, 16:59 PT
  assert.equal(insideWindow(new Date("2026-11-29T01:00:00Z"), unknown), false);
  // Two zones (Texas): open once it's 9:00 in Mountain time, closed at 20:00 Central
  const tx = sendWindowForState("TX");
  assert.equal(nextSendTime(new Date("2026-11-28T15:00:00Z"), tx)?.toISOString(), "2026-11-28T16:00:00.000Z");
  assert.equal(insideWindow(new Date("2026-11-29T01:59:00Z"), tx), true); // 19:59 CT
  assert.equal(insideWindow(new Date("2026-11-29T02:00:00Z"), tx), false); // 20:00 CT
  // Summer time (EDT, UTC-4)
  assert.equal(nextSendTime(new Date("2026-07-01T03:00:00Z"), ny)?.toISOString(), "2026-07-01T13:00:00.000Z");
});

// ─── Telnyx answers ──────────────────────────────────────────────────────────

test("parseTelnyxSendResponse: taken", () => {
  const r = parseTelnyxSendResponse(200, { data: { id: "40317a1c-msg", to: [{ phone_number: "+12015551234", status: "queued" }] } });
  assert.deepEqual(r, { id: "40317a1c-msg", error: null, code: null, definite: false, httpStatus: 200, retryLater: false });
});

test("parseTelnyxSendResponse: refusals, busy, unknown", () => {
  const stop = parseTelnyxSendResponse(400, { errors: [{ code: "40300", title: "Blocked (STOP)", detail: "Messages cannot be sent to this number because the recipient opted out." }] });
  assert.equal(stop.code, "40300");
  assert.equal(stop.definite, true);
  assert.equal(stop.retryLater, false);
  assert.equal(stop.error, "Blocked (STOP): Messages cannot be sent to this number because the recipient opted out.");

  const numeric = parseTelnyxSendResponse(422, { errors: [{ code: 40310, title: "Invalid 'to' address" }] });
  assert.equal(numeric.code, "40310");
  assert.equal(numeric.error, "Invalid 'to' address");

  const busy = parseTelnyxSendResponse(429, { errors: [{ code: "10011", title: "Too many requests" }] });
  assert.equal(busy.definite, true);
  assert.equal(busy.retryLater, true);
  const queueFull = parseTelnyxSendResponse(400, { errors: [{ code: "40318", title: "Queue full" }] });
  assert.equal(queueFull.retryLater, true);

  const auth = parseTelnyxSendResponse(401, { errors: [{ code: "10009", title: "Authentication failed" }] });
  assert.equal(auth.definite, true);

  for (const status of [500, 502, 503, 408, 409]) {
    const r = parseTelnyxSendResponse(status, null);
    assert.equal(r.definite, false, String(status));
    assert.equal(r.code, `http_${status}`);
    assert.equal(r.error, `Telnyx answered HTTP ${status}`);
  }
  const noId = parseTelnyxSendResponse(200, { data: {} });
  assert.equal(noId.id, null);
  assert.equal(noId.definite, false);
  assert.equal(telnyxErrorText({ title: "Spend limit reached", detail: "Spend limit reached for profile" }, 400), "Spend limit reached for profile");
});

// ─── Outcomes ────────────────────────────────────────────────────────────────

const NOW = new Date("2026-11-28T17:00:00Z"); // 12:00 ET, 9:00 PT
const ok = (id = "msg-1"): SendSmsResult => ({ id, error: null, code: null, definite: false, httpStatus: 200, retryLater: false });
const refusal = (code: string, httpStatus = 400, title = "Refused"): SendSmsResult => parseTelnyxSendResponse(httpStatus, { errors: [{ code, title }] });

test("outcomeForSend", () => {
  const sent = outcomeForSend(ok("abc"), { body: "hi", attempts: 1, now: NOW });
  assert.equal(sent.kind, "sent");
  assert.deepEqual(sent.patch, { body: "hi", status: "sent", telnyx_message_id: "abc", sent_at: NOW.toISOString(), error: null });

  const stop = outcomeForSend(refusal("40300", 400, "Blocked (STOP)"), { body: "hi", attempts: 1, now: NOW });
  assert.equal(stop.kind, "failed");
  assert.ok(stop.kind === "failed" && stop.optOut);
  assert.equal(stop.patch.status, "failed");
  assert.equal(stop.patch.error, "Blocked (STOP) (40300)");

  const badTo = outcomeForSend(refusal("40310"), { body: "hi", attempts: 1, now: NOW });
  assert.ok(badTo.kind === "failed" && !badTo.optOut);

  const busy = outcomeForSend(refusal("10011", 429), { body: "hi", attempts: 1, now: NOW });
  assert.equal(busy.kind, "retry");
  assert.equal(busy.patch.status, "queued");
  assert.equal(busy.patch.send_after, "2026-11-28T17:02:00.000Z");

  const spend = outcomeForSend(refusal("40333"), { body: "hi", attempts: 1, now: NOW });
  assert.equal(spend.kind, "retry");
  assert.equal(spend.patch.send_after, "2026-11-28T17:30:00.000Z");
  const auth = outcomeForSend(refusal("10009", 401), { body: "hi", attempts: 1, now: NOW });
  assert.equal(auth.kind, "retry");

  const gaveUp = outcomeForSend(refusal("10011", 429), { body: "hi", attempts: MAX_ATTEMPTS, now: NOW });
  assert.equal(gaveUp.kind, "failed");

  const unknown = outcomeForSend(parseTelnyxSendResponse(503, null), { body: "hi", attempts: 1, now: NOW });
  assert.equal(unknown.kind, "unknown");
  assert.equal(unknown.patch.status, "unknown");
  assert.match(String(unknown.patch.error), /Not retried/);
});

// ─── Deciding an order text ──────────────────────────────────────────────────

const order = (o: Partial<OutboxOrder> = {}): OutboxOrder => ({
  id: "order-1", order_number: "TCD-1042", status: "received", payment_status: "paid",
  tracking_number: null, outbound_tracking_number: null, outbound_carrier: null, outbound_tracking_url: null,
  ship_from_address: { state: "NJ" }, ...o,
});
const row = (o: Partial<OutboxRow> = {}): OutboxRow => ({
  id: "row-1", order_id: "order-1", kind: "received", to_phone: "+12015551234", attempts: 1, created_at: "2026-11-28T16:00:00Z", ...o,
});
const decide = (o: Partial<Parameters<typeof decideOrderText>[0]> = {}) =>
  decideOrderText({ row: row(), order: order(), consentPhone: "+12015551234", optedOut: false, otherKinds: [], now: NOW, ...o });

test("decideOrderText sends when everything checks out", () => {
  assert.deepEqual(decide(), { action: "send", to: "+12015551234", text: orderSmsText("received", { orderNumber: "TCD-1042" }) });
  // Still fits while the cards are being worked on
  assert.equal(decide({ order: order({ status: "in_progress" }) }).action, "send");
  // The latest consent's phone wins
  assert.deepEqual((decide({ consentPhone: "(973) 555-0100" }) as { to: string }).to, "+19735550100");
});

test("decideOrderText skips", () => {
  assert.deepEqual(decide({ order: null }), { action: "skip", reason: "order_missing" });
  assert.deepEqual(decide({ order: order({ status: "cancelled" }) }), { action: "skip", reason: "order_cancelled" });
  assert.deepEqual(decide({ order: order({ payment_status: "refunded" }) }), { action: "skip", reason: "order_refunded" });
  assert.deepEqual(decide({ order: order({ status: "awaiting_cards" }) }), { action: "skip", reason: "status_changed" });
  assert.deepEqual(decide({ order: order({ status: "completed" }) }), { action: "skip", reason: "superseded" });
  assert.deepEqual(decide({ consentPhone: null }), { action: "skip", reason: "no_consent" });
  assert.deepEqual(decide({ consentPhone: "+447700900123" }), { action: "skip", reason: "not_us_number" });
  assert.deepEqual(decide({ optedOut: true }), { action: "skip", reason: "opted_out" });
  assert.deepEqual(decide({ otherKinds: ["completed"] }), { action: "skip", reason: "superseded" });
  assert.equal(decide({ row: row({ kind: "completed" }), order: order({ status: "completed" }), otherKinds: ["received"] }).action, "send");
  assert.deepEqual(decide({ row: row({ kind: "completed" }), order: order({ status: "shipped_back" }) }), { action: "skip", reason: "superseded" });
  assert.deepEqual(decide({ row: row({ kind: "shipped" }), order: order({ status: "delivered" }) }), { action: "skip", reason: "superseded" });
  assert.deepEqual(decide({ row: row({ kind: "waitlist_open" }) }), { action: "skip", reason: "order_missing" });
});

test("decideOrderText: the order confirmation", () => {
  const confirmed = (o: Partial<OutboxOrder>, otherKinds: string[] = []) =>
    decide({ row: row({ kind: "confirmed" }), order: order({ status: "awaiting_cards", payment_status: "paid", ...o }), otherKinds });
  assert.deepEqual(confirmed({}), { action: "send", to: "+12015551234", text: orderSmsText("confirmed", { orderNumber: "TCD-1042" }) });
  assert.equal(confirmed({ status: "awaiting_payment" }).action, "send");
  assert.deepEqual(confirmed({ payment_status: "pending" }), { action: "skip", reason: "not_paid" });
  assert.deepEqual(confirmed({ payment_status: "refunded" }), { action: "skip", reason: "order_refunded" });
  // The cards already arrived: the received text says it all
  assert.deepEqual(confirmed({ status: "received" }), { action: "skip", reason: "superseded" });
  assert.deepEqual(confirmed({}, ["received"]), { action: "skip", reason: "superseded" });
  assert.equal(confirmed({}, ["reply"]).action, "send");
});

test("decideOrderText: older than 24 hours expires; quiet hours hold", () => {
  assert.deepEqual(decide({ row: row({ created_at: "2026-11-27T16:59:00Z" }) }), { action: "expire" });
  assert.equal(decide({ row: row({ created_at: "2026-11-27T17:01:00Z" }) }).action, "send");
  // 9:00 ET is too early for California: wait for 9:00 PT
  const early = decide({ now: new Date("2026-11-28T14:00:00Z"), row: row({ created_at: "2026-11-28T13:00:00Z" }), order: order({ ship_from_address: { state: "CA" } }) });
  assert.deepEqual(early, { action: "hold", sendAfter: new Date("2026-11-28T17:00:00Z") });
  // No state (drop-off orders): noon ET
  const noState = decide({ now: new Date("2026-11-28T15:30:00Z"), row: row({ created_at: "2026-11-28T14:00:00Z" }), order: order({ ship_from_address: {} }) });
  assert.deepEqual(noState, { action: "hold", sendAfter: new Date("2026-11-28T17:00:00Z") });
  assert.equal(decide({ order: order({ ship_from_address: null }) }).action, "send"); // NOW is 12:00 ET
});

test("the shipped text carries the return tracking link the order pages show", () => {
  const shipped = order({ status: "shipped_back", tracking_number: "1Z999AA10123456784", outbound_tracking_number: "1Z999AA10123456784", outbound_carrier: "UPS", outbound_tracking_url: null });
  assert.equal(orderTrackingUrl(shipped), "https://www.ups.com/track?tracknum=1Z999AA10123456784");
  assert.equal(orderTrackingUrl({ ...shipped, outbound_tracking_url: "https://track.example/abc" }), "https://track.example/abc");
  // A number typed by hand (not the bought label's): told from its format
  assert.equal(orderTrackingUrl({ ...shipped, tracking_number: "9400111899223197428490" }), "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490");
  assert.equal(orderTrackingUrl({ ...shipped, tracking_number: null }), null);
  const d = decide({ row: row({ kind: "shipped" }), order: shipped });
  assert.equal(d.action === "send" && d.text, "The Card Doc: Order TCD-1042 shipped! Track it: https://www.ups.com/track?tracknum=1Z999AA10123456784 Reply STOP to opt out.");
});

test("decideWaitlistText", () => {
  const w = (o: Partial<Parameters<typeof decideWaitlistText>[0]> = {}) => decideWaitlistText({
    row: row({ kind: "waitlist_open", order_id: null, body: "We're open! Reply STOP to opt out.", created_at: "2026-11-28T03:00:00Z" }),
    optedOut: false, hasConsent: true, duplicate: false, now: NOW, ...o,
  });
  assert.deepEqual(w(), { action: "send", to: "+12015551234", text: "We're open! Reply STOP to opt out." });
  assert.deepEqual(w({ optedOut: true }), { action: "skip", reason: "opted_out" });
  assert.deepEqual(w({ hasConsent: false }), { action: "skip", reason: "no_consent" });
  assert.deepEqual(w({ duplicate: true }), { action: "skip", reason: "already_sent" });
  assert.deepEqual(w({ row: row({ kind: "waitlist_open", body: null }) }), { action: "skip", reason: "no_text" });
  assert.deepEqual(w({ now: new Date("2026-11-29T03:01:00Z") }), { action: "expire" });
  // 11:00 ET: waits for noon ET
  assert.deepEqual(w({ now: new Date("2026-11-28T16:00:00Z") }), { action: "hold", sendAfter: new Date("2026-11-28T17:00:00Z") });

  // The signup confirmation: its own text, 12:00-20:00 Eastern like every text without a state
  const c = (o: Partial<Parameters<typeof decideWaitlistText>[0]> = {}) => decideWaitlistText({
    row: row({ kind: "waitlist_confirm", order_id: null, body: null, created_at: "2026-11-28T03:00:00Z" }),
    optedOut: false, hasConsent: true, duplicate: false, now: NOW, ...o,
  });
  assert.deepEqual(c(), { action: "send", to: "+12015551234", text: SMS_WAITLIST_CONFIRM_TEXT });
  assert.deepEqual(c({ now: new Date("2026-11-28T03:05:00Z") }), { action: "hold", sendAfter: new Date("2026-11-28T17:00:00Z") });
  assert.deepEqual(c({ now: new Date("2026-11-28T15:00:00Z") }), { action: "hold", sendAfter: new Date("2026-11-28T17:00:00Z") }); // 10:00 ET
  assert.deepEqual(c({ optedOut: true }), { action: "skip", reason: "opted_out" });
  assert.deepEqual(c({ duplicate: true }), { action: "skip", reason: "already_sent" });
  assert.deepEqual(c({ hasConsent: false }), { action: "skip", reason: "no_consent" });
  assert.deepEqual(c({ now: new Date("2026-11-29T03:01:00Z") }), { action: "expire" });
  // Order kinds never go through here
  assert.deepEqual(w({ row: row({ kind: "received", body: "x" }) }), { action: "skip", reason: "no_text" });
});

// ─── The send job on an in-memory store ──────────────────────────────────────

type MemRow = OutboxRow & { status: string; send_after: string; body?: string | null; [k: string]: unknown };

class MemStore implements OutboxStore {
  rows: MemRow[] = [];
  orders = new Map<string, OutboxOrder>();
  consents = new Map<string, string>();
  waitlistPhones = new Set<string>();
  optedOutPhones = new Set<string>();
  optOutsRecorded: string[] = [];
  now = NOW;
  failOrderRead = false;
  notSetUp = false;
  /** order_events ids that still exist (step texts) */
  stageEvents = new Set<string>();

  async sweepStale(before: Date) {
    for (const r of this.rows) if (r.status === "sending" && Date.parse(String(r.claimed_at)) < before.getTime()) r.status = "unknown";
  }
  async claim(limit: number): Promise<OutboxRow[] | "not_set_up"> {
    if (this.notSetUp) return "not_set_up";
    const due = this.rows
      .filter((r) => r.status === "queued" && Date.parse(r.send_after) <= this.now.getTime() && r.kind !== "reply")
      .slice(0, limit);
    for (const r of due) { r.status = "sending"; r.claimed_at = this.now.toISOString(); r.attempts += 1; }
    return due.map((r) => ({ ...r }));
  }
  async order(id: string) {
    if (this.failOrderRead) throw new Error("order: timeout");
    return this.orders.get(id) ?? null;
  }
  async consentPhone(orderId: string) { return this.consents.get(orderId) ?? null; }
  async optedOut(phone: string) { return this.optedOutPhones.has(phone); }
  async otherKinds(orderId: string, exceptId: string) {
    return this.rows.filter((r) => r.order_id === orderId && r.id !== exceptId && ["queued", "sending", "sent", "delivered"].includes(r.status)).map((r) => r.kind);
  }
  async newerProgress(orderId: string, row: Pick<OutboxRow, "id" | "created_at">) {
    const at = Date.parse(row.created_at);
    return this.rows.some((r) => r.order_id === orderId && r.kind === "progress" && r.id !== row.id
      && ["queued", "sending", "sent", "delivered", "unknown"].includes(r.status)
      && (Date.parse(r.created_at) > at || (Date.parse(r.created_at) === at && r.id > row.id)));
  }
  async stageEventExists(eventId: string) { return this.stageEvents.has(eventId); }
  async introPending(orderId: string, exceptId: string) {
    const r = this.rows.find((x) => x.order_id === orderId && x.kind === "intro" && x.id !== exceptId && ["queued", "sending"].includes(x.status));
    return r ? new Date(r.send_after) : null;
  }
  async waitlistConsent(phone: string) { return this.waitlistPhones.has(phone); }
  async sentRecently(phone: string, kind: string, exceptId: string) {
    return this.rows.some((r) => r.id !== exceptId && r.to_phone === phone && r.kind === kind && ["sent", "delivered", "unknown"].includes(r.status));
  }
  async update(id: string, patch: Record<string, unknown>) {
    const r = this.rows.find((x) => x.id === id)!;
    Object.assign(r, patch);
  }
  async release(ids: string[], patch?: Record<string, unknown>) {
    for (const r of this.rows) if (ids.includes(r.id) && r.status === "sending") Object.assign(r, { status: "queued", claimed_at: null, ...(patch ?? {}) });
  }
  async recordOptOut(phone: string) { this.optOutsRecorded.push(phone); this.optedOutPhones.add(phone); }

  add(r: Partial<MemRow> & { id: string }): MemRow {
    const full: MemRow = { order_id: null, kind: "received", to_phone: "+12015551234", attempts: 0, created_at: "2026-11-28T16:30:00Z", status: "queued", send_after: "2026-11-28T16:30:00Z", ...r };
    this.rows.push(full);
    return full;
  }
}

function fakeTelnyx(answers: Record<string, SendSmsResult> = {}) {
  const calls: { to: string; text: string }[] = [];
  const send = async (to: string, text: string) => {
    calls.push({ to, text });
    return answers[to] ?? ok(`msg-${calls.length}`);
  };
  return { calls, send };
}

function storeWithOrders(n: number) {
  const s = new MemStore();
  for (let i = 1; i <= n; i++) {
    const phone = `+1201555${String(1000 + i)}`;
    s.orders.set(`o${i}`, order({ id: `o${i}`, order_number: `TCD-${i}` }));
    s.consents.set(`o${i}`, phone);
    s.add({ id: `r${i}`, order_id: `o${i}`, to_phone: phone });
  }
  return s;
}

test("runOutbox sends due texts once", async () => {
  const store = storeWithOrders(3);
  store.add({ id: "later", order_id: "o9", kind: "completed", send_after: "2026-11-28T18:00:00Z" }); // not due yet
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 3, held: 0, skipped: 0, failed: 0, expired: 0 });
  assert.deepEqual(t.calls.map((c) => c.to), ["+12015551001", "+12015551002", "+12015551003"]);
  assert.equal(t.calls[0].text, orderSmsText("received", { orderNumber: "TCD-1" }));
  assert.deepEqual(store.rows.map((r) => r.status), ["sent", "sent", "sent", "queued"]);
  assert.equal(store.rows[0].telnyx_message_id, "msg-1");
  assert.equal(store.rows[0].body, t.calls[0].text);
  // A second run sends nothing more
  const again = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(again, { sent: 0, held: 0, skipped: 0, failed: 0, expired: 0 });
  assert.equal(t.calls.length, 3);
});

test("runOutbox: skipped, expired, held, opted out by the carrier, unknown", async () => {
  const store = storeWithOrders(5);
  store.consents.delete("o1"); // no consent -> skipped
  store.rows[1].created_at = "2026-11-27T10:00:00Z"; // r2: stale -> expired
  store.orders.set("o3", order({ id: "o3", order_number: "TCD-3", ship_from_address: { state: "HI" } })); // 7:00 in Honolulu -> held
  const t = fakeTelnyx({
    "+12015551004": refusal("40300", 400, "Blocked (STOP)"),
    "+12015551005": parseTelnyxSendResponse(502, null),
  });
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 0, held: 1, skipped: 1, failed: 2, expired: 1 });
  const by = Object.fromEntries(store.rows.map((r) => [r.id, r]));
  assert.equal(by.r1.status, "skipped");
  assert.equal(by.r1.skip_reason, "no_consent");
  assert.equal(by.r2.status, "expired");
  assert.equal(by.r3.status, "queued");
  assert.equal(by.r3.send_after, "2026-11-28T19:00:00.000Z"); // 9:00 HST
  assert.equal(by.r4.status, "failed");
  assert.deepEqual(store.optOutsRecorded, ["+12015551004"]);
  assert.equal(by.r5.status, "unknown");
  // Unknown is never retried
  const again = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.equal(again.sent + again.failed, 0);
  assert.equal(t.calls.length, 2);
});

test("runOutbox: a busy Telnyx stops the run and puts every untried text back", async () => {
  const store = storeWithOrders(4);
  const t = fakeTelnyx({ "+12015551002": refusal("10011", 429, "Too many requests") });
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 1, held: 1, skipped: 0, failed: 0, expired: 0 });
  assert.deepEqual(store.rows.map((r) => r.status), ["sent", "queued", "queued", "queued"]);
  assert.equal(store.rows[1].send_after, "2026-11-28T17:02:00.000Z");
  assert.equal(store.rows[2].claimed_at, null);
  assert.equal(t.calls.length, 2);
});

test("runOutbox: an account problem holds texts for 30 minutes instead of failing them", async () => {
  const store = storeWithOrders(2);
  const t = fakeTelnyx({ "+12015551001": refusal("40333", 400, "Spend limit reached") });
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.equal(res.held, 1);
  assert.equal(store.rows[0].status, "queued");
  assert.equal(store.rows[0].send_after, "2026-11-28T17:30:00.000Z");
  assert.equal(store.rows[1].status, "queued"); // released, not tried
  assert.equal(t.calls.length, 1);
});

test("runOutbox: a failed read puts the text back for 5 minutes; nothing is sent", async () => {
  const store = storeWithOrders(1);
  store.failOrderRead = true;
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 0, held: 1, skipped: 0, failed: 0, expired: 0 });
  assert.equal(store.rows[0].status, "queued");
  assert.equal(store.rows[0].send_after, "2026-11-28T17:05:00.000Z");
  assert.equal(t.calls.length, 0);
});

test("runOutbox: a text cut off mid-send becomes unknown, never resent", async () => {
  const store = storeWithOrders(1);
  Object.assign(store.rows[0], { status: "sending", claimed_at: "2026-11-28T16:40:00Z" });
  const t = fakeTelnyx();
  await runOutbox({ store, send: t.send, now: () => NOW });
  assert.equal(store.rows[0].status, "unknown");
  assert.equal(t.calls.length, 0);
});

test("runOutbox: superseded texts in the same batch, and limits", async () => {
  const store = new MemStore();
  store.orders.set("o1", order({ id: "o1", status: "completed" }));
  store.consents.set("o1", "+12015551234");
  store.add({ id: "a", order_id: "o1", kind: "received" });
  store.add({ id: "b", order_id: "o1", kind: "completed" });
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 1, held: 0, skipped: 1, failed: 0, expired: 0 });
  assert.equal(store.rows[0].skip_reason, "superseded");
  assert.equal(t.calls[0].text, orderSmsText("completed", { orderNumber: "TCD-1042" }));

  const many = storeWithOrders(25);
  const limited = await runOutbox({ store: many, send: fakeTelnyx().send, now: () => NOW, limit: 12 });
  assert.equal(limited.sent, 12);
  assert.equal(many.rows.filter((r) => r.status === "queued").length, 13);
});

test("runOutbox: the migration not applied -> notSetUp", async () => {
  const store = new MemStore();
  store.notSetUp = true;
  assert.deepEqual(await runOutbox({ store, send: fakeTelnyx().send, now: () => NOW }), { sent: 0, held: 0, skipped: 0, failed: 0, expired: 0, notSetUp: true });
});

test("runOutbox: queued waitlist texts go at noon ET after the checks", async () => {
  const store = new MemStore();
  store.waitlistPhones.add("+12015551234").add("+12015551235");
  const body = "Hi Sam! We're open. Reply STOP to opt out.";
  store.add({ id: "w1", kind: "waitlist_open", to_phone: "+12015551234", body, created_at: "2026-11-28T03:00:00Z" });
  store.add({ id: "w2", kind: "waitlist_open", to_phone: "+12015551236", body, created_at: "2026-11-28T03:00:00Z" }); // no consent
  store.add({ id: "w3", kind: "waitlist_open", to_phone: "+12015551235", body, created_at: "2026-11-28T03:00:00Z" });
  store.optedOutPhones.add("+12015551235");
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 1, held: 0, skipped: 2, failed: 0, expired: 0 });
  assert.deepEqual(t.calls, [{ to: "+12015551234", text: body }]);
  assert.deepEqual(store.rows.map((r) => r.skip_reason ?? r.status), ["sent", "no_consent", "opted_out"]);
});

test("runOutbox: a queued waitlist text is skipped when another went to the phone, whatever its wording", async () => {
  const store = new MemStore();
  store.waitlistPhones.add("+12015551234");
  store.add({ id: "sent-mike", kind: "waitlist_open", to_phone: "+12015551234", body: "Hi Mike! We're open.", status: "sent" });
  store.add({ id: "q-sara", kind: "waitlist_open", to_phone: "+12015551234", body: "Hi Sara! We're open.", created_at: "2026-11-28T03:00:00Z" });
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 0, held: 0, skipped: 1, failed: 0, expired: 0 });
  assert.equal(store.rows[1].skip_reason, "already_sent");
  assert.equal(t.calls.length, 0);
});

test("runOutbox: the waitlist signup confirmation, once per phone", async () => {
  const store = new MemStore();
  store.waitlistPhones.add("+12015551234");
  store.add({ id: "c1", kind: "waitlist_confirm", to_phone: "+12015551234", body: null });
  store.add({ id: "c2", kind: "waitlist_confirm", to_phone: "+12015551234", body: null });
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 1, held: 0, skipped: 1, failed: 0, expired: 0 });
  assert.deepEqual(t.calls, [{ to: "+12015551234", text: SMS_WAITLIST_CONFIRM_TEXT }]);
  assert.equal(store.rows[0].body, SMS_WAITLIST_CONFIRM_TEXT);
  assert.equal(store.rows[1].skip_reason, "already_sent");
});

test("runOutbox: paid order confirmation, then received", async () => {
  const store = new MemStore();
  store.orders.set("o1", order({ id: "o1", status: "awaiting_cards", payment_status: "paid" }));
  store.consents.set("o1", "+12015551234");
  store.add({ id: "k1", order_id: "o1", kind: "confirmed" });
  const t = fakeTelnyx();
  assert.equal((await runOutbox({ store, send: t.send, now: () => NOW })).sent, 1);
  assert.equal(t.calls[0].text, orderSmsText("confirmed", { orderNumber: "TCD-1042" }));
  store.orders.set("o1", order({ id: "o1", status: "received", payment_status: "paid" }));
  store.add({ id: "k2", order_id: "o1", kind: "received" });
  assert.equal((await runOutbox({ store, send: t.send, now: () => NOW })).sent, 1);
  assert.equal(t.calls[1].text, orderSmsText("received", { orderNumber: "TCD-1042" }));
});

// ─── Restoration step texts ('progress') ─────────────────────────────────────

test("progressSmsText: the step's explanation word for word, the same every round", () => {
  assert.equal(progressSmsText("Heat Press", { orderNumber: "CD-12345" }),
    `The Card Doc: Update on order CD-12345: ${STAGE_INFO["Heat Press"].explanation} Reply STOP to opt out.`);
  assert.equal(progressSmsText("Ready for Slab Crack", { orderNumber: "CD-12345" }),
    "The Card Doc: Update on order CD-12345: We're carefully removing your card from its graded slab. Reply STOP to opt out.");
  assert.equal(progressSmsText("Book", { orderNumber: "CD-12345" }), "The Card Doc: Update on order CD-12345: Your card is drying. Reply STOP to opt out.");
  for (const stage of STAGES) {
    const t = progressSmsText(stage, { orderNumber: "CD-12345" })!;
    assert.ok(t.includes(STAGE_INFO[stage].explanation), stage);
    assert.ok(!/round/i.test(t), "no round prefix");
  }
  assert.equal(progressSmsText("Polish", { orderNumber: "CD-1" }), null);
  assert.equal(progressSmsText("constructor", { orderNumber: "CD-1" }), null);
});

const step = (o: Partial<OutboxRow> = {}) => row({ kind: "progress", step: "Heat Press", round: 1, event_id: "ev-1", ...o });

test("decideOrderText: step texts", () => {
  const inShop = order({ status: "in_progress" });
  const d = (o: Partial<Parameters<typeof decideOrderText>[0]> = {}) => decide({ row: step(), order: inShop, ...o });
  assert.deepEqual(d(), { action: "send", to: "+12015551234", text: progressSmsText("Heat Press", { orderNumber: "TCD-1042" })! });
  assert.equal(d({ order: order({ status: "received" }) }).action, "send");
  // Round 2: the same text
  assert.deepEqual(d({ row: step({ round: 2 }) }), d());
  // The order left the shop (finished, shipped ...): out of date
  for (const status of ["completed", "shipped_back", "delivered"]) assert.deepEqual(d({ order: order({ status }) }), { action: "skip", reason: "superseded" }, status);
  assert.deepEqual(d({ order: order({ status: "awaiting_cards" }) }), { action: "skip", reason: "status_changed" });
  assert.deepEqual(d({ order: order({ status: "cancelled" }) }), { action: "skip", reason: "order_cancelled" });
  assert.deepEqual(d({ order: order({ status: "in_progress", payment_status: "refunded" }) }), { action: "skip", reason: "order_refunded" });
  // A newer step text is waiting or went: only the newest goes
  assert.deepEqual(d({ newerProgress: true }), { action: "skip", reason: "superseded" });
  // Its stage event was taken back
  assert.deepEqual(d({ stageEventGone: true }), { action: "skip", reason: "step_removed" });
  assert.deepEqual(d({ row: step({ step: "Polish" }) }), { action: "skip", reason: "no_text" });
  assert.deepEqual(d({ optedOut: true }), { action: "skip", reason: "opted_out" });
  assert.deepEqual(d({ consentPhone: null }), { action: "skip", reason: "no_consent" });
  assert.deepEqual(d({ row: step({ created_at: "2026-11-27T16:00:00Z" }) }), { action: "expire" });
  // Quiet hours: 21:00 ET waits for 9:00
  assert.deepEqual(d({ now: new Date("2026-11-29T02:00:00Z"), row: step({ created_at: "2026-11-29T01:30:00Z" }) }), { action: "hold", sendAfter: new Date("2026-11-29T14:00:00Z") });
});

test("runOutbox: step texts held overnight go one at a time: only the newest", async () => {
  const store = new MemStore();
  store.orders.set("o1", order({ id: "o1", status: "in_progress" }));
  store.consents.set("o1", "+12015551234");
  // Heat press, then humidor, then clamp work after 20:00, all waiting for the morning
  store.add({ id: "p1", order_id: "o1", kind: "progress", step: "Heat Press", round: 1, event_id: "e1", created_at: "2026-11-28T01:10:00Z" });
  store.add({ id: "p2", order_id: "o1", kind: "progress", step: "Humidor", round: 1, event_id: "e2", created_at: "2026-11-28T01:20:00Z" });
  store.add({ id: "p3", order_id: "o1", kind: "progress", step: "Clamp Work", round: 1, event_id: "e3", created_at: "2026-11-28T01:30:00Z" });
  for (const e of ["e1", "e2", "e3"]) store.stageEvents.add(e);
  const t = fakeTelnyx();
  const res = await runOutbox({ store, send: t.send, now: () => NOW });
  assert.deepEqual(res, { sent: 1, held: 0, skipped: 2, failed: 0, expired: 0 });
  assert.deepEqual(t.calls, [{ to: "+12015551234", text: progressSmsText("Clamp Work", { orderNumber: "TCD-1042" }) }]);
  assert.deepEqual(store.rows.map((r) => r.skip_reason ?? r.status), ["superseded", "superseded", "sent"]);

  // Later that day a new step goes on its own
  store.add({ id: "p4", order_id: "o1", kind: "progress", step: "Heat Press", round: 2, event_id: "e4", created_at: "2026-11-28T16:59:00Z" });
  store.stageEvents.add("e4");
  assert.equal((await runOutbox({ store, send: t.send, now: () => NOW })).sent, 1);
  assert.equal(t.calls[1].text, progressSmsText("Heat Press", { orderNumber: "TCD-1042" }));
});

test("runOutbox: a step text whose stage event was taken back isn't sent", async () => {
  const store = new MemStore();
  store.orders.set("o1", order({ id: "o1", status: "in_progress" }));
  store.consents.set("o1", "+12015551234");
  store.add({ id: "p1", order_id: "o1", kind: "progress", step: "Humidor", round: 1, event_id: "gone" });
  const t = fakeTelnyx();
  assert.deepEqual(await runOutbox({ store, send: t.send, now: () => NOW }), { sent: 0, held: 0, skipped: 1, failed: 0, expired: 0 });
  assert.equal(store.rows[0].skip_reason, "step_removed");
  assert.equal(t.calls.length, 0);
});

// ─── Automatic order texts and orders already in the shop ──────────────────

test("orderSmsConsent: checkout orders get texts automatically; admin orders need the box", () => {
  const base = { phone: "(201) 555-1234", email: " Pat@Example.com ", orderId: "o1" };
  // Checkout: whatever smsOptIn says (or nothing), the notice is the record
  for (const smsOptIn of [undefined, false, true, "true", null]) {
    for (const source of ["restoration_checkout", "prep_checkout"] as const) {
      assert.deepEqual(orderSmsConsent({ ...base, smsOptIn, source }), {
        phone: "(201) 555-1234", email: "Pat@Example.com", source, consentText: SMS_ORDER_NOTICE_TEXT, orderId: "o1",
      }, `${source} ${String(smsOptIn)}`);
    }
  }
  // No phone we can text, or no order: nothing
  for (const phone of [null, undefined, "", "555-1234", "+44 20 7946 0958"]) {
    assert.equal(orderSmsConsent({ ...base, phone, source: "restoration_checkout" }), null, String(phone));
  }
  assert.equal(orderSmsConsent({ ...base, orderId: null, source: "prep_checkout" }), null);
  // Manual and drop-off orders: only a real true, with the admin's words
  assert.equal(orderSmsConsent({ ...base, source: "manual_order" }), null);
  assert.equal(orderSmsConsent({ ...base, source: "manual_order", smsOptIn: "true" }), null);
  assert.equal(orderSmsConsent({ ...base, source: "manual_order", smsOptIn: true })?.consentText, SMS_MANUAL_CONSENT_TEXT);
  assert.equal(orderSmsConsent({ ...base, source: "show_dropoff", smsOptIn: true })?.consentText, SMS_MANUAL_CONSENT_TEXT);
  assert.equal(orderSmsConsent({ ...base, source: "show_dropoff" }), null);
});

test("planExistingOrders: paid orders in the shop with a US phone and no consent yet", () => {
  const o = (id: string, x: Partial<ExistingOrderRow> = {}): ExistingOrderRow => ({
    id, order_number: `CD-${id}`, status: "in_progress", payment_status: "paid", customer_phone: "201-555-0101", customer_email: "A@B.co", ...x,
  });
  const orders = [
    o("1"),
    o("2", { status: "awaiting_cards" }),
    o("3", { status: "received" }),
    o("4", { status: "completed" }),
    o("5", { status: "shipped_back" }),
    o("6", { status: "cancelled" }),
    o("7", { payment_status: "refunded" }),
    o("8", { payment_status: "pending" }),
    o("9", { customer_phone: null }),
    o("10", { customer_phone: "+44 20 7946 0958" }),
    o("11"), // already has a consent
    o("1"), // listed twice
  ];
  const plan = planExistingOrders(orders, new Set(["11"]));
  assert.deepEqual(plan.map((p) => p.orderId), ["1", "2", "3", "4"]);
  assert.deepEqual(plan[0], { orderId: "1", orderNumber: "CD-1", phone: "+12015550101", phoneRaw: "201-555-0101", email: "a@b.co" });
  // Run again after: every order it covered has a consent, so 0
  assert.deepEqual(planExistingOrders(orders, new Set([...plan.map((p) => p.orderId), "11"])), []);
  assert.deepEqual(existingOrderConsentRows(plan.slice(0, 1)), [{
    phone_e164: "+12015550101", phone_raw: "201-555-0101", email: "a@b.co", order_id: "1",
    source: "existing_order", consent_text: SMS_EXISTING_ORDER_TEXT, consent_version: "2026-11-28",
  }]);
});

test("decideOrderText: the intro goes first; everything else waits for it", () => {
  const intro = decide({ row: row({ kind: "intro" }), order: order({ status: "in_progress" }) });
  assert.deepEqual(intro, { action: "send", to: "+12015551234", text: orderSmsText("intro", { orderNumber: "TCD-1042" }) });
  for (const status of ["awaiting_cards", "received", "completed", "shipped_back"]) {
    assert.equal(decide({ row: row({ kind: "intro" }), order: order({ status }) }).action, "send", status);
  }
  assert.deepEqual(decide({ row: row({ kind: "intro" }), order: order({ status: "delivered" }) }), { action: "skip", reason: "superseded" });
  // A step text while the intro is due now: looks again in 5 minutes
  const waiting = decide({ row: step(), order: order({ status: "in_progress" }), introPendingUntil: NOW });
  assert.deepEqual(waiting, { action: "hold", sendAfter: new Date(NOW.getTime() + 5 * 60_000) });
  // The intro is held for the morning: so is the rest, just after it
  const morning = new Date("2026-11-29T14:00:00Z");
  assert.deepEqual(decide({ row: step(), order: order({ status: "in_progress" }), introPendingUntil: morning }),
    { action: "hold", sendAfter: new Date(morning.getTime() + 5 * 60_000) });
  // No intro waiting: as usual
  assert.equal(decide({ row: step(), order: order({ status: "in_progress" }), introPendingUntil: null }).action, "send");
});

test("runOutbox: an existing order's intro, then its other texts", async () => {
  const store = new MemStore();
  store.orders.set("o1", order({ id: "o1", status: "in_progress" }));
  store.consents.set("o1", "+12015551234");
  store.add({ id: "s1", order_id: "o1", kind: "progress", step: "Heat Press", round: 1, event_id: "e1", created_at: "2026-11-28T16:20:00Z" });
  store.add({ id: "i1", order_id: "o1", kind: "intro", created_at: "2026-11-28T16:30:00Z" });
  store.stageEvents.add("e1");
  const t = fakeTelnyx();
  assert.deepEqual(await runOutbox({ store, send: t.send, now: () => NOW }), { sent: 1, held: 1, skipped: 0, failed: 0, expired: 0 });
  assert.deepEqual(t.calls.map((c) => c.text), [orderSmsText("intro", { orderNumber: "TCD-1042" })]);
  assert.equal(store.rows[0].status, "queued");
  // Five minutes on, the step text goes
  const later = new Date(NOW.getTime() + 5 * 60_000);
  store.now = later;
  assert.equal((await runOutbox({ store, send: t.send, now: () => later })).sent, 1);
  assert.equal(t.calls[1].text, progressSmsText("Heat Press", { orderNumber: "TCD-1042" }));
});

// ─── One-off texts ───────────────────────────────────────────────────────────

class MemOneOff implements OneOffStore {
  rows: Record<string, unknown>[] = [];
  opted = new Set<string>();
  consent = new Set<string>();
  notSetUp = false;
  optOuts: string[] = [];
  async optedOut(phone: string) { return this.opted.has(phone); }
  async hasConsent(phone: string) { return this.consent.has(phone); }
  async sentRecently(phone: string, kind: string) {
    return this.rows.some((r) => r.to_phone === phone && r.kind === kind && ["queued", "sending", "sent", "delivered", "unknown"].includes(String(r.status)));
  }
  async insert(row: Record<string, unknown>) {
    if (this.notSetUp) return { error: "relation \"sms_messages\" does not exist", notSetUp: true };
    const id = `m${this.rows.length + 1}`;
    this.rows.push({ id, ...row });
    return { id };
  }
  async update(id: string, patch: Record<string, unknown>) { Object.assign(this.rows.find((r) => r.id === id)!, patch); }
  async recordOptOut(phone: string) { this.optOuts.push(phone); }
}

test("runOneOff: a reply goes out and is logged", async () => {
  const store = new MemOneOff();
  store.consent.add("+12015551234");
  const t = fakeTelnyx();
  const r = await runOneOff({ to: "(201) 555-1234", text: "Thanks — they ship Monday.", kind: "reply", createdBy: "gavin", orderId: "o1" }, { store, send: t.send, now: () => NOW });
  assert.deepEqual(r, { ok: true, error: null });
  assert.deepEqual(t.calls, [{ to: "+12015551234", text: "Thanks - they ship Monday." }]);
  assert.equal(store.rows[0].status, "sent");
  assert.equal(store.rows[0].created_by, "gavin");
  assert.equal(store.rows[0].order_id, "o1");
  assert.equal(store.rows[0].telnyx_message_id, "msg-1");
});

test("runOneOff refuses opted-out, unconsented and bad numbers", async () => {
  const store = new MemOneOff();
  store.opted.add("+12015551234");
  const t = fakeTelnyx();
  const opted = await runOneOff({ to: "+12015551234", text: "hi", kind: "reply", allowWithoutConsent: true }, { store, send: t.send, now: () => NOW });
  assert.equal(opted.ok, false);
  assert.match(String(opted.error), /opted out/);
  assert.equal(store.rows[0].status, "skipped");
  assert.equal(store.rows[0].skip_reason, "opted_out");
  const noConsent = await runOneOff({ to: "+12015559999", text: "hi", kind: "reply" }, { store, send: t.send, now: () => NOW });
  assert.equal(noConsent.ok, false);
  assert.equal(store.rows[1].skip_reason, "no_consent");
  assert.deepEqual(await runOneOff({ to: "555-1234", text: "hi", kind: "reply" }, { store, send: t.send, now: () => NOW }), { ok: false, error: "That isn't a US or Canada phone number." });
  assert.deepEqual(await runOneOff({ to: "+12015559999", text: "  ", kind: "reply" }, { store, send: t.send, now: () => NOW }), { ok: false, error: "The text is empty." });
  assert.equal(t.calls.length, 0);
});

test("runOneOff: the admin test text skips only the consent check and shows Telnyx's words", async () => {
  const store = new MemOneOff();
  const t = fakeTelnyx({ "+12015559999": parseTelnyxSendResponse(400, { errors: [{ code: "40010", title: "Not 10DLC registered", detail: "The from number is not assigned to an approved campaign." }] }) });
  const r = await runOneOff({ to: "+12015559999", text: "Test", kind: "reply", allowWithoutConsent: true, createdBy: "gavin" }, { store, send: t.send, now: () => NOW });
  assert.deepEqual(r, { ok: false, error: "Not 10DLC registered: The from number is not assigned to an approved campaign." });
  assert.equal(store.rows[0].status, "failed");
  assert.equal(t.calls.length, 1);
});

test("runOneOff: waitlist texts outside texting hours wait for noon ET; duplicates are skipped", async () => {
  const store = new MemOneOff();
  store.consent.add("+12015551234");
  const t = fakeTelnyx();
  const night = new Date("2026-11-28T03:00:00Z"); // 22:00 ET
  const q = await runOneOff({ to: "+12015551234", text: "We're open! Reply STOP to opt out.", kind: "waitlist_open" }, { store, send: t.send, now: () => night });
  assert.deepEqual(q, { ok: true, error: null, queued: true });
  assert.equal(store.rows[0].status, "queued");
  assert.equal(store.rows[0].send_after, "2026-11-28T17:00:00.000Z");
  assert.equal(t.calls.length, 0);
  // The same blast again: already waiting
  const dup = await runOneOff({ to: "+12015551234", text: "We're open! Reply STOP to opt out.", kind: "waitlist_open" }, { store, send: t.send, now: () => night });
  assert.equal(dup.ok, false);
  assert.equal(store.rows[1].skip_reason, "already_sent");
  // In texting hours it goes at once
  store.consent.add("+12015551235");
  assert.deepEqual(await runOneOff({ to: "+12015551235", text: "We're open!", kind: "waitlist_open" }, { store, send: t.send, now: () => NOW }), { ok: true, error: null });
  assert.equal(t.calls.length, 1);
});

test("runOneOff: one waitlist text per phone per 24 hours, whatever the first name in it", async () => {
  const store = new MemOneOff();
  store.consent.add("+12015551234");
  const t = fakeTelnyx();
  // The same phone on two parts of one blast, under two names
  assert.deepEqual(await runOneOff({ to: "+12015551234", text: "Hi Mike! We're open. Reply STOP to opt out.", kind: "waitlist_open" }, { store, send: t.send, now: () => NOW }), { ok: true, error: null });
  const second = await runOneOff({ to: "(201) 555-1234", text: "Hi Sara! We're open. Reply STOP to opt out.", kind: "waitlist_open" }, { store, send: t.send, now: () => NOW });
  assert.equal(second.ok, false);
  assert.equal(store.rows[1].skip_reason, "already_sent");
  assert.equal(t.calls.length, 1);
  // Queued at night under one name, the other name is skipped too
  const night = new Date("2026-11-28T03:00:00Z");
  const q = new MemOneOff();
  q.consent.add("+12015551235");
  assert.equal((await runOneOff({ to: "+12015551235", text: "Hi Mike! Open.", kind: "waitlist_open" }, { store: q, send: t.send, now: () => night })).queued, true);
  assert.equal((await runOneOff({ to: "+12015551235", text: "Hi Sara! Open.", kind: "waitlist_open" }, { store: q, send: t.send, now: () => night })).ok, false);
  assert.equal(q.rows[1].skip_reason, "already_sent");
  // Replies are never held back by this
  q.rows.push({ id: "x", kind: "reply", to_phone: "+12015551235", status: "sent" });
  assert.deepEqual(await runOneOff({ to: "+12015551235", text: "Thanks!", kind: "reply" }, { store: q, send: t.send, now: () => NOW }), { ok: true, error: null });
});

test("runOneOff: a duplicate check that fails sends nothing", async () => {
  const store = new MemOneOff();
  store.consent.add("+12015551234");
  store.sentRecently = async () => { throw new Error("recent texts: timeout"); };
  const t = fakeTelnyx();
  await assert.rejects(runOneOff({ to: "+12015551234", text: "Open!", kind: "waitlist_open" }, { store, send: t.send, now: () => NOW }), /timeout/);
  assert.equal(t.calls.length, 0);
});

test("runOneOff: busy once is tried again; Telnyx STOP refusal records the opt-out; unknown isn't ok", async () => {
  const store = new MemOneOff();
  store.consent.add("+12015551234").add("+12015551235").add("+12015551236");
  let n = 0;
  const flaky = async () => (++n === 1 ? refusal("10011", 429, "Too many requests") : ok("second"));
  assert.deepEqual(await runOneOff({ to: "+12015551234", text: "hi", kind: "reply" }, { store, send: flaky, now: () => NOW, retryWaitMs: 1 }), { ok: true, error: null });
  assert.equal(store.rows[0].attempts, 2);

  const t = fakeTelnyx({ "+12015551235": refusal("40300", 400, "Blocked (STOP)"), "+12015551236": parseTelnyxSendResponse(500, null) });
  const stop = await runOneOff({ to: "+12015551235", text: "hi", kind: "reply" }, { store, send: t.send, now: () => NOW });
  assert.deepEqual(stop, { ok: false, error: "Blocked (STOP)" });
  assert.deepEqual(store.optOuts, ["+12015551235"]);
  const unknown = await runOneOff({ to: "+12015551236", text: "hi", kind: "reply" }, { store, send: t.send, now: () => NOW });
  assert.equal(unknown.ok, false);
  assert.match(String(unknown.error), /may have gone out/);
  assert.equal(store.rows[2].status, "unknown");
});

test("runOneOff: the tables missing -> not set up, nothing sent", async () => {
  const store = new MemOneOff();
  store.notSetUp = true;
  store.consent.add("+12015551234");
  const t = fakeTelnyx();
  assert.deepEqual(await runOneOff({ to: "+12015551234", text: "hi", kind: "reply" }, { store, send: t.send, now: () => NOW }), { ok: false, error: "Texts aren't set up yet." });
  assert.equal(t.calls.length, 0);
});

// ─── Log helpers ─────────────────────────────────────────────────────────────

test("currentOptOuts keeps phones whose latest event is an opt-out", () => {
  const events = [
    { phone_e164: "+1", event: "opt_in", keyword: "START", created_at: "2026-11-28T03:00:00Z" },
    { phone_e164: "+2", event: "opt_out", keyword: "STOP", created_at: "2026-11-28T02:00:00Z" },
    { phone_e164: "+1", event: "opt_out", keyword: "STOP", created_at: "2026-11-28T01:00:00Z" },
    { phone_e164: "+2", event: "opt_in", keyword: "START", created_at: "2026-11-28T00:00:00Z" },
  ];
  assert.deepEqual(currentOptOuts(events), [{ phone: "+2", at: "2026-11-28T02:00:00Z", keyword: "STOP" }]);
});

test("delivery updates never go backwards", () => {
  assert.deepEqual(deliveryUpdateFrom("sent"), ["sending", "unknown"]);
  assert.ok(!deliveryUpdateFrom("failed").includes("delivered"));
  assert.ok(deliveryUpdateFrom("delivered").includes("failed"));
});

test("isMissingTable", () => {
  assert.equal(isMissingTable({ code: "42P01", message: "relation \"sms_messages\" does not exist" }), true);
  assert.equal(isMissingTable({ code: "PGRST205", message: "Could not find the table 'public.sms_messages' in the schema cache" }), true);
  assert.equal(isMissingTable({ code: "PGRST202", message: "Could not find the function public.claim_sms_messages(p_limit)" }), true);
  assert.equal(isMissingTable({ code: "23505", message: "duplicate key" }), false);
  assert.equal(isMissingTable(null), false);
});

// ─── The migration ───────────────────────────────────────────────────────────

test("migration: RLS on every table, search_path on every function, triggers that only warn", () => {
  const sql = readFileSync(path.join(process.cwd(), "supabase/migrations/20261128_sms_texts.sql"), "utf8");
  for (const t of ["sms_consents", "sms_opt_events", "sms_messages", "sms_inbound"]) {
    assert.match(sql, new RegExp(`create table if not exists ${t} \\(`), t);
    assert.match(sql, new RegExp(`alter table ${t} enable row level security;`), t);
  }
  const functions = sql.match(/create or replace function[\s\S]*?\$function\$;/g) ?? [];
  assert.equal(functions.length, 7);
  for (const f of functions) assert.match(f, /set search_path to 'public'/, f.slice(0, 80));
  for (const name of ["queue_order_sms", "queue_order_sms_on_consent", "queue_progress_sms"]) {
    const f = functions.find((x) => x.includes(`function public.${name}()`))!;
    assert.match(f, /exception when others then\s+raise warning/, name);
    assert.match(f, /on conflict do nothing/, name);
    assert.match(f, /'refunded'/, name);
    // Cancelled orders: refused by name, or (step texts) only received / in progress pass
    assert.match(f, name === "queue_progress_sms" ? /not in \('received', 'in_progress'\)/ : /'cancelled'/, name);
    assert.match(f, /security definer/, name);
  }
  // The orders trigger: paid, and exactly the received / completed / shipped back statuses
  assert.match(sql, /after update of status, payment_status on public\.orders/);
  assert.match(sql, /\(new\.status in \('received', 'completed', 'shipped_back'\) and new\.status is distinct from old\.status\)/);
  assert.match(sql, /\(new\.payment_status = 'paid' and new\.payment_status is distinct from old\.payment_status\)/);
  // Every kind the code sends is allowed, claimed, and the order ones are one per order
  assert.match(sql, /check \(kind in\s+\('intro', 'confirmed', 'received', 'progress', 'completed', 'shipped', 'waitlist_confirm', 'waitlist_open', 'reply'\)\)/);
  assert.match(sql, /check \(source in\s+\('restoration_checkout', 'prep_checkout', 'show_dropoff', 'manual_order', 'existing_order', 'waitlist'\)\)/);
  assert.match(sql, /on sms_messages \(order_id, step, round\)\s+where order_id is not null and kind = 'progress'/);
  assert.match(sql, /where order_id is not null and kind in \('intro', 'confirmed', 'received', 'completed', 'shipped'\)/);
  assert.match(sql, /and q\.kind in \('intro', 'confirmed', 'received', 'progress', 'completed', 'shipped', 'waitlist_confirm', 'waitlist_open'\)/);
  // The step list in the trigger was the 8 steps then; the newest trigger (20261206: Cracked and Waiting) lists exactly STAGES
  const stepList = /v_stage not in \(([^)]*)\)/.exec(sql)?.[1] ?? "";
  assert.deepEqual([...stepList.matchAll(/'([^']+)'/g)].map((m) => m[1]), STAGES.filter((s) => s !== "Cracked and Waiting"));
  const latest = readFileSync(path.join(process.cwd(), "supabase/migrations/20261206_cracked_and_waiting_step.sql"), "utf8");
  const latestList = /v_stage not in \(([^)]*)\)/.exec(latest)?.[1] ?? "";
  assert.deepEqual([...latestList.matchAll(/'([^']+)'/g)].map((m) => m[1]), [...STAGES]);
  assert.match(latest, /set search_path to 'public'/);
  assert.match(latest, /security definer/);
  assert.match(latest, /exception when others then\s+raise warning/);
  assert.match(latest, /on conflict do nothing/);
  assert.match(latest, /not in \('received', 'in_progress'\)/);
  // The rest of the trigger is unchanged: the same function but for the step list
  const body = (f: string) => /create or replace function public\.queue_progress_sms\(\)[\s\S]*?\$function\$;/.exec(f)?.[0].replace(/v_stage not in \([^)]*\)/, "LIST").replace(/\s+/g, " ");
  assert.equal(body(latest), body(sql));
  assert.match(sql, /for update skip locked/);
  assert.doesNotMatch(sql, /create table (?!if not exists)/);
  assert.doesNotMatch(sql, /create (unique )?index (?!if not exists)/);
});

// ─── The migration's triggers on a real Postgres (PGlite, when installed) ────

type PgLite = { exec(sql: string): Promise<unknown>; query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> };
const pglite = await import("@electric-sql/pglite" as string).catch(() => null) as { PGlite: new () => PgLite } | null;

test("triggers: a step text the first time a card enters each step, in whatever order", { skip: pglite ? false : "PGlite isn't installed" }, async () => {
  const db = new pglite!.PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table orders (id uuid primary key default gen_random_uuid(), order_number text, status text not null default 'awaiting_payment', payment_status text, tracking_number text, ship_from_address jsonb);
    create table order_events (id uuid primary key default gen_random_uuid(), order_id uuid references orders(id) on delete cascade, event_type text not null, description text, is_customer_visible boolean, metadata jsonb, created_at timestamptz default now());
  `);
  const migration = readFileSync(path.join(process.cwd(), "supabase/migrations/20261128_sms_texts.sql"), "utf8");
  await db.exec(migration);
  await db.exec(migration); // rerunnable

  const ids = { a: "00000000-0000-0000-0000-00000000000a", b: "00000000-0000-0000-0000-00000000000b", c: "00000000-0000-0000-0000-00000000000c",
    d: "00000000-0000-0000-0000-00000000000d", e: "00000000-0000-0000-0000-00000000000e" };
  await db.exec(`
    insert into orders (id, order_number, status, payment_status) values
      ('${ids.a}', 'CD-1', 'in_progress', 'paid'),   -- consent, in the shop
      ('${ids.b}', 'CD-2', 'received', 'paid'),      -- no consent
      ('${ids.c}', 'CD-3', 'completed', 'paid'),     -- consent, finished
      ('${ids.d}', 'CD-4', 'in_progress', 'refunded'),
      ('${ids.e}', 'CD-5', 'awaiting_cards', 'paid');
    insert into sms_consents (phone_e164, order_id, source, consent_text, consent_version) values
      ('+12015551231', '${ids.a}', 'restoration_checkout', 'x', 'v'),
      ('+12015551233', '${ids.c}', 'restoration_checkout', 'x', 'v'),
      ('+12015551234', '${ids.d}', 'restoration_checkout', 'x', 'v'),
      ('+12015551235', '${ids.e}', 'restoration_checkout', 'x', 'v');
  `);
  const stageEvent = (order: string, card: string, stage: string, round: number | null = 1) =>
    db.query("insert into order_events (order_id, event_type, description, metadata) values ($1, 'stage_update', $2, $3)",
      [order, `Stage: ${stage} [card:${card}]`, round === null ? null : JSON.stringify({ card_id: card, stage, round, by: "test" })]);
  const progress = async (order: string) => (await db.query<{ step: string; round: number; event_id: string | null; to_phone: string }>(
    "select step, round, event_id, to_phone from sms_messages where order_id = $1 and kind = 'progress' order by created_at, step", [order])).rows;

  // Heat press, then humidor, then heat press again (another card): two texts, in that order
  await stageEvent(ids.a, "c1", "Heat Press");
  await stageEvent(ids.a, "c1", "Humidor");
  await stageEvent(ids.a, "c2", "Heat Press");
  assert.deepEqual((await progress(ids.a)).map((r) => [r.step, r.round]), [["Heat Press", 1], ["Humidor", 1]]);
  // A new round: the step texts again
  await stageEvent(ids.a, "c1", "Heat Press", 2);
  // The old description-only event (round 1); an unknown step; another event type
  await stageEvent(ids.a, "c3", "Clamp Work", null);
  await stageEvent(ids.a, "c3", "Polish");
  await db.query("insert into order_events (order_id, event_type, description) values ($1, 'status_updated', 'Status updated to: In Progress')", [ids.a]);
  // Two cards moved into one step at once: one text
  await db.query(`insert into order_events (order_id, event_type, description, metadata) values
    ($1, 'stage_update', 'Stage: Final Dry [card:c1]', '{"card_id":"c1","stage":"Final Dry","round":2}'),
    ($1, 'stage_update', 'Stage: Final Dry [card:c2]', '{"card_id":"c2","stage":"Final Dry","round":2}')`, [ids.a]);
  const rows = await progress(ids.a);
  assert.deepEqual(rows.map((r) => [r.step, r.round]), [["Heat Press", 1], ["Humidor", 1], ["Heat Press", 2], ["Clamp Work", 1], ["Final Dry", 2]]);
  assert.ok(rows.every((r) => r.to_phone === "+12015551231" && r.event_id), "the consent's phone and the stage event");
  // No skipped step is filled in: nothing for steps nobody entered
  assert.ok(!rows.some((r) => r.step === "Ready for Slab Crack" || r.step === "Humidity Press"));

  // Never: no consent, finished, refunded, cards not in yet
  for (const o of [ids.b, ids.c, ids.d, ids.e]) {
    await stageEvent(o, "x1", "Humidor");
    assert.deepEqual(await progress(o), [], o);
  }

  // A broken outbox never stops a stage from being saved
  await db.exec("alter table sms_messages rename to sms_messages_x");
  await stageEvent(ids.a, "c9", "Book");
  await db.exec("alter table sms_messages_x rename to sms_messages");
  const saved = await db.query<{ n: number }>("select count(*)::int n from order_events where description = 'Stage: Book [card:c9]'");
  assert.equal(saved.rows[0].n, 1);

  // The send job claims them
  const claimed = await db.query<{ kind: string }>("select kind from claim_sms_messages(50)");
  assert.equal(claimed.rows.filter((r) => r.kind === "progress").length, 5);
});

test("triggers: an existing order's record queues only its intro", { skip: pglite ? false : "PGlite isn't installed" }, async () => {
  const db = new pglite!.PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table orders (id uuid primary key default gen_random_uuid(), order_number text, status text not null default 'awaiting_payment', payment_status text, tracking_number text, ship_from_address jsonb);
    create table order_events (id uuid primary key default gen_random_uuid(), order_id uuid references orders(id) on delete cascade, event_type text not null, description text, is_customer_visible boolean, metadata jsonb, created_at timestamptz default now());
  `);
  await db.exec(readFileSync(path.join(process.cwd(), "supabase/migrations/20261128_sms_texts.sql"), "utf8"));
  const a = "00000000-0000-0000-0000-0000000000a1"; // received, paid: no 'received' catch-up
  const b = "00000000-0000-0000-0000-0000000000b1"; // awaiting cards, paid: no 'confirmed' catch-up
  const c = "00000000-0000-0000-0000-0000000000c1"; // cancelled: nothing
  await db.exec(`insert into orders (id, order_number, status, payment_status) values
    ('${a}', 'CD-11', 'received', 'paid'), ('${b}', 'CD-12', 'awaiting_cards', 'paid'), ('${c}', 'CD-13', 'cancelled', 'paid')`);
  const consent = (order: string, phone: string) => db.query(
    "insert into sms_consents (phone_e164, order_id, source, consent_text, consent_version) values ($1, $2, 'existing_order', $3, '2026-11-28')",
    [phone, order, SMS_EXISTING_ORDER_TEXT]);
  await consent(a, "+12015551201");
  await consent(b, "+12015551202");
  await consent(c, "+12015551203");
  await consent(a, "+12015551201"); // a second run's duplicate: still one intro
  const msgs = await db.query<{ order_id: string; kind: string; created_by: string }>("select order_id, kind, created_by from sms_messages order by order_id");
  assert.deepEqual(msgs.rows.map((m) => [m.order_id, m.kind, m.created_by]), [[a, "intro", "existing_order"], [b, "intro", "existing_order"]]);
  // Afterwards the usual texts follow (consent in place): cards arrive for b
  await db.query("update orders set status = 'received' where id = $1", [b]);
  const after = await db.query<{ kind: string }>("select kind from sms_messages where order_id = $1 order by created_at", [b]);
  assert.deepEqual(after.rows.map((r) => r.kind), ["intro", "received"]);
  // Claimed like the others
  const claimed = await db.query<{ kind: string }>("select kind from claim_sms_messages(10) order by kind");
  assert.deepEqual(claimed.rows.map((r) => r.kind), ["intro", "intro", "received"]);
  // A source the check doesn't know is refused
  await assert.rejects(db.query("insert into sms_consents (phone_e164, order_id, source, consent_text, consent_version) values ('+12015551209', $1, 'guess', 'x', 'v')", [a]));
});
