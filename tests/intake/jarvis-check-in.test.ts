/**
 * Jarvis checks in cards that came (lib/jarvis-check-in.ts,
 * /api/jarvis/orders/[id]/check-in and /labels): the real routes against the in-memory Supabase stand-in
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
const CHECK_IN_KEY = "test-key-for-moms-jarvis";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
let mock: Mock;
let route: typeof import("@/app/api/jarvis/orders/[id]/check-in/route");
let labels: typeof import("@/app/api/jarvis/orders/[id]/labels/route");
let orders: typeof import("@/app/api/jarvis/orders/route");
let done: typeof import("@/app/api/jarvis/cards/[id]/done/route");
let move: typeof import("@/app/api/jarvis/cards/[id]/move/route");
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
    status: "awaiting_cards", payment_status: "paid", restoration_tier: "premium", admin_notes: null,
    created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00", ...over,
  });
  const cards = cardsOver.map((c, i) => {
    const cid = `00000000-0000-4000-8000-0000000e${String(seq).padStart(2, "0")}${String(i + 1).padStart(2, "0")}`;
    mock.store.table("cards").push({
      id: cid, order_id: id, card_name: `Charizard ${i + 1}`, tier: "premium", status: "active", completed: false, completed_at: null,
      current_round: 1, created_at: `2026-11-20T15:00:0${i}+00:00`, card_seq: null, card_code: null, bag_id: null,
      received_at: null, awaiting_arrival: false, location_id: null, photo_urls: [], receiving_photo_urls: [], service_ids: [],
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
const bagsOf = (id: string) => mock.store.table("tier_bags").filter((b) => b.order_id === id);
async function call(method: "GET" | "POST", id: string, cards: unknown, seen?: unknown, auth: string | null = `Bearer ${KEY}`) {
  const query = method === "GET" ? `?cards=${Array.isArray(cards) ? cards.join(",") : String(cards)}` : "";
  const req = new Request(`http://localhost/api/jarvis/orders/${id}/check-in${query}`, {
    method, headers: auth ? { authorization: auth } : {}, ...(method === "POST" ? { body: JSON.stringify({ cards, seen }) } : {}),
  });
  const res = await route[method](req, ctx(id));
  return { status: res.status, body: (await res.json()) as Row };
}
/** Ask, then say yes: what Jarvis does. */
async function checkIn(id: string, cards: unknown) {
  const asked = await call("GET", id, cards);
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  return { asked: asked.body, ...(await call("POST", id, cards, asked.body.seen)) };
}
const snapshot = () => JSON.stringify(["orders", "cards", "tier_bags", "order_events", "locations"].map((t) => mock.store.table(t)));

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.RESEND_API_KEY ??= "re_test";
  mock.store.load({ tables: {
    orders: [], cards: [], order_events: [], tier_bags: [], tier_bag_due_changes: [], card_moves: [], locations: [], backlog_events: [],
    order_services: [], signatures: [], show_dropoffs: [], store_config: [], business_holidays: [],
    restoration_settings: [
      { tier: "regular", display_name: "Bronze", price_cents: 7499, turnaround_max_days: 60 },
      { tier: "premium", display_name: "Gold", price_cents: 11999, turnaround_max_days: 20 },
      { tier: "ultra_premium", display_name: "Platinum", price_cents: 14999, turnaround_max_days: 15 },
    ],
  } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url)) return realFetch(input, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, subject: body.subject });
    return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  route = await import("@/app/api/jarvis/orders/[id]/check-in/route");
  labels = await import("@/app/api/jarvis/orders/[id]/labels/route");
  orders = await import("@/app/api/jarvis/orders/route");
  done = await import("@/app/api/jarvis/cards/[id]/done/route");
  move = await import("@/app/api/jarvis/cards/[id]/move/route");
});

beforeEach(() => {
  process.env.JARVIS_KEY_SHA256 = sha(KEY);
  delete process.env.JARVIS_CHECK_IN_KEY_SHA256;
  sent.length = 0;
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock.close();
});

test("closed without the right key, and when the site has no key set", async () => {
  const o = seedOrder();
  const { seen } = (await call("GET", o.id, "all")).body;
  const before = snapshot();
  for (const auth of [null, "", "Bearer wrong", KEY, `Bearer ${process.env.JARVIS_KEY_SHA256}`]) {
    for (const method of ["GET", "POST"] as const) {
      assert.equal((await call(method, o.id, "all", seen, auth)).status, 401);
      const req = new Request(`http://localhost/x?bags=${o.id}`, { method, headers: auth ? { authorization: auth } : {}, ...(method === "POST" ? { body: "{}" } : {}) });
      assert.equal((await labels[method](req, ctx(o.id))).status, 401);
    }
  }
  delete process.env.JARVIS_KEY_SHA256;
  assert.equal((await call("POST", o.id, "all", seen)).status, 401);
  assert.equal(snapshot(), before);
});

