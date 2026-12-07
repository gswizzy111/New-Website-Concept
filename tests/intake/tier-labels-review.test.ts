/**
 * The review fixes to per-tier return labels against a whole-order label
 * (CD-2383, owner, Dec 7 2026), the shipping engine (lib/intake/shipping)
 * against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs)
 * with a fake Shippo (no label is ever bought) and Resend caught at fetch.
 *
 * Covers:
 *  a. buyBagLabel sets a Shipped Back / Delivered order back to Completed (for
 *     a bag the order's label didn't take) only once its claim is in and the
 *     order's label re-checked: a claim refused there leaves the order as it
 *     was. (A purchase Shippo refuses after it leaves the claim 'failed', and
 *     the tracking check then never ships the order again from the old label:
 *     ship-queue-tiers.test.ts, "tracking check: ...".)
 *  b. Only the system's own "Return label purchased — ..." line is when the
 *     order's label was bought: a staff checkpoint named "Return label
 *     purchased" never moves it (readOrderLabelTimes, the packing pages, the
 *     ship queue, the tracking check).
 *  c. DO NOT WORK cards: when the order's label took some bags they went home
 *     in it, so a later bag's package takes none (no listing, no hold for one
 *     out of its bag, not in its insurance share, not in its email).
 *  d. "Buy another return label" on the order page for the order's label while
 *     a bag has its own live label: 409 before anything is set aside.
 *  e. syncBagDeliveries keeps an order with a bag's package still on its way
 *     out of the orders.tracking_number pass (bagOrderIds).
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ShippoPort } from "@/lib/intake/shipping/bag-label";
import type { TrackPort } from "@/lib/intake/shipping/ship-scan";
import type { TrackEvent, TrackInfo } from "@/lib/intake/shipping/ship-scan-rules";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
let svc: typeof import("@/lib/intake/shipping/bag-shipments");
let orderSvc: typeof import("@/lib/intake/shipping/order-label");
let queue: typeof import("@/lib/intake/shipping/ship-queue");
let scan: typeof import("@/lib/intake/shipping/ship-scan");
let syncDelivered: typeof import("@/lib/sync-delivered");
const sent: { to: unknown; subject: string; html: string }[] = [];
/** Every status the orders table was set to, in order (PATCH /orders with a status). */
const statusWrites: { orderId: string; status: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders: each Delivered with a whole-order label that took the bag finished before it
const SPLIT = id(101); // CD-2383: Silver done before the label, Bronze after; bought: the timeline line
const REC = id(102); // CD-2390: Gold before, Silver after; bought: the label's record row (no bag)
const DNG = id(103); // CD-2400: Silver before, Bronze after, and a DO NOT WORK bag; round-trip insurance $600
// Bags
const X_S = id(201), X_B = id(202), R_G = id(203), R_S = id(204), D_S = id(205), D_B = id(206), D_X = id(207);
const CLAMP = id(301);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };
const labelOf = (num: string) => `https://shippo.test/order-page-${num}.pdf`;
/** When the order page bought each whole-order label (Sat, Nov 28 2026, 11:00 New York). */
const T = "2026-11-28T16:00:00.000Z";
const BEFORE_T = "2026-11-20T15:00:00+00:00";
const AFTER_T = "2026-12-03T15:00:00+00:00";
const DELIVERED_AT = "2026-12-01T18:00:00.000Z";
const NOW = new Date("2026-12-07T17:00:00Z");

