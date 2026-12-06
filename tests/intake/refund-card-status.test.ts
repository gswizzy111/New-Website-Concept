/**
 * A refunded card is marked Refunded where Done would be, staff and customer
 * alike (owner, Nov 29 2026: "also when refunding a single card mark that
 * card as refunded in bottom where we normally mark it as complete. Then on
 * the customer end mark it as refunded when they look at the card status on
 * their side of things"). A card whose whole price went back (cards.status
 * 'refunded') leaves the work steps as a done card does (no step, no Done,
 * no new round, no step email) and doesn't hold its bag open, but it still
 * goes back to the customer in its bag: one refunded while it sat in a holder
 * holds the bag until it is back in it. A partly refunded card is worked on
 * as any card and says how much went back.
 * Pure rules first, then the services against the in-memory Supabase
 * stand-in (tests/intake/harness/mock-supabase.mjs). The pages are checked in
 * the browser by tests/intake/e2e/refund-card-status.mjs.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { CARD_REFUNDED_LABEL, REFUNDED_CARD_NOTE, cardDoneCount, cardRefundBadge, cardRefundedCents, isCardRefunded } from "@/lib/card-refund-badge";
import { REFUND_BADGE_CLASSES } from "@/lib/order-refund-badge";
import {
  REFUNDED_LABEL, REFUNDED_NO_STEP_TEXT, bagCompletionPatch, cardStageState, currentStepOf, currentStepsOf, isBagComplete,
} from "@/lib/intake/stage-plan";
import { bagPlaceOf, refundedOutText } from "@/lib/intake/tracking/bag-home";
import { buildShipCheck, cardSummary, type SummaryContext, type TrackBagRow, type TrackCardRow, type TrackOrderRow } from "@/lib/intake/tracking/summaries";
import { moveHints, placeLine, rowStepLine, REFUNDED_TEXT } from "@/components/intake/scan/flow-text";
import { cardActions } from "@/components/intake/scan/scan-flow";
import { shipCheckBlock, REFUNDED_BAG_TEXT } from "@/lib/intake/shipping/bag-shipments";
import { bagSteps, whereText, type OpenCard } from "@/app/admin/receiving/open/[code]/_lib/view";
import type { StageEventRow } from "@/lib/intake/types";
import type { LocationRef } from "@/lib/intake/tracking/types";

type Row = Record<string, unknown>;

// ─── Pure: the card's refund in words ───────────────────────────────────

test("a card's refund badge: Refunded (its whole price went back), Partly refunded $X, or nothing", () => {
  assert.deepEqual(cardRefundBadge({ status: "refunded", refunded_cents: 11325 }), { label: "Refunded", tone: "refunded" });
  // More than the price went back (the refund code may allow it): still just Refunded
  assert.deepEqual(cardRefundBadge({ status: "refunded", refunded_cents: 99999 }), { label: "Refunded", tone: "refunded" });
  assert.deepEqual(cardRefundBadge({ status: "refunded", refunded_cents: null }), { label: "Refunded", tone: "refunded" });
  assert.deepEqual(cardRefundBadge({ status: "in_progress", refunded_cents: 2500 }), { label: "Partly refunded $25.00", tone: "partial" });
  assert.deepEqual(cardRefundBadge({ status: "active", refunded_cents: 123456 }), { label: "Partly refunded $1,234.56", tone: "partial" });
  assert.equal(cardRefundBadge({ status: "active", refunded_cents: 0 }), null);
  assert.equal(cardRefundBadge({ status: "active", refunded_cents: -5 }), null);
  assert.equal(cardRefundBadge({ status: null }), null);
  assert.equal(cardRefundBadge(null), null);
  assert.equal(isCardRefunded({ status: "refunded" }), true);
  assert.equal(isCardRefunded({ status: "cancelled" }), false);
  assert.equal(cardRefundedCents({ refunded_cents: 12.6 }), 13);
  assert.equal(CARD_REFUNDED_LABEL, "Refunded");
  // The admin pill takes the order badge's colours (red, amber)
  assert.match(REFUND_BADGE_CLASSES.refunded, /red/);
  assert.match(REFUND_BADGE_CLASSES.partial, /amber/);
});

test("the order page's done pill counts refunded cards apart and is all done once every other card is", () => {
  const c = (completed: boolean, status = "active") => ({ completed, status });
  assert.deepEqual(cardDoneCount([c(true), c(true), c(true), c(false, "refunded")]), { total: 3, done: 3, refunded: 1, dng: 0, allDone: true, text: "3/3 done · 1 refunded" });
  assert.deepEqual(cardDoneCount([c(true), c(false), c(false, "refunded")]), { total: 2, done: 1, refunded: 1, dng: 0, allDone: false, text: "1/2 done · 1 refunded" });
  // A refunded card that was ticked done before its refund still counts apart, never as done
  assert.deepEqual(cardDoneCount([c(false), c(true, "refunded")]), { total: 1, done: 0, refunded: 1, dng: 0, allDone: false, text: "0/1 done · 1 refunded" });
  assert.deepEqual(cardDoneCount([c(true), c(false)]), { total: 2, done: 1, refunded: 0, dng: 0, allDone: false, text: "1/2 done" });
  assert.deepEqual(cardDoneCount([c(false, "refunded"), c(true, "refunded")]), { total: 0, done: 0, refunded: 2, dng: 0, allDone: false, text: "Every card refunded" });
  assert.deepEqual(cardDoneCount([]), { total: 0, done: 0, refunded: 0, dng: 0, allDone: false, text: "" });
  // A partly refunded card is worked on as any card
  assert.equal(cardDoneCount([{ completed: true, status: "in_progress" }]).text, "1/1 done");
});

// ─── Pure: no step for a refunded card ──────────────────────────────────

const stageEv = (cardId: string, stage: string, at: string, round = 1): StageEventRow => ({
  event_type: "stage_update", description: `Stage: ${stage} [card:${cardId}]`, metadata: { card_id: cardId, stage, round }, created_at: at,
});
const EVENTS: StageEventRow[] = [
  stageEv("r", "Clamp Work", "2026-11-27T12:00:00Z"),
  stageEv("r", "Humidor", "2026-11-27T10:00:00Z"),
  stageEv("p", "Humidor", "2026-11-27T11:00:00Z"),
];

test("currentStepOf / currentStepsOf: a refunded card is at no step, as a done card; a partly refunded one keeps its step", () => {
  assert.equal(currentStepOf({ id: "r", completed: false, status: "refunded" }, EVENTS), null);
  assert.equal(currentStepOf({ id: "r", completed: false, status: "active" }, EVENTS), "Clamp Work");
  // Rows read without the status are read as before
  assert.equal(currentStepOf({ id: "r", completed: false }, EVENTS), "Clamp Work");
  assert.deepEqual(currentStepsOf([
    { id: "r", completed: false, status: "refunded" },
    { id: "p", completed: false, status: "in_progress" },
  ], EVENTS), { p: "Humidor" });
});

test("cardStageState: a refunded card shows Refunded, nothing left or next; the steps it reached stay in its history", () => {
  const st = cardStageState({ id: "r", completed: false, current_round: 1, status: "refunded" }, EVENTS);
  assert.deepEqual([st.current, st.currentLabel, st.currentIndex, st.next, st.remainingStages, st.completed], [null, REFUNDED_LABEL, -1, null, [], false]);
  assert.deepEqual(st.doneStages, ["Humidor", "Clamp Work"]);
  assert.equal(st.history.filter((h) => h.kind === "stage").length, 2);
  // Done before its refund: Refunded wins (it isn't worked on; Done would read as "finished work")
  const doneThenRefunded = cardStageState({ id: "r", completed: true, completed_at: "2026-11-27T13:00:00Z", status: "refunded" }, EVENTS);
  assert.deepEqual([doneThenRefunded.current, doneThenRefunded.currentLabel, doneThenRefunded.next], [null, "Refunded", null]);
  assert.equal(REFUNDED_NO_STEP_TEXT, "This card was refunded, so it isn't worked on: no step, no Done, no new round. It still goes back to the customer in its bag.");
});

test("bag completion: a refunded card never holds its bag open (as before)", () => {
  const done = { completed: true, completed_at: "2026-11-27T13:00:00Z", status: "active" };
  const refunded = { completed: false, completed_at: null, status: "refunded" };
  assert.equal(isBagComplete([done, refunded]), true);
  assert.deepEqual(bagCompletionPatch({ completed_at: null }, [done, refunded], "2026-11-29T10:00:00Z"), { completed_at: "2026-11-27T13:00:00Z" });
  assert.equal(isBagComplete([refunded]), false, "a bag of refunded cards only has no package of its own");
});

// ─── Pure: it still goes back in its bag ────────────────────────────────

const CLAMP: LocationRef = { id: "loc-clamp", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, stage: "Clamp Work" };
const OPEN_BAGS: LocationRef = { id: "loc-open", code: "LOC-OPEN-BAGS", name: "OPEN BAGS", kind: "other", station: null, serial: null, stage: null };
const ORDER_ROW: TrackOrderRow = { id: "o1", order_number: "CD-2911", customer_name: "Pat Reyes", customer_email: "pat@example.com", status: "in_progress", payment_status: "paid", restoration_tier: "premium" };
const BAG_ROW: TrackBagRow = { id: "b1", order_id: "o1", bag_code: "CD-2911-G", tier: "premium", batch: 1, due_date: "2026-12-07", completed_at: null, source: "receiving", location_id: null, located_at: null };
const row = (id: string, over: Partial<TrackCardRow> = {}): TrackCardRow => ({
  id, order_id: "o1", card_name: `Card ${id}`, card_set: "Base Set", card_year: "1999", card_number: "4/102", tier: null, status: "active",
  completed: true, completed_at: "2026-11-27T13:00:00Z", current_round: 1, card_seq: Number(id.replace(/\D/g, "")) || 1, card_code: `CD-2911-0${id.replace(/\D/g, "") || 1}`,
  bag_id: "b1", received_at: "2026-11-23T19:30:00Z", awaiting_arrival: false, photo_urls: [], receiving_photo_urls: [], catalog_image_url: null,
  location_id: null, located_at: null, ...over,
});
const ctx: SummaryContext = {
  orders: new Map([["o1", ORDER_ROW]]),
  bags: new Map([["b1", BAG_ROW]]),
  events: new Map([["o1", [stageEv("c2", "Clamp Work", "2026-11-27T12:00:00Z")]]]),
  locations: new Map([[CLAMP.id, CLAMP], [OPEN_BAGS.id, OPEN_BAGS]]),
};
const shipCheck = (cards: TrackCardRow[]) => buildShipCheck({ scope: "bag", order: ORDER_ROW, bags: [BAG_ROW], cards, ctx });

test("the Scan page's summary: a refunded card has no step and says Refunded", () => {
  const s = cardSummary(row("c2", { status: "refunded", completed: false, completed_at: null, location_id: CLAMP.id }), ctx);
  assert.deepEqual([s.stage, s.stageLabel, s.refunded, s.done], [null, "Refunded", true, false]);
  const live = cardSummary(row("c2", { completed: false, completed_at: null }), ctx);
  assert.deepEqual([live.stage, live.stageLabel], ["Clamp Work", "Clamp Work"]);
});

test("ship check: a refunded card still in a holder holds its bag; back in the bag it goes as it is", () => {
  const out = shipCheck([row("c1"), row("c2", { status: "refunded", completed: false, completed_at: null, location_id: CLAMP.id })]);
  const r = out.cards.find((c) => c.id === "c2")!;
  assert.deepEqual([r.status, r.refunded], ["in_slot", true]);
  assert.equal(out.ready, false, "the bag doesn't ship without it");
  assert.deepEqual([out.bags[0].cardCount, out.bags[0].doneCount, out.bags[0].ok], [1, 1, false]);
  assert.equal(shipCheckBlock(out), "1 card is still in a holder (CLAMP 07).");

  const back = shipCheck([row("c1"), row("c2", { status: "refunded", completed: false, completed_at: null, location_id: null })]);
  assert.deepEqual([back.cards[1].status, back.cards[1].refunded, back.ready, back.bags[0].ok], ["refunded", true, true, true]);
  assert.equal(shipCheckBlock(back), null);
  // In the Open bags box (a place that holds bags) is in the bag too
  assert.equal(shipCheck([row("c1"), row("c2", { status: "refunded", completed: false, location_id: OPEN_BAGS.id })]).ready, true);
  // A bag of refunded cards only, on an order that goes on: no label of its own
  const onlyRefunded = shipCheck([row("c2", { status: "refunded", completed: false })]);
  assert.equal(onlyRefunded.ready, false);
  assert.equal(shipCheckBlock(onlyRefunded), REFUNDED_BAG_TEXT);
  // A live card not done still blocks first, as before
  assert.match(shipCheckBlock(shipCheck([row("c1", { completed: false, completed_at: null }), row("c2", { status: "refunded", completed: false })]))!, /isn't marked done yet/);
});

test("the bag's place words: not finished while a refunded card is out; Ready to ship refused with why", () => {
  const bag = { id: "b1", bag_code: "CD-2911-G", location_id: null };
  const done = { completed: true, refunded: false, inBag: true };
  assert.equal(bagPlaceOf({ bag, customer: "Pat Reyes", location: null, cards: [done, { completed: false, refunded: true, inBag: false }] }).finished, false);
  assert.equal(bagPlaceOf({ bag, customer: "Pat Reyes", location: null, cards: [done, { completed: false, refunded: true, inBag: true }] }).finished, true);
  const p = bagPlaceOf({ bag, customer: "Pat Reyes", location: null, cards: [done, { completed: false, refunded: true, inBag: true }] });
  assert.deepEqual([p.cardCount, p.doneCount], [1, 1], "the refunded card isn't counted as one to do");
  assert.equal(refundedOutText([{ code: "CD-2911-02", location: CLAMP }]), "CD-2911-02 was refunded and is still in CLAMP 07: take it out and put it back in the bag first.");
  assert.equal(refundedOutText([{ code: "CD-2911-02", location: CLAMP }, { code: "CD-2911-03", location: { code: "LOC-DESK", name: "DESK", kind: "other" } }]),
    "2 refunded cards are still out of the bag (CD-2911-02 in CLAMP 07, CD-2911-03 on DESK): take them out and put them back in the bag first.");
  assert.equal(refundedOutText([{ code: "CD-2911-02", location: null }, { code: "CD-2911-03", location: OPEN_BAGS }]), "");
});

test("the scan landing: a refunded card out of its bag says where, and the bag's finished step waits for it", () => {
  const open = (id: string, state: OpenCard["state"], location: LocationRef | null) => ({ id, state, location, bagId: "b1" }) as OpenCard;
  assert.equal(whereText(open("r", "refunded", CLAMP), null), "Refunded · in CLAMP 07");
  assert.equal(whereText(open("r", "refunded", null), null), "Refunded");
  const bags = [{ id: "b1", code: "CD-2911-G", location: null, shipment: null }];
  assert.equal(bagSteps(bags, [open("a", "done", null), open("r", "refunded", CLAMP)]).length, 0);
  assert.equal(bagSteps(bags, [open("a", "done", null), open("r", "refunded", null)]).length, 1);
});

test("the Scan page: a refunded card offers no step and no Done, Take out while it is out, and says it goes back in its bag", () => {
  const summary = cardSummary(row("c2", { status: "refunded", completed: false, completed_at: null, location_id: CLAMP.id }), ctx);
  assert.deepEqual(cardActions(summary), { done: false, takeout: true, step: false, cracked: false });
  assert.deepEqual(cardActions({ ...summary, location: null }), { done: false, takeout: false, step: false, cracked: false });
  assert.equal(placeLine(summary), "Refunded · still in CLAMP 07");
  assert.equal(rowStepLine(summary), null);
  assert.deepEqual(moveHints(summary), ["Back to the bag: tap Take out."]);
  assert.deepEqual(moveHints({ ...summary, location: null }), ["It's refunded: it stays in its bag and goes back to the customer with it."]);
  assert.equal(REFUNDED_TEXT, REFUNDED_CARD_NOTE);
  assert.equal(REFUNDED_CARD_NOTE, "Refunded: it isn't worked on. It still goes back to the customer in its bag.");
});

// ─── Services against the in-memory Supabase ────────────────────────────

let mock: { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let admin: SupabaseClient;
let stages: typeof import("@/lib/intake/stages");
let toggle: typeof import("@/lib/intake/card-completion");
let data: typeof import("@/lib/intake/data");
let resolve: typeof import("@/lib/intake/tracking/resolve");
let moves: typeof import("@/lib/intake/tracking/moves");
let shipCheckSvc: typeof import("@/lib/intake/tracking/ship-check");
let places: typeof import("@/lib/intake/tracking/bag-places");
const sent: { to: unknown; subject: string }[] = [];
const realFetch = globalThis.fetch;

const ORDER = "00000000-0000-4000-8000-0000000e1001";
const BAG = "00000000-0000-4000-8000-0000000e1b01";
const C = (n: number) => `00000000-0000-4000-8000-0000000e1c${String(n).padStart(2, "0")}`;
const P = {
  shelf: "00000000-0000-4000-8000-0000000e1f01",
  clamp1: "00000000-0000-4000-8000-0000000e1f02",
  done: "00000000-0000-4000-8000-0000000e1f03",
};
const at = "2026-11-27T10:00:00+00:00";
const cardSeed = (n: number, over: Row = {}): Row => ({
  id: C(n), order_id: ORDER, card_name: `Charizard ${n}`, card_set: "Base Set", card_year: "1999", card_number: `${n}/102`,
  variation: null, notes: null, photo_urls: [], catalog_image_url: null, tier: null, status: "active",
  completed: false, completed_at: null, current_round: 1, created_at: `2026-11-23T19:00:0${n}.000000+00:00`,
  card_seq: n, card_code: `CD-7201-0${n}`, bag_id: BAG, received_at: "2026-11-23T19:30:00+00:00", received_by: "gavin",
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

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<typeof mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-7201", customer_name: "Maria Reyes", customer_email: "maria@example.com", customer_phone: "555-0100",
        ship_from_address: {}, ship_to_address: {}, subtotal_cents: 30000, total_cents: 30000, refunded_cents: 13825,
        slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, admin_notes: null,
        status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship", customer_notes: null,
        created_at: "2026-11-23T19:00:00+00:00", updated_at: "2026-11-23T19:00:00+00:00",
      }],
      tier_bags: [{
        id: BAG, order_id: ORDER, tier: "premium", batch: 1, bag_code: "CD-7201-G", received_on: "2026-11-16", due_date: "2026-12-07",
        due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-23T19:30:00+00:00",
        location_id: P.shelf, located_at: "2026-11-23T19:31:00+00:00", completed_at: null,
      }],
      // 1: done, in its bag; 2: refunded in full while in CLAMP 01 at Clamp Work; 3: $25 refunded, at Humidor, in its bag
      cards: [
        cardSeed(1, { completed: true, completed_at: "2026-11-27T09:00:00+00:00" }),
        cardSeed(2, { status: "refunded", refunded_cents: 11325, refunded_at: "2026-11-28T15:00:00+00:00", location_id: P.clamp1, located_at: at }),
        cardSeed(3, { refunded_cents: 2500 }),
      ],
      order_events: [
        eventSeed(C(2), "Humidor", "2026-11-25T10:00:00.000Z"),
        eventSeed(C(2), "Clamp Work", "2026-11-26T10:00:00.000Z"),
        eventSeed(C(3), "Humidor", "2026-11-26T10:00:02.000Z"),
      ],
      locations: [
        place(P.done, "LOC-DONE", "Done", "done", { sort: 900 }),
        place(P.shelf, "LOC-SHELF-20261207", "DUE MON DEC 7", "shelf", { due_date: "2026-12-07", sort: 20261207 }),
        place(P.clamp1, "LOC-CLAMP-01", "CLAMP 01", "station", { station: "clamp", serial: 1, capacity: 1, stage: "Clamp Work", sort: 1 }),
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
  toggle = await import("@/lib/intake/card-completion");
  data = await import("@/lib/intake/data");
  resolve = await import("@/lib/intake/tracking/resolve");
  moves = await import("@/lib/intake/tracking/moves");
  shipCheckSvc = await import("@/lib/intake/tracking/ship-check");
  places = await import("@/lib/intake/tracking/bag-places");
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

test("the order page's routes: a refunded card gets no step (no email, no step text) and isn't marked done", async () => {
  const eventsBefore = stageRows().length;
  const step = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(2), stage: "Final Dry", by: "gavin" });
  assert.deepEqual(step, { ok: false, status: 409, error: REFUNDED_NO_STEP_TEXT });
  assert.equal(stageRows().length, eventsBefore, "no stage event: the step text trigger and the email never see it");
  assert.equal(sent.length, 0, "no Restoration Update email");

  const done = await toggle.toggleCardCompletion(admin, { cardId: C(2), by: "gavin" });
  assert.deepEqual(done, { ok: false, status: 409, error: REFUNDED_NO_STEP_TEXT });
  assert.equal(cardRow(C(2)).completed, false);

  // A partly refunded card is worked on as any card
  const partly = await stages.setCardStage(admin, { orderId: ORDER, cardId: C(3), stage: "Humidity Press", by: "gavin" });
  assert.ok(partly.ok && partly.changed, JSON.stringify(partly));
});

test("every view: the refunded card is at no step (Refunded); the order page's steps leave it out", async () => {
  const [{ data: cards }, { data: events }] = await Promise.all([
    admin.from("cards").select("*").eq("order_id", ORDER),
    admin.from("order_events").select("*").eq("order_id", ORDER).order("created_at", { ascending: false }),
  ]);
  const steps = currentStepsOf((cards ?? []) as { id: string; completed: boolean | null; status: string | null }[], (events ?? []) as StageEventRow[]);
  assert.equal(steps[C(2)], undefined);
  assert.equal(steps[C(3)], "Humidity Press");
  assert.equal(cardDoneCount((cards ?? []) as { completed: boolean; status: string }[]).text, "1/2 done · 1 refunded");

  const card = await data.loadCard(admin, C(2));
  assert.ok(card.ok, card.ok ? "" : card.error);
  if (!card.ok) return;
  assert.deepEqual([card.card.refunded, card.card.stage.current, card.card.stage.currentLabel], [true, null, "Refunded"]);
  const [scan] = await resolve.loadCardSummaries(admin, [C(2)]);
  assert.deepEqual([scan.refunded, scan.stage, scan.stageLabel, scan.location?.code], [true, null, "Refunded", "LOC-CLAMP-01"]);
});

test("the bag waits for the refunded card to be back in it; then it ships with the bag", async () => {
  // Card 3 done: every card worked on is done, but the refunded card is still in CLAMP 01
  const done3 = await toggle.toggleCardCompletion(admin, { cardId: C(3), by: "gavin" });
  assert.ok(done3.ok && done3.completed, JSON.stringify(done3));
  const bag = mock.store.table("tier_bags").find((b) => b.id === BAG)!;
  assert.ok(bag.completed_at, "the refunded card doesn't hold the bag's work open");

  const check = await shipCheckSvc.loadShipCheck(admin, "CD-7201-G");
  assert.ok(check.ok, check.ok ? "" : check.error);
  if (!check.ok) return;
  assert.equal(check.response.ready, false);
  assert.deepEqual(check.response.cards.map((c) => [c.code, c.status, !!c.refunded]), [["CD-7201-01", "ok", false], ["CD-7201-02", "in_slot", true], ["CD-7201-03", "ok", false]]);
  const binRefused = await places.putBagReadyToShip(admin, { bagId: BAG, by: "gavin" });
  assert.deepEqual(binRefused, { ok: false, status: 409, error: "CD-7201-02 was refunded and is still in CLAMP 01: take it out and put it back in the bag first." });

  // Take out (as the Scan page, the Desk and the ship check do it): back in its bag, its step kept as history
  const out = await moves.releaseCards(admin, { cardIds: [C(2)], by: "gavin" });
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(cardRow(C(2)).location_id, null);
  const again = await shipCheckSvc.loadShipCheck(admin, "CD-7201-G");
  assert.ok(again.ok && again.response.ready, JSON.stringify(again));
  if (!again.ok) return;
  assert.deepEqual(again.response.cards.map((c) => c.status), ["ok", "refunded", "ok"]);
  const bin = await places.putBagReadyToShip(admin, { bagId: BAG, by: "gavin" });
  assert.ok(bin.ok, JSON.stringify(bin));
  assert.equal(stageRows().filter((e) => (e.metadata as { card_id?: string }).card_id === C(2)).length, 2, "no step was written for the refunded card");
});
