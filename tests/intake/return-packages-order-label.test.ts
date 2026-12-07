/**
 * The customer's return tracking (lib/intake/shipping/return-packages.ts) for
 * an order whose whole-order label (bought on the order page or the old site)
 * took only the bags finished when it was bought, while a bag finished later
 * shipped with its own label (CD-2383, owner, Dec 7 2026): the whole-order
 * label's package is listed first, with its own tracking, its cards and
 * whether it was delivered. Orders without such a label, or whose
 * whole-order label is their only package, render exactly as before.
 * Against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs)
 * with a fake Shippo (no label is ever bought) and Resend caught at fetch.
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
let packagesMod: typeof import("@/lib/intake/shipping/return-packages");
let carrier: typeof import("@/lib/tracking-carrier");
const sent: { to: unknown; subject: string; html: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Orders
const SPLIT = id(101); // CD-2383: the old site's whole-order label took Silver (done), Bronze finished after it
const PAGE = id(102); // the order page's label (its record) took Silver; Bronze shipped on its own, Gold not done; a DNG card
const ONLY = id(103); // a whole-order label that took every bag: its only package
const BAGS = id(104); // two bags, each its own label (the first one mirrored to the order)
const ONE = id(105); // two bags, only the first shipped so far
const SINGLE = id(106); // one bag, its label is the order's tracking
// Bags
const SP_S = id(201), SP_B = id(202);
const PG_S = id(203), PG_B = id(204), PG_G = id(205), PG_X = id(206);
const ON_S = id(207), ON_B = id(208);
const BG_G = id(209), BG_B = id(210);
const OE_G = id(211), OE_B = id(212);
const SI_G = id(213);

const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };
const LEGACY_LABEL = "https://old-site.test/cd-7001-label.pdf";
const PAGE_LABEL = "https://shippo.test/cd-7002-order.pdf";
const BOUGHT = "2026-11-28T16:00:00+00:00";

const order = (oid: string, num: string, over: Row = {}): Row => ({
  id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555-0100",
  status: "completed", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: US, ship_to_address: US, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
  instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null,
  return_service_level: "Priority Mail", return_carrier: "USPS", insurance_type: null, insurance_declared_value_cents: null,
  admin_notes: null, created_at: "2026-11-01T15:00:00+00:00", ...over,
});
const bag = (bid: string, oid: string, code: string, tier: string): Row => ({
  id: bid, order_id: oid, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-07", due_status: "calculated",
  turnaround_days: 15, source: "receiving", created_at: "2026-11-16T15:00:00+00:00", location_id: null,
});
let cardN = 0;
const card = (oid: string, bid: string | null, name: string, completedAt: string | null, over: Row = {}): Row => {
  cardN++;
  return {
    id: id(1000 + cardN), order_id: oid, bag_id: bid, card_name: name, card_set: "Base Set", card_year: "1999", card_number: `${cardN}/102`,
    tier: null, status: "active", completed: completedAt !== null, completed_at: completedAt, current_round: 1, card_seq: cardN,
    card_code: `CD-X-${String(cardN).padStart(2, "0")}`, received_at: "2026-11-16T15:00:00+00:00", awaiting_arrival: false,
    receiving_photo_urls: [], photo_urls: [], location_id: null, located_at: null, refunded_cents: 0, service_ids: [],
    slab_removal_selected: false, pregrade_selected: false, estimated_value_cents: null, ...over,
  };
};
const event = (oid: string, description: string, at: string): Row => ({
  id: crypto.randomUUID(), order_id: oid, event_type: "status_updated", description, is_customer_visible: true, metadata: null, created_by: null, created_at: at,
});
/** A bag's own label, shipped (or delivered). */
const shipment = (sid: number, oid: string, bid: string, n: string, over: Row = {}): Row => ({
  id: id(sid), order_id: oid, bag_id: bid, status: "shipped", carrier: "USPS", service: "Priority Mail",
  tracking_number: `9400${n}`, tracking_url: `https://tools.usps.com/track?n=${n}`, label_url: `https://shippo.test/label-${n}.pdf`,
  order_label: false, claimed_at: "2026-12-04T15:00:00+00:00", purchased_at: "2026-12-04T15:00:00+00:00", shipped_at: "2026-12-05T15:00:00+00:00",
  delivered_at: null, email_sent_at: "2026-12-05T15:00:00+00:00", package_id: null, ...over,
});

