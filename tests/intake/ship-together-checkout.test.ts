/**
 * Ship together or separately, the customer's side (the owner, Dec 1 2026:
 * "I want there to be an option to ship gold and silver orders or bronze and
 * silver, etc... together instead of only seperate. should be options for
 * both"). Cards on 2+ tiers: "Each tier as soon as it's done" (the default,
 * one package per tier, priced as before) or "Everything together when all of
 * it is done" (one package, return shipping charged once).
 *
 * The pure rules (lib/return-shipping.ts, lib/order-totals.ts,
 * lib/checkout-signing.ts) and the real routes: the restoration checkout
 * (app/api/checkout/route.ts), the add-cards checkout and this site's Stripe
 * webhook's emails, against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs) with Stripe and Shippo stubbed, as
 * return-shipping-routes.test.ts does. Before
 * supabase/migrations/20261201_ship_together.sql the column is simulated
 * missing: checkout falls back to 'separate' and never sends it.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TERMS_VERSION } from "@/lib/legal/current-terms";
import {
  RETURN_SHIP_OPTION_TITLE, RETURN_SHIP_QUESTION, RETURN_TOGETHER_NAME, chosenReturnShipMode, offersShipTogether,
  orderReturnShipNote, returnShipModeSummary, returnShipOptionDetail, returnShipmentsCharged, shippingCharge,
} from "@/lib/return-shipping";
import { computeOrderTotals } from "@/lib/order-totals";
import { authorizedOrderText, returnShipModeLine, type AuthorizedOrder } from "@/lib/checkout-signing";
import { copiedCheckoutKeys } from "@/lib/order-repay";
import type { CardEntry, ShippingRate } from "@/lib/types";
import type { RestorationTierId } from "@/lib/restoration-tiers";

// ── Pure rules ───────────────────────────────────────────────────────────────

test("the choice: only cards on 2+ tiers get it; 'together' only when asked for there", () => {
  assert.equal(offersShipTogether(["premium", "premium"]), false);
  assert.equal(offersShipTogether(["premium", "expedited"]), true);
  assert.equal(offersShipTogether(["regular", "prep"]), true);
  // DO NOT WORK / DNG never has a package of its own
  assert.equal(offersShipTogether(["premium", "dng"]), false);
  assert.equal(chosenReturnShipMode("together", ["premium", "expedited"]), "together");
  assert.equal(chosenReturnShipMode("separate", ["premium", "expedited"]), "separate");
  assert.equal(chosenReturnShipMode(undefined, ["premium", "expedited"]), "separate");
  assert.equal(chosenReturnShipMode("anything", ["premium", "expedited"]), "separate");
  // One tier: always 'separate' (its one package), whatever was asked
  assert.equal(chosenReturnShipMode("together", ["premium", "premium"]), "separate");
  assert.equal(returnShipmentsCharged(["premium", "expedited", "regular"], "separate"), 3);
  assert.equal(returnShipmentsCharged(["premium", "expedited", "regular"], "together"), 1);
  assert.equal(returnShipmentsCharged(["premium"], "separate"), 1);
});

test("together is priced as one package back: exactly a one-tier order's shipping", () => {
  for (const rate of [950, 1069, 1295, 1999]) {
    assert.deepEqual(shippingCharge("buy_label", rate, returnShipmentsCharged(["premium", "expedited"], "together")), shippingCharge("buy_label", rate, 1));
    assert.equal(shippingCharge("buy_label", rate, returnShipmentsCharged(["premium", "expedited"], "together")).totalCents, rate * 2);
    assert.equal(shippingCharge("self_ship", rate, returnShipmentsCharged(["premium", "expedited", "regular"], "together")).totalCents, rate);
  }
});

test("customer wording", () => {
  assert.equal(RETURN_SHIP_QUESTION, "How should we send your cards back?");
  assert.equal(RETURN_SHIP_OPTION_TITLE.separate, "Each tier as soon as it's done");
  assert.equal(RETURN_SHIP_OPTION_TITLE.together, "Everything together when all of it is done");
  assert.equal(returnShipOptionDetail("separate", 2, "Gold bag, Silver bag"), "2 packages (Gold bag, Silver bag). Each one ships as soon as its tier is done.");
  assert.equal(returnShipOptionDetail("together", 1, "Gold bag, Silver bag"), "1 package, shipped once every tier is done. Return shipping is charged once.");
  assert.equal(RETURN_TOGETHER_NAME, "Return shipping, 1 package (everything together)");
  assert.equal(returnShipModeLine("together"), "Return shipping: everything together in one package");
  assert.equal(returnShipModeLine("separate"), "Return shipping: each tier separately");
  assert.deepEqual(returnShipModeSummary("together"), { title: "Everything together", detail: "Your cards come back in one package once every tier is done." });
  assert.deepEqual(returnShipModeSummary("separate"), { title: "Each tier separately", detail: "Each tier comes back in its own package as soon as it's done." });
});

test("the signed text: one plain line for cards on 2+ tiers, nothing new for one tier", () => {
  const base: AuthorizedOrder = { order_number: "CD-3100", cards: [], order_lines: [{ name: "Sales tax", cents: 100 }], total_cents: 100, choices: [] };
  const plain = authorizedOrderText(base);
  assert.ok(!plain.includes("Return shipping:"));
  const together = authorizedOrderText({ ...base, return_ship_mode: "together" });
  assert.ok(together.includes("- Sales tax: $1.00\n\nReturn shipping: everything together in one package\n\nOrder total: $1.00"), together);
  assert.ok(authorizedOrderText({ ...base, return_ship_mode: "separate" }).includes("\n\nReturn shipping: each tier separately\n\nOrder total"));
  // Without the choice the text is exactly as before
  assert.equal(authorizedOrderText({ ...base, return_ship_mode: undefined }), plain);
});

test("the customer's order pages: what they chose, only for cards on 2+ tiers", () => {
  const cards = [{ tier: "premium", status: "active" }, { tier: "expedited", status: "active" }];
  assert.equal(orderReturnShipNote({ return_ship_mode: "together" }, cards)?.title, "Everything together");
  // 'separate' says so once the customer paid for a package per tier
  assert.equal(orderReturnShipNote({ return_ship_mode: "separate", return_shipments_charged: 2 }, cards)?.title, "Each tier separately");
  // Before the migration (no column): 'separate'
  assert.equal(orderReturnShipNote({ return_shipments_charged: 2 }, cards)?.title, "Each tier separately");
  // A mixed order from before per-tier shipping (paid one package), and one tier: nothing new
  assert.equal(orderReturnShipNote({ return_ship_mode: "separate", return_shipments_charged: null }, cards), null);
  assert.equal(orderReturnShipNote({ return_ship_mode: "together" }, [{ tier: "premium" }, { tier: null }]), null);
  assert.equal(orderReturnShipNote({ return_ship_mode: "together", restoration_tier: "premium" }, [{ tier: null }, { tier: "expedited" }])?.title, "Everything together");
  // Refunded cards aside
  assert.equal(orderReturnShipNote({ return_ship_mode: "together" }, [{ tier: "premium" }, { tier: "expedited", status: "refunded" }]), null);
});

test("a payment link keeps the together sentence of the confirmation email", () => {
  const original = { shipping_rate_object_id: "rate_1", return_ship_mode: "together", return_tiers: "2", return_bags: "Gold bag, Silver bag" };
  assert.deepEqual(copiedCheckoutKeys(original, { giftCardTaken: false, isPrep: false }), original);
});

// ── The order builder's totals ───────────────────────────────────────────────

const card = (tier: RestorationTierId | undefined, value = "100"): CardEntry => ({
  id: crypto.randomUUID(), card_name: "Card", card_set: "", card_year: "", card_number: "", estimated_value: value,
  notes: "", photo_urls: [], service_ids: [], tier,
});
const rate = (tripCents: number, trips: number): ShippingRate => ({
  object_id: "rate_1", carrier: "USPS", service_level: "Priority Mail", amount_cents: tripCents * trips, trip_cents: tripCents, days: 2, duration_terms: "",
});
const totals = (over: Partial<Parameters<typeof computeOrderTotals>[0]>) => computeOrderTotals({
  cards: [card("premium"), card("expedited")], shippingMethod: "buy_label", selectedRate: rate(1295, 3), discountPercent: 0, insuranceCents: 0,
  addSignatureConfirmation: false, instagramFeature: false, giftCardAmountCents: 0, ...over,
});

test("builder totals: no choice or 'separate' is exactly as before; 'together' is one package back", () => {
  const none = totals({});
  const separate = totals({ returnShipMode: "separate" });
  const together = totals({ returnShipMode: "together" });
  assert.deepEqual(separate, none);
  assert.equal(none.returnShipMode, "separate");
  assert.equal(none.returnShipments, 2);
  assert.equal(none.shippingCents, 1295 * 3);
  assert.equal(together.returnShipMode, "together");
  assert.equal(together.returnShipments, 1);
  assert.deepEqual(together.returnTierGroups, ["premium", "expedited"]);
  assert.deepEqual(together.shipping, { tripCents: 1295, returnShipments: 1, inboundCents: 1295, returnCents: 1295, totalCents: 2590 });
  assert.equal(together.total, none.total - 1295);
  // Tax, discounts and the rest are untouched
  assert.equal(together.taxCents, none.taxCents);
  // Self-ship: the rate back once
  assert.equal(totals({ returnShipMode: "together", shippingMethod: "self_ship", selectedRate: rate(1069, 2) }).shippingCents, 1069);
  // One tier: 'together' changes nothing
  assert.deepEqual(totals({ cards: [card("premium")], returnShipMode: "together" }), totals({ cards: [card("premium")] }));
});

// ── The routes ───────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; rpcHandlers: Record<string, (args: Row) => unknown> };
  close(): Promise<void>;
};
type LineItem = { price_data: { product_data: { name: string }; unit_amount: number }; quantity: number };
type SessionParams = { line_items: LineItem[]; metadata: Record<string, string> };

let mock: Mock;
let checkout: (req: Request) => Promise<Response>;
let addCards: (req: Request, ctx: { params: Promise<{ orderNumber: string }> }) => Promise<Response>;
let webhook: (req: Request) => Promise<Response>;
let signWebhook: (payload: string) => string;
let emails: { to: unknown; subject: string; html: string }[] = [];
let sessions: SessionParams[] = [];
/** Requests to PostgREST's orders table that named return_ship_mode */
let shipModeRequests: string[] = [];
const RATES: Record<string, [number, "in" | "back"]> = { rate_in: [1295, "in"], rate_back: [1069, "back"] };
const SHOP_ZIP = "07450";
const CUSTOMER_ZIP = "10001";
/** Simulate the database before supabase/migrations/20261201_ship_together.sql */
let shipModeMissing = false;
/** Simulate the checkout's column check failing for another reason: PostgREST answering 503, or the request itself failing */
let shipModeCheckFails: "http" | "throw" | null = null;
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
  process.env.ADMIN_NOTIFY_EMAIL = "admin@example.test";

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url) && url.includes("/rest/v1/orders")) {
      const body = typeof init?.body === "string" ? init.body : "";
      const named = body.includes("return_ship_mode") || decodeURIComponent(url).includes("return_ship_mode");
      if (named) shipModeRequests.push(`${init?.method ?? "GET"} ${decodeURIComponent(url)}`);
      if (shipModeCheckFails && named && (init?.method ?? "GET") === "GET") {
        if (shipModeCheckFails === "throw") throw new TypeError("fetch failed");
        return new Response(JSON.stringify({ code: "PGRST000", message: "Could not connect to the database: connection timed out", details: null, hint: null }), { status: 503, headers: { "content-type": "application/json" } });
      }
      if (shipModeMissing && body.includes("return_ship_mode")) {
        return new Response(JSON.stringify({ code: "PGRST204", message: "Could not find the 'return_ship_mode' column of 'orders' in the schema cache", details: null, hint: null }), { status: 400, headers: { "content-type": "application/json" } });
      }
      if (shipModeMissing && decodeURIComponent(url).includes("return_ship_mode")) {
        return new Response(JSON.stringify({ code: "42703", message: "column orders.return_ship_mode does not exist", details: null, hint: null }), { status: 400, headers: { "content-type": "application/json" } });
      }
    }
    if (url.startsWith(mock.url)) return realFetch(input, init);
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
  s.coupons.create = async () => ({ id: "coupon_1" });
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
  emails = [];
  shipModeRequests = [];
  shipModeMissing = false;
  shipModeCheckFails = null;
});

