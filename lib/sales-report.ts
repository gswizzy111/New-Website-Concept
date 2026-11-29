import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { BUSINESS_TIME_ZONE, addDays, etToday } from "@/lib/dashboard-metrics";
import { getLiveTiers } from "@/lib/live-tiers";
import { RESTORATION_TIERS } from "@/lib/restoration-tiers";
import { checkoutLines, handlingCents, orderCharges, shippingOnlyCents } from "@/lib/refund-options";

/**
 * What the Tax, Sales Statement and P&L reports read, counted the way the
 * dashboard counts (revenue_series, supabase/migrations/20261023_dashboard_metrics.sql
 * as changed by 20261123_dropoff_revenue.sql):
 * - Days, months, quarters and years are America/New_York calendar periods.
 * - A service order (restoration or PSA Prep) is a sale once it is paid: payment
 *   status paid or refunded, status not Awaiting Payment. It is dated when it was
 *   paid (its first "payment_received" event, else when it was created). Money
 *   paid later on the same order (added cards, a tier upgrade, a payment link
 *   that brought a refunded order back: "payment_link_paid", lib/order-repay.ts)
 *   is a sale of its own, on the day it was paid.
 * - An order made from a show drop-off (its id in show_dropoffs.order_id) is not
 *   a sale: its revenue is on the Show Dropoffs tab. Money paid on it later
 *   through Stripe (added cards, a tier upgrade) is, as above.
 * - A kit order is a sale on the day it was placed (kit orders are saved once paid).
 * - Refunds come from the refund ledger (lib/refund-ledger.ts), dated when the
 *   money went back. Succeeded, pending and requires-action refunds count; failed
 *   and canceled ones don't. A sale keeps its full amount; each refund is its own
 *   negative entry in the period it was made. A refund that recorded its shipping
 *   part (refunds.shipping_cents: 0 for "minus shipping & handling" and card
 *   refunds) books the shipping's share of that part as shipping (as sales do:
 *   the signature fee and insurance aren't in that column, refundShippingShare)
 *   and splits the rest across the order's other parts (refundPartShare); one
 *   that didn't is split in proportion to the whole order, as before.
 * - Gift card purchases aren't sales in these reports (the card counts when it is
 *   spent on an order), so refunds of them (ledger kind "other") are left out too.
 * - Added cards on a tier the order had no cards on yet also paid for their own
 *   package back (lib/add-cards-shipping.ts): that part is shipping, never taxed
 *   (addonReturnShipping below).
 * Every read is paged (lib/fetch-all.ts), so no report stops at 1,000 rows.
 */

// ── New York periods ─────────────────────────────────────────────────────────

/** [start, end): null means unbounded. */
export type Range = { start: Date | null; end: Date | null };

const NY_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE, hourCycle: "h23",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
});

