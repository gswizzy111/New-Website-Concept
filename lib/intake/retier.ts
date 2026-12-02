import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { RESTORATION_TIERS } from "@/lib/restoration-tiers";
import { nyToday } from "@/lib/intake/business-days";
import { DNG_TIER, DNG_TIER_NAME } from "@/lib/intake/codes";
import { loadTierNames } from "@/lib/intake/data";
import { BAG_COLUMNS, loadHolidays, loadTurnarounds } from "@/lib/intake/due-dates";
import { filingLetter } from "@/lib/intake/filing-letter";
import {
  cardLabel, followingTiers, labelLockText, moveNeededText, orderScope, planRetier, retierEventText,
  type MovedWords, type MovePlan, type MoveResult, type RetierBag, type RetierCard, type RetierOrder, type RetierPlan,
} from "@/lib/intake/retier-plan";
import { isMissingShipmentsTable, LIVE_SHIPMENT_STATUSES } from "@/lib/intake/shipping/types";
import { refreshBagCompletion } from "@/lib/intake/stages";
import { missingIntakeSchema } from "@/lib/intake/tier-lock";
import { bagPlacePhrase } from "@/lib/intake/tracking/bag-home";
import { ensureOpenBags } from "@/lib/intake/tracking/bag-places";
import { chunks } from "@/lib/intake/tracking/context";
import { LOCATION_REF_COLUMNS, locationRef } from "@/lib/intake/tracking/places";
import { ensureShelfSlot } from "@/lib/intake/tracking/shelf";
import type { LocationRef, LocationRow } from "@/lib/intake/tracking/types";

/**
 * Changing a tier after the cards were received (owner, Nov 28 2026), server
 * only: the body of PATCH /api/admin/cards/[id]/tier and
 * PATCH /api/admin/orders/[id]/tier. Admin access is checked by the route.
 * The rules are in lib/intake/retier-plan.ts (pure).
 *
 * - Nothing bagged changes tier: the tier changes exactly as before.
 * - Bagged cards would change tier: without `confirmMove` the answer is 409
 *   { moveNeeded: true, plan, error } and nothing is written; with it, the
 *   cards move into the order's bag for the new tier (found or made), the
 *   bags they leave are removed when empty (else their completion is
 *   refreshed), then the tier is saved and one staff-only 'tier_changed'
 *   line is written. Nothing else about the cards changes, no email.
 * - Refusals (409 { error }): the order is cancelled, shipped back,
 *   delivered or refunded; the card is done or refunded (one card); a card
 *   that would move is done (an order).
 *
 * Order of writes: the target bag, then the cards (each only while still in
 * the bag it was read in), then the old bags, then the tier, so a failure
 * never leaves a card in no bag; a repeat finds nothing left to move
 * (`moves: []`). Two at once: the second bag insert hits the unique Bag ID
 * and the change is planned again once.
 */

export type { MovePlan, MoveResult } from "@/lib/intake/retier-plan";

/**
 * The tiers the card switch accepts: prep, the restoration tiers and DO NOT
 * WORK / DNG ('dng': a card-level tier, $0, its own bag X; staff only).
 */
export const TIER_CHANGE_TIERS: readonly string[] = ["prep", ...Object.keys(RESTORATION_TIERS), DNG_TIER];
/**
 * The tiers the ORDER switch accepts: not DO NOT WORK / DNG. An order's
 * restoration_tier is its paid service (prices, tier slots, reports, Stripe
 * upgrades), so DNG is set card by card.
 */
export const ORDER_TIER_CHANGE_TIERS: readonly string[] = TIER_CHANGE_TIERS.filter((t) => t !== DNG_TIER);
/** The order switch's answer to DNG (400). */
export const DNG_ORDER_TIER_TEXT = `${DNG_TIER_NAME} is set card by card: change each card's tier instead.`;

const TIER_LABELS: Readonly<Record<string, string>> = {
  prep: "Prep",
  prep_standard: "Prep",
  [DNG_TIER]: DNG_TIER_NAME,
  ...Object.fromEntries(Object.values(RESTORATION_TIERS).map((t) => [t.id, t.name])),
};
/** The tier as the tier_changed line names it ("Gold", "Prep", "none"). */
export const tierChangeLabel = (tier: string | null | undefined) => (tier ? TIER_LABELS[tier] ?? tier : "none");