const ORDER_LABEL_ERROR = "This order's return label was already bought on the order page. It covers the whole order, so this bag doesn't need its own.";
const REPLACE_REFUSED = "A bag of this order has its own return label, so the order's label isn't replaced from here. Nothing was bought or changed.";

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  shipping_cents: 3000, return_shipments_charged: null, return_ship_mode: "separate", admin_notes: null, created_at: "2026-11-01T15:00:00+00:00",
  // The order page's whole-order label as that page leaves it, Delivered since
  status: "delivered", return_label_url: labelOf(num), tracking_number: `9400${num.slice(-4)}`,
  outbound_tracking_number: `9400${num.slice(-4)}`, outbound_carrier: "USPS", outbound_service_level: "Priority Mail",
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
const later = { completed_at: AFTER_T };
let eventN = 0;
/** The system's own line when the order page buys the label (order-label.ts saveOnOrder; the old site writes it too). */
const bought = (oid: string, num: string): Row => ({
  id: id(700 + ++eventN), order_id: oid, event_type: "status_updated", is_customer_visible: true, created_by: "gavin", created_at: T,
  description: `Return label purchased — marked Shipped Back. Tracking: 9400${num.slice(-4)}`,
});
const deliveredLine = (oid: string): Row => ({
  id: id(700 + ++eventN), order_id: oid, event_type: "status_updated", is_customer_visible: true, created_by: "system", created_at: DELIVERED_AT,
  description: "Marked Delivered — confirmed via Shippo transaction tracking.",
});
/** A staff checkpoint from the order page's preset list (app/admin/orders/[id]/checkpoint-adder.tsx), named exactly so. */
const checkpoint = (oid: string, at: string): Row => ({
  id: id(700 + ++eventN), order_id: oid, event_type: "checkpoint", is_customer_visible: false, created_by: "sam", created_at: at,
  description: "Return label purchased",
});

function seed() {
  cardN = 0;
  eventN = 0;
  mock.store.load({
    tables: {
      orders: [
        order(SPLIT, "CD-2383"),
        order(REC, "CD-2390"),
        order(DNG, "CD-2400", { insurance_type: "round_trip", insurance_declared_value_cents: 60000 }),
      ],
      tier_bags: [
        bag(X_S, SPLIT, "CD-2383-S", "expedited"), bag(X_B, SPLIT, "CD-2383-B", "regular"),
        bag(R_G, REC, "CD-2390-G", "premium"), bag(R_S, REC, "CD-2390-S", "expedited"),
        bag(D_S, DNG, "CD-2400-S", "expedited"), bag(D_B, DNG, "CD-2400-B", "regular"),
        { ...bag(D_X, DNG, "CD-2400-X", "dng"), due_date: null, due_status: "pending", turnaround_days: null },
      ],
      cards: [
        card(SPLIT, X_S, "Charizard"), card(SPLIT, X_B, "Pikachu", later),
        card(REC, R_G, "Mewtwo"), card(REC, R_S, "Gengar", later),
        card(DNG, D_S, "Venusaur", { estimated_value_cents: 35000 }),
        card(DNG, D_B, "Eevee", { ...later, estimated_value_cents: 10000 }),
        // DO NOT WORK: never worked on, goes back as it is
        card(DNG, D_X, "Mew", { tier: "dng", completed: false, completed_at: null, estimated_value_cents: 5000 }),
      ],
      order_events: [
        bought(SPLIT, "CD-2383"), deliveredLine(SPLIT),
        deliveredLine(REC),
        bought(DNG, "CD-2400"), deliveredLine(DNG),
      ],
      locations: [
        { id: CLAMP, code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, stage: "Clamp Work", capacity: 1, sort: 10, active: true, created_at: "2026-11-24T00:00:00+00:00" },
      ],
      card_moves: [],
      bag_shipments: [
        // REC's label: its record (the order page's row with no bag)
        {
          id: id(501), bag_id: null, order_id: REC, status: "shipped", label_url: labelOf("CD-2390"), tracking_number: "94002390", order_label: false,
          carrier: "USPS", service: "Priority Mail", claimed_at: T, purchased_at: T, shipped_at: T, created_by: "gavin",
        },
      ],
      restoration_settings: [
        { tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 },
        { tier: "expedited", display_name: "Silver", turnaround_min_days: 25, turnaround_max_days: 30 },
        { tier: "regular", display_name: "Bronze", turnaround_min_days: 45, turnaround_max_days: 60 },
      ],
      business_holidays: [],
      store_config: [],
    },
  });
}