const signing = { terms: { version: TERMS_VERSION, signer_name: "Test Customer", agreed: true as const }, esign_consent: true };
const customer = {
  name: "Test Customer", email: "customer@example.test", phone: "555-0100 x12",
  address: { street1: "1 Main St", city: "New York", state: "NY", zip: CUSTOMER_ZIP, country: "US" },
};
const restorationCard = (tier: string, name = "Charizard", value = 20000) => ({
  card_name: name, estimated_value_cents: value, photo_urls: [], service_ids: [], tier, needs_pregrade: false,
});
type Body = Record<string, unknown>;
const post = (url: string, body: Body) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "node-test" }, body: JSON.stringify(body) });

async function place(over: Body) {
  const res = await checkout(post("https://shop.example.test/api/checkout", {
    customer, shipping_method: "buy_label",
    shipping_rate: { object_id: "rate_in", amount_cents: 1, carrier: "x", service_level: "x" },
    insurance_election: "declined", ...signing, ...over,
  }));
  const json = (await res.json()) as Body;
  const order = mock.store.table("orders").at(-1) ?? {};
  const sig = mock.store.table("signatures").find((s) => s.order_id === order.id && s.type === "master_terms");
  const events = mock.store.table("order_events").filter((e) => e.order_id === order.id);
  return { res, json, session: sessions.at(-1), order, signedText: String(sig?.document_text ?? ""), snapshot: (sig?.card_snapshot ?? {}) as Row, events };
}
const linesOf = (s: SessionParams | undefined) => (s?.line_items ?? []).map((l) => [l.price_data.product_data.name, l.price_data.unit_amount, l.quantity] as const);
const stripeTotal = (s: SessionParams | undefined) => (s?.line_items ?? []).reduce((t, l) => t + l.price_data.unit_amount * l.quantity, 0);
const mixed = { cards: [restorationCard("premium"), restorationCard("expedited", "Venusaur"), restorationCard("premium", "Blastoise")] };
// Gold 2 × 11999 + Silver 9999 = 33997; tax 6.625% = 2252
const CARDS = 33997;
const TAX = 2252;

