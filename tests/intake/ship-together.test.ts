/**
 * Ship tier bags together OR separately (owner, Dec 1 2026: "should be
 * options for both"), the shipping engine and the staff screens' data
 * (lib/intake/shipping), against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs) with a fake Shippo (no label is
 * ever bought) and Resend caught at fetch.
 *
 * Covers: one label for several bags (every bag gets the shipment, the cost
 * once, one email listing every card), claim before buying for a package
 * (two taps / two bags at once buy one label, a bag with a label of its own
 * can't join), Mark shipped from any bag of the package, a 'together' order
 * (finished bags wait for the others, the ship queue lists one package when
 * all are done, staff can still split), another label for a package, a
 * package's bag a step behind its lead, a stale package claim settled from
 * Shippo's history, the customer's packages, and the code before
 * 20261201_ship_together.sql (everything 'separate', combining refused).
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ShippoPort, ShippoTransaction } from "@/lib/intake/shipping/bag-label";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
/** A client whose database has no 20261201_ship_together.sql columns (PostgREST answers 42703). */
let oldAdmin: SupabaseClient;
let svc: typeof import("@/lib/intake/shipping/bag-shipments");
let types: typeof import("@/lib/intake/shipping/types");
let view: typeof import("@/lib/intake/packing-view");
let queue: typeof import("@/lib/intake/shipping/ship-queue");
let packagesMod: typeof import("@/lib/intake/shipping/return-packages");
const sent: { to: unknown; subject: string; html: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders
const SEP = id(101); // separate (the default): Gold + Silver done, Bronze not yet; $600 round-trip insurance
const TOG = id(102); // together: Gold done, Silver not yet; paid for one package
const PAIR = id(103); // separate: Gold + Silver, both done (a second order for races)
// Bags
const S_G = id(201), S_S = id(202), S_B = id(203);
const T_G = id(204), T_S = id(205);
const P_G = id(206), P_S = id(207);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  shipping_cents: 3000, return_shipments_charged: null, return_ship_mode: "separate",
  admin_notes: null, created_at: "2026-11-01T15:00:00+00:00", ...over,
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
    tier: null, status: "active", completed: true, completed_at: "2026-11-24T15:00:00+00:00", current_round: 1, card_seq: cardN,
    card_code: `CD-X-${String(cardN).padStart(2, "0")}`, received_at: "2026-11-16T15:00:00+00:00", awaiting_arrival: false,
    receiving_photo_urls: [], photo_urls: [], location_id: null, located_at: null, refunded_cents: 0, service_ids: [],
    slab_removal_selected: false, pregrade_selected: false, estimated_value_cents: null, ...over,
  };
};
const notDone = { completed: false, completed_at: null };

