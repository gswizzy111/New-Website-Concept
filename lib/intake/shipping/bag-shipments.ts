import "server-only";
import { isPickupOrder, PICKUP_NO_LABEL } from "@/lib/pickup";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { PREVIEW_MESSAGE, PREVIEW_MODE } from "@/lib/preview";
import { setOrderStatus } from "@/lib/order-status";
import { DNG_TIER_NAME, isDngTier, tierDisplayName, tierRank } from "@/lib/intake/codes";
import { chunks, loadOrdersContext, type OrdersContext } from "@/lib/intake/tracking/context";
import { cardOutPhrase, isBackInBag } from "@/lib/intake/tracking/bag-home";
import { isRefundedOrder } from "@/lib/intake/refunded-order";
import { buildShipCheck, TRACK_BAG_COLUMNS, type TrackBagRow } from "@/lib/intake/tracking/summaries";
import type { ShipCheckResponse } from "@/lib/intake/tracking/types";
import {
  findLabelByMetadata, getReturnRates, isInternational, liveShippo, purchaseReturnLabel, returnAddress, returnInsuranceCents,
  type BoughtLabel, type CustomsCard, type ReturnLabelOrder, type ShippoPort,
} from "@/lib/intake/shipping/bag-label";
import { sendReturnShippedEmail } from "@/lib/intake/shipping/shipped-email";
import {
  appendNote, bagCodesText, bagInsuranceFloorCents, bagLabelStatusBlock, cardList, CLAIM_STALE_MS, DNG_BAG_TEXT, dngCarrier, dngShipsAlone, everyBagDelivered, everyBagShipped,
  isMissingPackageColumn, isPackageLead, LABEL_SHIPMENT_STATUSES, labelHistory,
  latestSentShipment, LIVE_SHIPMENT_STATUSES, liveBags, PACKAGE_COLUMNS, packageRowsOf, packageSummaries, REPLACEABLE_SHIPMENT_STATUSES, replaceReasonText, returningBags,
  returnShipMode, SENT_SHIPMENT_STATUSES, SHIP_BACK_FROM, SHIPMENT_COLUMNS, shipmentView, TOGETHER_MIGRATION_ERROR,
  type BagShipmentRow, type BuyBagLabelResponse, type MarkShippedResponse, type OrderBagLabel, type OrderLabelOnBag, type OrderReturnShipping, type PackingNext,
  type PackingResponse, type ReplaceReason, type ReturnShipMode, type ShipTogether, type TogetherBag,
  isListedCarrier, isMissingShipmentsTable, type ManualShipmentResponse,
} from "@/lib/intake/shipping/types";
import { trackingLink } from "@/lib/tracking-carrier";
import { packagesPaidFor } from "@/lib/intake/packing-view";
import { SYSTEM_ACTOR } from "@/lib/event-by";

/**
 * Per-bag return labels: "Ship each bag when done" (the owner, Nov 25 2026).
 * Server only; the routes check full-admin access and pass `by`.
 *
 *   loadPacking     GET  /api/admin/intake/bags/<id>/ship-label  (ship check + the bag's shipment)
 *   buyBagLabel     POST /api/admin/intake/bags/<id>/ship-label  (claim, then buy with Shippo)
 *   markBagShipped  POST /api/admin/intake/bags/<id>/shipped     (shipped email; order shipped back when every bag is)
 *   syncBagDeliveries                                            (sync-delivered: per shipment, then the order)
 *
 * Claim before buying, as the Stripe webhook claims a session: a 'claimed'
 * row (one live row per bag, unique index) is written before Shippo is
 * called, so two taps never buy two labels. Shippo saying no marks the claim
 * 'failed' and a retry works; no answer after the purchase was sent keeps the
 * claim (the label may exist): once it is stale, Shippo's history is read
 * ("Bag <code>" metadata) and a label found there is saved instead of buying
 * another. A label bought but not saved stays on its claim and is saved by
 * the next tap. The order page's whole-order label claims the ORDER (a row
 * with no bag, lib/intake/shipping/order-label.ts): each side checks for the
 * other's claim after writing its own, so the two never both buy.
 *
 * The old site (thecarddoc1.com) reads only the order's single return label:
 * the order's FIRST bag label is written to orders.return_label_url and
 * outbound_* when it is bought (so neither site sells a second whole-order
 * label); orders.tracking_number (the LAST bag's tracking) and the status
 * change when the order is shipped back (every bag with live cards shipped),
 * so the admin order page's "return label detected" auto-ship (both sites)
 * never ships an order with bags still in the shop, and "delivered from
 * orders.tracking_number" (both sites) waits for the last package. Preview
 * mode refuses every write here.
 */

type Deps = { shippo?: ShippoPort; preview?: boolean; now?: () => Date };

export type ServiceAnswer<T> =
  | { ok: true; status: 200; body: T }
  | { ok: false; status: number; body: { error: string } & Record<string, unknown> };

const refuse = (status: number, error: string, extra: Record<string, unknown> = {}): ServiceAnswer<never> =>
  ({ ok: false, status, body: { error, ...extra } });

export const SHIPMENTS_MIGRATION_ERROR =
  "Per-bag labels need the database update supabase/migrations/20261125_bag_shipments.sql, which isn't applied yet. Nothing was bought.";

const ORDER_LABEL_ERROR =
  "This order's return label was already bought on the order page. It covers the whole order, so this bag doesn't need its own.";
/** A whole-order label that took only the bags finished when it was bought: this bag was one of them. */
const IN_ORDER_LABEL_ERROR =
  "This bag already went in the package of the order's return label (bought on the order page), so it doesn't need its own.";

/** After "Mark shipped", the tap that did it may still be emailing and shipping the order back: leave it that long. */
const SHIP_BACK_SETTLE_MS = 60_000;

/** The bag_shipments table isn't in the database (yet). Pure; lives in types.ts so page readers can use it without this module. */
export { isMissingShipmentsTable };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type OrderRow = ReturnLabelOrder & {
  id: string;
  inbound_method?: string | null;
  order_number: string;
  status: string;
  return_label_url: string | null;
  tracking_number: string | null;
  outbound_tracking_number?: string | null;
  outbound_tracking_url?: string | null;
  outbound_carrier?: string | null;
  outbound_service_level?: string | null;
};
type ValueCard = { id: string; bag_id: string | null; status: string | null; card_name: string | null; estimated_value_cents: number | null };

type BagContext = {
  bag: TrackBagRow;
  order: OrderRow;
  ctx: OrdersContext;
  bags: TrackBagRow[];
  shipments: BagShipmentRow[];
  shipmentsReady: boolean;
  /** Bags can share one package (20261201_ship_together.sql applied: bag_shipments.package_id). */
  packagesReady: boolean;
  /** How the customer asked for the cards back (orders.return_ship_mode; 'separate' before the migration). */
  shipMode: ReturnShipMode;
  /**
   * The order is refunded (payment, or every card: isRefundedOrder): its
   * cards still go back, as they are, so its bags may get labels even when it
   * is cancelled (bagLabelStatusBlock, shipCheckBlock's refundedOrder).
   */
  refundedOrder: boolean;
  /** When the order's whole-order label was bought and delivered (readOrderLabelTimes), for which bags went in it. */
  orderLabelTimes: OrderLabelTimes;
};

/** Whether the order is refunded, from its row (payment_status) and every card of it. */
const refundedOrderOf = (order: { id: string; payment_status?: string | null }, ctx: OrdersContext) =>
  isRefundedOrder(order, ctx.cards.filter((x) => x.order_id === order.id));

/**
 * Every BAG shipment of some orders (paged), and whether the table exists.
 * The order page's claims (rows with no bag) are left out: they are read
 * with readOrderClaim.
 */
async function readShipments(admin: SupabaseClient, orderIds: readonly string[]): Promise<{ rows: BagShipmentRow[]; ready: boolean; packagesReady: boolean }> {
  const read = async (columns: string) => (await Promise.all(chunks([...new Set(orderIds)]).map((part) => fetchAll<BagShipmentRow>((from, to) =>
    admin.from("bag_shipments").select(columns).in("order_id", part).not("bag_id", "is", null)
      .order("claimed_at").order("id").range(from, to) as unknown as PromiseLike<{ data: BagShipmentRow[] | null; error: { message: string } | null }>)))).flat();
  try {
    return { rows: await read(PACKAGE_COLUMNS), ready: true, packagesReady: true };
  } catch (e) {
    const message = errText(e);
    // (the package column first: its message names bag_shipments too)
    if (!isMissingPackageColumn({ message })) {
      if (isMissingShipmentsTable({ message })) return { rows: [], ready: false, packagesReady: false };
      throw e;
    }
  }
  // Before 20261201_ship_together.sql: every bag ships in its own package
  try {
    return { rows: await read(SHIPMENT_COLUMNS), ready: true, packagesReady: false };
  } catch (e) {
    const message = errText(e);
    if (isMissingShipmentsTable({ message })) return { rows: [], ready: false, packagesReady: false };
    throw e;
  }
}

/** A bag_shipments row with no bag: the order page's claim on the whole-order label, or that label's record. */
export type OrderClaimRow = Omit<BagShipmentRow, "bag_id"> & { bag_id: null };

/**
 * The order page's claim on the order's whole-order label (a bag_shipments
 * row with no bag, still 'claimed': a purchase in progress, or one that
 * bought a label it couldn't save), if any. The label's record once saved
 * ('shipped') is not a claim.
 */
export async function readOrderClaim(admin: SupabaseClient, orderId: string): Promise<{ row: OrderClaimRow | null; ready: boolean; error: string | null }> {
  const { data, error } = await admin.from("bag_shipments").select(SHIPMENT_COLUMNS)
    .eq("order_id", orderId).is("bag_id", null).eq("status", "claimed").order("claimed_at").limit(1);
  if (error) {
    if (isMissingShipmentsTable(error)) return { row: null, ready: false, error: null };
    return { row: null, ready: true, error: error.message };
  }
  return { row: ((data ?? [])[0] as OrderClaimRow | undefined) ?? null, ready: true, error: null };
}

/**
 * Every row of an order that is or was a label (its bags' and its whole-order
 * label's: bought, shipped, delivered, replaced, voided), oldest first, for
 * the order page's history. `ready` false before the migration.
 */
export async function readOrderLabelRows(
  admin: SupabaseClient,
  orderId: string,
): Promise<{ rows: (Omit<BagShipmentRow, "bag_id"> & { bag_id: string | null })[]; ready: boolean; error: string | null }> {
  const read = (columns: string) => admin.from("bag_shipments").select(columns)
    .eq("order_id", orderId).in("status", [...LABEL_SHIPMENT_STATUSES]).order("claimed_at").order("id");
  let { data, error } = await read(PACKAGE_COLUMNS);
  // Before 20261201_ship_together.sql (the package column first: its message names bag_shipments too)
  if (error && isMissingPackageColumn(error)) ({ data, error } = await read(SHIPMENT_COLUMNS));
  if (error) {
    if (isMissingShipmentsTable(error)) return { rows: [], ready: false, error: null };
    return { rows: [], ready: true, error: error.message };
  }
  return { rows: (data ?? []) as unknown as (Omit<BagShipmentRow, "bag_id"> & { bag_id: string | null })[], ready: true, error: null };
}

/** The order's return_* fields for a bought label (the order page and the old site read these). */
export const orderLabelFields = (row: Pick<BagShipmentRow, "label_url" | "tracking_number" | "carrier" | "service" | "tracking_url"> | null) => ({
  return_label_url: row?.label_url ?? null,
  outbound_tracking_number: row?.tracking_number ?? null,
  outbound_carrier: row?.carrier ?? null,
  outbound_service_level: row?.service ?? null,
  outbound_tracking_url: row?.tracking_url ?? null,
});

const OUTBOUND_KEYS = ["outbound_tracking_number", "outbound_carrier", "outbound_service_level", "outbound_tracking_url"];
const SENT_BACK = ["shipped_back", "delivered"];

export type Reopened = { ok: true; from: string; to: string; changed: boolean } | { ok: false; error: string };

/**
 * After a label is replaced (another one is being bought): the order's label
 * fields leave it, so neither site shows it as the order's label and no sync
 * marks the order delivered from its tracking (it came back, or was lost).
 * return_label_url / outbound_* move to `mirrorTo` (another bag's live
 * label, which then carries order_label) or are cleared; tracking_number is
 * cleared when it is the replaced label's; an order that was Shipped Back or
 * Delivered is back to Completed (the cards are in the shop again: the new
 * label ships it back as usual, with its own email). No customer email, no
 * customer-visible event. Idempotent; a status changed meanwhile is read again.
 */
export async function reopenAfterReplace(
  admin: SupabaseClient,
  orderId: string,
  replaced: Pick<BagShipmentRow, "label_url" | "tracking_number">,
  mirrorTo: (Pick<BagShipmentRow, "id" | "label_url" | "tracking_number" | "carrier" | "service" | "tracking_url">) | null,
): Promise<Reopened> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin.from("orders").select("status, return_label_url, tracking_number").eq("id", orderId).maybeSingle();
    if (error || !data) return { ok: false, error: error?.message ?? "the order wasn't found" };
    const o = data as { status: string; return_label_url: string | null; tracking_number: string | null };
    const patch: Record<string, unknown> = {};
    const moveMirror = !!o.return_label_url && o.return_label_url === replaced.label_url;
    if (moveMirror) Object.assign(patch, orderLabelFields(mirrorTo));
    if (o.tracking_number && replaced.tracking_number && o.tracking_number === replaced.tracking_number) patch.tracking_number = null;
    if (SENT_BACK.includes(o.status)) {
      patch.status = "completed";
      patch.tracking_number = null;
    }
    if (Object.keys(patch).length === 0) return { ok: true, from: o.status, to: o.status, changed: false };
    let res = await admin.from("orders").update(patch).eq("id", orderId).eq("status", o.status).select("id");
    if (res.error && moveMirror) {
      // The outbound_* columns may not be there (an older database): the label URL alone
      console.error("[another label] order update with carrier failed, retrying without:", res.error.message);
      const plain = Object.fromEntries(Object.entries(patch).filter(([k]) => !OUTBOUND_KEYS.includes(k)));
      res = await admin.from("orders").update(plain).eq("id", orderId).eq("status", o.status).select("id");
    }
    if (res.error) return { ok: false, error: res.error.message };
    if ((res.data?.length ?? 0) === 0) continue; // the status moved meanwhile: read it again
    if (moveMirror && mirrorTo) {
      const { error: markErr } = await admin.from("bag_shipments").update({ order_label: true }).eq("id", mirrorTo.id);
      if (markErr) console.error("[another label] couldn't mark the order's label:", markErr.message);
    }
    return { ok: true, from: o.status, to: (patch.status as string | undefined) ?? o.status, changed: true };
  }
  return { ok: false, error: "the order's status kept changing" };
}

async function loadBagContext(admin: SupabaseClient, bagId: string): Promise<BagContext | null> {
  const { data: bag, error: bagErr } = await admin.from("tier_bags").select(TRACK_BAG_COLUMNS).eq("id", bagId).maybeSingle();
  if (bagErr) throw new Error(bagErr.message);
  if (!bag) return null;
  const orderId = (bag as TrackBagRow).order_id;
  const [ctx, orderRes, shipments] = await Promise.all([
    loadOrdersContext(admin, [orderId]),
    admin.from("orders").select("*").eq("id", orderId).maybeSingle(),
    readShipments(admin, [orderId]),
  ]);
  if (orderRes.error) throw new Error(orderRes.error.message);
  if (!orderRes.data) return null;
  const orderLabelTimes = await readOrderLabelTimes(admin, orderRes.data as OrderRow);
  return {
    orderLabelTimes,
    bag: bag as TrackBagRow,
    order: orderRes.data as OrderRow,
    ctx,
    bags: [...ctx.bags.values()].filter((b) => b.order_id === orderId),
    shipments: shipments.rows,
    shipmentsReady: shipments.ready,
    packagesReady: shipments.packagesReady,
    shipMode: returnShipMode(orderRes.data as { return_ship_mode?: string | null }),
    refundedOrder: refundedOrderOf(orderRes.data as OrderRow & { payment_status?: string | null }, ctx),
  };
}

const liveShipmentOf = (shipments: readonly BagShipmentRow[], bagId: string) =>
  shipments.find((s) => s.bag_id === bagId && LIVE_SHIPMENT_STATUSES.includes(s.status)) ?? null;

/** The row that bought a package's label (the row itself for a bag shipped alone), or null when it isn't read. */
const leadOf = (shipments: readonly BagShipmentRow[], row: BagShipmentRow): BagShipmentRow | null =>
  (isPackageLead(row) ? row : shipments.find((s) => s.id === row.package_id) ?? null);

/** A bag's live label as the pages show it: a package's cost and insured value are the lead's. */
const liveView = (shipments: readonly BagShipmentRow[], row: BagShipmentRow) => shipmentView(row, leadOf(shipments, row));

/** The bags whose live label is this bag's package (this bag first); just this bag when it has none or ships alone. */
function packageBagIds(shipments: readonly BagShipmentRow[], bagId: string): string[] {
  const live = liveShipmentOf(shipments, bagId);
  if (!live?.package_id) return [bagId];
  const ids = packageRowsOf(shipments, live).map((s) => s.bag_id);
  return [bagId, ...ids.filter((id) => id !== bagId)];
}

/** "Bags CD-2549-G CD-2549-S": the Shippo metadata of a package's label (a bag alone: "Bag CD-2549-G", as before). */
const packageMetadata = (bags: readonly { bag_code: string }[]) =>
  bags.length === 1 ? bagMetadata(bags[0]) : `Bags ${bags.map((b) => b.bag_code).join(" ")}`;

