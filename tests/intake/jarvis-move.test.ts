/**
 * Jarvis moves a card (lib/jarvis.ts, /api/jarvis/cards/[id]/move): the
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
let route: typeof import("@/app/api/jarvis/cards/[id]/move/route");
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
async function call(method: "GET" | "POST", id: string, to: string | null, seen?: unknown, auth: string | null = `Bearer ${KEY}`) {
  const query = method === "GET" && to !== null ? `?to=${encodeURIComponent(to)}` : "";
  const req = new Request(`http://localhost/api/jarvis/cards/${id}/move${query}`, {
    method, headers: auth ? { authorization: auth } : {}, ...(method === "POST" ? { body: JSON.stringify({ to, seen }) } : {}),
  });
  const res = await route[method](req, ctx(id));
  return { status: res.status, body: (await res.json()) as Row };
}
/** Ask, then say yes: what Jarvis does. */
async function move(id: string, to: string) {
  const asked = await call("GET", id, to);
  assert.equal(asked.status, 200);
  return { asked: asked.body, ...(await call("POST", id, to, asked.body.seen)) };
}

const PLACES: Row[] = [
  ["CLAMP-01", "CLAMP 01", "station", "clamp", "Clamp Work"], ["CLAMP-02", "CLAMP 02", "station", "clamp", "Clamp Work"],
  ["HUMIDITY-PRESS-03", "HUMIDITY PRESS 03", "station", "humidity-press", "Humidity Press"], ["HEAT-PRESS-01", "HEAT PRESS 01", "station", "heat-press", "Heat Press"],
  ["DESK", "DESK", "other", null, null], ["OPEN-BAGS", "OPEN BAGS", "other", null, null], ["DONE", "Done", "done", null, null],
  ["SHIP", "Shipping", "shipping", null, null], ["SHELF-20261218", "DUE FRI DEC 18", "shelf", null, null], ["CLAMP-09", "CLAMP 09", "station", "clamp", "Clamp Work"],
].map(([code, name, kind, station, stage], i) => ({
  id: `00000000-0000-4000-8000-0000000c${String(i + 1).padStart(4, "0")}`, code: `LOC-${code}`, name, kind, station, stage,
  active: code !== "CLAMP-09", capacity: null, sort: i, number: null, due_date: null, created_at: "2026-11-20T15:00:00+00:00",
}));
const place = (code: string) => PLACES.find((p) => p.code === `LOC-${code}`)!.id;
const moves = (card: string) => mock.store.table("card_moves").filter((m) => m.card_id === card);

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.RESEND_API_KEY ??= "re_test";
  mock.store.load({ tables: { orders: [], cards: [], order_events: [], tier_bags: [], card_moves: [], locations: PLACES, backlog_events: [] } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url)) return realFetch(input, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, subject: body.subject });
    return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  route = await import("@/app/api/jarvis/cards/[id]/move/route");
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
  const { seen } = (await call("GET", o.cards[0], "LOC-CLAMP-01")).body;
  for (const auth of [null, "", "Bearer wrong", KEY, `Bearer ${hash}`]) {
    for (const method of ["GET", "POST"] as const) assert.equal((await call(method, o.cards[0], "LOC-CLAMP-01", seen, auth)).status, 401, `${method} ${auth}`);
  }
  delete process.env.JARVIS_KEY_SHA256;
  assert.equal((await call("POST", o.cards[0], "LOC-CLAMP-01", seen)).status, 401);
  assert.equal(cardRow(o.cards[0]).location_id, null);
});

test("GET says what the move would do and writes nothing", async () => {
  const o = seedOrder();
  const { body } = await call("GET", o.cards[0], "LOC-HUMIDITY-PRESS-03");
  const { seen, ...rest } = body;
  assert.equal(typeof seen, "string");
  assert.deepEqual(rest, {
    card: "Charizard 1", orderNumber: o.num, customer: "Pat Collector", orderStatus: "In Progress", from: null, to: "HUMIDITY PRESS 03",
    already: false, step: "Humidity Press", startsOrder: false, emailsCustomer: true,
  });
  assert.equal(cardRow(o.cards[0]).location_id, null);
  assert.equal(moves(o.cards[0]).length + events(o.id, "stage_update").length + sent.length, 0);
});

test("a move: place, step, history by Jarvis, one email; back to an earlier step emails nobody", async () => {
  const o = seedOrder();
  const r = await move(o.cards[0], "LOC-HUMIDITY-PRESS-03");
  assert.deepEqual([r.status, r.body.moved, r.body.emailed], [200, true, true]);
  assert.equal(cardRow(o.cards[0]).location_id, place("HUMIDITY-PRESS-03"));
  assert.equal(cardRow(o.cards[1]).location_id, null);
  assert.deepEqual(moves(o.cards[0]).map((m) => [m.by, m.action, m.to_location_id]), [["Jarvis", "assign", place("HUMIDITY-PRESS-03")]]);
  assert.equal(events(o.id, "stage_update").length, 1);
  assert.deepEqual(sent.map((s) => s.to), [orderRow(o.id).customer_email]);

  // Already there: nothing more, whatever is sent
  const again = await move(o.cards[0], "LOC-HUMIDITY-PRESS-03");
  assert.equal(again.asked.already, true);
  assert.deepEqual([again.status, again.body], [200, { moved: false, already: true }]);

  // Onto the desk (no step change) and back into the same press (a step it had already): no email either time
  for (const to of ["LOC-DESK", "LOC-HUMIDITY-PRESS-03"]) {
    const m = await move(o.cards[0], to);
    assert.deepEqual([m.asked.emailsCustomer, m.body.moved, m.body.emailed], [false, true, false], to);
  }
  assert.equal(sent.length, 1);
  await move(o.cards[0], "BAG");
});

