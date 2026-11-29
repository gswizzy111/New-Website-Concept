/**
 * DO NOT WORK / DNG is staff only: no customer checkout, upgrade, show drop-off
 * form, public price list or tier availability shows or accepts "dng", and it
 * never takes a tier slot. The restoration checkout (app/api/checkout/route.ts),
 * the upgrade, add-cards and availability routes run for real against the
 * in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs), with
 * Stripe and Shippo stubbed on the app's own clients. Nothing leaves the machine.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TERMS_VERSION } from "@/lib/legal/current-terms";
import { RESTORATION_TIERS, UPGRADE_LADDER } from "@/lib/restoration-tiers";
import { DROPOFF_SERVICE_IDS, DropoffCardSchema } from "@/lib/show-dropoffs";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; rpcHandlers: Record<string, (args: Row) => unknown> };
  close(): Promise<void>;
};

let mock: Mock;
let checkout: (req: Request) => Promise<Response>;
let upgrade: (req: Request, ctx: { params: Promise<{ orderNumber: string }> }) => Promise<Response>;
let addCards: (req: Request, ctx: { params: Promise<{ orderNumber: string }> }) => Promise<Response>;
let availability: () => Promise<Response>;
let tierSlotUsage: typeof import("@/lib/tier-slots").tierSlotUsage;
let createAdminClient: typeof import("@/lib/supabase/admin").createAdminClient;
let sessions = 0;
let lastMetadata: Record<string, string> = {};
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
  process.env.BUSINESS_SHIPPING_ZIP = "07450";
  process.env.NEXT_PUBLIC_APP_URL = "https://shop.example.test";
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url)) return realFetch(input, init);
    // Resend: answered here, never sent
    if (/\/emails/.test(url)) return new Response(JSON.stringify({ id: "email_1" }), { status: 200, headers: { "content-type": "application/json" } });
    throw new Error(`No network in tests: ${url}`);
  };

  const { stripe } = await import("@/lib/stripe");
  const s = stripe as unknown as Record<string, Record<string, Record<string, unknown>>> & { coupons: Record<string, unknown> };
  s.checkout.sessions.create = async (params: { metadata?: Record<string, string> }) => {
    sessions++;
    lastMetadata = params.metadata ?? {};
    return { id: `cs_test_${sessions}`, url: `https://checkout.stripe.test/${sessions}` };
  };
  s.checkout.sessions.list = async () => ({ data: [] });
  s.coupons.create = async () => ({ id: "coupon_1" });
  const { shippo } = await import("@/lib/shippo");
  const sh = shippo as unknown as Record<string, Record<string, unknown>>;
  sh.rates.get = async () => ({ shipment: "shp_back", amount: "10.69", provider: "USPS", servicelevel: { name: "Priority Mail", token: "usps_priority" } });
  sh.shipments.get = async () => ({ addressFrom: { zip: "07450", country: "US" }, addressTo: { zip: "10001", country: "US" } });

  ({ POST: checkout } = await import("@/app/api/checkout/route"));
  ({ POST: upgrade } = await import("@/app/api/orders/[orderNumber]/upgrade/route"));
  ({ POST: addCards } = await import("@/app/api/orders/[orderNumber]/add-cards/route"));
  ({ GET: availability } = await import("@/app/api/tiers/availability/route"));
  ({ tierSlotUsage } = await import("@/lib/tier-slots"));
  ({ createAdminClient } = await import("@/lib/supabase/admin"));
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

beforeEach(() => {
  mock.store.load({ tables: {} });
  sessions = 0;
  lastMetadata = {};
});

const post = (url: string, body: Row) =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "node-test" }, body: JSON.stringify(body) });

const card = (tier: string | undefined) => ({
  card_name: "Charizard", estimated_value_cents: 20000, photo_urls: [], service_ids: [], needs_pregrade: false, ...(tier ? { tier } : {}),
});
const order = (over: Row) => ({
  customer: {
    name: "Test Customer", email: "customer@example.test", phone: "555-0100 x12",
    address: { street1: "1 Main St", city: "New York", state: "NY", zip: "10001", country: "US" },
  },
  shipping_method: "self_ship",
  shipping_rate: { object_id: "rate_back", amount_cents: 1, carrier: "x", service_level: "x" },
  insurance_election: "declined",
  terms: { version: TERMS_VERSION, signer_name: "Test Customer", agreed: true },
  esign_consent: true,
  ...over,
});

test("the restoration checkout refuses DNG, on a card or as the order's tier (and takes the same order on Gold)", async () => {
  const placed = await checkout(post("https://shop.example.test/api/checkout", order({ restoration_tier: "premium", cards: [card("premium")] })));
  assert.equal(placed.status, 200, JSON.stringify(await placed.clone().json()));
  assert.equal(sessions, 1);
  const ordersBefore = mock.store.table("orders").length;

  for (const body of [
    order({ cards: [card("dng")] }),
    order({ restoration_tier: "dng", cards: [card(undefined)] }),
    order({ restoration_tier: "premium", cards: [card("premium"), card("dng")] }),
  ]) {
    const res = await checkout(post("https://shop.example.test/api/checkout", body));
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as Row).code, "VALIDATION_ERROR");
  }
  assert.equal(sessions, 1, "no Stripe page for DNG");
  assert.equal(mock.store.table("orders").length, ordersBefore, "no order saved");
});

test("the customer's upgrade refuses DNG before reading anything", async () => {
  const ctx = { params: Promise.resolve({ orderNumber: "CD-9999" }) };
  const dng = await upgrade(post("https://shop.example.test/api/orders/CD-9999/upgrade", { email: "customer@example.test", new_tier: "dng" }), ctx);
  assert.equal(dng.status, 400);
  assert.equal(((await dng.json()) as Row).error, "Invalid request");
  // A real tier gets as far as looking the order up
  const silver = await upgrade(post("https://shop.example.test/api/orders/CD-9999/upgrade", { email: "customer@example.test", new_tier: "expedited" }), ctx);
  assert.equal(silver.status, 404);
  assert.ok(!(UPGRADE_LADDER as readonly string[]).includes("dng"));
});

test("public tier lists, availability and the show drop-off form never have DNG", async () => {
  assert.ok(!Object.keys(RESTORATION_TIERS).includes("dng"));
  assert.ok(!(DROPOFF_SERVICE_IDS as readonly string[]).includes("dng"));
  assert.equal(DropoffCardSchema.safeParse({ name: "Charizard", service: "dng" }).success, false);
  assert.equal(DropoffCardSchema.safeParse({ name: "Charizard", service: "premium" }).success, true);

  const res = await availability();
  assert.equal(res.status, 200);
  const json = (await res.json()) as { tiers?: Record<string, unknown> };
  assert.ok(json.tiers && Object.keys(json.tiers).length > 0, JSON.stringify(json));
  assert.ok(!("dng" in json.tiers), JSON.stringify(json));
});

test("tier slots: an order's DNG cards are never counted as a 'dng' slot", async () => {
  // tier_slot_orders lists each card tier of an order without restoration_tier, DNG too
  mock.store.rpcHandlers.tier_slot_orders = () => [{ tier: "regular", orders: 2 }, { tier: "dng", orders: 3 }];
  const usage = await tierSlotUsage(createAdminClient(), null);
  assert.deepEqual(usage, { regular: 2 });
});

// ── Add cards: DNG cards on the order don't count for the bulk percent ───────

const ORDER = "00000000-0000-4000-8000-0000000d0001";
function seedOrder(cardTiers: string[]) {
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-3200", customer_name: "Test Customer", customer_email: "customer@example.test", customer_phone: "555-0100 x12",
        status: "awaiting_cards", payment_status: "paid", restoration_tier: "regular", inbound_method: "self_ship",
        ship_from_address: {}, ship_to_address: {}, subtotal_cents: 0, total_cents: 0, refunded_cents: 0, slab_crack_count: 0,
        instagram_feature: false, gift_card_discount_cents: 0, shipping_cents: 0, created_at: "2026-11-20T15:00:00+00:00",
      }],
      cards: cardTiers.map((tier, i) => ({
        id: `00000000-0000-4000-8000-0000000dc0${String(i).padStart(2, "0")}`, order_id: ORDER, card_name: `Card ${i}`, tier, status: "active",
        slab_removal_selected: false, pregrade_selected: false, refunded_cents: 0, current_round: 1, awaiting_arrival: false, receiving_photo_urls: [],
      })),
    },
  });
}
async function addOne() {
  const res = await addCards(post("https://shop.example.test/api/orders/CD-3200/add-cards", {
    email: "customer@example.test", cards: [{ name: "Pikachu", declaredValueCents: 10000, photoUrls: [] }],
    terms: { version: TERMS_VERSION, signer_name: "Test Customer", agreed: true }, esign_consent: true,
  }), { params: Promise.resolve({ orderNumber: "CD-3200" }) });
  return { res, json: (await res.json()) as Row };
}

test("add cards: 9 Bronze cards on the order + 1 added is 10% off; 8 Bronze + 1 DNG + 1 added is not", async () => {
  seedOrder(Array.from({ length: 9 }, () => "regular"));
  const ten = await addOne();
  assert.equal(ten.res.status, 200, JSON.stringify(ten.json));
  assert.equal(lastMetadata.bulk_discount_percent, "10");

  seedOrder([...Array.from({ length: 8 }, () => "regular"), "dng"]);
  const nine = await addOne();
  assert.equal(nine.res.status, 200, JSON.stringify(nine.json));
  assert.equal(lastMetadata.bulk_discount_percent, undefined, JSON.stringify(lastMetadata));
});