/** A label bought for the whole order (order page or old site), not by a bag: it covers the bags finished when it was bought (orderLabelCover). */
function wholeOrderLabel(order: Pick<OrderRow, "return_label_url" | "tracking_number" | "outbound_tracking_number">, shipments: readonly BagShipmentRow[]) {
  if (!order.return_label_url) return null;
  if (shipments.some((s) => s.order_label && LIVE_SHIPMENT_STATUSES.includes(s.status))) return null;
  if (shipments.some((s) => s.label_url === order.return_label_url)) return null;
  return { labelUrl: order.return_label_url, trackingNumber: order.tracking_number ?? order.outbound_tracking_number ?? null };
}

/** When the order's whole-order label was bought, and delivered (null when not known), and its tracking number. */
export type OrderLabelTimes = { boughtAt: string | null; deliveredAt: string | null; trackingNumber: string | null };
const NO_LABEL_TIMES: OrderLabelTimes = { boughtAt: null, deliveredAt: null, trackingNumber: null };

/**
 * When the order's whole-order label (orders.return_label_url, when it is
 * not a bag's) was bought: its record (the order page's row with no bag),
 * else the order's timeline ("Return label purchased", both sites write
 * it); and when the timeline says it was delivered ("Marked Delivered"
 * since). A read that fails leaves the time unknown (the label then covers
 * every bag, as before). Reads only when the order has such a label.
 */
export async function readOrderLabelTimes(admin: SupabaseClient, order: Pick<OrderRow, "id" | "return_label_url">): Promise<OrderLabelTimes> {
  if (!order.return_label_url) return NO_LABEL_TIMES;
  const [rec, bought, delivered] = await Promise.all([
    admin.from("bag_shipments").select("purchased_at, claimed_at, tracking_number")
      .eq("order_id", order.id).is("bag_id", null).eq("label_url", order.return_label_url).order("claimed_at", { ascending: false }).limit(1),
    admin.from("order_events").select("created_at, description")
      .eq("order_id", order.id).ilike("description", "Return label purchased — %").order("created_at", { ascending: false }).limit(1),
    admin.from("order_events").select("created_at")
      .eq("order_id", order.id).ilike("description", "Marked Delivered%").order("created_at"),
  ]);
  if (rec.error && !isMissingShipmentsTable(rec.error)) console.error("[order label] its record wasn't read:", rec.error.message);
  if (bought.error) console.error("[order label] when it was bought wasn't read:", bought.error.message);
  if (delivered.error) console.error("[order label] when it was delivered wasn't read:", delivered.error.message);
  const row = (rec.error ? null : (rec.data ?? [])[0]) as { purchased_at: string | null; claimed_at: string; tracking_number: string | null } | undefined;
  const event = (bought.error ? null : (bought.data ?? [])[0]) as { created_at: string; description: string | null } | undefined;
  const boughtAt = row?.purchased_at ?? row?.claimed_at ?? event?.created_at ?? null;
  const deliveredAt = ((delivered.error ? [] : delivered.data ?? []) as { created_at: string }[])
    .map((e) => e.created_at)
    .find((at) => !boughtAt || Date.parse(at) >= Date.parse(boughtAt)) ?? null;
  const tracking = row?.tracking_number ?? event?.description?.match(/Tracking:\s*([A-Za-z0-9]+)/)?.[1] ?? null;
  return { boughtAt, deliveredAt, trackingNumber: tracking };
}

/**
 * The bags the order's whole-order label went with: each returning bag
 * whose every card was done by the time it was bought. Null: every bag (the
 * order ships one bag, it is refunded and its cards go back as they are, or
 * when the label was bought isn't known). A bag finished after the label
 * was bought wasn't in that package (CD-2383, owner, Dec 7 2026: one tier
 * shipped, the other still here): it gets its own label.
 */
export function orderLabelBagIds(
  bags: readonly TrackBagRow[],
  cards: readonly OrdersContext["cards"][number][],
  refundedOrder: boolean,
  boughtAt: string | null,
): string[] | null {
  const returning = returningBags(bags, cards, refundedOrder);
  if (!boughtAt || refundedOrder || returning.length < 2) return null;
  const at = Date.parse(boughtAt);
  const ids = returning.filter((b) => cards
    .filter((x) => x.bag_id === b.id && x.status !== "refunded")
    .every((x) => !!x.completed && (!x.completed_at || Date.parse(x.completed_at) <= at)))
    .map((b) => b.id);
  return ids.length === returning.length ? null : ids;
}

type OrderLabelCover = { label: { labelUrl: string; trackingNumber: string | null }; bagIds: string[] | null };
type CoverContext = Pick<BagContext, "order" | "shipments" | "bags" | "ctx" | "refundedOrder" | "orderLabelTimes">;

/** The order's whole-order label (wholeOrderLabel) and the bags in its package (orderLabelBagIds), or null. */
function orderLabelCover(c: CoverContext): OrderLabelCover | null {
  const label = wholeOrderLabel(c.order, c.shipments);
  if (!label) return null;
  const cards = c.ctx.cards.filter((x) => x.order_id === c.order.id);
  return { label, bagIds: orderLabelBagIds(c.bags, cards, c.refundedOrder, c.orderLabelTimes.boughtAt) };
}

const coversBag = (cover: OrderLabelCover | null, bagId: string) => !!cover && (!cover.bagIds || cover.bagIds.includes(bagId));

/** The bags that went in the whole-order label's package, for "every bag has shipped". */
function sentWithOrderLabel(c: CoverContext): string[] {
  const cover = orderLabelCover(c);
  if (!cover) return [];
  return cover.bagIds ?? c.bags.map((b) => b.id);
}

/** Why a bag of the whole-order label's package needs no label of its own. */
const inOrderLabelText = (cover: OrderLabelCover) => (cover.bagIds ? IN_ORDER_LABEL_ERROR : ORDER_LABEL_ERROR);

/** "Sat, Nov 28" (New York), for the bag rows' plain sentences. */
const dayText = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });

/** The sentence on a bag the whole-order label didn't take (it wasn't finished when that label was bought). */
function outsideOrderLabelText(c: BagContext, cover: OrderLabelCover): string {
  const went = (cover.bagIds ?? []).map((id) => c.bags.find((b) => b.id === id)?.bag_code).filter(Boolean) as string[];
  const when = c.orderLabelTimes.boughtAt ? ` on ${dayText(c.orderLabelTimes.boughtAt)}` : "";
  const took = went.length ? ` (it took ${went.length === 1 ? "bag" : "bags"} ${bagCodesText(went)})` : "";
  return `Not shipped yet. The order's return label was bought${when}${took}, before this bag was finished, so this bag needs its own label. If its cards did go in that package, don't buy another.`;
}

const orderCards = (c: BagContext) => c.ctx.cards.filter((x) => x.order_id === c.order.id);

function bagCheck(c: BagContext): ShipCheckResponse {
  const order = c.ctx.orders.get(c.order.id) ?? {
    id: c.order.id, order_number: c.order.order_number, customer_name: c.order.customer_name ?? null,
    customer_email: c.order.customer_email ?? null, status: c.order.status, restoration_tier: null,
  };
  return buildShipCheck({
    scope: "bag", order, bags: [c.bag], cards: c.ctx.cards.filter((x) => x.bag_id === c.bag.id), ctx: c.ctx,
    dngShipsAlone: dngShipsAlone(orderCards(c)),
  });
}

/**
 * The order's DO NOT WORK / DNG cards this bag's package takes (dngCarrier
 * in lib/intake/shipping/types.ts): their ship check rows (status "dng" in
 * their bag, "in_slot" while still out), [] when it takes none. A refunded
 * order's bags ship as they are (none).
 */
function dngCardsFor(c: BagContext, shipments: readonly BagShipmentRow[] = c.shipments, bagIds: readonly string[] = packageBagIds(shipments, c.bag.id)): ShipCheckResponse["cards"] {
  if (c.refundedOrder) return [];
  // The whole-order label's package took some bags: the DO NOT WORK cards went home in it (a bag finished later takes none)
  if (orderLabelCover(c)?.bagIds) return [];
  const d = dngCarrier(c.bags, orderCards(c), shipments);
  // (a package of several bags takes them when any of its bags does)
  if (!bagIds.some((id) => d.listOn.includes(id))) return [];
  const ids = new Set(d.dngCardIds);
  const order = c.ctx.orders.get(c.order.id);
  if (!order) return [];
  const rows = c.ctx.cards.filter((x) => ids.has(x.id));
  return buildShipCheck({ scope: "order", order, bags: c.bags.filter((b) => rows.some((x) => x.bag_id === b.id)), cards: rows, ctx: c.ctx }).cards;
}

/** Why this bag says nothing about the DNG cards, in one line (PackingResponse.dngNote), or null. */
function dngNoteFor(c: BagContext): string | null {
  if (c.refundedOrder) return null;
  const cards = orderCards(c);
  if (isDngTier(c.bag.tier) && !dngShipsAlone(cards)) return DNG_BAG_TEXT;
  const d = dngCarrier(c.bags, cards, c.shipments);
  if (!d.dngCardIds.length || !d.carrier || packageBagIds(c.shipments, c.bag.id).includes(d.carrier)) return null;
  const carrier = c.bags.find((b) => b.id === d.carrier);
  return carrier ? `The ${DNG_TIER_NAME} cards go back in bag ${carrier.bag_code}'s package.` : null;
}

/** The DNG cards to add that are still out of their bag (a holder, a desk): the label waits for them. */
function dngOutText(cards: ShipCheckResponse["cards"]): string | null {
  const out = cards.filter((x) => x.status === "in_slot");
  if (!out.length) return null;
  const list = cardList(out.map((x) => `${x.code ?? x.name ?? "a card"}${x.location ? ` (${cardOutPhrase(x.location)})` : ""}`), 3);
  return `${out.length === 1 ? "1 DO NOT WORK card goes in this package and is" : `${out.length} DO NOT WORK cards go in this package and are`} still out of its bag: ${list}. Put ${out.length === 1 ? "it" : "them"} back in the bag first.`;
}

/**
 * A bag whose every card was refunded, on an order that goes on (owner, Nov
 * 29 2026: a refunded card still goes back to the customer): it has no label
 * of its own, so its cards go back with the order's other bag.
 */
export const REFUNDED_BAG_TEXT = "Every card in this bag was refunded, so it gets no label of its own: send its cards back in the package of another bag of this order.";

/**
 * Why the ship check stops the label (plain sentences), or null when it is
 * ready. A refunded card still out of the bag (in a holder, on a desk) holds
 * it like a done one ("1 card is still in a holder (CLAMP 07)."). `refundedOrder`: a refunded order's cards go back as they are (done
 * or not, refunded ones too): each only has to be back in the bag.
 */
export function shipCheckBlock(check: ShipCheckResponse, opts: { refundedOrder?: boolean; dngShipsAlone?: boolean } = {}): string | null {
  if (opts.refundedOrder) {
    if (check.cards.length === 0) return "This bag has no cards: there is nothing to ship.";
    const out = check.cards.filter((c) => !isBackInBag(c.location));
    return out.length ? outOfBagText(out) : null;
  }
  if (check.ready) return null;
  // Refunded and DO NOT WORK cards aren't worked on but still go back in their bag: only one still out of it holds the bag
  const live = check.cards.filter((c) => !(c.refunded ?? c.status === "refunded") && !c.dng);
  if (live.length === 0) {
    const dng = check.cards.some((c) => c.dng);
    if (dng && !opts.dngShipsAlone) return DNG_BAG_TEXT;
    if (dng) {
      const out = check.cards.filter((c) => c.status === "in_slot");
      return out.length ? outOfBagText(out) : null;
    }
    return REFUNDED_BAG_TEXT;
  }
  const parts: string[] = [];
  const notDone = live.filter((c) => c.status === "not_done");
  const inSlot = check.cards.filter((c) => c.status === "in_slot");
  if (notDone.length) parts.push(`${notDone.length === 1 ? "1 card isn't" : `${notDone.length} cards aren't`} marked done yet (${cardList(notDone.map((c) => c.name ?? c.code ?? "a card"), 3)}).`);
  if (inSlot.length) parts.push(outOfBagText(inSlot));
  return parts.join(" ") || "The ship check isn't passing yet.";
}

/**
 * Cards not back in the bag (isBackInBag): holders only "still in a holder
 * (CLAMP 01)", else "still out of the bag (on DESK, on the Done shelf)".
 */
function outOfBagText(cards: ShipCheckResponse["cards"]): string {
  const holders = cards.every((c) => c.location?.kind === "station");
  const where = [...new Set(cards.map((c) => (c.location ? (holders ? c.location.name : cardOutPhrase(c.location)) : null)).filter(Boolean) as string[])];
  return `${cards.length === 1 ? "1 card is" : `${cards.length} cards are`} still ${holders ? "in a holder" : "out of the bag"}${where.length ? ` (${cardList(where, 3)})` : ""}.`;
}

/** The route's words, plus why for a drop-off (the customer usually picks it up). */
const noAddress = (order: { inbound_method?: unknown }) =>
  order.inbound_method === "dropoff"
    ? "No customer address on file: this is a drop-off order, so the customer may be picking it up."
    : "No customer address on file";

const tierNamer = (c: BagContext) => (tier: string) => tierDisplayName(tier, c.ctx.tierNames);
const claimAge = (s: { claimed_at: string }, now: Date) => now.getTime() - Date.parse(s.claimed_at);
export const atTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });

// ─── Claims that bought a label they couldn't save ───────────────────────────

type ClaimLike = Pick<BagShipmentRow,
  "label_url" | "tracking_number" | "tracking_url" | "carrier" | "service" | "shippo_transaction_id" | "shippo_rate_id" | "cost_cents" | "error">;

const UNSAVED_NOTE = "Bought but not saved: ";

/**
 * The label a claim's purchase bought but couldn't save: the label fields
 * kept on the claim, else the URL in its "Bought but not saved: <url>" note.
 * Saving that one is the only right next step: buying again would be a
 * second label for the same package.
 */
export function boughtOnClaim(row: ClaimLike): BoughtLabel | null {
  if (row.label_url) {
    return {
      labelUrl: row.label_url, trackingNumber: row.tracking_number, trackingUrl: row.tracking_url,
      carrier: { provider: row.carrier, service: row.service }, transactionId: row.shippo_transaction_id,
      rateId: row.shippo_rate_id ?? "", amountCents: row.cost_cents, international: false,
    };
  }
  const notes = [...(row.error ?? "").matchAll(/Bought but not saved: (https?:\/\/[^\s|]+)/g)];
  const url = notes.at(-1)?.[1];
  if (!url) return null;
  return {
    labelUrl: url, trackingNumber: null, trackingUrl: null, carrier: { provider: null, service: null },
    transactionId: null, rateId: "", amountCents: null, international: false,
  };
}

/** The columns a bought label fills on its shipment row. */
export const labelColumns = (b: BoughtLabel) => ({
  label_url: b.labelUrl,
  tracking_number: b.trackingNumber,
  tracking_url: b.trackingUrl,
  carrier: b.carrier.provider,
  service: b.carrier.service,
  shippo_transaction_id: b.transactionId,
  shippo_rate_id: b.rateId || null,
  cost_cents: b.amountCents,
});

/**
 * Best effort when a bought label couldn't be saved: keep it on the claim
 * row (whatever its status now) with a "Bought but not saved: <url>" note
 * added to its error, so the next tap saves it instead of buying again.
 */
export async function keepUnsavedLabel(admin: SupabaseClient, claimId: string, label: BoughtLabel, insuranceCents: number | null): Promise<void> {
  const { data: cur } = await admin.from("bag_shipments").select("error").eq("id", claimId).maybeSingle();
  const error = appendNote((cur as { error: string | null } | null)?.error ?? null, `${UNSAVED_NOTE}${label.labelUrl}`);
  const { error: e1 } = await admin.from("bag_shipments").update({ ...labelColumns(label), insurance_cents: insuranceCents, error }).eq("id", claimId);
  if (!e1) return;
  const { error: e2 } = await admin.from("bag_shipments").update({ error }).eq("id", claimId);
  if (e2) console.error("[bag label] couldn't keep the unsaved label on its claim:", e2.message, label.labelUrl);
}

/** Give a claim up after a purchase that never finished: 'failed', with the note added to its error (never replacing it). */
export async function releaseClaim(admin: SupabaseClient, row: { id: string; error: string | null }, note: string): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await admin.from("bag_shipments")
    .update({ status: "failed", error: appendNote(row.error, note) })
    .eq("id", row.id).eq("status", "claimed");
  return { ok: !error, error: error?.message ?? null };
}

/** Drop a claim that never reached Shippo (the other route holds the order): deleted, else marked failed. */
export async function dropClaim(admin: SupabaseClient, claim: { id: string; error: string | null }, note: string): Promise<void> {
  const { error } = await admin.from("bag_shipments").delete().eq("id", claim.id).eq("status", "claimed");
  if (!error) return;
  const released = await releaseClaim(admin, claim, note);
  if (!released.ok) console.error("[bag label] couldn't drop a claim that bought nothing:", released.error);
}

function claimMessage(s: BagShipmentRow, now: Date): { error: string; stale: boolean } {
  if (boughtOnClaim(s)) {
    return { stale: false, error: "This bag's label was bought but couldn't be saved. Tap Buy again to save it: nothing new is bought." };
  }
  if (claimAge(s, now) < CLAIM_STALE_MS) {
    return { stale: false, error: "This bag's label is being bought right now. Wait a few seconds, then reload." };
  }
  return {
    stale: true,
    error: `A label purchase for this bag started at ${atTime(s.claimed_at)} and never finished, so it may or may not have been bought. Check Shippo's label history first; if this bag has no label there, buy again.${s.error ? ` (Last note: ${s.error})` : ""}`,
  };
}

