import { isDngTier } from "@/lib/intake/codes";
import type { SupabaseClient } from "@supabase/supabase-js";
import { trackingLink } from "@/lib/tracking-carrier";
import { isRefundedOrder } from "@/lib/intake/refunded-order";
import { orderLabelBagIds, readOrderLabelTimes } from "@/lib/intake/shipping/bag-shipments";
import { TRACK_BAG_COLUMNS, TRACK_CARD_COLUMNS, type TrackBagRow, type TrackCardRow } from "@/lib/intake/tracking/summaries";
import { cardList, isMissingPackageColumn, LIVE_SHIPMENT_STATUSES, returningBags, returnPackagesToShow } from "@/lib/intake/shipping/types";

/**
 * The customer's order pages (/orders/<number>, /account/orders/<id>): one
 * return tracking panel per package when the order ships back in several
 * bags. [] means "show the order's single return tracking number as before"
 * (every single-bag order, every order from before per-bag labels, and any
 * read error, including before the bag_shipments migration). Bags shipped
 * together (one label: bag_shipments.package_id) are one package, listing
 * the cards of every bag in it.
 *
 * A whole-order label (bought on the order page or the old site: the order's
 * return_label_url, not a bag's) took only the bags finished when it was
 * bought (orderLabelBagIds); a bag finished later ships with a label of its
 * own (CD-2383, owner, Dec 7 2026), and the order then carries that
 * package's tracking. Once such a bag package has shipped, the whole-order
 * label's package is listed too, first (it left first), with its own
 * tracking and the cards of the bags it took. A whole-order label with no
 * bag package after it stays the order's single tracking number, as before.
 */

export type ReturnPackage = {
  id: string;
  /** "Return Tracking: Package 1 of 2" */
  label: string;
  number: string;
  href: string;
  delivered: boolean;
  /** "Charizard, Blastoise" (the cards in it) */
  cards: string;
};

type ShipmentRow = {
  id: string; bag_id: string; status: string; tracking_number: string | null; tracking_url: string | null; carrier: string | null;
  /** 20261201_ship_together.sql (absent before it): the rows of one package share it. */
  package_id?: string | null;
};
/** `tier`: cards.tier when read ('dng': DO NOT WORK / DNG, no package of its own). */
type CardRow = { bag_id?: string | null; status?: string | null; card_name?: string | null; tier?: string | null };

export async function loadReturnPackages(
  admin: SupabaseClient,
  order: { id: string; tracking_number?: string | null },
  cards: readonly CardRow[],
): Promise<ReturnPackage[]> {
  try {
    const read = (columns: string) => admin
      .from("bag_shipments")
      .select(columns)
      .eq("order_id", order.id)
      .not("bag_id", "is", null)
      .in("status", ["shipped", "delivered"])
      .order("shipped_at", { ascending: true })
      .order("id");
    let { data, error } = await read("id, bag_id, status, tracking_number, tracking_url, carrier, package_id");
    if (error && isMissingPackageColumn(error)) ({ data, error } = await read("id, bag_id, status, tracking_number, tracking_url, carrier"));
    if (error || !data) return [];
    const rows = data as unknown as ShipmentRow[];
    // Every bag package that left; a whole-order label bought before them is a package of its own, first
    const sent = returnPackagesToShow(null, rows);
    const first = sent.length ? await orderLabelPackage(admin, order.id, sent) : null;
    const show = first ? sent : returnPackagesToShow(order.tracking_number ?? null, rows);
    if (show.length === 0) return [];
    const all = cards.filter((c) => c.status !== "refunded");
    // DO NOT WORK / DNG cards have no package of their own (unless every card is DNG): they ride in the first one
    const alone = all.length > 0 && all.every((c) => isDngTier(c.tier));
    const live = alone ? all : all.filter((c) => !isDngTier(c.tier));
    const dngCards = alone ? [] : all.filter((c) => isDngTier(c.tier) && c.bag_id);
    // Bags shipped together count as one package, and so do the bags of the whole-order label's package
    const packed = new Map(rows.filter((s) => s.package_id).map((s) => [s.bag_id, s.package_id as string]));
    const covered = new Set(first?.bagIds ?? []);
    const packageOf = (bagId: string) => (covered.has(bagId) ? ORDER_LABEL_PACKAGE : packed.get(bagId) ?? bagId);
    const bagIdsOf = (s: ShipmentRow) => (s.package_id ? rows.filter((r) => r.package_id === s.package_id).map((r) => r.bag_id) : [s.bag_id]);
    const bagCount = new Set(live.map((c) => c.bag_id).filter(Boolean).map((id) => packageOf(id as string))).size;
    const packages: (Omit<ReturnPackage, "label" | "cards"> & { bagIds: string[] })[] = [
      ...(first ? [first] : []),
      ...show.map((s) => ({
        id: s.id,
        number: s.tracking_number as string,
        href: trackingLink(s.tracking_number as string, s.carrier, s.tracking_url),
        delivered: s.status === "delivered",
        bagIds: bagIdsOf(s),
      })),
    ];
    const total = Math.max(bagCount, packages.length);
    return packages.map((p, i) => ({
      id: p.id,
      label: total > 1 ? `Return Tracking: Package ${i + 1} of ${total}` : "Return Tracking",
      number: p.number,
      href: p.href,
      delivered: p.delivered,
      cards: cardList([...live.filter((c) => !!c.bag_id && p.bagIds.includes(c.bag_id)), ...(i === 0 ? dngCards : [])].map((c) => c.card_name ?? "")),
    }));
  } catch {
    return [];
  }
}

