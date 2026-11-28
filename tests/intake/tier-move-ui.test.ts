/**
 * The pages' side of changing a bagged card's tier (lib/intake/tier-move-ui.ts,
 * used by components/intake/tier-move-dialog.tsx): reading the tier routes'
 * answers, which changes ask the server first, and the words of the confirm
 * and of the result (labels to print, the old label to throw away).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bagWords, cardChangeAsksServer, cardNames, dueWords, moveOutcome, moveQuestion, orderChangeAsksServer, readTierReply, tierRequest,
  type TierMovePlan, type TierMoveResult,
} from "@/lib/intake/tier-move-ui";

const TODAY = "2026-11-28";

const charizard = { id: "c1", name: "Charizard", cardCode: "CD-2549-03" };
const blastoise = { id: "c2", name: "Blastoise", cardCode: "CD-2549-04" };
const venusaur = { id: "c3", name: "Venusaur", cardCode: "CD-2549-05" };

function plan(over: Partial<TierMovePlan> = {}): TierMovePlan {
  return {
    cards: [charizard],
    from: [{ bagId: "bp", bagCode: "CD-2549-P", tier: "ultra_premium", willBeRemoved: false }],
    to: { bagCode: "CD-2549-G", tier: "premium", tierName: "Gold", isNew: true, dueDate: "2026-12-07" },
    ...over,
  };
}

function move(over: Partial<TierMoveResult> = {}): TierMoveResult {
  return {
    to: { bagId: "bg", bagCode: "CD-2549-G", isNew: true, dueDate: "2026-12-07" },
    from: [{ bagId: "bp", bagCode: "CD-2549-P", removed: false }],
    reprint: ["bg", "bp"],
    ...over,
  };
}

test("request body: confirmMove only when confirming", () => {
  assert.deepEqual(tierRequest("premium"), { tier: "premium" });
  assert.deepEqual(tierRequest("premium", true), { tier: "premium", confirmMove: true });
});

test("reading the routes' answers", () => {
  assert.deepEqual(readTierReply(200, { ok: true }), { kind: "changed" });
  const moved = readTierReply(200, { ok: true, moves: [move()] });
  assert.equal(moved.kind, "moved");
  assert.deepEqual(moved.kind === "moved" && moved.moves, [move()]);
  // A repeat of the confirm: nothing left to move
  assert.deepEqual(readTierReply(200, { ok: true, moves: [] }), { kind: "moved", moves: [] });

  const ask = readTierReply(409, { moveNeeded: true, plan: plan(), error: "Charizard is in bag CD-2549-P." });
  assert.equal(ask.kind, "confirm");
  assert.deepEqual(ask.kind === "confirm" && ask.plan, plan());
  assert.equal(ask.kind === "confirm" && ask.message, "Charizard is in bag CD-2549-P.");

  // A refusal is shown as the server says it
  assert.deepEqual(readTierReply(409, { error: "Charizard is done, so its tier stays Platinum." }), {
    kind: "refused", error: "Charizard is done, so its tier stays Platinum.",
  });
  // moveNeeded without a usable plan is a refusal, not a confirm with nothing in it
  assert.equal(readTierReply(409, { moveNeeded: true, plan: { cards: "x" }, error: "Nope." }).kind, "refused");
  assert.deepEqual(readTierReply(401, {}), { kind: "refused", error: "You're signed out. Sign in again, then try again." });
  assert.deepEqual(readTierReply(500, null), { kind: "refused", error: "Couldn't change the tier (500)." });
  assert.match((readTierReply(null, null) as { error: string }).error, /^No connection/);
  // The confirmed move can be sent again safely, and the words say so
  assert.match((readTierReply(null, null, true) as { error: string }).error, /never moved twice/);
});

test("a plan is read defensively: blank tier name falls back, a bad due date is dropped", () => {
  const r = readTierReply(409, {
    moveNeeded: true,
    error: "",
    plan: { cards: [{ id: "c1", name: "Charizard" }, { nope: 1 }], from: [{ bagId: "bp", bagCode: "CD-2549-P" }], to: { bagCode: "CD-2549-G", tier: "premium", tierName: " ", isNew: true, dueDate: "Dec 7" } },
  });
  assert.equal(r.kind, "confirm");
  if (r.kind !== "confirm") return;
  assert.deepEqual(r.plan.cards, [{ id: "c1", name: "Charizard", cardCode: null }]);
  assert.deepEqual(r.plan.from, [{ bagId: "bp", bagCode: "CD-2549-P", tier: "", willBeRemoved: false }]);
  assert.equal(r.plan.to.tierName, "premium");
  assert.equal(r.plan.to.dueDate, null);
});

test("which changes ask the server first (no plain confirm, nothing written until the move is confirmed)", () => {
  // A bagged card whose tier changes
  assert.equal(cardChangeAsksServer({ bagged: true, tier: "ultra_premium" }, "premium"), true);
  assert.equal(cardChangeAsksServer({ bagged: true, tier: "prep_standard" }, "prep"), false);
  // Not in a bag: the page's own confirm, as before
  assert.equal(cardChangeAsksServer({ bagged: false, tier: "ultra_premium" }, "premium"), false);

  // The order's switch: cards with no own tier or the old tier follow the order (a prep order's prep cards too)
  assert.equal(orderChangeAsksServer([null], "ultra_premium", "premium"), true);
  assert.equal(orderChangeAsksServer(["ultra_premium"], "ultra_premium", "premium"), true);
  assert.equal(orderChangeAsksServer(["prep_standard"], "prep", "premium"), true);
  // A restoration order's prep card keeps prep: it stays in its Prep bag
  assert.equal(orderChangeAsksServer(["prep_standard"], "ultra_premium", "premium"), false);
  // A bagged card with its own other tier keeps it: nothing bagged moves
  assert.equal(orderChangeAsksServer(["elite"], "ultra_premium", "premium"), false);
  // Already the new tier, or no bagged card at all
  assert.equal(orderChangeAsksServer(["premium"], "ultra_premium", "premium"), false);
  assert.equal(orderChangeAsksServer([], "ultra_premium", "premium"), false);
  // A blank own tier is no tier: the card follows the order
  assert.equal(orderChangeAsksServer([" "], "ultra_premium", "premium"), true);
});

test("words: names, bags, due dates", () => {
  assert.equal(cardNames([charizard]), "Charizard");
  assert.equal(cardNames([charizard, blastoise]), "Charizard and Blastoise");
  assert.equal(cardNames([charizard, blastoise, venusaur]), "Charizard, Blastoise and Venusaur");
  const many = [charizard, blastoise, venusaur, { id: "c4", name: "Mew", cardCode: null }, { id: "c5", name: "Lugia", cardCode: null }];
  assert.equal(cardNames(many), "Charizard, Blastoise, Venusaur and 2 more");
  // Four names still read in full; two cards of one name are told apart by their Card IDs
  assert.equal(cardNames(many.slice(0, 4)), "Charizard, Blastoise, Venusaur and Mew");
  const charizard2 = { id: "c9", name: "Charizard", cardCode: "CD-2549-09" };
  assert.equal(cardNames([charizard, charizard2]), "Charizard (CD-2549-03) and Charizard (CD-2549-09)");
  // No name: the Card ID
  assert.equal(cardNames([{ name: " ", cardCode: "CD-2549-03" }]), "CD-2549-03");

  assert.equal(bagWords(["CD-2549-P"]), "bag CD-2549-P");
  assert.equal(bagWords(["CD-2549-P", "CD-2549-S", "CD-2549-P"]), "bags CD-2549-P and CD-2549-S");

  assert.equal(dueWords("2026-12-07", TODAY), "due Mon Dec 7");
  assert.equal(dueWords("2027-01-04", TODAY), "due Mon Jan 4, 2027");
  assert.equal(dueWords(null, TODAY), "no due date yet");
});

test("the confirm, one card into a new bag (the brief's wording)", () => {
  const q = moveQuestion(plan(), "card", TODAY);
  assert.equal(q.title, "Move Charizard to Gold?");
  assert.deepEqual(q.lines, [
    "It leaves bag CD-2549-P and goes into bag CD-2549-G (new bag, due Mon Dec 7).",
    "Price and payment don't change, and the customer isn't emailed.",
  ]);
  assert.equal(q.confirm, "Move to Gold");
});

test("the confirm: an existing bag, the old bag left empty, no due date", () => {
  const q = moveQuestion(
    plan({
      from: [{ bagId: "bp", bagCode: "CD-2549-P", tier: "ultra_premium", willBeRemoved: true }],
      to: { bagCode: "CD-2549-G", tier: "premium", tierName: "Gold", isNew: false, dueDate: "2026-12-07" },
    }),
    "card",
    TODAY,
  );
  assert.deepEqual(q.lines, [
    "It leaves bag CD-2549-P and goes into bag CD-2549-G (due Mon Dec 7).",
    "Bag CD-2549-P is empty after that, so it is removed.",
    "Price and payment don't change, and the customer isn't emailed.",
  ]);
  const prep = moveQuestion(plan({ to: { bagCode: "CD-2549-R", tier: "prep", tierName: "Prep", isNew: true, dueDate: null } }), "card", TODAY);
  assert.equal(prep.lines[0], "It leaves bag CD-2549-P and goes into bag CD-2549-R (new bag, no due date yet).");
});

test("the confirm for the order's switch names the bagged cards that move", () => {
  const q = moveQuestion(
    plan({
      cards: [charizard, blastoise, venusaur],
      from: [
        { bagId: "bp", bagCode: "CD-2549-P", tier: "ultra_premium", willBeRemoved: true },
        { bagId: "bs", bagCode: "CD-2549-S", tier: "expedited", willBeRemoved: true },
      ],
      to: { bagCode: "CD-2549-G2", tier: "premium", tierName: "Gold", isNew: true, dueDate: "2026-12-07" },
    }),
    "order",
    TODAY,
  );
  assert.equal(q.title, "Switch this order to Gold?");
  assert.deepEqual(q.lines, [
    "Its 3 bagged cards move: Charizard, Blastoise and Venusaur leave bags CD-2549-P and CD-2549-S and go into bag CD-2549-G2 (new bag, due Mon Dec 7).",
    "Bags CD-2549-P and CD-2549-S are empty after that, so they are removed.",
    "Price and payment don't change, and the customer isn't emailed.",
  ]);
  assert.equal(q.confirm, "Switch to Gold");
  assert.equal(moveQuestion(plan(), "order", TODAY).lines[0], "Its bagged card moves: Charizard leaves bag CD-2549-P and goes into bag CD-2549-G (new bag, due Mon Dec 7).");
});

test("the result: a new bag and the old one still there, both labels to print", () => {
  const o = moveOutcome(plan(), [move()], "card", TODAY);
  assert.equal(o.kind, "moved");
  assert.equal(o.title, "Moved to Gold");
  assert.deepEqual(o.lines, [
    "Charizard now goes in bag CD-2549-G (new bag, due Mon Dec 7).",
    "If it's in bag CD-2549-P now, move it over.",
  ]);
  assert.deepEqual(o.prints, [
    { bagId: "bg", bagCode: "CD-2549-G", why: "New bag: it needs its label." },
    { bagId: "bp", bagCode: "CD-2549-P", why: "Its label still lists Charizard: reprint it." },
  ]);
  assert.deepEqual(o.throwAway, []);
});

test("the result says where the bag is when the route tells it", () => {
  const moved = readTierReply(200, { ok: true, moves: [{ ...move(), to: { ...move().to, place: "Open bags box, under R" } }] });
  assert.equal(moved.kind, "moved");
  if (moved.kind !== "moved") return;
  assert.equal(moved.moves[0].to.place, "Open bags box, under R");
  assert.deepEqual(moveOutcome(plan(), moved.moves, "card", TODAY).lines, [
    "Charizard now goes in bag CD-2549-G (new bag, due Mon Dec 7).",
    "If it's in bag CD-2549-P now, move it over.",
    "Bag CD-2549-G: Open bags box, under R.",
  ]);
  // A blank place is no place
  const blank = readTierReply(200, { ok: true, moves: [{ ...move(), to: { ...move().to, place: " " } }] });
  assert.equal(blank.kind === "moved" && "place" in blank.moves[0].to, false);
});

test("the result: into an existing bag, the old bag removed (throw its label away)", () => {
  const o = moveOutcome(
    plan(),
    [move({ to: { bagId: "bg", bagCode: "CD-2549-G", isNew: false, dueDate: "2026-12-07" }, from: [{ bagId: "bp", bagCode: "CD-2549-P", removed: true }], reprint: ["bg"] })],
    "card",
    TODAY,
  );
  assert.deepEqual(o.lines, ["Charizard now goes in bag CD-2549-G (due Mon Dec 7).", "If it's in bag CD-2549-P now, move it over."]);
  assert.deepEqual(o.prints, [{ bagId: "bg", bagCode: "CD-2549-G", why: "Charizard joined it: reprint its label." }]);
  assert.deepEqual(o.throwAway, ["Throw away the old CD-2549-P label: that bag is empty and was removed."]);
});

test("the result for several cards (the order's switch), merged over the route's moves", () => {
  const p = plan({ cards: [charizard, blastoise] });
  const o = moveOutcome(
    p,
    [
      move({ from: [{ bagId: "bp", bagCode: "CD-2549-P", removed: true }], reprint: ["bg"] }),
      move({ from: [{ bagId: "bs", bagCode: "CD-2549-S", removed: false }], reprint: ["bg", "bs"] }),
    ],
    "order",
    TODAY,
  );
  assert.equal(o.title, "Switched to Gold");
  assert.deepEqual(o.lines, [
    "Charizard and Blastoise now go in bag CD-2549-G (new bag, due Mon Dec 7).",
    "If they're in bags CD-2549-P and CD-2549-S now, move them over.",
  ]);
  assert.deepEqual(o.prints.map((x) => [x.bagCode, x.why]), [
    ["CD-2549-G", "New bag: it needs its label."],
    ["CD-2549-S", "Its label still lists the cards that left: reprint it."],
  ]);
  assert.deepEqual(o.throwAway, ["Throw away the old CD-2549-P label: that bag is empty and was removed."]);
});

test("a plan naming no card (only refunded cards go along) still reads", () => {
  const p = plan({ cards: [] });
  assert.equal(moveQuestion(p, "card", TODAY).title, "Move this card to Gold?");
  assert.equal(moveQuestion(p, "order", TODAY).lines[0], "Its bagged cards move: they leave bag CD-2549-P and go into bag CD-2549-G (new bag, due Mon Dec 7).");
  assert.equal(moveOutcome(p, [move()], "order", TODAY).lines[0], "The cards now go in bag CD-2549-G (new bag, due Mon Dec 7).");
});

test("the result after a repeat (nothing left to move) or a plain change", () => {
  const again = moveOutcome(plan(), [], "card", TODAY);
  assert.equal(again.kind, "nothing");
  assert.equal(again.title, "Already moved");
  assert.deepEqual(again.lines, ["Nothing left to move: it is in the Gold bag already."]);
  assert.deepEqual([again.prints, again.throwAway], [[], []]);
  assert.deepEqual(moveOutcome(plan({ cards: [charizard, blastoise] }), [], "order", TODAY).lines, ["Nothing left to move: they are in the Gold bag already."]);

  const plain = moveOutcome(plan(), null, "card", TODAY);
  assert.equal(plain.kind, "changed");
  assert.deepEqual(plain.lines, ["The tier is Gold now. No bag changed, so there's no label to print."]);
});

test("no Mark-not-received detour in any of the words", () => {
  const all = [
    ...moveQuestion(plan(), "card", TODAY).lines,
    ...moveOutcome(plan(), [move()], "card", TODAY).lines,
    ...moveOutcome(plan(), [move()], "card", TODAY).prints.map((p) => p.why),
  ].join(" ");
  assert.doesNotMatch(all, /not received/i);
});

test("the confirm says when the tier's bag has its return label (no card goes in a labeled package: a new bag)", () => {
  const p = plan({ to: { bagCode: "CD-2549-G2", tier: "premium", tierName: "Gold", isNew: true, dueDate: "2026-12-07", passedOver: ["CD-2549-G"] } });
  assert.deepEqual(moveQuestion(p, "card", TODAY).lines, [
    "It leaves bag CD-2549-P and goes into bag CD-2549-G2 (new bag, due Mon Dec 7).",
    "Bag CD-2549-G has its return label already, so no card goes in it.",
    "Price and payment don't change, and the customer isn't emailed.",
  ]);
  const two = plan({ to: { ...p.to, passedOver: ["CD-2549-G", "CD-2549-G2"], bagCode: "CD-2549-G3" } });
  assert.equal(moveQuestion(two, "card", TODAY).lines[1], "Bags CD-2549-G and CD-2549-G2 have their return labels already, so no card goes in them.");
  // The route's 409 body carries it through readTierReply
  const reply = readTierReply(409, { moveNeeded: true, error: "x", plan: { ...p, to: { ...p.to, passedOver: ["CD-2549-G", 7] } } });
  assert.ok(reply.kind === "confirm");
  if (reply.kind === "confirm") assert.deepEqual(reply.plan.to.passedOver, ["CD-2549-G"]);
});