/** Cards for this bag's customs form and its insurance share. */
async function readValueCards(admin: SupabaseClient, orderId: string): Promise<ValueCard[]> {
  return fetchAll<ValueCard>((from, to) =>
    admin.from("cards").select("id, bag_id, status, card_name, estimated_value_cents").eq("order_id", orderId).order("id").range(from, to));
}

/**
 * The cards declared on this bag's customs form: when the bag is the whole
 * order (one bag with live cards, and no live card outside a bag), every
 * card of the order, exactly what the order page's label declares;
 * otherwise only this bag's cards (an unreceived card isn't in the box).
 */
function customsCardsFor(valueCards: readonly ValueCard[], bagIds: string | readonly string[], bagIsWholeOrder: boolean, carried: readonly string[] = []): CustomsCard[] {
  // (and the order's DO NOT WORK cards when this package takes them: dngCardsFor; a package of several bags: each bag's cards)
  const ids = new Set(typeof bagIds === "string" ? [bagIds] : bagIds);
  const cards = bagIsWholeOrder ? valueCards : valueCards.filter((c) => (c.bag_id !== null && ids.has(c.bag_id)) || carried.includes(c.id));
  return cards.map((c) => ({ card_name: c.card_name ?? "", estimated_value_cents: c.estimated_value_cents ?? null }));
}

/**
 * One bag with live cards and no live card outside a bag: the bag ships the
 * whole order. A refunded order: one bag with cards, and no card outside a bag.
 */
function bagIsWholeOrder(c: BagContext, bagIds: readonly string[] = [c.bag.id]): boolean {
  // (a package of several bags: every bag that goes back is in it)
  const ids = new Set(bagIds);
  if (c.refundedOrder) return returningBags(c.bags, c.ctx.cards, true).every((b) => ids.has(b.id)) && !c.ctx.cards.some((x) => !x.bag_id);
  const { bags, looseCards } = liveBags(c.bags, c.ctx.cards);
  return bags.every((b) => ids.has(b.id)) && looseCards.length === 0;
}

const bagMetadata = (bag: { bag_code: string }) => `Bag ${bag.bag_code}`;

// ─── Shipped back: every bag has gone ────────────────────────────────────────

type ShipBack = {
  orderShipped: boolean;
  orderStatus: string;
  /** This call moved the order to Shipped Back. */
  changed: boolean;
  /** The status email (with the last package's tracking) went to the customer. */
  statusEmailed: boolean;
  notesEmailed?: string;
  /** Why it didn't happen (or what didn't work), for the message. */
  problem: string | null;
};

const isSentBack = (status: string) => status === "shipped_back" || status === "delivered";

/**
 * When every bag with live cards has shipped (and no live card is outside a
 * bag): the order -> Shipped Back through the status button's code, from
 * received / in progress / completed only, with the LAST package's tracking
 * (orders.tracking_number: both sites mark an order delivered from it).
 * `emailSent`: the customer already got that package's shipped email, so the
 * status email isn't sent too; otherwise it is (with the tracking).
 * Idempotent (`onlyIfCurrent`); a status changed meanwhile is read again.
 */
async function shipBackIfDone(
  admin: SupabaseClient,
  c: BagContext,
  shipments: readonly BagShipmentRow[],
  last: { shipment: BagShipmentRow | null; emailSent: boolean },
  /** Who: the admin who marked the last bag shipped, "USPS scan", or "system" (a page load's retry). */
  by: string | null,
): Promise<ShipBack> {
  let status = c.order.status;
  const none = (problem: string | null = null): ShipBack => ({ orderShipped: isSentBack(status), orderStatus: status, changed: false, statusEmailed: false, problem });
  if (!SHIP_BACK_FROM.includes(status) || !everyBagShipped(c.bags, c.ctx.cards, shipments, sentWithOrderLabel({ ...c, shipments: [...shipments] }))) return none();
  const tracking = (last.shipment ?? latestSentShipment(shipments))?.tracking_number ?? null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await setOrderStatus({
      orderId: c.order.id,
      status: "shipped_back",
      ...(tracking ? { trackingNumber: tracking } : {}),
      onlyIfCurrent: status,
      by,
      ...(last.emailSent ? { customerEmail: false as const } : {}),
    }, admin);
    if (!res.ok) {
      console.error("[bag shipped] order not moved to shipped back:", res.error);
      return none(`Every bag has shipped, but the order couldn't be set to Shipped Back (${res.error}). Reload this page to try again.`);
    }
    if (!res.skipped) {
      const statusEmailed = !last.emailSent && !!c.order.customer_email?.trim() && !res.emailFailed;
      return {
        orderShipped: true, orderStatus: "shipped_back", changed: true, statusEmailed,
        ...(res.notesEmailed ? { notesEmailed: res.notesEmailed } : {}),
        problem: !last.emailSent && res.emailFailed ? "The customer's shipped-back email didn't send." : null,
      };
    }
    // Not changed: the status moved meanwhile. Read it again
    const { data, error } = await admin.from("orders").select("status").eq("id", c.order.id).maybeSingle();
    if (error || !data) return none(`Every bag has shipped, but the order's status couldn't be read again${error ? ` (${error.message})` : ""}. Reload this page.`);
    status = (data as { status: string }).status;
    if (isSentBack(status)) return none();
    if (!SHIP_BACK_FROM.includes(status)) return none(`Every bag has shipped, but the order is "${status}" now, so it wasn't set to Shipped Back.`);
  }
  return none("Every bag has shipped, but the order's status kept changing, so it wasn't set to Shipped Back. Reload this page to try again.");
}

/**
 * The ship-back step again, for a page load or a repeated "Mark shipped":
 * a failed or skipped one is never left silent. Not while the tap that
 * marked the last bag shipped may still be at it (one email, one event).
 */
async function retryShipBack(admin: SupabaseClient, c: BagContext, shipments: readonly BagShipmentRow[], now: Date, by: string | null): Promise<ShipBack> {
  const unchanged: ShipBack = { orderShipped: isSentBack(c.order.status), orderStatus: c.order.status, changed: false, statusEmailed: false, problem: null };
  if (!SHIP_BACK_FROM.includes(c.order.status) || !everyBagShipped(c.bags, c.ctx.cards, shipments, sentWithOrderLabel({ ...c, shipments: [...shipments] }))) return unchanged;
  const last = latestSentShipment(shipments);
  if (!last) return unchanged;
  if (last.shipped_at && now.getTime() - Date.parse(last.shipped_at) < SHIP_BACK_SETTLE_MS) return unchanged;
  return shipBackIfDone(admin, c, shipments, { shipment: last, emailSent: !!last.email_sent_at }, by);
}

// ─── GET: the packing page ───────────────────────────────────────────────────

/**
 * What a bag can do now (the packing page's step; the order page's bag row):
 * buy (ready), print and ship, shipped / delivered, wait (a purchase in
 * progress or unfinished) or blocked (and why, in plain words). A bag whose
 * label was set aside for another one may buy in a Shipped Back or Delivered
 * order too (the purchase sets the order back to Completed first).
 */
function baseBagState(c: BagContext, now: Date) {
  const check = bagCheck(c);
  const live = liveShipmentOf(c.shipments, c.bag.id);
  const failed = !live ? [...c.shipments].reverse().find((s) => s.bag_id === c.bag.id && s.status === "failed") ?? null : null;
  const cover = live ? null : orderLabelCover(c);
  // In the whole-order label's package: nothing to buy. Not in it (finished later): its own label, even
  // when that label set the order to Shipped Back or Delivered (the purchase sets it back to Completed)
  const orderLabel = cover && coversBag(cover, c.bag.id) ? cover.label : null;
  const outside = cover && !orderLabel ? outsideOrderLabelText(c, cover) : null;
  const addr = returnAddress(c.order);
  const statusBlock = bagLabelStatusBlock(c.order.status, { refundedOrder: c.refundedOrder, replacing: !!pendingReplacement(c.shipments, c.bag.id) || !!outside });
  const checkBlock = shipCheckBlock(check, { refundedOrder: c.refundedOrder, dngShipsAlone: dngShipsAlone(orderCards(c)) })
    // The DO NOT WORK cards this package takes wait in their bag, never in a holder
    ?? (live ? null : dngOutText(dngCardsFor(c)));

  let next: PackingNext = "blocked";
  let blocked: string | null = null;
  if (live) {
    if (live.status === "claimed") {
      next = "wait";
      blocked = claimMessage(live, now).error;
    } else {
      next = live.status === "purchased" ? "print_and_ship" : live.status === "shipped" ? "shipped" : "delivered";
    }
  } else if (!c.shipmentsReady) blocked = SHIPMENTS_MIGRATION_ERROR.replace(" Nothing was bought.", "");
  else if (orderLabel && cover) blocked = inOrderLabelText(cover);
  else if (statusBlock) blocked = statusBlock;
  else if (checkBlock) blocked = checkBlock;
  else if (!addr?.street1) blocked = noAddress(c.order);
  else next = "buy";
  const canReplace = !!live && REPLACEABLE_SHIPMENT_STATUSES.includes(live.status)
    && !bagLabelStatusBlock(c.order.status, { refundedOrder: c.refundedOrder, replacing: true });
  return { check, checkBlock, live, failed, orderLabel, outside, addr, next, blocked, canBuy: next === "buy", canReplace };
}

// ─── Ship together or separately (owner, Dec 1 2026) ─────────────────────────

/** The order's other bags that go back to the customer (fastest tier first), each with its own state. */
function otherBags(c: BagContext, now: Date) {
  return returningBags(c.bags, c.ctx.cards, c.refundedOrder)
    .filter((b) => b.id !== c.bag.id)
    .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || a.batch - b.batch || a.bag_code.localeCompare(b.bag_code))
    .map((bag) => {
      const own = c.ctx.cards.filter((x) => x.bag_id === bag.id && (c.refundedOrder || x.status !== "refunded"));
      return { bag, st: baseBagState({ ...c, bag }, now), cardCount: own.length, doneCount: own.filter((x) => !!x.completed).length };
    });
}

/**
 * A 'together' order (the customer asked for everything in one package):
 * this bag, ready itself, waits for the order's other bags that have no
 * label yet and aren't ready (a card not done, or out of its bag). Null when
 * it doesn't wait (a 'separate' order, every other bag ready or labelled, or
 * bags can't be combined before the migration).
 */
function togetherWait(c: BagContext, others: ReturnType<typeof otherBags>): string | null {
  if (c.shipMode !== "together" || !c.packagesReady) return null;
  const notReady = others.filter((o) => !o.st.live && !o.st.orderLabel && o.st.checkBlock);
  if (!notReady.length) return null;
  const list = cardList(notReady.map((o) => `${o.bag.bag_code} (${o.doneCount < o.cardCount ? `${o.doneCount} of ${o.cardCount} done` : "a card is out of its bag"})`), 4);
  return `The customer asked for everything in one package, so this bag waits for ${list}. Keep it in the Ready to ship bin, or ship it now on its own.`;
}

/** What one other bag says beside its tick: why it can't go in this package now. */
function joinWhy(o: ReturnType<typeof otherBags>[number], ownPackage: string | null): string | null {
  const live = o.st.live;
  if (live) {
    if (ownPackage && live.package_id === ownPackage) return "In this package";
    if (live.status === "claimed") return "Its label is being bought";
    if (live.status === "purchased") return "Has its own label (not shipped)";
    return live.status === "delivered" ? "Delivered" : "Shipped";
  }
  if (o.st.next === "buy") return null;
  if (o.st.checkBlock && o.doneCount < o.cardCount) return `${o.doneCount} of ${o.cardCount} done`;
  return o.st.blocked;
}

/**
 * The other bags of the package this bag last went in, when nothing of it is
 * live now: its label was set aside for another one ('replaced'), or its
 * purchase was given up ('failed': released after it never finished, or
 * Shippo refused it). Buying again buys ONE label for the same bags (each
 * still without a label of its own). [] when the bag has a live label or its
 * newest try wasn't a package's.
 */
function abandonedPackageMates(c: Pick<BagContext, "shipments">, bagId: string): string[] {
  return abandonedPackage(c, bagId)?.mates ?? [];
}

/**
 * abandonedPackageMates with the package's id. A mate whose row of that same
 * package is still 'claimed' (another tap is releasing it right now) counts
 * as a mate: buying this bag alone then would split the package.
 */
function abandonedPackage(c: Pick<BagContext, "shipments">, bagId: string): { packageId: string; mates: string[] } | null {
  if (liveShipmentOf(c.shipments, bagId)) return null;
  const newest = c.shipments
    .filter((s) => s.bag_id === bagId && (s.status === "replaced" || s.status === "failed"))
    .sort((a, b) => Date.parse(b.claimed_at) - Date.parse(a.claimed_at) || (a.id < b.id ? 1 : -1))[0];
  const packageId = newest?.package_id;
  if (!packageId) return null;
  const mates = [...new Set(c.shipments
    .filter((s) => s.package_id === packageId && s.bag_id !== bagId)
    .filter((s) => {
      const live = liveShipmentOf(c.shipments, s.bag_id);
      return !live || live.package_id === packageId;
    })
    .map((s) => s.bag_id))];
  return { packageId, mates };
}

/** The packing page's "ship together" part (ShipTogether). */
function togetherFor(c: BagContext, st: ReturnType<typeof baseBagState>, now: Date, others = otherBags(c, now)): ShipTogether {
  const ownPackage = st.live?.package_id ?? null;
  const list: TogetherBag[] = others.map((o) => {
    const why = joinWhy(o, ownPackage);
    return {
      bagId: o.bag.id, bagCode: o.bag.bag_code, tierName: tierDisplayName(o.bag.tier, c.ctx.tierNames),
      cardCount: o.cardCount, doneCount: o.doneCount, canJoin: !st.live && c.packagesReady && o.st.next === "buy", hasLabel: !!o.st.live, why,
    };
  });
  const waiting = st.next === "buy" ? togetherWait(c, others) : null;
  const joinable = new Set(list.filter((o) => o.canJoin).map((o) => o.bagId));
  const mates = abandonedPackageMates(c, c.bag.id).filter((id) => joinable.has(id));
  const suggested = st.next !== "buy" || !c.packagesReady ? []
    : mates.length ? mates
    : c.shipMode === "together" && !waiting ? [...joinable]
    : [];
  const pkg = st.live?.package_id ? packageRowsOf(c.shipments, st.live) : [];
  const names = tierNamer(c);
  return {
    mode: c.shipMode,
    ready: c.packagesReady,
    packagesPaid: packagesPaidFor(c.order as { return_shipments_charged?: number | null; shipping_cents?: number | null }),
    others: list,
    suggested,
    waiting,
    ...(pkg.length > 1
      ? {
          packageBags: pkg.map((s) => {
            const b = c.bags.find((x) => x.id === s.bag_id);
            return { bagId: s.bag_id, bagCode: b?.bag_code ?? "a bag", tierName: b ? names(b.tier) : "Bag" };
          }),
        }
      : {}),
  };
}

/** A bag's state (baseBagState) and, for a 'together' order, whether it waits for the others. */
function bagState(c: BagContext, now: Date) {
  const st = baseBagState(c, now);
  return { ...st, waiting: st.next === "buy" ? togetherWait(c, otherBags(c, now)) : null };
}

/**
 * The admin order page's Return to Customer (reads only): one row per bag
 * with live cards (tier, Bag ID, its label, tracking and state, what can be
 * done now, as its packing page says it), the whole-order label, and every
 * label the order has had. A label bought before these records (e.g. on the
 * old site) is listed from the order's return_* fields. Throws on a failed read.
 */
