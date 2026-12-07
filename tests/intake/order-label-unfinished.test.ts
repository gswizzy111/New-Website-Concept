/**
 * The order page's whole-order return label (lib/intake/shipping/order-label.ts,
 * buyOrderReturnLabel) while a tier bag isn't finished: CD-2383 (owner, Dec 7
 * 2026) got one label for the whole order on Nov 28 while its Bronze bag was
 * still in the shop, so the order showed Shipped Back / Delivered with a tier
 * still here. A FIRST whole-order label is now refused (409) when the order
 * ships in 2 or more bags and one of them has a live card that isn't done, or
 * a live card isn't in a bag; refused before the claim, so nothing is claimed
 * or bought. One bag, a refunded order and "Buy another return label" are as
 * before. Runs against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs) with a fake Shippo (no label is
 * ever bought) and Resend caught at fetch, as bag-shipping.test.ts does.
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
let orderSvc: typeof import("@/lib/intake/shipping/order-label");
const sent: { to: unknown; subject: string; html: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders
const SPLIT = id(101); // CD-2383: Silver bag done, Bronze bag not (0 of 1)
const BOTH_DONE = id(102); // two bags, every live card done (a refunded card left undone doesn't count)
const ONE_BAG = id(103); // one bag with an unfinished card: not this check's business
const REFUNDED = id(104); // refunded (and cancelled), two bags, one unfinished: its cards go back as they are
const LOOSE = id(105); // two finished bags and a card in no bag
const THREE = id(106); // three bags, two unfinished
const SHIPPED = id(107); // like CD-2383 after Nov 28: a whole-order label already, a bag unfinished
const NO_BAGS = id(108); // no tier bags at all (an old order)
// Bags
const B_SPLIT_S = id(201), B_SPLIT_B = id(202);
const B_DONE_G = id(203), B_DONE_B = id(204);
const B_ONE = id(205);
const B_REF_G = id(206), B_REF_B = id(207);
const B_LOOSE_G = id(208), B_LOOSE_B = id(209);
const B_THREE_G = id(210), B_THREE_S = id(211), B_THREE_B = id(212);
const B_SHIP_S = id(213), B_SHIP_B = id(214);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "completed", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  admin_notes: null, created_at: "2026-11-01T15:00:00+00:00", ...over,
});
const bag = (bid: string, oid: string, code: string, tier = "premium"): Row => ({
  id: bid, order_id: oid, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-07", due_status: "calculated",
  turnaround_days: 15, source: "receiving", created_at: "2026-11-16T15:00:00+00:00", location_id: null,
});
let cardN = 0;
const card = (oid: string, bid: string | null, name: string, over: Row = {}): Row => {
  cardN++;
  return {
    id: id(1000 + cardN), order_id: oid, bag_id: bid, card_name: name, card_set: "Base Set", card_year: "1999", card_number: `${cardN}/102`,
    tier: null, status: "active", completed: true, completed_at: "2026-11-24T15:00:00+00:00", current_round: 1, card_seq: cardN,
    card_code: `CD-X-${String(cardN).padStart(2, "0")}`, received_at: "2026-11-16T15:00:00+00:00", awaiting_arrival: false,
    receiving_photo_urls: [], photo_urls: [], location_id: null, located_at: null, refunded_cents: 0, service_ids: [],
    slab_removal_selected: false, pregrade_selected: false, estimated_value_cents: null, ...over,
  };
};
const undone = { completed: false, completed_at: null };

function seed() {
  cardN = 0;
  mock.store.load({
    tables: {
      orders: [
        order(SPLIT, "CD-2383"),
        order(BOTH_DONE, "CD-6002"),
        order(ONE_BAG, "CD-6003", { status: "in_progress" }),
        order(REFUNDED, "CD-6004", { status: "cancelled", payment_status: "refunded", refunded_cents: 10000 }),
        order(LOOSE, "CD-6005"),
        order(THREE, "CD-6006", { status: "in_progress" }),
        order(SHIPPED, "CD-6007", { status: "shipped_back", return_label_url: "https://shippo.test/whole-order.pdf", tracking_number: "9400WHOLE" }),
        order(NO_BAGS, "CD-6008"),
      ],
      tier_bags: [
        bag(B_SPLIT_S, SPLIT, "CD-2383-S", "expedited"), bag(B_SPLIT_B, SPLIT, "CD-2383-B", "regular"),
        bag(B_DONE_G, BOTH_DONE, "CD-6002-G"), bag(B_DONE_B, BOTH_DONE, "CD-6002-B", "regular"),
        bag(B_ONE, ONE_BAG, "CD-6003-G"),
        bag(B_REF_G, REFUNDED, "CD-6004-G"), bag(B_REF_B, REFUNDED, "CD-6004-B", "regular"),
        bag(B_LOOSE_G, LOOSE, "CD-6005-G"), bag(B_LOOSE_B, LOOSE, "CD-6005-B", "regular"),
        bag(B_THREE_G, THREE, "CD-6006-G"), bag(B_THREE_S, THREE, "CD-6006-S", "expedited"), bag(B_THREE_B, THREE, "CD-6006-B", "regular"),
        bag(B_SHIP_S, SHIPPED, "CD-6007-S", "expedited"), bag(B_SHIP_B, SHIPPED, "CD-6007-B", "regular"),
      ],
      cards: [
        card(SPLIT, B_SPLIT_S, "Charizard"), card(SPLIT, B_SPLIT_S, "Blastoise"),
        card(SPLIT, B_SPLIT_B, "Pikachu", undone),
        card(BOTH_DONE, B_DONE_G, "Venusaur"), card(BOTH_DONE, B_DONE_B, "Eevee"),
        card(BOTH_DONE, B_DONE_B, "Ditto", { status: "refunded", ...undone }),
        card(ONE_BAG, B_ONE, "Mewtwo"), card(ONE_BAG, B_ONE, "Mew", undone),
        card(REFUNDED, B_REF_G, "Onix", { status: "refunded" }), card(REFUNDED, B_REF_B, "Geodude", { status: "refunded", ...undone }),
        card(LOOSE, B_LOOSE_G, "Gengar"), card(LOOSE, B_LOOSE_B, "Haunter"),
        card(LOOSE, null, "Gastly", { ...undone, awaiting_arrival: true, received_at: null }),
        card(THREE, B_THREE_G, "Lugia"),
        card(THREE, B_THREE_S, "Ho-Oh"), card(THREE, B_THREE_S, "Celebi", undone), card(THREE, B_THREE_S, "Suicune", undone),
        card(THREE, B_THREE_B, "Togepi", undone),
        card(SHIPPED, B_SHIP_S, "Zapdos"), card(SHIPPED, B_SHIP_B, "Moltres", undone),
        card(NO_BAGS, null, "Snorlax"),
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

/** A stand-in for Shippo: labels numbered 1, 2, ...; every call is counted. */
function fakeShippo() {
  const calls = { shipments: [] as Row[], transactions: [] as Row[], rateInfo: [] as string[] };
  let labels = 0;
  const port: ShippoPort = {
    async createShipment(input) {
      calls.shipments.push(input);
      return {
        rates: [
          { objectId: "rate_priority_1", provider: "USPS", amount: "9.85", currency: "USD", estimatedDays: 2, servicelevel: { name: "Priority Mail", token: "usps_priority" } },
        ],
      };
    },
    async createTransaction(body) {
      calls.transactions.push(body);
      labels++;
      return {
        httpStatus: 201,
        body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400TEST${labels}`, tracking_url_provider: `https://tools.usps.com/track?n=${labels}`, object_id: `tx_${labels}` },
      };
    },
    async rateInfo(rateId) {
      calls.rateInfo.push(rateId);
      return { provider: "USPS", service: "Priority Mail", amount: "9.85" };
    },
  };
  const touched = () => calls.shipments.length + calls.transactions.length + calls.rateInfo.length;
  return { port, calls, touched };
}

