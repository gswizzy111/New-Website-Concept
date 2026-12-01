import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { codeKind, normalizeCode, orderPhotosPath } from "@/lib/intake/codes";
import { resolveCode } from "@/lib/intake/data";
import { INTAKE_START } from "@/lib/intake/start";
import { parseAdminSearch, phonePattern, searchWords } from "@/lib/admin-search/parse";
import { closeMatches } from "@/lib/admin-search/search";
import type { IntakeResult } from "@/lib/intake/types";
import { chunks, loadOrdersContext, type OrdersContext } from "@/lib/intake/tracking/context";
import { loadDeskRefs } from "@/lib/intake/tracking/desk";
import { getLocationById } from "@/lib/intake/tracking/locations";
import { hasRoom, locationView } from "@/lib/intake/tracking/places";
import {
  TRACK_BAG_COLUMNS, bagSummary, byBag, bySeq, cardSummary,
  type TrackBagRow, type TrackCardRow,
} from "@/lib/intake/tracking/summaries";
import type {
  ResolveResponse, SearchResponse, TrackBagSummary, TrackCardSummary, TrackOrderSummary, TrackSlotSummary,
} from "@/lib/intake/tracking/types";

/**
 * What the Scan page shows for a scanned or typed code, and the card search
 * (server only; admin access is checked by the route).
 */

const SLOT_CARD_LIMIT = 200;
const SEARCH_LIMIT = 30;

/** Card summaries by id, in the order given (unknown ids left out); `notes`: with their notes; `pregrade`: with their pre-grades. Throws on a failed read. */
export async function loadCardSummaries(admin: SupabaseClient, cardIds: readonly string[], opts: { notes?: boolean; pregrade?: boolean } = {}): Promise<TrackCardSummary[]> {
  const ids = [...new Set(cardIds)];
  if (!ids.length) return [];
  const orderIds = new Set<string>();
  for (const part of chunks(ids)) {
    const { data, error } = await admin.from("cards").select("id, order_id").in("id", part);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) if (r.order_id) orderIds.add(r.order_id as string);
  }
  const ctx = await loadOrdersContext(admin, [...orderIds], opts);
  const byId = new Map(ctx.cards.map((c) => [c.id, c]));
  return ids.map((id) => byId.get(id)).filter((c): c is TrackCardRow => !!c).map((c) => cardSummary(c, ctx));
}

function withoutCards(s: TrackBagSummary): Omit<TrackBagSummary, "cards"> {
  const copy: Partial<TrackBagSummary> = { ...s };
  delete copy.cards;
  return copy as Omit<TrackBagSummary, "cards">;
}

function orderSummary(orderId: string, ctx: OrdersContext): TrackOrderSummary | null {
  const order = ctx.orders.get(orderId);
  if (!order) return null;
  const cards = ctx.cards.filter((c) => c.order_id === orderId);
  const bags = [...ctx.bags.values()].filter((b) => b.order_id === orderId).sort(byBag).map((b) => bagSummary(b, cards, ctx));
  const looseCards = cards.filter((c) => !c.bag_id).sort(bySeq).map((c) => cardSummary(c, ctx));
  return {
    id: order.id, orderNumber: order.order_number, customer: order.customer_name, status: order.status, paymentStatus: order.payment_status ?? null,
    bags, looseCards, photosUrl: orderPhotosPath(order.id),
  };
}

