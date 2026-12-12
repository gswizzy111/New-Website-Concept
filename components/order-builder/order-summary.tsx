"use client";

import { useId } from "react";
import { formatCurrency } from "@/lib/utils";
import { getCardPriceCents, formatCents } from "@/lib/restoration-tiers";
import type { CardEntry, ShippingRate, InsuranceSelection } from "@/lib/types";
import { INSURANCE_ENABLED } from "@/lib/site-config";
import { computeOrderTotals, tierFor } from "@/lib/order-totals";
import type { RestorationTier, RestorationTierId } from "@/lib/restoration-tiers";
import { Clock } from "lucide-react";
import { BLOCK_TITLE, FORM_PANEL, SUM_TOTAL } from "@/components/checkout/form-styles";
import { MobileTotalBar } from "./mobile-total-bar";
import { PICKUP_OPTION_TITLE } from "@/lib/pickup";
import { RETURN_TOGETHER_NAME, returnBagsLabel, returnShippingName, type ReturnShipMode, type ShippingMethod } from "@/lib/return-shipping";

export interface OrderSummaryProps {
  cards: CardEntry[];
  shippingMethod: ShippingMethod | null;
  selectedRate: ShippingRate | null;
  discountPercent?: number;
  /** The customer's loyalty discount; when it's the one applied, the deduction says so */
  loyaltyPercent?: number;
  isInternational?: boolean;
  selectedTier?: RestorationTierId;
  insurance?: InsuranceSelection;
  addSignatureConfirmation?: boolean;
  instagramFeature?: boolean;
  giftCardAmountCents?: number;
  /** The optional tip chosen on the review step */
  tipCents?: number;
  /** The tiers with the admin's names and prices (lib/live-tiers.ts) */
  tiers?: RestorationTier[];
  /** Cards on 2+ tiers: each tier separately (the default) or everything together in one package */
  returnShipMode?: ReturnShipMode;
  /** Picked up in Ridgewood instead of shipped back (lib/pickup.ts) */
  returnPickup?: boolean;
}

/**
 * Everything the order summary shows, worked out once: the per-tier
 * breakdown, the charges (lib/order-totals.ts) and the turnaround line. The
 * sidebar panel and the phone total bar both read it, so they always agree.
 */
export function summarizeOrder({ cards, shippingMethod, selectedRate, discountPercent = 0, isInternational = false, selectedTier, insurance, addSignatureConfirmation = false, instagramFeature = false, giftCardAmountCents = 0, tipCents: tip = 0, tiers, returnShipMode, returnPickup = false }: OrderSummaryProps) {
  // Only tiers that exist reach the breakdown below (cards without one are skipped)
  const tierOf = (id: RestorationTierId) => tierFor(id, tiers) as RestorationTier;
  // Build per-tier breakdown
  const tierCounts: Partial<Record<RestorationTierId, number>> = {};
  // What each tier's cards cost (Diamond is a percentage of each card's value)
  const tierCents: Partial<Record<RestorationTierId, number>> = {};
  for (const card of cards) {
    const tierId = card.tier ?? selectedTier;
    if (!tierId || !tierFor(tierId, tiers)) continue;
    tierCounts[tierId] = (tierCounts[tierId] ?? 0) + 1;
    const value = Math.round((parseFloat((card.estimated_value ?? "").replace(/[$,]/g, "")) || 0) * 100);
    tierCents[tierId] = (tierCents[tierId] ?? 0) + getCardPriceCents(tierOf(tierId), value);
  }

  const tierEntries = Object.entries(tierCounts) as [RestorationTierId, number][];
  const isMixed = tierEntries.length > 1;

  const totals = computeOrderTotals({
    cards,
    selectedTier,
    tiers,
    shippingMethod,
    selectedRate,
    discountPercent,
    insuranceCents: INSURANCE_ENABLED ? (insurance?.chargeCents ?? 0) : 0,
    addSignatureConfirmation: addSignatureConfirmation && !isInternational,
    instagramFeature,
    giftCardAmountCents,
    tipCents: tip,
    returnShipMode,
    returnPickup,
  });

  // Same wording as the tier's card on the booking page (lib/live-tiers.ts tierTurnaround)
  const turnaroundOf = (t: RestorationTier) => t.turnaround_label ?? `${t.turnaround_min_days}–${t.turnaround_max_days} days`;
  const turnaroundText = isMixed
    ? "Turnaround varies by tier"
    : tierEntries[0]
    ? `Est. turnaround: ${turnaroundOf(tierOf(tierEntries[0][0]))} from receipt`
    : "Est. turnaround: 15–20 days from receipt";

  // "Gold bag, Silver bag": the packages coming back, one per tier
  const returnBags = returnBagsLabel(totals.returnTierGroups, (t) => tierFor(t as RestorationTierId, tiers)?.name);

  return { ...totals, tierOf, tierCents, tierEntries, isMixed, turnaroundText, returnBags };
}

