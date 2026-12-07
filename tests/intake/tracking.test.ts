/**
 * Slot tracking without a database (lib/intake/tracking): place codes, slot
 * and shelf names, the planner's rules (steps in any order, the email rule, done, take out,
 * idempotency, refused cards), capacity, ship-check statuses and the photos the
 * Scan page shows under each card.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { codeKind, codeTargetPath, normalizeCode, qrUrl, scanPathForLocation } from "@/lib/intake/codes";
import { overCapacity, planCards, type PlanCard, type PlanLocation } from "@/lib/intake/tracking/move-plan";
import {
  compareLocations, hasRoom, locationCodeCandidates, locationSlug, moveStageLabel, shelfSlotCode, shelfSlotName, shelfSlotSort,
} from "@/lib/intake/tracking/places";
import { STATION_TYPES, capacityText, slotCode, slotName, stationType } from "@/lib/intake/tracking/stations";
import { MAX_CARD_PHOTOS, cardPhotos, cardSummary, shipCheckStatus, type TrackCardRow } from "@/lib/intake/tracking/summaries";
import { STAGES } from "@/lib/restoration-stages";

const CLAMP: PlanLocation = { id: "loc-clamp-07", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", stage: "Clamp Work" };
const HEAT: PlanLocation = { id: "loc-heat-03", code: "LOC-HEAT-PRESS-03", name: "HEAT PRESS 03", kind: "station", stage: "Heat Press" };
const DONE: PlanLocation = { id: "loc-done", code: "LOC-DONE", name: "Done", kind: "done", stage: null };
const SHELF: PlanLocation = { id: "loc-shelf", code: "LOC-SHELF-20261207", name: "DUE MON DEC 7", kind: "shelf", stage: null };

const card = (id: string, over: Partial<PlanCard> = {}): PlanCard => ({
  id, code: `CD-2549-${id.slice(-2)}`, name: `Card ${id}`, orderId: "order-1", bagId: "bag-1", locationId: null,
  refunded: false, received: true, completed: false, current: null, round: 1, ...over,
});

test("place codes: LOC- codes are their own kind, checked before order/card shapes", () => {
  for (const c of ["LOC-CLAMP-07", "LOC-HEAT-PRESS-03", "LOC-SHELF-20261207", "LOC-DONE", "LOC-SHIP", "LOC-2026-12", "LOC-123"]) {
    assert.equal(codeKind(c), "location", c);
  }
  assert.equal(normalizeCode("https://thecarddoc1.com/q/loc-clamp-07"), "LOC-CLAMP-07");
  assert.equal(normalizeCode("HTTPS://THECARDDOC1.COM/Q/LOC-CLAMP-07\r\n"), "LOC-CLAMP-07");
  assert.equal(normalizeCode("loc clamp 07"), "LOC-CLAMP-07");
  assert.equal(codeKind("LOC-"), null);
  assert.equal(codeKind(normalizeCode("LOC--CLAMP")), null);
  assert.equal(codeKind(`LOC-${"A".repeat(37)}`), null, "over 40 characters");
  // Unchanged kinds
  assert.equal(codeKind("CD-2549"), "order");
  assert.equal(codeKind("CD-2549-03"), "card");
  assert.equal(codeKind("CD-2549-P"), "bag");
  assert.equal(codeKind("JOHN-SMITH"), null);
});

test("a place QR opens the Scan page at that place", () => {
  assert.equal(scanPathForLocation("loc-clamp-07"), "/admin/scan?loc=LOC-CLAMP-07");
  assert.equal(codeTargetPath("location", "some-id", null, "LOC-CLAMP-07"), "/admin/scan?loc=LOC-CLAMP-07");
  const saved = process.env.NEXT_PUBLIC_APP_URL;
  try {
    delete process.env.NEXT_PUBLIC_APP_URL;
    assert.equal(qrUrl("loc-clamp-07"), "HTTPS://THECARDDOC1.COM/Q/LOC-CLAMP-07");
  } finally {
    if (saved !== undefined) process.env.NEXT_PUBLIC_APP_URL = saved;
  }
});

test("slots: one station type per step, codes LOC-CLAMP-07, names CLAMP 07", () => {
  // Every step has its slots but Cracked and Waiting, whose place is the CRACKED AND WAITING pile (owner, Dec 6 2026)
  assert.deepEqual(STATION_TYPES.map((t) => t.stage), STAGES.filter((s) => s !== "Cracked and Waiting"));
  assert.equal(stationType("drying")?.stage, "Book");
  assert.equal(slotCode("clamp", 7), "LOC-CLAMP-07");
  assert.equal(slotCode("heat-press", 3), "LOC-HEAT-PRESS-03");
  assert.equal(slotCode("clamp", 120), "LOC-CLAMP-120");
  assert.equal(slotName(stationType("clamp")!, 7), "CLAMP 07");
  assert.equal(slotName(stationType("book-weights")!, 12), "BOOK WEIGHTS 12");
  for (const t of STATION_TYPES) assert.equal(codeKind(slotCode(t.key, 9999)), "location", t.key);
  assert.throws(() => slotCode("clamp", 0));
  assert.throws(() => slotCode("Clamp", 1));
});

test("default capacity: every slot holds one card (owner, Nov 26 2026: one card per holder but the desk)", () => {
  assert.deepEqual(Object.fromEntries(STATION_TYPES.map((t) => [t.key, t.defaultCapacity])), {
    "slab-crack": 1, humidor: 1, "humidity-press": 1, drying: 1, "heat-press": 1, clamp: 1, "book-weights": 1, "final-dry": 1,
  });
  assert.deepEqual([capacityText(null), capacityText(undefined), capacityText(1), capacityText(8)], ["No limit", "No limit", "Holds 1 card", "Holds 8 cards"]);
  // A heat press takes one card now, like a clamp
  assert.equal(overCapacity(stationType("heat-press")!.defaultCapacity, [], ["a", "b"]), true);
  assert.equal(hasRoom(stationType("heat-press")!.defaultCapacity, 1), false);
  assert.equal(overCapacity(stationType("clamp")!.defaultCapacity, ["a"], ["b"]), true);
});

test("desks: \"Desk\" and \"Desk <name>\" get LOC-DESK and LOC-DESK-<NAME>, never a reserved slot code", () => {
  assert.equal(locationCodeCandidates("Desk")[0], "LOC-DESK");
  assert.equal(locationCodeCandidates("Desk Gavin")[0], "LOC-DESK-GAVIN");
  assert.equal(locationCodeCandidates("DESK GAVIN")[0], "LOC-DESK-GAVIN");
  assert.equal(locationCodeCandidates("Desk Gavin's")[0], "LOC-DESK-GAVIN-S");
  assert.equal(locationCodeCandidates("Desk 2")[0], "LOC-DESK-2");
  // A second "Desk" is LOC-DESK-2: still a desk (LOC-DESK-...)
  assert.equal(locationCodeCandidates("Desk")[1], "LOC-DESK-2");
  for (const code of ["LOC-DESK", "LOC-DESK-GAVIN"]) assert.equal(codeKind(code), "location", code);
});

test("a desk is an 'other' place: only the place changes, never the step", () => {
  const DESK: PlanLocation = { id: "loc-desk", code: "LOC-DESK", name: "Desk", kind: "other", stage: null };
  const plan = planCards({
    action: "move", target: DESK, cardIds: ["c01", "c02"],
    cards: [card("c01", { current: "Heat Press", locationId: "loc-heat-03" }), card("c02", { current: "Heat Press", locationId: "loc-heat-03" })],
  });
  assert.deepEqual(plan.moves.map((m) => [m.fromLocationId, m.toLocationId, m.stageEvent, m.stageBefore, m.stageAfter]), [
    ["loc-heat-03", "loc-desk", null, "Heat Press", "Heat Press"],
    ["loc-heat-03", "loc-desk", null, "Heat Press", "Heat Press"],
  ]);
  assert.equal(plan.results[0].message, "In Desk.");
});

test("shelf slots: code, name and sort from the due date", () => {
  assert.equal(shelfSlotCode("2026-12-07"), "LOC-SHELF-20261207");
  assert.equal(shelfSlotName("2026-12-07"), "DUE MON DEC 7");
  assert.equal(shelfSlotName("2027-01-01"), "DUE FRI JAN 1");
  assert.equal(shelfSlotSort("2026-12-07"), 20261207);
  assert.throws(() => shelfSlotCode("2026-02-30"));
});

test("other places: codes from the name, within 40 characters, -2.. when taken", () => {
  assert.equal(locationSlug("Back table #2"), "BACK-TABLE-2");
  assert.equal(locationSlug("Café shelf"), "CAFE-SHELF");
  assert.equal(locationSlug("!!!"), "PLACE");
  const c = locationCodeCandidates("A very long name for a place that goes on and on");
  assert.ok(c.every((x) => x.length <= 40 && codeKind(x) === "location"));
  assert.equal(c[1].endsWith("-2"), true);
});

test("places list order: slots by step then number, shelves by date, Done, Shipping, others", () => {
  const rows = [
    { kind: "other" as const, stage: null, due_date: null, sort: 0, name: "Back table" },
    { kind: "shipping" as const, stage: null, due_date: null, sort: 1000, name: "Shipping" },
    { kind: "station" as const, station: "clamp", serial: 2, stage: "Clamp Work", due_date: null, sort: 2, name: "CLAMP 02" },
    { kind: "shelf" as const, stage: null, due_date: "2026-12-07", sort: 20261207, name: "DUE MON DEC 7" },
    { kind: "station" as const, station: "humidor", serial: 1, stage: "Humidor", due_date: null, sort: 1, name: "HUMIDOR 01" },
    { kind: "done" as const, stage: null, due_date: null, sort: 900, name: "Done" },
    { kind: "shelf" as const, stage: null, due_date: "2026-12-01", sort: 20261201, name: "DUE TUE DEC 1" },
    { kind: "station" as const, station: "clamp", serial: 1, stage: "Clamp Work", due_date: null, sort: 1, name: "CLAMP 01" },
  ];
  assert.deepEqual(rows.sort(compareLocations).map((r) => r.name), [
    "HUMIDOR 01", "CLAMP 01", "CLAMP 02", "DUE TUE DEC 1", "DUE MON DEC 7", "Done", "Shipping", "Back table",
  ]);
});

test("into a slot: the step jumps to the slot's step, the old slot frees up; a new step emails", () => {
  const plan = planCards({
    action: "assign", target: CLAMP, cardIds: ["c01", "c02"],
    cards: [card("c01", { current: "Humidor", locationId: "loc-humidor-1" }), card("c02")],
  });
  assert.equal(plan.moves.length, 2);
  assert.deepEqual(plan.moves.map((m) => [m.cardId, m.fromLocationId, m.toLocationId, m.stageBefore, m.stageAfter, m.stageEvent?.stage, m.action]), [
    ["c01", "loc-humidor-1", "loc-clamp-07", "Humidor", "Clamp Work", "Clamp Work", "assign"],
    ["c02", null, "loc-clamp-07", null, "Clamp Work", "Clamp Work", "assign"],
  ]);
  assert.deepEqual(plan.results.map((r) => [r.ok, r.changed, r.stage, r.message]), [
    [true, true, "Clamp Work", "In CLAMP 07. Step: Clamp Work."],
    [true, true, "Clamp Work", "In CLAMP 07. Step: Clamp Work."],
  ]);
  assert.equal(plan.message, "2 cards in CLAMP 07. Step: Clamp Work.");
  assert.deepEqual(plan.moves.map((m) => m.email), [true, true]);
});

test("backwards too: a card past the slot's step takes the slot's step, with no email; a done card goes in no holder", () => {
  const plan = planCards({
    action: "move", target: HEAT, cardIds: ["c01", "c02"],
    cards: [card("c01", { current: "Book with Weights", locationId: "loc-clamp-07" }), card("c02", { completed: true, locationId: "loc-clamp-07" })],
  });
  assert.deepEqual(plan.moves.map((m) => [m.stageEvent, m.stageBefore, m.stageAfter, m.locationChanges, m.complete, m.email, m.action]), [
    [{ stage: "Heat Press", round: 1 }, "Book with Weights", "Heat Press", true, false, false, "move"],
  ]);
  assert.equal(plan.results[0].message, "In HEAT PRESS 03. Step: Heat Press.");
  assert.equal(plan.results[0].stage, "Heat Press");
  // Owner, Nov 28 2026: a done card is at no step and in no holder (it goes back in its bag)
  assert.deepEqual([plan.results[1].ok, plan.results[1].changed, plan.results[1].message], [
    false, false, "CD-2549-02 is done: it goes back in its bag, not in a holder or on a desk. To work on it again, un-mark Done on its order page or start the next round.",
  ]);
  assert.equal(plan.message, "1 card in HEAT PRESS 03. Step: Heat Press. Not moved: 1 done.");
});

test("the CRACKED AND WAITING pile is a step (owner, Dec 6 2026): a card put in it is at Cracked and Waiting, emailed only when it's news", () => {
  const PILE: PlanLocation = { id: "loc-cracked", code: "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", name: "CRACKED AND WAITING TO BE WORKED ON", kind: "other", stage: null };
  const plan = planCards({
    action: "assign", target: PILE, cardIds: ["c01", "c02", "c03", "c04"],
    cards: [
      card("c01", { current: "Ready for Slab Crack", furthest: 0, locationId: "loc-slab" }), // just cracked: news
      card("c02", { current: null, furthest: -1 }),                                          // not started: news
      card("c03", { current: "Clamp Work", furthest: 6 }),                                   // going back: staff only
      card("c04", { current: "Cracked and Waiting", furthest: 1, locationId: "loc-desk" }),   // at the step already: only the place changes
    ],
  });
  assert.deepEqual(plan.moves.map((m) => [m.cardId, m.stageEvent?.stage ?? null, m.email, m.stageAfter, m.toLocationId]), [
    ["c01", "Cracked and Waiting", true, "Cracked and Waiting", "loc-cracked"],
    ["c02", "Cracked and Waiting", true, "Cracked and Waiting", "loc-cracked"],
    ["c03", "Cracked and Waiting", false, "Cracked and Waiting", "loc-cracked"],
    ["c04", null, false, "Cracked and Waiting", "loc-cracked"],
  ]);
  assert.equal(plan.message, "4 cards in CRACKED AND WAITING TO BE WORKED ON. Step: Cracked and Waiting for 3 cards.");
  const one = planCards({ action: "assign", target: PILE, cardIds: ["c01"], cards: [card("c01", { current: "Ready for Slab Crack" })] });
  assert.equal(one.message, "In CRACKED AND WAITING TO BE WORKED ON. Step: Cracked and Waiting.");
  assert.deepEqual([one.results[0].stage, one.results[0].stageLabel], ["Cracked and Waiting", "Cracked and Waiting"]);
  // BOOK DRYING is the Drying step and BOOKS FOR HEAT PRESS the Heat Press step (owner, Dec 7 2026); a desk keeps the card's step
  const drying = planCards({ action: "assign", target: { ...PILE, id: "loc-drying", code: "LOC-BOOK-DRYING", name: "BOOK DRYING" }, cardIds: ["c01"], cards: [card("c01", { current: "Humidity Press", furthest: 3 })] });
  assert.deepEqual([drying.moves[0].stageEvent?.stage, drying.moves[0].email, drying.moves[0].stageAfter], ["Book", true, "Book"]);
  assert.equal(drying.message, "In BOOK DRYING. Step: Drying.");
  const back = planCards({ action: "move", target: { ...PILE, id: "loc-drying", code: "LOC-BOOK-DRYING", name: "BOOK DRYING" }, cardIds: ["c01"], cards: [card("c01", { current: "Humidity Press", furthest: 4 })] });
  assert.deepEqual([back.moves[0].stageEvent?.stage, back.moves[0].email], ["Book", false], "back to Drying: a step event, no email");
  const books = planCards({ action: "assign", target: { ...PILE, id: "loc-books", code: "LOC-BOOKS-FOR-HEAT-PRESS", name: "BOOKS FOR HEAT PRESS" }, cardIds: ["c01"], cards: [card("c01", { current: "Book", furthest: 4 })] });
  assert.deepEqual([books.moves[0].stageEvent?.stage, books.moves[0].email, books.moves[0].stageAfter], ["Heat Press", true, "Heat Press"]);
  const desk = planCards({ action: "assign", target: { ...PILE, id: "loc-desk", code: "LOC-DESK", name: "DESK" }, cardIds: ["c01"], cards: [card("c01", { current: "Humidor" })] });
  assert.deepEqual([desk.moves[0].stageEvent, desk.moves[0].stageAfter], [null, "Humidor"]);
});

test("email rule in a slot: past the furthest step this round emails; going back or coming back doesn't", () => {
  const plan = planCards({
    action: "assign", target: CLAMP, cardIds: ["c01", "c02", "c03", "c04"],
    cards: [
      card("c01", { current: "Humidor", furthest: 2 }),         // forward: news
      card("c02", { current: "Humidor", furthest: 6 }),         // was at Clamp Work, went back: coming back
      card("c03", { current: "Heat Press", furthest: 8 }),      // reached Final Dry: going back
      card("c04", { current: null, furthest: -1, round: 2 }),   // new round: news again
    ],
  });
  assert.deepEqual(plan.moves.map((m) => [m.cardId, m.stageEvent?.stage, m.email]), [
    ["c01", "Clamp Work", true], ["c02", "Clamp Work", false], ["c03", "Clamp Work", false], ["c04", "Clamp Work", true],
  ]);
  // Without furthest the current step stands in for it
  const legacy = planCards({ action: "assign", target: HEAT, cardIds: ["c01"], cards: [card("c01", { current: "Clamp Work" })] });
  assert.deepEqual([legacy.moves[0].stageEvent?.stage, legacy.moves[0].email], ["Heat Press", false]);
});

test("the same step in another slot: only the place changes, no event", () => {
  const plan = planCards({ action: "move", target: CLAMP, cardIds: ["c01"], cards: [card("c01", { current: "Clamp Work", locationId: "loc-clamp-03" })] });
  assert.equal(plan.moves.length, 1);
  assert.equal(plan.moves[0].stageEvent, null);
  assert.equal(plan.moves[0].email, false);
  assert.equal(plan.results[0].stage, "Clamp Work");
  assert.equal(plan.results[0].message, "In CLAMP 07.");
});

test("idempotent: a card already in the slot at that step is left alone; repeats count once", () => {
  const plan = planCards({
    action: "assign", target: CLAMP, cardIds: ["c01", "c01"],
    cards: [card("c01", { current: "Clamp Work", locationId: "loc-clamp-07" })],
  });
  assert.equal(plan.moves.length, 0);
  assert.deepEqual(plan.results.map((r) => [r.ok, r.changed, r.message]), [[true, false, "Already in CLAMP 07."]]);
  assert.equal(plan.message, "Already in CLAMP 07.");
});

test("refunded and not-received cards are refused, the others still go in", () => {
  const plan = planCards({
    action: "assign", target: CLAMP, cardIds: ["c01", "c02", "c03", "nope"],
    cards: [card("c01"), card("c02", { refunded: true }), card("c03", { received: false })],
  });
  assert.deepEqual(plan.moves.map((m) => m.cardId), ["c01"]);
  assert.deepEqual(plan.results.map((r) => [r.cardId, r.ok, r.message]), [
    ["c01", true, "In CLAMP 07. Step: Clamp Work."],
    ["c02", false, "CD-2549-02 was refunded. Not moved."],
    ["c03", false, "CD-2549-03 hasn't been received yet. Receive it first."],
    ["nope", false, "Card not found."],
  ]);
  assert.equal(plan.message, "1 card in CLAMP 07. Step: Clamp Work. Not moved: 1 refunded, 1 not received yet, 1 not found.");
});

test("done (or into the Done place): marked done and back in its bag, no place; already done and in its bag = nothing", () => {
  const plan = planCards({
    action: "done", target: DONE, cardIds: ["c01", "c02"],
    cards: [card("c01", { current: "Final Dry", locationId: "loc-final-1" }), card("c02", { completed: true })],
  });
  assert.deepEqual(plan.moves.map((m) => [m.cardId, m.complete, m.stageBefore, m.stageAfter, m.toLocationId, m.action]), [
    ["c01", true, "Final Dry", "done", null, "done"],
  ]);
  assert.deepEqual(plan.results.map((r) => r.message), ["Done.", "Already done."]);
  // Assign / move to the Done place is that same Done: the place never keeps a card (a card left there
  // from before goes back in its bag)
  for (const action of ["assign", "move"] as const) {
    const into = planCards({
      action, target: DONE, cardIds: ["c01", "c02"],
      cards: [card("c01", { current: "Clamp Work", locationId: "loc-clamp-07" }), card("c02", { completed: true, locationId: "loc-done" })],
    });
    assert.deepEqual(into.moves.map((m) => [m.cardId, m.complete, m.stageBefore, m.stageAfter, m.fromLocationId, m.toLocationId, m.stageEvent, m.action]), [
      ["c01", true, "Clamp Work", "done", "loc-clamp-07", null, null, "done"],
      ["c02", false, "done", "done", "loc-done", null, null, "done"],
    ], action);
    assert.deepEqual(into.results.map((r) => r.message), ["Done.", "Already done. Taken out of its slot."], action);
  }
  // Without a Done place the card just leaves its slot
  const bare = planCards({ action: "done", target: null, cardIds: ["c01"], cards: [card("c01", { locationId: "loc-clamp-07" })] });
  assert.deepEqual(bare.moves.map((m) => [m.complete, m.toLocationId]), [[true, null]]);
});

test("take out: no place, the step stays; a card in no slot is left alone", () => {
  const plan = planCards({
    action: "release", target: CLAMP, cardIds: ["c01", "c02"],
    cards: [card("c01", { current: "Clamp Work", locationId: "loc-clamp-07" }), card("c02")],
  });
  assert.deepEqual(plan.moves.map((m) => [m.cardId, m.fromLocationId, m.toLocationId, m.stageEvent, m.stageAfter, m.action]), [
    ["c01", "loc-clamp-07", null, null, "Clamp Work", "release"],
  ]);
  assert.deepEqual(plan.results.map((r) => r.message), ["Taken out of its slot.", "Not in a slot."]);
});

test("a shelf only changes the place; the move row's action can be overridden (receive)", () => {
  const plan = planCards({ action: "assign", target: SHELF, cardIds: ["c01"], cards: [card("c01", { current: "Humidor" })], actionName: "receive" });
  assert.deepEqual(plan.moves.map((m) => [m.stageEvent, m.stageAfter, m.action]), [[null, "Humidor", "receive"]]);
  assert.equal(plan.results[0].message, "In DUE MON DEC 7.");
});

test("a later round restarts the steps: a new-round card with no step yet takes the slot's step", () => {
  const plan = planCards({ action: "assign", target: HEAT, cardIds: ["c01"], cards: [card("c01", { current: null, round: 2 })] });
  assert.deepEqual(plan.moves[0].stageEvent, { stage: "Heat Press", round: 2 });
  assert.equal(plan.moves[0].email, true);
});

test("capacity: null = no limit; cards already inside count once", () => {
  assert.equal(overCapacity(null, ["a", "b"], ["c"]), false);
  assert.equal(overCapacity(1, [], ["a"]), false);
  assert.equal(overCapacity(1, ["a"], ["a"]), false, "already in it");
  assert.equal(overCapacity(1, ["a"], ["b"]), true);
  assert.equal(overCapacity(2, ["a"], ["b"]), false);
  assert.equal(hasRoom(null, 50), true);
  assert.equal(hasRoom(1, 1), false);
  assert.equal(hasRoom(1, 0), true);
});

test("ship check: refunded > not done > still out of the bag > ok (isBackInBag, as the Ready to ship bin)", () => {
  const slot = { code: "LOC-CLAMP-07", kind: "station" as const };
  // A refunded card goes back in its bag too (owner, Nov 29 2026): in a holder it holds the bag; in its bag it's listed apart
  assert.equal(shipCheckStatus({ refunded: true, done: false, location: slot }), "in_slot");
  assert.equal(shipCheckStatus({ refunded: true, done: false, location: null }), "refunded");
  assert.equal(shipCheckStatus({ refunded: true, done: true, location: { code: "LOC-OPEN-BAGS", kind: "other" } }), "refunded");
  assert.equal(shipCheckStatus({ refunded: false, done: false, location: null }), "not_done");
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: slot }), "in_slot");
  // Back in its bag: no place, a due-date shelf, the Open bags box, the Ready to ship bin
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: null }), "ok");
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: { code: "LOC-SHELF-20261207", kind: "shelf" } }), "ok");
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: { code: "LOC-OPEN-BAGS", kind: "other" } }), "ok");
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: { code: "LOC-SHIP", kind: "shipping" } }), "ok");
  // Still out: on a desk, on the old Done shelf (a loose pile), at any other place
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: { code: "LOC-DESK", kind: "other" } }), "in_slot");
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: { code: "LOC-DONE", kind: "done" } }), "in_slot");
  assert.equal(shipCheckStatus({ refunded: false, done: true, location: { code: "LOC-BENCH-2", kind: "other" } }), "in_slot");
});

test("history labels: null = Not started, done = Done, Book = Drying", () => {
  assert.equal(moveStageLabel(null), "Not started");
  assert.equal(moveStageLabel("done"), "Done");
  assert.equal(moveStageLabel("Book"), "Drying");
  assert.equal(moveStageLabel("Clamp Work"), "Clamp Work");
});

// ─── Photos under each card on the Scan page (owner, Nov 26: "add the images under each card") ───

const SB = "https://example.supabase.co/storage/v1/object/public/card-photos";
const photoRow = (over: Partial<TrackCardRow> = {}): TrackCardRow => ({
  id: "card-1", order_id: "order-1", card_name: "Charizard", card_set: "Base Set", card_year: "1999", card_number: "4/102",
  tier: "premium", status: "active", completed: false, completed_at: null, current_round: 1, card_seq: 1, card_code: "CD-2549-01",
  bag_id: "bag-1", received_at: "2026-11-15T15:00:00Z", awaiting_arrival: false, photo_urls: [], receiving_photo_urls: [],
  catalog_image_url: null, location_id: null, located_at: null, ...over,
});

test("card photos: receiving photos first, then the customer's; web addresses only; at most MAX_CARD_PHOTOS", () => {
  const photos = cardPhotos(photoRow({
    receiving_photo_urls: [`${SB}/r1.jpg`, "javascript:alert(1)"],
    photo_urls: [`${SB}/c1.jpg`, "not a link", `${SB}/c2.jpg`],
    catalog_image_url: "https://assets.tcgdex.net/en/base/base1/4/high.webp",
  }));
  assert.deepEqual(photos.map((p) => [p.kind, p.url]), [["receiving", `${SB}/r1.jpg`], ["customer", `${SB}/c1.jpg`], ["customer", `${SB}/c2.jpg`]]);
  // Off Netlify (no IMAGE_CDN) the tile and the viewer get the original
  assert.deepEqual(photos[0].tile, { src: `${SB}/r1.jpg` });
  assert.deepEqual(photos[0].full, { src: `${SB}/r1.jpg` });
  const many = cardPhotos(photoRow({ receiving_photo_urls: [1, 2, 3, 4].map((n) => `${SB}/r${n}.jpg`), photo_urls: [1, 2, 3, 4].map((n) => `${SB}/c${n}.jpg`) }));
  assert.equal(many.length, MAX_CARD_PHOTOS);
  assert.deepEqual(many.map((p) => p.kind), ["receiving", "receiving", "receiving", "receiving", "customer", "customer"]);
});

test("card photos: the catalog picture only when there are no own photos, as a reference with its small picture", () => {
  const ref = cardPhotos(photoRow({ catalog_image_url: "https://assets.tcgdex.net/en/base/base1/4/high.webp" }));
  assert.deepEqual(ref, [{
    url: "https://assets.tcgdex.net/en/base/base1/4/high.webp",
    kind: "reference",
    tile: { src: "https://assets.tcgdex.net/en/base/base1/4/low.webp" },
    full: { src: "https://assets.tcgdex.net/en/base/base1/4/high.webp" },
  }]);
  // Not a catalog host, or nothing at all: no photo
  assert.deepEqual(cardPhotos(photoRow({ catalog_image_url: "https://example.com/x.png" })), []);
  assert.deepEqual(cardPhotos(photoRow({ photo_urls: null, receiving_photo_urls: null })), []);
  // A receiving photo wins over the catalog picture
  assert.deepEqual(cardPhotos(photoRow({ receiving_photo_urls: [`${SB}/r1.jpg`], catalog_image_url: "https://assets.tcgdex.net/en/base/base1/4/high.webp" })).map((p) => p.kind), ["receiving"]);
});

test("card summary: photos added next to photoUrl (unchanged), so older pages keep working", () => {
  const ctx = { orders: new Map(), bags: new Map(), events: new Map(), locations: new Map() };
  const s = cardSummary(photoRow({ photo_urls: [`${SB}/c1.jpg`], receiving_photo_urls: [`${SB}/r1.jpg`] }), ctx);
  assert.equal(s.photoUrl, `${SB}/r1.jpg`);
  assert.deepEqual(s.photos?.map((p) => p.kind), ["receiving", "customer"]);
  const none = cardSummary(photoRow(), ctx);
  assert.equal(none.photoUrl, null);
  assert.deepEqual(none.photos, []);
});