/** A stand-in for Shippo: Priority Mail $9.85 and Ground Advantage $5.10; labels numbered 1, 2, ...; every call counted. */
function fakeShippo() {
  const calls = { shipments: 0, transactions: [] as Row[] };
  let labels = 0;
  const port: ShippoPort = {
    async createShipment() {
      calls.shipments++;
      return {
        rates: [
          { objectId: `rate_priority_${calls.shipments}`, provider: "USPS", amount: "9.85", currency: "USD", estimatedDays: 2, servicelevel: { name: "Priority Mail", token: "usps_priority" } },
          { objectId: `rate_ground_${calls.shipments}`, provider: "USPS", amount: "5.10", currency: "USD", estimatedDays: 5, servicelevel: { name: "Ground Advantage", token: "usps_ground_advantage" } },
        ],
      };
    },
    async createTransaction(body) {
      calls.transactions.push(body);
      labels++;
      return {
        httpStatus: 201,
        body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400TR${labels}`, tracking_url_provider: `https://tools.usps.com/track?n=${labels}`, object_id: `tx_${labels}` },
      };
    },
    async rateInfo(rateId) {
      const priority = rateId.includes("priority");
      return { provider: "USPS", service: priority ? "Priority Mail" : "Ground Advantage", amount: priority ? "9.85" : "5.10" };
    },
  };
  return { port, calls, touched: () => calls.shipments + calls.transactions.length };
}

/** A client whose matching requests are answered with an injected database error. */
function clientWith(rules: { method: string; table: string }[]): SupabaseClient {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (rules.some((r) => r.method === method && new URL(url).pathname.endsWith(`/rest/v1/${r.table}`))) {
      return new Response(JSON.stringify({ code: "XX000", message: "injected failure", details: null, hint: null }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    return globalThis.fetch(input, init);
  };
  return createClient(mock.url, "service-role-test-key", { auth: { persistSession: false }, global: { fetch: wrapped as typeof fetch } });
}

// Shippo's tracking, stubbed: every package delivered
const ev = (status: string, details: string, date: string): TrackEvent => ({ status, details, date });
const tracked: string[] = [];
const track: TrackPort = async (n) => {
  tracked.push(n);
  const latest = ev("DELIVERED", "Delivered, In/At Mailbox", "2026-12-01T22:00:00Z");
  return { status: latest, history: [ev("TRANSIT", "Accepted at USPS Origin Facility", "2026-11-28T20:12:00Z"), latest] } satisfies TrackInfo;
};
const runScan = () => scan.syncShippedFromTracking(admin, { limit: 100, concurrency: 2, budgetMs: 30_000 }, { track, now: () => NOW, preview: false });

const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const shipmentsOf = (bagId: string) => mock.store.table("bag_shipments").filter((s) => s.bag_id === bagId);
const liveOf = (bagId: string) => shipmentsOf(bagId).find((s) => ["claimed", "purchased", "shipped", "delivered"].includes(s.status as string));
const eventsOf = (oid: string, type?: string) => mock.store.table("order_events").filter((e) => e.order_id === oid && (!type || e.event_type === type));
const setCard = (name: string, patch: Row) => Object.assign(mock.store.table("cards").find((c) => c.card_name === name)!, patch);
const dropEvents = (oid: string, prefix: string) => {
  const rows = mock.store.table("order_events");
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].order_id === oid && String(rows[i].description).startsWith(prefix)) rows.splice(i, 1);
};
const opts = (port: ShippoPort) => ({ shippo: port, preview: false, now: () => NOW });
/** An order exactly as it is: its row, its shipments, its timeline. */
const snapshot = (oid: string) => JSON.stringify({
  order: orderRow(oid), shipments: mock.store.table("bag_shipments").filter((s) => s.order_id === oid), events: eventsOf(oid),
});
const ITS = "It(?:'|&#39;|&#x27;|&apos;)s";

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
    if ((init?.method ?? "GET").toUpperCase() === "PATCH" && new URL(url).pathname.endsWith("/rest/v1/orders")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Row;
      const orderId = /id=eq\.([0-9a-f-]+)/.exec(decodeURIComponent(url))?.[1] ?? "?";
      if (typeof body.status === "string") statusWrites.push({ orderId, status: body.status });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  svc = await import("@/lib/intake/shipping/bag-shipments");
  orderSvc = await import("@/lib/intake/shipping/order-label");
  queue = await import("@/lib/intake/shipping/ship-queue");
  scan = await import("@/lib/intake/shipping/ship-scan");
  syncDelivered = await import("@/lib/sync-delivered");
});

