/**
 * The plain Scan page's flow (components/intake/scan/scan-flow.ts; owner, Nov
 * 26 2026: "if I scan a humidity press for example that has a card, it pulls
 * up the order and then if I scan another spot that has nothing in it twice,
 * it auto moves that card to the empty spot that I scanned"; and "when a card
 * is attached to a spot, I want to be able to see the notes when I scan on
 * the spot along with the photo"): what each scan and tap does given the
 * picked card and the waiting move, its words (flow-text.ts), the notes the
 * Scan page's reads add (summaries.ts cardNotes), then the saves the flow
 * sends, end to end against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs). Customer emails are caught at
 * fetch (Resend's API calls).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  MOVED_SHOW_MS, PENDING_MS, afterLookup, afterSave, afterScanProblem, autoPick, backToList, bagCardList, cancelPending, canMove, cardActions,
  clearShownMessage, expirePending, hideMessage, listOfBag, listOfCard, listOfOrder, panelOf, pickCard, pickedCard, planScan, quickRepeat, refreshCard, refreshList, saveCall,
  spotRole, startFlow, startSave, tapSave, tapStep, toDo, type FlowState, type Found, type Panel, type SaveCall, type SaveOutcome, type Step,
} from "@/components/intake/scan/scan-flow";
import {
  DONE_HINT, DONE_IN_BAG_HINT, DONE_OUT_HINT, NOTE_TITLES, PENDING_SUB, PICKED_SUB, READY_SUB, OPEN_ORDER_LABEL, SAVE_BUSY_TEXT, STEP_NOT_NOW_TEXT, SWITCHED_OFF_TEXT,
  TAKE_OUT_HINT, addAnywayText, backLabel, bagGroupTitle, holderFullTitle, cardDetails, cardNoteList, dueLine, closeMatchesText, emptyListText, emptySpotText, hasCardNotes,
  inItNowText, listCountText, moveHints, movedTitle, noExactMatchText, placeLine, rowStepLine, savingTitle, searchHeading, seeAllLabel, stationForStep, stepLine,
  stepSetTitle, takenOutText, whereText,
} from "@/components/intake/scan/flow-text";
import { cardNotes } from "@/lib/intake/tracking/summaries";
import { deskRefs } from "@/lib/intake/tracking/desk";
import type {
  LocationRef, TrackActionResponse, TrackBagSummary, TrackCardSummary, TrackOrderSummary, TrackSlotSummary,
} from "@/lib/intake/tracking/types";

// ─── Fixtures ───────────────────────────────────────────────────────────

const T0 = Date.parse("2026-11-26T15:00:00Z");

const place = (code: string, name: string, kind: LocationRef["kind"] = "station", stage: string | null = null): LocationRef =>
  ({ id: `id-${code}`, code, name, kind, station: kind === "station" ? code.split("-")[1].toLowerCase() : null, serial: null, stage });
const CLAMP7 = place("LOC-CLAMP-07", "CLAMP 07", "station", "Clamp Work");
const CLAMP8 = place("LOC-CLAMP-08", "CLAMP 08", "station", "Clamp Work");
const PRESS2 = place("LOC-HEAT-PRESS-02", "HEAT PRESS 02", "station", "Heat Press");
const DESK = place("LOC-DESK", "DESK", "other");
const DONE = place("LOC-DONE", "Done", "done");
const SHELF = place("LOC-SHELF-20261207", "DUE MON DEC 7", "shelf");
const OPEN_BAGS = place("LOC-OPEN-BAGS", "OPEN BAGS", "other");

function card(n: number, over: Partial<TrackCardSummary> = {}): TrackCardSummary {
  const code = `CD-2549-${String(n).padStart(2, "0")}`;
  return {
    id: `card-${n}`, code, name: `Charizard ${n}`, set: "Base Set", year: "1999", number: `${n}/102`, tier: "premium", tierName: "Gold",
    customer: "Maria Reyes", orderNumber: "CD-2549", orderId: "order-1", bagId: "bag-1", bagCode: "CD-2549-G", dueDate: "2026-12-07",
    stage: null, stageLabel: "Not started", round: 1, done: false, refunded: false, awaiting: false, received: true,
    location: null, locatedAt: null, bagLocation: null, photoUrl: null, photos: [], photosUrl: "/p", cardUrl: `/admin/receiving/card/card-${n}`,
    ...over,
  };
}

function spot(loc: LocationRef, cards: TrackCardSummary[] = [], over: Partial<TrackSlotSummary> = {}): TrackSlotSummary {
  return {
    ...loc, stationName: null, capacity: loc.kind === "station" ? 1 : null, stageLabel: loc.stage, dueDate: null, sort: 0, active: true,
    createdAt: "2026-11-24T00:00:00Z", createdBy: null, qrUrl: `HTTPS://THECARDDOC1.COM/Q/${loc.code}`,
    cardCount: cards.length, free: true, overCapacity: false, cards: cards.map((c) => ({ ...c, location: loc })), bags: [], ...over,
  };
}

function bag(cards: TrackCardSummary[]): TrackBagSummary {
  return {
    id: "bag-1", code: "CD-2549-G", tier: "premium", tierName: "Gold", orderId: "order-1", orderNumber: "CD-2549", customer: "Maria Reyes",
    dueDate: "2026-12-07", cardCount: cards.length, doneCount: 0, complete: false, location: SHELF, locatedAt: null, photosUrl: "/p", cards,
  };
}

const at = (loc: LocationRef, over: Partial<TrackCardSummary> = {}) => ({ location: loc, locatedAt: "2026-11-24T15:00:00Z", ...over });

function response(over: Partial<TrackActionResponse> & { cardId: string }): TrackActionResponse {
  const { cardId, ...rest } = over;
  return {
    location: null, results: [{ cardId, code: null, name: null, ok: true, changed: true, message: "Done." }], message: "Done.",
    changed: 1, emailedOrders: [], bagsCompleted: [], freed: [], ...rest,
  };
}

/** Run a scan of `code` through the flow as the page does: plan, then the save or the lookup. */
function scan(state: FlowState, code: string, found: Found | null, now: number): { plan: ReturnType<typeof planScan>; step: Step | null; state: FlowState } {
  const plan = planScan(state, code, now);
  if (plan.do === "save") return { plan, step: null, state: startSave(state, plan.save) };
  if (plan.do === "wait") return { plan, step: null, state };
  assert.ok(found, `scan of ${code} needed a lookup`);
  const step = afterLookup(state, found, now);
  return { plan, step, state: step.state };
}

const spotFound = (s: TrackSlotSummary): Found => ({ kind: "spot", spot: s });
/** The panel's title and line, whatever it shows. */
const titleOf = (p: Panel) => (p.kind === "message" ? p.message.title : p.title);
const subOf = (p: Panel) => (p.kind === "message" ? p.message.sub : p.kind === "saving" ? undefined : p.sub);

/** A flow with `c` picked (as after scanning the spot it is in, or a bag with only it). */
function picking(c: TrackCardSummary): FlowState {
  return { ...startFlow(), screen: { kind: "card", card: c, from: null } };
}

// ─── Plain, bags and orders ─────────────────────────────────────────────

test("plain by default: 'Ready to scan' ('Getting ready…' until listening), nothing picked, nothing waiting", () => {
  const s = startFlow();
  assert.deepEqual(panelOf(s), { kind: "ready", title: "Ready to scan", sub: READY_SUB });
  assert.equal(titleOf(panelOf(s, false)), "Getting ready…");
  assert.equal(pickedCard(s), null);
  assert.deepEqual(planScan(s, "LOC-CLAMP-07", T0), { do: "lookup" });
});

const HUMIDITY3 = place("LOC-HUMIDITY-PRESS-03", "HUMIDITY PRESS 03", "station", "Humidity Press");
const HUMIDITY1 = place("LOC-HUMIDITY-PRESS-01", "HUMIDITY PRESS 01", "station", "Humidity Press");
/** At a step on the website (the step buttons), in no spot. */
const atStep = (stage: string, over: Partial<TrackCardSummary> = {}): Partial<TrackCardSummary> => ({ stage, stageLabel: stage === "Book" ? "Drying" : stage, ...over });

test("a bag: EVERY card wherever it is (in the bag, in a holder, on a desk, at a step with no spot, done, refunded, not arrived); tap one", () => {
  // Owner, Nov 28 2026: "it doesnt just have to be in the bag right now ... if something is in humidity press, I have to be able to do it"
  const cards = [
    card(1), card(2, { location: SHELF }), card(3, at(CLAMP7, atStep("Clamp Work"))), card(4, { done: true, stageLabel: "Done" }),
    card(5, atStep("Humidity Press")), card(6, at(DESK, atStep("Heat Press"))), card(7, { location: OPEN_BAGS }),
    card(8, { refunded: true }), card(9, { awaiting: true, received: false, bagId: null }),
  ];
  const several = scan(startFlow(), "CD-2549-G", { kind: "bag", bag: bag(cards) }, T0);
  assert.equal(several.step?.sound, null);
  assert.equal(several.state.screen.kind, "list");
  const list = several.state.screen.kind === "list" ? several.state.screen.list : null;
  assert.deepEqual(list?.cards.map((c) => c.id), cards.map((c) => c.id), "every card, in the bag's order");
  assert.deepEqual([list?.total, list?.done, list?.groups], [8, 1, undefined], "not refunded: 8, 1 done; a bag has no groups");
  assert.equal(list && listCountText(list.done, list.total), "1 of 8 done");
  assert.equal(list?.dueDate, "2026-12-07");
  assert.equal(pickedCard(several.state), null, "nothing picked until a card is tapped");
  assert.equal(panelOf(several.state).kind, "ready");
  // Each says where it is and its step
  assert.deepEqual(list!.cards.map((c) => [placeLine(c), rowStepLine(c)]), [
    ["In the bag", "Step: Not started"], ["In the bag", "Step: Not started"], ["In CLAMP 07", "Step: Clamp Work"], ["Done, back in the bag", null],
    ["No spot yet", "Step: Humidity Press"], ["On DESK", "Step: Heat Press"], ["In the bag", "Step: Not started"], ["Refunded", null], ["Not received yet", null],
  ]);

  // Tap the Humidity Press card (no spot): picked, the list kept for "Back"
  const tapped = pickCard(several.state, list!.cards[4]);
  assert.equal(pickedCard(tapped)?.id, "card-5");
  assert.equal(tapped.screen.kind === "card" && !!tapped.screen.direct, false, "tapped from the list it saw");
  assert.equal(tapped.screen.kind === "card" && tapped.screen.from && backLabel(tapped.screen.from.source, tapped.screen.from.title), "Back to bag CD-2549-G");
  assert.equal(backToList(tapped).screen.kind, "list");
  assert.equal(pickedCard(backToList(tapped)), null);
  // Tap the card in CLAMP 07, or the one on the desk: picked, wherever they are
  assert.equal(pickedCard(pickCard(several.state, list!.cards[2]))?.location?.code, CLAMP7.code);
  assert.equal(pickedCard(pickCard(several.state, list!.cards[5]))?.location?.code, DESK.code);
  assert.deepEqual(emptyListText("bag"), "No cards in this bag.");
});

test("a bag or order with ONE card to work on: picked at once (wherever it is), its list behind 'See all N cards'; none to work on: the list", () => {
  // The others done or refunded: the one in CLAMP 07 is picked
  const one = scan(startFlow(), "CD-2549-G", { kind: "bag", bag: bag([card(1, { done: true, stageLabel: "Done" }), card(2, at(CLAMP7)), card(3, { refunded: true })]) }, T0);
  assert.equal(one.step?.sound, null);
  assert.equal(pickedCard(one.state)?.id, "card-2");
  assert.equal(one.state.screen.kind === "card" && one.state.screen.direct, true, "its list wasn't shown");
  const from = one.state.screen.kind === "card" ? one.state.screen.from : null;
  assert.deepEqual(from?.cards.map((c) => c.id), ["card-1", "card-2", "card-3"]);
  assert.equal(from && seeAllLabel("bag", from.title, from.cards.length), "See all 3 cards in bag CD-2549-G");
  assert.deepEqual(panelOf(one.state), { kind: "picked", title: "Picked: CD-2549-02", sub: PICKED_SUB, card: one.state.screen.kind === "card" ? one.state.screen.card : null });
  assert.equal(backToList(one.state).screen.kind, "list", "See all: the list");
  // A bag of one card (done): that card
  assert.equal(pickedCard(scan(startFlow(), "CD-2549-G", { kind: "bag", bag: bag([card(1, { done: true })]) }, T0).state)?.id, "card-1");
  // All done: the list (and the finished bag's "Pack and ship")
  const finished = { ...bag([card(1, { done: true }), card(2, { done: true })]), complete: true, doneCount: 2 };
  const all = scan(startFlow(), "CD-2549-G", { kind: "bag", bag: finished }, T0).state;
  assert.deepEqual([all.screen.kind, all.screen.kind === "list" && all.screen.list.packHref], ["list", "/admin/receiving/pack/CD-2549-G"]);
  assert.deepEqual([toDo(card(1)), toDo(card(1, at(CLAMP7))), toDo(card(1, { done: true })), toDo(card(1, { refunded: true })), toDo(card(1, { awaiting: true, received: false }))],
    [true, true, false, false, false]);
  assert.equal(autoPick(listOfBag(bag([card(1), card(2)]))), null, "two to work on: tap one");
});

test("an order: every card grouped by bag (fastest tier first), its cards not received yet last; Awaiting Cards: receive and print, and 'Open the order'", () => {
  const platinum: TrackBagSummary = { ...bag([card(7, at(HUMIDITY3, atStep("Humidity Press"))), card(8)]), id: "bag-2", code: "CD-2549-P", tier: "ultra_premium", tierName: "Platinum", dueDate: "2026-12-01" };
  const order: TrackOrderSummary = {
    id: "order-1", orderNumber: "CD-2549", customer: "Maria Reyes", status: "in_progress", paymentStatus: "paid", photosUrl: "/p",
    looseCards: [card(9, { bagId: null, bagCode: null, received: false, code: null })],
    bags: [platinum, bag([card(1, at(CLAMP7)), card(2, atStep("Humidity Press")), card(3, at(DESK)), card(4, { done: true })])],
  };
  const s = scan(startFlow(), "CD-2549", { kind: "order", order }, T0).state;
  assert.equal(s.screen.kind, "list");
  const list = listOfOrder(order);
  assert.deepEqual(list.groups?.map((g) => [g.key, g.title, g.dueDate, g.cards.map((c) => c.id)]), [
    ["bag-2", "Platinum bag CD-2549-P", "2026-12-01", ["card-7", "card-8"]],
    ["bag-1", "Gold bag CD-2549-G", "2026-12-07", ["card-1", "card-2", "card-3", "card-4"]],
    ["loose", "Not received yet", null, ["card-9"]],
  ]);
  assert.deepEqual(list.cards.map((c) => c.id), ["card-7", "card-8", "card-1", "card-2", "card-3", "card-4", "card-9"]);
  assert.deepEqual([list.total, list.done, list.awaiting], [7, 1, undefined], "an order in progress: no receive button");
  assert.equal(bagGroupTitle({ tierName: "Gold", code: "CD-2549-G" }), "Gold bag CD-2549-G");
  // An order still Awaiting Cards: every card is on its way; "Cards arrived: receive and print bag label"
  // (ReceiveAndPrint, with these props) and "Open the order" (its scan landing)
  const waiting: TrackOrderSummary = { ...order, status: "awaiting_cards", paymentStatus: "paid", bags: [], looseCards: [card(1, { awaiting: true, received: false, bagId: null }), card(2, { received: false, bagId: null })] };
  const w = listOfOrder(waiting);
  assert.deepEqual(w.awaiting, { orderId: "order-1", orderNumber: "CD-2549", status: "awaiting_cards", paymentStatus: "paid", href: "/admin/receiving/open/CD-2549" });
  assert.equal(OPEN_ORDER_LABEL, "Open the order");
  assert.deepEqual(w.cards.map(placeLine), ["Not received yet", "Not received yet"]);
  assert.equal(autoPick(w), null, "nothing to work on: the list");
  assert.equal(emptyListText("order"), "No cards on this order.");

  // Received through the button: the list is read again (the cards in their bags), the button's panel stays
  const shown = scan(startFlow(), "CD-2549", { kind: "order", order: waiting }, T0).state;
  const received = listOfOrder({ ...waiting, status: "received", bags: [bag([card(1), card(2)])], looseCards: [] });
  assert.equal(received.awaiting, undefined);
  const after = refreshList(shown, received);
  assert.equal(after.screen.kind, "list");
  const l = after.screen.kind === "list" ? after.screen.list : null;
  assert.deepEqual([l?.groups?.map((g) => g.title), l?.cards.map(placeLine), l?.awaiting?.status], [["Gold bag CD-2549-G"], ["In the bag", "In the bag"], "awaiting_cards"]);
  // Something else on screen by then (another scan): left as it is
  const other = scan(startFlow(), "CD-2549-G", { kind: "bag", bag: bag([card(1), card(2)]) }, T0).state;
  assert.equal(refreshList(other, received), other);
  assert.equal(refreshList(picking(card(1)), received).screen.kind, "card");
});

