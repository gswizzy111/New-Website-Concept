/**
 * A done card is Done, at no step and in no holder (owner, Nov 28 2026: "when
 * I mark a card as done it ends up sitting in the in clamps but its done.
 * When a card is marked as done, mark it as done and remove it from any of
 * the steps"). The order page showed a done card's last step ("Clamp Work")
 * highlighted, because it read the newest stage event and ignored
 * cards.completed. Now one rule (currentStepOf / currentStepsOf in
 * lib/intake/stage-plan.ts) is what every view reads; every way to mark a
 * card done takes it out of its holder or desk; a done card is given no step
 * and goes in no holder; un-doing a card shows its last step again.
 * Pure rules first, then the services end to end against the in-memory
 * Supabase stand-in (tests/intake/harness/mock-supabase.mjs).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  DONE_NO_STEP_TEXT, cardStageState, currentStepOf, currentStepsOf, doneCardPlaceText, stageGroups,
} from "@/lib/intake/stage-plan";
import { DONE_TARGET, pickerChips, pickerRequest } from "@/lib/intake/step-picker";
import { planCards, type PlanCard, type PlanLocation } from "@/lib/intake/tracking/move-plan";
import { afterLookup, startFlow, type FlowState } from "@/components/intake/scan/scan-flow";
import { doneRefusal } from "@/components/intake/scan/flow-text";
import type { StageEventRow } from "@/lib/intake/types";
import type { LocationRef, TrackCardSummary, TrackSlotSummary } from "@/lib/intake/tracking/types";

type Row = Record<string, unknown>;

// ─── Pure: the one rule ─────────────────────────────────────────────────

const stageEv = (cardId: string, stage: string, at: string, round = 1): StageEventRow => ({
  event_type: "stage_update", description: `Stage: ${stage} [card:${cardId}]`, metadata: { card_id: cardId, stage, round }, created_at: at,
});
// Newest first, as every loader reads them
const EVENTS: StageEventRow[] = [
  stageEv("b", "Heat Press", "2026-11-27T12:00:00Z"),
  stageEv("a", "Clamp Work", "2026-11-27T11:00:00Z"),
  stageEv("a", "Humidor", "2026-11-27T10:00:00Z"),
  stageEv("c", "Final Dry", "2026-11-26T10:00:00Z"),
];

test("currentStepOf: a done card is at no step, whatever its newest stage event says; un-done, its last step is back", () => {
  assert.equal(currentStepOf({ id: "a", completed: false }, EVENTS), "Clamp Work");
  assert.equal(currentStepOf({ id: "a", completed: true }, EVENTS), null, "done: never Clamp Work");
  assert.equal(currentStepOf({ id: "a", completed: null, current_round: 1 }, EVENTS), "Clamp Work", "null is not done");
  assert.equal(currentStepOf({ id: "a", completed: false, current_round: 2 }, EVENTS), null, "a new round with no step yet");
  assert.equal(currentStepOf({ id: "z", completed: false }, EVENTS), null, "not started");
});

test("currentStepsOf (the order page, the support page): done cards are left out, so no view finds a step for them", () => {
  const cards = [
    { id: "a", completed: true, current_round: 1 },
    { id: "b", completed: false, current_round: 1 },
    { id: "c", completed: false, current_round: 2 },
    { id: "d", completed: false, current_round: null },
  ];
  assert.deepEqual(currentStepsOf(cards, EVENTS), { b: "Heat Press" });
  // Un-done (toggled back): its last step shows again
  assert.deepEqual(currentStepsOf([{ id: "a", completed: false }], EVENTS), { a: "Clamp Work" });
  assert.deepEqual(currentStepsOf([], EVENTS), {});
});

test("cardStageState (Receiving, bag, card, photos pages, Scan page, Desk, Bags board) follows the same rule", () => {
  const done = cardStageState({ id: "a", completed: true, completed_at: "2026-11-27T13:00:00Z", current_round: 1 }, EVENTS);
  assert.deepEqual([done.current, done.currentLabel, done.currentIndex, done.next, done.remainingStages], [null, "Done", 8, null, []]);
  const undone = cardStageState({ id: "a", completed: false, current_round: 1 }, EVENTS);
  assert.deepEqual([undone.current, undone.currentLabel, undone.currentIndex], ["Clamp Work", "Clamp Work", 5]);

  // Grouped by step (a bag's "Cards by step"): the done card counts under Done only, never under Clamp Work
  const groups = stageGroups([
    { id: "a", refunded: false, stage: done },
    { id: "e", refunded: false, stage: cardStageState({ id: "e", completed: false }, [stageEv("e", "Clamp Work", "2026-11-27T12:30:00Z")]) },
  ]);
  assert.deepEqual(groups.map((g) => [g.key, g.cardIds]), [["Clamp Work", ["e"]], ["done", ["a"]]]);

  // The step picker: the done card isn't at Clamp Work and gets no step (only the existing next-round path)
  const chips = pickerChips([{ id: "a", current: done.current, completed: true }, { id: "e", current: "Clamp Work" }]);
  assert.deepEqual(chips.filter((c) => c.count).map((c) => [c.target, c.count]), [["Clamp Work", 1], [DONE_TARGET, 1]]);
  assert.deepEqual(pickerRequest("o", [{ id: "a", current: null, completed: true }], "Final Dry"), null, "no step for a done card");
});

// ─── Pure: a done card goes in no holder ────────────────────────────────

const LOC = (id: string, code: string, name: string, kind: PlanLocation["kind"], stage: string | null = null): PlanLocation => ({ id, code, name, kind, stage });
const CLAMP = LOC("clamp-1", "LOC-CLAMP-01", "CLAMP 01", "station", "Clamp Work");
const DESK = LOC("desk", "LOC-DESK", "DESK", "other");
const BENCH = LOC("bench", "LOC-BENCH-2", "BENCH 2", "other");
const DONE_PLACE = LOC("done", "LOC-DONE", "Done", "done");
const SHELF = LOC("shelf", "LOC-SHELF-20261207", "DUE MON DEC 7", "shelf");
const BOX = LOC("box", "LOC-OPEN-BAGS", "OPEN BAGS", "other");
const SHIP = LOC("ship", "LOC-SHIP", "Shipping", "shipping");
const pc = (id: string, over: Partial<PlanCard> = {}): PlanCard => ({
  id, code: `CD-7101-${id.slice(-2)}`, name: `Card ${id}`, orderId: "o", bagId: "bag", locationId: null,
  refunded: false, received: true, completed: false, current: null, round: 1, ...over,
});

test("planCards: a done card is refused for a holder, a desk or any other card place; its bag's places still take it", () => {
  const done = pc("c01", { completed: true });
  for (const target of [CLAMP, DESK, BENCH]) {
    for (const action of ["assign", "move"] as const) {
      const plan = planCards({ action, target, cardIds: [done.id], cards: [done] });
      assert.deepEqual(plan.moves, [], `${action} ${target.code}`);
      assert.deepEqual(plan.results.map((r) => [r.ok, r.changed, r.message]), [[false, false, doneCardPlaceText("CD-7101-01")]], `${action} ${target.code}`);
      assert.equal(plan.message, doneCardPlaceText("CD-7101-01"));
    }
  }
  assert.equal(doneCardPlaceText("CD-7101-01"), "CD-7101-01 is done: it goes back in its bag, not in a holder or on a desk. To work on it again, un-mark Done on its order page or start the next round.");
  // With others: they move, the done one is named
  const mixed = planCards({ action: "assign", target: DESK, cardIds: ["c01", "c02"], cards: [done, pc("c02", { current: "Humidor" })] });
  assert.deepEqual(mixed.moves.map((m) => m.cardId), ["c02"]);
  assert.equal(mixed.message, "1 card in DESK. Not moved: 1 done.");
  // A bag's place (shelf, Open bags box, Ready to ship bin) is where a done card is anyway: allowed, no step
  for (const target of [SHELF, BOX, SHIP]) {
    const plan = planCards({ action: "assign", target, cardIds: [done.id], cards: [done] });
    assert.deepEqual(plan.moves.map((m) => [m.toLocationId, m.stageEvent, m.complete, m.stageAfter]), [[target.id, null, false, "done"]], target.code);
  }
  // A done card recorded in that holder already (from before): nothing to do, no step
  const there = planCards({ action: "assign", target: CLAMP, cardIds: ["c01"], cards: [pc("c01", { completed: true, locationId: CLAMP.id })] });
  assert.deepEqual([there.moves, there.results[0].ok, there.results[0].message], [[], true, "Already in CLAMP 01."]);
  // Take out still frees a holder a done card is recorded in
  const out = planCards({ action: "release", target: null, cardIds: ["c01"], cards: [pc("c01", { completed: true, locationId: CLAMP.id })] });
  assert.deepEqual(out.moves.map((m) => [m.fromLocationId, m.toLocationId]), [[CLAMP.id, null]]);
});

test("planCards: the Done place is a Done like every other: marked done and back in its bag, never kept there", () => {
  const plan = planCards({ action: "assign", target: DONE_PLACE, cardIds: ["c01"], cards: [pc("c01", { current: "Clamp Work", locationId: CLAMP.id })] });
  assert.deepEqual(plan.moves.map((m) => [m.complete, m.fromLocationId, m.toLocationId, m.stageBefore, m.stageAfter, m.action]), [
    [true, CLAMP.id, null, "Clamp Work", "done", "done"],
  ]);
  assert.equal(plan.message, "Done.");
});

// ─── Pure: the Scan page refuses before asking ──────────────────────────

const ref = (code: string, name: string, kind: LocationRef["kind"], stage: string | null = null): LocationRef =>
  ({ id: `id-${code}`, code, name, kind, station: kind === "station" ? "clamp" : null, serial: null, stage });
const R_CLAMP = ref("LOC-CLAMP-07", "CLAMP 07", "station", "Clamp Work");
const R_DESK = ref("LOC-DESK", "DESK", "other");
const R_DONE = ref("LOC-DONE", "Done", "done");
const summary = (over: Partial<TrackCardSummary> = {}): TrackCardSummary => ({
  id: "card-1", code: "CD-7101-01", name: "Charizard", set: "Base Set", year: "1999", number: "4/102", tier: "premium", tierName: "Gold",
  customer: "Maria Reyes", orderNumber: "CD-7101", orderId: "o", bagId: "bag", bagCode: "CD-7101-G", dueDate: "2026-12-07",
  stage: null, stageLabel: "Done", round: 1, done: true, refunded: false, awaiting: false, received: true,
  location: null, locatedAt: null, bagLocation: null, photoUrl: null, photos: [], photosUrl: "/p", cardUrl: "/c", ...over,
});
const spot = (loc: LocationRef, cards: TrackCardSummary[] = []): TrackSlotSummary => ({
  ...loc, stationName: null, capacity: loc.kind === "station" ? 1 : null, stageLabel: loc.stage, dueDate: null, sort: 0, active: true,
  createdAt: "2026-11-24T00:00:00Z", createdBy: null, qrUrl: `HTTPS://THECARDDOC1.COM/Q/${loc.code}`,
  cardCount: cards.length, free: !cards.length, overCapacity: false, cards, bags: [],
});
const picking = (c: TrackCardSummary): FlowState => ({ ...startFlow(), screen: { kind: "card", card: c, from: null } });

test("Scan page: a picked done card isn't moved into an empty holder or onto a desk (the server's words, nothing waits); DONE still puts one that's out back", () => {
  const T0 = Date.parse("2026-11-28T15:00:00Z");
  for (const where of [R_CLAMP, R_DESK]) {
    const step = afterLookup(picking(summary()), { kind: "spot", spot: spot(where) }, T0);
    assert.equal(step.state.pending, null, where.code);
    assert.equal(step.sound, "refused", where.code);
    assert.equal(step.state.message?.title, doneRefusal(summary()), where.code);
  }
  assert.equal(doneRefusal(summary()), doneCardPlaceText("CD-7101-01"));
  // A card still to do waits for the second scan as before
  const todo = afterLookup(picking(summary({ done: false, stageLabel: "Humidor", stage: "Humidor" })), { kind: "spot", spot: spot(R_CLAMP) }, T0);
  assert.equal(todo.state.pending?.kind, "move");
  // A done card recorded in a holder (from before): DONE twice puts it back in its bag
  const out = afterLookup(picking(summary({ location: R_CLAMP, locatedAt: "2026-11-27T10:00:00Z" })), { kind: "spot", spot: spot(R_DONE) }, T0);
  assert.equal(out.state.pending?.kind, "done");
});

// ─── Services against the in-memory Supabase ────────────────────────────

let mock: { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let admin: SupabaseClient;
let moves: typeof import("@/lib/intake/tracking/moves");
let stages: typeof import("@/lib/intake/stages");
let toggle: typeof import("@/lib/intake/card-completion");
let data: typeof import("@/lib/intake/data");
let resolve: typeof import("@/lib/intake/tracking/resolve");
let locations: typeof import("@/lib/intake/tracking/locations");
const sent: { to: unknown; subject: string }[] = [];
const realFetch = globalThis.fetch;

const ORDER = "00000000-0000-4000-8000-0000000d1001";
const BAG = "00000000-0000-4000-8000-0000000d1b01";
const C = (n: number) => `00000000-0000-4000-8000-0000000d1c${String(n).padStart(2, "0")}`;
const P = {
  done: "00000000-0000-4000-8000-0000000d1f00",
  shelf: "00000000-0000-4000-8000-0000000d1f01",
  clamp1: "00000000-0000-4000-8000-0000000d1f02",
  clamp2: "00000000-0000-4000-8000-0000000d1f03",
  desk: "00000000-0000-4000-8000-0000000d1f04",
  heat1: "00000000-0000-4000-8000-0000000d1f05",
};
const at = "2026-11-27T10:00:00+00:00";
const cardSeed = (n: number, over: Row = {}): Row => ({
  id: C(n), order_id: ORDER, card_name: `Charizard ${n}`, card_set: "Base Set", card_year: "1999", card_number: `${n}/102`,
  variation: null, notes: null, photo_urls: [], catalog_image_url: null, tier: null, status: "active",
  completed: false, completed_at: null, current_round: 1, created_at: `2026-11-23T19:00:0${n}.000000+00:00`,
  card_seq: n, card_code: `CD-7101-0${n}`, bag_id: BAG, received_at: "2026-11-23T19:30:00+00:00", received_by: "gavin",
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
const stageRows = () => mock.store.table("order_events").filter((e) => e.event_type === "stage_update");
const lastMove = () => mock.store.table("card_moves").at(-1)!;

/** What the order page reads (lib/intake/stage-plan.ts currentStepsOf over the order's cards and events, newest first). */
async function orderPageSteps(): Promise<Record<string, string>> {
  const [{ data: cards }, { data: events }] = await Promise.all([
    admin.from("cards").select("*").eq("order_id", ORDER),
    admin.from("order_events").select("*").eq("order_id", ORDER).order("created_at", { ascending: false }),
  ]);
  return currentStepsOf((cards ?? []) as { id: string; completed: boolean | null; current_round: number | null }[], (events ?? []) as StageEventRow[]);
}

