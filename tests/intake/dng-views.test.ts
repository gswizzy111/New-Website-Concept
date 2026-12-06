/**
 * DO NOT WORK / DNG cards, as people LOOK at them (owner, Nov 29 2026: "for
 * those I want a way to track them in our system and keep it organized while
 * also letting the restorer know they arent being worked on"). The view
 * helpers of the Scan page, the desk, the scan landing (/admin/receiving/open)
 * and the customer's order pages: every one says DO NOT WORK (the customer:
 * "Not being worked on") and offers no step, no Done and no holder. The rules
 * themselves (no step, no Done, the routes' 409) are lib/intake's, tested in
 * its own files; the browser side is tests/intake/e2e/dng-views.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CUSTOMER_DNG_PILL, DNG_LABEL, DNG_NOTE, DNG_NO_STEP_TEXT, dngPlaceText } from "@/lib/intake/no-work";
import { cardDoneCount } from "@/lib/card-refund-badge";
import {
  DNG_IN_BAG_HINT, DNG_PILL, DNG_STEP_TEXT, DNG_TEXT, REFUNDED_IN_BAG_HINT, TAKE_OUT_HINT, dngCount, dngRefusal, listCountText, moveHints, placeLine, rowStepLine,
} from "@/components/intake/scan/flow-text";
import { bagCardList, canMove, cardActions, panelOf, startFlow, tapStep, toDo, type FlowState } from "@/components/intake/scan/scan-flow";
import { deskPanelCard } from "@/app/admin/receiving/desk/_lib/view";
import {
  bagSteps, canFinish, canMove as openCanMove, cardState, countWithDng, moveAllState, refundedButOut, stateText, whereText, type OpenCard,
} from "@/app/admin/receiving/open/[code]/_lib/view";
import { customerCardPill, customerCardQuiet } from "@/components/account/card-status";
import type { DeskCard } from "@/lib/intake/tracking/desk";
import type { LocationRef, TrackCardSummary } from "@/lib/intake/tracking/types";

const place = (code: string, name: string, kind: LocationRef["kind"] = "station", stage: string | null = null): LocationRef =>
  ({ id: `id-${code}`, code, name, kind, station: kind === "station" ? code.split("-")[1].toLowerCase() : null, serial: null, stage });
const CLAMP7 = place("LOC-CLAMP-07", "CLAMP 07", "station", "Clamp Work");
const DESK = place("LOC-DESK", "DESK", "other");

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
/** A DO NOT WORK / DNG card as the tracking summaries give it (tier 'dng', stageLabel "DO NOT WORK", at no step). */
const dngCard = (n: number, over: Partial<TrackCardSummary> = {}) =>
  card(n, { tier: "dng", tierName: "DO NOT WORK / DNG", bagCode: "CD-2549-X", stageLabel: DNG_LABEL, dng: true, ...over });

const picked = (c: TrackCardSummary): FlowState => ({ ...startFlow(), screen: { kind: "card", card: c, from: null } });

test("the wording comes from lib/intake/no-work.ts", () => {
  assert.equal(DNG_TEXT, DNG_NOTE);
  assert.equal(DNG_PILL, "DO NOT WORK");
  assert.equal(DNG_STEP_TEXT, DNG_NO_STEP_TEXT);
  assert.equal(dngRefusal(dngCard(3)), dngPlaceText("CD-2549-03"));
  assert.equal(dngRefusal(dngCard(3)), "CD-2549-03 is DO NOT WORK / DNG: it isn't worked on, so it stays in its bag and goes back to the customer as is.");
});

test("Scan page: a DNG card offers no step, no Done and no spot; Take out only while it is out", () => {
  const inBag = dngCard(3);
  const out = dngCard(4, { location: CLAMP7, locatedAt: "2026-11-24T15:00:00Z" });
  assert.equal(canMove(inBag), false);
  assert.equal(toDo(inBag), false);
  assert.deepEqual(cardActions(inBag), { done: false, takeout: false, step: false, cracked: false });
  assert.deepEqual(cardActions(out), { done: false, takeout: true, step: false, cracked: false });
  // A card worked on is as before
  assert.deepEqual(cardActions(card(1)), { done: true, takeout: false, step: true, cracked: true });

  // Its step: none, in the server's own words
  assert.deepEqual(tapStep(picked(inBag), "Humidor", false), { ok: false, text: DNG_NO_STEP_TEXT });
  // Picked: the DO NOT WORK note under "Picked: CD-2549-03"
  const panel = panelOf(picked(inBag));
  assert.equal(panel.kind, "picked");
  assert.equal(panel.kind === "picked" && panel.sub, DNG_NOTE);
});