function seed() {
  cardN = 0;
  mock.store.load({
    tables: {
      orders: [
        // The old site's label: no record and no outbound_* fields, only its timeline line; delivered since
        order(SPLIT, "CD-7001", { status: "delivered", return_label_url: LEGACY_LABEL, tracking_number: "9400LEGACY1" }),
        // The order page's label: its record and the order's outbound_* fields. Bronze's label set the order back to Completed
        order(PAGE, "CD-7002", {
          status: "completed", tracking_number: null, return_label_url: PAGE_LABEL,
          outbound_tracking_number: "9400PAGE2", outbound_carrier: "USPS", outbound_service_level: "Priority Mail", outbound_tracking_url: "https://tools.usps.com/track?n=page2",
        }),
        order(ONLY, "CD-7003", {
          status: "shipped_back", tracking_number: "9400ONLY3", return_label_url: "https://shippo.test/cd-7003-order.pdf",
          outbound_tracking_number: "9400ONLY3", outbound_carrier: "USPS", outbound_tracking_url: "https://tools.usps.com/track?n=only3",
        }),
        order(BAGS, "CD-7004", {
          status: "shipped_back", tracking_number: "9400B4", return_label_url: "https://shippo.test/label-G4.pdf",
          outbound_tracking_number: "9400G4", outbound_carrier: "USPS", outbound_tracking_url: "https://tools.usps.com/track?n=G4",
        }),
        order(ONE, "CD-7005", {
          status: "in_progress", tracking_number: null, return_label_url: "https://shippo.test/label-G5.pdf",
          outbound_tracking_number: "9400G5", outbound_carrier: "USPS", outbound_tracking_url: "https://tools.usps.com/track?n=G5",
        }),
        order(SINGLE, "CD-7006", {
          status: "shipped_back", tracking_number: "9400G6", return_label_url: "https://shippo.test/label-G6.pdf",
          outbound_tracking_number: "9400G6", outbound_carrier: "USPS", outbound_tracking_url: "https://tools.usps.com/track?n=G6",
        }),
      ],
      tier_bags: [
        bag(SP_S, SPLIT, "CD-7001-S", "expedited"), bag(SP_B, SPLIT, "CD-7001-B", "regular"),
        bag(PG_S, PAGE, "CD-7002-S", "expedited"), bag(PG_B, PAGE, "CD-7002-B", "regular"), bag(PG_G, PAGE, "CD-7002-G", "premium"), bag(PG_X, PAGE, "CD-7002-X", "dng"),
        bag(ON_S, ONLY, "CD-7003-S", "expedited"), bag(ON_B, ONLY, "CD-7003-B", "regular"),
        bag(BG_G, BAGS, "CD-7004-G", "premium"), bag(BG_B, BAGS, "CD-7004-B", "regular"),
        bag(OE_G, ONE, "CD-7005-G", "premium"), bag(OE_B, ONE, "CD-7005-B", "regular"),
        bag(SI_G, SINGLE, "CD-7006-G", "premium"),
      ],
      cards: [
        card(SPLIT, SP_S, "Gengar", "2026-11-27T15:00:00+00:00"), card(SPLIT, SP_B, "Onix", "2026-12-04T15:00:00+00:00"),
        card(PAGE, PG_S, "Lugia", "2026-11-27T15:00:00+00:00"), card(PAGE, PG_S, "Ho-Oh", "2026-11-26T15:00:00+00:00"),
        card(PAGE, PG_B, "Togepi", "2026-12-03T15:00:00+00:00"), card(PAGE, PG_G, "Mew", null),
        card(PAGE, PG_X, "Ditto", null, { tier: "dng" }), card(PAGE, PG_S, "Magikarp", null, { status: "refunded", completed: false }),
        card(ONLY, ON_S, "Zapdos", "2026-11-25T15:00:00+00:00"), card(ONLY, ON_B, "Moltres", "2026-11-26T15:00:00+00:00"),
        card(BAGS, BG_G, "Venusaur", "2026-11-24T15:00:00+00:00"), card(BAGS, BG_B, "Pikachu", "2026-12-01T15:00:00+00:00"),
        card(ONE, OE_G, "Raichu", "2026-11-24T15:00:00+00:00"), card(ONE, OE_B, "Eevee", null),
        card(SINGLE, SI_G, "Snorlax", "2026-11-24T15:00:00+00:00"),
      ],
      order_events: [
        event(SPLIT, `Return label purchased — marked Shipped Back. Tracking: 9400LEGACY1`, BOUGHT),
        event(SPLIT, "Marked Delivered — confirmed via Shippo transaction tracking.", "2026-12-01T16:00:00+00:00"),
        event(PAGE, `Return label purchased — marked Shipped Back. Tracking: 9400PAGE2`, BOUGHT),
        event(ONLY, `Return label purchased — marked Shipped Back. Tracking: 9400ONLY3`, BOUGHT),
      ],
      bag_shipments: [
        // The order page's record of its label (no bag)
        {
          id: id(401), order_id: PAGE, bag_id: null, status: "shipped", carrier: "USPS", service: "Priority Mail", tracking_number: "9400PAGE2",
          tracking_url: "https://tools.usps.com/track?n=page2", label_url: PAGE_LABEL, order_label: false,
          claimed_at: BOUGHT, purchased_at: BOUGHT, shipped_at: BOUGHT, package_id: null,
        },
        shipment(402, PAGE, PG_B, "OWN2"),
        shipment(403, BAGS, BG_G, "G4", { order_label: true, claimed_at: "2026-11-25T15:00:00+00:00", shipped_at: "2026-11-25T16:00:00+00:00" }),
        shipment(404, BAGS, BG_B, "B4"),
        shipment(405, ONE, OE_G, "G5", { order_label: true }),
        shipment(406, SINGLE, SI_G, "G6", { order_label: true }),
      ],
      locations: [
        { id: id(302), code: "LOC-DONE", name: "Done", kind: "done", sort: 900, active: true, created_at: "2026-11-24T00:00:00+00:00" },
        { id: id(303), code: "LOC-SHIP", name: "Shipping", kind: "shipping", sort: 1000, active: true, created_at: "2026-11-24T00:00:00+00:00" },
      ],
      card_moves: [],
      restoration_settings: [
        { tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 },
        { tier: "expedited", display_name: "Silver", turnaround_min_days: 30, turnaround_max_days: 40 },
        { tier: "regular", display_name: "Bronze", turnaround_min_days: 45, turnaround_max_days: 60 },
      ],
      business_holidays: [],
    },
  });
}