export async function loadOrderReturnShipping(admin: SupabaseClient, orderId: string, deps: { now?: () => Date } = {}): Promise<OrderReturnShipping> {
  const now = deps.now?.() ?? new Date();
  const [ctx, orderRes, shipments, labels] = await Promise.all([
    loadOrdersContext(admin, [orderId]),
    admin.from("orders").select("*").eq("id", orderId).maybeSingle(),
    readShipments(admin, [orderId]),
    readOrderLabelRows(admin, orderId),
  ]);
  if (orderRes.error) throw new Error(orderRes.error.message);
  if (labels.error) throw new Error(labels.error);
  const order = orderRes.data as (OrderRow & { outbound_carrier?: string | null; outbound_service_level?: string | null; outbound_tracking_url?: string | null; outbound_tracking_number?: string | null }) | null;
  if (!order) throw new Error("Order not found");
  const orderLabelTimes = await readOrderLabelTimes(admin, order);
  const bags = [...ctx.bags.values()].filter((b) => b.order_id === orderId);
  const names = (tier: string) => tierDisplayName(tier, ctx.tierNames);
  // A refunded order's bags go back too, refunded cards and all ("Refunded order" on the row)
  const refundedOrder = refundedOrderOf(order as OrderRow & { payment_status?: string | null }, ctx);
  const live = returningBags(bags, ctx.cards, refundedOrder);
  const shipMode = returnShipMode(order as { return_ship_mode?: string | null });
  const base = { order, ctx, bags, shipments: shipments.rows, shipmentsReady: shipments.ready, packagesReady: shipments.packagesReady, shipMode, refundedOrder, orderLabelTimes };
  // The whole-order label as the bags of its package show it (they have no label of their own)
  const onBag = (labelUrl: string): OrderLabelOnBag => ({
    labelUrl,
    trackingNumber: order.outbound_tracking_number ?? orderLabelTimes.trackingNumber ?? order.tracking_number ?? null,
    trackingUrl: order.outbound_tracking_url ?? null,
    carrier: order.outbound_carrier ?? null,
    service: order.outbound_service_level ?? null,
    boughtAt: orderLabelTimes.boughtAt,
    deliveredAt: orderLabelTimes.deliveredAt,
    status: orderLabelTimes.deliveredAt || order.status === "delivered" ? "delivered" : "shipped",
  });
  const bagNames = new Map(bags.map((b) => [b.id, { bagCode: b.bag_code, tierName: names(b.tier) }]));
  const rows: OrderBagLabel[] = live
    .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || a.batch - b.batch || a.bag_code.localeCompare(b.bag_code))
    .map((bag) => {
      const c: BagContext = { ...base, bag };
      const st = bagState(c, now);
      const own = ctx.cards.filter((x) => x.bag_id === bag.id && (refundedOrder || x.status !== "refunded"));
      // Shipped together: the other bags of its package (one label)
      const mates = st.live?.package_id ? packageRowsOf(shipments.rows, st.live).filter((x) => x.bag_id !== bag.id) : [];
      return {
        bagId: bag.id, bagCode: bag.bag_code, tier: bag.tier, tierName: names(bag.tier),
        cardCount: own.length, doneCount: own.filter((x) => !!x.completed).length,
        shipment: st.live ? liveView(shipments.rows, st.live) : null,
        next: st.next, blocked: st.blocked, canReplace: st.canReplace,
        hadLabel: shipments.rows.some((x) => x.bag_id === bag.id && (LIVE_SHIPMENT_STATUSES.includes(x.status) || x.status === "replaced")),
        unsavedLabel: st.live?.status === "claimed" ? boughtOnClaim(st.live)?.labelUrl ?? null : null,
        refundedOrder,
        packageBags: mates.map((x) => ({ bagId: x.bag_id, bagCode: bagNames.get(x.bag_id)?.bagCode ?? "a bag", tierName: bagNames.get(x.bag_id)?.tierName ?? "Bag" })),
        waiting: st.waiting,
        orderLabel: st.orderLabel ? onBag(st.orderLabel.labelUrl) : null,
        outsideOrderLabel: st.outside,
      };
    });

  // One label for several bags, ticked at first: the bags of a package set aside for another label,
  // else a 'together' order whose every bag without a label can be bought now
  const buyable = rows.filter((r) => r.next === "buy").map((r) => r.bagId);
  const setAside = buyable.map((id) => [id, ...abandonedPackageMates(base, id)].filter((x) => buyable.includes(x)))
    .find((g) => g.length > 1);
  const suggestedTogether = !shipments.packagesReady ? []
    : setAside ? setAside
    : shipMode === "together" && buyable.length > 1 && !rows.some((r) => r.waiting) ? buyable
    : [];

  const orderLabel = wholeOrderLabel(order, shipments.rows);
  const orderLabelBagIds = orderLabelCover(base)?.bagIds ?? null;
  const bagById = new Map(bags.map((b) => [b.id, b]));
  const historyRows = labels.rows.map((r) =>
    // The whole order's current label record follows the order (delivered by the tracking sync)
    r.bag_id === null && r.status === "shipped" && r.label_url === order.return_label_url && order.status === "delivered" ? { ...r, status: "delivered" as const } : r);
  const history = labelHistory(historyRows, (id) => {
    const b = bagById.get(id);
    return b ? { code: b.bag_code, tierName: names(b.tier) } : null;
  });
  // The order's label with no record (bought before these records: the old site, or earlier on this one)
  if (order.return_label_url && !labels.rows.some((r) => r.label_url === order.return_label_url)) {
    history.unshift({
      id: `order-${order.id}`, bagId: null, bagCode: null, tierName: null,
      status: order.status === "delivered" ? "delivered" : SENT_BACK.includes(order.status) ? "shipped" : "purchased",
      carrier: order.outbound_carrier ?? null, service: order.outbound_service_level ?? null,
      trackingNumber: order.outbound_tracking_number ?? order.tracking_number ?? null, trackingUrl: order.outbound_tracking_url ?? null,
      labelUrl: order.return_label_url, costCents: null, boughtAt: null, boughtBy: null, shippedAt: null, deliveredAt: null,
      replacedAt: null, replacedBy: null, replacedWhy: null, replacesWhy: null,
    });
  }
  return { ready: shipments.ready && labels.ready, bags: rows, orderLabel, orderLabelBagIds, history, shipMode, packagesReady: shipments.packagesReady, suggestedTogether };
}

export async function loadPacking(
  admin: SupabaseClient,
  bagId: string,
  opts: { rates?: boolean } = {},
  deps: Deps = {},
): Promise<ServiceAnswer<PackingResponse>> {
  const now = deps.now?.() ?? new Date();
  let c: BagContext | null;
  try {
    c = await loadBagContext(admin, bagId);
  } catch (e) {
    return refuse(500, `Couldn't load this bag. (${errText(e)})`);
  }
  if (!c) return refuse(404, "Bag not found");

  // A bag of a package a step behind its lead (its save didn't reach it): it takes the label now
  const own = c.shipmentsReady && !(deps.preview ?? PREVIEW_MODE) ? liveShipmentOf(c.shipments, c.bag.id) : null;
  if (own?.package_id && await settlePackage(admin, c.shipments, own)) {
    const fresh = await readShipments(admin, [c.order.id]).catch(() => null);
    if (fresh) c = { ...c, shipments: fresh.rows };
  }

  // Every bag has gone but the order isn't Shipped Back (that step failed or
  // was skipped): do it now, so it is never left behind silently
  let notice: string | undefined;
  if (c.shipmentsReady && !(deps.preview ?? PREVIEW_MODE)) {
    const back = await retryShipBack(admin, c, c.shipments, now, SYSTEM_ACTOR);
    if (back.orderStatus !== c.order.status) c = { ...c, order: { ...c.order, status: back.orderStatus } };
    if (back.problem) notice = back.problem;
    else if (back.changed) notice = "Every bag has shipped: the order is now Shipped Back.";
  }
  const ctx = c;
  const st = baseBagState(ctx, now);
  const { check, live, failed, orderLabel, outside, addr, next, blocked, canBuy, canReplace } = st;
  const together = togetherFor(ctx, st, now);
  // This bag's labels, and the packages it went in (one entry each, naming every bag)
  const ownPackages = new Set(ctx.shipments.filter((s) => s.bag_id === ctx.bag.id && s.package_id).map((s) => s.package_id as string));
  const bagRows = ctx.shipments.filter((s) => s.bag_id === ctx.bag.id || (!!s.package_id && ownPackages.has(s.package_id)));
  const names = tierNamer(ctx);
  const bagById = new Map(ctx.bags.map((b) => [b.id, b]));

  const response: PackingResponse = {
    bag: { id: ctx.bag.id, code: ctx.bag.bag_code, tier: ctx.bag.tier, tierName: tierDisplayName(ctx.bag.tier, ctx.ctx.tierNames) },
    order: {
      id: ctx.order.id, orderNumber: String(ctx.order.order_number), customer: ctx.order.customer_name ?? null, status: ctx.order.status,
      international: isInternational(addr), hasAddress: !!addr?.street1,
    },
    check,
    shipment: live ? liveView(ctx.shipments, live) : null,
    lastFailure: failed ? { at: failed.claimed_at, error: failed.error ?? "The purchase failed." } : null,
    orderLabel,
    outsideOrderLabel: outside,
    packages: packageSummaries(ctx.bags, ctx.ctx.cards, ctx.shipments, tierNamer(ctx), ctx.refundedOrder),
    shipmentsReady: ctx.shipmentsReady,
    canBuy,
    canReplace,
    history: labelHistory(bagRows, (id) => {
      const b = bagById.get(id);
      return b ? { code: b.bag_code, tierName: names(b.tier) } : null;
    }),
    blocked,
    next,
    together,
    ...(ctx.refundedOrder ? { refundedOrder: true as const } : {}),
    ...((() => {
      const dngCards = dngCardsFor(ctx);
      const dngNote = dngNoteFor(ctx);
      return { ...(dngCards.length ? { dngCards } : {}), ...(dngNote ? { dngNote } : {}) };
    })()),
    ...(live?.status === "claimed" && boughtOnClaim(live) ? { unsavedLabel: { labelUrl: boughtOnClaim(live)!.labelUrl } } : {}),
    ...(notice ? { notice } : {}),
  };

  if (opts.rates && canBuy) {
    try {
      const quoted = await getReturnRates({
        order: ctx.order,
        customsCards: async () => customsCardsFor(await readValueCards(admin, ctx.order.id), ctx.bag.id, bagIsWholeOrder(ctx), dngCardsFor(ctx).map((x) => x.id)),
      }, deps.shippo ?? liveShippo);
      if (quoted.ok) response.rates = quoted.rates;
      else response.ratesError = quoted.error;
    } catch (e) {
      response.ratesError = `Failed to get rates: ${errText(e)}`;
    }
  }
  return { ok: true, status: 200, body: response };
}

// ─── POST ship-label: claim, then buy ────────────────────────────────────────

/** The columns a bag shipped together with others takes from its package's lead: the same label, no cost (the lead holds it). */
const memberLabelColumns = (lead: BagShipmentRow) => ({
  label_url: lead.label_url,
  tracking_number: lead.tracking_number,
  tracking_url: lead.tracking_url,
  carrier: lead.carrier,
  service: lead.service,
  shippo_transaction_id: lead.shippo_transaction_id,
  shippo_rate_id: lead.shippo_rate_id,
  cost_cents: null,
  insurance_cents: null,
});

/** Columns to read back after a write: the package's too once 20261201_ship_together.sql is applied. */
const columnsFor = (c: { packagesReady: boolean }) => (c.packagesReady ? PACKAGE_COLUMNS : SHIPMENT_COLUMNS);

/**
 * The bags of a package follow its lead (the row that bought the label): a
 * member still 'claimed' with no label (its save didn't go through) gets the
 * lead's label and status; one whose lead was given up (failed, voided,
 * replaced) bought nothing and is released. True when it wrote something.
 */
async function settlePackage(admin: SupabaseClient, shipments: readonly BagShipmentRow[], row: BagShipmentRow): Promise<boolean> {
  if (!row.package_id) return false;
  const lead = shipments.find((s) => s.id === row.package_id) ?? null;
  const behind = shipments.filter((s) => s.package_id === row.package_id && s.id !== row.package_id && s.status === "claimed" && !s.label_url);
  if (!behind.length) return false;
  if (lead?.status === "claimed") return false;
  if (lead && (["purchased", "shipped", "delivered"] as string[]).includes(lead.status) && lead.label_url) {
    const { data, error } = await admin.from("bag_shipments")
      .update({
        status: lead.status, ...memberLabelColumns(lead), purchased_at: lead.purchased_at,
        shipped_at: lead.shipped_at, shipped_by: lead.shipped_by, delivered_at: lead.delivered_at,
      })
      .eq("package_id", row.package_id).neq("id", lead.id).eq("status", "claimed").select("id");
    if (error) console.error("[bag label] a bag of the package didn't take its label:", error.message);
    return (data?.length ?? 0) > 0;
  }
  let wrote = false;
  for (const m of behind) {
    const released = await releaseClaim(admin, m, "Released: its package's purchase was given up, so nothing was bought for it.");
    if (!released.ok) console.error("[bag label] couldn't release a bag of a given-up package:", released.error);
    wrote = wrote || released.ok;
  }
  return wrote;
}

/**
 * Save a bought label on its claim(s) (only while still 'claimed'): the
 * lead's row (`claims[0]`, the cost and insured value) first, then every
 * other bag of the package (the same label, tracking and status). Then the
 * order's first label to orders.return_label_url / outbound_*, and the
 * order's timeline. `recovered`: bought earlier by a purchase that never
 * finished (kept on the claim, or found in Shippo's history); nothing new
 * was bought now.
 */
async function finishBagPurchase(
  admin: SupabaseClient,
  c: BagContext,
  claims: readonly BagShipmentRow[],
  label: BoughtLabel,
  opts: {
    by: string | null;
    insuranceCents: number | null;
    now: () => Date;
    recovered: boolean;
    /** The label this one replaces (another label for the bag), if any. */
    replaces?: BagShipmentRow | null;
  },
): Promise<ServiceAnswer<BuyBagLabelResponse>> {
  const { bag, order } = c;
  const claim = claims[0];
  const at = opts.now().toISOString();
  const { data: saved, error: saveErr } = await admin.from("bag_shipments")
    .update({
      status: "purchased",
      ...labelColumns(label),
      insurance_cents: opts.insuranceCents,
      purchased_at: at,
      error: null,
    })
    .eq("id", claim.id).eq("status", "claimed")
    .select(columnsFor(c));
  const savedRow = (saved as unknown as BagShipmentRow[] | null)?.[0];
  if (saveErr || !savedRow) {
    console.error("[bag label] label bought but not saved:", saveErr?.message ?? "claim no longer open", label.labelUrl);
    // Kept on the claim, so the next tap saves it instead of buying again
    await keepUnsavedLabel(admin, claim.id, label, opts.insuranceCents);
    return refuse(500, `The label was bought but couldn't be saved on the bag (${saveErr?.message ?? "the purchase was released meanwhile"}). Don't buy another: open it here and keep the link: ${label.labelUrl}`, { labelUrl: label.labelUrl, unsaved: true });
  }
  let shipment = savedRow;

  // The other bags of the package: the same label (a failure here is caught up by settlePackage on the next tap)
  const packageBags = claims.length > 1 && claim.package_id
    ? claims.map((r) => c.bags.find((b) => b.id === r.bag_id)?.bag_code ?? "a bag")
    : null;
  if (packageBags) {
    const { error: memberErr } = await admin.from("bag_shipments")
      .update({ status: "purchased", ...memberLabelColumns(savedRow), purchased_at: at })
      .eq("package_id", claim.package_id as string).neq("id", claim.id).eq("status", "claimed");
    if (memberErr) console.error("[bag label] the package's other bags didn't take the label yet:", memberErr.message);
  }

  // The order's first label is also its return label (the old site, the order page and the syncs read it)
  const outbound = {
    return_label_url: label.labelUrl,
    outbound_tracking_number: label.trackingNumber ?? null,
    outbound_carrier: label.carrier.provider,
    outbound_service_level: label.carrier.service,
    outbound_tracking_url: label.trackingUrl,
  };
  let mirror = await admin.from("orders").update(outbound).eq("id", order.id).is("return_label_url", null).select("id");
  if (mirror.error) {
    console.error("[bag label] saving the order's label with carrier failed, retrying without:", mirror.error.message);
    mirror = await admin.from("orders").update({ return_label_url: label.labelUrl }).eq("id", order.id).is("return_label_url", null).select("id");
  }
  if (mirror.error) console.error("[bag label] the order's return label wasn't saved:", mirror.error.message);
  const isOrderLabel = !mirror.error && (mirror.data?.length ?? 0) > 0;
  if (isOrderLabel) {
    const { data: marked, error: markErr } = await admin.from("bag_shipments").update({ order_label: true }).eq("id", shipment.id).select(columnsFor(c));
    if (markErr) console.error("[bag label] couldn't mark the order's label:", markErr.message);
    else if ((marked as unknown as BagShipmentRow[] | null)?.[0]) shipment = (marked as unknown as BagShipmentRow[])[0];
  }

  const what = [label.carrier.provider, label.carrier.service].filter(Boolean).join(" ");
  const forWhat = packageBags ? `bags ${bagCodesText(packageBags)} (one package)` : `bag ${bag.bag_code}`;
  const { error: eventErr } = await admin.from("order_events").insert({
    order_id: order.id,
    event_type: "bag_label_bought",
    created_by: opts.by,
    description: `${opts.replaces ? "Another return label" : "Return label"} bought for ${forWhat}${what ? ` (${what})` : ""}${opts.by ? ` by ${opts.by}` : ""}.${label.trackingNumber ? ` Tracking: ${label.trackingNumber}` : ""}${opts.replaces ? ` It replaces the earlier label (${replaceReasonText(opts.replaces.replaced_reason, opts.replaces.replaced_note)}).` : ""}${opts.recovered ? " Saved after an unfinished purchase: nothing new was bought." : ""}`,
    is_customer_visible: false,
    metadata: {
      bag_id: bag.id, shipment_id: shipment.id, by: opts.by, order_label: isOrderLabel,
      ...(packageBags ? { package_id: claim.package_id, bag_ids: claims.map((r) => r.bag_id) } : {}),
      ...(opts.recovered ? { recovered: true } : {}), ...(opts.replaces ? { replaces: opts.replaces.id } : {}),
    },
  });
  if (eventErr) console.error("[bag label] event not logged:", eventErr.message);

  const pack = packageBags ? `pack bags ${bagCodesText(packageBags)} in one package` : "pack the bag";
  return {
    ok: true,
    status: 200,
    body: {
      shipment: shipmentView(shipment),
      existing: opts.recovered,
      orderLabel: isOrderLabel,
      ...(packageBags ? { packageBags } : {}),
      message: opts.recovered
        ? `This ${packageBags ? "package" : "bag"}'s label had been bought but wasn't saved. It's saved now, and nothing new was bought. Print it, ${pack}, then tap Mark shipped.`
        : opts.replaces
          ? `Another label bought. Print it, ${pack}, then tap Mark shipped.${opts.replaces.shipped_at ? "" : " The earlier label was never marked shipped: if it wasn't used, ask Shippo to refund it."}`
          : packageBags
            ? `One label bought for bags ${bagCodesText(packageBags)}. Print it, ${pack}, then tap Mark shipped.`
            : "Label bought. Print it, pack the bag, then tap Mark shipped.",
    },
  };
}

