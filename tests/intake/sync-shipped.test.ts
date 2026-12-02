/**
 * The ship queue's tracking sync (lib/intake/shipping/ship-scan.ts: "when the
 * labels show scanned at post office they leave the ship queue", owner, Dec 1
 * 2026) against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs), with Shippo's tracking stubbed
 * (a TrackPort, or Shippo's REST answer at fetch for the cron route) and
 * Resend caught at fetch. No real database, Shippo or email.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { TrackInfo, TrackEvent } from "@/lib/intake/shipping/ship-scan-rules";
import type { TrackPort } from "@/lib/intake/shipping/ship-scan";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
let scan: typeof import("@/lib/intake/shipping/ship-scan");
let rules: typeof import("@/lib/intake/shipping/ship-scan-rules");
let queue: typeof import("@/lib/intake/shipping/ship-queue");
let syncDelivered: typeof import("@/lib/sync-delivered");
const sent: { to: unknown; subject: string; html: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Dec 1 2026, 6:30 PM in New York. */
const NOW = new Date("2026-12-01T23:30:00Z");
const now = () => NOW;
const OLD = "2026-11-24T15:00:00+00:00"; // bought Tue Nov 24: more than 2 business days before Dec 1

// Orders
const A = id(101); // one bag, label bought (TRANSIT)
const B = id(102); // one bag, label bought (already DELIVERED)
const C = id(103); // two bags in one package (one label, lead + mate)
const D = id(104); // a bag with a replaced and a voided label, and a live one
const E = id(105); // a label bought 5 minutes ago
const F = id(106); // a label still PRE_TRANSIT
const G = id(107); // a whole-order label (order page / old site), no bags
const H = id(108); // a whole-order label that was set aside (replaced record)
// Bags
const BA = id(201), BB = id(202), BC1 = id(203), BC2 = id(204), BD = id(205), BE = id(206), BF = id(207);
// Shipments
const SA = id(301), SB = id(302), SCL = id(303), SCM = id(304), SDR = id(305), SDV = id(306), SDN = id(307), SE = id(308), SF = id(309), SH = id(310);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };
const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "completed", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  outbound_tracking_number: null, outbound_carrier: null, return_service_level: "Priority Mail", return_carrier: "USPS",
  insurance_type: null, insurance_declared_value_cents: null, admin_notes: null,
  created_at: "2026-11-01T15:00:00+00:00", updated_at: OLD, ...over,
});
const bag = (bid: string, oid: string, code: string, tier = "premium"): Row => ({
  id: bid, order_id: oid, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-07", due_status: "calculated",
  turnaround_days: 15, source: "receiving", created_at: "2026-11-16T15:00:00+00:00", location_id: null,
});
let cardN = 0;
const card = (oid: string, bid: string | null, name: string): Row => {
  cardN++;
  return {
    id: id(1000 + cardN), order_id: oid, bag_id: bid, card_name: name, card_set: "Base Set", card_year: "1999", card_number: `${cardN}/102`,
    tier: null, status: "active", completed: true, completed_at: "2026-11-24T15:00:00+00:00", current_round: 1, card_seq: cardN,
    card_code: `CD-X-${String(cardN).padStart(2, "0")}`, received_at: "2026-11-16T15:00:00+00:00", awaiting_arrival: false,
    receiving_photo_urls: [], photo_urls: [], location_id: null, located_at: null, refunded_cents: 0, service_ids: [],
    slab_removal_selected: false, pregrade_selected: false, estimated_value_cents: null,
  };
};
const shipment = (sid: string, bagId: string | null, oid: string, n: string, over: Row = {}): Row => ({
  id: sid, bag_id: bagId, order_id: oid, status: "purchased", carrier: "USPS", service: "Priority Mail", tracking_number: n,
  tracking_url: `https://tools.usps.com/track?n=${n}`, label_url: `https://shippo.test/${n}.pdf`, shippo_transaction_id: `tx_${n}`,
  shippo_rate_id: `rate_${n}`, cost_cents: 985, insurance_cents: null, order_label: false, claimed_at: OLD, purchased_at: OLD,
  shipped_at: null, delivered_at: null, email_sent_at: null, created_by: "gavin", shipped_by: null, error: null, package_id: null, ...over,
});

