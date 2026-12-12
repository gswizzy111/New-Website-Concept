import type { SupabaseClient } from "@supabase/supabase-js";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { PrintOrderLabels } from "@/components/intake/print-order-labels";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/admin-auth";
import { likeExact } from "@/lib/like-exact";
import { fetchAll } from "@/lib/fetch-all";
import { cleanSearch, etDate, orderNumberFrom, statusLabel, tierLabel } from "@/lib/support-view";
import { codeKind, normalizeCode } from "@/lib/intake/codes";
import { withoutScannerPrefix } from "@/lib/intake/scanners-server";
import { RECEIVED_EVENT } from "@/lib/intake/migration";
import { INTAKE_START } from "@/lib/intake/start";
import { isRefundedOrder } from "@/lib/intake/refunded-order";
import { isMissingSchema, MIGRATION_NOTICE } from "./_components/schema";
import { parseAdminSearch } from "@/lib/admin-search/parse";
import { searchOrders } from "@/lib/admin-search/search";
import { extraLabelTracking } from "@/lib/inbound-labels/tracking";
import { ARRIVED_DAYS, nyShortDate, type InboundLabelRow } from "@/lib/inbound-labels/rules";
import { RefundBadge } from "@/components/admin-ui/refund-badge";
import { refundBadgeShowsStatus } from "@/lib/order-refund-badge";
import { loadRefundedCents } from "@/lib/order-refund-totals";

export const dynamic = "force-dynamic";

const STATUS_STYLES: Record<string, string> = {
  awaiting_payment: "bg-gray-100 text-gray-600",
  awaiting_cards: "bg-amber-100 text-amber-700",
  received: "bg-blue-100 text-blue-700",
  in_progress: "bg-purple-100 text-purple-700",
  completed: "bg-green-100 text-green-700",
  shipped_back: "bg-cyan-100 text-cyan-700",
  delivered: "bg-emerald-100 text-emerald-700",
  cancelled: "bg-red-100 text-red-700",
};

const ORDER_COLUMNS = "id, order_number, customer_name, customer_email, status, payment_status, total_cents, restoration_tier, inbound_method, created_at";
const SEARCH_LIMIT = 50;
const PREVIEW = 10; // rows of each queue on the main view
const PAGE = 50; // rows per page of one queue

type OrderRow = {
  id: string; order_number: string; customer_name: string | null; customer_email: string | null;
  status: string; payment_status: string | null; total_cents: number | null; restoration_tier: string | null; inbound_method: string | null; created_at: string;
  /** Soonest due date of the order's open bags (queues sorted by it); undefined when not loaded. */
  due_date?: string | null;
};
type BagRow = {
  id: string; bag_code: string; tier: string; received_on: string | null; due_date: string | null; created_at: string;
  order_id: string; orders: { order_number: string; customer_name: string | null; payment_status?: string | null } | null;
};
type Counts = { total: number; received: number; awaiting: number };
type CodeMatch = { kind: "card" | "bag"; id: string; code: string; orderId: string };

const QUEUES = {
  awaiting: { title: "Waiting to receive", hint: "Orders whose cards haven't arrived yet (Awaiting Cards)." },
  unchecked: { title: "Waiting to receive: marked received, not checked in", hint: "Orders marked received since Receiving started (Nov 23) whose cards aren't checked in yet: drop-offs entered as received, or orders marked received from the order page. Orders already in the shop before then stay out." },
  partial: { title: "Partially received", hint: "Some cards arrived; the rest are still on the way." },
  labels: { title: "Bags missing labels", hint: "Bags still in work whose label hasn't been printed yet." },
} as const;
type QueueKey = keyof typeof QUEUES;
/** Orders that are done with (their bags need no label, their missing cards no chasing). */
const CLOSED_STATUSES = "(completed,shipped_back,delivered,cancelled)";