test("a typed Card ID: that card, picked, with its bag's every card behind 'See all N cards' (its order's when it is in no bag)", () => {
  const order: TrackOrderSummary = {
    id: "order-1", orderNumber: "CD-2549", customer: "Maria Reyes", status: "in_progress", photosUrl: "/p", looseCards: [card(9, { bagId: null, received: false })],
    bags: [bag([card(1), card(2, at(CLAMP7)), card(3, atStep("Humidity Press"))])],
  };
  const s = afterLookup(startFlow(), { kind: "card", card: card(3, atStep("Humidity Press")), order }, T0).state;
  assert.equal(pickedCard(s)?.id, "card-3");
  assert.ok(s.screen.kind === "card" && s.screen.direct);
  const from = s.screen.kind === "card" ? s.screen.from : null;
  assert.deepEqual([from?.source, from?.code, from?.cards.length], ["bag", "CD-2549-G", 3]);
  assert.deepEqual(listOfCard(card(9, { bagId: null }), order)?.source, "order", "in no bag: its order");
  assert.equal(listOfCard(card(3), null), null);
  // An older answer without the order: the card alone, as before
  const alone = afterLookup(startFlow(), { kind: "card", card: card(7) }, T0).state;
  assert.deepEqual([pickedCard(alone)?.id, alone.screen.kind === "card" && alone.screen.from, alone.screen.kind === "card" && "direct" in alone.screen], ["card-7", null, false]);
});

// ─── Spots ──────────────────────────────────────────────────────────────

test("a spot with a card: that card is picked (no sound); an empty spot with nothing picked just shows it", () => {
  const press = spot(PRESS2, [card(3)]);
  const s = scan(startFlow(), PRESS2.code, spotFound(press), T0);
  assert.equal(s.step?.sound, null);
  assert.equal(pickedCard(s.state)?.id, "card-3");
  assert.equal(pickedCard(s.state)?.location?.code, PRESS2.code);
  assert.equal(s.state.message, null);
  assert.equal(s.state.pending, null);

  const empty = scan(startFlow(), CLAMP7.code, spotFound(spot(CLAMP7)), T0);
  assert.deepEqual([empty.state.screen.kind, empty.state.pending, empty.step?.sound], ["place", null, null]);
  assert.equal(emptySpotText("CLAMP 07"), "To put a card here: scan the card's bag, order or spot, then scan CLAMP 07 twice.");
  assert.deepEqual([spotRole(CLAMP7), spotRole(DESK), spotRole(DONE), spotRole(SHELF), spotRole(OPEN_BAGS), spotRole(place("LOC-SHIP", "Shipping", "shipping")), spotRole(place("LOC-BENCH-2", "BENCH 2", "other"))],
    ["holder", "desk", "done", "bags", "bags", "bags", "holder"]);
  // A place that holds bags shows its bags, and drops what was picked
  const shelf = scan(picking(card(1)), SHELF.code, spotFound(spot(SHELF)), T0);
  assert.deepEqual([shelf.state.screen.kind, pickedCard(shelf.state), shelf.state.pending], ["place", null, null]);
});

test("an empty spot scanned twice moves the picked card: from its bag an assign, from its holder a move naming it", () => {
  const c = card(3, at(PRESS2));
  const first = scan(picking(c), CLAMP7.code, spotFound(spot(CLAMP7)), T0);
  assert.equal(first.step?.sound, "pending");
  assert.deepEqual(first.state.pending, { kind: "move", card: c, to: { code: CLAMP7.code, name: "CLAMP 07", kind: "station", desk: false }, at: T0 });
  assert.deepEqual(panelOf(first.state), { kind: "pending", title: "Scan CLAMP 07 again to move CD-2549-03 here", sub: PENDING_SUB, card: c });
  assert.equal(pickedCard(first.state)?.id, c.id, "still picked while it waits");

  const second = scan(first.state, CLAMP7.code, null, T0 + 5_000);
  assert.equal(second.plan.do, "save", "no lookup: the second scan saves");
  assert.equal(second.state.pending, null, "the waiting move is used up");
  assert.deepEqual(panelOf(second.state), { kind: "saving", title: "Moving CD-2549-03 to CLAMP 07…", card: c });
  const call = second.plan.do === "save" ? saveCall(second.plan.save) : null;
  assert.deepEqual(call, { route: "move", body: { fromCode: PRESS2.code, toCode: CLAMP7.code, cardIds: [c.id] } });

  const res = response({
    cardId: c.id, location: CLAMP7, message: "In CLAMP 07. Step: Clamp Work.",
    results: [{ cardId: c.id, code: c.code, name: c.name, ok: true, changed: true, stage: "Clamp Work", stageLabel: "Clamp Work", message: "In CLAMP 07. Step: Clamp Work." }],
  });
  const saved = afterSave(second.state, { ok: true, res }, T0 + 6_000);
  assert.equal(saved.sound, "moved");
  assert.equal(saved.state.screen.kind, "ready", "the page is plain again");
  assert.equal(saved.state.message?.title, "CD-2549-03 is in CLAMP 07 now");
  assert.equal(saved.state.message?.sub, "Step: Clamp Work.");
  assert.equal(saved.state.message?.tone, "ok");
  assert.equal(clearShownMessage(saved.state, T0 + 6_000 + MOVED_SHOW_MS - 1), null);
  assert.equal(panelOf(clearShownMessage(saved.state, T0 + 6_000 + MOVED_SHOW_MS)!).kind, "ready", "then plain");

  // From its bag (no place, or a shelf): an assign
  // From its bag (no place, a shelf, the Open bags box): an assign that names the bag (fromBag)
  assert.deepEqual(saveCall({ kind: "move", card: card(1), to: first.state.pending!.to }), { route: "assign", body: { locationCode: CLAMP7.code, cardIds: ["card-1"], fromBag: true } });
  assert.deepEqual(saveCall({ kind: "move", card: card(1, { location: SHELF }), to: first.state.pending!.to }), { route: "assign", body: { locationCode: CLAMP7.code, cardIds: ["card-1"], fromBag: true } });
  assert.deepEqual(saveCall({ kind: "move", card: card(1, { location: OPEN_BAGS }), to: first.state.pending!.to }).body, { locationCode: CLAMP7.code, cardIds: ["card-1"], fromBag: true });
  // A card out of its bag: the move files the bag in the Open bags box, and says so
  const opened = afterSave(startSave(picking(card(1)), { kind: "move", card: card(1), to: first.state.pending!.to }), {
    ok: true,
    res: response({
      cardId: "card-1", location: CLAMP7, emailedOrders: ["order-1"],
      results: [{ cardId: "card-1", code: "CD-2549-01", name: null, ok: true, changed: true, stageLabel: "Clamp Work", message: "x" }],
      bags: [{ id: "bag-1", code: "CD-2549-G", customer: "Maria Reyes", letter: "R", location: OPEN_BAGS, opened: true, returned: 0, finished: false, doneCount: 0, cardCount: 2 }],
    }),
  }, T0);
  assert.equal(opened.state.message?.sub, "Step: Clamp Work. Put the bag in the Open bags box, under R. The customer got an email about the new step.");
});

test("a card at a step with no spot, tapped in its bag's list: an empty humidity press twice puts it there (an assign from its bag); the step after the move says what it was", () => {
  // Staff tapped "Humidity Press" on the website and never used a spot (owner, Nov 28 2026)
  const press = card(5, atStep("Humidity Press"));
  const list = scan(startFlow(), "CD-2549-G", { kind: "bag", bag: bag([card(1), press, card(3, at(CLAMP7))]) }, T0).state;
  const picked = pickCard(list, press);
  const first = scan(picked, HUMIDITY1.code, spotFound(spot(HUMIDITY1)), T0 + 1_000);
  assert.equal(first.step?.sound, "pending", "nothing extra asked: the same two scans");
  assert.equal(titleOf(panelOf(first.state)), "Scan HUMIDITY PRESS 01 again to move CD-2549-05 here");
  const second = scan(first.state, HUMIDITY1.code, null, T0 + 2_000);
  assert.equal(second.plan.do, "save");
  const call = second.plan.do === "save" ? saveCall(second.plan.save) : null;
  assert.deepEqual(call, { route: "assign", body: { locationCode: HUMIDITY1.code, cardIds: [press.id], fromBag: true } }, "from its bag: fromBag");
  const ok = (stageLabel: string) => response({
    cardId: press.id, location: HUMIDITY1,
    results: [{ cardId: press.id, code: press.code, name: press.name, ok: true, changed: true, stage: "Humidity Press", stageLabel, message: "x" }],
  });
  const saved = afterSave(second.state, { ok: true, res: ok("Humidity Press") }, T0 + 3_000);
  assert.deepEqual([saved.state.message?.title, saved.state.message?.sub], ["CD-2549-05 is in HUMIDITY PRESS 01 now", "Step: Humidity Press."], "the same step: just said");
  // A card at Humidor put in a humidity press: its step follows the spot, and the line says what it was
  const humidor = card(6, atStep("Humidor"));
  const moved = afterSave(startSave(picking(humidor), { kind: "move", card: humidor, to: first.state.pending!.to }), { ok: true, res: ok("Humidity Press") }, T0);
  assert.equal(moved.state.message?.sub, "Step: Humidity Press (was Humidor).");
  assert.deepEqual([stepLine("Clamp Work"), stepLine("Clamp Work", "Clamp Work"), stepLine("Heat Press", "Clamp Work"), stepLine(null, "Humidor")],
    ["Step: Clamp Work.", "Step: Clamp Work.", "Step: Heat Press (was Clamp Work).", null]);
  // The card in CLAMP 07, tapped in the same list: a move out of its holder (fromCode)
  const clamp = pickCard(list, card(3, at(CLAMP7)));
  const w = scan(scan(clamp, HUMIDITY1.code, spotFound(spot(HUMIDITY1)), T0).state, HUMIDITY1.code, null, T0 + 1_000);
  assert.deepEqual(w.plan.do === "save" && saveCall(w.plan.save), { route: "move", body: { fromCode: CLAMP7.code, toCode: HUMIDITY1.code, cardIds: ["card-3"] } });
  // A done card from the list is still refused before asking (main's rule: a done card goes in no holder)
  const done = pickCard(list, card(4, { done: true }));
  const refused = scan(done, HUMIDITY1.code, spotFound(spot(HUMIDITY1)), T0);
  assert.deepEqual([refused.step?.sound, refused.state.pending], ["refused", null]);
  assert.match(refused.state.message?.title ?? "", /CD-2549-04 is done: it goes back in its bag, not in a holder or on a desk/);
});

test("the step on the picked card ('Change step'): the stages request with the step it was at; at the step now, it stays picked; left alone: the picker's line", () => {
  const press = card(5, atStep("Humidity Press"));
  const list = scan(startFlow(), "CD-2549-G", { kind: "bag", bag: bag([card(1), press]) }, T0).state;
  const s = pickCard(list, press);
  const t = tapStep(s, "Book", false);
  assert.ok(t.ok);
  if (!t.ok) return;
  assert.deepEqual(t.save, { kind: "step", card: press, target: "Book" });
  assert.deepEqual(saveCall(t.save), { route: "stages", body: { orderId: "order-1", cardIds: [press.id], toStage: "Book", fromStages: { [press.id]: "Humidity Press" } } });
  assert.deepEqual(saveCall({ kind: "step", card: card(1), target: "Humidor" }).body, { orderId: "order-1", cardIds: ["card-1"], toStage: "Humidor", fromStages: { "card-1": null } }, "not started: null");
  // Refused before anything is sent
  assert.deepEqual(tapStep(s, "Humidity Press", false), { ok: false, text: "Already at Humidity Press." });
  assert.deepEqual(tapStep(s, "Book", true), { ok: false, text: SAVE_BUSY_TEXT });
  assert.deepEqual(tapStep(picking(card(1, { done: true })), "Book", false), { ok: false, text: STEP_NOT_NOW_TEXT });
  assert.deepEqual(tapStep(picking(card(1, { refunded: true })), "Book", false), { ok: false, text: STEP_NOT_NOW_TEXT });
  assert.deepEqual(tapStep(startFlow(), "Book", false), { ok: false, text: STEP_NOT_NOW_TEXT });

  const saving = startSave(s, t.save);
  assert.deepEqual(panelOf(saving), { kind: "saving", title: "Setting CD-2549-05 to Drying…", card: press });
  assert.equal(savingTitle("step", press, "Drying"), "Setting CD-2549-05 to Drying…");
  // Saved: still picked, at Drying (and in its list), the line for 8 s; an email only when the step was new
  const saved = afterSave(saving, { ok: true, stages: { moved: [press.id], newStep: [press.id], emailed: true, skipped: [] } }, T0);
  assert.equal(saved.sound, "moved");
  assert.equal(pickedCard(saved.state)?.id, press.id);
  assert.deepEqual([pickedCard(saved.state)?.stage, pickedCard(saved.state)?.stageLabel, pickedCard(saved.state)?.location], ["Book", "Drying", null], "the step changed, the place didn't");
  assert.equal(saved.state.screen.kind === "card" && saved.state.screen.from?.cards.find((c) => c.id === press.id)?.stageLabel, "Drying", "its list too");
  assert.deepEqual([saved.state.message?.tone, saved.state.message?.title, saved.state.message?.sub], ["ok", "CD-2549-05 is at Drying now", "The customer got an email about the new step."]);
  assert.equal(stepSetTitle(press, "Drying"), "CD-2549-05 is at Drying now");
  assert.equal(saved.state.message?.until, T0 + MOVED_SHOW_MS);
  const quiet = afterSave(saving, { ok: true, stages: { moved: [press.id], newStep: [], emailed: false, skipped: [] } }, T0);
  assert.equal(quiet.state.message?.sub, undefined, "going back: no email, nothing said");
  // Moved on another screen meanwhile: left alone, the picker's line, still picked
  const stale = afterSave(saving, { ok: true, stages: { moved: [], newStep: [], skipped: [{ reason: "different_stage" }] } }, T0);
  assert.deepEqual([stale.sound, stale.state.message?.tone, pickedCard(stale.state)?.stage], ["refused", "warn", "Humidity Press"]);
  assert.match(stale.state.message?.title ?? "", /changed on another screen/);
  // The route refused (a done card: 409)
  const no = afterSave(saving, { ok: false, status: 409, error: "This card is done, so it isn't at any step." }, T0);
  assert.deepEqual([no.state.message?.tone, no.state.message?.title, pickedCard(no.state)?.id], ["error", "This card is done, so it isn't at any step.", press.id]);
  // Read again afterwards: the card and its copy in the list
  const fresh = refreshCard(saved.state, { ...press, stage: "Book", stageLabel: "Drying", locatedAt: "x" });
  assert.equal(pickedCard(fresh)?.locatedAt, "x");
  assert.equal(fresh.screen.kind === "card" && fresh.screen.from?.cards.find((c) => c.id === press.id)?.locatedAt, "x");
});

