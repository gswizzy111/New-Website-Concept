/**
 * Return shipping per tier bag through the real routes: the restoration
 * checkout (app/api/checkout/route.ts), the PSA prep checkout and the
 * add-cards checkout (app/api/orders/[orderNumber]/add-cards/route.ts) and
 * this site's Stripe webhook for them (app/api/webhooks/stripe/route.ts),
 * against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs),
 * with Stripe and Shippo stubbed on the app's own clients and every other
 * request (Resend, Shippo's REST API) answered here. No real database,
 * Stripe, Shippo or email. What Stripe is asked to charge, the order saved, the
 * signed text and the history are checked: one tier exactly as before, more
 * tiers one package back each.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TERMS_VERSION } from "@/lib/legal/current-terms";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; rpcHandlers: Record<string, (args: Row) => unknown>; rpcCalls: { fn: string; args: Row }[] };
  close(): Promise<void>;
};
type LineItem = { price_data: { product_data: { name: string }; unit_amount: number }; quantity: number };
type SessionParams = { line_items: LineItem[]; metadata: Record<string, string>; discounts?: unknown };

let mock: Mock;
let checkout: (req: Request) => Promise<Response>;
let prepCheckout: (req: Request) => Promise<Response>;
let addCards: (req: Request, ctx: { params: Promise<{ orderNumber: string }> }) => Promise<Response>;
let webhook: (req: Request) => Promise<Response>;
let signWebhook: (payload: string) => string;
/** Emails the app sent (Resend's API, answered here) */
let emails: { to: unknown; subject: string; html: string }[] = [];
let sessions: SessionParams[] = [];
let coupons: { amount_off: number }[] = [];
/** Shippo rate ids -> [cents, trip]: "in" is quoted customer -> shop, "back" shop -> customer */
const RATES: Record<string, [number, "in" | "back"]> = { rate_in: [1295, "in"], rate_back: [1069, "back"], rate_in_odd: [1999, "in"] };
const SHOP_ZIP = "07450";
const CUSTOMER_ZIP = "10001";
/** Simulate the database before supabase/migrations/20261128_return_shipments.sql */
let columnMissing = false;
const realFetch = globalThis.fetch;

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  process.env.STRIPE_SECRET_KEY = "sk_test_placeholder";
  process.env.SHIPPO_API_TOKEN = "shippo_test_placeholder";
  process.env.BUSINESS_SHIPPING_ZIP = SHOP_ZIP;
  process.env.NEXT_PUBLIC_APP_URL = "https://shop.example.test";

  // PostgREST before the migration: the column isn't there
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (columnMissing && url.startsWith(mock.url) && url.includes("/rest/v1/orders")) {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes("return_shipments_charged")) {
        return new Response(JSON.stringify({ code: "PGRST204", message: "Could not find the 'return_shipments_charged' column of 'orders' in the schema cache", details: null, hint: null }), { status: 400, headers: { "content-type": "application/json" } });
      }
      if (decodeURIComponent(url).includes("return_shipments_charged")) {
        return new Response(JSON.stringify({ code: "42703", message: "column orders.return_shipments_charged does not exist", details: null, hint: null }), { status: 400, headers: { "content-type": "application/json" } });
      }
    }
    if (url.startsWith(mock.url)) return realFetch(input, init);
    // Resend: kept here, never sent
    if (/\/emails/.test(url)) {
      const sent = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
      emails.push({ to: sent.to, subject: String(sent.subject ?? ""), html: String(sent.html ?? "") });
      return new Response(JSON.stringify({ id: `email_${emails.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`No network in tests: ${url}`);
  };

  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
  const { stripe } = await import("@/lib/stripe");
  signWebhook = (payload) => stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_secret" });
  const { shippo } = await import("@/lib/shippo");
  const s = stripe as unknown as Record<string, Record<string, Record<string, unknown>>> & { coupons: Record<string, unknown> };
  s.checkout.sessions.create = async (params: SessionParams) => {
    sessions.push(params);
    return { id: `cs_test_${sessions.length}`, url: `https://checkout.stripe.test/${sessions.length}` };
  };
  s.checkout.sessions.list = async () => ({ data: [] });
  s.coupons.create = async (params: { amount_off: number }) => {
    coupons.push(params);
    return { id: `coupon_${coupons.length}` };
  };
  const sh = shippo as unknown as Record<string, Record<string, unknown>>;
  sh.rates.get = async (id: string) => {
    const [cents] = RATES[id] ?? [0];
    return { shipment: `shp_${id}`, amount: (cents / 100).toFixed(2), provider: "USPS", servicelevel: { name: "Priority Mail", token: "usps_priority" } };
  };
  sh.shipments.get = async (shipmentId: string) => {
    const trip = RATES[shipmentId.replace(/^shp_/, "")]?.[1] ?? "in";
    const shop = { zip: SHOP_ZIP, country: "US" };
    const customer = { zip: CUSTOMER_ZIP, country: "US" };
    return trip === "in" ? { addressFrom: customer, addressTo: shop } : { addressFrom: shop, addressTo: customer };
  };

  ({ POST: checkout } = await import("@/app/api/checkout/route"));
  ({ POST: prepCheckout } = await import("@/app/api/prep/checkout/route"));
  ({ POST: addCards } = await import("@/app/api/orders/[orderNumber]/add-cards/route"));
  ({ POST: webhook } = await import("@/app/api/webhooks/stripe/route"));
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

beforeEach(() => {
  mock.store.load({ tables: {} });
  sessions = [];
  coupons = [];
  emails = [];
  columnMissing = false;
});

const signing = { terms: { version: TERMS_VERSION, signer_name: "Test Customer", agreed: true as const }, esign_consent: true };
const customer = {
  name: "Test Customer", email: "customer@example.test", phone: "555-0100 x12", // an extension: no order texts (and no after() noise)
  address: { street1: "1 Main St", city: "New York", state: "NY", zip: CUSTOMER_ZIP, country: "US" },
};
const restorationCard = (tier: string, name = "Charizard", value = 20000) => ({
  card_name: name, estimated_value_cents: value, photo_urls: [], service_ids: [], tier, needs_pregrade: false,
});
type Body = Record<string, unknown>;
const post = (url: string, body: Body) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "node-test" }, body: JSON.stringify(body) });