async function loadQueue(admin: SupabaseClient, key: QueueKey, from: number, to: number) {
  if (key === "awaiting") {
    const { data, count, error } = await admin.from("orders").select(ORDER_COLUMNS, { count: "exact" })
      .eq("status", "awaiting_cards").order("created_at", { ascending: false }).range(from, to);
    return { orders: (data ?? []) as OrderRow[], bags: [] as BagRow[], count: count ?? 0, error };
  }
  if (key === "unchecked") {
    // Unfinished, not-refunded cards that were never checked in through receiving,
    // on orders created or marked received since Receiving started (older orders stay out)
    const { data: events, error: eventsError } = await admin.from("order_events").select("order_id")
      .eq("event_type", "status_updated").eq("description", RECEIVED_EVENT).gte("created_at", INTAKE_START).limit(1000);
    if (eventsError) return { orders: [] as OrderRow[], bags: [] as BagRow[], count: 0, error: eventsError };
    const receivedSince = [...new Set(((events ?? []) as { order_id: string | null }[]).map((e) => e.order_id).filter((id): id is string => !!id))];
    // A fresh query per page (query builders can't be reused)
    const query = () => {
      const q = admin.from("orders").select(`${ORDER_COLUMNS}, cards!inner(id)`)
        .in("status", ["received", "in_progress"])
        .is("cards.received_at", null).is("cards.bag_id", null).eq("cards.awaiting_arrival", false)
        .eq("cards.completed", false).neq("cards.status", "refunded");
      return receivedSince.length
        ? q.or(`created_at.gte.${INTAKE_START},id.in.(${receivedSince.join(",")})`)
        : q.gte("created_at", INTAKE_START);
    };
    return byDueDate(admin, (f, t) => query().order("created_at", { ascending: false }).order("id").range(f, t), from, to);
  }
  if (key === "partial") {
    return byDueDate(admin, (f, t) => admin.from("orders").select(`${ORDER_COLUMNS}, cards!inner(id)`)
      .eq("cards.awaiting_arrival", true).neq("cards.status", "refunded").eq("cards.completed", false)
      .not("status", "in", CLOSED_STATUSES)
      .order("created_at", { ascending: false }).order("id").range(f, t), from, to);
  }
  const { data, count, error } = await admin.from("tier_bags")
    .select("id, bag_code, tier, received_on, due_date, created_at, order_id, orders!inner(order_number, customer_name, status, payment_status)", { count: "exact" })
    // Completed bags (historical ones included) and bags of finished orders don't need a label any more
    .is("label_printed_at", null).is("completed_at", null).not("orders.status", "in", CLOSED_STATUSES)
    // Soonest due first, no due date last
    .order("due_date", { ascending: true, nullsFirst: false }).order("created_at", { ascending: false }).range(from, to);
  return { orders: [] as OrderRow[], bags: (data ?? []) as unknown as BagRow[], count: count ?? 0, error };
}

/**
 * An order queue sorted by due date: every matching order (paged reads; these
 * queues are short), each with the soonest due date of its open bags, soonest
 * first, orders without one (nothing received yet) last, newest first within
 * the same date. Returns the rows `from`..`to` of that order.
 */
async function byDueDate(
  admin: SupabaseClient,
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  from: number,
  to: number,
) {
  let all: OrderRow[];
  try {
    all = (await fetchAll(page)) as OrderRow[];
  } catch (e) {
    return { orders: [] as OrderRow[], bags: [] as BagRow[], count: 0, error: { message: e instanceof Error ? e.message : String(e) } };
  }
  const due = new Map<string, string>();
  const ids = all.map((o) => o.id);
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100);
    let rows: { order_id: string; due_date: string }[];
    try {
      rows = await fetchAll<{ order_id: string; due_date: string }>((f, t) => admin.from("tier_bags").select("order_id, due_date")
        .in("order_id", part).is("completed_at", null).not("due_date", "is", null).order("id").range(f, t));
    } catch {
      break; // the rest keep no due date (listed after the dated ones, newest first)
    }
    for (const b of rows) {
      const seen = due.get(b.order_id);
      if (!seen || b.due_date < seen) due.set(b.order_id, b.due_date);
    }
  }
  const sorted = all.map((o) => ({ ...o, due_date: due.get(o.id) ?? null })).sort((a, b) =>
    a.due_date === b.due_date ? b.created_at.localeCompare(a.created_at) : !a.due_date ? 1 : !b.due_date ? -1 : a.due_date < b.due_date ? -1 : 1);
  return { orders: sorted.slice(from, to + 1), bags: [] as BagRow[], count: sorted.length, error: null };
}

