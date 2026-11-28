/**
 * Sending a payment link (lib/payment-links.ts): createPaymentLink and the
 * order page's panel data, against the in-memory Supabase stand-in, with a
 * fake Stripe (sessions create / retrieve / expire) and a fake Resend send
 * passed in. Nothing leaves the machine.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { parseRepayMetadata } from "@/lib/order-repay";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
let links: typeof import("@/lib/payment-links");

const ORDER = "00000000-0000-4000-8000-000000000201";
const NOW = Date.parse("2026-11-28T18:00:00Z");

const order = (patch: Row = {}): Row => ({
  id: ORDER, order_number: "CD-5001", customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555",
  status: "cancelled", payment_status: "refunded", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: {}, ship_to_address: {}, subtotal_cents: 9380, shipping_cents: 0, total_cents: 10000, refunded_cents: 10000,
  slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, stripe_session_id: "cs_original",
  created_at: "2026-11-20T15:00:00+00:00", ...patch,
});

type FakeSession = { id: string; url: string | null; status: string; payment_status: string; expires_at: number; metadata: Record<string, string> };

function fakeDeps(initial: FakeSession[] = [], sendError: { message: string } | null = null) {
  const sessions = new Map(initial.map((s) => [s.id, { ...s }]));
  const byKey = new Map<string, FakeSession>();
  const calls = { create: [] as { params: Stripe.Checkout.SessionCreateParams; options?: Stripe.RequestOptions }[], retrieve: [] as string[], expire: [] as string[] };
  const emails: { payload: { to: string; subject: string; text: string; html: string }; options: { idempotencyKey: string } }[] = [];
  const deps = {
    now: () => NOW,
    send: async (payload: { from: string; to: string; subject: string; html: string; text: string }, options: { idempotencyKey: string }) => {
      emails.push({ payload, options });
      return { error: sendError };
    },
    sessions: {
      async create(params: Stripe.Checkout.SessionCreateParams, options?: Stripe.RequestOptions) {
        calls.create.push({ params, options });
        const key = options?.idempotencyKey ?? "";
        if (key && byKey.has(key)) return byKey.get(key) as unknown as Stripe.Checkout.Session;
        const id = `cs_new_${calls.create.length}`;
        const s: FakeSession = { id, url: `https://checkout.stripe.com/c/pay/${id}`, status: "open", payment_status: "unpaid", expires_at: Math.floor(NOW / 1000) + 86400, metadata: params.metadata as Record<string, string> };
        sessions.set(id, s);
        if (key) byKey.set(key, s);
        return s as unknown as Stripe.Checkout.Session;
      },
      async retrieve(id: string) {
        calls.retrieve.push(id);
        const s = sessions.get(id);
        if (!s) throw new Error(`No such checkout.session: '${id}'`);
        return s as unknown as Stripe.Checkout.Session;
      },
      async expire(id: string) {
        calls.expire.push(id);
        const s = sessions.get(id);
        if (!s) throw new Error(`No such checkout.session: '${id}'`);
        if (s.status !== "open") throw new Error("Only Checkout Sessions with a status of open can be expired.");
        s.status = "expired";
        return s as unknown as Stripe.Checkout.Session;
      },
    },
  };
  return { deps, calls, emails, sessions };
}

function load(tables: Record<string, Row[]>) {
  mock.store.load({
    tables: {
      orders: [], order_events: [], order_payment_links: [], backlog_events: [], refunds: [], show_dropoffs: [], gift_cards: [],
      gift_card_redemptions: [], restoration_settings: [], store_config: [],
      ...tables,
    },
  });
}

const linkRows = () => mock.store.table("order_payment_links").filter((l) => l.order_id === ORDER);
const notes = () => mock.store.table("order_events").filter((e) => e.order_id === ORDER && e.event_type === "payment_link");

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  delete process.env.NEXT_PUBLIC_APP_URL;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  links = await import("@/lib/payment-links");
});

after(async () => {
  await mock?.close();
});

beforeEach(() => load({}));

const backlog = [
  { id: 1, order_id: ORDER, card_id: null, event: "order_status", status: "awaiting_cards", at: "2026-11-20T15:01:00+00:00" },
  { id: 2, order_id: ORDER, card_id: null, event: "order_status", status: "in_progress", at: "2026-11-24T15:00:00+00:00" },
  { id: 3, order_id: ORDER, card_id: null, event: "order_status", status: "cancelled", at: "2026-11-28T15:00:00+00:00" },
];

test("the panel offers a refunded order a link for what was refunded, back to its earlier status", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: [{ id: "r1", order_id: ORDER, amount_cents: 10000, status: "succeeded" }] });
  const panel = await links.loadPaymentLinkPanel(admin, order() as never, [], { showDropoff: false });
  assert.equal(panel.tableMissing, false);
  assert.deepEqual(panel.links, []);
  assert.ok(panel.offer);
  assert.deepEqual([panel.offer!.kind, panel.offer!.defaultCents, panel.offer!.maxCents, panel.offer!.restoreStatus, panel.offer!.situation],
    ["refunded", 10000, 10000, "in_progress", "Refunded in full and cancelled."]);
  assert.ok(panel.offer!.notes.some((n) => /added to the order's total/.test(n)));
  // A show drop-off, a paid order: no offer
  assert.equal((await links.loadPaymentLinkPanel(admin, order() as never, [], { showDropoff: true })).offer, null);
  assert.equal((await links.loadPaymentLinkPanel(admin, order({ status: "in_progress", payment_status: "paid" }) as never, [], { showDropoff: false })).offer, null);
});

test("the panel warns about an unpaid order's short gift card and a later order from the same customer", async () => {
  const unpaid = order({ status: "awaiting_payment", payment_status: "pending", total_cents: 4000, refunded_cents: 0, gift_card_code: "GIFT-AAAA-BBBB", gift_card_discount_cents: 1500 });
  load({
    orders: [unpaid, order({ id: "00000000-0000-4000-8000-000000000202", order_number: "CD-5002", status: "awaiting_cards", payment_status: "paid", created_at: "2026-11-21T15:00:00+00:00" })],
    gift_cards: [{ id: "00000000-0000-4000-8000-0000000000c1", code: "GIFT-AAAA-BBBB", remaining_cents: 1000 }],
  });
  const panel = await links.loadPaymentLinkPanel(admin, unpaid as never, [], { showDropoff: false });
  assert.deepEqual([panel.offer!.kind, panel.offer!.defaultCents, panel.offer!.restoreStatus], ["unpaid", 4000, "awaiting_cards"]);
  assert.match(panel.offer!.situation, /Never paid/);
  const all = panel.offer!.notes.join("\n");
  assert.match(all, /Gift card GIFT-AAAA-BBBB takes \$15\.00 off \(already off the amount\)\. Its balance is taken when the link is paid; it has \$10\.00 now\./);
  assert.match(all, /short by \$5\.00/);
  assert.match(all, /later order, CD-5002 \(Awaiting Cards, paid\)/);
});

test("sending a refunded order's link: one Stripe checkout, saved, emailed, noted", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: [{ id: "r1", order_id: ORDER, amount_cents: 10000, status: "succeeded" }] });
  const f = fakeDeps();
  const input = { orderId: ORDER, amountCents: 10000, requestId: "req-aaaaaaaa", by: "gavin" };

  // Too much, too little, an impossible status: refused before Stripe is asked
  assert.deepEqual(await links.createPaymentLink(admin, { ...input, amountCents: 10001 }, f.deps), { ok: false, status: 400, error: "The most this link can charge is $100.00." });
  assert.deepEqual(await links.createPaymentLink(admin, { ...input, amountCents: 50 }, f.deps), { ok: false, status: 400, error: "The amount must be more than $0.50." });
  assert.deepEqual(await links.createPaymentLink(admin, { ...input, restoreStatus: "cancelled" }, f.deps), { ok: false, status: 400, error: "Pick the status the order goes back to." });
  assert.equal(f.calls.create.length, 0);

  const r = await links.createPaymentLink(admin, input, f.deps);
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  const linkId = links.linkIdFor(ORDER, "req-aaaaaaaa");
  assert.deepEqual(r, { ok: true, linkId, url: "https://checkout.stripe.com/c/pay/cs_new_1", expiresAt: "2026-11-29T18:00:00.000Z", amountCents: 10000, emailedTo: "pat@example.com", emailError: null, replaced: 0 });

  const { params, options } = f.calls.create[0];
  assert.equal(options?.idempotencyKey, `order-payment-link:${linkId}`);
  assert.equal(params.mode, "payment");
  assert.equal(params.customer_email, "pat@example.com");
  assert.equal(params.expires_at, undefined, "Stripe's default: 24 hours, its longest");
  assert.deepEqual(params.line_items, [{ price_data: { currency: "usd", product_data: { name: "Order CD-5001" }, unit_amount: 10000 }, quantity: 1 }]);
  assert.deepEqual(params.payment_intent_data?.metadata, { order_id: ORDER, type: "order_repay", repay_link_id: linkId });
  assert.equal(params.success_url, "https://thecarddoc1.com/orders/CD-5001?email=pat%40example.com");
  assert.deepEqual(parseRepayMetadata(params.metadata as Record<string, string>), {
    orderId: ORDER, orderNumber: "CD-5001", linkId, amountCents: 10000, kind: "refunded", restoreStatus: "in_progress",
  });

  const [row] = linkRows();
  assert.deepEqual(
    [row.id, row.stripe_session_id, row.amount_cents, row.kind, row.restore_status, row.status, row.created_by, row.emailed_to, row.checkout_url, row.expires_at],
    [linkId, "cs_new_1", 10000, "refunded", "in_progress", "created", "gavin", "pat@example.com", "https://checkout.stripe.com/c/pay/cs_new_1", "2026-11-29T18:00:00.000Z"],
  );
  assert.ok(row.emailed_at);

  assert.equal(f.emails.length, 1);
  assert.equal(f.emails[0].payload.to, "pat@example.com");
  assert.equal(f.emails[0].payload.subject, "A new payment link for your order CD-5001");
  assert.match(f.emails[0].payload.text, /Here's a new payment link for your order CD-5001:\nhttps:\/\/checkout\.stripe\.com\/c\/pay\/cs_new_1\n\nIt works for 24 hours\./);
  assert.equal(f.emails[0].options.idempotencyKey, `order-payment-link/${linkId}`);

  assert.equal(notes().length, 1);
  assert.equal(notes()[0].is_customer_visible, false);
  assert.equal(notes()[0].description, "Payment link for $100.00 sent by gavin to pat@example.com; it works until Nov 29, 1:00 PM ET. Once paid, the order goes back to In Progress. Stripe session cs_new_1.");
  // The order itself is untouched until the link is paid
  const o = mock.store.table("orders").find((x) => x.id === ORDER)!;
  assert.deepEqual([o.status, o.payment_status, o.total_cents], ["cancelled", "refunded", 10000]);

  // The same click again (a retry): the same link, no second checkout or email
  const again = await links.createPaymentLink(admin, input, f.deps);
  assert.ok(again.ok);
  assert.equal(again.ok && again.linkId, linkId);
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.emails.length, 1);
  assert.equal(linkRows().length, 1);
});

test("a newer link closes the older one in Stripe first; an older one just paid stops it", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: [{ id: "r1", order_id: ORDER, amount_cents: 10000, status: "succeeded" }] });
  const f = fakeDeps();
  const first = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-first-01", by: "gavin" }, f.deps);
  assert.ok(first.ok);
  const second = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 9000, restoreStatus: "received", requestId: "req-second-1", by: "gavin" }, f.deps);
  assert.ok(second.ok, second.ok ? "" : second.error);
  if (!second.ok || !first.ok) return;
  assert.equal(second.replaced, 1);
  assert.deepEqual(f.calls.expire, ["cs_new_1"]);
  assert.equal(f.sessions.get("cs_new_1")!.status, "expired");
  const byId = new Map(linkRows().map((l) => [l.id, l]));
  assert.equal(byId.get(first.linkId)!.status, "void");
  assert.ok(byId.get(first.linkId)!.voided_at);
  assert.deepEqual([byId.get(second.linkId)!.status, byId.get(second.linkId)!.amount_cents, byId.get(second.linkId)!.restore_status], ["created", 9000, "received"]);
  assert.match(String(notes()[1].description), /It replaces the earlier link, closed in Stripe\. Once paid, the order goes back to Cards Received\./);

  // The open link gets paid as the admin sends another: nothing new is made
  f.sessions.get("cs_new_2")!.status = "complete";
  const third = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 9000, requestId: "req-third-01", by: "gavin" }, f.deps);
  assert.equal(third.ok, false);
  assert.match(third.ok ? "" : third.error, /was just paid\. Reload the page/);
  assert.equal(f.calls.create.length, 2);
  assert.equal(linkRows().length, 2);
});

test("an unpaid order's link: only once its own checkout has closed; it copies that checkout's keys", async () => {
  const unpaid = order({ status: "awaiting_payment", payment_status: "pending", inbound_method: "buy_label", total_cents: 5000, refunded_cents: 0, gift_card_discount_cents: 1500, gift_card_code: "GIFT-AAAA-BBBB" });
  const original = (status: string, payment_status = "unpaid"): FakeSession => ({
    id: "cs_original", url: null, status, payment_status, expires_at: Math.floor(NOW / 1000) + 600,
    metadata: { order_id: ORDER, order_number: "CD-5001", shipping_rate_object_id: "rate_1", gift_card_id: "gc_1", gift_card_discount_cents: "1500" },
  });
  const input = { orderId: ORDER, amountCents: 5000, requestId: "req-unpaid-1", by: "gavin" };

  load({ orders: [unpaid] });
  let f = fakeDeps([original("open")]);
  let r = await links.createPaymentLink(admin, input, f.deps);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /own checkout is still open until Nov 28, 1:10 PM ET: the customer can still pay it/);

  f = fakeDeps([original("complete", "paid")]);
  r = await links.createPaymentLink(admin, input, f.deps);
  assert.match(r.ok ? "" : r.error, /shows the order's own checkout as paid/);
  assert.equal(f.calls.create.length, 0);

  f = fakeDeps([original("expired")]);
  r = await links.createPaymentLink(admin, { ...input, amountCents: 5001 }, f.deps);
  assert.match(r.ok ? "" : r.error, /most this link can charge is \$50\.00/);
  r = await links.createPaymentLink(admin, { ...input, restoreStatus: "delivered" }, f.deps);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const params = f.calls.create[0].params;
  assert.equal(params.success_url, "https://thecarddoc1.com/checkout/success?session_id={CHECKOUT_SESSION_ID}");
  const md = params.metadata as Record<string, string>;
  assert.deepEqual([md.shipping_rate_object_id, md.gift_card_id, md.gift_card_discount_cents], ["rate_1", "gc_1", "1500"]);
  assert.deepEqual([parseRepayMetadata(md)!.kind, parseRepayMetadata(md)!.restoreStatus], ["unpaid", "awaiting_cards"], "an unpaid order always becomes Awaiting Cards");

  // That checkout already took the gift card's balance: the link doesn't take it again
  load({ orders: [unpaid], gift_card_redemptions: [{ reference: "cs_original", gift_card_id: "gc_1", requested_cents: 1500, applied_cents: 1500 }] });
  f = fakeDeps([original("expired")]);
  r = await links.createPaymentLink(admin, { ...input, requestId: "req-unpaid-2" }, f.deps);
  assert.ok(r.ok);
  const md2 = f.calls.create[0].params.metadata as Record<string, string>;
  assert.deepEqual([md2.shipping_rate_object_id, md2.gift_card_id, md2.gift_card_discount_cents], ["rate_1", undefined, undefined]);
});

test("orders that can't take a link, and an email that fails", async () => {
  const f = fakeDeps();
  load({ orders: [order({ status: "in_progress", payment_status: "paid" })] });
  let r = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-paid-001", by: "gavin" }, f.deps);
  assert.equal(r.ok ? 0 : r.status, 409);
  assert.match(r.ok ? "" : r.error, /can't take a payment link: it is In Progress with payment paid/);

  load({ orders: [order()], show_dropoffs: [{ id: "00000000-0000-4000-8000-0000000000d1", order_id: ORDER, dropoff_number: 7 }] });
  r = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-show-001", by: "gavin" }, f.deps);
  assert.match(r.ok ? "" : r.error, /taken at a card show/);

  r = await links.createPaymentLink(admin, { orderId: "00000000-0000-4000-8000-000000000999", amountCents: 10000, requestId: "req-none-001", by: "gavin" }, f.deps);
  assert.deepEqual(r, { ok: false, status: 404, error: "Order not found" });
  assert.equal(f.calls.create.length, 0);

  // Resend refuses the email: the link is made all the same, for the admin to copy
  load({ orders: [order()], refunds: [{ id: "r1", order_id: ORDER, amount_cents: 10000, status: "succeeded" }] });
  const failing = fakeDeps([], { message: "The to address is on the suppression list" });
  r = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-mail-001", by: "gavin" }, failing.deps);
  assert.ok(r.ok);
  assert.deepEqual(r.ok && [r.emailedTo, r.emailError], [null, "The to address is on the suppression list"]);
  assert.equal(linkRows()[0].email_error, "The to address is on the suppression list");
  assert.equal(linkRows()[0].emailed_at ?? null, null);
  assert.match(String(notes()[0].description), /The email wasn't sent \(The to address is on the suppression list\): copy the link from this page and send it yourself\./);

  // No address on the order: made, not emailed
  load({ orders: [order({ customer_email: "" })], refunds: [{ id: "r1", order_id: ORDER, amount_cents: 10000, status: "succeeded" }] });
  const quiet = fakeDeps();
  r = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-noad-001", by: "gavin" }, quiet.deps);
  assert.ok(r.ok);
  assert.equal(quiet.emails.length, 0);
  assert.equal(quiet.calls.create[0].params.customer_email, undefined);
  assert.equal(r.ok && r.emailError, "the order has no usable email address");
});