test("checkout, two tiers, together, prepaid label: the trip to us and ONE package back, said everywhere", async () => {
  const { res, json, session, order, signedText, snapshot, events } = await place({ ...mixed, return_ship_mode: "together" });
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.deepEqual(linesOf(session), [
    ["Gold - Full Restoration & PSA Prep", 11999, 2],
    ["Silver - Full Restoration & PSA Prep", 9999, 1],
    ["Sales Tax (6.625%)", TAX, 1],
    ["Shipping to Us, USPS Priority Mail", 1295, 1],
    ["Return Shipping, USPS Priority Mail (Everything Together, 1 Package)", 1295, 1],
  ]);
  // Exactly a one-tier order's shipping: $12.95 × 2
  assert.equal(order.shipping_cents, 2590);
  assert.equal(order.total_cents, CARDS + TAX + 2590);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.equal(order.return_ship_mode, "together");
  assert.equal(order.return_shipments_charged, 1);
  assert.equal(session?.metadata.return_ship_mode, "together");
  assert.equal(session?.metadata.return_tiers, "2");
  assert.equal(session?.metadata.return_bags, "Gold bag, Silver bag");
  assert.equal(session?.metadata.return_shipments, undefined, "one package: the per-tier sentence isn't used");
  assert.equal(session?.metadata.shipping_rate_object_id, "rate_in");
  assert.ok(signedText.includes([
    "- Prepaid shipping label, to us: $12.95",
    "- Return shipping, 1 package (everything together: Gold bag, Silver bag), USPS Priority Mail: $12.95",
  ].join("\n")), signedText);
  assert.ok(signedText.includes("\n\nReturn shipping: everything together in one package\n\nOrder total: $"), signedText);
  assert.deepEqual(snapshot.return_shipping, { packages: 1, trip_cents: 1295, tiers: ["premium", "expedited"], mode: "together" });
  assert.equal(snapshot.return_ship_mode, "together");
  const started = events.find((e) => e.event_type === "checkout_initiated");
  // The description the dashboard reads is unchanged
  assert.equal(started?.description, "Checkout session created — mixed tiers: premium, expedited");
  assert.deepEqual(started?.metadata, { return_shipments: 1, return_trip_cents: 1295, return_tiers: ["premium", "expedited"], return_ship_mode: "together" });
});

