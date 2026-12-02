/**
 * Who did it (owner, Dec 2 2026: "for when people are updating cards logging
 * them etc.. like any touchable information it says which admin did this"):
 * every order_events line the lib writes records `created_by`, the admin's
 * username for an admin action, "system" for automatic steps and jobs, "USPS
 * scan" for the tracking sync. Text the dashboard and the SMS trigger parse
 * ("Status updated to: …", "Stage: … [card:…]") never changes. Run against
 * the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs),
 * with a fake Stripe; Resend is caught at fetch, so nothing is sent.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { CUSTOMER_ACTOR, SYSTEM_ACTOR, withBy } from "@/lib/event-by";
import { cardStageState } from "@/lib/intake/stage-plan";
import type { StageEventRow } from "@/lib/intake/types";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let admin: SupabaseClient;
let svc: {
  status: typeof import("@/lib/order-status");
  stages: typeof import("@/lib/intake/stages");
  toggle: typeof import("@/lib/intake/card-completion");
  start: typeof import("@/lib/intake/order-start");
  refund: typeof import("@/lib/refund-action");
  delivered: typeof import("@/lib/sync-delivered");
};
const sent: { to: string; subject: string }[] = [];
const realFetch = globalThis.fetch;
const pis = new Map<string, { amount: number; refunded: number }>();
const stripeRefunds: Stripe.Refund[] = [];

let seq = 0;
type Seeded = { id: string; num: string; cards: string[] };
/** A paid order with received cards (none done). */
function seedOrder(over: Row = {}, cardsOver: Row[] = [{}, {}]): Seeded {
  seq++;
  const id = `00000000-0000-4000-8000-0000000d${String(seq).padStart(4, "0")}`;
  const num = `CD-${7000 + seq}`;
  mock.store.table("orders").push({
    id, order_number: num, customer_name: "Pat Collector", customer_email: `pat${seq}@example.com`, customer_phone: "555-0100",
    ship_from_address: {}, ship_to_address: {}, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0,
    slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, admin_notes: null,
    status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
    stripe_session_id: `cs_${seq}`, stripe_payment_intent_id: `pi_${seq}`,
    created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00", ...over,
  });
  const cards = cardsOver.map((c, i) => {
    const cid = `00000000-0000-4000-8000-0000000e${String(seq).padStart(2, "0")}${String(i + 1).padStart(2, "0")}`;
    mock.store.table("cards").push({
      id: cid, order_id: id, card_name: `Charizard ${i + 1}`, card_set: "Base Set", card_year: "1999", card_number: `${i + 1}/102`,
      variation: null, notes: null, photo_urls: [], catalog_image_url: null, tier: "premium", status: "active",
      completed: false, completed_at: null, current_round: 1, created_at: `2026-11-20T15:00:0${i}.000000+00:00`,
      card_seq: i + 1, card_code: `${num}-${String(i + 1).padStart(2, "0")}`, bag_id: null,
      received_at: "2026-11-21T15:00:00+00:00", received_by: "gavin", awaiting_arrival: false, receiving_photo_urls: [],
      location_id: null, located_at: null, refunded_cents: 0, service_ids: [], slab_removal_selected: false, pregrade_selected: false,
      service_price_cents: 5000, discount_cents: 0, tax_cents: 0, cleaning_started_at: null, slab_opening_started_at: null,
      ...c,
    });
    return cid;
  });
  pis.set(`pi_${seq}`, { amount: 10000, refunded: 0 });
  return { id, num, cards };
}