function seed() {
  cardN = 0;
  mock.store.load({
    tables: {
      orders: [
        order(SEP, "CD-6001", { insurance_type: "round_trip", insurance_declared_value_cents: 60000, return_shipments_charged: 3 }),
        order(TOG, "CD-6002", { return_ship_mode: "together", return_shipments_charged: 1 }),
        order(PAIR, "CD-6003", { return_shipments_charged: 2 }),
      ],
      tier_bags: [
        bag(S_G, SEP, "CD-6001-G", "premium"), bag(S_S, SEP, "CD-6001-S", "expedited"), bag(S_B, SEP, "CD-6001-B", "regular"),
        bag(T_G, TOG, "CD-6002-G", "premium"), bag(T_S, TOG, "CD-6002-S", "expedited"),
        bag(P_G, PAIR, "CD-6003-G", "premium"), bag(P_S, PAIR, "CD-6003-S", "expedited"),
      ],
      cards: [
        card(SEP, S_G, "Venusaur", { estimated_value_cents: 20000 }), card(SEP, S_G, "Mewtwo", { estimated_value_cents: 10000 }),
        card(SEP, S_S, "Pikachu", { estimated_value_cents: 10000 }),
        card(SEP, S_B, "Eevee", { estimated_value_cents: 20000, ...notDone }),
        card(TOG, T_G, "Charizard"), card(TOG, T_S, "Blastoise", notDone), card(TOG, T_S, "Squirtle"),
        card(PAIR, P_G, "Lugia"), card(PAIR, P_S, "Togepi"),
      ],
      order_events: [],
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
function fakeShippo(behaviour: { delayMs?: number; throwOnTx?: boolean; fail?: boolean } = {}) {
  const calls = { shipments: [] as Row[], transactions: [] as Row[] };
  let quotes = 0;
  let labels = 0;
  const port: ShippoPort = {
    async createShipment(input) {
      calls.shipments.push(input);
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
      if (behaviour.delayMs) await new Promise((r) => setTimeout(r, behaviour.delayMs));
      if (behaviour.throwOnTx) throw new Error("socket hang up");
      if (behaviour.fail) return { httpStatus: 200, body: { status: "ERROR", messages: [{ text: "The address is invalid" }] } };
      labels++;
      return {
        httpStatus: 201,
        body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400TOG${labels}`, tracking_url_provider: `https://tools.usps.com/track?n=${labels}`, object_id: `tx_${labels}` },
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
const opts = (port: ShippoPort, over: Row = {}) => ({ shippo: port, preview: false, ...over });

/** PostgREST's answer for a column that isn't in the database yet. */
const missingColumn = (column: string) => new Response(
  JSON.stringify({ code: "42703", message: `column ${column} does not exist`, details: null, hint: null }),
  { status: 400, headers: { "Content-Type": "application/json" } },
);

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
  // Before 20261201_ship_together.sql: any request naming package_id or return_ship_mode is refused as PostgREST does
  const oldFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = decodeURIComponent(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = typeof init?.body === "string" ? init.body : "";
    if (url.includes("/rest/v1/bag_shipments") && (url.includes("package_id") || body.includes("package_id"))) return missingColumn("bag_shipments.package_id");
    if (url.includes("/rest/v1/orders") && (url.includes("return_ship_mode") || body.includes("return_ship_mode"))) return missingColumn("orders.return_ship_mode");
    const res = await globalThis.fetch(input, init);
    // select=* reads every column: the old database has no return_ship_mode
    if (url.includes("/rest/v1/orders") && res.ok && (init?.method ?? "GET") === "GET") {
      const json = await res.json();
      const strip = (o: Row) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== "return_ship_mode"));
      const out = Array.isArray(json) ? json.map(strip) : json && typeof json === "object" ? strip(json) : json;
      return new Response(JSON.stringify(out), { status: res.status, headers: res.headers });
    }
    return res;
  }) as typeof fetch;
  oldAdmin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false }, global: { fetch: oldFetch } });
  svc = await import("@/lib/intake/shipping/bag-shipments");
  types = await import("@/lib/intake/shipping/types");
  view = await import("@/lib/intake/packing-view");
  queue = await import("@/lib/intake/shipping/ship-queue");
  packagesMod = await import("@/lib/intake/shipping/return-packages");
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

// ─── Pure rules ─────────────────────────────────────────────────────────

test("returnShipMode: 'together' only when the column says so; everything else is 'separate'", () => {
  assert.equal(types.returnShipMode({ return_ship_mode: "together" }), "together");
  assert.equal(types.returnShipMode({ return_ship_mode: "separate" }), "separate");
  assert.equal(types.returnShipMode({ return_ship_mode: null }), "separate");
  assert.equal(types.returnShipMode({}), "separate", "column missing (before the migration)");
  assert.equal(types.returnShipMode(null), "separate");
  assert.equal(types.returnShipMode({ return_ship_mode: "TOGETHER" }), "separate");
  assert.equal(types.shipModeText("together"), "Everything together in one package");
  assert.equal(types.shipModeText("separate"), "Each tier as soon as it's done");
  assert.equal(types.paidPackagesText(2), "Customer paid for 2 return packages");
  assert.equal(types.paidPackagesText(1), "Customer paid for 1 return package");
  assert.equal(types.paidPackagesText(null), "No return shipping paid");
  assert.ok(types.isMissingShipModeColumn({ code: "42703", message: "column orders.return_ship_mode does not exist" }));
  assert.ok(types.isMissingPackageColumn({ code: "42703", message: "column bag_shipments.package_id does not exist" }));
  assert.ok(!types.isMissingPackageColumn({ code: "PGRST205", message: "Could not find the table 'public.bag_shipments' in the schema cache" }));
});

test("parseTogether: bag ids, no repeats, a bounded list", () => {
  assert.deepEqual(types.parseTogether(undefined), { ok: true, bagIds: [] });
  assert.deepEqual(types.parseTogether([S_S, S_S, ` ${S_B} `]), { ok: true, bagIds: [S_S, S_B] });
  assert.equal(types.parseTogether("x").ok, false);
  assert.equal(types.parseTogether(["not-a-uuid"]).ok, false);
  assert.equal(types.parseTogether(Array.from({ length: 13 }, (_, i) => id(900 + i))).ok, false);
});

test("words: the buy button, the questions, a package's history entry, the customer's packages", () => {
  assert.equal(view.togetherBuyText(0), "Buy return label");
  assert.equal(view.togetherBuyText(2), "Buy one label for 3 bags");
  assert.equal(view.togetherMoneyLine(3), "Customer paid for 3 return packages. Combining or splitting bags doesn't refund or charge the customer anything.");
  assert.equal(view.markShippedQuestion("a@b.c", ["CD-1-G", "CD-1-S"]), "Mark this package (bags CD-1-G + CD-1-S) shipped? The customer will be emailed the tracking number (a@b.c).");
  assert.equal(view.markShippedQuestion("a@b.c"), "Mark this bag shipped? The customer will be emailed the tracking number (a@b.c).");
  assert.equal(view.shipModeLine("together"), "Customer chose: Everything together in one package");
  assert.equal(view.packagesHeadline([
    { bagId: "g", status: "shipped", packageId: "p1" }, { bagId: "s", status: "shipped", packageId: "p1" }, { bagId: "b", status: "none", packageId: null },
  ]), "1 of 2 packages shipped");

  const row = (over: Row) => ({
    id: "x", bag_id: "g", order_id: "o", status: "shipped", carrier: "USPS", service: "Priority Mail", tracking_number: "T1", tracking_url: null,
    label_url: "https://l/1.pdf", shippo_transaction_id: null, shippo_rate_id: null, cost_cents: 985, insurance_cents: null, order_label: false,
    claimed_at: "2026-12-01T10:00:00Z", purchased_at: "2026-12-01T10:00:01Z", shipped_at: null, delivered_at: null, email_sent_at: null,
    created_by: "gavin", shipped_by: null, error: null, package_id: null, ...over,
  }) as never;
  const names: Record<string, { code: string; tierName: string }> = { g: { code: "CD-1-G", tierName: "Gold" }, s: { code: "CD-1-S", tierName: "Silver" }, b: { code: "CD-1-B", tierName: "Bronze" } };
  const h = types.labelHistory([
    row({ id: "lead", package_id: "lead" }), row({ id: "m", bag_id: "s", package_id: "lead", cost_cents: null }), row({ id: "alone", bag_id: "b", tracking_number: "T2", purchased_at: "2026-12-02T10:00:00Z" }),
  ], (bid) => names[bid] ?? null);
  assert.deepEqual(h.map((e) => [e.id, e.costCents, e.packageBags?.map((b) => b.code) ?? null]), [
    ["alone", 985, null], ["lead", 985, ["CD-1-G", "CD-1-S"]],
  ], "one entry per package, its cost once");

  const shown = types.returnPackagesToShow("T2", [
    { id: "lead", status: "shipped", tracking_number: "T1", package_id: "lead" },
    { id: "m", status: "shipped", tracking_number: "T1", package_id: "lead" },
    { id: "alone", status: "shipped", tracking_number: "T2", package_id: null },
  ]);
  assert.deepEqual(shown.map((s) => s.id), ["lead", "alone"]);
  assert.deepEqual(types.returnPackagesToShow("T1", [
    { id: "lead", status: "shipped", tracking_number: "T1", package_id: "lead" },
    { id: "m", status: "shipped", tracking_number: "T1", package_id: "lead" },
  ]), [], "one package for the whole order: the order's single tracking, as before");
});

// ─── Staff combine bags (any order) ─────────────────────────────────────

test("one label for two bags: claimed together before Shippo, every bag gets the label, the cost once", async () => {
  const { port, calls } = fakeShippo();
  // The packing page offers the Silver bag beside the Gold one (Bronze isn't done)
  const page = await svc.loadPacking(admin, S_G);
  assert.ok(page.ok, JSON.stringify(page.body));
  if (!page.ok) return;
  const t = page.body.together!;
  assert.deepEqual([t.mode, t.ready, t.packagesPaid, t.suggested, t.waiting], ["separate", true, 3, [], null]);
  assert.deepEqual(t.others.map((o) => [o.bagCode, o.tierName, o.canJoin, o.why]), [
    ["CD-6001-S", "Silver", true, null], ["CD-6001-B", "Bronze", false, "0 of 1 done"],
  ]);

  let atPurchase: Row[] = [];
  const realTx = port.createTransaction;
  port.createTransaction = async (body) => {
    atPurchase = mock.store.table("bag_shipments").map((s) => ({ ...s }));
    return realTx(body);
  };
  const r = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_S] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  // Both bags were claimed (one package) before Shippo was called
  assert.deepEqual(atPurchase.map((s) => [s.bag_id, s.status, s.package_id]).sort(), [[S_G, "claimed", liveOf(S_G)!.id], [S_S, "claimed", liveOf(S_G)!.id]].sort());
  assert.equal(calls.transactions.length, 1, "one label");
  assert.equal((calls.transactions[0] as Row).metadata, "Bags CD-6001-G CD-6001-S");
  assert.deepEqual(r.body.packageBags, ["CD-6001-G", "CD-6001-S"]);
  assert.equal(r.body.message, "One label bought for bags CD-6001-G + CD-6001-S. Print it, pack bags CD-6001-G + CD-6001-S in one package, then tap Mark shipped.");

  const g = liveOf(S_G)!, s = liveOf(S_S)!;
  assert.equal(g.package_id, g.id, "the lead's package is its own id");
  assert.equal(s.package_id, g.id);
  assert.deepEqual([g.status, g.label_url, g.tracking_number, g.cost_cents, g.order_label], ["purchased", "https://shippo.test/label-1.pdf", "9400TOG1", 985, true]);
  assert.deepEqual([s.status, s.label_url, s.tracking_number, s.cost_cents, s.insurance_cents, s.order_label], ["purchased", "https://shippo.test/label-1.pdf", "9400TOG1", null, null, false]);
  // Insurance: the two bags' share of the $600 round trip by declared value ($400 of $600)
  assert.equal(g.insurance_cents, 40000);
  // The order's first label, for the old site and the order page
  assert.equal(orderRow(SEP).return_label_url, "https://shippo.test/label-1.pdf");
  assert.deepEqual(eventsOf(SEP, "bag_label_bought").map((e) => e.description), ["Return label bought for bags CD-6001-G + CD-6001-S (one package) (USPS Priority Mail) by gavin. Tracking: 9400TOG1"]);

  // Every bag reads the label; the packing page of the Silver bag says it's one package
  const sp = await svc.loadPacking(admin, S_S);
  assert.ok(sp.ok);
  if (!sp.ok) return;
  assert.equal(sp.body.next, "print_and_ship");
  assert.equal(sp.body.shipment?.labelUrl, "https://shippo.test/label-1.pdf");
  assert.equal(sp.body.shipment?.costCents, 985, "the package's price shows on every bag");
  assert.deepEqual(sp.body.together?.packageBags?.map((b) => b.bagCode), ["CD-6001-G", "CD-6001-S"]);
  assert.deepEqual(sp.body.history.map((h) => h.packageBags?.map((b) => b.code)), [["CD-6001-G", "CD-6001-S"]]);
  assert.equal(view.packagesHeadline(sp.body.packages), "0 of 2 packages shipped", "Gold + Silver one package, Bronze another");

  // A repeat (either bag) buys nothing
  const again = await svc.buyBagLabel(admin, { bagId: S_S, by: "gavin" }, opts(port));
  assert.ok(again.ok && again.body.existing);
  assert.equal(calls.transactions.length, 1);
  // The order page's whole-order label is refused while the package's label is live
  assert.equal(await svc.bagLabelInFlight(admin, SEP), true);
});

test("Mark shipped from any bag of the package: every bag shipped, ONE email listing every card", async () => {
  const { port } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_S] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  const ship = await svc.markBagShipped(admin, { bagId: S_S, by: "sam" }, { preview: false });
  assert.ok(ship.ok, JSON.stringify(ship.body));
  if (!ship.ok) return;
  assert.deepEqual([liveOf(S_G)!.status, liveOf(S_S)!.status], ["shipped", "shipped"]);
  assert.deepEqual(ship.body.packageBags, ["CD-6001-G", "CD-6001-S"]);
  assert.equal(sent.length, 1, "one email for the package");
  assert.match(sent[0].html, /This package has 3 of your cards: Venusaur, Mewtwo, Pikachu\. Your other cards will ship separately\./);
  assert.ok(liveOf(S_G)!.email_sent_at && liveOf(S_S)!.email_sent_at);
  assert.deepEqual(eventsOf(SEP, "bag_shipped").map((e) => [e.description, e.is_customer_visible]),
    [["Return package shipped with 3 of your cards (Venusaur, Mewtwo, Pikachu). Tracking: 9400TOG1", true]]);
  assert.equal(orderRow(SEP).status, "in_progress", "Bronze is still in the shop");
  assert.match(ship.body.message, /^Bags CD-6001-G \+ CD-6001-S went in one package\. Marked shipped and the customer was emailed the tracking\. 1 more bag of this order still to ship\.$/);

  // A second tap on the other bag: nothing new
  const twice = await svc.markBagShipped(admin, { bagId: S_G, by: "gavin" }, { preview: false });
  assert.ok(twice.ok && twice.body.alreadyShipped && !twice.body.emailed);
  assert.equal(sent.length, 1);

  // Bronze, separately: the order ships back with the last package
  setCard("Eevee", { completed: true, completed_at: "2026-11-30T15:00:00+00:00" });
  const b = await svc.buyBagLabel(admin, { bagId: S_B, by: "gavin" }, opts(port));
  assert.ok(b.ok && !b.body.packageBags);
  const sb = await svc.markBagShipped(admin, { bagId: S_B, by: "gavin" }, { preview: false });
  assert.ok(sb.ok && sb.body.orderShipped);
  assert.deepEqual([orderRow(SEP).status, orderRow(SEP).tracking_number], ["shipped_back", "9400TOG2"]);
  assert.equal(sent.length, 2);

  // The customer's order page: two packages, the first listing both bags' cards
  const pk = await packagesMod.loadReturnPackages(admin, { id: SEP, tracking_number: "9400TOG2" }, mock.store.table("cards").filter((c) => c.order_id === SEP) as Row[]);
  assert.deepEqual(pk.map((p) => [p.label, p.number, p.cards]), [
    ["Return Tracking: Package 1 of 2", "9400TOG1", "Venusaur, Mewtwo, Pikachu"],
    ["Return Tracking: Package 2 of 2", "9400TOG2", "Eevee"],
  ]);

  // Delivered: both rows of the package by its one tracking number
  const markOrders = async (ids: string[]) => ids;
  const d = await svc.syncBagDeliveries(admin, new Map([["9400TOG1", "DELIVERED"], ["9400TOG2", "DELIVERED"]]), [SEP], markOrders);
  assert.equal(d.shipmentsDelivered, 3);
  assert.ok(d.bagOrderIds.has(SEP));
});

