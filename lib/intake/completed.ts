import { isDngTier } from "@/lib/intake/codes";
import { isNotWorkedOn } from "@/lib/intake/no-work";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/lib/fetch-all";
import { isBagComplete } from "@/lib/intake/stage-plan";
import { refreshBagCompletion } from "@/lib/intake/stages";
import { isMissingShipmentsTable, liveBags } from "@/lib/intake/shipping/types";

/**
 * The Completed section (/admin/receiving/completed) and its alert: tier bags
 * whose every non-refunded card is done (tier_bags.completed_at, set by
 * refreshBagCompletion in lib/intake/stages.ts), and every Completed order
 * that hasn't shipped yet (its bags, finished or not, or the order itself
 * when it has no bags), newest first, with how far the rest of each order
 * is. A bag finishing never completes the order: "Partially completed" is
 * worked out here, never stored, and an admin marks the order completed by
 * hand once every card is done.
 */

export type CompletedCard = {
  id: string;
  card_code: string | null;
  card_seq: number | null;
  card_name: string;
  card_set: string | null;
  card_number: string | null;
  card_year: string | null;
  completed: boolean;
  completed_at: string | null;
  refunded: boolean;
  /** The customer's photo, else a receiving photo, else the catalog picture. */
  photo: string | null;
  photoIsReference: boolean;
};

export type OrderProgress = {
  bagsDone: number;
  bagsTotal: number;
  /** Non-refunded cards of the order, bagged or not. */
  cardsTotal: number;
  cardsDone: number;
  /** Non-refunded cards not in any bag yet (still awaiting arrival or never received). */
  cardsNotInBag: number;
  allCardsDone: boolean;
  /** Every card is done and the order's status is still received / in progress. */
  canMarkCompleted: boolean;
};

export type CompletedBag = {
  /** "bag": a tier bag (id is the bag's). "order": a Completed order with no bags (id is the order's). */
  kind: "bag" | "order";
  id: string;
  bag_code: string | null;
  tier: string | null;
  received_on: string | null;
  due_date: string | null;
  /** When the bag's last card was done (null: a bag of a Completed order that isn't all done, or no bag). */
  completed_at: string | null;
  /** When the order was marked Completed (null: not Completed, or not known). */
  order_completed_at: string | null;
  completion_seen_at: string | null;
  isNew: boolean;
  order: { id: string; order_number: string | null; customer_name: string | null; status: string };
  cards: CompletedCard[];
  /** Non-refunded cards in the bag. */
  cardCount: number;
  progress: OrderProgress;
};

/** The order statuses from which "Mark order completed" is offered. */
const OPEN_STATUSES = ["received", "in_progress"];

/**
 * A bag leaves the Completed section once its order has gone back or ended:
 * Shipped Back, Delivered, or cancelled. A Completed order stays until it
 * ships (Dec 10 2026: "All completed orders that havent been shipped should
 * populate there"), with every bag that goes back, finished or not.
 */
export const SHIPPED_ORDER_STATUSES = ["shipped_back", "delivered", "cancelled"] as const;
const NOT_SHIPPED = `(${SHIPPED_ORDER_STATUSES.join(",")})`;

/**
 * The "New" badge and its count are only for bags of orders still being
 * worked on: a Completed order's bags are listed, never New (the owner,
 * Dec 7 2026: "Take completed bags out of the completed bags section once
 * they have been completed", now only for the alert).
 */
export const FINISHED_ORDER_STATUSES = ["completed", ...SHIPPED_ORDER_STATUSES] as const;
const NOT_FINISHED = `(${FINISHED_ORDER_STATUSES.join(",")})`;

/** How an order is marked Completed on its timeline (lib/order-status.ts, lib/intake/order-autocomplete.ts). */
const COMPLETED_EVENT = "Status updated to: Completed";
const AUTO_COMPLETED_EVENT = "Order completed automatically%";

/**
 * A bag also leaves once it is on its way back on its own: its return label
 * bought, or its tracking entered by hand (bag_shipments), even while the
 * order's other tiers are still being worked on (the owner, Dec 7 2026, of
 * CD-2364's Platinum bag: "If they have already been shipped back or even if
 * shipping info is inputted, do not include them in this").
 */
export const BAG_SENT_STATUSES = ["purchased", "shipped", "delivered"] as const;