/** A stand-in for Shippo: one rate per quote; labels numbered 1, 2, ... */
function fakeShippo(): ShippoPort {
  let labels = 0;
  return {
    async createShipment() {
      return { rates: [{ objectId: "rate_priority", provider: "USPS", amount: "9.85", currency: "USD", estimatedDays: 2, servicelevel: { name: "Priority Mail", token: "usps_priority" } }] };
    },
    async createTransaction() {
      labels++;
      return {
        httpStatus: 201,
        body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400TEST${labels}`, tracking_url_provider: `https://tools.usps.com/track?n=${labels}`, object_id: `tx_${labels}` },
      };
    },
    async rateInfo() {
      return { provider: "USPS", service: "Priority Mail", amount: "9.85" };
    },
  };
}

const orderRow = (oid: string) => mock.store.table("orders").find((o) => o.id === oid)!;
const cardsOf = (oid: string) => mock.store.table("cards").filter((c) => c.order_id === oid) as Row[];
const packagesOf = async (oid: string) => {
  const pk = await packagesMod.loadReturnPackages(admin, { id: oid, tracking_number: orderRow(oid).tracking_number as string | null }, cardsOf(oid));
  return pk.map((p) => [p.label, p.number, p.href, p.cards, p.delivered]);
};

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
  svc = await import("@/lib/intake/shipping/bag-shipments");
  packagesMod = await import("@/lib/intake/shipping/return-packages");
  carrier = await import("@/lib/tracking-carrier");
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