test("one package for the whole order: the email lists every card, the order ships back with it", async () => {
  const { port } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin", together: [P_G] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual(r.body.packageBags, ["CD-6003-S", "CD-6003-G"], "the bag tapped bought it (the lead), the others after it");
  // The order's last package (owner, Dec 7 2026): marked shipped as it is bought, the order Shipped Back with its tracking
  assert.deepEqual([r.body.shippedNow, r.body.orderStatus, r.body.shipment.status, r.body.shipment.trackingNumber], [true, "shipped_back", "shipped", "9400TOG1"]);
  assert.equal(r.body.message, "One label bought for bags CD-6003-S + CD-6003-G, the order's last package. The order is marked Shipped Back with tracking 9400TOG1. The customer was emailed the tracking. Print the label and pack the bags together.");
  assert.deepEqual([liveOf(P_G)!.status, liveOf(P_S)!.status], ["shipped", "shipped"]);
  // Mark shipped after it: nothing new (no second email)
  const ship = await svc.markBagShipped(admin, { bagId: P_G, by: "gavin" }, { preview: false });
  assert.ok(ship.ok && ship.body.alreadyShipped && ship.body.orderShipped && !ship.body.emailed);
  assert.equal(sent.length, 1, "the shipped email only, not the status email too");
  assert.match(sent[0].html, /Everything comes back together in this one package: all 2 of your cards \(Lugia, Togepi\)\./);
  assert.deepEqual(eventsOf(PAIR, "bag_shipped").map((e) => [e.description, e.is_customer_visible]),
    [["Bags CD-6003-S + CD-6003-G shipped together in one package by gavin. Tracking: 9400TOG1", false]]);
  assert.deepEqual([orderRow(PAIR).status, orderRow(PAIR).tracking_number], ["shipped_back", "9400TOG1"]);
  // The customer page: the order's single tracking, as before
  const pk = await packagesMod.loadReturnPackages(admin, { id: PAIR, tracking_number: "9400TOG1" }, mock.store.table("cards").filter((c) => c.order_id === PAIR) as Row[]);
  assert.deepEqual(pk, []);
});