/** Which of these bags have a return label bought or tracking entered (none before bag_shipments exists). */
async function sentBagIds(admin: SupabaseClient, ids: readonly string[]): Promise<Set<string>> {
  const sent = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from("bag_shipments").select("bag_id")
      .in("bag_id", ids.slice(i, i + 100)).in("status", [...BAG_SENT_STATUSES]);
    if (error) {
      if (isMissingShipmentsTable(error)) return sent;
      throw new Error(error.message);
    }
    for (const r of (data ?? []) as { bag_id: string | null }[]) if (r.bag_id) sent.add(r.bag_id);
  }
  return sent;
}

/** True when the error means the intake migration hasn't been applied yet. */
export function isMissingIntakeSchema(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  // 42P01 undefined table, 42703 undefined column, PGRST204/205 not in PostgREST's schema cache
  if (["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code ?? "")) return true;
  const m = error.message ?? "";
  return /tier_bags|tier_bag_due_changes|business_holidays|card_seq|card_code|bag_id|received_at|received_by|awaiting_arrival|receiving_photo_urls|completion_seen_at/i.test(m)
    && /does not exist|could not find|schema cache/i.test(m);
}

type BagRow = {
  id: string; order_id: string; bag_code: string; tier: string; received_on: string | null; due_date: string | null;
  completed_at: string | null; completion_seen_at: string | null;
};
type CardRow = {
  id: string; order_id: string; bag_id: string | null; card_code: string | null; card_seq: number | null;
  card_name: string; card_set: string | null; card_number: string | null; card_year: string | null;
  completed: boolean | null; completed_at: string | null; status: string | null; tier?: string | null;
  photo_urls: string[] | null; receiving_photo_urls: string[] | null; catalog_image_url: string | null; created_at: string;
};

function cardPhoto(c: CardRow): { photo: string | null; photoIsReference: boolean } {
  const own = c.photo_urls?.[0] ?? c.receiving_photo_urls?.[0] ?? null;
  if (own) return { photo: own, photoIsReference: false };
  return { photo: c.catalog_image_url ?? null, photoIsReference: !!c.catalog_image_url };
}

/** How far an order is: its bags and cards, done or not. */
export function orderProgress(status: string, bags: (Pick<BagRow, "completed_at"> & { tier?: string })[], cards: Pick<CardRow, "completed" | "status" | "bag_id" | "tier">[]): OrderProgress {
  // Refunded and DO NOT WORK / DNG cards (and DNG bags) aren't worked on
  const live = cards.filter((c) => !isNotWorkedOn(c));
  bags = bags.filter((b) => !isDngTier(b.tier));
  const cardsDone = live.filter((c) => c.completed).length;
  const allCardsDone = live.length > 0 && cardsDone === live.length;
  return {
    bagsDone: bags.filter((b) => b.completed_at).length,
    bagsTotal: bags.length,
    cardsTotal: live.length,
    cardsDone,
    cardsNotInBag: live.filter((c) => !c.bag_id && !c.completed).length,
    allCardsDone,
    canMarkCompleted: allCardsDone && OPEN_STATUSES.includes(status),
  };
}

/** "All cards done" or "Partially completed: 1 of 2 bags done". */
export function progressText(p: OrderProgress): string {
  if (p.allCardsDone) return "All cards done";
  const extra = p.cardsNotInBag > 0 ? ` · ${p.cardsNotInBag} card${p.cardsNotInBag === 1 ? "" : "s"} not received yet` : "";
  return `Partially completed: ${p.bagsDone} of ${p.bagsTotal} bag${p.bagsTotal === 1 ? "" : "s"} done${extra}`;
}

const CARD_COLUMNS =
  "id, order_id, bag_id, card_code, card_seq, card_name, card_set, card_number, card_year, completed, completed_at, status, tier, photo_urls, receiving_photo_urls, catalog_image_url, created_at";

/**
 * Bags whose cards were all ticked done somewhere that doesn't update bags
 * (the old site's order page, the ship trigger) get their completed_at here,
 * through refreshBagCompletion, before the Completed section lists them.
 * Best effort: never fails the page.
 */
async function healOpenBags(admin: SupabaseClient): Promise<void> {
  try {
    const open = await fetchAll<{ id: string }>((from, to) =>
      admin.from("tier_bags").select("id").is("completed_at", null).order("id").range(from, to));
    const done: string[] = [];
    for (let i = 0; i < open.length; i += 100) {
      const ids = open.slice(i, i + 100).map((b) => b.id);
      const cards = await fetchAll<{ id: string; bag_id: string; completed: boolean | null; status: string | null }>((from, to) =>
        admin.from("cards").select("id, bag_id, completed, status, tier").in("bag_id", ids).order("id").range(from, to));
      for (const id of ids) if (isBagComplete(cards.filter((c) => c.bag_id === id))) done.push(id);
    }
    if (done.length) await refreshBagCompletion(admin, done);
  } catch (e) {
    console.warn("[intake] open bags not checked for completion:", e instanceof Error ? e.message : e);
  }
}

type OrderLite = {
  id: string; order_number: string | null; customer_name: string | null; status: string;
  return_label_url: string | null; updated_at: string | null; created_at: string | null;
};

const BAG_COLUMNS = "id, order_id, bag_code, tier, received_on, due_date, completed_at, completion_seen_at";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One read per 100 ids, joined. */
async function inChunks<T>(ids: readonly string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await read(ids.slice(i, i + 100))));
  return out;
}