/** "3 of 5 received" for each order listed (one bounded read). */
async function cardCounts(admin: SupabaseClient, orderIds: string[]): Promise<{ counts: Map<string, Counts>; schemaMissing: boolean }> {
  const counts = new Map<string, Counts>();
  if (!orderIds.length) return { counts, schemaMissing: false };
  let schemaMissing = false;
  type Row = { order_id: string; status: string | null; received_at?: string | null; awaiting_arrival?: boolean };
  const first = await admin.from("cards").select("order_id, status, received_at, awaiting_arrival").in("order_id", orderIds).limit(5000);
  let rows = (first.data ?? []) as Row[];
  if (first.error && isMissingSchema(first.error)) {
    schemaMissing = true;
    const { data } = await admin.from("cards").select("order_id, status").in("order_id", orderIds).limit(5000);
    rows = (data ?? []) as Row[];
  }
  for (const c of rows as { order_id: string; status: string | null; received_at?: string | null; awaiting_arrival?: boolean }[]) {
    if (c.status === "refunded") continue;
    const n = counts.get(c.order_id) ?? { total: 0, received: 0, awaiting: 0 };
    n.total++;
    if (c.received_at) n.received++;
    if (c.awaiting_arrival) n.awaiting++;
    counts.set(c.order_id, n);
  }
  return { counts, schemaMissing };
}

/**
 * The search text. A QR scanned into the box (a handheld scanner types the
 * whole "HTTPS://THECARDDOC1.COM/Q/CD-2549") searches for its code: an order
 * code finds the order (orderNumberFrom), a Card or Bag ID its card or bag
 * (codeFrom). Anything else is cleaned as usual.
 */
function searchText(raw: string | undefined): string {
  if (typeof raw === "string" && /\/q\/[a-z0-9]/i.test(raw)) {
    const code = normalizeCode(raw);
    if (code && codeKind(code)) return code;
  }
  return cleanSearch(raw);
}

/** "CD-2549-03" (a Card ID) or "CD-2549-P2" (a Bag ID) typed into the search. */
function codeFrom(q: string): string | null {
  const m = /^#?\s?(?:cd[\s-]?)?(\d{1,9})[\s-]([a-z]\d{0,3}|\d{2,4})$/i.exec(q);
  return m ? `CD-${m[1]}-${m[2].toUpperCase()}` : null;
}

