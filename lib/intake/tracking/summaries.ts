import { catalogThumb, isCatalogImageUrl } from "@/lib/card-catalog";
import { effectiveTier, isDngTier, orderPhotosPath, tierDisplayName, tierRank } from "@/lib/intake/codes";
import { cardStageState, isBagComplete } from "@/lib/intake/stage-plan";
import { isBackInBag } from "@/lib/intake/tracking/bag-home";
import { cardPregrade } from "@/lib/intake/tracking/pregrade";
import type { StageEventRow } from "@/lib/intake/types";
import type {
  LocationRef, ShipCheckCard, ShipCheckResponse, ShipCheckStatus, TrackBagSummary, TrackCardPhoto, TrackCardSummary, TrackOrderPregrade,
} from "@/lib/intake/tracking/types";
import { productImage } from "@/lib/thumbnail";

/**
 * Builders for what the Scan page and ship checks show, from rows already
 * read (pure; safe in tests). lib/intake/tracking/resolve.ts and
 * ship-check.ts read the rows.
 */

/** The cards columns tracking reads. */
export const TRACK_CARD_COLUMNS =
  "id, order_id, card_name, card_set, card_year, card_number, tier, status, completed, completed_at, current_round, card_seq, card_code, bag_id, received_at, awaiting_arrival, photo_urls, receiving_photo_urls, catalog_image_url, location_id, located_at";
export const TRACK_ORDER_COLUMNS = "id, order_number, customer_name, customer_email, status, payment_status, restoration_tier";
export const TRACK_BAG_COLUMNS = "id, order_id, bag_code, tier, batch, due_date, completed_at, source, location_id, located_at";
/**
 * What the Scan page also reads to show a card's notes (owner, Nov 26 2026:
 * "when a card is attached to a spot, I want to be able to see the notes when
 * I scan on the spot along with the photo"): the card's variation, the
 * customer's note on it and its known defects, and the order's notes from the
 * customer and the staff's own notes on it (`internal_notes`). Only the Scan
 * page's reads add them (loadOrdersContext `notes`). Never `admin_notes`: that
 * holds the completion notes the customer gets.
 */
export const TRACK_CARD_NOTE_COLUMNS = "variation, notes, known_defects";
export const TRACK_ORDER_NOTE_COLUMNS = "customer_notes, internal_notes";

export type TrackCardRow = {
  id: string;
  order_id: string;
  card_name: string | null;
  card_set: string | null;
  card_year: string | null;
  card_number: string | null;
  tier: string | null;
  status: string | null;
  completed: boolean | null;
  completed_at: string | null;
  current_round: number | null;
  card_seq: number | null;
  card_code: string | null;
  bag_id: string | null;
  received_at: string | null;
  awaiting_arrival: boolean | null;
  photo_urls: string[] | null;
  receiving_photo_urls: string[] | null;
  catalog_image_url: string | null;
  location_id: string | null;
  located_at: string | null;
  /** Read only with TRACK_CARD_NOTE_COLUMNS (the Scan page). */
  variation?: string | null;
  notes?: string | null;
  known_defects?: string | null;
  /** Read only with TRACK_CARD_PREGRADE_COLUMNS (the Scan page and the scan landing: lib/intake/tracking/pregrade.ts). */
  pregrade_selected?: boolean | null;
  pregrade_result?: string | null;
  pregrade_submitted_at?: string | null;
};
export type TrackOrderRow = {
  id: string;
  order_number: string;
  customer_name: string | null;
  customer_email: string | null;
  status: string;
  /** Optional: rows built by hand (tests) may leave it out. */
  payment_status?: string | null;
  restoration_tier: string | null;
  /** Read only with TRACK_ORDER_NOTE_COLUMNS (the Scan page). */
  customer_notes?: string | null;
  internal_notes?: string | null;
};
export type TrackBagRow = {
  id: string;
  order_id: string;
  bag_code: string;
  tier: string;
  batch: number;
  due_date: string | null;
  completed_at: string | null;
  source: string | null;
  location_id: string | null;
  located_at: string | null;
};

/** Arrived through Receiving (received_at or a bag) and not flagged awaiting arrival. */
export function isReceived(c: Pick<TrackCardRow, "awaiting_arrival" | "received_at" | "bag_id">): boolean {
  return !c.awaiting_arrival && (!!c.received_at || !!c.bag_id);
}

export function isRefunded(c: Pick<TrackCardRow, "status">): boolean {
  return c.status === "refunded";
}