test("every card: read back, then received into tier bags, Cards Received, one customer email", async () => {
  const o = seedOrder({}, [{}, { tier: "ultra_premium", card_name: "Umbreon" }, {}]);
  const before = snapshot();
  const asked = (await call("GET", o.id, "all")).body;
  assert.equal(snapshot(), before, "asking writes nothing");
  assert.deepEqual([asked.customer, asked.orderNumber, asked.here, asked.missing, asked.bags, asked.emailsCustomer, asked.blocked],
    ["Pat Collector", o.num, ["Charizard 1", "Umbreon", "Charizard 3"], [], [], true, undefined]);

  const r = await call("POST", o.id, "all", asked.seen);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((r.body.bags as Row[]).map((b) => [b.tier, b.cards]), [["Platinum", ["Umbreon"]], ["Gold", ["Charizard 1", "Charizard 3"]]]);
  assert.deepEqual([r.body.emailed, r.body.message], [true, undefined]);
  assert.equal(orderRow(o.id).status, "received");
  assert.ok(o.cards.every((id) => cardRow(id).received_at && cardRow(id).received_by === "Jarvis" && cardRow(id).bag_id && cardRow(id).completed === false));
  assert.equal(events(o.id, "cards_received").length, 1);
  assert.equal(events(o.id, "status_updated")[0].created_by, "Jarvis");
  assert.equal(sent.filter((e) => e.to === orderRow(o.id).customer_email).length, 1);

  // Again: nothing to check in, the bags are there to print
  const again = (await call("GET", o.id, "all")).body;
  assert.deepEqual([again.here, again.missing, (again.bags as Row[]).length], [[], [], 2]);
  const now = snapshot();
  assert.equal((await call("POST", o.id, "all", again.seen)).status, 409);
  assert.equal(snapshot(), now);
});