beforeEach(() => {
  seed();
  sent.length = 0;
  statusWrites.length = 0;
  tracked.length = 0;
  mock.store.missingTables.clear();
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── a. The order set back to Completed only after the bag's claim ─────────

test("a. a bag label refused at its claim (the order page buying the order's label, a failed insert) leaves a Delivered order as it was", async () => {
  const before = snapshot(SPLIT);
  // The order page is buying the order's label right now (its claim: a row with no bag)
  mock.store.table("bag_shipments").push({ id: id(601), bag_id: null, order_id: SPLIT, status: "claimed", order_label: false, claimed_at: NOW.toISOString(), created_by: "sam" });
  const withClaim = snapshot(SPLIT);
  const shippo = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(shippo.port));
  assert.ok(!r.ok && r.status === 409 && r.body.inProgress === true, JSON.stringify(r.body));
  assert.equal(r.body.error, "A return label for the whole order is being bought on the order page right now. Reload in a moment: that label covers every bag.");
  // Its own claim taken back, the order never set back to Completed (no status write, no staff line)
  assert.equal(snapshot(SPLIT), withClaim);
  assert.equal(statusWrites.length, 0, JSON.stringify(statusWrites));
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["delivered", "94002383"]);
  assert.equal(eventsOf(SPLIT).some((e) => String(e.description).startsWith("Order set back to Completed")), false);
  assert.equal(shippo.touched(), 0);

  // The claim itself fails to save: the same
  mock.store.table("bag_shipments").splice(mock.store.table("bag_shipments").findIndex((s) => s.id === id(601)), 1);
  assert.equal(snapshot(SPLIT), before);
  const broken = clientWith([{ method: "POST", table: "bag_shipments" }]);
  const f = await svc.buyBagLabel(broken, { bagId: X_B, by: "gavin" }, opts(shippo.port));
  assert.ok(!f.ok && f.status === 500);
  assert.equal(f.body.error, "Couldn't start the purchase (injected failure). Nothing was bought.");
  assert.equal(snapshot(SPLIT), before);
  assert.equal(statusWrites.length, 0, JSON.stringify(statusWrites));
  assert.equal(shippo.touched(), 0);
  assert.equal(sent.length, 0);

  // Once the claim is in and checked: set back to Completed, then bought
  const ok = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(shippo.port));
  assert.ok(ok.ok, JSON.stringify(ok.body));
  assert.deepEqual(statusWrites.map((w) => w.status), ["completed"]);
  assert.deepEqual([orderRow(SPLIT).status, liveOf(X_B)!.status], ["completed", "purchased"]);
});

// ─── b. Only the system's own line is when the label was bought ────────────

test("b. a staff checkpoint \"Return label purchased\" added after the bag was finished doesn't move when the label was bought", async () => {
  mock.store.table("order_events").push(checkpoint(SPLIT, "2026-12-05T15:00:00.000Z"));
  const times = await svc.readOrderLabelTimes(admin, { id: SPLIT, return_label_url: labelOf("CD-2383") });
  assert.equal(Date.parse(times.boughtAt!), Date.parse(T));
  assert.equal(times.trackingNumber, "94002383", "the tracking from the system's line, not the checkpoint");
  assert.equal(Date.parse(times.deliveredAt!), Date.parse(DELIVERED_AT));

  // The packing pages: the label took Silver only; Bronze needs its own
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.deepEqual(rs.orderLabelBagIds, [X_S]);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next]), [["CD-2383-S", "blocked"], ["CD-2383-B", "buy"]]);
  assert.match(rs.bags[1].outsideOrderLabel ?? "", /^Not shipped yet\. The order's return label was bought on Sat, Nov 28 \(it took bag CD-2383-S\)/);
  // The ship queue agrees
  const q = await queue.loadShipQueueBags(admin, { now: () => NOW });
  const b = q.bags.find((x) => x.bagCode === "CD-2383-B");
  assert.deepEqual([b?.outsideOrderLabel, b?.finished], [true, true]);
  assert.equal(q.bags.some((x) => x.bagCode === "CD-2383-S"), false);
  // And the label is bought for Bronze
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(fakeShippo().port));
  assert.ok(r.ok, JSON.stringify(r.body));
});

