import { PREGRADE_CENTS, SLAB_CRACK_CENTS, TAX_RATE } from "@/lib/order-totals";
import { SIGNATURE_FEE_CENTS } from "@/lib/site-config";

/**
 * The order page's "Refund or cancel" panel (the owner, Nov 29 2026: "make
 * sure the refund tab has the partial vs full refund options. Also make the
 * refund system more obvious. Also make it be like a canceled vs refunded
 * option. Make it so we can refund minus shipping and handling"): what each
 * choice gives back, what the shop keeps, the reason the customer is told,
 * and the order's outcome. Pure (no database, no Stripe): the panel, the
 * refund routes (lib/refund-action.ts, lib/refunds.ts) and the reports
 * (lib/sales-report.ts) all count with it, so the amount the admin confirms
 * is the amount the server refunds.
 *
 * What the customer paid, split the way the panel needs it:
 * - shipping: orders.shipping_cents (the prepaid label to us and back, or the
 *   trip back for self-ship; one package back per tier bag), plus the packages
 *   back paid with added cards (kept out of shipping_cents by the webhook: the
 *   "cards_added" history entry, lib/sales-report.ts addonReturnShipping);
 * - handling: the signature confirmation fee (a label service);
 * - shipping insurance (bought with the labels);
 * - the tip.
 * Exact amounts come from what the customer signed at checkout (the master
 * signature's order lines), else from the order's own columns (orders placed
 * before Terms v1.0).
 *
 * "Refund minus shipping & handling" keeps the shipping and the signature fee,
 * and, as the admin picks, the insurance (kept by default: it was bought with
 * the labels) and the tip (refunded by default: it thanked us for work we're
 * giving back). It gives back everything else paid, less any refunds already
 * made, and never more than what's left: shipping is never refunded twice.
 */

// ── Reasons (the owner, Nov 29 2026: "give the options like didnt make good improvements, didnt crack bc didnt think worth etc.") ──

export type RefundReasonCode = "no_improvement" | "slab_not_cracked" | "too_risky" | "customer_cancel" | "adjustment" | "other";

/** Staff pick the label; the customer reads the sentence (in the email and the order's history). */
export const REFUND_REASONS: readonly { code: RefundReasonCode; label: string; sentence: string | null }[] = [
  { code: "no_improvement", label: "Didn't make good improvements", sentence: "We weren't able to make a meaningful improvement to this card, so we've refunded it." },
  { code: "slab_not_cracked", label: "Didn't crack the slab (not worth it)", sentence: "We decided not to crack this card's slab because we didn't think the restoration would be worth it for you, so we've refunded it." },
  { code: "too_risky", label: "Card condition too risky to work on", sentence: "After looking closely, the card's condition made restoration too risky, so we've refunded it." },
  { code: "customer_cancel", label: "Customer asked to cancel", sentence: "As you asked, we've cancelled this and refunded you." },
  { code: "adjustment", label: "Shipping / pricing adjustment", sentence: "We've refunded a price adjustment on your order." },
  // The admin types the sentence; the customer sees it as written
  { code: "other", label: "Other", sentence: null },
];

export const REFUND_REASON_CODES = REFUND_REASONS.map((r) => r.code) as [RefundReasonCode, ...RefundReasonCode[]];
export const MAX_REASON_TEXT = 300;

/** The sentence the customer reads for a reason, or null when it can't be told (no reason, or "Other" left blank). */
export function reasonSentence(code: string | null | undefined, otherText?: string | null): string | null {
  const r = REFUND_REASONS.find((x) => x.code === code);
  if (!r) return null;
  if (r.code !== "other") return r.sentence;
  const text = (otherText ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, MAX_REASON_TEXT) : null;
}

export const reasonLabel = (code: string | null | undefined) => REFUND_REASONS.find((x) => x.code === code)?.label ?? null;

// ── What the order charged ───────────────────────────────────────────────────

export type ChargeOrder = {
  shipping_cents?: number | null;
  inbound_method?: string | null;
  add_signature_confirmation?: boolean | null;
  insurance_declared_value_cents?: number | null;
  insurance_type?: string | null;
  restoration_tier?: string | null;
};

const isPrepTier = (tier: string | null | undefined) => tier === "prep" || tier === "prep_standard";

/** One line of what the customer signed for (AuthorizedOrder.order_lines, lib/checkout-signing.ts). */
export type SignedLine = { name?: unknown; cents?: unknown };

