import type { SupabaseClient } from "@supabase/supabase-js";
import { addonCents, addonReturnShipping, type PendingReturnShipping } from "@/lib/sales-report";
import { RESTORATION_TIERS, applyDbOverride, getCardPriceCents, type RestorationTier, type TierDbOverride } from "@/lib/restoration-tiers";
import { INSTAGRAM_FEATURE_CENTS } from "@/lib/order-totals";
import { isMissingColumnError } from "@/lib/return-shipping";
import { ORDER_STATUSES } from "@/lib/constants";
import { orderLabel } from "@/lib/card-inquiries";
import {
  PREP_ADD_ON_DEFAULTS, cardRefundAmounts, checkoutLines, handlingCents, handlingRefundedEstimate, orderCharges,
  type CardMoney, type CardRefundAmount, type ChargeOrder, type RefundCardRow, type RefundFacts,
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

/** The order's history entries about money paid later: added cards (and their checkouts), payment links. */
export async function moneyEvents(admin: SupabaseClient, orderId: string): Promise<HistoryEvent[]> {
  const { data, error } = await admin.from("order_events").select("id, order_id, created_at, event_type, description, metadata")
    .eq("order_id", orderId).in("event_type", ["cards_added", "add_cards_pending", "payment_link_paid"]);
  if (error) throw new Error(`order history: ${error.message}`);
  return (data ?? []) as HistoryEvent[];
}

/** What payment links brought back to the order after a refund: in its total, not more of what it bought. */
export function repaidCents(events: readonly HistoryEvent[]): number {
  return events.filter((e) => e.event_type === "payment_link_paid").reduce((s, e) => {
    const m = (e.metadata ?? null) as { amount_cents?: unknown } | null;
    return s + (typeof m?.amount_cents === "number" && m.amount_cents > 0 ? m.amount_cents : addonCents(e.description));
  }, 0);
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
    opts.events ? Promise.resolve(opts.events) : moneyEvents(admin, order.id),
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

const CARD_COLUMNS = "id, card_name, status, tier, estimated_value_cents, service_price_cents, discount_cents, tax_cents, slab_removal_selected, pregrade_selected, refunded_cents, cleaning_started_at, created_at";

type SignedCard = { card_name?: unknown; services?: { name?: unknown; cents?: unknown }[] };
export type SignedCardPrices = { feeCents?: number; slabCents?: number; pregradeCents?: number };

/**
 * What each card was signed for, from the order's master signatures (the
 * checkout's cards, then each add-cards checkout's), matched to the order's
 * cards by name, oldest first: its fee (the service line) and its slab
 * removal and pregrade.
 */
export function signedAddOns(snapshots: readonly unknown[], cards: readonly RefundCardRow[]): Map<string, SignedCardPrices> {
  const out = new Map<string, SignedCardPrices>();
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
      const isSlab = (n: string) => n.startsWith("Slab removal");
      const isPregrade = (n: string) => n === "Pregrade" || n === "Pre-Grade Assessment";
      const slab = sum(isSlab);
      const pregrade = sum(isPregrade);
      const fee = sum((n) => !isSlab(n) && !isPregrade(n));
      out.set(match.id, { ...(fee > 0 ? { feeCents: fee } : {}), ...(slab > 0 ? { slabCents: slab } : {}), ...(pregrade > 0 ? { pregradeCents: pregrade } : {}) });
    }
  }
  return out;
}

/**
 * One slab removal's and one pregrade's price as the customer signed for them
 * on the order: any card's own line, else the checkout's "Pregrade x N" line.
 */
export function signedUnits(snapshots: readonly unknown[], signed: ReadonlyMap<string, SignedCardPrices>): { slabCents?: number; pregradeCents?: number } {
  const per = [...signed.values()];
  const slab = per.find((p) => p.slabCents)?.slabCents;
  let pregrade = per.find((p) => p.pregradeCents)?.pregradeCents;
  if (!pregrade) {
    for (const l of checkoutLines(snapshots) ?? []) {
      const n = typeof l.name === "string" ? parseInt(/^Pregrade x (\d+)$/.exec(l.name)?.[1] ?? "", 10) : NaN;
      if (Number.isInteger(n) && n > 0 && typeof l.cents === "number" && l.cents > 0) { pregrade = Math.round(l.cents / n); break; }
    }
  }
  return { ...(slab ? { slabCents: slab } : {}), ...(pregrade ? { pregradeCents: pregrade } : {}) };
}