test("claim before buying: two taps, or two bags of the package at once, buy one label", async () => {
  const { port, calls } = fakeShippo({ delayMs: 60 });
  const [a, b] = await Promise.all([
    svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(port)),
    svc.buyBagLabel(admin, { bagId: P_S, by: "sam", together: [P_G] }, opts(port)),
  ]);
  assert.equal(calls.transactions.length, 1, "one purchase");
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const loser = a.ok ? b : a;
  assert.ok(!loser.ok && loser.body.inProgress === true, JSON.stringify(loser.body));
  assert.equal(mock.store.table("bag_shipments").length, 2, "one row per bag, nothing left over");

  // A single label and a package with the same bag at once: one purchase
  seed();
  const two = fakeShippo({ delayMs: 60 });
  const [c1, c2] = await Promise.all([
    svc.buyBagLabel(admin, { bagId: P_G, by: "gavin" }, opts(two.port)),
    svc.buyBagLabel(admin, { bagId: P_S, by: "sam", together: [P_G] }, opts(two.port)),
  ]);
  assert.equal(two.calls.transactions.length, 1);
  assert.deepEqual([c1.status, c2.status].sort(), [200, 409]);
});

test("a bag that can't join: not done, a label of its own, another order's, its package's purchase still running", async () => {
  const { port, calls } = fakeShippo();
  const notReady = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_B] }, opts(port));
  assert.ok(!notReady.ok && notReady.status === 409);
  assert.equal(notReady.body.error, "Bag CD-6001-B: 1 card isn't marked done yet (Eevee).");
  const foreign = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [P_S] }, opts(port));
  assert.ok(!foreign.ok && foreign.status === 400);
  assert.equal(mock.store.table("bag_shipments").length, 0, "nothing claimed");

  const silver = await svc.buyBagLabel(admin, { bagId: S_S, by: "gavin" }, opts(port));
  assert.ok(silver.ok);
  const own = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_S] }, opts(port));
  assert.ok(!own.ok && own.status === 409);
  assert.equal(own.body.error, "Bag CD-6001-S already has its own return label. Untick it. Nothing was bought.");
  assert.equal(calls.transactions.length, 1);
  assert.equal(shipmentsOf(S_G).length, 0, "the Gold bag wasn't claimed");
  // Its packing page says why it can't join
  const page = await svc.loadPacking(admin, S_G);
  assert.ok(page.ok && page.body.together?.others.find((o) => o.bagCode === "CD-6001-S")?.why === "Has its own label (not shipped)");
});

// ─── The customer asked for everything together ─────────────────────────