export type OrderCharges = {
  /** orders.shipping_cents: the label to us and back, or the trip back (one package back per tier). */
  shippingCents: number;
  /** Packages back paid with added cards (cards on a tier the order had no bag for yet). */
  packagesCents: number;
  /** The signature confirmation fee. */
  signatureCents: number;
  /** Shipping insurance. */
  insuranceCents: number;
  tipCents: number;
  /** Read from what the customer signed at checkout (else from the order's columns). */
  fromSignedOrder: boolean;
};

const whole = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

/** The order lines of a master signature's card_snapshot, or null when it has none. */
export function signedLines(snapshot: unknown): SignedLine[] | null {
  const lines = (snapshot as { order_lines?: unknown } | null)?.order_lines;
  return Array.isArray(lines) ? (lines as SignedLine[]) : null;
}

/**
 * The order lines the customer signed at the order's own checkout, from its
 * master signatures oldest first. That checkout always lists how the cards
 * come in ("Prepaid shipping label…" or "Shipping to us…", restoration and
 * prep alike); an add-cards checkout never does, and it signs before payment,
 * so on an order placed before Terms v1.0 (no checkout signature) even an
 * abandoned one would otherwise be read as the order's charges. Null when no
 * signature is the checkout's: the order's columns are read instead.
 */
export function checkoutLines(snapshots: readonly unknown[]): SignedLine[] | null {
  for (const snap of snapshots) {
    const lines = signedLines(snap);
    if (lines?.some((l) => typeof l.name === "string" && (l.name.startsWith("Prepaid shipping label") || l.name.startsWith("Shipping to us")))) return lines;
  }
  return null;
}

/**
 * Shipping insurance as the order's checkout priced it, for orders whose
 * signed lines don't say: restoration 1.5% of the amount insured, at least
 * $2.50, plus 10% (twice for a round trip); PSA Prep 1.5%, at least $1.00
 * (app/api/prep/checkout, its insurance_type "SHIPPO").
 */
export function insuranceFromColumns(order: ChargeOrder): number {
  const declared = whole(order.insurance_declared_value_cents);
  const type = (order.insurance_type ?? "").trim();
  if (declared <= 0 || !type || type === "none") return 0;
  if (type === "SHIPPO" || isPrepTier(order.restoration_tier)) return Math.max(100, Math.round(declared * 0.015));
  const perTrip = Math.round(Math.max(Math.round(declared * 0.015), 250) * 1.1);
  return type === "round_trip" ? perTrip * 2 : perTrip;
}

export function orderCharges(order: ChargeOrder, lines: SignedLine[] | null, packagesCents = 0): OrderCharges {
  const sum = (match: (name: string) => boolean) =>
    (lines ?? []).reduce((s, l) => (typeof l.name === "string" && match(l.name) ? s + whole(l.cents) : s), 0);
  const signed = !!lines?.length;
  return {
    shippingCents: whole(order.shipping_cents),
    packagesCents: whole(packagesCents),
    signatureCents: signed ? sum((n) => n === "Signature confirmation") : order.add_signature_confirmation ? SIGNATURE_FEE_CENTS : 0,
    insuranceCents: signed ? sum((n) => n.startsWith("Shipping insurance")) : insuranceFromColumns(order),
    tipCents: signed ? sum((n) => n === "Tip") : 0,
    fromSignedOrder: signed,
  };
}

/** Shipping and handling: everything "minus shipping & handling" can keep but the tip. */
export const handlingCents = (c: OrderCharges) => c.shippingCents + c.packagesCents + c.signatureCents + c.insuranceCents;
/** Of it, the shipping itself (what the reports' shipping column holds on sales): the order's shipping and packages back. */
export const shippingOnlyCents = (c: OrderCharges) => c.shippingCents + c.packagesCents;

// ── The order's money so far ─────────────────────────────────────────────────

export type RefundFacts = {
  /** orders.total_cents: the checkout plus added cards, upgrades and payment links. */
  paidCents: number;
  /** Refunded so far (the larger of the order's figure and the refund ledger). */
  refundedCents: number;
  charges: OrderCharges;
  /** Shipping and handling given back already (refunds that recorded it; the rest estimated in proportion). */
  handlingRefundedCents: number;
};

export const leftCents = (f: Pick<RefundFacts, "paidCents" | "refundedCents">) => Math.max(0, whole(f.paidCents) - whole(f.refundedCents));

/**
 * Shipping and handling already given back: what each refund recorded
 * (refunds.shipping_cents), and for refunds that didn't record it (made
 * elsewhere, or before) the order's share in proportion, as the reports book
 * them. Never more than the order's shipping and handling.
 */