/** When each of these orders was last marked Completed, by hand or automatically (its timeline). */
async function completedTimes(admin: SupabaseClient, ids: readonly string[]): Promise<Map<string, string>> {
  type Line = { id: string; order_id: string; created_at: string };
  const lines = await inChunks(ids, async (part) => {
    const [byHand, auto] = await Promise.all([
      fetchAll<Line>((from, to) => admin.from("order_events").select("id, order_id, created_at")
        .in("order_id", part).eq("description", COMPLETED_EVENT).order("id").range(from, to)),
      fetchAll<Line>((from, to) => admin.from("order_events").select("id, order_id, created_at")
        .in("order_id", part).ilike("description", AUTO_COMPLETED_EVENT).order("id").range(from, to)),
    ]);
    return [...byHand, ...auto];
  });
  const at = new Map<string, string>();
  for (const l of lines) {
    const prev = at.get(l.order_id);
    if (!prev || Date.parse(l.created_at) > Date.parse(prev)) at.set(l.order_id, l.created_at);
  }
  return at;
}

/**
 * Completed orders whose return label is one for the whole order, not one
 * bag's (bag_shipments): they went back in it (buying one marks the order
 * Shipped Back; this catches one set some other way).
 */
async function wholeLabelOrderIds(admin: SupabaseClient, orders: readonly OrderLite[]): Promise<Set<string>> {
  const labeled = orders.filter((o) => o.return_label_url);
  const out = new Set<string>();
  if (labeled.length === 0) return out;
  type Row = { id: string; order_id: string; label_url: string | null };
  let rows: Row[];
  try {
    rows = await inChunks(labeled.map((o) => o.id), (part) => fetchAll<Row>((from, to) =>
      admin.from("bag_shipments").select("id, order_id, label_url").in("order_id", part).not("bag_id", "is", null).order("id").range(from, to)));
  } catch (e) {
    // Before bag_shipments exists, every return label is the whole order's
    if (!isMissingShipmentsTable({ message: errText(e) })) throw e;
    rows = [];
  }
  for (const o of labeled) if (!rows.some((r) => r.order_id === o.id && r.label_url === o.return_label_url)) out.add(o.id);
  return out;
}

/**
 * What the Completed section lists, newest first (`limit` of them), with
 * each one's cards and its order's progress:
 * - finished bags of orders not shipped yet (SHIPPED_ORDER_STATUSES);
 * - every other bag of a Completed order that goes back (liveBags: not a
 *   fully refunded bag, nor a DO NOT WORK bag that rides with another);
 * - a Completed order with no bags, as itself;
 * leaving out bags on their way back on their own (BAG_SENT_STATUSES) and
 * Completed orders with a whole-order return label. A bag is dated by its
 * last card done, else by when its order was marked Completed.
 * `missingTables` is true when the intake migration isn't applied yet (the
 * page shows a notice instead).
 */
