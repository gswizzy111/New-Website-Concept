/**
 * A step changed by hand leaves the slot of another step (owner, Dec 1 2026:
 * "also make it so that if I press change step, it moves from its original
 * step and goes to that. like if It is in slab crack #1 and then i manually
 * move it to humidity press, it moves away from slab crack #1"). The Scan
 * page's "Change step", the step picker (card, bag, Completed pages, Bags
 * board) and the order page's step buttons all go through the server
 * (advanceCards / setCardStage -> lib/intake/tracking/step-slot.ts): a card
 * in a work-station slot whose stage isn't its new step comes out of it (no
 * place, out in hand, as Take out leaves it), with a card_moves 'release'
 * row; a desk, a slot or pile at that step, or its bag keep it. The
 * CRACKED AND WAITING pile is a step since Dec 6 2026 (Cracked and Waiting),
 * so a card moved to another step leaves it like a slot. Pure rules and words first, then the services end to end
 * against the in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { leavesSlotOnStep, stepLeftSlotText } from "@/lib/intake/tracking/places";
import { pickerOutcome } from "@/lib/intake/step-picker";
import { MOVED_SHOW_MS, afterSave, saveCall, startFlow, startSave, tapStep, type FlowState, type SaveOutcome } from "@/components/intake/scan/scan-flow";
import type { LocationRef, StepRelease, TrackCardSummary } from "@/lib/intake/tracking/types";

type Row = Record<string, unknown>;

// ─── Pure: which places a step change leaves ────────────────────────────

const ref = (code: string, name: string, kind: LocationRef["kind"], stage: string | null = null): LocationRef =>
  ({ id: `id-${code}`, code, name, kind, station: kind === "station" ? code.replace(/^LOC-|-\d+$/g, "").toLowerCase() : null, serial: kind === "station" ? 1 : null, stage });
const SLAB = ref("LOC-SLAB-CRACK-01", "SLAB CRACK 01", "station", "Ready for Slab Crack");
const PRESS = ref("LOC-HUMIDITY-PRESS-03", "HUMIDITY PRESS 03", "station", "Humidity Press");
const DESK = ref("LOC-DESK-GAVIN", "DESK GAVIN", "other");
const CRACKED = ref("LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "CRACKED AND WAITING TO BE WORKED ON", "other");
const DRYING = ref("LOC-BOOK-DRYING", "BOOK DRYING", "other");
const BENCH = ref("LOC-BENCH-2", "BENCH 2", "other");
const BOOKS = ref("LOC-BOOKS-FOR-HEAT-PRESS", "BOOKS FOR HEAT PRESS", "other");
const SHELF = ref("LOC-SHELF-20261207", "DUE MON DEC 7", "shelf");
const BOX = ref("LOC-OPEN-BAGS", "OPEN BAGS", "other");

test("leavesSlotOnStep: only a work-station slot (or the CRACKED AND WAITING pile) of another step (SLAB CRACK 01 too, though it holds any number)", () => {
  assert.equal(leavesSlotOnStep(SLAB, "Humidity Press"), true, "the owner's case");
  assert.equal(leavesSlotOnStep(PRESS, "Book"), true);
  assert.equal(leavesSlotOnStep(PRESS, "Humidity Press"), false, "a slot at that step keeps it");
  assert.equal(leavesSlotOnStep(SLAB, "Ready for Slab Crack"), false);
  for (const place of [DESK, BENCH, SHELF, BOX]) assert.equal(leavesSlotOnStep(place, "Humidity Press"), false, place.code);
  // BOOK DRYING (Drying) and BOOKS FOR HEAT PRESS (Heat Press) are steps too (owner, Dec 7 2026)
  assert.equal(leavesSlotOnStep(DRYING, "Heat Press"), true);
  assert.equal(leavesSlotOnStep(DRYING, "Book"), false);
  assert.equal(leavesSlotOnStep(BOOKS, "Clamp Work"), true);
  assert.equal(leavesSlotOnStep(BOOKS, "Heat Press"), false);
  // The CRACKED AND WAITING pile is the Cracked and Waiting step's place (owner, Dec 6 2026)
  assert.equal(leavesSlotOnStep(CRACKED, "Humidity Press"), true);
  assert.equal(leavesSlotOnStep(CRACKED, "Cracked and Waiting"), false);
  assert.equal(leavesSlotOnStep(SLAB, "Cracked and Waiting"), true, "cracked: out of SLAB CRACK 01");
  assert.equal(leavesSlotOnStep(null, "Humidity Press"), false, "in its bag: nothing changes");
});

const rel = (code: string | null, from: LocationRef, stage = "Humidity Press"): StepRelease => ({ cardId: `id-${code}`, code, from, stage });

test("stepLeftSlotText: what staff read (one card, several from one slot, several slots, Drying)", () => {
  assert.equal(stepLeftSlotText([rel("CD-2549-03", SLAB)]), "Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in.");
  assert.equal(stepLeftSlotText([rel("CD-2549-03", PRESS, "Book")]), "Took CD-2549-03 out of HUMIDITY PRESS 03 (now Drying). Scan the DRYING slot to put it in.");
  assert.equal(stepLeftSlotText([rel("CD-2549-01", SLAB), rel("CD-2549-02", SLAB)]),
    "Took CD-2549-01, CD-2549-02 out of SLAB CRACK 01 (now Humidity Press). Scan a HUMIDITY PRESS slot for each to put it in.");
  assert.equal(stepLeftSlotText([rel("CD-2549-01", SLAB, "Clamp Work"), rel("CD-2549-02", PRESS, "Clamp Work")]),
    "Took 2 cards out of their slots (now Clamp Work): CD-2549-01 from SLAB CRACK 01, CD-2549-02 from HUMIDITY PRESS 03. Scan a CLAMP slot for each to put it in.");
  assert.equal(stepLeftSlotText([rel(null, SLAB)]), "Took the card out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in.");
  assert.equal(stepLeftSlotText([]), "");
  // To the pile's step: the pile, not a slot
  assert.equal(stepLeftSlotText([rel("CD-2549-03", SLAB, "Cracked and Waiting")]), "Took CD-2549-03 out of SLAB CRACK 01 (now Cracked and Waiting). Put it in CRACKED AND WAITING TO BE WORKED ON.");
  assert.equal(stepLeftSlotText([rel("CD-2549-01", SLAB, "Cracked and Waiting"), rel("CD-2549-02", SLAB, "Cracked and Waiting")]),
    "Took CD-2549-01, CD-2549-02 out of SLAB CRACK 01 (now Cracked and Waiting). Put them in CRACKED AND WAITING TO BE WORKED ON.");
});

test("the step picker's line (card, bag, Completed pages, Bags board) says where the card went", () => {
  const res = { moved: ["id-CD-2549-03"], newStep: ["id-CD-2549-03"], emailed: true, skipped: [], released: [rel("CD-2549-03", SLAB)] };
  assert.deepEqual(pickerOutcome("Humidity Press", 1, res), {
    tone: "ok",
    text: "Now at Humidity Press. Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in. Customer emailed.",
  });
  // Nothing released: as before
  assert.deepEqual(pickerOutcome("Humidity Press", 1, { moved: ["x"], newStep: [], skipped: [] }).text, "Now at Humidity Press. No customer email: they already heard about this step or a later one.");
  // At the step already, still in the old slot (a retry): out now, said
  assert.equal(pickerOutcome("Humidity Press", 1, { moved: [], skipped: [{ reason: "already_there" }], released: [rel("CD-2549-03", SLAB)] }).text,
    "Already at Humidity Press. Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in.");
});

// ─── Pure: the Scan page's line after "Change step" ─────────────────────

const T0 = Date.parse("2026-12-01T15:00:00Z");
const summary = (over: Partial<TrackCardSummary> = {}): TrackCardSummary => ({
  id: "card-3", code: "CD-2549-03", name: "Charizard", set: "Base Set", year: "1999", number: "4/102", tier: "premium", tierName: "Gold",
  customer: "Maria Reyes", orderNumber: "CD-2549", orderId: "order-1", bagId: "bag", bagCode: "CD-2549-G", dueDate: "2026-12-07",
  stage: "Ready for Slab Crack", stageLabel: "Ready for Slab Crack", round: 1, done: false, refunded: false, awaiting: false, received: true,
  location: SLAB, locatedAt: "2026-12-01T14:00:00Z", bagLocation: null, photoUrl: null, photos: [], photosUrl: "/p", cardUrl: "/c", ...over,
});
const picking = (c: TrackCardSummary): FlowState => ({ ...startFlow(), screen: { kind: "card", card: c, from: null } });
const pickedCard = (s: FlowState) => (s.screen.kind === "card" ? s.screen.card : null);

test("Scan page: Change step out of SLAB CRACK 01 -> 'Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in.', out in hand, until the next scan", () => {
  const s = picking(summary());
  const t = tapStep(s, "Humidity Press", false);
  assert.ok(t.ok);
  if (!t.ok) return;
  const saving = startSave(s, t.save);
  const released: SaveOutcome = { ok: true, stages: { moved: ["card-3"], newStep: ["card-3"], emailed: true, skipped: [], released: [{ cardId: "card-3", code: "CD-2549-03", from: SLAB, stage: "Humidity Press" }] } };
  const after = afterSave(saving, released, T0);
  assert.equal(after.sound, "moved");
  assert.deepEqual([after.state.message?.tone, after.state.message?.title, after.state.message?.sub], [
    "ok", "Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in.", "The customer got an email about the new step.",
  ]);
  assert.equal(after.state.message?.until, undefined, "stays until the next scan");
  assert.deepEqual([pickedCard(after.state)?.id, pickedCard(after.state)?.stage, pickedCard(after.state)?.location, pickedCard(after.state)?.locatedAt],
    ["card-3", "Humidity Press", null, null], "still picked, at Humidity Press, out of the slot");
  // Next: an empty HUMIDITY PRESS slot twice is an assign (no place now)
  const next = saveCall({ kind: "move", card: pickedCard(after.state)!, to: { ...PRESS, desk: false } as never });
  assert.equal(next.route, "assign");

  // Nothing released (a desk, a slot at that step, its bag): the line as before, for 8 s, the place kept
  const kept = afterSave(startSave(picking(summary({ location: DESK })), { kind: "step", card: summary({ location: DESK }), target: "Humidity Press" }),
    { ok: true, stages: { moved: ["card-3"], newStep: [], emailed: false, skipped: [] } }, T0);
  assert.deepEqual([kept.state.message?.title, kept.state.message?.until, pickedCard(kept.state)?.location?.code], ["CD-2549-03 is at Humidity Press now", T0 + MOVED_SHOW_MS, DESK.code]);
});

// ─── Services against the in-memory Supabase ────────────────────────────

let mock: { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let admin: SupabaseClient;
let stages: typeof import("@/lib/intake/stages");
let resolve: typeof import("@/lib/intake/tracking/resolve");
let moves: typeof import("@/lib/intake/tracking/moves");
const sent: { to: unknown; subject: string }[] = [];
const realFetch = globalThis.fetch;

const ORDER = "00000000-0000-4000-8000-0000000e1001";
const BAG = "00000000-0000-4000-8000-0000000e1b01";
const SCANNER = "00000000-0000-4000-8000-0000000e1a01";
const C = (n: number) => `00000000-0000-4000-8000-0000000e1c${String(n).padStart(2, "0")}`;
const P = {
  shelf: "00000000-0000-4000-8000-0000000e1f01",
  slab: "00000000-0000-4000-8000-0000000e1f02",
  press: "00000000-0000-4000-8000-0000000e1f03",
  humidor: "00000000-0000-4000-8000-0000000e1f04",
  desk: "00000000-0000-4000-8000-0000000e1f05",
  cracked: "00000000-0000-4000-8000-0000000e1f06",
  drying: "00000000-0000-4000-8000-0000000e1f07",
};
const at = "2026-12-01T10:00:00+00:00";
const cardSeed = (n: number, over: Row = {}): Row => ({
  id: C(n), order_id: ORDER, card_name: `Charizard ${n}`, card_set: "Base Set", card_year: "1999", card_number: `${n}/102`,
  variation: null, notes: null, photo_urls: [], catalog_image_url: null, tier: null, status: "active",
  completed: false, completed_at: null, current_round: 1, created_at: `2026-11-23T19:00:${String(n).padStart(2, "0")}.000000+00:00`,
  card_seq: n, card_code: `CD-7201-${String(n).padStart(2, "0")}`, bag_id: BAG, received_at: "2026-11-23T19:30:00+00:00", received_by: "gavin",
  awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, refunded_cents: 0, service_ids: [],
  slab_removal_selected: false, pregrade_selected: false, ...over,
});
const place = (id: string, code: string, name: string, kind: string, over: Row = {}): Row => ({
  id, code, name, kind, station: null, serial: null, capacity: null, stage: null, due_date: null, sort: 0, active: true,
  created_at: "2026-11-24T00:00:00+00:00", created_by: "setup", ...over,
});
const eventSeed = (cardId: string, stage: string, createdAt: string): Row => ({
  id: crypto.randomUUID(), order_id: ORDER, event_type: "stage_update", description: `Stage: ${stage} [card:${cardId}]`,
  metadata: { card_id: cardId, stage, round: 1, by: "gavin" }, is_customer_visible: true, created_at: createdAt,
});
const cardRow = (id: string) => mock.store.table("cards").find((c) => c.id === id)!;
const moveRows = () => mock.store.table("card_moves");
const stepOf = (id: string) => mock.store.table("order_events").filter((e) => e.event_type === "stage_update" && (e.metadata as Row).card_id === id).at(-1)?.metadata as Row | undefined;
const tick = () => new Promise((r) => setTimeout(r, 5));

/** What the slot's page and the Places list show: its cards (GET resolve) and its count. */
async function inSlot(code: string): Promise<string[]> {
  const r = await resolve.resolveTrackCode(admin, code);
  assert.ok(r.ok && r.response.kind === "location", JSON.stringify(r));
  return r.ok && r.response.kind === "location" ? r.response.location.cards.map((c) => c.id) : [];
}

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<typeof mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-7201", customer_name: "Maria Reyes", customer_email: "maria@example.com", customer_phone: "555-0100",
        ship_from_address: {}, ship_to_address: {}, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0,
        slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, admin_notes: null,
        status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship", customer_notes: null,
        created_at: "2026-11-23T19:00:00+00:00", updated_at: "2026-11-23T19:00:00+00:00",
      }],
      tier_bags: [{
        id: BAG, order_id: ORDER, tier: "premium", batch: 1, bag_code: "CD-7201-G", received_on: "2026-11-16", due_date: "2026-12-07",
        due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-23T19:30:00+00:00",
        location_id: P.shelf, located_at: "2026-11-23T19:31:00+00:00",
      }],
      // 1, 7: SLAB CRACK 01 (holds any number) at Ready for Slab Crack; 2: HUMIDITY PRESS 03 at Humidor (from before);
      // 3: DESK; 4: CRACKED AND WAITING; 5: BOOK DRYING; 6: in its bag at Humidor; 8: HUMIDOR 02 at Humidor;
      // 9: SLAB CRACK 01 but at Humidity Press already (left there by a step change before this fix)
      cards: [
        cardSeed(1, { location_id: P.slab, located_at: at }),
        cardSeed(2, { location_id: P.press, located_at: at }),
        cardSeed(3, { location_id: P.desk, located_at: at }),
        cardSeed(4, { location_id: P.cracked, located_at: at }),
        cardSeed(5, { location_id: P.drying, located_at: at }),
        cardSeed(6),
        cardSeed(7, { location_id: P.slab, located_at: at }),
        cardSeed(8, { location_id: P.humidor, located_at: at }),
        cardSeed(9, { location_id: P.slab, located_at: at }),
      ],
      order_events: [
        eventSeed(C(1), "Ready for Slab Crack", "2026-12-01T10:00:01.000Z"),
        eventSeed(C(2), "Humidor", "2026-12-01T10:00:02.000Z"),
        eventSeed(C(3), "Humidor", "2026-12-01T10:00:03.000Z"),
        eventSeed(C(4), "Ready for Slab Crack", "2026-12-01T10:00:04.000Z"),
        eventSeed(C(5), "Book", "2026-12-01T10:00:05.000Z"),
        eventSeed(C(6), "Humidor", "2026-12-01T10:00:06.000Z"),
        eventSeed(C(7), "Ready for Slab Crack", "2026-12-01T10:00:07.000Z"),
        eventSeed(C(8), "Humidor", "2026-12-01T10:00:08.000Z"),
        eventSeed(C(9), "Ready for Slab Crack", "2026-12-01T10:00:09.000Z"),
        eventSeed(C(9), "Humidity Press", "2026-12-01T10:00:10.000Z"),
      ],
      locations: [
        place(P.shelf, "LOC-SHELF-20261207", "DUE MON DEC 7", "shelf", { due_date: "2026-12-07", sort: 20261207 }),
        place(P.slab, "LOC-SLAB-CRACK-01", "SLAB CRACK 01", "station", { station: "slab-crack", serial: 1, capacity: 1, stage: "Ready for Slab Crack", sort: 1 }),
        place(P.press, "LOC-HUMIDITY-PRESS-03", "HUMIDITY PRESS 03", "station", { station: "humidity-press", serial: 3, capacity: 1, stage: "Humidity Press", sort: 3 }),
        place(P.humidor, "LOC-HUMIDOR-02", "HUMIDOR 02", "station", { station: "humidor", serial: 2, capacity: 1, stage: "Humidor", sort: 2 }),
        place(P.desk, "LOC-DESK-GAVIN", "DESK GAVIN", "other"),
        place(P.cracked, "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "CRACKED AND WAITING TO BE WORKED ON", "other"),
        place(P.drying, "LOC-BOOK-DRYING", "BOOK DRYING", "other"),
      ],
      card_moves: [],
      tier_bag_due_changes: [],
      restoration_settings: [{ tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 }],
      business_holidays: [],
    },
  });
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: body.to, subject: body.subject });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  stages = await import("@/lib/intake/stages");
  resolve = await import("@/lib/intake/tracking/resolve");
  moves = await import("@/lib/intake/tracking/moves");
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