test("a 'together' order: a finished bag waits for the others, then one package; staff can still split", async () => {
  const { port, calls } = fakeShippo();
  // Gold is done, Silver isn't: Gold waits (not in the ship queue), its page says so
  const page = await svc.loadPacking(admin, T_G);
  assert.ok(page.ok, JSON.stringify(page.body));
  if (!page.ok) return;
  assert.equal(page.body.next, "buy", "it can still be shipped on its own");
  assert.equal(page.body.together?.mode, "together");
  assert.equal(page.body.together?.packagesPaid, 1);
  assert.equal(page.body.together?.waiting, "The customer asked for everything in one package, so this bag waits for CD-6002-S (1 of 2 done). Keep it in the Ready to ship bin, or ship it now on its own.");
  assert.deepEqual(page.body.together?.suggested, []);
  let q = await queue.loadShipQueueBags(admin);
  assert.ok(q.ready && !q.bags.some((b) => b.orderId === TOG), "finished bags of a 'together' order wait for the others");
  assert.ok(q.orderIdsWithBags.has(TOG), "and the order isn't listed as a whole order either");
  let rs = await svc.loadOrderReturnShipping(admin, TOG);
  assert.deepEqual([rs.shipMode, rs.packagesReady, rs.suggestedTogether], ["together", true, []]);
  assert.match(rs.bags.find((b) => b.bagCode === "CD-6002-G")!.waiting ?? "", /waits for CD-6002-S/);

  // Silver done: one package for both, ticked at first
  setCard("Blastoise", { completed: true, completed_at: "2026-11-30T15:00:00+00:00" });
  const ready = await svc.loadPacking(admin, T_G);
  assert.ok(ready.ok && ready.body.together?.waiting === null);
  if (ready.ok) assert.deepEqual(ready.body.together?.suggested, [T_S]);
  q = await queue.loadShipQueueBags(admin);
  const entry = q.bags.filter((b) => b.orderId === TOG);
  assert.equal(entry.length, 1, "one entry for the package");
  assert.deepEqual([entry[0].bagCode, entry[0].packageBags.map((b) => b.bagCode), entry[0].cardCount, entry[0].finished, entry[0].shipMode],
    ["CD-6002-G", ["CD-6002-S"], 3, true, "together"]);
  assert.deepEqual(entry[0].cards.map((c) => [c.name, c.bagCode]), [["Charizard", "CD-6002-G"], ["Blastoise", "CD-6002-S"], ["Squirtle", "CD-6002-S"]]);
  rs = await svc.loadOrderReturnShipping(admin, TOG);
  assert.deepEqual(rs.suggestedTogether.sort(), [T_G, T_S].sort());

  const r = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", together: [T_S] }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  // One label for every bag (owner, Dec 7 2026): the order's last package, shipped as it is bought
  if (r.ok) assert.deepEqual([r.body.shippedNow, r.body.orderStatus], [true, "shipped_back"]);
  assert.deepEqual([orderRow(TOG).status, orderRow(TOG).tracking_number], ["shipped_back", "9400TOG1"]);
  assert.equal(sent.length, 1, "one shipped email for the package");
  q = await queue.loadShipQueueBags(admin);
  const bought = q.bags.filter((b) => b.orderId === TOG);
  assert.deepEqual(bought, [], "shipped: nothing left to print and Mark shipped in the queue");
  rs = await svc.loadOrderReturnShipping(admin, TOG);
  assert.deepEqual(rs.bags.map((b) => [b.bagCode, b.next, b.packageBags.map((x) => x.bagCode)]), [
    ["CD-6002-G", "shipped", ["CD-6002-S"]], ["CD-6002-S", "shipped", ["CD-6002-G"]],
  ]);
  assert.deepEqual(rs.history.map((h) => [h.packageBags?.map((b) => `${b.tierName} ${b.code}`), h.costCents]), [[["Gold CD-6002-G", "Silver CD-6002-S"], 985]]);
  assert.equal(calls.transactions.length, 1);

  // Split instead (another seed): the waiting bag ships on its own only when staff say so (split)
  seed();
  const quiet = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin" }, opts(fakeShippo().port));
  assert.ok(!quiet.ok && quiet.status === 409 && quiet.body.splitNeeded === true);
  assert.equal(quiet.body.error, "The customer asked for everything in one package, and bag CD-6002-S isn't ready yet. To ship this bag on its own now, choose \"Ship this bag now\". Nothing was bought.");
  assert.equal(shipmentsOf(T_G).length, 0);
  const split = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", split: true }, opts(fakeShippo().port));
  assert.ok(split.ok && !split.body.packageBags);
  assert.equal(liveOf(T_G)!.package_id ?? null, null);
});

// ─── Another label for a package ────────────────────────────────────────

test("another label for a package: every bag is set aside, one new label for the same bags", async () => {
  const { port, calls } = fakeShippo();
  await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(port));
  await svc.markBagShipped(admin, { bagId: P_G, by: "gavin" }, { preview: false });
  assert.equal(orderRow(PAIR).status, "shipped_back");
  const member = liveOf(P_S)!;
  // From the member bag's row: the package came back
  const r = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin", replace: { shipmentId: member.id as string, reason: "came_back", note: "bad address" } }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual(r.body.packageBags, ["CD-6003-G", "CD-6003-S"]);
  assert.equal(calls.transactions.length, 2, "one new label");
  assert.equal((calls.transactions[1] as Row).metadata, "Bags CD-6003-G CD-6003-S");
  const old = mock.store.table("bag_shipments").filter((s) => s.status === "replaced");
  assert.equal(old.length, 2, "both bags' rows set aside");
  const g = liveOf(P_G)!, s = liveOf(P_S)!;
  assert.ok(g.replaces_id && s.replaces_id, "each bag's new row points back to its earlier one");
  // The order went back to Completed when the package was set aside ...
  assert.deepEqual(eventsOf(PAIR, "return_label_replaced").map((e) => e.description),
    ["Return label for bags CD-6003-G + CD-6003-S (one package) set aside for another one (Came back to us: bad address) by gavin. Earlier label: USPS Priority Mail, tracking 9400TOG1. The order is back to Completed until the package ships again."]);
  // ... and the new label for both bags is the order's last package (owner, Dec 7 2026): shipped as it is bought,
  // the order Shipped Back again with the new tracking, the customer emailed it once
  assert.deepEqual([g.status, s.status, s.package_id === g.id, g.tracking_number], ["shipped", "shipped", true, "9400TOG2"]);
  assert.deepEqual([r.body.shippedNow, r.body.orderStatus], [true, "shipped_back"]);
  assert.deepEqual([orderRow(PAIR).status, orderRow(PAIR).tracking_number], ["shipped_back", "9400TOG2"]);
  assert.equal(sent.length, 2, "the first package's email, then the new label's");
  assert.match(sent[1].html, /9400TOG2/);
  const ship = await svc.markBagShipped(admin, { bagId: P_S, by: "gavin" }, { preview: false });
  assert.ok(ship.ok && ship.body.alreadyShipped && ship.body.orderShipped && !ship.body.emailed);
  assert.equal(sent.length, 2);
});

// ─── A package's bag a step behind, a stale package claim ───────────────

