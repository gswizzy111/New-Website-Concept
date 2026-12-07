/**
 * Per-tier return labels against a whole-order label (CD-2383, owner, Dec 7
 * 2026), and one label for the order's last bags (owner, Dec 7 2026: "When I
 * do purchase one label for both packages, mark the entire order as shipped
 * back and input that tracking #"), the shipping engine (lib/intake/shipping)
 * against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs)
 * with a fake Shippo (no label is ever bought) and Resend caught at fetch.
 *
 * Covers: a whole-order label bought on the order page covers only the bags
 * finished when it was bought (when: its record row, else the order's
 * "Return label purchased" event; delivered: "Marked Delivered" since), a
 * bag finished later gets its own label (the order goes back to Completed,
 * then Shipped Back with that bag's tracking, the customer told it's the
 * last package), every bag finished before it / an unknown time / one bag
 * (covered, as before), a 'together' order's uncovered bag bought alone, and
 * a package of several bags that is the order's last one (shipped as it's
 * bought, the order Shipped Back) or isn't (bought only).
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ShippoPort } from "@/lib/intake/shipping/bag-label";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
let svc: typeof import("@/lib/intake/shipping/bag-shipments");
const sent: { to: unknown; subject: string; html: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders
const SPLIT = id(101); // CD-2383: a whole-order label took Silver (done), Bronze finished after; delivered
const SOLO = id(102); // one bag, whole-order label, its card finished after the label (as before: covered)
const PAIR = id(103); // two bags, both done, no labels
const TRIO = id(104); // three bags, Bronze not done
// Bags
const X_S = id(201), X_B = id(202);
const O_G = id(203);
const P_G = id(204), P_S = id(205);
const T_G = id(206), T_S = id(207), T_B = id(208);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };
const ORDER_PAGE_LABEL = "https://shippo.test/order-page.pdf";
/** When the order page bought the whole-order label (Sat, Nov 28 2026, 11:00 New York). */
const T = "2026-11-28T16:00:00.000Z";
const BEFORE_T = "2026-11-20T15:00:00+00:00";
const AFTER_T = "2026-12-03T15:00:00+00:00";
const DELIVERED_AT = "2026-12-01T18:00:00.000Z";

const ORDER_LABEL_ERROR = "This order's return label was already bought on the order page. It covers the whole order, so this bag doesn't need its own.";
const IN_ORDER_LABEL_ERROR = "This bag already went in the package of the order's return label (bought on the order page), so it doesn't need its own.";
const OUTSIDE = "Not shipped yet. The order's return label was bought on Sat, Nov 28 (it took bag CD-2383-S), before this bag was finished, so this bag needs its own label. If its cards did go in that package, don't buy another.";

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  shipping_cents: 3000, return_shipments_charged: null, return_ship_mode: "separate",
  admin_notes: null, created_at: "2026-11-01T15:00:00+00:00", ...over,
});
/** The order page's whole-order label, as that page leaves it: on the order, the order Shipped Back (here delivered since). */
const withOrderLabel = (over: Row = {}): Row => ({
  status: "delivered", return_label_url: ORDER_PAGE_LABEL, tracking_number: "9400X",
  outbound_tracking_number: "9400X", outbound_carrier: "USPS", outbound_service_level: "Priority Mail", outbound_tracking_url: "https://tools.usps.com/track?n=X",
  ...over,
});
const bag = (bid: string, oid: string, code: string, tier: string): Row => ({
  id: bid, order_id: oid, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-07", due_status: "calculated",
  turnaround_days: 15, source: "receiving", created_at: "2026-11-16T15:00:00+00:00", location_id: null,
});
let cardN = 0;
const card = (oid: string, bid: string, name: string, over: Row = {}): Row => {
  cardN++;
  return {
    id: id(1000 + cardN), order_id: oid, bag_id: bid, card_name: name, card_set: "Base Set", card_year: "1999", card_number: `${cardN}/102`,
    tier: null, status: "active", completed: true, completed_at: BEFORE_T, current_round: 1, card_seq: cardN,
    card_code: `CD-X-${String(cardN).padStart(2, "0")}`, received_at: "2026-11-16T15:00:00+00:00", awaiting_arrival: false,
    receiving_photo_urls: [], photo_urls: [], location_id: null, located_at: null, refunded_cents: 0, service_ids: [],
    slab_removal_selected: false, pregrade_selected: false, estimated_value_cents: null, ...over,
  };
};
const notDone = { completed: false, completed_at: null };
const event = (oid: string, n: number, at: string, description: string, over: Row = {}): Row => ({
  id: id(700 + n), order_id: oid, event_type: "status_updated", description, is_customer_visible: true, created_by: "gavin", created_at: at, ...over,
});
const PURCHASED_EVENT = "Return label purchased — marked Shipped Back. Tracking: 9400X";
const DELIVERED_EVENT = "Marked Delivered — confirmed via Shippo transaction tracking.";

