import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { isMissingIntakeSchema } from "@/lib/intake/completed";
import { packCodePath, tierDisplayName, tierRank } from "@/lib/intake/codes";
import { chunks } from "@/lib/intake/tracking/context";
import { isMissingShipmentsTable } from "@/lib/intake/shipping/bag-shipments";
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
 * (order page, old site) isn't listed: that label covers it, and the order
 * stays in the whole-order list (it isn't in `orderIdsWithBags`).
 *
 * Ship together (owner, Dec 1 2026): bags that share one label (bag_shipments
 * package_id) are ONE entry (the bag that bought it, `packageBags` the
 * others). A 'together' order (orders.return_ship_mode: the customer asked
 * for one package) lists its bags without a label as one entry once every
 * one of them is finished (or the order is Completed), and nothing while
 * some aren't: its finished bags wait for the others.
 *
 * Never throws: a failed read is `error` (list whole orders as before).
 * Before the bag_shipments migration `ready` is false and nothing is listed
 * per bag; before 20261201_ship_together.sql every bag is its own entry, as
 * before. Reads only; paged (lib/fetch-all.ts) and chunked.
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

export async function loadShipQueueBags(admin: SupabaseClient, deps: { now?: () => Date } = {}): Promise<ShipQueue> {
  const now = deps.now?.() ?? new Date();
  const none = (error: string | null, ready = false): ShipQueue => ({ ready, bags: [], orderIdsWithBags: new Set(), error });

  // The columns of 20261201_ship_together.sql, until a read says they aren't there yet
  let orderColumns = ORDER_COLUMNS_MODE;
  let shipmentColumns = SHIPMENT_COLUMNS_PACKAGE;
  /** One read, again without the ship-together columns when they aren't in the database yet. */
  async function withFallback<T>(read: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await read();
      } catch (e) {
        const message = errText(e);
        if (attempt < 2 && isMissingShipModeColumn({ message }) && orderColumns !== ORDER_COLUMNS) {
          orderColumns = ORDER_COLUMNS;
          continue;
        }
        if (attempt < 2 && isMissingPackageColumn({ message }) && shipmentColumns !== SHIPMENT_COLUMNS) {
          shipmentColumns = SHIPMENT_COLUMNS;
          continue;
        }
        throw e;
      }
    }
  }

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
  const others = [...new Set(unsent.map((s) => s.order_id).filter((id) => !inShopIds.has(id)))];

  let orders: OrderRow[];
  let bags: BagRow[];
  try {
    const extra = await withFallback(() => inChunks(others, async (part) => {
      const { data, error } = await admin.from("orders").select(orderColumns).in("id", part);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as OrderRow[];
    }));
    orders = [...inShop, ...extra]
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    if (orders.length === 0) return none(null, true);
    bags = await inChunks(orders.map((o) => o.id), (part) => fetchAll<BagRow>((from, to) =>
      admin.from("tier_bags").select("id, order_id, bag_code, tier, batch").in("order_id", part).order("id").range(from, to)));
  } catch (e) {
    const message = errText(e);
    return isMissingIntakeSchema({ message }) ? none(null) : none(message);
  }
  const bagOrderIds = [...new Set(bags.map((b) => b.order_id))];
  if (bagOrderIds.length === 0) return none(null, true);

  let cards: CardRow[];
  let shipments: ShipmentRow[];
  try {
    [cards, shipments] = await Promise.all([
      inChunks(bagOrderIds, (part) => fetchAll<CardRow>((from, to) =>
        admin.from("cards")
          .select("id, order_id, bag_id, card_name, card_set, card_year, card_seq, estimated_value_cents, completed, status, awaiting_arrival, tier")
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

  const out: ShipQueueBag[] = [];
  const orderIdsWithBags = new Set<string>();
  const packagesReady = shipmentColumns === SHIPMENT_COLUMNS_PACKAGE;
  for (const order of orders) {
    const orderBags = bags.filter((b) => b.order_id === order.id);
    if (orderBags.length === 0) continue;
    const orderCards = cards.filter((c) => c.order_id === order.id);
    const own = shipments.filter((s) => s.order_id === order.id);
    const inShopOrder = inShopIds.has(order.id);
    // A label bought for the whole order (order page, old site): it covers every bag
    const wholeOrderLabel = !!order.return_label_url
      && !own.some((s) => s.label_url === order.return_label_url)
      && !own.some((s) => s.order_label && LIVE.includes(s.status));
    if (wholeOrderLabel) continue;
    const { bags: live } = liveBags(orderBags, orderCards);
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
    // Out of the shop (shipped back by hand, delivered, cancelled): only a label still to print or void
    if (!inShopOrder) continue;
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
  return { ready: true, bags: out, orderIdsWithBags, error: null };
}