/** The whole-order label's package, for counting packages (no bag or package id looks like it). */
const ORDER_LABEL_PACKAGE = "order-label";

type LabelOrder = {
  status?: string | null;
  payment_status?: string | null;
  return_label_url?: string | null;
  outbound_tracking_number?: string | null;
  outbound_tracking_url?: string | null;
  outbound_carrier?: string | null;
};
type OwnLabelRow = { bag_id: string; status: string; label_url: string | null; order_label: boolean | null };

const isLive = (status: string) => (LIVE_SHIPMENT_STATUSES as readonly string[]).includes(status);

/**
 * The order's whole-order label as a package, when bag packages (`sent`)
 * left after it: its tracking (orders.outbound_tracking_number, else its
 * record's or the "Return label purchased ... Tracking: X" line on the
 * order's timeline), its link, delivered (a "Marked Delivered" line since
 * it was bought, or the order is delivered) and the bags it took
 * (orderLabelBagIds; when that is every bag, the bags finished now), never
 * a bag with a label of its own. Null when the order's return label is a
 * bag's (its first bag label is mirrored there) or there is none, when its
 * tracking number isn't known or is a bag package's, and on any failed read
 * (the page then shows what it showed before). Never throws.
 */
async function orderLabelPackage(
  admin: SupabaseClient,
  orderId: string,
  sent: readonly ShipmentRow[],
): Promise<(Omit<ReturnPackage, "label" | "cards"> & { bagIds: string[] }) | null> {
  try {
    const [orderRes, ownRes] = await Promise.all([
      admin.from("orders").select("*").eq("id", orderId).maybeSingle(),
      admin.from("bag_shipments").select("bag_id, status, label_url, order_label").eq("order_id", orderId).not("bag_id", "is", null),
    ]);
    if (orderRes.error || ownRes.error || !orderRes.data) return null;
    const order = orderRes.data as LabelOrder;
    const labelUrl = order.return_label_url;
    if (!labelUrl) return null;
    const own = (ownRes.data ?? []) as unknown as OwnLabelRow[];
    if (own.some((s) => s.label_url === labelUrl || (!!s.order_label && isLive(s.status)))) return null;
    const times = await readOrderLabelTimes(admin, { id: orderId, return_label_url: labelUrl });
    const number = order.outbound_tracking_number?.trim() || times.trackingNumber?.trim() || null;
    if (!number || sent.some((s) => s.tracking_number === number)) return null;
    const [bagsRes, cardsRes] = await Promise.all([
      admin.from("tier_bags").select(TRACK_BAG_COLUMNS).eq("order_id", orderId),
      admin.from("cards").select(TRACK_CARD_COLUMNS).eq("order_id", orderId),
    ]);
    if (bagsRes.error || cardsRes.error) return null;
    const bags = (bagsRes.data ?? []) as unknown as TrackBagRow[];
    const orderCards = (cardsRes.data ?? []) as unknown as TrackCardRow[];
    const refunded = isRefundedOrder(order, orderCards);
    const took = orderLabelBagIds(bags, orderCards, refunded, times.boughtAt)
      ?? returningBags(bags, orderCards, refunded)
        .filter((b) => refunded || orderCards.filter((c) => c.bag_id === b.id && c.status !== "refunded").every((c) => !!c.completed))
        .map((b) => b.id);
    const ownLabel = new Set(own.filter((s) => isLive(s.status)).map((s) => s.bag_id));
    return {
      id: `order-label-${orderId}`,
      number,
      href: trackingLink(number, order.outbound_carrier ?? null, order.outbound_tracking_url ?? null),
      delivered: !!times.deliveredAt || order.status === "delivered",
      bagIds: took.filter((id) => !ownLabel.has(id)),
    };
  } catch {
    return null;
  }
}
