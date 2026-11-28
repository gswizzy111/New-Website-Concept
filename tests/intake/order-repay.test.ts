/**
 * Payment links for orders (lib/order-repay.ts, lib/payment-link-email.ts):
 * which orders can take one, the amounts, the status a paid link gives back,
 * the Stripe metadata and how the webhook decides a paid link. Pure: no
 * network, no database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REPAY_MIN_CENTS, UNSAVED_CHECKOUT_GRACE_MINUTES, amountInText, copiedCheckoutKeys, decideRepay, dollarsToCents, effectiveLinkStatus,
  keptCardRefunds, orderLabel, unsavedCheckoutOpenUntil,
  parseRepayMetadata, repaidCentsFromEvents, repayAmountProblem, repayAmounts, repayKind, repayMetadata,
  restoreStatusFor, statusFromEventText, statusHistory, type RepayMeta,
} from "@/lib/order-repay";
import { paymentLinkEmail } from "@/lib/payment-link-email";
import { linkIdFor } from "@/lib/payment-links";

const ORDER = "00000000-0000-4000-8000-000000000001";
const LINK = "00000000-0000-4000-8000-0000000000a1";

test("which orders can take a link: refunded + cancelled, or never paid and awaiting payment or cancelled", () => {
  assert.equal(repayKind({ status: "cancelled", payment_status: "refunded" }), "refunded");
  assert.equal(repayKind({ status: "awaiting_payment", payment_status: "pending" }), "unpaid");
  assert.equal(repayKind({ status: "cancelled", payment_status: "pending" }), "unpaid");
  assert.equal(repayKind({ status: "cancelled", payment_status: "failed" }), "unpaid");
  assert.equal(repayKind({ status: "awaiting_payment", payment_status: null }), "unpaid");
  // Paid orders, partly refunded orders, and refunded ones someone moved on by hand: no
  assert.equal(repayKind({ status: "awaiting_cards", payment_status: "paid" }), null);
  assert.equal(repayKind({ status: "cancelled", payment_status: "paid" }), null);
  assert.equal(repayKind({ status: "delivered", payment_status: "refunded" }), null);
  assert.equal(repayKind({ status: "received", payment_status: "pending" }), null);
});

test("amounts: a refunded order's link charges what was refunded net of what's still paid, never more", () => {
  // CD-2434: $1,342.92 paid (an order and its added cards), all refunded
  assert.deepEqual(repayAmounts({ kind: "refunded", totalCents: 134292, refundedCents: 134292, repaidCents: 0 }), { defaultCents: 134292, maxCents: 134292 });
  // Paid again by a link, then refunded in full again: the order still costs $1,342.92, not twice that
  assert.deepEqual(repayAmounts({ kind: "refunded", totalCents: 268584, refundedCents: 268584, repaidCents: 134292 }), { defaultCents: 134292, maxCents: 134292 });
  // Marked refunded with $20 of it still on Stripe (records out of step): only the rest
  assert.deepEqual(repayAmounts({ kind: "refunded", totalCents: 10000, refundedCents: 8000, repaidCents: 0 }), { defaultCents: 8000, maxCents: 8000 });
  // Refunded more than recorded on the order (a Stripe Dashboard refund in the ledger): capped at the order
  assert.deepEqual(repayAmounts({ kind: "refunded", totalCents: 10000, refundedCents: 12000, repaidCents: 0 }), { defaultCents: 10000, maxCents: 10000 });
  // Never paid: its total, which already has the gift card taken off and the tip in it
  assert.deepEqual(repayAmounts({ kind: "unpaid", totalCents: 5598, refundedCents: 0, repaidCents: 0 }), { defaultCents: 5598, maxCents: 5598 });
  assert.deepEqual(repayAmounts({ kind: "unpaid", totalCents: null, refundedCents: null, repaidCents: 0 }), { defaultCents: 0, maxCents: 0 });
});

test("amount checks: more than $0.50, whole cents, up to the most", () => {
  assert.equal(REPAY_MIN_CENTS, 51);
  assert.match(repayAmountProblem(50, 10000)!, /more than \$0\.50/);
  assert.equal(repayAmountProblem(51, 10000), null);
  assert.equal(repayAmountProblem(10000, 10000), null);
  assert.match(repayAmountProblem(10001, 10000)!, /most this link can charge is \$100\.00/);
  assert.match(repayAmountProblem(12.5, 10000)!, /dollars and cents/);
  assert.match(repayAmountProblem("100", 10000)!, /dollars and cents/);
  assert.equal(dollarsToCents("1342.92"), 134292);
  assert.equal(dollarsToCents("$1,342.9"), 134290);
  assert.equal(dollarsToCents(" 50 "), 5000);
  assert.equal(dollarsToCents("0.5"), 50);
  for (const bad of ["", "abc", "1.234", "-5", "1e3", "12.3.4"]) assert.equal(dollarsToCents(bad), null, bad);
});

test("status lines read as statuses, as the dashboard reads them", () => {
  assert.equal(statusFromEventText("status_updated", "Status updated to: In Progress"), "in_progress");
  assert.equal(statusFromEventText("status_updated", "Status updated to: Cards Received"), "received");
  assert.equal(statusFromEventText("status_updated", "Status updated to: Shipped Back — Tracking: 1Z999"), "shipped_back");
  assert.equal(statusFromEventText("status_updated", "Marked Shipped Back — return label detected. Tracking: 9400"), "shipped_back");
  assert.equal(statusFromEventText("status_updated", "Marked Delivered — USPS confirmed delivery of return package."), "delivered");
  assert.equal(statusFromEventText("status_updated", "Status updated to: Cancelled"), "cancelled");
  assert.equal(statusFromEventText("payment_received", "Payment confirmed via Stripe"), "awaiting_cards");
  assert.equal(statusFromEventText("stage_update", "Stage: Humidor"), null);
  assert.equal(statusFromEventText("status_updated", "Something else"), null);
});

test("restore status: the last one before the latest cancellation (CD-2434: In Progress)", () => {
  // As backlog_events holds it since Oct 23
  const backlog = [
    { status: "awaiting_payment", at: "2026-11-11T03:01:24Z" },
    { status: "awaiting_cards", at: "2026-11-11T03:04:25Z" },
    { status: "in_progress", at: "2026-11-19T20:36:50Z" },
    { status: "cancelled", at: "2026-11-28T17:21:54Z" },
  ];
  assert.equal(restoreStatusFor("refunded", statusHistory(backlog, [])), "in_progress");
  // An older order: only a baseline row, the history has the payment and the refund
  const older = statusHistory([{ status: "cancelled", at: "2026-10-23T17:23:47Z" }], [
    { event_type: "payment_received", description: "Payment confirmed — prepaid shipping label generated", created_at: "2026-10-01T04:16:13Z" },
    { event_type: "refund_issued", description: "Refund of $218.90 issued.", created_at: "2026-10-05T18:20:21Z", full_refund: true },
  ]);
  assert.equal(restoreStatusFor("refunded", older), "awaiting_cards");
  // Cards had arrived before the refund
  const received = statusHistory([], [
    { event_type: "payment_received", description: "Payment confirmed via Stripe", created_at: "2026-10-01T00:00:00Z" },
    { event_type: "status_updated", description: "Status updated to: Cards Received", created_at: "2026-10-03T00:00:00Z" },
    { event_type: "refund_issued", description: "Refund of $50.00 issued.", created_at: "2026-10-04T00:00:00Z", full_refund: false },
    { event_type: "refund_issued", description: "Refund of $50.00 issued.", created_at: "2026-10-05T00:00:00Z", full_refund: true },
  ]);
  assert.equal(restoreStatusFor("refunded", received), "received");
  // Restored by a link, moved on, then cancelled and refunded again: the latest stretch counts
  assert.equal(restoreStatusFor("refunded", statusHistory([
    { status: "awaiting_cards", at: "2026-11-01T00:00:00Z" },
    { status: "cancelled", at: "2026-11-02T00:00:00Z" },
    { status: "awaiting_cards", at: "2026-11-03T00:00:00Z" },
    { status: "completed", at: "2026-11-10T00:00:00Z" },
    { status: "cancelled", at: "2026-11-12T00:00:00Z" },
  ], [])), "completed");
  // Nothing to go on, or nothing but cancelled and awaiting payment: Awaiting Cards
  assert.equal(restoreStatusFor("refunded", []), "awaiting_cards");
  assert.equal(restoreStatusFor("refunded", [{ status: "awaiting_payment", at: "2026-11-01T00:00:00Z" }, { status: "cancelled", at: "2026-11-02T00:00:00Z" }]), "awaiting_cards");
  // An unpaid order always becomes Awaiting Cards, as a paid checkout makes it
  assert.equal(restoreStatusFor("unpaid", statusHistory(backlog, [])), "awaiting_cards");
});

test("an unpaid order's link copies its own checkout's keys, never a gift card already taken", () => {
  const original = {
    order_id: ORDER, order_number: "CD-3001", shipping_rate_object_id: "rate_1", is_international: "", gift_card_id: "gc_1",
    gift_card_discount_cents: "1500", insurance_declared_value_cents: "20000", insurance_type: "round_trip",
    add_signature_confirmation: "true", slab_crack_count: "2", instagram_feature: "", unknown_key: "x", type: "should-not-copy",
  };
  assert.deepEqual(copiedCheckoutKeys(original, { giftCardTaken: false, isPrep: false }), {
    shipping_rate_object_id: "rate_1", gift_card_id: "gc_1", gift_card_discount_cents: "1500", insurance_declared_value_cents: "20000",
    insurance_type: "round_trip", add_signature_confirmation: "true", slab_crack_count: "2",
  });
  const taken = copiedCheckoutKeys(original, { giftCardTaken: true, isPrep: false });
  assert.equal(taken.gift_card_id, undefined);
  assert.equal(taken.gift_card_discount_cents, undefined);
  assert.equal(taken.shipping_rate_object_id, "rate_1");
  // A checkout that never reached Stripe: only a prep order's service type is known
  assert.deepEqual(copiedCheckoutKeys(null, { giftCardTaken: false, isPrep: true }), { service_type: "prep" });
  assert.deepEqual(copiedCheckoutKeys(null, { giftCardTaken: false, isPrep: false }), {});
  assert.deepEqual(copiedCheckoutKeys({ service_type: "prep", slab_crack_count: "x".repeat(501) }, { giftCardTaken: false, isPrep: true }), { service_type: "prep" });
});

const META: RepayMeta = { orderId: ORDER, orderNumber: "CD-3001", linkId: LINK, amountCents: 10000, kind: "refunded", restoreStatus: "in_progress" };

test("metadata: made and read back; anything missing or out of range reads as nothing", () => {
  const md = repayMetadata(META, { shipping_rate_object_id: "rate_1" });
  assert.equal(md.type, "order_repay");
  assert.equal(md.order_id, ORDER);
  assert.equal(md.repay_amount_cents, "10000");
  assert.equal(md.shipping_rate_object_id, "rate_1");
  assert.ok(Object.keys(md).length <= 50 && Object.values(md).every((v) => v.length <= 500), "within Stripe's metadata limits");
  assert.deepEqual(parseRepayMetadata(md), META);
  // The link's own keys win over copied ones
  assert.equal(repayMetadata(META, { type: "x", order_id: "y" } as Record<string, string>).type, "order_repay");
  const bad = (patch: Record<string, string>) => parseRepayMetadata({ ...md, ...patch });
  assert.equal(parseRepayMetadata(null), null);
  assert.equal(bad({ type: "add_cards" }), null);
  assert.equal(bad({ order_id: "not-a-uuid" }), null);
  assert.equal(bad({ repay_link_id: "" }), null);
  assert.equal(bad({ repay_amount_cents: "50" }), null);
  assert.equal(bad({ repay_amount_cents: "100.5" }), null);
  assert.equal(bad({ repay_amount_cents: "-100" }), null);
  assert.equal(bad({ repay_kind: "other" }), null);
  assert.equal(bad({ repay_restore_status: "cancelled" }), null);
  assert.equal(bad({ repay_restore_status: "awaiting_payment" }), null);
  // An unpaid order's link only ever gives Awaiting Cards
  assert.equal(bad({ repay_kind: "unpaid" }), null);
  assert.deepEqual(bad({ repay_kind: "unpaid", repay_restore_status: "awaiting_cards" }), { ...META, kind: "unpaid", restoreStatus: "awaiting_cards" });
});

test("the webhook's decision: only a session matching its saved link changes an order", () => {
  const session = { id: "cs_link_1", amount_total: 10000, currency: "usd", mode: "payment", payment_status: "paid" };
  const link = { id: LINK, order_id: ORDER, stripe_session_id: "cs_link_1", amount_cents: 10000, status: "created" };
  const refundedOrder = { status: "cancelled", payment_status: "refunded" };
  const base = { meta: META, session, link, order: refundedOrder, recordedInHistory: false };
  assert.deepEqual(decideRepay(base), { action: "restore" });
  // A link replaced by a newer one but paid anyway still records the money
  assert.deepEqual(decideRepay({ ...base, link: { ...link, status: "void" } }), { action: "restore" });

  const reject = (input: Parameters<typeof decideRepay>[0]) => decideRepay(input).action;
  assert.equal(reject({ ...base, link: null }), "reject");
  assert.equal(reject({ ...base, link: { ...link, stripe_session_id: "cs_other" } }), "reject");
  assert.equal(reject({ ...base, link: { ...link, order_id: "00000000-0000-4000-8000-000000000009" } }), "reject");
  assert.equal(reject({ ...base, link: { ...link, amount_cents: 9000 } }), "reject");
  assert.equal(reject({ ...base, link: { ...link, id: "00000000-0000-4000-8000-0000000000a2" } }), "reject");
  assert.equal(reject({ ...base, session: { ...session, amount_total: 9999 } }), "reject");
  assert.equal(reject({ ...base, session: { ...session, currency: "eur" } }), "reject");
  assert.equal(reject({ ...base, session: { ...session, mode: "subscription" } }), "reject");
  assert.equal(reject({ ...base, session: { ...session, payment_status: "unpaid" } }), "reject");
  assert.equal(reject({ ...base, order: null }), "reject");

  assert.deepEqual(decideRepay({ ...base, link: { ...link, status: "paid" } }), { action: "already_recorded" });
  assert.deepEqual(decideRepay({ ...base, recordedInHistory: true }), { action: "already_recorded" });

  // Paid again some other way first (another link, or by hand): the money is recorded, the admin told
  const extra = decideRepay({ ...base, order: { status: "in_progress", payment_status: "paid" } });
  assert.equal(extra.action, "extra_payment");
  assert.match((extra as { why: string }).why, /no longer cancelled and refunded \(in_progress, payment paid\)/);

  // An unpaid order's link
  const unpaidMeta: RepayMeta = { ...META, kind: "unpaid", restoreStatus: "awaiting_cards" };
  const unpaid = { ...base, meta: unpaidMeta };
  assert.deepEqual(decideRepay({ ...unpaid, order: { status: "awaiting_payment", payment_status: "pending" } }), { action: "first_payment", keepStatus: false });
  assert.deepEqual(decideRepay({ ...unpaid, order: { status: "cancelled", payment_status: null } }), { action: "first_payment", keepStatus: false });
  assert.deepEqual(decideRepay({ ...unpaid, order: { status: "received", payment_status: "pending" } }), { action: "first_payment", keepStatus: true });
  assert.equal(decideRepay({ ...unpaid, order: { status: "awaiting_cards", payment_status: "paid" } }).action, "extra_payment");
  assert.equal(decideRepay({ ...unpaid, order: { status: "cancelled", payment_status: "refunded" } }).action, "extra_payment");
});

test("reading paid links back: amounts as the dashboard reads them", () => {
  assert.equal(amountInText("Payment received — $1342.92 through a new payment link"), 134292);
  assert.equal(amountInText("Paid $1,342.92 then $5.00"), 134292);
  assert.equal(amountInText("no amount"), 0);
  assert.equal(repaidCentsFromEvents([
    { event_type: "payment_link_paid", description: "Payment received — $100.00 through a new payment link" },
    { event_type: "payment_link_paid", description: "Payment received — $25.50 through a new payment link" },
    { event_type: "cards_added", description: "Customer added 1 card — additional payment of $50.00 received" },
    { event_type: "payment_link", description: "Payment link for $999.00 sent by gavin" },
  ]), 12550);
  assert.equal(repaidCentsFromEvents(null), 0);
});

test("link status: an open link past its 24 hours shows as expired", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  assert.equal(effectiveLinkStatus({ status: "created", expires_at: "2026-11-28T11:59:59Z" }, now), "expired");
  assert.equal(effectiveLinkStatus({ status: "created", expires_at: "2026-11-28T12:00:01Z" }, now), "created");
  assert.equal(effectiveLinkStatus({ status: "created", expires_at: null }, now), "created");
  assert.equal(effectiveLinkStatus({ status: "paid", expires_at: "2026-11-01T00:00:00Z" }, now), "paid");
  assert.equal(effectiveLinkStatus({ status: "void", expires_at: null }, now), "void");
});

test("order labels and the link's id", () => {
  assert.equal(orderLabel("CD-2434"), "CD-2434");
  assert.equal(orderLabel(1234), "R1234");
  assert.equal(orderLabel(null), "");
  const a = linkIdFor(ORDER, "req-12345678", 10000, "in_progress");
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(linkIdFor(ORDER, "req-12345678", 10000, "in_progress"), a, "the same request makes the same link");
  assert.notEqual(linkIdFor(ORDER, "req-87654321", 10000, "in_progress"), a);
  assert.notEqual(linkIdFor("00000000-0000-4000-8000-000000000002", "req-12345678", 10000, "in_progress"), a);
  // The same click retried with another amount or status is another link (and Stripe idempotency key)
  assert.notEqual(linkIdFor(ORDER, "req-12345678", 9000, "in_progress"), a);
  assert.notEqual(linkIdFor(ORDER, "req-12345678", 10000, "received"), a);
});

test("the customer email: the plain wording, the link, 24 hours, and nothing unescaped", () => {
  const m = paymentLinkEmail({ orderNumber: "CD-2434", customerName: "Pat Collector", amountCents: 134292, paymentUrl: "https://checkout.stripe.com/c/pay/cs_live_1#x" });
  assert.equal(m.subject, "A new payment link for your order CD-2434");
  assert.match(m.text, /^Hi Pat,\n\nHere's a new payment link for your order CD-2434:\nhttps:\/\/checkout\.stripe\.com\/c\/pay\/cs_live_1#x\n\nIt works for 24 hours\./);
  assert.ok(m.html.includes("Here&#39;s a new payment link for your order CD-2434:"));
  assert.ok(m.html.includes("It works for 24 hours."));
  assert.ok(m.html.includes("Pay $1,342.92"));
  assert.ok(m.html.includes('href="https://checkout.stripe.com/c/pay/cs_live_1#x"'));
  // Only a first name is used; links and markup in the name never reach the email
  const odd = paymentLinkEmail({ orderNumber: "CD-1", customerName: "<b>http://evil.example</b>", amountCents: 100, paymentUrl: "https://x.example/\"><script>" });
  assert.ok(odd.text.startsWith("Hi there,"));
  assert.ok(!odd.html.includes("<script>") && !odd.html.includes("evil.example"));
});

test("cards refunded on their own: their refunds stay out of the link's amount; every card refunded blocks it", () => {
  const cards = [
    { id: "a", status: "refunded", refunded_cents: 3000 },
    { id: "b", status: "active", refunded_cents: 0 },
    { id: "c", status: "refunded", refunded_cents: 0 },
  ];
  // The ledger holds more for card c than the card says (a Stripe Dashboard refund): the larger counts
  const ledger = [{ card_id: "a", amount_cents: 3000 }, { card_id: "c", amount_cents: 1500 }, { card_id: null, amount_cents: 5500 }];
  assert.deepEqual(keptCardRefunds(cards, ledger), { allRefunded: false, refundedCards: 2, keptCents: 4500 });
  assert.deepEqual(keptCardRefunds(cards.map((c) => ({ ...c, status: "refunded" })), ledger), { allRefunded: true, refundedCards: 3, keptCents: 4500 });
  // No cards (older orders): never "all refunded"
  assert.deepEqual(keptCardRefunds([], []), { allRefunded: false, refundedCards: 0, keptCents: 0 });
  // $100.00 order: $45.00 refunded card by card, the other $55.00 by mistake: the link charges $55.00
  assert.deepEqual(repayAmounts({ kind: "refunded", totalCents: 10000, refundedCents: 10000, repaidCents: 0, keptRefundsCents: 4500 }), { defaultCents: 5500, maxCents: 5500 });
  // Never below zero
  assert.deepEqual(repayAmounts({ kind: "refunded", totalCents: 10000, refundedCents: 10000, repaidCents: 0, keptRefundsCents: 12000 }), { defaultCents: 0, maxCents: 0 });
});

test("an unsaved checkout may be open until its hour plus a margin", () => {
  assert.equal(UNSAVED_CHECKOUT_GRACE_MINUTES, 5);
  assert.equal(unsavedCheckoutOpenUntil("2026-11-28T17:00:00Z", 60), Date.parse("2026-11-28T18:05:00Z"));
});