test("the owner's case (order page step buttons): SLAB CRACK 01 -> Humidity Press takes the card out of SLAB CRACK 01, logged; its other card stays; the email as before; twice is safe", async () => {
  assert.deepEqual((await inSlot("LOC-SLAB-CRACK-01")).sort(), [C(1), C(7), C(9)].sort());
  const mails = sent.length;
  const r = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(1), stage: "Humidity Press", by: "gavin" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.deepEqual([r.changed, r.email, r.emailed], [true, true, true], "the step email rule is unchanged");
  assert.equal(sent.length - mails, 1, "one customer email, as before");
  assert.deepEqual(r.released?.map((x) => [x.cardId, x.code, x.from.code, x.stage]), [[C(1), "CD-7201-01", "LOC-SLAB-CRACK-01", "Humidity Press"]]);
  assert.equal(r.freed, undefined, "SLAB CRACK 01 still holds other cards");
  assert.equal(stepLeftSlotText(r.released!), "Took CD-7201-01 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in.");
  // Out, in hand: no place (as Take out leaves it), at Humidity Press
  assert.deepEqual([cardRow(C(1)).location_id, cardRow(C(1)).located_at, stepOf(C(1))?.stage], [null, null, "Humidity Press"]);
  assert.equal(moveRows().length, 1);
  const m = moveRows()[0];
  assert.deepEqual([m.card_id, m.order_id, m.bag_id, m.from_location_id, m.to_location_id, m.stage_before, m.stage_after, m.action, m.by, m.scanner_id ?? null],
    [C(1), ORDER, BAG, P.slab, null, "Ready for Slab Crack", "Humidity Press", "release", "gavin", null]);
  // SLAB CRACK 01 no longer lists it; the others are still there
  assert.deepEqual((await inSlot("LOC-SLAB-CRACK-01")).sort(), [C(7), C(9)].sort());

  // Again (a double click, a retry): already there, out already: nothing written, no email
  const again = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(1), stage: "Humidity Press", by: "gavin" });
  assert.deepEqual(again, { ok: true, changed: false, email: false, emailed: false });
  assert.deepEqual([moveRows().length, sent.length - mails], [1, 1]);
  await tick();
});