/** The bag's newest row that is a label or a try (by claimed_at): a 'replaced' one with nothing live after it is a replacement still to buy. */
function pendingReplacement(shipments: readonly BagShipmentRow[], bagId: string): BagShipmentRow | null {
  const own = shipments.filter((s) => s.bag_id === bagId);
  if (own.some((s) => LIVE_SHIPMENT_STATUSES.includes(s.status))) return null;
  const replaced = own.filter((s) => s.status === "replaced")
    .sort((a, b) => Date.parse(b.replaced_at ?? b.claimed_at) - Date.parse(a.replaced_at ?? a.claimed_at));
  return replaced[0] ?? null;
}

const replacedById = (shipments: readonly BagShipmentRow[], id: string | null | undefined) =>
  (id ? shipments.find((s) => s.id === id && s.status === "replaced") ?? null : null);

/**
 * "Buy another return label": the bag's current label (`row`, bought,
 * shipped or delivered) becomes 'replaced' with the reason, the order's
 * label fields leave it (reopenAfterReplace) and a staff-only line says so.
 * A label for several bags (one package) is set aside for every bag in it
 * (`mates`: the package's other bags, bought again together). The caller
 * then buys the new label exactly as a first one. `marked` null: another tap
 * replaced (or shipped) it first; read again, nothing changed here.
 */
async function replaceShipment(
  admin: SupabaseClient,
  c: BagContext,
  row: BagShipmentRow,
  opts: { by: string | null; reason: ReplaceReason; note: string | null; now: () => Date },
): Promise<{ ok: true; c: BagContext; marked: BagShipmentRow | null; mates: string[] } | { ok: false; status: number; error: string }> {
  const patch = { status: "replaced", replaced_at: opts.now().toISOString(), replaced_by: opts.by, replaced_reason: opts.reason, replaced_note: opts.note };
  const { data, error } = row.package_id
    ? await admin.from("bag_shipments").update(patch).eq("package_id", row.package_id).in("status", [...REPLACEABLE_SHIPMENT_STATUSES]).select(columnsFor(c))
    : await admin.from("bag_shipments").update(patch).eq("id", row.id).eq("status", row.status).select(columnsFor(c));
  if (error) return { ok: false, status: 500, error: `Couldn't set the earlier label aside (${error.message}). Nothing was bought.` };
  const markedRows = (data as unknown as BagShipmentRow[] | null) ?? [];
  const marked = markedRows.find((r) => r.id === row.id) ?? null;
  const fresh = await readShipments(admin, [c.order.id]).catch(() => null);
  const shipments = fresh?.rows ?? c.shipments.map((s) => markedRows.find((m) => m.id === s.id) ?? s);
  if (!marked) return { ok: true, c: { ...c, shipments }, marked: null, mates: [] };

  const mates = [...new Set(markedRows.map((r) => r.bag_id).filter((id) => id !== c.bag.id))];
  const codes = [c.bag.bag_code, ...mates.map((id) => c.bags.find((b) => b.id === id)?.bag_code ?? "a bag")];
  const reopened = await reopenOrder(admin, { ...c, shipments }, marked);
  const why = replaceReasonText(opts.reason, opts.note);
  const was = [[marked.carrier, marked.service].filter(Boolean).join(" "), marked.tracking_number ? `tracking ${marked.tracking_number}` : ""].filter(Boolean).join(", ");
  const { error: eventErr } = await admin.from("order_events").insert({
    order_id: c.order.id,
    event_type: "return_label_replaced",
    created_by: opts.by,
    description: `Return label for ${mates.length ? `bags ${bagCodesText(codes)} (one package)` : `bag ${c.bag.bag_code}`} set aside for another one (${why}) by ${opts.by ?? "staff"}.${was ? ` Earlier label: ${was}.` : ""}${reopened.ok && reopened.changed && reopened.to !== reopened.from ? ` The order is back to Completed until the ${mates.length ? "package ships" : "bag ships"} again.` : ""}`,
    is_customer_visible: false,
    metadata: {
      bag_id: c.bag.id, shipment_id: marked.id, reason: opts.reason, note: opts.note, by: opts.by,
      ...(mates.length ? { package_id: row.package_id, bag_ids: [c.bag.id, ...mates] } : {}),
      ...(reopened.ok ? { order_status_from: reopened.from, order_status_to: reopened.to } : {}),
    },
  });
  if (eventErr) console.error("[another label] event not logged:", eventErr.message);
  if (!reopened.ok) {
    return { ok: false, status: 500, error: `The earlier label is set aside, but the order couldn't be updated (${reopened.error}). Nothing was bought: tap Buy return label again.` };
  }
  return { ok: true, c: { ...c, shipments, order: await refreshOrder(admin, c.order) }, marked, mates };
}

/** The order again (status and label fields changed by reopenAfterReplace); the old copy if it can't be read. */
async function refreshOrder(admin: SupabaseClient, order: OrderRow): Promise<OrderRow> {
  const { data } = await admin.from("orders").select("*").eq("id", order.id).maybeSingle();
  return (data as OrderRow | null) ?? order;
}

/**
 * reopenAfterReplace for a bag's replaced label: the order's label fields
 * move to the newest other live bag label (a package's lead, never a bag of
 * the replaced package), else are cleared.
 */
function reopenOrder(admin: SupabaseClient, c: BagContext, replaced: BagShipmentRow): Promise<Reopened> {
  const others = c.shipments
    .filter((s) => s.bag_id !== c.bag.id && (!replaced.package_id || s.package_id !== replaced.package_id) && isPackageLead(s)
      && REPLACEABLE_SHIPMENT_STATUSES.includes(s.status) && s.label_url)
    .sort((a, b) => Date.parse(b.purchased_at ?? b.claimed_at) - Date.parse(a.purchased_at ?? a.claimed_at));
  return reopenAfterReplace(admin, c.order.id, replaced, others[0] ?? null);
}

/** The Bag IDs of a package (lead first), when it holds more than one bag; else undefined. */
function packageCodes(c: BagContext, shipments: readonly BagShipmentRow[], row: BagShipmentRow | null): string[] | undefined {
  if (!row?.package_id) return undefined;
  const rows = packageRowsOf(shipments, row);
  if (rows.length < 2) return undefined;
  return rows.map((r) => c.bags.find((b) => b.id === r.bag_id)?.bag_code ?? "a bag");
}