test("a bag whose save didn't reach it takes the lead's label; one whose lead was given up is released", async () => {
  const lead = { id: id(501), bag_id: P_G, order_id: PAIR, status: "purchased", label_url: "https://shippo.test/x.pdf", tracking_number: "9400X", tracking_url: null,
    carrier: "USPS", service: "Priority Mail", cost_cents: 985, insurance_cents: null, order_label: true, claimed_at: "2026-12-01T10:00:00Z", purchased_at: "2026-12-01T10:00:02Z", created_by: "gavin", package_id: id(501) };
  const member = { id: id(502), bag_id: P_S, order_id: PAIR, status: "claimed", label_url: null, order_label: false, claimed_at: "2026-12-01T10:00:00Z", created_by: "gavin", package_id: id(501) };
  mock.store.table("bag_shipments").push(lead, member);
  const page = await svc.loadPacking(admin, P_S);
  assert.ok(page.ok && page.body.next === "print_and_ship", JSON.stringify(page.ok ? page.body.next : page.body));
  assert.deepEqual([liveOf(P_S)!.status, liveOf(P_S)!.label_url, liveOf(P_S)!.cost_cents ?? null], ["purchased", "https://shippo.test/x.pdf", null]);

  seed();
  mock.store.table("bag_shipments").push({ ...lead, status: "failed", label_url: null, order_label: false, error: "Label purchase failed: no" }, member);
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin" }, opts(port));
  assert.ok(r.ok, JSON.stringify(r.body));
  assert.equal(calls.transactions.length, 1);
  // One label for the same two bags again: the order's last package, so shipped as it is bought (owner, Dec 7 2026)
  if (r.ok) assert.deepEqual([r.body.packageBags, r.body.shippedNow], [["CD-6003-S", "CD-6003-G"], true]);
  assert.deepEqual(shipmentsOf(P_S).map((s) => s.status).sort(), ["failed", "shipped"]);
  assert.equal(liveOf(P_G)!.package_id, liveOf(P_S)!.package_id);
  assert.match(String(shipmentsOf(P_S).find((s) => s.status === "failed")!.error), /its package's purchase was given up/);
});

test("a stale package claim: Shippo's history (\"Bags …\" metadata) saves the label on every bag, nothing bought", async () => {
  const lost = fakeShippo({ throwOnTx: true });
  const first = await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(lost.port));
  assert.ok(!first.ok && first.body.uncertain === true);
  assert.deepEqual([liveOf(P_G)!.status, liveOf(P_S)!.status], ["claimed", "claimed"]);

  const good = fakeShippo();
  const history: ShippoTransaction[] = [{
    objectId: "tx_lost", status: "SUCCESS", labelUrl: "https://shippo.test/lost.pdf", trackingNumber: "9400LOST", trackingUrlProvider: null,
    metadata: "Bags CD-6003-G CD-6003-S", objectCreated: new Date().toISOString(), rate: "rate_priority_1",
  }];
  const port: ShippoPort = { ...good.port, async listTransactions(page: number) { return { results: page === 1 ? history : [], next: false }; } };
  const later = () => new Date(Date.now() + 3 * 60_000);
  // From the member bag: the package's claim is settled through its lead
  const r = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin" }, opts(port, { now: later }));
  assert.ok(r.ok && r.body.existing, JSON.stringify(r.body));
  assert.equal(good.calls.transactions.length, 0, "nothing bought");
  assert.deepEqual([liveOf(P_G)!.status, liveOf(P_G)!.label_url, liveOf(P_S)!.status, liveOf(P_S)!.label_url],
    ["purchased", "https://shippo.test/lost.pdf", "purchased", "https://shippo.test/lost.pdf"]);
});

// ─── Before 20261201_ship_together.sql ──────────────────────────────────

test("before the migration: every order is 'separate', bags ship one by one as before, combining is refused", async () => {
  const { port, calls } = fakeShippo();
  const page = await svc.loadPacking(oldAdmin, T_G);
  assert.ok(page.ok, JSON.stringify(page.body));
  if (!page.ok) return;
  assert.deepEqual([page.body.together?.mode, page.body.together?.ready, page.body.together?.waiting, page.body.together?.others.every((o) => !o.canJoin)],
    ["separate", false, null, true]);
  const refused = await svc.buyBagLabel(oldAdmin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(port));
  assert.ok(!refused.ok && refused.status === 409 && refused.body.packagesReady === false);
  assert.equal(refused.body.error, types.TOGETHER_MIGRATION_ERROR);
  assert.equal(mock.store.table("bag_shipments").length, 0, "nothing claimed");
  assert.equal(calls.transactions.length, 0);

  // One bag at a time works exactly as before
  const one = await svc.buyBagLabel(oldAdmin, { bagId: P_G, by: "gavin" }, opts(port));
  assert.ok(one.ok, JSON.stringify(one.body));
  assert.equal("package_id" in liveOf(P_G)!, false, "no package column written");
  const ship = await svc.markBagShipped(oldAdmin, { bagId: P_G, by: "gavin" }, { preview: false });
  assert.ok(ship.ok && ship.body.emailed);
  const rs = await svc.loadOrderReturnShipping(oldAdmin, TOG);
  assert.deepEqual([rs.ready, rs.shipMode, rs.packagesReady, rs.suggestedTogether], [true, "separate", false, []]);
  // The ship queue lists each finished bag on its own, a 'together' order's too
  setCard("Blastoise", { completed: true, completed_at: "2026-11-30T15:00:00+00:00" });
  const q = await queue.loadShipQueueBags(oldAdmin);
  assert.ok(q.ready && !q.error, q.error ?? "");
  assert.deepEqual(q.bags.filter((b) => b.orderId === TOG).map((b) => [b.bagCode, b.packageBags.length, b.shipMode]), [["CD-6002-G", 0, "separate"], ["CD-6002-S", 0, "separate"]]);
  const pk = await packagesMod.loadReturnPackages(oldAdmin, { id: PAIR, tracking_number: null }, mock.store.table("cards").filter((c) => c.order_id === PAIR) as Row[]);
  assert.equal(pk.length, 1);
});

test("preview mode: combining refuses before any claim or Shippo call", async () => {
  const { port, calls } = fakeShippo();
  const r = await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, { shippo: port, preview: true });
  assert.ok(!r.ok && r.status === 503);
  assert.equal(mock.store.table("bag_shipments").length, 0);
  assert.equal(calls.transactions.length, 0);
});

// ─── Review fixes (Dec 1 2026) ──────────────────────────────────────────

const later = () => new Date(Date.now() + 3 * 60_000);
/** Shippo's history says it has no label for the unfinished purchase. */
const noHistory = (port: ShippoPort): ShippoPort => ({ ...port, async listTransactions() { return { results: [], next: false }; } });