test("what Jarvis says about emails is what happens, for every place and step", async () => {
  for (const status of ["received", "in_progress", "shipped_back"]) {
    for (const email of ["pat@example.com", null]) {
      const o = seedOrder({ status, customer_email: email }, [{}]);
      for (const to of ["LOC-DESK", "LOC-HEAT-PRESS-01", "LOC-CLAMP-01", "LOC-HUMIDITY-PRESS-03", "BAG", "LOC-CLAMP-01", "BAG"]) {
        sent.length = 0;
        const m = await move(o.cards[0], to);
        assert.equal(m.status, 200);
        assert.equal(sent.length > 0, m.asked.emailsCustomer, `${status} ${email} ${to}`);
        assert.equal(m.body.emailed, m.asked.emailsCustomer, `${status} ${email} ${to}`);
      }
    }
  }
});

test("a Cards Received order becomes In Progress, and that is said first", async () => {
  const o = seedOrder({ status: "received" });
  const r = await move(o.cards[0], "LOC-DESK");
  assert.deepEqual([r.asked.startsOrder, r.asked.emailsCustomer, r.body.emailed], [true, true, true]);
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.match(String(r.body.message), /is now In Progress/);
});

test("a full station: refused, naming the card in it", async () => {
  const a = seedOrder(), b = seedOrder();
  await move(a.cards[0], "LOC-CLAMP-01");
  sent.length = 0;
  const r = await move(b.cards[0], "LOC-CLAMP-01");
  assert.match(String(r.asked.blocked), new RegExp(`CLAMP 01 already has a card \\(${a.num}-01`));
  assert.equal(r.status, 409);
  assert.equal(cardRow(b.cards[0]).location_id, null);
  assert.equal(cardRow(a.cards[0]).location_id, place("CLAMP-01"));
  assert.equal(sent.length, 0);
  await move(a.cards[0], "BAG");
});

test("back in its bag: out of the station, its step stays, no email", async () => {
  const o = seedOrder();
  await move(o.cards[0], "LOC-CLAMP-01");
  sent.length = 0;
  const r = await move(o.cards[0], "bag");
  assert.deepEqual([r.asked.from, r.asked.to, r.asked.emailsCustomer, r.body.moved], ["CLAMP 01", null, false, true]);
  assert.equal(cardRow(o.cards[0]).location_id, null);
  assert.equal(events(o.id, "stage_update").length, 1);
  assert.equal(sent.length, 0);
});

test("refused when anything changed since the owner was asked", async () => {
  const o = seedOrder();
  const { seen } = (await call("GET", o.cards[0], "LOC-CLAMP-01")).body;
  for (const bad of [undefined, null, "", "[]", true]) assert.equal((await call("POST", o.cards[0], "LOC-CLAMP-01", bad)).status, 409);
  // The yes was for CLAMP 01, not CLAMP 02
  assert.equal((await call("POST", o.cards[0], "LOC-CLAMP-02", seen)).status, 409);
  // Someone scanned it somewhere else meanwhile
  cardRow(o.cards[0]).location_id = place("HEAT-PRESS-01");
  assert.equal((await call("POST", o.cards[0], "LOC-CLAMP-01", seen)).status, 409);
  assert.equal(cardRow(o.cards[0]).location_id, place("HEAT-PRESS-01"));
  assert.equal(moves(o.cards[0]).length + sent.length, 0);
  cardRow(o.cards[0]).location_id = null;
});

test("cards that can't be worked on never move into a station", async () => {
  const o = seedOrder({}, [{ status: "refunded" }, { tier: "dng" }, { completed: true }, { received_at: null, bag_id: null, awaiting_arrival: true }]);
  for (const id of o.cards) {
    const r = await move(id, "LOC-CLAMP-01");
    assert.ok(r.asked.blocked);
    assert.equal(r.status, 409);
    assert.equal(cardRow(id).location_id, null);
    assert.equal(moves(id).length, 0);
  }
  assert.equal(sent.length, 0);
});

test("never to Done, a shelf, Shipping, the Open bags box, or a place that is off or made up", async () => {
  const o = seedOrder({}, [{}]);
  for (const to of ["LOC-DONE", "LOC-SHIP", "LOC-SHELF-20261218", "LOC-OPEN-BAGS"]) {
    const r = await move(o.cards[0], to);
    assert.match(String(r.asked.blocked), /by voice/, to);
    assert.equal(r.status, 409, to);
  }
  for (const [to, status] of [["LOC-CLAMP-09", 409], ["LOC-NOWHERE", 404], ["", 400], [null, 400]] as const) {
    for (const method of ["GET", "POST"] as const) assert.equal((await call(method, o.cards[0], to, "x")).status, status, `${method} ${to}`);
  }
  assert.equal((await call("GET", "not-a-card", "LOC-DESK")).status, 404);
  assert.equal((await call("GET", "00000000-0000-4000-8000-00000000ffff", "LOC-DESK")).status, 404);
  assert.equal(cardRow(o.cards[0]).completed, false);
  assert.equal(cardRow(o.cards[0]).location_id, null);
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.equal(sent.length, 0);
});