export function handlingRefundedEstimate(
  rows: readonly { amount_cents: number | null; shipping_cents?: number | null }[],
  unrecordedCents: number,
  paidCents: number,
  handlingTotalCents: number,
): number {
  let known = 0;
  let unknown = Math.max(0, unrecordedCents);
  for (const r of rows) {
    if (typeof r.shipping_cents === "number") known += Math.min(Math.max(0, r.shipping_cents), whole(r.amount_cents));
    else unknown += whole(r.amount_cents);
  }
  const estimate = paidCents > 0 ? Math.round((unknown * handlingTotalCents) / paidCents) : 0;
  return Math.min(handlingTotalCents, known + estimate);
}

// ── The choices ──────────────────────────────────────────────────────────────

export type RefundKind = "full" | "minus_shipping" | "partial" | "none";
export type OrderOutcome = "cancel" | "keep";

/** A full refund (and no refund at all) cancels by default; a partial one keeps the order going. */
export const defaultOutcome = (kind: RefundKind): OrderOutcome => (kind === "full" || kind === "none" ? "cancel" : "keep");

export type KeptLine = { key: "shipping" | "packages" | "signature" | "insurance" | "tip"; label: string; cents: number };

/** What "minus shipping & handling" can keep, each line with something in it. */
export function keepableLines(c: OrderCharges, shippingLabel = "Shipping"): KeptLine[] {
  const lines: KeptLine[] = [
    { key: "shipping", label: shippingLabel, cents: c.shippingCents },
    { key: "packages", label: "Packages back for added cards", cents: c.packagesCents },
    { key: "signature", label: "Signature confirmation", cents: c.signatureCents },
    { key: "insurance", label: "Shipping insurance", cents: c.insuranceCents },
    { key: "tip", label: "Tip", cents: c.tipCents },
  ];
  return lines.filter((l) => l.cents > 0);
}

export type RefundChoice = {
  kind: RefundKind;
  /** partial: the amount */
  amountCents?: number;
  /** minus_shipping: keep the insurance (default true) and the tip (default false) */
  keepInsurance?: boolean;
  keepTip?: boolean;
};

export type RefundQuote = {
  kind: RefundKind;
  /** Back to the customer with this refund. */
  amountCents: number;
  /** What could still be refunded before it. */
  leftCents: number;
  /** Still paid after it. */
  afterCents: number;
  /** minus_shipping: the lines kept, and their total (no more than what's left). */
  kept: KeptLine[];
  keptCents: number;
  /** The shipping and handling inside this refund (the refund ledger's shipping_cents; the reports split the rest). */
  shippingPartCents: number;
  /** Nothing is left to refund after it. */
  fullAfter: boolean;
  /** Why it can't go ahead, in plain words, or null. */
  problem: string | null;
};

export const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function quoteRefund(f: RefundFacts, choice: RefundChoice): RefundQuote {
  const left = leftCents(f);
  const handling = handlingCents(f.charges);
  const handlingLeft = Math.min(left, Math.max(0, handling - Math.max(0, f.handlingRefundedCents)));
  let amount = 0;
  let kept: KeptLine[] = [];
  let keptCents = 0;
  let shippingPart = 0;
  let problem: string | null = null;

  if (choice.kind === "full") {
    amount = left;
    shippingPart = handlingLeft;
    if (left <= 0) problem = "Nothing is left to refund on this order.";
  } else if (choice.kind === "minus_shipping") {
    const keepInsurance = choice.keepInsurance !== false;
    const keepTip = choice.keepTip === true;
    kept = keepableLines(f.charges).filter((l) => (l.key === "insurance" ? keepInsurance : l.key === "tip" ? keepTip : true));
    const keptTotal = kept.reduce((s, l) => s + l.cents, 0);
    keptCents = Math.min(left, keptTotal);
    amount = Math.max(0, left - keptTotal);
    // The insurance given back is shipping and handling too (the rest of this refund isn't)
    shippingPart = keepInsurance ? 0 : Math.min(amount, f.charges.insuranceCents, handlingLeft);
    if (left <= 0) problem = "Nothing is left to refund on this order.";
    else if (amount <= 0) problem = `Nothing to refund: what's left (${usd(left)}) is no more than the shipping and handling kept (${usd(keptTotal)}).`;
  } else if (choice.kind === "partial") {
    const want = choice.amountCents;
    amount = typeof want === "number" && Number.isInteger(want) ? want : 0;
    if (left <= 0) problem = "Nothing is left to refund on this order.";
    else if (amount <= 0) problem = "Enter the amount to refund.";
    else if (amount > left) problem = `At most ${usd(left)} can be refunded.`;
    // A part of what's left: its shipping and handling share of what's left
    shippingPart = left > 0 && amount > 0 ? Math.min(amount, Math.round((Math.min(amount, left) * handlingLeft) / left)) : 0;
  }
  const amountOk = problem ? 0 : amount;
  return {
    kind: choice.kind,
    amountCents: amountOk,
    leftCents: left,
    afterCents: Math.max(0, left - amountOk),
    kept,
    keptCents,
    shippingPartCents: problem ? 0 : Math.min(shippingPart, amountOk),
    fullAfter: left - amountOk <= 0,
    problem,
  };
}