/**
 * DO NOT WORK / DNG (lib/intake/no-work.ts): the card's own tier is 'dng'
 * (or the order's, which is never 'dng'), and it isn't refunded.
 */
export function isDngRow(c: Pick<TrackCardRow, "status" | "tier">, orderTier?: string | null): boolean {
  return !isRefunded(c) && isDngTier(effectiveTier(c.tier, orderTier));
}

/** Card number order (cards without a number last, then by id). */
export function bySeq(a: Pick<TrackCardRow, "card_seq" | "id">, b: Pick<TrackCardRow, "card_seq" | "id">): number {
  const sa = a.card_seq ?? Number.MAX_SAFE_INTEGER;
  const sb = b.card_seq ?? Number.MAX_SAFE_INTEGER;
  return sa !== sb ? sa - sb : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Fastest tier first, then batch. */
export function byBag(a: Pick<TrackBagRow, "tier" | "batch">, b: Pick<TrackBagRow, "tier" | "batch">): number {
  return tierRank(a.tier) - tierRank(b.tier) || a.batch - b.batch;
}

export type SummaryContext = {
  orders: ReadonlyMap<string, TrackOrderRow>;
  bags: ReadonlyMap<string, TrackBagRow>;
  /** stage_update / round_started events per order, NEWEST FIRST. */
  events: ReadonlyMap<string, readonly StageEventRow[]>;
  locations: ReadonlyMap<string, LocationRef>;
  tierNames?: Readonly<Record<string, string>>;
  /**
   * Each order's pre-grades (lib/intake/tracking/pregrade.ts orderPregrade;
   * null: none), read with the pre-grade columns (loadOrdersContext
   * `pregrade`): card summaries then carry `pregrade` and `orderPregrade`.
   * Absent: not read, and summaries have no pre-grade fields.
   */
  pregrades?: ReadonlyMap<string, TrackOrderPregrade | null>;
};

/** At most this many photos per card in a summary (a search answers up to 30 cards). */
export const MAX_CARD_PHOTOS = 6;
/**
 * Thumbnail widths in real pixels: the Scan page shows a tile 84 px wide
 * under a card in a list (240 serves a 2x screen, 360 a 3x one) and up to
 * 160 px wide for a holder's own card (480). The viewer gets the desk's
 * sizes.
 */
const TILE_WIDTHS = [240, 360, 480];
const FULL_WIDTHS = [1280, 2048];

/** Web addresses only (a photo list can hold anything typed into it). */
export const webUrls = (urls: readonly (string | null)[] | null | undefined): string[] =>
  (urls ?? []).filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u));

/**
 * A card's photos for the Scan page: receiving photos first, then the
 * customer's (web addresses only, at most MAX_CARD_PHOTOS); the catalog's
 * reference picture only when there are neither. Resized copies on Netlify
 * (lib/thumbnail.ts), so a bag of 20 cards never pulls 20 originals.
 */
export function cardPhotos(card: Pick<TrackCardRow, "receiving_photo_urls" | "photo_urls" | "catalog_image_url">): TrackCardPhoto[] {
  const own = (urls: string[], kind: "receiving" | "customer"): TrackCardPhoto[] =>
    urls.map((url) => ({ url, kind, tile: productImage(url, TILE_WIDTHS), full: productImage(url, FULL_WIDTHS) }));
  const photos = [...own(webUrls(card.receiving_photo_urls), "receiving"), ...own(webUrls(card.photo_urls), "customer")].slice(0, MAX_CARD_PHOTOS);
  if (photos.length) return photos;
  const catalog = card.catalog_image_url;
  if (!isCatalogImageUrl(catalog)) return [];
  return [{ url: catalog, kind: "reference", tile: { src: catalogThumb(catalog) }, full: { src: catalog } }];
}

const noteText = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * A card's notes for the Scan page, from rows read with the note columns:
 * only the fields whose column was read (`variation`, `notes`,
 * `knownDefects` from the card; `customerNotes`, `staffNotes` from its
 * order), blank text as null. Rows read without them give {} (the summary
 * then has no note fields, which is not the same as "no notes").
 */
