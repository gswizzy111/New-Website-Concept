/**
 * Tracking entered by hand (owner, Dec 7 2026: "allow me to input shipping
 * info for certain parts of an order and have that tier shipped back with the
 * other still not"): recordManualShipment (lib/intake/shipping/bag-shipments.ts),
 * its route (app/api/admin/intake/bags/[id]/ship-manual/route.ts) and
 * parseManualShipment / cleanTrackingNumber (lib/intake/shipping/types.ts),
 * against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs)
 * with a fake Shippo (no label is ever bought) and Resend caught at fetch.
 *
 * Covers: one bag of two shipped by hand (one email, the order stays in the
 * shop), then the other (typed in, or its own bought label) ships the order
 * back; CD-2383 (a whole-order label took one bag; the later bag typed in sets
 * the order back to Completed, then Shipped Back with its tracking; the bag
 * the label took is refused), with the label's time from the timeline line or
 * its record row; the same number again (Mark shipped's repeat, no second
 * email) and a different one on a bag with a label (409, nothing saved); a
 * package of two bags (one email), a 'together' order's split; the refusals
 * (preview, the ship check, the order's status, the migrations, a save that
 * fails leaves the order as it was); the label history (manual, no label
 * file); the parsing; and the route (sign-in, body, split).
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ShippoPort } from "@/lib/intake/shipping/bag-label";
import { cleanTrackingNumber, parseManualShipment } from "@/lib/intake/shipping/types";
import { trackingLink } from "@/lib/tracking-carrier";
import { PREVIEW_MESSAGE } from "@/lib/preview";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};
type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

let mock: Mock;
let admin: SupabaseClient;
let svc: typeof import("@/lib/intake/shipping/bag-shipments");
let shipManualRoute: Handler;
const sent: { to: unknown; subject: string; html: string }[] = [];
/** Every status the orders table was set to, in order (PATCH /orders with a status). */
const statusWrites: { orderId: string; status: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders
const TWO = id(101); // CD-3001: Silver done, Bronze not; in progress
const SPLIT = id(102); // CD-2383: a whole-order label (its time: the timeline line) took Silver; Bronze done after; Delivered
const REC = id(103); // CD-2390: the same, its time from the label's record row (no bag); Delivered
const TOG = id(104); // CD-3004: 'together', Gold and Silver done; Completed
const CAN = id(105); // CD-3005: cancelled, one bag done
const OTHER = id(106); // CD-3006: another order
// Bags
const W_S = id(201), W_B = id(202), X_S = id(203), X_B = id(204), R_G = id(205), R_S = id(206);
const T_G = id(207), T_S = id(208), C_G = id(209), O_G = id(210);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };
const ORDER_PAGE_LABEL = "https://shippo.test/order-page.pdf";
const REC_LABEL = "https://shippo.test/order-page-2390.pdf";
/** When the order page bought each whole-order label (Sat, Nov 28 2026, 11:00 New York). */
const T = "2026-11-28T16:00:00.000Z";
const BEFORE_T = "2026-11-20T15:00:00+00:00";
const AFTER_T = "2026-12-03T15:00:00+00:00";
const DELIVERED_AT = "2026-12-01T18:00:00.000Z";
// Typed-in tracking numbers (as parseManualShipment leaves them)
const N1 = "9400111111111111111111";
const N2 = "9400222222222222222222";
const UPS1 = "1Z999AA10123456784";