type OrderSummaryData = ReturnType<typeof summarizeOrder>;

/** The summary's lines under its heading: the tiers, every charge, the total and the turnaround. */
function SummaryLines({ cards, shippingMethod, selectedRate, discountPercent = 0, loyaltyPercent = 0, isInternational = false, summary }: OrderSummaryProps & { summary: OrderSummaryData }) {
  const {
    tierOf, tierCents, tierEntries, isMixed, turnaroundText,
    shippingCents, shipping, returnShipments, returnBags, returnShipMode: shipMode, returnPickup: pickup,
    subtotal, discountCents, discountKind, discountPercentApplied, taxCents, signatureCents, insuranceCents,
    slabCrackCount, slabCrackCents, pregradeCount, pregradeCents, instagramCents, tipCents, giftCardCents, total,
  } = summary;

  return (
    <>
      <div className="flex flex-col gap-1.5 rounded-[14px] bg-chalk p-4 text-sm">
        {isMixed ? (
          tierEntries.map(([tierId, count]) => {
            const tier = tierOf(tierId);
            return (
              <div key={tierId} className="flex justify-between text-muted-foreground">
                <span>{tier.name} × {count}</span>
                <span>{formatCents(tierCents[tierId] ?? tier.price_cents * count)}</span>
              </div>
            );
          })
        ) : (
          <>
            <div className="flex justify-between font-bold text-ink">
              <span>{tierEntries[0] ? tierOf(tierEntries[0][0]).name : "Full Restoration & PSA Prep"}</span>
              <span>{cards.length} card{cards.length !== 1 ? "s" : ""}</span>
            </div>
            {tierEntries[0] && (
              <p className="text-xs text-muted-foreground">
                {tierOf(tierEntries[0][0]).pricing_type === "percentage"
                  ? `${((tierOf(tierEntries[0][0]).pricing_rate ?? 0) * 100).toFixed(0)}% of each card's value: ${formatCents(tierCents[tierEntries[0][0]] ?? 0)}`
                  : `${formatCents(tierOf(tierEntries[0][0]).price_cents)} each`}
              </p>
            )}
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 text-[15px]">
        <div className="flex justify-between text-muted-foreground">
          <span>Subtotal</span>
          <span>{formatCurrency(subtotal)}</span>
        </div>
        {discountCents > 0 && (
          <div className="flex justify-between text-success font-semibold">
            <span>
              {discountKind === "bulk"
                ? `Bulk discount (${discountPercentApplied}% off, ${cards.length} cards)`
                : loyaltyPercent > 0 && loyaltyPercent === discountPercent
                ? `Loyalty discount (${discountPercentApplied}% off)`
                : `Discount (${discountPercentApplied}% off)`}
            </span>
            <span>−{formatCurrency(discountCents)}</span>
          </div>
        )}
        <div className="flex justify-between text-muted-foreground">
          <span>Sales Tax (6.625%)</span>
          <span>{formatCurrency(taxCents)}</span>
        </div>
        {selectedRate && pickup ? (
          // Picked up in Ridgewood: a prepaid label's trip to us, and the $0 pickup
          <>
            {shippingMethod === "buy_label" && (
              <div className="flex justify-between gap-3 text-muted-foreground">
                <span>Shipping to us</span>
                <span>{formatCurrency(shippingCents)}</span>
              </div>
            )}
            <div className="flex justify-between gap-3 text-muted-foreground">
              <span>{PICKUP_OPTION_TITLE}</span>
              <span>{formatCurrency(0)}</span>
            </div>
          </>
        ) : selectedRate && shipping && (returnShipments > 1 || shipMode === "together") ? (
          // One package back per tier: the trip to us once, then each package
          // back; or everything together in one package back
          <>
            {shipping.inboundCents > 0 && (
              <div className="flex justify-between gap-3 text-muted-foreground">
                <span>Shipping to us</span>
                <span>{formatCurrency(shipping.inboundCents)}</span>
              </div>
            )}
            <div className="flex justify-between gap-3 text-muted-foreground">
              <span>{shipMode === "together" ? RETURN_TOGETHER_NAME : returnShippingName(returnShipments, returnBags)}</span>
              <span>{formatCurrency(shipping.returnCents)}</span>
            </div>
          </>
        ) : (
          <div className="flex justify-between gap-3 text-muted-foreground">
            <span>{isInternational || shippingMethod === "self_ship" || shippingMethod === "dropoff" ? "Return shipping" : "Shipping"}</span>
            {/* No estimate before a rate is picked: the shipping step quotes it */}
            {selectedRate ? <span>{formatCurrency(shippingCents)}</span> : <span className="text-right text-sm">Added at step 3</span>}
          </div>
        )}
        {signatureCents > 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>Signature Confirmation</span>
            <span>{formatCurrency(signatureCents)}</span>
          </div>
        )}
        {insuranceCents > 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>Insurance</span>
            <span>{formatCurrency(insuranceCents)}</span>
          </div>
        )}
        {slabCrackCents > 0 && (
          <div className="flex justify-between text-ink">
            <span>Slab Cracking × {slabCrackCount}</span>
            <span>{formatCurrency(slabCrackCents)}</span>
          </div>
        )}
        {pregradeCents > 0 && (
          <div className="flex justify-between text-success">
            <span>Pregrade × {pregradeCount}</span>
            <span>{formatCurrency(pregradeCents)}</span>
          </div>
        )}
        {instagramCents > 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>Instagram Feature</span>
            <span>{formatCurrency(instagramCents)}</span>
          </div>
        )}
        {giftCardCents > 0 && (
          <div className="flex justify-between text-success font-semibold">
            <span>Gift Card</span>
            <span>−{formatCurrency(giftCardCents)}</span>
          </div>
        )}
        {tipCents > 0 && (
          <div className="flex justify-between text-muted-foreground">
            <span>Tip</span>
            <span>{formatCurrency(tipCents)}</span>
          </div>
        )}
        <div className={SUM_TOTAL} data-summary-total>
          <span>Total</span>
          <span className="tabular-nums">{formatCurrency(total)}</span>
        </div>
      </div>

      <p className="flex items-center gap-2 rounded-full bg-cobalt-wash px-3.5 py-2 text-sm font-semibold text-cobalt-deep"><Clock aria-hidden className="size-4 shrink-0" strokeWidth={2} />{turnaroundText}</p>
    </>
  );
}

/**
 * The order summary panel. With `phoneBar`, phones also get a total bar
 * pinned to the bottom of the screen (./mobile-total-bar.tsx) whose Details
 * sheet lists these same lines; the desktop sidebar is unchanged.
 */
export function OrderSummary({ phoneBar = false, ...props }: OrderSummaryProps & { phoneBar?: boolean }) {
  const summary = summarizeOrder(props);
  const panelId = useId();
  const lines = <SummaryLines {...props} summary={summary} />;

  return (
    <>
      <div id={panelId} className={`${FORM_PANEL} flex flex-col gap-5`}>
        <h3 className={BLOCK_TITLE}>Order Summary</h3>
        {lines}
      </div>
      {phoneBar && (
        <MobileTotalBar
          total={formatCurrency(summary.total)}
          cardCount={props.cards.length}
          title="Order Summary"
          summaryId={panelId}
          details={<div className="flex flex-col gap-5">{lines}</div>}
        />
      )}
    </>
  );
}