test("only some came: the rest stay awaited; they can be checked in when they come, with no second email", async () => {
  const o = seedOrder({}, [{}, {}, { tier: "regular" }]);
  const first = await checkIn(o.id, [o.cards[0], o.cards[1]]);
  assert.deepEqual([first.asked.here, first.asked.missing], [["Charizard 1", "Charizard 2"], ["Charizard 3"]]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((first.body.bags as Row[]).length, 1);
  assert.deepEqual([cardRow(o.cards[2]).received_at, cardRow(o.cards[2]).bag_id, cardRow(o.cards[2]).awaiting_arrival], [null, null, true]);
  sent.length = 0;

  const second = await checkIn(o.id, "all");
  assert.deepEqual([second.asked.here, second.asked.missing, second.asked.emailsCustomer], [["Charizard 3"], [], false]);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.ok(cardRow(o.cards[2]).bag_id && cardRow(o.cards[2]).received_at && cardRow(o.cards[2]).awaiting_arrival === false);
  assert.deepEqual((second.body.bags as Row[]).map((b) => b.id), [cardRow(o.cards[2]).bag_id], "only the bag it went into is labelled");
  assert.equal(sent.length, 0);
});

test("refused out loud, with nothing changed: not paid, refunded, cancelled, no tier, no cards", async () => {
  const cases: [string, RegExp][] = [
    [seedOrder({ payment_status: "pending" }).id, /hasn't been paid/],
    [seedOrder({ payment_status: "refunded" }).id, /refunded/],
    [seedOrder({ status: "cancelled" }).id, /cancelled/],
    [seedOrder({ status: "awaiting_payment", payment_status: "pending" }).id, /paid/],
    [seedOrder({ restoration_tier: null }, [{ tier: null }, {}]).id, /doesn't say which tier Charizard 1 is/],
    [seedOrder({}, []).id, /no cards/],
  ];
  const before = snapshot();
  for (const [id, why] of cases) {
    const asked = await call("GET", id, "all");
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    assert.match(String(asked.body.blocked), why);
    assert.equal(asked.body.emailsCustomer, false);
    const r = await call("POST", id, "all", asked.body.seen);
    assert.equal(r.status, 409);
    assert.match(String(r.body.error), why);
  }
  assert.equal(snapshot(), before);
  assert.equal(sent.length, 0);
});

test("a card with no tier never holds up the others, and refunded cards are left out", async () => {
  const o = seedOrder({ restoration_tier: null }, [{ tier: null, card_name: "Mystery" }, {}, { status: "refunded" }]);
  const r = await checkIn(o.id, [o.cards[1]]);
  assert.deepEqual([r.asked.here, r.asked.missing], [["Charizard 2"], ["Mystery"]]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([cardRow(o.cards[0]).tier, cardRow(o.cards[0]).bag_id, cardRow(o.cards[2]).bag_id], [null, null, null]);
});

test("already marked received by hand: its cards are bagged together, no email; a part of them is refused", async () => {
  const o = seedOrder({ status: "received" });
  mock.store.table("order_events").push({ id: "ev-1", order_id: o.id, event_type: "status_updated", description: "Status updated to: Cards Received", created_at: "2026-12-01T15:00:00+00:00", metadata: null });
  const part = await call("GET", o.id, [o.cards[0]]);
  assert.match(String(part.body.blocked), /checked in together: Charizard 1 and Charizard 2/);
  const r = await checkIn(o.id, "all");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body.bags as Row[]).length, 1);
  assert.deepEqual([bagsOf(o.id)[0].received_on, orderRow(o.id).status, r.body.message, sent.length], ["2026-12-01", "received", undefined, 0]);
});

test("a card from another order, an unknown order, or a bad request", async () => {
  const [a, b] = [seedOrder(), seedOrder()];
  assert.equal((await call("GET", a.id, [b.cards[0]])).status, 400);
  assert.equal((await call("GET", a.id, "")).status, 400);
  assert.equal((await call("GET", a.id, "everything")).status, 400);
  assert.equal((await call("GET", "00000000-0000-4000-8000-00000000dead", "all")).status, 404);
  assert.equal((await call("GET", "CD-1", "all")).status, 404);
  assert.equal((await call("POST", a.id, "all")).status, 400);
});

test("anything that changed since the question stops it", async () => {
  const o = seedOrder();
  const { seen } = (await call("GET", o.id, "all")).body;
  mock.store.table("cards").push({ ...cardRow(o.cards[0]), id: "00000000-0000-4000-8000-0000000e9999", card_name: "Late add" });
  const before = snapshot();
  const r = await call("POST", o.id, "all", seen);
  assert.deepEqual([r.status, /just changed/.test(String(r.body.error))], [409, true]);
  assert.equal(snapshot(), before);
});

test("labels: a 4 x 6 page for each bag asked for, and the print is recorded on that order only", async () => {
  const [o, other] = [seedOrder({}, [{}, { tier: "regular" }]), seedOrder()];
  const bags = (await checkIn(o.id, "all")).body.bags as Row[];
  const [foreign] = (await checkIn(other.id, "all")).body.bags as Row[];
  const get = (ids: unknown[]) => labels.GET(new Request(`http://localhost/x?bags=${ids.join(",")}&stock=4x6`, { headers: { authorization: `Bearer ${KEY}` } }), ctx(o.id));
  const res = await get(bags.map((b) => b.id));
  assert.deepEqual([res.status, res.headers.get("content-type")], [200, "application/pdf"]);
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.load(await res.arrayBuffer());
  assert.deepEqual(pdf.getPages().map((p) => [p.getWidth(), p.getHeight()]), [[288, 432], [288, 432]]);
  assert.equal((await get([foreign.id])).status, 404);
  assert.equal((await get(["nope"])).status, 400);

  const printed = (ids: unknown[]) => labels.POST(new Request("http://localhost/x", { method: "POST", headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ bagIds: ids }) }), ctx(o.id));
  assert.equal((await printed([bags[0].id, foreign.id])).status, 200);
  assert.ok(bagsOf(o.id).find((b) => b.id === bags[0].id)!.label_printed_at);
  assert.ok(!bagsOf(o.id).find((b) => b.id === bags[1].id)!.label_printed_at);
  assert.ok(!bagsOf(other.id)[0].label_printed_at);
});

