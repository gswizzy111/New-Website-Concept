"use client";

import { useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCurrency } from "@/lib/utils";
import type { CustomerInfo, ShippingRate } from "@/lib/types";

import { Need, Req } from "@/components/checkout/required";
import { CHOICE, CHOICE_FOCUS, CHOICE_ON, FORM_PANEL, MINI_LABEL, STEP_TITLE, radioMark } from "@/components/checkout/form-styles";
import { cn } from "@/lib/utils";
import { shippingCharge, type ShippingMethod } from "@/lib/return-shipping";
import { DropoffPanel, cashCardsValid, type DropoffCard, type DropoffSelection } from "@/components/dropoff";
import { PICKUP_OPTION_LINE, PICKUP_OPTION_TITLE, PICKUP_RATE } from "@/lib/pickup";

export type { DropoffCard };
/** The drop-off choices (docs/dropoff/SPEC.md): the requested slot (ISO instant), how they pay, and the cash card form */
export type DropoffChoice = DropoffSelection;
export const emptyDropoff = (): DropoffChoice => ({ slotIso: null, payment: "online", cards: [] });
/** Ready to continue: a time, a payment choice, and the card form when paying cash */
export const dropoffReady = (d: DropoffChoice) =>
  !!d.slotIso && (d.payment === "online" || (d.payment === "cash" && cashCardsValid(d.cards)));

// A shipping-method card: a wrapper whose header is the button, with the rate
// buttons as its siblings (a button can't hold other buttons).
const METHOD_ON =
  "bg-white shadow-[inset_0_0_0_2.5px_var(--cobalt),var(--panel-shadow)] hover:shadow-[inset_0_0_0_2.5px_var(--cobalt),var(--panel-shadow)]";
const METHOD_HEAD = cn("w-full rounded-[22px] p-5 text-left sm:p-6", CHOICE_FOCUS);
// Lines the rates up under the card's text (radio 20px + 0.875rem gap).
const METHOD_RATES =
  "-mt-1 flex flex-col gap-2 pr-5 pb-5 pl-[calc(1.25rem+20px+0.875rem)] sm:-mt-2 sm:pr-6 sm:pb-6 sm:pl-[calc(1.5rem+20px+0.875rem)]";
interface StepShippingProps {
  customer: CustomerInfo;
  shippingMethod: ShippingMethod | null;
  selectedRate: ShippingRate | null;
  onMethodChange: (method: ShippingMethod) => void;
  /** Drop off in Ridgewood: the requested time, payment and cash card form (components/dropoff) */
  dropoff?: DropoffChoice;
  onDropoffChange?: (d: DropoffChoice) => void;
  /** The cash card form's starting rows: the cards from step 1 */
  dropoffPrefill?: DropoffCard[];
  onRateChange: (rate: ShippingRate | null) => void;
  /**
   * Pick up in Ridgewood instead of shipping back (lib/pickup.ts), $0. Sent
   * your own way or dropped off: picking it sets the rate to PICKUP_RATE. With
   * a prepaid label: the label's rate stays (the trip to us, charged once).
   */
  returnPickup?: boolean;
  onReturnPickupChange?: (pickup: boolean) => void;
  /** The customer pressed Continue with something missing: outline it in red */
  showMissing?: boolean;
  /** Packages coming back: one per tier on the order, or 1 when they come back together (lib/return-shipping.ts) */
  returnShipments?: number;
  /** Those packages, "Gold bag, Silver bag" */
  returnBags?: string;
  /** Cards on 2+ tiers: "How should we send your cards back?" (./return-ship-choice.tsx), under the rates */
  returnShipChoice?: React.ReactNode;
}

