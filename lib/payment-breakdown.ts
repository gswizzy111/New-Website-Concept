/**
 * The order page's "Payment Breakdown" (app/admin/orders/[id]/page.tsx):
 * what the customer paid for, line by line, from the order's columns, and
 * the "Total Charged". Moved here unchanged so the claim documents PDF
 * (lib/claim-documents) prints the same lines the page shows. Pure.
 */

export type BreakdownTone = "discount" | "muted" | "warn";
export type BreakdownRow = { label: string; cents: number; tone?: BreakdownTone };

export type BreakdownOrder = {
  subtotal_cents?: number | null;
  discount_cents?: number | null;
  discount_percent?: number | null;
  shipping_cents?: number | null;
  total_cents?: number | null;
  loyalty_discount_percent?: number | null;
  slab_crack_count?: number | null;
  instagram_feature?: boolean | null;
  insurance_declared_value_cents?: number | null;
  insurance_type?: string | null;
  add_signature_confirmation?: boolean | null;
  gift_card_discount_cents?: number | null;
  restoration_tier?: string | null;
  inbound_method?: string | null;
};

export type BreakdownInput = {
  order: BreakdownOrder;
  cards: readonly { tier?: string | null }[];
  /** What the Instagram feature cost on this order (its service line, else today's price). */
  instagramPaidCents: number;
  /** The order's "pregrade" service line, if any. */
  pregradeService?: { price_cents: number; quantity: number } | null;
  /** Paid again by payment link after a refund (lib/payment-links.ts). */
  repaidCents: number;
};

export type BreakdownOptions = {
  /**
   * The tip the customer signed for at checkout (lib/refund-options.ts
   * orderCharges). The order page leaves it out (it then reads as "Other
   * charges"); the claim documents name it.
   */
  tipCents?: number;
  /** How a tier id reads in the restoration line (the page shows the id). */
  tierLabel?: (tier: string) => string;
  /** The catch-all line's label. */
  otherLabel?: string;
};

export const TAX_RATE = 0.06625;