type PrepPrices = { standardCents: number; slabCents: number; pregradeCents: number };

/** PSA Prep's prices now (store_config, as app/api/prep/checkout reads them). */
async function prepPrices(admin: SupabaseClient): Promise<PrepPrices> {
  const fallback = { standardCents: 2500, ...PREP_ADD_ON_DEFAULTS };
  const { data, error } = await admin.from("store_config").select("key, value").in("key", ["prep_standard_price_cents", "prep_pre_grade_price_cents", "prep_slab_crack_price_cents"]);
  if (error) return fallback;
  const map = Object.fromEntries((data ?? []).map((r) => [r.key as string, r.value as string]));
  const n = (v: string | undefined, d: number) => (v != null && /^\d+$/.test(String(v)) ? parseInt(String(v), 10) : d);
  return {
    standardCents: n(map.prep_standard_price_cents, fallback.standardCents),
    slabCents: n(map.prep_slab_crack_price_cents, fallback.slabCents),
    pregradeCents: n(map.prep_pre_grade_price_cents, fallback.pregradeCents),
  };
}

/** The restoration tiers at the admin's prices (restoration_settings, as getLiveTiers reads them; the defaults when unreadable). */
async function liveTiers(admin: SupabaseClient): Promise<Map<string, RestorationTier>> {
  const { data, error } = await admin.from("restoration_settings")
    .select("tier, display_name, price_cents, pricing_rate, min_card_value_cents, turnaround_min_days, turnaround_max_days, description, includes_notes, includes_video, badge");
  const rows = new Map(((error ? [] : data) ?? []).map((r) => [r.tier as string, r as unknown as TierDbOverride]));
  return new Map(Object.entries(RESTORATION_TIERS).map(([id, tier]) => {
    const t = applyDbOverride(tier, rows.get(id));
    return [id, { ...t, pricing_rate: t.pricing_rate != null ? Number(t.pricing_rate) : t.pricing_rate }];
  }));
}

/** A card's price at today's prices: its tier's (by its declared value), PSA Prep's ($1,500 and up: 2% of value), or null. */
export function tierPriceOf(card: RefundCardRow, orderTier: string | null | undefined, tiers: ReadonlyMap<string, RestorationTier>, prep: PrepPrices): number | null {
  const tier = card.tier ?? orderTier ?? null;
  const value = Math.max(0, card.estimated_value_cents ?? 0);
  if (tier === "prep" || tier === "prep_standard") return value >= 150000 ? Math.round(value * 0.02) : prep.standardCents;
  const t = tier ? tiers.get(tier) : undefined;
  return t ? getCardPriceCents(t, value) || null : null;
}

export type CardAmountsOrder = RefundFactsOrder & {
  slab_crack_count?: number | null;
  restoration_tier?: string | null;
  subtotal_cents?: number | null;
  discount_cents?: number | null;
  discount_percent?: number | null;
  payment_status?: string | null;
  instagram_feature?: boolean | null;
};

/**
 * What the order paid for its cards (lib/refund-options.ts CardMoney): what
 * it was paid, less payment links' repayments, shipping and handling, the tip
 * and the Instagram feature. And each add-cards payment whose cards are
 * known (the cards saved, as many as it added, in the minutes before its
 * history entry): that payment less its package back.
 */