function seed() {
  cardN = 0;
  mock.store.load({
    tables: {
      orders: [
        order(SPLIT, "CD-2383", withOrderLabel()),
        order(SOLO, "CD-2384", withOrderLabel()),
        order(PAIR, "CD-2385", { status: "completed" }),
        order(TRIO, "CD-2386"),
      ],
      tier_bags: [
        bag(X_S, SPLIT, "CD-2383-S", "expedited"), bag(X_B, SPLIT, "CD-2383-B", "regular"),
        bag(O_G, SOLO, "CD-2384-G", "premium"),
        bag(P_G, PAIR, "CD-2385-G", "premium"), bag(P_S, PAIR, "CD-2385-S", "expedited"),
        bag(T_G, TRIO, "CD-2386-G", "premium"), bag(T_S, TRIO, "CD-2386-S", "expedited"), bag(T_B, TRIO, "CD-2386-B", "regular"),
      ],
      cards: [
        // Silver done before the order page's label, Bronze after it
        card(SPLIT, X_S, "Venusaur"), card(SPLIT, X_B, "Pikachu", { completed_at: AFTER_T }),
        card(SOLO, O_G, "Gengar", { completed_at: AFTER_T }),
        card(PAIR, P_G, "Lugia"), card(PAIR, P_S, "Togepi"),
        card(TRIO, T_G, "Charizard"), card(TRIO, T_S, "Blastoise"), card(TRIO, T_B, "Eevee", notDone),
      ],
      order_events: [
        event(SPLIT, 1, T, PURCHASED_EVENT), event(SPLIT, 2, DELIVERED_AT, DELIVERED_EVENT),
        event(SOLO, 3, T, PURCHASED_EVENT),
      ],
      locations: [],
      card_moves: [],
      bag_shipments: [],
      restoration_settings: [
        { tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 },
        { tier: "expedited", display_name: "Silver", turnaround_min_days: 25, turnaround_max_days: 30 },
        { tier: "regular", display_name: "Bronze", turnaround_min_days: 45, turnaround_max_days: 60 },
      ],
      business_holidays: [],
    },
  });
}

/** A stand-in for Shippo: Priority Mail $9.85 and Ground Advantage $5.10; labels numbered 1, 2, ... */
function fakeShippo() {
  const calls = { transactions: [] as Row[] };
  let quotes = 0;
  let labels = 0;
  const port: ShippoPort = {
    async createShipment() {
      quotes++;
      return {
        rates: [
          { objectId: `rate_priority_${quotes}`, provider: "USPS", amount: "9.85", currency: "USD", estimatedDays: 2, servicelevel: { name: "Priority Mail", token: "usps_priority" } },
          { objectId: `rate_ground_${quotes}`, provider: "USPS", amount: "5.10", currency: "USD", estimatedDays: 5, servicelevel: { name: "Ground Advantage", token: "usps_ground_advantage" } },
        ],
      };
    },
    async createTransaction(body) {
      calls.transactions.push(body);
      labels++;
      return {
        httpStatus: 201,
        body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400TL${labels}`, tracking_url_provider: `https://tools.usps.com/track?n=${labels}`, object_id: `tx_${labels}` },
      };
    },
    async rateInfo(rateId) {
      const priority = rateId.includes("priority");
      return { provider: "USPS", service: priority ? "Priority Mail" : "Ground Advantage", amount: priority ? "9.85" : "5.10" };
    },
  };
  return { port, calls };
}

