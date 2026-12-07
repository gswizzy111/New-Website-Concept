import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { isMissingIntakeSchema } from "@/lib/intake/completed";
import { packCodePath, tierDisplayName, tierRank } from "@/lib/intake/codes";
import { isRefundedOrder } from "@/lib/intake/refunded-order";
import { chunks } from "@/lib/intake/tracking/context";
import type { TrackBagRow, TrackCardRow } from "@/lib/intake/tracking/summaries";
import { isMissingShipmentsTable, orderLabelBagIds, readOrderLabelTimes } from "@/lib/intake/shipping/bag-shipments";
import {
  CLAIM_STALE_MS, isMissingPackageColumn, isMissingShipModeColumn, isPackageLead, LABEL_ORDER_STATUSES, LIVE_SHIPMENT_STATUSES, liveBags,
  packageKey, returnShipMode, SENT_SHIPMENT_STATUSES, type ReturnShipMode,
} from "@/lib/intake/shipping/types";

/**
 * The bags waiting to ship ("ship each bag when done", owner, Nov 25 2026),
 * for the ship queue: every bag that hasn't left the shop and
 *   - is finished (every card that goes back is done), or
 *   - has a label bought but not marked shipped ('purchased'), or being
 *     bought ('claimed'), whatever the order's status now (a bought label
 *     never drops off the list: print it and Mark shipped, or void it), or
 *   - belongs to a paid order already Completed.
 * Orders in the shop: received, in progress, completed (LABEL_ORDER_STATUSES),
 * paid. A bag of an order whose return label was bought for the whole order
 * (order page, old site) isn't listed when that label took it, and the order
 * stays in the whole-order list (it isn't in `orderIdsWithBags`).
 *
 * A whole-order label takes only the bags finished when it was bought
 * (bag-shipments.ts orderLabelBagIds, the packing page's rule; CD-2383,
 * owner, Dec 7 2026). A bag finished after it is listed like any other
 * (`outsideOrderLabel`), also when that label set the order to Shipped Back
 * or Delivered: finished and with no label of its own, it is "Ready to
 * Ship" (its packing page buys its label and sets the order back to
 * Completed). Such orders are found with one paged read of the paid Shipped
 * Back / Delivered orders with a whole-order label and 2+ bags (their bags,
 * cards and bag labels embedded), judged first with the earliest time the
 * label could have been bought (its record, else the "Return label
 * purchased" lines: read only for orders with no record), so only an order
 * that may have such a bag gets the exact time (readOrderLabelTimes) and
 * the full reads below.
 *
 * Ship together (owner, Dec 1 2026): bags that share one label (bag_shipments
 * package_id) are ONE entry (the bag that bought it, `packageBags` the
 * others). A 'together' order (orders.return_ship_mode: the customer asked
 * for one package) lists its bags without a label as one entry once every
 * one of them is finished (or the order is Completed), and nothing while
 * some aren't: its finished bags wait for the others.
 *
 * Never throws: a failed read is `error` (list whole orders as before); a
 * failed read of the whole-order labels' bags is `error` too, with every
 * other bag still listed (those orders as before: the label takes every
 * bag). Before the bag_shipments migration `ready` is false and nothing is
 * listed per bag; before 20261201_ship_together.sql every bag is its own
 * entry, as before. Reads only; paged (lib/fetch-all.ts) and chunked.
 */

export type ShipQueueCard = {
  id: string; name: string; set: string | null; year: string | null; valueCents: number | null; done: boolean;
  /** The card's bag, when the entry is a package of several bags. */
  bagCode?: string;
};

/** Another bag in the same package as the entry's (one label). */
export type ShipQueuePackageBag = { bagId: string; bagCode: string; tier: string; tierName: string; cardCount: number; doneCount: number };