test("a different scan cancels the waiting move and does its own thing", () => {
  const c = card(3, at(PRESS2));
  const waiting = scan(picking(c), CLAMP7.code, spotFound(spot(CLAMP7)), T0).state;
  // Another empty spot: it waits there instead
  const other = scan(waiting, CLAMP8.code, spotFound(spot(CLAMP8)), T0 + 1_000);
  assert.equal(other.plan.do, "lookup");
  assert.equal(other.state.pending?.to.code, CLAMP8.code);
  // Then CLAMP 07 again: no longer the one waiting, so it only waits there (nothing saved)
  const back = scan(other.state, CLAMP7.code, spotFound(spot(CLAMP7)), T0 + 2_000);
  assert.equal(back.plan.do, "lookup");
  assert.equal(back.state.pending?.to.code, CLAMP7.code);
  // A bag: its list, the waiting move gone
  const bagged = scan(waiting, "CD-2549-G", { kind: "bag", bag: bag([card(1), card(2)]) }, T0 + 1_000);
  assert.deepEqual([bagged.state.pending, bagged.state.screen.kind], [null, "list"]);
  // Cancel (or Esc): it goes, the card stays picked
  const cancelled = cancelPending(waiting);
  assert.deepEqual([cancelled.pending, pickedCard(cancelled)?.id, panelOf(cancelled).kind], [null, c.id, "picked"]);
  assert.equal(cancelPending(cancelled), cancelled);
});

test("the 30 s timeout: the second scan after 30 s only waits again; the panel says nothing moved", () => {
  const c = card(1);
  const waiting = scan(picking(c), CLAMP7.code, spotFound(spot(CLAMP7)), T0).state;
  assert.equal(planScan(waiting, CLAMP7.code, T0 + PENDING_MS).do, "save", "at 30 s exactly it still counts");
  const late = scan(waiting, CLAMP7.code, spotFound(spot(CLAMP7)), T0 + PENDING_MS + 1);
  assert.equal(late.plan.do, "lookup", "too late: looked up, not saved");
  assert.equal(late.state.pending?.at, T0 + PENDING_MS + 1, "it waits again from now");
  assert.equal(late.step?.sound, "pending");

  assert.equal(expirePending(waiting, T0 + PENDING_MS), null);
  const step = expirePending(waiting, T0 + PENDING_MS + 1)!;
  assert.equal(step.sound, "expired", "a soft sound");
  const expired = step.state;
  assert.equal(expired.pending, null);
  assert.equal(pickedCard(expired)?.id, c.id, "the card stays picked");
  assert.deepEqual([expired.message?.tone, expired.message?.title, expired.message?.sub],
    ["warn", "Nothing moved", "That took over 30 seconds. Scan CLAMP 07 twice to move CD-2549-01 there."]);
  const doneWait = scan(picking(c), DONE.code, spotFound(spot(DONE)), T0).state;
  assert.equal(expirePending(doneWait, T0 + PENDING_MS + 1)?.state.message?.sub, "That took over 30 seconds. Scan DONE twice to mark CD-2549-01 done.");
  assert.equal(expirePending(startSave(waiting, { kind: "done", card: c }), T0 + PENDING_MS + 1), null, "not while a save runs");
  assert.equal(expirePending(startFlow(), T0), null);
});

test("a full spot with another card picked: its card is picked instead, and the panel says the first didn't move", () => {
  const was = card(3, at(PRESS2));
  const s = scan(picking(was), CLAMP7.code, spotFound(spot(CLAMP7, [card(5)])), T0);
  assert.equal(s.step?.sound, null, "browsing full holders is normal: the scan's read beep only, no error buzz");
  assert.equal(s.state.pending, null);
  assert.equal(pickedCard(s.state)?.id, "card-5");
  assert.deepEqual([s.state.message?.tone, s.state.message?.title, s.state.message?.sub],
    ["warn", "CLAMP 07 already has CD-2549-05", "CD-2549-03 didn't move. CD-2549-05 is picked now."]);
  // A holder with 2 cards (from before the one-card rule): its list, nothing picked
  const two = scan(picking(was), CLAMP7.code, spotFound(spot(CLAMP7, [card(5), card(6)])), T0);
  assert.deepEqual([two.state.screen.kind, pickedCard(two.state), two.state.message?.title, two.state.message?.sub],
    ["list", null, "CLAMP 07 already has 2 cards", "CD-2549-03 didn't move. Tap a card to pick it."]);
  // With nothing picked a holder of 2 just lists them
  const plain = scan(startFlow(), CLAMP7.code, spotFound(spot(CLAMP7, [card(5), card(6)])), T0);
  assert.deepEqual([plain.state.screen.kind, plain.state.message, plain.step?.sound], ["list", null, null]);
});

test("scanning the spot the picked card is in: nothing to move, it just shows (fresh)", () => {
  const was = card(3, at(CLAMP7, { stageLabel: "Humidor" }));
  const s = scan(picking(was), CLAMP7.code, spotFound(spot(CLAMP7, [card(3, { stageLabel: "Clamp Work" })])), T0);
  assert.deepEqual([s.step?.sound, s.state.pending], [null, null]);
  assert.equal(pickedCard(s.state)?.stageLabel, "Clamp Work", "as the spot answered");
  assert.deepEqual([s.state.message?.tone, s.state.message?.title, s.state.message?.sub], ["info", "CD-2549-03 is already in CLAMP 07", PICKED_SUB]);
  // Scanned again: the same, never a move
  assert.equal(scan(s.state, CLAMP7.code, spotFound(spot(CLAMP7, [card(3)])), T0 + 1_000).state.pending, null);
});

test("a desk scanned twice moves the picked card there (a desk is never full); with nothing picked it lists its cards", () => {
  const c = card(3, at(CLAMP7));
  const desk3 = spot(DESK, [card(5), card(6), card(7)]);
  const first = scan(picking(c), DESK.code, spotFound(desk3), T0);
  assert.equal(first.step?.sound, "pending");
  assert.equal(titleOf(panelOf(first.state)), "Scan DESK again to move CD-2549-03 here");
  const second = scan(first.state, DESK.code, null, T0 + 3_000);
  assert.equal(second.plan.do, "save");
  assert.deepEqual(second.plan.do === "save" && saveCall(second.plan.save), { route: "move", body: { fromCode: CLAMP7.code, toCode: DESK.code, cardIds: [c.id] } });
  const moved = afterSave(second.state, { ok: true, res: response({ cardId: c.id, location: DESK, message: "On DESK." }) }, T0);
  assert.deepEqual([moved.state.message?.title, moved.state.message?.sub], ["CD-2549-03 is on DESK now", undefined]);
  assert.equal(movedTitle(c, place("LOC-BENCH-2", "BENCH 2", "other")), "CD-2549-03 is at BENCH 2 now");

  // Nothing picked: the desk's cards (tap one); one card: picked; none: the empty desk
  const list = scan(startFlow(), DESK.code, spotFound(desk3), T0).state;
  assert.equal(list.screen.kind === "list" && list.screen.list.source, "desk");
  assert.equal(pickedCard(pickCard(list, card(6))!)?.id, "card-6");
  assert.equal(pickedCard(scan(startFlow(), DESK.code, spotFound(spot(DESK, [card(5)])), T0).state)?.id, "card-5");
  assert.equal(scan(startFlow(), DESK.code, spotFound(spot(DESK)), T0).state.screen.kind, "place");
  // The picked card is on this desk: the desk's list shows (nothing to move)
  const onIt = scan(picking(card(6, at(DESK))), DESK.code, spotFound(desk3), T0);
  assert.deepEqual([onIt.state.pending, onIt.state.screen.kind, onIt.state.message?.title, onIt.state.message?.sub],
    [null, "list", "CD-2549-06 is already on DESK", "Tap a card to pick it."]);
});

test("DONE scanned twice marks the picked card done; the answer says where its bag is and the order's line", () => {
  const c = card(3, at(CLAMP7));
  const first = scan(picking(c), DONE.code, spotFound(spot(DONE)), T0);
  assert.equal(first.step?.sound, "pending");
  assert.equal(titleOf(panelOf(first.state)), "Scan DONE again to mark CD-2549-03 done");
  const second = scan(first.state, DONE.code, null, T0 + 2_000);
  assert.equal(second.plan.do, "save");
  assert.deepEqual(second.plan.do === "save" && saveCall(second.plan.save), { route: "done", body: { cardIds: [c.id], fromCode: CLAMP7.code } }, "names the holder (fromCode)");
  assert.equal(titleOf(panelOf(second.state)), "Marking CD-2549-03 done…");
  const res = response({
    cardId: c.id, message: "Done. Put it back in REYES's bag: Open bags box, under R.",
    orderCompletions: [{ orderId: "order-1", orderNumber: "CD-2549", customerName: "Maria Reyes", completed: true, emailed: true, status: "completed", message: "Order completed. Maria Reyes emailed." }],
  });
  const done = afterSave(second.state, { ok: true, res }, T0);
  assert.equal(done.sound, "moved");
  assert.equal(done.state.screen.kind, "ready");
  assert.equal(done.state.message?.title, "Done. Put it back in REYES's bag: Open bags box, under R.");
  assert.deepEqual(done.state.message?.lines, [{ tone: "ok", text: "Order completed. Maria Reyes emailed." }]);
  assert.equal(done.state.message?.until, undefined, "stays until the next scan");
  // In its bag (no place, a shelf): it must still be with its bag (fromBag)
  assert.deepEqual(saveCall({ kind: "done", card: card(1) }), { route: "done", body: { cardIds: ["card-1"], fromBag: true } });
  assert.deepEqual(saveCall({ kind: "done", card: card(1, { location: SHELF }) }), { route: "done", body: { cardIds: ["card-1"], fromBag: true } });

  // DONE with nothing picked, or for a card done and back in its bag
  const none = scan(startFlow(), DONE.code, spotFound(spot(DONE)), T0);
  assert.deepEqual([none.step?.sound, none.state.pending, none.state.message?.title, none.state.message?.sub],
    ["refused", null, "Pick a card first", "Scan its spot, bag or order. Then scan DONE twice."]);
  const already = scan(picking(card(4, { done: true })), DONE.code, spotFound(spot(DONE)), T0);
  assert.deepEqual([already.state.pending, already.state.message?.title], [null, "CD-2549-04 is done already"]);
  // A waiting move, then DONE: the move goes, Done waits
  const moveThenDone = scan(scan(picking(c), CLAMP8.code, spotFound(spot(CLAMP8)), T0).state, DONE.code, spotFound(spot(DONE)), T0 + 1_000);
  assert.deepEqual([moveThenDone.state.pending?.kind, moveThenDone.state.pending?.to.code], ["done", DONE.code]);
});

test("an unknown code (or not one of ours): the waiting move goes, what's on screen and the picked card stay", () => {
  const c = card(3, at(CLAMP7));
  const waiting = scan(picking(c), CLAMP8.code, spotFound(spot(CLAMP8)), T0).state;
  const bad = afterScanProblem(waiting, "CD-9999-01: not found. The label may be from a deleted slot or bag.");
  assert.equal(bad.sound, "refused");
  assert.equal(bad.state.pending, null);
  assert.equal(pickedCard(bad.state)?.id, c.id);
  assert.deepEqual([bad.state.message?.tone, bad.state.message?.title], ["error", "CD-9999-01: not found. The label may be from a deleted slot or bag."]);
  // Then the empty spot again: it waits again (the first scan was cancelled)
  assert.equal(planScan(bad.state, CLAMP8.code, T0 + 2_000).do, "lookup");
  assert.equal(hideMessage(bad.state).message, null);
});

test("a scan while a save is running waits for it, then is read against what the save left (never a second move)", () => {
  const c = card(1);
  const waiting = scan(picking(c), CLAMP7.code, spotFound(spot(CLAMP7)), T0).state;
  const saving = scan(waiting, CLAMP7.code, null, T0 + 1_000).state;
  assert.ok(saving.saving);
  // The scanner reads CLAMP 07 a third time while the save runs
  assert.deepEqual(planScan(saving, CLAMP7.code, T0 + 1_200), { do: "wait" });
  // A tap meanwhile starts nothing and changes nothing on screen
  assert.deepEqual(tapSave(saving, "done", true), { ok: false, text: SAVE_BUSY_TEXT });
  const res = response({ cardId: c.id, location: CLAMP7, results: [{ cardId: c.id, code: c.code, name: c.name, ok: true, changed: true, stageLabel: "Clamp Work", message: "x" }] });
  const saved = afterSave(saving, { ok: true, res }, T0 + 1_500).state;
  // Then the held scan: looked up (the waiting move was used up), CLAMP 07 now has the card: it shows, nothing moves
  assert.equal(planScan(saved, CLAMP7.code, T0 + 1_600).do, "lookup");
  const held = afterLookup(saved, spotFound(spot(CLAMP7, [card(1)])), T0 + 1_600);
  assert.deepEqual([held.state.pending, held.sound, pickedCard(held.state)?.id, held.state.message], [null, null, "card-1", null]);
});