export async function loadCompletedBags(limit = 50): Promise<{
  bags: CompletedBag[];
  hasMore: boolean;
  unseen: number;
  missingTables: boolean;
  error: string | null;
}> {
  const admin = createAdminClient();
  const empty = { bags: [], hasMore: false, unseen: 0 };
  const failed = (e: unknown) => {
    const message = errText(e);
    const missing = isMissingIntakeSchema({ message });
    return { ...empty, missingTables: missing, error: missing ? null : message };
  };
  await healOpenBags(admin);

  type Entry = { kind: "bag"; bag: BagRow; at: string | null } | { kind: "order"; order: OrderLite; at: string | null };
  const entries: Entry[] = [];
  let doneAt: Map<string, string>;
  try {
    const [finished, completedOrders] = await Promise.all([
      fetchAll<BagRow & { orders?: unknown }>((from, to) => admin.from("tier_bags")
        .select(`${BAG_COLUMNS}, orders!inner(status)`)
        .not("completed_at", "is", null)
        .not("orders.status", "in", NOT_SHIPPED)
        .order("id").range(from, to)),
      fetchAll<OrderLite>((from, to) => admin.from("orders")
        .select("id, order_number, customer_name, status, return_label_url, updated_at, created_at")
        .eq("status", "completed").order("id").range(from, to)),
    ]);
    const shipped = await wholeLabelOrderIds(admin, completedOrders);
    const waiting = completedOrders.filter((o) => !shipped.has(o.id));
    const waitingIds = waiting.map((o) => o.id);
    type LiveCard = Pick<CardRow, "id" | "order_id" | "bag_id" | "status" | "tier">;
    const [theirBags, theirCards, times] = await Promise.all([
      inChunks(waitingIds, (part) => fetchAll<BagRow>((from, to) =>
        admin.from("tier_bags").select(BAG_COLUMNS).in("order_id", part).order("id").range(from, to))),
      inChunks(waitingIds, (part) => fetchAll<LiveCard>((from, to) =>
        admin.from("cards").select("id, order_id, bag_id, status, tier").in("order_id", part).order("id").range(from, to))),
      completedTimes(admin, waitingIds),
    ]);
    doneAt = times;
    const orderDoneAt = (o: OrderLite) => doneAt.get(o.id) ?? o.updated_at ?? o.created_at ?? null;
    const waitingById = new Map(waiting.map((o) => [o.id, o]));

    const bagRows = new Map<string, BagRow>();
    for (const b of finished) {
      if (shipped.has(b.order_id)) continue;
      const { orders: _embedded, ...row } = b;
      void _embedded;
      bagRows.set(b.id, row);
    }
    for (const o of waiting) {
      const { bags: goingBack } = liveBags(theirBags.filter((b) => b.order_id === o.id), theirCards.filter((c) => c.order_id === o.id));
      for (const b of goingBack) if (!bagRows.has(b.id)) bagRows.set(b.id, b);
    }
    const sent = await sentBagIds(admin, [...bagRows.keys()]);
    for (const b of bagRows.values()) {
      if (sent.has(b.id)) continue;
      const o = waitingById.get(b.order_id);
      entries.push({ kind: "bag", bag: b, at: b.completed_at ?? (o ? orderDoneAt(o) : null) });
    }
    const withBags = new Set(theirBags.map((b) => b.order_id));
    for (const o of waiting) if (!withBags.has(o.id)) entries.push({ kind: "order", order: o, at: orderDoneAt(o) });
  } catch (e) {
    return failed(e);
  }

  const time = (x: Entry) => (x.at ? Date.parse(x.at) || 0 : 0);
  const entryId = (x: Entry) => (x.kind === "bag" ? x.bag.id : x.order.id);
  entries.sort((a, b) => time(b) - time(a) || entryId(a).localeCompare(entryId(b)));
  const page = entries.slice(0, limit);
  const hasMore = entries.length > limit;
  const unseen = await countUnseenCompletedBags();
  if (page.length === 0) return { bags: [], hasMore: false, unseen, missingTables: false, error: null };

  const orderIds = [...new Set(page.map((x) => (x.kind === "bag" ? x.bag.order_id : x.order.id)))];
  try {
    const [orders, allBags, allCards] = await Promise.all([
      inChunks(orderIds, async (part) => {
        const { data, error } = await admin.from("orders").select("id, order_number, customer_name, status").in("id", part);
        if (error) throw new Error(error.message);
        return (data ?? []) as { id: string; order_number: string | null; customer_name: string | null; status: string }[];
      }),
      inChunks(orderIds, (part) => fetchAll<BagRow>((from, to) =>
        admin.from("tier_bags").select(BAG_COLUMNS).in("order_id", part).order("id").range(from, to))),
      inChunks(orderIds, (part) => fetchAll<CardRow>((from, to) =>
        admin.from("cards").select(CARD_COLUMNS).in("order_id", part).order("id").range(from, to))),
    ]);
    const orderById = new Map(orders.map((o) => [o.id, o]));
    const bySeq = (x: CardRow, y: CardRow) =>
      (x.card_seq ?? 1e9) - (y.card_seq ?? 1e9) || x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id);
    const cardView = (c: CardRow): CompletedCard => ({
      id: c.id,
      card_code: c.card_code,
      card_seq: c.card_seq,
      card_name: c.card_name,
      card_set: c.card_set,
      card_number: c.card_number,
      card_year: c.card_year,
      completed: !!c.completed,
      completed_at: c.completed_at,
      refunded: c.status === "refunded",
      ...cardPhoto(c),
    });

    const bags: CompletedBag[] = page.map((x) => {
      const orderId = x.kind === "bag" ? x.bag.order_id : x.order.id;
      const o = orderById.get(orderId);
      const status = o?.status ?? (x.kind === "order" ? x.order.status : "");
      const orderBags = allBags.filter((b) => b.order_id === orderId);
      const orderCards = allCards.filter((c) => c.order_id === orderId);
      const listed = (x.kind === "bag" ? orderCards.filter((c) => c.bag_id === x.bag.id) : orderCards).sort(bySeq);
      const order = {
        id: orderId,
        order_number: o?.order_number ?? (x.kind === "order" ? x.order.order_number : null),
        customer_name: o?.customer_name ?? (x.kind === "order" ? x.order.customer_name : null),
        status,
      };
      const common = {
        order_completed_at: status === "completed" ? doneAt.get(orderId) ?? null : null,
        order,
        cards: listed.map(cardView),
        cardCount: listed.filter((c) => c.status !== "refunded").length,
        progress: orderProgress(status, orderBags, orderCards),
      };
      if (x.kind === "order") {
        return {
          kind: "order", id: orderId, bag_code: null, tier: null, received_on: null, due_date: null,
          completed_at: null, completion_seen_at: null, isNew: false, ...common,
        };
      }
      const b = x.bag;
      return {
        kind: "bag",
        id: b.id,
        bag_code: b.bag_code,
        tier: b.tier,
        received_on: b.received_on,
        due_date: b.due_date,
        completed_at: b.completed_at,
        completion_seen_at: b.completion_seen_at,
        // New: a bag just finished on an order still being worked on (never a Completed order's)
        isNew: !!b.completed_at && !b.completion_seen_at && !(FINISHED_ORDER_STATUSES as readonly string[]).includes(status),
        ...common,
      };
    });
    return { bags, hasMore, unseen, missingTables: false, error: null };
  } catch (e) {
    return { ...failed(e), unseen };
  }
}