export function StepShipping({
  customer,
  shippingMethod,
  selectedRate,
  onMethodChange,
  onRateChange,
  showMissing = false,
  returnShipments = 1,
  returnBags = "",
  returnShipChoice = null,
  dropoff,
  onDropoffChange,
  dropoffPrefill = [],
  returnPickup = false,
  onReturnPickupChange,
}: StepShippingProps) {
  const [rates, setRates] = useState<ShippingRate[]>([]);
  const [loadingRates, setLoadingRates] = useState(false);
  const [ratesError, setRatesError] = useState("");
  // Bumped by "Try again" to fetch the rates again
  const [ratesAttempt, setRatesAttempt] = useState(0);

  const isInternational = !!(customer.country && customer.country !== "US");
  // Read by the rate fetches when they answer (the customer may pick pickup while they load)
  const pickupRef = useRef(returnPickup);
  useEffect(() => { pickupRef.current = returnPickup; }, [returnPickup]);
  /** Picked up, with no rate needed: sent their own way or dropped off (for the rate fetches) */
  const pickupOnly = (method: ShippingMethod | null) => pickupRef.current && method !== "buy_label";

  // The prepaid label is priced from the trip to us, paid twice (to
  // us and back); shipping your own way pays for the trip back, once, quoted
  // from us to you. Cards on more than one tier come back in one package per
  // tier, each at the same rate. The server looks the rate up again at checkout.
  // Picked up with a prepaid label: only the trip to us is charged
  const priced = (r: ShippingRate, method: ShippingMethod, pickup: boolean): ShippingRate =>
    ({ ...r, trip_cents: r.amount_cents, amount_cents: shippingCharge(method, r.amount_cents, returnShipments, pickup && method === "buy_label").totalCents });
  const priceOf = (r: ShippingRate) => (shippingMethod ? priced(r, shippingMethod, returnPickup).amount_cents : r.amount_cents);
  // Several packages back: said under the rates (one tier: nothing more is shown)
  const packagesNote = returnShipments > 1 && !returnPickup
    ? `Each tier ships back to you in its own package (${returnBags}), so this price covers ${shippingMethod === "buy_label" ? "shipping to us + " : ""}${returnShipments} return shipments.`
    : null;

  // For international: auto-select self_ship and fetch return rates (business → customer)
  useEffect(() => {
    if (!isInternational) return;
    if (shippingMethod !== "self_ship") {
      onMethodChange("self_ship");
      onRateChange(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isInternational]);

  useEffect(() => {
    if (isInternational && shippingMethod === "self_ship") {
      setLoadingRates(true);
      setRatesError("");
      fetch("/api/shipping/rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to_address: {
            name: customer.name,
            street1: customer.street1,
            street2: customer.street2,
            city: customer.city,
            state: customer.state,
            zip: customer.zip,
            country: customer.country,
            phone: customer.phone,
            email: customer.email,
          },
          parcel: { length: 7, width: 5, height: 1, weight: 16 },
          from_business: true,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.rates && data.rates.length > 0) {
            setRates(data.rates);
            onRateChange(pickupOnly("self_ship") ? PICKUP_RATE : priced(data.rates[0], "self_ship", false));
          } else {
            setRatesError("Could not load return shipping rates. Please contact us.");
          }
        })
        .catch(() => setRatesError("Could not load return shipping rates."))
        .finally(() => setLoadingRates(false));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isInternational, shippingMethod]);

  useEffect(() => {
    if (isInternational || !shippingMethod) return;
    let stale = false;
    // Keep the same service when the rates are fetched again
    const previous = selectedRate;
    onRateChange(pickupOnly(shippingMethod) ? PICKUP_RATE : null);
    setRates([]);
    setLoadingRates(true);
    setRatesError("");
    fetch("/api/shipping/rates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to_address: {
          name: customer.name,
          street1: customer.street1,
          street2: customer.street2,
          city: customer.city,
          state: customer.state,
          zip: customer.zip,
          country: customer.country || "US",
          phone: customer.phone,
          email: customer.email,
        },
        parcel: { length: 7, width: 5, height: 1, weight: 16 },
        // Self-ship and drop-off: only the trip back, quoted from us to them
        from_business: shippingMethod !== "buy_label",
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (stale) return;
        if (data.rates && data.rates.length > 0) {
          const all: ShippingRate[] = data.rates;
          // Only show Priority/Express options for restoration labels
          const expedited = all.filter((r) => /priority|express/i.test(r.service_level));
          const filtered = expedited.length > 0 ? expedited : all;
          setRates(filtered);
          const pick = filtered.find((r) => previous && r.carrier === previous.carrier && r.service_level === previous.service_level) ?? filtered[0];
          onRateChange(pickupOnly(shippingMethod) ? PICKUP_RATE : priced(pick, shippingMethod, pickupRef.current));
        } else {
          setRatesError("Could not load shipping rates for this address. Check it on the previous step, or");
        }
      })
      .catch(() => { if (!stale) setRatesError("Could not load shipping rates."); })
      .finally(() => { if (!stale) setLoadingRates(false); });
    return () => { stale = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shippingMethod, ratesAttempt]);

  /** The rate choices inside the chosen method's card, priced for its trips. */
  function rateOptions(note: string, daysText: (days: number) => string) {
    return (
      <>
        {loadingRates && (
          <>
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </>
        )}
        {ratesError && (
          <p className="text-sm text-destructive">
            {ratesError}{" "}
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => { e.stopPropagation(); setRatesAttempt((n) => n + 1); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setRatesAttempt((n) => n + 1); } }}
              className="font-semibold underline underline-offset-2 cursor-pointer"
            >
              Try again
            </span>
          </p>
        )}
        {!loadingRates && rates.length > 0 && (
          <p className="text-xs text-muted-foreground mb-1">{note}</p>
        )}
        {!loadingRates && rates.length > 0 && packagesNote && (
          <p className="text-xs font-semibold text-ink mb-1">{packagesNote}</p>
        )}
        {!loadingRates && rates.map((rate) => {
          const chosen = selectedRate?.object_id === rate.object_id;
          return (
            <button
              key={rate.object_id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (!shippingMethod) return;
                // A rate back instead of pickup (with a prepaid label the pickup choice is its own, below)
                const pickup = shippingMethod === "buy_label" && returnPickup;
                if (shippingMethod !== "buy_label") {
                  pickupRef.current = false;
                  onReturnPickupChange?.(false);
                }
                onRateChange(priced(rate, shippingMethod, pickup));
              }}
              aria-pressed={chosen}
              className={cn("flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left", CHOICE, CHOICE_FOCUS, chosen && CHOICE_ON)}
            >
              <div className="flex items-center gap-3">
                <span aria-hidden className={radioMark(chosen)} />
                <div>
                  <p className="text-[15px] font-bold text-ink">
                    {rate.carrier} — {rate.service_level}
                  </p>
                  {rate.days && (
                    <p className="text-xs text-muted-foreground">{daysText(rate.days)}</p>
                  )}
                </div>
              </div>
              <span className={cn("shrink-0 font-heading text-[1.5rem] font-black tabular-nums", chosen ? "text-cobalt-deep" : "text-ink")}>{formatCurrency(priceOf(rate))}</span>
            </button>
          );
        })}
      </>
    );
  }

  /** "Pick up in Ridgewood, NJ" at $0, in the list of ways back (self-ship, drop-off, international). */
  function pickupOption() {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          pickupRef.current = true;
          onReturnPickupChange?.(true);
          onRateChange(PICKUP_RATE);
        }}
        aria-pressed={returnPickup}
        className={cn("flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left", CHOICE, CHOICE_FOCUS, returnPickup && CHOICE_ON)}
      >
        <div className="flex items-center gap-3">
          <span aria-hidden className={radioMark(returnPickup)} />
          <div>
            <p className="text-[15px] font-bold text-ink">{PICKUP_OPTION_TITLE}</p>
            <p className="text-xs text-muted-foreground">{PICKUP_OPTION_LINE}</p>
          </div>
        </div>
        <span className={cn("shrink-0 font-heading text-[1.5rem] font-black tabular-nums", returnPickup ? "text-cobalt-deep" : "text-ink")}>{formatCurrency(0)}</span>
      </button>
    );
  }

  /** With a prepaid label: ship them back (the rate covers both ways) or pick them up (the rate covers the trip to us). */
  function labelReturnChoice() {
    const choose = (pickup: boolean) => {
      pickupRef.current = pickup;
      onReturnPickupChange?.(pickup);
      if (selectedRate) {
        const trip = selectedRate.trip_cents ?? selectedRate.amount_cents;
        onRateChange({ ...selectedRate, trip_cents: trip, amount_cents: shippingCharge("buy_label", trip, returnShipments, pickup).totalCents });
      }
    };
    return (
      <div className="mt-2 flex flex-col gap-2">
        <p className={`${MINI_LABEL} text-ink`}>Getting your cards back<Req /></p>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); choose(false); }}
          aria-pressed={!returnPickup}
          className={cn("flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left", CHOICE, CHOICE_FOCUS, !returnPickup && CHOICE_ON)}
        >
          <span aria-hidden className={radioMark(!returnPickup)} />
          <p className="text-[15px] font-bold text-ink">Ship them back to me</p>
        </button>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); choose(true); }}
          aria-pressed={returnPickup}
          className={cn("flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left", CHOICE, CHOICE_FOCUS, returnPickup && CHOICE_ON)}
        >
          <div className="flex items-center gap-3">
            <span aria-hidden className={radioMark(returnPickup)} />
            <div>
              <p className="text-[15px] font-bold text-ink">{PICKUP_OPTION_TITLE}</p>
              <p className="text-xs text-muted-foreground">{PICKUP_OPTION_LINE}</p>
            </div>
          </div>
          <span className={cn("shrink-0 font-heading text-[1.5rem] font-black tabular-nums", returnPickup ? "text-cobalt-deep" : "text-ink")}>{formatCurrency(0)}</span>
        </button>
      </div>
    );
  }

  // ── International layout ──────────────────────────────────────────────────
  if (isInternational) {
    return (
      <div className="flex flex-col gap-6">
        <div>
          <h2 className={`${STEP_TITLE} mb-4`}>
            Shipping for international orders
          </h2>
          <p className="lead text-ink-soft">
            You&apos;ll ship your cards to us, and we&apos;ll ship them back when done.
          </p>
        </div>

        {/* Inbound — customer ships themselves */}
        <div className={FORM_PANEL}>
          <p className="mb-2 font-heading text-[1.5rem] leading-none font-extrabold text-ink">Sending your cards to us</p>
          <p className="text-sm text-muted-foreground">
            Use FedEx, DHL, or your local postal service to ship to our US address. You&apos;ll receive the full address after checkout. Use a tracked, insured method.
          </p>
        </div>

        {/* Return shipping — we ship back, they pay now */}
        <div className={FORM_PANEL}>
          <p className="mb-2 font-heading text-[1.5rem] leading-none font-extrabold text-ink">Return shipping — we ship your cards back</p>
          <p className="text-sm text-muted-foreground mb-4">
            Select a return shipping option below. This is paid now so we can ship your restored cards back to you.
          </p>
          {packagesNote && <p className="mb-4 text-sm font-semibold text-ink">{packagesNote}</p>}

          <Need missing={showMissing && !selectedRate} note="Choose a return shipping option.">
          {loadingRates && (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          )}
          {ratesError && <p className="text-sm text-destructive">{ratesError}</p>}
          {!loadingRates && rates.map((rate) => (
            <button
              key={rate.object_id}
              type="button"
              onClick={() => {
                pickupRef.current = false;
                onReturnPickupChange?.(false);
                onRateChange(priced(rate, "self_ship", false));
              }}
              aria-pressed={selectedRate?.object_id === rate.object_id}
              className={cn("mb-3 flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left", CHOICE, CHOICE_FOCUS, selectedRate?.object_id === rate.object_id && CHOICE_ON)}
            >
              <div className="flex items-center gap-3">
                <span aria-hidden className={radioMark(selectedRate?.object_id === rate.object_id)} />
                <div>
                <p className="text-[15px] font-bold text-ink">
                  {rate.carrier} — {rate.service_level}
                </p>
                {rate.days && (
                  <p className="text-xs text-muted-foreground">Est. {rate.days} business days</p>
                )}
                </div>
              </div>
              <span className="shrink-0 font-heading text-[1.5rem] font-black tabular-nums text-ink">{formatCurrency(shippingCharge("self_ship", rate.amount_cents, returnShipments).totalCents)}</span>
            </button>
          ))}
          {pickupOption()}
          </Need>
        </div>

        {returnShipChoice}
      </div>
    );
  }

  // ── Domestic layout ───────────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className={STEP_TITLE}>
          How will you send your cards to us?<Req />
        </h2>
      </div>

      <Need missing={showMissing && !shippingMethod} note="Choose how you'll send your cards." className="flex flex-col gap-4">
        {/* Buy label */}
        <div className={cn("w-full rounded-[22px]", CHOICE, shippingMethod === "buy_label" ? METHOD_ON : "shadow-[inset_0_0_0_1.5px_var(--line-strong)]")}>
          <button
            type="button"
            onClick={() => onMethodChange("buy_label")}
            aria-pressed={shippingMethod === "buy_label"}
            className={METHOD_HEAD}
          >
            <div className="flex items-start gap-3.5">
              <span aria-hidden className={cn(radioMark(shippingMethod === "buy_label"), "mt-1")} />
              <div className="flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-heading text-[1.5rem] leading-none font-extrabold text-ink">Buy a prepaid shipping label</p>
                  <span className="sticker sticker-sun sticker-sm" style={{ ["--tilt" as string]: "-2deg" }}>
                    Recommended
                  </span>
                </div>
                <p className="text-sm text-muted-foreground mt-1">
                  We generate a prepaid label and email it to you. Print, tape it on, and drop it off. Includes tracking. Insured shipping and signature confirmation are optional add-ons at checkout.
                </p>
              </div>
            </div>
          </button>
          {shippingMethod === "buy_label" && (
            <Need missing={showMissing && !selectedRate} note="Choose a shipping option." className={METHOD_RATES}>
              {rateOptions(returnPickup ? "Price covers shipping to us." : "Price covers shipping to us + return shipping back to you.", (days) => `Est. ${days} business days each way`)}
              {labelReturnChoice()}
            </Need>
          )}
        </div>

        {/* Self ship */}
        <div className={cn("w-full rounded-[22px]", CHOICE, shippingMethod === "self_ship" ? METHOD_ON : "shadow-[inset_0_0_0_1.5px_var(--line-strong)]")}>
          <button
            type="button"
            onClick={() => onMethodChange("self_ship")}
            aria-pressed={shippingMethod === "self_ship"}
            className={METHOD_HEAD}
          >
            <div className="flex items-start gap-3.5">
              <span aria-hidden className={cn(radioMark(shippingMethod === "self_ship"), "mt-1")} />
              <div className="flex-1">
                <p className="font-heading text-[1.5rem] leading-none font-extrabold text-ink">I&apos;ll ship them myself</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Use your own carrier and packaging. We&apos;ll send you our shipping address after checkout. Be sure to use a tracked, insured method.
                </p>
              </div>
            </div>
          </button>
          {shippingMethod === "self_ship" && (
            <Need missing={showMissing && !selectedRate} note="Choose a return shipping option." className={METHOD_RATES}>
              <p className={`${MINI_LABEL} text-ink`}>Return shipping back to you<Req /></p>
              {rateOptions("You pay for the trip back now; we ship your restored cards back with a tracked label.", (days) => `Est. ${days} business days`)}
              {pickupOption()}
            </Need>
          )}
        </div>
        {/* Drop off in Ridgewood (docs/dropoff/SPEC.md): the town only, never the address */}
        <div className={cn("w-full rounded-[22px]", CHOICE, shippingMethod === "dropoff" ? METHOD_ON : "shadow-[inset_0_0_0_1.5px_var(--line-strong)]")}>
          <button
            type="button"
            onClick={() => onMethodChange("dropoff")}
            aria-pressed={shippingMethod === "dropoff"}
            className={METHOD_HEAD}
          >
            <div className="flex items-start gap-3.5">
              <span aria-hidden className={cn(radioMark(shippingMethod === "dropoff"), "mt-1")} />
              <div className="flex-1">
                <p className="font-heading text-[1.5rem] leading-none font-extrabold text-ink">Drop off in Ridgewood, NJ</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Request a time to hand your cards over in person. We&apos;ll send the exact address once your time is approved.
                </p>
              </div>
            </div>
          </button>
          {shippingMethod === "dropoff" && (
            <div className={METHOD_RATES}>
              {/* Its own required notes for the time and the cash card list */}
              <DropoffPanel
                initialCards={dropoff?.cards.length ? dropoff.cards : dropoffPrefill}
                initialSlotIso={dropoff?.slotIso ?? null}
                initialPayment={dropoff?.payment ?? "online"}
                showMissing={showMissing}
                onChange={(d) => onDropoffChange?.(d)}
                className="mb-2"
              />
              <Need missing={showMissing && !selectedRate} note="Choose a return shipping option." className="flex flex-col gap-2">
                <p className={`${MINI_LABEL} text-ink`}>Return shipping back to you<Req /></p>
                {rateOptions("You pay for the trip back now; we ship your restored cards back with a tracked label.", (days) => `Est. ${days} business days`)}
                {pickupOption()}
              </Need>
            </div>
          )}
        </div>
      </Need>

      {returnShipChoice}
    </div>
  );
}