export function cardMoney(
  order: CardAmountsOrder,
  facts: RefundFacts,
  events: readonly HistoryEvent[],
  cards: readonly RefundCardRow[],
  services: readonly { service_id?: string | null; price_cents?: number | null; quantity?: number | null }[],
): CardMoney {
  const instagram = order.instagram_feature
    ? services.find((l) => l.service_id === "instagram_feature")?.price_cents ?? INSTAGRAM_FEATURE_CENTS
    : 0;
  const cardsCents = facts.paidCents - repaidCents(events) - handlingCents(facts.charges) - facts.charges.tipCents - instagram;
  const addons = events.filter((e) => e.event_type === "cards_added");
  const pendings: PendingReturnShipping[] = events.filter((e) => e.event_type === "add_cards_pending").map((e) => {
    const m = (e.metadata ?? null) as { return_shipping_cents?: unknown; total_cents?: unknown } | null;
    return { id: e.id, order_id: e.order_id, created_at: e.created_at, return_shipping_cents: m?.return_shipping_cents, total_cents: m?.total_cents };
  });
  const packages = addons.length ? addonReturnShipping(addons, pendings) : new Map<string, number>();
  const groups: { cardIds: string[]; cardsCents: number }[] = [];
  const taken = new Set<string>();
  for (const e of addons) {
    const n = parseInt(/added (\d+) card/.exec(e.description ?? "")?.[1] ?? "", 10);
    const at = Date.parse(e.created_at);
    if (!Number.isInteger(n) || n <= 0 || Number.isNaN(at)) continue;
    const near = cards.filter((c) => {
      const t = Date.parse(c.created_at ?? "");
      return !taken.has(c.id) && !Number.isNaN(t) && t >= at - 15 * 60_000 && t <= at + 2 * 60_000;
    });
    if (near.length !== n) continue;
    near.forEach((c) => taken.add(c.id));
    groups.push({ cardIds: near.map((c) => c.id), cardsCents: Math.max(0, addonCents(e.description) - (packages.get(e.id) ?? 0)) });
  }
  return { cardsCents: Math.max(0, cardsCents), groups };
}

/**
 * What the customer paid for each card and what's left of it (lib/refund-options.ts
 * cardRefundAmounts). `patch`: figures to use instead of a card's saved ones
 * (a retried card refund is judged as before its earlier try).
 */
export async function loadCardAmounts(
  admin: SupabaseClient,
  order: CardAmountsOrder,
  given?: {
    cards?: readonly RefundCardRow[];
    services?: readonly { service_id?: string | null; price_cents?: number | null; quantity?: number | null }[];
    snapshots?: readonly unknown[];
    events?: readonly HistoryEvent[];
    facts?: RefundFacts;
    patch?: Record<string, Partial<RefundCardRow>>;
  },
): Promise<CardRefundAmount[]> {
  const [cards, services, snapshots, events, prep, tiers] = await Promise.all([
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
    given?.events ? Promise.resolve(given.events) : moneyEvents(admin, order.id),
    prepPrices(admin),
    liveTiers(admin),
  ]);
  const facts = given?.facts ?? await loadRefundFacts(admin, order, { events, snapshots });
  const rows = given?.patch ? cards.map((c) => ({ ...c, ...(given.patch?.[c.id] ?? {}) })) : cards;
  const signed = signedAddOns(snapshots, cards);
  const paid = ["paid", "refunded", "partially_refunded"].includes(order.payment_status ?? "paid");
  return cardRefundAmounts(rows, order, services, {
    signed,
    prep: { slabCents: prep.slabCents, pregradeCents: prep.pregradeCents },
    units: signedUnits(snapshots, signed),
    signedFees: new Map([...signed].flatMap(([id, p]) => (p.feeCents ? [[id, p.feeCents] as const] : []))),
    tierPrice: (c) => tierPriceOf(c, order.restoration_tier, tiers, prep),
    money: cardMoney(order, facts, events, cards, services),
    nothingPaid: !paid,
  });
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

export type RefundPanelOrder = CardAmountsOrder & {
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
  if (order.inbound_method === "self_ship" || order.inbound_method === "dropoff_appt") return `Return shipping${packages}`;
  return `Shipping${packages}`;
}

export async function loadRefundPanel(
  admin: SupabaseClient,
  order: RefundPanelOrder,
  given: { events?: readonly HistoryEvent[]; cards?: readonly RefundCardRow[]; services?: readonly { service_id?: string | null; price_cents?: number | null; quantity?: number | null }[] } = {},
): Promise<RefundPanelData> {
  const [snapshots, events] = await Promise.all([
    signedSnapshots(admin, order.id),
    given.events ? Promise.resolve(given.events) : moneyEvents(admin, order.id),
  ]);
  const facts = await loadRefundFacts(admin, order, { events, snapshots });
  const cards = await loadCardAmounts(admin, order, { cards: given.cards, services: given.services, snapshots, events, facts });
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
      ? "No refund can go through Stripe here: this order wasn't paid through Stripe (a show drop-off, or an order entered by hand). Give money back the way it was paid. You can still cancel the order here."
      : null,
  };
}