/** A slot or place with the cards (and bags) in it. */
export async function loadSlotSummary(admin: SupabaseClient, locationId: string): Promise<IntakeResult<{ location: TrackSlotSummary }>> {
  try {
    const row = await getLocationById(admin, locationId);
    if (!row) return { ok: false, status: 404, error: "Place not found" };
    const [{ data: cardRows, error: cErr, count }, bagRows, desks] = await Promise.all([
      admin.from("cards").select("id, order_id", { count: "exact" }).eq("location_id", row.id)
        .order("located_at", { ascending: false, nullsFirst: false }).order("id").limit(SLOT_CARD_LIMIT),
      fetchAll<TrackBagRow>((from, to) => admin.from("tier_bags").select(TRACK_BAG_COLUMNS).eq("location_id", row.id).order("id").range(from, to)),
      // For "Move to my desk": a failed read leaves `desks` out, the place still shows
      loadDeskRefs(admin).catch((e) => {
        console.warn("[tracking] desks not read for the scanned place:", e instanceof Error ? e.message : String(e));
        return undefined;
      }),
    ]);
    if (cErr) throw new Error(cErr.message);
    const ids = (cardRows ?? []).map((r) => r.id as string);
    // With the cards' notes: the Scan page shows them with the card (owner, Nov 26 2026)
    const ctx = await loadOrdersContext(admin, [...new Set([...(cardRows ?? []).map((r) => r.order_id as string), ...bagRows.map((b) => b.order_id)])], { notes: true, pregrade: true });
    const byId = new Map(ctx.cards.map((c) => [c.id, c]));
    const cards = ids.map((id) => byId.get(id)).filter((c): c is TrackCardRow => !!c).map((c) => cardSummary(c, ctx));
    const cardCount = count ?? cards.length;
    const bags = bagRows.sort(byBag).map((b) => withoutCards(bagSummary(b, ctx.cards, ctx)));
    // The one-card rule applied (locationView's capacity): a slot holds 1 whatever is stored
    const view = locationView(row);
    return {
      ok: true,
      location: {
        ...view,
        cardCount,
        free: hasRoom(view.capacity, cardCount),
        overCapacity: view.capacity != null && cardCount > view.capacity,
        cards,
        bags,
        ...(desks ? { desks } : {}),
      },
    };
  } catch (e) {
    return { ok: false, status: 500, error: `Couldn't read the place. (${e instanceof Error ? e.message : String(e)})` };
  }
}

/**
 * GET /api/admin/track/resolve: a slot or place (LOC-...) -> the slot and its
 * cards; a Bag ID -> the bag's cards with their slots; an order code -> its
 * bags and cards; a Card ID -> the card and its order (every bag and card,
 * for the Scan page's list of the card's bag). Every card comes with its notes
 * (variation, notes, knownDefects, customerNotes, staffNotes) and its
 * pre-grade (`pregrade`, `orderPregrade`). 400 when it isn't a code,
 * 404 when nothing has it.
 */