export function cardNotes(
  card: Pick<TrackCardRow, "variation" | "notes" | "known_defects">,
  order: Pick<TrackOrderRow, "customer_notes" | "internal_notes"> | null | undefined,
): Pick<TrackCardSummary, "variation" | "notes" | "knownDefects" | "customerNotes" | "staffNotes"> {
  return {
    ...("variation" in card ? { variation: noteText(card.variation) } : {}),
    ...("notes" in card ? { notes: noteText(card.notes) } : {}),
    ...("known_defects" in card ? { knownDefects: noteText(card.known_defects) } : {}),
    ...(order && "customer_notes" in order ? { customerNotes: noteText(order.customer_notes) } : {}),
    ...(order && "internal_notes" in order ? { staffNotes: noteText(order.internal_notes) } : {}),
  };
}

export function cardSummary(card: TrackCardRow, ctx: SummaryContext): TrackCardSummary {
  const order = ctx.orders.get(card.order_id);
  const bag = card.bag_id ? ctx.bags.get(card.bag_id) ?? null : null;
  // A refunded or DO NOT WORK card is at no step: stage null, stageLabel "Refunded" / "DO NOT WORK" (as a done card is "Done")
  const tier = effectiveTier(card.tier, order?.restoration_tier);
  const dng = isDngRow(card, order?.restoration_tier);
  const st = cardStageState(
    { id: card.id, completed: card.completed, completed_at: card.completed_at, current_round: card.current_round, status: card.status, tier: dng ? "dng" : card.tier },
    ctx.events.get(card.order_id) ?? [],
  );
  return {
    id: card.id,
    code: card.card_code,
    name: card.card_name,
    set: card.card_set,
    year: card.card_year,
    number: card.card_number,
    tier,
    tierName: tierDisplayName(tier, ctx.tierNames),
    customer: order?.customer_name ?? null,
    orderNumber: order?.order_number ?? "",
    orderId: card.order_id,
    bagId: card.bag_id,
    bagCode: bag?.bag_code ?? null,
    dueDate: bag?.due_date ?? null,
    stage: st.current,
    stageLabel: st.currentLabel,
    round: st.round,
    done: st.completed,
    refunded: isRefunded(card),
    dng,
    awaiting: !!card.awaiting_arrival,
    received: isReceived(card),
    location: card.location_id ? ctx.locations.get(card.location_id) ?? null : null,
    locatedAt: card.located_at,
    bagLocation: bag?.location_id ? ctx.locations.get(bag.location_id) ?? null : null,
    photoUrl: card.receiving_photo_urls?.[0] ?? card.photo_urls?.[0] ?? card.catalog_image_url ?? null,
    photos: cardPhotos(card),
    photosUrl: orderPhotosPath(card.order_id, card.bag_id),
    cardUrl: `/admin/receiving/card/${encodeURIComponent(card.id)}`,
    ...cardNotes(card, order),
    ...(ctx.pregrades ? { pregrade: cardPregrade(card), orderPregrade: ctx.pregrades.get(card.order_id) ?? null } : {}),
  };
}

/** A bag with its cards (non-refunded first, by card number). */
export function bagSummary(bag: TrackBagRow, cards: readonly TrackCardRow[], ctx: SummaryContext): TrackBagSummary {
  const order = ctx.orders.get(bag.order_id);
  const own = cards.filter((c) => c.bag_id === bag.id).sort((a, b) => Number(isRefunded(a)) - Number(isRefunded(b)) || bySeq(a, b));
  const views = own.map((c) => cardSummary(c, ctx));
  const dngBag = isDngTier(bag.tier);
  // Cards worked on; a DO NOT WORK bag counts its DNG cards (none is ever done)
  const live = views.filter((c) => !c.refunded && (dngBag || !c.dng));
  return {
    id: bag.id,
    code: bag.bag_code,
    tier: bag.tier,
    tierName: tierDisplayName(bag.tier, ctx.tierNames),
    orderId: bag.order_id,
    orderNumber: order?.order_number ?? "",
    customer: order?.customer_name ?? null,
    dueDate: bag.due_date,
    cardCount: live.length,
    doneCount: live.filter((c) => c.done && !c.dng).length,
    complete: !dngBag && (!!bag.completed_at || isBagComplete(own)),
    ...(dngBag ? { dng: true } : {}),
    location: bag.location_id ? ctx.locations.get(bag.location_id) ?? null : null,
    locatedAt: bag.located_at,
    photosUrl: orderPhotosPath(bag.order_id, bag.id),
    cards: views,
  };
}