export default async function ReceivingPage({ searchParams }: { searchParams: Promise<{ q?: string; queue?: string; page?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const admin = createAdminClient();
  // A handheld scanner's prefix ("S2CD-2549-P") comes off a scan first (lib/intake/scanners.ts)
  const query = searchText(await withoutScannerPrefix(admin, sp.q));
  const queue = (Object.keys(QUEUES) as QueueKey[]).find((k) => k === sp.queue) ?? null;
  const page = Math.max(1, Math.min(1000, Number.parseInt(sp.page ?? "1", 10) || 1));

  let schemaMissing = false;
  let loadError = "";

  // ── Search ──────────────────────────────────────────────────────────────
  let results: OrderRow[] = [];
  const codeMatches: CodeMatch[] = [];
  if (query) {
    const n = orderNumberFrom(query);
    const code = codeFrom(query);
    const pattern = `%${likeExact(query)}%`;
    // A show drop-off number ("1005") or a phone number (any format) finds its order too (lib/admin-search)
    const [byNumber, byName, byEmail, byCard, cardCode, bagCode, extra] = await Promise.all([
      n.restoration ? admin.from("orders").select(ORDER_COLUMNS).eq("order_number", n.restoration) : { data: [], error: null },
      admin.from("orders").select(ORDER_COLUMNS).ilike("customer_name", pattern).order("created_at", { ascending: false }).limit(SEARCH_LIMIT),
      admin.from("orders").select(ORDER_COLUMNS).ilike("customer_email", pattern).order("created_at", { ascending: false }).limit(SEARCH_LIMIT),
      admin.from("cards").select("order_id").ilike("card_name", pattern).limit(SEARCH_LIMIT),
      code ? admin.from("cards").select("id, order_id, card_code").ilike("card_code", likeExact(code)).limit(5) : { data: [], error: null },
      code ? admin.from("tier_bags").select("id, order_id, bag_code").ilike("bag_code", likeExact(code)).limit(5) : { data: [], error: null },
      searchOrders<OrderRow>(admin, parseAdminSearch(query), ORDER_COLUMNS, { parts: ["dropoff", "phone"], limit: SEARCH_LIMIT }),
    ]);
    for (const r of [cardCode, bagCode]) if (r.error && isMissingSchema(r.error)) schemaMissing = true;
    for (const c of (cardCode.data ?? []) as { id: string; order_id: string; card_code: string }[]) codeMatches.push({ kind: "card", id: c.id, code: c.card_code, orderId: c.order_id });
    for (const b of (bagCode.data ?? []) as { id: string; order_id: string; bag_code: string }[]) codeMatches.push({ kind: "bag", id: b.id, code: b.bag_code, orderId: b.order_id });

    const otherIds = [...new Set([
      ...((byCard.data ?? []) as { order_id: string }[]).map((c) => c.order_id),
      ...codeMatches.map((m) => m.orderId),
    ])];
    const { data: byIdOrders } = otherIds.length
      ? await admin.from("orders").select(ORDER_COLUMNS).in("id", otherIds).limit(SEARCH_LIMIT)
      : { data: [] };
    const byDropoff = extra.rows.filter((o) => extra.reasons.get(o.id)?.has("dropoff"));
    const exact = [...((byNumber.data ?? []) as OrderRow[]), ...byDropoff, ...((byIdOrders ?? []) as OrderRow[]).filter((o) => codeMatches.some((m) => m.orderId === o.id))];
    const rest = [...((byName.data ?? []) as OrderRow[]), ...((byEmail.data ?? []) as OrderRow[]), ...((byIdOrders ?? []) as OrderRow[]), ...extra.rows]
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const found = [...new Map([...exact, ...rest].map((o) => [o.id, o])).values()];
    // Checkouts that were never paid for go last, marked "Not paid"
    results = [...found.filter((o) => o.status !== "awaiting_payment"), ...found.filter((o) => o.status === "awaiting_payment")]
      .slice(0, SEARCH_LIMIT);
  }

  // ── Queues ──────────────────────────────────────────────────────────────
  const shown: QueueKey[] = queue ? [queue] : (query ? [] : ["awaiting", "unchecked", "partial", "labels"]);
  const queueData = await Promise.all(shown.map(async (key) => {
    const from = queue ? (page - 1) * PAGE : 0;
    const to = queue ? from + PAGE - 1 : PREVIEW - 1;
    const r = await loadQueue(admin, key, from, to);
    return { key, ...r, missing: !!r.error && isMissingSchema(r.error) };
  }));
  for (const q of queueData) {
    if (q.missing) schemaMissing = true;
    else if (q.error) loadError ||= q.error.message;
  }

  // Extra packages on the way: orders that got another label to send cards in (lib/inbound-labels)
  const extraPackages = shown.length > 1 ? await loadExtraPackages(admin) : [];

  // Card counts for every order on the page, and bag sizes for the label queue
  const listedOrderIds = [...new Set([...results.map((o) => o.id), ...queueData.flatMap((q) => q.orders.map((o) => o.id))])];
  // ...and what was refunded on each, for its refund badge (the refund ledger, lib/order-refund-totals.ts)
  const [{ counts, schemaMissing: countsMissing }, refundedByOrder] = await Promise.all([
    cardCounts(admin, listedOrderIds),
    loadRefundedCents(admin, listedOrderIds),
  ]);
  if (countsMissing) schemaMissing = true;
  const bagIds = queueData.flatMap((q) => q.bags.map((b) => b.id));
  const bagSize = new Map<string, number>();
  if (bagIds.length) {
    // A bag's size is what its label lists: its non-refunded cards, or on a refunded order (payment refunded, or
    // every card: lib/intake/refunded-order.ts) every card in it, refunded ones too
    const listedBags = queueData.flatMap((q) => q.bags);
    const bagOrderIds = [...new Set(listedBags.map((b) => b.order_id))];
    const { data } = await admin.from("cards").select("order_id, bag_id, status").in("order_id", bagOrderIds).limit(5000);
    const rows = (data ?? []) as { order_id: string; bag_id: string | null; status: string | null }[];
    const paymentOf = new Map(listedBags.map((b) => [b.order_id, b.orders?.payment_status ?? null]));
    const refunded = new Set(bagOrderIds.filter((oid) => isRefundedOrder({ payment_status: paymentOf.get(oid) ?? null }, rows.filter((c) => c.order_id === oid))));
    const listed = new Set(bagIds);
    for (const c of rows) {
      if (!c.bag_id || !listed.has(c.bag_id) || (c.status === "refunded" && !refunded.has(c.order_id))) continue;
      bagSize.set(c.bag_id, (bagSize.get(c.bag_id) ?? 0) + 1);
    }
  }

  const orderRow = (o: OrderRow, note?: string) => {
    const c = counts.get(o.id);
    return (
      <li key={o.id} className="flex flex-wrap items-center hover:bg-secondary/40 transition-colors">
        <AdminLink href={`/admin/receiving/${o.id}`} className="flex flex-1 basis-[22rem] flex-wrap items-center gap-x-4 gap-y-1 px-4 sm:px-5 py-3 min-h-14">
          <span className="font-heading font-black text-foreground w-20 shrink-0">{o.order_number}</span>
          <span className="flex-1 min-w-[10rem]">
            <span className="block text-sm font-semibold text-foreground truncate">{o.customer_name ?? "—"}</span>
            <span className="block text-xs text-muted-foreground truncate">{o.customer_email}</span>
            {note && <span className="block text-xs font-semibold text-primary">{note}</span>}
          </span>
          <span className="text-xs font-semibold text-muted-foreground">{tierLabel(o.restoration_tier)}{o.inbound_method === "dropoff" ? " · Drop-off" : o.inbound_method === "dropoff_appt" ? " · Drop-off appointment" : ""}</span>
          {o.due_date && <span className="text-xs font-bold text-foreground">Due {etDay(o.due_date)}</span>}
          {c && c.total > 0 && (
            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${c.received === c.total ? "bg-green-100 text-green-700" : c.received > 0 ? "bg-yellow-100 text-yellow-700" : "bg-gray-100 text-gray-600"}`}>
              {c.received} of {c.total} received
            </span>
          )}
          {!refundBadgeShowsStatus(o.status) && (
            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${STATUS_STYLES[o.status] ?? "bg-gray-100 text-gray-600"}`}>{statusLabel(o.status)}</span>
          )}
          {/* "Refunded", "Partly refunded $X", "Cancelled · refunded"…; an unpaid order says "Not paid" */}
          <RefundBadge status={o.status} paymentStatus={o.payment_status} refundedCents={refundedByOrder.get(o.id)} totalCents={o.total_cents} />
          {o.payment_status !== "paid" && o.payment_status !== "refunded" && (
            <span className="text-xs font-black px-2 py-0.5 rounded-full bg-red-600 text-white">Not paid</span>
          )}
          <span className="text-xs text-muted-foreground w-24 sm:text-right">{etDate(o.created_at)}</span>
        </AdminLink>
        {/* Any order: fills missing tiers, bags the cards, prints every bag's label */}
        <div className="px-4 pb-3 sm:px-5 sm:py-2">
          <PrintOrderLabels orderId={o.id} orderNumber={o.order_number} status={o.status} paymentStatus={o.payment_status} size="sm" whenBlocked="hide" />
        </div>
      </li>
    );
  };

  const queueHref = (key: QueueKey, p = 1) => `/admin/receiving?queue=${key}${p > 1 ? `&page=${p}` : ""}`;

  return (
    <div className="min-h-screen bg-secondary/30">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-heading font-black text-3xl text-foreground">Receiving</h1>
            <p className="text-sm text-muted-foreground mt-1">Find the order, tick the cards that arrived, photograph them and receive. Bags and due dates appear right after.</p>
          </div>
          <nav className="flex flex-wrap gap-2 text-sm font-bold" aria-label="Receiving sections">
            <AdminLink href="/admin/scan" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-primary bg-primary text-primary-foreground hover:bg-primary/90">Scan</AdminLink>
            <AdminLink href="/admin/receiving/shelf" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">Shelf</AdminLink>
            <AdminLink href="/admin/receiving/bags" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">Bags</AdminLink>
            <AdminLink href="/admin/receiving/locations" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">Places</AdminLink>
            <AdminLink href="/admin/receiving/scanners" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">Scanners</AdminLink>
            <AdminLink href="/admin/receiving/printing" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">How to print</AdminLink>
            <AdminLink href="/admin/receiving/completed" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">Completed bags</AdminLink>
            <AdminLink href="/admin/receiving/settings" className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white hover:border-primary/40">Settings</AdminLink>
          </nav>
        </div>

        {schemaMissing && (
          <p role="status" className="mb-5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">{MIGRATION_NOTICE}</p>
        )}
        {loadError && (
          <p role="alert" className="mb-5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Some lists couldn&apos;t load: {loadError}</p>
        )}

        <form method="GET" action="/admin/receiving" className="flex gap-2 mb-6">
          <label htmlFor="receiving-q" className="sr-only">Search orders</label>
          <input
            id="receiving-q"
            name="q"
            type="search"
            defaultValue={query}
            placeholder="Order or drop-off number, customer name, email, phone, card name, Card ID or Bag ID"
            className="flex-1 min-w-0 h-12 px-4 rounded-lg border border-border bg-white text-base sm:text-sm outline-none focus:border-primary transition-colors"
            autoFocus={!queue}
            enterKeyHint="search"
            autoComplete="off"
          />
          <button type="submit" className="h-12 px-5 bg-primary text-primary-foreground text-sm font-bold rounded-lg hover:bg-primary/90 transition-colors">
            Search
          </button>
        </form>

        {query && (
          <section aria-labelledby="results-h" className="mb-8">
            <div className="flex items-baseline justify-between gap-3 mb-3">
              <h2 id="results-h" className="font-heading font-black text-lg text-foreground">
                Orders <span className="text-muted-foreground font-medium text-sm">({results.length}{results.length === SEARCH_LIMIT ? "+" : ""})</span>
              </h2>
              <AdminLink href="/admin/receiving" className="text-sm font-bold text-primary hover:underline min-h-11 inline-flex items-center">Back to queues</AdminLink>
            </div>
            {codeMatches.length > 0 && (
              <ul className="flex flex-wrap gap-2 mb-3">
                {codeMatches.map((m) => (
                  <li key={`${m.kind}-${m.id}`}>
                    <AdminLink href={`/admin/receiving/${m.kind}/${m.id}`} className="inline-flex items-center min-h-11 px-4 rounded-lg bg-primary/10 text-primary text-sm font-bold hover:bg-primary/15">
                      Open {m.kind === "card" ? "card" : "bag"} {m.code}
                    </AdminLink>
                  </li>
                ))}
              </ul>
            )}
            {results.length === 0 ? (
              <p className="bg-white rounded-xl border border-border p-6 text-sm text-muted-foreground">No orders match &ldquo;{query}&rdquo;.</p>
            ) : (
              <ul className="bg-white rounded-xl border border-border divide-y divide-border">
                {results.map((o) => orderRow(o))}
              </ul>
            )}
          </section>
        )}

        {queue && (
          <div className="mb-4">
            <AdminLink href="/admin/receiving" className="text-sm font-bold text-primary hover:underline min-h-11 inline-flex items-center">← All queues</AdminLink>
          </div>
        )}

        {extraPackages.length > 0 && (
          <section aria-labelledby="extra-packages-h" className="mb-6">
            <h2 id="extra-packages-h" className="font-heading font-black text-lg text-foreground mb-2">
              Extra packages on the way <span className="text-muted-foreground font-medium text-sm">({extraPackages.length})</span>
            </h2>
            <p className="text-xs text-muted-foreground mb-2">Orders that got another label to send cards in. When the package arrives, receive its cards on the order&apos;s page.</p>
            <ul className="bg-white rounded-xl border border-border divide-y divide-border">
              {extraPackages.map((p) => (
                <li key={p.id}>
                  <AdminLink href={`/admin/receiving/${p.order_id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 sm:px-5 py-3 min-h-14 hover:bg-secondary/40 transition-colors">
                    <span className="font-heading font-black text-foreground w-20 shrink-0">{p.orders?.order_number ?? "—"}</span>
                    <span className="flex-1 min-w-[10rem] text-sm">
                      <span className="font-semibold text-foreground">{p.orders?.customer_name ?? "—"}</span>
                      {p.note && <span className="text-muted-foreground"> · {p.note}</span>}
                    </span>
                    <span className="text-xs font-mono text-muted-foreground break-all">{p.tracking_number ?? "No tracking number"}</span>
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${p.delivered_at ? "bg-green-100 text-green-700" : p.tracking_status === "TRANSIT" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600"}`}>
                      {p.delivered_at ? `Delivered ${nyShortDate(p.delivered_at)}` : p.tracking_status === "TRANSIT" ? "On its way" : "Label sent"}
                    </span>
                  </AdminLink>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="flex flex-col gap-6">
          {queueData.map((q) => {
            const meta = QUEUES[q.key];
            const pages = Math.max(1, Math.ceil(q.count / PAGE));
            return (
              <section key={q.key} aria-labelledby={`queue-${q.key}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
                  <h2 id={`queue-${q.key}`} className="font-heading font-black text-lg text-foreground">
                    {meta.title} <span className="text-muted-foreground font-medium text-sm">({q.missing ? "—" : q.count})</span>
                  </h2>
                  {!queue && q.count > PREVIEW && (
                    <AdminLink href={queueHref(q.key)} className="text-sm font-bold text-primary hover:underline min-h-11 inline-flex items-center">Show all {q.count}</AdminLink>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mb-2">{meta.hint}</p>
                {q.missing ? (
                  <p className="bg-white rounded-xl border border-border p-5 text-sm text-muted-foreground">Available once the intake database update is applied.</p>
                ) : q.key === "labels" ? (
                  q.bags.length === 0 ? (
                    <p className="bg-white rounded-xl border border-border p-5 text-sm text-muted-foreground">Every bag has its label.</p>
                  ) : (
                    <ul className="bg-white rounded-xl border border-border divide-y divide-border">
                      {q.bags.map((b) => (
                        <li key={b.id} className="flex flex-wrap items-center hover:bg-secondary/40 transition-colors">
                          <AdminLink href={`/admin/receiving/${b.order_id}#bags`} className="flex flex-1 basis-[22rem] flex-wrap items-center gap-x-4 gap-y-1 px-4 sm:px-5 py-3 min-h-14">
                            <span className="font-heading font-black text-foreground">{b.bag_code}</span>
                            <span className="flex-1 min-w-[10rem] text-sm">
                              <span className="font-semibold text-foreground">{b.orders?.customer_name ?? "—"}</span>
                              <span className="text-muted-foreground"> · {b.orders?.order_number}</span>
                            </span>
                            <span className="text-xs font-semibold text-muted-foreground">{tierLabel(b.tier)} · {bagSize.get(b.id) ?? 0} card{bagSize.get(b.id) === 1 ? "" : "s"}</span>
                            {b.due_date && <span className="text-xs font-bold text-foreground">Due {etDay(b.due_date)}</span>}
                            <span className="text-xs text-muted-foreground">{b.received_on ? `Received ${etDay(b.received_on)}` : "No received date"}</span>
                          </AdminLink>
                          {/* No label for a bag whose cards were all refunded (unless the order is refunded: its label lists them) */}
                          {(bagSize.get(b.id) ?? 0) > 0 && (
                            <div className="px-4 pb-3 sm:px-5 sm:py-2">
                              <PrintOrderLabels orderId={b.order_id} orderNumber={b.orders?.order_number ?? ""} bags={[{ id: b.id, code: b.bag_code }]} size="sm" />
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )
                ) : q.orders.length === 0 ? (
                  <p className="bg-white rounded-xl border border-border p-5 text-sm text-muted-foreground">Nothing here.</p>
                ) : (
                  <ul className="bg-white rounded-xl border border-border divide-y divide-border">
                    {q.orders.map((o) => {
                      const c = counts.get(o.id);
                      return orderRow(o, q.key === "partial" && c ? `${c.awaiting} card${c.awaiting === 1 ? "" : "s"} still on the way` : undefined);
                    })}
                  </ul>
                )}
                {queue && pages > 1 && (
                  <nav className="flex items-center justify-between gap-3 mt-3 text-sm" aria-label="Pages">
                    {page > 1 ? <AdminLink href={queueHref(q.key, page - 1)} className="min-h-11 inline-flex items-center px-4 rounded-lg border border-border bg-white font-bold">← Previous</AdminLink> : <span />}
                    <span className="text-muted-foreground">Page {page} of {pages}</span>
                    {page < pages ? <AdminLink href={queueHref(q.key, page + 1)} className="min-h-11 inline-flex items-center px-4 rounded-lg border border-border bg-white font-bold">Next →</AdminLink> : <span />}
                  </nav>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

type ExtraPackage = InboundLabelRow & { orders: { order_number: string; customer_name: string | null } | null };

/**
 * Bought extra labels (lib/inbound-labels) of the last 60 days not delivered
 * yet, or delivered in the last ARRIVED_DAYS days, newest first; their live
 * tracking is saved as it's read. Empty before the migration. Never throws.
 */
async function loadExtraPackages(admin: SupabaseClient): Promise<ExtraPackage[]> {
  try {
    const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    const arrivedSince = new Date(Date.now() - ARRIVED_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await admin.from("inbound_labels")
      .select("id, order_id, status, carrier, tracking_number, tracking_url, note, created_at, delivered_at, tracking_status, orders(order_number, customer_name)")
      .eq("status", "purchased").gte("created_at", since)
      .or(`delivered_at.is.null,delivered_at.gte.${arrivedSince}`)
      .order("created_at", { ascending: false }).limit(20);
    if (error) return [];
    const rows = (data ?? []) as unknown as ExtraPackage[];
    await extraLabelTracking(admin, rows);
    return rows;
  } catch (e) {
    console.warn("[receiving] extra packages not shown:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** "Nov 15, 2026" for a stored New York day ("2026-11-15"). */
function etDay(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}