export type ShipQueueBag = {
  bagId: string;
  bagCode: string;
  tier: string;
  tierName: string;
  /** /admin/receiving/pack/<Bag ID> */
  packHref: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customerName: string | null;
  customerEmail: string | null;
  createdAt: string;
  address: { street1?: string; street2?: string | null; city?: string; state?: string; zip?: string; country?: string } | null;
  /** The cards that go back in this package (refunded left out), in card order (bag by bag for several bags). */
  cards: ShipQueueCard[];
  cardCount: number;
  doneCount: number;
  finished: boolean;
  /** How the customer asked for the cards back ('separate' before the migration). */
  shipMode: ReturnShipMode;
  /**
   * The other bags in this entry's package: they share its label (bought or
   * being bought), or (a 'together' order, no label yet) they ship with it.
   * [] when the bag goes alone.
   */
  packageBags: ShipQueuePackageBag[];
  /**
   * The order has a return label bought for the whole order (order page, old
   * site), but this bag (every bag of the entry) wasn't finished when it was
   * bought, so it isn't in that package and ships with its own label. The
   * order may say Shipped Back or Delivered (`orderStatus`). Absent otherwise.
   */
  outsideOrderLabel?: true;
  /** The bag's label when one is bought and not shipped yet ('purchased'), or being bought ('claimed'). */
  shipment: {
    status: "claimed" | "purchased";
    trackingNumber: string | null;
    labelUrl: string | null;
    claimedAt: string;
    purchasedAt: string | null;
    /** A 'claimed' purchase that never finished (older than 2 minutes): the packing page sorts it out. */
    stale: boolean;
  } | null;
};

export type ShipQueue = {
  ready: boolean;
  bags: ShipQueueBag[];
  /** Orders listed bag by bag here: leave them out of the whole-order list. */
  orderIdsWithBags: Set<string>;
  error: string | null;
};

type OrderRow = {
  id: string; order_number: string; customer_name: string | null; customer_email: string | null; status: string; payment_status: string | null;
  return_label_url: string | null; ship_from_address: ShipQueueBag["address"]; created_at: string;
  /** 20261201_ship_together.sql; absent before it is applied ('separate'). */
  return_ship_mode?: string | null;
};
type BagRow = { id: string; order_id: string; bag_code: string; tier: string; batch: number | null };
type CardRow = {
  id: string; order_id: string; bag_id: string | null; card_name: string | null; card_set: string | null; card_year: string | null;
  card_seq: number | null; estimated_value_cents: number | null; completed: boolean | null; status: string | null; awaiting_arrival: boolean | null;
  /** When it was done: whether its bag went in the whole-order label's package (bought after it). */
  completed_at: string | null;
  /** 'dng': DO NOT WORK / DNG (its bag never ships on its own: liveBags leaves it out). */
  tier: string | null;
};
type ShipmentRow = {
  id: string; bag_id: string; order_id: string; status: string; tracking_number: string | null; label_url: string | null;
  order_label: boolean | null; claimed_at: string; purchased_at: string | null;
  /** 20261201_ship_together.sql; absent before it is applied (each bag its own package). */
  package_id?: string | null;
};

const ORDER_COLUMNS = "id, order_number, customer_name, customer_email, status, payment_status, return_label_url, ship_from_address, created_at";
const ORDER_COLUMNS_MODE = `${ORDER_COLUMNS}, return_ship_mode`;
const SHIPMENT_COLUMNS = "id, bag_id, order_id, status, tracking_number, label_url, order_label, claimed_at, purchased_at";
const SHIPMENT_COLUMNS_PACKAGE = `${SHIPMENT_COLUMNS}, package_id`;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const LIVE = LIVE_SHIPMENT_STATUSES as readonly string[];
const SENT = SENT_SHIPMENT_STATUSES as readonly string[];

async function inChunks<T>(ids: readonly string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  return (await Promise.all(chunks([...new Set(ids)]).map(read))).flat();
}

// ─── Whole-order labels and the bags they took (CD-2383) ─────────────────────

/** Statuses a whole-order label sets: the order went back, but a bag finished after the label may still be here. */
const SENT_BACK = ["shipped_back", "delivered"];
/** The order's timeline line both sites write when the order page buys its label (readOrderLabelTimes reads it too). */
const LABEL_BOUGHT_EVENT = "Return label purchased — %";
/** Orders per page of the Shipped Back / Delivered read (each brings its bags, cards and bag labels). */
const SENT_BACK_PAGE = 200;

