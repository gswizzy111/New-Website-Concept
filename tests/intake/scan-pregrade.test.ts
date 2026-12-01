/**
 * Pre-grades on the Scan page and the scan landing (owner, Dec 1 2026: "when
 * I pull up the scan page and scan on an order I need to be able to see if it
 * needs a pregrade"): the pure helper (lib/intake/tracking/pregrade.ts: a
 * card's needed / done, the order-level count of an older order), its words
 * and the view model a bag's or order's list shows at its top, then the
 * reads (GET resolve and search through lib/intake/tracking/resolve.ts, the
 * scan landing's loader) end to end against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs). Nothing is written.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { pregradeCount } from "@/lib/pregrade";
import {
  PREGRADE_BADGE, PREGRADE_DONE_BADGE, cardPregrade, cardsPregradeView, orderPagePath, orderPregrade, pregradeBadgeText, pregradeBannerSub,
  pregradeBannerTitle, pregradeHeadline, pregradeListView, unmarkedPregrades,
} from "@/lib/intake/tracking/pregrade";
import { listOfBag, listOfOrder } from "@/components/intake/scan/scan-flow";
import { buildOpenView } from "@/app/admin/receiving/open/[code]/_lib/view";
import type { TrackBagSummary, TrackCardSummary, TrackOrderPregrade, TrackOrderSummary } from "@/lib/intake/tracking/types";

// ─── The pure helper ────────────────────────────────────────────────────

test("a card's pre-grade: needed when paid for and not done, done once submitted (with its result), else none", () => {
  assert.deepEqual(cardPregrade({ pregrade_selected: true }), { status: "needed", result: null });
  assert.deepEqual(cardPregrade({ pregrade_selected: true, pregrade_submitted_at: null, pregrade_result: null, status: "active" }), { status: "needed", result: null });
  assert.deepEqual(cardPregrade({ pregrade_selected: true, pregrade_submitted_at: "2026-11-30T18:00:00Z", pregrade_result: " 9 " }), { status: "done", result: "9" });
  assert.deepEqual(cardPregrade({ pregrade_selected: true, pregrade_submitted_at: "2026-11-30T18:00:00Z", pregrade_result: "  " }), { status: "done", result: null });
  assert.deepEqual(cardPregrade({ pregrade_selected: false, pregrade_submitted_at: "2026-11-30T18:00:00Z", pregrade_result: "8.5" }), { status: "done", result: "8.5" },
    "submitted counts as done whatever the flag says");
  assert.equal(cardPregrade({ pregrade_selected: false }), null);
  assert.equal(cardPregrade({}), null, "columns not read: none");
  assert.equal(cardPregrade({ pregrade_selected: null, pregrade_submitted_at: null }), null);
  // A refunded card isn't worked on: no PREGRADE; one already submitted still says done
  assert.equal(cardPregrade({ pregrade_selected: true, status: "refunded" }), null);
  assert.deepEqual(cardPregrade({ pregrade_selected: true, status: "refunded", pregrade_submitted_at: "2026-11-30T18:00:00Z", pregrade_result: "7" }), { status: "done", result: "7" });
});

test("an order's pre-grades count as the order page counts them (lib/pregrade.ts pregradeCount), plus the cards marked", () => {
  const flagged = (done = false) => ({ pregrade_selected: true, pregrade_submitted_at: done ? "2026-11-30T18:00:00Z" : null });
  const none = { pregrade_selected: false, pregrade_submitted_at: null };
  const cases: [number, ReturnType<typeof flagged>[]][] = [
    [0, []], [0, [none, none]], [3, [none, none]], [2, [flagged(), flagged(true), none]], [1, [flagged(), flagged()]], [0, [flagged(true)]], [3, [flagged(true)]],
  ];
  for (const [paid, cards] of cases) {
    const got = orderPregrade(paid, cards);
    const want = pregradeCount(paid, cards);
    if (want.owed === 0) assert.equal(got, null, `paid ${paid}: none`);
    else assert.deepEqual(got, { ...want, marked: cards.filter((c) => c.pregrade_selected).length }, `paid ${paid}`);
  }
  // An older order: only the count on its service line, no card flagged
  assert.deepEqual(orderPregrade(3, [none, none, none, none]), { owed: 3, marked: 0, done: 0 });
  assert.equal(unmarkedPregrades({ owed: 3, marked: 0, done: 0 }), 3);
  assert.equal(unmarkedPregrades({ owed: 3, marked: 1, done: 1 }), 2);
  assert.equal(unmarkedPregrades({ owed: 2, marked: 2, done: 0 }), 0);
  assert.equal(unmarkedPregrades(null), 0);
  assert.equal(orderPregrade(Number.NaN, [none]), null, "a broken quantity counts as none");
});

// ─── Words and the view model ───────────────────────────────────────────

test("the words: PREGRADE, Pregrade done (· its result), the heading's line, the order-level banner", () => {
  assert.equal(PREGRADE_BADGE, "PREGRADE");
  assert.equal(pregradeBadgeText({ status: "needed", result: null }), "PREGRADE");
  assert.equal(pregradeBadgeText({ status: "done", result: "9" }), "Pregrade done · 9");
  assert.equal(pregradeBadgeText({ status: "done", result: null }), PREGRADE_DONE_BADGE);
  assert.equal(PREGRADE_DONE_BADGE, "Pregrade done");
  assert.equal(pregradeBadgeText(null), null);
  assert.equal(pregradeBadgeText(undefined), null);

  assert.equal(pregradeHeadline(2, 0), "2 cards need a pregrade");
  assert.equal(pregradeHeadline(1, 0), "1 card needs a pregrade");
  assert.equal(pregradeHeadline(1, 2), "1 card needs a pregrade · 2 done");
  assert.equal(pregradeHeadline(0, 2), "Pregrade done on 2 cards");
  assert.equal(pregradeHeadline(0, 1), "Pregrade done on 1 card");
  assert.equal(pregradeHeadline(0, 0), null);

  assert.equal(pregradeBannerTitle(3), "This order paid for 3 pre-grades: check which cards.");
  assert.equal(pregradeBannerTitle(1), "This order paid for 1 pre-grade: check which cards.");
  assert.equal(pregradeBannerSub({ owed: 3, marked: 0, done: 0 }), null);
  assert.equal(pregradeBannerSub({ owed: 3, marked: 1, done: 0 }), "Marked on 1 card so far.");
  assert.equal(pregradeBannerSub({ owed: 3, marked: 2, done: 1 }), "1 of 3 done. Marked on 2 cards so far.");
  assert.equal(orderPagePath("o 1"), "/admin/orders/o%201");
});

const NEEDED = { status: "needed", result: null } as const;
const DONE9 = { status: "done", result: "9" } as const;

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

function bag(id: string, code: string, cards: TrackCardSummary[]): TrackBagSummary {
  return {
    id, code, tier: "premium", tierName: "Gold", orderId: "order-1", orderNumber: "CD-2549", customer: "Maria Reyes",
    dueDate: "2026-12-07", cardCount: cards.length, doneCount: 0, complete: false, location: null, locatedAt: null, photosUrl: "/p", cards,
  };
}

test("the view model: a bag's or order's list counts its cards that need a pregrade and the done ones; an older order gets the banner", () => {
  const order: TrackOrderPregrade = { owed: 3, marked: 3, done: 1 };
  const cards = [
    card(1, { pregrade: NEEDED, orderPregrade: order }),
    card(2, { pregrade: DONE9, orderPregrade: order }),
    card(3, { pregrade: null, orderPregrade: order }),
    card(4, { pregrade: NEEDED, orderPregrade: order }),
  ];
  assert.deepEqual(cardsPregradeView(cards), { needed: 2, done: 1, headline: "2 cards need a pregrade · 1 done", banner: null });
  // Every one done
  assert.deepEqual(cardsPregradeView([card(2, { pregrade: DONE9, orderPregrade: { owed: 1, marked: 1, done: 1 } })]).headline, "Pregrade done on 1 card");
  // No pre-grade at all, or answers without the fields (older ones): nothing
  assert.deepEqual(cardsPregradeView([card(1, { pregrade: null, orderPregrade: null }), card(2)]), { needed: 0, done: 0, headline: null, banner: null });
  assert.deepEqual(cardsPregradeView([]), { needed: 0, done: 0, headline: null, banner: null });

  // An older order: paid for 3, no card marked: the banner (with the order page's link), no headline
  const older: TrackOrderPregrade = { owed: 3, marked: 0, done: 0 };
  assert.deepEqual(cardsPregradeView([card(1, { pregrade: null, orderPregrade: older }), card(2, { pregrade: null, orderPregrade: older })]), {
    needed: 0, done: 0, headline: null,
    banner: { title: "This order paid for 3 pre-grades: check which cards.", sub: null, orderId: "order-1" },
  });
  // Partly marked: the marked cards count, and the banner says how many are done and marked
  const partly: TrackOrderPregrade = { owed: 3, marked: 2, done: 1 };
  assert.deepEqual(cardsPregradeView([card(1, { pregrade: NEEDED, orderPregrade: partly }), card(2, { pregrade: DONE9, orderPregrade: partly }), card(3, { pregrade: null, orderPregrade: partly })]), {
    needed: 1, done: 1, headline: "1 card needs a pregrade · 1 done",
    banner: { title: "This order paid for 3 pre-grades: check which cards.", sub: "1 of 3 done. Marked on 2 cards so far.", orderId: "order-1" },
  });
  // pregradeListView takes the order directly (the scan landing)
  assert.deepEqual(pregradeListView([{ pregrade: null }], older, "o-9").banner?.orderId, "o-9");
  assert.equal(pregradeListView([{ pregrade: null }], older).banner?.orderId, null);
});

test("the Scan page's lists: a bag's counts only its own cards; an order's every card, its banner once", () => {
  const order: TrackOrderPregrade = { owed: 4, marked: 2, done: 0 };
  const gold = bag("bag-1", "CD-2549-G", [card(1, { pregrade: NEEDED, orderPregrade: order }), card(2, { pregrade: null, orderPregrade: order })]);
  const plat = bag("bag-2", "CD-2549-P", [card(3, { bagId: "bag-2", pregrade: NEEDED, orderPregrade: order })]);
  const bagView = cardsPregradeView(listOfBag(gold).cards);
  assert.equal(bagView.headline, "1 card needs a pregrade");
  assert.equal(bagView.banner?.title, "This order paid for 4 pre-grades: check which cards.", "the bag's order still has 2 not marked on a card");
  const ord: TrackOrderSummary = { id: "order-1", orderNumber: "CD-2549", customer: "Maria Reyes", status: "in_progress", bags: [plat, gold], looseCards: [], photosUrl: "/p" };
  const orderView = cardsPregradeView(listOfOrder(ord).cards);
  assert.equal(orderView.headline, "2 cards need a pregrade");
  assert.equal(orderView.banner?.sub, "Marked on 2 cards so far.");
});

// ─── The reads, against the in-memory database ─────────────────────────

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let admin: SupabaseClient;
let resolve: typeof import("@/lib/intake/tracking/resolve");
let load: typeof import("@/app/admin/receiving/open/[code]/_lib/load");

const NEW = "00000000-0000-4000-8000-0000000ff001";   // paid for 2 at checkout, cards flagged
const OLD = "00000000-0000-4000-8000-0000000ff002";   // an older order: only the count (prep: pre_grade_assessment x3)
const NONE = "00000000-0000-4000-8000-0000000ff003";  // no pre-grade
const BAG = (o: string) => o.replace("ff00", "ffb0");
const C = (o: string, n: number) => `${o.slice(0, -4)}c${o.slice(-1)}${String(n).padStart(2, "0")}`;
const CLAMP_ID = "00000000-0000-4000-8000-0000000fff07";
const NUM: Record<string, string> = { [NEW]: "CD-7001", [OLD]: "CD-7002", [NONE]: "CD-7003" };

const cardRow = (o: string, n: number, over: Row = {}): Row => ({
  id: C(o, n), order_id: o, card_name: `Charizard ${n}`, card_set: "Base Set", card_year: "1999", card_number: `${n}/102`,
  variation: null, notes: null, known_defects: null, estimated_value_cents: null, photo_urls: [], catalog_image_url: null,
  tier: null, status: "active", completed: false, completed_at: null, current_round: 1, created_at: "2026-11-23T19:00:00.000000+00:00",
  card_seq: n, card_code: `${NUM[o]}-${String(n).padStart(2, "0")}`, bag_id: BAG(o), received_at: "2026-11-23T19:30:00+00:00",
  received_by: "gavin", awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, refunded_cents: 0,
  service_ids: [], slab_removal_selected: false, pregrade_selected: false, pregrade_result: null, pregrade_notes: null,
  pregrade_submitted_at: null, pregrade_submitted_by: null, ...over,
});
const orderRow = (id: string, name: string): Row => ({
  id, order_number: NUM[id], customer_name: name, customer_email: "pat@example.com", customer_phone: null,
  status: "in_progress", payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship",
  customer_notes: null, internal_notes: null, created_at: "2026-11-23T19:00:00+00:00", updated_at: "2026-11-23T19:00:00+00:00",
});
const bagRow = (o: string): Row => ({
  id: BAG(o), order_id: o, tier: "premium", batch: 1, bag_code: `${NUM[o]}-G`, received_on: "2026-11-16", due_date: "2026-12-07",
  due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-23T19:30:00+00:00",
});

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [orderRow(NEW, "Pat Collector"), orderRow(OLD, "Sam Older"), orderRow(NONE, "Lee Plain")],
      order_services: [
        { id: "00000000-0000-4000-8000-0000000ffa01", order_id: NEW, service_id: "pregrade", quantity: 2, price_cents: 1500 },
        { id: "00000000-0000-4000-8000-0000000ffa02", order_id: OLD, service_id: "pre_grade_assessment", quantity: 3, price_cents: 1500 },
        { id: "00000000-0000-4000-8000-0000000ffa03", order_id: NONE, service_id: "restoration", quantity: 2, price_cents: 5000 },
      ],
      tier_bags: [bagRow(NEW), bagRow(OLD), bagRow(NONE)],
      cards: [
        cardRow(NEW, 1, { pregrade_selected: true }),
        cardRow(NEW, 2, { pregrade_selected: true, pregrade_result: "9", pregrade_notes: "Clean corners", pregrade_submitted_at: "2026-11-30T18:00:00+00:00", pregrade_submitted_by: "gavin" }),
        cardRow(NEW, 3),
        cardRow(NEW, 4, { pregrade_selected: false, location_id: CLAMP_ID, located_at: "2026-11-30T18:00:00+00:00" }),
        cardRow(OLD, 1), cardRow(OLD, 2),
        cardRow(NONE, 1), cardRow(NONE, 2),
      ],
      order_events: [{
        id: "00000000-0000-4000-8000-0000000ffe01", order_id: NEW, event_type: "pregrade_submitted", description: "Pre-grade submitted for Charizard 2",
        metadata: { card_id: C(NEW, 2) }, is_customer_visible: true, created_at: "2026-11-30T18:00:00+00:00",
      }],
      locations: [
        { id: "00000000-0000-4000-8000-0000000fff01", code: "LOC-DONE", name: "Done", kind: "done", sort: 900, active: true, created_at: "2026-11-24T00:00:00+00:00" },
        { id: CLAMP_ID, code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, capacity: 1, stage: "Clamp Work", sort: 0, active: true, created_at: "2026-11-24T00:00:00+00:00" },
      ],
      card_moves: [],
      restoration_settings: [{ tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 }],
      business_holidays: [],
    },
  });
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  resolve = await import("@/lib/intake/tracking/resolve");
  load = await import("@/app/admin/receiving/open/[code]/_lib/load");
});

after(async () => {
  await mock?.close();
});

async function resolved(code: string) {
  const r = await resolve.resolveTrackCode(admin, code);
  if (!r.ok) throw new Error(r.error);
  return r.response;
}
const byCode = (cards: readonly TrackCardSummary[]) => Object.fromEntries(cards.map((c) => [c.code, [c.pregrade ?? null, c.orderPregrade ?? null]]));

test("scanning an order or a bag: every card carries its pre-grade and its order's; the list's top says it", async () => {
  const counts = { owed: 2, marked: 2, done: 1 };
  const o = await resolved("CD-7001");
  assert.equal(o.kind, "order");
  const orderCards = o.kind === "order" ? listOfOrder(o.order).cards : [];
  assert.deepEqual(byCode(orderCards), {
    "CD-7001-01": [NEEDED, counts], "CD-7001-02": [DONE9, counts], "CD-7001-03": [null, counts], "CD-7001-04": [null, counts],
  });
  assert.deepEqual(cardsPregradeView(orderCards), { needed: 1, done: 1, headline: "1 card needs a pregrade · 1 done", banner: null });

  const b = await resolved("CD-7001-G");
  assert.equal(b.kind === "bag" && cardsPregradeView(listOfBag(b.bag).cards).headline, "1 card needs a pregrade · 1 done");

  // An older order: only the count (prep's pre_grade_assessment x3), no card flagged: the banner
  const old = await resolved("CD-7002");
  const oldView = old.kind === "order" ? cardsPregradeView(listOfOrder(old.order).cards) : null;
  assert.deepEqual(oldView, { needed: 0, done: 0, headline: null, banner: { title: "This order paid for 3 pre-grades: check which cards.", sub: null, orderId: OLD } });

  // No pre-grade: nothing
  const none = await resolved("CD-7003");
  assert.ok(none.kind === "order");
  assert.deepEqual(byCode(listOfOrder(none.order).cards), { "CD-7003-01": [null, null], "CD-7003-02": [null, null] });
  assert.deepEqual(cardsPregradeView(listOfOrder(none.order).cards), { needed: 0, done: 0, headline: null, banner: null });
});

test("a single card (a typed Card ID, a holder scanned, a search) carries its pre-grade too", async () => {
  const typed = await resolved("CD-7001-01");
  assert.equal(typed.kind === "card" && pregradeBadgeText(typed.card.pregrade), "PREGRADE");
  const done = await resolved("CD-7001-02");
  assert.equal(done.kind === "card" && pregradeBadgeText(done.card.pregrade), "Pregrade done · 9");
  // CLAMP 07 holds card 4 of the paid order: no pre-grade of its own
  const spot = await resolved("LOC-CLAMP-07");
  assert.ok(spot.kind === "location");
  assert.deepEqual(spot.location.cards.map((c) => [c.code, c.pregrade, c.orderPregrade]), [["CD-7001-04", null, { owed: 2, marked: 2, done: 1 }]]);
  const older = await resolved("CD-7002-01");
  assert.ok(older.kind === "card");
  assert.deepEqual([older.card.pregrade, unmarkedPregrades(older.card.orderPregrade)], [null, 3], "its order paid for 3 not marked on a card");
  const found = await resolve.searchCards(admin, "CD-7001-01");
  assert.ok(found.ok);
  assert.deepEqual(found.response.cards.map((c) => [c.code, c.pregrade]), [["CD-7001-01", NEEDED]]);
});

test("the scan landing (a bag or order QR): each card's badge and the top's line or banner", async () => {
  const got = await load.loadOpen(admin, "CD-7001");
  assert.ok(got.ok);
  const view = buildOpenView(got.input, "2026-12-01");
  assert.deepEqual(view.groups.flatMap((g) => g.cards).map((c) => [c.code, pregradeBadgeText(c.pregrade)]), [
    ["CD-7001-01", "PREGRADE"], ["CD-7001-02", "Pregrade done · 9"], ["CD-7001-03", null], ["CD-7001-04", null],
  ]);
  assert.deepEqual(view.header.pregrade, { needed: 1, done: 1, headline: "1 card needs a pregrade · 1 done", banner: null });

  const bagGot = await load.loadOpen(admin, "CD-7001-G");
  assert.ok(bagGot.ok);
  assert.equal(buildOpenView(bagGot.input, "2026-12-01").header.pregrade.headline, "1 card needs a pregrade · 1 done");

  const old = await load.loadOpen(admin, "CD-7002-G");
  assert.ok(old.ok);
  assert.deepEqual(buildOpenView(old.input, "2026-12-01").header.pregrade.banner,
    { title: "This order paid for 3 pre-grades: check which cards.", sub: null, orderId: OLD });

  const none = await load.loadOpen(admin, "CD-7003");
  assert.ok(none.ok);
  assert.deepEqual(buildOpenView(none.input, "2026-12-01").header.pregrade, { needed: 0, done: 0, headline: null, banner: null });
  // An input without pre-grades (older callers): nothing shown
  const bare = { ...none.input };
  delete bare.pregrade;
  assert.deepEqual(buildOpenView(bare, "2026-12-01").header.pregrade, { needed: 0, done: 0, headline: null, banner: null });
});

test("nothing is written by these reads, and reads for other pages carry no pre-grade fields", async () => {
  const before = JSON.stringify(mock.store.table("cards"));
  await resolved("CD-7001");
  await load.loadOpen(admin, "CD-7002");
  assert.equal(JSON.stringify(mock.store.table("cards")), before);
  const { loadOrdersContext } = await import("@/lib/intake/tracking/context");
  const plain = await loadOrdersContext(admin, [NEW]);
  assert.equal(plain.pregrades, undefined);
  const { cardSummary } = await import("@/lib/intake/tracking/summaries");
  const s = cardSummary(plain.cards[0], plain);
  assert.equal("pregrade" in s || "orderPregrade" in s, false);
});
