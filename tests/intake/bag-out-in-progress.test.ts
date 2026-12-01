/**
 * A card out of its bag makes the order In Progress (lib/intake/order-start.ts,
 * owner Dec 1 2026: "when I take a card out of the bag and move it to
 * somewhere, it gets marked as in progress"). The tracking moves (Scan page,
 * the bag page's move to the desk, the Desk page's Put in holder) change a
 * Cards Received order to In Progress through setOrderStatus, exactly as the
 * status button: the 'Status updated to: In Progress' event and the customer's
 * status email, once. Run against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs); Resend's API calls are caught at
 * fetch, so nothing is sent.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { orderStartNotes } from "@/lib/intake/tracking/bag-home";
import { outcomeOf } from "@/app/admin/receiving/desk/_lib/outcome";
import { startNotes } from "@/app/admin/receiving/open/[code]/_lib/view";
import { afterSave, panelOf, startFlow, startSave } from "@/components/intake/scan/scan-flow";
import type { LocationRef, TrackActionResponse, TrackCardSummary } from "@/lib/intake/tracking/types";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let admin: SupabaseClient;
let svc: {
  start: typeof import("@/lib/intake/order-start");
  moves: typeof import("@/lib/intake/tracking/moves");
};
const sent: { to: string; subject: string; html: string }[] = [];
const realFetch = globalThis.fetch;

const IN_PROGRESS_SUBJECT = "Update on your order — In Progress";
const KEY = "service-role-test-key";
const T = "2026-11-24T00:00:00+00:00";
const placeRow = (n: number, code: string, name: string, kind: string, over: Row = {}): Row => ({
  id: `00000000-0000-4000-8000-0000000c${String(n).padStart(4, "0")}`, code, name, kind, station: null, serial: null, capacity: null,
  stage: null, sort: n, active: true, created_at: T, ...over,
});
const PLACES = {
  desk: placeRow(1, "LOC-DESK", "DESK", "other"),
  clamp7: placeRow(2, "LOC-CLAMP-07", "CLAMP 07", "station", { station: "clamp", serial: 7, capacity: 1, stage: "Clamp Work" }),
  clamp8: placeRow(3, "LOC-CLAMP-08", "CLAMP 08", "station", { station: "clamp", serial: 8, capacity: 1, stage: "Clamp Work" }),
  clamp9: placeRow(7, "LOC-CLAMP-09", "CLAMP 09", "station", { station: "clamp", serial: 9, capacity: 1, stage: "Clamp Work" }),
  cracked: placeRow(4, "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "CRACKED AND WAITING TO BE WORKED ON", "other"),
  shelf: placeRow(5, "LOC-SHELF-20261207", "DUE MON DEC 7", "shelf", { due_date: "2026-12-07" }),
  done: placeRow(6, "LOC-DONE", "Done", "done"),
};

let seq = 0;
type Seeded = { id: string; num: string; email: string; cards: string[] };
/** An order (Cards Received unless `over` says otherwise) with received cards in their bag (no place). */
function seedOrder(over: Row = {}, cardsOver: Row[] = [{}, {}]): Seeded {
  seq++;
  const id = `00000000-0000-4000-8000-0000000d${String(seq).padStart(4, "0")}`;
  const bagId = `00000000-0000-4000-8000-0000000e${String(seq).padStart(4, "0")}`;
  const num = `CD-${7000 + seq}`;
  const email = `pat${seq}@example.com`;
  mock.store.table("orders").push({
    id, order_number: num, customer_name: "Pat Collector", customer_email: email, customer_phone: "555-0100",
    ship_from_address: {}, ship_to_address: {}, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0,
    slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, admin_notes: null,
    status: "received", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
    created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00", ...over,
  });
  mock.store.table("tier_bags").push({
    id: bagId, order_id: id, tier: "premium", batch: 1, bag_code: `${num}-G`, received_on: "2026-11-21", due_date: "2026-12-07",
    due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-21T15:00:00+00:00", location_id: null, located_at: null,
  });
  const cards = cardsOver.map((c, i) => {
    const cid = `00000000-0000-4000-8000-0000000f${String(seq).padStart(2, "0")}${String(i + 1).padStart(2, "0")}`;
    mock.store.table("cards").push({
      id: cid, order_id: id, card_name: `Charizard ${i + 1}`, card_set: "Base Set", card_year: "1999", card_number: `${i + 1}/102`,
      variation: null, notes: null, photo_urls: [], catalog_image_url: null, tier: null, status: "active",
      completed: false, completed_at: null, current_round: 1, created_at: `2026-11-20T15:00:0${i}.000000+00:00`,
      card_seq: i + 1, card_code: `${num}-${String(i + 1).padStart(2, "0")}`, bag_id: bagId,
      received_at: "2026-11-21T15:00:00+00:00", received_by: "gavin", awaiting_arrival: false, receiving_photo_urls: [],
      location_id: null, located_at: null, refunded_cents: 0, service_ids: [], slab_removal_selected: false, pregrade_selected: false,
      ...c,
    });
    return cid;
  });
  return { id, num, email, cards };
}

