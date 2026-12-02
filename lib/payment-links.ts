import "server-only";
import { createHash } from "node:crypto";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stripe as stripeClient } from "@/lib/stripe";
import { resend, fromEmail } from "@/lib/resend";
import { siteUrl } from "@/lib/site-url";
import { refundedSoFar } from "@/lib/refund-ledger";
import { isSendableAddress } from "@/lib/email-unsubscribe";
import { likeExact } from "@/lib/like-exact";
import { CHECKOUT_SESSION_MINUTES, tierMaxSlots, tierSlotUsage } from "@/lib/tier-slots";
import { paymentLinkEmail } from "@/lib/payment-link-email";
import {
  PAYMENT_LINK_NOTE_EVENT, PAYMENT_LINK_PAID_EVENT, REPAY_MIN_CENTS, copiedCheckoutKeys, effectiveLinkStatus, isRestorable,
  keptCardRefunds, orderLabel, repaidCentsFromEvents, repayAmountProblem, repayAmounts, repayKind, repayMetadata, restoreStatusFor,
  statusHistory, statusLabelOf, unsavedCheckoutOpenUntil, type PaymentLinkStatus, type RepayKind, type RestorableStatus,
} from "@/lib/order-repay";

/**
 * Send payment link (the admin order page): a new Stripe Checkout session for
 * an order refunded or cancelled by mistake, or one whose checkout expired,
 * saved in order_payment_links and emailed to the customer. Pure rules are in
 * lib/order-repay.ts; the webhook records the payment (handleRepay in
 * app/api/webhooks/stripe/route.ts).
 *
 * A newer link closes the older open ones first (their Stripe sessions are
 * expired), so only one link can be paid. `requestId` (one per admin click,
 * kept on a retry) makes the link's id, the Stripe idempotency key and the
 * Resend idempotency key, so a retried request makes one link and one email.
 */

type Admin = SupabaseClient;

export const LINKS_TABLE = "order_payment_links";
const LINK_COLUMNS = "id, order_id, stripe_session_id, amount_cents, kind, restore_status, status, checkout_url, expires_at, created_by, created_at, emailed_to, emailed_at, email_error, voided_at, paid_at, stripe_payment_intent_id";

export type PaymentLinkRow = {
  id: string;
  order_id: string;
  stripe_session_id: string;
  amount_cents: number;
  kind: RepayKind;
  restore_status: string;
  status: string;
  checkout_url: string | null;
  expires_at: string | null;
  created_by: string | null;
  created_at: string;
  emailed_to: string | null;
  emailed_at: string | null;
  email_error: string | null;
  voided_at: string | null;
  paid_at: string | null;
  stripe_payment_intent_id: string | null;
};

/** The table isn't there yet (migration 20261128_order_payment_links.sql not applied). */
export function missingTable(err: { code?: string } | null | undefined) {
  return !!err && ["PGRST202", "PGRST205", "42P01", "42883"].includes(err.code ?? "");
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const etTime = (iso: string) => new Date(iso).toLocaleString("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
}) + " ET";

/**
 * The link's id for one admin click and what it asked for: the same request
 * always makes the same link, and the id is the Stripe idempotency key, so a
 * retry with another amount or status makes a new link instead of meeting
 * Stripe's refusal to reuse a key with other parameters.
 */