test("a slot at the new step keeps the card (and a re-click moves nothing): HUMIDITY PRESS 03 -> Humidity Press", async () => {
  const rows = moveRows().length;
  const r = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(2), stage: "Humidity Press", by: "gavin" });
  assert.ok(r.ok && r.changed && !r.released && !r.freed, JSON.stringify(r));
  assert.deepEqual([cardRow(C(2)).location_id, stepOf(C(2))?.stage, moveRows().length], [P.press, "Humidity Press", rows]);
  const again = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(2), stage: "Humidity Press", by: "gavin" });
  assert.deepEqual(again, { ok: true, changed: false, email: false, emailed: false });
  assert.deepEqual([cardRow(C(2)).location_id, moveRows().length], [P.press, rows]);
  assert.deepEqual(await inSlot("LOC-HUMIDITY-PRESS-03"), [C(2)]);
  await tick();
});

test("a desk keeps its cards, only the step changes; the CRACKED AND WAITING pile and BOOK DRYING are steps, so their cards leave them (the step picker, several at once)", async () => {
  const rows = moveRows().length;
  const r = await stages.advanceCards(admin, {
    orderId: ORDER, cardIds: [C(3), C(4), C(5)], fromStages: { [C(3)]: "Humidor", [C(4)]: "Ready for Slab Crack", [C(5)]: "Book" }, toStage: "Heat Press", by: "gavin",
  });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.deepEqual(r.moved.map((m) => m.cardId), [C(3), C(4), C(5)]);
  assert.deepEqual(r.released?.map((x) => [x.cardId, x.from.code, x.stage]), [
    [C(4), "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "Heat Press"],
    [C(5), "LOC-BOOK-DRYING", "Heat Press"],
  ]);
  assert.deepEqual(r.freed?.map((l) => l.code).sort(), ["LOC-BOOK-DRYING", "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON"], "each pile's only card left");
  assert.deepEqual([C(3), C(4), C(5)].map((id) => [cardRow(id).location_id, stepOf(id)?.stage]), [[P.desk, "Heat Press"], [null, "Heat Press"], [null, "Heat Press"]]);
  assert.equal(moveRows().length, rows + 2, "one release row for each pile's card");
  await tick();
});

test("a card in its bag: nothing changes but its step (setCardStage and the step picker)", async () => {
  const rows = moveRows().length;
  const r = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(6), stage: "Clamp Work", by: "gavin" });
  assert.ok(r.ok && r.changed && !r.released, JSON.stringify(r));
  const p = await stages.advanceCards(admin, { orderId: ORDER, cardIds: [C(6)], fromStages: { [C(6)]: "Clamp Work" }, toStage: "Final Dry", by: "gavin" });
  assert.ok(p.ok && p.moved.length === 1 && !p.released, JSON.stringify(p));
  assert.deepEqual([cardRow(C(6)).location_id, stepOf(C(6))?.stage, moveRows().length], [null, "Final Dry", rows]);
  await tick();
});