/** Every view of one card: the card page, its bag's step groups, the Scan page's summary, and the holder it was in. */
async function views(cardId: string, holderCode: string) {
  const card = await data.loadCard(admin, cardId);
  assert.ok(card.ok, card.ok ? "" : card.error);
  const bag = await data.loadBag(admin, BAG);
  assert.ok(bag.ok, bag.ok ? "" : bag.error);
  const [scan] = await resolve.loadCardSummaries(admin, [cardId]);
  const holder = await resolve.resolveTrackCode(admin, holderCode);
  assert.ok(holder.ok && holder.response.kind === "location", JSON.stringify(holder));
  const list = await locations.listLocations(admin);
  assert.ok(list.ok);
  if (!card.ok || !bag.ok || !holder.ok || holder.response.kind !== "location" || !list.ok) throw new Error("unreachable");
  return {
    card: card.card.stage,
    groups: bag.bag.stageGroups.map((g) => [g.key, g.cardIds.includes(cardId)] as const).filter(([, has]) => has).map(([k]) => k),
    scan: [scan.stage, scan.stageLabel, scan.done, scan.location?.code ?? null],
    holderCards: holder.response.location.cards.map((c) => c.id),
    holderCount: list.locations.find((l) => l.code === holderCode)!.cardCount,
  };
}

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<typeof mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-7101", customer_name: "Maria Reyes", customer_email: "maria@example.com", customer_phone: "555-0100",
        ship_from_address: {}, ship_to_address: {}, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0,
        slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, admin_notes: null,
        status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship", customer_notes: null,
        created_at: "2026-11-23T19:00:00+00:00", updated_at: "2026-11-23T19:00:00+00:00",
      }],
      tier_bags: [{
        id: BAG, order_id: ORDER, tier: "premium", batch: 1, bag_code: "CD-7101-G", received_on: "2026-11-16", due_date: "2026-12-07",
        due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-23T19:30:00+00:00",
        location_id: P.shelf, located_at: "2026-11-23T19:31:00+00:00",
      }],
      // 1: CLAMP 01 at Clamp Work; 2: on the DESK at Heat Press; 3: in its bag at Humidor; 4: CLAMP 02 at Clamp Work; 5: HEAT PRESS 01
      cards: [
        cardSeed(1, { location_id: P.clamp1, located_at: at }),
        cardSeed(2, { location_id: P.desk, located_at: at }),
        cardSeed(3),
        cardSeed(4, { location_id: P.clamp2, located_at: at }),
        cardSeed(5, { location_id: P.heat1, located_at: at }),
      ],
      order_events: [
        eventSeed(C(1), "Humidor", "2026-11-25T10:00:00.000Z"),
        eventSeed(C(1), "Clamp Work", "2026-11-26T10:00:00.000Z"),
        eventSeed(C(2), "Heat Press", "2026-11-26T10:00:01.000Z"),
        eventSeed(C(3), "Humidor", "2026-11-26T10:00:02.000Z"),
        eventSeed(C(4), "Clamp Work", "2026-11-26T10:00:03.000Z"),
        eventSeed(C(5), "Heat Press", "2026-11-26T10:00:04.000Z"),
      ],
      locations: [
        place(P.done, "LOC-DONE", "Done", "done", { sort: 900 }),
        place(P.shelf, "LOC-SHELF-20261207", "DUE MON DEC 7", "shelf", { due_date: "2026-12-07", sort: 20261207 }),
        place(P.clamp1, "LOC-CLAMP-01", "CLAMP 01", "station", { station: "clamp", serial: 1, capacity: 1, stage: "Clamp Work", sort: 1 }),
        place(P.clamp2, "LOC-CLAMP-02", "CLAMP 02", "station", { station: "clamp", serial: 2, capacity: 1, stage: "Clamp Work", sort: 2 }),
        place(P.heat1, "LOC-HEAT-PRESS-01", "HEAT PRESS 01", "station", { station: "heat-press", serial: 1, capacity: 1, stage: "Heat Press", sort: 1 }),
        place(P.desk, "LOC-DESK", "DESK", "other"),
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
  moves = await import("@/lib/intake/tracking/moves");
  stages = await import("@/lib/intake/stages");
  toggle = await import("@/lib/intake/card-completion");
  data = await import("@/lib/intake/data");
  resolve = await import("@/lib/intake/tracking/resolve");
  locations = await import("@/lib/intake/tracking/locations");
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

test("the owner's case: a card in CLAMP 01 at Clamp Work marked done on the order page is Done everywhere, out of the clamp; un-done shows Clamp Work again", async () => {
  assert.equal((await orderPageSteps())[C(1)], "Clamp Work", "before: at Clamp Work");
  const before = await views(C(1), "LOC-CLAMP-01");
  assert.deepEqual([before.card.current, before.groups, before.holderCards, before.holderCount], ["Clamp Work", ["Clamp Work"], [C(1)], 1]);

  const r = await toggle.toggleCardCompletion(admin, { cardId: C(1), by: "gavin" });
  assert.ok(r.ok && r.completed === true, JSON.stringify(r));
  assert.deepEqual([cardRow(C(1)).completed, cardRow(C(1)).location_id, cardRow(C(1)).located_at], [true, null, null]);
  assert.deepEqual([lastMove().card_id, lastMove().action, lastMove().from_location_id, lastMove().to_location_id, lastMove().stage_before, lastMove().stage_after],
    [C(1), "done", P.clamp1, null, "Clamp Work", "done"]);

  // The order page (and the support page): no step for it, so nothing highlighted
  const steps = await orderPageSteps();
  assert.equal(steps[C(1)], undefined, "the order page finds no step for a done card");
  assert.equal(steps[C(4)], "Clamp Work", "the others keep theirs");
  // The card page, its bag, the Scan page, CLAMP 01 and the Places list
  const now = await views(C(1), "LOC-CLAMP-01");
  assert.deepEqual([now.card.current, now.card.currentLabel, now.card.currentIndex], [null, "Done", 8]);
  assert.deepEqual(now.groups, ["done"], "counted under Done only");
  assert.deepEqual(now.scan, [null, "Done", true, null]);
  assert.deepEqual([now.holderCards, now.holderCount], [[], 0], "CLAMP 01 is empty");

  // Un-done (the toggle again): its last step is back; it stays in its bag
  const off = await toggle.toggleCardCompletion(admin, { cardId: C(1), by: "gavin" });
  assert.ok(off.ok && off.completed === false);
  assert.equal((await orderPageSteps())[C(1)], "Clamp Work");
  const back = await views(C(1), "LOC-CLAMP-01");
  assert.deepEqual([back.card.current, back.groups, back.scan[3], back.holderCount], ["Clamp Work", ["Clamp Work"], null, 0]);
});

test("the order page's step buttons give a done card no step (409, nothing written, no email); un-done they work again", async () => {
  const on = await toggle.toggleCardCompletion(admin, { cardId: C(4), by: "gavin" });
  assert.ok(on.ok && on.completed && cardRow(C(4)).location_id === null, JSON.stringify(on));
  const events = stageRows().length;
  const mails = sent.length;
  const refused = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(4), stage: "Final Dry", by: "gavin" });
  assert.deepEqual(refused, { ok: false, status: 409, error: DONE_NO_STEP_TEXT });
  assert.equal(DONE_NO_STEP_TEXT, "This card is done, so it isn't at any step. Un-mark Done (or start the next round) to put it at a step again.");
  assert.deepEqual([stageRows().length, sent.length], [events, mails], "no step event, no customer email");
  assert.equal((await orderPageSteps())[C(4)], undefined);

  // The step picker and the bulk route skip it too (as before: "done")
  const bulk = await stages.advanceCards(admin, { orderId: ORDER, cardIds: [C(4)], fromStages: { [C(4)]: null }, toStage: "Final Dry", by: "gavin" });
  assert.ok(bulk.ok && !bulk.moved.length && bulk.skipped[0]?.reason === "done", JSON.stringify(bulk));

  const off = await toggle.toggleCardCompletion(admin, { cardId: C(4), by: "gavin" });
  assert.ok(off.ok && !off.completed);
  const set = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(4), stage: "Final Dry", by: "gavin" });
  assert.deepEqual(set, { ok: true, changed: true, email: true, emailed: true });
  assert.equal((await orderPageSteps())[C(4)], "Final Dry");
});