const orderRow = (id: string) => mock.store.table("orders").find((o) => o.id === id)!;
const cardRow = (id: string) => mock.store.table("cards").find((c) => c.id === id)!;
const eventsOf = (id: string) => mock.store.table("order_events").filter((e) => e.order_id === id);
const statusEvents = (id: string) => eventsOf(id).filter((e) => e.event_type === "status_updated");
const startEvents = (id: string) => eventsOf(id).filter((e) => e.event_type === "order_auto_started");
const statusMail = (o: Seeded) => sent.filter((m) => m.to === o.email && m.subject === IN_PROGRESS_SUBJECT);
const placeId = (p: Row) => p.id as string;

/** The bag page / Scan page move out of the bag: assign with fromBag. */
const outOfBag = (o: Seeded, cardIds: string[], place: Row, client: SupabaseClient = admin, by = "gavin") =>
  svc.moves.assignCards(client, { locationCode: place.code as string, cardIds, fromBag: true, by });

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [], cards: [], order_events: [], tier_bags: [], card_moves: [],
      locations: Object.values(PLACES),
      restoration_settings: [{ tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 }],
      business_holidays: [],
    },
  });
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: Array.isArray(body.to) ? body.to[0] : body.to, subject: body.subject, html: body.html });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, KEY, { auth: { persistSession: false } });
  svc = {
    start: await import("@/lib/intake/order-start"),
    moves: await import("@/lib/intake/tracking/moves"),
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── The rule (pure) ────────────────────────────────────────────────────

test("which moves start an order: into a desk, holder or card place, a Cards Received order that isn't refunded, once per order", () => {
  const { ordersToStart } = svc.start;
  const orders = new Map([
    ["o1", { id: "o1", order_number: "CD-2549", status: "received", payment_status: "paid" }],
    ["o2", { id: "o2", order_number: "CD-2550", status: "in_progress", payment_status: "paid" }],
    ["o3", { id: "o3", order_number: "CD-2551", status: "cancelled", payment_status: "refunded" }],
    ["o4", { id: "o4", order_number: "CD-2552", status: "received", payment_status: "refunded" }],
    ["o5", { id: "o5", order_number: "CD-2553", status: "completed", payment_status: "paid" }],
    ["o6", { id: "o6", order_number: "CD-2554", status: "awaiting_cards", payment_status: "paid" }],
  ]);
  const move = (cardId: string, orderId: string, locationChanges = true) => ({ cardId, orderId, locationChanges });
  const all = [move("c1", "o1"), move("c2", "o1"), move("c3", "o2"), move("c4", "o3"), move("c5", "o4"), move("c6", "o5"), move("c7", "o6")];
  const into = (code: string, kind: LocationRef["kind"]) => ordersToStart({ code, kind }, all, orders);
  // A desk, a work-station slot, CRACKED AND WAITING, BOOK DRYING: Cards Received only, each order once with its first card
  for (const [code, kind] of [["LOC-DESK", "other"], ["LOC-CLAMP-07", "station"], ["LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "other"], ["LOC-BOOK-DRYING", "other"]] as const) {
    assert.deepEqual(into(code, kind), [{ orderId: "o1", orderNumber: "CD-2549", cardId: "c1" }], code);
  }
  // Bag places, Done and Take out (no place) start nothing
  assert.deepEqual(into("LOC-SHELF-20261207", "shelf"), []);
  assert.deepEqual(into("LOC-OPEN-BAGS", "other"), []);
  assert.deepEqual(into("LOC-SHIP", "shipping"), []);
  assert.deepEqual(into("LOC-DONE", "done"), []);
  assert.deepEqual(ordersToStart(null, all, orders), []);
  // A card already there (no change of place): nothing
  assert.deepEqual(ordersToStart({ code: "LOC-DESK", kind: "other" }, [move("c1", "o1", false)], orders), []);
  // Only Cards Received: the database has no other "not started" status (awaiting_restoration is refused by orders_status_check)
  assert.deepEqual([...svc.start.START_FROM], ["received"]);

  // The words, and the lines the pages show (green when started, amber when it couldn't be, nothing otherwise)
  assert.equal(svc.start.startedText("CD-2549"), "CD-2549 is now In Progress.");
  assert.equal(svc.start.startFailedText("CD-2549", "database is down"), "CD-2549 couldn't be marked In Progress (database is down). Change its status on the order page.");
  assert.deepEqual(orderStartNotes([
    { started: true, message: "CD-2549 is now In Progress." },
    { started: true, message: "CD-2549 is now In Progress." },
    { started: false, message: "CD-2550 couldn't be marked In Progress (x). Change its status on the order page." },
    { started: false },
    null,
  ]), [
    { tone: "ok", text: "CD-2549 is now In Progress." },
    { tone: "warn", text: "CD-2550 couldn't be marked In Progress (x). Change its status on the order page." },
  ]);
  assert.deepEqual(orderStartNotes(undefined), []);
});

// ─── Moves ──────────────────────────────────────────────────────────────

test("received → In Progress on the first card out of its bag: the status button's event and email, once, and the line", async () => {
  const o = seedOrder({}, [{}, {}, {}]);
  const res = await outOfBag(o, [o.cards[0]], PLACES.desk);
  assert.ok(res.ok, JSON.stringify(res));
  if (!res.ok) return;
  // The move itself
  assert.equal(cardRow(o.cards[0]).location_id, placeId(PLACES.desk));
  assert.equal(res.results[0].ok, true);
  assert.equal(mock.store.table("card_moves").filter((m) => m.card_id === o.cards[0]).length, 1);
  // The order
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.deepEqual(statusEvents(o.id).map((e) => [e.description, e.is_customer_visible]), [["Status updated to: In Progress", true]]);
  const mails = statusMail(o);
  assert.equal(mails.length, 1, "the usual In Progress email, once");
  assert.match(mails[0].html, /Your cards are now being worked on by our team\./);
  // Why: one staff-only line
  assert.deepEqual(startEvents(o.id).map((e) => [e.description, e.is_customer_visible, (e.metadata as Row).by]),
    [[`Order In Progress automatically: ${o.num}-01 moved to DESK by gavin.`, false, "gavin"]]);
  // The answer
  assert.deepEqual(res.orderStarts, [{ orderId: o.id, orderNumber: o.num, started: true, emailed: true, message: `${o.num} is now In Progress.` }]);

  // The pages say it in one line: the Desk page, the bag page, the Scan page
  assert.deepEqual(outcomeOf(res).orderNotes, [{ tone: "ok", text: `${o.num} is now In Progress.` }]);
  assert.deepEqual(startNotes([{ ok: true, results: res.results, orderStarts: res.orderStarts }]), [{ tone: "ok", text: `${o.num} is now In Progress.` }]);
  const DESK: LocationRef = { id: placeId(PLACES.desk), code: "LOC-DESK", name: "DESK", kind: "other", station: null, serial: null, stage: null };
  const card = { id: o.cards[0], code: `${o.num}-01`, name: "Charizard 1", orderId: o.id, orderNumber: o.num, location: null, stage: null, stageLabel: "Not started" } as TrackCardSummary;
  const saving = startSave({ ...startFlow(), screen: { kind: "card", card, from: null } }, { kind: "move", card, to: { code: "LOC-DESK", name: "DESK", kind: "other", desk: true } });
  const shown = afterSave(saving, { ok: true, res: { ...(res as TrackActionResponse), location: DESK } }, Date.parse("2026-12-01T15:00:00Z"));
  const panel = panelOf(shown.state);
  assert.equal(panel.kind, "message");
  if (panel.kind === "message") assert.deepEqual(panel.message.lines, [{ tone: "ok", text: `${o.num} is now In Progress.` }]);
});

test("a second move changes nothing: the same card on to a holder, another card out of the bag, the same request again", async () => {
  const o = seedOrder({}, [{}, {}, {}]);
  const first = await outOfBag(o, [o.cards[0]], PLACES.desk);
  assert.ok(first.ok && first.orderStarts?.[0]?.started);
  const events = eventsOf(o.id).filter((e) => e.event_type !== "stage_update").length;

  // From the desk to a work-station slot (the Desk page's Put in holder, the Scan page's move)
  const onward = await svc.moves.moveSlot(admin, { fromCode: "LOC-DESK", toCode: "LOC-CLAMP-07", cardIds: [o.cards[0]], by: "gavin" });
  assert.ok(onward.ok, JSON.stringify(onward));
  if (!onward.ok) return;
  assert.equal(cardRow(o.cards[0]).location_id, placeId(PLACES.clamp7));
  assert.equal(onward.orderStarts, undefined);
  // Another card of the order out of its bag
  const second = await outOfBag(o, [o.cards[1]], PLACES.cracked);
  assert.ok(second.ok);
  if (!second.ok) return;
  assert.equal(cardRow(o.cards[1]).location_id, placeId(PLACES.cracked));
  assert.equal(second.orderStarts, undefined);
  // The same request sent again (the card is on the desk already: nothing moves)
  const again = await outOfBag(o, [o.cards[2]], PLACES.desk);
  const repeat = await outOfBag(o, [o.cards[2]], PLACES.desk);
  assert.ok(again.ok && again.orderStarts === undefined);
  assert.equal(repeat.ok, false, "not in its bag any more");

  assert.equal(orderRow(o.id).status, "in_progress");
  assert.equal(statusEvents(o.id).length, 1);
  assert.equal(startEvents(o.id).length, 1);
  assert.equal(eventsOf(o.id).filter((e) => e.event_type !== "stage_update").length, events, "no new status or staff line");
  assert.equal(statusMail(o).length, 1);
});

test("already In Progress, Completed, Shipped Back, Delivered or Awaiting Cards: the move happens, the status stays", async () => {
  for (const status of ["in_progress", "completed", "shipped_back", "delivered", "awaiting_cards"]) {
    const o = seedOrder({ status });
    const res = await outOfBag(o, [o.cards[0]], PLACES.desk);
    assert.ok(res.ok, `${status}: ${JSON.stringify(res)}`);
    if (!res.ok) continue;
    assert.equal(res.results[0].ok, true, status);
    assert.equal(cardRow(o.cards[0]).location_id, placeId(PLACES.desk), status);
    assert.equal(orderRow(o.id).status, status, `${status}: never moved backwards or forwards`);
    assert.equal(statusEvents(o.id).length, 0, status);
    assert.equal(startEvents(o.id).length, 0, status);
    assert.equal(statusMail(o).length, 0, status);
    assert.equal(res.orderStarts, undefined, status);
    assert.equal(outcomeOf(res).orderNotes, undefined, status);
  }
});

test("cancelled, or Cards Received with the payment refunded: unchanged", async () => {
  for (const over of [{ status: "cancelled", payment_status: "refunded" }, { status: "cancelled", payment_status: "paid" }, { status: "received", payment_status: "refunded" }]) {
    const o = seedOrder(over);
    const res = await outOfBag(o, [o.cards[0]], PLACES.desk);
    assert.ok(res.ok);
    if (!res.ok) continue;
    assert.equal(orderRow(o.id).status, over.status, JSON.stringify(over));
    assert.equal(statusEvents(o.id).length, 0);
    assert.equal(startEvents(o.id).length, 0);
    assert.equal(statusMail(o).length, 0);
    assert.equal(res.orderStarts, undefined);
  }
});

test("a bag place starts nothing: Receiving putting the cards on their due-date shelf", async () => {
  const o = seedOrder();
  const res = await svc.moves.placeCards(admin, { locationId: placeId(PLACES.shelf), cardIds: o.cards, action: "receive", by: "gavin" });
  assert.ok(res.ok, JSON.stringify(res));
  if (!res.ok) return;
  assert.equal(cardRow(o.cards[0]).location_id, placeId(PLACES.shelf));
  assert.equal(orderRow(o.id).status, "received");
  assert.equal(statusEvents(o.id).length, 0);
  assert.equal(res.orderStarts, undefined);
  // Then out of the bag on the shelf to a holder: started
  const out = await outOfBag(o, [o.cards[0]], PLACES.clamp8);
  assert.ok(out.ok && out.orderStarts?.[0]?.started);
  assert.equal(orderRow(o.id).status, "in_progress");
});

test("the status update fails: the move still succeeds, nothing is written for the order, and the line says so", async () => {
  const o = seedOrder();
  // A client whose order updates fail (the database refuses them); everything else works
  const failing = createClient(mock.url, KEY, {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if ((init?.method ?? "GET").toUpperCase() === "PATCH" && new URL(url).pathname === "/rest/v1/orders") {
          return new Response(JSON.stringify({ code: "XX000", message: "database is down", details: null, hint: null }), { status: 500, headers: { "Content-Type": "application/json" } });
        }
        return globalThis.fetch(input, init);
      }) as typeof fetch,
    },
  });
  const quiet = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => void logged.push(args);
  let res: Awaited<ReturnType<typeof outOfBag>>;
  try {
    res = await outOfBag(o, [o.cards[0]], PLACES.desk, failing);
  } finally {
    console.error = quiet;
  }
  assert.ok(res.ok, JSON.stringify(res));
  if (!res.ok) return;
  // The move is saved
  assert.equal(res.results[0].ok, true);
  assert.equal(cardRow(o.cards[0]).location_id, placeId(PLACES.desk));
  assert.equal(mock.store.table("card_moves").filter((m) => m.card_id === o.cards[0]).length, 1);
  // The order isn't, and the answer says so (logged too)
  assert.equal(orderRow(o.id).status, "received");
  assert.equal(statusEvents(o.id).length, 0);
  assert.equal(startEvents(o.id).length, 0);
  assert.equal(statusMail(o).length, 0);
  assert.deepEqual(res.orderStarts, [{
    orderId: o.id, orderNumber: o.num, started: false, emailed: false, reason: "failed", error: "database is down",
    message: `${o.num} couldn't be marked In Progress (database is down). Change its status on the order page.`,
  }]);
  assert.ok(logged.some((args) => String(args[0]).includes("order In Progress on move failed")));
  assert.deepEqual(outcomeOf(res).orderNotes, [{ tone: "warn", text: `${o.num} couldn't be marked In Progress (database is down). Change its status on the order page.` }]);

  // The next move (the card on to a holder) tries again, and starts it
  const next = await svc.moves.moveSlot(admin, { fromCode: "LOC-DESK", toCode: "LOC-CLAMP-09", cardIds: [o.cards[0]], by: "gavin" });
  assert.ok(next.ok && next.orderStarts?.[0]?.started, JSON.stringify(next));
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.equal(statusEvents(o.id).length, 1);
  assert.equal(statusMail(o).length, 1);
});