test("the Scan page's Change step (stages route -> advanceCards with the scanner): out of HUMIDOR 02, scanner_id logged, the slot freed; the same request again changes nothing", async () => {
  const s0 = picking(summary({ id: C(8), code: "CD-7201-08", orderId: ORDER, stage: "Humidor", stageLabel: "Humidor", location: { ...ref("LOC-HUMIDOR-02", "HUMIDOR 02", "station", "Humidor"), id: P.humidor } }));
  const t = tapStep(s0, "Clamp Work", false);
  assert.ok(t.ok);
  if (!t.ok) return;
  const call = saveCall(t.save, SCANNER);
  assert.equal(call.route, "stages");
  if (call.route !== "stages") return;
  const run = () => stages.advanceCards(admin, {
    orderId: call.body.orderId, cardIds: call.body.cardIds, fromStages: call.body.fromStages, toStage: call.body.toStage, by: "gavin", scannerId: call.body.scannerId,
  });
  const rows = moveRows().length;
  const r = await run();
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.deepEqual(r.released?.map((x) => [x.cardId, x.from.name, x.stage]), [[C(8), "HUMIDOR 02", "Clamp Work"]]);
  assert.deepEqual(r.freed?.map((l) => l.code), ["LOC-HUMIDOR-02"], "HUMIDOR 02 is empty now");
  assert.equal(cardRow(C(8)).location_id, null);
  assert.equal(moveRows().length, rows + 1);
  const m = moveRows().at(-1)!;
  assert.deepEqual([m.action, m.from_location_id, m.to_location_id, m.stage_before, m.stage_after, m.by, m.scanner_id], ["release", P.humidor, null, "Humidor", "Clamp Work", "gavin", SCANNER]);
  assert.deepEqual(await inSlot("LOC-HUMIDOR-02"), []);

  // What the Scan page shows (the route's answer through afterSave)
  const outcome: SaveOutcome = {
    ok: true,
    stages: { moved: r.moved.map((x) => x.cardId), newStep: r.moved.filter((x) => x.email).map((x) => x.cardId), skipped: r.skipped, emailed: r.emailed, ...(r.released ? { released: r.released } : {}) },
  };
  const shown = afterSave(startSave(s0, t.save), outcome, T0);
  assert.equal(shown.state.message?.title, "Took CD-7201-08 out of HUMIDOR 02 (now Clamp Work). Scan the CLAMP slot to put it in.");
  assert.equal(pickedCard(shown.state)?.location, null);

  // The same request again: already there, nothing written
  const again = await run();
  assert.ok(again.ok && !again.moved.length && again.skipped[0]?.reason === "already_there" && !again.released, JSON.stringify(again));
  assert.equal(moveRows().length, rows + 1);

  // Put back in with the next scans: in a CLAMP slot later, as any assign (the step stays Clamp Work)
  await tick();
});

