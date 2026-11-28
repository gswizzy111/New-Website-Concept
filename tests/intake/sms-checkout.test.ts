/**
 * Text updates at checkout (lib/sms-checkout.ts): which orders get a consent
 * record, with which words, and the box's wording shown word for word with
 * its two links.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { consentTextParts, orderSmsConsent, SMS_CONSENT_LINKS } from "@/lib/sms-checkout";
import {
  SMS_MANUAL_CONSENT_TEXT, SMS_ORDER_CONSENT_TEXT, SMS_WAITLIST_CONSENT_TEXT,
} from "@/lib/sms/consent-text";

const ORDER_ID = "8b3c7a9e-1f2d-4c5b-9a8e-7d6c5b4a3f21";
const base = { phone: "(201) 555-1234", email: " Sam@Example.com ", orderId: ORDER_ID, source: "restoration_checkout" as const };

test("only a ticked box (a real true) records a consent", () => {
  for (const smsOptIn of [undefined, null, false, "true", 1, "yes", {}]) {
    assert.equal(orderSmsConsent({ ...base, smsOptIn }), null, `smsOptIn ${JSON.stringify(smsOptIn)}`);
  }
  assert.ok(orderSmsConsent({ ...base, smsOptIn: true }));
});

test("a ticked box: the phone as typed, the email trimmed, the order and the customer's words", () => {
  assert.deepEqual(orderSmsConsent({ ...base, smsOptIn: true }), {
    phone: "(201) 555-1234",
    email: "Sam@Example.com",
    source: "restoration_checkout",
    consentText: SMS_ORDER_CONSENT_TEXT,
    orderId: ORDER_ID,
  });
  const prep = orderSmsConsent({ ...base, smsOptIn: true, source: "prep_checkout", phone: " +1 201-555-1234 " });
  assert.equal(prep?.source, "prep_checkout");
  assert.equal(prep?.phone, "+1 201-555-1234");
  assert.equal(prep?.consentText, SMS_ORDER_CONSENT_TEXT);
});

test("no order id, no phone, or a number we can't text: nothing recorded", () => {
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, orderId: "" }), null);
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, orderId: null }), null);
  for (const phone of [undefined, null, "", "   ", "555-1234", "+44 20 7946 0958", "(201) 555-1234 ext 5", "911-555-1234"]) {
    assert.equal(orderSmsConsent({ ...base, smsOptIn: true, phone }), null, `phone ${JSON.stringify(phone)}`);
  }
});

test("no email is fine (manual drop-offs often have none)", () => {
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, email: "" })?.email, null);
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, email: undefined })?.email, null);
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, email: null })?.email, null);
});

test("an order the admin enters stores the admin's words", () => {
  const manual = orderSmsConsent({ ...base, smsOptIn: true, source: "manual_order" });
  assert.equal(manual?.source, "manual_order");
  assert.equal(manual?.consentText, SMS_MANUAL_CONSENT_TEXT);
  // Told explicitly, any source
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, source: "show_dropoff", byAdmin: true })?.consentText, SMS_MANUAL_CONSENT_TEXT);
  assert.equal(orderSmsConsent({ ...base, smsOptIn: true, source: "show_dropoff" })?.consentText, SMS_ORDER_CONSENT_TEXT);
});

test("the box shows the consent word for word, first sentence leading, with both links", () => {
  for (const text of [SMS_ORDER_CONSENT_TEXT, SMS_WAITLIST_CONSENT_TEXT, SMS_MANUAL_CONSENT_TEXT]) {
    const parts = consentTextParts(text);
    assert.equal(parts.map((p) => p.text).join(""), text, "joined parts are the exact text");
    assert.equal(parts.filter((p) => p.lead).length, 1);
    assert.ok(parts[0].lead);
  }
  const parts = consentTextParts(SMS_ORDER_CONSENT_TEXT);
  assert.equal(parts[0].text, "Text me updates from The Card Doc about this order (order confirmed, cards received, each restoration step, finished and shipped).");
  const links = parts.filter((p) => p.href).map((p) => [p.text, p.href]);
  assert.deepEqual(links, [["SMS Terms", "/sms-terms"], ["Privacy Policy", "/privacy"]]);
  assert.deepEqual(SMS_CONSENT_LINKS.map((l) => l.href), ["/sms-terms", "/privacy"]);
  // The admin's words name neither page: no links
  assert.equal(consentTextParts(SMS_MANUAL_CONSENT_TEXT).filter((p) => p.href).length, 0);
});

test("consentTextParts: a text with no sentence break or links stays one part", () => {
  assert.deepEqual(consentTextParts("Text me"), [{ text: "Text me", lead: true }]);
  assert.deepEqual(consentTextParts(""), []);
  assert.deepEqual(consentTextParts("One. See SMS Terms"), [
    { text: "One.", lead: true },
    { text: " See " },
    { text: "SMS Terms", href: "/sms-terms" },
  ]);
});