test("CD-2383: the old site's label took Silver; Bronze's own label ships later; the customer sees both packages", async () => {
  // Only the whole-order label so far: the order's single tracking number, as before
  assert.deepEqual(await packagesOf(SPLIT), []);

  // Bronze, finished after that label, gets its own: the order is back to Completed (its tracking cleared)
  const bought = await svc.buyBagLabel(admin, { bagId: SP_B, by: "gavin" }, { shippo: fakeShippo(), preview: false });
  assert.ok(bought.ok, JSON.stringify(bought.body));
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number, orderRow(SPLIT).return_label_url], ["completed", null, LEGACY_LABEL]);
  // Bought, not shipped: nothing new for the customer yet
  assert.deepEqual(await packagesOf(SPLIT), []);

  // Bronze shipped: the order is Shipped Back with its tracking, and the customer sees both packages
  const shipped = await svc.markBagShipped(admin, { bagId: SP_B, by: "gavin" }, { preview: false });
  assert.ok(shipped.ok && shipped.body.orderShipped, JSON.stringify(shipped.body));
  assert.deepEqual([orderRow(SPLIT).status, orderRow(SPLIT).tracking_number], ["shipped_back", "9400TEST1"]);
  assert.deepEqual(await packagesOf(SPLIT), [
    ["Return Tracking: Package 1 of 2", "9400LEGACY1", carrier.trackingLink("9400LEGACY1"), "Gengar", true],
    ["Return Tracking: Package 2 of 2", "9400TEST1", "https://tools.usps.com/track?n=1", "Onix", false],
  ]);
  const ids = (await packagesMod.loadReturnPackages(admin, { id: SPLIT, tracking_number: "9400TEST1" }, cardsOf(SPLIT))).map((p) => p.id);
  assert.equal(new Set(ids).size, 2, "each package has its own id");

  // Bronze delivered too
  Object.assign(mock.store.table("bag_shipments").find((s) => s.bag_id === SP_B)!, { status: "delivered", delivered_at: "2026-12-08T15:00:00+00:00" });
  assert.deepEqual((await packagesOf(SPLIT)).map((p) => p[4]), [true, true]);
});

test("the order page's label (its record): its saved tracking link, not delivered yet, the cards it took and the DO NOT WORK cards", async () => {
  // Silver went in it (done before it was bought; its refunded card isn't listed), Bronze shipped on its own, Gold isn't done
  assert.deepEqual(await packagesOf(PAGE), [
    ["Return Tracking: Package 1 of 3", "9400PAGE2", "https://tools.usps.com/track?n=page2", "Lugia, Ho-Oh, Ditto", false],
    ["Return Tracking: Package 2 of 3", "9400OWN2", "https://tools.usps.com/track?n=OWN2", "Togepi", false],
  ]);
  // Delivered once the timeline says so after it was bought
  mock.store.table("order_events").push(event(PAGE, "Marked Delivered — confirmed via Shippo transaction tracking.", "2026-12-01T16:00:00+00:00"));
  assert.deepEqual((await packagesOf(PAGE)).map((p) => p[4]), [true, false]);
});

test("when the whole-order label was bought isn't known, it took the bags finished now that have no label of their own", async () => {
  mock.store.table("order_events").splice(0, mock.store.table("order_events").length,
    ...mock.store.table("order_events").filter((e) => e.order_id !== PAGE));
  Object.assign(mock.store.table("bag_shipments").find((s) => s.id === id(401))!, { label_url: "https://shippo.test/an-earlier-label.pdf" });
  assert.deepEqual((await packagesOf(PAGE)).map((p) => [p[0], p[1], p[3]]), [
    ["Return Tracking: Package 1 of 3", "9400PAGE2", "Lugia, Ho-Oh, Ditto"],
    ["Return Tracking: Package 2 of 3", "9400OWN2", "Togepi"],
  ]);
  // No tracking number anywhere: the bag packages alone, as before
  Object.assign(orderRow(PAGE), { outbound_tracking_number: null });
  assert.deepEqual((await packagesOf(PAGE)).map((p) => [p[0], p[1], p[3]]), [["Return Tracking: Package 1 of 3", "9400OWN2", "Togepi, Ditto"]]);
});

test("a whole-order label that is the order's only package: the order's single tracking number, as before", async () => {
  assert.deepEqual(await packagesOf(ONLY), []);
  // Even with a bag label bought and not shipped yet
  mock.store.table("bag_shipments").push(shipment(407, ONLY, ON_B, "B3", { status: "purchased", shipped_at: null, email_sent_at: null }));
  assert.deepEqual(await packagesOf(ONLY), []);
});

test("bag packages only (the first bag label mirrored to the order): exactly as before", async () => {
  assert.deepEqual(await packagesOf(BAGS), [
    ["Return Tracking: Package 1 of 2", "9400G4", "https://tools.usps.com/track?n=G4", "Venusaur", false],
    ["Return Tracking: Package 2 of 2", "9400B4", "https://tools.usps.com/track?n=B4", "Pikachu", false],
  ]);
  // One of two bags shipped so far: its package, of 2
  assert.deepEqual(await packagesOf(ONE), [["Return Tracking: Package 1 of 2", "9400G5", "https://tools.usps.com/track?n=G5", "Raichu", false]]);
  // One bag, its tracking the order's: the order's single tracking number
  assert.deepEqual(await packagesOf(SINGLE), []);
  // A read error: [] (the single number), never a throw
  mock.store.missingTables.add("bag_shipments");
  assert.deepEqual(await packagesOf(BAGS), []);
});