function seed() {
  cardN = 0;
  mock.store.load({
    tables: {
      orders: [
        order(A, "CD-6001", { return_label_url: "https://shippo.test/9400A.pdf", outbound_tracking_number: "9400A", outbound_carrier: "USPS" }),
        order(B, "CD-6002", { return_label_url: "https://shippo.test/9400B.pdf", outbound_tracking_number: "9400B", outbound_carrier: "USPS" }),
        order(C, "CD-6003", { status: "in_progress", return_label_url: "https://shippo.test/9400PKG.pdf", outbound_tracking_number: "9400PKG", outbound_carrier: "USPS" }),
        order(D, "CD-6004", { return_label_url: "https://shippo.test/9400NEW.pdf", outbound_tracking_number: "9400NEW", outbound_carrier: "USPS" }),
        order(E, "CD-6005", { return_label_url: "https://shippo.test/9400E.pdf", outbound_tracking_number: "9400E", outbound_carrier: "USPS" }),
        order(F, "CD-6006", { return_label_url: "https://shippo.test/9400F.pdf", outbound_tracking_number: "9400F", outbound_carrier: "USPS" }),
        order(G, "CD-6007", { return_label_url: "https://shippo.test/9400G.pdf", outbound_tracking_number: "9400G", outbound_carrier: "USPS" }),
        order(H, "CD-6008", { return_label_url: "https://shippo.test/9400H.pdf", outbound_tracking_number: "9400H", outbound_carrier: "USPS" }),
      ],
      tier_bags: [
        bag(BA, A, "CD-6001-G"), bag(BB, B, "CD-6002-G"), bag(BC1, C, "CD-6003-G"), bag(BC2, C, "CD-6003-S", "expedited"),
        bag(BD, D, "CD-6004-G"), bag(BE, E, "CD-6005-G"), bag(BF, F, "CD-6006-G"),
      ],
      cards: [
        card(A, BA, "Charizard"), card(A, BA, "Blastoise"), card(B, BB, "Venusaur"), card(C, BC1, "Mewtwo"), card(C, BC2, "Pikachu"),
        card(D, BD, "Gengar"), card(E, BE, "Snorlax"), card(F, BF, "Lugia"), card(G, null, "Mew"), card(H, null, "Ditto"),
      ],
      bag_shipments: [
        shipment(SA, BA, A, "9400A", { order_label: true }),
        shipment(SB, BB, B, "9400B", { order_label: true }),
        // One package: the lead bought the label (its cost), the mate carries the same label
        shipment(SCL, BC1, C, "9400PKG", { order_label: true, package_id: SCL }),
        shipment(SCM, BC2, C, "9400PKG", { cost_cents: null, package_id: SCL }),
        shipment(SDR, BD, D, "9400OLD", { status: "replaced", replaced_at: "2026-11-23T15:00:00+00:00", replaced_by: "gavin", replaced_reason: "came_back", claimed_at: "2026-11-20T15:00:00+00:00", purchased_at: "2026-11-20T15:00:00+00:00" }),
        shipment(SDV, BD, D, "9400VOID", { status: "voided", claimed_at: "2026-11-21T15:00:00+00:00", purchased_at: "2026-11-21T15:00:00+00:00" }),
        shipment(SDN, BD, D, "9400NEW", { order_label: true }),
        shipment(SE, BE, E, "9400E", { order_label: true, claimed_at: new Date(NOW.getTime() - 6 * 60_000).toISOString(), purchased_at: new Date(NOW.getTime() - 5 * 60_000).toISOString() }),
        shipment(SF, BF, F, "9400F", { order_label: true }),
        // H's whole-order label was set aside for another one (the record of the order page's label)
        shipment(SH, null, H, "9400H", { status: "replaced", replaced_at: "2026-11-23T15:00:00+00:00", replaced_by: "gavin", replaced_reason: "lost" }),
      ],
      order_events: [],
      locations: [
        { id: id(402), code: "LOC-DONE", name: "Done", kind: "done", sort: 900, active: true, created_at: "2026-11-24T00:00:00+00:00" },
      ],
      card_moves: [],
      restoration_settings: [
        { tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 },
        { tier: "expedited", display_name: "Silver", turnaround_min_days: 25, turnaround_max_days: 30 },
      ],
      business_holidays: [],
      store_config: [],
    },
  });
}