async function placeRestoration(over: Body): Promise<{ res: Response; json: Body; session: SessionParams | undefined; order: Row; signedText: string; events: Row[] }> {
  const res = await checkout(post("https://shop.example.test/api/checkout", {
    customer, shipping_method: "buy_label",
    shipping_rate: { object_id: "rate_in", amount_cents: 1, carrier: "x", service_level: "x" },
    insurance_election: "declined", ...signing, ...over,
  }));
  const json = (await res.json()) as Body;
  const order = mock.store.table("orders").at(-1) ?? {};
  const sig = mock.store.table("signatures").find((s) => s.order_id === order.id && s.type === "master_terms");
  const events = mock.store.table("order_events").filter((e) => e.order_id === order.id);
  return { res, json, session: sessions.at(-1), order, signedText: String(sig?.document_text ?? ""), events };
}
const linesOf = (s: SessionParams | undefined) => (s?.line_items ?? []).map((l) => [l.price_data.product_data.name, l.price_data.unit_amount, l.quantity] as const);
const stripeTotal = (s: SessionParams | undefined) => (s?.line_items ?? []).reduce((t, l) => t + l.price_data.unit_amount * l.quantity, 0);

test("restoration, one tier, prepaid label: charged exactly as before (rate × 2, one Shipping line)", async () => {
  const { res, json, session, order, signedText, events } = await placeRestoration({
    restoration_tier: "premium", cards: [restorationCard("premium"), restorationCard("premium", "Blastoise")],
  });
  assert.equal(res.status, 200, JSON.stringify(json));
  // 2 × Gold $119.99 = 23998; tax 6.625% = 1590; label $12.95 × 2 = 2590
  assert.deepEqual(linesOf(session), [
    ["Gold - Full Restoration & PSA Prep", 11999, 2],
    ["Sales Tax (6.625%)", 1590, 1],
    ["Shipping — USPS Priority Mail", 2590, 1],
  ]);
  assert.equal(order.shipping_cents, 2590);
  assert.equal(order.total_cents, 23998 + 1590 + 2590);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.equal("return_shipments_charged" in order, false, "one package back: the column is left alone");
  assert.equal(session?.metadata.return_shipments, undefined);
  assert.ok(signedText.includes("- Prepaid shipping label, to us and back: $25.90"), signedText);
  assert.ok(!signedText.includes("Return shipping ×"));
  const started = events.find((e) => e.event_type === "checkout_initiated");
  assert.equal(started?.description, "Checkout session created — tier: premium");
  assert.equal(started?.metadata ?? null, null);
});

