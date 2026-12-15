/**
 * Jarvis marks a card done (lib/jarvis.ts, /api/jarvis/cards/[id]/done): the
 * real route against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs). Resend is caught at fetch, so
 * nothing is sent.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

const KEY = "test-key-for-jarvis";
let mock: Mock;
let route: typeof import("@/app/api/jarvis/cards/[id]/done/route");
const sent: { to: string; subject: string }[] = [];
const realFetch = globalThis.fetch;

let seq = 0;
function seedOrder(over: Row = {}, cardsOver: Row[] = [{}, {}]) {
  seq++;
  const id = `00000000-0000-4000-8000-0000000d${String(seq).padStart(4, "0")}`;
  const num = `CD-${8000 + seq}`;
  mock.store.table("orders").push({
    id, order_number: num, customer_name: "Pat Collector", customer_email: `pat${seq}@example.com`, customer_phone: "555-0100",
    ship_from_address: {}, ship_to_address: {}, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0,
    instagram_feature: false, gift_card_discount_cents: 0, inbound_method: "self_ship",
    status: "in_progress", payment_status: "paid", restoration_tier: "premium", admin_notes: null,
    created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00", ...over,
  });
  const cards = cardsOver.map((c, i) => {
    const cid = `00000000-0000-4000-8000-0000000e${String(seq).padStart(2, "0")}${String(i + 1).padStart(2, "0")}`;
    mock.store.table("cards").push({
      id: cid, order_id: id, card_name: `Charizard ${i + 1}`, tier: "premium", status: "active", completed: false, completed_at: null,
      current_round: 1, created_at: `2026-11-20T15:00:0${i}+00:00`, card_seq: i + 1, card_code: `${num}-0${i + 1}`, bag_id: null,
      received_at: "2026-11-21T15:00:00+00:00", awaiting_arrival: false, location_id: null, photo_urls: [], receiving_photo_urls: [], service_ids: [],
      slab_removal_selected: false, pregrade_selected: false, service_price_cents: 5000, discount_cents: 0, tax_cents: 0, refunded_cents: 0, ...c,
    });
    return cid;
  });
  return { id, num, cards };
}

const cardRow = (id: string) => mock.store.table("cards").find((c) => c.id === id)!;
const orderRow = (id: string) => mock.store.table("orders").find((o) => o.id === id)!;
const events = (id: string, type: string) => mock.store.table("order_events").filter((e) => e.order_id === id && e.event_type === type);
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
async function call(method: "GET" | "POST", id: string, body?: unknown, auth: string | null = `Bearer ${KEY}`) {
  const req = new Request(`http://localhost/api/jarvis/cards/${id}/done`, {
    method, headers: auth ? { authorization: auth } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const res = await route[method](req, ctx(id));
  return { status: res.status, body: (await res.json()) as Row };
}

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.RESEND_API_KEY ??= "re_test";
  mock.store.load({ tables: { orders: [], cards: [], order_events: [], tier_bags: [], card_moves: [], locations: [], backlog_events: [] } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url)) return realFetch(input, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, subject: body.subject });
    return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  route = await import("@/app/api/jarvis/cards/[id]/done/route");
});

beforeEach(() => {
  process.env.JARVIS_KEY_SHA256 = createHash("sha256").update(KEY).digest("hex");
  sent.length = 0;
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock.close();
});

test("closed without the right key, and when the site has no key set", async () => {
  const o = seedOrder();
  const hash = process.env.JARVIS_KEY_SHA256!;
  for (const auth of [null, "", "Bearer ", "Bearer wrong", KEY, `Bearer ${hash}`, `Basic ${KEY}`]) {
    for (const method of ["GET", "POST"] as const) {
      assert.equal((await call(method, o.cards[0], method === "POST" ? { completesOrder: false } : undefined, auth)).status, 401, `${method} ${auth}`);
    }
  }
  for (const unset of ["", "undefined", "abc"]) {
    process.env.JARVIS_KEY_SHA256 = unset;
    assert.equal((await call("POST", o.cards[0], { completesOrder: false })).status, 401);
  }
  delete process.env.JARVIS_KEY_SHA256;
  assert.equal((await call("GET", o.cards[0])).status, 401);
  assert.equal(cardRow(o.cards[0]).completed, false);
});

test("GET says what the card is and writes nothing", async () => {
  const o = seedOrder();
  assert.deepEqual((await call("GET", o.cards[0])).body, {
    card: "Charizard 1", orderNumber: o.num, customer: "Pat Collector", orderStatus: "In Progress", done: false, completesOrder: false, hasEmail: true,
  });
  assert.equal(cardRow(o.cards[0]).completed, false);
  assert.equal((await call("GET", "not-a-card")).status, 404);
  assert.equal((await call("GET", "00000000-0000-4000-8000-00000000ffff")).status, 404);
});

test("one of two cards: done, named in the history, no email, order unchanged", async () => {
  const o = seedOrder();
  const r = await call("POST", o.cards[0], { completesOrder: false });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.done, r.body.orderCompleted, r.body.emailed], [true, false, false]);
  assert.equal(cardRow(o.cards[0]).completed, true);
  assert.equal(cardRow(o.cards[1]).completed, false);
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.deepEqual(events(o.id, "cards_done").map((e) => [e.description, e.created_by]), [[`Marked done by Jarvis: ${o.num}-01 (Charizard 1)`, "Jarvis"]]);
  assert.equal(sent.length, 0);
});

test("the last card completes the order and emails once; asking again changes nothing (never un-marks)", async () => {
  const o = seedOrder({}, [{ completed: true }, {}, { status: "refunded" }]);
  assert.equal((await call("GET", o.cards[1])).body.completesOrder, true);
  const r = await call("POST", o.cards[1], { completesOrder: true });
  assert.deepEqual([r.status, r.body.orderCompleted, r.body.emailed], [200, true, true]);
  assert.equal(orderRow(o.id).status, "completed");
  assert.deepEqual(sent.map((s) => s.to), [orderRow(o.id).customer_email]);

  const again = await call("POST", o.cards[1], { completesOrder: true });
  assert.deepEqual([again.status, again.body], [200, { done: true, already: true }]);
  assert.equal(cardRow(o.cards[1]).completed, true);
  assert.equal(events(o.id, "cards_done").length, 1);
  assert.equal(events(o.id, "card_undone").length, 0);
  assert.equal(sent.length, 1);
});

test("refused when the owner was told something else: nothing written, no email", async () => {
  const o = seedOrder({}, [{}]);
  for (const body of [{ completesOrder: false }, {}, undefined]) {
    assert.equal((await call("POST", o.cards[0], body)).status, 409);
  }
  assert.equal(cardRow(o.cards[0]).completed, false);
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.equal(sent.length, 0);
});

test("refunded and DO NOT WORK cards are never marked done", async () => {
  const o = seedOrder({}, [{ status: "refunded" }, { tier: "dng" }]);
  for (const id of o.cards) {
    assert.ok((await call("GET", id)).body.blocked);
    assert.equal((await call("POST", id, { completesOrder: false })).status, 409);
    assert.equal(cardRow(id).completed, false);
  }
});

test("an order that isn't in the shop or isn't paid: the card is done, the order isn't completed", async () => {
  for (const over of [{ status: "awaiting_cards" }, { payment_status: "pending" }, { status: "shipped_back" }]) {
    const o = seedOrder(over, [{}]);
    assert.equal((await call("GET", o.cards[0])).body.completesOrder, false);
    const r = await call("POST", o.cards[0], { completesOrder: false });
    assert.deepEqual([r.status, r.body.orderCompleted], [200, false]);
    assert.equal(orderRow(o.id).status, over.status ?? "in_progress");
  }
  assert.equal(sent.length, 0);
});
