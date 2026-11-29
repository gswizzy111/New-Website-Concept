/**
 * DO NOT WORK / DNG and a paid tier upgrade (the Stripe webhook,
 * app/api/webhooks/stripe/route.ts): a DNG card takes no share of the
 * upgrade's price and keeps its 'dng' tier; the other cards move and are
 * repriced as before. Signed events into the real POST handler, against the
 * in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs), as
 * tests/intake/repay-webhook.test.ts does. Nothing leaves the machine.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type Stripe from "stripe";
import { upgradeFee } from "@/lib/upgrade-pricing";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let POST: (req: Request) => Promise<Response>;
let stripeLib: Stripe;
const realFetch = globalThis.fetch;
const SECRET = "whsec_test_dng_upgrade";

const ORDER = "00000000-0000-4000-8000-000000000301";
const CARD_A = "00000000-0000-4000-8000-000000000311";
const CARD_B = "00000000-0000-4000-8000-000000000312";
const CARD_DNG = "00000000-0000-4000-8000-000000000313";

const card = (id: string, tier: string, price: number | null): Row => ({
  id, order_id: ORDER, card_name: `Card ${id.slice(-2)}`, tier, status: "active", service_price_cents: price, discount_cents: 0, tax_cents: 0,
  completed: false, created_at: "2026-11-20T15:00:00+00:00", current_round: 1, awaiting_arrival: false, photo_urls: [], receiving_photo_urls: [],
  slab_removal_selected: false, pregrade_selected: false, refunded_cents: 0,
});

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  process.env.ADMIN_NOTIFY_EMAIL = "staff@example.com";
  process.env.ADMIN_NOTIFICATION_EMAIL = "alerts@example.com";
  process.env.SHIPPO_API_TOKEN = "shippo_test_placeholder";
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      return new Response(JSON.stringify({ id: "email-1" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("goshippo.com")) throw new Error(`a test reached Shippo: ${url}`);
    return realFetch(input, init);
  }) as typeof fetch;
  ({ POST } = await import("@/app/api/webhooks/stripe/route"));
  ({ stripe: stripeLib } = await import("@/lib/stripe"));
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

test("upgradeFee: a DNG card is never charged for an upgrade, nor counted for the bulk percent", () => {
  const cards = [
    { tier: "regular", status: "active", service_price_cents: 7499 },
    { tier: "regular", status: "active", service_price_cents: 7499 },
    { tier: "dng", status: "active", service_price_cents: 0 },
  ];
  const fee = upgradeFee(cards, "regular", 7499, 9999);
  assert.deepEqual([fee.cardCount, fee.chargeCents], [2, 5000]);
});

test("webhook: a paid upgrade moves and reprices the cards worked on; the DNG card keeps 'dng' and its $0", async () => {
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-6001", customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555",
        status: "awaiting_cards", payment_status: "paid", restoration_tier: "regular", inbound_method: "self_ship",
        ship_from_address: { street1: "1 Main St", city: "Newark", state: "NJ", zip: "07102" }, ship_to_address: {},
        subtotal_cents: 14998, shipping_cents: 0, total_cents: 14998, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false,
        gift_card_discount_cents: 0, discount_cents: 0, created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00",
      }],
      cards: [card(CARD_A, "regular", 7499), card(CARD_B, "regular", 7499), card(CARD_DNG, "dng", 0)],
      order_services: [{ id: "00000000-0000-4000-8000-000000000321", order_id: ORDER, service_id: "regular", service_name: "Bronze - Full Restoration & PSA Prep", price_cents: 7499, quantity: 2 }],
      order_events: [], stripe_webhook_claims: [], backlog_events: [], gift_cards: [], signatures: [], refunds: [], show_dropoffs: [], order_payment_links: [],
    },
  });
  const session = {
    id: "cs_upgrade_dng", object: "checkout.session", mode: "payment", status: "complete", payment_status: "paid",
    amount_total: 5333, amount_subtotal: 5000, currency: "usd", customer_email: "pat@example.com",
    customer_details: { email: "pat@example.com", name: "Pat Collector" }, payment_intent: "pi_upgrade_dng",
    created: Math.floor(Date.now() / 1000) - 60,
    metadata: {
      type: "tier_upgrade", order_id: ORDER, order_number: "CD-6001", new_tier: "expedited", from_tier: "regular",
      current_price_cents: "7499", new_price_cents: "9999", bulk_discount_percent: "0", upgrade_subtotal_cents: "5000",
    },
  };
  const payload = JSON.stringify({
    id: "evt_dng_upgrade", object: "event", type: "checkout.session.completed", api_version: "2025-10-29.clover",
    created: Math.floor(Date.now() / 1000), data: { object: session },
  });
  const header = stripeLib.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  const res = await POST(new Request("http://localhost/api/webhooks/stripe", { method: "POST", body: payload, headers: { "stripe-signature": header } }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));

  const cards = mock.store.table("cards");
  const byId = (id: string) => cards.find((c) => c.id === id)!;
  assert.deepEqual([byId(CARD_A).tier, byId(CARD_B).tier], ["expedited", "expedited"], "the cards worked on move");
  assert.equal(byId(CARD_DNG).tier, "dng", "the DNG card keeps its tier");
  assert.equal(byId(CARD_A).service_price_cents, 9999, "each card worked on takes its share");
  assert.equal(byId(CARD_B).service_price_cents, 9999);
  assert.deepEqual([byId(CARD_DNG).service_price_cents, byId(CARD_DNG).discount_cents, byId(CARD_DNG).tax_cents], [0, 0, 0], "no share for the DNG card");
  const order = mock.store.table("orders").find((o) => o.id === ORDER)!;
  assert.equal(order.restoration_tier, "expedited");
  assert.equal(mock.store.table("order_events").filter((e) => e.event_type === "tier_upgraded").length, 1);
});