/**
 * Completed bags nobody has dismissed yet (the "New" badge and the admin nav
 * badge), of orders not finished yet and not on their way back (as the
 * section lists them). 0 when the
 * intake tables don't exist yet or the count fails.
 */
export async function countUnseenCompletedBags(): Promise<number> {
  const admin = createAdminClient();
  try {
    const unseen = await fetchAll<{ id: string }>((from, to) => admin
      .from("tier_bags")
      .select("id, orders!inner(status)")
      .not("completed_at", "is", null)
      .is("completion_seen_at", null)
      .not("orders.status", "in", NOT_FINISHED)
      .order("id")
      .range(from, to));
    const sent = await sentBagIds(admin, unseen.map((b) => b.id));
    return unseen.filter((b) => !sent.has(b.id)).length;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!isMissingIntakeSchema({ message })) console.error("[intake] unseen completed bags count failed:", message);
    return 0;
  }
}

/**
 * Dismisses the "bag completed" alert: the given bags, or every completed bag
 * not yet seen. Returns how many were marked.
 */
export async function markCompletedBagsSeen(bagIds?: string[]): Promise<number> {
  let query = createAdminClient()
    .from("tier_bags")
    .update({ completion_seen_at: new Date().toISOString() })
    .not("completed_at", "is", null)
    .is("completion_seen_at", null);
  if (bagIds) {
    if (bagIds.length === 0) return 0;
    query = query.in("id", bagIds);
  }
  const { data, error } = await query.select("id");
  if (error) throw new Error(error.message);
  return (data ?? []).length;
}