test("a stale package purchase retried (from either bag, or two taps) buys ONE label for the same bags, never the lead's alone", async () => {
  const lost = fakeShippo({ throwOnTx: true });
  const first = await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(lost.port));
  assert.ok(!first.ok && first.body.uncertain === true);
  const good = fakeShippo();
  const port = noHistory(good.port);
  // From the member bag: the page offers "Try again" (a stale claim), then "Yes, buy again" posts only retryStaleClaim
  const stale = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin" }, opts(port, { now: later }));
  assert.ok(!stale.ok && stale.status === 409 && stale.body.staleClaim === true);
  const r = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin", retryStaleClaim: true }, opts(port, { now: later }));
  assert.ok(r.ok, JSON.stringify(r.body));
  if (!r.ok) return;
  assert.deepEqual(r.body.packageBags, ["CD-6003-G", "CD-6003-S"], "the same two bags, one package");
  assert.equal(good.calls.transactions.length, 1);
  assert.equal((good.calls.transactions[0] as Row).metadata, "Bags CD-6003-G CD-6003-S");
  const g = liveOf(P_G)!, s = liveOf(P_S)!;
  // (the order's last package: shipped as it is bought, owner, Dec 7 2026)
  assert.deepEqual([g.status, s.status, s.package_id === g.id, s.label_url === g.label_url], ["shipped", "shipped", true, true]);
  assert.deepEqual([r.body.shippedNow, orderRow(PAIR).status, orderRow(PAIR).tracking_number], [true, "shipped_back", "9400TOG1"]);
  assert.deepEqual(mock.store.table("bag_shipments").filter((x) => x.status === "failed").map((x) => x.bag_id).sort(), [P_G, P_S].sort(), "both released claims kept as failed");
  // The email lists both bags' cards; Mark shipped after it sends nothing more
  assert.equal(sent.length, 1);
  assert.match(sent[0].html, /all 2 of your cards \(Lugia, Togepi\)/);
  const ship = await svc.markBagShipped(admin, { bagId: P_G, by: "gavin" }, { preview: false });
  assert.ok(ship.ok && ship.body.alreadyShipped && ship.body.orderShipped);
  assert.equal(sent.length, 1);

  // Two retries at once (the lead's page and the member's): one label, the other waits on the claim
  seed();
  await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(fakeShippo({ throwOnTx: true }).port));
  const slow = fakeShippo({ delayMs: 60 });
  const [a, b] = await Promise.all([
    svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", retryStaleClaim: true }, opts(noHistory(slow.port), { now: later })),
    svc.buyBagLabel(admin, { bagId: P_S, by: "sam", retryStaleClaim: true }, opts(noHistory(slow.port), { now: later })),
  ]);
  assert.equal(slow.calls.transactions.length, 1, "one purchase");
  assert.deepEqual([a.status, b.status].sort(), [200, 409], JSON.stringify([a.body, b.body]));
  assert.equal((liveOf(P_G)!.package_id && liveOf(P_G)!.package_id === liveOf(P_S)!.package_id), true, "both bags in the one package");
});

test("another label for a package whose rows are all set aside with nothing live (a failed purchase, a stale form, two taps): ONE label for the same bags", async () => {
  const good = fakeShippo();
  await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(good.port));
  await svc.markBagShipped(admin, { bagId: P_G, by: "gavin" }, { preview: false });
  const memberOld = liveOf(P_S)!.id as string;
  // The replacement's purchase is refused: both rows set aside, both claims failed, nothing live
  const bad = await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", replace: { shipmentId: liveOf(P_G)!.id as string, reason: "lost", note: null } }, opts(fakeShippo({ fail: true }).port));
  assert.ok(!bad.ok && bad.status === 500);
  assert.equal(liveOf(P_G), undefined);
  assert.equal(liveOf(P_S), undefined);
  // The member's form, still open (it names the member's old row): one label for both again
  const again = await svc.buyBagLabel(admin, { bagId: P_S, by: "sam", replace: { shipmentId: memberOld, reason: "lost", note: null } }, opts(good.port));
  assert.ok(again.ok, JSON.stringify(again.body));
  if (again.ok) assert.deepEqual(again.body.packageBags, ["CD-6003-S", "CD-6003-G"]);
  assert.equal(good.calls.transactions.length, 2, "the first label, then ONE new one");
  assert.ok(liveOf(P_G)!.package_id && liveOf(P_G)!.package_id === liveOf(P_S)!.package_id);
  assert.ok(liveOf(P_G)!.replaces_id && liveOf(P_S)!.replaces_id, "each bag's new row points back to its set-aside one");
  // The order page suggests the same bags while nothing is live (and a plain buy re-forms the package too)
  seed();
  await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(good.port));
  await svc.markBagShipped(admin, { bagId: P_G, by: "gavin" }, { preview: false });
  await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", replace: { shipmentId: liveOf(P_G)!.id as string, reason: "lost", note: null } }, opts(fakeShippo({ fail: true }).port));
  const rs = await svc.loadOrderReturnShipping(admin, PAIR);
  assert.deepEqual([...rs.suggestedTogether].sort(), [P_G, P_S].sort());
  const page = await svc.loadPacking(admin, P_S);
  assert.ok(page.ok && JSON.stringify(page.body.together?.suggested) === JSON.stringify([P_G]));
  // "This bag only" (split) buys it alone
  const alone = await svc.buyBagLabel(admin, { bagId: P_S, by: "gavin", split: true }, opts(fakeShippo().port));
  assert.ok(alone.ok && !alone.body.packageBags);

  // Two taps of "Buy another label" on a live package at once: one set-aside, ONE new label for both
  seed();
  const first = fakeShippo();
  await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", together: [P_S] }, opts(first.port));
  await svc.markBagShipped(admin, { bagId: P_G, by: "gavin" }, { preview: false });
  const slow = fakeShippo({ delayMs: 60 });
  const target = { shipmentId: liveOf(P_G)!.id as string, reason: "came_back" as const, note: null };
  const [a, b] = await Promise.all([
    svc.buyBagLabel(admin, { bagId: P_G, by: "gavin", replace: target }, opts(slow.port)),
    svc.buyBagLabel(admin, { bagId: P_S, by: "sam", replace: { ...target, shipmentId: liveOf(P_S)!.id as string } }, opts(slow.port)),
  ]);
  assert.equal(slow.calls.transactions.length, 1, "one new label");
  assert.ok([a, b].some((x) => x.ok), JSON.stringify([a.body, b.body]));
  assert.ok(liveOf(P_G)!.package_id && liveOf(P_G)!.package_id === liveOf(P_S)!.package_id, "both bags in the new package");
  assert.equal(mock.store.table("bag_shipments").filter((x) => x.status === "replaced").length, 2);
});