test("b. tracking check: a checkpoint \"Return label purchased\" after a failed bag purchase never makes the old label ship the order again", async () => {
  // As a Bronze purchase Shippo refused leaves it: the order back to Completed, its claim 'failed' (Dec 4); a checkpoint after (Dec 5)
  Object.assign(orderRow(SPLIT), { status: "completed", tracking_number: null });
  mock.store.table("bag_shipments").push({
    id: id(602), bag_id: X_B, order_id: SPLIT, status: "failed", order_label: false, claimed_at: "2026-12-04T15:00:00.000Z",
    created_by: "gavin", error: "The address is invalid",
  });
  mock.store.table("order_events").push(checkpoint(SPLIT, "2026-12-05T15:00:00.000Z"));
  const res = await runScan();
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(tracked.includes("94002383"), false, "the order page's label isn't checked");
  assert.equal(res.shipped.includes("CD-2383"), false, JSON.stringify(res.shipped));
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["completed", null]);
  assert.equal(sent.length, 0, "no shipped email again");
  assert.equal(eventsOf(SPLIT).some((e) => e.event_type === "shipped_by_tracking"), false);
});

test("b. a checkpoint alone isn't when the label was bought: not known, so the label covers every bag (pages, queue, purchase and typed-in tracking agree)", async () => {
  dropEvents(SPLIT, "Return label purchased");
  // Before Bronze was finished: as a purchase time it would say the label took only Silver
  mock.store.table("order_events").push(checkpoint(SPLIT, "2026-11-30T15:00:00.000Z"));
  const times = await svc.readOrderLabelTimes(admin, { id: SPLIT, return_label_url: labelOf("CD-2383") });
  assert.deepEqual([times.boughtAt, times.trackingNumber], [null, null]);
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.equal(rs.orderLabelBagIds, null);
  assert.deepEqual(rs.bags.map((b) => [b.next, b.blocked, b.outsideOrderLabel]), [["blocked", ORDER_LABEL_ERROR, null], ["blocked", ORDER_LABEL_ERROR, null]]);
  const q = await queue.loadShipQueueBags(admin, { now: () => NOW });
  assert.equal(q.bags.some((x) => x.bagCode.startsWith("CD-2383")), false);
  const before = snapshot(SPLIT);
  const shippo = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(shippo.port));
  assert.ok(!r.ok && r.status === 409 && r.body.error === ORDER_LABEL_ERROR);
  const m = await svc.recordManualShipment(admin, { bagId: X_B, by: "gavin", carrier: "USPS", trackingNumber: "9400111111111111111111" }, { preview: false });
  assert.ok(!m.ok && m.status === 409 && m.body.error === ORDER_LABEL_ERROR);
  assert.equal(snapshot(SPLIT), before);
  assert.equal(shippo.touched(), 0);
});

// ─── c. DO NOT WORK cards went home in the order's label ───────────────────

test("c. DO NOT WORK cards: the order's label took a bag, so the later bag's package takes none (not listed, not held, not insured, not emailed)", async () => {
  // The DO NOT WORK card is even out of its bag: it went home already, so it holds nothing
  setCard("Mew", { location_id: CLAMP, located_at: "2026-11-25T15:00:00Z" });
  const page = await svc.loadPacking(admin, D_B);
  assert.ok(page.ok, JSON.stringify(page.body));
  if (!page.ok) return;
  assert.deepEqual([page.body.next, page.body.canBuy, page.body.blocked], ["buy", true, null]);
  assert.deepEqual([page.body.dngCards, page.body.dngNote], [undefined, undefined]);
  assert.match(page.body.outsideOrderLabel ?? "", /it took bag CD-2400-S/);
  const rs = await svc.loadOrderReturnShipping(admin, DNG);
  assert.deepEqual(rs.orderLabelBagIds, [D_S]);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next]), [["CD-2400-S", "blocked"], ["CD-2400-B", "buy"]], "the X bag is no package");

  // Its label: Bronze's share of the $600 round trip is its own card's ($100 of $500), not with the DNG card's $50
  const shippo = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: D_B, by: "gavin" }, opts(shippo.port));
  assert.ok(r.ok, JSON.stringify(r.body));
  assert.deepEqual((shippo.calls.transactions[0] as { extra?: unknown }).extra, { insurance: { amount: "120.00", currency: "USD", provider: "SHIPPO", content: "Trading cards" } });
  assert.equal(liveOf(D_B)!.insurance_cents, 12000);
  assert.equal(shipmentsOf(D_X).length, 0, "no label for the X bag");

  const s = await svc.markBagShipped(admin, { bagId: D_B, by: "gavin" }, { preview: false });
  assert.ok(s.ok && s.body.emailed && s.body.orderShipped, JSON.stringify(s.body));
  assert.deepEqual([orderRow(DNG).status, orderRow(DNG).tracking_number], ["shipped_back", "9400TR1"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, new RegExp(`This package has 1 of your cards: Eevee\\. ${ITS} the last package of your order\\.`));
  assert.doesNotMatch(sent[0].html, /Mew/);
});