test("refusals: refunded or not-arrived cards and switched-off spots are refused before asking; the server's refusal keeps the card picked", () => {
  const refunded = scan(picking(card(1, { refunded: true })), CLAMP7.code, spotFound(spot(CLAMP7)), T0);
  assert.deepEqual([refunded.state.pending, refunded.step?.sound, refunded.state.message?.title], [null, "refused", "CD-2549-01 was refunded. Not moved."]);
  assert.equal(subOf(panelOf(picking(card(1, { refunded: true })))), "Refunded: it isn't worked on. It still goes back to the customer in its bag.");
  const notArrived = scan(picking(card(1, { received: false, awaiting: true })), DESK.code, spotFound(spot(DESK)), T0);
  assert.equal(notArrived.state.message?.title, "CD-2549-01 hasn't been received yet. Receive it first.");
  const off = scan(picking(card(1)), CLAMP7.code, spotFound(spot(CLAMP7, [], { active: false })), T0);
  assert.deepEqual([off.state.pending, off.state.message?.title], [null, "CLAMP 07 is switched off. Turn it back on in Places first."]);
  assert.deepEqual([canMove(card(1)), canMove(card(1, { refunded: true })), canMove(card(1, { received: false }))], [true, false, false]);

  // The server refuses (one-card holder taken meanwhile, a card someone moved): its sentence, the card stays picked
  const c = card(3, at(PRESS2));
  const saving = startSave(picking(c), { kind: "move", card: c, to: { code: CLAMP7.code, name: "CLAMP 07", kind: "station", desk: false } });
  const taken: SaveOutcome = { ok: false, status: 409, error: "CLAMP 07 already has a card (CD-2549-05 · Charizard). Take it out first, or pick another holder." };
  const refused = afterSave(saving, taken, T0);
  assert.equal(refused.sound, "refused");
  assert.deepEqual([refused.state.message?.tone, refused.state.message?.title, pickedCard(refused.state)?.id, refused.state.saving],
    ["error", taken.ok ? "" : taken.error, c.id, null]);
  // Read again: where it really is now
  const fresh = refreshCard(refused.state, { ...c, location: CLAMP8 });
  assert.equal(pickedCard(fresh)?.location?.code, CLAMP8.code);
  assert.equal(refreshCard(refused.state, card(9)), refused.state, "another card: nothing changes");
  // A card refused inside a 200 answer
  const partial = afterSave(saving, { ok: true, res: response({ cardId: c.id, results: [{ cardId: c.id, code: c.code, name: c.name, ok: false, changed: false, message: "CD-2549-03 was refunded. Not moved." }] }) }, T0);
  assert.deepEqual([partial.sound, partial.state.message?.title, partial.state.screen.kind], ["refused", "CD-2549-03 was refunded. Not moved.", "card"]);
});

test("a desk with a limit set that is full: 'Add anyway?' sends the card again to that same desk, with force", () => {
  const c = card(3, at(CLAMP7));
  const to = { code: "LOC-DESK-GAVIN", name: "DESK GAVIN", kind: "other" as const, desk: true };
  const saving = startSave(picking(c), { kind: "move", card: c, to });
  const conflict = { error: "x", overCapacity: true as const, capacity: 1, occupants: [card(9, { name: "Charizard 9", code: "CD-6001-09" })] };
  const asked = afterSave(saving, { ok: false, status: 409, error: "x", conflict }, T0);
  assert.deepEqual([asked.sound, asked.state.message?.tone, asked.state.message?.title, asked.state.message?.sub],
    ["refused", "warn", "DESK GAVIN already holds Charizard 9. Add anyway?", "In it now: CD-6001-09 · holds 1 card"]);
  assert.equal(inItNowText({ capacity: 2, occupants: [] }), "It holds 2 cards.");
  const retry = tapSave(asked.state, "retry", false);
  assert.ok(retry.ok);
  assert.deepEqual(retry.ok && saveCall(retry.save), { route: "move", body: { fromCode: CLAMP7.code, toCode: "LOC-DESK-GAVIN", cardIds: [c.id], force: true } });
  assert.deepEqual(tapSave(asked.state, "retry", true), { ok: false, text: SAVE_BUSY_TEXT }, "busy: nothing starts");
});

test("a holder filled meanwhile (409 with what's in it): no 'Add anyway?', the line names its card, the picked card stays", () => {
  const c = card(3, at(PRESS2));
  const saving = startSave(picking(c), { kind: "move", card: c, to: { code: "LOC-CLAMP-09", name: "CLAMP 09", kind: "station", desk: false } });
  const conflict = { error: "CLAMP 09 holds 1 card and has 1 in it. Add anyway?", overCapacity: true as const, capacity: 1, occupants: [card(5)] };
  const full = afterSave(saving, { ok: false, status: 409, error: conflict.error, conflict }, T0);
  assert.equal(full.sound, "refused");
  assert.deepEqual([full.state.message?.tone, full.state.message?.title, full.state.message?.sub, full.state.message?.retry],
    ["warn", "CLAMP 09 already has CD-2549-05 · Charizard 5", "CD-2549-03 didn't move.", undefined]);
  assert.equal(pickedCard(full.state)?.id, c.id, "still picked");
  assert.equal(panelOf(full.state).kind, "message");
  assert.ok(!/add anyway/i.test(`${full.state.message?.title} ${full.state.message?.sub}`), "never asks Add anyway for a holder");
  assert.deepEqual(tapSave(full.state, "retry", false), { ok: false, text: SAVE_BUSY_TEXT }, "nothing to send again");
  assert.equal(holderFullTitle("CLAMP 09", [card(5), card(6)]), "CLAMP 09 already has 2 cards (CD-2549-05, CD-2549-06)");
  assert.equal(holderFullTitle("CLAMP 09", []), "CLAMP 09 already has a card");
  assert.equal(holderFullTitle("CLAMP 09", [card(5, { name: null })]), "CLAMP 09 already has CD-2549-05");
});

test("the picked card's buttons: Done (asks first), Take out (out of its bag only) and the step (a card to work on); taps", () => {
  assert.deepEqual(cardActions(card(1)), { done: true, takeout: false, step: true, cracked: true }, "in its bag: Done, the step and Cracked & waiting");
  assert.deepEqual(cardActions(card(1, at(CLAMP7))), { done: true, takeout: true, step: true, cracked: true });
  assert.deepEqual(cardActions(card(1, atStep("Humidity Press"))), { done: true, takeout: false, step: true, cracked: false }, "at a step with no spot (past the pile: no Cracked & waiting)");
  assert.deepEqual(cardActions(card(1, atStep("Ready for Slab Crack"))).cracked, true, "at Slab cracking: Cracked & waiting");
  assert.deepEqual(cardActions(card(1, { ...at(CLAMP7), refunded: true })), { done: false, takeout: true, step: false, cracked: false });
  assert.deepEqual(cardActions(card(1, { awaiting: true, received: false })), { done: false, takeout: false, step: false, cracked: false });
  assert.deepEqual(cardActions(card(1, { done: true })), { done: false, takeout: false, step: false, cracked: false }, "done and back in its bag: nothing to do");
  assert.deepEqual(cardActions(card(1, { ...at(DESK), done: true })), { done: true, takeout: true, step: false, cracked: false }, "done but out: Done puts it back");
  // Already in the CRACKED AND WAITING pile: no Cracked & waiting button (owner, Dec 6 2026)
  const pile = { id: "loc-cracked", code: "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", name: "CRACKED AND WAITING TO BE WORKED ON", kind: "other" as const, station: null, serial: null, stage: null };
  assert.deepEqual(cardActions(card(1, { location: pile, stage: "Cracked and Waiting", stageLabel: "Cracked and Waiting" })), { done: true, takeout: true, step: true, cracked: false });

  const c = card(3, at(CLAMP7));
  const t = tapSave(picking(c), "takeout", false);
  assert.ok(t.ok);
  assert.deepEqual(t.ok && saveCall(t.save), { route: "release", body: { cardIds: [c.id], fromCode: CLAMP7.code } });
  const out = afterSave(startSave(picking(c), { kind: "takeout", card: c }), {
    ok: true,
    res: response({ cardId: c.id, message: "Taken out.", bags: [{ id: "bag-1", code: "CD-2549-G", customer: "Maria Reyes", letter: "R", location: OPEN_BAGS, opened: false, returned: 1, finished: false, doneCount: 0, cardCount: 2 }] }),
  }, T0);
  assert.deepEqual([out.sound, out.state.screen.kind, out.state.message?.title],
    ["moved", "ready", "CD-2549-03 taken out of CLAMP 07, not done. Put it back in REYES's bag: Open bags box, under R."]);
  assert.equal(takenOutText("CD-2549-03", "CLAMP 07", undefined), "CD-2549-03 taken out of CLAMP 07, not done. Put it back in its bag.");
  assert.deepEqual(tapSave(picking(card(1)), "takeout", false), { ok: false, text: SAVE_BUSY_TEXT }, "in its bag: no Take out");
  assert.deepEqual(tapSave(startFlow(), "done", false), { ok: false, text: SAVE_BUSY_TEXT }, "nothing picked");
});

test("a typed search: its list (one hit is picked at once); a typed Card ID: that card", () => {
  const s = afterLookup(startFlow(), { kind: "search", query: "char", cards: [card(1), card(2, at(DESK))], truncated: true }, T0).state;
  assert.equal(s.screen.kind === "list" && s.screen.list.source, "search");
  assert.equal(searchHeading("char", 2, true), "2+ cards for “char”");
  assert.equal(searchHeading("char", 1, false), "1 card for “char”");
  const hit = afterLookup(startFlow(), { kind: "search", query: "char", cards: [card(1)], truncated: false }, T0).state;
  assert.equal(pickedCard(hit)?.id, "card-1");
  assert.equal(hit.screen.kind === "card" && "direct" in hit.screen, false, "only a bag's or order's list is 'See all'");
  assert.equal(pickedCard(afterLookup(startFlow(), { kind: "card", card: card(7) }, T0).state)?.id, "card-7");
  assert.deepEqual(bagCardList("bag", "X", null, []).cards, []);
});

test("a search with close matches: listed under the exact ones, never picked on their own", () => {
  // One exact hit and a close one ("vaporeon" also finds "Vaperon Gold Star"): the list, not the one card
  const one = afterLookup(startFlow(), { kind: "search", query: "vaporeon", cards: [card(1)], truncated: false, close: [card(2)] }, T0).state;
  assert.equal(one.screen.kind, "list");
  assert.deepEqual(one.screen.kind === "list" && one.screen.list.close?.map((c) => c.id), ["card-2"]);
  // Only a close one: still the list
  const onlyClose = afterLookup(startFlow(), { kind: "search", query: "vaporeon", cards: [], truncated: false, close: [card(2)] }, T0).state;
  assert.equal(onlyClose.screen.kind, "list");
  // Picking a close one: Back returns to the same list
  const picked = pickCard(onlyClose, card(2));
  assert.equal(pickedCard(picked)?.id, "card-2");
  assert.equal(backToList(picked).screen.kind, "list");
  // No close matches (older answers have none): one hit is picked at once, as before
  assert.equal(pickedCard(afterLookup(startFlow(), { kind: "search", query: "char", cards: [card(1)], truncated: false, close: [] }, T0).state)?.id, "card-1");
  assert.equal(noExactMatchText("vaporeon"), "No exact match for “vaporeon”.");
  assert.equal(closeMatchesText("vaporeon"), "Spelled a little differently from “vaporeon”.");
});

// ─── Words ──────────────────────────────────────────────────────────────

test("the picked card's words: details with the variation, due, where it is and for how long", () => {
  assert.equal(cardDetails({ year: "1999", set: "Base Set", number: "4/102", variation: "1st Edition" }), "1999 · Base Set · #4/102 · 1st Edition");
  assert.equal(cardDetails({ year: null, set: null, number: "#4", variation: null }), "#4");
  // Business days: Fri Dec 4 to Mon Dec 7 is 1 (the weekend doesn't count)
  assert.equal(dueLine("2026-12-07", "2026-12-04").text, "Due Mon Dec 7 · 1 business day left");
  assert.equal(dueLine("2026-12-07", "2026-12-02").text, "Due Mon Dec 7 · 3 business days left");
  assert.deepEqual(dueLine("2026-12-07", "2026-12-10"), { text: "Due Mon Dec 7 · 3 business days late", late: true });
  // Due Friday: 1 business day late over the weekend and on Monday
  assert.deepEqual(dueLine("2026-12-04", "2026-12-05"), { text: "Due Fri Dec 4 · 1 business day late", late: true });
  assert.deepEqual(dueLine("2026-12-04", "2026-12-07"), { text: "Due Fri Dec 4 · 1 business day late", late: true });
  // Christmas (a holiday) doesn't count: due Thu Dec 24, Mon Dec 28 is 1 business day late
  assert.equal(dueLine("2026-12-24", "2026-12-28").text, "Due Thu Dec 24 · 1 business day late");
  assert.equal(dueLine("2026-12-07", "2026-12-07").text, "Due Mon Dec 7 · today");
  assert.equal(dueLine(null).text, "No due date");
  const now = Date.parse("2026-11-26T15:00:00Z");
  assert.equal(whereText(card(1, at(CLAMP7)), now), "In CLAMP 07 for 2 days");
  assert.equal(whereText(card(1, { location: DESK, locatedAt: "2026-11-26T12:00:00Z" }), now), "On DESK for 3 hours");
  assert.equal(whereText(card(1, { location: place("LOC-BENCH-2", "BENCH 2", "other"), locatedAt: "2026-11-26T14:59:40Z" }), now), "Put at BENCH 2 just now");
  assert.equal(whereText(card(1), now), "In its bag");
  assert.equal(whereText(card(1, { bagLocation: OPEN_BAGS }), now), "In its bag · Bag: Open bags box · R");
  assert.equal(whereText(card(1, { location: SHELF }), now), "In its bag · Bag: Shelf DUE MON DEC 7");
  // At a step on the website, in no spot: it says so
  assert.equal(whereText(card(1, atStep("Humidity Press")), now), "No spot yet");
  assert.equal(whereText(card(1, atStep("Humidity Press", { bagLocation: OPEN_BAGS })), now), "No spot yet · Bag: Open bags box · R");
  assert.equal(whereText(card(1, { stage: null, done: true, bagLocation: OPEN_BAGS }), now), "In its bag · Bag: Open bags box · R");
});

test("where a listed card is and its step, in a few words", () => {
  assert.equal(placeLine(card(1)), "In the bag");
  assert.equal(placeLine(card(1, { location: OPEN_BAGS })), "In the bag", "with its bag in the Open bags box");
  assert.equal(placeLine(card(1, atStep("Humidity Press"))), "No spot yet");
  assert.equal(placeLine(card(1, at(HUMIDITY3, atStep("Humidity Press")))), "In HUMIDITY PRESS 03");
  assert.equal(placeLine(card(1, at(place("LOC-DESK-GAVIN", "DESK GAVIN", "other")))), "On DESK GAVIN");
  assert.equal(placeLine(card(1, at(place("LOC-BENCH-2", "BENCH 2", "other")))), "At BENCH 2");
  assert.equal(placeLine(card(1, { done: true })), "Done, back in the bag");
  assert.equal(placeLine(card(1, { ...at(CLAMP7), done: true })), "Done · still in CLAMP 07");
  assert.equal(placeLine(card(1, { ...at(DONE), done: true })), "Done · still on the Done shelf");
  assert.equal(placeLine(card(1, { refunded: true })), "Refunded");
  assert.equal(placeLine(card(1, { ...at(CLAMP7), refunded: true })), "Refunded · still in CLAMP 07");
  assert.equal(placeLine(card(1, { awaiting: true, received: false })), "Not received yet");
  assert.deepEqual([rowStepLine(card(1)), rowStepLine(card(1, atStep("Book"))), rowStepLine(card(1, { done: true })), rowStepLine(card(1, { refunded: true }))],
    ["Step: Not started", "Step: Drying", null, null]);
  assert.equal(listCountText(0, 4), "4 cards");
  assert.equal(listCountText(3, 4), "3 of 4 done");
});

