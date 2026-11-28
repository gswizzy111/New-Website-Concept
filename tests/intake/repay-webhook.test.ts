/**
 * The Stripe webhook (app/api/webhooks/stripe/route.ts) end to end for payment
 * links (handleRepay) and the normal restoration checkout it shares code with
 * (paidOrderPayload, fulfilPaidOrder): signed events into the real POST
 * handler, against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs). Resend and Shippo are answered
 * here; nothing leaves the machine.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type Stripe from "stripe";
import { repayMetadata, type RepayMeta } from "@/lib/order-repay";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void };
  close(): Promise<void>;
};

let mock: Mock;
let POST: (req: Request) => Promise<Response>;
let stripeLib: Stripe;
const realFetch = globalThis.fetch;
const sent: { to: string | string[]; subject: string; html?: string; text?: string }[] = [];
const shippoCalls: Row[] = [];
const SECRET = "whsec_test_payment_links";

const ORDER = "00000000-0000-4000-8000-000000000101";
const LINK = "00000000-0000-4000-8000-0000000001a1";
const LINK2 = "00000000-0000-4000-8000-0000000001a2";

const order = (patch: Row = {}): Row => ({
  id: ORDER, order_number: "CD-4001", customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555",
  status: "cancelled", payment_status: "refunded", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: { street1: "1 Main St", city: "Newark", state: "NJ", zip: "07102" }, ship_to_address: {},
  subtotal_cents: 9380, shipping_cents: 0, total_cents: 10000, refunded_cents: 10000, slab_crack_count: 0, instagram_feature: false,
  gift_card_discount_cents: 0, discount_cents: 0, stripe_session_id: "cs_original", stripe_payment_intent_id: "pi_original",
  created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00",
  ...patch,
});
const link = (patch: Row = {}): Row => ({
  id: LINK, order_id: ORDER, stripe_session_id: "cs_link_1", amount_cents: 10000, kind: "refunded", restore_status: "in_progress",
  status: "created", checkout_url: "https://checkout.stripe.com/c/pay/cs_link_1", expires_at: "2026-11-29T15:00:00+00:00",
  created_by: "gavin", created_at: "2026-11-28T15:00:00+00:00", ...patch,
});
const META: RepayMeta = { orderId: ORDER, orderNumber: "CD-4001", linkId: LINK, amountCents: 10000, kind: "refunded", restoreStatus: "in_progress" };

function session(patch: Partial<Stripe.Checkout.Session> & { metadata?: Record<string, string> }): Stripe.Checkout.Session {
  return {
    id: "cs_link_1", object: "checkout.session", mode: "payment", status: "complete", payment_status: "paid",
    amount_total: 10000, amount_subtotal: 10000, currency: "usd", customer_email: "pat@example.com",
    customer_details: { email: "pat@example.com", name: "Pat Collector" }, payment_intent: "pi_link_1",
    created: Math.floor(Date.now() / 1000) - 60, metadata: repayMetadata(META),
    ...patch,
  } as unknown as Stripe.Checkout.Session;
}

let eventSeq = 0;
async function deliver(s: Stripe.Checkout.Session): Promise<{ status: number; body: Row }> {
  const payload = JSON.stringify({
    id: `evt_${++eventSeq}`, object: "event", type: "checkout.session.completed", api_version: "2025-10-29.clover",
    created: Math.floor(Date.now() / 1000), data: { object: s },
  });
  const header = stripeLib.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  const res = await POST(new Request("http://localhost/api/webhooks/stripe", { method: "POST", body: payload, headers: { "stripe-signature": header } }));
  return { status: res.status, body: (await res.json()) as Row };
}

const orderRow = () => mock.store.table("orders").find((o) => o.id === ORDER)!;
const linkRow = (id = LINK) => mock.store.table("order_payment_links").find((l) => l.id === id)!;
const events = (type?: string) => mock.store.table("order_events").filter((e) => e.order_id === ORDER && (!type || e.event_type === type));
const alerts = () => sent.filter((m) => /Checkout Failed — /.test(m.subject));
const claims = () => mock.store.table("stripe_webhook_claims");

function load(tables: Record<string, Row[]>) {
  mock.store.load({
    tables: {
      orders: [], order_events: [], order_payment_links: [], stripe_webhook_claims: [], backlog_events: [], gift_cards: [],
      signatures: [], refunds: [], show_dropoffs: [], cards: [],
      ...tables,
    },
  });
  sent.length = 0;
  shippoCalls.length = 0;
}

before(async () => {
  // Loaded at run time, not bundled (its "run as a script" check would fire inside a bundle)
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  process.env.ADMIN_NOTIFY_EMAIL = "staff@example.com";
  process.env.ADMIN_NOTIFICATION_EMAIL = "alerts@example.com";
  process.env.SHIPPO_API_TOKEN = "shippo_test_placeholder";
  delete process.env.NEXT_PUBLIC_APP_URL;
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: body.to, subject: body.subject, html: body.html, text: body.text });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("https://api.goshippo.com/transactions")) {
      shippoCalls.push(JSON.parse(String(init?.body ?? "{}")));
      return Response.json({ status: "SUCCESS", label_url: "https://shippo.example/label.pdf", tracking_number: "9400TEST", object_id: "tx_1", tracking_url_provider: "https://track.example/9400TEST" });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  ({ POST } = await import("@/app/api/webhooks/stripe/route"));
  ({ stripe: stripeLib } = await import("@/lib/stripe"));
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

beforeEach(() => load({}));

test("a normal restoration checkout still turns its order paid once, label and emails included (the shared steps)", async () => {
  load({ orders: [order({ status: "awaiting_payment", payment_status: "pending", inbound_method: "buy_label", stripe_payment_intent_id: null })] });
  const s = session({ id: "cs_original", payment_intent: "pi_original", metadata: { order_id: ORDER, order_number: "CD-4001", shipping_rate_object_id: "rate_1", slab_crack_count: "2" } });
  const r = await deliver(s);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { received: true });
  const o = orderRow();
  assert.deepEqual([o.status, o.payment_status, o.payment_method, o.stripe_payment_intent_id, o.slab_crack_count], ["awaiting_cards", "paid", "card", "pi_original", 2]);
  assert.equal(o.shipping_label_url, "https://shippo.example/label.pdf");
  assert.equal(o.total_cents, 10000, "the webhook never rewrites a new order's total");
  assert.equal(shippoCalls.length, 1);
  const paid = events("payment_received");
  assert.equal(paid.length, 1);
  assert.equal(paid[0].description, "Payment confirmed — prepaid shipping label generated");
  assert.deepEqual(paid[0].metadata, { stripe_session_id: "cs_original", stripe_payment_intent_id: "pi_original" });
  assert.deepEqual(sent.map((m) => m.subject), ["📦 New Restoration Order #CD-4001 — Pat Collector", "Restoration Order Confirmed — The Card Doc #CD-4001"]);
  assert.ok(claims()[0].completed_at, "the claim is finished");

  // Stripe sends it again: nothing more happens
  const again = await deliver(s);
  assert.deepEqual(again.body, { received: true, duplicate: true });
  assert.equal(events("payment_received").length, 1);
  assert.equal(sent.length, 2);
  assert.equal(shippoCalls.length, 1);
});

test("a refunded order never turns paid from an ordinary checkout session (the guard holds)", async () => {
  load({ orders: [order()] });
  const r = await deliver(session({ id: "cs_original", payment_intent: "pi_original", metadata: { order_id: ORDER, order_number: "CD-4001" } }));
  assert.deepEqual(r.body, { received: true, duplicate: true });
  assert.deepEqual([orderRow().status, orderRow().payment_status, orderRow().total_cents], ["cancelled", "refunded", 10000]);
  assert.equal(sent.length, 0);
});

test("a paid link brings a refunded order back: paid, its earlier status, the payment added like added cards", async () => {
  load({ orders: [order()], order_payment_links: [link()] });
  const r = await deliver(session({}));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { received: true });

  const o = orderRow();
  assert.deepEqual([o.status, o.payment_status, o.total_cents, o.refunded_cents], ["in_progress", "paid", 20000, 10000]);
  assert.equal(o.stripe_payment_intent_id, "pi_original", "the original payment stays the order's own");
  const paid = events("payment_link_paid");
  assert.equal(paid.length, 1);
  assert.equal(paid[0].description, "Payment received — $100.00 through a new payment link");
  assert.equal(paid[0].is_customer_visible, true);
  assert.deepEqual(paid[0].metadata, { stripe_session_id: "cs_link_1", stripe_payment_intent_id: "pi_link_1", amount_cents: 10000, payment_link_id: LINK });
  const notes = events("payment_link");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].is_customer_visible, false);
  assert.match(String(notes[0].description), /^Paid \$100\.00 by the payment link gavin sent Nov 28, 10:00 AM ET: the order is paid again and back to In Progress \(it was cancelled and refunded\)\. Its total is now \$200\.00, with \$100\.00 refunded\. Stripe payment pi_link_1, session cs_link_1\.$/);
  assert.equal(events("payment_received").length, 0, "not a new checkout's payment");
  const l = linkRow();
  assert.deepEqual([l.status, l.stripe_payment_intent_id], ["paid", "pi_link_1"]);
  assert.ok(l.paid_at);
  assert.deepEqual(sent.map((m) => m.subject), ["💳 Payment link paid — Order #CD-4001 — Pat Collector"]);
  assert.equal(alerts().length, 0);
  assert.deepEqual([claims()[0].kind, claims()[0].order_id], ["order_repay", ORDER]);
  assert.ok(claims()[0].completed_at);

  // Again: a duplicate, nothing added twice
  const again = await deliver(session({}));
  assert.deepEqual(again.body, { received: true, duplicate: true });
  assert.equal(orderRow().total_cents, 20000);
  assert.equal(events("payment_link_paid").length, 1);
  assert.equal(sent.length, 1);
});

test("without its claim row (a lost claim), the order's history still stops a second recording", async () => {
  load({ orders: [order()], order_payment_links: [link()] });
  await deliver(session({}));
  // The claim and the link's paid mark are gone; the history entry is the proof
  mock.store.load({ tables: { ...Object.fromEntries(["orders", "order_events", "backlog_events", "gift_cards", "signatures", "refunds", "show_dropoffs"].map((t) => [t, mock.store.table(t)])), order_payment_links: [link()], stripe_webhook_claims: [] } });
  const r = await deliver(session({}));
  assert.deepEqual(r.body, { received: true, duplicate: true });
  assert.equal(orderRow().total_cents, 20000);
  assert.equal(events("payment_link_paid").length, 1);
  assert.equal(linkRow().status, "paid", "the link is brought up to date");
});

test("a session that doesn't match its saved link changes nothing and alerts REPAY_INCOMPLETE", async () => {
  const cases: [string, () => Stripe.Checkout.Session, Row[]][] = [
    ["no saved link", () => session({}), []],
    ["another amount paid", () => session({ amount_total: 9000 }), [link()]],
    ["the link names another session", () => session({ id: "cs_forged" }), [link()]],
    ["the link is for another amount", () => session({}), [link({ amount_cents: 5000 })]],
    ["metadata tampered", () => session({ metadata: { ...repayMetadata(META), repay_restore_status: "cancelled" } }), [link()]],
  ];
  for (const [what, make, links] of cases) {
    load({ orders: [order()], order_payment_links: links });
    const r = await deliver(make());
    assert.equal(r.status, 200, what);
    assert.deepEqual(r.body, { received: true, ignored: "payment link not recorded" }, what);
    assert.deepEqual([orderRow().status, orderRow().payment_status, orderRow().total_cents], ["cancelled", "refunded", 10000], what);
    assert.equal(events().length, 0, what);
    assert.deepEqual(alerts().map((m) => m.subject), ["⚠️ Checkout Failed — REPAY_INCOMPLETE — Pat Collector"], what);
    assert.match(String(alerts()[0].html), /was not recorded/, what);
    // Sent again: reported once, still nothing done
    const again = await deliver(make());
    assert.deepEqual(again.body, { received: true, duplicate: true }, what);
    assert.equal(alerts().length, 1, what);
  }
});

test("paid after the order was already paid again (a second link): recorded so it can be refunded, and the admin told", async () => {
  load({ orders: [order({ status: "in_progress", payment_status: "paid", total_cents: 20000 })], order_payment_links: [link({ status: "void" })] });
  const r = await deliver(session({}));
  assert.deepEqual(r.body, { received: true });
  const o = orderRow();
  assert.deepEqual([o.status, o.payment_status, o.total_cents], ["in_progress", "paid", 30000]);
  assert.equal(events("payment_link_paid").length, 1);
  assert.equal(linkRow().status, "paid");
  const alert = alerts();
  assert.equal(alert.length, 1);
  assert.match(String(alert[0].html), /REPAY_INCOMPLETE/);
  assert.match(String(alert[0].html), /no longer cancelled and refunded \(in_progress, payment paid\)[\s\S]*this link had been replaced by a newer one[\s\S]*may have paid twice[\s\S]*with Issue Refund/);
});

test("an unpaid order's link is its own checkout's payment: Awaiting Cards, label, confirmation, its payment", async () => {
  load({
    orders: [order({ status: "awaiting_payment", payment_status: "pending", inbound_method: "buy_label", total_cents: 5000, refunded_cents: 0, stripe_payment_intent_id: null })],
    order_payment_links: [link({ kind: "unpaid", restore_status: "awaiting_cards", amount_cents: 5000 })],
  });
  const meta: RepayMeta = { ...META, amountCents: 5000, kind: "unpaid", restoreStatus: "awaiting_cards" };
  const r = await deliver(session({ amount_total: 5000, metadata: repayMetadata(meta, { shipping_rate_object_id: "rate_old", add_signature_confirmation: "true" }) }));
  assert.deepEqual(r.body, { received: true });
  const o = orderRow();
  assert.deepEqual([o.status, o.payment_status, o.total_cents, o.stripe_payment_intent_id, o.stripe_session_id, o.add_signature_confirmation],
    ["awaiting_cards", "paid", 5000, "pi_link_1", "cs_original", true]);
  assert.equal(o.shipping_label_url, "https://shippo.example/label.pdf");
  assert.equal(shippoCalls[0].rate, "rate_old");
  const paid = events("payment_received");
  assert.equal(paid.length, 1);
  assert.equal(paid[0].is_customer_visible, true);
  assert.deepEqual(paid[0].metadata, { stripe_session_id: "cs_link_1", stripe_payment_intent_id: "pi_link_1", payment_link_id: LINK });
  assert.equal(events("payment_link_paid").length, 0, "the order's own payment, not money added to it");
  assert.match(String(events("payment_link")[0].description), /^Paid \$50\.00 by the payment link gavin sent .*\. Stripe payment pi_link_1, session cs_link_1\.$/);
  assert.equal(linkRow().status, "paid");
  assert.deepEqual(sent.map((m) => m.subject), ["📦 New Restoration Order #CD-4001 — Pat Collector", "Restoration Order Confirmed — The Card Doc #CD-4001"]);
  assert.equal(alerts().length, 0);

  const again = await deliver(session({ amount_total: 5000, metadata: repayMetadata(meta) }));
  assert.deepEqual(again.body, { received: true, duplicate: true });
  assert.equal(events("payment_received").length, 1);
  assert.equal(shippoCalls.length, 1, "no second label");
});

test("an unpaid order's link for less than its total: the total becomes what was paid; a buy-label order with no rate is flagged", async () => {
  load({
    orders: [order({ status: "cancelled", payment_status: "pending", inbound_method: "buy_label", total_cents: 5000, refunded_cents: 0, stripe_session_id: null, stripe_payment_intent_id: null })],
    order_payment_links: [link({ kind: "unpaid", restore_status: "awaiting_cards", amount_cents: 4000 })],
  });
  const meta: RepayMeta = { ...META, amountCents: 4000, kind: "unpaid", restoreStatus: "awaiting_cards" };
  const r = await deliver(session({ amount_total: 4000, metadata: repayMetadata(meta) }));
  assert.deepEqual(r.body, { received: true });
  const o = orderRow();
  assert.deepEqual([o.status, o.payment_status, o.total_cents, o.stripe_session_id], ["awaiting_cards", "paid", 4000, "cs_link_1"]);
  assert.match(String(events("payment_link")[0].description), /The order's total was \$50\.00; it is now \$40\.00, the amount the link charged\./);
  assert.equal(shippoCalls.length, 0);
  const alert = alerts();
  assert.equal(alert.length, 1);
  assert.match(String(alert[0].html), /REPAY_INCOMPLETE[\s\S]*no prepaid label was bought[\s\S]*Regenerate label/);
});

test("an unpaid order moved on by hand keeps its status when its link is paid", async () => {
  load({
    orders: [order({ status: "received", payment_status: "pending", total_cents: 5000, refunded_cents: 0 })],
    order_payment_links: [link({ kind: "unpaid", restore_status: "awaiting_cards", amount_cents: 5000 })],
  });
  const meta: RepayMeta = { ...META, amountCents: 5000, kind: "unpaid", restoreStatus: "awaiting_cards" };
  await deliver(session({ amount_total: 5000, metadata: repayMetadata(meta) }));
  assert.deepEqual([orderRow().status, orderRow().payment_status], ["received", "paid"]);
  assert.match(String(events("payment_link")[0].description), /Its status \(Cards Received\) was kept\./);
});

test("an unpaid order's link paid after the order was paid another way: an extra payment, admin told", async () => {
  load({
    orders: [order({ status: "awaiting_cards", payment_status: "paid", total_cents: 5000, refunded_cents: 0 })],
    order_payment_links: [link({ id: LINK2, kind: "unpaid", restore_status: "awaiting_cards", amount_cents: 5000 })],
  });
  const meta: RepayMeta = { ...META, linkId: LINK2, amountCents: 5000, kind: "unpaid", restoreStatus: "awaiting_cards" };
  await deliver(session({ amount_total: 5000, metadata: repayMetadata(meta) }));
  assert.deepEqual([orderRow().status, orderRow().payment_status, orderRow().total_cents], ["awaiting_cards", "paid", 10000]);
  assert.equal(events("payment_link_paid").length, 1);
  assert.equal(linkRow(LINK2).status, "paid");
  assert.match(String(alerts()[0].html), /already paid \(awaiting_cards, payment paid\)[\s\S]*may have paid twice/);
});

test("a delayed payment method on a link is never fulfilled; the admin is told", async () => {
  load({ orders: [order()], order_payment_links: [link()] });
  const r = await deliver(session({ payment_status: "unpaid" }));
  assert.deepEqual(r.body, { received: true, ignored: "awaiting payment" });
  assert.deepEqual([orderRow().status, orderRow().payment_status], ["cancelled", "refunded"]);
  assert.match(String(alerts()[0].html), /PAYMENT_PENDING[\s\S]*order_repay/);
});

test("restoring an order whose every card is refunded (changed after the link was sent): restored, and the admin told", async () => {
  const card = (n: number) => ({ id: `00000000-0000-4000-8000-0000000001c${n}`, order_id: ORDER, card_name: `Card ${n}`, status: "refunded", refunded_cents: 5000 });
  load({ orders: [order()], order_payment_links: [link()], cards: [card(1), card(2)] });
  const r = await deliver(session({}));
  assert.deepEqual(r.body, { received: true });
  assert.deepEqual([orderRow().status, orderRow().payment_status, orderRow().total_cents], ["in_progress", "paid", 20000]);
  assert.deepEqual(mock.store.table("cards").map((c) => c.status), ["refunded", "refunded"], "refunded cards stay refunded");
  const alert = alerts();
  assert.equal(alert.length, 1);
  assert.match(String(alert[0].html), /REPAY_INCOMPLETE[\s\S]*every card on it is refunded \(refunded cards stay refunded\), so it has nothing to work on/);
});

test("restoring an order with some cards refunded on their own: no alert, those cards stay refunded", async () => {
  load({
    orders: [order()], order_payment_links: [link()],
    cards: [
      { id: "00000000-0000-4000-8000-0000000001c1", order_id: ORDER, card_name: "Card 1", status: "refunded", refunded_cents: 3000 },
      { id: "00000000-0000-4000-8000-0000000001c2", order_id: ORDER, card_name: "Card 2", status: "active", refunded_cents: 0 },
    ],
  });
  await deliver(session({}));
  assert.deepEqual([orderRow().status, orderRow().payment_status], ["in_progress", "paid"]);
  assert.deepEqual(mock.store.table("cards").map((c) => c.status), ["refunded", "active"]);
  assert.equal(alerts().length, 0);
});
