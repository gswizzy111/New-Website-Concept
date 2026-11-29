import type { SupabaseClient } from "@supabase/supabase-js";
import { addonReturnShipping, type PendingReturnShipping } from "@/lib/sales-report";
import { isMissingColumnError } from "@/lib/return-shipping";
import { ORDER_STATUSES } from "@/lib/constants";
import { orderLabel } from "@/lib/card-inquiries";
import {
  PREP_ADD_ON_DEFAULTS, cardRefundAmounts, checkoutLines, handlingCents, handlingRefundedEstimate, orderCharges,
  type CardRefundAmount, type ChargeOrder, type RefundCardRow, type RefundFacts,
} from "@/lib/refund-options";

/**
 * What the "Refund or cancel" panel and the refund routes need to know about
 * an order (lib/refund-options.ts counts with it): what it charged for
 * shipping and handling, what has gone back, and each card's price. Read the
 * same way for the page and for the refund itself, so the amount the admin
 * confirms is the amount refunded.
 */

export type RefundFactsOrder = ChargeOrder & {
  id: string;
  total_cents: number | null;
  refunded_cents: number | null;
};

type HistoryEvent = { id: string; order_id: string; created_at: string; event_type: string; description: string | null; metadata?: unknown };

const LIVE = ["succeeded", "pending", "requires_action"];

/** The refund ledger's live refunds for an order, with the shipping part each recorded (null before the column exists). */
export async function ledgerRefundsOf(admin: SupabaseClient, orderId: string): Promise<{ stripe_refund_id: string | null; amount_cents: number; card_id: string | null; shipping_cents: number | null }[]> {
  const read = (columns: string) => admin.from("refunds").select(columns).eq("order_id", orderId).in("status", LIVE);
  let res = await read("stripe_refund_id, amount_cents, card_id, shipping_cents");
  // Before supabase/migrations/20261129_refund_shipping_part.sql: no refund recorded its shipping part
  if (res.error && isMissingColumnError(res.error, "shipping_cents")) res = await read("stripe_refund_id, amount_cents, card_id");
  if (res.error) throw new Error(`refund ledger: ${res.error.message}`);
  return ((res.data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    stripe_refund_id: (r.stripe_refund_id as string | null) ?? null,
    amount_cents: (r.amount_cents as number | null) ?? 0,
    card_id: (r.card_id as string | null) ?? null,
    shipping_cents: typeof r.shipping_cents === "number" ? r.shipping_cents : null,
  }));
}

/** The packages back the order's added cards paid for (cards_added entries; the old site's through add_cards_pending). */
export function addedPackagesCents(events: readonly HistoryEvent[]): number {
  const addons = events.filter((e) => e.event_type === "cards_added");
  if (!addons.length) return 0;
  const pendings: PendingReturnShipping[] = events.filter((e) => e.event_type === "add_cards_pending").map((e) => {
    const m = (e.metadata ?? null) as { return_shipping_cents?: unknown; total_cents?: unknown } | null;
    return { id: e.id, order_id: e.order_id, created_at: e.created_at, return_shipping_cents: m?.return_shipping_cents, total_cents: m?.total_cents };
  });
  return [...addonReturnShipping(addons, pendings).values()].reduce((s, c) => s + c, 0);
}

/** Every master signature's card_snapshot on the order, oldest first (the checkout's, then any add-cards ones). */
export async function signedSnapshots(admin: SupabaseClient, orderId: string): Promise<unknown[]> {
  const { data, error } = await admin.from("signatures").select("card_snapshot, signed_at").eq("order_id", orderId).eq("type", "master_terms")
    .order("signed_at", { ascending: true });
  if (error) throw new Error(`signatures: ${error.message}`);
  return (data ?? []).map((r) => r.card_snapshot);
}

/**
 * The order's refund facts. `events`: the order's history when the caller has
 * it (the order page reads all of it). `exclude`: Stripe refunds left out of
 * what was refunded before (a retried request's own earlier refunds), with
 * `refundedCents` then the refunded-before figure the refund engine worked out.
 */