test("checkout, three tiers, together, own shipping: the rate back once", async () => {
  const { res, session, order, signedText } = await place({
    cards: [restorationCard("regular"), restorationCard("fast_pass", "Mew"), restorationCard("premium", "Mewtwo")],
    shipping_method: "self_ship", shipping_rate: { object_id: "rate_back", amount_cents: 1, carrier: "x", service_level: "x" },
    return_ship_mode: "together",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(linesOf(session).filter(([n]) => /Shipping/.test(n)), [["Return Shipping, USPS Priority Mail (Everything Together, 1 Package)", 1069, 1]]);
  assert.equal(order.shipping_cents, 1069);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.equal(session?.metadata.return_tiers, "3");
  assert.ok(signedText.includes("- Shipping to us: you send the cards yourself\n- Return shipping, 1 package (everything together: Fast Pass bag, Gold bag, Bronze bag), USPS Priority Mail: $10.69"), signedText);
  assert.ok(signedText.includes("Return shipping: everything together in one package"));
});

test("checkout, two tiers, 'separate' chosen: priced as before, the signed text says so, the column left to its default", async () => {
  const { res, session, order, signedText } = await place({ ...mixed, return_ship_mode: "separate" });
  assert.equal(res.status, 200);
  assert.deepEqual(linesOf(session).filter(([n]) => /Shipping/.test(n)), [
    ["Shipping to Us, USPS Priority Mail", 1295, 1],
    ["Return Shipping, USPS Priority Mail (Gold bag, Silver bag)", 1295, 2],
  ]);
  assert.equal(order.shipping_cents, 3885);
  assert.equal(order.return_shipments_charged, 2);
  assert.equal("return_ship_mode" in order, false, "'separate' is the column's default: never sent");
  assert.equal(session?.metadata.return_ship_mode, undefined);
  assert.equal(session?.metadata.return_shipments, "2");
  assert.ok(signedText.includes("- Return shipping × 2 (Gold bag, Silver bag), USPS Priority Mail, $12.95 each: $25.90"));
  assert.ok(signedText.includes("\n\nReturn shipping: each tier separately\n\nOrder total: $"), signedText);
  // No database check was needed for 'separate'
  assert.deepEqual(shipModeRequests, []);
});

test("checkout, no choice sent (a builder from before, or a cached page): exactly as before", async () => {
  const { res, session, order, signedText, snapshot } = await place(mixed);
  assert.equal(res.status, 200);
  assert.equal(order.shipping_cents, 3885);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.equal("return_ship_mode" in order, false);
  assert.ok(!signedText.includes("Return shipping: "), signedText);
  assert.equal("return_ship_mode" in snapshot, false);
  assert.deepEqual(snapshot.return_shipping, { packages: 2, trip_cents: 1295, tiers: ["premium", "expedited"] });
  assert.deepEqual(shipModeRequests, []);
});

test("checkout, one tier: 'together' is ignored, everything exactly as before", async () => {
  const one = await place({ restoration_tier: "premium", cards: [restorationCard("premium"), restorationCard("premium", "Blastoise")], return_ship_mode: "together" });
  assert.equal(one.res.status, 200);
  assert.deepEqual(linesOf(one.session), [
    ["Gold - Full Restoration & PSA Prep", 11999, 2],
    ["Sales Tax (6.625%)", 1590, 1],
    ["Shipping — USPS Priority Mail", 2590, 1],
  ]);
  assert.equal("return_ship_mode" in one.order, false);
  assert.equal("return_shipments_charged" in one.order, false);
  assert.ok(one.signedText.includes("- Prepaid shipping label, to us and back: $25.90"));
  assert.ok(!one.signedText.includes("Return shipping"));
  assert.deepEqual(shipModeRequests, []);
});

test("checkout before the migration: 'together' falls back to 'separate' (priced per tier), the column is never sent, the signed text claims no choice", async () => {
  shipModeMissing = true;
  const { res, json, session, order, signedText, snapshot } = await place({ ...mixed, return_ship_mode: "together" });
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(order.shipping_cents, 3885);
  assert.equal(order.return_shipments_charged, 2);
  assert.equal("return_ship_mode" in order, false);
  assert.equal(stripeTotal(session), order.total_cents);
  assert.equal(session?.metadata.return_ship_mode, undefined);
  // What is charged (a package per tier) is in the order lines; no "Return shipping: ..." choice line at all
  assert.ok(signedText.includes("- Return shipping × 2 (Gold bag, Silver bag), USPS Priority Mail, $12.95 each: $25.90"), signedText);
  assert.ok(!signedText.includes("Return shipping: "), signedText);
  assert.equal("return_ship_mode" in snapshot, false);
  // Only the check read the column; the order insert never named it
  assert.ok(shipModeRequests.length >= 1);
  assert.ok(shipModeRequests.every((r) => r.startsWith("GET ")), shipModeRequests.join("\n"));
});

for (const failure of ["http", "throw"] as const) {
  test(`checkout, 'together' and the column check fails (${failure === "http" ? "PostgREST answers 503" : "the request fails"}): 503, nothing saved, nothing charged`, async () => {
    let holds = 0;
    mock.store.rpcHandlers.hold_gift_card = () => {
      holds += 1;
      return [{ hold_id: "hold_1", card_id: "gc_1", held_cents: 5000, wanted_cents: 5000, available_cents: 100000 }];
    };
    shipModeCheckFails = failure;
    const { res, json } = await place({ ...mixed, return_ship_mode: "together", gift_card_code: "GIFT-TEST" });
    assert.equal(res.status, 503);
    assert.equal(json.error, "Couldn't confirm your return-shipping choice. Please try again.");
    assert.equal(json.code, "RETURN_SHIP_MODE_UNAVAILABLE");
    assert.equal(sessions.length, 0, "no Stripe session");
    assert.equal(holds, 0, "no gift card hold");
    assert.deepEqual(mock.store.table("orders"), []);
    assert.deepEqual(mock.store.table("cards"), []);
    assert.deepEqual(mock.store.table("signatures"), []);
    assert.deepEqual(mock.store.table("order_events"), []);

    // The same customer trying again once the database answers: one package, as chosen
    shipModeCheckFails = null;
    const again = await place({ ...mixed, return_ship_mode: "together" });
    assert.equal(again.res.status, 200, JSON.stringify(again.json));
    assert.equal(again.order.shipping_cents, 2590);
    assert.equal(again.order.return_ship_mode, "together");
  });
}

test("checkout, a failing column check never touches orders that didn't ask for 'together'", async () => {
  shipModeCheckFails = "http";
  for (const over of [{ ...mixed }, { ...mixed, return_ship_mode: "separate" }, { restoration_tier: "premium", cards: [restorationCard("premium")], return_ship_mode: "together" }]) {
    const { res, json } = await place(over);
    assert.equal(res.status, 200, JSON.stringify(json));
  }
  assert.deepEqual(shipModeRequests, []);
});

test("checkout, together: a gift card's cap and the tip follow the one package", async () => {
  let heldMax = 0;
  mock.store.rpcHandlers.hold_gift_card = (args) => {
    heldMax = Number(args.p_max_cents);
    return [{ hold_id: "hold_1", card_id: "gc_1", held_cents: 5000, wanted_cents: 5000, available_cents: 100000 }];
  };
  const { res, order } = await place({ ...mixed, return_ship_mode: "together", tip_cents: 500, gift_card_code: "GIFT-TEST" });
  assert.equal(res.status, 200);
  assert.equal(heldMax, CARDS + TAX + 2590);
  assert.equal(order.total_cents, CARDS + TAX + 2590 + 500 - 5000);
});

// ── Add cards ────────────────────────────────────────────────────────────────

const ORDER = "00000000-0000-4000-8000-0000000ad101";
function seedOrder(over: Row, cardTiers: string[]) {
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-3200", customer_name: "Test Customer", customer_email: "customer@example.test", customer_phone: "555-0100 x12",
        status: "awaiting_cards", payment_status: "paid", restoration_tier: null, inbound_method: "buy_label",
        inbound_carrier: "USPS", inbound_service_level: "Priority Mail", ship_from_address: {}, ship_to_address: {},
        subtotal_cents: 0, total_cents: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
        shipping_cents: 2590, created_at: "2026-12-01T15:00:00+00:00", ...over,
      }],
      cards: cardTiers.map((tier, i) => ({
        id: `00000000-0000-4000-8000-0000000ac1${String(i).padStart(2, "0")}`, order_id: ORDER, card_name: `Card ${i}`, tier, status: "active",
        slab_removal_selected: false, pregrade_selected: false, refunded_cents: 0, current_round: 1, awaiting_arrival: false, receiving_photo_urls: [],
      })),
      order_events: [{
        id: "00000000-0000-4000-8000-0000000ae201", order_id: ORDER, event_type: "checkout_initiated", description: "Checkout session created",
        is_customer_visible: false, metadata: { return_shipments: 1, return_trip_cents: 1295, return_tiers: ["premium", "expedited"], return_ship_mode: "together" },
        created_at: "2026-12-01T15:00:00+00:00",
      }],
    },
  });
}
async function addOne() {
  const res = await addCards(post("https://shop.example.test/api/orders/CD-3200/add-cards", {
    email: "customer@example.test", cards: [{ name: "Pikachu", declaredValueCents: 10000, photoUrls: [] }], ...signing,
  }), { params: Promise.resolve({ orderNumber: "CD-3200" }) });
  const sig = mock.store.table("signatures").find((s) => s.order_id === ORDER && s.type === "master_terms");
  return { res, json: (await res.json()) as Body, session: sessions.at(-1), signedText: String(sig?.document_text ?? "") };
}