test("restoration, one tier, own shipping: the rate back once, as before", async () => {
  const { res, session, order, signedText } = await placeRestoration({
    restoration_tier: "expedited", cards: [restorationCard("expedited")], shipping_method: "self_ship",
    shipping_rate: { object_id: "rate_back", amount_cents: 1, carrier: "x", service_level: "x" },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(linesOf(session), [
    ["Silver - Full Restoration & PSA Prep", 9999, 1],
    ["Sales Tax (6.625%)", 662, 1],
    ["Return Shipping — USPS Priority Mail", 1069, 1],
  ]);
  assert.equal(order.shipping_cents, 1069);
  assert.equal(order.total_cents, 9999 + 662 + 1069);
  assert.ok(signedText.includes("- Shipping to us: you send the cards yourself\n- Return shipping to you, USPS Priority Mail: $10.69"), signedText);
});

test("restoration, two tiers, prepaid label: the trip to us once and two packages back", async () => {
  const { res, session, order, signedText, events } = await placeRestoration({
    services: [{ id: "svc", quantity: 3 }],
    cards: [restorationCard("premium"), restorationCard("expedited", "Venusaur"), restorationCard("premium", "Blastoise")],
  });
  assert.equal(res.status, 200);
  // Gold 2 × 11999 + Silver 9999 = 33997; tax 2252; $12.95 in + 2 × $12.95 back = 3885
  assert.deepEqual(linesOf(session), [
    ["Gold - Full Restoration & PSA Prep", 11999, 2],
    ["Silver - Full Restoration & PSA Prep", 9999, 1],
    ["Sales Tax (6.625%)", 2252, 1],
    ["Shipping to Us, USPS Priority Mail", 1295, 1],
    ["Return Shipping, USPS Priority Mail (Gold bag, Silver bag)", 1295, 2],
  ]);
  assert.equal(order.shipping_cents, 3885);
  assert.equal(order.total_cents, 33997 + 2252 + 3885);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.equal(order.return_shipments_charged, 2);
  assert.equal(session?.metadata.return_shipments, "2");
  assert.equal(session?.metadata.return_bags, "Gold bag, Silver bag");
  // The label is still bought for the trip to us
  assert.equal(session?.metadata.shipping_rate_object_id, "rate_in");
  assert.ok(signedText.includes([
    "- Prepaid shipping label, to us: $12.95",
    "- Return shipping × 2 (Gold bag, Silver bag), USPS Priority Mail, $12.95 each: $25.90",
  ].join("\n")), signedText);
  assert.ok(signedText.includes(`Order total: $${((33997 + 2252 + 3885) / 100).toFixed(2)}`));
  const started = events.find((e) => e.event_type === "checkout_initiated");
  assert.equal(started?.description, "Checkout session created — mixed tiers: premium, expedited");
  assert.deepEqual(started?.metadata, { return_shipments: 2, return_trip_cents: 1295, return_tiers: ["premium", "expedited"] });
});

test("restoration, three tiers, own shipping: three packages back", async () => {
  const { res, session, order, signedText } = await placeRestoration({
    cards: [restorationCard("regular"), restorationCard("fast_pass", "Mew"), restorationCard("premium", "Mewtwo")],
    shipping_method: "self_ship", shipping_rate: { object_id: "rate_back", amount_cents: 1, carrier: "x", service_level: "x" },
  });
  assert.equal(res.status, 200);
  const ship = linesOf(session).filter(([name]) => /Shipping/.test(name));
  assert.deepEqual(ship, [["Return Shipping, USPS Priority Mail (Fast Pass bag, Gold bag, Bronze bag)", 1069, 3]]);
  assert.equal(order.shipping_cents, 3207);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.ok(signedText.includes("- Return shipping × 3 (Fast Pass bag, Gold bag, Bronze bag), USPS Priority Mail, $10.69 each: $32.07"), signedText);
});

test("restoration: insurance is one charge for one tier or several", async () => {
  // $500 round trip: max(round(50000 × 1.5%) = 750, 250) × 1.1 = 825 a direction, 1650
  const insured = { insurance_election: "purchased", insurance_declared_value_cents: 50000, insurance_type: "round_trip" };
  const one = await placeRestoration({ ...insured, restoration_tier: "premium", cards: [restorationCard("premium")] });
  const two = await placeRestoration({ ...insured, cards: [restorationCard("premium"), restorationCard("expedited")] });
  const ins = (s: SessionParams | undefined) => linesOf(s).filter(([name]) => name.startsWith("Package Insurance"));
  assert.deepEqual(ins(one.session), [["Package Insurance — Round Trip (both directions)", 1650, 1]]);
  assert.deepEqual(ins(two.session), [["Package Insurance — Round Trip (both directions)", 1650, 1]]);
  assert.equal(stripeTotal(two.session), two.order.total_cents);
  assert.ok(two.signedText.includes("- Shipping insurance (to us and back), coverage $500.00: $16.50"));
});

test("restoration: discounts, tax and tip are unchanged by the extra package; a gift card covers it like any shipping", async () => {
  let heldMax = 0;
  mock.store.rpcHandlers.hold_gift_card = (args) => {
    heldMax = Number(args.p_max_cents);
    return [{ hold_id: "hold_1", card_id: "gc_1", held_cents: 5000, wanted_cents: 5000, available_cents: 100000 }];
  };
  const { res, session, order } = await placeRestoration({
    cards: [restorationCard("premium"), restorationCard("expedited")], tip_cents: 500, gift_card_code: "GIFT-TEST",
  });
  assert.equal(res.status, 200);
  const subtotal = 11999 + 9999;
  const tax = Math.round(subtotal * 0.06625);
  // The gift card's cap: everything but the Instagram feature, signature fee and tip (shipping included, as always)
  assert.equal(heldMax, subtotal + tax + 3885);
  assert.equal(order.total_cents, subtotal + tax + 3885 + 500 - 5000);
  assert.deepEqual(coupons, [{ amount_off: 5000, currency: "usd", duration: "once", name: "Gift Card (GIFT-TEST)" }]);
  assert.equal(stripeTotal(session) - 5000, order.total_cents);
  assert.deepEqual(linesOf(session).find(([n]) => n.startsWith("Tip")), ["Tip — Thank you!", 500, 1]);
});

test("restoration before the migration: the order is saved without the column, the count kept in its history", async () => {
  columnMissing = true;
  const { res, order, events, session } = await placeRestoration({ cards: [restorationCard("premium"), restorationCard("regular")] });
  assert.equal(res.status, 200);
  assert.equal(order.shipping_cents, 3885);
  assert.equal("return_shipments_charged" in order, false);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.deepEqual(events.find((e) => e.event_type === "checkout_initiated")?.metadata, { return_shipments: 2, return_trip_cents: 1295, return_tiers: ["premium", "regular"] });
});

test("PSA prep: always one package back (every card is prep), charged as before", async () => {
  const res = await prepCheckout(post("https://shop.example.test/api/prep/checkout", {
    customer_name: "Test Customer", customer_email: "customer@example.test", customer_phone: "555-0100 x12",
    cards: [{ card_name: "Charizard", declared_value_cents: 20000 }, { card_name: "Mew", declared_value_cents: 20000 }],
    shipping_method: "buy_label", shipping_rate_object_id: "rate_in",
    street1: "1 Main St", city: "New York", state: "NY", zip: CUSTOMER_ZIP, country: "US",
    insurance_election: "declined", ...signing,
  }));
  assert.equal(res.status, 200, await res.clone().text());
  const order = mock.store.table("orders").at(-1)!;
  assert.equal(order.shipping_cents, 2590);
  assert.deepEqual(linesOf(sessions.at(-1)).find(([n]) => n.startsWith("Prepaid")), ["Prepaid Shipping Label (inbound + return)", 2590, 1]);
  assert.equal("return_shipments_charged" in order, false);
});

// ── Add cards ────────────────────────────────────────────────────────────────

const ORDER = "00000000-0000-4000-8000-0000000ad001";
function seedOrder(over: Row, cardTiers: (string | null)[], startedMeta: Row | null = null) {
  const order: Row = {
    id: ORDER, order_number: "CD-3100", customer_name: "Test Customer", customer_email: "customer@example.test", customer_phone: "555-0100 x12",
    status: "awaiting_cards", payment_status: "paid", restoration_tier: null, inbound_method: "buy_label",
    inbound_carrier: "USPS", inbound_service_level: "Priority Mail", ship_from_address: {}, ship_to_address: {},
    subtotal_cents: 0, total_cents: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
    shipping_cents: 3885, created_at: "2026-11-20T15:00:00+00:00", ...over,
  };
  mock.store.load({
    tables: {
      orders: [order],
      cards: cardTiers.map((tier, i) => ({
        id: `00000000-0000-4000-8000-0000000ac0${String(i).padStart(2, "0")}`, order_id: ORDER, card_name: `Card ${i}`, tier, status: "active",
        slab_removal_selected: false, pregrade_selected: false, refunded_cents: 0, current_round: 1, awaiting_arrival: false, receiving_photo_urls: [],
      })),
      order_events: [{ id: "00000000-0000-4000-8000-0000000ae001", order_id: ORDER, event_type: "checkout_initiated", description: "Checkout session created", is_customer_visible: false, metadata: startedMeta, created_at: "2026-11-20T15:00:00+00:00" }],
    },
  });
}
async function addOne(orderNumber = "CD-3100", value = 10000) {
  const res = await addCards(post(`https://shop.example.test/api/orders/${orderNumber}/add-cards`, {
    email: "customer@example.test", cards: [{ name: "Pikachu", declaredValueCents: value, photoUrls: [] }], ...signing,
  }), { params: Promise.resolve({ orderNumber }) });
  const json = (await res.json()) as Body;
  const sig = mock.store.table("signatures").find((s) => s.order_id === ORDER && s.type === "master_terms");
  const pending = mock.store.table("order_events").find((e) => e.event_type === "add_cards_pending");
  return { res, json, session: sessions.at(-1), signedText: String(sig?.document_text ?? ""), pending };
}

test("add cards on a new tier (a Gold + Silver order adds Bronze): one more package back at the price checkout charged", async () => {
  seedOrder({}, ["premium", "expedited"], { return_shipments: 2, return_trip_cents: 1295, return_tiers: ["premium", "expedited"] });
  const { res, json, session, signedText, pending } = await addOne();
  assert.equal(res.status, 200, JSON.stringify(json));
  // Bronze $75.00 + tax 497 + $12.95 back
  assert.deepEqual(linesOf(session), [
    ["Add 1 Card — Bronze Restoration", 7500, 1],
    ["Sales Tax (6.625%)", 497, 1],
    ["Return Shipping (Bronze bag), USPS Priority Mail", 1295, 1],
  ]);
  // subtotal_cents stays the cards only (the webhooks add it to the order's subtotal)
  assert.equal(session?.metadata.subtotal_cents, "7500");
  assert.equal(session?.metadata.return_shipping_cents, "1295");
  assert.equal(session?.metadata.return_shipments, "1");
  assert.ok(signedText.includes("- Return shipping × 1 (Bronze bag), USPS Priority Mail: $12.95\n- Sales tax: $4.97"), signedText);
  assert.ok(signedText.includes("Order total: $92.92"));
  assert.equal((pending?.metadata as Row).return_shipping_cents, 1295);
  assert.equal((pending?.metadata as Row).total_cents, 9292);
});

test("add cards on a tier the order has: no shipping (one-tier order, or a mixed order that has Bronze)", async () => {
  seedOrder({ restoration_tier: "premium", shipping_cents: 2590 }, ["premium", "premium"]);
  let r = await addOne();
  assert.equal(r.res.status, 200);
  assert.deepEqual(linesOf(r.session), [["Add 1 Card — Gold Restoration", 11999, 1], ["Sales Tax (6.625%)", 795, 1]]);
  assert.equal(r.session?.metadata.return_shipping_cents, undefined);
  assert.ok(!r.signedText.includes("Return shipping"));

  seedOrder({}, ["premium", "regular"], { return_shipments: 2, return_trip_cents: 1295 });
  r = await addOne();
  assert.equal(r.res.status, 200);
  assert.deepEqual(linesOf(r.session), [["Add 1 Card — Bronze Restoration", 7500, 1], ["Sales Tax (6.625%)", 497, 1]]);
});

test("add cards: the price per trip without checkout's record (an order from before per-tier shipping)", async () => {
  // Self-ship, one package back paid at checkout ($10.69); a card moved to Silver by the admin since
  seedOrder({ restoration_tier: null, inbound_method: "self_ship", inbound_carrier: null, inbound_service_level: null, return_carrier: "USPS", return_service_level: "Priority Mail", shipping_cents: 1069 }, ["premium", "expedited"]);
  let r = await addOne();
  assert.equal(r.res.status, 200);
  assert.deepEqual(linesOf(r.session).at(-1), ["Return Shipping (Bronze bag), USPS Priority Mail", 1069, 1]);

  // No shipping paid at all (an order entered by hand): nothing to charge it at, as before
  seedOrder({ shipping_cents: 0 }, ["premium", "expedited"]);
  r = await addOne();
  assert.equal(r.res.status, 200);
  assert.equal(linesOf(r.session).length, 2);

  // A mixed order placed before per-tier shipping paid one package back ($25.90 = 2 × $12.95);
  // before the migration the column can't be read, and nothing is lost
  columnMissing = true;
  seedOrder({ shipping_cents: 2590 }, ["premium", "expedited"]);
  r = await addOne();
  assert.equal(r.res.status, 200);
  assert.deepEqual(linesOf(r.session).at(-1), ["Return Shipping (Bronze bag), USPS Priority Mail", 1295, 1]);

  // With the column: the packages back checkout charged ($38.85 = $12.95 in + 2 back)
  columnMissing = false;
  seedOrder({ shipping_cents: 3885, return_shipments_charged: 2 }, ["premium", "expedited"]);
  r = await addOne();
  assert.deepEqual(linesOf(r.session).at(-1), ["Return Shipping (Bronze bag), USPS Priority Mail", 1295, 1]);
});

test("add cards: checkout's record with the signature is used even when its history entry and the column are missing", async () => {
  columnMissing = true;
  seedOrder({ shipping_cents: 3885 }, ["premium", "expedited"]);
  mock.store.table("signatures").push({
    id: "00000000-0000-4000-8000-0000000a5001", order_id: ORDER, type: "master_terms", signed_at: "2026-11-20T15:00:00+00:00",
    card_snapshot: { order_number: "CD-3100", cards: [], order_lines: [], total_cents: 0, choices: [], return_shipping: { packages: 2, trip_cents: 1295, tiers: ["premium", "expedited"] } },
  });
  const r = await addOne();
  assert.equal(r.res.status, 200);
  assert.deepEqual(linesOf(r.session).at(-1), ["Return Shipping (Bronze bag), USPS Priority Mail", 1295, 1]);
});

test("restoration, two tiers: the signature keeps the packages and trip price for later", async () => {
  const { order } = await placeRestoration({ cards: [restorationCard("premium"), restorationCard("expedited")] });
  const sig = mock.store.table("signatures").find((s) => s.order_id === order.id && s.type === "master_terms");
  assert.deepEqual((sig?.card_snapshot as Row).return_shipping, { packages: 2, trip_cents: 1295, tiers: ["premium", "expedited"] });
  const one = await placeRestoration({ restoration_tier: "premium", cards: [restorationCard("premium")] });
  const oneSig = mock.store.table("signatures").find((s) => s.order_id === one.order.id && s.type === "master_terms");
  assert.equal("return_shipping" in (oneSig?.card_snapshot as Row), false);
});

test("add cards: prep orders still can't add cards (no restoration cards on a prep order)", async () => {
  seedOrder({ restoration_tier: "prep", shipping_cents: 2590 }, ["prep"]);
  const r = await addOne();
  assert.equal(r.res.status, 409);
  assert.equal(sessions.length, 0);
});

// ── This site's Stripe webhook ───────────────────────────────────────────────

let sessionSeq = 0;
async function deliver(session: Row) {
  const payload = JSON.stringify({
    id: `evt_test_${++sessionSeq}`, object: "event", type: "checkout.session.completed", created: Math.floor(Date.now() / 1000),
    data: { object: { object: "checkout.session", payment_status: "paid", status: "complete", created: Math.floor(Date.now() / 1000) - 60, customer_email: "customer@example.test", payment_intent: `pi_test_${sessionSeq}`, ...session } },
  });
  const res = await webhook(new Request("https://shop.example.test/api/webhooks/stripe", {
    method: "POST", headers: { "content-type": "application/json", "stripe-signature": signWebhook(payload) }, body: payload,
  }));
  return { res, json: (await res.json()) as Body };
}

async function addCardsPaid(over: Row = {}) {
  seedOrder({ subtotal_cents: 21998, total_cents: 27341, return_shipments_charged: 2, ...over }, ["premium", "expedited"]);
  const pendingId = "00000000-0000-4000-8000-0000000ae002";
  mock.store.table("order_events").push({
    id: pendingId, order_id: ORDER, event_type: "add_cards_pending", description: "Terms of Service v1.1 signed by Test Customer to add 1 card (awaiting payment)",
    is_customer_visible: false, created_at: new Date(Date.now() - 120_000).toISOString(),
    metadata: { cards: [{ name: "Pikachu", declaredValueCents: 10000, photoUrls: [] }], prices: [7500], return_shipping_cents: 1295, total_cents: 9292 },
  });
  return deliver({
    id: `cs_add_${sessionSeq + 1}`, amount_total: 9292,
    metadata: { type: "add_cards", order_id: ORDER, order_number: "CD-3100", tier: "regular", card_count: "1", pending_event_id: pendingId, subtotal_cents: "7500", return_shipping_cents: "1295", return_shipments: "1" },
  });
}

test("webhook, paid add-cards with a package back: totals take the payment, the package is counted, shipping_cents stays checkout's", async () => {
  const { res, json } = await addCardsPaid();
  assert.equal(res.status, 200, JSON.stringify(json));
  const order = mock.store.table("orders").find((o) => o.id === ORDER)!;
  assert.equal(order.subtotal_cents, 21998 + 7500);
  assert.equal(order.total_cents, 27341 + 9292);
  assert.equal(order.shipping_cents, 3885);
  assert.equal(order.return_shipments_charged, 3);
  const added = mock.store.table("order_events").find((e) => e.event_type === "cards_added")!;
  // The dashboard reads the amount from this description: unchanged
  assert.equal(added.description, "Customer added 1 card — additional payment of $92.92 received");
  assert.equal((added.metadata as Row).return_shipping_cents, 1295);
  assert.equal(mock.store.table("cards").filter((c) => c.order_id === ORDER && c.tier === "regular").length, 1);
  // Nothing went wrong, so no admin alert (lib/checkout-error-log.ts emails each one)
  assert.deepEqual(emails.filter((e) => e.subject.startsWith("⚠️ Checkout Failed")), []);
  assert.ok(mock.store.table("stripe_webhook_claims").at(-1)?.completed_at);
});

test("webhook, paid add-cards before the migration: everything else as usual, nothing to fix by hand", async () => {
  columnMissing = true;
  const { res } = await addCardsPaid({ return_shipments_charged: undefined });
  assert.equal(res.status, 200);
  const order = mock.store.table("orders").find((o) => o.id === ORDER)!;
  assert.equal(order.total_cents, 27341 + 9292);
  assert.equal(mock.store.table("cards").filter((c) => c.order_id === ORDER && c.tier === "regular").length, 1);
  assert.equal(order.return_shipments_charged ?? null, null, "nothing written where the column isn't");
  assert.deepEqual(emails.filter((e) => e.subject.startsWith("⚠️ Checkout Failed")), []);
  const claim = mock.store.table("stripe_webhook_claims").at(-1)!;
  assert.ok(claim.completed_at, "the session is finished");
  assert.equal(claim.note ?? null, null);
});

test("webhook, restoration paid: the confirmation email says how many packages come back (several tiers only)", async () => {
  for (const [meta, expected] of [
    [{ return_shipments: "2", return_bags: "Gold bag, Silver bag" }, "Your cards are on 2 tiers, and each tier ships back to you in its own package (Gold bag, Silver bag). Return shipping for those 2 packages is included in this order."],
    [{}, null],
  ] as [Row, string | null][]) {
    seedOrder({ status: "awaiting_payment", payment_status: "pending", inbound_method: "self_ship", shipping_cents: 2138 }, ["premium", "expedited"]);
    emails = [];
    const { res, json } = await deliver({ id: `cs_res_${sessionSeq + 1}`, amount_total: 40000, metadata: { order_id: ORDER, order_number: "CD-3100", ...meta } });
    assert.equal(res.status, 200, JSON.stringify(json));
    const confirmation = emails.find((e) => e.subject.startsWith("Restoration Order Confirmed"));
    assert.ok(confirmation, "confirmation sent");
    if (expected) assert.ok(confirmation.html.includes(expected), confirmation.html);
    else assert.ok(!confirmation.html.includes("ships back to you in its own package"));
  }
});

// ── Reports (lib/sales-report.ts) ────────────────────────────────────────────

test("reports: an add-cards payment's package back is shipping, not a taxed sale (both webhooks' entries)", async () => {
  const { loadReport } = await import("@/lib/sales-report");
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const O2 = "00000000-0000-4000-8000-0000000ad002";
  const order = (id: string, n: string): Row => ({
    id, order_number: n, customer_name: "Test Customer", customer_email: "customer@example.test", customer_phone: "1", status: "awaiting_cards", payment_status: "paid",
    restoration_tier: null, inbound_method: "buy_label", ship_from_address: { state: "NJ" }, ship_to_address: {}, subtotal_cents: 21998 + 7500,
    discount_cents: 0, shipping_cents: 3885, total_cents: 27341 + 9292, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
    created_at: "2026-12-01T15:00:00+00:00",
  });
  const ev = (id: string, orderId: string, type: string, at: string, description: string, metadata: Row | null): Row => ({ id, order_id: orderId, event_type: type, description, metadata, created_at: at, is_customer_visible: true });
  mock.store.load({
    tables: {
      orders: [order(ORDER, "CD-3100"), order(O2, "CD-3101")],
      order_events: [
        ev("00000000-0000-4000-8000-0000000ae101", ORDER, "payment_received", "2026-12-01T15:01:00+00:00", "Payment confirmed via Stripe", null),
        ev("00000000-0000-4000-8000-0000000ae102", O2, "payment_received", "2026-12-01T15:01:00+00:00", "Payment confirmed via Stripe", null),
        // This site's webhook: says so itself
        ev("00000000-0000-4000-8000-0000000ae103", ORDER, "cards_added", "2026-12-03T15:00:00+00:00", "Customer added 1 card — additional payment of $92.92 received", { stripe_session_id: "cs_a", return_shipping_cents: 1295 }),
        // The old site's webhook (no metadata): matched to the add-cards checkout
        ev("00000000-0000-4000-8000-0000000ae104", O2, "add_cards_pending", "2026-12-03T14:59:00+00:00", "Terms of Service v1.1 signed by Test Customer to add 1 card (awaiting payment)", { cards: [{ name: "Pikachu" }], prices: [7500], return_shipping_cents: 1295, total_cents: 9292 }),
        ev("00000000-0000-4000-8000-0000000ae105", O2, "cards_added", "2026-12-03T15:00:00+00:00", "Customer added 1 card — additional payment of $92.92 received", null),
      ],
    },
  });
  const report = await loadReport(createAdminClient(), { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") }, { kits: false });
  for (const id of [ORDER, O2]) {
    const own = report.sales.find((s) => s.type === "order" && s.order.id === id)!;
    const added = report.sales.find((s) => s.type === "cards_added" && s.order.id === id)!;
    // The added cards: $75.00 taxed ($4.97) and $12.95 shipping
    assert.deepEqual([added.subtotal_cents, added.shipping_cents, added.total_cents], [7500, 1295, 9292], id);
    // The order's own payment is what's left: its checkout figures, untouched
    assert.deepEqual([own.subtotal_cents, own.shipping_cents, own.total_cents], [21998, 3885, 27341], id);
  }
});