/** A refund's shipping and handling part, split across the Stripe payments it comes from (the first payments first). */
export function splitShippingPart(stepAmounts: readonly number[], shippingPartCents: number): number[] {
  let left = Math.max(0, shippingPartCents);
  return stepAmounts.map((a) => {
    const take = Math.min(Math.max(0, a), left);
    left -= take;
    return take;
  });
}

// ── One card's refund (a partial refund for chosen cards) ────────────────────

export type RefundCardRow = {
  id: string;
  card_name: string | null;
  status?: string | null;
  tier?: string | null;
  service_price_cents?: number | null;
  discount_cents?: number | null;
  tax_cents?: number | null;
  slab_removal_selected?: boolean | null;
  pregrade_selected?: boolean | null;
  refunded_cents?: number | null;
  cleaning_started_at?: string | null;
};

export type RefundCardOrder = { restoration_tier?: string | null; subtotal_cents?: number | null; discount_cents?: number | null; discount_percent?: number | null };
export type RefundServiceLine = { service_id?: string | null; price_cents?: number | null; quantity?: number | null };
/** A card's add-on prices as signed (lib/refund-facts.ts signedAddOns), and PSA Prep's price settings. */
export type CardAddOnPrices = {
  /** By card id: the slab removal and pregrade the customer signed for on that card. */
  signed?: ReadonlyMap<string, { slabCents?: number; pregradeCents?: number }>;
  /** PSA Prep's settings (store_config prep_slab_crack_price_cents, prep_pre_grade_price_cents). */
  prep?: { slabCents: number; pregradeCents: number };
};

export type CardRefundAmount = {
  id: string;
  name: string;
  /** The card's whole price: its service fee less its discount, plus its tax, slab removal and pregrade; null when its fee isn't on record. */
  fullCents: number | null;
  /** Its add-ons alone (slab removal, pregrade). */
  addOnsCents: number;
  /** Refunded on it so far. */
  refundedCents: number;
  /** What can still go back for it (null: its fee isn't on record, so the admin types the amount). */
  leftCents: number | null;
  /** The fee was worked out from the order's prices (cards saved before per-card prices were). */
  estimated: boolean;
  /** Already refunded in full. */
  refunded: boolean;
  /** Cleaning started (Terms Section 11: refunding it is the shop's choice). */
  workStarted: boolean;
};

const PREGRADE_IDS = ["pregrade", "pre_grade_assessment"];

/** PSA Prep's defaults when its settings can't be read (app/api/prep/checkout getPrepPrices). */
export const PREP_ADD_ON_DEFAULTS = { slabCents: 700, pregradeCents: 500 };

/**
 * Each card's whole price, for a partial refund of chosen cards: its own fee
 * (service price less its discount, plus its tax, as the checkout saved them,
 * lib/work-gates.ts) plus its slab removal and pregrade, at the prices the
 * customer signed for (else the order's price lines, or PSA Prep's settings).
 * On a PSA Prep order the add-ons were taxed too, and a creator or coupon
 * code took its percent off them (a bulk discount never did), so their share
 * of both is in. Cards saved without their own prices (older checkouts, the
 * old site) get the order's price for their tier when it has one price for
 * it, its share of the order discount and the tax on that; otherwise their
 * fee is unknown.
 */