const IN_ORDER_LABEL_ERROR = "This bag already went in the package of the order's return label (bought on the order page), so it doesn't need its own.";
const ORDER_LABEL_ERROR = "This order's return label was already bought on the order page. It covers the whole order, so this bag doesn't need its own.";
const MIGRATION_ERROR = "Typed-in tracking needs a database update first (supabase/migrations/20261207_manual_tracking.sql). Nothing was saved.";

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  shipping_cents: 3000, return_shipments_charged: null, return_ship_mode: "separate",
  admin_notes: null, created_at: "2026-11-01T15:00:00+00:00", ...over,
});
/** The order page's whole-order label, as that page leaves it: on the order, the order Shipped Back (here Delivered since). */
const withOrderLabel = (labelUrl: string, tracking: string, over: Row = {}): Row => ({
  status: "delivered", return_label_url: labelUrl, tracking_number: tracking,
  outbound_tracking_number: tracking, outbound_carrier: "USPS", outbound_service_level: "Priority Mail", outbound_tracking_url: `https://tools.usps.com/track?n=${tracking}`,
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
const later = { completed_at: AFTER_T };
const event = (oid: string, n: number, at: string, description: string, over: Row = {}): Row => ({
  id: id(700 + n), order_id: oid, event_type: "status_updated", description, is_customer_visible: true, created_by: "gavin", created_at: at, ...over,
});
/** The system's own line when the order page buys the label (order-label.ts saveOnOrder). */
const PURCHASED_EVENT = "Return label purchased — marked Shipped Back. Tracking: 9400X";
const DELIVERED_EVENT = "Marked Delivered — confirmed via Shippo transaction tracking.";

// The admin route's sign-in (as admin-attribution-routes.test.ts): a session row whose SHA-256 is the cookie
const TOKEN = "c0ffee00".repeat(8);
const ADMIN_ID = id(9001);
let cookie: string | null = TOKEN;
{
  const nodeRequire = createRequire(import.meta.url);
  const { workAsyncStorage } = nodeRequire("next/dist/server/app-render/work-async-storage.external.js");
  const { workUnitAsyncStorage } = nodeRequire("next/dist/server/app-render/work-unit-async-storage.external.js");
  const jar = {
    get: (name: string) => (name === "admin_session" && cookie ? { name, value: cookie } : undefined),
    getAll: () => (cookie ? [{ name: "admin_session", value: cookie }] : []),
    has: (name: string) => name === "admin_session" && !!cookie,
  };
  workAsyncStorage.getStore = () => ({ route: "/api/admin/intake/bags/[id]/ship-manual" });
  workUnitAsyncStorage.getStore = () => ({ type: "private-cache", cookies: jar });
}
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function seed() {
  cardN = 0;
  const created = "2026-12-01T15:00:00.000Z";
  mock.store.load({
    tables: {
      orders: [
        order(TWO, "CD-3001"),
        order(SPLIT, "CD-2383", withOrderLabel(ORDER_PAGE_LABEL, "9400X")),
        order(REC, "CD-2390", withOrderLabel(REC_LABEL, "94002390")),
        order(TOG, "CD-3004", { status: "completed", return_ship_mode: "together" }),
        order(CAN, "CD-3005", { status: "cancelled" }),
        order(OTHER, "CD-3006", { status: "completed" }),
      ],
      tier_bags: [
        bag(W_S, TWO, "CD-3001-S", "expedited"), bag(W_B, TWO, "CD-3001-B", "regular"),
        bag(X_S, SPLIT, "CD-2383-S", "expedited"), bag(X_B, SPLIT, "CD-2383-B", "regular"),
        bag(R_G, REC, "CD-2390-G", "premium"), bag(R_S, REC, "CD-2390-S", "expedited"),
        bag(T_G, TOG, "CD-3004-G", "premium"), bag(T_S, TOG, "CD-3004-S", "expedited"),
        bag(C_G, CAN, "CD-3005-G", "premium"),
        bag(O_G, OTHER, "CD-3006-G", "premium"),
      ],
      cards: [
        card(TWO, W_S, "Venusaur"), card(TWO, W_B, "Eevee", notDone),
        // Silver done before the order page's label, Bronze after it
        card(SPLIT, X_S, "Charizard"), card(SPLIT, X_B, "Pikachu", later),
        card(REC, R_G, "Mewtwo"), card(REC, R_S, "Gengar", later),
        card(TOG, T_G, "Articuno"), card(TOG, T_S, "Raichu"),
        card(CAN, C_G, "Onix"),
        card(OTHER, O_G, "Snorlax"),
      ],
      order_events: [
        event(SPLIT, 1, T, PURCHASED_EVENT), event(SPLIT, 2, DELIVERED_AT, DELIVERED_EVENT),
        event(REC, 3, DELIVERED_AT, DELIVERED_EVENT),
      ],
      locations: [],
      card_moves: [],
      bag_shipments: [
        // REC's label: its record (the order page's row with no bag)
        {
          id: id(501), bag_id: null, order_id: REC, status: "shipped", label_url: REC_LABEL, tracking_number: "94002390", tracking_url: null,
          carrier: "USPS", service: "Priority Mail", cost_cents: 985, insurance_cents: null, order_label: false,
          claimed_at: "2026-11-28T15:59:30.000Z", purchased_at: T, shipped_at: T, created_by: "gavin",
        },
      ],
      restoration_settings: [
        { tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 },
        { tier: "expedited", display_name: "Silver", turnaround_min_days: 25, turnaround_max_days: 30 },
        { tier: "regular", display_name: "Bronze", turnaround_min_days: 45, turnaround_max_days: 60 },
      ],
      business_holidays: [],
      admin_users: [{ id: ADMIN_ID, username: "gavin", password_hash: "pbkdf2$test$not-a-real-hash", active: true, created_at: created }],
      admin_sessions: [{
        token_hash: sha256(TOKEN), role: "admin", admin_user_id: ADMIN_ID, accountant_id: null, support_id: null,
        created_at: created, expires_at: "2099-01-01T00:00:00.000Z",
      }],
      accountant_access: [],
      support_access: [],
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

type Rule = { method: string; table: string; status: number; body: Row };
/** A client whose matching requests are answered with an error (an injected database failure). */
function clientWith(rules: Rule[]): SupabaseClient {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const rule = rules.find((r) => r.method === method && new URL(url).pathname.endsWith(`/rest/v1/${r.table}`));
    if (rule) return new Response(JSON.stringify(rule.body), { status: rule.status, headers: { "Content-Type": "application/json" } });
    return globalThis.fetch(input, init);
  };
  return createClient(mock.url, "service-role-test-key", { auth: { persistSession: false }, global: { fetch: wrapped as typeof fetch } });
}

const shipmentsOf = (bagId: string) => mock.store.table("bag_shipments").filter((s) => s.bag_id === bagId);
const liveOf = (bagId: string) => shipmentsOf(bagId).find((s) => ["claimed", "purchased", "shipped", "delivered"].includes(s.status as string));
const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const eventsOf = (oid: string, type?: string) => mock.store.table("order_events").filter((e) => e.order_id === oid && (!type || e.event_type === type));
const setCard = (name: string, patch: Row) => Object.assign(mock.store.table("cards").find((c) => c.card_name === name)!, patch);
const live = { preview: false };
/** An order exactly as it is: its row, its shipments, its timeline. */
const snapshot = (oid: string) => JSON.stringify({
  order: orderRow(oid), shipments: mock.store.table("bag_shipments").filter((s) => s.order_id === oid), events: eventsOf(oid),
});
/** "It's" as the email's HTML escapes it. */
const ITS = "It(?:'|&#39;|&#x27;|&apos;)s";

before(async () => {
  process.env.SHIPPO_API_TOKEN ??= "shippo_test_dummy";
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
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
  ({ POST: shipManualRoute } = await import("@/app/api/admin/intake/bags/[id]/ship-manual/route"));
});

beforeEach(() => {
  seed();
  sent.length = 0;
  statusWrites.length = 0;
  cookie = TOKEN;
  mock.store.missingTables.clear();
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── One tier shipped by hand, the other still in the shop ──────────────────

/** The Silver bag of CD-3001 entered by hand while its Bronze bag isn't done. */
async function shipSilverByHand() {
  const r = await svc.recordManualShipment(admin, { bagId: W_S, by: "gavin", carrier: "USPS", trackingNumber: N1, service: "Priority Mail" }, live);
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual([r.body.manual, r.body.alreadyShipped, r.body.emailed, r.body.orderShipped, r.body.orderStatus], [true, false, true, false, "in_progress"]);
  assert.deepEqual(
    [r.body.shipment.status, r.body.shipment.trackingNumber, r.body.shipment.labelUrl, r.body.shipment.carrier, r.body.shipment.service, r.body.shipment.costCents],
    ["shipped", N1, null, "USPS", "Priority Mail", null],
  );
  assert.equal(r.body.message, `Tracking ${N1} saved for bag CD-3001-S. Marked shipped and the customer was emailed the tracking. 1 more bag of this order still to ship.`);

  // The bag's row: shipped, the typed carrier and number, no label file, no cost
  const row = liveOf(W_S)!;
  assert.deepEqual(
    [row.status, row.label_url, row.tracking_number, row.tracking_url, row.carrier, row.service, row.cost_cents ?? null, row.created_by, row.shipped_by, row.package_id ?? null],
    ["shipped", null, N1, trackingLink(N1, "USPS", null), "USPS", "Priority Mail", null, "gavin", "gavin", null],
  );
  assert.ok(row.purchased_at && row.shipped_at && row.email_sent_at);
  assert.equal(liveOf(W_B), undefined, "the Bronze bag is still unshipped");

  // The order stays in the shop (no tracking on it: nothing ships or delivers it from Silver's number)
  assert.deepEqual([orderRow(TWO).status, orderRow(TWO).tracking_number, orderRow(TWO).return_label_url], ["in_progress", null, null]);
  assert.deepEqual(statusWrites.filter((w) => w.orderId === TWO), []);

  // One email, with that tracking
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "cd-3001@example.com");
  assert.match(sent[0].html, new RegExp(N1));
  assert.match(sent[0].html, /This package has 1 of your cards: Venusaur\. Your other cards will ship separately\./);

  // The timeline: a staff-only line for the typed-in tracking, the customer's line for the package
  assert.deepEqual(eventsOf(TWO, "bag_label_bought").map((e) => [e.description, e.is_customer_visible, e.created_by, (e.metadata as Row).manual]), [[
    `Tracking entered by hand for bag CD-3001-S (USPS Priority Mail) by gavin: no label was bought here. Tracking: ${N1}`, false, "gavin", true,
  ]]);
  assert.deepEqual(eventsOf(TWO, "bag_shipped").map((e) => [e.description, e.is_customer_visible]), [[
    `Return package shipped with 1 of your cards (Venusaur). Tracking: ${N1}`, true,
  ]]);
  assert.equal(eventsOf(TWO, "status_updated").length, 0);

  const rs = await svc.loadOrderReturnShipping(admin, TWO);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next, b.shipment?.trackingNumber ?? null, b.shipment?.labelUrl ?? null]), [
    ["CD-3001-S", "shipped", N1, null], ["CD-3001-B", "blocked", null, null],
  ]);
}

test("two bags, Silver done and Bronze not: Silver's typed-in tracking ships it alone (one email, the order stays in progress); then Bronze's ships the order back", async () => {
  await shipSilverByHand();

  setCard("Eevee", { completed: true, completed_at: AFTER_T });
  const r = await svc.recordManualShipment(admin, { bagId: W_B, by: "sam", carrier: "UPS", trackingNumber: UPS1 }, live);
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual([r.body.manual, r.body.emailed, r.body.orderShipped, r.body.orderStatus], [true, true, true, "shipped_back"]);
  assert.equal(r.body.message, `Tracking ${UPS1} saved for bag CD-3001-B. Marked shipped and the customer was emailed the tracking. Every bag has shipped: the order is Shipped Back.`);
  assert.deepEqual([liveOf(W_B)!.status, liveOf(W_B)!.carrier, liveOf(W_B)!.service ?? null, liveOf(W_B)!.tracking_url], ["shipped", "UPS", null, trackingLink(UPS1, "UPS", null)]);
  // The order carries the LAST package's tracking
  assert.deepEqual([orderRow(TWO).status, orderRow(TWO).tracking_number], ["shipped_back", UPS1]);
  assert.deepEqual(eventsOf(TWO, "status_updated").map((e) => e.description), [`Status updated to: Shipped Back — Tracking: ${UPS1}`]);
  assert.equal(sent.length, 2, "one email per package, no status email");
  assert.match(sent[1].html, new RegExp(UPS1));
  assert.match(sent[1].html, new RegExp(`This package has 1 of your cards: Eevee\\. ${ITS} the last package of your order\\.`));
  assert.match(String(eventsOf(TWO, "bag_label_bought").at(-1)!.description), /^Tracking entered by hand for bag CD-3001-B \(UPS\) by sam: no label was bought here\./);
});

test("two bags: Silver typed in, then Bronze's own bought label ships the order back with Bronze's tracking", async () => {
  await shipSilverByHand();
  setCard("Eevee", { completed: true, completed_at: AFTER_T });
  const { port, calls } = fakeShippo();
  const b = await svc.buyBagLabel(admin, { bagId: W_B, by: "gavin" }, { shippo: port, preview: false });
  assert.ok(b.ok, JSON.stringify(b.body));
  assert.equal(calls.transactions.length, 1);
  assert.equal(orderRow(TWO).status, "in_progress", "bought only: the order waits for Mark shipped");
  const s = await svc.markBagShipped(admin, { bagId: W_B, by: "gavin" }, live);
  assert.ok(s.ok && s.body.emailed && s.body.orderShipped, JSON.stringify(s.body));
  assert.deepEqual([orderRow(TWO).status, orderRow(TWO).tracking_number], ["shipped_back", "9400TL1"]);
  assert.equal(sent.length, 2);
  assert.match(sent[1].html, new RegExp(`This package has 1 of your cards: Eevee\\. ${ITS} the last package of your order\\.`));
});

// ─── CD-2383: the order's return label took one bag, the other typed in later ──

test("CD-2383 (the label's time from the timeline line): the bag it took is refused; the later bag typed in sets the order back to Completed, then Shipped Back with its tracking, one email", async () => {
  const before = snapshot(SPLIT);
  const took = await svc.recordManualShipment(admin, { bagId: X_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!took.ok && took.status === 409);
  assert.equal(took.body.error, IN_ORDER_LABEL_ERROR);
  assert.deepEqual(took.body.orderLabel, { labelUrl: ORDER_PAGE_LABEL, trackingNumber: "9400X" });
  assert.equal(snapshot(SPLIT), before, "nothing saved");
  assert.equal(sent.length, 0);

  const r = await svc.recordManualShipment(admin, { bagId: X_B, by: "gavin", carrier: "UPS", trackingNumber: UPS1 }, live);
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual([r.body.manual, r.body.emailed, r.body.orderShipped, r.body.orderStatus], [true, true, true, "shipped_back"]);
  assert.equal(r.body.message, `Tracking ${UPS1} saved for bag CD-2383-B. Marked shipped and the customer was emailed the tracking. Every bag has shipped: the order is Shipped Back.`);
  // Delivered -> Completed (back in the shop) -> Shipped Back with the typed-in tracking
  assert.deepEqual(statusWrites.filter((w) => w.orderId === SPLIT).map((w) => w.status), ["completed", "shipped_back"]);
  const o = orderRow(SPLIT);
  assert.deepEqual([o.status, o.tracking_number], ["shipped_back", UPS1]);
  assert.deepEqual([o.return_label_url, o.outbound_tracking_number], [ORDER_PAGE_LABEL, "9400X"], "the order page's label stays the order's");
  assert.equal(shipmentsOf(X_S).length, 0, "the Silver bag still has no row of its own");

  const manual = eventsOf(SPLIT, "bag_label_bought");
  assert.deepEqual(manual.map((e) => [e.description, e.is_customer_visible]), [[
    `Tracking entered by hand for bag CD-2383-B (UPS) by gavin: no label was bought here. Tracking: ${UPS1} The order was set back to Completed first: this bag wasn't finished when the order's return label was bought (it took bag CD-2383-S).`,
    false,
  ]]);
  const meta = manual[0].metadata as Row;
  assert.deepEqual([meta.order_status_from, meta.order_status_to, meta.manual, meta.carrier], ["delivered", "completed", true, "UPS"]);
  assert.deepEqual(eventsOf(SPLIT, "status_updated").map((e) => e.description).slice(-1), [`Status updated to: Shipped Back — Tracking: ${UPS1}`]);

  assert.equal(sent.length, 1, "one email: the package's, not the status email too");
  assert.match(sent[0].html, new RegExp(UPS1));
  assert.match(sent[0].html, new RegExp(`This package has 1 of your cards: Pikachu\\. ${ITS} the last package of your order\\.`));

  // Afterwards: still refused for the bag the label took; the order page lists both labels
  const again = await svc.recordManualShipment(admin, { bagId: X_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!again.ok && again.status === 409 && again.body.error === IN_ORDER_LABEL_ERROR);
  const rs = await svc.loadOrderReturnShipping(admin, SPLIT);
  assert.deepEqual(rs.orderLabelBagIds, [X_S]);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next, !!b.orderLabel, b.shipment?.trackingNumber ?? null]), [
    ["CD-2383-S", "blocked", true, null], ["CD-2383-B", "shipped", false, UPS1],
  ]);
  assert.deepEqual(rs.history.map((h) => [h.bagCode, h.labelUrl, h.manual ?? false, h.trackingNumber, h.status, h.carrier]), [
    [null, ORDER_PAGE_LABEL, false, "9400X", "shipped", "USPS"],
    ["CD-2383-B", null, true, UPS1, "shipped", "UPS"],
  ]);
  assert.equal(sent.length, 1);
});

test("CD-2383 with the label's record row (no bag): the same, the bag the label took refused", async () => {
  const took = await svc.recordManualShipment(admin, { bagId: R_G, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!took.ok && took.status === 409 && took.body.error === IN_ORDER_LABEL_ERROR);
  const r = await svc.recordManualShipment(admin, { bagId: R_S, by: "gavin", carrier: "USPS", trackingNumber: N2, service: "Ground Advantage" }, live);
  assert.ok(r.ok, JSON.stringify(r.body));
  assert.deepEqual(statusWrites.filter((w) => w.orderId === REC).map((w) => w.status), ["completed", "shipped_back"]);
  assert.deepEqual([orderRow(REC).status, orderRow(REC).tracking_number, orderRow(REC).return_label_url], ["shipped_back", N2, REC_LABEL]);
  // The label's record is left as it was
  assert.deepEqual(mock.store.table("bag_shipments").filter((s) => s.order_id === REC && !s.bag_id).map((s) => [s.status, s.label_url]), [["shipped", REC_LABEL]]);
  assert.match(String(eventsOf(REC, "bag_label_bought")[0].description), /The order was set back to Completed first: this bag wasn't finished when the order's return label was bought \(it took bag CD-2390-G\)\.$/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, new RegExp(`This package has 1 of your cards: Gengar\\. ${ITS} the last package of your order\\.`));
});

test("CD-2383 when the label's time isn't known (no record, no line): it covers every bag, so typing tracking is refused", async () => {
  const rows = mock.store.table("order_events");
  rows.splice(rows.findIndex((e) => e.description === PURCHASED_EVENT), 1);
  const before = snapshot(SPLIT);
  const r = await svc.recordManualShipment(admin, { bagId: X_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!r.ok && r.status === 409);
  assert.equal(r.body.error, ORDER_LABEL_ERROR);
  assert.equal(snapshot(SPLIT), before);
  assert.equal(sent.length, 0);
});

test("CD-2383: a save that fails (before 20261207_manual_tracking.sql) leaves the order as it was, Delivered with its tracking", async () => {
  const before = snapshot(SPLIT);
  // The database before the migration: a row with no label file breaks bag_shipments_label_shape
  const old = clientWith([{
    method: "POST", table: "bag_shipments", status: 400,
    body: { code: "23514", message: 'new row for relation "bag_shipments" violates check constraint "bag_shipments_label_shape"', details: null, hint: null },
  }]);
  const r = await svc.recordManualShipment(old, { bagId: X_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!r.ok && r.status === 500);
  assert.equal(r.body.error, MIGRATION_ERROR);
  // "Nothing was saved": the order isn't set back to Completed (the tracking check would ship it again from the old label)
  assert.equal(snapshot(SPLIT), before);
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["delivered", "9400X"]);
  assert.deepEqual(statusWrites, []);
  assert.equal(sent.length, 0);

  // Any other failed save: the same
  const broken = clientWith([{ method: "POST", table: "bag_shipments", status: 500, body: { code: "XX000", message: "injected failure", details: null, hint: null } }]);
  const f = await svc.recordManualShipment(broken, { bagId: X_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!f.ok && f.status === 500 && /^Couldn't save the tracking \(injected failure\)\. Nothing was saved\.$/.test(f.body.error), JSON.stringify(f.body));
  assert.equal(snapshot(SPLIT), before);
  assert.deepEqual(statusWrites, []);

  // Saved, but the order can't be set back to Completed: the typed-in row is taken back (nothing went to the customer)
  const stuck = clientWith([{ method: "PATCH", table: "orders", status: 500, body: { code: "XX000", message: "injected failure", details: null, hint: null } }]);
  const s = await svc.recordManualShipment(stuck, { bagId: X_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!s.ok && s.status === 500);
  assert.equal(s.body.error, "The order couldn't be set back to Completed for this package (injected failure). Nothing was saved.");
  assert.equal(snapshot(SPLIT), before);
  assert.equal(sent.length, 0);
  // ... and entering it again once the database answers works
  const ok = await svc.recordManualShipment(admin, { bagId: X_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(ok.ok && ok.body.orderShipped, JSON.stringify(ok.body));
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["shipped_back", N1]);
});

// ─── The same number again, another number, a label being bought ───────────

test("the same tracking number again is Mark shipped's repeat (no second email); another number on a bag with a label is refused, nothing saved", async () => {
  await shipSilverByHand();
  const again = await svc.recordManualShipment(admin, { bagId: W_S, by: "sam", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(again.ok, JSON.stringify(again.body));
  if (again.ok) {
    assert.deepEqual([again.body.manual, again.body.alreadyShipped, again.body.emailed, again.body.orderShipped], [true, true, false, false]);
    assert.equal(again.body.message, "This bag was already marked shipped. No second email was sent.");
  }
  assert.equal(sent.length, 1, "no second email");
  assert.equal(shipmentsOf(W_S).length, 1, "no second row");
  assert.deepEqual([eventsOf(TWO, "bag_label_bought").length, eventsOf(TWO, "bag_shipped").length], [1, 1]);

  const before = snapshot(TWO);
  const other = await svc.recordManualShipment(admin, { bagId: W_S, by: "sam", carrier: "USPS", trackingNumber: N2 }, live);
  assert.ok(!other.ok && other.status === 409);
  assert.equal(other.body.error, `Bag CD-3001-S already has a return label (tracking ${N1}). To ship it with another, use "Buy another return label" first. Nothing was saved.`);
  assert.equal(snapshot(TWO), before);
  assert.equal(sent.length, 1);

  // A bag with a label bought here: another number is refused; its own number marks it shipped (Mark shipped)
  setCard("Eevee", { completed: true, completed_at: AFTER_T });
  const { port, calls } = fakeShippo();
  assert.ok((await svc.buyBagLabel(admin, { bagId: W_B, by: "gavin" }, { shippo: port, preview: false })).ok);
  const beforeB = snapshot(TWO);
  const wrong = await svc.recordManualShipment(admin, { bagId: W_B, by: "gavin", carrier: "USPS", trackingNumber: N2 }, live);
  assert.ok(!wrong.ok && wrong.status === 409);
  assert.equal(wrong.body.error, `Bag CD-3001-B already has a return label (tracking 9400TL1). To ship it with another, use "Buy another return label" first. Nothing was saved.`);
  assert.equal(snapshot(TWO), beforeB);
  assert.equal(calls.transactions.length, 1, "nothing bought");
  const own = await svc.recordManualShipment(admin, { bagId: W_B, by: "gavin", carrier: "USPS", trackingNumber: "9400TL1" }, live);
  assert.ok(own.ok && own.body.emailed && own.body.orderShipped && !own.body.alreadyShipped, JSON.stringify(own.body));
  assert.deepEqual([liveOf(W_B)!.status, liveOf(W_B)!.label_url, shipmentsOf(W_B).length], ["shipped", "https://shippo.test/label-1.pdf", 1]);
  assert.deepEqual([orderRow(TWO).status, orderRow(TWO).tracking_number], ["shipped_back", "9400TL1"]);
  assert.equal(sent.length, 2);
});

test("a label being bought for the bag right now: refused (in progress), nothing saved", async () => {
  mock.store.table("bag_shipments").push({ id: id(601), bag_id: W_S, order_id: TWO, status: "claimed", order_label: false, claimed_at: new Date().toISOString(), created_by: "sam" });
  const before = snapshot(TWO);
  const r = await svc.recordManualShipment(admin, { bagId: W_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!r.ok && r.status === 409);
  assert.deepEqual(r.body, { error: "A label for this bag is being bought right now. Wait a few seconds, then reload. Nothing was saved.", inProgress: true });
  assert.equal(snapshot(TWO), before);
  assert.equal(sent.length, 0);
});

// ─── One package of several bags; a 'together' order ───────────────────────

test("a 'together' order: leaving a ready bag out is refused (splitNeeded); both bags in one package go with one email and ship the order back", async () => {
  const before = snapshot(TOG);
  const alone = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!alone.ok && alone.status === 409);
  assert.deepEqual(alone.body, {
    error: "The customer asked for everything in one package, and bag CD-3004-S isn't in this one. Tick it if it went in the same box, or choose to ship this bag on its own. Nothing was saved.",
    splitNeeded: true, leftOut: ["CD-3004-S"],
  });
  assert.equal(snapshot(TOG), before);

  const r = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1, together: [T_S] }, live);
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual([r.body.manual, r.body.emailed, r.body.orderShipped, r.body.orderStatus, r.body.packageBags], [true, true, true, "shipped_back", ["CD-3004-G", "CD-3004-S"]]);
  assert.equal(r.body.message, `Tracking ${N1} saved for bags CD-3004-G + CD-3004-S. Bags CD-3004-G + CD-3004-S went in one package. Marked shipped and the customer was emailed the tracking. Every bag has shipped: the order is Shipped Back.`);
  // One package: both rows share the lead's id as package_id, the same number, no label file
  const g = liveOf(T_G)!, s = liveOf(T_S)!;
  assert.deepEqual([g.package_id, s.package_id], [g.id, g.id]);
  assert.deepEqual([g.status, s.status, g.tracking_number, s.tracking_number, g.label_url, s.label_url], ["shipped", "shipped", N1, N1, null, null]);
  assert.deepEqual([orderRow(TOG).status, orderRow(TOG).tracking_number], ["shipped_back", N1]);
  assert.equal(sent.length, 1, "one email for the package");
  assert.match(sent[0].html, /Everything comes back together in this one package: all 2 of your cards \(Articuno, Raichu\)\./);
  assert.deepEqual(eventsOf(TOG, "bag_label_bought").map((e) => e.description), [
    `Tracking entered by hand for bags CD-3004-G + CD-3004-S (one package) (USPS) by gavin: no label was bought here. Tracking: ${N1}`,
  ]);
  assert.equal((eventsOf(TOG, "bag_label_bought")[0].metadata as Row).package_id, g.id);
  assert.deepEqual(eventsOf(TOG, "bag_shipped").map((e) => e.description), [`Bags CD-3004-G + CD-3004-S shipped together in one package by gavin. Tracking: ${N1}`]);

  // The same number from the package's other bag: Mark shipped's repeat, nothing new
  const fromMate = await svc.recordManualShipment(admin, { bagId: T_S, by: "sam", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(fromMate.ok && fromMate.body.alreadyShipped && !fromMate.body.emailed, JSON.stringify(fromMate.body));
  // The same package typed again (a double tap, both bags ticked): the repeat too, never a refusal that sends staff to buy another label
  const twice = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1, together: [T_S] }, live);
  assert.ok(twice.ok && twice.body.alreadyShipped && !twice.body.emailed, JSON.stringify(twice.body));
  assert.equal(sent.length, 1);
  assert.equal(mock.store.table("bag_shipments").filter((x) => x.order_id === TOG).length, 2);

  // One entry in the label history, naming both bags, typed in
  const rs = await svc.loadOrderReturnShipping(admin, TOG);
  assert.deepEqual(rs.history.map((h) => [h.bagCode, h.manual ?? false, h.labelUrl, h.trackingNumber, h.packageBags?.map((p) => p.code)]), [
    ["CD-3004-G", true, null, N1, ["CD-3004-G", "CD-3004-S"]],
  ]);
});

test("a 'together' order split on purpose (split: true): the bag goes alone, the order waits for the other", async () => {
  const r = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1, split: true }, live);
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual([r.body.orderShipped, r.body.orderStatus, r.body.packageBags], [false, "completed", undefined]);
  assert.deepEqual([liveOf(T_G)!.status, liveOf(T_G)!.package_id ?? null, liveOf(T_S)], ["shipped", null, undefined]);
  assert.match(sent[0].html, /This package has 1 of your cards: Articuno\. Your other cards will ship separately\./);
  assert.match(r.body.message, /1 more bag of this order still to ship\.$/);
  // The other bag later, on its own: nothing left out now, no split asked
  const s = await svc.recordManualShipment(admin, { bagId: T_S, by: "gavin", carrier: "USPS", trackingNumber: N2 }, live);
  assert.ok(s.ok && s.body.orderShipped, JSON.stringify(s.body));
  assert.deepEqual([orderRow(TOG).status, orderRow(TOG).tracking_number], ["shipped_back", N2]);
  assert.equal(sent.length, 2);
});

test("bags ticked to go together: another order's bag (400), a bag with its own label (409), a bag that isn't ready (409); nothing saved", async () => {
  const before = snapshot(TOG);
  const stranger = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1, together: [O_G] }, live);
  assert.ok(!stranger.ok && stranger.status === 400);
  assert.equal(stranger.body.error, "A bag ticked to ship together isn't a bag of this order. Reload the page. Nothing was saved.");

  setCard("Raichu", notDone);
  const notReady = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1, together: [T_S] }, live);
  assert.ok(!notReady.ok && notReady.status === 409);
  assert.equal(notReady.body.error, "Bag CD-3004-S: 1 card isn't marked done yet (Raichu).");
  assert.equal(snapshot(TOG), before);
  setCard("Raichu", { completed: true, completed_at: BEFORE_T });

  // Silver typed in on its own first (split), then Gold ticked with it
  assert.ok((await svc.recordManualShipment(admin, { bagId: T_S, by: "gavin", carrier: "USPS", trackingNumber: N2, split: true }, live)).ok);
  const beforeG = snapshot(TOG);
  const labelled = await svc.recordManualShipment(admin, { bagId: T_G, by: "gavin", carrier: "USPS", trackingNumber: N1, together: [T_S] }, live);
  assert.ok(!labelled.ok && labelled.status === 409);
  assert.equal(labelled.body.error, "Bag CD-3004-S already has its own return label. Untick it. Nothing was saved.");
  assert.equal(snapshot(TOG), beforeG);
  assert.equal(sent.length, 1);
});

// ─── Refusals ───────────────────────────────────────────────────────────────

test("refused: preview mode, a bag that isn't there, the ship check, the order's status, before the migration; nothing saved, no email", async () => {
  const before = snapshot(TWO);
  const preview = await svc.recordManualShipment(admin, { bagId: W_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, { preview: true });
  assert.ok(!preview.ok && preview.status === 503 && preview.body.error === PREVIEW_MESSAGE);
  const missing = await svc.recordManualShipment(admin, { bagId: id(299), by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!missing.ok && missing.status === 404 && missing.body.error === "Bag not found");
  // The ship check: a card not done
  const check = await svc.recordManualShipment(admin, { bagId: W_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!check.ok && check.status === 409);
  assert.equal(check.body.error, "1 card isn't marked done yet (Eevee).");
  // ... or every card refunded (its cards go back in the other bag's package)
  setCard("Eevee", { status: "refunded" });
  const refunded = await svc.recordManualShipment(admin, { bagId: W_B, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!refunded.ok && refunded.status === 409);
  assert.equal(refunded.body.error, svc.REFUNDED_BAG_TEXT);
  setCard("Eevee", { status: "active" });
  assert.equal(snapshot(TWO), before);

  // The order's status: cancelled; shipped back by hand (no order label to say a bag was left out)
  const cancelled = await svc.recordManualShipment(admin, { bagId: C_G, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!cancelled.ok && cancelled.status === 409 && cancelled.body.error === "This order is cancelled.");
  orderRow(TWO).status = "shipped_back";
  const back = await svc.recordManualShipment(admin, { bagId: W_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!back.ok && back.status === 409 && back.body.error === "This order is already shipped back.");
  orderRow(TWO).status = "in_progress";

  // Before the bag_shipments migration
  mock.store.missingTables.add("bag_shipments");
  const pre = await svc.recordManualShipment(admin, { bagId: W_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!pre.ok && pre.status === 500 && pre.body.shipmentsReady === false);
  assert.match(pre.body.error, /20261125_bag_shipments\.sql.*Nothing was saved\.$/);
  mock.store.missingTables.clear();

  // Before 20261207_manual_tracking.sql (a row with no label file is refused by the database)
  const old = clientWith([{
    method: "POST", table: "bag_shipments", status: 400,
    body: { code: "23514", message: 'new row for relation "bag_shipments" violates check constraint "bag_shipments_label_shape"', details: null, hint: null },
  }]);
  const noMigration = await svc.recordManualShipment(old, { bagId: W_S, by: "gavin", carrier: "USPS", trackingNumber: N1 }, live);
  assert.ok(!noMigration.ok && noMigration.status === 500 && noMigration.body.error === MIGRATION_ERROR);

  assert.equal(snapshot(TWO), before);
  assert.equal(mock.store.table("bag_shipments").filter((s) => s.bag_id).length, 0);
  assert.equal(sent.length, 0);
});

// ─── The label history and the packing page ────────────────────────────────

test("the label history and the packing page show the typed-in row: manual, no label file, no cost", async () => {
  await shipSilverByHand();
  const rs = await svc.loadOrderReturnShipping(admin, TWO);
  assert.equal(rs.history.length, 1);
  const [h] = rs.history;
  assert.deepEqual(
    [h.bagId, h.bagCode, h.tierName, h.status, h.carrier, h.service, h.trackingNumber, h.trackingUrl, h.labelUrl, h.manual, h.costCents, h.boughtBy, !!h.boughtAt, !!h.shippedAt],
    [W_S, "CD-3001-S", "Silver", "shipped", "USPS", "Priority Mail", N1, trackingLink(N1, "USPS", null), null, true, null, "gavin", true, true],
  );
  const page = await svc.loadPacking(admin, W_S);
  assert.ok(page.ok, JSON.stringify(page.body));
  if (!page.ok) return;
  assert.deepEqual([page.body.next, page.body.canBuy, page.body.shipment?.labelUrl, page.body.shipment?.trackingNumber], ["shipped", false, null, N1]);
  assert.deepEqual(page.body.history.map((x) => [x.manual, x.labelUrl, x.trackingNumber]), [[true, null, N1]]);
  // A bought label's entry isn't marked manual
  setCard("Eevee", { completed: true, completed_at: AFTER_T });
  const { port } = fakeShippo();
  assert.ok((await svc.buyBagLabel(admin, { bagId: W_B, by: "gavin" }, { shippo: port, preview: false })).ok);
  const after = await svc.loadOrderReturnShipping(admin, TWO);
  assert.deepEqual(after.history.map((x) => [x.bagCode, x.manual ?? false, x.labelUrl]), [
    ["CD-3001-B", false, "https://shippo.test/label-1.pdf"], ["CD-3001-S", true, null],
  ]);
});

// ─── The request body ──────────────────────────────────────────────────────

test("parseManualShipment: carrier, tracking number and service checked; the number cleaned, a listed carrier in its own spelling", () => {
  assert.deepEqual(parseManualShipment({ carrier: " usps ", trackingNumber: "9400 1000-0000 0000 0000 00", service: "  Priority   Mail " }), {
    ok: true, carrier: "USPS", trackingNumber: "9400100000000000000000", service: "Priority Mail", together: [],
  });
  assert.deepEqual(parseManualShipment({ carrier: "Canada  Post", trackingNumber: "ez-1234 5678 9", service: "", together: [W_B] }), {
    ok: true, carrier: "Canada Post", trackingNumber: "EZ123456789", service: null, together: [W_B],
  });
  assert.deepEqual(parseManualShipment({ carrier: "UPS", trackingNumber: "1z999aa10123456784", service: null }), {
    ok: true, carrier: "UPS", trackingNumber: UPS1, service: null, together: [],
  });

  const err = (raw: unknown) => {
    const r = parseManualShipment(raw);
    assert.ok(!r.ok, JSON.stringify(raw));
    return r.ok ? "" : r.error;
  };
  for (const raw of [null, undefined, "USPS 9400", [], 7]) assert.equal(err(raw), "Send the carrier and the tracking number.");
  for (const carrier of [undefined, "", "   ", 12, null]) assert.equal(err({ carrier, trackingNumber: N1 }), "Choose the carrier.");
  assert.equal(err({ carrier: "X".repeat(31), trackingNumber: N1 }), "The carrier's name is too long (30 characters at most).");
  for (const trackingNumber of [undefined, "", "1234567", "1".repeat(41), "9400#11111111", "9400_1111111", 94001111111, "9400.1111.1111"]) {
    assert.equal(err({ carrier: "USPS", trackingNumber }), "Type the tracking number (8 to 40 letters and digits).", String(trackingNumber));
  }
  assert.equal(err({ carrier: "USPS", trackingNumber: N1, service: "S".repeat(61) }), "The service is too long (60 characters at most).");
  assert.equal(err({ carrier: "USPS", trackingNumber: N1, service: 5 }), "The service is too long (60 characters at most).");
  assert.equal(err({ carrier: "USPS", trackingNumber: N1, together: "not-a-list" }), "together must be a list of bag ids.");
  assert.equal(err({ carrier: "USPS", trackingNumber: N1, together: ["not-a-uuid"] }), "Reload the page: a bag to ship together isn't valid.");

  assert.equal(cleanTrackingNumber("  9400-1111 2222 3333 4444 55 "), "9400111122223333444455");
  assert.equal(cleanTrackingNumber("12345678"), "12345678");
  assert.equal(cleanTrackingNumber("1234567"), null);
  assert.equal(cleanTrackingNumber(null), null);
  assert.equal(cleanTrackingNumber(9400111111), null);
});

test("the route: signed out 401, a bad bag id 404, a bad body 400; a good one is saved (cleaned) and split: true reaches the service", async () => {
  const post = (bagId: string, body: unknown) => shipManualRoute(
    new Request(`http://localhost/api/admin/intake/bags/${bagId}/ship-manual`, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ id: bagId }) },
  );
  cookie = null;
  assert.equal((await post(W_S, { carrier: "USPS", trackingNumber: N1 })).status, 401);
  cookie = TOKEN;
  assert.equal((await post("not-a-bag", { carrier: "USPS", trackingNumber: N1 })).status, 404);
  const bad = await post(W_S, { carrier: "USPS", trackingNumber: "123" });
  assert.deepEqual([bad.status, await bad.json()], [400, { error: "Type the tracking number (8 to 40 letters and digits)." }]);
  const notJson = await post(W_S, "{nope");
  assert.deepEqual([notJson.status, await notJson.json()], [400, { error: "Invalid request body." }]);
  assert.equal(mock.store.table("bag_shipments").filter((s) => s.bag_id).length, 0);

  // A 'together' order: without split the service asks; with split: true the bag goes alone
  const asks = await post(T_G, { carrier: "usps", trackingNumber: "9400 1111-1111 1111 1111 11" });
  assert.equal(asks.status, 409);
  assert.equal((await asks.json()).splitNeeded, true);
  const res = await post(T_G, { carrier: "usps", trackingNumber: "9400 1111-1111 1111 1111 11", service: "Priority Mail", split: true });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const body = await res.json() as { manual: boolean; shipment: { trackingNumber: string; carrier: string; shippedBy: string } };
  assert.deepEqual([body.manual, body.shipment.trackingNumber, body.shipment.carrier, body.shipment.shippedBy], [true, N1, "USPS", "gavin"]);
  assert.deepEqual([liveOf(T_G)!.status, liveOf(T_G)!.created_by], ["shipped", "gavin"]);
  assert.equal(sent.length, 1);
});
