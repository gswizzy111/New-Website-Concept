import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { literalPattern, phonePattern, type AdminSearchPlan } from "./parse";
import { closeQueryWords, looseWordPattern, rankCloseMatches, type CloseCandidate, type CloseMatch } from "./fuzzy";

/**
 * The admin order search (server only; callers check admin access first).
 * Every part is a plain per-column filter (never an .or() string built from
 * the search), text is matched literally (literalPattern) and every match is
 * read in pages (fetchAll) unless a limit is given. A show drop-off order is
 * an ordinary order here: nothing filters on status, payment, inbound method
 * or source, and its drop-off number is found through show_dropoffs.order_id.
 */

/** Why an order matched (shown with each result). */
export type MatchReason = "order" | "dropoff" | "phone" | "name" | "email" | "card" | "set" | "number";

export const MATCH_REASON_LABELS: Record<MatchReason, string> = {
  order: "Order number",
  dropoff: "Drop-off number",
  phone: "Phone",
  name: "Name",
  email: "Email",
  card: "Card name",
  set: "Card set",
  number: "Card number",
};

/** The parts every search runs (the dashboard's search). */
export const ALL_PARTS: readonly MatchReason[] = ["order", "dropoff", "phone", "name", "email", "card", "set", "number"];

type Row = { id: string; created_at: string };
type CardBits = { card_name: string | null; card_set?: string | null; card_number?: string | null };
type DbError = { message: string; code?: string } | null;

export type OrderSearch<T extends Row> = {
  /** Every matching order once (the first row read for it). */
  rows: T[];
  /** Why each order matched. */
  reasons: Map<string, Set<MatchReason>>;
  /** The matching cards of each order ("Vaperon Gold Star", "Charizard · Base Set", "Charizard · #4/102"). */
  cardHits: Map<string, string[]>;
  /** Parts that couldn't be read (their matches may be missing). */
  failed: MatchReason[];
  /** The show drop-off with the number searched, when it isn't an order yet (not cancelled). */
  dropoffNotEntered: { id: string; number: number } | null;
};

/**
 * Where a Card ID or Bag ID search goes: the id of the order the card or bag
 * is on, or null when nothing has the code. Throws on a failed read.
 */
export async function codeOrderId(admin: SupabaseClient, code: { kind: "card" | "bag"; code: string }): Promise<string | null> {
  const { data, error } = code.kind === "card"
    ? await admin.from("cards").select("order_id").eq("card_code", code.code).limit(1)
    : await admin.from("tier_bags").select("order_id").eq("bag_code", code.code).limit(1);
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0] as { order_id: string | null } | undefined;
  return row?.order_id ?? null;
}

/**
 * Order id -> show drop-off number for every order made from a drop-off
 * (show_dropoffs.order_id; the table holds a few rows per show, read in
 * pages). Throws on a failed read.
 */
export async function dropoffNumbers(admin: SupabaseClient): Promise<Map<string, number>> {
  const rows = await fetchAll<{ order_id: string; dropoff_number: number }>((from, to) => admin
    .from("show_dropoffs")
    .select("order_id, dropoff_number")
    .not("order_id", "is", null)
    .order("id")
    .range(from, to));
  return new Map(rows.map((r) => [r.order_id, r.dropoff_number]));
}

/** These orders' rows (any order), read 100 ids at a time. Throws on a failed read. */
async function rowsByIds<T extends Row>(admin: SupabaseClient, columns: string, ids: readonly string[]): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    const { data, error } = await admin.from("orders").select(columns).in("id", part);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as T[]));
  }
  return out;
}

/** Orders by id (for close matches and drop-off numbers), newest first. Throws on a failed read. */
export async function loadOrderRows<T extends Row>(admin: SupabaseClient, columns: string, ids: readonly string[]): Promise<T[]> {
  const rows = await rowsByIds<T>(admin, columns, [...new Set(ids)]);
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at) || (a.id < b.id ? -1 : 1));
}

/**
 * The orders a search finds. `parts`: which kinds of match to run (default
 * all); `limit`: at most this many rows per part (default: every match, read
 * in pages). Never throws: a part that fails is in `failed`.
 */