// ─── Shippo's tracking, stubbed ──────────────────────────────────────────────

const ev = (status: string, details: string, date: string): TrackEvent => ({ status, details, date });
const LABEL_CREATED = ev("PRE_TRANSIT", "Shipping Label Created, USPS Awaiting Item", "2026-11-24T15:05:00Z");
const ACCEPTED = ev("TRANSIT", "Accepted at USPS Origin Facility", "2026-12-01T20:12:00Z");
const preTransit = (): TrackInfo => ({ status: LABEL_CREATED, history: [LABEL_CREATED] });
const inTransit = (): TrackInfo => {
  const latest = ev("TRANSIT", "Arrived at USPS Regional Facility", "2026-12-01T23:00:00Z");
  return { status: latest, history: [LABEL_CREATED, ACCEPTED, latest] };
};
const deliveredTrack = (): TrackInfo => {
  const latest = ev("DELIVERED", "Delivered, In/At Mailbox", "2026-12-01T22:00:00Z");
  return { status: latest, history: [LABEL_CREATED, ACCEPTED, latest] };
};

/** Tracking by number (anything else: still PRE_TRANSIT); an Error is thrown as Shippo failing. */
let tracks: Record<string, TrackInfo | Error> = {};
const trackCalls: string[] = [];
const track: TrackPort = async (n, carrier) => {
  trackCalls.push(`${carrier}:${n}`);
  const t = tracks[n];
  if (t instanceof Error) throw t;
  return t ?? preTransit();
};
const run = (over: Parameters<typeof scan.syncShippedFromTracking>[1] = {}) =>
  scan.syncShippedFromTracking(admin, { limit: 100, concurrency: 3, budgetMs: 30_000, ...over }, { track, now, preview: false });

const shipmentRow = (sid: string) => mock.store.table("bag_shipments").find((s) => s.id === sid)!;
const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const eventsOf = (oid: string, type?: string) => mock.store.table("order_events").filter((e) => e.order_id === oid && (!type || e.event_type === type));
const mailTo = (num: string) => sent.filter((m) => JSON.stringify(m.to).includes(`${num.toLowerCase()}@example.com`));
const AUTO_LINE = "Marked shipped automatically: USPS scanned it (Accepted at USPS Origin Facility, Dec 1 3:12 PM).";

/** Shippo's REST answer for GET /tracks/{carrier}/{number} (the cron route's real Shippo client). */
const shippoTrackJson = (n: string, info: TrackInfo) => {
  const status = (e: TrackEvent, i: number) => ({
    object_created: e.date, object_updated: e.date, object_id: `trk_${n}_${i}`, status: e.status, status_details: e.details, status_date: e.date,
    location: { city: "Austin", state: "TX", zip: "78701", country: "US" },
  });
  return { carrier: "usps", tracking_number: n, messages: [], eta: null, tracking_status: info.status ? status(info.status, 99) : null, tracking_history: info.history.map(status) };
};

before(async () => {
  process.env.SHIPPO_API_TOKEN ??= "shippo_test_dummy";
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: body.to, subject: body.subject, html: body.html });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("goshippo.com")) {
      const u = new URL(url);
      const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
      const m = /\/tracks\/([^/]+)\/([^/]+)\/?$/.exec(u.pathname);
      if (method === "GET" && m) {
        const n = decodeURIComponent(m[2]);
        trackCalls.push(`${m[1]}:${n}`);
        const t = tracks[n];
        if (t instanceof Error) return new Response(JSON.stringify({ detail: t.message }), { status: 500, headers: { "Content-Type": "application/json" } });
        return new Response(JSON.stringify(shippoTrackJson(n, t ?? preTransit())), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`a test reached Shippo: ${method} ${url}`);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  scan = await import("@/lib/intake/shipping/ship-scan");
  rules = await import("@/lib/intake/shipping/ship-scan-rules");
  queue = await import("@/lib/intake/shipping/ship-queue");
  syncDelivered = await import("@/lib/sync-delivered");
});