test("every other way to mark a card done takes it out of its holder or desk: the step picker, the Scan page's Done, the Done place", async () => {
  // The step picker / bulk route (advanceCards "complete"): card 2, on the DESK
  const picker = await stages.advanceCards(admin, { orderId: ORDER, cardIds: [C(2)], fromStages: { [C(2)]: "Heat Press" }, toStage: "complete", by: "gavin" });
  assert.ok(picker.ok && picker.completed[0] === C(2), JSON.stringify(picker));
  assert.deepEqual([cardRow(C(2)).location_id, lastMove().from_location_id, lastMove().action], [null, P.desk, "done"]);
  assert.deepEqual((await views(C(2), "LOC-DESK")).holderCards, []);

  // The Scan page / Desk / ship check Done (POST track/done): card 5, in HEAT PRESS 01
  const scanDone = await moves.markCardsDone(admin, { cardIds: [C(5)], fromCode: "LOC-HEAT-PRESS-01", by: "gavin" });
  assert.ok(scanDone.ok, scanDone.ok ? "" : scanDone.error);
  assert.deepEqual([cardRow(C(5)).completed, cardRow(C(5)).location_id, lastMove().from_location_id], [true, null, P.heat1]);
  const v5 = await views(C(5), "LOC-HEAT-PRESS-01");
  assert.deepEqual([v5.card.current, v5.groups, v5.holderCount], [null, ["done"], 0]);

  // Scanned to the Done place (assign LOC-DONE): card 1 goes in CLAMP 02 first, then to Done; back in its bag, not on the Done shelf
  const into = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-02", cardIds: [C(1)], by: "gavin" });
  assert.ok(into.ok && cardRow(C(1)).location_id === P.clamp2, JSON.stringify(into));
  const toDone = await moves.assignCards(admin, { locationCode: "LOC-DONE", cardIds: [C(1)], by: "gavin" });
  assert.ok(toDone.ok, toDone.ok ? "" : toDone.error);
  if (!toDone.ok) return;
  assert.deepEqual([cardRow(C(1)).completed, cardRow(C(1)).location_id, toDone.location], [true, null, null]);
  assert.deepEqual([lastMove().action, lastMove().from_location_id, lastMove().to_location_id, lastMove().stage_after], ["done", P.clamp2, null, "done"]);
  assert.match(toDone.message, /^Done\. Put it back in REYES's bag: /);
  assert.equal((await orderPageSteps())[C(1)], undefined);

  // Moved from a holder to the Done place (POST track/move): card 4, in HEAT PRESS 01
  const intoHeat = await moves.assignCards(admin, { locationCode: "LOC-HEAT-PRESS-01", cardIds: [C(4)], by: "gavin" });
  assert.ok(intoHeat.ok && cardRow(C(4)).location_id === P.heat1, JSON.stringify(intoHeat));
  const moved = await moves.moveSlot(admin, { fromCode: "LOC-HEAT-PRESS-01", toCode: "LOC-DONE", by: "gavin" });
  assert.ok(moved.ok, moved.ok ? "" : moved.error);
  assert.deepEqual([cardRow(C(4)).completed, cardRow(C(4)).location_id, lastMove().action], [true, null, "done"]);
});

test("a done card goes in no holder or desk (assign, move): refused with nothing written; one recorded there from before can be put back with Done", async () => {
  const rows = mock.store.table("card_moves").length;
  const events = stageRows().length;
  for (const code of ["LOC-CLAMP-01", "LOC-DESK"]) {
    const r = await moves.assignCards(admin, { locationCode: code, cardIds: [C(1)], by: "gavin" });
    assert.ok(r.ok && r.changed === 0 && r.results[0].ok === false, JSON.stringify(r));
    assert.equal(r.ok && r.message, doneCardPlaceText("CD-7101-01"));
  }
  assert.deepEqual([cardRow(C(1)).location_id, mock.store.table("card_moves").length, stageRows().length], [null, rows, events]);

  // Ticked done where the holder isn't cleared (the old site): moving it on is refused too; Done puts it back
  Object.assign(cardRow(C(2)), { location_id: P.clamp1, located_at: at });
  const move = await moves.moveSlot(admin, { fromCode: "LOC-CLAMP-01", toCode: "LOC-CLAMP-02", by: "gavin" });
  assert.ok(move.ok && move.changed === 0 && cardRow(C(2)).location_id === P.clamp1, JSON.stringify(move));
  const done = await moves.markCardsDone(admin, { cardIds: [C(2)], fromCode: "LOC-CLAMP-01", by: "gavin" });
  assert.ok(done.ok && cardRow(C(2)).location_id === null, JSON.stringify(done));
});

test("the order's last card done completes the order; every card ends Done, in its bag, at no step", async () => {
  // Card 3 (in its bag, at Humidor) is the last one to do
  const r = await toggle.toggleCardCompletion(admin, { cardId: C(3), by: "gavin" });
  assert.ok(r.ok && r.completed && r.orderCompletion?.completed === true, JSON.stringify(r));
  assert.equal(mock.store.table("orders")[0].status, "completed");
  assert.deepEqual(await orderPageSteps(), {}, "no card is at a step");
  assert.deepEqual(mock.store.table("cards").map((c) => [c.completed, c.location_id]), Array(5).fill([true, null]));
  const bag = await data.loadBag(admin, BAG);
  assert.ok(bag.ok && bag.bag.stageGroups.map((g) => g.key).join() === "done", bag.ok ? JSON.stringify(bag.bag.stageGroups) : bag.error);
});