export function paymentBreakdown(input: BreakdownInput, opts: BreakdownOptions = {}): { rows: BreakdownRow[]; totalCents: number } {
  const { order, cards, instagramPaidCents, pregradeService, repaidCents } = input;
  const tierLabel = opts.tierLabel ?? ((t: string) => t);
  const subtotalCents: number = order.subtotal_cents ?? 0;
  const discountCents: number = order.discount_cents ?? 0;
  const discountPct: number = order.discount_percent ?? 0;
  const shippingCents: number = order.shipping_cents ?? 0;
  const totalCents: number = order.total_cents ?? 0;

  // Re-compute tax using same rate as checkout (tax is on subtotal after best discount)
  // Compute effective discount early for tax base (loyalty overrides affiliate if higher)
  const loyaltyPctEarly: number = order.loyalty_discount_percent ?? 0;
  const loyaltyCentsEarly = loyaltyPctEarly > 0 ? Math.round(subtotalCents * loyaltyPctEarly / 100) : 0;
  const effectiveDiscountForTax = Math.max(discountCents, loyaltyCentsEarly);
  const taxCents = Math.round((subtotalCents - effectiveDiscountForTax) * TAX_RATE);

  // Slab crack from DB column (saved by checkout + webhook)
  const slabCount = order.slab_crack_count ?? 0;
  const slabCents = slabCount * 700;

  // Instagram feature from DB column
  const instagramCents = order.instagram_feature ? instagramPaidCents : 0;

  // Pregrade from its service line (saved by checkout)
  const pregradeCount = pregradeService?.quantity ?? 0;
  const pregradeCents = pregradeService ? pregradeService.price_cents * pregradeService.quantity : 0;

  // Re-compute insurance using same formula as checkout (1.5% × 1.1 markup, min $2.50)
  const declaredValueCents: number = order.insurance_declared_value_cents ?? 0;
  const insuranceType: string | null = order.insurance_type ?? null;
  let insuranceCents = 0;
  if (declaredValueCents > 0 && insuranceType && insuranceType !== "none") {
    const shippoCost = Math.max(Math.round(declaredValueCents * 0.015), 250);
    const perDir = Math.round(shippoCost * 1.1);
    insuranceCents = insuranceType === "round_trip" ? perDir * 2 : perDir;
  }

  // Signature confirmation — read from saved DB field (saved by webhook for new orders)
  const signatureCents = order.add_signature_confirmation ? 500 : 0;

  const gcApplied: number = order.gift_card_discount_cents ?? 0;
  const loyaltyPct: number = order.loyalty_discount_percent ?? 0;
  const loyaltyCents = loyaltyPct > 0 ? Math.round(subtotalCents * loyaltyPct / 100) : 0;
  const effectiveDiscountCents = Math.max(discountCents, loyaltyCents);
  const tipCents = Math.max(0, opts.tipCents ?? 0);
  // Paid again by payment link after a refund: in the total, not in its parts
  const knownSum = subtotalCents - effectiveDiscountCents + taxCents + shippingCents + instagramCents + insuranceCents + slabCents + pregradeCents + signatureCents - gcApplied + repaidCents + tipCents;
  const residual = totalCents - knownSum;
  // Any unaccounted residual > $0.50 is shown as a catch-all for older orders missing data
  const unaccountedCents = residual > 50 ? residual : 0;

  const rows: BreakdownRow[] = [];

  // Restoration per card
  if (cards.length > 0 && subtotalCents > 0) {
    const uniqueTiers = [...new Set(cards.map((c) => c.tier ?? order.restoration_tier).filter(Boolean))];
    if (uniqueTiers.length <= 1) {
      rows.push({ label: `Restoration — ${order.restoration_tier ? tierLabel(order.restoration_tier) : "service"} (${cards.length} card${cards.length !== 1 ? "s" : ""})`, cents: subtotalCents });
    } else {
      rows.push({ label: `Restoration (${cards.length} cards, mixed tiers)`, cents: subtotalCents });
    }
  } else if (subtotalCents > 0) {
    rows.push({ label: "Restoration", cents: subtotalCents });
  }

  if (slabCents > 0) rows.push({ label: `Slab crack × ${slabCount}`, cents: slabCents });
  if (pregradeCents > 0) rows.push({ label: `Pregrade × ${pregradeCount}`, cents: pregradeCents });
  if (instagramCents > 0) rows.push({ label: "Instagram Feature", cents: instagramCents });
  if (loyaltyCents > 0 && loyaltyCents >= discountCents) {
    rows.push({ label: `Loyalty Discount (${loyaltyPct}% off)`, cents: -loyaltyCents, tone: "discount" });
  } else if (effectiveDiscountCents > 0) {
    rows.push({ label: `Discount${discountPct > 0 ? ` (${discountPct}% off)` : ""}`, cents: -effectiveDiscountCents, tone: "discount" });
  }
  rows.push({ label: "Sales Tax (6.625%)", cents: taxCents, tone: "muted" });
  if (shippingCents > 0) rows.push({ label: order.inbound_method === "self_ship" ? "Return shipping (customer ships in)" : order.inbound_method === "dropoff_appt" ? "Return shipping (drop-off appointment)" : "Shipping (prepaid label)", cents: shippingCents, tone: "muted" });
  if (insuranceCents > 0) rows.push({ label: `Insured Shipping (${insuranceType === "round_trip" ? "round trip" : insuranceType === "return" ? "return" : "inbound"})`, cents: insuranceCents, tone: "muted" });
  if (signatureCents > 0) rows.push({ label: "Signature Confirmation", cents: signatureCents, tone: "muted" });
  if (tipCents > 0) rows.push({ label: "Tip", cents: tipCents, tone: "muted" });
  if (unaccountedCents > 0) rows.push({ label: opts.otherLabel ?? "Other charges (slab crack, add-ons — check Stripe)", cents: unaccountedCents, tone: "warn" });
  if (gcApplied > 0) rows.push({ label: "Gift Card Applied", cents: -gcApplied, tone: "discount" });
  if (repaidCents > 0) rows.push({ label: "Paid again by payment link (after the refund)", cents: repaidCents });

  return { rows, totalCents };
}