export async function searchOrders<T extends Row>(
  admin: SupabaseClient,
  plan: AdminSearchPlan,
  columns: string,
  opts: { parts?: readonly MatchReason[]; limit?: number } = {},
): Promise<OrderSearch<T>> {
  const parts = new Set(opts.parts ?? ALL_PARTS);
  const result: OrderSearch<T> = { rows: [], reasons: new Map(), cardHits: new Map(), failed: [], dropoffNotEntered: null };
  if (!plan.text) return result;

  // One query per part: every match read in pages, or the first `limit` rows
  type Page = { data: unknown[] | null; error: DbError };
  const list = async (page: (from: number, to: number) => PromiseLike<Page>): Promise<T[]> => {
    if (opts.limit) {
      const { data, error } = await page(0, opts.limit - 1);
      if (error) throw new Error(error.message);
      return (data ?? []) as T[];
    }
    return fetchAll<T>(page as (from: number, to: number) => PromiseLike<{ data: T[] | null; error: DbError }>);
  };
  const orders = (select = columns) => admin.from("orders").select(select);
  const withCards = (cols: string) => `${columns}, cards!inner(${cols})`;

  const runs: { part: MatchReason; run: () => Promise<T[]> }[] = [];
  if (parts.has("order") && plan.orderNumber) {
    const n = plan.orderNumber;
    runs.push({ part: "order", run: () => list((f, t) => orders().eq("order_number", n).order("id").range(f, t)) });
  }
  if (parts.has("dropoff") && plan.dropoffNumber) {
    const n = plan.dropoffNumber;
    runs.push({
      part: "dropoff",
      run: async () => {
        const { data, error } = await admin.from("show_dropoffs").select("id, order_id, dropoff_number, status").eq("dropoff_number", n).limit(1);
        if (error) throw new Error(error.message);
        const d = (data ?? [])[0] as { id: string; order_id: string | null; dropoff_number: number; status: string | null } | undefined;
        if (!d) return [];
        if (!d.order_id) {
          if (d.status !== "cancelled") result.dropoffNotEntered = { id: d.id, number: d.dropoff_number };
          return [];
        }
        return rowsByIds<T>(admin, columns, [d.order_id]);
      },
    });
  }
  if (parts.has("phone") && plan.phoneDigits) {
    const p = phonePattern(plan.phoneDigits);
    runs.push({ part: "phone", run: () => list((f, t) => orders().regexIMatch("customer_phone", p).order("created_at", { ascending: false }).order("id").range(f, t)) });
  }
  if (parts.has("name") && plan.words.length) {
    // Every word somewhere in the name, in any order ("lalchand steven")
    runs.push({
      part: "name",
      run: () => list((f, t) => {
        let q = orders();
        for (const w of plan.words) q = q.regexIMatch("customer_name", literalPattern(w));
        return q.order("created_at", { ascending: false }).order("id").range(f, t);
      }),
    });
  }
  if (parts.has("email") && !plan.text.includes(" ")) {
    runs.push({ part: "email", run: () => list((f, t) => orders().regexIMatch("customer_email", literalPattern(plan.text)).order("created_at", { ascending: false }).order("id").range(f, t)) });
  }
  if (parts.has("card") && plan.words.length) {
    // One card with every word in its name, in any order ("gold star vaporeon")
    runs.push({
      part: "card",
      run: () => list((f, t) => {
        let q = orders(withCards("card_name"));
        for (const w of plan.words) q = q.regexIMatch("cards.card_name", literalPattern(w));
        return q.order("created_at", { ascending: false }).order("id").range(f, t);
      }),
    });
  }
  if (parts.has("set") && plan.text.length >= 3) {
    runs.push({ part: "set", run: () => list((f, t) => orders(withCards("card_name, card_set")).regexIMatch("cards.card_set", literalPattern(plan.text)).order("created_at", { ascending: false }).order("id").range(f, t)) });
  }
  if (parts.has("number") && plan.cardNumber) {
    const n = plan.cardNumber;
    runs.push({ part: "number", run: () => list((f, t) => orders(withCards("card_name, card_number")).regexIMatch("cards.card_number", literalPattern(n)).order("created_at", { ascending: false }).order("id").range(f, t)) });
  }

  const settled = await Promise.all(runs.map(({ part, run }) => run().then(
    (rows) => ({ part, rows, ok: true as const }),
    (e: unknown) => {
      console.error(`[admin search] ${part}:`, e instanceof Error ? e.message : e);
      return { part, rows: [] as T[], ok: false as const };
    },
  )));

  const byId = new Map<string, T>();
  for (const { part, rows, ok } of settled) {
    if (!ok) result.failed.push(part);
    for (const row of rows) {
      if (!byId.has(row.id)) {
        // The row without its embedded cards (the same order can come back from several parts)
        const copy = { ...row } as T & { cards?: unknown };
        delete copy.cards;
        byId.set(row.id, copy);
      }
      const reasons = result.reasons.get(row.id) ?? new Set<MatchReason>();
      reasons.add(part);
      result.reasons.set(row.id, reasons);
      const cards = (row as T & { cards?: CardBits[] | null }).cards;
      if (cards?.length && (part === "card" || part === "set" || part === "number")) {
        const hits = result.cardHits.get(row.id) ?? [];
        for (const c of cards) {
          const name = (c.card_name ?? "").trim() || "Card";
          // The set or number that matched, unless the card's name already shows it
          const extra = part === "set" ? c.card_set : part === "number" ? c.card_number : null;
          const label = extra && !name.toLowerCase().includes(extra.toLowerCase()) ? `${name} · ${part === "number" ? "#" : ""}${extra}` : name;
          if (!hits.includes(label)) hits.push(label);
        }
        result.cardHits.set(row.id, hits);
      }
    }
  }
  result.rows = [...byId.values()];
  return result;
}

