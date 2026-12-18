"use client";

import { ArrowLeft, Camera, Check, Hammer, Mailbox, MapPin, Package, Plus, Sparkles, X } from "lucide-react";
import { SigningSection, emptySigning, signingReady, slabSigned, submittedSigning, type SigningState, type SlabCard } from "@/components/checkout/signing-section";
import { SlabAuthorizationDialog } from "@/components/checkout/slab-authorization-dialog";
import { Need, Req, revealMissing } from "@/components/checkout/required";
import { CardIdentityFields, emptyIdentity, identityPayload, type CardIdentity } from "@/components/checkout/card-identity-fields";
import { InsuranceElectionBox, type InsuranceElection } from "@/components/checkout/insurance-election";
import { SIGN_BUTTON_LABEL, VALUE_HELP } from "@/lib/legal/current-terms";
import { useAccountPrefill } from "@/lib/use-account-prefill";
import type { DropoffCard as PanelCard } from "@/components/dropoff/cash-card-form";
import { trackCheckout } from "@/lib/checkout-funnel";
import { useState, useCallback, useEffect, useId, useMemo } from "react";
import Link from "next/link";
import { PhotoUploader } from "@/components/order-builder/photo-uploader";
import { MobileTotalBar } from "@/components/order-builder/mobile-total-bar";
import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { US_STATES } from "@/lib/constants";
import { bulkDiscountCentsOf, bulkDiscountPercent } from "@/lib/bulk-pricing";
import { FIELD_MESSAGES, isUSState, isValidEmail, isValidPhone } from "@/lib/checkout-validation";
import { FieldNote } from "@/components/checkout/field-note";
import { SmsOrderNotice } from "@/components/checkout/sms-opt-in";
import { InstagramField } from "@/components/checkout/instagram-field";
import { DropoffPanel } from "@/components/dropoff";
import { PICKUP_OPTION_LINE, PICKUP_OPTION_TITLE } from "@/lib/pickup";

/** What the drop-off panel reports (docs/dropoff/SPEC.md): the requested slot, how they'll pay, the cards they'll bring. */
type DropoffCard = { name: string; set?: string | null; year?: string | null; value_cents?: number | null; notes?: string | null };
type DropoffChoice = { slotIso: string | null; payment: "online" | "cash" | null; cards: DropoffCard[] };

type CardRow = CardIdentity & {
  id: string;
  name: string;
  declaredValueDollars: string;
  photoUrls: string[];
  /** Open this card's graded holder ($7, needs its own signed authorization) */
  slab: boolean;
};

type ShippingRate = {
  id: string;
  carrier: string;
  service: string;
  amount_cents: number;
  estimated_days: number | null;
  duration_terms: string | null;
};

const HIGH_VALUE_THRESHOLD_CENTS = 150000; // $1,500
const NJ_TAX_RATE = 0.06625;

function estimateInsuranceCents(declaredValueCents: number): number {
  if (declaredValueCents <= 0) return 0;
  return Math.max(100, Math.round(declaredValueCents * 0.015));
}