const orderRow = (id: string) => mock.store.table("orders").find((o) => o.id === id)!;
const eventsOf = (id: string, type?: string) => mock.store.table("order_events").filter((e) => e.order_id === id && (!type || e.event_type === type));

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  delete process.env.NEXT_PUBLIC_APP_URL;
  mock.store.load({
    tables: {
      orders: [], cards: [], order_events: [], tier_bags: [], card_moves: [], locations: [], refunds: [], backlog_events: [],
      order_services: [], signatures: [], refund_requests: [], gift_cards: [],
    },
  });
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, subject: body.subject });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  // A fake Stripe: one payment per order, refunds against it
  const { stripe } = await import("@/lib/stripe");
  const s = stripe as unknown as Record<string, Record<string, unknown>> & { checkout: { sessions: Record<string, unknown> } };
  const listOf = <T>(items: T[]) => {
    const page = { data: items, has_more: false };
    return {
      then: (ok: (v: typeof page) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(page).then(ok, bad),
      async *[Symbol.asyncIterator]() { for (const i of items) yield i; },
    };
  };
  s.paymentIntents.retrieve = async (id: string) => {
    const p = pis.get(id);
    if (!p) throw new Error(`No such payment_intent: '${id}'`);
    return { id, status: "succeeded", created: 1_795_000_000, amount_received: p.amount, latest_charge: { id: `ch_${id}`, amount_captured: p.amount, amount_refunded: p.refunded } };
  };
  s.paymentIntents.search = async () => ({ data: [] });
  s.checkout.sessions.retrieve = async (id: string) => ({ id, payment_intent: `pi_${id.slice(3)}` });
  s.checkout.sessions.list = () => listOf([]);
  s.refunds.list = (params: { payment_intent: string }) => listOf(stripeRefunds.filter((r) => r.payment_intent === params.payment_intent));
  s.refunds.create = async (params: Stripe.RefundCreateParams) => {
    const p = pis.get(String(params.payment_intent))!;
    p.refunded += params.amount ?? 0;
    const r = {
      id: `re_${stripeRefunds.length + 1}`, object: "refund", amount: params.amount, currency: "usd", status: "succeeded",
      payment_intent: params.payment_intent, charge: `ch_${params.payment_intent}`, created: 1_795_100_000 + stripeRefunds.length,
      metadata: params.metadata ?? {}, reason: params.reason ?? null,
    } as unknown as Stripe.Refund;
    stripeRefunds.push(r);
    return r;
  };

  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  svc = {
    status: await import("@/lib/order-status"),
    stages: await import("@/lib/intake/stages"),
    toggle: await import("@/lib/intake/card-completion"),
    start: await import("@/lib/intake/order-start"),
    refund: await import("@/lib/refund-action"),
    delivered: await import("@/lib/sync-delivered"),
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

test("withBy names the admin before the colon (or at the end); no name leaves the text as is", () => {
  assert.equal(withBy("Received 3 of 5 cards: Gold bag CD-2549-G (3)", "gavin"), "Received 3 of 5 cards by gavin: Gold bag CD-2549-G (3)");
  assert.equal(withBy("Restoration notes saved.", "sam"), "Restoration notes saved by sam.");
  assert.equal(withBy("Bag shipped", " gavin "), "Bag shipped by gavin");
  assert.equal(withBy("Received 2 cards: x", null), "Received 2 cards: x");
  assert.equal(withBy("Received 2 cards: x", "  "), "Received 2 cards: x");
  assert.deepEqual([SYSTEM_ACTOR, CUSTOMER_ACTOR], ["system", "customer"]);
});

test("setOrderStatus records who changed it; the status line's text stays as the dashboard reads it", async () => {
  const o = seedOrder({ status: "received", admin_notes: "Pressed and cleaned." });
  // Notes saved before the work was done are held for completion (they go with the Completed email)
  mock.store.table("order_events").push({ id: "00000000-0000-4000-8000-0000000f0001", order_id: o.id, event_type: "completion_notes_held",
    description: "Restoration notes saved.", is_customer_visible: false, created_at: "2026-11-22T15:00:00+00:00" });
  const r = await svc.status.setOrderStatus({ orderId: o.id, status: "completed", by: "gavin" }, admin);
  assert.ok(r.ok);
  const status = eventsOf(o.id, "status_updated");
  assert.deepEqual(status.map((e) => [e.description, e.created_by, e.is_customer_visible]), [["Status updated to: Completed", "gavin", true]]);
  assert.deepEqual(eventsOf(o.id, "completion_notes_emailed").map((e) => e.created_by), ["gavin"]);
  // No name known: recorded as such, never invented
  const o2 = seedOrder({ status: "received" });
  await svc.status.setOrderStatus({ orderId: o2.id, status: "in_progress", by: null }, admin);
  assert.deepEqual(eventsOf(o2.id, "status_updated").map((e) => [e.description, e.created_by]), [["Status updated to: In Progress", null]]);
});

test("a refund records the admin on every line it writes: the refund, the cancellation, the customer's line", async () => {
  const o = seedOrder();
  const r = await svc.refund.runRefundAction(admin, o.id,
    { kind: "full", outcome: "cancel", expectedCents: 10000, reasonCode: "customer_cancel", sendEmail: false },
    "gavin", { requestId: "tap-attr-0001" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  const issued = eventsOf(o.id, "refund_issued");
  assert.equal(issued.length, 1);
  assert.match(String(issued[0].description), /^Refund of \$100\.00 issued by gavin \(full refund\)/);
  assert.equal(issued[0].created_by, "gavin");
  // The status line keeps its exact text (the dashboard parses it); who did it is in created_by
  assert.deepEqual(eventsOf(o.id, "status_updated").map((e) => [e.description, e.created_by]), [["Status updated to: Cancelled", "gavin"]]);
  assert.deepEqual(eventsOf(o.id, "refund_explained").map((e) => [e.created_by, e.is_customer_visible]), [["gavin", true]]);
  assert.ok(!String(eventsOf(o.id, "refund_explained")[0].description).includes("gavin"), "the customer's line never names the admin");

  // Cancel without a refund: the staff line and the status line, both the admin's
  const o2 = seedOrder();
  const c = await svc.refund.runRefundAction(admin, o2.id, { kind: "none", outcome: "cancel", sendEmail: false }, "sam", { requestId: "tap-attr-0002" });
  assert.ok(c.ok);
  assert.deepEqual(eventsOf(o2.id).map((e) => [e.event_type, e.created_by]).sort(), [["order_cancelled", "sam"], ["status_updated", "sam"]]);
});

test("a stage change records the admin; the stage line's text is unchanged (the SMS trigger parses it)", async () => {
  const o = seedOrder({}, [{}, {}]);
  const moved = await svc.stages.advanceCards(admin, { orderId: o.id, cardIds: [o.cards[0]], fromStages: { [o.cards[0]]: null }, toStage: "Humidor", by: "gavin" });
  assert.ok(moved.ok, moved.ok ? "" : moved.error);
  const one = await svc.stages.setCardStage(admin, { orderId: o.id, cardId: o.cards[1], stage: "Humidor", by: "sam" });
  assert.ok(one.ok, one.ok ? "" : one.error);
  const stages = eventsOf(o.id, "stage_update");
  assert.deepEqual(stages.map((e) => [e.description, e.created_by]), [
    [`Stage: Humidor [card:${o.cards[0]}]`, "gavin"],
    [`Stage: Humidor [card:${o.cards[1]}]`, "sam"],
  ]);
});

test("Done: a line naming who marked the cards done; the last card's auto-complete is the system's", async () => {
  const o = seedOrder({}, [{}, {}]);
  const done = await svc.stages.advanceCards(admin, {
    orderId: o.id, cardIds: o.cards, fromStages: Object.fromEntries(o.cards.map((id) => [id, null])), toStage: "complete", by: "gavin",
  });
  assert.ok(done.ok, done.ok ? "" : done.error);
  assert.equal(orderRow(o.id).status, "completed");
  assert.deepEqual(eventsOf(o.id, "cards_done").map((e) => [e.description, e.created_by, e.is_customer_visible]), [
    [`Marked done by gavin: ${o.num}-01 (Charizard 1), ${o.num}-02 (Charizard 2)`, "gavin", false],
  ]);
  // Automatic: the status change and its staff line are the system's; the line names who did the last card
  assert.deepEqual(eventsOf(o.id, "status_updated").map((e) => [e.description, e.created_by]), [["Status updated to: Completed", SYSTEM_ACTOR]]);
  assert.deepEqual(eventsOf(o.id, "order_auto_completed").map((e) => [e.description, e.created_by]), [["Order completed automatically: last card done by gavin.", SYSTEM_ACTOR]]);

  // The card's history shows who marked it done
  const events = [...eventsOf(o.id)].reverse() as unknown as StageEventRow[];
  const card = mock.store.table("cards").find((c) => c.id === o.cards[0])!;
  const st = cardStageState({ id: card.id as string, completed: true, completed_at: card.completed_at as string, current_round: 1 }, events);
  assert.equal(st.history.find((h) => h.kind === "completed")?.by, "gavin");
});

test("the order page's Done toggle: done and un-done each name the admin", async () => {
  const o = seedOrder({}, [{}, {}]);
  const on = await svc.toggle.toggleCardCompletion(admin, { cardId: o.cards[0], by: "gavin" });
  assert.ok(on.ok && on.completed);
  const off = await svc.toggle.toggleCardCompletion(admin, { cardId: o.cards[0], by: "sam" });
  assert.ok(off.ok && !off.completed);
  assert.deepEqual(eventsOf(o.id).filter((e) => e.event_type === "cards_done" || e.event_type === "card_undone").map((e) => [e.event_type, e.description, e.created_by]), [
    ["cards_done", `Marked done by gavin: ${o.num}-01 (Charizard 1)`, "gavin"],
    ["card_undone", `Done un-marked by sam: ${o.num}-01 (Charizard 1)`, "sam"],
  ]);
});

test("automatic steps and jobs: In Progress on a move is the system's, the delivered sync is the USPS scan", async () => {
  const o = seedOrder({ status: "received" });
  const started = await svc.start.startOrder(admin, { orderId: o.id, orderNumber: o.num, cardId: o.cards[0], cardCode: `${o.num}-01`, placeName: "DESK", by: "gavin" });
  assert.equal(started.started, true);
  assert.deepEqual(eventsOf(o.id, "status_updated").map((e) => [e.description, e.created_by]), [["Status updated to: In Progress", SYSTEM_ACTOR]]);
  assert.deepEqual(eventsOf(o.id, "order_auto_started").map((e) => [e.description, e.created_by]), [[`Order In Progress automatically: ${o.num}-01 moved to DESK by gavin.`, SYSTEM_ACTOR]]);

  const shipped = seedOrder({ status: "shipped_back" });
  const marked = await svc.delivered.markRestorationsDelivered(admin, [shipped.id]);
  assert.deepEqual(marked, [shipped.num]);
  assert.deepEqual(eventsOf(shipped.id, "status_updated").map((e) => [e.description, e.created_by]), [[svc.delivered.DELIVERED_EVENT, "USPS scan"]]);
});