beforeEach(() => {
  seed();
  sent.length = 0;
  trackCalls.length = 0;
  tracks = {};
  mock.store.missingTables.clear();
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── The pure rules ──────────────────────────────────────────────────────────

test("rules: the carrier has it from the first TRANSIT / DELIVERED / RETURNED event; the line and the Not scanned yet flag", () => {
  assert.equal(rules.firstScan(preTransit()), null);
  assert.equal(rules.firstScan({ status: ev("UNKNOWN", "", "2026-12-01T20:00:00Z"), history: [] }), null);
  assert.equal(rules.firstScan({ status: ev("FAILURE", "Alert", "2026-12-01T20:00:00Z"), history: [LABEL_CREATED] }), null, "FAILURE alone isn't a scan");
  assert.deepEqual(rules.firstScan(inTransit()), ACCEPTED);
  assert.deepEqual(rules.firstScan(deliveredTrack()), ACCEPTED, "delivered: still the first scan");
  // History out of date order: the earliest scan
  assert.deepEqual(rules.firstScan({ status: inTransit().status, history: [inTransit().status!, ACCEPTED, LABEL_CREATED] }), ACCEPTED);
  // No history, but the status says so
  assert.deepEqual(rules.firstScan({ status: ev("RETURNED", "Return to Sender", "2026-12-01T20:00:00Z"), history: [] })?.status, "RETURNED");

  assert.equal(rules.autoShippedLine("USPS", ACCEPTED), AUTO_LINE);
  assert.equal(rules.autoShippedLine("UPS", { status: "TRANSIT", details: null, date: null }), "Marked shipped automatically: UPS scanned it (In transit).");

  // Bought Mon Nov 30: not flagged Tue Dec 1 or Wed Dec 2, flagged Thu Dec 3
  const mon = "2026-11-30T17:00:00Z";
  assert.equal(rules.isNotScannedYet(mon, new Date("2026-12-01T22:00:00Z")), false);
  assert.equal(rules.isNotScannedYet(mon, new Date("2026-12-02T22:00:00Z")), false);
  assert.equal(rules.isNotScannedYet(mon, new Date("2026-12-03T22:00:00Z")), true);
  // Bought Wed Nov 25: Thanksgiving and the weekend don't count (Fri 1, Mon 2, Tue 3)
  assert.equal(rules.isNotScannedYet("2026-11-25T17:00:00Z", new Date("2026-11-30T22:00:00Z")), false);
  assert.equal(rules.isNotScannedYet("2026-11-25T17:00:00Z", new Date("2026-12-01T22:00:00Z")), true);
  assert.equal(rules.isNotScannedYet(null, NOW), false);
  assert.equal(rules.tooNewToCheck(new Date(NOW.getTime() - 14 * 60_000).toISOString(), NOW), true);
  assert.equal(rules.tooNewToCheck(new Date(NOW.getTime() - 16 * 60_000).toISOString(), NOW), false);
});

// ─── The sync ────────────────────────────────────────────────────────────────

test("PRE_TRANSIT stays: nothing changes, no email, and the label is flagged Not scanned yet", async () => {
  const r = await run();
  assert.ok(r.ok);
  assert.deepEqual(r.shipped, []);
  assert.equal(sent.length, 0);
  assert.equal(mock.store.table("order_events").length, 0);
  for (const s of [SA, SB, SCL, SCM, SDN, SE, SF]) assert.equal(shipmentRow(s).status, "purchased");
  assert.equal(orderRow(G).status, "completed");
  // Checked: every live label but the one bought 5 minutes ago (the package once)
  assert.equal(r.checked, 6);
  assert.deepEqual([...trackCalls].sort(), ["usps:9400A", "usps:9400B", "usps:9400F", "usps:9400G", "usps:9400NEW", "usps:9400PKG"]);
  assert.ok(r.notScanned.some((x) => x.code === "CD-6006-G" && x.purchasedAt === OLD));
  assert.ok(r.notScanned.some((x) => x.code === "CD-6003-S"), "every bag of an unscanned package");
  assert.ok(!r.notScanned.some((x) => x.code === "CD-6005-G"), "bought 5 minutes ago");
  // The check time is kept for the page
  assert.equal(r.checkedAt, NOW.toISOString());
  assert.equal(await scan.readShipTrackingCheckedAt(admin), NOW.toISOString());
  const q = await queue.loadShipQueueBags(admin, { now });
  assert.ok(q.bags.some((b) => b.bagCode === "CD-6006-G"));
});

test("TRANSIT is marked shipped through Mark shipped's code: one email, the order ships back, it leaves the queue", async () => {
  tracks["9400A"] = inTransit();
  const r = await run();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.shipped, ["CD-6001-G"]);
  const s = shipmentRow(SA);
  assert.deepEqual([s.status, s.shipped_by, !!s.shipped_at, !!s.email_sent_at], ["shipped", "USPS scan", true, true]);
  // The customer's usual shipped email, once (not also the status email)
  assert.equal(mailTo("CD-6001").length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, "Your restored cards are on the way! — The Card Doc");
  assert.match(sent[0].html, /9400A/);
  const o = orderRow(A);
  assert.deepEqual([o.status, o.tracking_number], ["shipped_back", "9400A"]);
  assert.deepEqual(eventsOf(A, "bag_shipped").map((e) => [e.description, e.is_customer_visible]), [["Bag CD-6001-G shipped by USPS scan. Tracking: 9400A", false]]);
  assert.deepEqual(eventsOf(A, "bag_shipped").map((e) => e.created_by), ["USPS scan"]);
  assert.deepEqual(eventsOf(A, "status_updated").map((e) => e.description), ["Status updated to: Shipped Back — Tracking: 9400A"]);
  // The staff-only line, with Shippo's event and time
  assert.deepEqual(eventsOf(A, "shipped_by_tracking").map((e) => [e.description, e.is_customer_visible]), [[AUTO_LINE, false]]);
  assert.ok(!r.notScanned.some((x) => x.code === "CD-6001-G"));
  // Gone from the ship queue; the unscanned ones stay
  const q = await queue.loadShipQueueBags(admin, { now });
  assert.ok(!q.bags.some((b) => b.bagCode === "CD-6001-G"));
  assert.ok(q.bags.some((b) => b.bagCode === "CD-6006-G"));
});

test("DELIVERED is marked shipped, then the delivered sync's own code delivers the package and the order", async () => {
  tracks["9400B"] = deliveredTrack();
  const r = await run();
  assert.deepEqual([r.shipped, r.delivered], [["CD-6002-G"], ["CD-6002-G"]]);
  const s = shipmentRow(SB);
  assert.deepEqual([s.status, !!s.shipped_at, !!s.delivered_at, !!s.email_sent_at], ["delivered", true, true, true]);
  assert.equal(orderRow(B).status, "delivered");
  assert.equal(mailTo("CD-6002").length, 1, "the shipped email once");
  assert.deepEqual(eventsOf(B, "status_updated").map((e) => e.description), ["Status updated to: Shipped Back — Tracking: 9400B", syncDelivered.DELIVERED_EVENT]);
  assert.deepEqual(eventsOf(B, "shipped_by_tracking").map((e) => e.description), [AUTO_LINE]);
  // Who did it: the carrier's scan, every line (the status changes, the bag, the delivered sync)
  assert.deepEqual([...eventsOf(B, "status_updated"), ...eventsOf(B, "shipped_by_tracking"), ...eventsOf(B, "bag_shipped")].map((e) => e.created_by),
    ["USPS scan", "USPS scan", "USPS scan", "USPS scan"]);
  // Nothing else moved
  assert.equal(shipmentRow(SA).status, "purchased");
});

test("a package is checked and marked once, through its lead: one Shippo call, one email, every bag shipped", async () => {
  tracks["9400PKG"] = inTransit();
  const r = await run();
  assert.equal(trackCalls.filter((c) => c === "usps:9400PKG").length, 1);
  assert.deepEqual(r.shipped, ["CD-6003-G", "CD-6003-S"]);
  assert.deepEqual([shipmentRow(SCL).status, shipmentRow(SCM).status], ["shipped", "shipped"]);
  assert.equal(mailTo("CD-6003").length, 1);
  assert.equal(eventsOf(C, "bag_shipped").length, 1);
  assert.deepEqual(eventsOf(C, "shipped_by_tracking").map((e) => e.description), [AUTO_LINE]);
  assert.equal(orderRow(C).status, "shipped_back", "every bag has gone");
  const q = await queue.loadShipQueueBags(admin, { now });
  assert.ok(!q.bags.some((b) => b.orderId === C));
});

test("replaced and voided labels are never read or touched (bag and whole-order), nor a label bought 15 minutes ago", async () => {
  tracks["9400OLD"] = inTransit();
  tracks["9400VOID"] = inTransit();
  tracks["9400H"] = inTransit();
  tracks["9400E"] = inTransit();
  const before = mock.store.table("bag_shipments").map((s) => ({ ...s }));
  const r = await run();
  for (const n of ["9400OLD", "9400VOID", "9400H", "9400E"]) assert.ok(!trackCalls.some((c) => c.endsWith(`:${n}`)), `${n} not looked up`);
  assert.deepEqual(mock.store.table("bag_shipments"), before);
  assert.deepEqual([orderRow(D).status, orderRow(H).status, orderRow(E).status], ["completed", "completed", "completed"]);
  assert.deepEqual(r.shipped, []);
  assert.equal(sent.length, 0);
});

test("running twice (one after the other, or at once) sends no second email and writes no second line", async () => {
  tracks["9400A"] = inTransit();
  tracks["9400G"] = inTransit();
  const first = await run();
  assert.deepEqual([...first.shipped].sort(), ["CD-6001-G", "CD-6007"]);
  const second = await run();
  assert.deepEqual(second.shipped, []);
  assert.equal(trackCalls.filter((c) => c === "usps:9400A").length, 1, "a shipped label isn't looked up again");
  assert.equal(mailTo("CD-6001").length, 1);
  assert.equal(mailTo("CD-6007").length, 1);
  assert.equal(eventsOf(A, "shipped_by_tracking").length, 1);
  assert.equal(eventsOf(G, "shipped_by_tracking").length, 1);

  // Two at once (a cron run and the button)
  seed();
  sent.length = 0;
  const both = await Promise.all([run(), run()]);
  assert.equal(both.flatMap((x) => x.shipped).filter((c) => c === "CD-6001-G").length, 1);
  assert.equal(mailTo("CD-6001").length, 1);
  assert.equal(mailTo("CD-6007").length, 1);
  assert.equal(eventsOf(A, "shipped_by_tracking").length, 1);
  assert.equal(eventsOf(A, "bag_shipped").length, 1);
  assert.equal(eventsOf(G, "status_updated").length, 1);
});

test("a person's Mark shipped first: the sync sends nothing and writes no line", async () => {
  tracks["9400A"] = inTransit();
  const { markBagShipped } = await import("@/lib/intake/shipping/bag-shipments");
  const byHand = await markBagShipped(admin, { bagId: BA, by: "gavin" }, { preview: false });
  assert.ok(byHand.ok && byHand.body.emailed);
  const r = await run();
  assert.deepEqual(r.shipped, []);
  assert.equal(mailTo("CD-6001").length, 1);
  assert.equal(eventsOf(A, "shipped_by_tracking").length, 0);
  assert.equal(shipmentRow(SA).shipped_by, "gavin");
});

test("one Shippo error doesn't stop the rest", async () => {
  tracks["9400A"] = new Error("Shippo timed out");
  tracks["9400B"] = inTransit();
  tracks["9400G"] = inTransit();
  const r = await run({ concurrency: 1 });
  assert.ok(r.ok);
  assert.deepEqual(r.errors, [{ code: "CD-6001-G", error: "Shippo timed out" }]);
  assert.deepEqual([...r.shipped].sort(), ["CD-6002-G", "CD-6007"]);
  assert.equal(shipmentRow(SA).status, "purchased");
  assert.equal(shipmentRow(SB).status, "shipped");
  assert.ok(r.notScanned.some((x) => x.code === "CD-6001-G"), "still not known to be scanned");
});

test("order-level labels: the status button's code ships the order back with its tracking and the usual email", async () => {
  tracks["9400G"] = inTransit();
  const r = await run();
  assert.deepEqual(r.shipped, ["CD-6007"]);
  const o = orderRow(G);
  assert.deepEqual([o.status, o.tracking_number], ["shipped_back", "9400G"]);
  assert.equal(mailTo("CD-6007").length, 1);
  assert.equal(mailTo("CD-6007")[0].subject, "Your cards are on the way! — Order #CD-6007");
  assert.match(mailTo("CD-6007")[0].html, /9400G/);
  assert.deepEqual(eventsOf(G).map((e) => [e.event_type, e.description, e.is_customer_visible]), [
    ["status_updated", "Status updated to: Shipped Back — Tracking: 9400G", true],
    ["shipped_by_tracking", AUTO_LINE, false],
  ]);
  // An order whose label is a bag's (its mirror) goes by the bag, never as a whole-order label
  tracks["9400A"] = inTransit();
  const again = await run();
  assert.deepEqual(again.shipped, ["CD-6001-G"]);
  assert.equal(mailTo("CD-6001").length, 1);

  // Delivered already: shipped back, then delivered as sync-delivered does
  seed();
  sent.length = 0;
  tracks["9400G"] = deliveredTrack();
  const d = await run();
  assert.deepEqual(d.delivered, ["CD-6007"]);
  assert.equal(orderRow(G).status, "delivered");
  assert.equal(mailTo("CD-6007").length, 1);
});

test("limit and page-load throttle: at most `limit` labels a run, and a recent check skips the run", async () => {
  const limited = await run({ limit: 2 });
  assert.equal(limited.checked, 2);
  assert.equal(limited.unfinished, 4);
  const page = await run({ minIntervalMs: 10 * 60_000 });
  assert.equal(page.skipped, "recent");
  assert.equal(page.checked, 0);
  assert.equal(trackCalls.length, 2);
  // Preview mode does nothing at all
  const preview = await scan.syncShippedFromTracking(admin, {}, { track, now, preview: true });
  assert.equal(preview.skipped, "preview");
  assert.equal(trackCalls.length, 2);
});

test("the cron route rejects a request without CRON_SECRET, and with it checks Shippo's tracking", async () => {
  const { GET } = await import("@/app/api/cron/sync-shipped/route");
  const url = "https://shop.example.test/api/cron/sync-shipped";
  const was = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await GET(new Request(url))).status, 401);
    assert.equal((await GET(new Request(url, { headers: { authorization: "Bearer undefined" } }))).status, 401, "no secret set: no access");
    process.env.CRON_SECRET = "cron-test-secret";
    assert.equal((await GET(new Request(url))).status, 401);
    assert.equal((await GET(new Request(url, { headers: { authorization: "Bearer wrong" } }))).status, 401);
    assert.equal(trackCalls.length, 0);
    assert.equal(mock.store.table("order_events").length, 0);

    // With the secret: the real Shippo client reads GET /tracks/usps/<number> (answered here)
    tracks["9400A"] = inTransit();
    const res = await GET(new Request(url, { headers: { authorization: "Bearer cron-test-secret" } }));
    const body = await res.json() as { ok: boolean; shipped: string[]; checked: number };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual([body.ok, body.shipped], [true, ["CD-6001-G"]]);
    assert.ok(trackCalls.includes("usps:9400A"));
    assert.equal(shipmentRow(SA).status, "shipped");
    assert.equal(mailTo("CD-6001").length, 1);
    assert.equal(eventsOf(A, "shipped_by_tracking")[0]?.description, AUTO_LINE);
  } finally {
    if (was === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = was;
  }
});