test("the history line is written once: two phones taking cards of the same order out at the same moment", async () => {
  const o = seedOrder({}, [{}, {}, {}]);
  const [a, b] = await Promise.all([outOfBag(o, [o.cards[0]], PLACES.desk, admin, "gavin"), outOfBag(o, [o.cards[1]], PLACES.cracked, admin, "sam")]);
  assert.ok(a.ok && b.ok);
  if (!a.ok || !b.ok) return;
  assert.equal(cardRow(o.cards[0]).location_id, placeId(PLACES.desk));
  assert.equal(cardRow(o.cards[1]).location_id, placeId(PLACES.cracked));
  // One of them started it; the other found it started (or not Cards Received any more): no second line or email
  const starts = [...(a.orderStarts ?? []), ...(b.orderStarts ?? [])];
  assert.equal(starts.filter((s) => s.started).length, 1, JSON.stringify(starts));
  assert.ok(starts.filter((s) => !s.started).every((s) => s.reason === "taken" && !s.message));
  assert.equal(orderRow(o.id).status, "in_progress");
  assert.deepEqual(statusEvents(o.id).map((e) => e.description), ["Status updated to: In Progress"]);
  assert.equal(startEvents(o.id).length, 1);
  assert.equal(statusMail(o).length, 1);

  // And again later: still once
  assert.ok((await outOfBag(o, [o.cards[2]], PLACES.desk)).ok);
  assert.equal(statusEvents(o.id).length, 1);
  assert.equal(statusMail(o).length, 1);
});