export function linkIdFor(orderId: string, requestId: string, amountCents: number, restoreStatus: string): string {
  const h = createHash("sha256").update(`order-payment-link:${orderId}:${requestId}:${amountCents}:${restoreStatus}`).digest("hex");
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ── What the order page shows ────────────────────────────────────────────────

type PanelOrder = {
  id: string;
  order_number: string | number | null;
  status: string | null;
  payment_status: string | null;
  total_cents: number | null;
  refunded_cents: number | null;
  restoration_tier: string | null;
  customer_email: string | null;
  created_at: string;
  stripe_session_id?: string | null;
  gift_card_code?: string | null;
  gift_card_discount_cents?: number | null;
};
type PanelEvent = { event_type: string; description: string | null; created_at: string | null; metadata?: unknown };

export type PaymentLinkOffer = {
  kind: RepayKind;
  defaultCents: number;
  maxCents: number;
  restoreStatus: RestorableStatus;
  situation: string;
  notes: string[];
  customerEmail: string | null;
};

export type PaymentLinkPanel = {
  links: (PaymentLinkRow & { effective: PaymentLinkStatus })[];
  tableMissing: boolean;
  offer: PaymentLinkOffer | null;
  /** Why an order that could otherwise take a link can't right now. */
  unavailable: string | null;
  /** Paid back by links on refunded orders (in total_cents, not part of the order's price). */
  repaidCents: number;
};

const LIVE_REFUNDS = ["succeeded", "pending", "requires_action"];

/** Shown, and answered with 409, for an order refunded card by card (keptCardRefunds). */
export const ALL_CARDS_REFUNDED = "Every card on this order was refunded on its own, and refunded cards stay refunded, so a payment link can't bring the order back.";

/** Shown, and answered with 409, while an unpaid order's unsaved checkout may still be open. */
function youngCheckoutText(createdAt: string, openUntil: number) {
  return `This order's checkout started ${etTime(createdAt)} and may still be open in Stripe, so the customer could pay twice. Send a link after ${etTime(new Date(openUntil).toISOString())}.`;
}

/** A refunded order's refunds so far, and the card refunds that stay (keptCardRefunds). Throws on a read error. */
async function refundFacts(admin: Admin, order: { id: string; refunded_cents: number | null }) {
  const [refundedCents, cardsRes] = await Promise.all([
    refundedSoFar(admin, order.id, order.refunded_cents),
    admin.from("cards").select("id, status, refunded_cents").eq("order_id", order.id),
  ]);
  if (cardsRes.error) throw new Error(`cards: ${cardsRes.error.message}`);
  const cards = (cardsRes.data ?? []) as { id: string; status: string | null; refunded_cents: number | null }[];
  const refundedIds = cards.filter((c) => c.status === "refunded").map((c) => c.id);
  let ledger: { card_id: string | null; amount_cents: number | null }[] = [];
  if (refundedIds.length) {
    const { data, error } = await admin.from("refunds").select("card_id, amount_cents").in("card_id", refundedIds).in("status", LIVE_REFUNDS);
    if (error) throw new Error(`refund ledger: ${error.message}`);
    ledger = data ?? [];
  }
  return { refundedCents, kept: keptCardRefunds(cards, ledger) };
}

/** The order's status history, read for the status a paid link gives back. */
async function historyOf(admin: Admin, order: PanelOrder, events: PanelEvent[]) {
  const { data: backlog, error } = await admin.from("backlog_events").select("status, at")
    .eq("order_id", order.id).eq("event", "order_status").is("card_id", null);
  if (error) console.error("[payment link] status history unreadable:", error.message);
  // The refund that cancelled the order changed its status without a status line
  const refunds = events.filter((e) => e.event_type === "refund_issued" && e.created_at)
    .sort((a, b) => Date.parse(a.created_at!) - Date.parse(b.created_at!));
  const lastRefund = refunds[refunds.length - 1];
  return statusHistory(
    (backlog ?? []) as { status: string | null; at: string | null }[],
    events.map((e) => ({ ...e, full_refund: e === lastRefund && order.payment_status === "refunded" })),
  );
}

/** Notes for the admin before sending (nothing here stops a link). */
async function offerNotes(admin: Admin, order: PanelOrder, kind: RepayKind, links: PaymentLinkRow[]): Promise<string[]> {
  const notes: string[] = [];
  const open = links.filter((l) => effectiveLinkStatus(l) === "created");
  if (open.length) notes.push(`An earlier link is still open: sending a new one closes it first.`);
  if (!order.customer_email || !isSendableAddress(order.customer_email.trim())) {
    notes.push("The order has no usable email address: copy the link and send it yourself.");
  }
  if (kind === "refunded") {
    notes.push("Once paid, the payment is added to the order's total, so Refund or cancel can refund it again.");
  }
  if (kind === "unpaid") {
    notes.push("Once paid, it goes through as a normal paid checkout: Awaiting Cards, the prepaid label if the customer chose one, and the confirmation email.");
    const gc = order.gift_card_discount_cents ?? 0;
    if (gc > 0 && order.gift_card_code) {
      const { data: card } = await admin.from("gift_cards").select("remaining_cents").eq("code", order.gift_card_code).maybeSingle();
      const left = card?.remaining_cents as number | undefined;
      notes.push(`Gift card ${order.gift_card_code} takes ${usd(gc)} off (already off the amount). Its balance is taken when the link is paid${typeof left === "number" ? `; it has ${usd(left)} now` : ""}.`);
      if (typeof left === "number" && left < gc) notes.push(`The gift card is short by ${usd(gc - left)}: the order will be short that much unless you add it to the amount.`);
    }
    // The same customer may have placed the order again
    if (order.customer_email) {
      const { data: later } = await admin.from("orders").select("order_number, status, payment_status, created_at")
        .ilike("customer_email", likeExact(order.customer_email.trim())).neq("id", order.id)
        .gt("created_at", order.created_at).order("created_at", { ascending: true }).limit(3);
      for (const o of later ?? []) {
        notes.push(`This customer has a later order, ${orderLabel(o.order_number)} (${statusLabelOf(o.status)}${o.payment_status === "paid" ? ", paid" : ""}): make sure it isn't this order placed again.`);
      }
    }
  }
  // A full tier takes this order back in when it's paid, as a new paid order would
  try {
    const tiers = order.restoration_tier ? [order.restoration_tier] : [];
    if (tiers.length) {
      const [{ data: settings }, { data: opened }] = await Promise.all([
        admin.from("restoration_settings").select("tier, display_name, max_slots").in("tier", tiers),
        admin.from("store_config").select("value").eq("key", "slots_opened_at").maybeSingle(),
      ]);
      const usage = await tierSlotUsage(admin as Parameters<typeof tierSlotUsage>[0], (opened?.value as string | null) ?? null);
      for (const s of settings ?? []) {
        const max = tierMaxSlots(s.tier as string, s.max_slots as number | null);
        if (max !== null && (usage[s.tier as string] ?? 0) >= max) {
          notes.push(`${s.display_name ?? s.tier} has ${usage[s.tier as string]} of ${max} slots taken: this order takes one more once it's paid.`);
        }
      }
    }
  } catch (e) {
    console.error("[payment link] slot check failed:", e instanceof Error ? e.message : e);
  }
  return notes;
}

/** The order page's Payment link panel: the links sent so far, and whether a new one can be sent. */
export async function loadPaymentLinkPanel(admin: Admin, order: PanelOrder, events: PanelEvent[], { showDropoff }: { showDropoff: boolean }): Promise<PaymentLinkPanel> {
  const repaidCents = repaidCentsFromEvents(events);
  const { data, error } = await admin.from(LINKS_TABLE).select(LINK_COLUMNS).eq("order_id", order.id).order("created_at", { ascending: false });
  const tableMissing = missingTable(error);
  if (error && !tableMissing) console.error("[payment link] links unreadable:", error.message);
  const links = ((data ?? []) as PaymentLinkRow[]).map((l) => ({ ...l, effective: effectiveLinkStatus(l) }));

  const kind = repayKind(order);
  const none = (unavailable: string | null = null): PaymentLinkPanel => ({ links, tableMissing, offer: null, unavailable, repaidCents });
  if (!kind || showDropoff) return none();
  if (kind === "unpaid" && !order.stripe_session_id) {
    const openUntil = unsavedCheckoutOpenUntil(order.created_at, CHECKOUT_SESSION_MINUTES);
    if (Date.now() < openUntil) return none(youngCheckoutText(order.created_at, openUntil));
  }
  let refunded = 0;
  const cardNotes: string[] = [];
  let keptRefundsCents = 0;
  if (kind === "refunded") {
    let facts: Awaited<ReturnType<typeof refundFacts>>;
    try {
      facts = await refundFacts(admin, order);
    } catch (e) {
      console.error("[payment link] refunds unreadable:", e instanceof Error ? e.message : e);
      return none("The order's refunds couldn't be read. Reload the page to try again.");
    }
    if (facts.kept.allRefunded) return none(ALL_CARDS_REFUNDED);
    refunded = facts.refundedCents;
    keptRefundsCents = facts.kept.keptCents;
    if (facts.kept.refundedCards) {
      const n = facts.kept.refundedCards;
      cardNotes.push(`${n} card${n === 1 ? " was" : "s were"} refunded on ${n === 1 ? "its" : "their"} own and stay${n === 1 ? "s" : ""} refunded: the amount leaves out ${n === 1 ? "its" : "their"} ${usd(keptRefundsCents)}.`);
    }
  }
  const amounts = repayAmounts({ kind, totalCents: order.total_cents, refundedCents: refunded, repaidCents, keptRefundsCents });
  if (amounts.maxCents < REPAY_MIN_CENTS) return none();
  const restoreStatus = restoreStatusFor(kind, kind === "refunded" ? await historyOf(admin, order, events) : []);
  return {
    links,
    tableMissing,
    unavailable: null,
    repaidCents,
    offer: {
      kind,
      ...amounts,
      restoreStatus,
      situation: kind === "refunded"
        ? "Refunded in full and cancelled."
        : order.status === "cancelled" ? "Cancelled before it was paid." : "Never paid: its Stripe checkout closed unpaid.",
      notes: [...cardNotes, ...(await offerNotes(admin, order, kind, links))],
      customerEmail: order.customer_email?.trim() || null,
    },
  };
}

// ── Sending a link ───────────────────────────────────────────────────────────

type StripeSessions = {
  create(params: Stripe.Checkout.SessionCreateParams, options?: Stripe.RequestOptions): Promise<Stripe.Checkout.Session>;
  retrieve(id: string): Promise<Stripe.Checkout.Session>;
  expire(id: string): Promise<Stripe.Checkout.Session>;
};
type EmailPayload = { from: string; to: string; subject: string; html: string; text: string };
export type PaymentLinkDeps = {
  sessions: StripeSessions;
  /** Resend's send(): it returns { error } rather than throwing. */
  send: (payload: EmailPayload, options: { idempotencyKey: string }) => Promise<{ error: { message?: string; name?: string } | null }>;
  now: () => number;
};

const defaultDeps = (): PaymentLinkDeps => ({
  sessions: stripeClient.checkout.sessions as unknown as StripeSessions,
  send: (payload, options) => resend.emails.send(payload, options) as Promise<{ error: { message?: string; name?: string } | null }>,
  now: () => Date.now(),
});

export type CreatePaymentLinkInput = {
  orderId: string;
  amountCents: number;
  /** A refunded order's status once paid (the page offers the one it had before); ignored for an unpaid order. */
  restoreStatus?: string | null;
  requestId: string;
  by: string;
};

export type CreatePaymentLinkResult =
  | { ok: true; linkId: string; url: string; expiresAt: string | null; amountCents: number; emailedTo: string | null; emailError: string | null; replaced: number }
  | { ok: false; status: number; error: string };

const fail = (status: number, error: string): CreatePaymentLinkResult => ({ ok: false, status, error });

/** Expires an open Stripe session. "expired" when it can't be paid now, "complete" when it was paid. */
async function closeSession(sessions: StripeSessions, id: string): Promise<"expired" | "complete" | { error: string }> {
  try {
    const s = await sessions.expire(id);
    if (s.status === "expired") return "expired";
  } catch {
    // Already expired, or paid: Stripe only expires open sessions
  }
  try {
    const s = await sessions.retrieve(id);
    if (s.status === "expired") return "expired";
    if (s.status === "complete") return "complete";
    return { error: `the session is still ${s.status ?? "open"}` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

const ORDER_COLUMNS = "id, order_number, customer_name, customer_email, status, payment_status, total_cents, refunded_cents, restoration_tier, stripe_session_id, created_at, gift_card_code, gift_card_discount_cents";

/** A Stripe session as it is now, or why it couldn't be read. */
async function sessionNow(sessions: StripeSessions, id: string): Promise<Stripe.Checkout.Session | { error: string }> {
  try {
    return await sessions.retrieve(id);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** A saved link whose Stripe session is closed is expired (nobody can pay it). */
async function markClosed(admin: Admin, sessionId: string) {
  const { error } = await admin.from(LINKS_TABLE).update({ status: "expired" }).eq("stripe_session_id", sessionId).eq("status", "created");
  if (error) console.error("[payment link] closed link not marked expired:", error.message, sessionId);
}

/** Answered with 409, so the panel's next try is a new request (a new link). */
const CLOSED_BEFORE_SENT = "This link was closed in Stripe before it reached the customer (an earlier try stopped part-way). Nothing was sent: send a new link.";

const isIdempotencyError = (e: unknown) =>
  !!e && typeof e === "object" && ((e as { type?: string }).type === "StripeIdempotencyError" || (e as { rawType?: string }).rawType === "idempotency_error");

export async function createPaymentLink(admin: Admin, input: CreatePaymentLinkInput, deps: PaymentLinkDeps = defaultDeps()): Promise<CreatePaymentLinkResult> {
  const { orderId, by } = input;
  const { data: order, error: orderError } = await admin.from("orders").select(ORDER_COLUMNS).eq("id", orderId).maybeSingle();
  if (orderError) return fail(orderError.code === "22P02" ? 404 : 500, orderError.code === "22P02" ? "Order not found" : `Couldn't read the order (${orderError.message}). Nothing was sent.`);
  if (!order) return fail(404, "Order not found");

  const kind = repayKind(order);
  if (!kind) {
    return fail(409, `This order can't take a payment link: it is ${statusLabelOf(order.status ?? "")} with payment ${order.payment_status ?? "none"}. Links are for orders refunded or cancelled by mistake, and unpaid orders whose checkout expired.`);
  }
  const { data: dropoff, error: dropoffError } = await admin.from("show_dropoffs").select("id").eq("order_id", orderId).limit(1);
  if (dropoffError) return fail(500, `Couldn't check the order (${dropoffError.message}). Nothing was sent.`);
  if (dropoff?.length) return fail(409, "This order was taken at a card show, so it isn't paid through a link.");

  const now = deps.now();
  const nowIso = new Date(now).toISOString();
  // An unpaid order whose checkout id was never saved may still have that checkout open
  if (kind === "unpaid" && !order.stripe_session_id) {
    const openUntil = unsavedCheckoutOpenUntil(order.created_at, CHECKOUT_SESSION_MINUTES);
    if (now < openUntil) return fail(409, youngCheckoutText(order.created_at, openUntil));
  }

  const { data: linkRows, error: linksError } = await admin.from(LINKS_TABLE).select(LINK_COLUMNS).eq("order_id", orderId);
  if (linksError) {
    if (missingTable(linksError)) return fail(503, "Payment links aren't set up yet: apply supabase/migrations/20261128_order_payment_links.sql. Nothing was sent.");
    return fail(500, `Couldn't read the order's payment links (${linksError.message}). Nothing was sent.`);
  }
  const links = (linkRows ?? []) as PaymentLinkRow[];

  // What may be charged
  const { data: paidEvents, error: eventsError } = await admin.from("order_events").select("event_type, description")
    .eq("order_id", orderId).eq("event_type", PAYMENT_LINK_PAID_EVENT);
  if (eventsError) return fail(500, `Couldn't read the order's history (${eventsError.message}). Nothing was sent.`);
  let refunded = 0;
  let keptRefundsCents = 0;
  if (kind === "refunded") {
    let facts: Awaited<ReturnType<typeof refundFacts>>;
    try {
      facts = await refundFacts(admin, order);
    } catch (e) {
      return fail(500, `Couldn't read the order's refunds (${e instanceof Error ? e.message : String(e)}). Nothing was sent.`);
    }
    if (facts.kept.allRefunded) return fail(409, ALL_CARDS_REFUNDED);
    refunded = facts.refundedCents;
    keptRefundsCents = facts.kept.keptCents;
  }
  const amounts = repayAmounts({ kind, totalCents: order.total_cents, refundedCents: refunded, repaidCents: repaidCentsFromEvents(paidEvents), keptRefundsCents });
  if (amounts.maxCents < REPAY_MIN_CENTS) return fail(409, "There's nothing left to collect on this order.");
  const amountProblem = repayAmountProblem(input.amountCents, amounts.maxCents);
  if (amountProblem) return fail(400, amountProblem);
  const amountCents = input.amountCents;

  // The status once paid
  let restoreStatus: RestorableStatus = "awaiting_cards";
  if (kind === "refunded") {
    if (input.restoreStatus != null && input.restoreStatus !== "") {
      if (!isRestorable(input.restoreStatus)) return fail(400, "Pick the status the order goes back to.");
      restoreStatus = input.restoreStatus;
    } else {
      const { data: events } = await admin.from("order_events").select("event_type, description, created_at").eq("order_id", orderId);
      restoreStatus = restoreStatusFor(kind, await historyOf(admin, order, (events ?? []) as PanelEvent[]));
    }
  }

  // The same click with the same amount and status is the same link
  const linkId = linkIdFor(orderId, input.requestId, amountCents, restoreStatus);
  const retried = links.find((l) => l.id === linkId) ?? null;
  if (retried && retried.status !== "created") return fail(409, "This link was replaced or paid since. Reload the page.");

  // An unpaid order: its own checkout must be closed, and its keys are copied
  let base: Record<string, string> = {};
  if (kind === "unpaid") {
    let original: Stripe.Checkout.Session | null = null;
    if (order.stripe_session_id) {
      try {
        original = await deps.sessions.retrieve(order.stripe_session_id);
      } catch (e) {
        return fail(502, `Couldn't check the order's own Stripe checkout (${e instanceof Error ? e.message : String(e)}). Nothing was sent.`);
      }
      if (original.status === "complete" || original.payment_status === "paid") {
        return fail(409, "Stripe shows the order's own checkout as paid: the payment is still being recorded. Reload in a minute.");
      }
      if (original.status === "open") {
        return fail(409, `The order's own checkout is still open${original.expires_at ? ` until ${etTime(new Date(original.expires_at * 1000).toISOString())}` : ""}: the customer can still pay it.`);
      }
    }
    // A gift card that checkout already took isn't taken again
    let giftCardTaken = false;
    if (order.stripe_session_id && (order.gift_card_discount_cents ?? 0) > 0) {
      const { data: redeemed, error: redeemedError } = await admin.from("gift_card_redemptions").select("applied_cents").eq("reference", order.stripe_session_id).maybeSingle();
      if (redeemedError && !missingTable(redeemedError)) return fail(500, `Couldn't check the order's gift card (${redeemedError.message}). Nothing was sent.`);
      giftCardTaken = !!redeemed;
    }
    base = copiedCheckoutKeys(original?.metadata ?? null, {
      giftCardTaken,
      isPrep: order.restoration_tier === "prep" || order.restoration_tier === "prep_standard",
    });
  }

  const email = order.customer_email?.trim() && isSendableAddress(order.customer_email.trim()) ? order.customer_email.trim() : null;
  let session: { id: string; url: string | null; expires_at: number | null };
  let replaced = 0;

  if (retried) {
    // A retry of a request that got as far as saving its link: no new link, no
    // second close. Its session must still be open before it is (re)sent
    const live = await sessionNow(deps.sessions, retried.stripe_session_id);
    if ("error" in live) return fail(502, `Couldn't check the link in Stripe (${live.error}). Nothing was sent; try again.`);
    if (live.status === "complete") return fail(409, "This link was just paid. Reload the page to see it.");
    if (live.status !== "open" || !live.url) {
      await markClosed(admin, retried.stripe_session_id);
      return fail(409, CLOSED_BEFORE_SENT);
    }
    session = { id: live.id, url: live.url, expires_at: live.expires_at ?? null };
  } else {
    // Only one link can be paid: the older open ones are closed in Stripe first
    for (const old of links.filter((l) => l.status === "created")) {
      const closed = await closeSession(deps.sessions, old.stripe_session_id);
      if (closed === "complete") return fail(409, `The link sent ${etTime(old.created_at)} was just paid. Reload the page to see it.`);
      if (closed !== "expired") return fail(502, `Couldn't close the link sent ${etTime(old.created_at)} in Stripe (${closed.error}). Nothing was sent; try again.`);
      const pastExpiry = !!old.expires_at && Date.parse(old.expires_at) <= now;
      const { error: voidError } = await admin.from(LINKS_TABLE)
        .update(pastExpiry ? { status: "expired" } : { status: "void", voided_at: nowIso })
        .eq("id", old.id).eq("status", "created");
      if (voidError) console.error("[payment link] older link not marked closed:", voidError.message, old.id);
      if (!pastExpiry) replaced++;
    }

    const label = orderLabel(order.order_number);
    const site = siteUrl();
    const orderPage = `${site}/orders/${encodeURIComponent(String(order.order_number ?? ""))}${order.customer_email ? `?email=${encodeURIComponent(order.customer_email)}` : ""}`;
    let created: Stripe.Checkout.Session;
    try {
      created = await deps.sessions.create({
        mode: "payment",
        ...(email ? { customer_email: email } : {}),
        line_items: [{ price_data: { currency: "usd", product_data: { name: `Order ${label}` }, unit_amount: amountCents }, quantity: 1 }],
        // The payment itself names its order, so refunds and the refund ledger find it
        payment_intent_data: {
          metadata: { order_id: orderId, type: "order_repay", repay_link_id: linkId },
          description: `Order ${label}: new payment link`,
        },
        // No expires_at: Stripe's default, 24 hours, is also the longest it allows
        // An unpaid order lands on the normal order-confirmed page; a refunded one on its order page
        success_url: kind === "unpaid" ? `${site}/checkout/success?session_id={CHECKOUT_SESSION_ID}` : orderPage,
        cancel_url: orderPage,
        metadata: repayMetadata({ orderId, orderNumber: String(order.order_number ?? ""), linkId, amountCents, kind, restoreStatus }, base),
      }, { idempotencyKey: `order-payment-link:${linkId}` });
    } catch (e) {
      // The same key with other details (the order changed between tries): a new request makes a new link
      if (isIdempotencyError(e)) return fail(409, "Stripe saw this request before with other details. Nothing was sent: send the link again.");
      return fail(502, `Stripe couldn't make the payment link (${e instanceof Error ? e.message : String(e)}). Nothing was sent.`);
    }
    // Stripe answers a repeated key with its first answer, even for a session
    // closed since (an earlier try that failed after making it): ask how it is now
    const live = await sessionNow(deps.sessions, created.id);
    if ("error" in live) {
      // Unknown: closed, so a link the webhook can't match is never paid
      await closeSession(deps.sessions, created.id);
      return fail(502, `Couldn't check the new link in Stripe (${live.error}). It was closed; nothing was sent.`);
    }
    if (live.status === "complete") return fail(409, "Stripe shows this link as paid already. Reload the page.");
    if (live.status !== "open" || !live.url) {
      if (live.status === "open") await closeSession(deps.sessions, created.id);
      await markClosed(admin, created.id);
      return fail(409, CLOSED_BEFORE_SENT);
    }
    session = { id: live.id, url: live.url, expires_at: live.expires_at ?? null };

    // Saved before anyone can pay it: the webhook only records a link it finds here
    const { error: saveError } = await admin.from(LINKS_TABLE).upsert({
      id: linkId,
      order_id: orderId,
      stripe_session_id: session.id,
      amount_cents: amountCents,
      kind,
      restore_status: restoreStatus,
      status: "created",
      checkout_url: session.url,
      expires_at: session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null,
      created_by: by,
      emailed_to: email,
    }, { onConflict: "id", ignoreDuplicates: true });
    if (saveError) {
      // Closed, so nobody can pay a link the webhook wouldn't recognise (a
      // retry finds it closed and asks for a new link)
      await closeSession(deps.sessions, session.id);
      await markClosed(admin, session.id);
      if (missingTable(saveError)) return fail(503, "Payment links aren't set up yet: apply supabase/migrations/20261128_order_payment_links.sql. Nothing was sent.");
      return fail(500, `Couldn't save the payment link (${saveError.message}). It was closed in Stripe; nothing was sent.`);
    }
  }

  const expiresAt = session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null;
  if (retried?.emailed_at) {
    return { ok: true, linkId, url: session.url ?? "", expiresAt, amountCents, emailedTo: retried.emailed_to, emailError: null, replaced };
  }

  // The email (the admin can always copy the link instead)
  let emailError: string | null = email ? null : "the order has no usable email address";
  if (email) {
    const message = paymentLinkEmail({ orderNumber: order.order_number ?? "", customerName: order.customer_name, amountCents, paymentUrl: session.url ?? "" });
    try {
      const { error } = await deps.send({ from: fromEmail, to: email, subject: message.subject, html: message.html, text: message.text }, { idempotencyKey: `order-payment-link/${linkId}` });
      if (error) emailError = error.message || error.name || "unknown error";
    } catch (e) {
      emailError = e instanceof Error ? e.message : String(e);
    }
  }
  const { error: markError } = await admin.from(LINKS_TABLE)
    .update(emailError ? { email_error: emailError.slice(0, 500) } : { emailed_at: new Date(deps.now()).toISOString(), email_error: null })
    .eq("id", linkId);
  if (markError) console.error("[payment link] email result not saved:", markError.message, linkId);

  const { error: noteError } = await admin.from("order_events").insert({
    order_id: orderId,
    event_type: PAYMENT_LINK_NOTE_EVENT,
    description: `Payment link for ${usd(amountCents)} sent by ${by}${email && !emailError ? ` to ${email}` : ""}${expiresAt ? `; it works until ${etTime(expiresAt)}` : ""}.`
      + (replaced ? ` It replaces ${replaced === 1 ? "the earlier link" : `${replaced} earlier links`}, closed in Stripe.` : "")
      + (kind === "refunded" ? ` Once paid, the order goes back to ${statusLabelOf(restoreStatus)}.` : "")
      + (emailError ? ` The email wasn't sent (${emailError.slice(0, 200)}): copy the link from this page and send it yourself.` : "")
      + ` Stripe session ${session.id}.`,
    is_customer_visible: false,
    created_by: by,
    metadata: { payment_link_id: linkId, amount_cents: amountCents },
  });
  if (noteError) console.error("[payment link] note not saved:", noteError.message, orderId);

  return { ok: true, linkId, url: session.url ?? "", expiresAt, amountCents, emailedTo: emailError ? null : email, emailError, replaced };
}
