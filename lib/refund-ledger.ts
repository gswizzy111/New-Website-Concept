import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stripe } from "@/lib/stripe";
import { isMissingColumnError } from "@/lib/return-shipping";

/**
 * The refund ledger (table `refunds`): one row per Stripe refund, dated when
 * the money went back, linked to its order or kit order. Dashboard refund
 * figures read only this. Rows come from the admin refund routes as they
 * refund, and from syncRefunds(), which also picks up refunds made in the
 * Stripe Dashboard and pending refunds that later succeed or fail.
 */

export type RefundKind = "restoration" | "prep" | "kit" | "kit_club" | "other" | "unmatched";
type Link = { order_id: string | null; shop_order_id: string | null; card_id: string | null; kind: RefundKind; match_method: string };

const SYNC_KEY = "refunds_synced_at";
// When a sync last started, successful or not: the throttle counts from this, so a
// refund that keeps failing doesn't make every page load run a full sync
const ATTEMPT_KEY = "refunds_sync_attempted_at";
// Each sync re-reads this far back: a refund can still fail up to 30 days after it
// posts, and unchanged refunds are skipped, so the overlap costs only list pages
const OVERLAP_SECONDS = 35 * 86_400;

type StripeOpts = { timeout?: number; maxNetworkRetries?: number };

const id = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id ?? null);

async function orderLink(admin: SupabaseClient, orderId: string, method: string, cardId: string | null = null): Promise<Link | null> {
  const { data } = await admin.from("orders").select("id, restoration_tier").eq("id", orderId).maybeSingle();
  if (!data) return null;
  const kind: RefundKind = data.restoration_tier === "prep" || data.restoration_tier === "prep_standard" ? "prep" : "restoration";
  return { order_id: data.id, shop_order_id: null, card_id: cardId, kind, match_method: method };
}

async function shopLink(admin: SupabaseClient, column: "id" | "stripe_session_id", value: string, method: string): Promise<Link | null> {
  const { data } = await admin.from("shop_orders").select("id").eq(column, value).maybeSingle();
  return data ? { order_id: null, shop_order_id: data.id, card_id: null, kind: "kit", match_method: method } : null;
}

/** Which order a Stripe refund belongs to. */
export async function matchRefund(admin: SupabaseClient, r: Stripe.Refund, opts: StripeOpts = {}): Promise<Link> {
  const m = r.metadata ?? {};
  // 1. Refunds made from the admin pages carry the order in their metadata
  if (m.card_id) {
    const { data: card } = await admin.from("cards").select("id, order_id").eq("id", m.card_id).maybeSingle();
    const link = card && (await orderLink(admin, card.order_id, "metadata", card.id));
    if (link) return link;
  }
  if (m.order_id) {
    const link = await orderLink(admin, m.order_id, "metadata");
    if (link) return link;
  }
  if (m.shop_order_id) {
    const link = await shopLink(admin, "id", m.shop_order_id, "metadata");
    if (link) return link;
  }
  const pi = id(r.payment_intent);
  if (pi) {
    // 2. Orders that stored their payment intent
    const { data: byPi } = await admin.from("orders").select("id").eq("stripe_payment_intent_id", pi).maybeSingle();
    if (byPi) return (await orderLink(admin, byPi.id, "payment_intent"))!;
    // 3. The Checkout session that took the payment (add-cards and upgrade sessions name their order)
    const sessions = await stripe.checkout.sessions.list({ payment_intent: pi, limit: 1 }, opts);
    const s = sessions.data[0];
    if (s) {
      if (s.metadata?.order_id) {
        const link = await orderLink(admin, s.metadata.order_id, "checkout_session");
        if (link) return link;
      }
      const { data: bySession } = await admin.from("orders").select("id").eq("stripe_session_id", s.id).maybeSingle();
      if (bySession) return (await orderLink(admin, bySession.id, "checkout_session"))!;
      const kit = await shopLink(admin, "stripe_session_id", s.id, "checkout_session");
      if (kit) return kit;
      // Gift card purchases have no order
      if (s.metadata?.type === "gift_card") return { order_id: null, shop_order_id: null, card_id: null, kind: "other", match_method: "checkout_session" };
    }
    // 4. A Kit Club invoice
    const payments = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: pi }, limit: 1 }, opts);
    const invoice = id(payments.data[0]?.invoice as string | { id: string } | undefined);
    if (invoice) {
      const kit = await shopLink(admin, "stripe_session_id", invoice, "invoice");
      return kit ?? { order_id: null, shop_order_id: null, card_id: null, kind: "kit_club", match_method: "invoice" };
    }
  }
  return { order_id: null, shop_order_id: null, card_id: null, kind: "unmatched", match_method: "none" };
}

