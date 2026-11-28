/** The admin's text pieces: the waitlist text plan, the Setup box and the reply wording (pure). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  optedOutPhones,
  planWaitlistTexts,
  waitlistSmsText,
} from "@/app/api/admin/notify-restoration-waitlist/telnyx-plan";
import {
  REPLY_MAX_CHARS,
  TEST_SMS_TEXT,
  consentSourceLabel,
  heldUntil,
  replyProblem,
  replySmsText,
  segmentLabel,
  setupLines,
  setupReady,
  smsKindLabel,
  smsStatusBadge,
  smsWhen,
} from "@/app/admin/texts/_components/text-helpers";
import { isGsm7 } from "@/lib/sms/templates";

const A = "+12015550101";
const B = "+12015550102";
const C = "+12015550103";

test("opt-outs: the latest event per phone wins", () => {
  const out = optedOutPhones([
    { phone_e164: A, event: "opt_out", created_at: "2026-11-01T10:00:00Z" },
    { phone_e164: A, event: "opt_in", created_at: "2026-11-02T10:00:00Z" },
    { phone_e164: B, event: "opt_in", created_at: "2026-11-01T10:00:00Z" },
    { phone_e164: B, event: "opt_out", created_at: "2026-11-03T10:00:00Z" },
    { phone_e164: C, event: "opt_out", created_at: "2026-11-03T10:00:00Z" },
  ]);
  assert.deepEqual([...out].sort(), [B, C]);
  // Same moment: the later row (query order created_at, id) wins
  const tie = optedOutPhones([
    { phone_e164: A, event: "opt_in", created_at: "2026-11-01T10:00:00Z" },
    { phone_e164: A, event: "opt_out", created_at: "2026-11-01T10:00:00Z" },
  ]);
  assert.deepEqual([...tie], [A]);
  // Out of order rows still keep the newest
  const unordered = optedOutPhones([
    { phone_e164: A, event: "opt_in", created_at: "2026-11-05T10:00:00Z" },
    { phone_e164: A, event: "opt_out", created_at: "2026-11-01T10:00:00Z" },
  ]);
  assert.equal(unordered.size, 0);
  assert.equal(optedOutPhones([]).size, 0);
});

test("waitlist plan: only people who ticked the text box, never a STOP number", () => {
  const people = [
    { id: "r1", name: "Ann", phone: "(201) 555-0101" }, // consent by row
    { id: "r2", name: "Ben", phone: "201-555-0102" }, // consent by phone only
    { id: "r3", name: "Cal", phone: "201.555.0103" }, // no consent
    { id: "r4", name: "Dee", phone: null }, // no phone
    { id: "r5", name: "Eve", phone: "  " }, // blank phone
    { id: "r6", name: "Fay", phone: "+1 201 555 0104" }, // consent, but replied STOP
  ];
  const consents = [
    { phone_e164: A, waitlist_id: "r1" },
    { phone_e164: B, waitlist_id: null },
    { phone_e164: "+12015550104", waitlist_id: "r6" },
  ];
  const plan = planWaitlistTexts(people, consents, new Set(["+12015550104"]), { matchWaitlistId: true });
  assert.deepEqual(plan.texts.map((t) => [t.phone, t.ids, t.person.name]), [
    [A, ["r1"], "Ann"],
    [B, ["r2"], "Ben"],
  ]);
  assert.equal(plan.noOptIn, 1, "Cal's phone");
  assert.equal(plan.optedOut, 1, "Fay's phone");
});

test("waitlist plan: a consent found by row texts the number they agreed with", () => {
  // The row's phone was edited after signing up: the consent's number is texted
  const plan = planWaitlistTexts(
    [{ id: "r1", phone: "201-555-0199" }],
    [{ phone_e164: A, waitlist_id: "r1" }],
    new Set(),
    { matchWaitlistId: true },
  );
  assert.deepEqual(plan.texts.map((t) => t.phone), [A]);
  assert.equal(plan.noOptIn, 0);
});

test("waitlist plan: someone who signed up again is texted at their current number", () => {
  const C = "+12015550103";
  const consents = [
    { phone_e164: A, waitlist_id: "r1", created_at: "2026-11-01T10:00:00Z" },
    { phone_e164: B, waitlist_id: "r1", created_at: "2026-11-20T10:00:00Z" },
  ];
  // The row now has B: B, whichever order the consents came in
  for (const list of [consents, [...consents].reverse()]) {
    const plan = planWaitlistTexts([{ id: "r1", phone: "201-555-0102" }], list, new Set(), { matchWaitlistId: true });
    assert.deepEqual(plan.texts.map((t) => t.phone), [B]);
  }
  // The row is back on the older number they agreed with: that one
  const back = planWaitlistTexts([{ id: "r1", phone: "(201) 555-0101" }], consents, new Set(), { matchWaitlistId: true });
  assert.deepEqual(back.texts.map((t) => t.phone), [A]);
  // The row's number has no consent: the newest consent's number
  const other = planWaitlistTexts([{ id: "r1", phone: "201-555-0103" }], consents, new Set(), { matchWaitlistId: true });
  assert.deepEqual(other.texts.map((t) => t.phone), [B]);
  assert.ok(!other.texts.some((t) => t.phone === C));
  // A STOP on the current number isn't dodged by an older consent
  const stopped = planWaitlistTexts([{ id: "r1", phone: "201-555-0102" }], consents, new Set([B]), { matchWaitlistId: true });
  assert.equal(stopped.texts.length, 0);
  assert.equal(stopped.optedOut, 1);
});

test("waitlist plan: the sold-out list matches by phone only", () => {
  const people = [{ id: "r1", phone: null }, { id: "x2", phone: "2015550102" }];
  const consents = [{ phone_e164: A, waitlist_id: "r1" }, { phone_e164: B, waitlist_id: "other" }];
  const plan = planWaitlistTexts(people, consents, new Set(), { matchWaitlistId: false });
  assert.deepEqual(plan.texts.map((t) => [t.phone, t.ids]), [[B, ["x2"]]]);
});

test("waitlist plan: one text per phone, every row on it marked", () => {
  const people = [
    { id: "r1", name: "Ann", phone: "2015550101" },
    { id: "r2", name: "Ann B", phone: "+12015550101" },
    { id: "r3", name: "Cal", phone: "2015550103" },
    { id: "r4", name: "Cal again", phone: "(201) 555-0103" },
  ];
  const plan = planWaitlistTexts(people, [{ phone_e164: A, waitlist_id: null }], new Set(), { matchWaitlistId: true });
  assert.equal(plan.texts.length, 1);
  assert.deepEqual(plan.texts[0].ids, ["r1", "r2"]);
  assert.equal(plan.texts[0].person.id, "r1");
  assert.equal(plan.noOptIn, 1, "Cal's one phone, counted once");
});

test("waitlist plan: a phone with an opt-in on another row isn't 'no opt-in'", () => {
  const people = [{ id: "r1", phone: "2015550101" }, { id: "r2", phone: "2015550101" }];
  const plan = planWaitlistTexts(people, [{ phone_e164: A, waitlist_id: "r2" }], new Set(), { matchWaitlistId: true });
  assert.equal(plan.noOptIn, 0);
  assert.deepEqual(plan.texts[0].ids, ["r1", "r2"]);
  const stopped = planWaitlistTexts(people, [{ phone_e164: A, waitlist_id: "r2" }], new Set([A]), { matchWaitlistId: true });
  assert.equal(stopped.texts.length, 0);
  assert.equal(stopped.noOptIn, 0);
  assert.equal(stopped.optedOut, 1);
});

test("waitlist plan: invalid or foreign numbers are never texted", () => {
  const people = [{ id: "r1", phone: "+44 20 7946 0958" }, { id: "r2", phone: "555" }];
  const plan = planWaitlistTexts(people, [], new Set(), { matchWaitlistId: true });
  assert.equal(plan.texts.length, 0);
  assert.equal(plan.noOptIn, 2);
});

test("waitlist text: ends with the STOP line, plain characters, no period on a link", () => {
  assert.equal(
    waitlistSmsText("Hi Ann! The Card Doc is now accepting restoration orders. Book your spot: https://thecarddoc1.com/tier-selection"),
    "Hi Ann! The Card Doc is now accepting restoration orders. Book your spot: https://thecarddoc1.com/tier-selection Reply STOP to opt out.",
  );
  assert.equal(waitlistSmsText("We're open"), "We're open. Reply STOP to opt out.");
  assert.equal(waitlistSmsText("We’re open!"), "We're open! Reply STOP to opt out.");
  assert.equal(waitlistSmsText("Open now. Text STOP to quit"), "Open now. Text STOP to quit");
  assert.equal(waitlistSmsText("  Spaced.  "), "Spaced. Reply STOP to opt out.");
  // "stopwatch" isn't STOP
  assert.match(waitlistSmsText("Grab a stopwatch"), /Reply STOP to opt out\.$/);
  assert.ok(isGsm7(waitlistSmsText("We’re back — book now")));
});

test("setup lines: plain words for what's missing, never a secret", () => {
  const none = setupLines({ apiKey: false, fromNumber: null, profileId: false, publicKey: false, preview: false }, false);
  assert.deepEqual(none.map((l) => l.name), [
    "TELNYX_API_KEY", "TELNYX_FROM_NUMBER", "TELNYX_MESSAGING_PROFILE_ID", "TELNYX_PUBLIC_KEY", "Database tables", "Preview mode",
  ]);
  const key = none.find((l) => l.name === "TELNYX_API_KEY")!;
  assert.equal(key.ok, false);
  assert.match(key.text, /^Not set\. .*Add it in Netlify.*then redeploy\.$/);
  assert.match(none.find((l) => l.name === "Database tables")!.text, /20261128_sms_texts\.sql/);
  assert.equal(setupReady(none), false);

  const all = setupLines({ apiKey: true, fromNumber: "+12015550100", profileId: false, publicKey: true, preview: false }, true, "(201) 555-0100");
  assert.equal(setupReady(all), true, "the profile ID is optional");
  assert.equal(all.find((l) => l.name === "TELNYX_FROM_NUMBER")!.text, "Set: texts come from (201) 555-0100.");
  assert.match(all.find((l) => l.name === "TELNYX_MESSAGING_PROFILE_ID")!.text, /^Optional\./);

  const preview = setupLines({ apiKey: true, fromNumber: "+12015550100", profileId: true, publicKey: true, preview: true }, true);
  assert.equal(setupReady(preview), false);
  assert.match(preview.find((l) => l.name === "Preview mode")!.text, /never sends/);

  // Only booleans and the (public) from number go in: nothing secret to leak
  for (const l of [...none, ...all, ...preview]) assert.doesNotMatch(l.text, /KEY[0-9A-Za-z_-]{20,}/);
});

test("reply wording: the shop's name first, plain characters, a length cap", () => {
  assert.equal(replySmsText("Yes, they shipped today."), "The Card Doc: Yes, they shipped today.");
  assert.equal(replySmsText("The Card Doc here, they shipped."), "The Card Doc here, they shipped.");
  assert.equal(replySmsText("“Soon” — Monday"), "The Card Doc: \"Soon\" - Monday");
  assert.equal(replySmsText("   "), "");
  assert.equal(replyProblem(""), "Type a reply first.");
  assert.equal(replyProblem("  \n "), "Type a reply first.");
  assert.equal(replyProblem("Thanks!"), null);
  assert.match(replyProblem("x".repeat(REPLY_MAX_CHARS))!, /under 480/);
  assert.equal(segmentLabel("Thanks!"), "1 text");
  assert.equal(segmentLabel("x".repeat(200)), "2 texts");
});

test("the test text is one plain GSM-7 text with the STOP line", () => {
  assert.equal(TEST_SMS_TEXT, "The Card Doc: Test text from the website. Texts are working. Reply STOP to opt out.");
  assert.ok(isGsm7(TEST_SMS_TEXT));
  assert.ok(TEST_SMS_TEXT.length <= 160);
});

test("labels and times", () => {
  assert.equal(smsKindLabel("received"), "Cards received");
  assert.equal(smsKindLabel("waitlist_open"), "Waitlist: we're open");
  assert.equal(smsKindLabel("something_new"), "something_new");
  // Step texts name their step (STAGE_INFO's customer name)
  assert.equal(smsKindLabel("progress", "Heat Press"), "Step: Heat press");
  assert.equal(smsKindLabel("progress", "Book"), "Step: Drying");
  assert.equal(smsKindLabel("progress", null), "Restoration step");
  assert.equal(smsKindLabel("intro"), "Intro (texts started)");
  assert.equal(smsStatusBadge("delivered").label, "Delivered");
  assert.equal(smsStatusBadge("unknown").label, "Unknown");
  assert.match(smsStatusBadge("unknown").hint, /isn't sent again/);
  assert.equal(smsStatusBadge("odd").label, "odd");
  assert.equal(consentSourceLabel("prep_checkout"), "PSA prep checkout");
  assert.equal(consentSourceLabel("new_place"), "new place");
  assert.equal(smsWhen("2026-11-28T20:04:00Z"), "Nov 28, 3:04 PM ET");
  assert.equal(smsWhen(null), "");
  assert.equal(smsWhen("not a date"), "");
});

test("held texts: only a waiting text with a later send time", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  assert.equal(heldUntil({ status: "queued", send_after: "2026-11-28T14:00:00Z" }, now), "2026-11-28T14:00:00Z");
  assert.equal(heldUntil({ status: "queued", send_after: "2026-11-28T11:00:00Z" }, now), null);
  assert.equal(heldUntil({ status: "sent", send_after: "2026-11-28T14:00:00Z" }, now), null);
  assert.equal(heldUntil({ status: "queued", send_after: null }, now), null);
  assert.equal(heldUntil({ status: "queued", send_after: "soon" }, now), null);
});