/**
 * refunded > not done > still out of the bag > ok. Done and back IN its bag
 * (no place, or a place that holds bags: a due-date shelf, the Open bags box,
 * the Ready to ship bin; isBackInBag, the rule the Ready to ship bin uses) is
 * ready to ship. A done card in a holder, on a desk, at any other place or
 * on the old Done shelf (LOC-DONE, a loose pile) is still out: "in_slot".
 *
 * A refunded card isn't worked on, but it still goes back to the customer
 * in its bag (owner, Nov 29 2026): back in its bag (or never here) it is
 * "refunded", listed apart and never "not done"; still out of the bag (in a
 * holder, on a desk: refunded while it sat there) it is "in_slot", so its
 * bag doesn't ship without it. ShipCheckCard.refunded tells the two apart
 * from live cards.
 *
 * A DO NOT WORK / DNG card the same way (it goes back as it is): "dng" back
 * in its bag, "in_slot" while it is still out (ShipCheckCard.dng).
 */
export function shipCheckStatus(card: { refunded: boolean; dng?: boolean; done: boolean; location: Pick<LocationRef, "code" | "kind"> | null }): ShipCheckStatus {
  if (card.refunded) return isBackInBag(card.location) ? "refunded" : "in_slot";
  if (card.dng) return isBackInBag(card.location) ? "dng" : "in_slot";
  if (!card.done) return "not_done";
  if (!isBackInBag(card.location)) return "in_slot";
  return "ok";
}

/**
 * The ship check of an order or one bag, from its cards (every card of the
 * scope, refunded included). DO NOT WORK / DNG cards go back as they are,
 * like refunded ones: they only have to be back in their bag. A bag of
 * DNG cards alone is ready only when `dngShipsAlone` (every card of the
 * order that isn't refunded is DNG: the order's one package); otherwise its
 * cards go back in another bag's package (dngCarrier in
 * lib/intake/shipping/types.ts). Default: true for an order whose cards in
 * scope are all DNG.
 */
export function buildShipCheck(input: {
  scope: "order" | "bag";
  order: TrackOrderRow;
  bags: readonly TrackBagRow[];
  cards: readonly TrackCardRow[];
  ctx: SummaryContext;
  dngShipsAlone?: boolean;
}): ShipCheckResponse {
  const { ctx } = input;
  const cards: ShipCheckCard[] = [...input.cards].sort(bySeq).map((row) => {
    const s = cardSummary(row, ctx);
    return {
      id: s.id, code: s.code, name: s.name, bagId: s.bagId, bagCode: s.bagCode, done: s.done,
      location: s.location, lastSeen: s.locatedAt, status: shipCheckStatus(s), refunded: s.refunded,
      ...(s.dng ? { dng: true } : {}),
    };
  });
  const counts = { ok: 0, notDone: 0, inSlot: 0, refunded: 0, dng: 0 };
  for (const c of cards) {
    if (c.status === "ok") counts.ok++;
    else if (c.status === "not_done") counts.notDone++;
    else if (c.status === "in_slot") counts.inSlot++;
    else if (c.status === "dng") counts.dng++;
    else counts.refunded++;
  }
  const asIs = (c: ShipCheckCard) => !!c.refunded || !!c.dng;
  const live = cards.filter((c) => !c.refunded);
  const dngShipsAlone = input.dngShipsAlone ?? (live.length > 0 && live.every((c) => c.dng));
  // Live cards: done and back in the bag; refunded and DO NOT WORK ones only back in the bag (they go back as they are)
  const fine = (own: readonly ShipCheckCard[]) => {
    const work = own.filter((c) => !asIs(c));
    const asIsIn = own.every((c) => !asIs(c) || c.status === "refunded" || c.status === "dng");
    if (work.length === 0) return dngShipsAlone && own.some((c) => c.dng) && asIsIn;
    return work.every((c) => c.status === "ok") && asIsIn;
  };
  const bags = [...input.bags].sort(byBag).map((b) => {
    const own = cards.filter((c) => c.bagId === b.id);
    const live = own.filter((c) => !c.refunded && (isDngTier(b.tier) || !c.dng));
    return {
      id: b.id, code: b.bag_code, tier: b.tier, tierName: tierDisplayName(b.tier, ctx.tierNames),
      cardCount: live.length, doneCount: live.filter((c) => c.done && !c.dng).length,
      location: b.location_id ? ctx.locations.get(b.location_id) ?? null : null,
      ok: fine(own),
    };
  });
  return {
    scope: input.scope,
    order: { id: input.order.id, orderNumber: input.order.order_number, customer: input.order.customer_name, status: input.order.status },
    bags,
    cards,
    counts,
    ready: fine(cards),
  };
}