test("'Move to …' hints in plain words: its step's spot when it has none, the next step's from its own, Take out and Done", () => {
  assert.deepEqual([stationForStep("Humidity Press")?.key, stationForStep("Book")?.key, stationForStep(null), stationForStep("Nope")], ["humidity-press", "drying", null, null]);
  // In the bag, not started
  assert.deepEqual(moveHints(card(1)), ["Move to a spot or desk: scan an empty one twice.", DONE_HINT]);
  // At Humidity Press on the website, in no spot: a humidity press
  assert.deepEqual(moveHints(card(1, atStep("Humidity Press"))), ["Move to a HUMIDITY PRESS spot (its step): scan an empty one twice.", DONE_HINT]);
  // In its step's holder: the next step's (Drying, for Book)
  assert.deepEqual(moveHints(card(1, at(HUMIDITY3, atStep("Humidity Press")))), [
    "Move to a DRYING spot (next step): scan an empty one twice. It comes out of HUMIDITY PRESS 03.", TAKE_OUT_HINT, DONE_HINT,
  ]);
  // In a clamp but at Heat Press on the website: a heat press (its step)
  assert.deepEqual(moveHints(card(1, at(CLAMP7, atStep("Heat Press")))), [
    "Move to a HEAT PRESS spot (its step): scan an empty one twice. It comes out of CLAMP 07.", TAKE_OUT_HINT, DONE_HINT,
  ]);
  // On a desk at a step: that step's spot, off the desk
  assert.deepEqual(moveHints(card(1, at(DESK, atStep("Clamp Work")))), [
    "Move to a CLAMP spot (its step): scan an empty one twice. It comes off DESK.", TAKE_OUT_HINT, DONE_HINT,
  ]);
  // In a Final Dry spot: the last step, nothing after it but Done
  const finalDry = place("LOC-FINAL-DRY-01", "FINAL DRY 01", "station", "Final Dry");
  assert.deepEqual(moveHints(card(1, at(finalDry, atStep("Final Dry")))), ["Move to a spot or desk: scan an empty one twice. It comes out of FINAL DRY 01.", TAKE_OUT_HINT, DONE_HINT]);
  // Done, refunded, not arrived
  assert.deepEqual(moveHints(card(1, { done: true })), [DONE_IN_BAG_HINT]);
  assert.deepEqual(moveHints(card(1, { ...at(CLAMP7), done: true })), [DONE_OUT_HINT]);
  // Refunded (owner, Nov 29 2026): not worked on, but it goes back to the customer in its bag
  assert.deepEqual(moveHints(card(1, { refunded: true })), ["It's refunded: it stays in its bag and goes back to the customer with it."]);
  assert.deepEqual(moveHints(card(1, { ...at(CLAMP7), refunded: true })), [TAKE_OUT_HINT]);
  assert.deepEqual(moveHints(card(1, { awaiting: true, received: false })), []);
});

test("notes: the card's note, its known defects, the order's notes and the staff's notes, each in its labelled box, only when written", () => {
  assert.deepEqual(NOTE_TITLES, { card: "Notes on this card", defects: "Known defects", order: "Customer's notes", staff: "Staff notes" });
  assert.deepEqual(cardNoteList({ notes: " Small crease top left ", knownDefects: "Whitening on back", customerNotes: "Please be gentle.\nCall me first.", staffNotes: " Owner called about this one " }), [
    { kind: "card", title: "Notes on this card", text: "Small crease top left" },
    { kind: "defects", title: "Known defects", text: "Whitening on back" },
    { kind: "order", title: "Customer's notes", text: "Please be gentle.\nCall me first." },
    { kind: "staff", title: "Staff notes", text: "Owner called about this one" },
  ]);
  assert.deepEqual(cardNoteList({ staffNotes: "Owner called" }).map((n) => n.kind), ["staff"], "staff notes alone");
  assert.deepEqual(cardNoteList({ notes: "  ", knownDefects: null }), []);
  assert.deepEqual(cardNoteList({}), [], "an answer without notes");
  assert.deepEqual([hasCardNotes({ notes: "x" }), hasCardNotes({ knownDefects: "y" }), hasCardNotes({ notes: " ", knownDefects: null })], [true, true, false]);
  // Built on the server only from rows read with the note columns
  assert.deepEqual(cardNotes({ variation: " Holo ", notes: "", known_defects: "Whitening" }, { customer_notes: "Gentle", internal_notes: " Called her " }),
    { variation: "Holo", notes: null, knownDefects: "Whitening", customerNotes: "Gentle", staffNotes: "Called her" });
  assert.deepEqual(cardNotes({}, { customer_notes: null, internal_notes: "  " }), { customerNotes: null, staffNotes: null });
  assert.deepEqual(cardNotes({}, {}), {}, "read without them: no note fields (not 'no notes')");
  assert.deepEqual(cardNotes({ notes: null }, null), { notes: null });
});

test("'already in this spot' trusts the spot's answer, not the picked card's old place: swapped, now empty, left a desk", () => {
  // Picked in CLAMP 07 a while ago; someone swapped it for CD-2549-05 meanwhile: CLAMP 07's card is picked instead
  const stale = card(3, at(CLAMP7));
  const swapped = scan(picking(stale), CLAMP7.code, spotFound(spot(CLAMP7, [card(5)])), T0);
  assert.deepEqual([pickedCard(swapped.state)?.id, swapped.state.message?.title, swapped.state.pending], ["card-5", "CLAMP 07 already has CD-2549-05", null]);
  // CLAMP 07 is empty now (someone took it out): it is an empty spot, so the card waits to go there (the save names CLAMP 07 and the server says where it really is)
  const emptied = scan(picking(stale), CLAMP7.code, spotFound(spot(CLAMP7)), T0);
  assert.deepEqual([emptied.state.pending?.to.code, emptied.step?.sound, emptied.state.message], [CLAMP7.code, "pending", null]);
  // It was on DESK; someone took it off: the desk is a place to move it, not "already on DESK"
  const leftDesk = scan(picking(card(3, at(DESK))), DESK.code, spotFound(spot(DESK, [card(5), card(6)])), T0);
  assert.deepEqual([leftDesk.state.pending?.to.code, leftDesk.state.message], [DESK.code, null]);
  // Still listed: it shows (fresh)
  const still = scan(picking(card(3, at(DESK))), DESK.code, spotFound(spot(DESK, [card(5), card(3)])), T0);
  assert.deepEqual([still.state.pending, still.state.message?.title], [null, "CD-2549-03 is already on DESK"]);
  // An answer cut short (a place with 200+ cards): its place is trusted, as the list can't tell
  const big = spot(DESK, [card(5), card(6)], { cardCount: 250 });
  assert.deepEqual([scan(picking(card(3, at(DESK))), DESK.code, spotFound(big), T0).state.pending, scan(picking(card(3, at(DESK))), DESK.code, spotFound(big), T0).state.message?.title],
    [null, "CD-2549-03 is already on DESK"]);
  assert.equal(scan(picking(card(3, at(CLAMP8))), DESK.code, spotFound(big), T0).state.pending?.to.code, DESK.code, "cut short, but it was elsewhere: it waits to go there");
});

test("the waiting spot scanned again within 750 ms (the repeat gate): 'Scan CLAMP 09 again', not the second scan", () => {
  const c = card(3, at(PRESS2));
  const nine = place("LOC-CLAMP-09", "CLAMP 09", "station", "Clamp Work");
  const waiting = scan(picking(c), nine.code, spotFound(spot(nine)), T0).state;
  assert.equal(quickRepeat(waiting, nine.code), "Scan CLAMP 09 again");
  assert.equal(quickRepeat(waiting, CLAMP7.code), null, "another code: a plain double read, nothing said");
  assert.equal(quickRepeat(picking(c), nine.code), null, "nothing waiting");
  assert.equal(quickRepeat(startSave(waiting, { kind: "done", card: c }), nine.code), null, "a save runs");
  assert.equal(waiting.pending?.at, T0, "the dropped read changes nothing: the next scan of CLAMP 09 is the second");
  const doneWait = scan(picking(c), DONE.code, spotFound(spot(DONE)), T0).state;
  assert.equal(quickRepeat(doneWait, DONE.code), "Scan DONE again");
});

test("a card picked in a switched-off holder or desk says so (panel and 'already here' line); somewhere else after a refresh, it doesn't", () => {
  const off = { active: false };
  const s = scan(startFlow(), CLAMP7.code, spotFound(spot(CLAMP7, [card(3)], off)), T0).state;
  assert.equal(s.screen.kind === "card" && s.screen.off, true);
  assert.deepEqual(panelOf(s).kind === "picked" && [panelOf(s).kind, (panelOf(s) as { sub: string }).sub], ["picked", SWITCHED_OFF_TEXT]);
  assert.equal(SWITCHED_OFF_TEXT, "This holder is switched off: use Take out or Done, or switch it on in Places.");
  // Scanned again: "already in CLAMP 07" with the same line
  const again = scan(s, CLAMP7.code, spotFound(spot(CLAMP7, [card(3)], off)), T0 + 1_000).state;
  assert.equal(again.message?.sub, SWITCHED_OFF_TEXT);
  // A switched-off desk's list: the card tapped there says so too
  const desk = scan(startFlow(), DESK.code, spotFound(spot(DESK, [card(5), card(6)], off)), T0).state;
  const tapped = pickCard(desk, card(6, at(DESK)));
  assert.equal(tapped.screen.kind === "card" && tapped.screen.off, true);
  // A refused save, then read again: now in CLAMP 08 (on), the line goes; still there, it stays
  const moved = refreshCard(s, card(3, at(CLAMP8)));
  assert.equal(moved.screen.kind === "card" && !!moved.screen.off, false);
  assert.equal(panelOf(moved).kind === "picked" && (panelOf(moved) as { sub: string }).sub, PICKED_SUB);
  const same = refreshCard(s, card(3, at(CLAMP7, { stageLabel: "Clamp Work" })));
  assert.equal(same.screen.kind === "card" && same.screen.off, true);
  // A switched-on holder: no line
  const on = scan(startFlow(), CLAMP7.code, spotFound(spot(CLAMP7, [card(3)])), T0).state;
  assert.equal(on.screen.kind === "card" && "off" in on.screen, false);
  // Refunded and not-arrived lines come first
  const refunded = scan(startFlow(), CLAMP7.code, spotFound(spot(CLAMP7, [card(3, { refunded: true })], off)), T0).state;
  assert.equal((panelOf(refunded) as { sub: string }).sub, "Refunded: it isn't worked on. It still goes back to the customer in its bag.");
});

// ─── Against the in-memory database ─────────────────────────────────────

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let admin: SupabaseClient;
let svc: {
  moves: typeof import("@/lib/intake/tracking/moves");
  locations: typeof import("@/lib/intake/tracking/locations");
  resolve: typeof import("@/lib/intake/tracking/resolve");
  stages: typeof import("@/lib/intake/stages");
};
const realFetch = globalThis.fetch;
let emails = 0;

const ORDER = "00000000-0000-4000-8000-00000ac00001";
const BAG = "00000000-0000-4000-8000-00000ac0b001";
const C = (n: number) => `00000000-0000-4000-8000-00000ac0c0${String(n).padStart(2, "0")}`;
const row = (n: number, over: Row = {}): Row => ({
  id: C(n), order_id: ORDER, card_name: `Charizard ${n}`, card_set: "Base Set", card_year: "1999", card_number: `${n}/102`,
  variation: null, notes: null, known_defects: null, estimated_value_cents: null, photo_urls: [], catalog_image_url: null,
  tier: null, status: "active", completed: false, completed_at: null, current_round: 1, created_at: "2026-11-23T19:00:00.000000+00:00",
  card_seq: n, card_code: `CD-6101-${String(n).padStart(2, "0")}`, bag_id: BAG, received_at: "2026-11-23T19:30:00+00:00",
  received_by: "gavin", awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, refunded_cents: 0,
  service_ids: [], slab_removal_selected: false, pregrade_selected: false, ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 5));
