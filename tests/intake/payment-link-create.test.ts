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
  // Stripe answers a repeated idempotency key with its first answer, as it was then
  const byKey = new Map<string, FakeSession>();
  const hooks = { createError: null as unknown, noUrlOnce: false };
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
        if (hooks.createError) throw hooks.createError;
        const key = options?.idempotencyKey ?? "";
        if (key && byKey.has(key)) return { ...byKey.get(key)! } as unknown as Stripe.Checkout.Session;
        const id = `cs_new_${calls.create.length}`;
        const url = hooks.noUrlOnce ? null : `https://checkout.stripe.com/c/pay/${id}`;
        hooks.noUrlOnce = false;
        const s: FakeSession = { id, url, status: "open", payment_status: "unpaid", expires_at: Math.floor(NOW / 1000) + 86400, metadata: params.metadata as Record<string, string> };
        sessions.set(id, s);
        if (key) byKey.set(key, { ...s });
        return { ...s } as unknown as Stripe.Checkout.Session;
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
  return { deps, calls, emails, sessions, hooks };
}

/** The admin client, but the next `times` saves (upserts) to order_payment_links fail. */
function failingSaves(client: SupabaseClient, times = 1): SupabaseClient {
  let left = times;
  return new Proxy(client, {
    get(target, prop) {
      if (prop !== "from") return Reflect.get(target, prop);
      return (name: string) => {
        const q = target.from(name);
        if (name === "order_payment_links") {
          const upsert = q.upsert.bind(q);
          (q as unknown as { upsert: unknown }).upsert = (...args: Parameters<typeof upsert>) => {
            if (left > 0) {
              left--;
              return Promise.resolve({ data: null, error: { message: "connection reset", code: "08006" } });
            }
            return upsert(...args);
          };
        }
        return q;
      };
    },
  }) as SupabaseClient;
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
  const linkId = links.linkIdFor(ORDER, "req-aaaaaaaa", 10000, "in_progress");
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

// ── Review fixes (Nov 28): retries, changed details, refunded cards, unsaved checkouts ──

const paidRefund = [{ id: "r1", order_id: ORDER, amount_cents: 10000, status: "succeeded" }];

test("a save that fails: the retry never sends the closed link, and the next request makes a fresh one", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: paidRefund });
  const f = fakeDeps();
  const flaky = failingSaves(admin, 1);
  const input = { orderId: ORDER, amountCents: 10000, requestId: "req-flaky-01", by: "gavin" };

  const first = await links.createPaymentLink(flaky, input, f.deps);
  assert.deepEqual([first.ok, first.ok ? 0 : first.status], [false, 500]);
  assert.equal(f.sessions.get("cs_new_1")!.status, "expired", "closed in Stripe");

  // The panel keeps the request id after a 5xx: Stripe replays its first answer
  // (an open session, with a link), but the session is closed now
  const retry = await links.createPaymentLink(flaky, input, f.deps);
  assert.deepEqual(retry, { ok: false, status: 409, error: "This link was closed in Stripe before it reached the customer (an earlier try stopped part-way). Nothing was sent: send a new link." });
  assert.equal(f.calls.create.length, 2, "the replay");
  assert.equal(f.emails.length, 0, "the closed link is never emailed");
  assert.equal(linkRows().filter((l) => l.status === "created").length, 0, "nor saved as open");

  // After a 409 the panel takes a new request id: a new, open link goes out
  const fresh = await links.createPaymentLink(flaky, { ...input, requestId: "req-flaky-02" }, f.deps);
  assert.ok(fresh.ok, fresh.ok ? "" : fresh.error);
  assert.equal(fresh.ok && fresh.url, "https://checkout.stripe.com/c/pay/cs_new_3");
  assert.equal(f.sessions.get("cs_new_3")!.status, "open");
  assert.deepEqual(f.emails.map((e) => e.payload.text.includes("cs_new_3")), [true]);
  assert.deepEqual(linkRows().filter((l) => l.status === "created").map((l) => l.stripe_session_id), ["cs_new_3"]);
});