export async function buyBagLabel(
  admin: SupabaseClient,
  input: {
    bagId: string;
    by: string | null;
    rateObjectId?: string | null;
    insuranceDeclaredValueCents?: unknown;
    retryStaleClaim?: boolean;
    /** "Buy another return label": the bag's current label (the one the page showed), and why. */
    replace?: { shipmentId: string; reason: ReplaceReason; note: string | null } | null;
    /** Other bags of the order to ship in the same package: ONE label for all ("Ship together with"). */
    together?: readonly string[] | null;
    /**
     * Staff chose to split: a 'together' order's label that leaves out a bag
     * still to ship ("Ship this bag on its own"), or a bag bought alone after
     * its package was set aside or given up. Without it such a buy is refused (409).
     */
    split?: boolean;
  },
  deps: Deps = {},
): Promise<ServiceAnswer<BuyBagLabelResponse>> {
  if (deps.preview ?? PREVIEW_MODE) return refuse(503, PREVIEW_MESSAGE);
  const port = deps.shippo ?? liveShippo;
  const now = () => deps.now?.() ?? new Date();

  let c: BagContext | null;
  try {
    c = await loadBagContext(admin, input.bagId);
  } catch (e) {
    return refuse(500, `Couldn't load this bag. Nothing was bought. (${errText(e)})`);
  }
  if (!c) return refuse(404, "Bag not found");
  // Picked up in Ridgewood (orders.return_method 'pickup', lib/pickup.ts): never a return label
  if (isPickupOrder(c.order as unknown as { return_method?: string | null })) return refuse(409, PICKUP_NO_LABEL);
  if (!c.shipmentsReady) return refuse(500, SHIPMENTS_MIGRATION_ERROR, { shipmentsReady: false });
  const requestedBag = c.bag;
  let together = [...new Set((input.together ?? []).filter((id) => id !== requestedBag.id))];
  if (together.length && !c.packagesReady) return refuse(409, TOGETHER_MIGRATION_ERROR, { packagesReady: false });

  // A bag that goes in one package with others: the package's label is bought,
  // saved and replaced through the bag that bought it (its lead)
  const own = liveShipmentOf(c.shipments, c.bag.id);
  if (own && !isPackageLead(own)) {
    const lead = leadOf(c.shipments, own);
    if (lead && LIVE_SHIPMENT_STATUSES.includes(lead.status)) {
      // The same package asked for again (another tap, or from another of its bags): answered as a repeat
      const inPackage = new Set(packageRowsOf(c.shipments, own).map((r) => r.bag_id));
      const same = together.length + 1 === inPackage.size && together.every((x) => inPackage.has(x));
      if (together.length && !same) {
        return refuse(409, `Bag ${c.bag.bag_code} already goes in one package with ${packageCodes(c, c.shipments, own)?.filter((x) => x !== c!.bag.bag_code).join(", ") ?? "another bag"}. Nothing was bought.`);
      }
      together = [];
      try {
        c = await loadBagContext(admin, lead.bag_id);
      } catch (e) {
        return refuse(500, `Couldn't load this bag's package. Nothing was bought. (${errText(e)})`);
      }
      if (!c) return refuse(404, "Bag not found");
    } else if (own.status === "claimed") {
      // Its package's purchase was given up (the lead failed): this claim bought nothing
      await settlePackage(admin, c.shipments, own);
      try {
        c = await loadBagContext(admin, requestedBag.id);
      } catch (e) {
        return refuse(500, `Couldn't load this bag. Nothing was bought. (${errText(e)})`);
      }
      if (!c) return refuse(404, "Bag not found");
    }
  }

  // "Buy another return label": the label the page showed is still the bag's
  // current one (a package: any of its bags' rows). Checked first (a refusal
  // sets nothing aside), then it is set aside (for every bag of its package)
  // and the new label is bought below exactly as a first one, for the same
  // bags. A second tap finds it replaced already and gets what is there now
  // (the new label, or "being bought").
  if (input.replace) {
    const current = liveShipmentOf(c.shipments, c.bag.id);
    const pkg = current ? packageRowsOf(c.shipments, current) : [];
    if (current && pkg.some((r) => r.id === input.replace!.shipmentId) && REPLACEABLE_SHIPMENT_STATUSES.includes(current.status)) {
      const cc = c;
      const pkgBags = pkg.map((r) => cc.bags.find((b) => b.id === r.bag_id)).filter((b): b is TrackBagRow => !!b);
      const checkBlock = pkgBags.map((b) => {
        const block = shipCheckBlock(bagCheck({ ...cc, bag: b }), { refundedOrder: cc.refundedOrder });
        return block && pkgBags.length > 1 ? `Bag ${b.bag_code}: ${block}` : block;
      }).find(Boolean) ?? null;
      const cover = orderLabelCover(c);
      const block = bagLabelStatusBlock(c.order.status, { refundedOrder: c.refundedOrder, replacing: true }) ?? (cover && coversBag(cover, c.bag.id) ? inOrderLabelText(cover) : null)
        ?? checkBlock ?? (returnAddress(c.order)?.street1 ? null : noAddress(c.order));
      if (block) return refuse(409, block);
      const done = await replaceShipment(admin, c, current, { by: input.by, reason: input.replace.reason, note: input.replace.note, now });
      if (!done.ok) return refuse(done.status, done.error);
      c = done.c;
      // The same bags go back in one package again
      together = [...new Set([...together, ...done.mates])];
    } else {
      const cc = c;
      const mine = new Set([cc.bag.id, requestedBag.id, ...packageBagIds(cc.shipments, cc.bag.id)]);
      if (!cc.shipments.some((s) => s.id === input.replace!.shipmentId && mine.has(s.bag_id))) {
        return refuse(409, "That label isn't this bag's. Reload the page.");
      }
    }
  }

  // A label set aside with nothing bought after it (the purchase failed or
  // was refused): the order's label fields leave it again if they came back
  // (idempotent), so the order is in the shop and the new label is bought as usual
  const pending = pendingReplacement(c.shipments, c.bag.id);
  if (pending && (SENT_BACK.includes(c.order.status) || (!!c.order.return_label_url && c.order.return_label_url === pending.label_url))) {
    const reopened = await reopenOrder(admin, c, pending);
    if (!reopened.ok) return refuse(500, `The order couldn't be set back to Completed for the new label (${reopened.error}). Nothing was bought.`);
    c = { ...c, order: await refreshOrder(admin, c.order) };
  }
  let ctx = c;
  const { bag, order } = ctx;
  /** The bag's own purchase (not a package's) never finished and was released to buy again: it was already split. */
  let releasedSolo = false;

  // Already bought (or being bought): never a second label
  const live = liveShipmentOf(ctx.shipments, bag.id);
  if (live && live.status !== "claimed") {
    // (a bag of its package a step behind takes the label now)
    let rows = ctx.shipments;
    if (await settlePackage(admin, ctx.shipments, live)) rows = (await readShipments(admin, [order.id]).catch(() => null))?.rows ?? rows;
    const codes = packageCodes(ctx, rows, live);
    return {
      ok: true, status: 200,
      body: {
        shipment: liveView(rows, live), existing: true, orderLabel: !!live.order_label, ...(codes ? { packageBags: codes } : {}),
        message: codes
          ? `This package's label (bags ${bagCodesText(codes)}) was already bought.`
          : live.replaces_id ? "This bag's new label was already bought." : "This bag's label was already bought.",
      },
    };
  }
  if (live) {
    // The package's claims (lead first): a bag alone has one
    const claims = packageRowsOf(ctx.shipments, live, ["claimed"]);
    const claimBags = claims.map((r) => ctx.bags.find((b) => b.id === r.bag_id)).filter((b): b is TrackBagRow => !!b);
    const metaBags = [claimBags[0] ?? bag, ...claimBags.slice(1).sort((a, b) => a.bag_code.localeCompare(b.bag_code))];
    // A purchase that bought a label it couldn't save: save that one
    const kept = boughtOnClaim(live);
    if (kept) return finishBagPurchase(admin, ctx, claims, kept, { by: input.by, insuranceCents: live.insurance_cents, now, recovered: true, replaces: replacedById(ctx.shipments, live.replaces_id) });
    const claim = claimMessage(live, now());
    if (!claim.stale) return refuse(409, claim.error, { inProgress: true });
    // Stale: Shippo's history says whether that purchase bought a label
    const saved = new Set([...ctx.shipments.map((s) => s.label_url), order.return_label_url].filter(Boolean) as string[]);
    const lookup = await findLabelByMetadata(port, packageMetadata(metaBags), live.claimed_at, saved);
    if (lookup.kind === "found") return finishBagPurchase(admin, ctx, claims, lookup.label, { by: input.by, insuranceCents: null, now, recovered: true, replaces: replacedById(ctx.shipments, live.replaces_id) });
    if (lookup.kind === "pending") return refuse(409, "Shippo is still making this bag's label. Wait a minute, then reload.", { inProgress: true });
    if (input.retryStaleClaim !== true) {
      const error = lookup.kind === "none"
        ? `A label purchase for this bag started at ${atTime(live.claimed_at)} and never finished. Shippo has no label for it, so buying again is safe.`
        : claim.error;
      return refuse(409, error, { staleClaim: true, claimedAt: live.claimed_at });
    }
    for (const r of claims) {
      const released = await releaseClaim(admin, r,
        `Never finished; released by ${input.by ?? "staff"} to buy again${lookup.kind === "none" ? " (Shippo had no label for it)" : ""}.`);
      if (!released.ok) return refuse(500, `Couldn't release the unfinished purchase (${released.error}). Nothing was bought.`);
    }
    releasedSolo = !live.package_id;
    // The released claims as they are now (failed): the package is bought again below for the same bags
    const releasedIds = new Set(claims.map((r) => r.id));
    const fresh = await readShipments(admin, [order.id]).catch(() => null);
    ctx = { ...ctx, shipments: fresh?.rows ?? ctx.shipments.map((s) => (releasedIds.has(s.id) ? { ...s, status: "failed" as const } : s)) };
  }

  // A package released (a purchase that never finished, or one Shippo
  // refused) or set aside for another label, with nothing of it live now:
  // ONE label for the same bags again, unless staff split it. Two taps then
  // claim the same bags and collide on the one-live-per-bag index.
  const implicit = new Set<string>();
  const abandoned = !together.length && !input.split && ctx.packagesReady ? abandonedPackage(ctx, bag.id) : null;
  if (abandoned) {
    for (const id of abandoned.mates) implicit.add(id);
    together = [...implicit];
  }

  // The other bags going in this package ("Ship together with"): each a bag
  // of this order that goes back, with no label of its own
  const returning = new Set(returningBags(ctx.bags, ctx.ctx.cards, ctx.refundedOrder).map((b) => b.id));
  const mates: TrackBagRow[] = [];
  for (const id of together) {
    const m = ctx.bags.find((b) => b.id === id);
    if (!m) return refuse(400, "A bag ticked to ship together isn't a bag of this order. Reload the page. Nothing was bought.");
    if (m.id === bag.id) continue;
    if (implicit.has(m.id)) {
      const ml = liveShipmentOf(ctx.shipments, m.id);
      // Another tap is still releasing the earlier package: never buy this bag alone meanwhile
      if (ml && abandoned && ml.package_id === abandoned.packageId) {
        return refuse(409, `Bag ${m.bag_code} of this package is still being sorted out by another tap. Wait a few seconds, then reload. Nothing was bought.`, { inProgress: true });
      }
      // (a bag of the earlier package that no longer goes back, or got its own label since, just stays out)
      if (!returning.has(m.id) || ml) continue;
    }
    if (!returning.has(m.id)) {
      return refuse(409, `Bag ${m.bag_code} doesn't go back in a package of its own (its cards ride in another bag's, or every card in it was refunded). Untick it. Nothing was bought.`);
    }
    const ml = liveShipmentOf(ctx.shipments, m.id);
    if (ml) {
      return refuse(409, ml.status === "claimed"
        ? `Bag ${m.bag_code}'s label is being bought right now. Untick it, or wait and reload. Nothing was bought.`
        : `Bag ${m.bag_code} already has its own return label. Untick it. Nothing was bought.`, ml.status === "claimed" ? { inProgress: true } : {});
    }
    mates.push(m);
  }
  if (mates.length && !returning.has(bag.id)) {
    return refuse(409, `Bag ${bag.bag_code} doesn't go back in a package of its own. Buy the label from one of the other bags instead. Nothing was bought.`);
  }
  const pkgBags: TrackBagRow[] = [bag, ...mates.sort((a, b) => a.bag_code.localeCompare(b.bag_code))];

  // The order's whole-order label: a bag in its package needs none; a bag finished after it was bought
  // gets its own, even when that label set the order to Shipped Back or Delivered (set back to Completed below)
  const cover = orderLabelCover(ctx);
  const inCover = pkgBags.find((b) => coversBag(cover, b.id));
  if (cover && inCover) {
    const error = inOrderLabelText(cover);
    return refuse(409, pkgBags.length > 1 ? `Bag ${inCover.bag_code}: ${error}` : error, { orderLabel: cover.label });
  }
  const statusBlock = bagLabelStatusBlock(order.status, { refundedOrder: ctx.refundedOrder, replacing: !!cover });
  if (statusBlock) return refuse(409, statusBlock);
  for (const b of pkgBags) {
    const check = bagCheck({ ...ctx, bag: b });
    const block = shipCheckBlock(check, { refundedOrder: ctx.refundedOrder });
    if (block) return refuse(409, mates.length ? `Bag ${b.bag_code}: ${block}` : block, { check });
  }
  if (!returnAddress(order)?.street1) return refuse(400, noAddress(order));

  // The customer asked for everything in one package: a label that leaves out
  // another bag still to ship splits it, so it takes staff's explicit split.
  // (Not for another label of a bag that already went on its own, or a retry
  // of its own purchase that never finished.)
  const replaces = pendingReplacement(ctx.shipments, bag.id);
  if (ctx.shipMode === "together" && ctx.packagesReady && !input.split && !replaces && !releasedSolo) {
    const inPackage = new Set(pkgBags.map((b) => b.id));
    const cc = ctx;
    const leftOut = cc.bags
      // (a bag that went in the whole-order label's package has gone already)
      .filter((b) => returning.has(b.id) && !inPackage.has(b.id) && !liveShipmentOf(cc.shipments, b.id) && !coversBag(cover, b.id))
      .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || a.bag_code.localeCompare(b.bag_code));
    if (leftOut.length) {
      const ready = leftOut.filter((b) => !shipCheckBlock(bagCheck({ ...cc, bag: b }), { refundedOrder: cc.refundedOrder }));
      const codes = (bs: readonly TrackBagRow[]) => cardList(bs.map((b) => b.bag_code), 6);
      const these = pkgBags.length === 1 ? "this bag" : "these bags";
      const error = ready.length
        ? `The customer asked for everything in one package. Bag ${codes(ready)} ${ready.length === 1 ? "is" : "are"} ready to go in it too: tick ${ready.length === 1 ? "it" : "them"} to buy one label for every bag, or choose "Ship this bag on its own" to split it. Nothing was bought.`
        : `The customer asked for everything in one package, and bag ${codes(leftOut)} ${leftOut.length === 1 ? "isn't" : "aren't"} ready yet. To ship ${these} on ${pkgBags.length === 1 ? "its" : "their"} own now, choose "Ship this bag now". Nothing was bought.`;
      return refuse(409, error, { splitNeeded: true, leftOut: leftOut.map((b) => b.bag_code) });
    }
  }

  // Claim first: the unique index lets one live row per bag exist. A
  // package's rows go in ONE insert, so a bag that already has a live label
  // (or another tap's claim) fails it whole and nothing is bought
  const packageId = mates.length ? crypto.randomUUID() : null;
  const claimedAt = now().toISOString();
  // (a package's rows all name the same columns: a bulk insert sends NULL, not the default, for a column a row leaves out)
  const claimRows = pkgBags.map((b, i) => {
    const prior = pendingReplacement(ctx.shipments, b.id);
    return {
      ...(packageId ? { id: i === 0 ? packageId : crypto.randomUUID(), package_id: packageId, replaces_id: prior?.id ?? null } : prior ? { replaces_id: prior.id } : {}),
      bag_id: b.id, order_id: order.id, status: "claimed", created_by: input.by, claimed_at: claimedAt,
    };
  });
  const { data: claimedRows, error: claimErr } = await admin.from("bag_shipments")
    .insert(claimRows)
    .select(columnsFor(ctx));
  const claimed = (claimedRows as unknown as BagShipmentRow[] | null) ?? [];
  if (claimErr || claimed.length !== claimRows.length) {
    if (claimErr?.code === "23505") {
      const again = await readShipments(admin, [order.id]).catch(() => ({ rows: [] as BagShipmentRow[], ready: true, packagesReady: ctx.packagesReady }));
      const other = liveShipmentOf(again.rows, bag.id);
      if (other && other.status !== "claimed") {
        const codes = packageCodes(ctx, again.rows, other);
        const same = !mates.length || (!!codes && pkgBags.every((b) => codes.includes(b.bag_code)));
        if (same) {
          return {
            ok: true, status: 200,
            body: {
              shipment: liveView(again.rows, other), existing: true, orderLabel: !!other.order_label, ...(codes ? { packageBags: codes } : {}),
              message: codes ? `This package's label (bags ${bagCodesText(codes)}) was already bought.` : "This bag's label was already bought.",
            },
          };
        }
        return refuse(409, `Bag ${bag.bag_code} got its own label meanwhile. Reload the page. Nothing was bought.`);
      }
      const busy = mates.find((m) => liveShipmentOf(again.rows, m.id));
      if (!other && busy) return refuse(409, `Bag ${busy.bag_code} got a label (or one is being bought) meanwhile. Reload the page. Nothing was bought.`, { inProgress: true });
      return refuse(409, "This bag's label is being bought right now. Wait a few seconds, then reload.", { inProgress: true });
    }
    // (the package column first: its message names bag_shipments too)
    if (isMissingPackageColumn(claimErr)) return refuse(409, TOGETHER_MIGRATION_ERROR, { packagesReady: false });
    if (isMissingShipmentsTable(claimErr)) return refuse(500, SHIPMENTS_MIGRATION_ERROR, { shipmentsReady: false });
    return refuse(500, `Couldn't start the purchase (${claimErr?.message ?? "no row"}). Nothing was bought.`);
  }
  // Lead first (the row that buys and holds the cost)
  const claims = [...claimed].sort((a, b) => Number(b.id === (packageId ?? b.id)) - Number(a.id === (packageId ?? a.id)));
  const claim = claims[0];

  // The order page's whole-order label, checked AFTER our claim (it checks
  // for ours after its own), so the two can never both buy: its claim, and
  // a label it (or the old site) saved on the order since this bag was read
  const [orderClaim, freshOrder, freshShipments] = await Promise.all([
    readOrderClaim(admin, order.id),
    admin.from("orders").select("return_label_url, tracking_number").eq("id", order.id).maybeSingle(),
    readShipments(admin, [order.id]).catch((e: unknown) => new Error(errText(e))),
  ]);
  const dropAll = async (note: string) => {
    for (const r of claims) await dropClaim(admin, r, note);
  };
  const checkErr = orderClaim.error ?? freshOrder.error?.message ?? (freshShipments instanceof Error ? freshShipments.message : null)
    ?? (freshOrder.data ? null : "the order wasn't found");
  if (checkErr) {
    await dropAll(`Released: the order's label couldn't be checked (${checkErr}).`);
    return refuse(500, `Couldn't check the order's return label (${checkErr}). Nothing was bought.`);
  }
  if (orderClaim.row) {
    await dropAll("Released: the order page was buying the order's label.");
    const kept = boughtOnClaim(orderClaim.row);
    return refuse(409, kept
      ? "A return label for the whole order was bought on the order page but not saved yet. Open the order page and buy there: it saves that label, which covers every bag."
      : "A return label for the whole order is being bought on the order page right now. Reload in a moment: that label covers every bag.", { inProgress: true });
  }
  const freshLabel = freshOrder.data as Pick<OrderRow, "return_label_url" | "tracking_number">;
  const sinceRead = orderLabelCover({
    ...ctx,
    order: { ...ctx.order, ...freshLabel },
    shipments: (freshShipments as { rows: BagShipmentRow[] }).rows,
    orderLabelTimes: freshLabel.return_label_url === ctx.order.return_label_url ? ctx.orderLabelTimes : await readOrderLabelTimes(admin, { id: order.id, return_label_url: freshLabel.return_label_url }),
  });
  if (sinceRead && pkgBags.some((b) => coversBag(sinceRead, b.id))) {
    await dropAll("Released: the order already has a whole-order label.");
    return refuse(409, inOrderLabelText(sinceRead), { orderLabel: sinceRead.label });
  }

  // A bag the whole-order label didn't take, in an order that label set to Shipped Back or Delivered:
  // the order is back to Completed (and leaves that label's tracking, so no sync marks it delivered
  // from it) until this package ships too. Staff-only line on the timeline. Only now, with this
  // package's claim made and checked: a purchase that fails after it leaves its claim 'failed', which
  // keeps the tracking check (ship-scan) from shipping the order again with the old label's tracking.
  if (cover && SENT_BACK.includes(ctx.order.status)) {
    const reopened = await reopenAfterReplace(admin, order.id, { label_url: null, tracking_number: null }, null);
    if (!reopened.ok) {
      await dropAll(`Released: the order couldn't be set back to Completed (${reopened.error}).`);
      return refuse(500, `The order couldn't be set back to Completed for this label (${reopened.error}). Nothing was bought.`);
    }
    if (reopened.changed && reopened.from !== reopened.to) {
      const codes = pkgBags.map((b) => b.bag_code);
      const went = (cover.bagIds ?? []).map((id) => ctx.bags.find((b) => b.id === id)?.bag_code).filter(Boolean) as string[];
      const { error: eventErr } = await admin.from("order_events").insert({
        order_id: order.id,
        event_type: "status_updated",
        created_by: input.by,
        description: `Order set back to Completed by ${input.by ?? "staff"}: ${codes.length > 1 ? `bags ${bagCodesText(codes)} weren't` : `bag ${codes[0]} wasn't`} finished when the order's return label was bought${went.length ? ` (it took ${went.length === 1 ? "bag" : "bags"} ${bagCodesText(went)})` : ""}, so ${codes.length > 1 ? "they ship" : "it ships"} with ${codes.length > 1 ? "a label" : "its own label"} now.`,
        is_customer_visible: false,
        metadata: { bag_ids: pkgBags.map((b) => b.id), order_status_from: reopened.from, order_status_to: reopened.to, by: input.by },
      });
      if (eventErr) console.error("[bag label] reopen event not logged:", eventErr.message);
    }
    ctx = { ...ctx, order: await refreshOrder(admin, ctx.order) };
  }

  const fail = async (error: string) => {
    for (const r of claims) {
      const released = await releaseClaim(admin, r, error.slice(0, 1000));
      if (!released.ok) console.error("[bag label] couldn't mark the claim failed:", released.error);
    }
  };

  // What goes in the box: customs and the insurance share
  let valueCards: ValueCard[];
  try {
    valueCards = await readValueCards(admin, order.id);
  } catch (e) {
    const msg = `Couldn't read the bag's cards (${errText(e)}). Nothing was bought.`;
    await fail(msg);
    return refuse(500, msg);
  }
  // A refunded order's cards all go back (refunded ones too): they are what is in its packages
  const liveCount = returningBags(ctx.bags, ctx.ctx.cards, ctx.refundedOrder).length;
  const liveValueCards = valueCards.filter((x) => ctx.refundedOrder || x.status !== "refunded");
  // Every bag in the package, and the DO NOT WORK cards this package takes, count in what is in it (customs, insurance share)
  const pkgIds = pkgBags.map((b) => b.id);
  const carried = dngCardsFor(ctx, ctx.shipments, pkgIds).map((x) => x.id);
  const bagValueCards = liveValueCards.filter((x) => (x.bag_id !== null && pkgIds.includes(x.bag_id)) || carried.includes(x.id));
  const wholeOrder = bagIsWholeOrder(ctx, pkgIds);
  const customsCards = async () => customsCardsFor(valueCards, pkgIds, wholeOrder, carried);
  const insuranceCents = returnInsuranceCents(bagInsuranceFloorCents(order, bagValueCards, liveValueCards, liveCount), input.insuranceDeclaredValueCents);

  // The rate: the one chosen on the page, else (one tap) the service the customer paid for, else the cheapest
  let rateObjectId = typeof input.rateObjectId === "string" && input.rateObjectId.trim() ? input.rateObjectId.trim() : null;
  let knownAmount: string | null = null;
  if (!rateObjectId) {
    let quoted;
    try {
      quoted = await getReturnRates({ order, customsCards }, port);
    } catch (e) {
      const msg = `Failed to get rates: ${errText(e)}`;
      await fail(msg);
      return refuse(500, msg);
    }
    if (!quoted.ok) {
      await fail(quoted.error);
      return refuse(quoted.status, quoted.error);
    }
    const pick = quoted.rates.find((r) => r.paid) ?? quoted.rates[0];
    rateObjectId = pick.objectId;
    knownAmount = pick.amount;
  }

  const bought = await purchaseReturnLabel({
    order, rateObjectId, insuranceCents, customsCards, metadata: packageMetadata(pkgBags), knownAmount,
  }, port);
  if (!bought.ok) {
    if (bought.definite) {
      await fail(bought.error);
      return refuse(bought.status, bought.error);
    }
    // No clear answer once the purchase was sent: keep the claim(s), so nobody buys again blind
    const { error: noteErr } = await admin.from("bag_shipments")
      .update({ error: appendNote(claim.error, bought.error.slice(0, 1000)) }).eq("id", claim.id).eq("status", "claimed");
    if (noteErr) console.error("[bag label] couldn't note the unclear answer:", noteErr.message);
    return refuse(bought.status, `${bought.error} Shippo didn't answer clearly, so a label may or may not have been bought: check Shippo's label history before trying again.`, { uncertain: true });
  }

  const label: BoughtLabel = bought;
  const done = await finishBagPurchase(admin, ctx, claims, label, {
    by: input.by,
    insuranceCents: !bought.international && insuranceCents > 0 ? insuranceCents : null,
    now,
    recovered: false,
    replaces,
  });
  return shipIfLastPackage(admin, ctx, pkgBags, done, input.by, deps, replaces);
}

/**
 * One label for several bags that is the order's last package (every other
 * bag already went, in its own package or the whole-order label's, and no
 * card is outside a bag): the owner, Dec 7 2026, "When I do purchase one
 * label for both packages, mark the entire order as shipped back and input
 * that tracking #". The package is marked shipped right away (Mark shipped's
 * own step: the customer's email with its tracking, once) and the order goes
 * Shipped Back with that tracking number. A bag bought alone is as before
 * (Print, pack, Mark shipped). If marking it shipped fails, the label stays
 * bought and the message says to tap Mark shipped.
 */
async function shipIfLastPackage(
  admin: SupabaseClient,
  c: BagContext,
  pkgBags: readonly TrackBagRow[],
  done: ServiceAnswer<BuyBagLabelResponse>,
  by: string | null,
  deps: Deps,
  /** The label this one replaces ("Buy another return label"), if any: its Shippo refund note stays in the message. */
  replaces: BagShipmentRow | null = null,
): Promise<ServiceAnswer<BuyBagLabelResponse>> {
  if (!done.ok || pkgBags.length < 2 || done.body.existing) return done;
  const pkgIds = pkgBags.map((b) => b.id);
  const sent = sentWithOrderLabel(c);
  const { bags, looseCards } = c.refundedOrder
    ? { bags: returningBags(c.bags, c.ctx.cards, true), looseCards: [] as unknown[] }
    : liveBags(c.bags, orderCards(c));
  const othersGone = bags.every((b) => pkgIds.includes(b.id) || sent.includes(b.id)
    || c.shipments.some((s) => s.bag_id === b.id && SENT_SHIPMENT_STATUSES.includes(s.status)));
  if (!othersGone || looseCards.length > 0) return done;
  const shipped = await markBagShipped(admin, { bagId: pkgBags[0].id, by }, deps);
  if (!shipped.ok) {
    return { ...done, body: { ...done.body, message: `${done.body.message} It couldn't be marked shipped yet (${shipped.body.error}): tap Mark shipped.` } };
  }
  const tracking = shipped.body.shipment.trackingNumber;
  const shippedBackAndEmailed = shipped.body.emailed && shipped.body.orderShipped && SENT_BACK.includes(shipped.body.orderStatus);
  return {
    ok: true,
    status: 200,
    body: {
      ...done.body,
      shipment: shipped.body.shipment,
      shippedNow: true,
      orderStatus: shipped.body.orderStatus,
      message: [
        `One label bought for bags ${bagCodesText(pkgBags.map((b) => b.bag_code))}, the order's last package.`,
        // Anything short of that (the order not set to Shipped Back, an email that didn't send): Mark shipped's own words, which say what
        shippedBackAndEmailed
          ? `The order is marked Shipped Back${tracking ? ` with tracking ${tracking}` : ""}. The customer was emailed the tracking.`
          : shipped.body.message,
        replaces && !replaces.shipped_at ? "The earlier label was never marked shipped: if it wasn't used, ask Shippo to refund it." : "",
        "Print the label and pack the bags together.",
      ].filter(Boolean).join(" "),
    },
  };
}