const shipmentsOf = (bagId: string) => mock.store.table("bag_shipments").filter((s) => s.bag_id === bagId);
const liveOf = (bagId: string) => shipmentsOf(bagId).find((s) => ["claimed", "purchased", "shipped", "delivered"].includes(s.status as string));
const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const eventsOf = (oid: string, type?: string) => mock.store.table("order_events").filter((e) => e.order_id === oid && (!type || e.event_type === type));
const setCard = (name: string, patch: Row) => Object.assign(mock.store.table("cards").find((c) => c.card_name === name)!, patch);
const dropEvents = (oid: string, prefix: string) => {
  const rows = mock.store.table("order_events");
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].order_id === oid && String(rows[i].description).startsWith(prefix)) rows.splice(i, 1);
};
const opts = (port: ShippoPort) => ({ shippo: port, preview: false });
/** "It's" as the email's HTML escapes it. */
const LAST_PACKAGE = /This package has 1 of your cards: Pikachu\. It(?:'|&#39;|&#x27;|&apos;)s the last package of your order\./;

before(async () => {
  process.env.SHIPPO_API_TOKEN ??= "shippo_test_dummy";
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: body.to, subject: body.subject, html: body.html });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("goshippo.com")) throw new Error(`a test reached Shippo: ${url}`);
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  svc = await import("@/lib/intake/shipping/bag-shipments");
});

beforeEach(() => {
  seed();
  sent.length = 0;
  mock.store.missingTables.clear();
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── A whole-order label and a bag finished after it (CD-2383) ───────────

/** The order page (and the packing pages) before the Bronze bag is bought: Silver went in the label's package, Bronze didn't. */
async function assertSplitShown() {
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.deepEqual(rs.orderLabelBagIds, [X_S]);
  assert.deepEqual(rs.orderLabel, { labelUrl: ORDER_PAGE_LABEL, trackingNumber: "9400X" });
  assert.deepEqual(rs.bags.map((b) => b.bagCode), ["CD-2383-S", "CD-2383-B"]);
  const [s, b] = rs.bags;
  assert.deepEqual(s.orderLabel, {
    labelUrl: ORDER_PAGE_LABEL, trackingNumber: "9400X", trackingUrl: "https://tools.usps.com/track?n=X", carrier: "USPS", service: "Priority Mail",
    boughtAt: s.orderLabel?.boughtAt, deliveredAt: s.orderLabel?.deliveredAt, status: "delivered",
  });
  assert.equal(Date.parse(s.orderLabel!.boughtAt!), Date.parse(T));
  assert.equal(Date.parse(s.orderLabel!.deliveredAt!), Date.parse(DELIVERED_AT));
  assert.deepEqual([s.next, s.blocked, s.outsideOrderLabel, s.shipment], ["blocked", IN_ORDER_LABEL_ERROR, null, null]);
  assert.deepEqual([b.next, b.blocked, b.orderLabel, b.outsideOrderLabel, b.shipment], ["buy", null, null, OUTSIDE, null]);

  const bp = await svc.loadPacking(admin, X_B);
  assert.ok(bp.ok, JSON.stringify(bp.body));
  if (bp.ok) assert.deepEqual([bp.body.canBuy, bp.body.next, bp.body.orderLabel, bp.body.outsideOrderLabel], [true, "buy", null, OUTSIDE]);
  const sp = await svc.loadPacking(admin, X_S);
  assert.ok(sp.ok, JSON.stringify(sp.body));
  if (sp.ok) {
    assert.deepEqual([sp.body.canBuy, sp.body.next, sp.body.blocked, sp.body.outsideOrderLabel ?? null], [false, "blocked", IN_ORDER_LABEL_ERROR, null]);
    assert.deepEqual(sp.body.orderLabel, { labelUrl: ORDER_PAGE_LABEL, trackingNumber: "9400X" });
  }
}

/** Bronze's own label: the order back to Completed (staff-only line), then Shipped Back with Bronze's tracking when it ships. */
async function buyAndShipBronze() {
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.equal(calls.transactions.length, 1);
  assert.equal((calls.transactions[0] as Row).metadata, "Bag CD-2383-B");
  assert.deepEqual([r.body.existing, r.body.orderLabel, r.body.shipment.status, r.body.shippedNow ?? null], [false, false, "purchased", null]);
  assert.deepEqual([liveOf(X_B)!.status, liveOf(X_B)!.tracking_number], ["purchased", "9400TL1"]);
  assert.equal(shipmentsOf(X_S).length, 0, "the Silver bag still has no label of its own");
  // The order is in the shop again until this package ships; the order page's label stays on it
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number, orderRow(SPLIT).return_label_url], ["completed", null, ORDER_PAGE_LABEL]);
  const reopen = eventsOf(SPLIT, "status_updated").filter((e) => String(e.description).startsWith("Order set back to Completed"));
  assert.deepEqual(reopen.map((e) => [e.description, e.is_customer_visible]), [[
    "Order set back to Completed by gavin: bag CD-2383-B wasn't finished when the order's return label was bought (it took bag CD-2383-S), so it ships with its own label now.",
    false,
  ]]);
  assert.deepEqual((reopen[0].metadata as Row).bag_ids, [X_B]);
  assert.equal(sent.length, 0, "nothing to the customer yet");

  const sb = await svc.markBagShipped(admin, { bagId: X_B, by: "gavin" }, { preview: false });
  assert.ok(sb.ok, JSON.stringify(sb.body));
  if (!sb.ok) return;
  assert.deepEqual([sb.body.emailed, sb.body.orderShipped, sb.body.orderStatus], [true, true, "shipped_back"]);
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["shipped_back", "9400TL1"]);
  assert.match(sb.body.message, /Every bag has shipped: the order is Shipped Back\./);
  assert.doesNotMatch(sb.body.message, /still to ship/);
  assert.equal(sent.length, 1, "one email: the package's, not the status email too");
  assert.match(sent[0].html, LAST_PACKAGE);
  assert.match(sent[0].html, /9400TL1/);
}