test("SLAB CRACK 01 holding several cards: each one changed to another step leaves it; the last one frees it", async () => {
  const r = await stages.advanceCards(admin, { orderId: ORDER, cardIds: [C(7)], fromStages: { [C(7)]: "Ready for Slab Crack" }, toStage: "Humidity Press", by: "gavin" });
  assert.ok(r.ok && r.released?.[0]?.cardId === C(7), JSON.stringify(r));
  assert.equal(r.ok && r.freed, undefined, "card 9 is still in it");
  assert.deepEqual(await inSlot("LOC-SLAB-CRACK-01"), [C(9)]);
  await tick();
});

test("a card left in a slot of another step by an earlier step change (before this fix): the same step again takes it out; once only", async () => {
  // Card 9: at Humidity Press, still in SLAB CRACK 01
  const rows = moveRows().length;
  const mails = sent.length;
  const r = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(9), stage: "Humidity Press", by: "gavin" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.deepEqual([r.changed, r.email, r.emailed], [false, false, false], "no step event, no email");
  assert.deepEqual(r.released?.map((x) => [x.cardId, x.from.code]), [[C(9), "LOC-SLAB-CRACK-01"]]);
  assert.deepEqual(r.freed?.map((l) => l.code), ["LOC-SLAB-CRACK-01"], "the last card out frees it");
  assert.deepEqual([cardRow(C(9)).location_id, moveRows().length, sent.length], [null, rows + 1, mails]);
  const m = moveRows().at(-1)!;
  assert.deepEqual([m.action, m.stage_before, m.stage_after], ["release", "Humidity Press", "Humidity Press"]);
  // Twice: nothing more
  const again = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(9), stage: "Humidity Press", by: "gavin" });
  assert.deepEqual(again, { ok: true, changed: false, email: false, emailed: false });
  assert.equal(moveRows().length, rows + 1);
  assert.deepEqual(await inSlot("LOC-SLAB-CRACK-01"), []);
  await tick();
});