export type TierChangeResult =
  | { ok: true; moves?: MoveResult[] }
  | { ok: false; status: 409; moveNeeded: true; plan: MovePlan; error: string }
  | { ok: false; status: number; error: string; moveNeeded?: undefined };

/** The route's answer: { ok: true[, moves] }, or the refusal's body with its status. */
export function tierChangeResponse(r: TierChangeResult): Response {
  if (r.ok) return Response.json(r.moves ? { ok: true, moves: r.moves } : { ok: true });
  if (r.moveNeeded) return Response.json({ moveNeeded: true, plan: r.plan, error: r.error }, { status: 409 });
  return Response.json({ error: r.error }, { status: r.status });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isUnique = (e: { code?: string } | null | undefined) => e?.code === "23505";
class Conflict extends Error {}

type Order = RetierOrder & { customer_name: string | null };
type Context = {
  order: Order;
  cards: RetierCard[];
  bags: RetierBag[];
  places: Map<string, LocationRef>;
  /** Bags with a live return label (bag_shipments): they give and take no card. */
  labels: Map<string, string>;
  tierNames: Record<string, string>;
  turnarounds: Record<string, number | null>;
  holidays: ReadonlySet<string>;
};

const ORDER_COLUMNS = "id, order_number, status, payment_status, restoration_tier, customer_name";
const CARD_COLUMNS = "id, card_name, card_code, card_seq, tier, status, completed, completed_at, bag_id, received_at";

/**
 * Where the cards and bags are (the card tracking columns). Best effort:
 * before that update is applied nothing is anywhere (every card in its bag).
 */
async function loadPlaces(admin: SupabaseClient, orderId: string): Promise<{ cards: Map<string, string | null>; bags: Map<string, string | null>; places: Map<string, LocationRef> }> {
  try {
    const [cards, bags] = await Promise.all([
      fetchAll<{ id: string; location_id: string | null }>((from, to) => admin.from("cards").select("id, location_id").eq("order_id", orderId).order("id").range(from, to)),
      fetchAll<{ id: string; location_id: string | null }>((from, to) => admin.from("tier_bags").select("id, location_id").eq("order_id", orderId).order("id").range(from, to)),
    ]);
    const ids = [...new Set([...cards, ...bags].map((r) => r.location_id).filter((id): id is string => !!id))];
    const rows = (await Promise.all(chunks(ids).map(async (part) => {
      const { data, error } = await admin.from("locations").select(LOCATION_REF_COLUMNS).in("id", part);
      if (error) throw new Error(error.message);
      return (data ?? []) as Pick<LocationRow, "id" | "code" | "name" | "kind" | "station" | "serial" | "stage">[];
    }))).flat();
    return {
      cards: new Map(cards.map((c) => [c.id, c.location_id])),
      bags: new Map(bags.map((b) => [b.id, b.location_id])),
      places: new Map(rows.map((r) => [r.id, locationRef(r)])),
    };
  } catch (e) {
    console.warn("[retier] places not read (every card counts as in its bag):", errText(e));
    return { cards: new Map(), bags: new Map(), places: new Map() };
  }
}

/**
 * The order's bags that have a live return label (bought, being bought,
 * shipped, delivered: "ship each bag when done"), bag id -> status. None
 * before the bag_shipments migration. Throws on a failed read (a move is
 * never planned blind).
 */
export async function loadBagLabels(admin: SupabaseClient, orderId: string): Promise<Map<string, string>> {
  const { data, error } = await admin.from("bag_shipments").select("bag_id, status")
    .eq("order_id", orderId).not("bag_id", "is", null).in("status", [...LIVE_SHIPMENT_STATUSES]);
  if (error) {
    if (isMissingShipmentsTable(error)) return new Map();
    throw new Error(`the bags' return labels couldn't be read (${error.message})`);
  }
  return new Map(((data ?? []) as { bag_id: string; status: string }[]).map((r) => [r.bag_id, r.status]));
}

/** The order's cards, bags, their places, and what a new bag's due date needs. Throws on a failed read. */
async function loadContext(admin: SupabaseClient, order: Order): Promise<Context> {
  const [cards, bags, at, labels, tierNames, turnarounds, holidays] = await Promise.all([
    fetchAll<RetierCard>((from, to) => admin.from("cards").select(CARD_COLUMNS).eq("order_id", order.id).order("id").range(from, to)),
    fetchAll<RetierBag>((from, to) => admin.from("tier_bags").select(BAG_COLUMNS).eq("order_id", order.id).order("id").range(from, to)),
    loadPlaces(admin, order.id),
    loadBagLabels(admin, order.id),
    loadTierNames(admin),
    loadTurnarounds(admin),
    loadHolidays(admin),
  ]);
  return {
    order,
    cards: cards.map((c) => ({ ...c, location_id: at.cards.get(c.id) ?? null })),
    bags: bags.map((b) => ({ ...b, location_id: at.bags.get(b.id) ?? null })),
    places: at.places,
    labels,
    tierNames,
    turnarounds,
    holidays,
  };
}

async function readOrder(admin: SupabaseClient, orderId: string): Promise<{ ok: true; order: Order | null } | { ok: false; error: string }> {
  const { data, error } = await admin.from("orders").select(ORDER_COLUMNS).eq("id", orderId).maybeSingle();
  if (error) return { ok: false, error: error.message };
  return { ok: true, order: (data as Order | null) ?? null };
}

/** A bag this call made that ended up holding no card (a race) is removed. */
async function deleteIfEmpty(admin: SupabaseClient, bagId: string): Promise<boolean> {
  const { count, error } = await admin.from("cards").select("id", { count: "exact", head: true }).eq("bag_id", bagId);
  if (error || count !== 0) return false;
  const { error: delErr } = await admin.from("tier_bags").delete().eq("id", bagId);
  if (delErr) console.error("[retier] empty bag not removed:", delErr.message);
  return !delErr;
}

type Executed =
  | { ok: true; result: MoveResult | null; liveMoved: string[]; removedCodes: string[] }
  | { ok: false; status: number; error: string };

/**
 * Do the move: the target bag (made with its Bag ID, due date and place, or
 * reused), the cards into it (only those still in the bag they were read
 * in), the bags they left (removed when empty, else completion refreshed),
 * the target's completion (a finished bag reopens), and the labels to print
 * again (label_printed_at cleared on the bags whose card list changed).
 * Throws Conflict when another request made the same Bag ID first.
 */
async function executeMove(admin: SupabaseClient, ctx: Context, plan: RetierPlan, by: string | null): Promise<Executed> {
  const t = plan.target;
  const now = new Date().toISOString();

  // 0. A return label bought since the plan was read: that package keeps its cards and takes none
  let labels: Map<string, string>;
  try {
    labels = await loadBagLabels(admin, ctx.order.id);
  } catch (e) {
    return { ok: false, status: 500, error: `Couldn't check the bags' return labels. Nothing was changed. (${errText(e)})` };
  }
  const leaving = plan.view.from.find((f) => labels.has(f.bagId));
  if (leaving) return { ok: false, status: 409, error: labelLockText(leaving.bagCode, labels.get(leaving.bagId)!) };
  if (t.existingId && labels.has(t.existingId)) {
    return { ok: false, status: 409, error: `Bag ${t.code} got its return label meanwhile, so no card can go in it. Change the tier again: the card then goes in another bag.` };
  }
  let openBox: LocationRef | null = null;
  if (t.toOpenBags) {
    try {
      openBox = locationRef(await ensureOpenBags(admin, by));
    } catch (e) {
      console.warn("[retier] Open bags box not found or made (the bag keeps its place):", errText(e));
    }
  }

  // 1. The bag the cards go into
  let targetId = t.existingId;
  const created = !targetId;
  if (!targetId) {
    const { data, error } = await admin.from("tier_bags").insert({
      order_id: ctx.order.id, tier: t.tier, batch: t.batch, bag_code: t.code, received_on: t.receivedOn,
      due_date: t.dueDate, due_status: t.dueStatus, turnaround_days: t.turnaroundDays,
      source: t.source, created_by: by,
      ...(openBox ? { location_id: openBox.id, located_at: now } : {}),
    }).select("id").single();
    if (isUnique(error)) throw new Conflict(`bag ${t.code} taken`);
    if (error || !data) return { ok: false, status: 500, error: `Couldn't make bag ${t.code}. Nothing was changed. (${error?.message ?? "no row"})` };
    targetId = data.id as string;
  }

  // 2. The cards, from each bag only while they are still in it
  const byBag = new Map<string, string[]>();
  for (const m of plan.moving) byBag.set(m.fromBagId, [...(byBag.get(m.fromBagId) ?? []), m.cardId]);
  const moved: string[] = [];
  let failure: string | null = null;
  outer: for (const [fromId, ids] of byBag) {
    for (const part of chunks(ids)) {
      const { data, error } = await admin.from("cards").update({ bag_id: targetId }).in("id", part).eq("bag_id", fromId).select("id");
      if (error) {
        failure = error.message;
        break outer;
      }
      moved.push(...(data ?? []).map((r) => r.id as string));
    }
  }
  if (!moved.length) {
    if (created) await deleteIfEmpty(admin, targetId);
    if (failure) return { ok: false, status: 500, error: `Couldn't move the cards to bag ${t.code}. Nothing was changed. (${failure})` };
    return { ok: true, result: null, liveMoved: [], removedCodes: [] };
  }

  // 3. The bags they left: removed when empty, else kept (their completion is refreshed below)
  const from: MoveResult["from"] = [];
  const kept: string[] = [];
  for (const f of plan.view.from) {
    const { count, error } = await admin.from("cards").select("id", { count: "exact", head: true }).eq("bag_id", f.bagId);
    let removed = false;
    if (!error && count === 0) {
      // A card put in it meanwhile (a receipt) keeps it: the database refuses deleting a bag with cards
      const { error: delErr } = await admin.from("tier_bags").delete().eq("id", f.bagId);
      removed = !delErr;
      if (delErr) console.error("[retier] empty bag not removed:", delErr.message);
    } else if (error) {
      console.error("[retier] old bag not counted:", error.message);
    }
    from.push({ bagId: f.bagId, bagCode: f.bagCode, removed });
    if (!removed) kept.push(f.bagId);
  }

  // 4. Completion (a finished target bag reopens; an old bag may now be finished) and where the target bag is
  await refreshBagCompletion(admin, [targetId, ...kept], by);
  if (!created && openBox) {
    const { error } = await admin.from("tier_bags").update({ location_id: openBox.id, located_at: now })
      .eq("id", targetId).or(`location_id.is.null,location_id.neq.${openBox.id}`);
    if (error) console.warn("[retier] bag not filed in the Open bags box:", error.message);
  }

  // 5. Their labels changed: print them again (the Receiving queue lists bags without a printed label)
  const relabel = [...(created ? [] : [targetId]), ...kept];
  if (relabel.length) {
    const { error } = await admin.from("tier_bags").update({ label_printed_at: null }).in("id", relabel).not("label_printed_at", "is", null);
    if (error) console.warn("[retier] labels not marked to print again:", error.message);
  }

  const letter = filingLetter(ctx.order.customer_name);
  const existing = ctx.bags.find((b) => b.id === targetId);
  let place: string | null = null;
  const filedIn = openBox ?? (existing?.location_id ? ctx.places.get(existing.location_id) ?? null : null);
  if (filedIn) place = bagPlacePhrase(filedIn, letter);
  else if (created && t.dueDate) {
    // A new bag with every card in it goes on its due-date shelf, as a receipt says
    try {
      place = bagPlacePhrase(await ensureShelfSlot(admin, t.dueDate, by), letter);
    } catch (e) {
      console.warn("[retier] shelf slot not made:", errText(e));
    }
  }

  const movedSet = new Set(moved);
  const refunded = new Set(ctx.cards.filter((c) => c.status === "refunded").map((c) => c.id));
  const result: MoveResult = {
    to: { bagId: targetId, bagCode: t.code, isNew: created, dueDate: t.dueDate, place },
    from,
    reprint: [targetId, ...kept],
  };
  if (failure) {
    return { ok: false, status: 500, error: `Moved ${moved.length} of ${plan.moving.length} cards to bag ${t.code}, but the others couldn't move (${failure}). Change the tier again to move the rest.` };
  }
  return {
    ok: true,
    result,
    liveMoved: plan.moving.map((m) => m.cardId).filter((id) => movedSet.has(id) && !refunded.has(id)),
    removedCodes: from.filter((f) => f.removed).map((f) => f.bagCode),
  };
}

type Scope = { kind: "card"; cardId: string } | { kind: "order" };

/**
 * Plan (and with `confirm`, do) the move for the cards whose tier is `tier`
 * after the change. `plan: null`: nothing bagged needs to move.
 */
async function planAndMove(
  admin: SupabaseClient,
  input: { order: Order; scope: Scope; tier: string; from: string | null; confirm: boolean; by: string | null },
): Promise<
  | { ok: true; plan: null }
  | { ok: true; plan: RetierPlan; moved: Extract<Executed, { ok: true }>; cards: RetierCard[] }
  | { ok: false; status: 409; moveNeeded: true; plan: MovePlan; error: string }
  | { ok: false; status: number; error: string }
> {
  for (let attempt = 0; ; attempt++) {
    let ctx: Context;
    try {
      ctx = await loadContext(admin, input.order);
    } catch (e) {
      return { ok: false, status: 500, error: `Couldn't read the order's cards and bags. Nothing was changed. (${errText(e)})` };
    }
    const scope = input.scope.kind === "card" ? [input.scope.cardId] : orderScope(ctx.cards, input.from, input.tier);
    const planned = planRetier({
      kind: input.scope.kind, order: ctx.order, cards: ctx.cards, bags: ctx.bags, places: ctx.places, labels: ctx.labels,
      scope, tier: input.tier, tierNames: ctx.tierNames, turnarounds: ctx.turnarounds, holidays: ctx.holidays,
    });
    if (!planned.ok) return planned;
    if (!planned.plan) return { ok: true, plan: null };
    if (!input.confirm) {
      return { ok: false, status: 409, moveNeeded: true, plan: planned.plan.view, error: moveNeededText(input.scope.kind, planned.plan.view, nyToday()) };
    }
    try {
      const done = await executeMove(admin, ctx, planned.plan, input.by);
      if (!done.ok) return done;
      return { ok: true, plan: planned.plan, moved: done, cards: ctx.cards };
    } catch (e) {
      if (!(e instanceof Conflict)) return { ok: false, status: 500, error: errText(e) };
      if (attempt > 0) return { ok: false, status: 409, error: "Someone else is changing this order's bags right now. Reload and try again." };
    }
  }
}

/** The staff-only tier_changed line (never throws); `by` is the admin (created_by). */
async function logChange(admin: SupabaseClient, row: { orderId: string; description: string; metadata: Record<string, unknown>; by: string | null }) {
  const { error } = await admin.from("order_events").insert({
    order_id: row.orderId,
    event_type: "tier_changed",
    description: row.description,
    metadata: row.metadata,
    is_customer_visible: false,
    created_by: row.by,
  });
  if (error) console.error("[retier] tier change not logged:", error.message);
}

type Moved = { plan: RetierPlan; done: Extract<Executed, { ok: true }>; cards: RetierCard[] };

/** The move part of the tier_changed line (null: nothing moved). */
function movedWords({ plan, done, cards }: Moved): MovedWords | null {
  if (!done.result) return null;
  const one = done.liveMoved.length === 1 ? cards.find((c) => c.id === done.liveMoved[0]) : null;
  return {
    count: done.liveMoved.length,
    name: one ? cardLabel(one) : null,
    fromCodes: plan.view.from.map((f) => f.bagCode),
    removedCodes: done.removedCodes,
    to: { bagCode: done.result.to.bagCode, isNew: done.result.to.isNew, dueDate: done.result.to.dueDate, tier: plan.tier },
  };
}

/** What the tier_changed line's metadata says about the move. */
function moveMetadata({ plan, done: moved }: Moved) {
  if (!moved.result) return {};
  return {
    moved_card_ids: moved.liveMoved,
    to_bag: { id: moved.result.to.bagId, code: moved.result.to.bagCode, created: moved.result.to.isNew, due_date: moved.result.to.dueDate },
    from_bags: moved.result.from.map((f) => ({ id: f.bagId, code: f.bagCode, removed: f.removed })),
    tier_after: plan.tier,
  };
}

/**
 * PATCH /api/admin/cards/[id]/tier: one card's tier (e.g. one card on a prep
 * order to a restoration). Price and payment are left as they are. A card in
 * a bag of another tier moves into the order's bag for the new tier (asks
 * first: `confirmMove`).
 */
export async function changeCardTier(
  admin: SupabaseClient,
  input: { cardId: string; tier: string; confirmMove?: boolean; by: string | null },
): Promise<TierChangeResult> {
  const { tier, by } = input;
  if (!TIER_CHANGE_TIERS.includes(tier)) return { ok: false, status: 400, error: "Invalid tier" };
  if (!UUID.test(input.cardId)) return { ok: false, status: 404, error: "Card not found" };
  const confirm = input.confirmMove === true;

  let read = await admin.from("cards").select("id, order_id, card_name, tier, bag_id").eq("id", input.cardId).maybeSingle();
  if (read.error && missingIntakeSchema(read.error)) {
    // Before the intake update: nothing can be in a bag
    read = await admin.from("cards").select("id, order_id, card_name, tier").eq("id", input.cardId).maybeSingle() as typeof read;
  }
  if (read.error) return { ok: false, status: 500, error: read.error.message };
  const card = read.data as { id: string; order_id: string; card_name: string | null; tier: string | null; bag_id?: string | null } | null;
  if (!card) return { ok: false, status: 404, error: "Card not found" };
  const o = await readOrder(admin, card.order_id);
  if (!o.ok) return { ok: false, status: 500, error: o.error };
  const orderTier = o.order?.restoration_tier ?? null;
  const from = card.tier ?? orderTier;
  const tierChanged = from !== tier;

  let moved: Moved | null = null;
  if (card.bag_id && o.order) {
    const r = await planAndMove(admin, { order: o.order, scope: { kind: "card", cardId: card.id }, tier, from, confirm, by });
    if (!r.ok) return r;
    if (r.plan) moved = { plan: r.plan, done: r.moved, cards: r.cards };
  }
  const movedSomething = !!moved?.done.result;
  if (!tierChanged && !movedSomething) return confirm ? { ok: true, moves: [] } : { ok: true };

  let savedTier = false;
  if (tierChanged) {
    const { data, error } = await admin.from("cards").update({ tier }).eq("id", card.id).or(`tier.is.null,tier.neq.${tier}`).select("id");
    if (error) {
      if (movedSomething) {
        return { ok: false, status: 500, error: `${cardLabel({ card_name: card.card_name, card_code: null })} is in bag ${moved!.done.result!.to.bagCode} now, but its new tier couldn't be saved (${error.message}). Change the tier again to finish.` };
      }
      return { ok: false, status: 500, error: error.message };
    }
    savedTier = !!data?.length;
  }
  if (savedTier || movedSomething) {
    const today = nyToday();
    await logChange(admin, {
      orderId: card.order_id,
      description: retierEventText({
        kind: "card", name: card.card_name, fromLabel: tierChangeLabel(from), toLabel: tierChangeLabel(tier), by,
        tierChanged: savedTier, moved: moved ? movedWords(moved) : null, today,
      }),
      metadata: { card_id: card.id, from, to: tier, by, ...(moved ? moveMetadata(moved) : {}) },
      by,
    });
  }
  if (moved?.done.result) return { ok: true, moves: [moved.done.result] };
  return confirm ? { ok: true, moves: [] } : { ok: true };
}

/**
 * PATCH /api/admin/orders/[id]/tier: the order's tier (e.g. a prep order to
 * a restoration). Price and payment are left as they are. Cards with no tier
 * of their own follow the order, and so do cards carrying the old order tier
 * (a prep order's prep cards under either name: followingTiers); cards given
 * their own different tier keep it, a restoration order's prep cards
 * included (they stay in their Prep bag). Bagged cards
 * that follow move into the order's bag for the new tier (asks first:
 * `confirmMove`).
 */
export async function changeOrderTier(
  admin: SupabaseClient,
  input: { orderId: string; tier: string; confirmMove?: boolean; by: string | null },
): Promise<TierChangeResult> {
  const { tier, by } = input;
  if (tier === DNG_TIER) return { ok: false, status: 400, error: DNG_ORDER_TIER_TEXT };
  if (!ORDER_TIER_CHANGE_TIERS.includes(tier)) return { ok: false, status: 400, error: "Invalid tier" };
  if (!UUID.test(input.orderId)) return { ok: false, status: 404, error: "Order not found" };
  const confirm = input.confirmMove === true;
  const o = await readOrder(admin, input.orderId);
  if (!o.ok) return { ok: false, status: 500, error: o.error };
  if (!o.order) return { ok: false, status: 404, error: "Order not found" };
  const order = o.order;
  const from = order.restoration_tier;
  const tierChanged = from !== tier;

  // Anything bagged at all? (none before the intake update)
  const bagged = await admin.from("cards").select("id").eq("order_id", order.id).not("bag_id", "is", null).limit(1);
  if (bagged.error && !missingIntakeSchema(bagged.error)) return { ok: false, status: 500, error: bagged.error.message };
  let moved: Moved | null = null;
  if (!bagged.error && bagged.data?.length) {
    const r = await planAndMove(admin, { order, scope: { kind: "order" }, tier, from, confirm, by });
    if (!r.ok) return r;
    if (r.plan) moved = { plan: r.plan, done: r.moved, cards: r.cards };
  }
  const movedSomething = !!moved?.done.result;
  if (!tierChanged && !movedSomething) return confirm ? { ok: true, moves: [] } : { ok: true };

  let savedTier = false;
  if (tierChanged) {
    const { data, error } = await admin.from("orders").update({ restoration_tier: tier }).eq("id", order.id)
      .or(`restoration_tier.is.null,restoration_tier.neq.${tier}`).select("id");
    if (error) {
      if (movedSomething) {
        return { ok: false, status: 500, error: `The cards are in bag ${moved!.done.result!.to.bagCode} now, but the order's new tier couldn't be saved (${error.message}). Change the tier again to finish.` };
      }
      return { ok: false, status: 500, error: error.message };
    }
    savedTier = !!data?.length;
    // Cards that carried the old tier (a prep order's prep cards under either name) follow the order; cards
    // given their own different tier keep it, a restoration order's prep cards included (their own Prep bag)
    const cardTiers = followingTiers(from);
    const { error: cardsErr } = cardTiers.length
      ? await admin.from("cards").update({ tier }).eq("order_id", order.id).in("tier", cardTiers)
      : { error: null };
    if (cardsErr) console.error("[retier] cards' tiers not updated with the order:", cardsErr.message);
  }
  if (savedTier || movedSomething) {
    const today = nyToday();
    await logChange(admin, {
      orderId: order.id,
      description: retierEventText({
        kind: "order", fromLabel: tierChangeLabel(from), toLabel: tierChangeLabel(tier), by, tierChanged: savedTier,
        moved: moved ? movedWords(moved) : null, today,
      }),
      metadata: { from, to: tier, by, ...(moved ? moveMetadata(moved) : {}) },
      by,
    });
  }
  if (moved?.done.result) return { ok: true, moves: [moved.done.result] };
  return confirm ? { ok: true, moves: [] } : { ok: true };
}

/**
 * The Bag IDs a tier change emptied and removed on this order (from its
 * tier_changed lines' metadata), for the scan landing's note when an old
 * label of one is scanned. Never throws: [] when they can't be read.
 */
export async function movedAwayBagCodes(admin: SupabaseClient, orderId: string): Promise<string[]> {
  try {
    const rows = await fetchAll<{ id: string; metadata: { from_bags?: { code?: unknown; removed?: unknown }[] } | null }>((from, to) =>
      admin.from("order_events").select("id, metadata").eq("order_id", orderId).eq("event_type", "tier_changed").order("id").range(from, to));
    const codes = rows.flatMap((r) => (Array.isArray(r.metadata?.from_bags) ? r.metadata!.from_bags! : []))
      .filter((b) => b?.removed === true && typeof b.code === "string").map((b) => b.code as string);
    return [...new Set(codes)];
  } catch (e) {
    console.warn("[retier] removed bags not read:", errText(e));
    return [];
  }
}
