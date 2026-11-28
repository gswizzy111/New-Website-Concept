/**
 * Return shipping per tier bag (lib/return-shipping.ts), as the order builder
 * shows it (computeOrderTotals in lib/order-totals.ts) and the reports count
 * it (addonReturnShipping in lib/sales-report.ts). One tier: exactly what
 * checkout always charged, to the cent. The routes themselves are tested in
 * return-shipping-routes.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addsReturnShipment, chargedTripCents, isMissingColumnError, returnBagsLabel, returnGroups, returnShipmentCount,
  returnShippingName, shippingCharge,
} from "@/lib/return-shipping";
import { computeOrderTotals } from "@/lib/order-totals";
import { addonReturnShipping, type PendingReturnShipping } from "@/lib/sales-report";
import { copiedCheckoutKeys } from "@/lib/order-repay";
import type { CardEntry, ShippingRate } from "@/lib/types";
import type { RestorationTierId } from "@/lib/restoration-tiers";

const NAMES: Record<string, string> = { regular: "Bronze", expedited: "Silver", premium: "Gold", ultra_premium: "Platinum", elite: "Diamond", fast_pass: "Fast Pass", prep: "Prep" };
const nameOf = (t: string) => NAMES[t];

test("groups: one per tier, PSA prep its own, in bag order (fastest first, prep last); blanks ignored", () => {
  assert.deepEqual(returnGroups(["premium", "premium", "premium"]), ["premium"]);
  assert.deepEqual(returnGroups(["expedited", "premium", "expedited"]), ["premium", "expedited"]);
  assert.deepEqual(returnGroups(["prep", "regular"]), ["regular", "prep"]);
  // prep_standard is PSA prep too (lib/intake/codes.ts normalizeTier)
  assert.deepEqual(returnGroups(["prep_standard", "prep", "fast_pass", "elite"]), ["fast_pass", "elite", "prep"]);
  assert.deepEqual(returnGroups([null, undefined, " ", "regular"]), ["regular"]);
  assert.equal(returnShipmentCount(["premium", "premium"]), 1);
  assert.equal(returnShipmentCount(["premium", "expedited", "regular"]), 3);
  assert.equal(returnShipmentCount(["regular", "prep"]), 2);
  // An order always has at least one package back
  assert.equal(returnShipmentCount([]), 1);
  assert.equal(returnShipmentCount([null]), 1);
});

test("one tier is charged exactly as before, to the cent: the label's rate twice, self-ship's rate once", () => {
  // What checkout charged until now: rate × 2 (buy_label), rate × 1 (self_ship)
  for (const rate of [1, 99, 1069, 1295, 1999, 5579, 11158]) {
    const label = shippingCharge("buy_label", rate, 1);
    assert.equal(label.totalCents, rate * 2, `buy_label ${rate}`);
    assert.equal(label.inboundCents, rate);
    assert.equal(label.returnCents, rate);
    const self = shippingCharge("self_ship", rate, 1);
    assert.equal(self.totalCents, rate * 1, `self_ship ${rate}`);
    assert.equal(self.inboundCents, 0);
    // The default is one package back
    assert.deepEqual(shippingCharge("buy_label", rate), label);
    assert.deepEqual(shippingCharge("self_ship", rate), self);
  }
});

test("two tiers: the trip to us once, two trips back", () => {
  // Gold + Silver, prepaid label at $12.95 a trip: $12.95 in + 2 × $12.95 back = $38.85
  assert.deepEqual(shippingCharge("buy_label", 1295, 2), { tripCents: 1295, returnShipments: 2, inboundCents: 1295, returnCents: 2590, totalCents: 3885 });
  // Self-ship at $10.69 back: 2 × $10.69 = $21.38
  assert.deepEqual(shippingCharge("self_ship", 1069, 2), { tripCents: 1069, returnShipments: 2, inboundCents: 0, returnCents: 2138, totalCents: 2138 });
  // Three tiers, prepaid at $9.50: $9.50 + 3 × $9.50 = $38.00
  assert.equal(shippingCharge("buy_label", 950, 3).totalCents, 3800);
});

test("PSA prep + restoration ship back separately (two packages)", () => {
  const n = returnShipmentCount(["regular", "prep"]);
  assert.equal(n, 2);
  assert.equal(shippingCharge("buy_label", 1200, n).totalCents, 3600);
  assert.equal(returnBagsLabel(returnGroups(["prep", "regular"]), nameOf), "Bronze bag, Prep bag");
});

test("international: the cards come in the customer's own way (self-ship), one paid trip back per tier", () => {
  // The restoration checkout refuses non-US addresses today; the builder's
  // international step prices the trip back like self-ship
  assert.equal(shippingCharge("self_ship", 4599, 1).totalCents, 4599);
  assert.equal(shippingCharge("self_ship", 4599, 2).totalCents, 9198);
});

test("bad inputs never charge less than one package back or a fraction of a cent", () => {
  assert.equal(shippingCharge("self_ship", 1000, 0).returnShipments, 1);
  assert.equal(shippingCharge("self_ship", 1000, -3).returnShipments, 1);
  assert.equal(shippingCharge("self_ship", 1000, Number.NaN).returnShipments, 1);
  assert.equal(shippingCharge("self_ship", 1000, 2.7).returnShipments, 2);
  assert.equal(shippingCharge("buy_label", 12.4, 1).tripCents, 12);
  assert.equal(shippingCharge("buy_label", -5, 2).totalCents, 0);
});

test("names: Return shipping × 2 (Gold bag, Silver bag)", () => {
  const bags = returnBagsLabel(returnGroups(["expedited", "premium"]), nameOf);
  assert.equal(bags, "Gold bag, Silver bag");
  assert.equal(returnShippingName(2, bags), "Return shipping × 2 (Gold bag, Silver bag)");
  assert.equal(returnShippingName(1, "Bronze bag"), "Return shipping × 1 (Bronze bag)");
  // The admin's own names win; an unknown tier falls back to its id
  assert.equal(returnBagsLabel(["premium", "mystery"], (t) => (t === "premium" ? "Gold Rush" : null)), "Gold Rush bag, mystery bag");
});

test("added cards: one more package only for a tier the order has no cards on", () => {
  // Mixed Gold + Silver order: Bronze is new, Gold isn't
  assert.equal(addsReturnShipment(["premium", "expedited"], "regular"), true);
  assert.equal(addsReturnShipment(["premium", "expedited"], "premium"), false);
  // One-tier order adding its own tier (the add-cards route always does)
  assert.equal(addsReturnShipment(["premium", "premium"], "premium"), false);
  // prep_standard and prep are the same bag
  assert.equal(addsReturnShipment(["prep_standard"], "prep"), false);
  // A card with no tier at all: unknown, so nothing more is charged
  assert.equal(addsReturnShipment(["premium", null], "regular"), false);
  // No cards yet: the order's one package is already paid for
  assert.equal(addsReturnShipment([], "regular"), false);
});

test("the price per trip an order paid: its shipping over the trips it paid for (rounded down)", () => {
  assert.equal(chargedTripCents({ inbound_method: "buy_label", shipping_cents: 2590 }), 1295);
  assert.equal(chargedTripCents({ inbound_method: "self_ship", shipping_cents: 1069 }), 1069);
  // Two packages back charged at checkout
  assert.equal(chargedTripCents({ inbound_method: "buy_label", shipping_cents: 3885 }, 2), 1295);
  assert.equal(chargedTripCents({ inbound_method: "self_ship", shipping_cents: 2138 }, 2), 1069);
  // Never rounded up
  assert.equal(chargedTripCents({ inbound_method: "buy_label", shipping_cents: 2591 }), 1295);
  // No shipping paid (drop-off, an order entered by hand, older self-ship orders): nothing to charge at
  assert.equal(chargedTripCents({ inbound_method: "self_ship", shipping_cents: 0 }), 0);
  assert.equal(chargedTripCents({ inbound_method: "dropoff", shipping_cents: 1500 }), 0);
  assert.equal(chargedTripCents({ inbound_method: null, shipping_cents: null }), 0);
});

test("missing column errors (before the migration) are told apart from other errors", () => {
  assert.equal(isMissingColumnError({ code: "PGRST204", message: "Could not find the 'return_shipments_charged' column of 'orders' in the schema cache" }, "return_shipments_charged"), true);
  assert.equal(isMissingColumnError({ code: "42703", message: "column orders.return_shipments_charged does not exist" }, "return_shipments_charged"), true);
  assert.equal(isMissingColumnError({ code: "23505", message: "duplicate key value violates unique constraint" }, "return_shipments_charged"), false);
  assert.equal(isMissingColumnError({ code: "PGRST204", message: "Could not find the 'other' column of 'orders'" }, "return_shipments_charged"), false);
  assert.equal(isMissingColumnError(null, "return_shipments_charged"), false);
});

// ── The order builder's totals (lib/order-totals.ts) ────────────────────────

const card = (tier: RestorationTierId | undefined, value = "100", extra: Partial<CardEntry> = {}): CardEntry => ({
  id: crypto.randomUUID(), card_name: "Card", card_set: "", card_year: "", card_number: "", estimated_value: value,
  notes: "", photo_urls: [], service_ids: [], tier, ...extra,
});
const rate = (tripCents: number, trips: number, withTrip = true): ShippingRate => ({
  object_id: "rate_1", carrier: "USPS", service_level: "Priority Mail", amount_cents: tripCents * trips,
  ...(withTrip ? { trip_cents: tripCents } : {}), days: 2, duration_terms: "",
});
const totals = (over: Partial<Parameters<typeof computeOrderTotals>[0]>) => computeOrderTotals({
  cards: [card("premium")], shippingMethod: "buy_label", selectedRate: rate(1295, 2), discountPercent: 0, insuranceCents: 0,
  addSignatureConfirmation: false, instagramFeature: false, giftCardAmountCents: 0, ...over,
});

test("builder totals, one tier: shipping, tax and total exactly as before", () => {
  // Gold $119.99: tax 6.625% of 11999 = 795; label $12.95 × 2 = 2590
  const t = totals({});
  assert.equal(t.shippingCents, 2590);
  assert.equal(t.taxCents, 795);
  assert.equal(t.total, 11999 + 795 + 2590);
  assert.equal(t.returnShipments, 1);
  // A rate saved before trip_cents existed keeps its own (already doubled) amount
  assert.equal(totals({ selectedRate: rate(1295, 2, false) }).shippingCents, 2590);
  assert.equal(totals({ shippingMethod: "self_ship", selectedRate: rate(1069, 1) }).shippingCents, 1069);
  // The builder's ?tier= counts as the cards' tier
  assert.equal(totals({ cards: [card(undefined), card(undefined)], selectedTier: "premium" }).returnShipments, 1);
});

test("builder totals, two tiers: two packages back; tax, discounts and tip untouched", () => {
  const cards = [card("premium"), card("expedited")];
  const one = totals({ cards: [card("premium"), card("premium")] });
  const two = totals({ cards });
  assert.equal(two.returnShipments, 2);
  assert.deepEqual(two.returnTierGroups, ["premium", "expedited"]);
  assert.equal(two.shippingCents, 1295 * 3);
  assert.deepEqual(two.shipping, { tripCents: 1295, returnShipments: 2, inboundCents: 1295, returnCents: 2590, totalCents: 3885 });
  // Shipping is never taxed: tax is 6.625% of the cards only (11999 + 9999)
  assert.equal(two.taxCents, Math.round((11999 + 9999) * 0.06625));
  assert.equal(two.total, 11999 + 9999 + two.taxCents + 3885);
  // The selected rate follows the cards: the same rate on one tier is back to two trips
  assert.equal(one.shippingCents, 2590);
  // Self-ship: 2 × the rate back
  assert.equal(totals({ cards, shippingMethod: "self_ship", selectedRate: rate(1069, 1) }).shippingCents, 2138);
  // Discount and tip are as before (the discount is off the cards only)
  const withCodeAndTip = totals({ cards, discountPercent: 10, tipCents: 500 });
  assert.equal(withCodeAndTip.discountCents, Math.round((11999 + 9999) * 0.10));
  assert.equal(withCodeAndTip.tipCents, 500);
  assert.equal(withCodeAndTip.total, 11999 + 9999 - withCodeAndTip.discountCents + withCodeAndTip.taxCents + 3885 + 500);
});

test("builder totals: insurance is one charge whatever the number of packages", () => {
  // Round trip on $500: max(round(500 × 1.5%) = $7.50, $2.50) × 1.1 = $8.25 a direction, $16.50
  const insured = 1650;
  const twoCards = [card("premium"), card("expedited")];
  assert.equal(totals({ insuranceCents: insured }).total - totals({}).total, insured);
  assert.equal(totals({ cards: twoCards, insuranceCents: insured }).total - totals({ cards: twoCards }).total, insured);
  assert.equal(totals({ cards: twoCards, insuranceCents: insured }).insuranceCents, insured);
});

test("builder totals: a gift card still covers shipping, so it covers the extra package too", () => {
  const cards = [card("premium"), card("expedited")];
  const t = totals({ cards, giftCardAmountCents: 1_000_000 });
  // It covers everything but the Instagram feature, the signature fee and the tip (none here)
  assert.equal(t.giftCardCents, 11999 + 9999 + t.taxCents + 3885);
  assert.equal(t.total, 0);
  // With a tip, the tip is still left to pay
  assert.equal(totals({ cards, giftCardAmountCents: 1_000_000, tipCents: 500 }).total, 500);
});

// ── The reports (lib/sales-report.ts) ───────────────────────────────────────

const ev = (id: string, order: string, at: string, cents: number, metadata: unknown = null) => ({
  id, order_id: order, created_at: at, event_type: "cards_added", metadata,
  description: `Customer added 1 card — additional payment of $${(cents / 100).toFixed(2)} received`,
});
const pending = (id: string, order: string, at: string, ship: number, total: number): PendingReturnShipping => ({
  id, order_id: order, created_at: at, return_shipping_cents: ship, total_cents: total,
});

test("reports: the package back in an add-cards payment, from this site's webhook entry", () => {
  const out = addonReturnShipping([
    ev("e1", "o1", "2026-12-01T10:00:00+00:00", 9290, { stripe_session_id: "cs_1", return_shipping_cents: 1295 }),
    // This site's webhook, no package: none (never matched to a pending checkout)
    ev("e2", "o1", "2026-12-02T10:00:00+00:00", 7996, { stripe_session_id: "cs_2" }),
  ], [pending("p2", "o1", "2026-12-02T09:00:00+00:00", 1295, 7996)]);
  assert.deepEqual([...out], [["e1", 1295]]);
});

test("reports: old site's entries (no metadata) matched to the add-cards checkout by order, amount and time", () => {
  const out = addonReturnShipping([
    ev("e1", "o1", "2026-12-01T10:00:00+00:00", 9290),
    // No matching checkout: an ordinary add-cards payment
    ev("e2", "o2", "2026-12-01T10:00:00+00:00", 7996),
    // Same order and amount, but paid before the checkout started: no match
    ev("e3", "o3", "2026-12-01T08:00:00+00:00", 9290),
    // A tier upgrade is never shipping
    { ...ev("e4", "o1", "2026-12-01T11:00:00+00:00", 9290), event_type: "tier_upgraded" },
  ], [
    pending("p1", "o1", "2026-12-01T09:59:00+00:00", 1295, 9290),
    pending("p2", "o2", "2026-12-01T09:59:00+00:00", 1295, 9291),
    pending("p3", "o3", "2026-12-01T09:00:00+00:00", 1295, 9290),
  ]);
  assert.deepEqual([...out], [["e1", 1295]]);
});

test("reports: each checkout matches one payment at most", () => {
  const out = addonReturnShipping([
    ev("e1", "o1", "2026-12-01T10:00:00+00:00", 9290),
    ev("e2", "o1", "2026-12-01T12:00:00+00:00", 9290),
  ], [pending("p1", "o1", "2026-12-01T09:59:00+00:00", 1295, 9290)]);
  assert.deepEqual([...out], [["e1", 1295]]);
});

test("payment link for an expired checkout: the packages back go with it, for the confirmation email", () => {
  // lib/order-repay.ts copies the keys fulfilPaidOrder reads; the amount is the order's total, which holds the packages
  const original = { order_id: "o1", shipping_rate_object_id: "rate_1", return_shipments: "2", return_bags: "Gold bag, Silver bag" };
  assert.deepEqual(copiedCheckoutKeys(original, { giftCardTaken: false, isPrep: false }), {
    shipping_rate_object_id: "rate_1", return_shipments: "2", return_bags: "Gold bag, Silver bag",
  });
  // One tier: checkout set neither key, so nothing is copied
  assert.deepEqual(copiedCheckoutKeys({ shipping_rate_object_id: "rate_1" }, { giftCardTaken: false, isPrep: false }), { shipping_rate_object_id: "rate_1" });
});