test("a card another phone moved meanwhile is left where it is now (the release only takes it from the slot it was read in)", async () => {
  // Card 2 is in HUMIDITY PRESS 03 at Humidity Press; read there, then moved to the desk before the release
  const { readCardSpots, leaveOtherStations } = await import("@/lib/intake/tracking/step-slot");
  const spots = await readCardSpots(admin, [C(2)]);
  assert.equal(spots[0]?.place?.code, "LOC-HUMIDITY-PRESS-03");
  const onDesk = await moves.assignCards(admin, { locationCode: "LOC-DESK-GAVIN", cardIds: [C(2)], by: "pat" });
  assert.ok(onDesk.ok && cardRow(C(2)).location_id === P.desk, JSON.stringify(onDesk));
  const rows = moveRows().length;
  const left = await leaveOtherStations(admin, { spots, cards: [{ id: C(2), stageBefore: "Humidity Press", stageAfter: "Book" }], by: "gavin" });
  assert.deepEqual(left, { ok: true, released: [], freed: [] });
  assert.deepEqual([cardRow(C(2)).location_id, moveRows().length], [P.desk, rows]);
});

test("into the CRACKED AND WAITING pile by hand (the order page's and Scan page's Cracked & waiting): in the pile, at Cracked and Waiting; out of it again on the next step", async () => {
  // Card 9 is out in hand at Humidity Press (it reached Humidity Press: going back to the pile's step is staff only, no email)
  const mails = sent.length;
  const rows = moveRows().length;
  const r = await moves.assignCards(admin, { locationCode: "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", cardIds: [C(9)], by: "gavin" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.match(r.message, /^In CRACKED AND WAITING TO BE WORKED ON\. Step: Cracked and Waiting\./);
  assert.deepEqual([cardRow(C(9)).location_id, stepOf(C(9))?.stage, sent.length - mails, moveRows().length], [P.cracked, "Cracked and Waiting", 0, rows + 1]);
  const m = moveRows().at(-1)!;
  assert.deepEqual([m.to_location_id, m.stage_before, m.stage_after], [P.cracked, "Humidity Press", "Cracked and Waiting"]);
  const ev = mock.store.table("order_events").filter((e) => e.event_type === "stage_update").at(-1)!;
  assert.equal(ev.is_customer_visible, true, "going back shows on the customer's page (no email)");
  // Its next step by hand takes it out of the pile, like a slot
  const next = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(9), stage: "Humidor", by: "gavin" });
  assert.ok(next.ok && next.released?.[0]?.from.code === "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", JSON.stringify(next));
  assert.equal(cardRow(C(9)).location_id, null);
  await tick();
});