type Rule = { method: string; table: string; act: "fail" };
/** A client whose matching requests fail (an injected database error). */
function clientWith(rules: Rule[]): SupabaseClient {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (rules.some((r) => r.method === method && new URL(url).pathname.endsWith(`/rest/v1/${r.table}`))) {
      return new Response(JSON.stringify({ code: "XX000", message: "injected failure", details: null, hint: null }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  };
  return createClient(mock.url, "service-role-test-key", { auth: { persistSession: false }, global: { fetch: wrapped as typeof fetch } });
}

const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const claimsOf = (oid: string) => mock.store.table("bag_shipments").filter((s) => s.order_id === oid);
const eventsOf = (oid: string) => mock.store.table("order_events").filter((e) => e.order_id === oid);
const BODY = { rateObjectId: "rate_priority_9" };
const buyWhole = (oid: string, port: ShippoPort, over: { body?: Row; client?: SupabaseClient } = {}) =>
  orderSvc.buyOrderReturnLabel(over.client ?? admin, { orderId: oid, body: over.body ?? BODY, by: "gavin" }, { shippo: port, preview: false });

/** A refusal left the order exactly as it was: no claim, no Shippo call, no label, no event, no email. */
function assertNothingBought(oid: string, shippo: ReturnType<typeof fakeShippo>, was: { status: string; label: string | null }) {
  assert.deepEqual(claimsOf(oid), [], "no claim row");
  assert.equal(shippo.touched(), 0, "Shippo never called");
  assert.deepEqual([orderRow(oid).status, orderRow(oid).return_label_url ?? null], [was.status, was.label]);
  assert.deepEqual(eventsOf(oid), []);
  assert.equal(sent.length, 0);
}

before(async () => {
  // lib/shippo.ts builds the SDK client when it loads: a dummy key (every Shippo call is answered here)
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
  orderSvc = await import("@/lib/intake/shipping/order-label");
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

test("two bags, one unfinished (CD-2383): 409 before the claim, nothing claimed, Shippo never called", async () => {
  const shippo = fakeShippo();
  const r = await buyWhole(SPLIT, shippo.port);
  assert.deepEqual(r, {
    status: 409,
    body: {
      error: "Bag CD-2383-B isn't finished yet (0 of 1 done), so one label for the whole order would leave it behind. Buy each finished bag's label in its row under Return to Customer, or tick the finished bags under Ship together.",
      unfinishedBags: ["CD-2383-B"],
    },
  });
  assertNothingBought(SPLIT, shippo, { status: "completed", label: null });

  // A double tap answers the same, still buying nothing
  assert.equal((await buyWhole(SPLIT, shippo.port)).status, 409);
  assertNothingBought(SPLIT, shippo, { status: "completed", label: null });

  // Before the bag_shipments migration (no claim at all): refused the same way
  mock.store.missingTables.add("bag_shipments");
  assert.equal((await buyWhole(SPLIT, shippo.port)).status, 409);
  assert.equal(shippo.touched(), 0);

  // Once the Bronze bag is finished, the whole-order label buys as before
  mock.store.missingTables.clear();
  Object.assign(mock.store.table("cards").find((c) => c.card_name === "Pikachu")!, { completed: true, completed_at: "2026-12-04T15:00:00+00:00" });
  const ok = await buyWhole(SPLIT, shippo.port);
  assert.deepEqual([ok.status, ok.body.labelUrl], [200, "https://shippo.test/label-1.pdf"]);
  assert.equal(orderRow(SPLIT).status, "shipped_back");
});

test("several unfinished bags and a card in no bag are named; a read error refuses with 500 and buys nothing", async () => {
  const shippo = fakeShippo();
  const three = await buyWhole(THREE, shippo.port);
  assert.deepEqual(three, {
    status: 409,
    body: {
      error: "Bags CD-6006-B (0 of 1 done) and CD-6006-S (1 of 3 done) aren't finished yet, so one label for the whole order would leave them behind. Buy each finished bag's label in its row under Return to Customer, or tick the finished bags under Ship together.",
      unfinishedBags: ["CD-6006-B", "CD-6006-S"],
    },
  });
  assertNothingBought(THREE, shippo, { status: "in_progress", label: null });

  const loose = await buyWhole(LOOSE, shippo.port);
  assert.deepEqual(loose, {
    status: 409,
    body: {
      error: "1 card of this order isn't in a bag yet, so one label for the whole order would leave it behind. Buy each finished bag's label in its row under Return to Customer, or tick the finished bags under Ship together.",
      unfinishedBags: [],
    },
  });
  assertNothingBought(LOOSE, shippo, { status: "completed", label: null });

  // Both at once
  mock.store.table("cards").find((c) => c.card_name === "Haunter")!.completed = false;
  const both = await buyWhole(LOOSE, shippo.port);
  assert.equal(both.status, 409);
  assert.equal(both.body.error,
    "Bag CD-6005-B isn't finished yet (0 of 1 done), and 1 card of this order isn't in a bag yet, so one label for the whole order would leave them behind. Buy each finished bag's label in its row under Return to Customer, or tick the finished bags under Ship together.");

  // The bags or the cards can't be read: refused, never bought blind
  for (const table of ["cards", "tier_bags"]) {
    const r = await buyWhole(BOTH_DONE, shippo.port, { client: clientWith([{ method: "GET", table, act: "fail" }]) });
    assert.equal(r.status, 500, table);
    assert.match(String(r.body.error), /^Couldn't check whether this order's bags are finished \(.*injected failure.*\)\. Nothing was bought\.$/);
    assertNothingBought(BOTH_DONE, shippo, { status: "completed", label: null });
  }
});

test("two bags, every live card done: bought exactly as before (a refunded card left undone doesn't count)", async () => {
  const shippo = fakeShippo();
  const r = await buyWhole(BOTH_DONE, shippo.port);
  assert.deepEqual(r, { status: 200, body: { labelUrl: "https://shippo.test/label-1.pdf", trackingNumber: "9400TEST1" } });
  assert.equal(shippo.calls.transactions.length, 1);
  assert.deepEqual(shippo.calls.transactions[0], { rate: "rate_priority_9", label_file_type: "PDF_4x6", async: false, metadata: "Order CD-6002" });
  const o = orderRow(BOTH_DONE);
  assert.deepEqual([o.status, o.return_label_url, o.tracking_number, o.outbound_carrier], ["shipped_back", "https://shippo.test/label-1.pdf", "9400TEST1", "USPS"]);
  assert.deepEqual(claimsOf(BOTH_DONE).map((s) => [s.bag_id, s.status, s.label_url, s.created_by]), [[null, "shipped", "https://shippo.test/label-1.pdf", "gavin"]]);
  assert.deepEqual(eventsOf(BOTH_DONE).map((e) => e.description), ["Return label purchased — marked Shipped Back. Tracking: 9400TEST1"]);
  assert.equal(sent.length, 1, "the customer's shipped email");
  // A later tap answers the label (the double-tap answer), nothing bought
  assert.deepEqual(await buyWhole(BOTH_DONE, shippo.port), { status: 200, body: { labelUrl: "https://shippo.test/label-1.pdf" } });
  assert.equal(shippo.calls.transactions.length, 1);
});

test("one bag with an unfinished card, no tier bags, a refunded order: not refused by this check, bought as before", async () => {
  const one = fakeShippo();
  const r1 = await buyWhole(ONE_BAG, one.port);
  assert.deepEqual([r1.status, r1.body.labelUrl], [200, "https://shippo.test/label-1.pdf"]);
  assert.equal(one.calls.transactions.length, 1);
  assert.equal(orderRow(ONE_BAG).status, "shipped_back");

  const none = fakeShippo();
  const r2 = await buyWhole(NO_BAGS, none.port);
  assert.deepEqual([r2.status, r2.body.labelUrl], [200, "https://shippo.test/label-1.pdf"]);
  assert.equal(none.calls.transactions.length, 1);

  // Refunded (and cancelled by the full refund): two bags, one not finished; its cards go back as they are
  const refunded = fakeShippo();
  const r3 = await buyWhole(REFUNDED, refunded.port);
  assert.deepEqual([r3.status, r3.body.labelUrl], [200, "https://shippo.test/label-1.pdf"]);
  assert.equal(refunded.calls.transactions.length, 1);
  assert.equal(orderRow(REFUNDED).return_label_url, "https://shippo.test/label-1.pdf");
});

test("an order that already has its whole-order label: the label is answered, and Buy another return label isn't refused", async () => {
  const shippo = fakeShippo();
  // The double-tap answer comes first: the label already there, nothing read or bought
  assert.deepEqual(await buyWhole(SHIPPED, shippo.port), { status: 200, body: { labelUrl: "https://shippo.test/whole-order.pdf" } });
  assert.equal(shippo.touched(), 0);
  assert.deepEqual(claimsOf(SHIPPED), []);

  // "Buy another return label" (the package came back) while bag B still isn't finished: bought as before
  const another = { ...BODY, replace: { labelUrl: "https://shippo.test/whole-order.pdf", reason: "came_back" } };
  const r = await buyWhole(SHIPPED, shippo.port, { body: another });
  assert.deepEqual(r, { status: 200, body: { labelUrl: "https://shippo.test/label-1.pdf", trackingNumber: "9400TEST1" } });
  assert.equal(shippo.calls.transactions.length, 1);
  const o = orderRow(SHIPPED);
  assert.deepEqual([o.status, o.return_label_url, o.tracking_number], ["shipped_back", "https://shippo.test/label-1.pdf", "9400TEST1"]);
  assert.deepEqual(claimsOf(SHIPPED).map((s) => [s.status, s.label_url, s.replaced_reason ?? null]), [
    ["shipped", "https://shippo.test/label-1.pdf", null],
    ["replaced", "https://shippo.test/whole-order.pdf", "came_back"],
  ]);
});