// ─── POST shipped: the email, then the order ─────────────────────────────────

export async function markBagShipped(
  admin: SupabaseClient,
  input: { bagId: string; by: string | null },
  deps: Deps = {},
): Promise<ServiceAnswer<MarkShippedResponse>> {
  if (deps.preview ?? PREVIEW_MODE) return refuse(503, PREVIEW_MESSAGE);
  const now = () => deps.now?.() ?? new Date();

  let c: BagContext | null;
  try {
    c = await loadBagContext(admin, input.bagId);
  } catch (e) {
    return refuse(500, `Couldn't load this bag. Nothing was changed. (${errText(e)})`);
  }
  if (!c) return refuse(404, "Bag not found");
  if (!c.shipmentsReady) return refuse(500, SHIPMENTS_MIGRATION_ERROR.replace("Nothing was bought.", "Nothing was changed."), { shipmentsReady: false });

  // A bag that goes in one package with others: Mark shipped is the package's (through its lead)
  const own = liveShipmentOf(c.shipments, c.bag.id);
  if (own && !isPackageLead(own)) {
    const lead = leadOf(c.shipments, own);
    if (lead && LIVE_SHIPMENT_STATUSES.includes(lead.status)) {
      try {
        c = await loadBagContext(admin, lead.bag_id);
      } catch (e) {
        return refuse(500, `Couldn't load this bag's package. Nothing was changed. (${errText(e)})`);
      }
      if (!c) return refuse(404, "Bag not found");
    }
  }
  const ctx = c;
  const { bag, order } = ctx;
  const packages = (rows: readonly BagShipmentRow[]) => packageSummaries(ctx.bags, ctx.ctx.cards, rows, tierNamer(ctx), ctx.refundedOrder);

  let shipmentsNow = ctx.shipments;
  let live = liveShipmentOf(shipmentsNow, bag.id);
  if (!live) return refuse(409, "Buy this bag's return label first.");
  // A bag of the package a step behind (its save didn't reach it): it takes the label first
  if (live.package_id && await settlePackage(admin, shipmentsNow, live)) {
    shipmentsNow = (await readShipments(admin, [order.id]).catch(() => null))?.rows ?? shipmentsNow;
    live = liveShipmentOf(shipmentsNow, bag.id) ?? live;
  }
  if (live.status === "claimed") {
    return refuse(409, boughtOnClaim(live)
      ? "This bag's label was bought but isn't saved yet: tap Buy again to save it (nothing new is bought), then Mark shipped."
      : "The label is still being bought. Wait a few seconds, then try again.");
  }
  const leadRow = live;
  const pkgCodes = packageCodes(ctx, shipmentsNow, leadRow);
  // Already shipped (another tap, or earlier): nothing new for the bag, but
  // the order's ship-back step runs again if it failed or was skipped
  const already = async (row: BagShipmentRow): Promise<ServiceAnswer<MarkShippedResponse>> => {
    const fresh = await readShipments(admin, [order.id]).catch(() => null);
    const rows = fresh?.rows.length ? fresh.rows : shipmentsNow.map((s) => (s.id === row.id ? row : s));
    const back = await retryShipBack(admin, ctx, rows, now(), input.by);
    return {
      ok: true,
      status: 200,
      body: {
        shipment: liveView(rows, row), ...(pkgCodes ? { packageBags: pkgCodes } : {}), alreadyShipped: true, emailed: false, orderShipped: back.orderShipped,
        orderStatus: back.orderStatus, ...(back.notesEmailed ? { notesEmailed: back.notesEmailed } : {}), packages: packages(rows),
        message: [
          pkgCodes ? "This package was already marked shipped. No second email was sent." : "This bag was already marked shipped. No second email was sent.",
          back.changed ? "Every bag has shipped: the order is now Shipped Back." : "",
          back.problem ?? "",
        ].filter(Boolean).join(" "),
      },
    };
  };
  if (leadRow.status !== "purchased") return already(leadRow);

  // One tap wins: only the move purchased -> shipped sends the email (every bag of a package in one statement)
  const patch = { status: "shipped", shipped_at: now().toISOString(), shipped_by: input.by };
  const { data: won, error: winErr } = leadRow.package_id
    ? await admin.from("bag_shipments").update(patch).eq("package_id", leadRow.package_id).eq("status", "purchased").select(columnsFor(ctx))
    : await admin.from("bag_shipments").update(patch).eq("id", leadRow.id).eq("status", "purchased").select(columnsFor(ctx));
  if (winErr) return refuse(500, `Couldn't mark it shipped (${winErr.message}). Try again.`);
  const wonRows = (won as unknown as BagShipmentRow[] | null) ?? [];
  let shipment = wonRows.find((r) => r.id === leadRow.id);
  if (!shipment) {
    const again = await readShipments(admin, [order.id]).catch(() => ({ rows: [] as BagShipmentRow[], ready: true, packagesReady: ctx.packagesReady }));
    return already(liveShipmentOf(again.rows, bag.id) ?? leadRow);
  }
  // Read the order's shipments again now: two bags marked at the same moment
  // must not each see the other as unshipped (then neither ships the order)
  const fresh = await readShipments(admin, [order.id]).catch(() => null);
  const merge = (s: BagShipmentRow) => {
    const w = wonRows.find((x) => x.id === s.id);
    return w && s.status === "purchased" ? { ...s, ...w } : s;
  };
  const shipments = fresh?.rows.length ? fresh.rows.map(merge) : shipmentsNow.map((s) => wonRows.find((x) => x.id === s.id) ?? s);

  // The bags in this package (a bag alone: itself)
  const pkgBagIds = leadRow.package_id ? [...new Set([bag.id, ...wonRows.map((r) => r.bag_id), ...packageRowsOf(shipments, leadRow).map((r) => r.bag_id)])] : [bag.id];
  const codes = pkgBagIds.length > 1 ? pkgBagIds.map((id) => ctx.bags.find((b) => b.id === id)?.bag_code ?? "a bag") : null;
  // A refunded order: its bags with cards, refunded ones too (its status moves only as shipBackIfDone allows: a cancelled one stays cancelled)
  const liveBagList = returningBags(ctx.bags, ctx.ctx.cards, ctx.refundedOrder);
  // The order goes back in more than one package (other bags not in this one)
  const multi = liveBagList.some((b) => !pkgBagIds.includes(b.id));
  // (the bags that went in the order's whole-order label's package have gone too)
  const sentByOrderLabel = sentWithOrderLabel({ ...ctx, shipments });
  const allShipped = ctx.refundedOrder
    ? liveBagList.every((b) => sentByOrderLabel.includes(b.id) || shipments.some((s) => s.bag_id === b.id && SENT_SHIPMENT_STATUSES.includes(s.status)))
    : everyBagShipped(ctx.bags, ctx.ctx.cards, shipments, sentByOrderLabel);
  // (with the DO NOT WORK cards that went in this package: dngCardsFor, once this package's label is the order's first)
  const carriedIds = new Set(dngCardsFor(ctx, shipments, pkgBagIds).map((x) => x.id));
  const bagCards = ctx.ctx.cards.filter((x) => (x.bag_id !== null && pkgBagIds.includes(x.bag_id) && (ctx.refundedOrder || x.status !== "refunded")) || carriedIds.has(x.id));
  const names = cardList(bagCards.map((x) => x.card_name ?? "").filter(Boolean), codes ? 12 : 5);
  const tracking = shipment.tracking_number;

  // The customer's shipped email, with this package's tracking (the order page's email): ONE for every bag in it
  let emailed = false;
  let emailFailed = false;
  if (order.customer_email && tracking) {
    const note = multi
      ? `This package has ${bagCards.length === 1 ? "1 of your cards" : `${bagCards.length} of your cards`}${names ? `: ${names}` : ""}. ${allShipped ? "It's the last package of your order." : "Your other cards will ship separately."}`
      : codes
        ? `Everything comes back together in this one package: ${bagCards.length === 1 ? "your card" : `all ${bagCards.length} of your cards`}${names ? ` (${names})` : ""}.`
        : null;
    const sent = await sendReturnShippedEmail(order, { trackingNumber: tracking, trackingUrl: shipment.tracking_url }, note);
    emailed = sent.sent;
    emailFailed = !sent.sent;
    if (sent.sent) {
      // (every bag of the package: whichever row reads as the last to leave, its email went)
      const stamp = { email_sent_at: now().toISOString() };
      const { data: stamped } = leadRow.package_id
        ? await admin.from("bag_shipments").update(stamp).eq("package_id", leadRow.package_id).in("status", [...SENT_SHIPMENT_STATUSES]).select(columnsFor(ctx))
        : await admin.from("bag_shipments").update(stamp).eq("id", shipment.id).select(columnsFor(ctx));
      const mine = ((stamped as unknown as BagShipmentRow[] | null) ?? []).find((r) => r.id === shipment!.id);
      if (mine) shipment = mine;
    }
  }

  // The order's timeline: the customer sees each package of a split order
  const { error: eventErr } = await admin.from("order_events").insert({
    order_id: order.id,
    event_type: "bag_shipped",
    description: multi
      ? `Return package shipped with ${bagCards.length === 1 ? "1 of your cards" : `${bagCards.length} of your cards`}${names ? ` (${names})` : ""}.${tracking ? ` Tracking: ${tracking}` : ""}`
      : codes
        ? `Bags ${bagCodesText(codes)} shipped together in one package${input.by ? ` by ${input.by}` : ""}.${tracking ? ` Tracking: ${tracking}` : ""}`
        : `Bag ${bag.bag_code} shipped${input.by ? ` by ${input.by}` : ""}.${tracking ? ` Tracking: ${tracking}` : ""}`,
    is_customer_visible: multi,
    created_by: input.by,
    metadata: { bag_id: bag.id, shipment_id: shipment.id, by: input.by, emailed, ...(codes ? { package_id: leadRow.package_id, bag_ids: pkgBagIds } : {}) },
  });
  if (eventErr) console.error("[bag shipped] event not logged:", eventErr.message);

  // Every bag with live cards gone: the order is shipped back with THIS
  // (the last) package's tracking. The status email goes only when this
  // package's shipped email didn't (failed, or skipped)
  const back = await shipBackIfDone(admin, ctx, shipments, { shipment, emailSent: emailed }, input.by);

  const left = packages(shipments).filter((p) => p.status !== "shipped" && p.status !== "delivered" && !sentByOrderLabel.includes(p.bagId)).length;
  const loose = liveBags(ctx.bags, ctx.ctx.cards).looseCards.length;
  const message = [
    codes ? `Bags ${bagCodesText(codes)} went in one package.` : "",
    emailed ? "Marked shipped and the customer was emailed the tracking." : emailFailed ? "Marked shipped, but the customer's email didn't send." : "Marked shipped.",
    back.changed ? "Every bag has shipped: the order is Shipped Back." : "",
    back.changed && back.statusEmailed ? "The customer was sent the order's shipped-back email instead." : "",
    back.problem ?? "",
    !allShipped && left > 0 ? `${left === 1 ? "1 more bag" : `${left} more bags`} of this order still to ship.` : "",
    !allShipped && left === 0 && loose > 0
      ? `${loose === 1 ? "1 card" : `${loose} cards`} of this order ${loose === 1 ? "isn't" : "aren't"} in a bag (not received yet, or never bagged), so the order's status stays as it is.`
      : "",
  ].filter(Boolean).join(" ");

  return {
    ok: true,
    status: 200,
    body: {
      shipment: shipmentView(shipment), ...(codes ? { packageBags: codes } : {}), alreadyShipped: false, emailed, ...(emailFailed ? { emailFailed: true as const } : {}),
      orderShipped: back.orderShipped, orderStatus: back.orderStatus, ...(back.notesEmailed ? { notesEmailed: back.notesEmailed } : {}),
      packages: packages(shipments), message,
    },
  };
}

// ─── POST ship-manual: tracking entered by hand ─────────────────────────────

/** Before supabase/migrations/20261207_manual_tracking.sql, a shipment row needs a label file. */
export const MANUAL_TRACKING_MIGRATION_ERROR =
  "Typed-in tracking needs a database update first (supabase/migrations/20261207_manual_tracking.sql). Nothing was saved.";

/**
 * A bag (or several, one package) shipped with a label made somewhere else:
 * the owner, Dec 7 2026, "allow me to input shipping info for certain parts
 * of an order and have that tier shipped back with the other still not".
 * The same checks as buying its label (a bag the order's return label took
 * needs none; a bag finished after it may go even when the order says
 * Shipped Back or Delivered, which sets the order back to Completed first;
 * the ship check; a 'together' order's split), then a shipment row with the
 * typed carrier and tracking number and no label file, and Mark shipped's
 * own step at once: the customer's email with that tracking (once), and the
 * order goes Shipped Back only when every bag has gone. Typing the same
 * tracking number again answers as Mark shipped's repeat.
 */