/**
 * The shipping and handling inside a refund, as the site stamped it on the
 * Stripe refund (metadata.shipping_cents, lib/refunds.ts): 0 for a refund
 * "minus shipping & handling" and for a card's refund. Null when it wasn't
 * stamped (a refund made in the Stripe Dashboard, or before): the reports
 * then split it across the order's parts in proportion.
 */
export function shippingPartOf(r: Pick<Stripe.Refund, "amount" | "metadata">): number | null {
  const v = r.metadata?.shipping_cents;
  if (typeof v !== "string" || !/^\d{1,9}$/.test(v)) return null;
  return Math.min(parseInt(v, 10), r.amount);
}

function ledgerRow(r: Stripe.Refund) {
  const shipping = shippingPartOf(r);
  return {
    source: "stripe",
    stripe_refund_id: r.id,
    stripe_charge_id: id(r.charge),
    stripe_payment_intent_id: id(r.payment_intent),
    amount_cents: r.amount,
    currency: r.currency,
    status: r.status ?? "pending",
    refunded_at: new Date(r.created * 1000).toISOString(),
    reason: r.metadata?.admin_reason || r.reason || null,
    synced_at: new Date().toISOString(),
    // Only when stamped, so a sync never blanks one the site saved
    ...(shipping != null ? { shipping_cents: shipping } : {}),
  };
}

/**
 * Upsert a ledger row; before supabase/migrations/20261129_refund_shipping_part.sql
 * (no refunds.shipping_cents yet) it is saved without its shipping part.
 */
async function upsertLedger(admin: SupabaseClient, row: Record<string, unknown>) {
  const first = await admin.from("refunds").upsert(row, { onConflict: "stripe_refund_id" });
  if (!first.error || !("shipping_cents" in row) || !isMissingColumnError(first.error, "shipping_cents")) return first;
  const rest = { ...row };
  delete rest.shipping_cents;
  return admin.from("refunds").upsert(rest, { onConflict: "stripe_refund_id" });
}

/** Save a refund the site just made (the link is known), with who made it. */
export async function recordRefund(
  admin: SupabaseClient,
  r: Stripe.Refund,
  link: { orderId?: string; shopOrderId?: string; cardId?: string; kind: RefundKind },
  createdBy?: string | null,
) {
  const { error } = await upsertLedger(admin, {
    ...ledgerRow(r),
    order_id: link.orderId ?? null,
    shop_order_id: link.shopOrderId ?? null,
    card_id: link.cardId ?? null,
    kind: link.kind,
    match_method: "admin_route",
    created_by: createdBy ?? null,
  });
  if (error) console.error("[refund ledger] could not record", r.id, error.message);
}

/** Save or update one Stripe refund, matching it to an order the first time. */
export async function upsertStripeRefund(admin: SupabaseClient, r: Stripe.Refund, opts: StripeOpts = {}) {
  const { data: existing, error: readError } = await admin.from("refunds").select("kind").eq("stripe_refund_id", r.id).maybeSingle();
  if (readError) throw new Error(`refund ${r.id}: ${readError.message}`);
  // A known refund keeps its match (order, card, method); `kind` is sent again because an
  // upsert is an INSERT first, and kind is NOT NULL (without it every update failed)
  const link = existing && existing.kind !== "unmatched" ? { kind: existing.kind as RefundKind } : await matchRefund(admin, r, opts);
  const { error } = await upsertLedger(admin, { ...ledgerRow(r), ...link });
  if (error) throw new Error(`refund ${r.id}: ${error.message}`);
}

/**
 * Bring the ledger up to date with Stripe: refunds created since the last
 * sync (with an overlap), and every refund still pending. Starts at most once
 * per `minIntervalMs`, counted from the last start whether or not it finished;
 * stops after `budgetMs` and finishes on a later call. Each
 * Stripe request gives up after `requestTimeoutMs`, without retries. A refund
 * that can't be saved doesn't stop the others; the sync then throws at the end
 * and doesn't move its start time, so the next run tries that refund again.
 */