export function cardRefundAmounts(cards: readonly RefundCardRow[], order: RefundCardOrder, services: readonly RefundServiceLine[], prices: CardAddOnPrices = {}): CardRefundAmount[] {
  const prep = isPrepTier(order.restoration_tier);
  const pregradeLine = services.find((s) => PREGRADE_IDS.includes(s.service_id ?? ""));
  const pregradeFee = prep
    ? (prices.prep ?? PREP_ADD_ON_DEFAULTS).pregradeCents
    : pregradeLine?.price_cents != null && pregradeLine.price_cents > 0 ? pregradeLine.price_cents : PREGRADE_CENTS;
  const slabFee = prep ? (prices.prep ?? PREP_ADD_ON_DEFAULTS).slabCents : SLAB_CRACK_CENTS;
  const subtotal = whole(order.subtotal_cents);
  const orderDiscount = whole(order.discount_cents);
  const pct = whole(order.discount_percent);
  // PSA Prep: a code's percent came off the whole service subtotal, add-ons included (a bulk
  // discount only off the prep fees, so it is the smaller figure whenever there are add-ons)
  const codeOnAddOns = prep && pct > 0 && orderDiscount > 0 && orderDiscount === Math.round((subtotal * pct) / 100);
  return cards.map((c) => {
    const signed = prices.signed?.get(c.id);
    const addOnList = (c.slab_removal_selected ? signed?.slabCents ?? slabFee : 0) + (c.pregrade_selected ? signed?.pregradeCents ?? pregradeFee : 0);
    let addOns = addOnList;
    if (prep && addOnList > 0) {
      const off = codeOnAddOns ? Math.round((addOnList * pct) / 100) : 0;
      addOns = addOnList - off + Math.round((addOnList - off) * TAX_RATE);
    }
    let fee: number | null = null;
    let estimated = false;
    if (c.service_price_cents != null) {
      fee = whole(c.service_price_cents) - whole(c.discount_cents) + whole(c.tax_cents);
    } else {
      const tier = c.tier ?? order.restoration_tier ?? null;
      const prices = [...new Set(services.filter((s) => tier && s.service_id === tier && (s.price_cents ?? 0) > 0).map((s) => s.price_cents as number))];
      if (prices.length === 1) {
        const price = prices[0];
        const discount = subtotal > 0 ? Math.round((orderDiscount * price) / subtotal) : 0;
        fee = price - discount + Math.round((price - discount) * TAX_RATE);
        estimated = true;
      }
    }
    const full = fee == null ? null : Math.max(0, fee) + addOns;
    const refunded = whole(c.refunded_cents);
    return {
      id: c.id,
      name: c.card_name?.trim() || "Card",
      fullCents: full,
      addOnsCents: addOns,
      refundedCents: refunded,
      leftCents: c.status === "refunded" ? 0 : full == null ? null : Math.max(0, full - refunded),
      estimated,
      refunded: c.status === "refunded",
      workStarted: !!c.cleaning_started_at,
    };
  });
}

// ── What the customer is told ────────────────────────────────────────────────

/** "Charizard", "Charizard and Blastoise", "Charizard, Blastoise and Venusaur". */
export function joinNames(names: readonly string[]): string {
  const n = names.map((s) => s.trim()).filter(Boolean);
  if (n.length <= 1) return n[0] ?? "";
  return `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

const DONE = ["completed", "shipped_back", "delivered"];
const BEFORE_CARDS = ["awaiting_payment", "awaiting_cards"];

/** What the email says about the order after the refund (nothing for a finished order that keeps going). */
export function outcomeSentence(outcome: OrderOutcome, statusBefore: string | null | undefined): string | null {
  if (outcome === "cancel") {
    return BEFORE_CARDS.includes(statusBefore ?? "")
      ? "Your order has been cancelled."
      : "Your order has been cancelled and your cards will be sent back to you.";
  }
  return DONE.includes(statusBefore ?? "") || statusBefore === "cancelled" ? null : "The rest of your order is still in progress.";
}

/** The customer-visible line in the order's history: "Refunded $25.00 for Charizard: <reason>". */
export function historyLine(amountCents: number, cardNames: readonly string[], sentence: string): string {
  const what = cardNames.length ? joinNames(cardNames) : "your order";
  return `Refunded ${usd(amountCents)} for ${what}: ${sentence}`;
}

/** The refund email's words (lib/refund-email.ts lays them out). */
export function refundEmailWords(i: {
  orderLabel: string;
  amountCents: number;
  cardNames: readonly string[];
  sentence: string;
  outcome: OrderOutcome;
  statusBefore: string | null | undefined;
}): { subject: string; lines: string[] } {
  const first = i.cardNames.length
    ? `We've refunded ${usd(i.amountCents)} for ${joinNames(i.cardNames)} on order ${i.orderLabel}.`
    : `We've refunded ${usd(i.amountCents)} for your order ${i.orderLabel}.`;
  const lines = [first, i.sentence, "It can take 5–10 business days to show on your statement."];
  const after = outcomeSentence(i.outcome, i.statusBefore);
  if (after) lines.push(after);
  return { subject: `Refund for your order ${i.orderLabel}`, lines };
}