const loc = (code: string) => mock.store.table("locations").find((l) => l.code === code);
const dbCard = (n: number) => mock.store.table("cards").find((c) => c.id === C(n))!;

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-6101", customer_name: "Maria Reyes", customer_email: "maria@example.com", customer_phone: "555-0100",
        ship_from_address: {}, ship_to_address: {}, subtotal_cents: 10000, total_cents: 10000, refunded_cents: 0,
        slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, admin_notes: null,
        status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
        customer_notes: "Please be gentle with the corners.\nCall me first.", internal_notes: "Owner called: rush this one.",
        created_at: "2026-11-23T19:00:00+00:00", updated_at: "2026-11-23T19:00:00+00:00",
      }],
      tier_bags: [{
        id: BAG, order_id: ORDER, tier: "premium", batch: 1, bag_code: "CD-6101-G", received_on: "2026-11-16", due_date: "2026-12-07",
        due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-23T19:30:00+00:00",
      }],
      cards: [row(1, { notes: "Small crease top left", known_defects: "Whitening on back", variation: "Holo" }), row(2), row(3), row(4)],
      order_events: [],
      locations: [
        { id: "00000000-0000-4000-8000-00000ac0f001", code: "LOC-DONE", name: "Done", kind: "done", sort: 900, active: true, created_at: "2026-11-24T00:00:00+00:00" },
        { id: "00000000-0000-4000-8000-00000ac0f002", code: "LOC-SHIP", name: "Shipping", kind: "shipping", sort: 1000, active: true, created_at: "2026-11-24T00:00:00+00:00" },
      ],
      card_moves: [],
      restoration_settings: [{ tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 }],
      business_holidays: [],
    },
  });
  // No customer email leaves the test: Resend's API is caught (and counted) here
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("resend")) {
      emails += 1;
      return new Response(JSON.stringify({ id: "email" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  svc = {
    moves: await import("@/lib/intake/tracking/moves"),
    locations: await import("@/lib/intake/tracking/locations"),
    resolve: await import("@/lib/intake/tracking/resolve"),
    stages: await import("@/lib/intake/stages"),
  };
  for (const station of ["clamp", "heat-press"]) {
    const made = await svc.locations.createSlots(admin, { station, count: 2, by: "gavin" });
    assert.ok(made.ok, made.ok ? "" : made.error);
  }
  const desk = await svc.locations.createLocation(admin, { name: "Desk", kind: "other", by: "gavin" });
  assert.ok(desk.ok, desk.ok ? "" : desk.error);
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

/** What the page sends for a save, through the real services (as the routes call them); a step: sendStages. */
function send(call: SaveCall) {
  const by = "gavin";
  if (call.route === "stages") throw new Error("a step goes through sendStages");
  if (call.route === "assign") return svc.moves.assignCards(admin, { ...call.body, by });
  if (call.route === "move") return svc.moves.moveSlot(admin, { ...call.body, by });
  if (call.route === "done") return svc.moves.markCardsDone(admin, { ...call.body, by });
  return svc.moves.releaseCards(admin, { ...call.body, by });
}
const outcomeOfResult = (r: Awaited<ReturnType<typeof send>>): SaveOutcome =>
  (r.ok ? { ok: true, res: r as TrackActionResponse }
    : { ok: false, status: r.status, error: r.error, ...(r.conflict ? { conflict: r.conflict } : {}), ...(r.full ? { full: r.full } : {}) });

/** A step tapped on the Scan page: the stages route's body through advanceCards, answered as the route answers. */
async function sendStages(call: SaveCall): Promise<SaveOutcome> {
  if (call.route !== "stages") throw new Error("not a step");
  const { body } = call;
  const r = await svc.stages.advanceCards(admin, {
    orderId: body.orderId, cardIds: body.cardIds, fromStages: body.fromStages, toStage: body.toStage === "done" ? "complete" : body.toStage, by: "gavin",
  });
  if (!r.ok) return { ok: false, status: r.status, error: r.error };
  return {
    ok: true,
    stages: {
      moved: [...r.moved.map((m) => m.cardId), ...r.completed], newStep: r.moved.filter((m) => m.email).map((m) => m.cardId),
      skipped: r.skipped, emailed: r.emailed, ...(r.bagPlaces ? { bagPlaces: r.bagPlaces } : {}), ...(r.orderCompletion ? { orderCompletion: r.orderCompletion } : {}),
    },
  };
}

async function resolved(code: string): Promise<Found> {
  const r = await svc.resolve.resolveTrackCode(admin, code);
  if (!r.ok) throw new Error(r.error);
  const x = r.response;
  if (x.kind === "location") return { kind: "spot", spot: x.location };
  if (x.kind === "bag") return { kind: "bag", bag: x.bag };
  if (x.kind === "order") return { kind: "order", order: x.order };
  return { kind: "card", card: x.card, order: x.order ?? null };
}

/** One scan as the page runs it: the save goes to the services, the lookup to resolve. */
async function scanLive(state: FlowState, code: string, now: number): Promise<FlowState> {
  const plan = planScan(state, code, now);
  if (plan.do === "save") {
    const saving = startSave(state, plan.save);
    return afterSave(saving, outcomeOfResult(await send(saveCall(plan.save))), now).state;
  }
  return afterLookup(state, await resolved(code), now).state;
}

test("the Scan page's reads carry each card's notes: a bag, a spot, a typed Card ID and a search; other reads don't", async () => {
  // The completion notes the customer gets (orders.admin_notes) are never read for the Scan page
  const order = mock.store.table("orders").find((o) => o.id === ORDER)!;
  const COMPLETION = "Completion note for the customer: pressed out the corner bend.";
  order.admin_notes = COMPLETION;
  try {
    const b = await resolved("CD-6101-G");
    assert.equal(b.kind, "bag");
    const first = b.kind === "bag" ? b.bag.cards.find((c) => c.id === C(1)) : undefined;
    assert.deepEqual([first?.variation, first?.notes, first?.knownDefects, first?.customerNotes, first?.staffNotes],
      ["Holo", "Small crease top left", "Whitening on back", "Please be gentle with the corners.\nCall me first.", "Owner called: rush this one."]);
    const second = b.kind === "bag" ? b.bag.cards.find((c) => c.id === C(2)) : undefined;
    assert.deepEqual([second?.notes, second?.knownDefects, second?.customerNotes, second?.staffNotes],
      [null, null, "Please be gentle with the corners.\nCall me first.", "Owner called: rush this one."]);
    const typed = await resolved("CD-6101-01");
    assert.equal(typed.kind === "card" && typed.card.knownDefects, "Whitening on back");
    assert.equal(typed.kind === "card" && typed.card.staffNotes, "Owner called: rush this one.");
    const search = await svc.resolve.searchCards(admin, "Charizard 1");
    assert.ok(search.ok);
    assert.equal(search.ok && search.response.cards.find((c) => c.id === C(1))?.notes, "Small crease top left");
    assert.equal(search.ok && search.response.cards.find((c) => c.id === C(1))?.staffNotes, "Owner called: rush this one.");
    for (const [what, answer] of [["bag", b], ["card", typed], ["search", search]] as const) {
      assert.ok(!JSON.stringify(answer).includes(COMPLETION), `${what}: the completion notes (admin_notes) aren't in the answer`);
    }
    // Other reads (a move's 409 occupants, the ship check) are as before: no note fields
    const [plain] = await svc.resolve.loadCardSummaries(admin, [C(1)]);
    assert.equal("notes" in plain, false);
    assert.equal("customerNotes" in plain, false);
    assert.equal("staffNotes" in plain, false);
  } finally {
    order.admin_notes = null;
  }
});

test("live: bag -> every card listed, tap the one in the bag; empty clamp twice -> in it (assign); press twice -> moved (move with fromCode); a spot with it shows its notes", async () => {
  // Three of the four cards are out first: the bag still lists all four, each with where it is
  for (const n of [2, 3, 4]) {
    const r = await svc.moves.assignCards(admin, { locationCode: "LOC-DESK", cardIds: [C(n)], by: "gavin" });
    assert.ok(r.ok, r.ok ? "" : r.error);
  }
  await tick();
  let s = await scanLive(startFlow(), "CD-6101-G", T0);
  const list = s.screen.kind === "list" ? s.screen.list : null;
  assert.deepEqual(list?.cards.map((c) => [c.code, placeLine(c)]), [
    ["CD-6101-01", "In the bag"], ["CD-6101-02", "On Desk"], ["CD-6101-03", "On Desk"], ["CD-6101-04", "On Desk"],
  ]);
  s = pickCard(s, list!.cards[0]);
  assert.equal(pickedCard(s)?.id, C(1));

  s = await scanLive(s, "LOC-CLAMP-01", T0 + 1_000);
  assert.equal(s.pending?.to.code, "LOC-CLAMP-01");
  assert.equal(dbCard(1).location_id, null, "one scan changes nothing");
  s = await scanLive(s, "LOC-CLAMP-01", T0 + 2_000);
  assert.equal(s.message?.title, "CD-6101-01 is in CLAMP 01 now");
  // (the bag went in the Open bags box when the first card came out: nothing to file now)
  assert.equal(s.message?.sub, "Step: Clamp Work. The customer got an email about the new step.");
  assert.equal(dbCard(1).location_id, loc("LOC-CLAMP-01")!.id);
  await tick();

  // Scan the clamp: its card picked, with its notes
  s = await scanLive(s, "LOC-CLAMP-01", T0 + 3_000);
  const picked = pickedCard(s);
  assert.equal(picked?.location?.code, "LOC-CLAMP-01");
  assert.deepEqual(cardNoteList(picked!).map((n) => n.title), ["Notes on this card", "Known defects", "Customer's notes", "Staff notes"]);
  // Then the empty heat press twice: a move naming CLAMP 01
  s = await scanLive(s, "LOC-HEAT-PRESS-01", T0 + 4_000);
  assert.equal(s.pending?.kind, "move");
  const moves0 = mock.store.table("card_moves").length;
  s = await scanLive(s, "LOC-HEAT-PRESS-01", T0 + 5_000);
  assert.equal(s.message?.title, "CD-6101-01 is in HEAT PRESS 01 now");
  assert.equal(dbCard(1).location_id, loc("LOC-HEAT-PRESS-01")!.id);
  assert.equal(mock.store.table("card_moves").length - moves0, 1);
  await tick();
  // Its old clamp is empty now: scanned with nothing picked, it just shows
  s = await scanLive(startFlow(), "LOC-CLAMP-01", T0 + 6_000);
  assert.equal(s.screen.kind, "place");
});

test("live: the desk twice takes the card from its holder; a stale card is refused (fromCode), never done, no email", async () => {
  let s = await scanLive(startFlow(), "LOC-HEAT-PRESS-01", T0);
  assert.equal(pickedCard(s)?.id, C(1));
  s = await scanLive(s, "LOC-DESK", T0 + 1_000);
  s = await scanLive(s, "LOC-DESK", T0 + 2_000);
  assert.equal(s.message?.title, "CD-6101-01 is on Desk now");
  assert.equal(dbCard(1).location_id, loc("LOC-DESK")!.id);
  await tick();

  // The desk with nothing picked: its 4 cards, tap one
  s = await scanLive(startFlow(), "LOC-DESK", T0 + 3_000);
  assert.equal(s.screen.kind === "list" && s.screen.list.cards.length, 4);
  s = pickCard(s, s.screen.kind === "list" ? s.screen.list.cards.find((c) => c.id === C(2))! : card(0));
  assert.equal(pickedCard(s)?.id, C(2));
  // DONE once; meanwhile another phone moves CD-6101-02 into CLAMP 02; DONE again: refused, nothing done, no email
  s = await scanLive(s, "LOC-DONE", T0 + 4_000);
  assert.equal(s.pending?.kind, "done");
  const away = await svc.moves.moveSlot(admin, { fromCode: "LOC-DESK", toCode: "LOC-CLAMP-02", cardIds: [C(2)], by: "gavin" });
  assert.ok(away.ok, away.ok ? "" : away.error);
  await tick();
  const sent = emails;
  s = await scanLive(s, "LOC-DONE", T0 + 5_000);
  assert.deepEqual([s.message?.tone, s.message?.title], ["error", "CD-6101-02 isn't in Desk any more (now in CLAMP 02)."]);
  assert.equal(pickedCard(s)?.id, C(2), "still picked: the page reads it again");
  assert.deepEqual([dbCard(2).completed, dbCard(2).location_id], [false, loc("LOC-CLAMP-02")!.id]);
  assert.equal(emails, sent, "no email");
  const again = await resolved("CD-6101-02");
  s = refreshCard(s, again.kind === "card" ? again.card : card(0));
  assert.equal(pickedCard(s)?.location?.code, "LOC-CLAMP-02");

  // Now DONE twice from where it really is: done, back in its bag
  s = await scanLive(s, "LOC-DONE", T0 + 6_000);
  s = await scanLive(s, "LOC-DONE", T0 + 7_000);
  assert.equal(s.message?.title, "Done. Put it back in REYES's bag: Open bags box, under R.");
  assert.deepEqual([dbCard(2).completed, dbCard(2).location_id], [true, null]);
  assert.equal(s.screen.kind, "ready");
});

test("live: Take out from a spot names it; the last cards done complete the order (its line)", async () => {
  // CD-6101-03 on the desk: Take out -> back in its bag, not done
  let s = await scanLive(startFlow(), "LOC-DESK", T0);
  s = pickCard(s, s.screen.kind === "list" ? s.screen.list.cards.find((c) => c.id === C(3))! : card(0));
  const t = tapSave(s, "takeout", false);
  assert.ok(t.ok);
  assert.deepEqual(t.ok && saveCall(t.save), { route: "release", body: { cardIds: [C(3)], fromCode: "LOC-DESK" } });
  s = afterSave(startSave(s, t.ok ? t.save : (null as never)), outcomeOfResult(await send(saveCall(t.ok ? t.save : (null as never)))), T0).state;
  assert.equal(s.message?.title, "CD-6101-03 taken out of Desk, not done. Put it back in REYES's bag: Open bags box, under R.");
  assert.deepEqual([dbCard(3).completed, dbCard(3).location_id], [false, null]);
  await tick();

  // Done for the others: the last one completes the order
  for (const n of [1, 3]) {
    const r = await svc.moves.markCardsDone(admin, { cardIds: [C(n)], by: "gavin" });
    assert.ok(r.ok, r.ok ? "" : r.error);
    await tick();
  }
  s = await scanLive(startFlow(), "LOC-DESK", T0 + 1_000);
  assert.equal(pickedCard(s)?.id, C(4), "the desk's one card is picked");
  s = await scanLive(s, "LOC-DONE", T0 + 2_000);
  s = await scanLive(s, "LOC-DONE", T0 + 3_000);
  assert.match(s.message?.title ?? "", /^Done\. Put it back in REYES's bag: Open bags box, under R\./);
  assert.deepEqual(s.message?.lines?.map((l) => l.tone), ["ok"]);
  assert.match(s.message?.lines?.[0].text ?? "", /^Order completed\./);
  // The bag now: every card done and back in it, listed (none to work on: nothing picked)
  s = await scanLive(startFlow(), "CD-6101-G", T0 + 4_000);
  const list = s.screen.kind === "list" ? s.screen.list : null;
  assert.deepEqual([list?.cards.length, list?.total, list?.done], [4, 4, 4]);
  assert.deepEqual(list?.cards.map(placeLine), Array(4).fill("Done, back in the bag"));
});

test("live: a card in a switched-off holder says so when picked and can still leave it (desk twice, DONE twice); a switched-off spot isn't a target", async () => {
  mock.store.table("cards").push(row(5), row(6));
  for (const [n, code] of [[5, "LOC-CLAMP-02"], [6, "LOC-CLAMP-01"]] as const) {
    const into = await svc.moves.assignCards(admin, { locationCode: code, cardIds: [C(n)], by: "gavin" });
    assert.ok(into.ok, into.ok ? "" : into.error);
  }
  for (const code of ["LOC-CLAMP-01", "LOC-CLAMP-02", "LOC-HEAT-PRESS-02"]) {
    const off = await svc.locations.updateLocation(admin, { id: loc(code)!.id as string, active: false });
    assert.ok(off.ok);
  }
  await tick();
  let s = await scanLive(startFlow(), "LOC-CLAMP-02", T0);
  assert.equal(pickedCard(s)?.id, C(5));
  assert.deepEqual(panelOf(s).kind === "picked" ? panelOf(s) : null, { kind: "picked", title: "Picked: CD-6101-05", sub: SWITCHED_OFF_TEXT, card: pickedCard(s) });
  // A switched-off spot isn't a place to put it: refused before asking
  s = await scanLive(s, "LOC-HEAT-PRESS-02", T0 + 1_000);
  assert.deepEqual([s.pending, s.message?.title], [null, "HEAT PRESS 02 is switched off. Turn it back on in Places first."]);
  // The desk twice: it leaves the switched-off holder (moveSlot reads the from-place like Done and Take out)
  s = await scanLive(s, "LOC-DESK", T0 + 2_000);
  s = await scanLive(s, "LOC-DESK", T0 + 3_000);
  assert.equal(s.message?.title, "CD-6101-05 is on Desk now");
  assert.equal(dbCard(5).location_id, loc("LOC-DESK")!.id);
  await tick();
  // DONE twice for the card in switched-off CLAMP 01 (fromCode)
  s = await scanLive(startFlow(), "LOC-CLAMP-01", T0 + 4_000);
  assert.equal(pickedCard(s)?.id, C(6));
  s = await scanLive(s, "LOC-DONE", T0 + 5_000);
  s = await scanLive(s, "LOC-DONE", T0 + 6_000);
  assert.match(s.message?.title ?? "", /^Done\./);
  assert.deepEqual([dbCard(6).completed, dbCard(6).location_id], [true, null]);
  // Into a switched-off holder is still refused by the server
  const into = await svc.moves.moveSlot(admin, { fromCode: "LOC-DESK", toCode: "LOC-CLAMP-02", cardIds: [C(5)], by: "gavin" });
  assert.deepEqual(into.ok ? null : [into.status, into.error], [409, "CLAMP 02 is switched off. Turn it back on in Places first."]);
  for (const code of ["LOC-CLAMP-01", "LOC-CLAMP-02", "LOC-HEAT-PRESS-02"]) await svc.locations.updateLocation(admin, { id: loc(code)!.id as string, active: true });
});

test("live: DONE twice for an order's last card after someone moved it: refused (409), nothing changes, no order completion, no email", async () => {
  // An order whose only card is this one: finishing it would complete the order and email the customer
  const order2 = "00000000-0000-4000-8000-00000ac00002";
  const bag2 = "00000000-0000-4000-8000-00000ac0b002";
  const id = C(20);
  const base = mock.store.table("orders").find((o) => o.id === ORDER)!;
  mock.store.table("orders").push({ ...base, id: order2, order_number: "CD-6102", customer_name: "Sam Ortiz", customer_email: "sam@example.com",
    status: "in_progress", payment_status: "paid", updated_at: "2026-11-23T19:00:00+00:00" });
  mock.store.table("tier_bags").push({ ...mock.store.table("tier_bags").find((b) => b.id === BAG)!, id: bag2, order_id: order2, bag_code: "CD-6102-G" });
  mock.store.table("cards").push(row(20, { order_id: order2, bag_id: bag2, card_code: "CD-6102-01", card_seq: 1 }));
  const put = await svc.moves.assignCards(admin, { locationCode: "LOC-CLAMP-01", cardIds: [id], by: "gavin" });
  assert.ok(put.ok, put.ok ? "" : put.error);
  await tick();

  // This phone: CLAMP 01 scanned (its card picked), then DONE once
  let s = await scanLive(startFlow(), "LOC-CLAMP-01", T0);
  assert.equal(pickedCard(s)?.code, "CD-6102-01");
  s = await scanLive(s, "LOC-DONE", T0 + 1_000);
  assert.equal(s.pending?.kind, "done");
  // Another phone moves it to HEAT PRESS 02
  const away = await svc.moves.moveSlot(admin, { fromCode: "LOC-CLAMP-01", toCode: "LOC-HEAT-PRESS-02", cardIds: [id], by: "gavin" });
  assert.ok(away.ok, away.ok ? "" : away.error);
  await tick();
  const card20 = () => mock.store.table("cards").find((c) => c.id === id)!;
  const snapshot = () => ({
    card: { ...card20() },
    moves: mock.store.table("card_moves").length,
    order: mock.store.table("orders").find((o) => o.id === order2)!.status,
    events: mock.store.table("order_events").filter((e) => e.order_id === order2).length,
    bag: { ...mock.store.table("tier_bags").find((b) => b.id === bag2)! },
    emails,
  });
  const before = snapshot();
  // DONE again: the body names CLAMP 01 (fromCode), so the card (now in HEAT PRESS 02) is refused
  s = await scanLive(s, "LOC-DONE", T0 + 2_000);
  assert.deepEqual([s.message?.tone, s.message?.title], ["error", "CD-6102-01 isn't in CLAMP 01 any more (now in HEAT PRESS 02)."]);
  await tick();
  assert.deepEqual(snapshot(), before, "nothing changed: the card, its history, the order, its events, the bag, no email");
  assert.equal(pickedCard(s)?.id, id, "still picked (the page reads it again)");
});

test("live: a card picked in its bag that another phone put in a holder: the double scan and DONE are refused (fromBag), nothing written, no email", async () => {
  // An order whose only card is this one: finishing it would complete the order and email the customer
  const order3 = "00000000-0000-4000-8000-00000ac00003";
  const bag3 = "00000000-0000-4000-8000-00000ac0b003";
  const id = C(30);
  const base = mock.store.table("orders").find((o) => o.id === ORDER)!;
  mock.store.table("orders").push({ ...base, id: order3, order_number: "CD-6103", customer_name: "Lee Park", customer_email: "lee@example.com",
    status: "in_progress", payment_status: "paid", updated_at: "2026-11-23T19:00:00+00:00" });
  mock.store.table("tier_bags").push({ ...mock.store.table("tier_bags").find((b) => b.id === BAG)!, id: bag3, order_id: order3, bag_code: "CD-6103-G", location_id: null });
  mock.store.table("cards").push(row(30, { order_id: order3, bag_id: bag3, card_code: "CD-6103-01", card_seq: 1 }));
  const three = await svc.locations.createSlots(admin, { station: "clamp", count: 2, startAt: 3, by: "gavin" });
  assert.ok(three.ok, three.ok ? "" : three.error);

  // This phone: the bag scanned, its one card picked (in its bag)
  let s = await scanLive(startFlow(), "CD-6103-G", T0);
  assert.equal(pickedCard(s)?.id, id);
  assert.equal(pickedCard(s)?.location, null);
  // Another phone puts it in CLAMP 03
  const away = await svc.moves.assignCards(admin, { locationCode: "LOC-CLAMP-03", cardIds: [id], by: "gavin" });
  assert.ok(away.ok, away.ok ? "" : away.error);
  await tick();
  const card30 = () => mock.store.table("cards").find((c) => c.id === id)!;
  const snapshot = () => ({
    card: { ...card30() },
    moves: mock.store.table("card_moves").length,
    order: mock.store.table("orders").find((o) => o.id === order3)!.status,
    events: mock.store.table("order_events").filter((e) => e.order_id === order3).length,
    bag: { ...mock.store.table("tier_bags").find((b) => b.id === bag3)! },
    emails,
  });
  const before = snapshot();

  // The empty CLAMP 04 twice: an assign with fromBag, refused; it is not yanked out of CLAMP 03
  s = await scanLive(s, "LOC-CLAMP-04", T0 + 1_000);
  assert.equal(s.pending?.to.code, "LOC-CLAMP-04");
  s = await scanLive(s, "LOC-CLAMP-04", T0 + 2_000);
  assert.deepEqual([s.message?.tone, s.message?.title], ["error", "CD-6103-01 isn't in its bag any more (now in CLAMP 03)."]);
  assert.equal(pickedCard(s)?.id, id, "still picked (the page reads it again)");
  // DONE twice: a done with fromBag, refused; no order completion, no email
  s = await scanLive(s, "LOC-DONE", T0 + 3_000);
  s = await scanLive(s, "LOC-DONE", T0 + 4_000);
  assert.deepEqual([s.message?.tone, s.message?.title], ["error", "CD-6103-01 isn't in its bag any more (now in CLAMP 03)."]);
  await tick();
  assert.deepEqual(snapshot(), before, "nothing changed: the card, its history, the order, its events, the bag, no email");
  assert.deepEqual([card30().completed, card30().location_id], [false, loc("LOC-CLAMP-03")!.id]);

  // Several at once: the one still in its bag goes, the other is refused with where it is
  mock.store.table("cards").push(row(31, { order_id: order3, bag_id: bag3, card_code: "CD-6103-02", card_seq: 2 }));
  const mixed = await svc.moves.assignCards(admin, { locationCode: "LOC-CLAMP-04", cardIds: [id, C(31)], fromBag: true, by: "gavin" });
  assert.ok(mixed.ok, mixed.ok ? "" : mixed.error);
  assert.deepEqual(mixed.ok && mixed.results.map((r) => [r.code, r.ok, r.ok ? "" : r.message]).sort(), [
    ["CD-6103-01", false, "Not in its bag any more (now in CLAMP 03)."],
    ["CD-6103-02", true, ""],
  ]);
  assert.equal(card30().location_id, loc("LOC-CLAMP-03")!.id, "left where it is");
  await tick();
  const both = await svc.moves.markCardsDone(admin, { cardIds: [id, C(31)], fromBag: true, by: "gavin" });
  assert.deepEqual(both.ok ? null : [both.status, both.error],
    [409, "Those cards aren't in their bags any more: CD-6103-01 (now in CLAMP 03), CD-6103-02 (now in CLAMP 04)."]);
  // Without fromBag (older pages, the Desk): as before, wherever the card is
  const anywhere = await svc.moves.markCardsDone(admin, { cardIds: [id], by: "gavin" });
  assert.ok(anywhere.ok && anywhere.results[0].ok, anywhere.ok ? anywhere.results[0].message : anywhere.error);
  // With fromBag, a card still in its bag (on its shelf, or none) is done
  mock.store.table("cards").push(row(32, { order_id: order3, bag_id: bag3, card_code: "CD-6103-03", card_seq: 3 }));
  const inBag = await svc.moves.markCardsDone(admin, { cardIds: [C(32)], fromBag: true, by: "gavin" });
  assert.ok(inBag.ok && inBag.results[0].ok, inBag.ok ? inBag.results[0].message : inBag.error);
});

// ─── Kept from the retired holder view's tests (scan-holder.test.ts: #81's fromCode, #83's one card per holder) ───

test("deskRefs: switched-on 'other' places with a desk code, LOC-DESK first", () => {
  const ref = (code: string, name: string, over: Partial<{ active: boolean; kind: "other" | "done"; sort: number }> = {}) =>
    ({ id: code, code, name, kind: "other" as const, active: true, sort: 0, ...over });
  assert.deepEqual(deskRefs([
    ref("LOC-DESK-ZED", "DESK ZED"), ref("LOC-DESK-OLD", "DESK OLD", { active: false }), ref("LOC-DESKTOP", "DESKTOP"),
    ref("LOC-DESK", "DESK"), ref("LOC-DESK-AMY", "DESK AMY"), ref("LOC-DESK-X", "DESK X", { kind: "done" }),
  ]).map((d) => [d.code, d.name]), [["LOC-DESK", "DESK"], ["LOC-DESK-AMY", "DESK AMY"], ["LOC-DESK-ZED", "DESK ZED"]]);
  assert.deepEqual(Object.keys(deskRefs([ref("LOC-DESK", "DESK")])[0]).sort(), ["code", "id", "name"]);
});

/** Order CD-6104 (Ana Diaz), bag CD-6104-G, cards CD-6104-40..45 in the bag; HUMIDOR 01..02 and the desk "Desk Gavin". */
const ORDER4 = "00000000-0000-4000-8000-00000ac00004";
const BAG4 = "00000000-0000-4000-8000-00000ac0b004";
async function order4() {
  if (mock.store.table("orders").some((o) => o.id === ORDER4)) return;
  const base = mock.store.table("orders").find((o) => o.id === ORDER)!;
  mock.store.table("orders").push({ ...base, id: ORDER4, order_number: "CD-6104", customer_name: "Ana Diaz", customer_email: "ana@example.com",
    status: "in_progress", payment_status: "paid", customer_notes: null, updated_at: "2026-11-23T19:00:00+00:00" });
  mock.store.table("tier_bags").push({ ...mock.store.table("tier_bags").find((b) => b.id === BAG)!, id: BAG4, order_id: ORDER4, bag_code: "CD-6104-G", location_id: null });
  for (const n of [40, 41, 42, 43, 44, 45]) mock.store.table("cards").push(row(n, { order_id: ORDER4, bag_id: BAG4, card_code: `CD-6104-${n}`, card_seq: n }));
  const humidors = await svc.locations.createSlots(admin, { station: "humidor", count: 2, by: "gavin" });
  assert.ok(humidors.ok, humidors.ok ? "" : humidors.error);
  const gavin = await svc.locations.createLocation(admin, { name: "Desk Gavin", kind: "other", by: "gavin" });
  assert.ok(gavin.ok, gavin.ok ? "" : gavin.error);
  assert.ok(loc("LOC-DESK-GAVIN") && loc("LOC-HUMIDOR-02"));
}

test("server: Done / Take out naming a place (fromCode): a card moved meanwhile is refused with where it is now, never finished; none left: 409; an unknown place: 404", async () => {
  await order4();
  // Two cards on a desk (every other holder takes one card)
  const put = await svc.moves.assignCards(admin, { locationCode: "LOC-DESK-GAVIN", cardIds: [C(40), C(41)], by: "gavin" });
  assert.ok(put.ok, put.ok ? "" : put.error);
  await tick();
  // Another phone moves CD-6104-41 to HUMIDOR 01 while this one still has it on Desk Gavin
  const away = await svc.moves.moveSlot(admin, { fromCode: "LOC-DESK-GAVIN", toCode: "LOC-HUMIDOR-01", cardIds: [C(41)], by: "gavin" });
  assert.ok(away.ok, away.ok ? "" : away.error);
  await tick();
  const moves0 = mock.store.table("card_moves").length;
  const sent0 = emails;
  const done = await svc.moves.markCardsDone(admin, { cardIds: [C(40), C(41)], fromCode: "LOC-DESK-GAVIN", by: "gavin" });
  assert.ok(done.ok, done.ok ? "" : done.error);
  assert.deepEqual(done.ok && done.results.map((r) => [r.code, r.ok, r.message]), [
    ["CD-6104-40", true, "Done."],
    ["CD-6104-41", false, "Not in Desk Gavin any more (now in HUMIDOR 01)."],
  ]);
  assert.deepEqual([dbCard(41).completed, dbCard(41).location_id], [false, loc("LOC-HUMIDOR-01")!.id], "CD-6104-41 left alone: not done, still in HUMIDOR 01");
  assert.equal(mock.store.table("card_moves").length - moves0, 1, "one history row (CD-6104-40's)");
  await tick();

  // None left in it: 409, nothing written; Done and Take out alike
  const again = await svc.moves.markCardsDone(admin, { cardIds: [C(41)], fromCode: "LOC-DESK-GAVIN", by: "gavin" });
  assert.deepEqual(again.ok ? null : [again.status, again.error], [409, "CD-6104-41 isn't in Desk Gavin any more (now in HUMIDOR 01)."]);
  const both = await svc.moves.releaseCards(admin, { cardIds: [C(40), C(41)], fromCode: "LOC-DESK-GAVIN", by: "gavin" });
  assert.deepEqual(both.ok ? null : [both.status, both.error],
    [409, "Those cards aren't in Desk Gavin any more: CD-6104-40 (now in its bag), CD-6104-41 (now in HUMIDOR 01)."]);
  assert.equal(mock.store.table("card_moves").length - moves0, 1, "nothing more written");
  assert.equal(emails, sent0, "no email");
  const unknown = await svc.moves.releaseCards(admin, { cardIds: [C(41)], fromCode: "LOC-NOPE-01", by: "gavin" });
  assert.deepEqual(unknown.ok ? null : [unknown.status, unknown.error], [404, "No slot or place has the code LOC-NOPE-01."]);

  // From where it really is: taken out; without fromCode (the Desk page, the scan landing) a card is done wherever it is
  const out41 = await svc.moves.releaseCards(admin, { cardIds: [C(41)], fromCode: "LOC-HUMIDOR-01", by: "gavin" });
  assert.ok(out41.ok && out41.results[0].ok, out41.ok ? out41.results[0].message : out41.error);
  await tick();
  const onDesk = await svc.moves.assignCards(admin, { locationCode: "LOC-DESK-GAVIN", cardIds: [C(41)], by: "gavin" });
  assert.ok(onDesk.ok, onDesk.ok ? "" : onDesk.error);
  await tick();
  const fromHumidor = await svc.moves.markCardsDone(admin, { cardIds: [C(41)], fromCode: "LOC-HUMIDOR-01", by: "gavin" });
  assert.deepEqual(fromHumidor.ok ? null : fromHumidor.error, "CD-6104-41 isn't in HUMIDOR 01 any more (now on Desk Gavin).");
  const anywhere = await svc.moves.markCardsDone(admin, { cardIds: [C(41)], by: "gavin" });
  assert.ok(anywhere.ok && anywhere.results[0].ok, anywhere.ok ? anywhere.results[0].message : anywhere.error);
  assert.deepEqual([dbCard(41).completed, dbCard(41).location_id], [true, null]);
});

test("server: a desk with a limit set in Places that is full answers 409 overCapacity (the page's 'Add anyway?', no force); force adds it", async () => {
  await order4();
  const desk = loc("LOC-DESK-GAVIN")!;
  const limit = await svc.locations.updateLocation(admin, { id: desk.id as string, capacity: 1 });
  assert.ok(limit.ok, limit.ok ? "" : limit.error);
  try {
    const first = await svc.moves.assignCards(admin, { locationCode: "LOC-DESK-GAVIN", cardIds: [C(42)], by: "gavin" });
    assert.ok(first.ok, first.ok ? "" : first.error);
    const into = await svc.moves.assignCards(admin, { locationCode: "LOC-HUMIDOR-02", cardIds: [C(43)], by: "gavin" });
    assert.ok(into.ok, into.ok ? "" : into.error);
    await tick();
    const full = await svc.moves.moveSlot(admin, { fromCode: "LOC-HUMIDOR-02", toCode: "LOC-DESK-GAVIN", cardIds: [C(43)], by: "gavin" });
    assert.ok(!full.ok && full.status === 409 && full.conflict, "409 with the conflict");
    if (full.ok || !full.conflict) return;
    assert.equal(addAnywayText("Desk Gavin", full.conflict), "Desk Gavin already holds Charizard 42. Add anyway?");
    assert.equal(inItNowText(full.conflict), "In it now: CD-6104-42 · holds 1 card");
    assert.equal(dbCard(43).location_id, loc("LOC-HUMIDOR-02")!.id, "not moved");
    const anyway = await svc.moves.moveSlot(admin, { fromCode: "LOC-HUMIDOR-02", toCode: "LOC-DESK-GAVIN", cardIds: [C(43)], force: true, by: "gavin" });
    assert.ok(anyway.ok, anyway.ok ? "" : anyway.error);
    assert.equal(dbCard(43).location_id, desk.id);
  } finally {
    await svc.locations.updateLocation(admin, { id: desk.id as string, capacity: null });
  }
});

test("live: a holder filled between the two scans (one card per holder: 409 HolderFull): '… already has CD-… · name' / '… didn't move.', no Add anyway, nothing written, no email", async () => {
  await order4();
  // CD-6104-44 and -45 are still in their bag: the bag's list, tap -44
  let s = await scanLive(startFlow(), "CD-6104-G", T0);
  assert.equal(s.screen.kind, "list");
  s = pickCard(s, s.screen.kind === "list" ? s.screen.list.cards.find((c) => c.id === C(44))! : card(0));
  assert.equal(pickedCard(s)?.id, C(44));
  s = await scanLive(s, "LOC-HUMIDOR-01", T0 + 1_000);
  assert.equal(s.pending?.to.code, "LOC-HUMIDOR-01");
  // Another phone puts CD-6104-45 in HUMIDOR 01 meanwhile
  const other = await svc.moves.assignCards(admin, { locationCode: "LOC-HUMIDOR-01", cardIds: [C(45)], by: "gavin" });
  assert.ok(other.ok, other.ok ? "" : other.error);
  await tick();
  const moves0 = mock.store.table("card_moves").length;
  const sent0 = emails;
  // The page's save as sent (assign from its bag, fromBag) answers HolderFull, force or not
  const plan = planScan(s, "LOC-HUMIDOR-01", T0 + 2_000);
  assert.equal(plan.do, "save");
  const answer = await send(saveCall(plan.do === "save" ? plan.save : (null as never)));
  assert.ok(!answer.ok && answer.status === 409 && answer.full && !answer.conflict, `409 HolderFull (${JSON.stringify(answer).slice(0, 160)})`);
  s = await scanLive(s, "LOC-HUMIDOR-01", T0 + 2_000);
  assert.deepEqual([s.message?.tone, s.message?.title, s.message?.sub, s.message?.retry ?? null],
    ["warn", "HUMIDOR 01 already has CD-6104-45 · Charizard 45", "CD-6104-44 didn't move.", null]);
  assert.equal(pickedCard(s)?.id, C(44), "still picked");
  assert.equal(s.pending, null);
  assert.deepEqual([dbCard(44).location_id, dbCard(45).location_id], [null, loc("LOC-HUMIDOR-01")!.id]);
  assert.equal(mock.store.table("card_moves").length - moves0, 0, "nothing written");
  assert.equal(emails, sent0, "no email");
});

test("live: every card of a bag wherever it is (owner, Nov 28 2026): the Humidity Press card with no spot into an empty humidity press; the holder's card Done; the bag's card to Humidor; a Card ID with its bag", async () => {
  const order5 = "00000000-0000-4000-8000-00000ac00005";
  const bag5 = "00000000-0000-4000-8000-00000ac0b005";
  const base = mock.store.table("orders").find((o) => o.id === ORDER)!;
  mock.store.table("orders").push({ ...base, id: order5, order_number: "CD-6105", customer_name: "Ana Ortiz", customer_email: "ana@example.com",
    status: "in_progress", payment_status: "paid", customer_notes: null, internal_notes: null });
  mock.store.table("tier_bags").push({ ...mock.store.table("tier_bags").find((b) => b.id === BAG)!, id: bag5, order_id: order5, bag_code: "CD-6105-G", location_id: null, completed_at: null });
  for (const n of [1, 2, 3, 4]) mock.store.table("cards").push(row(50 + n, { order_id: order5, bag_id: bag5, card_code: `CD-6105-0${n}`, card_seq: n }));
  // -01 tapped at Humidity Press on the website, never put in a spot (the stage event the order page's buttons write)
  mock.store.table("order_events").push({
    id: "00000000-0000-4000-8000-00000ac0e051", order_id: order5, event_type: "stage_update", description: `Stage: Humidity Press [card:${C(51)}]`,
    metadata: { card_id: C(51), stage: "Humidity Press", round: 1, by: "gavin", bulk: false }, is_customer_visible: true, created_at: "2026-11-24T10:00:00+00:00",
  });
  const presses = await svc.locations.createSlots(admin, { station: "humidity-press", count: 2, by: "gavin" });
  assert.ok(presses.ok, presses.ok ? "" : presses.error);
  // -02 in HUMIDITY PRESS 02; -03 in its bag; -04 done
  const into = await svc.moves.assignCards(admin, { locationCode: "LOC-HUMIDITY-PRESS-02", cardIds: [C(52)], by: "gavin" });
  assert.ok(into.ok, into.ok ? "" : into.error);
  const finished = await svc.moves.markCardsDone(admin, { cardIds: [C(54)], by: "gavin" });
  assert.ok(finished.ok, finished.ok ? "" : finished.error);
  await tick();

  // The bag: all four, each with where it is and its step
  let s = await scanLive(startFlow(), "CD-6105-G", T0);
  assert.equal(s.screen.kind, "list", "three to work on: tap one");
  const list = s.screen.kind === "list" ? s.screen.list : null;
  assert.deepEqual(list?.cards.map((c) => [c.code, placeLine(c), rowStepLine(c)]), [
    ["CD-6105-01", "No spot yet", "Step: Humidity Press"],
    ["CD-6105-02", "In HUMIDITY PRESS 02", "Step: Humidity Press"],
    ["CD-6105-03", "In the bag", "Step: Not started"],
    ["CD-6105-04", "Done, back in the bag", null],
  ]);
  assert.deepEqual([list?.total, list?.done], [4, 1]);
  // The order: the same cards under its one bag
  const o = await scanLive(startFlow(), "CD-6105", T0);
  assert.deepEqual(o.screen.kind === "list" && o.screen.list.groups?.map((g) => [g.title, g.cards.length]), [["Gold bag CD-6105-G", 4]]);

  // Tap -01 (Humidity Press, no spot): its hint, then an empty humidity press twice
  s = pickCard(s, list!.cards[0]);
  assert.deepEqual(moveHints(pickedCard(s)!)[0], "Move to a HUMIDITY PRESS spot (its step): scan an empty one twice.");
  s = await scanLive(s, "LOC-HUMIDITY-PRESS-01", T0 + 1_000);
  assert.equal(s.pending?.to.code, "LOC-HUMIDITY-PRESS-01");
  const moves0 = mock.store.table("card_moves").length;
  const steps0 = mock.store.table("order_events").filter((e) => e.order_id === order5 && e.event_type === "stage_update").length;
  const sent0 = emails;
  s = await scanLive(s, "LOC-HUMIDITY-PRESS-01", T0 + 2_000);
  assert.deepEqual([s.message?.title, s.message?.sub], ["CD-6105-01 is in HUMIDITY PRESS 01 now", "Step: Humidity Press."]);
  assert.equal(dbCard(51).location_id, loc("LOC-HUMIDITY-PRESS-01")!.id);
  const row51 = mock.store.table("card_moves").slice(moves0).filter((m) => m.card_id === C(51));
  assert.deepEqual(row51.map((m) => [m.action, m.from_location_id ?? null, m.stage_before, m.stage_after]), [["assign", null, "Humidity Press", "Humidity Press"]]);
  assert.equal(mock.store.table("order_events").filter((e) => e.order_id === order5 && e.event_type === "stage_update").length, steps0, "the same step: no new step event");
  assert.equal(emails, sent0, "no email");
  await tick();

  // The bag again, tap -02 (in HUMIDITY PRESS 02): Done (asks first; the tap), out of the holder, back in its bag
  s = await scanLive(startFlow(), "CD-6105-G", T0 + 3_000);
  s = pickCard(s, s.screen.kind === "list" ? s.screen.list.cards.find((c) => c.id === C(52))! : card(0));
  assert.equal(pickedCard(s)?.location?.code, "LOC-HUMIDITY-PRESS-02");
  const t = tapSave(s, "done", false);
  assert.ok(t.ok);
  assert.deepEqual(t.ok && saveCall(t.save), { route: "done", body: { cardIds: [C(52)], fromCode: "LOC-HUMIDITY-PRESS-02" } });
  s = afterSave(startSave(s, t.ok ? t.save : (null as never)), outcomeOfResult(await send(saveCall(t.ok ? t.save : (null as never)))), T0 + 4_000).state;
  assert.match(s.message?.title ?? "", /^Done\. Put it back in ORTIZ's bag/);
  assert.deepEqual([dbCard(52).completed, dbCard(52).location_id], [true, null]);
  await tick();

  // Tap -03 (in its bag): Change step -> Humidor (the stages route): at Humidor, still in its bag, still picked
  s = await scanLive(startFlow(), "CD-6105-G", T0 + 5_000);
  const again = s.screen.kind === "list" ? s.screen.list : null;
  assert.deepEqual(again?.cards.map((c) => placeLine(c)), ["In HUMIDITY PRESS 01", "Done, back in the bag", "In the bag", "Done, back in the bag"]);
  s = pickCard(s, again!.cards[2]);
  const step = tapStep(s, "Humidor", false);
  assert.ok(step.ok);
  if (!step.ok) return;
  assert.deepEqual(saveCall(step.save), { route: "stages", body: { orderId: order5, cardIds: [C(53)], toStage: "Humidor", fromStages: { [C(53)]: null } } });
  const sent1 = emails;
  s = afterSave(startSave(s, step.save), await sendStages(saveCall(step.save)), T0 + 6_000).state;
  assert.deepEqual([s.message?.tone, s.message?.title, s.message?.sub], ["ok", "CD-6105-03 is at Humidor now", "The customer got an email about the new step."]);
  assert.deepEqual([pickedCard(s)?.id, pickedCard(s)?.stageLabel, pickedCard(s)?.location], [C(53), "Humidor", null], "still picked, at Humidor, still in its bag");
  assert.equal(dbCard(53).location_id, null);
  const ev = mock.store.table("order_events").filter((e) => e.order_id === order5 && e.event_type === "stage_update" && (e.metadata as Row).card_id === C(53));
  assert.deepEqual(ev.map((e) => (e.metadata as Row).stage), ["Humidor"]);
  assert.equal(emails - sent1, 1, "one step email (a new step for the customer)");
  // The same step again on another screen meanwhile: left alone, said
  const stale = afterSave(startSave(s, { kind: "step", card: { ...pickedCard(s)!, stage: null, stageLabel: "Not started" }, target: "Clamp Work" }),
    await sendStages({ route: "stages", body: { orderId: order5, cardIds: [C(53)], toStage: "Clamp Work", fromStages: { [C(53)]: null } } }), T0).state;
  assert.equal(stale.message?.tone, "warn");
  assert.match(stale.message?.title ?? "", /changed on another screen/);
  await tick();

  // A typed Card ID: the card, picked, its bag's 4 cards behind "See all 4 cards"
  s = await scanLive(startFlow(), "CD-6105-03", T0 + 7_000);
  assert.equal(pickedCard(s)?.id, C(53));
  assert.equal(pickedCard(s)?.stageLabel, "Humidor");
  assert.ok(s.screen.kind === "card" && s.screen.direct);
  const from = s.screen.kind === "card" ? s.screen.from : null;
  assert.equal(from && seeAllLabel("bag", from.title, from.cards.length), "See all 4 cards in bag CD-6105-G");
  assert.equal(backToList(s).screen.kind, "list");
});

test("CRACKED AND WAITING TO BE WORKED ON scans like a desk: never full, a picked card waits to go in (owner, Nov 30 2026)", () => {
  assert.equal(spotRole(place("LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "CRACKED AND WAITING TO BE WORKED ON", "other")), "desk");
  assert.equal(spotRole(place("LOC-BENCH-2", "BENCH 2", "other")), "holder");
});

test("BOOK DRYING scans like a desk: a picked card waits to go in (owner, Nov 30 2026)", () => {
  assert.equal(spotRole(place("LOC-BOOK-DRYING", "BOOK DRYING", "other")), "desk");
});

test("SLAB CRACK 01 scans like a desk: a picked card waits to go in, however many are there (owner, Dec 1 2026)", () => {
  assert.equal(spotRole(place("LOC-SLAB-CRACK-01", "SLAB CRACK 01", "station", "Ready for Slab Crack")), "desk");
  assert.equal(spotRole(place("LOC-CLAMP-07", "CLAMP 07", "station")), "holder");
});

// ─── The CRACKED AND WAITING pile (owner, Dec 6 2026) ────────────────────

test("Cracked & waiting: the picked card's button saves like scanning the pile twice; the hints point at it", () => {
  const PILE = place("LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "CRACKED AND WAITING TO BE WORKED ON", "other");
  const SLAB1 = place("LOC-SLAB-CRACK-01", "SLAB CRACK 01", "station", "Ready for Slab Crack");
  // In its bag: into the pile from the bag (assign); out in a slot: moved from there
  const inBag = pickCard(startFlow(), card(1, atStep("Ready for Slab Crack")));
  const t = tapSave(inBag, "cracked", false);
  assert.ok(t.ok);
  if (!t.ok) return;
  assert.deepEqual(saveCall(t.save), { route: "assign", body: { locationCode: "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", cardIds: [card(1).id], fromBag: true } });
  const inSlab = pickCard(startFlow(), card(1, at(SLAB1, atStep("Ready for Slab Crack"))));
  const t2 = tapSave(inSlab, "cracked", false);
  assert.ok(t2.ok && saveCall(t2.save).route === "move");
  assert.equal(tapSave(inSlab, "cracked", true).ok, false, "busy: refused");
  // Already in the pile: no button, and a tap does nothing
  const inPile = pickCard(startFlow(), card(1, at(PILE, atStep("Cracked and Waiting"))));
  assert.equal(tapSave(inPile, "cracked", false).ok, false);
  // The hints: slab crack's next step is the pile; the pile's is a HUMIDOR spot
  assert.equal(moveHints(card(1, at(SLAB1, atStep("Ready for Slab Crack"))))[0],
    "Move to CRACKED AND WAITING TO BE WORKED ON (next step): tap Cracked & waiting below. It comes out of SLAB CRACK 01.");
  assert.equal(moveHints(card(1, atStep("Cracked and Waiting")))[0], "Move to CRACKED AND WAITING TO BE WORKED ON (its step): tap Cracked & waiting below.");
  assert.equal(moveHints(card(1, at(PILE, atStep("Cracked and Waiting"))))[0],
    "Move to a HUMIDOR spot (next step): scan an empty one twice. It comes out of CRACKED AND WAITING TO BE WORKED ON.");
});