test("CD-2383: a whole-order label (its time from the order's timeline) took Silver; Bronze, finished after it, gets its own label and ships the order back", async () => {
  await assertSplitShown();
  await buyAndShipBronze();
  // Afterwards: Silver still shows the order page's label, Bronze its own
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next, !!b.orderLabel, b.shipment?.trackingNumber ?? null]), [
    ["CD-2383-S", "blocked", true, null], ["CD-2383-B", "shipped", false, "9400TL1"],
  ]);
});

test("CD-2383 with the label's record row (no timeline line): the same split, and the record's time wins over a later line", async () => {
  dropEvents(SPLIT, "Return label purchased");
  mock.store.table("bag_shipments").push({
    id: id(501), bag_id: null, order_id: SPLIT, status: "shipped", label_url: ORDER_PAGE_LABEL, tracking_number: "9400X", tracking_url: null,
    carrier: "USPS", service: "Priority Mail", cost_cents: 985, insurance_cents: null, order_label: false,
    claimed_at: "2026-11-28T15:59:30.000Z", purchased_at: T, shipped_at: T, created_by: "gavin",
  });
  await assertSplitShown();
  // A "Return label purchased" line after Bronze was finished: the record row is what says when it was bought
  mock.store.table("order_events").push(event(SPLIT, 9, "2026-12-05T15:00:00.000Z", PURCHASED_EVENT));
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.deepEqual(rs.orderLabelBagIds, [X_S]);
  await buyAndShipBronze();
});

test("every bag finished before the whole-order label: it covers both, nothing to buy (as before)", async () => {
  setCard("Pikachu", { completed_at: "2026-11-27T15:00:00+00:00" });
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.equal(rs.orderLabelBagIds, null);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next, b.blocked, b.outsideOrderLabel, b.orderLabel?.status ?? null]), [
    ["CD-2383-S", "blocked", ORDER_LABEL_ERROR, null, "delivered"], ["CD-2383-B", "blocked", ORDER_LABEL_ERROR, null, "delivered"],
  ]);
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(port));
  assert.ok(!r.ok && r.status === 409);
  assert.equal(r.body.error, ORDER_LABEL_ERROR);
  assert.deepEqual(r.body.orderLabel, { labelUrl: ORDER_PAGE_LABEL, trackingNumber: "9400X" });
  assert.equal(calls.transactions.length, 0);
  assert.equal(mock.store.table("bag_shipments").length, 0, "nothing claimed");
  assert.equal(orderRow(SPLIT).status, "delivered", "untouched");
});

test("when the whole-order label was bought isn't known (no record, no timeline line): it covers every bag (as before)", async () => {
  dropEvents(SPLIT, "Return label purchased");
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.equal(rs.orderLabelBagIds, null);
  assert.deepEqual(rs.bags.map((b) => [b.next, b.blocked, b.outsideOrderLabel]), [
    ["blocked", ORDER_LABEL_ERROR, null], ["blocked", ORDER_LABEL_ERROR, null],
  ]);
  assert.equal(rs.bags[0].orderLabel?.boughtAt, null);
  const page = await svc.loadPacking(admin, X_B);
  assert.ok(page.ok && !page.body.canBuy && page.body.blocked === ORDER_LABEL_ERROR && !page.body.outsideOrderLabel);
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(port));
  assert.ok(!r.ok && r.status === 409 && r.body.error === ORDER_LABEL_ERROR);
  assert.equal(calls.transactions.length, 0);
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["delivered", "9400X"]);
});