export async function resolveTrackCode(admin: SupabaseClient, raw: string): Promise<IntakeResult<{ response: ResolveResponse }>> {
  const code = normalizeCode(raw);
  if (!code || !codeKind(code)) return { ok: false, status: 400, error: "That isn't a slot, bag, order or card code." };
  let found: Awaited<ReturnType<typeof resolveCode>>;
  try {
    found = await resolveCode(admin, code);
  } catch (e) {
    return { ok: false, status: 500, error: `Couldn't look up ${code}. (${e instanceof Error ? e.message : String(e)})` };
  }
  if (!found) return { ok: false, status: 404, error: `Nothing has the code ${code}.` };
  if (found.kind === "location") {
    const slot = await loadSlotSummary(admin, found.id);
    return slot.ok ? { ok: true, response: { kind: "location", code, location: slot.location } } : slot;
  }
  try {
    if (found.kind === "card") {
      // The card with its whole order (every bag and card, wherever each is): the Scan page lists
      // the card's bag with it. The order's context is read for the card's summary anyway.
      const { data: row, error } = await admin.from("cards").select("order_id").eq("id", found.id).maybeSingle();
      if (error) throw new Error(error.message);
      const ctx = row?.order_id ? await loadOrdersContext(admin, [row.order_id as string], { notes: true, pregrade: true }) : null;
      const cardRow = ctx?.cards.find((c) => c.id === found.id);
      if (!ctx || !cardRow) return { ok: false, status: 404, error: `Nothing has the code ${code}.` };
      const order = orderSummary(cardRow.order_id, ctx);
      return { ok: true, response: { kind: "card", code, card: cardSummary(cardRow, ctx), ...(order ? { order } : {}) } };
    }
    const orderId = found.orderId ?? found.id;
    const ctx = await loadOrdersContext(admin, [orderId], { notes: true, pregrade: true });
    if (found.kind === "bag") {
      const bag = ctx.bags.get(found.id);
      if (!bag) return { ok: false, status: 404, error: `Nothing has the code ${code}.` };
      return { ok: true, response: { kind: "bag", code, bag: bagSummary(bag, ctx.cards, ctx) } };
    }
    const order = orderSummary(orderId, ctx);
    if (!order) return { ok: false, status: 404, error: `Nothing has the code ${code}.` };
    return { ok: true, response: { kind: "order", code, order } };
  } catch (e) {
    return { ok: false, status: 500, error: `Couldn't read ${code}. (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** Letters, digits, spaces, dashes, apostrophes and dots only (safe inside a PostgREST ilike filter). */
function searchTerm(q: string): string {
  return q.normalize("NFKC").replace(/[^\p{L}\p{N}\s\-'.]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

/** Close matches are looked for when the exact search finds fewer cards than this. */
const CLOSE_WHEN_FEWER = 5;

type CardHit = { id: string; order_id: string; card_code: string | null; awaiting_arrival?: boolean | null; status?: string | null };
const HIT_COLUMNS = "id, order_id, card_code, awaiting_arrival, status";

/**
 * Cards without a Card ID are shown when their order is in the shop and
 * belongs on the Receiving page: received or in progress, and a drop-off
 * (entered as received at the show or the counter, never checked in) or an
 * order since Receiving started. Older orders' cards stay out, as on the
 * Receiving queue. The Scan page shows them with "No Card ID" and says to
 * receive them first. Throws on a failed read.
 */
async function inShopOrderIds(admin: SupabaseClient, orderIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks([...new Set(orderIds)])) {
    const { data, error } = await admin.from("orders").select("id, status, inbound_method, created_at").in("id", part);
    if (error) throw new Error(error.message);
    for (const o of (data ?? []) as { id: string; status: string | null; inbound_method: string | null; created_at: string }[]) {
      if ((o.status === "received" || o.status === "in_progress") && (o.inbound_method === "dropoff" || o.created_at >= INTAKE_START)) out.add(o.id);
    }
  }
  return out;
}

/** The cards of these orders (at most 500 per 100 orders). Throws on a failed read. */
async function cardsOfOrders(admin: SupabaseClient, orderIds: readonly string[]): Promise<CardHit[]> {
  const out: CardHit[] = [];
  for (const part of chunks([...new Set(orderIds)])) {
    const { data, error } = await admin.from("cards").select(HIT_COLUMNS).in("order_id", part).order("id").limit(500);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as CardHit[]));
  }
  return out;
}

/**
 * Cards with a Card ID, or here but not checked in yet (no Card ID, not on
 * its way, not refunded) in an order inShopOrderIds() keeps: their ids.
 * Throws on a failed read.
 */
async function shownCardIds(admin: SupabaseClient, cards: readonly CardHit[]): Promise<string[]> {
  const waiting = cards.filter((c) => !c.card_code && !c.awaiting_arrival && c.status !== "refunded");
  const inShop = waiting.length ? await inShopOrderIds(admin, waiting.map((c) => c.order_id)) : new Set<string>();
  return [...new Set(cards.filter((c) => c.card_code || (waiting.includes(c) && inShop.has(c.order_id))).map((c) => c.id))];
}

/** Cards still to do first, then ones not checked in yet, done, refunded; then by due date and Card ID. */
function sortForSearch(cards: TrackCardSummary[]): TrackCardSummary[] {
  const rank = (c: TrackCardSummary) => (c.refunded || c.dng ? 3 : c.done ? 2 : !c.code ? 1 : 0);
  return cards.sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || (a.code ?? "").localeCompare(b.code ?? "", undefined, { numeric: true }));
}

/**
 * GET /api/admin/track/search?q=: cards to put in a slot. A Card ID, Bag ID
 * or order code (exact), else: card name (every word, any order), Card ID,
 * card set or number (contains); customer name (every word), order number
 * (contains: "2580"), show drop-off number ("1005", "#1005"), phone (digits,
 * any format): those orders' cards. Show drop-off orders are found like any
 * other order. Cards that went through Receiving (a Card ID), plus cards of
 * orders in the shop not checked in yet (inShopOrderIds); at most 30, cards
 * still to do first, then by due date. When that finds fewer than 5 cards,
 * `close` lists cards spelled a little differently (lib/admin-search: "vaporeon"
 * finds "Vaperon Gold Star"), at most 30.
 */
export async function searchCards(admin: SupabaseClient, raw: string): Promise<IntakeResult<{ response: SearchResponse }>> {
  const query = String(raw ?? "").trim().slice(0, 100);
  const term = searchTerm(query);
  if (term.length < 2) return { ok: false, status: 400, error: "Type at least 2 letters or digits." };
  try {
    const hits: CardHit[] = [];
    const orderIds = new Set<string>();
    const code = normalizeCode(query);
    const kind = code ? codeKind(code) : null;
    if (kind === "card" || kind === "bag" || kind === "order") {
      const found = await resolveCode(admin, code);
      if (found?.kind === "card") hits.push({ id: found.id, order_id: "", card_code: code });
      else if (found?.kind === "order") orderIds.add(found.id);
      else if (found?.kind === "bag") {
        const { data, error } = await admin.from("cards").select(HIT_COLUMNS).eq("bag_id", found.id);
        if (error) throw new Error(error.message);
        hits.push(...((data ?? []) as CardHit[]));
      }
    }
    if (!hits.length && !orderIds.size) {
      const plan = parseAdminSearch(query);
      const like = `%${term}%`;
      const words = searchWords(term);
      const none = Promise.resolve({ data: [] as unknown[], error: null });
      // Each card filter runs twice: cards with a Card ID, and cards not checked in yet in an
      // order in the shop (inShopOrderIds' rule, here in the query so other cards can't crowd them out)
      const coded = () => admin.from("cards").select(HIT_COLUMNS).not("card_code", "is", null);
      const waiting = () => admin.from("cards").select(`${HIT_COLUMNS}, orders!inner(id)`)
        .is("card_code", null).eq("awaiting_arrival", false)
        .in("orders.status", ["received", "in_progress"])
        .or(`inbound_method.eq.dropoff,created_at.gte.${INTAKE_START}`, { referencedTable: "orders" });
      const [byName, byNameWaiting, byCode, bySet, bySetWaiting, byCardNumber, byCardNumberWaiting, byCustomer, byNumber, byPhone, byDropoff] = await Promise.all([
        // Every word of the search in the card's name, in any order
        (() => {
          let q = coded();
          for (const w of words) q = q.ilike("card_name", `%${w}%`);
          return q.limit(SEARCH_LIMIT + 1);
        })(),
        (() => {
          let q = waiting();
          for (const w of words) q = q.ilike("card_name", `%${w}%`);
          return q.limit(SEARCH_LIMIT + 1);
        })(),
        admin.from("cards").select(HIT_COLUMNS).ilike("card_code", like).limit(SEARCH_LIMIT + 1),
        term.length >= 3 ? coded().ilike("card_set", like).limit(SEARCH_LIMIT + 1) : none,
        term.length >= 3 ? waiting().ilike("card_set", like).limit(SEARCH_LIMIT + 1) : none,
        // A card number has only letters, digits and / . - (cardNumberFrom): no ilike wildcard in it
        plan.cardNumber ? coded().ilike("card_number", `%${plan.cardNumber}%`).limit(SEARCH_LIMIT + 1) : none,
        plan.cardNumber ? waiting().ilike("card_number", `%${plan.cardNumber}%`).limit(SEARCH_LIMIT + 1) : none,
        (() => {
          let q = admin.from("orders").select("id");
          for (const w of words) q = q.ilike("customer_name", `%${w}%`);
          return q.limit(SEARCH_LIMIT + 1);
        })(),
        admin.from("orders").select("id").ilike("order_number", like).limit(SEARCH_LIMIT + 1),
        plan.phoneDigits ? admin.from("orders").select("id").regexIMatch("customer_phone", phonePattern(plan.phoneDigits)).limit(SEARCH_LIMIT + 1) : none,
        plan.dropoffNumber ? admin.from("show_dropoffs").select("order_id").eq("dropoff_number", plan.dropoffNumber).not("order_id", "is", null).limit(1) : none,
      ]);
      const reads = [byName, byNameWaiting, byCode, bySet, bySetWaiting, byCardNumber, byCardNumberWaiting, byCustomer, byNumber, byPhone, byDropoff];
      const err = reads.find((r) => r.error)?.error;
      if (err) throw new Error(err.message);
      for (const r of [byCode, byName, byNameWaiting, bySet, bySetWaiting, byCardNumber, byCardNumberWaiting]) {
        for (const c of (r.data ?? []) as (CardHit & { orders?: unknown })[]) hits.push({ id: c.id, order_id: c.order_id, card_code: c.card_code, awaiting_arrival: c.awaiting_arrival, status: c.status });
      }
      for (const r of [byCustomer, byNumber, byPhone]) for (const o of (r.data ?? []) as { id: string }[]) orderIds.add(o.id);
      for (const d of (byDropoff.data ?? []) as { order_id: string | null }[]) if (d.order_id) orderIds.add(d.order_id);
    }
    if (orderIds.size) hits.push(...await cardsOfOrders(admin, [...orderIds]));

    // A Card ID found exactly is shown whatever its order (its hit has no order id)
    const exactCard = hits.filter((h) => !h.order_id).map((h) => h.id);
    const ids = [...new Set([...exactCard, ...await shownCardIds(admin, hits.filter((h) => h.order_id))])];
    const all = sortForSearch(await loadCardSummaries(admin, ids, { notes: true, pregrade: true }));

    // Close matches: few cards found, a word of 3+ letters
    let close: TrackCardSummary[] = [];
    if (all.length < CLOSE_WHEN_FEWER && !code.startsWith("LOC-")) {
      const { matches } = await closeMatches(admin, query, new Set(), SEARCH_LIMIT);
      const seen = new Set(all.map((c) => c.id));
      const byCard = matches.flatMap((m) => m.cards.map((c) => c.id)).filter((id) => !seen.has(id));
      const byNameOrders = matches.filter((m) => m.byName && !m.cards.length).map((m) => m.orderId);
      const nameCards = byNameOrders.length ? (await cardsOfOrders(admin, byNameOrders)).filter((c) => !seen.has(c.id)) : [];
      const cardRows: CardHit[] = [];
      if (byCard.length) {
        for (const part of chunks(byCard)) {
          const { data, error } = await admin.from("cards").select(HIT_COLUMNS).in("id", part);
          if (error) throw new Error(error.message);
          cardRows.push(...((data ?? []) as CardHit[]));
        }
      }
      const closeIds = await shownCardIds(admin, [...cardRows, ...nameCards]);
      // In the order the matches came (best first), cards of a name match after
      const order = new Map([...byCard, ...nameCards.map((c) => c.id)].map((id, i) => [id, i]));
      close = (await loadCardSummaries(admin, closeIds.filter((id) => !seen.has(id)), { notes: true, pregrade: true }))
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
        .slice(0, SEARCH_LIMIT);
    }
    return { ok: true, response: { query, cards: all.slice(0, SEARCH_LIMIT), truncated: all.length > SEARCH_LIMIT, close } };
  } catch (e) {
    return { ok: false, status: 500, error: `Couldn't search. (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** The bags of a place, newest first (used by the shelf view). Throws on a failed read. */
export async function loadBagsAt(admin: SupabaseClient, locationIds: readonly string[]): Promise<Map<string, TrackBagSummary[]>> {
  const out = new Map<string, TrackBagSummary[]>();
  if (!locationIds.length) return out;
  const rows = (await Promise.all(chunks([...locationIds]).map((part) => fetchAll<TrackBagRow>((from, to) =>
    admin.from("tier_bags").select(TRACK_BAG_COLUMNS).in("location_id", part).order("id").range(from, to))))).flat();
  const ctx = await loadOrdersContext(admin, [...new Set(rows.map((b) => b.order_id))]);
  for (const b of rows.sort(byBag)) {
    const list = out.get(b.location_id!) ?? [];
    list.push(bagSummary(b, ctx.cards, ctx));
    out.set(b.location_id!, list);
  }
  return out;
}