test("add cards on a new tier, order coming back together: the new tier rides in the one package, no return shipping", async () => {
  seedOrder({ return_ship_mode: "together", return_shipments_charged: 1 }, ["premium", "expedited"]);
  const { res, json, session, signedText } = await addOne();
  assert.equal(res.status, 200, JSON.stringify(json));
  // Bronze $75.00 + tax 497, nothing for shipping
  assert.deepEqual(linesOf(session), [["Add 1 Card — Bronze Restoration", 7500, 1], ["Sales Tax (6.625%)", 497, 1]]);
  assert.equal(session?.metadata.return_shipping_cents, undefined);
  assert.ok(!signedText.includes("Return shipping"), signedText);
});

test("add cards on a new tier, order coming back separately (or before the migration): one more package, as before", async () => {
  seedOrder({ return_ship_mode: "separate", shipping_cents: 3885, return_shipments_charged: 2 }, ["premium", "expedited"]);
  let r = await addOne();
  assert.equal(r.res.status, 200);
  assert.deepEqual(linesOf(r.session).at(-1), ["Return Shipping (Bronze bag), USPS Priority Mail", 1295, 1]);

  shipModeMissing = true;
  seedOrder({ shipping_cents: 3885, return_shipments_charged: 2 }, ["premium", "expedited"]);
  r = await addOne();
  assert.equal(r.res.status, 200, JSON.stringify(r.json));
  assert.deepEqual(linesOf(r.session).at(-1), ["Return Shipping (Bronze bag), USPS Priority Mail", 1295, 1]);
});

