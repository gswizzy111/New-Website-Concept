/**
 * The "Refund or cancel" panel's refunds end to end below the HTTP layer
 * (lib/refund-action.ts -> lib/refunds.ts -> lib/order-payments.ts and the
 * refund ledger), against the in-memory Supabase stand-in with a fake Stripe
 * (payments, refunds with idempotency keys) and Resend caught in fetch.
 * Nothing leaves the machine. The routes themselves (/api/admin/orders/[id]/refund,
 * /api/admin/refund-requests/[id]) only parse the body into these calls.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { reasonSentence, shareOut } from "@/lib/refund-options";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let admin: SupabaseClient;
let action: typeof import("@/lib/refund-action");
let refunds: typeof import("@/lib/refunds");

const ORDER = "00000000-0000-4000-8000-000000000501";
const CARD_A = "00000000-0000-4000-8000-00000000c501";
const CARD_B = "00000000-0000-4000-8000-00000000c502";
const realFetch = globalThis.fetch;

// ── A fake Stripe ────────────────────────────────────────────────────────────
type FakePi = { id: string; created: number; amount: number; refunded: number };
const pis = new Map<string, FakePi>();
const stripeRefunds: Stripe.Refund[] = [];
const byKey = new Map<string, Stripe.Refund>();
const creates: { params: Stripe.RefundCreateParams & { metadata?: Record<string, string> }; key?: string }[] = [];
const hooks = { failOn: null as string | null, failOnce: false, saveErrors: false };
// Stripe keeps a failed request's error under its idempotency key: the same key answers it again
const errorsByKey = new Map<string, string>();
const sessions = new Map<string, string>([["cs_original", "pi_original"]]);

/** Something `for await` and `await` both work on, like the SDK's list results. */
function listOf<T>(items: T[]) {
  const page = { data: items, has_more: false };
  return {
    then: (ok: (v: typeof page) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(page).then(ok, bad),
    async *[Symbol.asyncIterator]() { for (const i of items) yield i; },
  };
}

// ── Emails (Resend through fetch) and simulated PostgREST before the migration ──
const emails: { to: unknown; subject: string; html: string; text: string; key: string | null }[] = [];
let columnMissing = false;

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  delete process.env.NEXT_PUBLIC_APP_URL;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url)) {
      if (columnMissing && url.includes("/rest/v1/refunds")) {
        const body = typeof init?.body === "string" ? init.body : "";
        if (body.includes("shipping_cents")) {
          return new Response(JSON.stringify({ code: "PGRST204", message: "Could not find the 'shipping_cents' column of 'refunds' in the schema cache", details: null, hint: null }), { status: 400, headers: { "content-type": "application/json" } });
        }
        if (decodeURIComponent(url).includes("shipping_cents")) {
          return new Response(JSON.stringify({ code: "42703", message: "column refunds.shipping_cents does not exist", details: null, hint: null }), { status: 400, headers: { "content-type": "application/json" } });
        }
      }
      return realFetch(input, init);
    }
    if (/\/emails/.test(url)) {
      const sent = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
      const headers = new Headers(init?.headers);
      emails.push({ to: sent.to, subject: String(sent.subject ?? ""), html: String(sent.html ?? ""), text: String(sent.text ?? ""), key: headers.get("Idempotency-Key") });
      return new Response(JSON.stringify({ id: `email_${emails.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`No network in tests: ${url}`);
  };

  const { stripe } = await import("@/lib/stripe");
  const s = stripe as unknown as Record<string, Record<string, unknown>> & { checkout: { sessions: Record<string, unknown> } };
  s.paymentIntents.retrieve = async (id: string) => {
    const p = pis.get(id);
    if (!p) throw new Error(`No such payment_intent: '${id}'`);
    return { id, status: "succeeded", created: p.created, amount_received: p.amount, latest_charge: { id: `ch_${id}`, amount_captured: p.amount, amount_refunded: p.refunded } };
  };
  s.paymentIntents.search = async () => ({ data: [] });
  s.checkout.sessions.retrieve = async (id: string) => ({ id, payment_intent: sessions.get(id) ?? null });
  s.checkout.sessions.list = () => listOf([]);
  s.refunds.list = (params: { payment_intent: string }) => listOf(stripeRefunds.filter((r) => r.payment_intent === params.payment_intent));
  s.refunds.create = async (params: Stripe.RefundCreateParams, options?: Stripe.RequestOptions) => {
    const key = options?.idempotencyKey;
    creates.push({ params: params as Stripe.RefundCreateParams & { metadata?: Record<string, string> }, key });
    if (key && byKey.has(key)) return byKey.get(key)!;
    if (key && errorsByKey.has(key)) throw new Error(errorsByKey.get(key));
    const p = pis.get(String(params.payment_intent));
    if (hooks.failOn && hooks.failOn === params.payment_intent) {
      if (hooks.failOnce) hooks.failOn = null;
      if (key && hooks.saveErrors) errorsByKey.set(key, "Stripe is having trouble");
      throw new Error("Stripe is having trouble");
    }
    if (!p || p.amount - p.refunded < (params.amount ?? 0)) throw new Error("Refund is greater than the unrefunded amount");
    p.refunded += params.amount ?? 0;
    const r = {
      id: `re_${stripeRefunds.length + 1}`, object: "refund", amount: params.amount, currency: "usd", status: "succeeded",
      payment_intent: p.id, charge: `ch_${p.id}`, created: Math.floor(Date.parse("2026-11-29T15:00:00Z") / 1000) + stripeRefunds.length,
      metadata: params.metadata ?? {}, reason: params.reason ?? null,
    } as unknown as Stripe.Refund;
    stripeRefunds.push(r);
    if (key) byKey.set(key, r);
    return r;
  };

  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  action = await import("@/lib/refund-action");
  refunds = await import("@/lib/refunds");
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// The worked example: $200.00 of Gold cards + $13.25 tax + a $24.00 label to us and back + $5.00
// signature + $16.50 insurance + a $10.00 tip = $268.75, paid in one checkout
const order = (patch: Row = {}): Row => ({
  id: ORDER, order_number: "CD-8001", customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555",
  status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "buy_label",
  ship_from_address: { city: "Newark", state: "NJ" }, ship_to_address: {}, subtotal_cents: 20000, discount_cents: 0, shipping_cents: 2400,
  total_cents: 26875, refunded_cents: 0, slab_crack_count: 1, instagram_feature: false, gift_card_discount_cents: 0,
  add_signature_confirmation: true, insurance_declared_value_cents: 50000, insurance_type: "round_trip",
  stripe_session_id: "cs_original", stripe_payment_intent_id: "pi_original", created_at: "2026-11-20T15:00:00+00:00", terms_version_id: null,
  ...patch,
});
const SIGNED = {
  id: "00000000-0000-4000-8000-00000000a501", order_id: ORDER, type: "master_terms", signed_at: "2026-11-20T14:59:00+00:00",
  card_snapshot: { order_lines: [
    { name: "Prepaid shipping label, to us and back", cents: 2400 }, { name: "Signature confirmation", cents: 500 },
    { name: "Shipping insurance (to us and back), coverage $500.00", cents: 1650 }, { name: "Sales tax", cents: 1325 }, { name: "Tip", cents: 1000 },
  ] },
};
const cards = (): Row[] => [
  // $100.00, its $6.63 tax and a $7.00 slab: $113.63; cleaning started
  { id: CARD_A, order_id: ORDER, card_name: "Charizard", status: "in_progress", tier: "premium", service_price_cents: 10000, discount_cents: 0, tax_cents: 663, slab_removal_selected: true, pregrade_selected: false, slab_opening_started_at: null, cleaning_started_at: "2026-11-25T10:00:00+00:00", refunded_cents: 0, completed: false, current_round: 1, awaiting_arrival: false, receiving_photo_urls: [], photo_urls: [] },
  { id: CARD_B, order_id: ORDER, card_name: "Blastoise", status: "active", tier: "premium", service_price_cents: 10000, discount_cents: 0, tax_cents: 662, slab_removal_selected: false, pregrade_selected: false, cleaning_started_at: null, refunded_cents: 0, completed: false, current_round: 1, awaiting_arrival: false, receiving_photo_urls: [], photo_urls: [] },
];

function load(tables: Record<string, Row[]> = {}, payments: FakePi[] = [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: 0 }]) {
  pis.clear();
  for (const p of payments) pis.set(p.id, { ...p });
  stripeRefunds.length = 0;
  byKey.clear();
  creates.length = 0;
  emails.length = 0;
  hooks.failOn = null;
  hooks.failOnce = false;
  hooks.saveErrors = false;
  errorsByKey.clear();
  columnMissing = false;
  mock.store.load({
    tables: {
      orders: [order()], cards: cards(), order_events: [], order_services: [{ id: "s1", order_id: ORDER, service_id: "premium", price_cents: 10000, quantity: 2 }],
      signatures: [SIGNED], refunds: [], backlog_events: [], refund_requests: [], gift_cards: [], ...tables,
    },
  });
}
beforeEach(() => load());

const row = () => mock.store.table("orders").find((o) => o.id === ORDER)!;
const events = (type: string) => mock.store.table("order_events").filter((e) => e.order_id === ORDER && e.event_type === type);
const ledger = () => mock.store.table("refunds").filter((r) => r.order_id === ORDER);
const NO_IMPROVEMENT = reasonSentence("no_improvement")!;
const CANCEL_ASKED = reasonSentence("customer_cancel")!;

test("minus shipping & handling, order kept going: one Stripe refund with no shipping in it, one line and one email; a retry does nothing more", async () => {
  const input = { kind: "minus_shipping" as const, outcome: "keep" as const, expectedCents: 22325, reasonCode: "no_improvement" as const, sendEmail: true, note: "card came back the same" };
  const r = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000001" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.deepEqual([r.amountCents, r.cancelled, r.emailed, r.failed], [22325, false, true, []]);

  // Stripe: the order's payment, $223.25, its shipping part 0, the reason, the tap's key
  assert.equal(creates.length, 1);
  assert.equal(creates[0].params.amount, 22325);
  assert.match(creates[0].key ?? "", /^admin-refund:tap-00000001:pi_original:22325:[0-9a-f]{12}$/);
  assert.deepEqual(
    [creates[0].params.metadata?.shipping_cents, creates[0].params.metadata?.refund_kind, creates[0].params.metadata?.refund_reason, creates[0].params.metadata?.customer_reason, creates[0].params.metadata?.request_id, creates[0].params.metadata?.admin_reason],
    ["0", "minus_shipping", "no_improvement", NO_IMPROVEMENT, "tap-00000001", "Didn't make good improvements · card came back the same"],
  );
  // The ledger has it with its shipping part; the order keeps going, still paid
  assert.deepEqual(ledger().map((l) => [l.amount_cents, l.shipping_cents, l.kind, l.created_by]), [[22325, 0, "restoration", "gavin"]]);
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [22325, "in_progress", "paid"]);
  // Staff history: what was kept; the customer's: the amount and the reason
  assert.match(String(events("refund_issued")[0].description), /^Refund of \$223\.25 issued by gavin \(minus shipping & handling: \$45\.50 kept\) — Didn't make good improvements · card came back the same\. Stripe refund ID: re_1$/);
  assert.equal(events("refund_issued")[0].is_customer_visible, false);
  assert.deepEqual(events("refund_explained").map((e) => [e.description, e.is_customer_visible]), [[`Refunded $223.25 for your order: ${NO_IMPROVEMENT}`, true]]);
  assert.equal(events("status_updated").length, 0, "kept going: no status change");
  // One email
  assert.equal(emails.length, 1);
  assert.deepEqual([emails[0].to, emails[0].subject, emails[0].key], ["pat@example.com", "Refund for your order CD-8001", "refund-action/tap-00000001"]);
  for (const line of ["We&#39;ve refunded $223.25 for your order CD-8001.", "We weren&#39;t able to make a meaningful improvement to this card, so we&#39;ve refunded it.", "It can take 5–10 business days to show on your statement.", "The rest of your order is still in progress."]) {
    assert.ok(emails[0].html.includes(line), `email lacks "${line}"`);
  }
  assert.ok(emails[0].text.includes("We've refunded $223.25 for your order CD-8001."));

  // The same tap again (a dropped connection): finds its refund, refunds nothing, tells nobody again
  const again = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000001" });
  assert.ok(again.ok);
  assert.equal(again.ok && again.amountCents, 22325);
  assert.equal(stripeRefunds.length, 1);
  assert.deepEqual([events("refund_issued").length, events("refund_explained").length, emails.length], [1, 1, 1]);

  // Minus shipping again: only the shipping and handling is left
  const twice = await action.runRefundAction(admin, ORDER, { ...input, expectedCents: undefined }, "gavin", { requestId: "tap-00000002" });
  assert.deepEqual(twice, { ok: false, error: "Nothing to refund: what's left ($45.50) is no more than the shipping and handling kept ($45.50).", status: 400 });
  assert.equal(stripeRefunds.length, 1);

  // Then the rest, cancelling: $45.50, all of it shipping; cancelled, refunded, the status line
  const rest = await action.runRefundAction(admin, ORDER, { kind: "full", outcome: "cancel", expectedCents: 4550, reasonCode: "customer_cancel", sendEmail: true }, "gavin", { requestId: "tap-00000003" });
  assert.ok(rest.ok, rest.ok ? "" : rest.error);
  assert.equal(creates.at(-1)!.params.metadata?.shipping_cents, "4550");
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [26875, "cancelled", "refunded"]);
  assert.deepEqual(events("status_updated").map((e) => [e.description, e.is_customer_visible]), [["Status updated to: Cancelled", true]]);
  assert.equal(emails.length, 2, "the refund email only: the status email isn't sent too");
  assert.ok(emails[1].html.includes("Your order has been cancelled and your cards will be sent back to you."));
  assert.deepEqual(ledger().map((l) => l.shipping_cents), [0, 4550]);
});

test("a full refund split across the order's payments, net of an earlier refund, cancels by default", async () => {
  // Added cards paid $63.80 (incl. a $9.50 package back) through their own checkout; $50.00 already refunded
  load({
    orders: [order({ total_cents: 33255, refunded_cents: 5000, subtotal_cents: 20000 + 4500 })],
    order_events: [{ id: "e-add", order_id: ORDER, event_type: "cards_added", description: "Customer added 1 card — additional payment of $63.80 received", created_at: "2026-11-22T15:00:00+00:00", metadata: { stripe_session_id: "cs_add", stripe_payment_intent_id: "pi_add", amount_cents: 6380, return_shipping_cents: 950 } }],
    refunds: [{ id: "00000000-0000-4000-8000-00000000f501", stripe_refund_id: "re_old", order_id: ORDER, amount_cents: 5000, status: "succeeded", kind: "restoration", refunded_at: "2026-11-23T15:00:00+00:00" }],
  }, [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: 5000 }, { id: "pi_add", created: 1_795_100_000, amount: 6380, refunded: 0 }]);
  stripeRefunds.push({ id: "re_old", amount: 5000, payment_intent: "pi_original", status: "succeeded", metadata: {} } as unknown as Stripe.Refund);

  // Minus shipping & handling keeps $24.00 + $9.50 + $5.00 + $16.50 = $55.00: $332.55 - $50.00 - $55.00 = $227.55
  const r = await action.runRefundAction(admin, ORDER, { kind: "minus_shipping", outcome: "keep", expectedCents: 22755, reasonCode: "too_risky", sendEmail: false }, "gavin", { requestId: "tap-00000011" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  // The original payment first ($218.75 left on it), then the added cards' payment
  assert.deepEqual(creates.map((c) => [c.params.payment_intent, c.params.amount, c.params.metadata?.shipping_cents]), [["pi_original", 21875, "0"], ["pi_add", 880, "0"]]);
  assert.deepEqual([row().refunded_cents, row().status], [5000 + 22755, "in_progress"]);
  assert.equal(emails.length, 0, "no email asked for");
  assert.equal(events("refund_explained").length, 1, "the customer's history line still shows it");

  // A full refund of the rest: the $55.00 kept; cancelled by default. Its shipping part is the
  // shipping and handling less what the earlier $50.00 (made without one) is booked as having
  // given back in proportion ($50.00 x $55.00 / $332.55 = $8.27), so the books never refund it twice
  const full = await action.runRefundAction(admin, ORDER, { kind: "full", outcome: "cancel", expectedCents: 5500, reasonCode: "customer_cancel", sendEmail: true }, "gavin", { requestId: "tap-00000012" });
  assert.ok(full.ok, full.ok ? "" : full.error);
  assert.deepEqual(creates.slice(2).map((c) => [c.params.payment_intent, c.params.amount, c.params.metadata?.shipping_cents]), [["pi_add", 5500, String(5500 - Math.round((5000 * 5500) / 33255))]]);
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [33255, "cancelled", "refunded"]);
  assert.ok(emails[0].html.includes(CANCEL_ASKED.replace(/'/g, "&#39;")));
});

test("refused before Stripe: the amount changed, no reason, a reason left blank, nothing left", async () => {
  const base = { kind: "full" as const, outcome: "cancel" as const, reasonCode: "adjustment" as const, sendEmail: true };
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { ...base, expectedCents: 26000 }, "gavin", { requestId: "tap-00000021" }), {
    ok: false, status: 409, error: "The refund is now $268.75 (it was $260.00 when you checked it): the order changed. Nothing was refunded. Reload the page and check it again.",
  });
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { ...base, reasonCode: undefined }, "gavin", { requestId: "tap-00000022" }), { ok: false, status: 400, error: "Pick the reason the customer will be told." });
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { ...base, reasonCode: "other", reasonText: "  " }, "gavin", { requestId: "tap-00000023" }), { ok: false, status: 400, error: "Type the reason the customer will read." });
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { ...base, kind: "partial", amountCents: 26876 }, "gavin", { requestId: "tap-00000024" }), { ok: false, status: 400, error: "At most $268.75 can be refunded." });
  assert.equal(creates.length, 0);
  assert.deepEqual([ledger().length, emails.length, row().status], [0, 0, "in_progress"]);
  // "Other": the admin's own sentence, as written
  const other = await action.runRefundAction(admin, ORDER, { ...base, kind: "partial", amountCents: 1000, outcome: "keep", reasonCode: "other", reasonText: "Sorry for the wait, here's $10 back." }, "gavin", { requestId: "tap-00000025" });
  assert.ok(other.ok);
  assert.equal(events("refund_explained")[0].description, "Refunded $10.00 for your order: Sorry for the wait, here's $10 back.");
  assert.equal(creates[0].params.metadata?.shipping_cents, String(Math.round((1000 * 4550) / 26875)), "a custom amount's share of the shipping and handling");
});

test("partial for chosen cards: each card its own refund; a card is refunded only when all of it went back; one email naming them", async () => {
  // Charizard (work started: the shop's choice) in full, $113.63; Blastoise $25.00 of its $106.62
  const r = await action.runRefundAction(admin, ORDER, {
    kind: "partial", outcome: "keep", expectedCents: 11363 + 2500, reasonCode: "slab_not_cracked", sendEmail: true,
    cards: [{ cardId: CARD_A, amountCents: 11363 }, { cardId: CARD_B, amountCents: 2500 }],
  }, "gavin", { requestId: "tap-00000031" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual(creates.map((c) => [c.params.amount, c.params.metadata?.card_id, c.params.metadata?.shipping_cents, c.key?.replace(/:[0-9a-f]{12}$/, "")]), [
    [11363, CARD_A, "0", `admin-refund:tap-00000031-${CARD_A}:pi_original:11363`],
    [2500, CARD_B, "0", `admin-refund:tap-00000031-${CARD_B}:pi_original:2500`],
  ]);
  const c = mock.store.table("cards");
  assert.deepEqual(c.map((x) => [x.card_name, x.status, x.refunded_cents]), [["Charizard", "refunded", 11363], ["Blastoise", "active", 2500]]);
  assert.deepEqual(ledger().map((l) => [l.card_id, l.amount_cents, l.shipping_cents]), [[CARD_A, 11363, 0], [CARD_B, 2500, 0]]);
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [13863, "in_progress", "paid"]);
  assert.deepEqual(events("refund_explained").map((e) => e.description), [`Refunded $138.63 for Charizard and Blastoise: ${reasonSentence("slab_not_cracked")}`]);
  assert.equal(emails.length, 1);
  assert.ok(emails[0].html.includes("We&#39;ve refunded $138.63 for Charizard and Blastoise on order CD-8001."));
  assert.deepEqual(events("refund_issued").map((e) => String(e.description).replace(/ Stripe refund ID: .*/, "")), [
    "Refund of $113.63 for Charizard by gavin — Didn't crack the slab (not worth it).",
    "Refund of $25.00 for Blastoise by gavin — Didn't crack the slab (not worth it).",
  ]);

  // More than what's left of a card's figure ($81.62): accepted (the extra comes off the rest of the
  // order), and the card then counts as refunded
  const over = await action.runRefundAction(admin, ORDER, {
    kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: true, cards: [{ cardId: CARD_B, amountCents: 10000 }],
  }, "gavin", { requestId: "tap-00000032" });
  assert.ok(over.ok, over.ok ? "" : over.error);
  assert.deepEqual(mock.store.table("cards").map((x) => [x.card_name, x.status, x.refunded_cents]), [["Charizard", "refunded", 11363], ["Blastoise", "refunded", 12500]]);
  // Charizard is refunded in full: nothing more for it
  const done = await action.runRefundAction(admin, ORDER, {
    kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: true, cards: [{ cardId: CARD_A, amountCents: 100 }],
  }, "gavin", { requestId: "tap-00000033" });
  assert.deepEqual(done, { ok: false, status: 400, error: "Charizard: Charizard is already refunded." });
  assert.deepEqual([stripeRefunds.length, emails.length], [3, 2]);
  // A card from another order is refused
  const stranger = await action.runRefundAction(admin, ORDER, {
    kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: true, cards: [{ cardId: "00000000-0000-4000-8000-00000000c599", amountCents: 100 }],
  }, "gavin", { requestId: "tap-00000034" });
  assert.deepEqual(stranger, { ok: false, status: 400, error: "A card isn't on this order." });
});

test("Stripe fails part way: 502 with what went, nobody told; the same tap again finishes it, then tells the customer once", async () => {
  load({
    orders: [order({ total_cents: 33255, subtotal_cents: 24500 })],
    order_events: [{ id: "e-add", order_id: ORDER, event_type: "cards_added", description: "Customer added 1 card — additional payment of $63.80 received", created_at: "2026-11-22T15:00:00+00:00", metadata: { stripe_session_id: "cs_add", stripe_payment_intent_id: "pi_add", amount_cents: 6380, return_shipping_cents: 950 } }],
  }, [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: 0 }, { id: "pi_add", created: 1_795_100_000, amount: 6380, refunded: 0 }]);
  hooks.failOn = "pi_add";
  hooks.failOnce = true;
  // The same page both times: it showed $0.00 refunded
  const input = { kind: "full" as const, outcome: "cancel" as const, expectedCents: 33255, reasonCode: "customer_cancel" as const, sendEmail: true, seenRefundedCents: 0 };
  const first = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000041" });
  assert.equal(first.ok, false);
  if (first.ok) return;
  assert.equal(first.status, 502);
  assert.deepEqual(first.partial?.amountCents, 26875);
  // #6: finish it with the same tap, without reloading
  assert.equal(first.error, "Refunded $268.75 of $332.55. The rest failed: Stripe is having trouble. Press Confirm again without reloading the page: that finishes this same refund (what went back isn't refunded again) and the customer is told about all of it.");
  assert.deepEqual([row().refunded_cents, row().status], [26875, "in_progress"], "recorded, not cancelled while part is missing");
  assert.deepEqual([events("refund_explained").length, emails.length], [0, 0]);

  const second = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000041" });
  assert.ok(second.ok, second.ok ? "" : second.error);
  assert.deepEqual(stripeRefunds.map((r) => [r.payment_intent, r.amount]), [["pi_original", 26875], ["pi_add", 6380]]);
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [33255, "cancelled", "refunded"]);
  assert.deepEqual(events("refund_explained").map((e) => e.description), [`Refunded $332.55 for your order: ${CANCEL_ASKED}`]);
  assert.equal(emails.length, 1);
  // The shipping part went with the second refund (the first carried what it could)
  assert.deepEqual(stripeRefunds.map((r) => r.metadata?.shipping_cents), [String(2400 + 950 + 500 + 1650), "0"]);
});

test("cancel without a refund: the status change, its email only when asked, a staff note; never twice", async () => {
  load({ orders: [order({ status: "awaiting_payment", payment_status: "pending", stripe_payment_intent_id: null })] });
  const r = await action.runRefundAction(admin, ORDER, { kind: "none", outcome: "cancel", sendEmail: false, note: "never paid, asked us to drop it" }, "gavin", { requestId: "cancel-1" });
  assert.deepEqual(r, { ok: true, amountCents: 0, refundIds: [], cancelled: true, emailed: false, emailFailed: false, failed: [] });
  assert.deepEqual([row().status, row().payment_status], ["cancelled", "pending"]);
  assert.deepEqual(events("status_updated").map((e) => e.description), ["Status updated to: Cancelled"]);
  assert.deepEqual(events("order_cancelled").map((e) => [e.description, e.is_customer_visible]), [["Cancelled without a refund by gavin: never paid, asked us to drop it.", false]]);
  assert.equal(emails.length, 0);
  assert.equal(creates.length, 0);
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { kind: "none", outcome: "cancel", sendEmail: true }, "gavin", { requestId: "cancel-2" }), { ok: false, error: "This order is already cancelled.", status: 409 });
  // "None" must cancel
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { kind: "none", outcome: "keep", sendEmail: true }, "gavin", { requestId: "cancel-3" }), { ok: false, error: "Pick a refund, or cancel the order.", status: 400 });

  // With the email: the status email
  load();
  const paid = await action.runRefundAction(admin, ORDER, { kind: "none", outcome: "cancel", sendEmail: true }, "gavin", { requestId: "cancel-4" });
  assert.ok(paid.ok);
  assert.deepEqual([row().status, row().payment_status], ["cancelled", "paid"], "money still paid: stays paid");
  assert.equal(emails.length, 1);
  assert.match(emails[0].html, /Your order has been cancelled\. Please reach out if you have any questions\./);
});

test("a full refund that keeps the order going leaves it paid and in progress", async () => {
  const r = await action.runRefundAction(admin, ORDER, { kind: "full", outcome: "keep", expectedCents: 26875, reasonCode: "adjustment", sendEmail: false }, "gavin", { requestId: "tap-00000051" });
  assert.ok(r.ok);
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [26875, "in_progress", "paid"]);
  // Cancelling it later, without a refund: now marked refunded (a payment link can bring it back)
  const c = await action.runRefundAction(admin, ORDER, { kind: "none", outcome: "cancel", sendEmail: false }, "gavin", { requestId: "cancel-5" });
  assert.ok(c.ok);
  assert.deepEqual([row().status, row().payment_status], ["cancelled", "refunded"]);
});

test("before the migration (no refunds.shipping_cents): the refund is recorded without its part and the panel still reads", async () => {
  columnMissing = true;
  const r = await action.runRefundAction(admin, ORDER, { kind: "minus_shipping", outcome: "keep", expectedCents: 22325, reasonCode: "no_improvement", sendEmail: false }, "gavin", { requestId: "tap-00000061" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual(ledger().map((l) => [l.amount_cents, "shipping_cents" in l]), [[22325, false]]);
  const { loadRefundFacts } = await import("@/lib/refund-facts");
  const facts = await loadRefundFacts(admin, row() as never);
  assert.deepEqual([facts.refundedCents, facts.charges.shippingCents], [22325, 2400]);
});

test("the older Refund button's request (no choice) works as before: a full refund cancels and marks the order refunded", async () => {
  const r = await refunds.refundOrder(admin, ORDER, { requestId: "legacy-0001" }, "gavin");
  assert.ok(r.ok);
  assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [26875, "cancelled", "refunded"]);
  assert.equal(creates[0].params.metadata?.shipping_cents, undefined, "no shipping part stamped: reports split it as before");
  // The card button (before work) refunds its fee, recorded as no shipping
  load();
  const card = await refunds.refundCard(admin, CARD_B, { requestId: "card-0001" }, "gavin");
  assert.ok(card.ok, card.ok ? "" : card.error);
  assert.deepEqual([creates[0].params.amount, creates[0].params.metadata?.shipping_cents], [10662, "0"]);
  assert.equal(mock.store.table("cards").find((x) => x.id === CARD_B)!.status, "refunded");
  // ...and for a card whose cleaning started, only its unopened slab's fee (Terms Section 11)
  const started = await refunds.refundCard(admin, CARD_A, { requestId: "card-0002" }, "gavin");
  assert.ok(started.ok, started.ok ? "" : started.error);
  assert.equal(creates[1].params.amount, 700);
  mock.store.table("cards").find((x) => x.id === CARD_A)!.slab_removal_selected = false;
  const none = await refunds.refundCard(admin, CARD_A, { requestId: "card-0003" }, "gavin");
  assert.deepEqual(none.ok ? null : [none.status, none.error], [409, "Non-refundable per Section 11.3."]);
});

// ── The review's findings ────────────────────────────────────────────────────

const ADD_ON_EVENT = { id: "e-add", order_id: ORDER, event_type: "cards_added", description: "Customer added 1 card — additional payment of $63.80 received", created_at: "2026-11-22T15:00:00+00:00", metadata: { stripe_session_id: "cs_add", stripe_payment_intent_id: "pi_add", amount_cents: 6380, return_shipping_cents: 950 } };
const twoPayments = (originalRefunded = 0) => [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: originalRefunded }, { id: "pi_add", created: 1_795_100_000, amount: 6380, refunded: 0 }];
/** What the panel shows as refunded when it loads (lib/refund-facts.ts: the order's figure or the ledger's). */
const seenNow = () => Math.max(Number(row().refunded_cents ?? 0), ledger().reduce((s, l) => s + Number(l.amount_cents), 0));
const REQUEST_KEYS = { requestId: "refund-request-r1", cardKey: (c: string) => `refund-request-r1-${c}` };

test("#1 a refund request approved again after a reload finishes the refund it started; the customer hears the whole amount once", async () => {
  for (const second of ["full", "partial"] as const) {
    load({ orders: [order({ total_cents: 33255, subtotal_cents: 24500 })], order_events: [ADD_ON_EVENT] }, twoPayments());
    hooks.failOn = "pi_add";
    hooks.failOnce = true;
    const first = await action.runRefundAction(admin, ORDER, { kind: "full", outcome: "cancel", expectedCents: 33255, reasonCode: "customer_cancel", sendEmail: true, seenRefundedCents: 0 }, "gavin", REQUEST_KEYS);
    assert.equal(first.ok ? 0 : first.partial?.amountCents, 26875);
    // The tab reloads: it shows $268.75 refunded, $63.80 left; the admin picks the full refund (or $63.80)
    assert.equal(seenNow(), 26875);
    const r = await action.runRefundAction(admin, ORDER, {
      kind: second, outcome: "cancel", expectedCents: 6380, reasonCode: "customer_cancel", sendEmail: true, seenRefundedCents: 26875,
      ...(second === "partial" ? { amountCents: 6380 } : {}),
    }, "gavin", REQUEST_KEYS);
    assert.ok(r.ok, r.ok ? "" : `${second}: ${r.error}`);
    assert.deepEqual(stripeRefunds.map((x) => [x.payment_intent, x.amount]), [["pi_original", 26875], ["pi_add", 6380]], second);
    assert.deepEqual([row().refunded_cents, row().status, row().payment_status], [33255, "cancelled", "refunded"], second);
    assert.deepEqual(events("refund_explained").map((e) => e.description), [`Refunded $332.55 for your order: ${CANCEL_ASKED}`], second);
    assert.equal(emails.length, 1, second);
    assert.ok(emails[0].html.includes("We&#39;ve refunded $332.55 for your order CD-8001."), second);
  }
});

test("#1 a page that missed someone else's refund is refused before anything is refunded", async () => {
  load({ refunds: [{ id: "00000000-0000-4000-8000-00000000f511", stripe_refund_id: "re_other", order_id: ORDER, amount_cents: 5000, status: "succeeded", kind: "restoration", refunded_at: "2026-11-28T15:00:00+00:00" }], orders: [order({ refunded_cents: 5000 })] },
    [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: 5000 }]);
  stripeRefunds.push({ id: "re_other", amount: 5000, payment_intent: "pi_original", status: "succeeded", metadata: {} } as unknown as Stripe.Refund);
  const stale = { reasonCode: "adjustment" as const, sendEmail: true, seenRefundedCents: 0 };
  const msg = "This order's refunds changed since the page loaded: $50.00 has gone back, the page showed $0.00. Nothing was refunded. Reload the page and check before refunding.";
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { ...stale, kind: "full", outcome: "cancel", expectedCents: 26875 }, "gavin", { requestId: "tap-00000071" }), { ok: false, status: 409, error: msg });
  assert.deepEqual(await action.runRefundAction(admin, ORDER, { ...stale, kind: "partial", outcome: "keep", cards: [{ cardId: CARD_B, amountCents: 1000 }] }, "gavin", { requestId: "tap-00000072" }), { ok: false, status: 409, error: msg });
  assert.equal(creates.length, 0);
});

test("#1 a card refund started, stopped and finished: after a reload the amount comes on top; the same page sends the whole", async () => {
  for (const reload of [true, false]) {
    // $260.00 of the checkout went back earlier; Blastoise's $50.00 needs the last $8.75 of it and $41.25 of the added cards' payment
    load({
      orders: [order({ total_cents: 33255, subtotal_cents: 24500, refunded_cents: 26000 })], order_events: [ADD_ON_EVENT],
      refunds: [{ id: "00000000-0000-4000-8000-00000000f521", stripe_refund_id: "re_old", order_id: ORDER, amount_cents: 26000, status: "succeeded", kind: "restoration", refunded_at: "2026-11-23T15:00:00+00:00" }],
    }, twoPayments(26000));
    stripeRefunds.push({ id: "re_old", amount: 26000, payment_intent: "pi_original", status: "succeeded", metadata: {} } as unknown as Stripe.Refund);
    hooks.failOn = "pi_add";
    hooks.failOnce = true;
    const keys = { requestId: "tap-00000081" };
    const first = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "too_risky", sendEmail: true, seenRefundedCents: 26000, cards: [{ cardId: CARD_B, amountCents: 5000 }] }, "gavin", keys);
    assert.equal(first.ok ? 0 : first.status, 502);
    assert.equal(first.ok ? 0 : first.partial?.amountCents, 875);
    // Reloaded: the page shows $8.75 more refunded and $41.25 of Blastoise's $50.00 to go; or the same page sends $50.00 again
    const again = reload
      ? { seenRefundedCents: seenNow(), cards: [{ cardId: CARD_B, amountCents: 4125 }] }
      : { seenRefundedCents: 26000, cards: [{ cardId: CARD_B, amountCents: 5000 }] };
    assert.equal(seenNow(), 26875);
    const r = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "too_risky", sendEmail: true, ...again }, "gavin", keys);
    assert.ok(r.ok, r.ok ? "" : r.error);
    assert.deepEqual(stripeRefunds.slice(1).map((x) => [x.payment_intent, x.amount]), [["pi_original", 875], ["pi_add", 4125]], `reload ${reload}`);
    assert.equal(mock.store.table("cards").find((c) => c.id === CARD_B)!.refunded_cents, 5000);
    assert.deepEqual(events("refund_explained").map((e) => e.description), [`Refunded $50.00 for Blastoise: ${reasonSentence("too_risky")}`]);
    assert.equal(emails.length, 1);
  }
});

test("#7 a card refund on a stale page, or one the order can't cover any more, is refused, never quietly cut", async () => {
  // Someone refunded minus shipping & handling: $45.50 is left, all of it the shipping the shop keeps
  const m = await action.runRefundAction(admin, ORDER, { kind: "minus_shipping", outcome: "keep", reasonCode: "no_improvement", sendEmail: false, seenRefundedCents: 0, expectedCents: 22325 }, "gavin", { requestId: "tap-00000091" });
  assert.ok(m.ok);
  // A page from before it: refused
  const stale = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: true, seenRefundedCents: 0, cards: [{ cardId: CARD_A, amountCents: 5000 }] }, "gavin", { requestId: "tap-00000092" });
  assert.deepEqual([stale.ok, stale.ok ? 0 : stale.status], [false, 409]);
  // Without the page's view: more than the order has left is refused, not cut to $45.50
  const capped = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: true, cards: [{ cardId: CARD_A, amountCents: 5000 }] }, "gavin", { requestId: "tap-00000093" });
  assert.deepEqual(capped, { ok: false, status: 400, error: "Charizard: Only $45.50 is left to refund on this order, less than the $50.00 asked for Charizard: it changed since the page loaded. Nothing more was refunded. Reload the page and check before refunding." });
  assert.deepEqual([stripeRefunds.length, row().refunded_cents], [1, 22325]);
});

test("#3 a cancelled order refunded in full is marked refunded, whichever refund finishes it", async () => {
  // Cancelled after a refund minus shipping & handling; the panel keeps a cancelled order cancelled ("keep")
  load({
    orders: [order({ status: "cancelled", refunded_cents: 22325 })],
    refunds: [{ id: "00000000-0000-4000-8000-00000000f531", stripe_refund_id: "re_minus", order_id: ORDER, amount_cents: 22325, shipping_cents: 0, status: "succeeded", kind: "restoration", refunded_at: "2026-11-23T15:00:00+00:00" }],
  }, [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: 22325 }]);
  stripeRefunds.push({ id: "re_minus", amount: 22325, payment_intent: "pi_original", status: "succeeded", metadata: { shipping_cents: "0" } } as unknown as Stripe.Refund);
  const r = await action.runRefundAction(admin, ORDER, { kind: "full", outcome: "keep", expectedCents: 4550, reasonCode: "adjustment", sendEmail: true, seenRefundedCents: 22325 }, "gavin", { requestId: "tap-00000101" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual([row().status, row().payment_status, row().refunded_cents], ["cancelled", "refunded", 26875]);
  assert.equal(r.ok && r.cancelled, false, "it was cancelled before: this refund didn't cancel it");
  assert.ok(!emails[0].html.includes("still in progress") && !emails[0].html.includes("has been cancelled"), "a cancelled order that stays cancelled: no line about it");

  // The same by a card's refund
  load({
    orders: [order({ status: "cancelled", refunded_cents: 26875 - 11363 })],
    refunds: [{ id: "00000000-0000-4000-8000-00000000f532", stripe_refund_id: "re_most", order_id: ORDER, amount_cents: 26875 - 11363, status: "succeeded", kind: "restoration", refunded_at: "2026-11-23T15:00:00+00:00" }],
  }, [{ id: "pi_original", created: 1_795_000_000, amount: 26875, refunded: 26875 - 11363 }]);
  stripeRefunds.push({ id: "re_most", amount: 26875 - 11363, payment_intent: "pi_original", status: "succeeded", metadata: {} } as unknown as Stripe.Refund);
  const c = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "no_improvement", sendEmail: false, seenRefundedCents: 26875 - 11363, cards: [{ cardId: CARD_A, amountCents: 11363 }] }, "gavin", { requestId: "tap-00000102" });
  assert.ok(c.ok, c.ok ? "" : c.error);
  assert.deepEqual([row().status, row().payment_status], ["cancelled", "refunded"]);
});

test("#4 a cancel that didn't happen isn't announced: the email and history say the order goes on", async () => {
  // Cancel asked, but Blastoise is refused (more than the order has left): no cancel
  const r = await action.runRefundAction(admin, ORDER, {
    kind: "partial", outcome: "cancel", reasonCode: "customer_cancel", sendEmail: true, seenRefundedCents: 0,
    cards: [{ cardId: CARD_A, amountCents: 11363 }, { cardId: CARD_B, amountCents: 20000 }],
  }, "gavin", { requestId: "tap-00000111" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual([r.ok && r.cancelled, r.ok && r.failed], [false, ["Blastoise: Only $155.12 is left to refund on this order, less than the $200.00 asked for Blastoise: it changed since the page loaded. Nothing more was refunded. Reload the page and check before refunding."]]);
  assert.equal(row().status, "in_progress");
  const line = events("refund_explained")[0];
  assert.deepEqual([(line.metadata as Row).outcome, (line.metadata as Row).outcome_asked], ["keep", "cancel"]);
  assert.ok(emails[0].html.includes("The rest of your order is still in progress."));
  assert.ok(!emails[0].html.includes("has been cancelled"));
});

test("#5 the same tap again after a full refund and cancel whose answer was lost: no 'not paid', nothing refunded twice, told once", async () => {
  const input = { kind: "full" as const, outcome: "cancel" as const, expectedCents: 26875, reasonCode: "customer_cancel" as const, sendEmail: true, seenRefundedCents: 0 };
  const first = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000121" });
  assert.ok(first.ok);
  assert.deepEqual([row().status, row().payment_status], ["cancelled", "refunded"]);
  // The answer never reached the page, and (say) the customer was never told: the same tap finishes it
  mock.store.load({ tables: { ...Object.fromEntries(["orders", "cards", "order_services", "signatures", "refunds", "backlog_events", "refund_requests", "gift_cards"].map((t) => [t, mock.store.table(t)])), order_events: mock.store.table("order_events").filter((e) => e.event_type !== "refund_explained") } });
  emails.length = 0;
  const again = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000121" });
  assert.ok(again.ok, again.ok ? "" : again.error);
  assert.deepEqual([stripeRefunds.length, again.ok && again.amountCents], [1, 26875]);
  assert.deepEqual(events("refund_explained").map((e) => e.description), [`Refunded $268.75 for your order: ${CANCEL_ASKED}`]);
  assert.equal(emails.length, 1);
  // A third time: nothing more
  const third = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000121" });
  assert.ok(third.ok);
  assert.deepEqual([stripeRefunds.length, events("refund_explained").length, emails.length], [1, 1, 1]);
});

test("#10 an error Stripe keeps under a refund's key: nothing refunded says so (no partial); a changed reason isn't stuck behind it", async () => {
  hooks.failOn = "pi_original";
  hooks.failOnce = true;
  hooks.saveErrors = true;
  const input = { kind: "full" as const, outcome: "keep" as const, expectedCents: 26875, reasonCode: "adjustment" as const, sendEmail: false, seenRefundedCents: 0 };
  const first = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000131" });
  assert.deepEqual(first, { ok: false, status: 502, error: "Stripe is having trouble" }, "no partial: the panel starts a fresh tap");
  // The same parameters under the same key: Stripe answers the same error
  const same = await action.runRefundAction(admin, ORDER, input, "gavin", { requestId: "tap-00000131" });
  assert.equal(same.ok, false);
  // The reason picked again: other parameters, its own key, and it goes through
  const changed = await action.runRefundAction(admin, ORDER, { ...input, reasonCode: "no_improvement" }, "gavin", { requestId: "tap-00000131" });
  assert.ok(changed.ok, changed.ok ? "" : changed.error);
  assert.equal(stripeRefunds.length, 1);
});

// ── A card's amount: what the customer paid for it, editable up to what's left on the order ──

const LIVE_TIERS = [
  { tier: "regular", price_cents: 7499 }, { tier: "expedited", price_cents: 9999 }, { tier: "premium", price_cents: 11999 }, { tier: "ultra_premium", price_cents: 14999 },
];

test("a card's amount above its figure is accepted up to what's left on the order, refused above it", async () => {
  // Blastoise paid $106.62; the order has $268.75 left
  const r = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: false, seenRefundedCents: 0, expectedCents: 15000, cards: [{ cardId: CARD_B, amountCents: 15000 }] }, "gavin", { requestId: "tap-00000201" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual([creates[0].params.amount, creates[0].params.metadata?.shipping_cents], [15000, "0"], "the extra is still none of the shipping");
  const b = mock.store.table("cards").find((c) => c.id === CARD_B)!;
  assert.deepEqual([b.refunded_cents, b.status], [15000, "refunded"], "past its figure: refunded");
  // Its next figure: nothing left on it (never below $0)
  const { loadCardAmounts } = await import("@/lib/refund-facts");
  const amounts = await loadCardAmounts(admin, row() as never);
  assert.deepEqual(amounts.find((a) => a.id === CARD_B)!.leftCents, 0);
  // $118.75 left on the order: $200.00 for Charizard is refused, nothing refunded
  const over = await action.runRefundAction(admin, ORDER, { kind: "partial", outcome: "keep", reasonCode: "adjustment", sendEmail: false, seenRefundedCents: 15000, cards: [{ cardId: CARD_A, amountCents: 20000 }] }, "gavin", { requestId: "tap-00000202" });
  assert.deepEqual(over, { ok: false, status: 400, error: "Charizard: Only $118.75 is left to refund on this order, less than the $200.00 asked for Charizard: it changed since the page loaded. Nothing more was refunded. Reload the page and check before refunding." });
  assert.equal(stripeRefunds.length, 1);
});

test("CD-2054's shape: a Bronze card on an order before Terms v1.0 (one line for the subtotal, slab cracking on the order) autofills its share, offers + Slab cracking, and takes $127.00", async () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000c6${String(n).padStart(2, "0")}`;
  const base = cards()[1];
  const at = "2026-10-01T15:00:00+00:00";
  load({
    orders: [order({
      order_number: "CD-8054", restoration_tier: null, terms_version_id: null, subtotal_cents: 44498, shipping_cents: 2696, total_cents: 80542,
      add_signature_confirmation: true, insurance_declared_value_cents: 800000, insurance_type: "round_trip", slab_crack_count: 5, created_at: at,
    })],
    cards: [
      ["Lugia", "premium", 300000], ["Luffy", "expedited", 150000], ["Straw Hat", "regular", 50000], ["Nami", "regular", 100000], ["Zoro", "regular", 50000],
    ].map(([name, tier, value], i) => ({ ...base, id: id(i), card_name: name, tier, estimated_value_cents: value, service_price_cents: null, discount_cents: null, tax_cents: null, created_at: at })),
    order_services: [{ id: "s54", order_id: ORDER, service_id: "", service_name: "Bronze + Silver + Gold - Full Restoration & PSA Prep", price_cents: 44498, quantity: 1 }],
    signatures: [],
    restoration_settings: LIVE_TIERS,
  }, [{ id: "pi_original", created: 1_795_000_000, amount: 80542, refunded: 0 }]);
  const { loadRefundPanel } = await import("@/lib/refund-facts");
  const panel = await loadRefundPanel(admin, row() as never);
  const nami = panel.cards.find((c) => c.name === "Nami")!;
  const shares = shareOut(80542 - 2696 - 500 - 26400 - 5 * 700, [11999, 9999, 7499, 7499, 7499]);
  assert.deepEqual([nami.fullCents, nami.leftCents, nami.source, nami.estimated, nami.addOnOffers], [shares[3], shares[3], "share", true, { slab: { cents: 700, included: false } }]);
  assert.equal(panel.canRefund, true);
  // Staff typed $127.00 (more than its figure: the slab cracking and more)
  const r = await action.runRefundAction(admin, ORDER, {
    kind: "partial", outcome: "keep", reasonCode: "other", reasonText: "Not worth the time or money to crack.", sendEmail: true,
    seenRefundedCents: 0, expectedCents: 12700, cards: [{ cardId: id(3), amountCents: 12700 }],
  }, "gavin", { requestId: "tap-00000211" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual([stripeRefunds[0].amount, row().refunded_cents], [12700, 12700]);
  const card = mock.store.table("cards").find((c) => c.id === id(3))!;
  assert.deepEqual([card.refunded_cents, card.status], [12700, "refunded"]);
  assert.equal(events("refund_explained")[0].description, "Refunded $127.00 for Nami: Not worth the time or money to crack.");
});

test("CD-2609's shape: a show drop-off (no Stripe) shows each card at $119.99 and says no refund can go through Stripe; a Stripe order with no lines shares its money", async () => {
  const gold = (i: number) => ({ ...cards()[1], id: `00000000-0000-4000-8000-00000000c7${String(i).padStart(2, "0")}`, card_name: `Gold ${i}`, tier: "premium", service_price_cents: null, discount_cents: null, tax_cents: null });
  load({
    orders: [order({ order_number: "CD-8609", inbound_method: "dropoff", subtotal_cents: 131989, shipping_cents: 0, total_cents: 131989, add_signature_confirmation: false, insurance_declared_value_cents: null, insurance_type: null, stripe_session_id: null, stripe_payment_intent_id: null, slab_crack_count: 0 })],
    cards: Array.from({ length: 11 }, (_, i) => gold(i + 1)),
    order_services: [{ id: "s09", order_id: ORDER, service_id: null, service_name: "Gold Restoration", price_cents: 11999, quantity: 11 }],
    signatures: [],
  });
  const { loadRefundPanel } = await import("@/lib/refund-facts");
  const panel = await loadRefundPanel(admin, row() as never);
  assert.deepEqual([...new Set(panel.cards.map((c) => `${c.fullCents} ${c.source} ${c.estimated}`))], ["11999 lines true"]);
  assert.deepEqual([panel.canRefund, panel.noRefundReason], [false, "No refund can go through Stripe here: this order wasn't paid through Stripe (a show drop-off, or an order entered by hand). Give money back the way it was paid. You can still cancel the order here."]);

  // CD-2386's shape: old-site PSA Prep, 10 cards, no lines, $266.56 paid through Stripe
  load({
    orders: [order({ order_number: "CD-8386", restoration_tier: "prep", inbound_method: "self_ship", subtotal_cents: 25000, shipping_cents: 0, total_cents: 26656, add_signature_confirmation: false, insurance_declared_value_cents: null, insurance_type: null, slab_crack_count: 0 })],
    cards: Array.from({ length: 10 }, (_, i) => ({ ...gold(i + 1), card_name: `Prep ${i + 1}`, tier: "prep", estimated_value_cents: 500 })),
    order_services: [], signatures: [],
  }, [{ id: "pi_original", created: 1_795_000_000, amount: 26656, refunded: 0 }]);
  const prep = await loadRefundPanel(admin, row() as never);
  assert.deepEqual(prep.cards.map((c) => c.fullCents), shareOut(26656, Array(10).fill(2500)));
  assert.deepEqual([prep.canRefund, prep.noRefundReason], [true, null]);
});
