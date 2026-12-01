import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { loadTierNames } from "@/lib/intake/data";
import type { StageEventRow } from "@/lib/intake/types";
import { LOCATION_REF_COLUMNS, locationRef } from "@/lib/intake/tracking/places";
import { TRACK_CARD_PREGRADE_COLUMNS, orderPregrade } from "@/lib/intake/tracking/pregrade";
import { PREGRADE_SERVICE_IDS } from "@/lib/pregrade";
import {
  TRACK_BAG_COLUMNS, TRACK_CARD_COLUMNS, TRACK_CARD_NOTE_COLUMNS, TRACK_ORDER_COLUMNS, TRACK_ORDER_NOTE_COLUMNS,
  type SummaryContext, type TrackBagRow, type TrackCardRow, type TrackOrderRow,
} from "@/lib/intake/tracking/summaries";
import type { LocationRef, LocationRow, TrackOrderPregrade } from "@/lib/intake/tracking/types";

/**
 * Reads shared by the tracking services (server only): every card, bag and
 * stage event of some orders, and every place. Throws on a failed read (the
 * callers turn it into { ok: false, status: 500 }).
 */

const CHUNK = 100;
const chunks = <T>(xs: readonly T[], n = CHUNK): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
export { chunks };

/** Every place by id (a small table: stations, a slot per due date, a few others). */
export async function loadLocationRefs(admin: SupabaseClient): Promise<Map<string, LocationRef>> {
  const rows = await fetchAll<Pick<LocationRow, "id" | "code" | "name" | "kind" | "station" | "serial" | "stage">>((from, to) =>
    admin.from("locations").select(LOCATION_REF_COLUMNS).order("id").range(from, to));
  return new Map(rows.map((r) => [r.id, locationRef(r)]));
}

export type OrdersContext = SummaryContext & {
  orders: Map<string, TrackOrderRow>;
  bags: Map<string, TrackBagRow>;
  events: Map<string, StageEventRow[]>;
  locations: Map<string, LocationRef>;
  /** Every card of the orders (refunded and not received included). */
  cards: TrackCardRow[];
  /** With `pregrade`: each order's pre-grades (null: none). */
  pregrades?: Map<string, TrackOrderPregrade | null>;
};

/**
 * Orders, all their cards and bags, their stage events (newest first per
 * order), every place and the tier names. `notes`: also the cards' and the
 * orders' notes (the Scan page's reads: summaries then carry them, cardNotes).
 * `pregrade`: also each card's pre-grade columns and each order's pre-grade
 * service lines (`pregrades`; summaries then carry `pregrade` and
 * `orderPregrade`: lib/intake/tracking/pregrade.ts). Read only.
 */
export async function loadOrdersContext(admin: SupabaseClient, orderIds: readonly string[], opts: { notes?: boolean; pregrade?: boolean } = {}): Promise<OrdersContext> {
  const ids = [...new Set(orderIds.filter(Boolean))];
  const orderColumns: string = opts.notes ? `${TRACK_ORDER_COLUMNS}, ${TRACK_ORDER_NOTE_COLUMNS}` : TRACK_ORDER_COLUMNS;
  const cardColumns: string = [TRACK_CARD_COLUMNS, opts.notes ? TRACK_CARD_NOTE_COLUMNS : null, opts.pregrade ? TRACK_CARD_PREGRADE_COLUMNS : null]
    .filter(Boolean).join(", ");
  const [orders, cards, bags, events, locations, tierNames, pregradeLines] = await Promise.all([
    Promise.all(chunks(ids).map(async (part) => {
      const { data, error } = await admin.from("orders").select(orderColumns).in("id", part).overrideTypes<TrackOrderRow[], { merge: false }>();
      if (error) throw new Error(error.message);
      return data ?? [];
    })).then((p) => p.flat()),
    Promise.all(chunks(ids).map((part) => fetchAll<TrackCardRow>((from, to) =>
      admin.from("cards").select(cardColumns).in("order_id", part).order("id").range(from, to).overrideTypes<TrackCardRow[], { merge: false }>()))).then((p) => p.flat()),
    Promise.all(chunks(ids).map((part) => fetchAll<TrackBagRow>((from, to) =>
      admin.from("tier_bags").select(TRACK_BAG_COLUMNS).in("order_id", part).order("id").range(from, to)))).then((p) => p.flat()),
    Promise.all(chunks(ids).map((part) => fetchAll<StageEventRow & { order_id: string }>((from, to) =>
      admin.from("order_events").select("order_id, event_type, description, metadata, created_at").in("order_id", part)
        .in("event_type", ["stage_update", "round_started"])
        .order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to)))).then((p) => p.flat()),
    ids.length ? loadLocationRefs(admin) : Promise.resolve(new Map<string, LocationRef>()),
    ids.length ? loadTierNames(admin) : Promise.resolve({} as Record<string, string>),
    // The pre-grades each order paid for (lib/pregrade.ts PREGRADE_SERVICE_IDS: restoration and prep checkouts)
    opts.pregrade
      ? Promise.all(chunks(ids).map((part) => fetchAll<{ order_id: string; service_id: string; quantity: number | null }>((from, to) =>
        admin.from("order_services").select("order_id, service_id, quantity").in("order_id", part).in("service_id", PREGRADE_SERVICE_IDS)
          // Ordered by every column read (rows equal in all of them are interchangeable here), so the pages are stable
          .order("order_id").order("service_id").order("quantity").range(from, to)))).then((p) => p.flat())
      : Promise.resolve(null),
  ]);
  const byOrder = new Map<string, StageEventRow[]>();
  for (const e of events) {
    const list = byOrder.get(e.order_id) ?? [];
    list.push(e);
    byOrder.set(e.order_id, list);
  }
  let pregrades: Map<string, TrackOrderPregrade | null> | undefined;
  if (pregradeLines) {
    const paidFor = new Map<string, number>();
    for (const l of pregradeLines) paidFor.set(l.order_id, (paidFor.get(l.order_id) ?? 0) + (l.quantity ?? 1));
    pregrades = new Map(orders.map((o) => [o.id, orderPregrade(paidFor.get(o.id) ?? 0, cards.filter((c) => c.order_id === o.id))]));
  }
  // Newest first across chunks too (each order sits in one chunk, so its order is kept)
  return {
    orders: new Map(orders.map((o) => [o.id, o])),
    cards,
    bags: new Map(bags.map((b) => [b.id, b])),
    events: byOrder,
    locations,
    tierNames,
    ...(pregrades ? { pregrades } : {}),
  };
}
