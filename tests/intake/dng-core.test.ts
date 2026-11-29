/**
 * DO NOT WORK / DNG (owner, Nov 29 2026: "on some dropoff orders, there are
 * cards we simply dont work on ... can we have one that says "DO NOT
 * WORK/DNG" and costs $0"): the tier key, the shared "not worked on" rule
 * (lib/intake/no-work.ts), steps / Done / bags / due dates, the tier switch,
 * the tracking refusals, and shipping (no label or charge of its own; the
 * shipping bag's packing check lists the DNG cards). Pure rules first, then
 * the services against the in-memory Supabase stand-in.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cardDoneCount } from "@/lib/card-refund-badge";
import { DNG_TIER, DNG_TIER_NAME, TIER_ORDER, bagCode, effectiveTier, isDngTier, normalizeTier, tierDisplayName, tierLetter, tierRank } from "@/lib/intake/codes";
import { computeDueDate, NO_WORK_DUE } from "@/lib/intake/due-dates";
import {
  CUSTOMER_DNG_PILL, DNG_LABEL, DNG_NO_STEP_TEXT, DNG_NOTE, DNG_TIER_OPTION, dngPlaceText, isDngCard, isNotWorkedOn,
} from "@/lib/intake/no-work";
import {
  REFUNDED_NO_STEP_TEXT, cardStageState, currentStepOf, currentStepsOf, isBagComplete, noWorkText, planAdvance, stageGroups,
} from "@/lib/intake/stage-plan";
import { buildOrderIntake, bagView } from "@/lib/intake/views";
import { moveNeededText, planRetier, retierEventText, type RetierBag, type RetierCard, type RetierOrder } from "@/lib/intake/retier-plan";
import { addsReturnShipment, returnGroups, returnShipmentCount } from "@/lib/return-shipping";
import { DNG_ADD_HEADING, DNG_BAG_TEXT, dngCarrier, dngShipsAlone, everyBagShipped, liveBags, type BagShipmentRow } from "@/lib/intake/shipping/types";
import { buildShipCheck, shipCheckStatus, type TrackBagRow, type TrackCardRow, type TrackOrderRow } from "@/lib/intake/tracking/summaries";
import { checkMark, checkPasses, checkSummary, dngAddSummary, splitCheck } from "@/lib/intake/packing-view";
import { planCards, type PlanCard } from "@/lib/intake/tracking/move-plan";
import { bagPlaceOf } from "@/lib/intake/tracking/bag-home";
import { allCardsOk, goesInBox, shipCheckStatus as shipRowStatus, shipCounts } from "@/components/intake/ship/rules";
import { TIER_CHANGE_TIERS, ORDER_TIER_CHANGE_TIERS, changeCardTier, changeOrderTier } from "@/lib/intake/retier";
import { advanceCards, setCardStage } from "@/lib/intake/stages";
import { toggleCardCompletion } from "@/lib/intake/card-completion";
import { receiveCards } from "@/lib/intake/receiving";
import type { IntakeCardRow, IntakeOrderRow, StageEventRow, TierBagRow } from "@/lib/intake/types";
import type { ShippoPort } from "@/lib/intake/shipping/bag-label";

// ─── The tier key ────────────────────────────────────────────────────────────

test("codes: DO NOT WORK / DNG is the card tier 'dng', Bag ID letter X, listed last, named exactly", () => {
  assert.equal(DNG_TIER, "dng");
  assert.equal(DNG_TIER_NAME, "DO NOT WORK / DNG");
  assert.equal(tierDisplayName("dng"), "DO NOT WORK / DNG");
  assert.equal(tierDisplayName("dng", { premium: "Gold" }), "DO NOT WORK / DNG", "never a restoration_settings name");
  assert.equal(tierLetter("dng"), "X");
  assert.equal(bagCode("CD-2549", "dng"), "CD-2549-X");
  assert.equal(bagCode("CD-2549", "dng", 2), "CD-2549-X2");
  assert.equal(TIER_ORDER[TIER_ORDER.length - 1], "dng");
  assert.ok(tierRank("dng") > tierRank("prep"), "after prep: its bag is listed last");
  assert.equal(normalizeTier(" DNG "), "dng");
  assert.ok(isDngTier("dng") && isDngTier(" Dng ") && !isDngTier("regular") && !isDngTier(null));
  assert.equal(effectiveTier("dng", "premium"), "dng", "a card's own tier wins over the order's");
  // Every other letter is taken; X is new
  const letters = ["regular", "expedited", "premium", "ultra_premium", "elite", "fast_pass", "prep"].map(tierLetter);
  assert.ok(!letters.includes("X") && !letters.includes("U"));
  assert.deepEqual(DNG_TIER_OPTION, { value: "dng", label: "DO NOT WORK / DNG" });
});

test("no-work: refunded OR DNG is not worked on; the words", () => {
  assert.ok(isDngCard({ tier: "dng" }) && !isDngCard({ tier: "premium" }) && !isDngCard(null));
  assert.ok(isNotWorkedOn({ status: "refunded" }));
  assert.ok(isNotWorkedOn({ status: "active", tier: "dng" }));
  assert.ok(!isNotWorkedOn({ status: "active", tier: "premium" }));
  assert.ok(!isNotWorkedOn({ status: "in_progress" }), "a partly refunded / started card is worked on");
  assert.equal(DNG_NOTE, "DO NOT WORK: this card isn't being worked on. It goes back to the customer as is.");
  assert.equal(CUSTOMER_DNG_PILL, "Not being worked on");
  assert.equal(DNG_LABEL, "DO NOT WORK");
  assert.match(DNG_NO_STEP_TEXT, /^This card is DO NOT WORK \/ DNG, so it isn't worked on: no step, no Done, no new round\./);
  assert.equal(noWorkText({ status: "refunded", tier: "dng" }), REFUNDED_NO_STEP_TEXT, "refunded wins");
  assert.equal(noWorkText({ status: "active", tier: "dng" }), DNG_NO_STEP_TEXT);
  assert.equal(noWorkText({ status: "active", tier: "premium" }), null);
  assert.match(dngPlaceText("CD-2549-05"), /^CD-2549-05 is DO NOT WORK \/ DNG: it isn't worked on, so it stays in its bag/);
});

test("the order page's done pill counts DNG cards apart: '3/3 done · 1 DNG'", () => {
  const c = (completed: boolean, tier: string | null = null, status = "active") => ({ completed, status, tier });
  assert.equal(cardDoneCount([c(true), c(true), c(true), c(false, "dng")]).text, "3/3 done · 1 DNG");
  assert.deepEqual(cardDoneCount([c(true), c(false, "dng")]), { total: 1, done: 1, refunded: 0, dng: 1, allDone: true, text: "1/1 done · 1 DNG" });
  assert.equal(cardDoneCount([c(true), c(false, null, "refunded"), c(false, "dng")]).text, "1/1 done · 1 refunded · 1 DNG");
  assert.equal(cardDoneCount([c(false, "dng"), c(false, "dng")]).text, "Every card DNG");
  assert.equal(cardDoneCount([c(false, "dng"), c(false, null, "refunded")]).text, "1 refunded · 1 DNG");
  assert.equal(cardDoneCount([c(false, "dng", "refunded")]).text, "Every card refunded", "a refunded DNG card counts as refunded");
  // A DNG card ticked done (the old ship trigger) is still never counted as done work
  assert.equal(cardDoneCount([c(false), c(true, "dng")]).text, "0/1 done · 1 DNG");
});

// ─── Steps, Done, bags ───────────────────────────────────────────────────────

const ev = (cardId: string, stage: string, at: string, round = 1): StageEventRow => ({
  event_type: "stage_update", description: `Stage: ${stage} [card:${cardId}]`, metadata: { card_id: cardId, stage, round }, created_at: at,
});

test("steps: a DNG card is at no step, labelled DO NOT WORK, nothing next; planAdvance skips it", () => {
  const events = [ev("d1", "Humidor", "2026-11-20T15:00:00Z"), ev("w1", "Humidor", "2026-11-20T15:00:00Z")];
  const dng = { id: "d1", completed: false, current_round: 1, status: "active", tier: "dng" };
  assert.equal(currentStepOf(dng, events), null);
  assert.deepEqual(currentStepsOf([dng, { id: "w1", completed: false, tier: "premium" }], events), { w1: "Humidor" });
  const st = cardStageState(dng, events);
  assert.deepEqual([st.current, st.currentLabel, st.currentIndex, st.next, st.remainingStages], [null, "DO NOT WORK", -1, null, []]);
  assert.deepEqual(st.doneStages, ["Humidor"], "its history stays");
  assert.equal(cardStageState({ ...dng, status: "refunded" }, events).currentLabel, "Refunded");

  const planned = planAdvance({
    cards: [
      { id: "d1", current: null, completed: false, refunded: false, dng: true, awaiting: false, round: 1 },
      { id: "w1", current: null, completed: false, refunded: false, awaiting: false, round: 1 },
    ],
    cardIds: ["d1", "w1"], fromStage: null, toStage: "Humidor",
  });
  assert.ok(planned.ok);
  assert.deepEqual(planned.plan.moves.map((m) => m.cardId), ["w1"]);
  assert.deepEqual(planned.plan.skipped, [{ cardId: "d1", reason: "dng", current: null }]);
  const done = planAdvance({ cards: [{ id: "d1", current: null, completed: false, refunded: false, dng: true, awaiting: false, round: 1 }], cardIds: ["d1"], fromStage: null, toStage: "complete" });
  assert.ok(done.ok && done.plan.completes.length === 0 && done.plan.skipped[0].reason === "dng", "no Done either");
});

test("bags: DNG cards never count; a DNG bag is never complete", () => {
  const work = { completed: true, status: "active", tier: "premium" };
  const dng = { completed: false, status: "active", tier: "dng" };
  assert.ok(isBagComplete([work, dng]), "a stray DNG card doesn't hold a bag open");
  assert.ok(!isBagComplete([dng, dng]));
  assert.ok(!isBagComplete([{ ...dng, completed: true }]), "even ticked done by the old ship trigger");
  const state = cardStageState({ id: "x", completed: false, tier: "dng" }, []);
  assert.deepEqual(stageGroups([{ id: "x", refunded: false, dng: true, stage: state }]), []);
  assert.equal(bagPlaceOf({ bag: { id: "b", bag_code: "CD-1-X", location_id: null }, customer: "Pat Reyes", location: null, cards: [{ completed: false, refunded: false, dng: true }] }).finished, false);
});

test("due dates: a DNG bag has none ('pending', never needs review or SET DATE)", () => {
  const holidays = new Set<string>();
  assert.deepEqual(computeDueDate({ receivedOn: "2026-11-16", turnaroundDays: 20, holidays, tier: "dng" }), NO_WORK_DUE);
  assert.deepEqual(computeDueDate({ receivedOn: null, turnaroundDays: null, holidays, tier: "dng" }), { due_date: null, due_status: "pending", turnaround_days: null });
  assert.equal(computeDueDate({ receivedOn: "2026-11-16", turnaroundDays: 20, holidays, tier: "premium" }).due_status, "calculated");
});

const order: IntakeOrderRow = {
  id: "o1", order_number: "CD-2549", customer_name: "Pat Reyes", customer_email: null, customer_phone: null, status: "in_progress",
  payment_status: "paid", restoration_tier: "premium", inbound_method: "dropoff", customer_notes: null, created_at: "2026-11-16T15:00:00Z",
};
const cardRow = (id: string, seq: number, over: Partial<IntakeCardRow> = {}): IntakeCardRow => ({
  id, order_id: "o1", card_name: `Card ${seq}`, card_set: null, card_year: null, card_number: null, variation: null, notes: null,
  photo_urls: [], catalog_image_url: null, tier: null, status: "active", completed: false, completed_at: null, current_round: 1,
  created_at: "2026-11-16T15:00:00Z", card_seq: seq, card_code: `CD-2549-0${seq}`, bag_id: "bg", received_at: "2026-11-16T16:00:00Z",
  received_by: "gavin", awaiting_arrival: false, receiving_photo_urls: [], ...over,
});
const bagRow = (id: string, tier: string, code: string, over: Partial<TierBagRow> = {}): TierBagRow => ({
  id, order_id: "o1", tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-14", due_status: "calculated",
  turnaround_days: 20, due_note: null, completed_at: null, completion_seen_at: null, label_printed_at: null, source: "receiving",
  created_at: "2026-11-16T16:00:00Z", created_by: "gavin", ...over,
});

test("views: a DNG card is received and bagged like any card; its bag is 'dng', listed last, never complete", () => {
  const intake = buildOrderIntake({
    order,
    cards: [
      cardRow("c1", 1, { completed: true, completed_at: "2026-11-25T15:00:00Z" }),
      cardRow("c2", 2, { tier: "dng", bag_id: "bx" }),
      cardRow("c3", 3, { tier: "dng", bag_id: "bx" }),
    ],
    bags: [bagRow("bx", "dng", "CD-2549-X", { due_date: null, due_status: "pending", turnaround_days: null }), bagRow("bg", "premium", "CD-2549-G")],
    events: [],
  });
  const [gold, x] = intake.bags;
  assert.deepEqual([gold.code, x.code], ["CD-2549-G", "CD-2549-X"], "the DNG bag is last");
  assert.deepEqual([gold.dng, gold.cardCount, gold.completedCount, gold.complete], [false, 1, 1, true]);
  assert.deepEqual([x.dng, x.tierName, x.tierLetter, x.cardCount, x.completedCount, x.complete, x.dueDate], [true, "DO NOT WORK / DNG", "X", 2, 0, false, null]);
  assert.deepEqual(x.cards.map((c) => c.code), ["CD-2549-02", "CD-2549-03"], "its label lists its cards");
  assert.deepEqual(x.stageGroups, []);
  const c2 = intake.cards.find((c) => c.id === "c2")!;
  assert.deepEqual([c2.dng, c2.refunded, c2.tier, c2.tierName, c2.stage.currentLabel, c2.stage.next], [true, false, "dng", "DO NOT WORK / DNG", "DO NOT WORK", null]);
  assert.equal(intake.completion, "all cards done", "the cards worked on are done");
  assert.deepEqual([intake.counts.total, intake.counts.received, intake.counts.completed, intake.counts.dng], [3, 3, 1, 2]);
  assert.equal(intake.receiving, "received");
  assert.equal(bagView(bagRow("bx", "dng", "CD-2549-X"), { id: "o1", orderNumber: "CD-2549", customerName: "Pat", status: "in_progress" }, []).complete, false);
});

// ─── Switching a card to DNG (retier) ────────────────────────────────────────

const RORD: RetierOrder = { id: "o1", order_number: "CD-2549", status: "in_progress", payment_status: "paid", restoration_tier: "premium" };
const rc = (id: string, over: Partial<RetierCard> = {}): RetierCard => ({
  id, card_name: `Card ${id}`, card_code: `CD-2549-0${id.slice(-1)}`, card_seq: Number(id.slice(-1)), tier: null, status: "active",
  completed: false, bag_id: "bg", received_at: "2026-11-16T15:00:00Z", location_id: null, ...over,
});
const rb = (id: string, tier: string, code: string, over: Partial<RetierBag> = {}): RetierBag => ({
  id, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-14", due_status: "calculated", completed_at: null, source: "receiving", location_id: null, ...over,
});

test("retier: a received card to DNG moves to a new X bag with no due date; the words say 'no work'", () => {
  const r = planRetier({
    kind: "card", order: RORD, cards: [rc("c1"), rc("c2")], bags: [rb("bg", "premium", "CD-2549-G")], scope: ["c2"], tier: "dng",
    turnarounds: { premium: 20 }, holidays: new Set(),
  });
  assert.ok(r.ok && r.plan);
  assert.deepEqual(r.plan.target, {
    existingId: null, code: "CD-2549-X", tier: "dng", batch: 1, receivedOn: "2026-11-16", dueDate: null, dueStatus: "pending", turnaroundDays: null,
    source: "receiving", reopens: false, toOpenBags: false,
  });
  assert.equal(moveNeededText("card", r.plan.view, "2026-11-29"), "Card c2 is in bag CD-2549-G: changing its tier to DO NOT WORK / DNG moves it to bag CD-2549-X (new bag, no work).");
  assert.equal(
    retierEventText({ kind: "card", name: "Card c2", fromLabel: "Gold", toLabel: "DO NOT WORK / DNG", by: "gavin", tierChanged: true, today: "2026-11-29",
      moved: { count: 1, name: null, fromCodes: ["CD-2549-G"], removedCodes: [], to: { bagCode: "CD-2549-X", isNew: true, dueDate: null, tier: "dng" } } }),
    "Card c2: tier changed from Gold to DO NOT WORK / DNG by gavin; moved from bag CD-2549-G to CD-2549-X (new, no work)",
  );
  // A second card joins the X bag that exists
  const again = planRetier({
    kind: "card", order: RORD, cards: [rc("c1"), rc("c2", { tier: "dng", bag_id: "bx" })], bags: [rb("bg", "premium", "CD-2549-G"), rb("bx", "dng", "CD-2549-X", { due_date: null, due_status: "pending" })],
    scope: ["c1"], tier: "dng",
  });
  assert.ok(again.ok && again.plan && again.plan.target.existingId === "bx");
  // Back from DNG to Gold: into the Gold bag
  const back = planRetier({ kind: "card", order: RORD, cards: [rc("c1"), rc("c2", { tier: "dng", bag_id: "bx" })], bags: [rb("bg", "premium", "CD-2549-G"), rb("bx", "dng", "CD-2549-X")], scope: ["c2"], tier: "premium" });
  assert.ok(back.ok && back.plan && back.plan.target.existingId === "bg" && back.plan.view.from[0].willBeRemoved);
});

test("the tier lists: the card switch takes DNG, the order switch never does", () => {
  assert.ok(TIER_CHANGE_TIERS.includes("dng"));
  assert.ok(!ORDER_TIER_CHANGE_TIERS.includes("dng"));
  assert.deepEqual(ORDER_TIER_CHANGE_TIERS, TIER_CHANGE_TIERS.filter((t) => t !== "dng"));
});

// ─── Tracking: holders, desks, Done ──────────────────────────────────────────

test("tracking: a DNG card goes in no holder or desk and is never Done; Take out still works", () => {
  const card: PlanCard = { id: "d1", code: "CD-2549-02", name: "Card 2", orderId: "o1", bagId: "bx", locationId: "clamp", refunded: false, dng: true, received: true, completed: false, current: null, round: 1 };
  const clamp = { id: "clamp7", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station" as const, stage: "Clamp Work" };
  const desk = { id: "desk", code: "LOC-DESK", name: "DESK", kind: "other" as const, stage: null };
  for (const [action, target] of [["assign", clamp], ["assign", desk], ["done", null]] as const) {
    const p = planCards({ action, target, cardIds: ["d1"], cards: [card] });
    assert.deepEqual([p.moves.length, p.results[0].ok, p.results[0].message], [0, false, dngPlaceText("CD-2549-02")], action);
  }
  const out = planCards({ action: "release", target: null, cardIds: ["d1"], cards: [card] });
  assert.equal(out.moves.length, 1, "Take out puts it back in its bag");
});

// ─── Shipping: no label or charge of its own ─────────────────────────────────

test("return shipping: DNG is never a package of its own (checkout, add cards)", () => {
  assert.deepEqual(returnGroups(["premium", "dng", "regular"]), ["premium", "regular"]);
  assert.equal(returnShipmentCount(["premium", "dng"]), 1);
  assert.equal(returnShipmentCount(["dng"]), 1, "an order of DNG cards alone still comes back in one package");
  assert.equal(addsReturnShipment(["dng"], "premium"), false, "its one package is the one the new cards go in");
  assert.equal(addsReturnShipment(["premium"], "dng"), false);
  assert.equal(addsReturnShipment(["premium", "dng"], "regular"), true);
});

type SBag = { id: string; bag_code: string; tier: string };
const sb = (id: string, tier: string, code: string): SBag => ({ id, tier, bag_code: code });
const sc = (id: string, bag: string | null, tier: string | null = null, over: Record<string, unknown> = {}) => ({ id, bag_id: bag, status: "active", tier, completed: true, ...over });
const ship = (bag: string, status: BagShipmentRow["status"], claimed: string) => ({ bag_id: bag, status, claimed_at: claimed });

test("liveBags / dngCarrier: the DNG bag rides in another bag's package; alone it ships as usual", () => {
  const bags = [sb("g", "premium", "CD-1-G"), sb("b", "regular", "CD-1-B"), sb("x", "dng", "CD-1-X")];
  const cards = [sc("1", "g", "premium"), sc("2", "b", "regular"), sc("3", "x", "dng", { completed: false }), sc("4", "x", "dng", { completed: false })];
  assert.deepEqual(liveBags(bags, cards).bags.map((b) => b.id), ["g", "b"]);
  assert.ok(!dngShipsAlone(cards));
  // No label yet: both bags list the DNG cards (whichever is packed first takes them)
  assert.deepEqual(dngCarrier(bags, cards, []), { dngCardIds: ["3", "4"], carrier: null, listOn: ["g", "b"], alone: false });
  // The Bronze bag's label was bought first: it is the carrier, Gold stops listing them
  const shipments = [ship("b", "purchased", "2026-11-28T10:00:00Z"), ship("g", "claimed", "2026-11-28T11:00:00Z")];
  assert.deepEqual(dngCarrier(bags, cards, shipments).listOn, ["b"]);
  // Shipping back: only the bags with work count, so the order goes back without an X label
  const sent = [{ ...ship("g", "shipped", "2026-11-28T10:00:00Z") }, { ...ship("b", "shipped", "2026-11-28T11:00:00Z") }] as BagShipmentRow[];
  assert.ok(everyBagShipped(bags, cards, sent));
  // Every card DNG: its bag is the order's one package
  const alone = [sc("3", "x", "dng"), sc("4", "x", "dng")];
  assert.deepEqual(liveBags([bags[2]], alone).bags.map((b) => b.id), ["x"]);
  assert.deepEqual(dngCarrier([bags[2]], alone, []), { dngCardIds: ["3", "4"], carrier: null, listOn: [], alone: true });
  // A DNG card not received yet (no bag) isn't listed, and keeps the order from shipping back by itself
  assert.deepEqual(dngCarrier(bags, [...cards.slice(0, 2), sc("5", null, "dng")], []).dngCardIds, []);
});

const TO: TrackOrderRow = { id: "o1", order_number: "CD-1", customer_name: "Pat", customer_email: null, status: "completed", restoration_tier: "premium" };
const tb = (id: string, tier: string, code: string): TrackBagRow => ({ id, order_id: "o1", bag_code: code, tier, batch: 1, due_date: null, completed_at: null, source: "receiving", location_id: null, located_at: null });
const tc = (id: string, bag: string, over: Partial<TrackCardRow> = {}): TrackCardRow => ({
  id, order_id: "o1", card_name: `Card ${id}`, card_set: null, card_year: null, card_number: null, tier: null, status: "active", completed: true,
  completed_at: null, current_round: 1, card_seq: Number(id), card_code: `CD-1-0${id}`, bag_id: bag, received_at: "2026-11-16T15:00:00Z",
  awaiting_arrival: false, photo_urls: [], receiving_photo_urls: [], catalog_image_url: null, location_id: null, located_at: null, ...over,
});
const sctx = (bags: TrackBagRow[], clamp = false) => ({
  orders: new Map([["o1", TO]]), bags: new Map(bags.map((b) => [b.id, b])), events: new Map(),
  locations: new Map(clamp ? [["clamp", { id: "clamp", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station" as const, station: "clamp", serial: 7, stage: "Clamp Work" }]] : []),
});

test("ship check: DNG cards go back as they are; a DNG bag alone is ready only when the order is all DNG", () => {
  const x = tb("x", "dng", "CD-1-X");
  const cards = [tc("2", "x", { tier: "dng", completed: false }), tc("3", "x", { tier: "dng", completed: false })];
  const check = buildShipCheck({ scope: "bag", order: TO, bags: [x], cards, ctx: sctx([x]), dngShipsAlone: false });
  assert.deepEqual([check.ready, check.cards.map((c) => [c.status, c.dng]), check.counts.dng], [false, [["dng", true], ["dng", true]], 2]);
  assert.equal(check.bags[0].cardCount, 2);
  const aloneCheck = buildShipCheck({ scope: "bag", order: TO, bags: [x], cards, ctx: sctx([x]), dngShipsAlone: true });
  assert.ok(aloneCheck.ready);
  // One switched to DNG while it sat in a clamp holds things up until it's back in the bag
  const out = buildShipCheck({ scope: "bag", order: TO, bags: [x], cards: [tc("2", "x", { tier: "dng", completed: false, location_id: "clamp" })], ctx: sctx([x], true), dngShipsAlone: true });
  assert.deepEqual([out.ready, out.cards[0].status], [false, "in_slot"]);
  // A Gold bag with its work done is ready, whatever the DNG cards elsewhere
  const g = tb("g", "premium", "CD-1-G");
  assert.ok(buildShipCheck({ scope: "bag", order: TO, bags: [g], cards: [tc("1", "g")], ctx: sctx([g]) }).ready);
  assert.equal(shipCheckStatus({ refunded: false, dng: true, done: false, location: null }), "dng");
});

test("packing words: the DNG cards' marks, the DNG bag's summary and the cards to add", () => {
  const dngIn = { id: "2", code: "CD-1-02", name: "Card 2", bagId: "x", bagCode: "CD-1-X", done: false, location: null, lastSeen: null, status: "dng" as const, refunded: false, dng: true };
  const dngOut = { ...dngIn, id: "3", status: "in_slot" as const, location: { id: "c", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station" as const, station: "clamp", serial: 7, stage: "Clamp Work" } };
  assert.deepEqual(checkMark(dngIn), { tone: "dng", text: "DO NOT WORK · in bag CD-1-X" });
  assert.deepEqual(checkMark(dngOut), { tone: "warn", text: "DO NOT WORK · still in CLAMP 07" });
  const split = splitCheck([dngIn, dngOut]);
  assert.deepEqual([split.live.length, split.refunded.length, split.dng.length], [0, 0, 2]);
  assert.equal(checkSummary({ cards: [dngIn, dngOut] }), "2 DO NOT WORK cards · 1 DO NOT WORK card still out");
  assert.equal(checkPasses({ cards: [dngIn], ready: false }), false, "not alone: its cards go in another package");
  assert.equal(checkPasses({ cards: [dngIn], ready: true }), true);
  assert.deepEqual(dngAddSummary([dngIn]), { ok: true, text: "1 to add · in its bag" });
  assert.deepEqual(dngAddSummary([dngIn, dngOut]), { ok: false, text: "2 to add · 1 still out" });
  assert.equal(DNG_ADD_HEADING, "DO NOT WORK cards to add to this package");
  assert.match(DNG_BAG_TEXT, /^This is the DO NOT WORK \/ DNG bag, so it gets no label of its own: its cards go back as they are, in the package of another bag of this order\.$/);
});

test("the ship check page: a DNG card here goes in the box as it is; an all-DNG order can pass", () => {
  assert.equal(shipRowStatus({ refunded: false, dng: true, done: false, awaiting: false, place: null, received: true }), "dng");
  assert.equal(shipRowStatus({ refunded: false, dng: true, done: false, awaiting: false, place: { code: "LOC-CLAMP-07", kind: "station" }, received: true }), "in_slot");
  assert.ok(goesInBox({ status: "dng", received: true }) && !goesInBox({ status: "dng", received: false }));
  assert.deepEqual(shipCounts(["ok", "dng"]), { ok: 1, notDone: 0, inSlot: 0, refunded: 0, dng: 1, notReceived: 0 });
  assert.ok(allCardsOk(["dng", "dng"]));
  assert.ok(!allCardsOk(["dng", "not_done"]));
});

// ─── The services, against the in-memory Supabase ───────────────────────────

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let mock: Mock;
let admin: SupabaseClient;
let svc: typeof import("@/lib/intake/shipping/bag-shipments");
const realFetch = globalThis.fetch;

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const O = uid(1), O_ALONE = uid(2), O_NEW = uid(3);
const B_G = uid(11), B_X = uid(12), B_XA = uid(13);
const C_GOLD = uid(21), C_DNG = uid(22), C_DNG2 = uid(23), C_ALONE = uid(24), C_NEW_G = uid(25), C_NEW_X = uid(26);
const CLAMP_ID = uid(31);
const US = { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" };

function seed(): Record<string, Row[]> {
  const order = (oid: string, num: string, over: Row = {}): Row => ({
    id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: `${num.toLowerCase()}@example.com`, customer_phone: "555", status: "in_progress",
    payment_status: "paid", restoration_tier: "premium", inbound_method: "dropoff", created_at: "2026-11-16T15:00:00+00:00", updated_at: "2026-11-16T15:00:00+00:00",
    ship_from_address: US, ship_to_address: {}, subtotal_cents: 11999, total_cents: 11999, refunded_cents: 0, shipping_cents: 0, slab_crack_count: 0,
    instagram_feature: false, gift_card_discount_cents: 0, return_label_url: null, tracking_number: null, return_service_level: null, return_carrier: null,
    insurance_type: null, insurance_declared_value_cents: null, admin_notes: null, ...over,
  });
  const card = (cid: string, oid: string, seq: number, num: string, over: Row = {}): Row => ({
    id: cid, order_id: oid, card_name: `Card ${seq}`, card_set: "Base Set", card_year: "1999", card_number: `${seq}/102`, tier: null, status: "active",
    completed: false, completed_at: null, current_round: 1, created_at: "2026-11-16T15:00:00+00:00", card_seq: seq, card_code: `${num}-0${seq}`, bag_id: null,
    received_at: "2026-11-16T16:00:00+00:00", received_by: "gavin", awaiting_arrival: false, location_id: null, located_at: null, photo_urls: [],
    receiving_photo_urls: [], catalog_image_url: null, estimated_value_cents: 10000, slab_removal_selected: false, pregrade_selected: false, refunded_cents: 0, ...over,
  });
  const bag = (bid: string, oid: string, tier: string, code: string, over: Row = {}): Row => ({
    id: bid, order_id: oid, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-14", due_status: "calculated", turnaround_days: 20,
    due_note: null, completed_at: null, completion_seen_at: null, label_printed_at: null, source: "receiving", created_at: "2026-11-16T16:00:00+00:00",
    created_by: "gavin", location_id: null, located_at: null, ...over,
  });
  return {
    orders: [order(O, "CD-7001"), order(O_ALONE, "CD-7002", { restoration_tier: null, total_cents: 0, subtotal_cents: 0 }), order(O_NEW, "CD-7003", { status: "awaiting_cards" })],
    tier_bags: [
      bag(B_G, O, "premium", "CD-7001-G"),
      bag(B_X, O, "dng", "CD-7001-X", { due_date: null, due_status: "pending", turnaround_days: null }),
      bag(B_XA, O_ALONE, "dng", "CD-7002-X", { due_date: null, due_status: "pending", turnaround_days: null }),
    ],
    cards: [
      card(C_GOLD, O, 1, "CD-7001", { tier: "premium", bag_id: B_G }),
      card(C_DNG, O, 2, "CD-7001", { tier: "dng", bag_id: B_X }),
      card(C_DNG2, O, 3, "CD-7001", { tier: "premium", bag_id: B_G }),
      card(C_ALONE, O_ALONE, 1, "CD-7002", { tier: "dng", bag_id: B_XA }),
      card(C_NEW_G, O_NEW, 1, "CD-7003", { tier: "premium", received_at: null, received_by: null, card_code: null, card_seq: null }),
      card(C_NEW_X, O_NEW, 2, "CD-7003", { tier: "dng", received_at: null, received_by: null, card_code: null, card_seq: null }),
    ],
    order_events: [],
    restoration_settings: [{ tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 }],
    store_config: [],
    business_holidays: [],
    bag_shipments: [],
    card_moves: [],
    locations: [
      { id: CLAMP_ID, code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, stage: "Clamp Work", capacity: 1, sort: 7, active: true, created_at: "2026-11-01T00:00:00Z" },
      { id: uid(32), code: "LOC-SHIP", name: "Shipping", kind: "shipping", sort: 1000, active: true, created_at: "2026-11-01T00:00:00Z" },
    ],
  };
}
const table = (t: string) => mock.store.table(t);
const cardOf = (cid: string) => table("cards").find((r) => r.id === cid)!;
const stageEvents = () => table("order_events").filter((e) => e.event_type === "stage_update");

function fakeShippo() {
  const calls = { shipments: [] as Row[] };
  let labels = 0;
  const port: ShippoPort = {
    async createShipment(input) {
      calls.shipments.push(input as unknown as Row);
      return { rates: [{ objectId: "rate_priority", provider: "USPS", amount: "9.85", currency: "USD", estimatedDays: 2, servicelevel: { name: "Priority Mail", token: "usps_priority" } }] };
    },
    async createTransaction() {
      labels++;
      return { httpStatus: 201, body: { status: "SUCCESS", label_url: `https://shippo.test/label-${labels}.pdf`, tracking_number: `9400DNG${labels}`, tracking_url_provider: "https://tools.usps.com/track", object_id: `tx_${labels}` } };
    },
    async rateInfo() { return { provider: "USPS", service: "Priority Mail", amount: "9.85" }; },
  };
  return { port, calls };
}

before(async () => {
  process.env.SHIPPO_API_TOKEN ??= "shippo_test_dummy";
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      return new Response(JSON.stringify({ id: "email-1" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("goshippo.com")) throw new Error(`a test reached Shippo: ${url}`);
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  svc = await import("@/lib/intake/shipping/bag-shipments");
});
beforeEach(() => mock.store.load({ tables: seed() }));
after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

test("service: the step, Done and round refuse a DNG card (409, nothing written, no step email or text)", async () => {
  const step = await setCardStage(admin, { orderId: O, cardId: C_DNG, stage: "Humidor", by: "gavin" });
  assert.deepEqual(step, { ok: false, status: 409, error: DNG_NO_STEP_TEXT });
  const done = await toggleCardCompletion(admin, { cardId: C_DNG, by: "gavin" });
  assert.deepEqual(done, { ok: false, status: 409, error: DNG_NO_STEP_TEXT });
  assert.equal(cardOf(C_DNG).completed, false);
  const bulk = await advanceCards(admin, { orderId: O, cardIds: [C_GOLD, C_DNG], fromStage: null, toStage: "Humidor", by: "gavin" });
  assert.ok(bulk.ok);
  assert.deepEqual(bulk.moved.map((m) => m.cardId), [C_GOLD]);
  assert.deepEqual(bulk.skipped.map((s) => [s.cardId, s.reason]), [[C_DNG, "dng"]]);
  assert.deepEqual(stageEvents().map((e) => (e.metadata as Row).card_id), [C_GOLD], "no stage event for the DNG card, so no step email or text");
});

test("service: the last Gold card done completes the order; the DNG card doesn't hold it open", async () => {
  await toggleCardCompletion(admin, { cardId: C_GOLD, by: "gavin" });
  const last = await toggleCardCompletion(admin, { cardId: C_DNG2, by: "gavin" });
  assert.ok(last.ok && last.orderCompletion?.completed, JSON.stringify(last));
  assert.equal(table("orders").find((o) => o.id === O)!.status, "completed");
  assert.ok(table("tier_bags").find((b) => b.id === B_G)!.completed_at, "the Gold bag is finished");
  assert.equal(table("tier_bags").find((b) => b.id === B_X)!.completed_at, null, "the DNG bag never is");
});

test("service: switching a received card to DNG moves it to the X bag (no money, no email); the order switch refuses DNG", async () => {
  const asked = await changeCardTier(admin, { cardId: C_DNG2, tier: "dng", by: "gavin" });
  assert.ok(!asked.ok && asked.moveNeeded);
  assert.equal(asked.error, "Card 3 is in bag CD-7001-G: changing its tier to DO NOT WORK / DNG moves it to bag CD-7001-X (no work).");
  const moved = await changeCardTier(admin, { cardId: C_DNG2, tier: "dng", confirmMove: true, by: "gavin" });
  assert.ok(moved.ok && moved.moves?.[0].to.bagCode === "CD-7001-X", JSON.stringify(moved));
  assert.deepEqual([cardOf(C_DNG2).tier, cardOf(C_DNG2).bag_id, cardOf(C_DNG2).card_code], ["dng", B_X, "CD-7001-03"]);
  const o = table("orders").find((r) => r.id === O)!;
  assert.deepEqual([o.total_cents, o.refunded_cents, o.status], [11999, 0, "in_progress"], "no money moves");
  assert.deepEqual(table("order_events").map((e) => [e.event_type, e.is_customer_visible]), [["tier_changed", false]]);

  const orderTry = await changeOrderTier(admin, { orderId: O, tier: "dng", by: "gavin" });
  assert.deepEqual(orderTry, { ok: false, status: 400, error: "DO NOT WORK / DNG is set card by card: change each card's tier instead." });
});

test("service: receiving a DNG card makes its own X bag with no due date", async () => {
  const r = await receiveCards(admin, { orderId: O_NEW, cardIds: [C_NEW_G, C_NEW_X], receivedOn: "2026-11-16", by: "gavin" });
  assert.ok(r.ok, JSON.stringify(r));
  const x = r.bags.find((b) => b.tier === "dng")!;
  assert.deepEqual([x.code, x.dueDate, x.dueStatus], ["CD-7003-X", null, "pending"]);
  assert.equal(r.bags.find((b) => b.tier === "premium")!.code, "CD-7003-G");
  assert.equal(cardOf(C_NEW_X).bag_id, x.id);
});

test("service: packing: the X bag gets no label; the Gold bag lists the DNG cards and its label carries them", async () => {
  const xPage = await svc.loadPacking(admin, B_X);
  assert.ok(xPage.ok);
  assert.deepEqual([xPage.body.next, xPage.body.canBuy, xPage.body.blocked, xPage.body.dngNote], ["blocked", false, DNG_BAG_TEXT, DNG_BAG_TEXT]);
  assert.equal(xPage.body.dngCards, undefined);

  // Gold's work isn't done yet: it lists the DNG card all the same
  const gPage = await svc.loadPacking(admin, B_G);
  assert.ok(gPage.ok);
  assert.deepEqual(gPage.body.dngCards?.map((c) => [c.code, c.status, c.bagCode]), [["CD-7001-02", "dng", "CD-7001-X"]]);
  assert.deepEqual(gPage.body.packages.map((p) => p.bagCode), ["CD-7001-G"], "one package back: the X bag is no package");

  // A DNG card out of its bag holds Gold's label
  Object.assign(table("cards").find((c) => c.id === C_GOLD)!, { completed: true, completed_at: "2026-11-25T15:00:00Z" });
  Object.assign(table("cards").find((c) => c.id === C_DNG2)!, { completed: true, completed_at: "2026-11-25T15:00:00Z" });
  Object.assign(table("cards").find((c) => c.id === C_DNG)!, { location_id: CLAMP_ID, located_at: "2026-11-25T15:00:00Z" });
  const held = await svc.loadPacking(admin, B_G);
  assert.ok(held.ok);
  assert.equal(held.body.next, "blocked");
  assert.match(held.body.blocked ?? "", /^1 DO NOT WORK card goes in this package and is still out of its bag: CD-7001-02 \(in CLAMP 07\)\. Put it back in the bag first\.$/);
  Object.assign(table("cards").find((c) => c.id === C_DNG)!, { location_id: null, located_at: null });

  const ready = await svc.loadPacking(admin, B_G);
  assert.ok(ready.ok && ready.body.next === "buy", JSON.stringify(ready.ok && ready.body.blocked));
  const shippo = fakeShippo();
  const bought = await svc.buyBagLabel(admin, { bagId: B_G, by: "gavin" }, { shippo: shippo.port, preview: false });
  assert.ok(bought.ok, JSON.stringify(bought));
  assert.equal(table("bag_shipments").filter((s) => s.bag_id === B_X).length, 0, "no label for the X bag");
  // Once Gold has its label it is the carrier: the X bag's page says where they go
  const after = await svc.loadPacking(admin, B_G);
  assert.ok(after.ok && after.body.dngCards?.length === 1);
  const shipped = await svc.markBagShipped(admin, { bagId: B_G, by: "gavin" }, { preview: false });
  assert.ok(shipped.ok, JSON.stringify(shipped));
  assert.equal(shipped.body.orderShipped, true, "the order goes back with no X label of its own");
  assert.equal(table("orders").find((o) => o.id === O)!.status, "shipped_back");
});

test("service: an order whose every card is DNG ships its X bag as one package, as usual", async () => {
  const page = await svc.loadPacking(admin, B_XA);
  assert.ok(page.ok);
  assert.deepEqual([page.body.next, page.body.blocked, page.body.dngNote, page.body.dngCards], ["buy", null, undefined, undefined]);
  assert.ok(page.body.check.ready);
  assert.deepEqual(page.body.packages.map((p) => p.bagCode), ["CD-7002-X"]);
});

// ─── The printed bag label ──────────────────────────────────────────────────

test("the bag label: a DNG bag says DNG with a black DO NOT WORK pill, and NO WORK where the due date goes", async () => {
  const { DNG_MARK, dueParts, planBagLabel } = await import("@/lib/intake/labels/layout");
  const { fullWidthPoints, stockPoints } = await import("@/lib/intake/labels/stock");
  const label = {
    bagCode: "CD-2549-X", tierName: "DNG", orderNumber: "CD-2549", customerName: "Pat Reyes", receivedOn: "2026-11-16", dueDate: null, dueStatus: "pending", dng: true,
    cards: [{ seq: 2, code: "CD-2549-02", name: "Charizard", year: "1999", set: "Base Set", number: "4" }],
  };
  assert.equal(DNG_MARK, "DO NOT WORK");
  assert.deepEqual(dueParts(label), { weekday: "", date: "NO WORK", year: "" });
  for (const [name, stock] of [["4x6", stockPoints("4x6", 3.2)], ["4x3", stockPoints("4x3", 4)], ["50x80mm", fullWidthPoints("50x80mm")]] as const) {
    const { page, fit } = planBagLabel(label, stock);
    const texts = page.elements.filter((e): e is Extract<typeof e, { kind: "text" }> => e.kind === "text");
    const word = texts.find((t) => t.text === "DO NOT WORK");
    assert.ok(word, `${name}: the DO NOT WORK mark is printed`);
    assert.equal(word.color, "paper", "white on its pill");
    assert.ok(page.elements.some((e) => e.kind === "rect" && e.fill === "ink" && e.x <= word.x && e.x + e.w >= word.x + word.width), "on a black pill");
    assert.ok(texts.some((t) => t.text === "NO WORK"), `${name}: NO WORK in the due block`);
    assert.ok(fit.refundedMark === "beside" || fit.refundedMark === "below");
    assert.ok(texts.some((t) => t.text === "Charizard"), "its card is listed");
    assert.ok(texts.some((t) => t.text === "DNG"), "the tier prints DNG");
  }
  // An ordinary bag has neither
  const gold = planBagLabel({ ...label, bagCode: "CD-2549-G", tierName: "Gold", dng: undefined, dueDate: "2026-12-14", dueStatus: "calculated" }, stockPoints("4x6", 3.2));
  assert.ok(!gold.page.elements.some((e) => e.kind === "text" && (e.text === "DO NOT WORK" || e.text === "NO WORK")));
});