test("an order of one bag: the whole-order label is its label, even for a card finished after it (as before)", async () => {
  const rs = await svc.loadOrderReturnShipping(admin, SOLO);
  assert.equal(rs.orderLabelBagIds, null);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next, b.blocked, b.outsideOrderLabel, !!b.orderLabel]), [["CD-2384-G", "blocked", ORDER_LABEL_ERROR, null, true]]);
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: O_G, by: "gavin" }, opts(port));
  assert.ok(!r.ok && r.status === 409 && r.body.error === ORDER_LABEL_ERROR);
  assert.equal(calls.transactions.length, 0);
  assert.equal(orderRow(SOLO).status, "delivered");
});

test("a 'together' order with a whole-order label that took one bag: the other one is bought on its own, no split asked", async () => {
  orderRow(SPLIT).return_ship_mode = "together";
  const page = await svc.loadPacking(admin, X_B);
  assert.ok(page.ok, JSON.stringify(page.body));
  if (page.ok) {
    assert.deepEqual([page.body.canBuy, page.body.outsideOrderLabel, page.body.together?.mode, page.body.together?.waiting], [true, OUTSIDE, "together", null]);
  }
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (r.ok) assert.equal(r.body.packageBags, undefined, "this bag alone");
  assert.equal(calls.transactions.length, 1);
  assert.deepEqual([liveOf(X_B)!.status, liveOf(X_B)!.package_id ?? null, orderRow(SPLIT).status], ["purchased", null, "completed"]);
  const sb = await svc.markBagShipped(admin, { bagId: X_B, by: "gavin" }, { preview: false });
  assert.ok(sb.ok && sb.body.orderShipped);
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["shipped_back", "9400TL1"]);
});

// ─── One label for the order's last bags (owner, Dec 7 2026) ─────────────

test("one label for both bags of a two-bag order: shipped as it is bought, the order Shipped Back with its tracking, one email", async () => {
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.equal(calls.transactions.length, 1);
  assert.deepEqual([r.body.shippedNow, r.body.orderStatus, r.body.shipment.status, r.body.shipment.trackingNumber, r.body.packageBags], [
    true, "shipped_back", "shipped", "9400TL1", ["CD-2385-G", "CD-2385-S"],
  ]);
  assert.equal(r.body.message, "One label bought for bags CD-2385-G + CD-2385-S, the order's last package. The order is marked Shipped Back with tracking 9400TL1. The customer was emailed the tracking. Print the label and pack the bags together.");
  // Every package row shipped, the order Shipped Back with the label's tracking
  assert.deepEqual(mock.store.table("bag_shipments").filter((s) => s.order_id === PAIR).map((s) => [s.bag_id, s.status, s.tracking_number, s.shipped_by]).sort(), [
    [P_G, "shipped", "9400TL1", "gavin"], [P_S, "shipped", "9400TL1", "gavin"],
  ].sort());
  assert.deepEqual([orderRow(PAIR).status, orderRow(PAIR).tracking_number], ["shipped_back", "9400TL1"]);
  assert.equal(sent.length, 1, "exactly one email to the customer");
  assert.deepEqual(sent[0].to, "cd-2385@example.com");
  assert.match(sent[0].html, /Everything comes back together in this one package: all 2 of your cards \(Lugia, Togepi\)\./);
  assert.deepEqual(eventsOf(PAIR, "bag_shipped").map((e) => e.description), ["Bags CD-2385-G + CD-2385-S shipped together in one package by gavin. Tracking: 9400TL1"]);
  // The rows read shipped; a Mark shipped tap after it sends nothing
  const rs = await svc.loadOrderReturnShipping(admin, PAIR);
  assert.deepEqual(rs.bags.map((b) => b.next), ["shipped", "shipped"]);
  const again = await svc.markBagShipped(admin, { bagId: P_S, by: "sam" }, { preview: false });
  assert.ok(again.ok && again.body.alreadyShipped && !again.body.emailed && again.body.orderShipped);
  assert.equal(sent.length, 1);
});

