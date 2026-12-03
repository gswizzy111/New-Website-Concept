/** Unpaid Orders / To Be Paid (lib/unpaid-orders.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { daysPastDue, dollarsToCents, dueText, paidMethod, unpaidFields } from "@/lib/unpaid-orders";

const NOON_DEC_3 = new Date("2026-12-03T17:00:00Z"); // Dec 3, New York

test("amounts: dollars, $ and commas; no more than 2 decimals", () => {
  assert.equal(dollarsToCents("125"), 12500);
  assert.equal(dollarsToCents("$1,342.9"), 134290);
  assert.equal(dollarsToCents("0"), 0);
  assert.equal(dollarsToCents("12.345"), null);
  assert.equal(dollarsToCents("abc"), null);
  assert.equal(dollarsToCents("-5"), null);
});

test("due dates in New York days", () => {
  assert.equal(daysPastDue("2026-12-01", NOON_DEC_3), 2);
  assert.equal(daysPastDue("2026-12-03", NOON_DEC_3), 0);
  assert.equal(daysPastDue(null, NOON_DEC_3), null);
  assert.equal(dueText("2026-12-02", NOON_DEC_3), "Overdue 1 day");
  assert.equal(dueText("2026-12-03", NOON_DEC_3), "Due today");
  assert.equal(dueText("2026-12-05", NOON_DEC_3), "Due in 2 days");
  assert.equal(dueText("2026-12-25", NOON_DEC_3), "Due Dec 25");
  assert.equal(dueText("2027-01-20", NOON_DEC_3), "Due Jan 20, 2027");
});

test("a row needs an amount and an order or a customer", () => {
  assert.equal(unpaidFields({ amount: "50" }).ok, false);
  assert.equal(unpaidFields({ customer_name: "Sam", amount: "" }).ok, false);
  const ok = unpaidFields({ customer_name: "  Sam   Lee ", customer_email: "SAM@X.COM", amount: "50", due_date: "2026-12-10", notes: " " });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.fields, {
    order_id: null, customer_name: "Sam Lee", customer_email: "sam@x.com", customer_phone: null, description: null,
    amount_cents: 5000, due_date: "2026-12-10", notes: null,
  });
  assert.ok(unpaidFields({ order_id: "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0", amount: "10" }).ok);
  assert.equal(unpaidFields({ order_id: "nope", amount: "10" }).ok, false);
  assert.equal(unpaidFields({ customer_email: "bad", amount: "10" }).ok, false);
  assert.equal(unpaidFields({ customer_name: "Sam", amount: "10", due_date: "12/10" }).ok, false);
});

test("paid method: a choice, or what Other says", () => {
  assert.equal(paidMethod("Venmo"), "Venmo");
  assert.equal(paidMethod("Other", " Apple Pay "), "Apple Pay");
  assert.equal(paidMethod("Other", ""), "Other");
  assert.equal(paidMethod(""), null);
});