/** New York's offset from UTC at an instant, in ms (e.g. -4h in summer). */
function nyOffsetMs(t: number): number {
  const p = Object.fromEntries(NY_PARTS.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** The instant a New York calendar day (YYYY-MM-DD) starts. */
export function etDayStart(day: string): Date {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  let t = utcMidnight - nyOffsetMs(utcMidnight);
  t = utcMidnight - nyOffsetMs(t); // the offset at New York midnight itself
  return new Date(t);
}

/** The New York calendar day (YYYY-MM-DD) of an instant. */
export function etDateOf(t: string | Date): string {
  return etToday(new Date(t));
}

/** New York days `from` to `to`, both included. */
export function dayRange(from: string, to: string): Range {
  return { start: etDayStart(from), end: etDayStart(addDays(to, 1)) };
}

/** YYYY-MM-DD for the first of a month (month0 is 0-11; it may run past the year). */
export function monthStartDay(year: number, month0: number): string {
  const d = new Date(Date.UTC(year, month0, 1));
  return d.toISOString().slice(0, 10);
}

export function inRange(t: string | null | undefined, r: Range): boolean {
  if (!t) return false;
  const ms = new Date(t).getTime();
  return (!r.start || ms >= r.start.getTime()) && (!r.end || ms < r.end.getTime());
}

/** "Oct 26, 2026" in New York time. */
export function etDateLabel(t: string | Date, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }): string {
  return new Date(t).toLocaleDateString("en-US", { ...opts, timeZone: BUSINESS_TIME_ZONE });
}

// ── Rows ─────────────────────────────────────────────────────────────────────

const ORDER_COLUMNS = "id, order_number, created_at, customer_name, customer_email, ship_from_address, restoration_tier, subtotal_cents, discount_cents, gift_card_discount_cents, shipping_cents, total_cents, refunded_cents, payment_status, status, affiliate_code, loyalty_discount_percent, inbound_method, add_signature_confirmation, insurance_declared_value_cents, insurance_type";
const KIT_COLUMNS = "id, order_number, created_at, customer_name, customer_email, shipping_address, items, subtotal_cents, shipping_cents, total_cents, refunded_cents, status";

type Address = Record<string, string | null> | null;

export type ReportOrder = {
  id: string;
  order_number: number | string;
  created_at: string;
  customer_name: string | null;
  customer_email: string | null;
  ship_from_address: Address;
  restoration_tier: string | null;
  subtotal_cents: number | null;
  discount_cents: number | null;
  gift_card_discount_cents: number | null;
  shipping_cents: number | null;
  total_cents: number | null;
  refunded_cents: number | null;
  payment_status: string | null;
  status: string;
  affiliate_code: string | null;
  loyalty_discount_percent: number | null;
  inbound_method?: string | null;
  add_signature_confirmation?: boolean | null;
  insurance_declared_value_cents?: number | null;
  insurance_type?: string | null;
  /**
   * Set by loadReport for orders with a refund that recorded its shipping
   * part: the order's shipping and handling (shipping, packages back for
   * added cards, signature confirmation, insurance; lib/refund-options.ts),
   * and of it the shipping itself (shipping and packages back), what the
   * sales' shipping column holds.
   */
  handling_cents?: number | null;
  handling_shipping_cents?: number | null;
  /**
   * Set by loadReport: the order's tier, "prep" for PSA Prep, and for an order
   * without a tier, what its service lines show (see untieredService).
   */
  tier_key: string;
  /**
   * Set by loadReport: what payment links brought back to the order after it
   * was refunded ("payment_link_paid"). It is in total_cents but the order
   * didn't grow, so a payment's or refund's share of the order's parts is
   * taken from the total without it (orderBaseTotal).
   */
  repaid_cents: number;
};

/** The order's total without payment links' repayments: what its parts (subtotal, shipping, tax) add up to. */
export function orderBaseTotal(o: { total_cents: number | null; repaid_cents?: number | null }): number {
  return (o.total_cents ?? 0) - (o.repaid_cents ?? 0);
}

export type ReportKit = {
  id: string;
  order_number: number | null;
  created_at: string;
  customer_name: string | null;
  customer_email: string | null;
  shipping_address: Address;
  items: unknown;
  subtotal_cents: number | null;
  shipping_cents: number | null;
  total_cents: number | null;
  refunded_cents: number | null;
  status: string | null;
};

/** One payment on a service order: the order itself, or money added to it later. */
export type ServiceSale = {
  type: "order" | "cards_added" | "tier_upgraded" | "payment_link_paid";
  at: string;
  order: ReportOrder;
  /** This payment's part of the order (the order's own figures less later payments). */
  subtotal_cents: number;
  shipping_cents: number;
  total_cents: number;
  /**
   * The order discount (bulk, code or loyalty) this payment carries, which tax
   * is charged after: all of it on the order's own payment, none on added
   * cards and upgrades (priced net), and a payment link its share.
   */
  discount_cents: number;
};

export type ReportRefund = {
  id: string;
  at: string;
  amount_cents: number;
  /** The shipping and handling in it, when the refund recorded it (refunds.shipping_cents); null: not known. */
  shipping_cents: number | null;
  pending: boolean;
  /** Service (restoration, prep, or no order found) or kit (kit order, Kit Club). */
  kind: "service" | "kit";
  order: ReportOrder | null;
  kit: ReportKit | null;
};

export type ReportData = { sales: ServiceSale[]; kits: ReportKit[]; refunds: ReportRefund[] };

// A payment lands within a day of its order (Checkout sessions expire after 24 hours,
// and Stripe retries the webhook for 3 days), so orders are read from this long before.
const PAYMENT_SLACK_MS = 4 * 86_400_000;
const ADDON_TAX_RATE = 0.06625;
const PAID = ["paid", "refunded"];
const COUNTED_REFUNDS = ["succeeded", "pending", "requires_action"];

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Rows by id, read in chunks so the request URL stays short. */
async function byIds<T extends { id: string }>(admin: SupabaseClient, table: string, columns: string, ids: string[]): Promise<Map<string, T>> {
  const map = new Map<string, T>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 100) {
    const { data, error } = await admin.from(table).select(columns).in("id", unique.slice(i, i + 100));
    if (error) throw new Error(`${table}: ${error.message}`);
    for (const row of (data ?? []) as unknown as T[]) map.set(row.id, row);
  }
  return map;
}