test("a 'together' order: a label that leaves out a bag still to ship needs staff's explicit split", async () => {
  const good = fakeShippo();
  setCard("Blastoise", { completed: true, completed_at: "2026-11-30T15:00:00+00:00" });
  // Every bag ready: the Gold bag's own label is refused without split, naming the bag that can join
  const solo = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin" }, opts(good.port));
  assert.ok(!solo.ok && solo.status === 409 && solo.body.splitNeeded === true);
  assert.equal(solo.body.error, "The customer asked for everything in one package. Bag CD-6002-S is ready to go in it too: tick it to buy one label for every bag, or choose \"Ship this bag on its own\" to split it. Nothing was bought.");
  assert.deepEqual(solo.body.leftOut, ["CD-6002-S"]);
  assert.equal(mock.store.table("bag_shipments").length, 0, "nothing claimed");
  assert.equal(good.calls.transactions.length, 0);
  // The packing page: the Silver bag pre-ticked, and it isn't labelled yet (a label without it is a split)
  const page = await svc.loadPacking(admin, T_G);
  assert.ok(page.ok);
  if (page.ok) {
    assert.deepEqual(page.body.together?.suggested, [T_S]);
    assert.deepEqual(view.leftOutOf(page.body.together, []).map((o) => o.bagCode), ["CD-6002-S"]);
    assert.deepEqual(view.leftOutOf(page.body.together, [T_S]), []);
  }
  assert.equal(view.partialQuestion(["CD-1-G", "CD-1-S"], ["CD-1-B"]), "The customer asked for everything in one package. Ship bags CD-1-G + CD-1-S without CD-1-B? It gets its own label later. Combining or splitting bags doesn't refund or charge the customer anything.");
  // With split: the Gold bag alone; the Silver one then has nothing to be split from
  const split = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", split: true }, opts(good.port));
  assert.ok(split.ok && !split.body.packageBags);
  const silver = await svc.buyBagLabel(admin, { bagId: T_S, by: "gavin" }, opts(good.port));
  assert.ok(silver.ok, JSON.stringify(silver.body));

  // A split bag's own purchase that never finished is retried without asking again
  seed();
  setCard("Blastoise", { completed: true, completed_at: "2026-11-30T15:00:00+00:00" });
  await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", split: true }, opts(fakeShippo({ throwOnTx: true }).port));
  const retry = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", retryStaleClaim: true }, opts(noHistory(good.port), { now: later }));
  assert.ok(retry.ok && !retry.body.packageBags, JSON.stringify(retry.body));
  // ...and another label for it (it came back) needs no split either
  await svc.markBagShipped(admin, { bagId: T_G, by: "gavin" }, { preview: false });
  const another = await svc.buyBagLabel(admin, { bagId: T_G, by: "gavin", replace: { shipmentId: liveOf(T_G)!.id as string, reason: "came_back", note: null } }, opts(good.port));
  assert.ok(another.ok && !another.body.packageBags, JSON.stringify(another.body));

  // Part of the bags (Gold + Silver of three, Bronze not done) is a split too
  seed();
  orderRow(SEP).return_ship_mode = "together";
  const part = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_S] }, opts(good.port));
  assert.ok(!part.ok && part.status === 409 && part.body.splitNeeded === true);
  assert.equal(part.body.error, "The customer asked for everything in one package, and bag CD-6001-B isn't ready yet. To ship these bags on their own now, choose \"Ship this bag now\". Nothing was bought.");
  const partOk = await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_S], split: true }, opts(good.port));
  assert.ok(partOk.ok && partOk.body.packageBags?.length === 2);
  // A 'separate' order is never asked
  const sep = await svc.buyBagLabel(admin, { bagId: P_G, by: "gavin" }, opts(good.port));
  assert.ok(sep.ok);
});

test("claim documents: a package of several bags is ONE package (the lead's label, cost and insurance, every Bag ID)", async () => {
  const good = fakeShippo();
  await svc.buyBagLabel(admin, { bagId: S_G, by: "gavin", together: [S_S] }, opts(good.port));
  await svc.markBagShipped(admin, { bagId: S_G, by: "gavin" }, { preview: false });
  setCard("Eevee", { completed: true, completed_at: "2026-11-30T15:00:00+00:00" });
  await svc.buyBagLabel(admin, { bagId: S_B, by: "gavin" }, opts(good.port));
  await svc.markBagShipped(admin, { bagId: S_B, by: "gavin" }, { preview: false });
  const { loadClaimData } = await import("@/lib/claim-documents/load");
  const model = await import("@/lib/claim-documents/model");
  const deps = { now: () => new Date("2026-12-01T17:00:00Z"), stripe: async () => ({ state: "none" as const }), photo: async () => ({ skipped: "test" }) };
  const data = await loadClaimData(admin, SEP, deps as never);
  assert.ok(data);
  if (!data) return;
  assert.deepEqual(data.bagShipments.map((b) => [b.bag_code, b.bag_codes ?? null, b.cost_cents, b.insurance_cents, b.tracking_number]), [
    ["CD-6001-G", ["CD-6001-G", "CD-6001-S"], 985, 40000, "9400TOG1"],
    ["CD-6001-B", null, 985, 20000, "9400TOG2"],
  ]);
  const doc = model.buildClaimDoc(data);
  const fields = doc.sections.flatMap((s) => s.elements).flatMap((e) => (e.type === "fields" ? e.rows.map(([l, v]) => `${l}: ${v}`) : []));
  const packages = fields.filter((f) => f.startsWith("Package: "));
  assert.deepEqual(packages, ["Package: 1: bags CD-6001-G + CD-6001-S (one package) (shipped)", "Package: 2: bag CD-6001-B (shipped)"]);
  assert.ok(fields.includes("Insured for: $400.00"));
  assert.ok(!fields.includes("Insured for: No insurance on this label"), "no second block for the Silver bag");
  // Pure: a bag alone is as it is
  assert.deepEqual(model.collapsePackages([{ id: "a", package_id: null, bag_code: "X" }]), [{ bag_code: "X" }]);
  // Before the migration: each label its own block, as before
  const old = await loadClaimData(oldAdmin, SEP, deps as never);
  assert.equal(old?.bagShipments.length, 3);
});

test("tracking sync: a package's rows come back with their package, so the timeline line is logged once (the lead)", async () => {
  mock.store.table("bag_shipments").push(
    { id: id(601), bag_id: P_G, order_id: PAIR, status: "shipped", label_url: "https://shippo.test/p.pdf", tracking_number: null, order_label: true, claimed_at: "2026-12-01T10:00:00Z", package_id: id(601) },
    { id: id(602), bag_id: P_S, order_id: PAIR, status: "shipped", label_url: "https://shippo.test/p.pdf", tracking_number: null, order_label: false, claimed_at: "2026-12-01T10:00:00Z", package_id: id(601) },
  );
  const rows = await svc.shipmentsMissingTracking(admin);
  assert.deepEqual(rows.map((r) => [r.id, r.package_id]).sort(), [[id(601), id(601)], [id(602), id(601)]]);
  assert.deepEqual(rows.filter(types.isPackageLead).map((r) => r.id), [id(601)], "one line, for the lead");
  // Before the migration: no package column, every row its own
  const old = await svc.shipmentsMissingTracking(oldAdmin);
  assert.equal(old.length, 2);
  assert.ok(old.every(types.isPackageLead));
});