export async function loadRefundFacts(
  admin: SupabaseClient,
  order: RefundFactsOrder,
  opts: { events?: readonly HistoryEvent[]; exclude?: ReadonlySet<string>; refundedCents?: number; snapshots?: readonly unknown[] } = {},
): Promise<RefundFacts> {
  const [events, snapshots, ledger] = await Promise.all([
    opts.events
      ? Promise.resolve(opts.events)
      : admin.from("order_events").select("id, order_id, created_at, event_type, description, metadata")
        .eq("order_id", order.id).in("event_type", ["cards_added", "add_cards_pending"])
        .then(({ data, error }) => {
          if (error) throw new Error(`order history: ${error.message}`);
          return (data ?? []) as HistoryEvent[];
        }),
    // What the customer signed at the order's checkout: its lines hold the exact tip, signature fee and insurance
    opts.snapshots ? Promise.resolve(opts.snapshots) : signedSnapshots(admin, order.id),
    ledgerRefundsOf(admin, order.id),
  ]);
  const charges = orderCharges(order, checkoutLines(snapshots), addedPackagesCents(events));
  const rows = ledger.filter((r) => !(r.stripe_refund_id && opts.exclude?.has(r.stripe_refund_id)));
  const ledgerCents = rows.reduce((s, r) => s + r.amount_cents, 0);
  const refunded = opts.refundedCents ?? Math.max(order.refunded_cents ?? 0, ledgerCents);
  const paid = Math.max(0, order.total_cents ?? 0);
  return {
    paidCents: paid,
    refundedCents: refunded,
    charges,
    // Refunds the ledger lacks (made before it existed) count in proportion
    handlingRefundedCents: handlingRefundedEstimate(rows, Math.max(0, refunded - ledgerCents), paid, handlingCents(charges)),
  };
}

const CARD_COLUMNS = "id, card_name, status, tier, service_price_cents, discount_cents, tax_cents, slab_removal_selected, pregrade_selected, refunded_cents, cleaning_started_at, created_at";

type SignedCard = { card_name?: unknown; services?: { name?: unknown; cents?: unknown }[] };

/**
 * The slab removal and pregrade each card was signed for, from the order's
 * master signatures (the checkout's cards, then each add-cards checkout's),
 * matched to the order's cards by name, oldest first.
 */
export function signedAddOns(snapshots: readonly unknown[], cards: readonly (RefundCardRow & { created_at?: string | null })[]): Map<string, { slabCents?: number; pregradeCents?: number }> {
  const out = new Map<string, { slabCents?: number; pregradeCents?: number }>();
  const pool = [...cards].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
  const used = new Set<string>();
  const cents = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);
  for (const snap of snapshots) {
    const signedCards = (snap as { cards?: unknown } | null)?.cards;
    if (!Array.isArray(signedCards)) continue;
    for (const sc of signedCards as SignedCard[]) {
      const name = typeof sc.card_name === "string" ? sc.card_name.trim() : "";
      const match = pool.find((c) => !used.has(c.id) && (c.card_name ?? "").trim() === name);
      if (!match) continue;
      used.add(match.id);
      const lines = Array.isArray(sc.services) ? sc.services : [];
      const sum = (test: (n: string) => boolean) => lines.reduce((s, l) => (typeof l.name === "string" && test(l.name) ? s + cents(l.cents) : s), 0);
      const slab = sum((n) => n.startsWith("Slab removal"));
      const pregrade = sum((n) => n === "Pregrade" || n === "Pre-Grade Assessment");
      out.set(match.id, { ...(slab > 0 ? { slabCents: slab } : {}), ...(pregrade > 0 ? { pregradeCents: pregrade } : {}) });
    }
  }
  return out;
}

/** PSA Prep's add-on prices now (store_config, as app/api/prep/checkout reads them). */
async function prepAddOnPrices(admin: SupabaseClient): Promise<{ slabCents: number; pregradeCents: number }> {
  const { data, error } = await admin.from("store_config").select("key, value").in("key", ["prep_pre_grade_price_cents", "prep_slab_crack_price_cents"]);
  if (error) return PREP_ADD_ON_DEFAULTS;
  const map = Object.fromEntries((data ?? []).map((r) => [r.key as string, r.value as string]));
  const n = (v: string | undefined, d: number) => (v != null && /^\d+$/.test(String(v)) ? parseInt(String(v), 10) : d);
  return { slabCents: n(map.prep_slab_crack_price_cents, PREP_ADD_ON_DEFAULTS.slabCents), pregradeCents: n(map.prep_pre_grade_price_cents, PREP_ADD_ON_DEFAULTS.pregradeCents) };
}

/**
 * Each card's whole price and what's left of it (lib/refund-options.ts
 * cardRefundAmounts). `patch`: figures to use instead of a card's saved ones
 * (a retried card refund is judged as before its earlier try).
 */