test("Scan page: a DNG card's rows and hints say DO NOT WORK", () => {
  assert.equal(placeLine(dngCard(3)), "DO NOT WORK");
  assert.equal(placeLine(dngCard(3, { location: CLAMP7 })), "DO NOT WORK · still in CLAMP 07");
  assert.equal(placeLine(dngCard(3, { location: DESK })), "DO NOT WORK · still on DESK");
  assert.equal(rowStepLine(dngCard(3)), null);
  assert.deepEqual(moveHints(dngCard(3)), [DNG_IN_BAG_HINT]);
  assert.deepEqual(moveHints(dngCard(3, { location: CLAMP7 })), [TAKE_OUT_HINT]);
  // Refunded wins over DNG (a refunded card says Refunded)
  assert.equal(placeLine(dngCard(3, { refunded: true })), "Refunded");
  assert.deepEqual(moveHints(dngCard(3, { refunded: true })), [REFUNDED_IN_BAG_HINT]);
});

test("Scan page: a bag's or order's count leaves DNG cards out and names them apart", () => {
  const cards = [card(1, { done: true }), card(2), dngCard(3)];
  const list = bagCardList("order", "CD-2549", "Maria Reyes", cards);
  assert.deepEqual([list.total, list.done], [2, 1]);
  assert.equal(dngCount(cards), 1);
  assert.equal(listCountText(list.done, list.total, dngCount(cards)), "1 of 2 done · 1 DO NOT WORK");
  assert.equal(listCountText(0, 2, 0), "2 cards");
  // A DO NOT WORK bag: only its DNG cards
  const xBag = [dngCard(3), dngCard(4)];
  const x = bagCardList("bag", "CD-2549-X", "Maria Reyes", xBag);
  assert.deepEqual([x.total, x.done], [0, 0]);
  assert.equal(listCountText(x.done, x.total, dngCount(xBag)), "2 DO NOT WORK");
  // A refunded DNG card is counted as refunded, not DNG
  assert.equal(dngCount([dngCard(3, { refunded: true })]), 0);
});

const deskCard = (over: Partial<DeskCard> = {}): DeskCard => ({
  ...card(5),
  variation: null, declaredValueCents: null, notes: null, knownDefects: null, customerNotes: null,
  receivingPhotos: [], customerPhotos: [], catalogImageUrl: null, orderUrl: "/admin/orders/order-1", arrival: null,
  ...over,
});

test("the desk: a DNG card's panel says DO NOT WORK, at no step, never overdue", () => {
  const p = deskPanelCard(deskCard({ ...dngCard(5), dueDate: "2020-01-02", round: 2, location: DESK }));
  assert.equal(p.dng, true);
  assert.equal(p.refunded, false);
  assert.deepEqual(p.step, { label: "DO NOT WORK", round: null, done: false });
  assert.equal(p.due?.overdue, false);
  // A card worked on is as before
  const w = deskPanelCard(deskCard({ stage: "Humidor", stageLabel: "Humidor", dueDate: "2020-01-02" }));
  assert.deepEqual([w.dng, w.step.label, w.due?.overdue], [false, "Humidor", true]);
  // Refunded wins
  const r = deskPanelCard(deskCard({ ...dngCard(5), refunded: true, stageLabel: "Refunded" }));
  assert.deepEqual([r.dng, r.refunded, r.step.label], [false, true, "Refunded"]);
});

