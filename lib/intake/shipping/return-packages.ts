import { isDngTier } from "@/lib/intake/codes";
import type { SupabaseClient } from "@supabase/supabase-js";
import { trackingLink } from "@/lib/tracking-carrier";
import { cardList, isMissingPackageColumn, returnPackagesToShow } from "@/lib/intake/shipping/types";

/**
 * The customer's order pages (/orders/<number>, /account/orders/<id>): one
 * return tracking panel per package when the order ships back in several
 * bags. [] means "show the order's single return tracking number as before"
 * (every single-bag order, every order from before per-bag labels, and any
 * read error, including before the bag_shipments migration). Bags shipped
 * together (one label: bag_shipments.package_id) are one package, listing
 * the cards of every bag in it.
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
    const show = returnPackagesToShow(order.tracking_number ?? null, rows);
    if (show.length === 0) return [];
    const all = cards.filter((c) => c.status !== "refunded");
    // DO NOT WORK / DNG cards have no package of their own (unless every card is DNG): they ride in the first one
    const alone = all.length > 0 && all.every((c) => isDngTier(c.tier));
    const live = alone ? all : all.filter((c) => !isDngTier(c.tier));
    const dngCards = alone ? [] : all.filter((c) => isDngTier(c.tier) && c.bag_id);
    // Bags shipped together count as one package
    const packed = new Map(rows.filter((s) => s.package_id).map((s) => [s.bag_id, s.package_id as string]));
    const bagIdsOf = (s: ShipmentRow) => (s.package_id ? rows.filter((r) => r.package_id === s.package_id).map((r) => r.bag_id) : [s.bag_id]);
    const bagCount = new Set(live.map((c) => c.bag_id).filter(Boolean).map((id) => packed.get(id as string) ?? id)).size;
    const total = Math.max(bagCount, show.length);
    return show.map((s, i) => ({
      id: s.id,
      label: total > 1 ? `Return Tracking: Package ${i + 1} of ${total}` : "Return Tracking",
      number: s.tracking_number as string,
      href: trackingLink(s.tracking_number as string, s.carrier, s.tracking_url),
      delivered: s.status === "delivered",
      cards: cardList([...live.filter((c) => !!c.bag_id && bagIdsOf(s).includes(c.bag_id)), ...(i === 0 ? dngCards : [])].map((c) => c.card_name ?? "")),
    }));
  } catch {
    return [];
  }
}
