/**
 * The packing page (app/admin/receiving/pack/[code]): its pure pieces in
 * lib/intake/packing-view.ts. What each card's ✓ / ✗ says, the one step the
 * page offers for each `next` of the packing API, where a blocked bag is
 * fixed, what the API's answers mean on the page (errors as they are worded,
 * a stale purchase, a label bought but not saved), Mark shipped's question,
 * and the order's packages in words.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { packCodePath } from "@/lib/intake/codes";
import {
  blockFixes, buyOutcome, cardsText, checkMark, checkPasses, checkSummary, defaultRate, isStaleClaim, markShippedQuestion, money, oneTapText,
  packageRows, packageStatus, packagesHeadline, packState, ratePrice, rateText, readError, refundedOut, serviceName, shipOutcome, shipToText,
  splitCheck, STALE_RETRY_QUESTION, trackingHref, whenText, type PackLinks,
} from "@/lib/intake/packing-view";
import type { BagShipment, PackageSummary, PackingResponse, ShipRate } from "@/lib/intake/shipping/types";
import type { LocationRef, ShipCheckCard, ShipCheckResponse } from "@/lib/intake/tracking/types";

const CLAMP: LocationRef = { id: "loc-1", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, stage: "Clamp Work" };
const LINKS: PackLinks = {
  order: "/admin/orders/o1",
  shipping: "/admin/orders/o1#shipping",
  shipCheck: "/admin/receiving/ship/o1?bag=b1",
  open: "/admin/receiving/open/CD-2549-P",
};
const NOW = Date.parse("2026-11-25T15:00:00Z");

const card = (code: string, status: ShipCheckCard["status"], over: Partial<ShipCheckCard> = {}): ShipCheckCard => ({
  id: `id-${code}`, code, name: `Card ${code}`, bagId: "b1", bagCode: "CD-2549-P", done: status !== "not_done",
  location: status === "in_slot" ? CLAMP : null, lastSeen: null, status, ...over,
});
const check = (cards: ShipCheckCard[]): ShipCheckResponse => {
  const live = cards.filter((c) => c.status !== "refunded");
  return {
    scope: "bag",
    order: { id: "o1", orderNumber: "CD-2549", customer: "Pat Reyes", status: "received" },
    bags: [],
    cards,
    counts: {
      ok: cards.filter((c) => c.status === "ok").length, notDone: cards.filter((c) => c.status === "not_done").length,
      inSlot: cards.filter((c) => c.status === "in_slot").length, refunded: cards.filter((c) => c.status === "refunded").length,
    },
    ready: live.length > 0 && live.every((c) => c.status === "ok"),
  };
};
const shipment = (over: Partial<BagShipment> = {}): BagShipment => ({
  id: "s1", bagId: "b1", orderId: "o1", status: "purchased", carrier: "USPS", service: "Priority Mail",
  trackingNumber: "9400111111111111111111", trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111111111111111111",
  labelUrl: "https://shippo-delivery.s3.amazonaws.com/label.pdf", costCents: 985, insuranceCents: null, orderLabel: true,
  claimedAt: "2026-11-25T14:50:00Z", purchasedAt: "2026-11-25T14:50:05Z", shippedAt: null, deliveredAt: null,
  createdBy: "gavin", shippedBy: null, emailSentAt: null, error: null, replacesId: null, ...over,
});
const packing = (over: Partial<PackingResponse> = {}): PackingResponse => ({
  bag: { id: "b1", code: "CD-2549-P", tier: "ultra_premium", tierName: "Platinum" },
  order: { id: "o1", orderNumber: "CD-2549", customer: "Pat Reyes", status: "received", international: false, hasAddress: true },
  check: check([card("CD-2549-07", "ok"), card("CD-2549-08", "ok")]),
  shipment: null, lastFailure: null, orderLabel: null, packages: [], shipmentsReady: true, canBuy: true, canReplace: false, history: [],
  blocked: null, next: "buy", ...over,
});
const rate = (objectId: string, provider: string, service: string, amount: string, over: Partial<ShipRate> = {}): ShipRate =>
  ({ objectId, provider, service, amount, currency: "USD", days: 2, paid: false, ...over });

// ─── The check ──────────────────────────────────────────────────────────

test("each card's mark: Done, Still in <holder>, Not done, Refunded", () => {
  assert.deepEqual(checkMark(card("a", "ok")), { tone: "ok", text: "Done" });
  assert.deepEqual(checkMark(card("a", "in_slot")), { tone: "warn", text: "Still in CLAMP 07" });
  assert.deepEqual(checkMark(card("a", "in_slot", { location: null })), { tone: "warn", text: "Still in a holder" });
  // A done card out of its bag elsewhere (isBackInBag): on a desk, on the old Done shelf
  assert.deepEqual(checkMark(card("a", "in_slot", { location: { id: "d", code: "LOC-DESK", name: "DESK", kind: "other", station: null, serial: null, stage: null } })), { tone: "warn", text: "Still on DESK" });
  assert.deepEqual(checkMark(card("a", "in_slot", { location: { id: "x", code: "LOC-DONE", name: "Done", kind: "done", station: null, serial: null, stage: null } })), { tone: "warn", text: "Still on the Done shelf" });
  assert.deepEqual(checkMark(card("a", "not_done")), { tone: "bad", text: "Not done" });
  // A refunded card (owner, Nov 29 2026): in this bag it goes back as it is; still out of it, the bag waits
  assert.deepEqual(checkMark(card("a", "refunded")), { tone: "refunded", text: "Refunded · in the bag" });
  assert.deepEqual(checkMark(card("a", "refunded", { refunded: true })), { tone: "refunded", text: "Refunded · in the bag" });
  assert.deepEqual(checkMark(card("a", "refunded", { bagId: null })), { tone: "refunded", text: "Refunded" });
  assert.deepEqual(checkMark(card("a", "in_slot", { refunded: true })), { tone: "warn", text: "Refunded · still in CLAMP 07" });
});

test("refunded cards are listed apart; the summary counts the cards that go in the package", () => {
  const cards = [card("1", "ok"), card("2", "refunded"), card("3", "not_done"), card("4", "in_slot")];
  const { live, refunded } = splitCheck(cards);
  assert.deepEqual(live.map((c) => c.code), ["1", "3", "4"]);
  assert.deepEqual(refunded.map((c) => c.code), ["2"]);
  assert.equal(checkSummary(check(cards)), "1 of 3 ready");
  assert.equal(checkSummary(check([card("1", "ok"), card("2", "ok"), card("3", "refunded")])), "All 2 done");
  assert.equal(checkSummary(check([card("1", "ok")])), "The card is done");
  assert.equal(checkSummary(check([card("1", "refunded")])), "Every card was refunded");
  // A refunded card still out of the bag is listed with the refunded ones and named in the summary
  const out = [card("1", "ok"), card("2", "in_slot", { refunded: true })];
  assert.deepEqual(splitCheck(out).refunded.map((c) => c.code), ["2"]);
  assert.deepEqual(refundedOut(out).map((c) => c.code), ["2"]);
  assert.equal(checkSummary(check(out)), "The card is done · 1 refunded card still out");
  assert.equal(checkPasses(check(out)), false, "the bag waits for the refunded card");
  assert.equal(checkPasses(check([card("1", "ok"), card("2", "refunded", { refunded: true })])), true, "back in the bag: it goes as it is");
  assert.equal(checkPasses(check([card("1", "refunded", { refunded: true })])), false, "no card worked on: no package of its own");
  assert.equal(cardsText(1), "1 card");
  assert.equal(cardsText(3), "3 cards");
});

// ─── Words for money, services, rates, places ───────────────────────────

test("money, services and rates in words", () => {
  assert.equal(money(985), "$9.85");
  assert.equal(money(50000), "$500.00");
  assert.equal(money(null), null);
  assert.equal(serviceName({ carrier: "USPS", service: "Priority Mail" }), "USPS Priority Mail");
  assert.equal(serviceName({ carrier: null, service: "Priority Mail" }), "Priority Mail");
  assert.equal(serviceName({ carrier: " ", service: "" }), null);
  assert.equal(serviceName(null), null);
  assert.equal(ratePrice({ amount: "9.8", currency: "USD" }), "$9.80");
  assert.equal(ratePrice({ amount: "12.4", currency: "CAD" }), "12.40 CAD");
  assert.equal(rateText(rate("r1", "USPS", "Priority Mail", "9.85")), "USPS Priority Mail · 2 days · $9.85");
  assert.equal(rateText(rate("r1", "UPS", "Ground", "12.10", { days: 1 })), "UPS Ground · 1 day · $12.10");
  assert.equal(rateText(rate("r1", "USPS", "Ground Advantage", "5.40", { days: null })), "USPS Ground Advantage · $5.40");
});

test("one tap buys the paid service, else the cheapest (rates come cheapest first)", () => {
  const cheap = rate("r1", "USPS", "Ground Advantage", "5.40");
  const paid = rate("r2", "USPS", "Priority Mail", "9.85", { paid: true });
  assert.equal(defaultRate([cheap, paid])?.objectId, "r2");
  assert.equal(defaultRate([cheap, { ...paid, paid: false }])?.objectId, "r1");
  assert.equal(defaultRate([]), null);
  assert.equal(oneTapText("USPS Priority Mail"), "Buys USPS Priority Mail, what the customer paid for.");
  assert.match(oneTapText(null), /cheapest rate/);
  assert.equal(oneTapText("UPS Ground"), "Buys the cheapest USPS rate. The customer paid for UPS Ground, but UPS labels can't be bought right now.");
  assert.equal(oneTapText("USPS Ground Advantage"), "Buys USPS Ground Advantage, what the customer paid for.", "USPS isn't mistaken for UPS");
});

test("ship-to is city, state, country; nothing when there's no address", () => {
  assert.equal(shipToText({ street1: "100 Test Street", city: "Philadelphia", state: "PA", zip: "19103", country: "US" }), "Philadelphia, PA, US");
  assert.equal(shipToText({ street1: "2 Rue Principale", city: "Montreal", state: "QC", country: "CA" }), "Montreal, QC, CA");
  assert.equal(shipToText({ street1: "1 Main St", city: "Austin", state: "TX" }), "Austin, TX, US");
  assert.equal(shipToText(null), null);
  assert.equal(shipToText({}), null);
});

test("times are New York times; tracking links use Shippo's page, else the carrier's", () => {
  assert.equal(whenText("2026-11-25T20:10:00Z"), "Nov 25, 3:10 PM");
  assert.equal(whenText(null), null);
  assert.equal(whenText("not a date"), null);
  assert.equal(trackingHref(shipment()), "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111111111111111111");
  assert.equal(trackingHref({ trackingNumber: "1Z999AA10123456784", carrier: "UPS", trackingUrl: null }), "https://www.ups.com/track?tracknum=1Z999AA10123456784");
  assert.equal(trackingHref({ trackingNumber: null }), null);
});

// ─── The step ───────────────────────────────────────────────────────────

test("the page's one step follows the API's next", () => {
  assert.deepEqual(packState(packing(), LINKS, NOW), { kind: "buy" });
  const bought = shipment();
  assert.deepEqual(packState(packing({ next: "print_and_ship", shipment: bought, canBuy: false }), LINKS, NOW), { kind: "print_and_ship", shipment: bought });
  const sent = shipment({ status: "shipped", shippedAt: "2026-11-25T15:30:00Z" });
  assert.deepEqual(packState(packing({ next: "shipped", shipment: sent, canBuy: false }), LINKS, NOW), { kind: "shipped", shipment: sent, delivered: false });
  const arrived = shipment({ status: "delivered" });
  assert.deepEqual(packState(packing({ next: "delivered", shipment: arrived, canBuy: false }), LINKS, NOW), { kind: "shipped", shipment: arrived, delivered: true });
  // A shipment missing where one is expected: never a print button without a label
  assert.equal(packState(packing({ next: "print_and_ship", shipment: null, canBuy: false }), LINKS, NOW).kind, "blocked");
});

test("wait: a purchase under 2 minutes old is in progress, older is stale (the API's sentence shown as is)", () => {
  const fresh = shipment({ status: "claimed", claimedAt: "2026-11-25T14:59:00Z", labelUrl: null, trackingNumber: null });
  const old = shipment({ status: "claimed", claimedAt: "2026-11-25T14:57:59Z", labelUrl: null, trackingNumber: null });
  const said = "This bag's label is being bought right now. Wait a few seconds, then reload.";
  assert.deepEqual(packState(packing({ next: "wait", shipment: fresh, canBuy: false, blocked: said }), LINKS, NOW), { kind: "wait", reason: said, stale: false, unsavedLabel: null });
  const st = packState(packing({ next: "wait", shipment: old, canBuy: false, blocked: "never finished" }), LINKS, NOW);
  assert.deepEqual(st, { kind: "wait", reason: "never finished", stale: true, unsavedLabel: null });
  // A label bought but not kept (contract v3 unsavedLabel): show it, "Save this label" POSTs {} and buys nothing
  const lost = packState(packing({ next: "wait", shipment: old, canBuy: false, blocked: "bought, not saved", unsavedLabel: { labelUrl: "https://shippo-delivery.s3.amazonaws.com/lost.pdf" } }), LINKS, NOW);
  assert.equal(lost.kind === "wait" && lost.unsavedLabel, "https://shippo-delivery.s3.amazonaws.com/lost.pdf");
  const odd = packState(packing({ next: "wait", shipment: old, canBuy: false, unsavedLabel: { labelUrl: "javascript:x" } }), LINKS, NOW);
  assert.equal(odd.kind === "wait" && odd.unsavedLabel, null, "only web addresses are shown");
  assert.equal(isStaleClaim(old, NOW), true);
  assert.equal(isStaleClaim(fresh, NOW), false);
  assert.equal(isStaleClaim(shipment(), NOW), false, "a bought label is never stale");
  assert.equal(isStaleClaim(null, NOW), false);
  assert.match(STALE_RETRY_QUESTION, /second label/);
  assert.match(STALE_RETRY_QUESTION, /pay for both/);
});

test("blocked: the API's sentence, with where to fix it", () => {
  const notDone = check([card("CD-2549-07", "ok"), card("CD-2549-08", "not_done")]);
  const st = packState(packing({ next: "blocked", canBuy: false, check: notDone, blocked: "1 card isn't marked done yet (Card CD-2549-08)." }), LINKS, NOW);
  assert.equal(st.kind, "blocked");
  if (st.kind !== "blocked") return;
  assert.equal(st.reason, "1 card isn't marked done yet (Card CD-2549-08).");
  assert.deepEqual(st.fixes.map((f) => f.href), [LINKS.shipCheck, LINKS.open]);

  // The order page's whole-order label covers the bag: link it
  const label = { labelUrl: "https://shippo-delivery.s3.amazonaws.com/order.pdf", trackingNumber: "9400" };
  assert.deepEqual(blockFixes(packing({ orderLabel: label }), LINKS), [
    { href: label.labelUrl, text: "Open the order's label", external: true },
    { href: LINKS.shipping, text: "Open the order's shipping" },
  ]);
  // The order's status, the address, every card refunded, the migration missing
  assert.deepEqual(blockFixes(packing({ order: { ...packing().order, status: "cancelled" } }), LINKS).map((f) => f.href), [LINKS.order]);
  assert.deepEqual(blockFixes(packing({ order: { ...packing().order, hasAddress: false } }), LINKS), [{ href: LINKS.order, text: "Add the address on the order page" }]);
  assert.deepEqual(blockFixes(packing({ check: check([card("1", "refunded")]) }), LINKS).map((f) => f.href), [LINKS.order]);
  assert.deepEqual(blockFixes(packing({ shipmentsReady: false }), LINKS), []);
  assert.equal(packState(packing({ next: "blocked", canBuy: false, blocked: null }), LINKS, NOW).kind, "blocked");
});

// ─── The API's answers ──────────────────────────────────────────────────

test("POST ship-label: 200 is the label; every error is shown as the API words it", () => {
  const s = shipment();
  assert.deepEqual(buyOutcome(200, { shipment: s, existing: false, orderLabel: true, message: "Label bought. Print it, pack the bag, then tap Mark shipped." }),
    { ok: true, message: "Label bought. Print it, pack the bag, then tap Mark shipped.", shipment: s });
  assert.deepEqual(buyOutcome(200, { shipment: s, existing: true }), { ok: true, message: "Label bought.", shipment: s });

  const busy = buyOutcome(409, { error: "This bag's label is being bought right now. Wait a few seconds, then reload.", inProgress: true });
  assert.deepEqual(busy, { ok: false, message: "This bag's label is being bought right now. Wait a few seconds, then reload.", stale: false, labelUrl: null });
  const stale = buyOutcome(409, { error: "A label purchase for this bag started at 2:50 PM and never finished…", staleClaim: true, claimedAt: "2026-11-25T14:50:00Z" });
  assert.equal(stale.ok, false);
  assert.equal(!stale.ok && stale.stale, true);
  const unsaved = buyOutcome(500, { error: "The label was bought but couldn't be saved…", labelUrl: "https://shippo-delivery.s3.amazonaws.com/x.pdf", unsaved: true });
  assert.equal(!unsaved.ok && unsaved.labelUrl, "https://shippo-delivery.s3.amazonaws.com/x.pdf");
  assert.equal(!unsaved.ok && unsaved.message, "The label was bought but couldn't be saved…");
  // A label link that isn't a web address is never shown
  const odd = buyOutcome(500, { error: "x", labelUrl: "javascript:alert(1)" });
  assert.equal(!odd.ok && odd.labelUrl, null);
  // No JSON (a proxy page, a crash): a plain sentence with the status
  assert.match(buyOutcome(502, null).ok ? "" : (buyOutcome(502, null) as { message: string }).message, /HTTP 502/);
  assert.equal((buyOutcome(503, { error: "This is not functional yet" }) as { message: string }).message, "This is not functional yet");
  assert.equal(buyOutcome(200, { error: "odd" }).ok, false, "a 200 without a shipment isn't a label");
});

test("POST shipped and GET: the ready-to-show sentence, or the error as is", () => {
  assert.deepEqual(shipOutcome(200, { shipment: shipment({ status: "shipped" }), message: "Marked shipped and the customer was emailed the tracking." }),
    { ok: true, message: "Marked shipped and the customer was emailed the tracking." });
  assert.deepEqual(shipOutcome(409, { error: "Buy this bag's return label first." }), { ok: false, message: "Buy this bag's return label first." });
  assert.match(shipOutcome(500, "oops").message, /HTTP 500/);
  assert.equal(readError(404, { error: "Bag not found" }), "Bag not found");
  assert.match(readError(500, null), /HTTP 500/);
});

test("Mark shipped asks first and says the customer will be emailed the tracking", () => {
  assert.equal(markShippedQuestion("pat@example.com"), "Mark this bag shipped? The customer will be emailed the tracking number (pat@example.com).");
  assert.match(markShippedQuestion(null), /no email address/);
});

// ─── The order's packages ───────────────────────────────────────────────

test("packages: each bag's state in words, its packing page, which one is here", () => {
  const pk = (bagCode: string, status: PackageSummary["status"], cardCount: number, doneCount: number, trackingNumber: string | null = null): PackageSummary =>
    ({ bagId: `id-${bagCode}`, bagCode, tierName: bagCode.endsWith("G") ? "Gold" : "Platinum", cardCount, doneCount, status, trackingNumber });
  assert.deepEqual(packageStatus(pk("X", "none", 4, 3)), { text: "3 of 4 done", tone: "work" });
  assert.deepEqual(packageStatus(pk("X", "none", 4, 4)), { text: "Ready to pack", tone: "ready" });
  assert.deepEqual(packageStatus(pk("X", "claimed", 4, 4)), { text: "Label being bought", tone: "label" });
  assert.deepEqual(packageStatus(pk("X", "purchased", 4, 4)), { text: "Label bought, not shipped", tone: "label" });
  assert.deepEqual(packageStatus(pk("X", "shipped", 4, 4)), { text: "Shipped", tone: "done" });
  assert.deepEqual(packageStatus(pk("X", "delivered", 4, 4)), { text: "Delivered", tone: "done" });
  assert.deepEqual(packageStatus(pk("X", "none", 0, 0)), { text: "0 of 0 done", tone: "work" });

  const list = [pk("CD-2549-G", "shipped", 4, 4, "9400222"), pk("CD-2549-P", "none", 3, 3)];
  const rows = packageRows(list, "id-CD-2549-P");
  assert.deepEqual(rows.map((r) => [r.bagCode, r.status.text, r.trackingNumber, r.href, r.here]), [
    ["CD-2549-G", "Shipped", "9400222", "/admin/receiving/pack/CD-2549-G", false],
    ["CD-2549-P", "Ready to pack", null, "/admin/receiving/pack/CD-2549-P", true],
  ]);
  assert.equal(packagesHeadline(list), "1 of 2 packages shipped");
  assert.equal(packagesHeadline([pk("A", "delivered", 1, 1)]), "1 of 1 package shipped");
});

test("the packing page's address: the Bag ID upper case, any case typed", () => {
  assert.equal(packCodePath("cd-2549-p"), "/admin/receiving/pack/CD-2549-P");
  assert.equal(packCodePath(" CD-2549-G "), "/admin/receiving/pack/CD-2549-G");
});

test("packages paid for (orders.return_shipments_charged, NULL = one) and a refunded order's check", async () => {
  const pv = await import("@/lib/intake/packing-view");
  assert.equal(pv.packagesPaidFor({ return_shipments_charged: 3, shipping_cents: 3000 }), 3);
  assert.equal(pv.packagesPaidFor({ return_shipments_charged: null, shipping_cents: 1200 }), 1, "NULL: one package, as before per-tier shipping");
  assert.equal(pv.packagesPaidFor({ shipping_cents: 1200 }), 1, "before the migration");
  assert.equal(pv.packagesPaidFor({ return_shipments_charged: null, shipping_cents: 0 }), null, "no shipping paid (drop-off, entered by hand)");
  assert.deepEqual([1, 2, null].map((n) => pv.packagesPaidText(n)), ["1 package paid for", "2 packages paid for", "No return shipping paid"]);

  const at = (kind: LocationRef["kind"] | null) => (kind ? { id: "l", code: "LOC-X", name: "CLAMP 01", kind } as LocationRef : null);
  const c = (kind: LocationRef["kind"] | null, status: ShipCheckCard["status"]) => ({ location: at(kind), status }) as ShipCheckCard;
  assert.deepEqual(pv.refundedCheckSummary({ cards: [c(null, "refunded"), c(null, "not_done")] }), { ok: true, text: "All 2 in the bag" });
  assert.deepEqual(pv.refundedCheckSummary({ cards: [c(null, "refunded"), c("station", "not_done")] }), { ok: false, text: "1 of 2 in the bag" });
  assert.deepEqual(pv.refundedCheckSummary({ cards: [] }), { ok: false, text: "No card in this bag" });
});

// ─── Several tiers, shipped at different times (owner, Dec 7 2026) ─────

test("the order page's bag rows: which tiers went, the packages, the whole-order label's cover", async () => {
  const pv = await import("@/lib/intake/packing-view");
  type Row = Parameters<typeof pv.tierShipSummary>[0][number] & Pick<import("@/lib/intake/shipping/types").OrderBagLabel, "packageBags">;
  const ship = (status: BagShipment["status"], over: Partial<BagShipment> = {}) =>
    ({ status, shippedAt: null, deliveredAt: null, packageId: null, ...over }) as BagShipment;
  const orderLabel = (over: Partial<NonNullable<Row["orderLabel"]>> = {}): NonNullable<Row["orderLabel"]> => ({
    labelUrl: "https://shippo.example/label.pdf", trackingNumber: "9400111", trackingUrl: null, carrier: "USPS", service: "Priority Mail",
    boughtAt: "2026-11-28T17:00:00Z", deliveredAt: null, status: "shipped", ...over,
  });
  const row = (bagCode: string, tierName: string, over: Partial<Row> = {}): Row =>
    ({ bagId: `id-${bagCode}`, bagCode, tierName, shipment: null, orderLabel: null, packageBags: [], ...over });

  assert.equal(pv.dayText("2026-11-28T17:00:00Z"), "Sat, Nov 28");
  assert.equal(pv.dayText("2026-12-06T03:00:00Z"), "Sat, Dec 5", "a New York day");
  assert.equal(pv.dayText(null), null);
  assert.equal(pv.dayText("not a date"), null);

  // CD-2383: the whole-order label took Silver (delivered); Bronze, finished later, is still here; the order reads Delivered
  const silver = row("CD-2383-S", "Silver", { orderLabel: orderLabel({ deliveredAt: "2026-12-06T18:00:00Z", status: "delivered" }) });
  const bronze = row("CD-2383-B", "Bronze");
  assert.equal(pv.bagRowSent(silver), true, "in the whole-order label's package: gone");
  assert.equal(pv.bagRowSent(bronze), false);
  assert.equal(pv.bagRowSent(row("X", "Gold", { shipment: ship("purchased") })), false, "a label bought, not shipped");
  assert.equal(pv.bagRowSent(row("X", "Gold", { shipment: ship("delivered") })), true);

  const split = pv.tierShipSummary([silver, bronze], "delivered");
  assert.deepEqual(split, {
    shipped: ["Silver CD-2383-S (Sat, Nov 28, delivered Sun, Dec 6)"],
    notShipped: ["Bronze CD-2383-B"],
    warning: "This order shows Delivered, but bag CD-2383-B hasn't shipped yet.",
    text: "This order shows Delivered, but bag CD-2383-B hasn't shipped yet. Shipped: Silver CD-2383-S (Sat, Nov 28, delivered Sun, Dec 6). Not shipped yet: Bronze CD-2383-B.",
  });
  // Completed (Bronze's label bought, not shipped): no warning; a bag of its own label shipped
  const own = pv.tierShipSummary([row("A-S", "Silver", { shipment: ship("shipped", { shippedAt: "2026-12-01T15:00:00Z" }) }), row("A-B", "Bronze", { shipment: ship("purchased") })], "completed");
  assert.equal(own?.warning, null);
  assert.equal(own?.text, "Shipped: Silver A-S (Tue, Dec 1). Not shipped yet: Bronze A-B (label bought, not shipped).");
  // Shipped Back, two bags still here, none gone: the warning names both
  assert.equal(
    pv.tierShipSummary([row("B-S", "Silver"), row("B-B", "Bronze")], "shipped_back")?.warning,
    "This order shows Shipped Back, but bags B-S + B-B haven't shipped yet.",
  );
  assert.equal(pv.tierShipSummary([row("C-S", "Silver"), row("C-B", "Bronze")], "completed"), null, "nothing gone, nothing claimed: no summary");
  assert.equal(pv.tierShipSummary([silver, row("C-B", "Bronze", { shipment: ship("shipped") })], "shipped_back"), null, "every bag gone");
  assert.equal(pv.tierShipSummary([bronze], "delivered"), null, "one bag: its row says it all");

  // Packages: bags shipped together count once; so do the bags in the whole-order label's package
  assert.deepEqual(pv.bagRowPackages([silver, bronze]), { sent: 1, total: 2, combined: false });
  const both = [row("D-S", "Silver", { orderLabel: orderLabel() }), row("D-G", "Gold", { orderLabel: orderLabel() }), row("D-B", "Bronze")];
  assert.deepEqual(pv.bagRowPackages(both), { sent: 1, total: 2, combined: true });
  const together = [
    row("E-S", "Silver", { shipment: ship("shipped", { packageId: "p1" }), packageBags: [{ bagId: "id-E-B", bagCode: "E-B", tierName: "Bronze" }] }),
    row("E-B", "Bronze", { shipment: ship("shipped", { packageId: "p1" }), packageBags: [{ bagId: "id-E-S", bagCode: "E-S", tierName: "Silver" }] }),
  ];
  assert.deepEqual(pv.bagRowPackages(together), { sent: 1, total: 1, combined: true });

  assert.equal(pv.orderLabelPackageText([]), "In the package of the order's return label");
  assert.equal(pv.orderLabelPackageText(["D-G"]), "In the package of the order's return label, with bag D-G");
  assert.equal(pv.orderLabelPackageText(["D-G", "D-P"]), "In the package of the order's return label, with bags D-G + D-P");
  assert.equal(pv.orderLabelCoverText(["CD-2383-S"], ["CD-2383-B"]), "Covers bag CD-2383-S only. Bag CD-2383-B ships with its own label below.");
  assert.equal(pv.orderLabelCoverText(["A", "B"], ["C", "D"]), "Covers bags A + B only. Bags C + D ship with their own labels below.");
  assert.equal(pv.orderLabelCoverText([], ["A", "B"]), "None of the bags below went in this label's package. Bags A + B ship with their own labels below.");

  // Ship together: the ticked bags are every bag still to ship (the rest gone): the order's last package
  assert.equal(pv.isLastPackage([row("F-G", "Gold"), row("F-S", "Silver")], ["id-F-G", "id-F-S"]), true);
  assert.equal(pv.isLastPackage([row("F-G", "Gold"), row("F-S", "Silver"), silver], ["id-F-G", "id-F-S"]), true, "the other bag went with the whole-order label");
  assert.equal(pv.isLastPackage([row("F-G", "Gold"), row("F-S", "Silver"), bronze], ["id-F-G", "id-F-S"]), false, "Bronze still to ship");
  assert.equal(pv.isLastPackage([row("F-G", "Gold"), row("F-S", "Silver"), row("F-B", "Bronze", { shipment: ship("purchased") })], ["id-F-G", "id-F-S"]), false, "a label bought, not shipped yet");
  assert.equal(pv.isLastPackage([row("F-G", "Gold")], ["id-F-G"]), false, "one bag is not one label for several");
  assert.match(pv.lastPackageNote("pat@example.com"), /Shipped Back with this label's tracking number, and emails the customer the tracking \(pat@example\.com\)\.$/);
  assert.match(pv.lastPackageNote(null), /no email address/);
});