/** Rows for these order ids, 100 ids at a time, every page read. */
async function byOrderIds<T>(admin: SupabaseClient, table: string, columns: string, orderIds: string[]): Promise<T[]> {
  const rows: T[] = [];
  const unique = [...new Set(orderIds)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    rows.push(...(await fetchAll<T>((a, b) => admin.from(table).select(columns).in("order_id", chunk)
      .order("id", { ascending: true }).range(a, b) as unknown as Page<T>)));
  }
  return rows;
}

const ADD_ON_SERVICES = ["pregrade", "pre_grade_assessment", "slab_crack", "instagram_feature"];
const TIER_IDS = new Set<string>(Object.keys(RESTORATION_TIERS));

/**
 * What an order without a tier was, from its service lines. "prep" exactly as the
 * dashboard's order_service() decides it (supabase/migrations/20261023_dashboard_metrics.sql):
 * a "PSA Prep" line and nothing else but add-ons. "mixed": cards in more than one
 * tier (older orders have one "Gold + Silver - ..." line, newer ones a line per tier).
 * "no_tier": anything else, such as single-service orders from before tiers and
 * orders entered by hand without one.
 */
function untieredService(lines: { service_id: string | null; service_name: string | null }[]): "prep" | "mixed" | "no_tier" {
  const main = lines.filter((l) => !ADD_ON_SERVICES.includes(l.service_id ?? ""));
  if (lines.some((l) => l.service_name === "PSA Prep") && main.every((l) => l.service_name == null || l.service_name === "PSA Prep")) return "prep";
  const tiers = new Set(main.map((l) => l.service_id).filter((t): t is string => !!t && TIER_IDS.has(t)));
  if (tiers.size > 1 || main.some((l) => l.service_name?.includes(" + "))) return "mixed";
  return "no_tier";
}

/** The amount in an add-on event ("... additional payment of $12.34 received"), as the dashboard reads it. */
export function addonCents(description: string | null): number {
  const m = description?.match(/\$([0-9,]+\.[0-9]{2})/);
  return m ? Math.round(parseFloat(m[1].replace(/,/g, "")) * 100) : 0;
}

type AddonPayment = { id: string; order_id: string; created_at: string; event_type: string; description: string | null; metadata?: unknown };
/** An add_cards_pending event that priced a package back: what it charged for it, and the whole payment */
export type PendingReturnShipping = { id: string; order_id: string; created_at: string; return_shipping_cents: unknown; total_cents: unknown };

const centsOf = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * The package back inside each add-cards payment, by event id (absent: none).
 * Cards added on a tier the order had no cards on yet paid for one more trip
 * back (app/api/orders/[orderNumber]/add-cards), which is shipping, not a taxed
 * sale. This site's webhook says so on its "cards_added" entry
 * (metadata.return_shipping_cents, next to stripe_session_id). The old site's
 * webhook writes no metadata, so its entries are matched to the add-cards
 * route's own record of the checkout (add_cards_pending, with the package's
 * price and the whole payment): same order, same amount, signed before it was
 * paid, the latest one not matched yet.
 */