export async function loadCardAmounts(
  admin: SupabaseClient,
  order: { id: string; restoration_tier?: string | null; subtotal_cents?: number | null; discount_cents?: number | null; discount_percent?: number | null },
  given?: {
    cards?: readonly RefundCardRow[];
    services?: readonly { service_id?: string | null; price_cents?: number | null; quantity?: number | null }[];
    snapshots?: readonly unknown[];
    patch?: Record<string, Partial<RefundCardRow>>;
  },
): Promise<CardRefundAmount[]> {
  const prep = order.restoration_tier === "prep" || order.restoration_tier === "prep_standard";
  const [cards, services, snapshots, prepPrices] = await Promise.all([
    given?.cards
      ? Promise.resolve(given.cards)
      : admin.from("cards").select(CARD_COLUMNS).eq("order_id", order.id).order("id").then(({ data, error }) => {
        if (error) throw new Error(`cards: ${error.message}`);
        return (data ?? []) as unknown as RefundCardRow[];
      }),
    given?.services
      ? Promise.resolve(given.services)
      : admin.from("order_services").select("service_id, price_cents, quantity").eq("order_id", order.id).then(({ data, error }) => {
        if (error) throw new Error(`service lines: ${error.message}`);
        return data ?? [];
      }),
    given?.snapshots ? Promise.resolve(given.snapshots) : signedSnapshots(admin, order.id),
    prep ? prepAddOnPrices(admin) : Promise.resolve(undefined),
  ]);
  const rows = given?.patch ? cards.map((c) => ({ ...c, ...(given.patch?.[c.id] ?? {}) })) : cards;
  return cardRefundAmounts(rows, order, services, { signed: signedAddOns(snapshots, cards), prep: prepPrices });
}

/** What the panel shows for an order: everything but where it posts (components/admin-ui/refund-panel.tsx). */
export type RefundPanelData = {
  orderLabel: string;
  status: string;
  statusLabel: string;
  paymentStatus: string | null;
  customerEmail: string | null;
  facts: RefundFacts;
  shippingLabel: string;
  cards: CardRefundAmount[];
  canRefund: boolean;
  noRefundReason: string | null;
};

export type RefundPanelOrder = RefundFactsOrder & {
  order_number: string | number | null;
  status: string;
  payment_status: string | null;
  customer_email: string | null;
  stripe_session_id?: string | null;
  restoration_tier?: string | null;
  subtotal_cents?: number | null;
  discount_cents?: number | null;
  discount_percent?: number | null;
  return_shipments_charged?: number | null;
};

/** The order's shipping line, as the panel names it. */
export function shippingLineLabel(order: Pick<RefundPanelOrder, "inbound_method" | "return_shipments_charged">): string {
  const packages = (order.return_shipments_charged ?? 1) > 1 ? ` (${order.return_shipments_charged} packages back)` : "";
  if (order.inbound_method === "buy_label") return `Prepaid shipping label, to us and back${packages}`;
  if (order.inbound_method === "self_ship") return `Return shipping${packages}`;
  return `Shipping${packages}`;
}

export async function loadRefundPanel(
  admin: SupabaseClient,
  order: RefundPanelOrder,
  given: { events?: readonly HistoryEvent[]; cards?: readonly RefundCardRow[]; services?: readonly { service_id?: string | null; price_cents?: number | null; quantity?: number | null }[] } = {},
): Promise<RefundPanelData> {
  const snapshots = await signedSnapshots(admin, order.id);
  const [facts, cards] = await Promise.all([
    loadRefundFacts(admin, order, { events: given.events, snapshots }),
    loadCardAmounts(admin, order, { cards: given.cards, services: given.services, snapshots }),
  ]);
  const paid = order.payment_status === "paid" || order.payment_status === "partially_refunded";
  const viaStripe = !!order.stripe_session_id;
  return {
    orderLabel: orderLabel(order.order_number),
    status: order.status,
    statusLabel: ORDER_STATUSES[order.status as keyof typeof ORDER_STATUSES]?.label ?? order.status,
    paymentStatus: order.payment_status,
    customerEmail: order.customer_email?.trim() || null,
    facts,
    shippingLabel: shippingLineLabel(order),
    cards,
    canRefund: paid && viaStripe,
    noRefundReason: paid && !viaStripe
      ? "Paid outside Stripe (a show drop-off, or an order entered by hand): give money back the way it was paid. You can still cancel the order here."
      : null,
  };
}