type LightBag = Pick<BagRow, "id" | "bag_code" | "tier">;
type LightCard = Pick<CardRow, "id" | "bag_id" | "status" | "completed" | "completed_at" | "tier">;
/** Every bag_shipments row of an order: its bags' labels, and its whole-order label's record (no bag). */
type LabelRow = { bag_id: string | null; status: string; label_url: string | null; order_label: boolean | null; purchased_at: string | null; claimed_at: string | null };
/** A Shipped Back / Delivered order with a whole-order label and a bag, with what says which bags that label took. */
type SentBackRow = OrderRow & { tier_bags: LightBag[] | null; cards: LightCard[] | null; bag_shipments: LabelRow[] | null };
const SENT_BACK_EMBEDS =
  "tier_bags!inner(id, bag_code, tier), cards(id, bag_id, status, completed, completed_at, tier), bag_shipments(bag_id, status, label_url, order_label, purchased_at, claimed_at)";

/**
 * A label bought for the whole order (order page, old site), not a bag's
 * (its bags' rows only): neither a bag's label nor one a bag carries for
 * the order (order_label). Bag labels are refused for the bags it took.
 */
const hasWholeOrderLabel = (
  order: Pick<OrderRow, "return_label_url">,
  bagRows: readonly { label_url: string | null; order_label: boolean | null; status: string }[],
) => !!order.return_label_url
  && !bagRows.some((s) => s.label_url === order.return_label_url)
  && !bagRows.some((s) => s.order_label && LIVE.includes(s.status));

/**
 * The bags the whole-order label took (bag-shipments.ts orderLabelBagIds,
 * the packing page's own rule: those whose every card was done by
 * `boughtAt`), or null when it took every bag. It reads only the bags'
 * id, code and tier and the cards' bag, status, done, done time and tier.
 */
const takenBagIds = (bags: readonly LightBag[], cards: readonly LightCard[], refundedOrder: boolean, boughtAt: string | null) =>
  orderLabelBagIds(bags as unknown as TrackBagRow[], cards as unknown as TrackCardRow[], refundedOrder, boughtAt);

const bagFinished = (cards: readonly LightCard[], bagId: string) => {
  const inBag = cards.filter((c) => c.bag_id === bagId && c.status !== "refunded");
  return inBag.length > 0 && inBag.every((c) => !!c.completed);
};

/**
 * Whether a Shipped Back / Delivered order may have a bag its whole-order
 * label didn't take that is still to ship (finished or with a label being
 * bought, and not shipped). Judged with the EARLIEST time the label could
 * have been bought (its records, else the "Return label purchased" lines in
 * `boughtLines`), which takes the fewest bags: it never says no to an order
 * the exact time (readOrderLabelTimes: the newest record, else the newest
 * line) shows such a bag on. No time known: the label took every bag.
 */
function mayHaveBagOutside(o: SentBackRow, boughtLines: readonly string[]): boolean {
  const bags = o.tier_bags ?? [];
  const cards = o.cards ?? [];
  const rows = o.bag_shipments ?? [];
  const bagRows = rows.filter((s) => s.bag_id);
  if (bags.length < 2 || !hasWholeOrderLabel(o, bagRows) || isRefundedOrder(o, cards)) return false;
  const records = rows.filter((s) => !s.bag_id && s.label_url === o.return_label_url);
  const times = (records.length ? records.flatMap((s) => [s.purchased_at, s.claimed_at]) : boughtLines)
    .map((t) => (t ? Date.parse(t) : NaN))
    .filter((t) => !Number.isNaN(t));
  if (times.length === 0) return false;
  const taken = takenBagIds(bags, cards, false, new Date(Math.min(...times)).toISOString());
  if (!taken) return false;
  return liveBags(bags, cards).bags.some((b) => !taken.includes(b.id)
    && !bagRows.some((s) => s.bag_id === b.id && SENT.includes(s.status))
    && (bagFinished(cards, b.id) || bagRows.some((s) => s.bag_id === b.id && LIVE.includes(s.status))));
}