test("c. DO NOT WORK cards: the later bag's typed-in tracking names only its own cards", async () => {
  const r = await svc.recordManualShipment(admin, { bagId: D_B, by: "gavin", carrier: "USPS", trackingNumber: "9400333333333333333333" }, { preview: false });
  assert.ok(r.ok && r.body.orderShipped, JSON.stringify(r.body));
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, new RegExp(`This package has 1 of your cards: Eevee\\. ${ITS} the last package of your order\\.`));
  assert.doesNotMatch(sent[0].html, /Mew/);
  assert.deepEqual(eventsOf(DNG, "bag_shipped").map((e) => e.description), ["Return package shipped with 1 of your cards (Eevee). Tracking: 9400333333333333333333"]);
});

// ─── d. "Buy another return label" for the order's label, a bag label live ──

/** The order page's "Buy another return label" for the order's label (the package came back). */
const replaceOrderLabel = (oid: string, num: string, port: ShippoPort) => orderSvc.buyOrderReturnLabel(admin, {
  orderId: oid, by: "gavin", body: { rateObjectId: "rate_priority_9", replace: { labelUrl: labelOf(num), reason: "came_back" } },
}, { shippo: port, preview: false, now: () => NOW });

test("d. Buy another return label for the order's label while a bag has its own live label: 409 before anything is set aside", async () => {
  // Bronze bought its own label (the order back to Completed): the order's label is only Silver's package now
  const shippo = fakeShippo();
  assert.ok((await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(shippo.port))).ok);
  const before = snapshot(SPLIT);
  const writes = statusWrites.length;
  const r = await replaceOrderLabel(SPLIT, "CD-2383", shippo.port);
  assert.deepEqual(r, { status: 409, body: { error: REPLACE_REFUSED } });
  // Nothing set aside: the order's fields, Bronze's label, no record or claim row left, no line, nothing bought
  assert.equal(snapshot(SPLIT), before);
  assert.equal(statusWrites.length, writes);
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).return_label_url, orderRow(SPLIT).outbound_tracking_number], ["completed", labelOf("CD-2383"), "94002383"]);
  assert.deepEqual(mock.store.table("bag_shipments").filter((s) => s.order_id === SPLIT).map((s) => [s.bag_id, s.status]), [[X_B, "purchased"]]);
  assert.equal(eventsOf(SPLIT, "return_label_replaced").length, 0);
  assert.equal(shippo.calls.transactions.length, 1, "only Bronze's label");

  // Shipped (the order Shipped Back with Bronze's tracking): still refused, still nothing changed
  assert.ok((await svc.markBagShipped(admin, { bagId: X_B, by: "gavin" }, { preview: false })).ok);
  const shipped = snapshot(SPLIT);
  assert.deepEqual(await replaceOrderLabel(SPLIT, "CD-2383", shippo.port), { status: 409, body: { error: REPLACE_REFUSED } });
  assert.equal(snapshot(SPLIT), shipped);
  assert.equal(shippo.calls.transactions.length, 1);
});