export async function syncRefunds(
  admin: SupabaseClient,
  { minIntervalMs = 60_000, budgetMs = 4_000, requestTimeoutMs = 3_000 } = {},
) {
  const opts: StripeOpts = { timeout: requestTimeoutMs, maxNetworkRetries: 0 };
  const overBudget = () => Date.now() - started > budgetMs;
  const started = Date.now();
  const { data: state, error: stateError } = await admin.from("metrics_settings").select("key, value_ts").in("key", [SYNC_KEY, ATTEMPT_KEY]);
  if (stateError) throw new Error(`sync state: ${stateError.message}`);
  const at = (key: string) => {
    const v = (state ?? []).find((s) => s.key === key)?.value_ts;
    return v ? new Date(v).getTime() : 0;
  };
  const last = at(SYNC_KEY);
  if (started - Math.max(last, at(ATTEMPT_KEY)) < minIntervalMs) return { synced: 0, skipped: true };
  const { error: attemptError } = await admin.from("metrics_settings")
    .upsert({ key: ATTEMPT_KEY, value_ts: new Date(started).toISOString(), updated_at: new Date().toISOString() });
  if (attemptError) console.error("[refund ledger] could not save the sync start:", attemptError.message);

  const failures: string[] = [];
  const save = async (refundId: string, load: () => Promise<Stripe.Refund>) => {
    try {
      await upsertStripeRefund(admin, await load(), opts);
      return true;
    } catch (e) {
      failures.push(e instanceof Error ? e.message : `refund ${refundId}: ${String(e)}`);
      return false;
    }
  };

  // Without a previous sync, read the whole account's history
  const since = last ? Math.floor(last / 1000) - OVERLAP_SECONDS : 0;
  let synced = 0;
  let complete = true;
  let page = await stripe.refunds.list({ created: { gte: since }, limit: 100 }, opts);
  while (page.data.length) {
    // Only new refunds, or ones whose status changed, need writing
    const { data: known } = await admin.from("refunds").select("stripe_refund_id, status")
      .in("stripe_refund_id", page.data.map((r) => r.id));
    const seen = new Map((known ?? []).map((k) => [k.stripe_refund_id, k.status]));
    for (const r of page.data) {
      if (seen.get(r.id) === r.status) continue;
      if (overBudget()) { complete = false; break; }
      if (await save(r.id, async () => r)) synced++;
    }
    if (!complete || !page.has_more) break;
    if (overBudget()) { complete = false; break; }
    page = await stripe.refunds.list({ created: { gte: since }, limit: 100, starting_after: page.data[page.data.length - 1].id }, opts);
  }
  if (complete) {
    const { data: open } = await admin.from("refunds").select("stripe_refund_id")
      .in("status", ["pending", "requires_action"]).not("stripe_refund_id", "is", null);
    for (const row of open ?? []) {
      if (overBudget()) { complete = false; break; }
      if (await save(row.stripe_refund_id!, () => stripe.refunds.retrieve(row.stripe_refund_id!, {}, opts))) synced++;
    }
  }
  if (failures.length) {
    throw new Error(`${failures.length} refund${failures.length === 1 ? "" : "s"} not saved (${synced} saved): ${failures.slice(0, 3).join("; ")}`);
  }
  if (complete) {
    const { error } = await admin.from("metrics_settings").upsert({ key: SYNC_KEY, value_ts: new Date(started).toISOString(), updated_at: new Date().toISOString() });
    if (error) console.error("[refund ledger] could not save the sync time:", error.message);
  }
  return { synced, skipped: false, complete };
}

/**
 * Sync before a page renders, without letting Stripe slow or break it: gives up
 * after a few seconds and the page shows the ledger as it stands (whatever was
 * saved so far stays saved; the next load or the daily job finishes the rest).
 */
export async function syncRefundsQuietly(admin: SupabaseClient, waitMs = 4_000) {
  const sync = syncRefunds(admin, { budgetMs: waitMs - 1_000, requestTimeoutMs: 2_500 }).catch((e) => {
    console.error("[refund ledger] sync failed:", e instanceof Error ? e.message : e);
    return null;
  });
  return Promise.race([sync, new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs))]);
}

/** What has been refunded on an order so far: the larger of the order's own figure and the ledger's. */
export async function refundedSoFar(admin: SupabaseClient, orderId: string, recordedCents: number | null) {
  const { data } = await admin.from("refunds").select("amount_cents")
    .eq("order_id", orderId).in("status", ["succeeded", "pending", "requires_action"]);
  const ledger = (data ?? []).reduce((s, r) => s + (r.amount_cents ?? 0), 0);
  return Math.max(recordedCents ?? 0, ledger);
}