/** Found by its order number or show drop-off number: a match that names one order exactly (listed first). */
export function isExactReason(reasons: ReadonlySet<MatchReason> | undefined): boolean {
  return !!reasons && (reasons.has("order") || reasons.has("dropoff"));
}

/** No migration yet (20261128_admin_search.sql): PostgREST can't find the function. */
function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return error.code === "PGRST202" || error.code === "42883" || /could not find the function|does not exist/i.test(error.message ?? "");
}

type CloseRow = { order_id: string; card_id: string | null; card_name: string | null; customer_name: string | null; score: number | null };

/** Candidates from admin_search_close_matches() (pg_trgm), or null when the function isn't there yet. Throws on other errors. */
async function trigramCandidates(admin: SupabaseClient, query: string): Promise<CloseCandidate[] | null> {
  const { data, error } = await admin.rpc("admin_search_close_matches", { search: query, max_rows: 300 });
  if (error) {
    if (isMissingFunction(error)) return null;
    throw new Error(error.message);
  }
  // The function always answers rows; anything else reads as "not there"
  if (!Array.isArray(data)) return null;
  return (data as CloseRow[]).map((r) => ({ orderId: r.order_id, cardId: r.card_id, cardName: r.card_name, customerName: r.customer_name }));
}

/**
 * Candidates without the migration: cards and customers with the same
 * consonants as the search's longest words (looseWordPattern: "vaporeon"
 * finds "Vaperon"). Throws on a failed read.
 */
async function patternCandidates(admin: SupabaseClient, query: string): Promise<CloseCandidate[]> {
  const patterns = closeQueryWords(query)
    .sort((a, b) => b.length - a.length)
    .map(looseWordPattern)
    .filter((p): p is string => !!p)
    .slice(0, 2);
  const out: CloseCandidate[] = [];
  await Promise.all(patterns.map(async (p) => {
    const [cards, names] = await Promise.all([
      admin.from("cards").select("id, order_id, card_name, orders(customer_name)").regexIMatch("card_name", p).limit(300),
      admin.from("orders").select("id, customer_name").regexIMatch("customer_name", p).limit(300),
    ]);
    if (cards.error) throw new Error(cards.error.message);
    if (names.error) throw new Error(names.error.message);
    for (const c of (cards.data ?? []) as unknown as { id: string; order_id: string; card_name: string | null; orders: { customer_name: string | null } | { customer_name: string | null }[] | null }[]) {
      const o = Array.isArray(c.orders) ? c.orders[0] : c.orders;
      out.push({ orderId: c.order_id, cardId: c.id, cardName: c.card_name, customerName: o?.customer_name ?? null });
    }
    for (const o of (names.data ?? []) as { id: string; customer_name: string | null }[]) {
      out.push({ orderId: o.id, cardId: null, cardName: null, customerName: o.customer_name });
    }
  }));
  return out;
}

/**
 * Orders spelled a little differently from the search ("vaporeon" finds
 * "Vaperon Gold Star"), best first, the exact matches (`exclude`) left out.
 * Uses admin_search_close_matches() once its migration is applied, else a
 * loose pattern; every candidate is checked by rankCloseMatches(). Never
 * throws (`failed`: none could be read).
 */
export async function closeMatches(
  admin: SupabaseClient,
  query: string,
  exclude: ReadonlySet<string>,
  limit = 25,
): Promise<{ matches: CloseMatch[]; failed: boolean }> {
  // A word of 3+ characters with a letter in it (numbers are never "close")
  if (!closeQueryWords(query).some((w) => w.length >= 3 && /\p{L}/u.test(w))) return { matches: [], failed: false };
  try {
    let candidates: CloseCandidate[] | null = null;
    try {
      candidates = await trigramCandidates(admin, query);
    } catch (e) {
      console.error("[admin search] close matches:", e instanceof Error ? e.message : e);
    }
    candidates ??= await patternCandidates(admin, query);
    return { matches: rankCloseMatches(query, candidates, exclude, limit), failed: false };
  } catch (e) {
    console.error("[admin search] close matches (pattern):", e instanceof Error ? e.message : e);
    return { matches: [], failed: true };
  }
}