// ── This site's Stripe webhook: the emails ───────────────────────────────────

let seq = 0;
async function deliver(metadata: Record<string, string>) {
  seedOrder({ status: "awaiting_payment", payment_status: "pending", inbound_method: "self_ship", shipping_cents: 1069 }, ["premium", "expedited"]);
  const payload = JSON.stringify({
    id: `evt_st_${++seq}`, object: "event", type: "checkout.session.completed", created: Math.floor(Date.now() / 1000),
    data: { object: {
      id: `cs_st_${seq}`, object: "checkout.session", payment_status: "paid", status: "complete", created: Math.floor(Date.now() / 1000) - 60,
      customer_email: "customer@example.test", payment_intent: `pi_st_${seq}`, amount_total: 40000,
      metadata: { order_id: ORDER, order_number: "CD-3200", ...metadata },
    } },
  });
  const res = await webhook(new Request("https://shop.example.test/api/webhooks/stripe", {
    method: "POST", headers: { "content-type": "application/json", "stripe-signature": signWebhook(payload) }, body: payload,
  }));
  return { res, json: (await res.json()) as Body };
}

test("webhook: the confirmation email says everything comes back together; the shop's email says so too", async () => {
  const { res, json } = await deliver({ return_ship_mode: "together", return_tiers: "2", return_bags: "Gold bag, Silver bag" });
  assert.equal(res.status, 200, JSON.stringify(json));
  const confirmation = emails.find((e) => e.subject.startsWith("Restoration Order Confirmed"));
  assert.ok(confirmation, "confirmation sent");
  assert.ok(confirmation.html.includes("Your cards are on 2 tiers (Gold bag, Silver bag), and you chose to get everything back together: one package, shipped once every tier is done. Return shipping for that one package is included in this order."), confirmation.html);
  assert.ok(!confirmation.html.includes("ships back to you in its own package"));
  const shop = emails.find((e) => e.subject.includes("New Restoration Order"));
  assert.ok(shop, "the shop's new order email");
  assert.ok(shop.html.includes("Everything together, 1 package (customer's choice)"), shop.html);
});

test("webhook: separate orders' emails are exactly as before", async () => {
  const { res } = await deliver({ return_shipments: "2", return_bags: "Gold bag, Silver bag" });
  assert.equal(res.status, 200);
  const confirmation = emails.find((e) => e.subject.startsWith("Restoration Order Confirmed"))!;
  assert.ok(confirmation.html.includes("Your cards are on 2 tiers, and each tier ships back to you in its own package (Gold bag, Silver bag). Return shipping for those 2 packages is included in this order."));
  assert.ok(!confirmation.html.includes("everything back together"));
  const shop = emails.find((e) => e.subject.includes("New Restoration Order"))!;
  assert.ok(!shop.html.includes(">Return<"));
});