test("the list to pull an order up from: every order not back with its owner, the owner's key only", async () => {
  mock.store.table("orders").length = 0;
  mock.store.table("cards").length = 0;
  const current = async (key?: string) => {
    const res = await orders.GET(new Request("http://localhost/api/jarvis/orders?list=current", { headers: key ? { authorization: `Bearer ${key}` } : {} }));
    return { status: res.status, body: (await res.json()) as { orders: Row[] } };
  };
  const a = seedOrder({ customer_name: " Juan Jose ", status: "in_progress", created_at: "2026-09-29T15:00:00+00:00" }, [{ bag_id: "b-1", completed: true }, { status: "refunded" }, {}]);
  const b = seedOrder({ customer_name: null, status: "completed", created_at: "2026-12-12T15:00:00+00:00" }, [{ completed: true }]);
  for (const status of ["shipped_back", "delivered", "cancelled", "awaiting_payment"]) seedOrder({ status });
  const before = snapshot();
  const { status, body } = await current(KEY);
  assert.equal(status, 200);
  assert.deepEqual(body.orders, [
    { id: b.id, orderNumber: b.num, customer: null, cards: ["Charizard 1"] },
    { id: a.id, orderNumber: a.num, customer: "Juan Jose", cards: ["Charizard 1", "Charizard 3"] },
  ]);
  assert.equal(snapshot(), before);
  process.env.JARVIS_CHECK_IN_KEY_SHA256 = sha(CHECK_IN_KEY);
  assert.deepEqual([(await current(CHECK_IN_KEY)).status, (await current("nope")).status, (await current()).status], [401, 401, 401]);
  delete process.env.JARVIS_CHECK_IN_KEY_SHA256;
});

const listed = async (key = KEY) => {
  const res = await orders.GET(new Request("http://localhost/api/jarvis/orders", { headers: { authorization: `Bearer ${key}` } }));
  return { status: res.status, body: (await res.json()) as { waiting: Row[]; recent: Row[] } };
};

test("the check-in key opens the orders pages and nothing else", async () => {
  const o = seedOrder();
  const auth = `Bearer ${CHECK_IN_KEY}`;
  assert.deepEqual([(await call("GET", o.id, "all", undefined, auth)).status, (await listed(CHECK_IN_KEY)).status], [401, 401], "closed until the site has it");
  process.env.JARVIS_CHECK_IN_KEY_SHA256 = sha(CHECK_IN_KEY);
  const before = snapshot();
  for (const r of [done, move]) for (const method of ["GET", "POST"] as const) {
    const req = new Request("http://localhost/x?to=BAG", { method, headers: { authorization: auth }, ...(method === "POST" ? { body: JSON.stringify({ to: "BAG", seen: "" }) } : {}) });
    assert.equal((await r[method](req, ctx(o.cards[0]))).status, 401);
  }
  assert.equal(snapshot(), before);
  const asked = await call("GET", o.id, "all", undefined, auth);
  const r = await call("POST", o.id, "all", asked.body.seen, auth);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const bag = (r.body.bags as Row[])[0].id;
  assert.equal((await labels.GET(new Request(`http://localhost/x?bags=${bag}&stock=4x6`, { headers: { authorization: auth } }), ctx(o.id))).status, 200);
  // Turning hers off leaves the owner's on
  delete process.env.JARVIS_CHECK_IN_KEY_SHA256;
  assert.deepEqual([(await listed(CHECK_IN_KEY)).status, (await listed()).status], [401, 200]);
});

test("the list to match a package to: names and cards only, then recent ones once they are in", async () => {
  mock.store.table("orders").length = 0;
  mock.store.table("cards").length = 0;
  const o = seedOrder({ customer_name: "Ian Munger " }, [{}, { status: "refunded" }, { completed: true }, { tier: "regular" }]);
  const unpaid = seedOrder({ payment_status: "pending" }, [{}]);
  seedOrder({ status: "completed" });
  seedOrder({ status: "cancelled" });
  seedOrder({ status: "in_progress" }, [{ bag_id: "b-old", received_at: "2026-01-02T15:00:00+00:00" }]);
  const before = snapshot();
  const first = (await listed()).body;
  assert.equal(snapshot(), before);
  assert.deepEqual(first.waiting[0], { id: o.id, orderNumber: o.num, customer: "Ian Munger", ordered: "2026-11-20", paid: true, awaitingCards: true,
    cards: [{ id: o.cards[0], name: "Charizard 1" }, { id: o.cards[3], name: "Charizard 4" }] });
  assert.deepEqual([first.waiting.map((w) => [w.orderNumber, w.paid]), first.recent], [[[o.num, true], [unpaid.num, false]], []]);
  assert.equal((await checkIn(o.id, [o.cards[0], o.cards[3]])).status, 200);
  const then = (await listed()).body;
  assert.deepEqual([then.waiting.map((w) => w.orderNumber), then.recent], [[unpaid.num], [{ id: o.id, orderNumber: o.num, customer: "Ian Munger" }]]);
});