export function addonReturnShipping(addons: readonly AddonPayment[], pendings: readonly PendingReturnShipping[]): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<string>();
  const byTime = <T extends { created_at: string; id: string }>(a: T, b: T) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  for (const e of [...addons].filter((a) => a.event_type === "cards_added").sort(byTime)) {
    const cents = addonCents(e.description);
    const meta = (e.metadata ?? null) as { stripe_session_id?: unknown; return_shipping_cents?: unknown } | null;
    if (typeof meta?.stripe_session_id === "string") {
      const ship = centsOf(meta.return_shipping_cents);
      if (ship) out.set(e.id, Math.min(ship, cents));
      continue;
    }
    const match = pendings
      .filter((p) => !used.has(p.id) && p.order_id === e.order_id && p.created_at <= e.created_at
        && centsOf(p.total_cents) === cents && (centsOf(p.return_shipping_cents) ?? 0) > 0)
      .sort(byTime)
      .pop();
    if (!match) continue;
    used.add(match.id);
    out.set(e.id, Math.min(centsOf(match.return_shipping_cents) ?? 0, cents));
  }
  return out;
}

/** Sales and refunds in a range. `kits: false` skips kit orders and their refunds. */
export async function loadReport(admin: SupabaseClient, range: Range, { kits: withKits = true } = {}): Promise<ReportData> {
  const from = range.start ? new Date(range.start.getTime() - PAYMENT_SLACK_MS).toISOString() : null;
  const to = range.end?.toISOString() ?? null;
  const eventsTo = range.end ? new Date(range.end.getTime() + PAYMENT_SLACK_MS).toISOString() : null;

  type PaidEvent = { id: string; order_id: string; created_at: string };
  type AddonEvent = PaidEvent & { event_type: "cards_added" | "tier_upgraded" | "payment_link_paid"; description: string | null; metadata: unknown };
  type LedgerRow = { id: string; amount_cents: number; status: string; refunded_at: string; order_id: string | null; shop_order_id: string | null; kind: string; shipping_cents?: number | null };
  const ledgerPage = (columns: string) => (a: number, b: number) => {
    let q = admin.from("refunds").select(columns).in("status", COUNTED_REFUNDS).neq("kind", "other");
    if (!withKits) q = q.not("kind", "in", "(kit,kit_club)");
    if (range.start) q = q.gte("refunded_at", range.start.toISOString());
    if (to) q = q.lt("refunded_at", to);
    return q.order("refunded_at", { ascending: true }).order("id", { ascending: true }).range(a, b) as unknown as Page<LedgerRow>;
  };
  const LEDGER_COLUMNS = "id, amount_cents, status, refunded_at, order_id, shop_order_id, kind";
  // Before supabase/migrations/20261129_refund_shipping_part.sql no refund has a shipping part
  const readLedger = () => fetchAll<LedgerRow>(ledgerPage(`${LEDGER_COLUMNS}, shipping_cents`)).catch((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    if (/column/i.test(message) && message.includes("shipping_cents")) return fetchAll<LedgerRow>(ledgerPage(LEDGER_COLUMNS));
    throw e;
  });

  const [orders, paidEvents, addonEvents, kits, ledger, showDropoffOrders, pendingShipping] = await Promise.all([
    fetchAll<ReportOrder>((a, b) => {
      let q = admin.from("orders").select(ORDER_COLUMNS).in("payment_status", PAID).neq("status", "awaiting_payment");
      if (from) q = q.gte("created_at", from);
      if (to) q = q.lt("created_at", to);
      return q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b) as unknown as Page<ReportOrder>;
    }),
    fetchAll<PaidEvent>((a, b) => {
      let q = admin.from("order_events").select("id, order_id, created_at").eq("event_type", "payment_received");
      if (from) q = q.gte("created_at", from);
      if (eventsTo) q = q.lt("created_at", eventsTo);
      return q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b);
    }),
    // Every add-on payment: each order's own figures include them
    fetchAll<AddonEvent>((a, b) => admin.from("order_events").select("id, order_id, created_at, event_type, description, metadata")
      .in("event_type", ["cards_added", "tier_upgraded", "payment_link_paid"])
      .order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b)),
    withKits
      ? fetchAll<ReportKit>((a, b) => {
          let q = admin.from("shop_orders").select(KIT_COLUMNS);
          if (range.start) q = q.gte("created_at", range.start.toISOString());
          if (to) q = q.lt("created_at", to);
          return q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b) as unknown as Page<ReportKit>;
        })
      : Promise.resolve([] as ReportKit[]),
    readLedger(),
    // Orders made from a show drop-off (as revenue_series leaves them out)
    fetchAll<{ id: string; order_id: string }>((a, b) => admin.from("show_dropoffs").select("id, order_id")
      .not("order_id", "is", null).order("id", { ascending: true }).range(a, b)),
    // Add-cards checkouts that included a package back (only those: the cards themselves aren't read)
    fetchAll<PendingReturnShipping>((a, b) => admin.from("order_events")
      .select("id, order_id, created_at, return_shipping_cents:metadata->return_shipping_cents, total_cents:metadata->total_cents")
      .eq("event_type", "add_cards_pending")
      .not("metadata->return_shipping_cents", "is", null)
      .order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b) as unknown as Page<PendingReturnShipping>),
  ]);
  const showDropoffOrderIds = new Set(showDropoffOrders.map((r) => r.order_id));

  // When each order was paid: its first payment event, else when it was created
  const paidAt = new Map<string, string>();
  for (const e of paidEvents) if (e.created_at && !paidAt.has(e.order_id)) paidAt.set(e.order_id, e.created_at);

  // Added cards and upgrades are taxed and carry no shipping, except the
  // package back that cards on a new tier paid for (addonReturnShipping)
  const addonShipping = addonReturnShipping(addonEvents, pendingShipping);
  const addonSubtotal = (cents: number, shipping: number) => Math.round((cents - shipping) / (1 + ADDON_TAX_RATE));
  const addonsByOrder = new Map<string, { cents: number; subtotal: number; repaid: number }>();
  for (const e of addonEvents) {
    const cents = addonCents(e.description);
    const sum = addonsByOrder.get(e.order_id) ?? { cents: 0, subtotal: 0, repaid: 0 };
    if (e.event_type === "payment_link_paid") {
      // The order paid again after a refund: in its total, not in its subtotal
      sum.repaid += cents;
    } else {
      sum.cents += cents;
      sum.subtotal += addonSubtotal(cents, addonShipping.get(e.id) ?? 0);
    }
    addonsByOrder.set(e.order_id, sum);
  }

  const orderById = new Map(orders.map((o) => [o.id, o]));
  const addonsInRange = addonEvents.filter((e) => e.order_id && inRange(e.created_at, range));
  const ledgerOrderIds = ledger.map((r) => r.order_id).filter((v): v is string => !!v);
  const missingOrders = [...addonsInRange.map((e) => e.order_id), ...ledgerOrderIds].filter((id) => !orderById.has(id));
  const kitById = new Map(kits.map((k) => [k.id, k]));
  const missingKits = ledger.map((r) => r.shop_order_id).filter((id): id is string => !!id && !kitById.has(id));
  const [extraOrders, extraKits] = await Promise.all([
    missingOrders.length ? byIds<ReportOrder>(admin, "orders", ORDER_COLUMNS, missingOrders) : Promise.resolve(new Map<string, ReportOrder>()),
    missingKits.length ? byIds<ReportKit>(admin, "shop_orders", KIT_COLUMNS, missingKits) : Promise.resolve(new Map<string, ReportKit>()),
  ]);
  for (const [id, o] of extraOrders) orderById.set(id, o);
  for (const [id, k] of extraKits) kitById.set(id, k);

  // Each order's tier key; orders without a tier are told apart by their service lines
  const untiered = [...orderById.values()].filter((o) => !o.restoration_tier).map((o) => o.id);
  type Line = { order_id: string; service_id: string | null; service_name: string | null };
  const lines = untiered.length ? await byOrderIds<Line>(admin, "order_services", "id, order_id, service_id, service_name", untiered) : [];
  const linesByOrder = new Map<string, Line[]>();
  for (const l of lines) {
    const list = linesByOrder.get(l.order_id);
    if (list) list.push(l);
    else linesByOrder.set(l.order_id, [l]);
  }
  for (const o of orderById.values()) {
    o.tier_key = o.restoration_tier === "prep_standard" ? "prep"
      : o.restoration_tier || untieredService(linesByOrder.get(o.id) ?? []);
    o.repaid_cents = addonsByOrder.get(o.id)?.repaid ?? 0;
  }

  // Orders with a refund that recorded its shipping part: their shipping and handling, from
  // what the customer signed at checkout (else the order's columns) and the packages back
  // added cards paid for, so the rest of such a refund is split across the other parts only
  const partOrders = [...new Set(ledger.filter((r) => typeof r.shipping_cents === "number" && r.order_id).map((r) => r.order_id as string))]
    .filter((id) => orderById.has(id));
  if (partOrders.length) {
    // Each order's master signatures, oldest first: the checkout's lines (never an add-cards one's)
    type Signed = { id: string; order_id: string; type: string; signed_at: string; card_snapshot: unknown };
    const signed = new Map<string, Signed[]>();
    for (const row of await byOrderIds<Signed>(admin, "signatures", "id, order_id, type, signed_at, card_snapshot", partOrders)) {
      if (row.type !== "master_terms") continue;
      signed.set(row.order_id, [...(signed.get(row.order_id) ?? []), row]);
    }
    const packages = new Map<string, number>();
    for (const e of addonEvents) {
      const ship = addonShipping.get(e.id);
      if (ship) packages.set(e.order_id, (packages.get(e.order_id) ?? 0) + ship);
    }
    for (const id of partOrders) {
      const o = orderById.get(id)!;
      const snaps = (signed.get(id) ?? []).sort((a, b) => a.signed_at.localeCompare(b.signed_at)).map((r) => r.card_snapshot);
      const charges = orderCharges(o, checkoutLines(snaps), packages.get(id) ?? 0);
      o.handling_cents = handlingCents(charges);
      o.handling_shipping_cents = shippingOnlyCents(charges);
    }
  }

  const sales: ServiceSale[] = [];
  for (const o of orders) {
    // A show drop-off order's own total isn't a sale; money added to it later is (below)
    if (showDropoffOrderIds.has(o.id)) continue;
    const at = paidAt.get(o.id) ?? o.created_at;
    if (!inRange(at, range)) continue;
    const addons = addonsByOrder.get(o.id);
    sales.push({
      type: "order",
      at,
      order: o,
      subtotal_cents: (o.subtotal_cents ?? 0) - (addons?.subtotal ?? 0),
      shipping_cents: o.shipping_cents ?? 0,
      total_cents: (o.total_cents ?? 0) - (addons?.cents ?? 0) - (addons?.repaid ?? 0),
      discount_cents: o.discount_cents ?? 0,
    });
  }
  for (const e of addonsInRange) {
    const o = orderById.get(e.order_id);
    // Only on orders that count as paid sales (as the dashboard joins them)
    if (!o || !PAID.includes(o.payment_status ?? "") || o.status === "awaiting_payment") continue;
    const cents = addonCents(e.description);
    if (e.event_type === "payment_link_paid") {
      // The same order bought again: its share of each of the order's parts
      const base = orderBaseTotal(o);
      sales.push({
        type: e.event_type, at: e.created_at, order: o, total_cents: cents,
        subtotal_cents: refundShare(cents, o.subtotal_cents, base),
        shipping_cents: refundShare(cents, o.shipping_cents, base),
        discount_cents: refundShare(cents, o.discount_cents, base),
      });
      continue;
    }
    const shipping = addonShipping.get(e.id) ?? 0;
    sales.push({ type: e.event_type, at: e.created_at, order: o, subtotal_cents: addonSubtotal(cents, shipping), shipping_cents: shipping, total_cents: cents, discount_cents: 0 });
  }
  sales.sort((a, b) => a.at.localeCompare(b.at));

  const refunds: ReportRefund[] = ledger.map((r) => {
    const kit = r.shop_order_id ? kitById.get(r.shop_order_id) ?? null : null;
    return {
      id: r.id,
      at: r.refunded_at,
      amount_cents: r.amount_cents,
      shipping_cents: typeof r.shipping_cents === "number" ? Math.min(Math.max(0, r.shipping_cents), r.amount_cents) : null,
      pending: r.status !== "succeeded",
      kind: r.shop_order_id || r.kind === "kit" || r.kind === "kit_club" ? "kit" : "service",
      order: r.order_id ? orderById.get(r.order_id) ?? null : null,
      kit,
    };
  });

  return { sales, kits, refunds };
}

