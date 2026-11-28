/**
 * Text-message wording as the site shows it (consentTextParts in
 * lib/sms-checkout.ts, rendered by SmsConsentWords in
 * components/checkout/sms-opt-in.tsx): the checkout's order-texts notice, the
 * waitlist's opt-in box and the admin's manual-order box, word for word, with
 * "SMS Terms" and "Privacy Policy" as links. Which orders get a consent record
 * is the routes' business (part A), tested with them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { consentTextParts, SMS_CONSENT_LINKS } from "@/lib/sms-checkout";
import {
  SMS_MANUAL_CONSENT_TEXT, SMS_ORDER_CONSENT_TEXT, SMS_ORDER_NOTICE_TEXT, SMS_WAITLIST_CONSENT_TEXT,
} from "@/lib/sms/consent-text";

const SHOWN = { SMS_ORDER_NOTICE_TEXT, SMS_WAITLIST_CONSENT_TEXT, SMS_MANUAL_CONSENT_TEXT, SMS_ORDER_CONSENT_TEXT };

test("every wording is shown word for word, its first sentence leading", () => {
  for (const [name, text] of Object.entries(SHOWN)) {
    const parts = consentTextParts(text);
    assert.equal(parts.map((p) => p.text).join(""), text, `${name}: joined parts are the exact text`);
    assert.equal(parts.filter((p) => p.lead).length, 1, name);
    assert.ok(parts[0].lead, name);
    assert.ok(parts[0].text.endsWith("."), `${name}: the lead is a whole sentence`);
  }
});

test("the checkout notice: what's texted, then the two links in order", () => {
  const parts = consentTextParts(SMS_ORDER_NOTICE_TEXT);
  assert.equal(
    parts[0].text,
    "The Card Doc will text you updates about this order (order confirmed, cards received, each restoration step, finished and shipped).",
  );
  assert.deepEqual(parts.filter((p) => p.href).map((p) => [p.text, p.href]), [["SMS Terms", "/sms-terms"], ["Privacy Policy", "/privacy"]]);
  assert.ok(SMS_ORDER_NOTICE_TEXT.includes("Reply STOP to opt out"), "says how to stop");
  assert.equal(parts[parts.length - 1].text, ".");
});

test("the waitlist box links both pages; the admin's words name neither", () => {
  assert.deepEqual(
    consentTextParts(SMS_WAITLIST_CONSENT_TEXT).filter((p) => p.href).map((p) => p.href),
    ["/sms-terms", "/privacy"],
  );
  assert.equal(consentTextParts(SMS_MANUAL_CONSENT_TEXT).filter((p) => p.href).length, 0);
  assert.deepEqual(SMS_CONSENT_LINKS.map((l) => [l.words, l.href]), [["SMS Terms", "/sms-terms"], ["Privacy Policy", "/privacy"]]);
});

test("consentTextParts: no sentence break, no links, links in either order", () => {
  assert.deepEqual(consentTextParts("Text me"), [{ text: "Text me", lead: true }]);
  assert.deepEqual(consentTextParts(""), []);
  assert.deepEqual(consentTextParts("One. See Privacy Policy and SMS Terms"), [
    { text: "One.", lead: true },
    { text: " See " },
    { text: "Privacy Policy", href: "/privacy" },
    { text: " and " },
    { text: "SMS Terms", href: "/sms-terms" },
  ]);
});
