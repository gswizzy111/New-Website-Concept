import { test } from "node:test";
import assert from "node:assert/strict";
import { waitlistSmsProblem } from "@/lib/sms-public";
import { SMS_WAITLIST_CONSENT_TEXT } from "@/lib/sms/consent-text";

test("waitlist: no text box ticked, the phone stays optional and free-form", () => {
  assert.equal(waitlistSmsProblem("", false), null);
  assert.equal(waitlistSmsProblem(undefined, false), null);
  assert.equal(waitlistSmsProblem(null, false), null);
  assert.equal(waitlistSmsProblem("+44 20 7946 0958", false), null);
  assert.equal(waitlistSmsProblem("call me", false), null);
});

test("waitlist: only a real true counts as ticked", () => {
  assert.equal(waitlistSmsProblem("", "true"), null);
  assert.equal(waitlistSmsProblem("", 1), null);
  assert.equal(waitlistSmsProblem("", "on"), null);
  assert.equal(waitlistSmsProblem("", undefined), null);
});

test("waitlist: box ticked needs a phone", () => {
  assert.match(waitlistSmsProblem("", true) ?? "", /phone number/);
  assert.match(waitlistSmsProblem("   ", true) ?? "", /phone number/);
  assert.match(waitlistSmsProblem(undefined, true) ?? "", /phone number/);
});

test("waitlist: box ticked needs a number we can text", () => {
  assert.match(waitlistSmsProblem("555-1234", true) ?? "", /10-digit US/);
  assert.match(waitlistSmsProblem("+44 20 7946 0958", true) ?? "", /10-digit US/);
  assert.match(waitlistSmsProblem("201-555-1234 ext 5", true) ?? "", /10-digit US/);
  assert.equal(waitlistSmsProblem("(201) 555-1234", true), null);
  assert.equal(waitlistSmsProblem("+1 201 555 1234", true), null);
  assert.equal(waitlistSmsProblem("2015551234", true), null);
});

test("waitlist: the error messages are plain (no em dashes in site copy)", () => {
  for (const phone of ["", "123"]) {
    const msg = waitlistSmsProblem(phone, true) ?? "";
    assert.ok(msg.length > 0);
    assert.ok(!msg.includes("—"), msg);
  }
});

test("waitlist consent wording names both pages the form links", () => {
  // The form links these words to /sms-terms and /privacy; the stored text keeps them plain
  assert.ok(SMS_WAITLIST_CONSENT_TEXT.includes("SMS Terms"));
  assert.ok(SMS_WAITLIST_CONSENT_TEXT.includes("Privacy Policy"));
  assert.ok(SMS_WAITLIST_CONSENT_TEXT.includes("Reply STOP to cancel, HELP for help."));
  assert.ok(SMS_WAITLIST_CONSENT_TEXT.includes("Msg & data rates may apply."));
});