export async function recordManualShipment(
  admin: SupabaseClient,
  input: {
    bagId: string;
    by: string | null;
    carrier: string;
    trackingNumber: string;
    service?: string | null;
    together?: readonly string[] | null;
    split?: boolean;
  },
  deps: Deps = {},
): Promise<ServiceAnswer<ManualShipmentResponse>> {
  if (deps.preview ?? PREVIEW_MODE) return refuse(503, PREVIEW_MESSAGE);
  const now = () => deps.now?.() ?? new Date();
  const manual = (a: ServiceAnswer<MarkShippedResponse>, lead: string | null): ServiceAnswer<ManualShipmentResponse> =>
    a.ok ? { ...a, body: { ...a.body, manual: true, message: [lead, a.body.message].filter(Boolean).join(" ") } } : a;

  let c: BagContext | null;
  try {
    c = await loadBagContext(admin, input.bagId);
  } catch (e) {
    return refuse(500, `Couldn't load this bag. Nothing was saved. (${errText(e)})`);
  }
  if (!c) return refuse(404, "Bag not found");
  if (!c.shipmentsReady) return refuse(500, SHIPMENTS_MIGRATION_ERROR.replace("Nothing was bought.", "Nothing was saved."), { shipmentsReady: false });
  const ctx = c;
  const { bag, order } = ctx;
  const together = [...new Set((input.together ?? []).filter((id) => id !== bag.id))];
  if (together.length && !ctx.packagesReady) return refuse(409, TOGETHER_MIGRATION_ERROR.replace("Nothing was bought.", "Nothing was saved."), { packagesReady: false });

  // Already a label (or a purchase) for this bag: the same number again is Mark shipped's repeat
  const live = liveShipmentOf(ctx.shipments, bag.id);
  if (live) {
    // (its package's other bags ticked again with it, a double tap: the same repeat)
    const inPackage = new Set(packageRowsOf(ctx.shipments, live).map((r) => r.bag_id));
    if (live.tracking_number === input.trackingNumber && together.every((x) => inPackage.has(x))) return manual(await markBagShipped(admin, { bagId: bag.id, by: input.by }, deps), null);
    if (live.status === "claimed") return refuse(409, "A label for this bag is being bought right now. Wait a few seconds, then reload. Nothing was saved.", { inProgress: true });
    return refuse(409, `Bag ${bag.bag_code} already has a return label${live.tracking_number ? ` (tracking ${live.tracking_number})` : ""}. To ship it with another, use "Buy another return label" first. Nothing was saved.`);
  }

  // The bags in this package: each a bag of this order that goes back, with no label of its own
  const returning = new Set(returningBags(ctx.bags, ctx.ctx.cards, ctx.refundedOrder).map((b) => b.id));
  const mates: TrackBagRow[] = [];
  for (const id of together) {
    const m = ctx.bags.find((b) => b.id === id);
    if (!m) return refuse(400, "A bag ticked to ship together isn't a bag of this order. Reload the page. Nothing was saved.");
    if (!returning.has(m.id)) return refuse(409, `Bag ${m.bag_code} doesn't go back in a package of its own. Untick it. Nothing was saved.`);
    if (liveShipmentOf(ctx.shipments, m.id)) return refuse(409, `Bag ${m.bag_code} already has its own return label. Untick it. Nothing was saved.`);
    mates.push(m);
  }
  if (mates.length && !returning.has(bag.id)) return refuse(409, `Bag ${bag.bag_code} doesn't go back in a package of its own. Enter the tracking from one of the other bags instead. Nothing was saved.`);
  const pkgBags: TrackBagRow[] = [bag, ...mates.sort((a, b) => a.bag_code.localeCompare(b.bag_code))];
  const many = pkgBags.length > 1;

  const cover = orderLabelCover(ctx);
  const inCover = pkgBags.find((b) => coversBag(cover, b.id));
  if (cover && inCover) {
    const error = inOrderLabelText(cover);
    return refuse(409, many ? `Bag ${inCover.bag_code}: ${error}` : error, { orderLabel: cover.label });
  }
  const pending = pendingReplacement(ctx.shipments, bag.id);
  const statusBlock = bagLabelStatusBlock(order.status, { refundedOrder: ctx.refundedOrder, replacing: !!cover || !!pending });
  if (statusBlock) return refuse(409, statusBlock.replace("Nothing was bought.", "Nothing was saved."));
  for (const b of pkgBags) {
    const block = shipCheckBlock(bagCheck({ ...ctx, bag: b }), { refundedOrder: ctx.refundedOrder });
    if (block) return refuse(409, many ? `Bag ${b.bag_code}: ${block}` : block);
  }
  // The customer asked for everything in one package: leaving out a bag still to ship takes staff's split
  if (ctx.shipMode === "together" && ctx.packagesReady && !input.split && !pending) {
    const inPackage = new Set(pkgBags.map((b) => b.id));
    const leftOut = ctx.bags
      .filter((b) => returning.has(b.id) && !inPackage.has(b.id) && !liveShipmentOf(ctx.shipments, b.id) && !coversBag(cover, b.id))
      .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || a.bag_code.localeCompare(b.bag_code));
    if (leftOut.length) {
      const codes = cardList(leftOut.map((b) => b.bag_code), 6);
      return refuse(409, `The customer asked for everything in one package, and bag ${codes} ${leftOut.length === 1 ? "isn't" : "aren't"} in this one. Tick ${leftOut.length === 1 ? "it" : "them"} if ${leftOut.length === 1 ? "it" : "they"} went in the same box, or choose to ship ${many ? "these bags" : "this bag"} on ${many ? "their" : "its"} own. Nothing was saved.`, { splitNeeded: true, leftOut: leftOut.map((b) => b.bag_code) });
    }
  }

  // The order back in the shop (as buying the label does): the order's return label took other bags and
  // set it Shipped Back or Delivered (below, once this package's rows are saved), or this bag's earlier
  // label was set aside (here, as buyBagLabel does before its claim)
  const reopenForCover = !!cover && SENT_BACK.includes(order.status);
  if (!reopenForCover && pending && (SENT_BACK.includes(order.status) || (!!order.return_label_url && order.return_label_url === pending.label_url))) {
    const reopened = await reopenOrder(admin, ctx, pending);
    if (!reopened.ok) return refuse(500, `The order couldn't be set back to Completed for this package (${reopened.error}). Nothing was saved.`);
  }

  // The package's rows, bought-like ('purchased', no label file): Mark shipped below moves them on
  const at = now().toISOString();
  const packageId = mates.length ? crypto.randomUUID() : null;
  const carrierName = input.carrier;
  // (another carrier's name: a general tracking page, never a guess at USPS)
  const trackingUrl = trackingLink(input.trackingNumber, isListedCarrier(carrierName) ? carrierName : "other", null);
  const rows = pkgBags.map((b, i) => {
    const prior = pendingReplacement(ctx.shipments, b.id);
    return {
      ...(packageId ? { id: i === 0 ? packageId : crypto.randomUUID(), package_id: packageId } : {}),
      replaces_id: prior?.id ?? null,
      bag_id: b.id, order_id: order.id, status: "purchased", created_by: input.by, claimed_at: at, purchased_at: at,
      label_url: null, tracking_number: input.trackingNumber, tracking_url: trackingUrl, carrier: carrierName, service: input.service ?? null,
    };
  });
  const { data: inserted, error: insErr } = await admin.from("bag_shipments").insert(rows).select("id");
  if (insErr || (inserted?.length ?? 0) !== rows.length) {
    if (insErr?.code === "23514" && /label_shape/.test(insErr.message ?? "")) return refuse(500, MANUAL_TRACKING_MIGRATION_ERROR);
    if (insErr?.code === "23505") return refuse(409, "A label for this bag (or a bag ticked with it) was bought or entered meanwhile. Reload the page. Nothing was saved.", { inProgress: true });
    if (isMissingPackageColumn(insErr)) return refuse(409, TOGETHER_MIGRATION_ERROR.replace("Nothing was bought.", "Nothing was saved."), { packagesReady: false });
    return refuse(500, `Couldn't save the tracking (${insErr?.message ?? "no row"}). Nothing was saved.`);
  }

  // Only now, with this package's rows saved (as buyBagLabel reopens only after its claim): a save that
  // fails leaves the order as it was, so the tracking check (ship-scan) never ships it again from the
  // old label's tracking. If the order can't be reopened, the rows (nothing sent yet) are taken back.
  let reopenedFrom: string | null = null;
  if (reopenForCover) {
    const reopened = await reopenAfterReplace(admin, order.id, { label_url: null, tracking_number: null }, null);
    if (!reopened.ok) {
      const ids = ((inserted ?? []) as { id: string }[]).map((r) => r.id);
      const { error: undoErr } = await admin.from("bag_shipments").delete().in("id", ids).eq("status", "purchased");
      if (undoErr) console.error("[bag tracking] typed-in rows not taken back:", undoErr.message);
      return refuse(500, `The order couldn't be set back to Completed for this package (${reopened.error}). ${undoErr ? "Reload the page before trying again." : "Nothing was saved."}`);
    }
    if (reopened.changed && reopened.from !== reopened.to) reopenedFrom = reopened.from;
  }

  const codes = pkgBags.map((b) => b.bag_code);
  const what = [carrierName, input.service].filter(Boolean).join(" ");
  const went = (cover?.bagIds ?? []).map((id) => ctx.bags.find((b) => b.id === id)?.bag_code).filter(Boolean) as string[];
  const { error: eventErr } = await admin.from("order_events").insert({
    order_id: order.id,
    event_type: "bag_label_bought",
    created_by: input.by,
    description: `Tracking entered by hand for ${many ? `bags ${bagCodesText(codes)} (one package)` : `bag ${bag.bag_code}`} (${what}) by ${input.by ?? "staff"}: no label was bought here. Tracking: ${input.trackingNumber}`
      + (reopenedFrom ? ` The order was set back to Completed first: ${many ? "these bags weren't" : "this bag wasn't"} finished when the order's return label was bought${went.length ? ` (it took ${went.length === 1 ? "bag" : "bags"} ${bagCodesText(went)})` : ""}.` : ""),
    is_customer_visible: false,
    metadata: { bag_id: bag.id, bag_ids: pkgBags.map((b) => b.id), by: input.by, manual: true, carrier: carrierName, ...(packageId ? { package_id: packageId } : {}), ...(reopenedFrom ? { order_status_from: reopenedFrom, order_status_to: "completed" } : {}) },
  });
  if (eventErr) console.error("[bag tracking] event not logged:", eventErr.message);

  const shipped = await markBagShipped(admin, { bagId: bag.id, by: input.by }, deps);
  const lead = `Tracking ${input.trackingNumber} saved for ${many ? `bags ${bagCodesText(codes)}` : `bag ${bag.bag_code}`}.`;
  if (!shipped.ok) {
    return refuse(shipped.status, `${lead} It wasn't marked shipped yet: ${shipped.body.error} Tap Mark shipped to finish.`);
  }
  return manual(shipped, lead);
}

// ─── The order page: no whole-order label while a bag label is live ──────────

/**
 * Whether a bag of this order has a live label (bought, being bought,
 * shipped): `null` when that couldn't be read (the caller must not buy).
 * False when the table isn't there yet (nothing to protect).
 */
export async function bagLabelsLive(admin: SupabaseClient, orderId: string): Promise<{ live: boolean; error: string | null }> {
  const { data, error } = await admin.from("bag_shipments").select("id")
    .eq("order_id", orderId).not("bag_id", "is", null).in("status", [...LIVE_SHIPMENT_STATUSES]).limit(1);
  if (error) {
    if (isMissingShipmentsTable(error)) return { live: false, error: null };
    return { live: false, error: error.message };
  }
  return { live: (data?.length ?? 0) > 0, error: null };
}

/**
 * A bag of this order has a live label (or one being bought): the order
 * page must not buy a whole-order label. False when the table isn't there
 * yet; a read error counts as live (don't buy blind).
 */
export async function bagLabelInFlight(admin: SupabaseClient, orderId: string): Promise<boolean> {
  const res = await bagLabelsLive(admin, orderId);
  if (res.error) console.error("[return-label] couldn't check bag labels:", res.error);
  return res.live || !!res.error;
}

/**
 * The admin order page's "delivered from orders.tracking_number" must wait:
 * the order ships bag by bag (live bag labels) and not every package is
 * delivered yet (the order's tracking number is only the last package's).
 * True on a read error (the sync decides later); false before the migration.
 */
export async function bagShipmentsHoldDelivery(admin: SupabaseClient, orderId: string): Promise<boolean> {
  const { data, error } = await admin.from("bag_shipments").select("status")
    .eq("order_id", orderId).not("bag_id", "is", null).in("status", [...LIVE_SHIPMENT_STATUSES]);
  if (error) {
    if (isMissingShipmentsTable(error)) return false;
    console.error("[order page] bag shipments not read, delivered left to the sync:", error.message);
    return true;
  }
  const rows = (data ?? []) as { status: string }[];
  return rows.length > 0 && !rows.every((r) => r.status === "delivered");
}

// ─── Delivered (sync-delivered) ──────────────────────────────────────────────

type DeliveryCard = { id: string; order_id: string; bag_id: string | null; status: string | null; tier: string | null; awaiting_arrival: boolean | null; completed: boolean | null };
type DeliveryBag = { id: string; order_id: string; bag_code: string; tier: string };

export type BagDeliveries = {
  shipmentsDelivered: number;
  ordersDelivered: string[];
  /**
   * Orders shipped wholly bag by bag, and orders with a bag's package still
   * on its way: the caller must not mark them from orders.tracking_number.
   */
  bagOrderIds: Set<string>;
  /**
   * Something couldn't be read or written (not "the table isn't there
   * yet"): `bagOrderIds` may be incomplete, so the caller must skip its
   * orders.tracking_number pass this run (fail closed; the next run retries).
   */
  failed: boolean;
};

/**
 * The bag shipments in Shippo's tracking map: each shipped one whose tracking
 * says DELIVERED becomes delivered. An order counts as shipped bag by bag
 * (`bagOrderIds`) only when every bag with live cards has a shipped or
 * delivered shipment (and no live card is outside a bag); one shipped partly
 * by hand is left to the caller's orders.tracking_number check. Such an
 * order that is Shipped Back becomes Delivered (`markOrdersDelivered`, the
 * usual event) once every package is delivered. `orderIds` (the orders the
 * caller would mark from orders.tracking_number) are checked too. Never
 * throws; before the migration it does nothing (and isn't `failed`).
 */
export async function syncBagDeliveries(
  admin: SupabaseClient,
  trackingToStatus: ReadonlyMap<string, string>,
  orderIds: readonly string[],
  markOrdersDelivered: (ids: string[]) => Promise<string[]>,
  deps: Deps = {},
): Promise<BagDeliveries> {
  const now = deps.now?.() ?? new Date();
  const answer = (over: Partial<BagDeliveries> = {}): BagDeliveries =>
    ({ shipmentsDelivered: 0, ordersDelivered: [], bagOrderIds: new Set<string>(), failed: false, ...over });
  let open: BagShipmentRow[];
  try {
    open = await fetchAll<BagShipmentRow>((from, to) =>
      admin.from("bag_shipments").select(SHIPMENT_COLUMNS).eq("status", "shipped").not("bag_id", "is", null).order("id").range(from, to));
  } catch (e) {
    const message = errText(e);
    if (isMissingShipmentsTable({ message })) {
      console.warn("[sync-delivered] bag_shipments isn't in the database (20261125_bag_shipments.sql not applied): no bag shipments, orders go by their tracking number as before.");
      return answer();
    }
    console.error("[sync-delivered] bag shipments not read:", message);
    return answer({ failed: true });
  }

  let shipmentsDelivered = 0;
  let failed = false;
  try {
    // 1. Each package
    const arrived = open.filter((s) => s.tracking_number && trackingToStatus.get(s.tracking_number) === "DELIVERED").map((s) => s.id);
    for (const ids of chunks(arrived, 50)) {
      const { data, error } = await admin.from("bag_shipments").update({ status: "delivered", delivered_at: now.toISOString() })
        .in("id", ids).eq("status", "shipped").select("id");
      if (error) {
        console.error("[sync-delivered] bag shipment update failed:", error.message);
        failed = true;
      }
      shipmentsDelivered += data?.length ?? 0;
    }

    // 2. Their orders (and the caller's), once every package is in
    const candidates = [...new Set([...open.map((s) => s.order_id), ...orderIds])];
    const read = await readShipments(admin, candidates);
    if (!read.ready) return answer({ shipmentsDelivered });
    const shipments = read.rows;
    const ids = [...new Set(shipments.filter((s) => LIVE_SHIPMENT_STATUSES.includes(s.status)).map((s) => s.order_id))];
    if (ids.length === 0) return answer({ shipmentsDelivered, failed });
    const [orders, bags, cards] = await Promise.all([
      Promise.all(chunks(ids).map(async (part) => {
        const { data, error } = await admin.from("orders").select("id, status").in("id", part);
        if (error) throw new Error(error.message);
        return (data ?? []) as { id: string; status: string }[];
      })).then((p) => p.flat()),
      Promise.all(chunks(ids).map((part) => fetchAll<DeliveryBag>((from, to) =>
        admin.from("tier_bags").select("id, order_id, bag_code, tier").in("order_id", part).order("id").range(from, to)))).then((p) => p.flat()),
      Promise.all(chunks(ids).map((part) => fetchAll<DeliveryCard>((from, to) =>
        admin.from("cards").select("id, order_id, bag_id, status, tier, awaiting_arrival, completed").in("order_id", part).order("id").range(from, to)))).then((p) => p.flat()),
    ]);
    const of = <T extends { order_id: string }>(rows: readonly T[], id: string) => rows.filter((r) => r.order_id === id);
    // Shipped wholly bag by bag: every bag with live cards has gone in its own package
    const bagOrderIds = new Set(ids.filter((id) => everyBagShipped(of(bags, id), of(cards, id), of(shipments, id))));
    const done = orders
      .filter((o) => o.status === "shipped_back" && bagOrderIds.has(o.id))
      .filter((o) => everyBagDelivered(of(bags, o.id), of(cards, o.id), of(shipments, o.id)))
      .map((o) => o.id);
    const ordersDelivered = done.length ? await markOrdersDelivered(done) : [];
    // A bag's package still on its way: the order waits for it (its tracking number may be another
    // package's, as when the order's return label took some bags and a later bag shipped on its own)
    const arrivedIds = new Set(arrived);
    for (const s of open) if (!arrivedIds.has(s.id)) bagOrderIds.add(s.order_id);
    return answer({ shipmentsDelivered, ordersDelivered, bagOrderIds, failed });
  } catch (e) {
    console.error("[sync-delivered] bag deliveries failed:", errText(e));
    return answer({ shipmentsDelivered, failed: true });
  }
}

/**
 * Bag shipments whose label has no tracking number yet (sync-return-tracking
 * fills them from Shippo by label URL). [] before the migration.
 */
export async function shipmentsMissingTracking(admin: SupabaseClient): Promise<Pick<BagShipmentRow, "id" | "order_id" | "label_url" | "status" | "package_id">[]> {
  type Row = Pick<BagShipmentRow, "id" | "order_id" | "label_url" | "status" | "package_id">;
  // (package_id: a package's rows share one label, so the caller logs it once, on the lead; absent before 20261201_ship_together.sql)
  const read = (columns: string) => fetchAll<Row>((from, to) =>
    admin.from("bag_shipments").select(columns)
      .in("status", ["purchased", "shipped"]).not("bag_id", "is", null).is("tracking_number", null).not("label_url", "is", null)
      .order("id").range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>);
  try {
    return await read("id, order_id, label_url, status, package_id");
  } catch (e) {
    const message = errText(e);
    if (isMissingPackageColumn({ message })) {
      try {
        return await read("id, order_id, label_url, status");
      } catch (e2) {
        console.error("[sync-return-tracking] bag shipments not read:", errText(e2));
        return [];
      }
    }
    if (!isMissingShipmentsTable({ message })) console.error("[sync-return-tracking] bag shipments not read:", message);
    return [];
  }
}

/**
 * sync-return-tracking: of these orders, those shipped bag by bag (a live
 * bag label) and their LAST package to leave (null while none has), whose
 * tracking the order carries (never the first label's, which is
 * orders.return_label_url). `failed`: couldn't be read (fill no order this
 * run); before the migration nothing is a bag order.
 */
export async function latestShippedBags(
  admin: SupabaseClient,
  orderIds: readonly string[],
): Promise<{ failed: boolean; byOrder: Map<string, BagShipmentRow | null> }> {
  const byOrder = new Map<string, BagShipmentRow | null>();
  if (orderIds.length === 0) return { failed: false, byOrder };
  let rows: BagShipmentRow[];
  try {
    const read = await readShipments(admin, orderIds);
    if (!read.ready) {
      console.warn("[sync-return-tracking] bag_shipments isn't in the database (20261125_bag_shipments.sql not applied): no bag orders, filled from return_label_url as before.");
      return { failed: false, byOrder };
    }
    rows = read.rows;
  } catch (e) {
    console.error("[sync-return-tracking] bag shipments not read:", errText(e));
    return { failed: true, byOrder };
  }
  for (const id of new Set(rows.filter((s) => LIVE_SHIPMENT_STATUSES.includes(s.status)).map((s) => s.order_id))) {
    byOrder.set(id, latestSentShipment(rows.filter((s) => s.order_id === id)));
  }
  return { failed: false, byOrder };
}

/** How many bag shipments are out (shipped, not delivered yet); 0 before the migration. */
export async function countOpenBagShipments(admin: SupabaseClient): Promise<number> {
  const { count, error } = await admin.from("bag_shipments").select("id", { count: "exact", head: true }).eq("status", "shipped").not("bag_id", "is", null);
  if (error) {
    if (!isMissingShipmentsTable(error)) console.error("[sync-delivered] bag shipments not counted:", error.message);
    return 0;
  }
  return count ?? 0;
}