test("the scan landing: a DNG card is greyed DO NOT WORK, can't move or be marked done, and is counted apart", () => {
  assert.equal(cardState({ refunded: false, dng: true, done: false, received: true }), "dng");
  assert.equal(cardState({ refunded: true, dng: true, done: false, received: true }), "refunded");
  assert.equal(cardState({ refunded: false, done: false, received: true }), "ready");
  assert.equal(stateText("dng"), "DO NOT WORK");

  const open = (id: string, state: OpenCard["state"], location: LocationRef | null, bagId = "b1") => ({ id, state, location, bagId }) as OpenCard;
  assert.equal(whereText(open("x", "dng", null), null), "DO NOT WORK");
  assert.equal(whereText(open("x", "dng", CLAMP7), null), "DO NOT WORK · in CLAMP 07");
  assert.equal(refundedButOut(open("x", "dng", CLAMP7)), true);
  assert.equal(openCanMove(open("x", "dng", null), "desk-1"), false);
  assert.equal(canFinish(open("x", "dng", null)), false);
  assert.deepEqual(moveAllState([open("x", "dng", null), open("y", "dng", null)], "desk-1"), { kind: "nothing", text: "Every card is DO NOT WORK: not worked on." });

  assert.equal(countWithDng(1, 2, 1), "1 of 2 done · 1 DO NOT WORK");
  assert.equal(countWithDng(0, 0, 2), "2 DO NOT WORK");
  assert.equal(countWithDng(0, 3, 0), "3 cards");

  // A bag whose cards worked on are done and back finishes once its DNG card is back in it too
  const bags = [{ id: "b1", code: "CD-2549-G", location: null, shipment: null }];
  assert.equal(bagSteps(bags, [open("a", "done", null), open("x", "dng", CLAMP7)]).length, 0);
  assert.equal(bagSteps(bags, [open("a", "done", null), open("x", "dng", null)]).length, 1);
  // A DO NOT WORK bag alone never gets "Bag finished" here (its cards aren't worked on)
  assert.equal(bagSteps([{ id: "bx", code: "CD-2549-X", location: null, shipment: null }], [open("x", "dng", null, "bx")]).length, 0);
});

test("the customer: a DNG card says Not being worked on, never a price or the tier name", () => {
  const pill = customerCardPill({ status: "in_progress", tier: "dng", refunded_cents: 0 });
  assert.deepEqual(pill, { label: CUSTOMER_DNG_PILL, tone: "dng" });
  assert.equal(pill?.label, "Not being worked on");
  assert.ok(!/\$|DNG|DO NOT WORK/.test(pill?.label ?? ""));
  assert.equal(customerCardQuiet({ status: "in_progress", tier: "dng" }), true);
  // Refunded in full wins; a DNG card with part of its price back still says it isn't worked on
  assert.deepEqual(customerCardPill({ status: "refunded", tier: "dng", refunded_cents: 5000 }), { label: "Refunded", tone: "refunded" });
  assert.deepEqual(customerCardPill({ status: "in_progress", tier: "dng", refunded_cents: 2500 }), { label: CUSTOMER_DNG_PILL, tone: "dng" });
  // Others as before
  assert.deepEqual(customerCardPill({ status: "in_progress", tier: "premium", refunded_cents: 2500 }), { label: "Partly refunded $25.00", tone: "partial" });
  assert.equal(customerCardPill({ status: "in_progress", tier: "premium", refunded_cents: 0 }), null);
  assert.equal(customerCardQuiet({ status: "in_progress", tier: "premium" }), false);
});

test("the order page's done pill counts DNG apart", () => {
  const cards = [
    { completed: true, status: "in_progress", tier: "premium" },
    { completed: true, status: "in_progress", tier: "premium" },
    { completed: true, status: "in_progress", tier: "regular" },
    { completed: false, status: "in_progress", tier: "dng" },
  ];
  const c = cardDoneCount(cards);
  assert.equal(c.text, "3/3 done · 1 DNG");
  assert.equal(c.allDone, true);
  assert.equal(cardDoneCount([...cards, { completed: false, status: "refunded", tier: "premium" }]).text, "3/3 done · 1 refunded · 1 DNG");
  assert.equal(cardDoneCount([{ completed: false, status: "in_progress", tier: "dng" }]).text, "Every card DNG");
});