export async function loadShipQueueBags(admin: SupabaseClient, deps: { now?: () => Date } = {}): Promise<ShipQueue> {
  const now = deps.now?.() ?? new Date();
  const none = (error: string | null, ready = false): ShipQueue => ({ ready, bags: [], orderIdsWithBags: new Set(), error });

  // The columns of 20261201_ship_together.sql, until a read says they aren't there yet
  let orderColumns = ORDER_COLUMNS_MODE;
  let shipmentColumns = SHIPMENT_COLUMNS_PACKAGE;
  /** One read, again without the ship-together columns when they aren't in the database yet. */
  async function withFallback<T>(read: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      // (the columns this try asked for: a read running beside it may have dropped them already)
      const asked = { order: orderColumns, shipment: shipmentColumns };
      try {
        return await read();
      } catch (e) {
        const message = errText(e);
        if (attempt < 2 && isMissingShipModeColumn({ message }) && asked.order !== ORDER_COLUMNS) {
          orderColumns = ORDER_COLUMNS;
          continue;
        }
        if (attempt < 2 && isMissingPackageColumn({ message }) && asked.shipment !== SHIPMENT_COLUMNS) {
          shipmentColumns = SHIPMENT_COLUMNS;
          continue;
        }
        throw e;
      }
    }
  }

  /** A read only some orders' bags depend on failed: the rest are still listed. */
  let problem: string | null = null;
  const fail = (what: string, e: unknown) => {
    const message = errText(e);
    console.error(`[ship queue] ${what}:`, message);
    problem ??= `${what} (${message})`;
  };

  // Shipped Back / Delivered orders with a whole-order label and 2+ bags: a bag finished after that
  // label was bought may still be here (read beside the others; it never holds up the rest of the queue)
  const sentBackRead = withFallback(() => fetchAll<SentBackRow>((from, to) => admin.from("orders").select(`${orderColumns}, ${SENT_BACK_EMBEDS}`)
    .in("status", SENT_BACK).eq("payment_status", "paid").not("return_label_url", "is", null)
    .order("created_at", { ascending: true }).order("id").range(from, to) as unknown as PromiseLike<{ data: SentBackRow[] | null; error: { message: string } | null }>, SENT_BACK_PAGE))
    .then(async (rows) => {
      const multi = rows.filter((o) => (o.tier_bags?.length ?? 0) >= 2);
      // When each label was bought: its record (embedded), else the order's timeline (only orders with no record)
      const noRecord = multi.filter((o) => !(o.bag_shipments ?? []).some((s) => !s.bag_id && s.label_url === o.return_label_url));
      const lines = await inChunks(noRecord.map((o) => o.id), (part) => fetchAll<{ id: string; order_id: string; created_at: string }>((from, to) =>
        admin.from("order_events").select("id, order_id, created_at").in("order_id", part).ilike("description", LABEL_BOUGHT_EVENT)
          .order("id").range(from, to)));
      return multi.filter((o) => mayHaveBagOutside(o, lines.filter((e) => e.order_id === o.id).map((e) => e.created_at)));
    })
    .catch((e: unknown) => {
      const message = errText(e);
      // Before the migrations: nothing per bag anyway (the reads below say so)
      if (!isMissingShipmentsTable({ message }) && !isMissingIntakeSchema({ message })) fail("Shipped orders' bags couldn't be checked", e);
      return [] as SentBackRow[];
    });

  // Paid orders in the shop, and every bag label bought (or being bought) and not shipped, whatever its order's status
  let inShop: OrderRow[];
  let unsent: ShipmentRow[];
  try {
    [inShop, unsent] = await Promise.all([
      withFallback(() => fetchAll<OrderRow>((from, to) => admin.from("orders").select(orderColumns)
        .in("status", [...LABEL_ORDER_STATUSES]).eq("payment_status", "paid")
        .order("created_at", { ascending: true }).order("id").range(from, to) as unknown as PromiseLike<{ data: OrderRow[] | null; error: { message: string } | null }>)),
      withFallback(() => fetchAll<ShipmentRow>((from, to) => admin.from("bag_shipments")
        .select(shipmentColumns)
        .in("status", ["claimed", "purchased"]).not("bag_id", "is", null).order("id").range(from, to) as unknown as PromiseLike<{ data: ShipmentRow[] | null; error: { message: string } | null }>)),
    ]);
  } catch (e) {
    const message = errText(e);
    return isMissingShipmentsTable({ message }) ? none(null) : none(message);
  }
  const inShopIds = new Set(inShop.map((o) => o.id));
  // (the orders that may have a bag outside their whole-order label: their bags, cards and labels are read below)
  const sentBack: OrderRow[] = await sentBackRead;
  const sentBackIds = new Set(sentBack.map((o) => o.id));
  const others = [...new Set(unsent.map((s) => s.order_id).filter((id) => !inShopIds.has(id) && !sentBackIds.has(id)))];

  let orders: OrderRow[];
  let bags: BagRow[];
  try {
    const extra = await withFallback(() => inChunks(others, async (part) => {
      const { data, error } = await admin.from("orders").select(orderColumns).in("id", part);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as OrderRow[];
    }));
    orders = [...inShop, ...extra, ...sentBack]
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    if (orders.length === 0) return none(problem, true);
    bags = await inChunks(orders.map((o) => o.id), (part) => fetchAll<BagRow>((from, to) =>
      admin.from("tier_bags").select("id, order_id, bag_code, tier, batch").in("order_id", part).order("id").range(from, to)));
  } catch (e) {
    const message = errText(e);
    return isMissingIntakeSchema({ message }) ? none(null) : none(message);
  }
  const bagOrderIds = [...new Set(bags.map((b) => b.order_id))];
  if (bagOrderIds.length === 0) return none(problem, true);

  let cards: CardRow[];
  let shipments: ShipmentRow[];
  try {
    [cards, shipments] = await Promise.all([
      inChunks(bagOrderIds, (part) => fetchAll<CardRow>((from, to) =>
        admin.from("cards")
          .select("id, order_id, bag_id, card_name, card_set, card_year, card_seq, estimated_value_cents, completed, completed_at, status, awaiting_arrival, tier")
          .in("order_id", part).order("id").range(from, to))),
      withFallback(() => inChunks(bagOrderIds, (part) => fetchAll<ShipmentRow>((from, to) =>
        admin.from("bag_shipments").select(shipmentColumns)
          .in("order_id", part).not("bag_id", "is", null).order("id").range(from, to) as unknown as PromiseLike<{ data: ShipmentRow[] | null; error: { message: string } | null }>))),
    ]);
  } catch (e) {
    const message = errText(e);
    if (isMissingShipmentsTable({ message })) return none(null);
    return none(isMissingIntakeSchema({ message }) ? null : message);
  }

  // A label bought for the whole order (order page, old site): the bags it took (null: every bag). Its
  // bought time is read only for an order with 2+ bags that go back (one bag always went in it)
  const taken = new Map<string, Set<string> | null>();
  const timed: OrderRow[] = [];
  for (const order of orders) {
    if (!hasWholeOrderLabel(order, shipments.filter((s) => s.order_id === order.id))) continue;
    taken.set(order.id, null);
    const orderCards = cards.filter((c) => c.order_id === order.id);
    if (!isRefundedOrder(order, orderCards) && liveBags(bags.filter((b) => b.order_id === order.id), orderCards).bags.length >= 2) timed.push(order);
  }
  const times = await Promise.all(timed.map((o) => readOrderLabelTimes(admin, o).catch((e: unknown) => {
    fail(`Order ${o.order_number}'s return label couldn't be checked`, e);
    return null;
  })));
  timed.forEach((o, i) => {
    const ids = takenBagIds(bags.filter((b) => b.order_id === o.id), cards.filter((c) => c.order_id === o.id), false, times[i]?.boughtAt ?? null);
    if (ids) taken.set(o.id, new Set(ids));
  });

  const out: ShipQueueBag[] = [];
  const orderIdsWithBags = new Set<string>();
  const packagesReady = shipmentColumns === SHIPMENT_COLUMNS_PACKAGE;
  for (const order of orders) {
    const orderBags = bags.filter((b) => b.order_id === order.id);
    if (orderBags.length === 0) continue;
    const orderCards = cards.filter((c) => c.order_id === order.id);
    const own = shipments.filter((s) => s.order_id === order.id);
    const inShopOrder = inShopIds.has(order.id);
    // A whole-order label that took every bag: none listed. One that took only the bags finished when it
    // was bought: those aren't listed, the others ship with their own labels (`outsideOrderLabel`)
    const inLabel = taken.get(order.id);
    if (inLabel === null) continue;
    const { bags: allLive } = liveBags(orderBags, orderCards);
    const live = inLabel ? allLive.filter((b) => !inLabel.has(b.id)) : allLive;
    if (live.length === 0) continue;
    if (inShopOrder) orderIdsWithBags.add(order.id);
    const shipMode = packagesReady ? returnShipMode(order) : "separate";

    const bagInfo = (bag: BagRow) => {
      const inBag = orderCards
        .filter((c) => c.bag_id === bag.id && c.status !== "refunded")
        .sort((a, b) => (a.card_seq ?? 1e9) - (b.card_seq ?? 1e9) || a.id.localeCompare(b.id));
      const doneCount = inBag.filter((c) => !!c.completed).length;
      return { bag, inBag, doneCount, finished: inBag.length > 0 && doneCount === inBag.length };
    };
    const entry = (lead: ReturnType<typeof bagInfo>, mates: ReturnType<typeof bagInfo>[], s: ShipmentRow | null): ShipQueueBag => {
      const all = [lead, ...mates];
      const several = mates.length > 0;
      return {
        bagId: lead.bag.id,
        bagCode: lead.bag.bag_code,
        tier: lead.bag.tier,
        tierName: tierDisplayName(lead.bag.tier),
        packHref: packCodePath(lead.bag.bag_code),
        orderId: order.id,
        orderNumber: order.order_number,
        orderStatus: order.status,
        customerName: order.customer_name,
        customerEmail: order.customer_email,
        createdAt: order.created_at,
        address: order.ship_from_address ?? null,
        cards: all.flatMap((x) => x.inBag.map((c) => ({
          id: c.id, name: c.card_name ?? "", set: c.card_set, year: c.card_year, valueCents: c.estimated_value_cents, done: !!c.completed,
          ...(several ? { bagCode: x.bag.bag_code } : {}),
        }))),
        cardCount: all.reduce((n, x) => n + x.inBag.length, 0),
        doneCount: all.reduce((n, x) => n + x.doneCount, 0),
        finished: all.every((x) => x.finished),
        shipMode,
        ...(inLabel ? { outsideOrderLabel: true as const } : {}),
        packageBags: mates.map((x) => ({
          bagId: x.bag.id, bagCode: x.bag.bag_code, tier: x.bag.tier, tierName: tierDisplayName(x.bag.tier), cardCount: x.inBag.length, doneCount: x.doneCount,
        })),
        shipment: s
          ? {
              status: s.status === "claimed" ? "claimed" : "purchased",
              trackingNumber: s.tracking_number,
              labelUrl: s.label_url,
              claimedAt: s.claimed_at,
              purchasedAt: s.purchased_at,
              stale: s.status === "claimed" && now.getTime() - Date.parse(s.claimed_at) >= CLAIM_STALE_MS,
            }
          : null,
      };
    };

    const sorted = [...live].sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || (a.batch ?? 1) - (b.batch ?? 1));
    const liveOf = (bagId: string) => own.find((x) => x.bag_id === bagId && LIVE.includes(x.status)) ?? null;
    // Bags with a label bought or being bought, not shipped: one entry per package (its lead first)
    const listed = new Set<string>();
    for (const bag of sorted) {
      const s = liveOf(bag.id);
      if (!s || SENT.includes(s.status) || listed.has(bag.id)) continue;
      // (bags shipped together share package_id; the lead's row bought the label)
      const pkgRows = own.filter((x) => packageKey(x) === packageKey(s) && LIVE.includes(x.status));
      const leadRow = pkgRows.find(isPackageLead) ?? s;
      const leadBag = sorted.find((b) => b.id === leadRow.bag_id) ?? bag;
      const mates = sorted.filter((b) => b.id !== leadBag.id && pkgRows.some((x) => x.bag_id === b.id));
      for (const b of [leadBag, ...mates]) listed.add(b.id);
      out.push(entry(bagInfo(leadBag), mates.map(bagInfo), leadRow));
    }
    // Out of the shop (shipped back by hand, delivered, cancelled): only a label still to print or void,
    // and the bags a whole-order label didn't take, though it set the order to Shipped Back or Delivered
    if (!inShopOrder && !(inLabel && SENT_BACK.includes(order.status))) continue;
    // The bags with no label yet
    const waiting = sorted.filter((b) => !liveOf(b.id)).map(bagInfo);
    const ready = (x: ReturnType<typeof bagInfo>) => x.finished || order.status === "completed";
    if (shipMode === "together") {
      // One package for all of them, once every one is ready; until then they wait for each other
      if (waiting.length && waiting.every(ready)) out.push(entry(waiting[0], waiting.slice(1), null));
      continue;
    }
    for (const x of waiting) if (ready(x)) out.push(entry(x, [], null));
  }
  return { ready: true, bags: out, orderIdsWithBags, error: problem };
}