/**
 * A refund's share of one part of its order (taxable subtotal, shipping, tax),
 * in proportion to the order's total: refunding half the total gives back half
 * of each part. Never more than the part itself.
 */
export function refundShare(amountCents: number, partCents: number | null | undefined, totalCents: number | null | undefined): number {
  const part = partCents ?? 0;
  const total = totalCents ?? 0;
  if (part <= 0 || total <= 0) return 0;
  return Math.min(part, Math.round((amountCents * part) / total));
}

/** The refund's shipping part is known, and so is its order's shipping and handling. */
const knownPart = (r: Pick<ReportRefund, "shipping_cents">, o: Pick<ReportOrder, "handling_cents">) =>
  typeof r.shipping_cents === "number" && typeof o.handling_cents === "number";

/**
 * A refund's share of one of its order's other parts (the subtotal, the
 * taxable subtotal, the tax). A refund that recorded its shipping part gives
 * back only the rest across those parts, in proportion to the order without
 * its shipping and handling: a refund "minus shipping & handling" of all the
 * rest gives back all of the subtotal and its tax, none of the shipping.
 * Otherwise its share of the whole order (refundShare), as before.
 */
export function refundPartShare(
  r: Pick<ReportRefund, "amount_cents" | "shipping_cents">,
  partCents: number | null | undefined,
  o: Pick<ReportOrder, "total_cents" | "repaid_cents" | "handling_cents">,
): number {
  const base = orderBaseTotal(o);
  if (!knownPart(r, o)) return refundShare(r.amount_cents, partCents, base);
  const rest = r.amount_cents - Math.min(r.shipping_cents as number, r.amount_cents);
  return refundShare(rest, partCents, base - (o.handling_cents as number));
}

