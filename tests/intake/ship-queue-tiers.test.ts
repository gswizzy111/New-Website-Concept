/**
 * The Ship Queue and the tracking check against a whole-order label that
 * took only the bags finished when it was bought (CD-2383, owner, Dec 7
 * 2026: the order says Delivered, one tier is still in the shop), against
 * the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs)
 * with a fake Shippo (no label is ever bought) and Resend caught at fetch.
 *
 * Covers: a bag finished after the label is listed "Ready to Ship"
 * (outsideOrderLabel) though the order is Shipped Back or Delivered (when
 * the label was bought: the order's timeline line, or its record), the
 * bags the label took stay off, and so does every order the label took
 * whole (every bag done before it, an unknown time, one bag, a bag still
 * being worked on, a bag that already went); a 'together' order's later
 * bags are one entry; an order without a label lists as before; only the
 * orders that may have such a bag get their label's exact time read; the
 * bag's own label (bought, then shipped) on the queue; and the tracking
 * check never ships the order back again from the whole-order label once a
 * bag label was started after it (the purchase failed).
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
let queue: typeof import("@/lib/intake/shipping/ship-queue");
let scan: typeof import("@/lib/intake/shipping/ship-scan");
const sent: { to: unknown; subject: string; html: string }[] = [];
/** The orders whose whole-order label's exact time was read (readOrderLabelTimes' "Marked Delivered" read). */
const timed: string[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders (all paid)
const SPLIT = id(101); // CD-2383, Delivered: the label took Silver (done before it), Bronze done after; bought: the timeline line
const REC = id(102); // Shipped Back: the label took Gold, Silver done after; bought: the label's record
const COVER = id(103); // Delivered: both bags done before the label
const WORK = id(104); // Delivered: Bronze still being worked on
const UNKNOWN = id(105); // Delivered: Bronze done after, but when the label was bought isn't known
const ONE = id(106); // Delivered: one bag, done after the label
const GONE = id(107); // Delivered: Bronze done after, and it went with its own label
const TOG = id(108); // Delivered, 'together': Silver and Bronze done after the label
const PLAIN = id(109); // Completed, no label: two finished bags (as before)
const CTRL = id(110); // Completed with a whole-order label and no bag label: the tracking check ships it back
// Bags
const X_S = id(201), X_B = id(202), R_G = id(203), R_S = id(204), C_G = id(205), C_S = id(206), W_G = id(207), W_B = id(208);
const U_G = id(209), U_B = id(210), O_G = id(211), N_G = id(212), N_B = id(213), T_G = id(214), T_S = id(215), T_B = id(216);
const P_G = id(217), P_S = id(218), K_G = id(219);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };
/** When the order page bought each whole-order label (Sat, Nov 28 2026, 11:00 New York). */
const T = "2026-11-28T16:00:00.000Z";
const BEFORE_T = "2026-11-20T15:00:00+00:00";
const AFTER_T = "2026-12-03T15:00:00+00:00";
const NOW = new Date("2026-12-07T17:00:00Z");
const labelOf = (n: string) => `https://shippo.test/order-page-${n}.pdf`;
/** The packing page's sentence on CD-2383's Bronze bag (bag-shipments.ts outsideOrderLabelText). */
const OUTSIDE_SPLIT = /^Not shipped yet\. The order's return label was bought on Sat, Nov 28 \(it took bag CD-2383-S\).*needs its own label/;

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "completed", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  shipping_cents: 3000, return_shipments_charged: null, return_ship_mode: "separate",
  admin_notes: null, created_at: "2026-11-01T15:00:00+00:00", ...over,
});
/** The order page's whole-order label as that page leaves it: on the order, the order Shipped Back (here Delivered since). */
const withOrderLabel = (num: string, over: Row = {}): Row => ({
  status: "delivered", return_label_url: labelOf(num), tracking_number: `9400${num.slice(-4)}`,
  outbound_tracking_number: `9400${num.slice(-4)}`, outbound_carrier: "USPS", outbound_service_level: "Priority Mail", ...over,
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
/** The order page's timeline line when it buys the label (both sites write it). */
const bought = (oid: string, num: string): Row => ({
  id: id(700 + ++eventN), order_id: oid, event_type: "status_updated", is_customer_visible: true, created_by: "gavin", created_at: T,
  description: `Return label purchased — marked Shipped Back. Tracking: 9400${num.slice(-4)}`,
});

function seed() {
  cardN = 0;
  eventN = 0;
  mock.store.load({
    tables: {
      orders: [
        order(SPLIT, "CD-2383", withOrderLabel("CD-2383")),
        order(REC, "CD-2390", withOrderLabel("CD-2390", { status: "shipped_back" })),
        order(COVER, "CD-2391", withOrderLabel("CD-2391")),
        order(WORK, "CD-2392", withOrderLabel("CD-2392")),
        order(UNKNOWN, "CD-2393", withOrderLabel("CD-2393")),
        order(ONE, "CD-2394", withOrderLabel("CD-2394")),
        order(GONE, "CD-2395", withOrderLabel("CD-2395")),
        order(TOG, "CD-2396", withOrderLabel("CD-2396", { return_ship_mode: "together" })),
        order(PLAIN, "CD-2397"),
        order(CTRL, "CD-2398", withOrderLabel("CD-2398", { status: "completed" })),
      ],
      tier_bags: [
        bag(X_S, SPLIT, "CD-2383-S", "expedited"), bag(X_B, SPLIT, "CD-2383-B", "regular"),
        bag(R_G, REC, "CD-2390-G", "premium"), bag(R_S, REC, "CD-2390-S", "expedited"),
        bag(C_G, COVER, "CD-2391-G", "premium"), bag(C_S, COVER, "CD-2391-S", "expedited"),
        bag(W_G, WORK, "CD-2392-G", "premium"), bag(W_B, WORK, "CD-2392-B", "regular"),
        bag(U_G, UNKNOWN, "CD-2393-G", "premium"), bag(U_B, UNKNOWN, "CD-2393-B", "regular"),
        bag(O_G, ONE, "CD-2394-G", "premium"),
        bag(N_G, GONE, "CD-2395-G", "premium"), bag(N_B, GONE, "CD-2395-B", "regular"),
        bag(T_G, TOG, "CD-2396-G", "premium"), bag(T_S, TOG, "CD-2396-S", "expedited"), bag(T_B, TOG, "CD-2396-B", "regular"),
        bag(P_G, PLAIN, "CD-2397-G", "premium"), bag(P_S, PLAIN, "CD-2397-S", "expedited"),
        bag(K_G, CTRL, "CD-2398-G", "premium"),
      ],
      cards: [
        card(SPLIT, X_S, "Venusaur"), card(SPLIT, X_B, "Pikachu", later),
        card(REC, R_G, "Mewtwo"), card(REC, R_S, "Gengar", later),
        card(COVER, C_G, "Lugia"), card(COVER, C_S, "Togepi"),
        card(WORK, W_G, "Charizard"), card(WORK, W_B, "Eevee", { completed: false, completed_at: null }),
        card(UNKNOWN, U_G, "Snorlax"), card(UNKNOWN, U_B, "Ditto", later),
        card(ONE, O_G, "Mew", later),
        card(GONE, N_G, "Zapdos"), card(GONE, N_B, "Moltres", later),
        card(TOG, T_G, "Articuno"), card(TOG, T_S, "Raichu", later), card(TOG, T_B, "Jigglypuff", later),
        card(PLAIN, P_G, "Alakazam"), card(PLAIN, P_S, "Onix"),
        card(CTRL, K_G, "Machamp"),
      ],
      order_events: [
        bought(SPLIT, "CD-2383"), bought(COVER, "CD-2391"), bought(WORK, "CD-2392"), bought(ONE, "CD-2394"), bought(GONE, "CD-2395"), bought(TOG, "CD-2396"),
      ],
      locations: [],
      card_moves: [],
      bag_shipments: [
        // REC's label: its record (the order page's row with no bag)
        {
          id: id(501), bag_id: null, order_id: REC, status: "shipped", label_url: labelOf("CD-2390"), tracking_number: "94002390", order_label: false,
          claimed_at: T, purchased_at: T, shipped_at: T,
        },
        // CTRL's label, bought long ago and never marked shipped
        {
          id: id(502), bag_id: null, order_id: CTRL, status: "shipped", label_url: labelOf("CD-2398"), tracking_number: "94002398", order_label: false,
          claimed_at: T, purchased_at: T, shipped_at: T,
        },
        // GONE's Bronze went with its own label
        {
          id: id(503), bag_id: N_B, order_id: GONE, status: "delivered", label_url: "https://shippo.test/gone-bronze.pdf", tracking_number: "9400GB", order_label: false,
          claimed_at: AFTER_T, purchased_at: AFTER_T, shipped_at: AFTER_T, delivered_at: AFTER_T,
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

/** A stand-in for Shippo: Priority Mail $9.85 and Ground Advantage $5.10; labels numbered 1, 2, ... (`fail`: every purchase refused). */
function fakeShippo(behaviour: { fail?: boolean } = {}) {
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
    async createTransaction() {
      if (behaviour.fail) return { httpStatus: 200, body: { status: "ERROR", messages: [{ text: "The address is invalid" }] } };
      labels++;
      return {
        httpStatus: 201,
        body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400TQ${labels}`, tracking_url_provider: `https://tools.usps.com/track?n=${labels}`, object_id: `tx_${labels}` },
      };
    },
    async rateInfo(rateId) {
      const priority = rateId.includes("priority");
      return { provider: "USPS", service: priority ? "Priority Mail" : "Ground Advantage", amount: priority ? "9.85" : "5.10" };
    },
  };
  return port;
}

// Shippo's tracking, stubbed: every package delivered
const ev = (status: string, details: string, date: string): TrackEvent => ({ status, details, date });
const delivered = (): TrackInfo => {
  const latest = ev("DELIVERED", "Delivered, In/At Mailbox", "2026-12-01T22:00:00Z");
  return { status: latest, history: [ev("TRANSIT", "Accepted at USPS Origin Facility", "2026-11-28T20:12:00Z"), latest] };
};
const tracked: string[] = [];
const track: TrackPort = async (n) => {
  tracked.push(n);
  return delivered();
};
const runScan = () => scan.syncShippedFromTracking(admin, { limit: 100, concurrency: 2, budgetMs: 30_000 }, { track, now: () => NOW, preview: false });

const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const liveOf = (bagId: string) => mock.store.table("bag_shipments")
  .find((s) => s.bag_id === bagId && ["claimed", "purchased", "shipped", "delivered"].includes(s.status as string));
const codes = (q: Awaited<ReturnType<typeof queue.loadShipQueueBags>>) => q.bags.map((b) => b.bagCode).sort();
const find = (q: Awaited<ReturnType<typeof queue.loadShipQueueBags>>, code: string) => q.bags.find((b) => b.bagCode === code);
const opts = (port: ShippoPort) => ({ shippo: port, preview: false, now: () => NOW });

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
    const u = decodeURIComponent(url);
    if (u.includes("/rest/v1/order_events") && /description=ilike\.Marked/.test(u)) timed.push(/order_id=eq\.([0-9a-f-]+)/.exec(u)?.[1] ?? "?");
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  svc = await import("@/lib/intake/shipping/bag-shipments");
  queue = await import("@/lib/intake/shipping/ship-queue");
  scan = await import("@/lib/intake/shipping/ship-scan");
});

beforeEach(() => {
  seed();
  sent.length = 0;
  timed.length = 0;
  tracked.length = 0;
  mock.store.missingTables.clear();
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── The queue ───────────────────────────────────────────────────────────

test("a bag finished after the whole-order label is Ready to Ship though the order says Delivered or Shipped Back; the bags it took stay off", async () => {
  const q = await queue.loadShipQueueBags(admin);
  assert.deepEqual([q.ready, q.error], [true, null]);
  // CD-2383's Bronze, CD-2390's Silver (the label's record), CD-2396's later bags as one package; CD-2397 as before
  assert.deepEqual(codes(q), ["CD-2383-B", "CD-2390-S", "CD-2396-S", "CD-2397-G", "CD-2397-S"]);

  const b = find(q, "CD-2383-B")!;
  assert.deepEqual(
    [b.orderStatus, b.finished, b.shipment, b.outsideOrderLabel, b.packageBags, b.cards.map((c) => c.name), b.packHref],
    ["delivered", true, null, true, [], ["Pikachu"], "/admin/receiving/pack/CD-2383-B"],
  );
  const s = find(q, "CD-2390-S")!;
  assert.deepEqual([s.orderStatus, s.finished, s.shipment, s.outsideOrderLabel], ["shipped_back", true, null, true]);
  // A 'together' order: the bags the label didn't take go together, once every one is done
  const t = find(q, "CD-2396-S")!;
  assert.deepEqual([t.shipMode, t.outsideOrderLabel, t.packageBags.map((x) => x.bagCode)], ["together", true, ["CD-2396-B"]]);
  // An order without a whole-order label: exactly as before
  for (const code of ["CD-2397-G", "CD-2397-S"]) assert.equal(find(q, code)!.outsideOrderLabel, undefined);
  // Out of the shop: never in the whole-order list's exclusions (only orders in the shop are)
  assert.deepEqual([...q.orderIdsWithBags], [PLAIN]);

  // Only the orders that may have such a bag had their label's exact time read
  assert.deepEqual(timed.sort(), [SPLIT, REC, TOG].sort());
});

test("orders the whole-order label took whole stay off: every bag done before it, a bag still being worked on, an unknown time, one bag, a bag already gone", async () => {
  const q = await queue.loadShipQueueBags(admin);
  for (const prefix of ["CD-2391", "CD-2392", "CD-2393", "CD-2394", "CD-2395", "CD-2398"]) {
    assert.equal(q.bags.some((b) => b.bagCode.startsWith(prefix)), false, prefix);
  }
  // The bag still being worked on is listed once it is done (the order still says Delivered)
  const eevee = mock.store.table("cards").find((c) => c.card_name === "Eevee")!;
  Object.assign(eevee, { completed: true, completed_at: AFTER_T });
  const again = await queue.loadShipQueueBags(admin);
  assert.deepEqual([find(again, "CD-2392-B")?.finished, find(again, "CD-2392-B")?.outsideOrderLabel], [true, true]);
  assert.equal(find(again, "CD-2392-G"), undefined);
});

test("the bag's own label: listed to print and Mark shipped (the order back to Completed), then off once it ships", async () => {
  const r = await svc.buyBagLabel(admin, { bagId: X_B, by: "gavin" }, opts(fakeShippo()));
  assert.ok(r.ok, JSON.stringify(r.body));
  assert.equal(orderRow(SPLIT).status, "completed");
  assert.equal(orderRow(SPLIT).return_label_url, labelOf("CD-2383"), "the order page's label stays on the order");

  let q = await queue.loadShipQueueBags(admin);
  const b = find(q, "CD-2383-B")!;
  assert.deepEqual([b.orderStatus, b.outsideOrderLabel, b.shipment?.status, b.shipment?.trackingNumber], ["completed", true, "purchased", "9400TQ1"]);
  assert.equal(find(q, "CD-2383-S"), undefined, "the Silver bag went in the order's label");
  assert.ok(q.orderIdsWithBags.has(SPLIT));

  const shipped = await svc.markBagShipped(admin, { bagId: X_B, by: "gavin" }, opts(fakeShippo()));
  assert.ok(shipped.ok, JSON.stringify(shipped.body));
  assert.equal(orderRow(SPLIT).status, "shipped_back");
  q = await queue.loadShipQueueBags(admin);
  assert.equal(q.bags.some((x) => x.bagCode.startsWith("CD-2383")), false);
});

test("the packing page agrees: the bag the queue lists needs its own label, the bag it leaves off went in the order's", async () => {
  const bp = await svc.loadPacking(admin, X_B);
  assert.ok(bp.ok, JSON.stringify(bp.body));
  if (bp.ok) {
    assert.deepEqual([bp.body.next, bp.body.canBuy], ["buy", true]);
    assert.match(bp.body.outsideOrderLabel ?? "", OUTSIDE_SPLIT);
  }
  const sp = await svc.loadPacking(admin, X_S);
  assert.ok(sp.ok, JSON.stringify(sp.body));
  if (sp.ok) assert.deepEqual([sp.body.next, sp.body.outsideOrderLabel ?? null, !!sp.body.orderLabel], ["blocked", null, true]);
});

test("a failed read of the shipped orders leaves the rest of the queue listed, with the error", async () => {
  mock.store.missingTables.add("order_events");
  const realError = console.error;
  console.error = () => {};
  try {
    const q = await queue.loadShipQueueBags(admin);
    assert.ok(q.ready);
    assert.ok(q.error && /Shipped orders' bags couldn't be checked/.test(q.error), String(q.error));
    // CD-2390 (its label's record needs no timeline) still couldn't be judged: that read failed whole
    assert.deepEqual(codes(q), ["CD-2397-G", "CD-2397-S"]);
  } finally {
    console.error = realError;
  }
});

// ─── The tracking check ──────────────────────────────────────────────────

test("tracking check: a bag label started after the whole-order label (its purchase failed) keeps that label from shipping the order back again", async () => {
  // Both bought the same way: CD-2383 (bought: the timeline line) and CD-2390 (bought: the label's record)
  for (const bagId of [X_B, R_S]) {
    const r = await svc.buyBagLabel(admin, { bagId, by: "gavin" }, opts(fakeShippo({ fail: true })));
    assert.equal(r.ok, false);
    assert.equal(liveOf(bagId), undefined, "nothing bought");
  }
  assert.deepEqual([orderRow(SPLIT).status, orderRow(REC).status], ["completed", "completed"], "back to Completed before the purchase");

  // The queue still lists those bags, ready for another try
  const q = await queue.loadShipQueueBags(admin);
  assert.deepEqual([find(q, "CD-2383-B")?.shipment, find(q, "CD-2383-B")?.outsideOrderLabel], [null, true]);
  assert.deepEqual([find(q, "CD-2390-S")?.shipment, find(q, "CD-2390-S")?.outsideOrderLabel], [null, true]);
  assert.equal(find(q, "CD-2383-S"), undefined);

  const res = await runScan();
  assert.ok(res.ok, JSON.stringify(res));
  // The order page's labels went long ago: neither order is shipped back (or emailed) from them again
  assert.deepEqual([orderRow(SPLIT).status, orderRow(REC).status], ["completed", "completed"]);
  assert.equal(tracked.includes("94002383") || tracked.includes("94002390"), false);
  assert.equal(sent.filter((m) => /cd-2383|cd-2390/.test(JSON.stringify(m.to))).length, 0, "no shipped email again");
  assert.equal(mock.store.table("order_events").some((e) => e.event_type === "shipped_by_tracking" && [SPLIT, REC].includes(e.order_id as string)), false);
  // A whole-order label no bag label came after is checked as before
  assert.ok(res.shipped.includes("CD-2398"), JSON.stringify(res.shipped));
  assert.equal(orderRow(CTRL).status, "delivered");
});