test("a saved link whose answer was lost: the retry re-sends it only while it is still open", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: paidRefund });
  const f = fakeDeps();
  const input = { orderId: ORDER, amountCents: 10000, requestId: "req-lost-001", by: "gavin" };
  assert.ok((await links.createPaymentLink(admin, input, f.deps)).ok);
  // As if the run had stopped between saving and emailing
  const row = linkRows()[0];
  row.emailed_at = null;
  f.emails.length = 0;

  // Still open: the retry emails it (once)
  const again = await links.createPaymentLink(admin, input, f.deps);
  assert.ok(again.ok);
  assert.equal(f.emails.length, 1);
  assert.equal(f.calls.create.length, 1, "no new checkout");

  // Closed since (expired, or closed by hand in Stripe): the retry says so, marks it, and sends nothing
  linkRows()[0].emailed_at = null;
  f.sessions.get("cs_new_1")!.status = "expired";
  const closed = await links.createPaymentLink(admin, input, f.deps);
  assert.deepEqual([closed.ok, closed.ok ? 0 : closed.status], [false, 409]);
  assert.equal(f.emails.length, 1);
  assert.equal(linkRows()[0].status, "expired");

  // Paid in the meantime: no email, reload
  load({ orders: [order()], backlog_events: backlog, refunds: paidRefund });
  const g = fakeDeps();
  assert.ok((await links.createPaymentLink(admin, input, g.deps)).ok);
  linkRows()[0].emailed_at = null;
  g.sessions.get("cs_new_1")!.status = "complete";
  const paid = await links.createPaymentLink(admin, input, g.deps);
  assert.deepEqual(paid, { ok: false, status: 409, error: "This link was just paid. Reload the page to see it." });
  assert.equal(g.emails.length, 1);
});

test("Stripe making a checkout without a link: closed, nothing sent, and the next request works", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: paidRefund });
  const f = fakeDeps();
  f.hooks.noUrlOnce = true;
  const r = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-nourl-01", by: "gavin" }, f.deps);
  assert.deepEqual([r.ok, r.ok ? 0 : r.status], [false, 409]);
  assert.equal(f.sessions.get("cs_new_1")!.status, "expired");
  assert.equal(f.emails.length, 0);
  assert.equal(linkRows().length, 0);
  assert.ok((await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-nourl-02", by: "gavin" }, f.deps)).ok);
});

test("a retry with another amount or status after a failure makes a new link instead of a refused Stripe key", async () => {
  load({ orders: [order()], backlog_events: backlog, refunds: paidRefund });
  const f = fakeDeps();
  const flaky = failingSaves(admin, 1);
  const first = await links.createPaymentLink(flaky, { orderId: ORDER, amountCents: 10000, requestId: "req-change-1", by: "gavin" }, f.deps);
  assert.equal(first.ok ? 0 : first.status, 500);
  // Same request id (kept after the 5xx), the admin changed the amount and the status
  const changed = await links.createPaymentLink(flaky, { orderId: ORDER, amountCents: 9000, restoreStatus: "received", requestId: "req-change-1", by: "gavin" }, f.deps);
  assert.ok(changed.ok, changed.ok ? "" : changed.error);
  const keys = f.calls.create.map((c) => c.options?.idempotencyKey);
  assert.equal(new Set(keys).size, 2, "a key per amount and status");
  assert.deepEqual(linkRows().filter((l) => l.status === "created").map((l) => [l.amount_cents, l.restore_status]), [[9000, "received"]]);

  // Stripe refusing a key reused with other details is a 409 (the panel then takes a new request id), never a dead end
  load({ orders: [order()], backlog_events: backlog, refunds: paidRefund });
  const g = fakeDeps();
  g.hooks.createError = Object.assign(new Error("Keys for idempotent requests can only be used with the same parameters they were first used with."), { type: "StripeIdempotencyError" });
  const refused = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-change-2", by: "gavin" }, g.deps);
  assert.deepEqual(refused, { ok: false, status: 409, error: "Stripe saw this request before with other details. Nothing was sent: send the link again." });
});

