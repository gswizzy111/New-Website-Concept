/**
 * Changing a tier after the cards were received (owner, Nov 28 2026): a
 * bagged card moves into the order's bag for its new tier. The pure rules
 * (lib/intake/retier-plan.ts), the /q fallback for a removed bag's Bag ID
 * (lib/intake/codes.ts), and the service behind PATCH /api/admin/cards/[id]/tier
 * and /api/admin/orders/[id]/tier (lib/intake/retier.ts) against the
 * in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs).
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { addBusinessDays } from "@/lib/intake/business-days";
import { bagOrderCode, removedBagNote, removedBagPath } from "@/lib/intake/codes";
import {
  dueWords, followingTiers, labelLockText, moveNeededText, orderClosedText, orderScope, planRetier, retierEventText,
  type RetierBag, type RetierCard, type RetierOrder, type RetierPlace,
} from "@/lib/intake/retier-plan";
import { changeCardTier, changeOrderTier, movedAwayBagCodes, tierChangeResponse, type TierChangeResult } from "@/lib/intake/retier";

const HOLIDAYS = new Set(["2026-11-26", "2026-12-25"]);
const TURNAROUNDS = { regular: 60, expedited: 45, premium: 20, ultra_premium: 15, elite: 10, fast_pass: 7, prep: null };

// ─── Pure: the plan ──────────────────────────────────────────────────────────

const ORD: RetierOrder = { id: "o1", order_number: "CD-2549", status: "in_progress", payment_status: "paid", restoration_tier: null };
const c = (id: string, over: Partial<RetierCard> = {}): RetierCard => ({
  id, card_name: `Card ${id}`, card_code: `CD-2549-0${id.slice(-1)}`, card_seq: Number(id.slice(-1)), tier: null, status: "active",
  completed: false, bag_id: null, received_at: "2026-11-16T15:00:00Z", location_id: null, ...over,
});
const b = (id: string, tier: string, code: string, over: Partial<RetierBag> = {}): RetierBag => ({
  id, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-08", due_status: "calculated",
  completed_at: null, source: "receiving", location_id: null, ...over,
});
const PLACES = new Map<string, RetierPlace>([
  ["clamp7", { code: "LOC-CLAMP-07", kind: "station" }],
  ["desk", { code: "LOC-DESK", kind: "other" }],
  ["open", { code: "LOC-OPEN-BAGS", kind: "other" }],
  ["ship", { code: "LOC-SHIP", kind: "shipping" }],
  ["shelf", { code: "LOC-SHELF-20261208", kind: "shelf" }],
]);
const plan = (over: Partial<Parameters<typeof planRetier>[0]>) => planRetier({
  kind: "card", order: ORD, cards: [], bags: [], scope: [], tier: "premium", places: PLACES, turnarounds: TURNAROUNDS, holidays: HOLIDAYS, ...over,
});

test("orderScope: who has the order's new tier after the change", () => {
  const cards = [c("c1"), c("c2", { tier: "premium" }), c("c3", { tier: "ultra_premium" }), c("c4", { tier: "prep_standard" }), c("c5", { tier: " " }), c("c6", { tier: "elite" })];
  // A restoration order's prep card keeps prep (its own Prep bag: owner, Nov 28 2026, "when orders have preps and
  // restorations it prints two labels for the baggys"); before, every prep card took the order's new tier
  assert.deepEqual(orderScope(cards, "premium", "elite"), ["c1", "c2", "c5", "c6"], "no tier, the old order tier and own Diamond; prep stays prep");
  assert.deepEqual(orderScope(cards, "premium", "premium"), ["c1", "c2", "c5"], "no change: the cards that are Gold now (prep stays prep)");
  assert.deepEqual(orderScope(cards, null, "ultra_premium"), ["c1", "c3", "c5"], "an order with no tier: its prep card stays prep");
  // A prep order turned restoration: its prep cards follow, under either name of prep
  const prepOrder = [c("p1"), c("p2", { tier: "prep" }), c("p3", { tier: "prep_standard" }), c("p4", { tier: "regular" })];
  assert.deepEqual(orderScope(prepOrder, "prep", "premium"), ["p1", "p2", "p3"]);
  assert.deepEqual(orderScope(prepOrder, "prep_standard", "premium"), ["p1", "p2", "p3"]);
  assert.deepEqual(followingTiers("prep"), ["prep", "prep_standard"]);
  assert.deepEqual(followingTiers("prep_standard"), ["prep_standard", "prep"]);
  assert.deepEqual([followingTiers("premium"), followingTiers(null)], [["premium"], []]);
});

test("nothing to move: unbagged cards, or a bag of the new tier already", () => {
  const bags = [b("bG", "premium", "CD-2549-G"), b("bR", "prep_standard", "CD-2549-R")];
  assert.deepEqual(plan({ cards: [c("c1")], scope: ["c1"] }), { ok: true, plan: null }, "not in a bag");
  assert.deepEqual(plan({ cards: [c("c1", { bag_id: "bG" })], bags, scope: ["c1"] }), { ok: true, plan: null }, "already in the Gold bag");
  assert.deepEqual(plan({ cards: [c("c1", { bag_id: "bR" })], bags, scope: ["c1"], tier: "prep" }), { ok: true, plan: null }, "prep_standard reads as prep");
  assert.deepEqual(plan({ cards: [c("c1", { bag_id: "bG" })], bags, scope: [] }), { ok: true, plan: null }, "not in the scope");
});

test("one card to a tier with no bag yet: a new bag with the next Bag ID, dated from the day it arrived", () => {
  const bags = [b("bP", "ultra_premium", "CD-2549-P"), b("bG", "premium", "CD-2549-G", { completed_at: "2026-11-20T10:00:00Z", location_id: "ship" })];
  const cards = [c("c1", { bag_id: "bP" }), c("c2", { bag_id: "bP" }), c("c3", { bag_id: "bG", completed: true, tier: "premium" })];
  const r = plan({ cards, bags, scope: ["c1"], tierNames: { premium: "Gold" } });
  assert.ok(r.ok && r.plan);
  const due = addBusinessDays("2026-11-16", 20, HOLIDAYS);
  assert.deepEqual(r.plan.view, {
    cards: [{ id: "c1", name: "Card c1", cardCode: "CD-2549-01" }],
    from: [{ bagId: "bP", bagCode: "CD-2549-P", tier: "ultra_premium", willBeRemoved: false }],
    to: { bagCode: "CD-2549-G2", tier: "premium", tierName: "Gold", isNew: true, dueDate: due },
  }, "the Gold bag in the Ready to ship bin can't take it: G2");
  assert.equal(due, "2026-12-15", "20 business days from Nov 16, Thanksgiving off");
  assert.deepEqual(
    { ...r.plan.target, existingId: r.plan.target.existingId },
    { existingId: null, code: "CD-2549-G2", tier: "premium", batch: 2, receivedOn: "2026-11-16", dueDate: due, dueStatus: "calculated", turnaroundDays: 20, source: "receiving", reopens: false, toOpenBags: false },
  );
  assert.deepEqual(r.plan.moving, [{ cardId: "c1", fromBagId: "bP" }]);
  // The last card of a bag leaves it empty
  const alone = plan({ cards: cards.slice(0, 1), bags, scope: ["c1"] });
  assert.ok(alone.ok && alone.plan);
  assert.equal(alone.plan.view.from[0].willBeRemoved, true);
});

test("the target bag: an unfinished bag of the tier first, then a finished one (it reopens), never one in the Ready to ship bin", () => {
  const P = b("bP", "ultra_premium", "CD-2549-P");
  const G1 = b("g1", "premium", "CD-2549-G", { completed_at: "2026-11-20T10:00:00Z" });
  const G2 = b("g2", "premium", "CD-2549-G2", { batch: 2, received_on: "2026-11-18", due_date: "2026-12-17" });
  const moving = c("c1", { bag_id: "bP" });
  const done = c("c9", { bag_id: "g1", tier: "premium", completed: true });
  let r = plan({ cards: [moving, done], bags: [P, G1, G2], scope: ["c1"] });
  assert.ok(r.ok && r.plan);
  assert.deepEqual(r.plan.view.to, { bagCode: "CD-2549-G2", tier: "premium", tierName: "Gold", isNew: false, dueDate: "2026-12-17" }, "the unfinished G2");
  assert.equal(r.plan.target.reopens, false);
  r = plan({ cards: [moving, done], bags: [P, G1], scope: ["c1"] });
  assert.ok(r.ok && r.plan);
  assert.equal(r.plan.target.existingId, "g1", "a finished bag still on the shelf takes it");
  assert.equal(r.plan.target.reopens, true);
  r = plan({ cards: [moving, done], bags: [P, { ...G1, location_id: "ship" }], scope: ["c1"] });
  assert.ok(r.ok && r.plan);
  assert.deepEqual([r.plan.target.existingId, r.plan.target.code, r.plan.target.batch], [null, "CD-2549-G2", 2], "in the bin: a new batch");
  // Same received day preferred over a lower batch when both are open
  const G3 = b("g3", "premium", "CD-2549-G3", { batch: 3, received_on: "2026-11-16" });
  r = plan({ cards: [moving], bags: [P, G2, G3], scope: ["c1"] });
  assert.ok(r.ok && r.plan);
  assert.equal(r.plan.target.existingId, "g3");
  // A historical bag kept complete for a finished order can't take cards
  const hist = { ...G1, source: "migration" };
  r = plan({ order: { ...ORD, status: "completed" }, cards: [moving, done], bags: [P, hist], scope: ["c1"] });
  assert.ok(r.ok && r.plan);
  assert.equal(r.plan.target.existingId, null);
});

test("return labels (ship each bag when done): a labeled bag keeps its cards and takes none; the words", () => {
  const P = b("bP", "ultra_premium", "CD-2549-P");
  const G = b("bG", "premium", "CD-2549-G");
  const cards = [c("c1", { bag_id: "bP" }), c("c2", { bag_id: "bP" }), c("c3", { bag_id: "bG", tier: "premium", completed: true })];
  // Out of a bag with its label: refused, whatever the label's state
  for (const [status, words] of [
    ["purchased", "Bag CD-2549-P already has its return label, so its cards can't move to another tier's bag."],
    ["claimed", "Bag CD-2549-P's return label is being bought right now, so its cards can't move to another tier's bag."],
    ["shipped", "Bag CD-2549-P has shipped already, so its cards can't move to another tier's bag."],
    ["delivered", "Bag CD-2549-P has shipped already, so its cards can't move to another tier's bag."],
  ] as const) {
    assert.deepEqual(plan({ cards, bags: [P, G], scope: ["c1"], labels: new Map([["bP", status]]) }), { ok: false, status: 409, error: words }, status);
    assert.equal(labelLockText("CD-2549-P", status), words);
  }
  // An order's tier change is refused the same way (no card leaves the labeled bag)
  assert.deepEqual(plan({ kind: "order", cards, bags: [P, G], scope: ["c1", "c2"], labels: new Map([["bP", "purchased"]]) }),
    { ok: false, status: 409, error: "Bag CD-2549-P already has its return label, so its cards can't move to another tier's bag." });
  // Into a tier whose bag has its label: never that bag, a new one, and the 409 sentence says why
  const r = plan({ cards, bags: [P, G], scope: ["c1"], labels: new Map([["bG", "shipped"]]), tierNames: { premium: "Gold" } });
  assert.ok(r.ok && r.plan);
  assert.deepEqual([r.plan.target.existingId, r.plan.target.code, r.plan.view.to.isNew, r.plan.view.to.passedOver], [null, "CD-2549-G2", true, ["CD-2549-G"]]);
  assert.match(moveNeededText("card", r.plan.view, "2026-11-28"), /moves it to bag CD-2549-G2 \(new bag, due .+\)\. Bag CD-2549-G has its return label already, so no card goes in it\.$/);
  // Without labels: the Gold bag takes it, as before (no passedOver)
  const plain = plan({ cards, bags: [P, G], scope: ["c1"] });
  assert.ok(plain.ok && plain.plan);
  assert.deepEqual([plain.plan.target.existingId, plain.plan.view.to.passedOver], ["bG", undefined]);
  // A labeled bag of another tier doesn't matter
  const other = plan({ cards, bags: [P, G], scope: ["c1"], labels: new Map([["bX", "purchased"]]) });
  assert.ok(other.ok && other.plan?.target.existingId === "bG");
});

test("new Bag IDs count per letter and skip a code in use", () => {
  const bags = [b("bP", "ultra_premium", "CD-2549-P"), b("x", "elite", "CD-2549-D", { batch: 1, location_id: "ship" }), b("y", "elite", "CD-2549-D3", { batch: 3, location_id: "ship" })];
  const r = plan({ cards: [c("c1", { bag_id: "bP" })], bags, scope: ["c1"], tier: "elite" });
  assert.ok(r.ok && r.plan);
  assert.equal(r.plan.target.code, "CD-2549-D4");
  assert.equal(r.plan.target.dueDate, addBusinessDays("2026-11-16", 10, HOLIDAYS));
  // No turnaround for the tier (Prep before its setting): no date, for review
  const prep = plan({ cards: [c("c1", { bag_id: "bP" })], bags, scope: ["c1"], tier: "prep" });
  assert.ok(prep.ok && prep.plan);
  assert.deepEqual([prep.plan.target.code, prep.plan.target.dueDate, prep.plan.target.dueStatus], ["CD-2549-R", null, "needs_review"]);
  // A Historical Order Setup bag's cards: the new bag is historical too (date for review)
  const hist = plan({ cards: [c("c1", { bag_id: "h" })], bags: [b("h", "ultra_premium", "CD-2549-P", { source: "migration" })], scope: ["c1"] });
  assert.ok(hist.ok && hist.plan);
  assert.deepEqual([hist.plan.target.source, hist.plan.target.dueStatus], ["migration", "needs_review"]);
  // A bag with no received day: the card's own receipt day
  const noDay = plan({ cards: [c("c1", { bag_id: "n", received_at: "2026-11-17T03:00:00Z" })], bags: [b("n", "ultra_premium", "CD-2549-P", { received_on: null })], scope: ["c1"] });
  assert.ok(noDay.ok && noDay.plan);
  assert.equal(noDay.plan.target.receivedOn, "2026-11-16", "the New York day of the receipt");
});

test("a card out of its bag (holder, desk): the bag it goes into is filed in the Open bags box", () => {
  const bags = [b("bP", "ultra_premium", "CD-2549-P"), b("bG", "premium", "CD-2549-G", { location_id: "shelf" })];
  const at = (loc: string | null) => plan({ cards: [c("c1", { bag_id: "bP", location_id: loc })], bags: bags.slice(0, 1), scope: ["c1"], places: PLACES });
  for (const [loc, out] of [["clamp7", true], ["desk", true], [null, false], ["shelf", false], ["open", false], ["unknown-place", true]] as const) {
    const r = at(loc);
    assert.ok(r.ok && r.plan);
    assert.equal(r.plan.target.toOpenBags, out, `card at ${loc}`);
  }
  const reuse = plan({ cards: [c("c1", { bag_id: "bP", location_id: "clamp7" })], bags, scope: ["c1"], places: PLACES });
  assert.ok(reuse.ok && reuse.plan);
  assert.deepEqual([reuse.plan.target.existingId, reuse.plan.target.toOpenBags], ["bG", true], "a shelved bag goes in the box");
  const inBox = plan({ cards: [c("c1", { bag_id: "bP", location_id: "clamp7" })], bags: [bags[0], { ...bags[1], location_id: "open" }], scope: ["c1"], places: PLACES });
  assert.ok(inBox.ok && inBox.plan);
  assert.equal(inBox.plan.target.toOpenBags, false, "already in the box");
});

test("refusals: a closed order, a done or refunded card; an order's done card", () => {
  const bags = [b("bP", "ultra_premium", "CD-2549-P")];
  const one = [c("c1", { bag_id: "bP" })];
  for (const [over, why] of [
    [{ status: "cancelled" }, "This order is cancelled, so its cards can't move to another tier's bag."],
    [{ status: "shipped_back" }, "This order was shipped back already, so its cards can't move to another tier's bag."],
    [{ status: "delivered" }, "This order was delivered already, so its cards can't move to another tier's bag."],
    [{ payment_status: "refunded" }, "This order was refunded, so its cards can't move to another tier's bag."],
  ] as const) {
    assert.deepEqual(plan({ order: { ...ORD, ...over }, cards: one, bags, scope: ["c1"] }), { ok: false, status: 409, error: why });
  }
  assert.equal(orderClosedText({ status: "completed", payment_status: "paid" }), null, "a completed order can still move cards");
  assert.deepEqual(plan({ order: { ...ORD, status: "cancelled" }, cards: [c("c1")], scope: ["c1"] }), { ok: true, plan: null }, "unbagged: no refusal");
  assert.deepEqual(plan({ cards: [c("c1", { bag_id: "bP", completed: true })], bags, scope: ["c1"] }),
    { ok: false, status: 409, error: "Card c1 is marked done, so its tier can't change." });
  assert.deepEqual(plan({ cards: [c("c1", { bag_id: "bP", status: "refunded" })], bags, scope: ["c1"] }),
    { ok: false, status: 409, error: "Card c1 was refunded, so its tier can't change." });
  const order = [c("c1", { bag_id: "bP", completed: true }), c("c2", { bag_id: "bP" })];
  assert.deepEqual(plan({ kind: "order", cards: order, bags, scope: ["c1", "c2"] }), {
    ok: false, status: 409,
    error: "Card c1 (CD-2549-01) is marked done, so the order's tier can't change: it would have to leave bag CD-2549-P. Change the other cards' tiers one at a time instead.",
  });
  const two = [...order, c("c3", { bag_id: "bP", completed: true })];
  assert.match((plan({ kind: "order", cards: two, bags, scope: ["c1", "c2", "c3"] }) as { error: string }).error,
    /^2 cards that would move are marked done \(CD-2549-01, CD-2549-03\), so the order's tier can't change\./);
});

test("an order: refunded cards go along with their bag's cards, never alone; several bags merge into one", () => {
  const bags = [b("bP", "ultra_premium", "CD-2549-P"), b("bR", "prep", "CD-2549-R", { received_on: "2026-11-12" }), b("bS", "expedited", "CD-2549-S")];
  const cards = [
    c("c1", { bag_id: "bP" }), c("c2", { bag_id: "bP", status: "refunded" }), c("c3", { bag_id: "bR", tier: "prep" }),
    c("c4", { bag_id: "bS", status: "refunded" }),
  ];
  const r = plan({ kind: "order", cards, bags, scope: ["c1", "c2", "c3", "c4"], tier: "premium" });
  assert.ok(r.ok && r.plan);
  assert.deepEqual(r.plan.moving.map((m) => m.cardId).sort(), ["c1", "c2", "c3"], "c4 (refunded, alone in Silver) stays");
  assert.deepEqual(r.plan.view.cards.map((x) => x.id), ["c1", "c3"], "refunded cards aren't listed");
  assert.deepEqual(r.plan.view.from.map((f) => [f.bagCode, f.willBeRemoved]), [["CD-2549-P", true], ["CD-2549-R", true]], "fastest tier first");
  assert.equal(r.plan.target.receivedOn, "2026-11-12", "the earliest day");
  assert.deepEqual(plan({ kind: "order", cards: [cards[3]], bags, scope: ["c4"] }), { ok: true, plan: null }, "only refunded cards: nothing moves");
});

test("the words: the 409 sentence, the history line, due days", () => {
  assert.equal(dueWords("2026-12-07", "2026-11-28"), "due Mon Dec 7");
  assert.equal(dueWords("2027-01-04", "2026-11-28"), "due Mon Jan 4, 2027");
  assert.equal(dueWords(null, "2026-11-28"), "no due date yet");
  const view = {
    cards: [{ id: "c1", name: "Charizard", cardCode: "CD-2549-01" }],
    from: [{ bagId: "bP", bagCode: "CD-2549-P", tier: "ultra_premium", willBeRemoved: true }],
    to: { bagCode: "CD-2549-G", tier: "premium", tierName: "Gold", isNew: true, dueDate: "2026-12-07" },
  };
  assert.equal(moveNeededText("card", view, "2026-11-28"), "Charizard is in bag CD-2549-P: changing its tier to Gold moves it to bag CD-2549-G (new bag, due Mon Dec 7).");
  const many = { ...view, cards: [...view.cards, { id: "c2", name: "Blastoise", cardCode: "CD-2549-02" }, { id: "c3", name: "Venusaur", cardCode: null }],
    from: [...view.from, { bagId: "bP2", bagCode: "CD-2549-P2", tier: "ultra_premium", willBeRemoved: false }], to: { ...view.to, isNew: false, dueDate: "2026-12-14" } };
  assert.equal(moveNeededText("order", many, "2026-11-28"), "3 cards are in bags CD-2549-P, CD-2549-P2: changing the order to Gold moves them to bag CD-2549-G (due Mon Dec 14).");
  const moved = { count: 1, name: "Charizard", fromCodes: ["CD-2549-P"], removedCodes: [], to: { bagCode: "CD-2549-G", isNew: true, dueDate: "2026-12-07" } };
  const base = { fromLabel: "Platinum", toLabel: "Gold", by: "gavin", tierChanged: true, today: "2026-11-28" };
  assert.equal(retierEventText({ ...base, kind: "card", name: "Charizard", moved }),
    "Charizard: tier changed from Platinum to Gold by gavin; moved from bag CD-2549-P to CD-2549-G (new, due Mon Dec 7)", "the brief's line");
  assert.equal(retierEventText({ ...base, kind: "card", name: "Charizard", moved: { ...moved, removedCodes: ["CD-2549-P"] } }),
    "Charizard: tier changed from Platinum to Gold by gavin; moved from bag CD-2549-P to CD-2549-G (new, due Mon Dec 7); bag CD-2549-P was left empty and removed");
  assert.equal(retierEventText({ ...base, kind: "card", name: "Charizard", moved: null }), "Charizard: tier changed from Platinum to Gold by gavin", "no move: the line as before");
  assert.equal(retierEventText({ ...base, kind: "order", moved: { ...moved, count: 3, name: null } }),
    "Tier changed from Platinum to Gold by gavin; 3 cards moved from bag CD-2549-P to CD-2549-G (new, due Mon Dec 7)");
  assert.equal(retierEventText({ ...base, kind: "order", moved: null, by: null }), "Tier changed from Platinum to Gold by admin");
  assert.equal(retierEventText({ ...base, kind: "card", name: "Charizard", tierChanged: false, moved: { ...moved, to: { ...moved.to, isNew: false, dueDate: null } } }),
    "Charizard: moved from bag CD-2549-P to CD-2549-G (no due date yet) to match its Gold tier, by gavin");
});

test("a removed bag's QR: its order's scan landing with a note", () => {
  assert.equal(bagOrderCode("CD-2549-P"), "CD-2549");
  assert.equal(bagOrderCode("cd-2549-g2"), "CD-2549");
  assert.equal(bagOrderCode("HTTPS://THECARDDOC1.COM/Q/CD-2549-P"), "CD-2549");
  assert.equal(bagOrderCode("CD-2549-03"), null, "a Card ID");
  assert.equal(bagOrderCode("CD-2549"), null, "an order code");
  assert.equal(bagOrderCode("LOC-CLAMP-P"), null, "a place");
  assert.equal(removedBagPath("CD-2549", "cd-2549-p"), "/admin/receiving/open/CD-2549?gone=CD-2549-P");
  assert.equal(removedBagNote("CD-2549-P", "CD-2549", ["CD-2549-G"], ["CD-2549-P"]), "Bag CD-2549-P no longer exists: its cards moved.");
  assert.equal(removedBagNote("cd-2549-p", "CD-2549", [], ["CD-2549-P"]), "Bag CD-2549-P no longer exists: its cards moved.");
  assert.equal(removedBagNote("CD-2549-Z", "CD-2549", ["CD-2549-G"], ["CD-2549-P"]), "There's no bag CD-2549-Z on this order now.", "never one of its bags (or removed otherwise)");
  assert.equal(removedBagNote("CD-2549-G", "CD-2549", ["CD-2549-G"]), null, "the bag is there");
  assert.equal(removedBagNote("CD-2550-P", "CD-2549", []), null, "another order's bag");
  assert.equal(removedBagNote("<script>", "CD-2549", []), null);
  assert.equal(removedBagNote(undefined, "CD-2549", []), null);
});

// ─── The service, against the in-memory Supabase ────────────────────────────

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let mock: Mock;
let admin: SupabaseClient;

const id = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const O1 = id("0a000000", 1);
const O2 = id("0b000000", 1);
const BAG = { p: id("0a0000b0", 1), g: id("0a0000b0", 2), op: id("0b0000b0", 1), os: id("0b0000b0", 2) };
const CARD = { a: id("0a00000c", 1), b: id("0a00000c", 2), cg: id("0a00000c", 3), d: id("0a00000c", 4), e: id("0b00000c", 1), f: id("0b00000c", 2), s: id("0b00000c", 3), h: id("0b00000c", 4) };
const PLACE = { clamp: id("10c00000", 7), open: id("10c00000", 8) };
const PRINTED = "2026-11-16T18:00:00.000Z";

function seed(): Record<string, Row[]> {
  const order = (oid: string, num: string, tier: string | null): Row => ({
    id: oid, order_number: num, customer_name: "Pat Reyes", customer_email: "pat@example.com", customer_phone: "555", status: "in_progress", payment_status: "paid",
    restoration_tier: tier, created_at: "2026-11-10T15:00:00+00:00", updated_at: "2026-11-10T15:00:00+00:00", ship_from_address: {}, ship_to_address: {},
    subtotal_cents: 0, total_cents: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
  });
  const card = (cid: string, oid: string, seq: number, num: string, over: Row = {}): Row => ({
    id: cid, order_id: oid, card_name: `Card ${num}-${seq}`, tier: null, status: "active", completed: false, completed_at: null, current_round: 1,
    created_at: "2026-11-10T15:00:00+00:00", card_seq: seq, card_code: `${num}-${String(seq).padStart(2, "0")}`, bag_id: null,
    received_at: "2026-11-16T16:00:00+00:00", received_by: "gavin", awaiting_arrival: false, location_id: null, located_at: null, photo_urls: ["https://example.com/p.jpg"],
    receiving_photo_urls: [], slab_removal_selected: false, pregrade_selected: false, refunded_cents: 0, notes: "keep me", ...over,
  });
  const bag = (bid: string, oid: string, tier: string, code: string, over: Row = {}): Row => ({
    id: bid, order_id: oid, tier, batch: 1, bag_code: code, received_on: "2026-11-16", due_date: "2026-12-08", due_status: "calculated",
    turnaround_days: 15, due_note: null, completed_at: null, completion_seen_at: null, label_printed_at: PRINTED, source: "receiving",
    created_at: "2026-11-16T16:00:00+00:00", created_by: "gavin", location_id: null, located_at: null, ...over,
  });
  return {
    orders: [order(O1, "CD-9100", null), order(O2, "CD-9200", "ultra_premium")],
    tier_bags: [
      bag(BAG.p, O1, "ultra_premium", "CD-9100-P"),
      bag(BAG.g, O1, "premium", "CD-9100-G", { due_date: "2026-12-15", turnaround_days: 20 }),
      bag(BAG.op, O2, "ultra_premium", "CD-9200-P"),
      bag(BAG.os, O2, "expedited", "CD-9200-S"),
    ],
    cards: [
      card(CARD.a, O1, 1, "CD-9100", { tier: "ultra_premium", bag_id: BAG.p }),
      card(CARD.b, O1, 2, "CD-9100", { tier: "ultra_premium", bag_id: BAG.p }),
      card(CARD.cg, O1, 3, "CD-9100", { tier: "premium", bag_id: BAG.g }),
      card(CARD.d, O1, 4, "CD-9100", { received_at: null, received_by: null, awaiting_arrival: true }),
      card(CARD.e, O2, 1, "CD-9200", { bag_id: BAG.op }),
      card(CARD.f, O2, 2, "CD-9200", { bag_id: BAG.op }),
      card(CARD.s, O2, 3, "CD-9200", { tier: "expedited", bag_id: BAG.os }),
      card(CARD.h, O2, 4, "CD-9200", { tier: "prep", received_at: null, received_by: null, awaiting_arrival: true }),
    ],
    order_events: [{
      id: id("0e000000", 1), order_id: O1, event_type: "stage_update", description: `Stage: Humidor [card:${CARD.a}]`,
      metadata: { card_id: CARD.a, stage: "Humidor", round: 1 }, is_customer_visible: true, created_at: "2026-11-17T15:00:00+00:00",
    }],
    restoration_settings: Object.entries(TURNAROUNDS).filter(([t]) => t !== "prep").map(([tier, days]) => ({
      tier, display_name: { regular: "Bronze", expedited: "Silver", premium: "Gold", ultra_premium: "Platinum", elite: "Diamond", fast_pass: "Fast Pass" }[tier], turnaround_max_days: days,
    })),
    store_config: [],
    business_holidays: [...HOLIDAYS].map((day) => ({ day, name: "Holiday" })),
    bag_shipments: [],
    locations: [
      { id: PLACE.clamp, code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, stage: "Clamp Work", capacity: 1, sort: 7, active: true, created_at: "2026-11-01T00:00:00Z" },
      { id: id("10c00000", 2), code: "LOC-SHIP", name: "Shipping", kind: "shipping", station: null, serial: null, stage: null, sort: 1000, active: true, created_at: "2026-11-01T00:00:00Z" },
    ],
  };
}

const table = (t: string) => mock.store.table(t);
const cardRow = (cid: string) => table("cards").find((r) => r.id === cid)!;
const bagByCode = (code: string) => table("tier_bags").find((r) => r.bag_code === code);
const tierEvents = () => table("order_events").filter((e) => e.event_type === "tier_changed");
const snapshot = () => JSON.stringify(["cards", "tier_bags", "order_events", "orders", "locations"].map((t) => table(t)));
const ok = (r: TierChangeResult) => { assert.ok(r.ok, JSON.stringify(r)); return r; };
const by = "gavin";

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
});
beforeEach(() => mock.store.load({ tables: seed() }));
after(async () => { await mock?.close(); });

test("service: an unbagged card changes tier as before (no move, the old history line)", async () => {
  const r = await changeCardTier(admin, { cardId: CARD.d, tier: "premium", by });
  assert.deepEqual(r, { ok: true });
  assert.equal(cardRow(CARD.d).tier, "premium");
  assert.deepEqual(tierEvents().map((e) => e.description), ["Card CD-9100-4: tier changed from none to Gold by gavin"]);
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.d, tier: "premium", by }), { ok: true }, "the same tier again: nothing");
  assert.equal(tierEvents().length, 1);
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.d, tier: "gold", by }), { ok: false, status: 400, error: "Invalid tier" });
  assert.deepEqual(await changeCardTier(admin, { cardId: "nope", tier: "premium", by }), { ok: false, status: 404, error: "Card not found" });
  assert.deepEqual(await changeCardTier(admin, { cardId: id("0a00000c", 99), tier: "premium", by }), { ok: false, status: 404, error: "Card not found" });
});

test("service: a bagged card asks first (409 moveNeeded, nothing written), then moves into the order's bag of the new tier", async () => {
  const before = snapshot();
  const asked = await changeCardTier(admin, { cardId: CARD.a, tier: "premium", by });
  assert.equal(asked.ok, false);
  assert.ok(!asked.ok && asked.moveNeeded);
  assert.deepEqual(asked.plan, {
    cards: [{ id: CARD.a, name: "Card CD-9100-1", cardCode: "CD-9100-01" }],
    from: [{ bagId: BAG.p, bagCode: "CD-9100-P", tier: "ultra_premium", willBeRemoved: false }],
    to: { bagCode: "CD-9100-G", tier: "premium", tierName: "Gold", isNew: false, dueDate: "2026-12-15" },
  });
  assert.match(asked.error, /^Card CD-9100-1 is in bag CD-9100-P: changing its tier to Gold moves it to bag CD-9100-G \(due Tue Dec 15(, 2026)?\)\.$/);
  assert.equal(snapshot(), before, "nothing written");
  const res = tierChangeResponse(asked);
  assert.equal(res.status, 409);
  assert.deepEqual(Object.keys(await res.json()).sort(), ["error", "moveNeeded", "plan"]);

  const moved = ok(await changeCardTier(admin, { cardId: CARD.a, tier: "premium", confirmMove: true, by }));
  assert.deepEqual(moved.moves, [{
    to: { bagId: BAG.g, bagCode: "CD-9100-G", isNew: false, dueDate: "2026-12-15", place: null },
    from: [{ bagId: BAG.p, bagCode: "CD-9100-P", removed: false }],
    reprint: [BAG.g, BAG.p],
  }]);
  const a = cardRow(CARD.a);
  assert.deepEqual([a.bag_id, a.tier, a.card_code, a.received_at, a.location_id, a.notes, a.completed], [BAG.g, "premium", "CD-9100-01", "2026-11-16T16:00:00+00:00", null, "keep me", false], "only the bag and the tier change");
  assert.equal(table("order_events").filter((e) => e.event_type === "stage_update").length, 1, "steps kept");
  assert.equal(bagByCode("CD-9100-G")!.label_printed_at, null, "the Gold label lists a new card: print it again");
  assert.equal(bagByCode("CD-9100-P")!.label_printed_at, null, "the Platinum label lists a card that left");
  assert.deepEqual(tierEvents().map((e) => [e.description, e.is_customer_visible]), [
    ["Card CD-9100-1: tier changed from Platinum to Gold by gavin; moved from bag CD-9100-P to CD-9100-G (due Tue Dec 15)", false],
  ]);
  assert.deepEqual((tierEvents()[0].metadata as Row).to_bag, { id: BAG.g, code: "CD-9100-G", created: false, due_date: "2026-12-15" });

  // A double tap: nothing left to move
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.a, tier: "premium", confirmMove: true, by }), { ok: true, moves: [] });
  assert.equal(tierEvents().length, 1, "no second line");
});

test("service: the last card of a bag to a tier with no bag: a new bag (next Bag ID, due date), the old bag removed", async () => {
  const first = ok(await changeCardTier(admin, { cardId: CARD.a, tier: "elite", confirmMove: true, by }));
  assert.deepEqual([first.moves?.[0].to.isNew, first.moves?.[0].to.place], [true, "on shelf DUE TUE DEC 1"], "a new bag goes on its due-date shelf");
  assert.ok(table("locations").some((l) => l.code === "LOC-SHELF-20261201" && l.kind === "shelf"), "its shelf slot is made, as a receipt does");
  const r = ok(await changeCardTier(admin, { cardId: CARD.b, tier: "elite", confirmMove: true, by }));
  const d = bagByCode("CD-9100-D")!;
  assert.ok(d, "Diamond bag made");
  assert.deepEqual(r.moves, [{
    to: { bagId: d.id, bagCode: "CD-9100-D", isNew: false, dueDate: d.due_date, place: null },
    from: [{ bagId: BAG.p, bagCode: "CD-9100-P", removed: true }],
    reprint: [d.id],
  }], "the second card joins the Diamond bag the first made; Platinum is left empty and removed");
  assert.equal(bagByCode("CD-9100-P"), undefined);
  assert.deepEqual(await movedAwayBagCodes(admin, O1), ["CD-9100-P"], "the scan landing's note reads it from the history");
  assert.deepEqual(await movedAwayBagCodes(admin, O2), []);
  const due = addBusinessDays("2026-11-16", 10, HOLIDAYS);
  assert.deepEqual(
    [d.tier, d.batch, d.received_on, d.due_date, d.due_status, d.turnaround_days, d.source, d.created_by, d.label_printed_at ?? null],
    ["elite", 1, "2026-11-16", due, "calculated", 10, "receiving", "gavin", null],
  );
  assert.deepEqual([cardRow(CARD.a).bag_id, cardRow(CARD.b).bag_id], [d.id, d.id]);
  assert.deepEqual(tierEvents().map((e) => e.description), [
    `Card CD-9100-1: tier changed from Platinum to Diamond by gavin; moved from bag CD-9100-P to CD-9100-D (new, ${dueWords(due, "2026-11-28")})`,
    `Card CD-9100-2: tier changed from Platinum to Diamond by gavin; moved from bag CD-9100-P to CD-9100-D (${dueWords(due, "2026-11-28")}); bag CD-9100-P was left empty and removed`,
  ]);
});

test("service: a card out in a holder: its new bag is filed in the Open bags box", async () => {
  cardRow(CARD.a).location_id = PLACE.clamp;
  const r = ok(await changeCardTier(admin, { cardId: CARD.a, tier: "fast_pass", confirmMove: true, by }));
  const box = table("locations").find((l) => l.code === "LOC-OPEN-BAGS");
  assert.ok(box, "the Open bags box was made");
  const f = bagByCode("CD-9100-F")!;
  assert.equal(f.location_id, box.id);
  assert.equal(r.moves![0].to.place, "Open bags box, under R");
  assert.equal(r.moves![0].to.isNew, true);
  assert.equal(cardRow(CARD.a).location_id, PLACE.clamp, "the card stays in its holder");
});

test("service: refusals change nothing", async () => {
  cardRow(CARD.a).completed = true;
  let before = snapshot();
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.a, tier: "premium", confirmMove: true, by }),
    { ok: false, status: 409, error: "Card CD-9100-1 is marked done, so its tier can't change." });
  assert.equal(snapshot(), before);
  table("orders").find((o) => o.id === O1)!.status = "shipped_back";
  before = snapshot();
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.b, tier: "premium", by }),
    { ok: false, status: 409, error: "This order was shipped back already, so its cards can't move to another tier's bag." });
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.d, tier: "regular", by }), { ok: true }, "an unbagged card still changes");
  assert.equal(cardRow(CARD.d).tier, "regular");
});

test("service: return labels: a bag with its label keeps its cards and takes none; one bought meanwhile stops the move", async () => {
  const live = (bagId: string, status: string) => ({
    id: id("0d000000", table("bag_shipments").length + 1), bag_id: bagId, order_id: O1, status, label_url: status === "claimed" ? null : "https://shippo.test/l.pdf",
    order_label: false, claimed_at: "2026-11-27T15:00:00+00:00",
  });
  // Out of the labeled Platinum bag: refused, nothing written
  table("bag_shipments").push(live(BAG.p, "purchased"));
  let before = snapshot();
  assert.deepEqual(await changeCardTier(admin, { cardId: CARD.a, tier: "premium", confirmMove: true, by }),
    { ok: false, status: 409, error: "Bag CD-9100-P already has its return label, so its cards can't move to another tier's bag." });
  assert.equal(snapshot(), before, "nothing written");
  // A failed or replaced label doesn't hold the bag
  table("bag_shipments")[0].status = "replaced";
  Object.assign(table("bag_shipments")[0], { replaced_at: "2026-11-28T15:00:00+00:00", replaced_reason: "came_back" });
  // Into the Gold bag that shipped: a new Gold bag instead
  table("bag_shipments").push(live(BAG.g, "shipped"));
  const asked = await changeCardTier(admin, { cardId: CARD.a, tier: "premium", by });
  assert.ok(!asked.ok && asked.moveNeeded);
  if (asked.ok || !asked.moveNeeded) return;
  assert.deepEqual([asked.plan.to.bagCode, asked.plan.to.isNew, asked.plan.to.passedOver], ["CD-9100-G2", true, ["CD-9100-G"]]);
  assert.match(asked.error, /Bag CD-9100-G has its return label already, so no card goes in it\.$/);
  const moved = ok(await changeCardTier(admin, { cardId: CARD.a, tier: "premium", confirmMove: true, by }));
  assert.equal(moved.moves?.[0].to.bagCode, "CD-9100-G2");
  assert.equal(cardRow(CARD.a).bag_id, bagByCode("CD-9100-G2")!.id);
  assert.deepEqual(table("cards").filter((x) => x.bag_id === BAG.g).map((x) => x.id), [CARD.cg], "the shipped bag kept its card and took none");

  // A label bought between the plan and the move: the move stops, nothing written
  mock.store.load({ tables: seed() });
  const racing = createClient(mock.url, "service-role-test-key", {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        // The second read of the labels (executeMove's) sees the label bought meanwhile
        if (url.includes("/rest/v1/bag_shipments") && (init?.method ?? "GET") === "GET") {
          racingReads++;
          if (racingReads === 2) table("bag_shipments").push(live(BAG.p, "claimed"));
        }
        return fetch(input, init);
      }) as typeof fetch,
    },
  });
  let racingReads = 0;
  before = snapshot();
  assert.deepEqual(await changeCardTier(racing, { cardId: CARD.a, tier: "premium", confirmMove: true, by }),
    { ok: false, status: 409, error: "Bag CD-9100-P's return label is being bought right now, so its cards can't move to another tier's bag." });
  assert.equal(snapshot(), before, "nothing moved");
  // Into: the Gold bag got its label meanwhile
  mock.store.load({ tables: seed() });
  racingReads = 0;
  const intoRace = createClient(mock.url, "service-role-test-key", {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/rest/v1/bag_shipments") && (init?.method ?? "GET") === "GET" && ++racingReads === 2) table("bag_shipments").push(live(BAG.g, "purchased"));
        return fetch(input, init);
      }) as typeof fetch,
    },
  });
  before = snapshot();
  assert.deepEqual(await changeCardTier(intoRace, { cardId: CARD.a, tier: "premium", confirmMove: true, by }),
    { ok: false, status: 409, error: "Bag CD-9100-G got its return label meanwhile, so no card can go in it. Change the tier again: the card then goes in another bag." });
  assert.equal(snapshot(), before, "nothing moved");
});

test("service: an order's tier moves its following bagged cards into one bag; others keep theirs", async () => {
  const asked = await changeOrderTier(admin, { orderId: O2, tier: "premium", by });
  assert.ok(!asked.ok && asked.moveNeeded, JSON.stringify(asked));
  assert.deepEqual(asked.plan.cards.map((x) => x.cardCode), ["CD-9200-01", "CD-9200-02"]);
  assert.deepEqual(asked.plan.from, [{ bagId: BAG.op, bagCode: "CD-9200-P", tier: "ultra_premium", willBeRemoved: true }]);
  assert.deepEqual(asked.plan.to, { bagCode: "CD-9200-G", tier: "premium", tierName: "Gold", isNew: true, dueDate: addBusinessDays("2026-11-16", 20, HOLIDAYS) });
  assert.match(asked.error, /^2 cards are in bag CD-9200-P: changing the order to Gold moves them to bag CD-9200-G \(new bag, due Tue Dec 15\)\.$/);
  assert.equal(table("orders").find((o) => o.id === O2)!.restoration_tier, "ultra_premium", "nothing written");

  const r = ok(await changeOrderTier(admin, { orderId: O2, tier: "premium", confirmMove: true, by }));
  const g = bagByCode("CD-9200-G")!;
  assert.deepEqual(r.moves?.map((m) => [m.to.bagCode, m.to.isNew, m.from, m.reprint]), [["CD-9200-G", true, [{ bagId: BAG.op, bagCode: "CD-9200-P", removed: true }], [g.id]]]);
  assert.equal(table("orders").find((o) => o.id === O2)!.restoration_tier, "premium");
  assert.deepEqual([cardRow(CARD.e).bag_id, cardRow(CARD.f).bag_id, cardRow(CARD.s).bag_id], [g.id, g.id, BAG.os], "Silver keeps its own tier and bag");
  assert.deepEqual([cardRow(CARD.s).tier, cardRow(CARD.h).tier, cardRow(CARD.e).tier], ["expedited", "prep", null], "a restoration order's prep card keeps prep (its own Prep bag)");
  assert.equal(bagByCode("CD-9200-S")!.label_printed_at, PRINTED, "an untouched bag keeps its label");
  assert.deepEqual(tierEvents().map((e) => e.description), [
    "Tier changed from Platinum to Gold by gavin; 2 cards moved from bag CD-9200-P to CD-9200-G (new, due Tue Dec 15); bag CD-9200-P was left empty and removed",
  ]);
  assert.deepEqual(await changeOrderTier(admin, { orderId: O2, tier: "premium", confirmMove: true, by }), { ok: true, moves: [] }, "repeat");
  assert.equal(tierEvents().length, 1);
  assert.deepEqual(await changeOrderTier(admin, { orderId: id("0b000000", 9), tier: "premium", by }), { ok: false, status: 404, error: "Order not found" });
});

test("service: an order with nothing bagged changes as before", async () => {
  for (const c of table("cards").filter((x) => x.order_id === O2)) c.bag_id = null;
  table("tier_bags").splice(0, table("tier_bags").length, ...table("tier_bags").filter((x) => x.order_id !== O2));
  assert.deepEqual(await changeOrderTier(admin, { orderId: O2, tier: "regular", by }), { ok: true });
  assert.equal(table("orders").find((o) => o.id === O2)!.restoration_tier, "regular");
  assert.deepEqual(tierEvents().map((e) => e.description), ["Tier changed from Platinum to Bronze by gavin"]);
});

test("service: two confirms at once make one bag and move the card once", async () => {
  const [x, y] = await Promise.all([
    changeCardTier(admin, { cardId: CARD.a, tier: "expedited", confirmMove: true, by }),
    changeCardTier(admin, { cardId: CARD.a, tier: "expedited", confirmMove: true, by }),
  ]);
  ok(x); ok(y);
  const s = table("tier_bags").filter((t) => t.order_id === O1 && t.tier === "expedited");
  assert.equal(s.length, 1, `one Silver bag: ${s.map((t) => t.bag_code).join(", ")}`);
  assert.equal(cardRow(CARD.a).bag_id, s[0].id);
  assert.equal(cardRow(CARD.a).tier, "expedited");
  const all = [x, y].flatMap((r) => (r.ok ? r.moves ?? [] : []));
  assert.equal(all.length, 1, "one of them moved it, the other found nothing left");
  // Each line says what its own request did (the tier, the move): never the move twice
  const lines = tierEvents().map((e) => e.description as string);
  assert.ok(lines.length >= 1 && lines.length <= 2, lines.join(" | "));
  assert.equal(lines.filter((l) => /moved from bag CD-9100-P to CD-9100-S/.test(l)).length, 1, lines.join(" | "));
  assert.equal(lines.filter((l) => /tier changed from Platinum to Silver/.test(l)).length, 1, lines.join(" | "));
});

test("service: a card left in a bag of another tier (a paid upgrade moved its tier) moves when asked, the tier kept", async () => {
  cardRow(CARD.b).tier = "premium";
  const r = await changeCardTier(admin, { cardId: CARD.b, tier: "premium", by });
  assert.ok(!r.ok && r.moveNeeded, "the same tier, but in the Platinum bag: offer the move");
  ok(await changeCardTier(admin, { cardId: CARD.b, tier: "premium", confirmMove: true, by }));
  assert.equal(cardRow(CARD.b).bag_id, BAG.g);
  assert.deepEqual(tierEvents().map((e) => e.description), ["Card CD-9100-2: moved from bag CD-9100-P to CD-9100-G (due Tue Dec 15) to match its Gold tier, by gavin"]);
});