test("one label for two of three bags while the third isn't done: bought only (Print, pack, Mark shipped), the order as it was", async () => {
  const { port } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", together: [T_S] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.equal(r.body.shippedNow, undefined);
  assert.equal(r.body.orderStatus, undefined);
  assert.equal(r.body.message, "One label bought for bags CD-2386-G + CD-2386-S. Print it, pack bags CD-2386-G + CD-2386-S in one package, then tap Mark shipped.");
  assert.deepEqual([liveOf(T_G)!.status, liveOf(T_S)!.status], ["purchased", "purchased"]);
  assert.deepEqual([orderRow(TRIO).status, orderRow(TRIO).tracking_number], ["in_progress", null]);
  assert.equal(sent.length, 0);
  assert.equal(eventsOf(TRIO, "bag_shipped").length, 0);

  // Bronze then ships on its own: the package still to Mark shipped keeps the order in the shop
  setCard("Eevee", { completed: true, completed_at: AFTER_T });
  const b = await svc.buyBagLabel(admin, { bagId: T_B, by: "gavin" }, opts(port));
  assert.ok(b.ok && !b.body.shippedNow, JSON.stringify(b.body));
  const sb = await svc.markBagShipped(admin, { bagId: T_B, by: "gavin" }, { preview: false });
  assert.ok(sb.ok && !sb.body.orderShipped);
  assert.equal(orderRow(TRIO).status, "in_progress");

  // Another label for the Gold + Silver package (never marked shipped): it is the order's last one now, so it ships
  // as it is bought, and the message still says to have Shippo refund the earlier label if it wasn't used
  const another = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", replace: { shipmentId: liveOf(T_G)!.id as string, reason: "other", note: "torn" } }, opts(port));
  assert.ok(another.ok, JSON.stringify(another.body));
  if (!another.ok) return;
  assert.deepEqual([another.body.shippedNow, another.body.orderStatus, another.body.shipment.trackingNumber], [true, "shipped_back", "9400TL3"]);
  assert.match(another.body.message, /^One label bought for bags CD-2386-G \+ CD-2386-S, the order's last package\. The order is marked Shipped Back with tracking 9400TL3\. The customer was emailed the tracking\. The earlier label was never marked shipped: if it wasn't used, ask Shippo to refund it\. Print the label and pack the bags together\.$/);
  assert.deepEqual([liveOf(T_G)!.status, liveOf(T_S)!.status], ["shipped", "shipped"]);
  assert.deepEqual([orderRow(TRIO).status, orderRow(TRIO).tracking_number], ["shipped_back", "9400TL3"]);
  assert.equal(sent.length, 2, "Bronze's email, then the package's");
});

test("one label for the last two bags after the third shipped on its own: shipped as it is bought, the order Shipped Back with its tracking", async () => {
  setCard("Eevee", { completed: true, completed_at: AFTER_T });
  const { port } = fakeShippo();
  // Bronze first, on its own
  const b = await svc.buyBagLabel(admin, { bagId: T_B, by: "gavin" }, opts(port));
  assert.ok(b.ok && !b.body.shippedNow, JSON.stringify(b.body));
  const sb = await svc.markBagShipped(admin, { bagId: T_B, by: "gavin" }, { preview: false });
  assert.ok(sb.ok && !sb.body.orderShipped);
  assert.equal(orderRow(TRIO).status, "in_progress");
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, /This package has 1 of your cards: Eevee\. Your other cards will ship separately\./);

  // Gold + Silver together: the order's last package
  const r = await svc.buyBagLabel(admin, { bagId: T_S, by: "sam", together: [T_G] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual([r.body.shippedNow, r.body.orderStatus, r.body.packageBags], [true, "shipped_back", ["CD-2386-S", "CD-2386-G"]]);
  assert.deepEqual([liveOf(T_G)!.status, liveOf(T_S)!.status, liveOf(T_B)!.status], ["shipped", "shipped", "shipped"]);
  assert.deepEqual([orderRow(TRIO).status, orderRow(TRIO).tracking_number], ["shipped_back", "9400TL2"]);
  assert.equal(sent.length, 2, "one more email, for this package");
  assert.match(sent[1].html, /This package has 2 of your cards: (Blastoise, Charizard|Charizard, Blastoise)\. It(?:'|&#39;|&#x27;|&apos;)s the last package of your order\./);
  assert.match(sent[1].html, /9400TL2/);
  assert.equal(eventsOf(TRIO, "bag_shipped").length, 2);
});