test("cards refunded on their own stay refunded: left out of the amount, and an order refunded card by card can't take a link", async () => {
  const CARD_A = "00000000-0000-4000-8000-0000000002c1";
  const CARD_B = "00000000-0000-4000-8000-0000000002c2";
  const card = (id: string, status: string, refunded: number) => ({ id, order_id: ORDER, card_name: id.slice(-2), status, refunded_cents: refunded });
  // Card A refunded on its own ($30.00), then the rest of the order ($70.00) refunded by mistake
  load({
    orders: [order()], backlog_events: backlog,
    cards: [card(CARD_A, "refunded", 3000), card(CARD_B, "active", 0)],
    refunds: [
      { id: "r1", order_id: ORDER, card_id: CARD_A, amount_cents: 3000, status: "succeeded" },
      { id: "r2", order_id: ORDER, card_id: null, amount_cents: 7000, status: "succeeded" },
    ],
  });
  const panel = await links.loadPaymentLinkPanel(admin, order() as never, [], { showDropoff: false });
  assert.deepEqual([panel.offer!.defaultCents, panel.offer!.maxCents], [7000, 7000]);
  assert.equal(panel.offer!.notes[0], "1 card was refunded on its own and stays refunded: the amount leaves out its $30.00.");
  const f = fakeDeps();
  const tooMuch = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 10000, requestId: "req-cards-01", by: "gavin" }, f.deps);
  assert.deepEqual(tooMuch, { ok: false, status: 400, error: "The most this link can charge is $70.00." });
  assert.ok((await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 7000, requestId: "req-cards-02", by: "gavin" }, f.deps)).ok);
  const cards = mock.store.table("cards");
  assert.deepEqual(cards.map((c) => [c.status, c.refunded_cents]), [["refunded", 3000], ["active", 0]], "cards untouched");

  // Every card refunded on its own: no link
  load({
    orders: [order()], backlog_events: backlog,
    cards: [card(CARD_A, "refunded", 3000), card(CARD_B, "refunded", 7000)],
    refunds: [
      { id: "r1", order_id: ORDER, card_id: CARD_A, amount_cents: 3000, status: "succeeded" },
      { id: "r2", order_id: ORDER, card_id: CARD_B, amount_cents: 7000, status: "succeeded" },
    ],
  });
  const blocked = await links.loadPaymentLinkPanel(admin, order() as never, [], { showDropoff: false });
  assert.equal(blocked.offer, null);
  assert.equal(blocked.unavailable, links.ALL_CARDS_REFUNDED);
  const g = fakeDeps();
  const refused = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 5000, requestId: "req-cards-03", by: "gavin" }, g.deps);
  assert.deepEqual(refused, { ok: false, status: 409, error: links.ALL_CARDS_REFUNDED });
  assert.equal(g.calls.create.length, 0);
});

test("an unpaid order whose checkout id was never saved gets no link until that checkout must have closed", async () => {
  // Placed 30 minutes ago; its Stripe checkout (60 minutes) may still be open
  const young = order({ status: "awaiting_payment", payment_status: "pending", total_cents: 5000, refunded_cents: 0, stripe_session_id: null, created_at: new Date(NOW - 30 * 60_000).toISOString() });
  load({ orders: [young] });
  const f = fakeDeps();
  const r = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 5000, requestId: "req-young-01", by: "gavin" }, f.deps);
  assert.deepEqual(r, { ok: false, status: 409, error: "This order's checkout started Nov 28, 12:30 PM ET and may still be open in Stripe, so the customer could pay twice. Send a link after Nov 28, 1:35 PM ET." });
  assert.equal(f.calls.create.length + f.calls.retrieve.length, 0);

  // 66 minutes on: past the checkout's hour and the margin
  const old = { ...young, created_at: new Date(NOW - 66 * 60_000).toISOString() };
  load({ orders: [old] });
  const ok = await links.createPaymentLink(admin, { orderId: ORDER, amountCents: 5000, requestId: "req-young-02", by: "gavin" }, f.deps);
  assert.ok(ok.ok, ok.ok ? "" : ok.error);
  assert.equal(f.calls.create[0].params.success_url, "https://thecarddoc1.com/checkout/success?session_id={CHECKOUT_SESSION_ID}");

  // The panel says the same while it waits (it reads the clock, so a fresh order)
  const fresh = { ...young, created_at: new Date().toISOString() };
  const panel = await links.loadPaymentLinkPanel(admin, fresh as never, [], { showDropoff: false });
  assert.equal(panel.offer, null);
  assert.match(panel.unavailable ?? "", /may still be open in Stripe, so the customer could pay twice\. Send a link after/);
});