/**
 * A refund's shipping, as the sales' shipping column counts it (the order's
 * shipping and packages back, not the signature fee or insurance): of the
 * shipping and handling it recorded, the shipping's share; else its share of
 * the order's shipping (refundShare). A full refund nets the shipping to 0.
 */
export function refundShippingShare(
  r: Pick<ReportRefund, "amount_cents" | "shipping_cents">,
  o: Pick<ReportOrder, "total_cents" | "repaid_cents" | "handling_cents" | "shipping_cents" | "handling_shipping_cents">,
): number {
  if (!knownPart(r, o)) return refundShare(r.amount_cents, o.shipping_cents, orderBaseTotal(o));
  const part = Math.min(r.shipping_cents as number, r.amount_cents);
  const shipping = o.handling_shipping_cents ?? o.shipping_cents ?? 0;
  return refundShare(part, shipping, o.handling_cents as number);
}

// ── Tier names ───────────────────────────────────────────────────────────────

/** An order's tier key (ReportOrder.tier_key) says PSA Prep. */
export const isPrepKey = (key: string | null | undefined) => key === "prep" || key === "prep_standard";

/**
 * Names for tier keys (ReportOrder.tier_key): tiers as the admin has named them
 * (restoration_settings, via getLiveTiers), plus PSA Prep, "Mixed tiers" and
 * "Restoration (no tier)" for orders without one tier.
 */
export async function tierNames(): Promise<(key: string | null | undefined) => string> {
  const names = new Map<string, string>((await getLiveTiers()).map((t) => [t.id, t.name]));
  names.set("prep", "PSA Prep");
  names.set("prep_standard", "PSA Prep");
  names.set("mixed", "Mixed tiers");
  names.set("no_tier", "Restoration (no tier)");
  return (key) => (key ? names.get(key) ?? key : "Restoration (no tier)");
}