function fmt(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function emptyCard(): CardRow {
  return { id: crypto.randomUUID(), name: "", declaredValueDollars: "", photoUrls: [], slab: false, ...emptyIdentity() };
}

function etaLabel(rate: ShippingRate): string {
  if (rate.estimated_days !== null) {
    return rate.estimated_days === 1 ? "1 business day" : `${rate.estimated_days} business days`;
  }
  return rate.duration_terms ?? "Delivery time varies";
}

interface PrepOrderFormProps {
  standardPriceCents: number;
  preGradePriceCents: number;
  slabCrackPriceCents: number;
  /** Instagram updates are set up: the optional Instagram field */
  instagramUpdates?: boolean;
}

export function PrepOrderForm({ standardPriceCents, preGradePriceCents, slabCrackPriceCents, instagramUpdates = false }: PrepOrderFormProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  // Pressed the sign button with something missing: outline it in red
  const [showMissing, setShowMissing] = useState(false);

  // Customer
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [instagram, setInstagram] = useState("");
  // Email and phone are checked once the customer has typed in them and moved on
  const [leftEmail, setLeftEmail] = useState(false);
  const [leftPhone, setLeftPhone] = useState(false);

  // Cards
  const [cards, setCards] = useState<CardRow[]>([emptyCard()]);
  // Field ids from useId + position: card.id is a random UUID that differs between server and browser
  const cardsUid = useId();

  // Add-ons
  const [addPreGrade, setAddPreGrade] = useState(false);

  // The signatures and consents for the Terms of Service v1.0 (components/checkout/signing-section.tsx)
  const [signing, setSigning] = useState<SigningState>(emptySigning());
  // The card whose slab authorization pop-up is open
  const [slabDialogId, setSlabDialogId] = useState<string | null>(null);
  const [insuranceElection, setInsuranceElection] = useState<InsuranceElection>(null);

  // Shipping
  const [shippingMethod, setShippingMethod] = useState<"buy_label" | "self_ship" | "dropoff">("buy_label");
  // Drop off in Ridgewood, NJ: priced like self_ship (return shipping only)
  const [dropoff, setDropoff] = useState<DropoffChoice>({ slotIso: null, payment: null, cards: [] });
  const [dropoffValid, setDropoffValid] = useState(false);
  const isDropoff = shippingMethod === "dropoff";
  const payCash = isDropoff && dropoff.payment === "cash";
  // PSA Prep is US and Puerto Rico only (Puerto Rico is in the state list)
  const country = "US";
  const [street1, setStreet1] = useState("");
  const [street2, setStreet2] = useState("");
  const [city, setCity] = useState("");
  const [stateCode, setStateCode] = useState("");
  const [zip, setZip] = useState("");
  // Signed in: fill contact and address from the account (only empty fields)
  useAccountPrefill((p) => {
    setName((v) => v || p.name);
    setEmail((v) => v || p.email);
    setPhone((v) => v || p.phone);
    if (p.address) {
      const a = p.address;
      setStreet1((v) => v || a.street1);
      setStreet2((v) => v || a.street2);
      setCity((v) => v || a.city);
      setStateCode((v) => v || a.state);
      setZip((v) => v || a.zip);
    }
  });

  // Rate fetching
  const [rates, setRates] = useState<ShippingRate[]>([]);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [ratesError, setRatesError] = useState("");
  const [ratesFetchedFor, setRatesFetchedFor] = useState("");
  const [selectedRate, setSelectedRate] = useState<ShippingRate | null>(null);
  // Pick up in Ridgewood instead of shipping back, $0 (lib/pickup.ts). Sent our
  // own way or dropped off: no rate is needed. With a prepaid label its rate is
  // the trip to us, charged once.
  const [returnPickup, setReturnPickup] = useState(false);
  const pickupOnly = returnPickup && shippingMethod !== "buy_label";
  const shippingChosen = !!selectedRate || pickupOnly;

  // Insurance (only the prepaid label's trip to us can be insured through us)
  const [insuranceValueDollars, setInsuranceValueDollars] = useState("");

  const [notes, setNotes] = useState("");
  const [socialHandle, setSocialHandle] = useState("");

  // Creator or coupon code
  const [codeInput, setCodeInput] = useState("");
  const [appliedCode, setAppliedCode] = useState("");
  const [codeStatus, setCodeStatus] = useState<"idle" | "checking" | "valid" | "invalid">("idle");
  const [discountPercent, setDiscountPercent] = useState(0);

  // Checkout funnel (lib/checkout-funnel.ts): the one-page prep form is step 1
  useEffect(() => { trackCheckout("prep", "step_view", { step: 1 }); }, []);

  function resetAddress() {
    setSelectedRate(null);
    setRates([]);
    setRatesFetchedFor("");
  }

  async function applyCode() {
    const trimmed = codeInput.trim();
    if (!trimmed || trimmed === appliedCode) return;
    setCodeStatus("checking");
    try {
      const res = await fetch(`/api/affiliates/validate?code=${encodeURIComponent(trimmed)}`);
      const data = await res.json();
      if (res.ok && data.ok) {
        setAppliedCode(trimmed);
        setDiscountPercent(data.discount_percent ?? 0);
        setCodeStatus("valid");
        return;
      }
    } catch {}
    setAppliedCode("");
    setDiscountPercent(0);
    setCodeStatus("invalid");
  }

  function addCard() { setCards((p) => [...p, emptyCard()]); }
  function removeCard(id: string) { setCards((p) => p.filter((c) => c.id !== id)); }
  function updateCardName(id: string, v: string) { setCards((p) => p.map((c) => c.id === id ? { ...c, name: v } : c)); }
  function updateCardValue(id: string, v: string) { setCards((p) => p.map((c) => c.id === id ? { ...c, declaredValueDollars: v } : c)); }
  function updateCardPhotos(id: string, urls: string[]) { setCards((p) => p.map((c) => c.id === id ? { ...c, photoUrls: urls } : c)); }
  function updateCard(id: string, patch: Partial<CardRow>) { setCards((p) => p.map((c) => c.id === id ? { ...c, ...patch } : c)); }

  const filledCards = cards.filter((c) => c.name.trim());
  const addInsurance = shippingMethod === "buy_label" && insuranceElection === "purchased";
  const slabCardOf = (c: CardRow): SlabCard => ({
    index: filledCards.indexOf(c),
    id: c.id,
    details: { card_name: c.name.trim(), ...identityPayload(c), declared_value_cents: cardValueCents(c) },
  });
  const slabCards: SlabCard[] = filledCards.flatMap((c) => (c.slab ? [slabCardOf(c)] : []));
  const slabDialogRow = cards.find((c) => c.id === slabDialogId);
  const slabDialogCard = slabDialogRow ? slabCardOf(slabDialogRow) : null;
  // Picking slab removal opens its authorization; closing it unsigned takes the slab off
  function closeSlabDialog(signed: boolean) {
    if (!signed && slabDialogId) updateCard(slabDialogId, { slab: false });
    setSlabDialogId(null);
  }
  const slabCrackCount = slabCards.length;

  function cardValueCents(card: CardRow): number {
    return Math.round((parseFloat(card.declaredValueDollars.replace(/[^0-9.]/g, "")) || 0) * 100);
  }

  function cardPrepCents(card: CardRow): number {
    const val = cardValueCents(card);
    if (val >= HIGH_VALUE_THRESHOLD_CENTS) return Math.round(val * 0.02);
    return standardPriceCents;
  }

  function cardPriceLabel(card: CardRow): string {
    const val = cardValueCents(card);
    if (val === 0) return fmt(standardPriceCents);
    if (val >= HIGH_VALUE_THRESHOLD_CENTS) return `${fmt(Math.round(val * 0.02))} (2%)`;
    return fmt(standardPriceCents);
  }

  const prepSubtotal = filledCards.reduce((sum, c) => sum + cardPrepCents(c), 0);
  const preGradeSubtotal = addPreGrade ? filledCards.length * preGradePriceCents : 0;
  const slabCrackSubtotal = slabCrackCount * slabCrackPriceCents;
  const serviceSubtotal = prepSubtotal + preGradeSubtotal + slabCrackSubtotal;
  // A creator or coupon code comes off the whole service subtotal (prep,
  // Pre-Grade Assessment and slab removal), as on thecarddoc1.com
  const codeDiscountCents = discountPercent > 0 ? Math.round(serviceSubtotal * discountPercent / 100) : 0;
  // Bulk pricing, as the checkout charges it: 10+ cards 10% off, 20+ 15% off
  // the per-card prep price of every card, including cards $1,500 and over
  // (not the add-ons or shipping). Discounts don't combine: the bulk discount
  // applies only when it is bigger than the code's (/api/prep/checkout)
  const bulkPercent = bulkDiscountPercent(filledCards.length);
  const bulkCents = bulkDiscountCentsOf(prepSubtotal, bulkPercent);
  const bulkWon = bulkCents > codeDiscountCents;
  const bulkDiscountCents = bulkWon ? bulkCents : 0;
  const discountCents = bulkWon ? bulkCents : codeDiscountCents;
  // NJ tax is on the subtotal after discount
  const taxCents = Math.round((serviceSubtotal - discountCents) * NJ_TAX_RATE);
  // The prepaid label pays the rate twice (to us and back); shipping your own
  // way pays it once, for the trip back to you
  // (picked up: the prepaid label's trip to us only, or nothing)
  const shippingTrips = shippingMethod === "buy_label" ? (returnPickup ? 1 : 2) : 1;
  const shippingCents = pickupOnly ? 0 : (selectedRate?.amount_cents ?? 0) * shippingTrips;
  const insuranceDeclaredValueCents = addInsurance ? Math.round((parseFloat(insuranceValueDollars) || 0) * 100) : 0;
  const estimatedInsuranceCents = estimateInsuranceCents(insuranceDeclaredValueCents);
  const totalEstimate = serviceSubtotal - discountCents + taxCents + shippingCents + estimatedInsuranceCents;
  // The cash form's rows start from the cards entered above (stable between
  // renders unless a card's details change)
  const dropoffPrefillKey = JSON.stringify(filledCards.map((c) => [c.name.trim(), c.card_set.trim(), c.card_year.trim(), cardValueCents(c)]));
  const dropoffPrefill = useMemo<PanelCard[]>(
    () => (JSON.parse(dropoffPrefillKey) as [string, string, string, number][]).map(([n, set, year, cents]) => ({
      name: n, set: set || "", year: year || "", valueCents: cents || 0, notes: "",
    })),
    [dropoffPrefillKey],
  );
  const totalDeclaredValueCents = filledCards.reduce((sum, c) => sum + cardValueCents(c), 0);

  // Rates are quoted per address and per method (to us, or back to you)
  const addressFingerprint = [shippingMethod, country, street1.trim(), street2.trim(), city.trim(), stateCode.trim(), zip.trim()].join("|");
  const addressComplete = !!(
    street1.trim() && city.trim() && zip.trim() && stateCode
  );
  const addressChangedSinceFetch = rates.length > 0 && ratesFetchedFor !== addressFingerprint;

  const fetchRates = useCallback(async () => {
    setRatesError("");
    setRatesLoading(true);
    setSelectedRate(null);
    const totalValueUsd = totalDeclaredValueCents > 0 ? totalDeclaredValueCents / 100 : filledCards.length * 25;
    try {
      // The prepaid label is quoted from the customer to us; self-ship's paid
      // return is quoted for the trip it pays for, from us to the customer.
      const res = shippingMethod !== "buy_label"
        ? await fetch("/api/shipping/rates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to_address: {
              name: name.trim(), email: email.trim(), phone: phone.trim(), street1: street1.trim(), street2: street2.trim(),
              city: city.trim(), state: stateCode.trim(), zip: zip.trim(), country,
            },
            parcel: { length: 6, width: 4, height: 2, weight: 8 },
            from_business: true,
          }),
        })
        : await fetch("/api/prep/rates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            // The label's sender details (USPS requires an email on the from-address)
            name: name.trim() || undefined,
            email: email.trim() || undefined,
            phone: phone.trim() || undefined,
            street1: street1.trim(),
            street2: street2.trim() || undefined,
            city: city.trim(),
            state: stateCode.trim() || undefined,
            zip: zip.trim(),
            country,
            card_count: Math.max(1, filledCards.length),
            total_value_usd: totalValueUsd,
          }),
        });
      const data = await res.json();
      const quoted: ShippingRate[] | null = !res.ok || !data.rates?.length
        ? null
        : shippingMethod !== "buy_label"
          ? (data.rates as { object_id: string; carrier: string; service_level: string; amount_cents: number; days: number | null; duration_terms: string }[])
            .map((r) => ({ id: r.object_id, carrier: r.carrier, service: r.service_level, amount_cents: r.amount_cents, estimated_days: r.days, duration_terms: r.duration_terms || null }))
          : data.rates;
      if (!quoted) {
        setRatesError(data.error && shippingMethod === "buy_label" ? data.error : "Could not fetch rates. Please try again.");
        setRates([]);
      } else {
        setRates(quoted);
        setRatesFetchedFor(addressFingerprint);
      }
    } catch {
      setRatesError("Network error fetching rates. Please try again.");
      setRates([]);
    } finally {
      setRatesLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [street1, street2, city, stateCode, zip, country, addressFingerprint, filledCards.length, totalDeclaredValueCents, shippingMethod]);

  // Field ids, so the list of problems can take the customer to each one
  const cardNameId = (i: number) => `prep-${cardsUid}-${i}-card-name`;
  const cardValueId = (i: number) => `prep-${cardsUid}-${i}-declared`;
  // A card needs its name once it has a declared value; with no card named yet, the first one does
  const cardNeedsName = (c: CardRow, i: number) => !c.name.trim() && (!!c.declaredValueDollars.trim() || (i === 0 && filledCards.length === 0));
  // What /api/prep/checkout checks, on the trimmed values it is sent (lib/checkout-validation.ts)
  const emailIssue = !email.trim() ? "Required" : !isValidEmail(email.trim()) ? FIELD_MESSAGES.emailInvalid : null;
  const phoneIssue = !phone.trim() ? "Required" : !isValidPhone(phone) ? FIELD_MESSAGES.phoneInvalid : null;
  const emailNote = showMissing || leftEmail ? emailIssue : null;
  const phoneNote = showMissing || leftPhone ? phoneIssue : null;

  // Everything missing or invalid, in the form's order, shown together by the
  // sign button (with the owner's wording where a message already existed)
  type Problem = { key: string; text: string; target?: string; cards?: { label: string; target: string }[] };
  const problems: Problem[] = [];
  if (!name.trim()) problems.push({ key: "name", text: "Name is required.", target: "prep-name" });
  if (!email.trim()) problems.push({ key: "email", text: "Email is required.", target: "prep-email" });
  else if (emailIssue) problems.push({ key: "email", text: `${FIELD_MESSAGES.emailInvalid}.`, target: "prep-email" });
  if (!phone.trim()) problems.push({ key: "phone", text: "Phone is required.", target: "prep-phone" });
  else if (phoneIssue) problems.push({ key: "phone", text: `${FIELD_MESSAGES.phoneInvalid}.`, target: "prep-phone" });
  if (filledCards.length < 1) {
    problems.push({ key: "cards", text: "Please add at least one card.", target: cardNameId(0) });
  } else {
    cards.forEach((c, i) => {
      if (cardNeedsName(c, i)) problems.push({ key: `name-${c.id}`, text: `Card ${i + 1}: Enter the card name.`, target: cardNameId(i) });
    });
  }
  // Every card needs a declared value, whatever its worth: name each card still without one
  const unvalued = cards.flatMap((c, i) => (c.name.trim() && cardValueCents(c) <= 0 ? [{ label: `Card ${i + 1}: ${c.name.trim()}`, target: cardValueId(i) }] : []));
  if (unvalued.length > 0) problems.push({ key: "values", text: "Please enter a declared value for every card.", target: unvalued[0].target, cards: unvalued });
  // The cards come back to this address either way
  if (!street1.trim() || !city.trim() || !zip.trim()) {
    problems.push({
      key: "address",
      text: shippingMethod === "buy_label"
        ? "Full address is required to generate a prepaid label."
        : "Full address is required so we can ship your cards back.",
      target: !street1.trim() ? "prep-street1" : !city.trim() ? "prep-city" : "prep-zip",
    });
  }
  if (!stateCode) problems.push({ key: "state", text: "State is required for US addresses.", target: "prep-state" });
  else if (!isUSState(stateCode)) problems.push({ key: "state", text: "Choose your state.", target: "prep-state" });
  if (isDropoff && !dropoff.slotIso) problems.push({ key: "dropoff-slot", text: "Choose a drop-off date and time.", target: "prep-dropoff" });
  if (isDropoff && !dropoff.payment) problems.push({ key: "dropoff-pay", text: "Choose how you'll pay: online now or cash at drop-off.", target: "prep-dropoff" });
  if (payCash && dropoff.slotIso && !dropoffValid) problems.push({ key: "dropoff-cards", text: "Finish the list of cards you'll bring.", target: "prep-dropoff" });
  if (!shippingChosen) problems.push({ key: "rate", text: "Please check shipping rates and select an option before continuing." });
  if (insuranceElection === null) problems.push({ key: "insurance", text: "Please choose whether to buy or decline shipping insurance.", target: "insurance-election" });
  else if (addInsurance && insuranceDeclaredValueCents <= 0) problems.push({ key: "insurance", text: "Enter the amount to insure, or decline shipping insurance.", target: "prep-insure" });
  if (!signingReady(signing, slabCards)) {
    problems.push({ key: "signing", text: "Please check both boxes under Sign to confirm your order, and type your full legal name." });
  }

  /** Scrolls to a field from the list and puts the cursor in it. */
  function goToField(id: string) {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
    const focusable = el.matches("input, select, textarea, button") ? el : el.querySelector<HTMLElement>("input:not([disabled]), select, textarea, button");
    focusable?.focus({ preventScroll: true });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    // A ticked slab whose card changed after signing: its authorization pops up again
    const unsignedSlab = slabCards.find((c) => !slabSigned(signing, c));
    if (unsignedSlab) trackCheckout("prep", "blocked", { step: 1, code: "slab_unsigned", cards: filledCards.length });
    if (unsignedSlab) { setSlabDialogId(unsignedSlab.id ?? null); return; }
    // Lists everything to fix by the button, outlines each field in red and scrolls to the first
    if (problems.length > 0) {
      setShowMissing(true);
      trackCheckout("prep", "blocked", { step: 1, code: `missing_${problems[0].key.split("-")[0]}`.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 64), cards: filledCards.length });
      revealMissing();
      return;
    }

    setShowMissing(false);
    setSubmitting(true);
    trackCheckout("prep", "submit", { step: 1, cards: filledCards.length });
    try {
      const res = await fetch("/api/prep/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customer_name: name.trim(),
          customer_email: email.trim(),
          customer_phone: phone.trim(),
          ...(instagramUpdates && instagram.trim() ? { customer_instagram: instagram.trim() } : {}),
          cards: filledCards.map((c) => ({
            card_name: c.name.trim(),
            ...identityPayload(c),
            declared_value_cents: cardValueCents(c),
            photo_urls: c.photoUrls,
            needs_slab_crack: c.slab || undefined,
          })),
          add_pre_grade: addPreGrade,
          insurance_election: insuranceElection,
          shipping_method: shippingMethod,
          country,
          street1: street1.trim(),
          street2: street2.trim() || undefined,
          city: city.trim(),
          state: stateCode.trim() || undefined,
          zip: zip.trim(),
          shipping_rate_object_id: pickupOnly ? undefined : selectedRate?.id,
          shipping_amount_cents: shippingCents,
          ...(returnPickup ? { return_method: "pickup" } : {}),
          ...(isDropoff ? {
            dropoff: {
              slot_iso: dropoff.slotIso,
              payment: dropoff.payment,
              cards: payCash ? dropoff.cards.filter((c) => c.name?.trim()) : [],
            },
          } : {}),
          ...(shippingMethod === "buy_label" ? {
            add_insurance: addInsurance,
            insurance_amount_cents: insuranceDeclaredValueCents,
          } : {}),
          social_handle: socialHandle.trim() || undefined,
          affiliate_code: appliedCode || undefined,
          customer_notes: notes.trim() || undefined,
          ...submittedSigning(signing, slabCards),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        trackCheckout("prep", "rejected", { step: 1, code: typeof data.code === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(data.code) ? data.code : `HTTP_${res.status}`, cards: filledCards.length });
        setError(data.error ?? "Something went wrong. Please try again.");
        setSubmitting(false);
        return;
      }
      trackCheckout("prep", "redirect", { step: 1, cards: filledCards.length });
      try { window.location.assign(data.url); } catch { setSubmitting(false); }
    } catch {
      trackCheckout("prep", "rejected", { step: 1, code: "NETWORK_ERROR", cards: filledCards.length });
      setError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  const input = "h-11 w-full rounded-[12px] border-[1.5px] border-input bg-white px-3.5 text-base text-ink outline-hidden transition-[border-color] placeholder:text-muted-foreground hover:border-ink-soft focus-visible:border-cobalt focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-cobalt md:text-[15px]";
  const labelCls = "mb-1.5 block text-sm font-bold text-ink";
  // One white panel per step of the form
  const panel = "rounded-2xl bg-white p-5 shadow-[0_0_0_1px_var(--line),var(--panel-shadow)] md:p-7";
  const h2Cls = "font-display text-[32px] font-black leading-[0.95] text-ink md:text-[36px]";
  const selectCls = `${input} cursor-pointer`;

  const miss = (v: string | undefined | null) => showMissing && !v?.trim();

  return (
    <div className="min-h-screen bg-chalk">
    <div className="mx-auto max-w-2xl px-5 pt-10 pb-16 md:pt-16 md:pb-24">
      <SlabAuthorizationDialog
        card={slabDialogCard}
        state={signing}
        onChange={setSigning}
        onClose={closeSlabDialog}
        cardName={slabDialogRow?.name ?? ""}
        onCardName={(n) => { if (slabDialogId) updateCardName(slabDialogId, n); }}
      />
      <div className="mb-8">
        <Link href="/prep" className="-ml-1 inline-flex min-h-11 items-center gap-1.5 rounded-full px-1 text-sm font-bold text-cobalt underline-offset-4 hover:underline"><ArrowLeft aria-hidden className="size-4" strokeWidth={2} />Back to Prep Pricing</Link>
        <div className="mt-3">
          <h1 className="font-display text-[56px] font-black leading-[0.88] tracking-[-0.01em] text-ink md:text-[80px]">Prep Order</h1>
        </div>
        <p className="mt-4 inline-flex flex-wrap items-center gap-x-2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink shadow-[0_0_0_1px_var(--line)]">
          Cards under $1,500: {fmt(standardPriceCents)}/card &nbsp;·&nbsp; Cards $1,500+: 2% of declared value
        </p>
      </div>

      {/* Not-included disclaimer */}
      <div className="mb-2 rounded-2xl bg-cobalt-wash px-5 py-5 md:px-6">
        <p className="eyebrow mb-4 text-[16px] text-cobalt-deep">Prep does not include:</p>
        <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 min-[400px]:grid-cols-2">
          {["Crease work", "Edge & corner work", "Dent removal", "Any restorative work"].map((item) => (
            <div key={item} className="flex items-center gap-2.5 text-sm font-bold text-ink">
              <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-white text-ink">
                <X className="h-3 w-3" strokeWidth={3} />
              </span>
              <span>{item}</span>
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-ink">
          Need restoration? <Link href="/tier-selection" className="tlink font-bold text-cobalt-deep">See our Restoration tiers →</Link>
        </p>
      </div>

      <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-8">

        {/* Customer */}
        <div className={`${panel} flex flex-col gap-4`}>
          <h2 className={h2Cls}>Your Info</h2>
          <Need missing={miss(name)}>
            <label htmlFor="prep-name" className={labelCls}>Full Name<Req /></label>
            <input id="prep-name" className={input} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="John Smith" aria-invalid={miss(name) || undefined} />
          </Need>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-3">
            <Need missing={!!emailNote} note={null}>
              <label htmlFor="prep-email" className={labelCls}>Email<Req /></label>
              <input id="prep-email" className={input} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={(e) => { if (e.target.value.trim()) setLeftEmail(true); }} placeholder="john@example.com"
                aria-invalid={emailNote ? true : undefined} aria-describedby={emailNote ? "prep-email-note" : undefined} />
              <FieldNote id="prep-email-note" text={emailNote} />
            </Need>
            <div className="flex flex-col gap-2.5">
              <Need missing={!!phoneNote} note={null}>
                <label htmlFor="prep-phone" className={labelCls}>Phone<Req /></label>
                <input id="prep-phone" className={input} type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} onBlur={(e) => { if (e.target.value.trim()) setLeftPhone(true); }} placeholder="+1 (555) 555-5555"
                  aria-invalid={phoneNote ? true : undefined} aria-describedby={phoneNote ? "prep-phone-note prep-sms-notice" : "prep-sms-notice"} />
                <FieldNote id="prep-phone-note" text={phoneNote} />
              </Need>
              <SmsOrderNotice id="prep-sms-notice" />
            </div>
          </div>
          {instagramUpdates && (
            <InstagramField
              id="prep-instagram"
              value={instagram}
              onChange={setInstagram}
              inputClassName={input}
              labelClassName="text-sm font-bold text-ink"
            />
          )}
        </div>

        {/* Cards */}
        <div className={`${panel} flex flex-col gap-4`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className={h2Cls}>Cards<Req /></h2>
              <p className="mt-2 text-sm text-ink-soft">Enter value for cards $1,500+</p>
            </div>
            <button type="button" onClick={addCard} className="btn btn-cobalt btn-sm shrink-0">
              <Plus aria-hidden className="size-4" strokeWidth={2.25} />Add Card
            </button>
          </div>

          {cards.map((card, i) => (
            <div key={card.id} className="flex flex-col gap-3 rounded-xl bg-chalk p-3.5 shadow-[inset_0_0_0_1px_var(--line)] sm:p-4">
              <Need missing={showMissing && cardNeedsName(card, i)} note="Enter the card name." className="">
              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ink font-display text-[15px] font-black text-sun tabular-nums">{i + 1}</span>
                <input
                  id={cardNameId(i)}
                  aria-label={`Card ${i + 1} name`}
                  aria-invalid={(showMissing && cardNeedsName(card, i)) || undefined}
                  maxLength={200}
                  className={`${input} order-last basis-full sm:order-none sm:basis-auto sm:flex-1`}
                  value={card.name}
                  onChange={(e) => updateCardName(card.id, e.target.value)}
                  placeholder="Card name (e.g. Charizard Base Set Holo)"
                />
                {cards.length > 1 && (
                  <button type="button" onClick={() => removeCard(card.id)} aria-label="Remove card" className="ml-auto grid size-11 shrink-0 place-items-center rounded-full text-red-700 transition-colors hover:bg-red-50 focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-0 focus-visible:outline-cobalt"><X aria-hidden className="size-5" strokeWidth={2} /></button>
                )}
              </div>
              </Need>
              <Need missing={showMissing && !!card.name.trim() && cardValueCents(card) <= 0} note="Enter a declared value." className="sm:pl-9">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-ink-soft">$</span>
                  <input
                    className="h-11 w-full rounded-[12px] border-[1.5px] border-input bg-white px-3.5 text-base text-ink outline-hidden transition-[border-color] placeholder:text-muted-foreground hover:border-ink-soft focus-visible:border-cobalt focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-cobalt md:text-[15px] pl-8"
                    type="number" min="0" step="1"
                    id={cardValueId(i)}
                    aria-label={`Card ${i + 1} declared value`}
                    aria-invalid={(showMissing && !!card.name.trim() && cardValueCents(card) <= 0) || undefined}
                    value={card.declaredValueDollars}
                    onChange={(e) => updateCardValue(card.id, e.target.value)}
                    placeholder="Declared value (required)"
                  />
                </div>
                {card.name.trim() && (
                  <span className={`w-24 shrink-0 text-right text-sm font-extrabold ${cardValueCents(card) >= HIGH_VALUE_THRESHOLD_CENTS ? "text-ink" : "text-cobalt"}`}>
                    {cardPriceLabel(card)}/card
                  </span>
                )}
              </div>
              </Need>
              <div className="flex flex-col gap-2 sm:pl-9">
                <p className="text-xs text-ink-soft">{VALUE_HELP}</p>
              </div>
              <div className="sm:pl-9">
                <CardIdentityFields idPrefix={`prep-${cardsUid}-${i}`} value={card} onChange={(patch) => updateCard(card.id, patch)} />
              </div>
              <label className="flex cursor-pointer sm:ml-9 items-start gap-3 rounded-xl bg-white px-3.5 py-3.5 shadow-[inset_0_0_0_1.5px_var(--line)] transition-shadow hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)] has-[:checked]:shadow-[inset_0_0_0_2px_var(--cobalt)]">
                <input
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-[var(--cobalt)]"
                  checked={card.slab}
                  onChange={(e) => {
                    updateCard(card.id, { slab: e.target.checked });
                    // Its authorization pops up right away
                    if (e.target.checked) setSlabDialogId(card.id);
                  }}
                />
                <span className="text-sm">
                  <span className="font-semibold text-ink">Open this card&apos;s slab? +{fmt(slabCrackPriceCents)}</span>
                  <span className="block text-xs text-ink-soft mt-0.5">For a card in a PSA, BGS or other graded slab. You&apos;ll sign a separate authorization for it.</span>
                </span>
              </label>
              <div className="sm:pl-9">
                <p className="mb-1.5 text-sm font-semibold text-ink">Photos <span className="font-normal text-ink-soft">(optional)</span></p>
                <PhotoUploader flow="prep" photoUrls={card.photoUrls} onChange={(urls) => updateCardPhotos(card.id, urls)} />
              </div>
            </div>
          ))}

          {filledCards.length > 0 && (
            <div className="mt-1 flex items-end justify-between border-t-2 border-ink pt-4">
              <span className="label-caps text-[15px] text-ink-soft">{filledCards.length} card{filledCards.length !== 1 ? "s" : ""}</span>
              <span className="font-display text-[40px] font-black leading-[0.85] text-ink tabular-nums">{fmt(prepSubtotal)}</span>
            </div>
          )}
          {/* Bulk discount (10+ cards), with the restoration review step's wording */}
          {bulkDiscountCents > 0 && (
            <div className="flex items-center gap-3 rounded-xl bg-sun-tint p-4">
              <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-sun text-ink"><Sparkles className="size-5" strokeWidth={1.75} /></span>
              <div>
                <p className="font-bold text-ink text-sm">{bulkPercent}% bulk discount applied!</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {filledCards.length} cards: {bulkPercent}% off the per-card price.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Add-ons */}
        <div className={`${panel} flex flex-col gap-4`}>
          <h2 className={h2Cls}>Add-Ons</h2>

          <button
            type="button"
            onClick={() => setAddPreGrade((v) => !v)}
            aria-pressed={addPreGrade}
            className={`flex w-full items-center gap-3.5 rounded-xl p-4 text-left transition-[box-shadow,background-color] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-cobalt ${addPreGrade ? "bg-cobalt-wash shadow-[inset_0_0_0_2px_var(--cobalt)]" : "bg-white shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}
          >
            <div className={`flex size-6 shrink-0 items-center justify-center rounded-md ${addPreGrade ? "bg-cobalt" : "bg-white shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
              {addPreGrade && <Check className="size-4 text-white" strokeWidth={3} />}
            </div>
            <div className="flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-display text-[22px] font-extrabold leading-none text-ink">Pre-Grade Assessment</span>
                <span className="text-sm font-extrabold text-cobalt">+{fmt(preGradePriceCents)}/card</span>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">We estimate each card&apos;s grade before you submit — so you know what to expect.</p>
            </div>
            {addPreGrade && filledCards.length > 0 && (
              <span className="shrink-0 font-display text-[24px] font-black leading-none text-ink tabular-nums">{fmt(preGradeSubtotal)}</span>
            )}
          </button>

          {slabCrackCount > 0 && (
            <div className="flex items-center gap-3 rounded-xl bg-chalk p-4">
              <Hammer className="size-5 shrink-0 text-cobalt" strokeWidth={1.75} />
              <span className="text-sm text-ink">Slab removal: {slabCrackCount} × {fmt(slabCrackPriceCents)} = <span className="font-semibold">{fmt(slabCrackSubtotal)}</span></span>
            </div>
          )}
        </div>

        {/* Shipping */}
        <div className={`${panel} flex flex-col gap-4`}>
          <h2 className={h2Cls}>Shipping Your Cards To Us<Req /></h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <button type="button" onClick={() => { if (shippingMethod !== "buy_label") resetAddress(); setShippingMethod("buy_label"); }}
              aria-pressed={shippingMethod === "buy_label"}
              className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl text-[15px] font-extrabold transition-[background-color,box-shadow] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-cobalt ${shippingMethod === "buy_label" ? "bg-ink text-white shadow-[0_10px_20px_-12px_rgba(13,18,51,0.8)]" : "bg-white text-ink shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
              <Package className="h-4 w-4" strokeWidth={1.75} />Prepaid Label
            </button>
            <button type="button" onClick={() => { if (shippingMethod !== "self_ship") resetAddress(); setShippingMethod("self_ship"); if (insuranceElection === "purchased") setInsuranceElection(null); }}
              aria-pressed={shippingMethod === "self_ship"}
              className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl text-[15px] font-extrabold transition-[background-color,box-shadow] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-cobalt ${shippingMethod === "self_ship" ? "bg-ink text-white shadow-[0_10px_20px_-12px_rgba(13,18,51,0.8)]" : "bg-white text-ink shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
              <Mailbox className="h-4 w-4" strokeWidth={1.75} />Ship Myself
            </button>
            <button type="button" onClick={() => { if (shippingMethod !== "dropoff") resetAddress(); setShippingMethod("dropoff"); if (insuranceElection === "purchased") setInsuranceElection(null); }}
              aria-pressed={shippingMethod === "dropoff"}
              className={`col-span-2 flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl px-2 text-center text-[15px] font-extrabold transition-[background-color,box-shadow] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-cobalt sm:col-span-1 ${shippingMethod === "dropoff" ? "bg-ink text-white shadow-[0_10px_20px_-12px_rgba(13,18,51,0.8)]" : "bg-white text-ink shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
              <MapPin className="h-4 w-4" strokeWidth={1.75} />Drop off in Ridgewood, NJ
            </button>
          </div>

          {isDropoff && (
            <div id="prep-dropoff">
              <DropoffPanel
                initialCards={dropoffPrefill}
                showMissing={showMissing}
                onChange={(sel, valid) => { setDropoffValid(valid); setDropoff({
                  slotIso: sel.slotIso,
                  payment: sel.payment,
                  cards: sel.cards.map((c) => ({ name: c.name, set: c.set || null, year: c.year || null, value_cents: c.valueCents || null, notes: c.notes || null })),
                }); }}
              />
            </div>
          )}

          {shippingMethod === "self_ship" && (
            <p className="text-sm leading-relaxed text-ink-soft">After checkout you&apos;ll receive our mailing address. Ship using any tracked, insured method and include your order number inside the package.</p>
          )}

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 border-t border-line pt-5">

              <Need missing={miss(street1)}>
                <label htmlFor="prep-street1" className={labelCls}>Street Address<Req /></label>
                <AddressAutocomplete
                  id="prep-street1"
                  value={street1}
                  onChange={(v) => { setStreet1(v); setSelectedRate(null); }}
                  onPlaceSelect={(f) => { setStreet1(f.street1); setCity(f.city); setStateCode(f.state); setZip(f.zip); setSelectedRate(null); }}
                  className={input}
                  placeholder="123 Main St"
                  invalid={miss(street1)}
                />
              </Need>
              <div>
                <label htmlFor="prep-street2" className={labelCls}>Apt / Suite / Unit <span className="normal-case">(optional)</span></label>
                <input id="prep-street2" className={input} autoComplete="address-line2" value={street2} onChange={(e) => setStreet2(e.target.value)} placeholder="Apt 4B" />
              </div>

              {/* City / state dropdown / ZIP */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <Need missing={miss(city)} className="col-span-2">
                  <label htmlFor="prep-city" className={labelCls}>City<Req /></label>
                  <input id="prep-city" className={input} aria-invalid={miss(city) || undefined} autoComplete="address-level2" value={city} onChange={(e) => { setCity(e.target.value); setSelectedRate(null); }} placeholder="New York" />
                </Need>
                <Need missing={showMissing && (!stateCode || !isUSState(stateCode))}>
                  <label htmlFor="prep-state" className={labelCls}>State<Req /></label>
                  <select id="prep-state" className={selectCls} aria-invalid={(showMissing && (!stateCode || !isUSState(stateCode))) || undefined} value={stateCode} onChange={(e) => { setStateCode(e.target.value); setSelectedRate(null); }}>
                    <option value="">—</option>
                    {US_STATES.map((s) => <option key={s.value} value={s.value}>{s.value}</option>)}
                  </select>
                </Need>
                <Need missing={miss(zip)} className="sm:col-span-2">
                  <label htmlFor="prep-zip" className={labelCls}>ZIP Code<Req /></label>
                  <input id="prep-zip" className={input} aria-invalid={miss(zip) || undefined} autoComplete="postal-code" value={zip} onChange={(e) => { setZip(e.target.value); setSelectedRate(null); }} placeholder="10001" maxLength={10} />
                </Need>
              </div>
            </div>

            {addressComplete && (
              <Need missing={showMissing && !shippingChosen} note="Check shipping rates and choose an option." className="flex flex-col gap-3">
                {isDropoff ? (
                  <div className="rounded-xl bg-cobalt-wash px-4 py-3 text-sm leading-relaxed text-ink">
                    <strong>Return shipping is paid up front.</strong> You drop your cards off with us; we ship them back to this address with a tracked label.
                  </div>
                ) : shippingMethod === "self_ship" ? (
                  <div className="rounded-xl bg-cobalt-wash px-4 py-3 text-sm leading-relaxed text-ink">
                    <strong>Return shipping is paid now.</strong> You send your cards to us your own way; we ship them back to this address with a tracked label.
                  </div>
                ) : (
                  <div className="rounded-xl bg-cobalt-wash px-4 py-3 text-sm leading-relaxed text-ink">
                    <strong>Shipping price covers both ways.</strong> You&apos;re paying for your label to send cards to us <em>and</em> the return shipment back to you — two labels, billed up front.
                  </div>
                )}

                {(rates.length === 0 || addressChangedSinceFetch) && !ratesLoading && (
                  <button type="button" onClick={fetchRates}
                    className="btn btn-outline w-full">
                    {addressChangedSinceFetch ? "Refresh Shipping Rates" : "Check Shipping Rates"}
                  </button>
                )}

                {ratesLoading && (
                  <div className="flex items-center justify-center gap-2 py-4 text-sm text-ink-soft">
                    <span aria-hidden className="size-3 animate-pulse rounded-full bg-cobalt motion-reduce:animate-none" />
                    Fetching rates…
                  </div>
                )}

                {ratesError && (
                  <div role="alert" className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-red-700">{ratesError}</div>
                )}

                {rates.length > 0 && !addressChangedSinceFetch && (
                  <div className="flex flex-col gap-2">
                    <p className="label-caps text-[14px] text-ink-soft">{shippingMethod !== "buy_label" ? "Select a return shipping option:" : "Select a shipping option:"}</p>
                    {rates.map((rate) => (
                      <button key={rate.id} type="button" onClick={() => { setSelectedRate(rate); if (shippingMethod !== "buy_label") setReturnPickup(false); }}
                        aria-pressed={!pickupOnly && selectedRate?.id === rate.id}
                        className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-[background-color,box-shadow] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-cobalt ${!pickupOnly && selectedRate?.id === rate.id ? "bg-cobalt-wash shadow-[inset_0_0_0_2px_var(--cobalt)]" : "bg-white shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
                        <div className="flex items-center gap-3">
                          <div className={`flex size-5 shrink-0 items-center justify-center rounded-full ${!pickupOnly && selectedRate?.id === rate.id ? "bg-cobalt" : "bg-white shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
                            {!pickupOnly && selectedRate?.id === rate.id && <div className="size-2 rounded-full bg-white" />}
                          </div>
                          <div>
                            <p className="text-sm font-bold text-ink">{rate.service}</p>
                            <p className="text-xs text-ink-soft">{etaLabel(rate)}</p>
                          </div>
                        </div>
                        <span className="shrink-0 font-display text-[24px] font-black leading-none text-ink tabular-nums">{fmt(rate.amount_cents * shippingTrips)}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Pick up in Ridgewood (lib/pickup.ts): in the list of ways back; with a prepaid label, its own choice */}
                {shippingMethod === "buy_label" && <p className="label-caps text-[14px] text-ink-soft">Getting your cards back:</p>}
                {shippingMethod === "buy_label" && (
                  <PickupChoice on={!returnPickup} onPick={() => setReturnPickup(false)} title="Ship them back to me" />
                )}
                <PickupChoice
                  on={returnPickup}
                  onPick={() => { setReturnPickup(true); if (shippingMethod !== "buy_label") setSelectedRate(null); }}
                  title={PICKUP_OPTION_TITLE}
                  line={PICKUP_OPTION_LINE}
                  price={fmt(0)}
                />
              </Need>
            )}

          </div>
        </div>

        {/* Shipping insurance: a required choice, buy or decline (Terms 15.2, 15.4) */}
        <div className={panel}>
          <InsuranceElectionBox
            election={insuranceElection}
            onElection={(e) => {
              setInsuranceElection(e);
              if (e === "purchased" && insuranceValueDollars === "" && totalDeclaredValueCents > 0) {
                setInsuranceValueDollars((totalDeclaredValueCents / 100).toFixed(0));
              }
            }}
            purchaseAvailable={shippingMethod === "buy_label"}
            showMissing={showMissing}
            purchaseMissing={insuranceDeclaredValueCents <= 0}
            unavailableNote={isDropoff
              ? "Insurance through us covers our prepaid label's trip to us. Dropping your cards off, there's no trip in to insure."
              : "Insurance through us covers our prepaid label's trip to us. Shipping it yourself, you can insure the package with your carrier."}
          >
            <div>
              <label htmlFor="prep-insure" className={labelCls}>Amount to insure (USD)<Req /></label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-ink-soft">$</span>
                <input id="prep-insure" className={`${input} pl-7`} type="number" min="0" max="10000" step="1"
                  value={insuranceValueDollars} onChange={(e) => setInsuranceValueDollars(e.target.value)}
                  placeholder="Total value of cards in this shipment (USD)" />
              </div>
              <p className="text-xs text-ink-soft mt-1.5">
                Covers the trip to us. Price: {insuranceDeclaredValueCents > 0 ? fmt(estimatedInsuranceCents) : "~1.5% of the amount"}, included in your total.
              </p>
            </div>
          </InsuranceElectionBox>
        </div>

        {/* Feature suggestion */}
        <div className="flex flex-col gap-4 rounded-2xl bg-cobalt-wash p-5 md:p-7">
          <div className="flex items-start gap-3.5">
            <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl bg-white text-cobalt"><Camera className="size-5" strokeWidth={1.75} /></span>
            <div>
              <p className="font-display text-[26px] font-black leading-none text-ink">Want to be featured?</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                Drop your Instagram or Facebook handle. If you allow photos and tagging below, we may share your before &amp; after results and tag you.
              </p>
            </div>
          </div>
          <div className="relative">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-ink-soft">@</span>
            <input
              className="h-11 w-full rounded-[12px] border-[1.5px] border-input bg-white px-3.5 text-base text-ink outline-hidden transition-[border-color] placeholder:text-muted-foreground hover:border-ink-soft focus-visible:border-cobalt focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-cobalt md:text-[15px] pl-8"
              aria-label="Instagram or Facebook handle (optional)"
              value={socialHandle}
              onChange={(e) => setSocialHandle(e.target.value.replace(/^@/, ""))}
              placeholder="yourhandle (optional)"
            />
          </div>
        </div>

        {/* Creator / coupon code */}
        <div className={`${panel} flex flex-col gap-3`}>
          <label htmlFor="prep-code" className={h2Cls}>
            Creator or coupon code <span className="font-sans text-sm font-medium normal-case tracking-normal text-ink-soft">(optional)</span>
          </label>
          <div className="flex gap-2">
            <input
              id="prep-code"
              className={`${input} min-w-0 flex-1 font-mono uppercase`}
              value={codeInput}
              onChange={(e) => { setCodeInput(e.target.value.toUpperCase()); setAppliedCode(""); setDiscountPercent(0); setCodeStatus("idle"); }}
              onBlur={applyCode}
              placeholder="CODE"
            />
            <button type="button" onClick={applyCode} disabled={!codeInput.trim()}
              className="btn btn-outline shrink-0 px-5 disabled:opacity-50">
              Apply
            </button>
          </div>
          <div aria-live="polite">
            {codeStatus === "checking" && <p className="text-sm text-ink-soft">Checking...</p>}
            {codeStatus === "valid" && discountPercent > 0 && !bulkWon && <p className="text-sm font-semibold text-success">✓ {discountPercent}% discount applied</p>}
            {codeStatus === "valid" && discountPercent > 0 && bulkWon && <p className="text-sm text-ink-soft">Your {bulkPercent}% bulk discount is bigger, so it applies instead of this code (discounts don&apos;t combine).</p>}
            {codeStatus === "valid" && discountPercent === 0 && <p className="text-sm font-semibold text-success">✓ Code applied</p>}
            {codeStatus === "invalid" && <p className="text-sm text-destructive">Invalid code. Please try again.</p>}
          </div>
        </div>

        {/* Notes */}
        <div className={`${panel} flex flex-col gap-3`}>
          <label htmlFor="prep-notes" className={h2Cls}>
            Notes <span className="font-sans text-sm font-medium normal-case tracking-normal text-ink-soft">(optional)</span>
          </label>
          <textarea
            id="prep-notes"
            className="w-full resize-none rounded-[12px] border-[1.5px] border-input bg-white px-3.5 py-3 text-base text-ink outline-hidden transition-[border-color] placeholder:text-muted-foreground hover:border-ink-soft focus-visible:border-cobalt focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-cobalt md:text-[15px]"
            value={notes} onChange={(e) => setNotes(e.target.value)} rows={3}
            placeholder="Special instructions, condition notes, etc." />
        </div>

        {/* Order Summary. On phones the total also rides in a bar pinned to the
            bottom of the screen; its Details sheet lists these same lines. */}
        {(() => {
          const summaryLines = (
            <div className="flex flex-col gap-1.5 text-sm">
              {filledCards.length > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Prep ({filledCards.length} card{filledCards.length !== 1 ? "s" : ""})</span>
                  <span className="font-semibold">{fmt(prepSubtotal)}</span>
                </div>
              )}
              {bulkDiscountCents > 0 && (
                <div className="flex justify-between font-semibold text-success">
                  <span>Bulk discount ({bulkPercent}% off, {filledCards.length} cards)</span>
                  <span>−{fmt(bulkDiscountCents)}</span>
                </div>
              )}
              {addPreGrade && filledCards.length > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Pre-Grade Assessment × {filledCards.length}</span>
                  <span className="font-semibold">{fmt(preGradeSubtotal)}</span>
                </div>
              )}
              {slabCrackCount > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Slab Crack × {slabCrackCount}</span>
                  <span className="font-semibold">{fmt(slabCrackSubtotal)}</span>
                </div>
              )}
              {!bulkWon && codeDiscountCents > 0 && (
                <div className="flex justify-between font-semibold text-success">
                  <span>{discountPercent}% off — {appliedCode}</span>
                  <span>−{fmt(codeDiscountCents)}</span>
                </div>
              )}
              {taxCents > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">NJ Sales Tax (6.625%)</span>
                  <span className="font-semibold">{fmt(taxCents)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-muted-foreground">{returnPickup ? (shippingMethod === "buy_label" ? "Shipping to us" : PICKUP_OPTION_TITLE) : shippingMethod === "buy_label" ? "Shipping (inbound + return)" : "Return shipping"}</span>
                {shippingChosen
                  ? <span className="font-semibold">{fmt(shippingCents)}</span>
                  : <span className="text-xs font-semibold text-muted-foreground">select above</span>}
              </div>
              {returnPickup && shippingMethod === "buy_label" && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{PICKUP_OPTION_TITLE}</span>
                  <span className="font-semibold">{fmt(0)}</span>
                </div>
              )}
              {addInsurance && insuranceDeclaredValueCents > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Shipment Insurance (~1.5% of value)</span>
                  <span className="font-semibold">{fmt(estimatedInsuranceCents)}</span>
                </div>
              )}
              <div className="mt-3 flex items-baseline justify-between border-t-2 border-ink pt-4" data-summary-total>
                <span className="font-display text-[26px] font-black leading-none text-ink">
                  {!shippingChosen ? "Subtotal" : "Total"}
                </span>
                <span className="font-display text-[40px] font-black leading-[0.85] text-ink tabular-nums">{totalEstimate > 0 ? fmt(totalEstimate) : "—"}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {!shippingChosen
                  ? "* Select a shipping option above to see your full total."
                  : payCash
                    ? "* Includes NJ sales tax. Paid in cash when you drop off your cards, before any work starts."
                    : "* Includes NJ sales tax. Confirmed at Stripe checkout."}
              </p>
            </div>
          );
          return (
            <>
              <div id="prep-order-summary" className="rounded-2xl bg-white p-5 shadow-[0_0_0_2px_var(--ink),var(--panel-shadow)] md:p-7">
                <h2 className={`${h2Cls} mb-5`}>Order Summary</h2>
                {summaryLines}
              </div>
              <MobileTotalBar
                total={totalEstimate > 0 ? fmt(totalEstimate) : "—"}
                label={!shippingChosen ? "Subtotal" : "Total"}
                cardCount={filledCards.length}
                title="Order Summary"
                summaryId="prep-order-summary"
                show={filledCards.length > 0}
                details={summaryLines}
              />
            </>
          );
        })()}

        <div className={panel}>
          <SigningSection
            state={signing}
            onChange={setSigning}
            showMissing={showMissing}
          />
        </div>

        {/* Everything still to fix, together; each item takes the customer to its field.
            Read out when it appears, as the single message it replaces was */}
        {showMissing && problems.length > 0 && (
          <div role="alert" className="rounded-xl bg-red-50 px-4 py-3.5 text-sm text-red-700 shadow-[inset_0_0_0_1.5px_#b42318]">
            <p className="font-bold">Please fix {problems.length === 1 ? "this" : "these"} to continue:</p>
            <ul className="mt-1.5 flex flex-col">
              {problems.map((p) => (
                <li key={p.key}>
                  {p.target ? (
                    <button type="button" onClick={() => goToField(p.target!)} className="-mx-1 min-h-11 max-w-full rounded-md px-1 py-1.5 text-left [overflow-wrap:anywhere] font-semibold underline underline-offset-4 decoration-red-700/40 hover:decoration-red-700 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-cobalt">
                      {p.text}
                    </button>
                  ) : (
                    <p className="py-1.5 font-semibold [overflow-wrap:anywhere]">{p.text}</p>
                  )}
                  {p.cards && (
                    <ul className="mb-1 flex flex-col pl-4">
                      {p.cards.map((c) => (
                        <li key={c.target}>
                          <button type="button" onClick={() => goToField(c.target)} className="-mx-1 min-h-11 max-w-full rounded-md px-1 py-1.5 text-left [overflow-wrap:anywhere] underline underline-offset-4 decoration-red-700/40 hover:decoration-red-700 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-cobalt">
                            {c.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 shadow-[inset_0_0_0_1.5px_#b42318]">{error}</div>
        )}

        <button type="submit" data-total-bar-avoid disabled={submitting}
          className="btn btn-sun btn-lg w-full whitespace-normal px-5 text-center disabled:opacity-60">
          {submitting ? (payCash ? "Sending your request…" : "Redirecting to checkout…") : SIGN_BUTTON_LABEL}
        </button>
      </form>
    </div>
    </div>
  );
}

/** A way back in the shipping list: the same tile as a rate (pickup in Ridgewood, or "ship them back" beside a prepaid label). */
function PickupChoice({ on, onPick, title, line, price }: { on: boolean; onPick: () => void; title: string; line?: string; price?: string }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={on}
      className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-[background-color,box-shadow] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-cobalt ${on ? "bg-cobalt-wash shadow-[inset_0_0_0_2px_var(--cobalt)]" : "bg-white shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
      <div className="flex items-center gap-3">
        <div className={`flex size-5 shrink-0 items-center justify-center rounded-full ${on ? "bg-cobalt" : "bg-white shadow-[inset_0_0_0_1.5px_var(--ink-soft)]"}`}>
          {on && <div className="size-2 rounded-full bg-white" />}
        </div>
        <div>
          <p className="text-sm font-bold text-ink">{title}</p>
          {line && <p className="text-xs text-ink-soft">{line}</p>}
        </div>
      </div>
      {price && <span className="shrink-0 font-display text-[24px] font-black leading-none text-ink tabular-nums">{price}</span>}
    </button>
  );
}
