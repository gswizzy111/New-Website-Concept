/**
 * The "Refund or cancel" panel's amounts (lib/refund-options.ts): full, minus
 * shipping & handling (with added-card packages, payment links, earlier
 * refunds, several packages back), partial caps, card prices, the shipping
 * part each refund records, the customer's words; and how the Tax and Sales
 * Statement reports book a refund that recorded its shipping part
 * (lib/sales-report.ts), against the in-memory Supabase stand-in. Pure
 * otherwise: no Stripe.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  REFUND_REASONS, cardRefundAmounts, defaultOutcome, handlingCents, handlingRefundedEstimate, historyLine, insuranceFromColumns,
  joinNames, keepableLines, orderCharges, outcomeSentence, quoteRefund, reasonSentence, refundEmailWords, signedLines, splitShippingPart,
  type OrderCharges, type RefundFacts,
} from "@/lib/refund-options";
import { addedPackagesCents } from "@/lib/refund-facts";
import { shippingPartOf } from "@/lib/refund-ledger";

// The worked example: 2 Gold cards at $100.00 ($200.00), tax $13.25, a prepaid label to us and
// back $24.00, signature confirmation $5.00, round-trip insurance on $500 ($16.50), a $10.00 tip:
// $268.75 paid
const SIGNED = {
  order_lines: [
    { name: "Prepaid shipping label, to us and back", cents: 2400 },
    { name: "Signature confirmation", cents: 500 },
    { name: "Shipping insurance (to us and back), coverage $500.00", cents: 1650 },
    { name: "Sales tax", cents: 1325 },
    { name: "Tip", cents: 1000 },
  ],
};
const ORDER = { shipping_cents: 2400, inbound_method: "buy_label", add_signature_confirmation: true, insurance_declared_value_cents: 50000, insurance_type: "round_trip" };
const charges = orderCharges(ORDER, signedLines(SIGNED));
const facts = (patch: Partial<RefundFacts> = {}, c: OrderCharges = charges): RefundFacts => ({ paidCents: 26875, refundedCents: 0, charges: c, handlingRefundedCents: 0, ...patch });

test("charges: from what the customer signed, else the order's columns", () => {
  assert.deepEqual(charges, { shippingCents: 2400, packagesCents: 0, signatureCents: 500, insuranceCents: 1650, tipCents: 1000, fromSignedOrder: true });
  assert.equal(handlingCents(charges), 4550);
  // Before Terms v1.0: the columns (insurance as checkout prices it; no tip on record)
  assert.deepEqual(orderCharges(ORDER, null), { shippingCents: 2400, packagesCents: 0, signatureCents: 500, insuranceCents: 1650, tipCents: 0, fromSignedOrder: false });
  assert.equal(insuranceFromColumns({ insurance_declared_value_cents: 10000, insurance_type: "return" }), 275, "1.5% of $100 is under $2.50: $2.50 + 10%");
  assert.equal(insuranceFromColumns({ insurance_declared_value_cents: 50000, insurance_type: "none" }), 0);
  // A signed order with insurance declined and no signature: none of either, whatever the columns say
  const declined = orderCharges({ ...ORDER, add_signature_confirmation: true }, signedLines({ order_lines: [{ name: "Shipping insurance: declined" }, { name: "Prepaid shipping label, to us and back", cents: 2400 }] }));
  assert.deepEqual([declined.signatureCents, declined.insuranceCents, declined.tipCents], [0, 0, 0]);
  assert.deepEqual(keepableLines(charges, "Label").map((l) => [l.key, l.cents]), [["shipping", 2400], ["signature", 500], ["insurance", 1650], ["tip", 1000]]);
});

test("full refund: everything left, its shipping part the shipping and handling not given back yet", () => {
  const q = quoteRefund(facts(), { kind: "full" });
  assert.deepEqual([q.amountCents, q.shippingPartCents, q.afterCents, q.fullAfter, q.problem], [26875, 4550, 0, true, null]);
  // After an earlier $50.00 refund that recorded none of the shipping
  const after50 = quoteRefund(facts({ refundedCents: 5000 }), { kind: "full" });
  assert.deepEqual([after50.amountCents, after50.shippingPartCents], [21875, 4550]);
  // Nothing left
  assert.equal(quoteRefund(facts({ refundedCents: 26875 }), { kind: "full" }).problem, "Nothing is left to refund on this order.");
  assert.equal(defaultOutcome("full"), "cancel");
});

test("minus shipping & handling: keeps the label, the signature fee and (by default) the insurance; refunds the tip", () => {
  const q = quoteRefund(facts(), { kind: "minus_shipping" });
  assert.deepEqual([q.amountCents, q.keptCents, q.shippingPartCents, q.afterCents, q.fullAfter], [22325, 4550, 0, 4550, false]);
  assert.deepEqual(q.kept.map((l) => [l.key, l.cents]), [["shipping", 2400], ["signature", 500], ["insurance", 1650]]);
  // Keep the tip too
  assert.equal(quoteRefund(facts(), { kind: "minus_shipping", keepTip: true }).amountCents, 21325);
  // Give the insurance back: it is shipping and handling, so it is the refund's shipping part
  const ins = quoteRefund(facts(), { kind: "minus_shipping", keepInsurance: false });
  assert.deepEqual([ins.amountCents, ins.keptCents, ins.shippingPartCents], [23975, 2900, 1650]);
  assert.equal(defaultOutcome("minus_shipping"), "keep");
});

test("minus shipping & handling: net of earlier refunds, never into what's kept, never twice", () => {
  // An earlier $50.00 partial refund comes out of what isn't shipping
  assert.equal(quoteRefund(facts({ refundedCents: 5000 }), { kind: "minus_shipping" }).amountCents, 17325);
  // Done once already: only the shipping and handling is left, so nothing more to refund that way
  const again = quoteRefund(facts({ refundedCents: 22325 }), { kind: "minus_shipping" });
  assert.deepEqual([again.amountCents, again.problem], [0, "Nothing to refund: what's left ($45.50) is no more than the shipping and handling kept ($45.50)."]);
  // ...and a full refund then gives back exactly the shipping and handling, all of it shipping
  const rest = quoteRefund(facts({ refundedCents: 22325 }), { kind: "full" });
  assert.deepEqual([rest.amountCents, rest.shippingPartCents], [4550, 4550]);
  // No shipping or handling at all: the same as a full refund
  const none = orderCharges({ shipping_cents: 0 }, signedLines({ order_lines: [{ name: "Sales tax", cents: 663 }] }));
  assert.equal(quoteRefund(facts({ paidCents: 10663 }, none), { kind: "minus_shipping" }).amountCents, 10663);
});

test("minus shipping & handling: packages back for added cards, payment links, several packages back", () => {
  // Gold + Silver, self-ship: two packages back at $9.50 = $19.00 in shipping_cents. Added Platinum
  // cards paid $63.80 including one more package back ($9.50, kept out of shipping_cents)
  const events = [
    { id: "e1", order_id: "o", created_at: "2026-11-20T10:00:00Z", event_type: "cards_added", description: "Customer added 1 card — additional payment of $63.80 received", metadata: { stripe_session_id: "cs_add", return_shipping_cents: 950 } },
  ];
  assert.equal(addedPackagesCents(events), 950);
  // The old site's add-cards entry has no metadata: matched to the add-cards route's own record
  assert.equal(addedPackagesCents([
    { id: "p1", order_id: "o", created_at: "2026-11-20T09:00:00Z", event_type: "add_cards_pending", description: null, metadata: { return_shipping_cents: 950, total_cents: 6380 } },
    { ...events[0], metadata: null },
  ]), 950);
  const mixed = orderCharges({ shipping_cents: 1900, inbound_method: "self_ship" }, signedLines({ order_lines: [{ name: "Return shipping × 2 (Gold bag, Silver bag), USPS Priority Mail, $9.50 each", cents: 1900 }, { name: "Sales tax", cents: 1325 }] }), 950);
  // $200.00 + $13.25 tax + $19.00 + $63.80 added = $296.05, then $50.00 paid again by a payment link after a refund of $50.00
  const f: RefundFacts = { paidCents: 29605 + 5000, refundedCents: 5000, charges: mixed, handlingRefundedCents: 0 };
  const q = quoteRefund(f, { kind: "minus_shipping" });
  assert.deepEqual(q.kept.map((l) => [l.key, l.cents]), [["shipping", 1900], ["packages", 950]]);
  assert.deepEqual([q.amountCents, q.keptCents], [29605 - 2850, 2850]);
});

test("partial: a custom amount up to what's left; its shipping part in proportion to what's left", () => {
  assert.equal(quoteRefund(facts(), { kind: "partial", amountCents: 0 }).problem, "Enter the amount to refund.");
  assert.equal(quoteRefund(facts(), { kind: "partial", amountCents: 26876 }).problem, "At most $268.75 can be refunded.");
  const p = quoteRefund(facts(), { kind: "partial", amountCents: 10000 });
  assert.deepEqual([p.amountCents, p.shippingPartCents, p.afterCents, p.problem], [10000, Math.round((10000 * 4550) / 26875), 16875, null]);
  // After a minus-shipping refund only shipping and handling is left: a part of it is all shipping
  assert.equal(quoteRefund(facts({ refundedCents: 22325 }), { kind: "partial", amountCents: 2400 }).shippingPartCents, 2400);
  // A cent that isn't whole is refused (no rounding money into a refund)
  assert.equal(quoteRefund(facts(), { kind: "partial", amountCents: 10.5 }).problem, "Enter the amount to refund.");
});

test("shipping and handling already given back: recorded parts, the rest in proportion", () => {
  assert.equal(handlingRefundedEstimate([{ amount_cents: 22325, shipping_cents: 0 }], 0, 26875, 4550), 0);
  assert.equal(handlingRefundedEstimate([{ amount_cents: 4550, shipping_cents: 4550 }], 0, 26875, 4550), 4550);
  // A refund made in the Stripe Dashboard (no part) and $50.00 the ledger never saw
  assert.equal(handlingRefundedEstimate([{ amount_cents: 5000, shipping_cents: null }], 5000, 26875, 4550), Math.round((10000 * 4550) / 26875));
  assert.equal(handlingRefundedEstimate([{ amount_cents: 26875, shipping_cents: null }], 5000, 26875, 4550), 4550, "never more than the order's");
  // The Stripe refunds of one request share its part, the first payments first
  assert.deepEqual(splitShippingPart([20000, 4000, 2875], 4550), [4550, 0, 0]);
  assert.deepEqual(splitShippingPart([3000, 4000], 4550), [3000, 1550]);
  // The ledger reads it back from each refund's metadata
  assert.equal(shippingPartOf({ amount: 3000, metadata: { shipping_cents: "3000" } }), 3000);
  assert.equal(shippingPartOf({ amount: 3000, metadata: { shipping_cents: "9999" } }), 3000);
  assert.equal(shippingPartOf({ amount: 3000, metadata: {} }), null);
  assert.equal(shippingPartOf({ amount: 3000, metadata: { shipping_cents: "-5" } }), null);
});

test("each card's whole price: its fee, tax, slab removal and pregrade; estimated from the order's price; unknown", () => {
  const services = [{ service_id: "premium", price_cents: 10000, quantity: 2 }, { service_id: "pregrade", price_cents: 2500, quantity: 1 }];
  const order = { restoration_tier: "premium", subtotal_cents: 20000, discount_cents: 2000 };
  const amounts = cardRefundAmounts([
    // Saved with its own prices: $100.00 less $10.00 discount, $5.96 tax, a slab ($7.00), $20.00 refunded already
    { id: "c1", card_name: "Charizard", service_price_cents: 10000, discount_cents: 1000, tax_cents: 596, slab_removal_selected: true, refunded_cents: 2000, cleaning_started_at: "2026-11-25T10:00:00Z" },
    // Older checkout: the order's Gold price, its share of the discount, the tax on that, a pregrade
    { id: "c2", card_name: "Blastoise", tier: null, pregrade_selected: true },
    // A tier the order has no single price for: unknown fee
    { id: "c3", card_name: "Venusaur", tier: "elite" },
    { id: "c4", card_name: "Pikachu", status: "refunded", service_price_cents: 5000, discount_cents: 0, tax_cents: 331, refunded_cents: 5331 },
  ], order, services);
  assert.deepEqual(amounts.map((a) => [a.name, a.fullCents, a.leftCents, a.estimated, a.refunded, a.workStarted]), [
    ["Charizard", 10000 - 1000 + 596 + 700, 10000 - 1000 + 596 + 700 - 2000, false, false, true],
    ["Blastoise", 10000 - 1000 + Math.round(9000 * 0.06625) + 2500, 10000 - 1000 + Math.round(9000 * 0.06625) + 2500, true, false, false],
    ["Venusaur", null, null, false, false, false],
    ["Pikachu", 5331, 0, false, true, false],
  ]);
});

test("what the customer reads: the reason, the email, the history line", () => {
  assert.deepEqual(REFUND_REASONS.map((r) => r.label), [
    "Didn't make good improvements", "Didn't crack the slab (not worth it)", "Card condition too risky to work on",
    "Customer asked to cancel", "Shipping / pricing adjustment", "Other",
  ]);
  assert.equal(reasonSentence("no_improvement"), "We weren't able to make a meaningful improvement to this card, so we've refunded it.");
  assert.equal(reasonSentence("other", "  Sorry about   the delay.  "), "Sorry about the delay.");
  assert.equal(reasonSentence("other", "   "), null);
  assert.equal(reasonSentence(null), null);
  assert.equal(joinNames(["Charizard", "Blastoise", "Venusaur"]), "Charizard, Blastoise and Venusaur");
  assert.equal(historyLine(2500, ["Charizard"], "We've refunded a price adjustment on your order."), "Refunded $25.00 for Charizard: We've refunded a price adjustment on your order.");
  assert.equal(historyLine(22325, [], "As you asked, we've cancelled this and refunded you."), "Refunded $223.25 for your order: As you asked, we've cancelled this and refunded you.");

  const cards = refundEmailWords({ orderLabel: "CD-2549", amountCents: 5000, cardNames: ["Charizard"], sentence: reasonSentence("no_improvement")!, outcome: "keep", statusBefore: "in_progress" });
  assert.deepEqual(cards, {
    subject: "Refund for your order CD-2549",
    lines: [
      "We've refunded $50.00 for Charizard on order CD-2549.",
      "We weren't able to make a meaningful improvement to this card, so we've refunded it.",
      "It can take 5–10 business days to show on your statement.",
      "The rest of your order is still in progress.",
    ],
  });
  const whole = refundEmailWords({ orderLabel: "CD-2549", amountCents: 22325, cardNames: [], sentence: reasonSentence("customer_cancel")!, outcome: "cancel", statusBefore: "received" });
  assert.equal(whole.lines[0], "We've refunded $223.25 for your order CD-2549.");
  assert.equal(whole.lines[3], "Your order has been cancelled and your cards will be sent back to you.");
  // Cancelled before the cards arrived: nothing to send back; a finished order that keeps going: no line
  assert.equal(outcomeSentence("cancel", "awaiting_cards"), "Your order has been cancelled.");
  assert.equal(outcomeSentence("keep", "delivered"), null);
});

// ── The reports ──────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Mock = { url: string; store: { load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let mock: Mock;
let admin: SupabaseClient;
let report: typeof import("@/lib/sales-report");
let tax: typeof import("@/app/admin/tax/tax-rows");
let statement: typeof import("@/app/admin/sales-statement/statement");

const MINUS = "00000000-0000-4000-8000-000000000401";
const OLD = "00000000-0000-4000-8000-000000000402";

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  const base = {
    customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555", ship_to_address: {},
    ship_from_address: { city: "Newark", state: "NJ", country: "US" }, restoration_tier: "premium", inbound_method: "buy_label",
    slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, discount_cents: 0, subtotal_cents: 20000,
    shipping_cents: 2400, total_cents: 26875, add_signature_confirmation: true, insurance_declared_value_cents: 50000, insurance_type: "round_trip",
  };
  mock.store.load({
    tables: {
      orders: [
        { ...base, id: MINUS, order_number: "CD-7001", status: "cancelled", payment_status: "paid", refunded_cents: 26875, created_at: "2026-11-01T14:00:00+00:00" },
        { ...base, id: OLD, order_number: "CD-7002", status: "cancelled", payment_status: "refunded", refunded_cents: 22325, created_at: "2026-11-01T15:00:00+00:00" },
      ],
      order_events: [
        { id: "00000000-0000-4000-8000-00000000e101", order_id: MINUS, event_type: "payment_received", description: "Payment confirmed via Stripe", created_at: "2026-11-01T14:01:00+00:00" },
        { id: "00000000-0000-4000-8000-00000000e102", order_id: OLD, event_type: "payment_received", description: "Payment confirmed via Stripe", created_at: "2026-11-01T15:01:00+00:00" },
      ],
      signatures: [
        { id: "00000000-0000-4000-8000-00000000a101", order_id: MINUS, type: "master_terms", signed_at: "2026-11-01T13:59:00+00:00", card_snapshot: SIGNED },
      ],
      refunds: [
        // Minus shipping & handling ($223.25, none of it shipping), then the rest later ($45.50, all of it)
        { id: "00000000-0000-4000-8000-00000000f101", order_id: MINUS, amount_cents: 22325, shipping_cents: 0, status: "succeeded", refunded_at: "2026-11-05T16:00:00+00:00", kind: "restoration" },
        { id: "00000000-0000-4000-8000-00000000f102", order_id: MINUS, amount_cents: 4550, shipping_cents: 4550, status: "succeeded", refunded_at: "2026-11-06T16:00:00+00:00", kind: "restoration" },
        // The same refund before the panel: no part recorded, split in proportion as always
        { id: "00000000-0000-4000-8000-00000000f103", order_id: OLD, amount_cents: 22325, status: "succeeded", refunded_at: "2026-11-05T17:00:00+00:00", kind: "restoration" },
      ],
      shop_orders: [], show_dropoffs: [], order_services: [],
    },
  });
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  report = await import("@/lib/sales-report");
  tax = await import("@/app/admin/tax/tax-rows");
  statement = await import("@/app/admin/sales-statement/statement");
});

after(async () => {
  await mock?.close();
});

test("tax rows: a refund minus shipping & handling gives back the subtotal and its tax, none of the shipping", async () => {
  const rows = await tax.taxRowsForYear(admin, 2026);
  const pick = (r: (typeof rows)[number]) => [r.order_number, r.kind, r.subtotal_cents, r.shipping_cents, r.tax_cents, r.total_cents];
  assert.deepEqual(rows.filter((r) => r.order_id === MINUS && r.kind === "refund").map(pick), [
    ["CD-7001", "refund", 0, -4550, 0, -4550],
    ["CD-7001", "refund", -20000, 0, -1325, -22325],
  ]);
  // Sale and both refunds net to zero on every part but the shipping and handling the sale row doesn't list
  const mine = rows.filter((r) => r.order_id === MINUS);
  assert.deepEqual([mine.reduce((s, r) => s + r.subtotal_cents, 0), mine.reduce((s, r) => s + r.tax_cents, 0), mine.reduce((s, r) => s + r.total_cents, 0)], [0, 0, 0]);
  // Without a recorded part (before the panel): its share of every part, as before
  assert.deepEqual(rows.filter((r) => r.order_id === OLD && r.kind === "refund").map(pick), [
    ["CD-7002", "refund", -Math.round((22325 * 20000) / 26875), -Math.round((22325 * 2400) / 26875), -Math.round(Math.round((22325 * 20000) / 26875) * 0.06625), -22325],
  ]);
});

test("the sales statement's tax on such a refund is the order's whole tax", async () => {
  const s = await statement.loadStatement(admin, { start: report.etDayStart("2026-11-01"), end: report.etDayStart("2026-12-01") });
  const refundTax = s.rows.filter((r) => r.kind === "refund" && r.order_id === MINUS).map((r) => [r.refunded_cents, r.tax_cents]);
  assert.deepEqual(refundTax, [[4550, 0], [22325, -1325]]);
});