test("d. the same with the order label's record row (it stays the current record), and with a bag shipped by typed-in tracking", async () => {
  const shippo = fakeShippo();
  const m = await svc.recordManualShipment(admin, { bagId: R_S, by: "gavin", carrier: "UPS", trackingNumber: "1Z999AA10123456784" }, { preview: false });
  assert.ok(m.ok && m.body.orderShipped, JSON.stringify(m.body));
  const before = snapshot(REC);
  assert.deepEqual(await replaceOrderLabel(REC, "CD-2390", shippo.port), { status: 409, body: { error: REPLACE_REFUSED } });
  assert.equal(snapshot(REC), before);
  assert.deepEqual(mock.store.table("bag_shipments").filter((s) => s.order_id === REC && !s.bag_id).map((s) => [s.status, s.label_url]), [["shipped", labelOf("CD-2390")]]);
  assert.deepEqual([orderRow(REC).status, orderRow(REC).tracking_number, orderRow(REC).return_label_url], ["shipped_back", "1Z999AA10123456784", labelOf("CD-2390")]);
  assert.equal(shippo.touched(), 0);
});

// ─── e. Delivered: a bag's package still on its way holds the order ────────

/** sync-delivered's restoration part (app/api/cron/sync-delivered/route.ts): the bag packages, then orders by their tracking number. */
async function cronPass(statuses: Record<string, string>) {
  const map = new Map(Object.entries(statuses));
  const bags = await svc.syncBagDeliveries(admin, map, [SPLIT], (ids) => syncDelivered.markRestorationsDelivered(admin as never, ids, { onlyFrom: ["shipped_back"] }));
  const o = orderRow(SPLIT);
  const byNumber = bags.failed ? [] : await syncDelivered.markRestorationsDelivered(admin as never,
    [o].filter((x) => !bags.bagOrderIds.has(x.id as string) && map.get(x.tracking_number as string) === "DELIVERED").map((x) => x.id as string));
  return { bags, byNumber };
}

test("e. an order whose number says delivered but a bag's package is still on its way waits for it; then goes by its number", async () => {
  // Shipped Back with the order label's number (delivered long ago); Bronze's own package still out
  Object.assign(orderRow(SPLIT), { status: "shipped_back", tracking_number: "94002383" });
  mock.store.table("bag_shipments").push({
    id: id(603), bag_id: X_B, order_id: SPLIT, status: "shipped", label_url: "https://shippo.test/bronze.pdf", tracking_number: "9400BRZ", order_label: false,
    carrier: "USPS", claimed_at: AFTER_T, purchased_at: AFTER_T, shipped_at: AFTER_T,
  });
  const first = await cronPass({ "94002383": "DELIVERED", "9400BRZ": "TRANSIT" });
  assert.deepEqual([first.bags.failed, first.bags.shipmentsDelivered, first.bags.bagOrderIds.has(SPLIT), first.bags.ordersDelivered, first.byNumber], [false, 0, true, [], []]);
  assert.equal(orderRow(SPLIT).status, "shipped_back", "not delivered while Bronze's package is out");

  const second = await cronPass({ "94002383": "DELIVERED", "9400BRZ": "DELIVERED" });
  assert.deepEqual([second.bags.shipmentsDelivered, second.bags.bagOrderIds.has(SPLIT)], [1, false], "Silver went in the order's label: not wholly bag by bag");
  assert.deepEqual(second.byNumber, ["CD-2383"]);
  assert.equal(orderRow(SPLIT).status, "delivered");
  assert.equal(liveOf(X_B)!.status, "delivered");
});

test("e. CD-2383 with Bronze's tracking typed in: held while that package is out (the order label's number delivered), delivered by its number once it arrives", async () => {
  const UPS1 = "1Z999AA10123456784";
  const m = await svc.recordManualShipment(admin, { bagId: X_B, by: "gavin", carrier: "UPS", trackingNumber: UPS1 }, { preview: false });
  assert.ok(m.ok && m.body.orderShipped, JSON.stringify(m.body));
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["shipped_back", UPS1]);

  const out = await cronPass({ "94002383": "DELIVERED", [UPS1]: "TRANSIT" });
  assert.deepEqual([out.bags.bagOrderIds.has(SPLIT), out.byNumber], [true, []]);
  assert.equal(orderRow(SPLIT).status, "shipped_back");
  const inside = await cronPass({ "94002383": "DELIVERED", [UPS1]: "DELIVERED" });
  assert.deepEqual([inside.bags.shipmentsDelivered, inside.bags.bagOrderIds.has(SPLIT), inside.byNumber], [1, false, ["CD-2383"]]);
  assert.equal(orderRow(SPLIT).status, "delivered");
});
