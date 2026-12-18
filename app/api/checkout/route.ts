import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  CardFieldsSchema, SigningSchema, cardDetails, checkoutConsents, signingChoices, masterSignatureInput, signingError, slabSignatureFor, slabSignatureInput, usd,
  type AuthorizedOrder,
} from "@/lib/checkout-signing";
import { recordConsents, recordSignatures, signingContext, type SignatureInput } from "@/lib/signatures";
import { ensureTermsVersion, type TermsVersionRow } from "@/lib/terms-versions";
import { itemAmounts } from "@/lib/item-pricing";
import { bulkDiscountPercent, isBulkEligible } from "@/lib/bulk-pricing";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe } from "@/lib/stripe";
import { getTierById, getCardPriceCents, applyDbOverride, diamondMinCents } from "@/lib/restoration-tiers";
import type { RestorationTierId } from "@/lib/restoration-tiers";
import Stripe from "stripe";
import { isSoldOut, INSURANCE_ENABLED, SIGNATURE_FEE_CENTS, MAX_CARD_PHOTOS } from "@/lib/site-config";
import { getSlotsOpenedAt, getRestorationsOpen } from "@/lib/store-config";
import { logCheckoutError } from "@/lib/checkout-error-log";
import { shippingRate } from "@/lib/inbound-rate";
import { likeExact } from "@/lib/like-exact";
import { siteUrl } from "@/lib/site-url";
import { tierMaxSlots, tierSlotUsage, slotTiersOfOrder, CHECKOUT_SESSION_MINUTES, SLOT_HOLD_MINUTES } from "@/lib/tier-slots";
import { MAX_TIP_CENTS } from "@/lib/order-totals";
import {
  GIFT_CARD_IN_USE_MESSAGE, attachGiftCardHold, giftCardExpiry, holdGiftCard, releaseGiftCardHold,
} from "@/lib/gift-card-holds";
import { withRefusalTracking } from "@/lib/checkout-funnel-server";
import { orderSmsConsent } from "@/lib/sms-checkout";
import { recordOrderSmsConsentLater } from "@/lib/sms-checkout-server";
import {
  chosenReturnShipMode, isMissingColumnError, returnBagsLabel, returnGroups, returnShipmentsCharged, returnShippingName, shippingCharge,
  type ReturnShipMode,
} from "@/lib/return-shipping";
import { shipTogetherColumn } from "@/lib/return-ship-mode";
import { isSlotBookable, releaseOwnUnpaidHolds } from "@/lib/dropoff/availability";
import { createDropoffRequest } from "@/lib/dropoff/booking";
import { sendDropoffRequestReceived } from "@/lib/dropoff/notify";
import { formatSlot } from "@/lib/dropoff/area";
import { PICKUP_RATE, PICKUP_RATE_ID, PICKUP_RETURN_LINE, PICKUP_RETURN_METHOD, PICKUP_STRIPE_NOTE } from "@/lib/pickup";
import { unpaidFields, todayNewYork } from "@/lib/unpaid-orders";
import { normalizeInstagramHandle } from "@/lib/instagram/handle";

const AddressSchema = z.object({
  street1: z.string().min(1),
  street2: z.string().optional(),
  city: z.string().min(1),
  state: z.string().optional(),
  zip: z.string().optional(),
  country: z.string().default("US"),
});

const BodySchema = z.object({
  restoration_tier: z.enum(["regular", "expedited", "premium", "ultra_premium", "elite", "fast_pass"]).optional(),
  services: z.array(z.object({ id: z.string(), quantity: z.number().int().positive() })).optional(),
  cards: z.array(
    z.object({
      card_name: z.string().trim().min(1).max(200),
      // Required: every card needs its own declared value (Terms Section 4)
      estimated_value_cents: z.number().int().positive(),
      notes: z.string().optional(),
      photo_urls: z.array(z.string()).max(MAX_CARD_PHOTOS),
      service_ids: z.array(z.string()),
      tier: z.enum(["regular", "expedited", "premium", "ultra_premium", "elite", "fast_pass"]).optional(),
      needs_slab_crack: z.boolean().optional(),
      needs_pregrade: z.boolean().optional(),
    }).extend(CardFieldsSchema.shape)
  ).min(1),
  customer: z.object({
    name: z.string().min(1),
    email: z.string().email(),
    phone: z.string().min(7),
    // Optional Instagram username for order updates by DM; one that can't be a username is left off
    instagram: z.string().max(200).optional(),
    address: AddressSchema,
  }),
  // "dropoff": a drop-off appointment in Ridgewood (docs/dropoff/SPEC.md),
  // priced like self_ship; stored on the order as inbound_method 'dropoff_appt'
  shipping_method: z.enum(["buy_label", "self_ship", "dropoff"]),
  dropoff: z.object({
    slot_start: z.string().min(1).max(40),
    payment: z.enum(["online", "cash"]),
    // The cash card identification form (what they'll bring)
    cards: z.array(z.object({
      name: z.string().trim().min(1).max(200),
      set: z.string().trim().max(120).optional().nullable(),
      year: z.string().trim().max(20).optional().nullable(),
      value_cents: z.number().int().positive().max(100_000_000),
      notes: z.string().trim().max(1000).optional().nullable(),
    })).max(100).optional(),
    customer_note: z.string().trim().max(1000).optional(),
  }).optional(),
  shipping_rate: z
    .object({
      object_id: z.string(),
      amount_cents: z.number(),
      carrier: z.string(),
      service_level: z.string(),
    })
    .optional(),
  customer_notes: z.string().optional(),
  affiliate_code: z.string().optional(),
  gift_card_code: z.string().optional(),
  instagram_feature: z.boolean().optional(),
  insurance_declared_value_cents: z.number().int().min(0).max(1_000_000).optional(),
  insurance_election: z.enum(["purchased", "declined"]).nullable().optional(),
  insurance_type: z.enum(["inbound", "round_trip", "return"]).optional(),
  slab_crack_count: z.number().int().min(0).max(100).optional(),
  pregrade_count: z.number().int().min(0).max(100).optional(),
  add_signature_confirmation: z.boolean().optional(),
  // The optional tip (review step), as on the old site
  tip_cents: z.number().int().min(0).max(MAX_TIP_CENTS).optional(),
  // Cards on 2+ tiers: how they come back (lib/return-shipping.ts). Missing: 'separate', as before
  return_ship_mode: z.enum(["separate", "together"]).optional(),
  // "pickup": picked up in Ridgewood, NJ, $0 (lib/pickup.ts). Missing or "ship": shipped back, as before
  return_method: z.enum(["ship", "pickup"]).optional(),
}).extend(SigningSchema.shape);

// Records refusals for the admin's Checkout Funnel (lib/checkout-funnel-server.ts)
export async function POST(request: Request) {
  return withRefusalTracking("restoration", request, () => createRestorationCheckout(request));
}

async function createRestorationCheckout(request: Request) {
  const userAgent = request.headers.get("user-agent") ?? "";

  if (isSoldOut()) {
    return Response.json({ error: "Restoration services are currently unavailable. Please check back soon.", code: "SHOP_CLOSED" }, { status: 503 });
  }

  // Enforce master restorations toggle — blocks API-level submissions when shop is closed
  const restorationsOpen = await getRestorationsOpen();
  if (!restorationsOpen) {
    return Response.json({ error: "We're not accepting new restoration orders right now. Check back soon!", code: "SHOP_CLOSED" }, { status: 503 });
  }

  const body = await request.json();
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    console.error("Checkout validation failed:", JSON.stringify(parsed.error.flatten()));
    return Response.json({ error: "Invalid order data. Please go back and check your information.", code: "VALIDATION_ERROR" }, { status: 400 });
  }

  const data = parsed.data;
  const admin = createAdminClient();

  // Every card needs at least one photo, however the cards reach us (shipped
  // or dropped off, paid online or in cash), as the cards step requires
  // (cardProblems in components/order-builder/step-cards.tsx). The order's
  // cards are always these; the cash list below only identifies the drop-off.
  if (data.cards.some((c) => !c.photo_urls.some((u) => u.trim()))) {
    return Response.json({ error: "Upload at least one photo of every card to continue.", code: "PHOTOS_REQUIRED" }, { status: 400 });
  }

  // Drop-off (docs/dropoff/SPEC.md): a requested time and how they pay are
  // required; paying cash needs the card identification form. Gift cards are
  // only redeemed by the Stripe webhook, so they can't apply to a cash order.
  const isDropoff = data.shipping_method === "dropoff";
  const dropoff = isDropoff ? data.dropoff ?? null : null;
  if (isDropoff) {
    if (!dropoff) {
      return Response.json({ error: "Pick a drop-off time and how you'll pay.", code: "DROPOFF_INCOMPLETE" }, { status: 400 });
    }
    if (dropoff.payment === "cash" && !(dropoff.cards?.length)) {
      return Response.json({ error: "List the cards you'll bring to the drop-off.", code: "DROPOFF_CARDS_REQUIRED" }, { status: 400 });
    }
    if (dropoff.payment === "cash" && data.gift_card_code?.trim()) {
      return Response.json({ error: "Gift cards can only be used when you pay online. Remove the gift card, or choose Pay online now.", code: "GIFT_CARD_ONLINE_ONLY" }, { status: 400 });
    }
  }
  const payCash = dropoff?.payment === "cash";
  // Picked up in Ridgewood (lib/pickup.ts): no trip back is charged and no return label is ever bought
  const pickup = data.return_method === "pickup";

  // Terms of Service v1.0 (lib/checkout-signing.ts): the master signature and
  // e-sign consent are required; nothing below trusts the browser's totals.
  const signingProblem = signingError(data);
  if (signingProblem) return Response.json(signingProblem, { status: 400 });

  // The requested drop-off time must still be open (createDropoffRequest checks
  // again when it books it, so two customers can't take the same slot)
  if (dropoff) {
    let bookable = false;
    try {
      await releaseOwnUnpaidHolds(dropoff.slot_start, data.customer.email);
      bookable = await isSlotBookable(dropoff.slot_start);
    } catch (err) {
      console.error("Drop-off availability check failed:", err);
      return Response.json({ error: "We couldn't check drop-off times. Please try again in a moment.", code: "DROPOFF_UNAVAILABLE" }, { status: 503 });
    }
    if (!bookable) {
      return Response.json({ error: "That drop-off time was just taken or is no longer available. Go back to the Shipping step and pick another time.", code: "DROPOFF_SLOT_TAKEN" }, { status: 409 });
    }
  }

  // Shipping insurance is a required choice, bought or declined (Terms 15.2, 15.4)
  const election = INSURANCE_ENABLED ? data.insurance_election : "declined";
  if (election !== "purchased" && election !== "declined") {
    return Response.json({ error: "Please choose whether to buy or decline shipping insurance.", code: "INSURANCE_ELECTION_REQUIRED" }, { status: 400 });
  }
  if (election === "purchased") {
    if (!data.insurance_declared_value_cents || !data.insurance_type) {
      return Response.json({ error: "Enter the amount to insure and pick a coverage, or decline shipping insurance.", code: "INSURANCE_INCOMPLETE" }, { status: 400 });
    }
    // We can only insure the trip to us when we buy that label
    if (data.shipping_method !== "buy_label" && data.insurance_type !== "return") {
      return Response.json({ error: "With your own shipping, only the trip back to you can be insured through us.", code: "INSURANCE_INVALID" }, { status: 400 });
    }
    // Picked up: nothing ships back, so only a prepaid label's trip to us can be insured
    if (pickup && data.insurance_type !== "inbound") {
      return Response.json({ error: "Your cards are picked up in Ridgewood, so there is no trip back to insure. Decline shipping insurance, or insure only the prepaid label's trip to us.", code: "INSURANCE_INVALID" }, { status: 400 });
    }
  } else {
    data.insurance_declared_value_cents = undefined;
    data.insurance_type = undefined;
  }

  // The paid Instagram feature needs the customer's photo permission (Terms 22.2)
  if (data.instagram_feature && !data.marketing?.media) {
    return Response.json({ error: "The Instagram feature needs your permission to feature photos/videos of your card. Check it under Optional permissions, or remove the feature.", code: "MEDIA_CONSENT_REQUIRED" }, { status: 400 });
  }

  // Slab removal goes ahead only for cards with their own signed authorization
  // naming the card; any other slab selection is dropped, with its $7.
  const slabSigned = data.cards.map((c, i) => (c.needs_slab_crack ? slabSignatureFor(data, i) : null));
  const droppedSlabs = data.cards.filter((c, i) => c.needs_slab_crack && !slabSigned[i]).map((c) => c.card_name.trim());

  let terms: TermsVersionRow;
  try {
    terms = await ensureTermsVersion(admin);
  } catch (err) {
    console.error("Terms version unavailable:", err);
    return Response.json({ error: "We couldn't load the Terms of Service. Please try again in a moment.", code: "TERMS_UNAVAILABLE" }, { status: 500 });
  }

  // Every card needs a tier: its own, or the order's. Nothing is priced
  // without one (an older, untiered price list is no longer offered).
  const cardTiers = data.cards.map((c) =>
    (c.tier ?? data.restoration_tier ?? null) as RestorationTierId | null
  );
  if (cardTiers.some((t) => !t)) {
    return Response.json({ error: "Please choose a service level for every card.", code: "TIER_REQUIRED" }, { status: 400 });
  }
  const tierOf = (i: number) => cardTiers[i] as RestorationTierId;
  const uniqueTiers = [...new Set(cardTiers)] as RestorationTierId[];
  const isMixed = uniqueTiers.length > 1;
  // Each tier ships back in its own bag, so one package back per tier
  // (lib/return-shipping.ts). One tier: one package, priced as always. Cards
  // on 2+ tiers can instead come back together, in one package charged once
  // (the owner, Dec 1 2026), once orders.return_ship_mode exists to record it
  // (supabase/migrations/20261201_ship_together.sql).
  const returnTierGroups = returnGroups(cardTiers);
  // Picked up: nothing ships back, so there is nothing to send together
  let returnShipMode: ReturnShipMode = pickup ? "separate" : chosenReturnShipMode(data.return_ship_mode, cardTiers);
  /** 'together' was asked for and can't be recorded yet (the column is missing): priced per tier, as before */
  let togetherUnavailable = false;
  if (returnShipMode === "together") {
    const column = await shipTogetherColumn(admin);
    if (column === "error") {
      // The check itself failed: never charge per tier for a customer who
      // chose one package. Nothing is saved or charged; they try again.
      return Response.json({ error: "Couldn't confirm your return-shipping choice. Please try again.", code: "RETURN_SHIP_MODE_UNAVAILABLE" }, { status: 503 });
    }
    if (column === "missing") {
      returnShipMode = "separate";
      togetherUnavailable = true;
    }
  }
  const together = returnShipMode === "together";
  /**
   * Cards on 2+ tiers and the builder asked how they come back (it only does
   * once the column exists): the signed text says what was chosen. Without
   * the question, or when 'together' couldn't be recorded yet, the text is
   * exactly as before: it never claims a choice the customer didn't make.
   */
  const shipModeChosen = returnTierGroups.length > 1 && data.return_ship_mode !== undefined && !togetherUnavailable && !pickup;
  // Picked up: no package back is charged
  const returnShipments = pickup ? 0 : returnShipmentsCharged(cardTiers, returnShipMode);

  // The admin's tier settings: open or closed, slots, and the prices charged
  // (restoration_settings over the defaults). Never priced without them.
  const { data: tierSettings, error: tierSettingsError } = await admin
    .from("restoration_settings")
    .select("tier, is_open, max_slots, price_cents, pricing_rate, min_card_value_cents")
    .in("tier", uniqueTiers);
  if (tierSettingsError) {
    console.error("Tier settings unavailable:", tierSettingsError.message);
    return Response.json({ error: "We couldn't load our prices. Please try again in a moment.", code: "TIER_SETTINGS_UNAVAILABLE" }, { status: 503 });
  }
  const settingsMap: Record<string, { is_open?: boolean; max_slots?: number | null; price_cents?: number | null; pricing_rate?: number | null; min_card_value_cents?: number | null }> =
    Object.fromEntries((tierSettings ?? []).map((s) => [s.tier, s]));
  const liveTier = (tierId: RestorationTierId) => applyDbOverride(getTierById(tierId), settingsMap[tierId] ?? null);
  const cardPriceOf = (i: number) => getCardPriceCents(liveTier(tierOf(i)), data.cards[i].estimated_value_cents);

  // A tier's card-value cap is an eligibility condition (Terms 9.2): block, never upgrade silently
  for (const [i, card] of data.cards.entries()) {
    const tierId = tierOf(i);
    // Diamond is priced per card from its declared value, so each Diamond
    // card must itself meet the minimum (the admin's setting, else $5,000).
    // Cards on other tiers in the same order are unaffected.
    const min = diamondMinCents(tierId, liveTier(tierId));
    if (min !== null && card.estimated_value_cents < min) {
      return Response.json({
        error: `${card.card_name.trim()} is declared at $${(card.estimated_value_cents / 100).toLocaleString()}, below the ${getTierById(tierId).name} tier's $${(min / 100).toLocaleString()} minimum per card. Choose a different tier for it.`,
        code: "TIER_MIN",
      }, { status: 400 });
    }
    const max = getTierById(tierId).max_card_value_cents;
    if (max !== null && card.estimated_value_cents > max) {
      return Response.json({
        error: `${card.card_name.trim()} is declared at $${(card.estimated_value_cents / 100).toLocaleString()}, above the ${getTierById(tierId).name} tier's $${(max / 100).toLocaleString()} cap. Choose a higher tier for it.`,
        code: "TIER_CAP",
      }, { status: 400 });
    }
  }

  for (const tierId of uniqueTiers) {
    if (settingsMap[tierId]?.is_open === false) {
      return Response.json({ error: `The ${getTierById(tierId).name} tier is currently closed.`, code: "TIER_CLOSED" }, { status: 409 });
    }
  }

  // One slot is one order: this order takes one in each tier it includes, on
  // top of paid orders and checkouts started in the last hour
  // (SLOT_HOLD_MINUTES, lib/tier-slots.ts)
  const limitedTiers = uniqueTiers.filter((t) => tierMaxSlots(t, settingsMap[t]?.max_slots) !== null);
  if (limitedTiers.length > 0) {
    let usage: Record<string, number>;
    try {
      const slotsOpenedAt = await getSlotsOpenedAt();
      usage = await tierSlotUsage(admin, slotsOpenedAt);
      // Cash drop-off orders stay unpaid until the drop-off, past the hour a
      // pending checkout holds its slot: they keep holding it while their
      // appointment is active (requested or approved)
      for (const [tier, n] of Object.entries(await cashDropoffSlotUsage(admin, slotsOpenedAt))) usage[tier] = (usage[tier] ?? 0) + n;
    } catch (err) {
      console.error("Tier slot count failed:", err);
      return Response.json({ error: "We couldn't check how many spots are left. Please try again in a moment.", code: "SLOTS_UNAVAILABLE" }, { status: 503 });
    }
    for (const tierId of limitedTiers) {
      const maxSlots = tierMaxSlots(tierId, settingsMap[tierId]?.max_slots)!;
      if ((usage[tierId] ?? 0) + 1 > maxSlots) {
        return Response.json({
          error: `Sorry, the ${getTierById(tierId).name} tier is sold out. Please choose a different tier or join the waitlist.`,
          code: "TIER_SOLD_OUT",
        }, { status: 409 });
      }
    }
  }

  // Each card at its tier's price (Diamond: a share of its declared value)
  const cardPrices = data.cards.map((_, i) => cardPriceOf(i));
  const subtotalCents = cardPrices.reduce((sum, price) => sum + price, 0);
  const restorationTier: RestorationTierId | null = isMixed ? null : uniqueTiers[0];
  const serviceNameOf = (tierId: RestorationTierId) => `${getTierById(tierId).name} - Full Restoration & PSA Prep`;

  // Look up discount from DB using the affiliate code (never trust client-sent discount)
  let discountPercent = 0;
  let discountCents = 0;
  let discountLabel = data.affiliate_code?.trim() ?? "discount";
  let validatedAffiliateCode: string | null = null;
  if (data.affiliate_code) {
    const { data: affiliate } = await admin
      .from("affiliates")
      .select("code, discount_percent")
      .ilike("code", likeExact(data.affiliate_code.trim()))
      .single();
    if (affiliate) validatedAffiliateCode = affiliate.code;
    discountPercent = affiliate?.discount_percent ?? 0;
    if (discountPercent > 0) {
      discountCents = Math.round(subtotalCents * discountPercent / 100);
    }
  }

  // Loyalty discount — count this customer's completed paid orders
  const { count: completedOrderCount } = await admin
    .from("orders")
    .select("id", { count: "exact", head: true })
    .ilike("customer_email", likeExact(data.customer.email))
    .eq("payment_status", "paid")
    .neq("status", "awaiting_payment");
  const completedOrders = completedOrderCount ?? 0;
  let loyaltyDiscountPercent = 0;
  if (completedOrders === 1) loyaltyDiscountPercent = 5;
  else if (completedOrders >= 2) loyaltyDiscountPercent = 10;

  // Use whichever discount is higher
  if (loyaltyDiscountPercent > discountPercent) {
    discountPercent = loyaltyDiscountPercent;
    discountCents = Math.round(subtotalCents * discountPercent / 100);
    discountLabel = completedOrders === 1 ? "Loyalty — 2nd order" : "Loyalty — returning customer";
  }

  // Bulk pricing (10+ cards 10% off, 20+ 15% off, Diamond excluded) is a third
  // discount in the same contest: only the biggest one applies.
  const bulkPercent = bulkDiscountPercent(data.cards.length);
  let bulkDiscountCents = 0;
  if (bulkPercent > 0) {
    const bulkBaseCents = cardPrices.reduce((sum, price, i) => (isBulkEligible(tierOf(i)) ? sum + price : sum), 0);
    bulkDiscountCents = Math.round(bulkBaseCents * bulkPercent / 100);
    if (bulkDiscountCents > discountCents) {
      discountPercent = bulkPercent;
      discountCents = bulkDiscountCents;
      discountLabel = `Bulk (${data.cards.length} cards)`;
    }
  }

  if (data.customer.address.country && data.customer.address.country !== "US") {
    return Response.json(
      { error: "We currently only accept orders from within the United States.", code: "INTERNATIONAL_NOT_ACCEPTED" },
      { status: 400 }
    );
  }

  const isInternational = false;
  // Shipping is priced from the Shippo rate for this customer's ZIP (never the
  // browser's price). The prepaid label's rate (to us) covers the trip in and
  // the trip back, twice; a customer who sends the cards in their own way still
  // pays for the trip back, once, at the rate quoted from us to them. Cards on
  // more than one tier come back in one package per tier, and each package
  // back is charged at that same rate (lib/return-shipping.ts).
  const isBuyLabel = data.shipping_method === "buy_label";
  // Picked up and sent our own way (self-ship or drop-off): no rate to look up, $0.
  // With a prepaid label, its rate is still the trip to us (charged once).
  const rate = pickup && !isBuyLabel
    ? { amountCents: 0, carrier: PICKUP_RATE.carrier, serviceLevel: PICKUP_RATE.service_level }
    : data.shipping_rate
    ? await shippingRate(data.shipping_rate.object_id, data.customer.address.zip ?? "", isBuyLabel ? "in" : "back")
    : null;
  if (!rate) {
    return Response.json(
      { error: "Your shipping quote expired. Go back to the Shipping step and choose a rate again.", code: "RATE_EXPIRED" },
      { status: 400 }
    );
  }
  const shipping = shippingCharge(data.shipping_method, rate.amountCents, returnShipments, pickup);
  const shippingCents = shipping.totalCents;
  // "Gold bag, Silver bag" (the tiers as the admin names them)
  const returnBags = returnBagsLabel(returnTierGroups, (t) => liveTier(t as RestorationTierId).name);
  // The signed text's return line when everything comes back together
  const togetherLineName = `Return shipping, 1 package (everything together: ${returnBags})`;
  data.shipping_rate = { object_id: data.shipping_rate?.object_id ?? PICKUP_RATE_ID, amount_cents: shippingCents, carrier: rate.carrier, service_level: rate.serviceLevel };
  const isDomesticBuyLabel = data.shipping_method === "buy_label" && !isInternational;
  const signatureFeeCents = isDomesticBuyLabel && data.add_signature_confirmation ? SIGNATURE_FEE_CENTS : 0;

  // Sales tax — 6.625% on subtotal after discount
  const TAX_RATE = 0.06625;
  const taxCents = Math.round((subtotalCents - discountCents) * TAX_RATE);

  // Slab cracking — $7 per signed slab authorization
  const slabCrackCount = slabSigned.filter(Boolean).length;
  const slabCrackCents = slabCrackCount * 700;

  // Pregrade — $25/card, from the cards (or the older count), capped at card count
  const pregradeCount = data.cards.some((c) => c.needs_pregrade !== undefined)
    ? data.cards.filter((c) => c.needs_pregrade).length
    : Math.min(data.pregrade_count ?? 0, data.cards.length);
  const pregradeCents = pregradeCount * 2500;

  // Compute insurance server-side — never trust client price
  const SHIPPO_RATE = 0.015;
  const SHIPPO_MIN_CENTS = 250;
  const MARKUP = 1.1;
  let insuranceChargeCents = 0;
  if (INSURANCE_ENABLED && data.insurance_declared_value_cents && data.insurance_declared_value_cents > 0 && data.insurance_type) {
    const shippoCost = Math.max(Math.round(data.insurance_declared_value_cents * SHIPPO_RATE), SHIPPO_MIN_CENTS);
    const perDirection = Math.round(shippoCost * MARKUP);
    insuranceChargeCents = data.insurance_type === "round_trip" ? perDirection * 2 : perDirection;
  }
  if (election === "purchased" && insuranceChargeCents === 0) {
    return Response.json({ error: "Enter the amount to insure and pick a coverage, or decline shipping insurance.", code: "INSURANCE_INCOMPLETE" }, { status: 400 });
  }

  // Instagram feature add-on — $250 flat
  const instagramFeeCents = data.instagram_feature ? 25000 : 0;

  // Optional tip, as on the old site: added to the total, never covered by a gift card
  const tipCents = data.tip_cents ?? 0;

  // Gift card: covers the order up to the total before the Instagram feature,
  // the signature fee and the tip. The amount is held for this checkout so the
  // same balance can't discount another open one (lib/gift-card-holds.ts), and
  // Stripe is always left $0 or at least 50 cents to charge.
  const giftCardCapCents = subtotalCents - discountCents + taxCents + shippingCents + insuranceChargeCents + slabCrackCents + pregradeCents;
  const beforeGiftCardCents = giftCardCapCents + instagramFeeCents + signatureFeeCents + tipCents;
  const expiry = giftCardExpiry();
  const hold = await holdGiftCard(admin, {
    code: data.gift_card_code,
    maxCents: giftCardCapCents,
    dueCents: beforeGiftCardCents,
    kind: "restoration",
    customerEmail: data.customer.email,
    expiresAt: expiry.holdExpiresAt,
  });
  if (hold.status === "in_use") {
    return Response.json({ error: GIFT_CARD_IN_USE_MESSAGE, code: "GIFT_CARD_IN_USE" }, { status: 409 });
  }
  if (hold.status === "error") {
    return Response.json({ error: "We couldn't apply your gift card. Please try again in a moment.", code: "GIFT_CARD_UNAVAILABLE" }, { status: 503 });
  }
  const giftCardDiscountCents = hold.status === "held" ? hold.cents : 0;
  const giftCardId: string | null = hold.status === "held" ? hold.giftCardId : null;
  const holdId = hold.status === "held" ? hold.holdId : null;

  const totalCents = Math.max(0, beforeGiftCardCents - giftCardDiscountCents);

  const shipFromAddress = {
    name: data.customer.name,
    street1: data.customer.address.street1,
    street2: data.customer.address.street2 ?? null,
    city: data.customer.address.city,
    state: data.customer.address.state ?? null,
    zip: data.customer.address.zip ?? null,
    country: data.customer.address.country,
  };
  const shipToAddress = {
    name: process.env.BUSINESS_SHIPPING_NAME ?? "TCD",
    street1: process.env.BUSINESS_SHIPPING_STREET1 ?? "",
    city: process.env.BUSINESS_SHIPPING_CITY ?? "",
    state: process.env.BUSINESS_SHIPPING_STATE ?? "",
    zip: process.env.BUSINESS_SHIPPING_ZIP ?? "",
    country: "US",
  };

  // Insurance and signature confirmation are passed through Stripe metadata and
  // saved by the webhook once the order is paid.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const orderPayload: Record<string, any> = {
    customer_email: data.customer.email,
    customer_name: data.customer.name,
    customer_phone: data.customer.phone,
    ship_from_address: shipFromAddress,
    ship_to_address: shipToAddress,
    // A drop-off appointment is 'dropoff_appt': 'dropoff' already means cards in hand (docs/dropoff/SPEC.md)
    inbound_method: isDropoff ? "dropoff_appt" : data.shipping_method,
    subtotal_cents: subtotalCents,
    shipping_cents: shippingCents,
    total_cents: totalCents,
    customer_notes: data.customer_notes ?? null,
    restoration_tier: restorationTier ?? null,
    // Cash at drop-off: no Stripe page, so the order waits for its cards (and the cash) at once
    status: payCash ? "awaiting_cards" : "awaiting_payment",
    payment_status: "pending",
    slab_crack_count: slabCrackCount,
    instagram_feature: data.instagram_feature ?? false,
    // Order updates by Instagram DM (supabase/migrations/20261218_instagram_updates.sql)
    ...(normalizeInstagramHandle(data.customer.instagram) ? { instagram_handle: normalizeInstagramHandle(data.customer.instagram) } : {}),
    terms_version_id: terms.id,
    insurance_election: election,
    // Read by the admin breakdown, the admin new-order email and the affiliate pages.
    // A prepaid label's service is the trip in (and back); with the customer's
    // own shipping it's the trip back they paid for.
    ...(data.shipping_method === "buy_label"
      ? { inbound_carrier: data.shipping_rate.carrier, inbound_service_level: data.shipping_rate.service_level }
      : pickup
      ? {}
      : { return_carrier: data.shipping_rate.carrier, return_service_level: data.shipping_rate.service_level }),
    // Picked up in Ridgewood (supabase/migrations/20261213_pickup_return.sql): never a return label
    ...(pickup ? { return_method: PICKUP_RETURN_METHOD } : {}),
    ...(discountCents > 0 ? { discount_cents: discountCents, discount_percent: discountPercent } : {}),
    ...(validatedAffiliateCode ? { affiliate_code: validatedAffiliateCode } : {}),
    ...(giftCardDiscountCents > 0 ? {
      gift_card_code: data.gift_card_code?.trim().toUpperCase() ?? null,
      gift_card_discount_cents: giftCardDiscountCents,
    } : {}),
    ...(loyaltyDiscountPercent > 0 ? { loyalty_discount_percent: loyaltyDiscountPercent } : {}),
    // The packages back the customer paid for, for the per-bag return labels
    // (only set past one: an order without it paid for one, as every order before)
    ...(returnShipments > 1 ? { return_shipments_charged: returnShipments } : {}),
    // Everything back together in one package (only sent then: the column's
    // default is 'separate', and it may not exist yet)
    ...(together ? { return_ship_mode: "together", return_shipments_charged: 1 } : {}),
  };

  // Create order in DB
  const insertOrder = () => admin.from("orders").insert(orderPayload).select("id, order_number").single();
  let inserted = await insertOrder();
  // Before supabase/migrations/20261128_return_shipments.sql (or
  // 20261201_ship_together.sql): the count and the choice stay in the
  // order's history, the Stripe metadata and the signed text. The together
  // choice was checked against its column above, so missing it here means a
  // migration rolled back in between: said in the logs.
  for (let tries = 0; inserted.error && tries < 2; tries++) {
    const column = ["return_shipments_charged", "return_ship_mode"].find((c) => c in orderPayload && isMissingColumnError(inserted.error, c));
    if (!column) break;
    if (column === "return_ship_mode") console.error("Checkout: orders.return_ship_mode is missing; order saved without the together choice");
    delete orderPayload[column];
    inserted = await insertOrder();
  }
  const { data: order, error: orderErr } = inserted;
  if (orderErr || !order) {
    console.error("Failed to create order — Supabase error:", JSON.stringify(orderErr));
    console.error("Payload keys attempted:", Object.keys(orderPayload).join(", "));
    const ref = `ORDER_SAVE_FAILED-${Date.now().toString(36).toUpperCase()}`;
    const actualError = orderErr
      ? `${orderErr.message}${orderErr.details ? ` | ${orderErr.details}` : ""}${orderErr.hint ? ` | Hint: ${orderErr.hint}` : ""} | Code: ${orderErr.code ?? "unknown"}`
      : "No order returned from insert";
    await releaseGiftCardHold(admin, holdId, "checkout_failed");
    await logCheckoutError({
      ref,
      timestamp: new Date().toISOString(),
      code: "ORDER_SAVE_FAILED",
      actual_error: actualError,
      customer_name: data.customer.name,
      customer_email: data.customer.email,
      customer_phone: data.customer.phone,
      tier: restorationTier ?? uniqueTiers.join("+"),
      card_count: data.cards.length,
      shipping_method: data.shipping_method,
      user_agent: userAgent,
    });
    return Response.json({
      error: "Failed to save your order. Please try again or DM @the_card_doc on Instagram.",
      code: "ORDER_SAVE_FAILED",
      ref,
    }, { status: 500 });
  }

  await attachGiftCardHold(admin, holdId, { orderId: order.id });

  // Nothing can be paid for now: the order is kept (signed records are
  // permanent), marked cancelled, and its gift card hold let go
  let appointmentId: string | null = null;
  const stopCheckout = async (note: string) => {
    await releaseGiftCardHold(admin, holdId, "checkout_failed");
    // Its drop-off time goes back on offer
    if (appointmentId) {
      const { error } = await admin.from("dropoff_appointments").update({ status: "cancelled" }).eq("id", appointmentId).eq("status", "requested");
      if (error) console.error("Checkout: drop-off request not cancelled:", error.message);
    }
    await admin.from("orders").update({ status: "cancelled", internal_notes: note }).eq("id", order.id);
  };

  // Insert order_services: price_cents is the per-card price and quantity the
  // card count, so price_cents × quantity adds up to the subtotal. Cards are
  // grouped by tier and price (percentage tiers can price each card differently).
  const orderServices: { order_id: string; service_id: string; service_name: string; price_cents: number; quantity: number }[] = [];
  const groups = new Map<string, { tierId: RestorationTierId; price: number; count: number }>();
  cardPrices.forEach((price, i) => {
    const tierId = tierOf(i);
    const key = `${tierId}:${price}`;
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { tierId, price, count: 1 });
  });
  for (const { tierId, price, count } of groups.values()) {
    orderServices.push({
      order_id: order.id,
      service_id: tierId,
      service_name: serviceNameOf(tierId),
      price_cents: price,
      quantity: count,
    });
  }
  if (slabCrackCount > 0) {
    orderServices.push({
      order_id: order.id,
      service_id: "slab_crack",
      service_name: "Slab Cracking",
      price_cents: 700,
      quantity: slabCrackCount,
    });
  }
  if (pregradeCount > 0) {
    orderServices.push({
      order_id: order.id,
      service_id: "pregrade",
      service_name: "Pregrade",
      price_cents: 2500,
      quantity: pregradeCount,
    });
  }
  if (instagramFeeCents > 0) {
    orderServices.push({
      order_id: order.id,
      service_id: "instagram_feature",
      service_name: "Instagram Feature — Card in a Video",
      price_cents: 25000,
      quantity: 1,
    });
  }
  const { error: servicesErr } = await admin.from("order_services").insert(orderServices);

  // Insert cards (the order's items), each with what it cost: its service
  // price and its share of the discount and tax, for per-card refunds
  const bulkWon = bulkDiscountCents > 0 && discountCents === bulkDiscountCents;
  const amounts = itemAmounts(cardPrices, discountCents, bulkWon ? cardTiers.map((t) => isBulkEligible(t)) : undefined);
  const cardIds = data.cards.map(() => randomUUID());
  const cardRows = data.cards.map((c, i) => ({
    id: cardIds[i],
    order_id: order.id,
    card_name: c.card_name.trim(),
    photo_urls: c.photo_urls,
    card_set: c.card_set ?? null,
    card_year: c.card_year ?? null,
    card_number: c.card_number ?? null,
    variation: c.variation ?? null,
    grading_company: c.grading_company ?? null,
    grade: c.grade ?? null,
    cert_number: c.cert_number ?? null,
    known_defects: c.known_defects ?? null,
    estimated_value_cents: c.estimated_value_cents,
    notes: c.notes ?? null,
    service_ids: c.service_ids?.length ? c.service_ids : null,
    tier: cardTiers[i],
    slab_removal_selected: !!slabSigned[i],
    pregrade_selected: !!c.needs_pregrade,
    status: "active",
    ...amounts[i],
  }));
  const { error: cardsErr } = await admin.from("cards").insert(cardRows);

  // Insert event
  await admin.from("order_events").insert({
    created_by: "customer",
    order_id: order.id,
    event_type: "checkout_initiated",
    description: isMixed
      ? `Checkout session created — mixed tiers: ${uniqueTiers.join(", ")}`
      : restorationTier
      ? `Checkout session created — tier: ${restorationTier}`
      : "Checkout session created",
    is_customer_visible: false,
    // One package back per tier: what checkout charged for them, readable
    // before the return_shipments_charged column exists (add-cards prices an
    // extra package from it); everything together: one package, said so
    ...(returnShipments > 1 || together
      ? { metadata: { return_shipments: returnShipments, return_trip_cents: shipping.tripCents, return_tiers: returnTierGroups, ...(together ? { return_ship_mode: "together" } : {}) } }
      : {}),
  });

  // Exactly what the customer is authorizing, recorded with the master signature
  const perCardPregrade = data.cards.some((c) => c.needs_pregrade !== undefined);
  const insuranceTrip = data.insurance_type === "round_trip" ? "to us and back" : data.insurance_type === "return" ? "return trip" : "trip to us";
  const authorized: AuthorizedOrder = {
    order_number: order.order_number,
    cards: data.cards.map((c, i) => ({
      ...cardDetails(c, c.estimated_value_cents),
      services: [
        { name: serviceNameOf(tierOf(i)), cents: cardPrices[i] },
        ...(slabSigned[i] ? [{ name: "Slab removal (signed authorization)", cents: 700 }] : []),
        ...(perCardPregrade && c.needs_pregrade ? [{ name: "Pregrade", cents: 2500 }] : []),
      ],
    })),
    order_lines: [
      ...(!perCardPregrade && pregradeCount > 0 ? [{ name: `Pregrade x ${pregradeCount}`, cents: pregradeCents }] : []),
      ...(discountCents > 0 ? [{ name: "Discount", cents: -discountCents }] : []),
      ...(instagramFeeCents > 0 ? [{ name: "Instagram Feature (card in a video)", cents: instagramFeeCents }] : []),
      // One tier: one package back, as always. More: one package back per
      // tier, each at the same rate ("Return shipping × 2 (Gold bag, Silver bag)"),
      // or all of them in one package when the customer asked for that
      // Picked up in Ridgewood: the prepaid label's trip to us (if any), and the $0 pickup
      ...(pickup
        ? [
            data.shipping_method === "buy_label"
              ? { name: `Prepaid shipping label, to us, ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`, cents: shippingCents }
              : dropoff
              ? { name: `Getting your cards to us: drop-off in Ridgewood, NJ, requested for ${formatSlot(dropoff.slot_start)} (a request until we approve it); payment ${payCash ? "in cash at drop-off, before any work starts" : "online now"}` }
              : { name: "Shipping to us: you send the cards yourself" },
            { name: PICKUP_RETURN_LINE, cents: 0 },
          ]
        : data.shipping_method === "buy_label"
        ? returnShipments > 1
          ? [
              { name: "Prepaid shipping label, to us", cents: shipping.inboundCents },
              { name: `${returnShippingName(returnShipments, returnBags)}, ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}, ${usd(shipping.tripCents)} each`, cents: shipping.returnCents },
            ]
          : together
          ? [
              { name: "Prepaid shipping label, to us", cents: shipping.inboundCents },
              { name: `${togetherLineName}, ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`, cents: shipping.returnCents },
            ]
          : [{ name: "Prepaid shipping label, to us and back", cents: shippingCents }]
        : [
            dropoff
              ? { name: `Getting your cards to us: drop-off in Ridgewood, NJ, requested for ${formatSlot(dropoff.slot_start)} (a request until we approve it); payment ${payCash ? "in cash at drop-off, before any work starts" : "online now"}` }
              : { name: "Shipping to us: you send the cards yourself" },
            returnShipments > 1
              ? { name: `${returnShippingName(returnShipments, returnBags)}, ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}, ${usd(shipping.tripCents)} each`, cents: shipping.returnCents }
              : together
              ? { name: `${togetherLineName}, ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`, cents: shipping.returnCents }
              : { name: `Return shipping to you, ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`, cents: shippingCents },
          ]),
      ...(signatureFeeCents > 0 ? [{ name: "Signature confirmation", cents: signatureFeeCents }] : []),
      election === "purchased"
        ? { name: `Shipping insurance (${insuranceTrip}), coverage ${usd(data.insurance_declared_value_cents ?? 0)}`, cents: insuranceChargeCents }
        : { name: "Shipping insurance: declined" },
      { name: "Sales tax", cents: taxCents },
      ...(giftCardDiscountCents > 0 ? [{ name: "Gift card", cents: -giftCardDiscountCents }] : []),
      ...(tipCents > 0 ? [{ name: "Tip", cents: tipCents }] : []),
    ],
    total_cents: totalCents,
    choices: signingChoices(data),
    ...(returnShipments > 1 ? { return_shipping: { packages: returnShipments, trip_cents: shipping.tripCents, tiers: returnTierGroups } } : {}),
    ...(together ? { return_shipping: { packages: 1, trip_cents: shipping.tripCents, tiers: returnTierGroups, mode: "together" as const } } : {}),
    // Cards on 2+ tiers: one plain line saying how they come back
    ...(shipModeChosen ? { return_ship_mode: returnShipMode } : {}),
  };

  // The signatures and consents must be on file before payment
  const ctx = await signingContext(request, data.customer.email);
  const signatureInputs: SignatureInput[] = [
    masterSignatureInput(order.id, terms, data.terms!.signer_name, authorized),
    ...data.cards.flatMap((c, i) => {
      const sig = slabSigned[i];
      return sig ? [slabSignatureInput(order.id, terms, cardIds[i], { ...c, declared_value_cents: c.estimated_value_cents }, sig.signer_name)] : [];
    }),
  ];
  const recordsErr = cardsErr ?? servicesErr;
  const signed = recordsErr ? { error: recordsErr.message } : await recordSignatures(admin, signatureInputs, ctx);
  const consentError = "error" in signed ? null : await recordConsents(admin, checkoutConsents(order.id, data), ctx);
  if ("error" in signed || consentError) {
    console.error("Checkout records failed:", "error" in signed ? signed.error : consentError);
    await stopCheckout("Checkout stopped: the signed records could not be saved.");
    return Response.json({
      error: "We couldn't save your signed order. Please try again or DM @the_card_doc on Instagram.",
      code: "SIGNATURE_SAVE_FAILED",
    }, { status: 500 });
  }

  await admin.from("order_events").insert({
    created_by: "customer",
    order_id: order.id,
    event_type: "terms_signed",
    description: [
      `Terms of Service v${terms.version} signed by ${data.terms!.signer_name.trim()}`,
      slabCrackCount ? `Slab Removal Authorization × ${slabCrackCount}` : "",
      droppedSlabs.length ? `slab removal dropped (not authorized): ${droppedSlabs.join(", ")}` : "",
      `shipping insurance ${election}`,
    ].filter(Boolean).join("; "),
    is_customer_visible: false,
  });

  // The drop-off request, linked to the order (docs/dropoff/SPEC.md). The
  // slot is held from now: one active request per slot (database index).
  if (dropoff) {
    const smsConsent = orderSmsConsent({ phone: data.customer.phone, email: data.customer.email, orderId: order.id, source: "restoration_checkout" });
    let booked: Awaited<ReturnType<typeof createDropoffRequest>>;
    try {
      booked = await createDropoffRequest({
        kind: "restoration",
        orderId: order.id,
        slotIso: dropoff.slot_start,
        payment: dropoff.payment,
        customerName: data.customer.name,
        customerEmail: data.customer.email,
        customerPhone: data.customer.phone,
        smsConsent: smsConsent !== null,
        cards: payCash
          ? (dropoff.cards ?? []).map((c) => ({ name: c.name, set: c.set ?? "", year: c.year ?? "", value_cents: c.value_cents, notes: c.notes ?? "" }))
          : [],
        customerNote: dropoff.customer_note || data.customer_notes || null,
      });
    } catch (err) {
      console.error("Drop-off request failed:", err);
      booked = { ok: false, reason: "error" };
    }
    if (!booked.ok) {
      await stopCheckout(`Checkout stopped: drop-off request not booked (${booked.reason}).`);
      return booked.reason === "slot_taken"
        ? Response.json({ error: "That drop-off time was just taken. Go back to the Shipping step and pick another time.", code: "DROPOFF_SLOT_TAKEN" }, { status: 409 })
        : booked.reason === "invalid_slot"
        ? Response.json({ error: "That drop-off time isn't available. Go back to the Shipping step and pick another time.", code: "DROPOFF_INVALID_SLOT" }, { status: 409 })
        : Response.json({ error: "We couldn't book your drop-off time. Please try again in a moment.", code: "DROPOFF_UNAVAILABLE" }, { status: 503 });
    }
    appointmentId = booked.id;
    await admin.from("order_events").insert({
      created_by: "customer",
      order_id: order.id,
      event_type: "dropoff_requested",
      description: `Drop-off requested for ${formatSlot(dropoff.slot_start)}; paying ${payCash ? "cash at drop-off" : "online"}`,
      is_customer_visible: false,
    });
  }

  // Cash at drop-off: no Stripe session. The order stays payment pending and
  // goes on Unpaid / To Be Paid, where the admin marks it paid when the cash
  // is handed over. Then the "Request received" page (no address).
  if (payCash && dropoff && appointmentId) {
    const slotDay = todayNewYork(new Date(dropoff.slot_start));
    const unpaid = unpaidFields({
      order_id: order.id,
      customer_name: data.customer.name,
      customer_email: data.customer.email,
      customer_phone: data.customer.phone,
      description: `Order #${order.order_number}: ${data.cards.length} card${data.cards.length === 1 ? "" : "s"}, drop-off ${formatSlot(dropoff.slot_start)}`,
      amount: (totalCents / 100).toFixed(2),
      due_date: slotDay,
      notes: "Cash at drop-off",
    });
    const { error: unpaidError } = unpaid.ok
      ? await admin.from("unpaid_orders").insert({ ...unpaid.fields, status: "unpaid", created_by: "checkout", updated_by: "checkout" })
      : { error: { message: unpaid.error } };
    if (unpaidError) {
      // The order and request stand; the admin is told so the cash is still collected
      console.error("Cash drop-off: unpaid row not saved:", unpaidError.message);
      await logCheckoutError({
        ref: `UNPAID_ROW_FAILED-${Date.now().toString(36).toUpperCase()}`,
        timestamp: new Date().toISOString(),
        code: "UNPAID_ROW_FAILED",
        actual_error: `Order ${order.order_number} (cash at drop-off, ${usd(totalCents)}) is not on Unpaid / To Be Paid: ${unpaidError.message}`,
        customer_name: data.customer.name,
        customer_email: data.customer.email,
        customer_phone: data.customer.phone,
        tier: restorationTier ?? uniqueTiers.join("+"),
        card_count: data.cards.length,
        shipping_method: data.shipping_method,
        user_agent: userAgent,
      });
    }

    recordOrderSmsConsentLater(orderSmsConsent({
      phone: data.customer.phone,
      email: data.customer.email,
      orderId: order.id,
      source: "restoration_checkout",
    }));

    // "We got your request" (no address); never fails the order
    try {
      const { data: appt } = await admin.from("dropoff_appointments").select("*").eq("id", appointmentId).maybeSingle();
      if (appt) await sendDropoffRequestReceived(appt);
    } catch (err) {
      console.error("Drop-off request-received notice failed:", err);
    }

    // The appointment id is the page's key (unguessable; a "token" parameter
    // keeps analytics off that tab, lib/tracking-guard.ts)
    return Response.json({ url: `${siteUrl()}/checkout/dropoff-requested?token=${appointmentId}` });
  }

  // Build Stripe line items — one per tier
  const lineItems: { price_data: { currency: string; product_data: { name: string }; unit_amount: number }; quantity: number }[] = [];

  // For percentage-based tiers (Elite), each card may have a different price — one line item per card.
  // For fixed tiers, group by tier so Stripe shows a cleaner receipt.
  const hasPercentageTier = uniqueTiers.some((t) => getTierById(t).pricing_type === "percentage");
  if (hasPercentageTier) {
    data.cards.forEach((card, i) => {
      const price = cardPrices[i];
      if (price > 0) {
        lineItems.push({
          price_data: { currency: "usd", product_data: { name: `${liveTier(tierOf(i)).name} - ${card.card_name}` }, unit_amount: price },
          quantity: 1,
        });
      }
    });
  } else {
    const tierCardCounts: Partial<Record<RestorationTierId, number>> = {};
    for (const tierId of uniqueTiers) tierCardCounts[tierId] = cardTiers.filter((t) => t === tierId).length;
    for (const [tierId, count] of Object.entries(tierCardCounts) as [RestorationTierId, number][]) {
      const tier = liveTier(tierId);
      lineItems.push({
        price_data: { currency: "usd", product_data: { name: `${tier.name} - Full Restoration & PSA Prep` }, unit_amount: tier.price_cents },
        quantity: count,
      });
    }
  }
  lineItems.push({
    price_data: { currency: "usd", product_data: { name: "Sales Tax (6.625%)" }, unit_amount: taxCents },
    quantity: 1,
  });

  if (shippingCents > 0 && (returnShipments > 1 || together)) {
    // One package back per tier: the trip to us (prepaid label) once, and the
    // same rate for each package back, so the lines add up to shippingCents.
    // Everything together: the same, with one package back
    const service = `${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`;
    if (shipping.inboundCents > 0) {
      lineItems.push({
        price_data: { currency: "usd", product_data: { name: `Shipping to Us, ${service}` }, unit_amount: shipping.inboundCents },
        quantity: 1,
      });
    }
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: { name: together ? `Return Shipping, ${service} (Everything Together, 1 Package)` : `Return Shipping, ${service} (${returnBags})` },
        unit_amount: shipping.tripCents,
      },
      quantity: returnShipments,
    });
  } else if (shippingCents > 0) {
    const shippingLabel = data.shipping_method !== "buy_label"
      ? `Return Shipping — ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`
      : pickup
      ? `Shipping to Us — ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`
      : `Shipping — ${data.shipping_rate.carrier} ${data.shipping_rate.service_level}`;
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: { name: shippingLabel },
        unit_amount: shippingCents,
      },
      quantity: 1,
    });
  }
  if (insuranceChargeCents > 0 && data.insurance_type) {
    const insLabel = data.insurance_type === "round_trip"
      ? "Package Insurance — Round Trip (both directions)"
      : data.insurance_type === "return"
      ? "Package Insurance — Return (The Card Doc → you)"
      : "Package Insurance — Inbound (you → The Card Doc)";
    lineItems.push({
      price_data: { currency: "usd", product_data: { name: insLabel }, unit_amount: insuranceChargeCents },
      quantity: 1,
    });
  }
  if (signatureFeeCents > 0) {
    lineItems.push({
      price_data: { currency: "usd", product_data: { name: "Signature Confirmation on Delivery" }, unit_amount: signatureFeeCents },
      quantity: 1,
    });
  }
  if (slabCrackCents > 0) {
    lineItems.push({
      price_data: { currency: "usd", product_data: { name: "Slab Cracking" }, unit_amount: 700 },
      quantity: slabCrackCount,
    });
  }
  if (pregradeCents > 0) {
    lineItems.push({
      price_data: { currency: "usd", product_data: { name: "Pregrade" }, unit_amount: 2500 },
      quantity: pregradeCount,
    });
  }
  if (instagramFeeCents > 0) {
    lineItems.push({
      price_data: { currency: "usd", product_data: { name: "Instagram Feature — Card in a Video" }, unit_amount: 25000 },
      quantity: 1,
    });
  }

  if (tipCents > 0) {
    lineItems.push({
      price_data: { currency: "usd", product_data: { name: "Tip — Thank you!" }, unit_amount: tipCents },
      quantity: 1,
    });
  }

  // Discount and gift card go to Stripe as one fixed-amount coupon. Stripe refuses
  // negative line items, and a percent coupon would also take the percentage off
  // tax and add-ons, so the charge would not match totalCents.
  let stripeDiscounts: Stripe.Checkout.SessionCreateParams["discounts"] = undefined;
  const couponCents = discountCents + giftCardDiscountCents;
  if (couponCents > 0) {
    const couponName = [
      discountCents > 0 ? `${discountPercent}% Off — ${discountLabel}` : null,
      giftCardDiscountCents > 0 ? `Gift Card (${data.gift_card_code?.trim().toUpperCase()})` : null,
    ].filter(Boolean).join(" + ").slice(0, 40);
    try {
      const coupon = await stripe.coupons.create({
        amount_off: couponCents,
        currency: "usd",
        duration: "once",
        name: couponName,
      });
      stripeDiscounts = [{ coupon: coupon.id }];
    } catch (err) {
      console.error("Failed to create Stripe coupon:", err);
      await stopCheckout("Payment session could not be created.");
      return Response.json({
        error: "Payment setup failed. Please try again. If this keeps happening, DM @the_card_doc on Instagram.",
        code: "PAYMENT_SETUP_FAILED",
      }, { status: 500 });
    }
  }

  const appUrl = siteUrl();
  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: data.customer.email,
      line_items: lineItems,
      discounts: stripeDiscounts,
      // The page closes when the order's tier slot stops being held
      // (CHECKOUT_SESSION_MINUTES, lib/tier-slots.ts), so nobody can pay after
      // their slot was let go. With a gift card it closes when the hold says
      // (lib/gift-card-holds.ts), which is the same hour.
      expires_at: giftCardDiscountCents > 0 ? expiry.stripeExpiresAt : Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_MINUTES * 60,
      success_url: `${appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/checkout/cancel`,
      // Picked up in Ridgewood: said on the payment page (no $0 line item)
      ...(pickup ? { custom_text: { submit: { message: PICKUP_STRIPE_NOTE } } } : {}),
      metadata: {
        order_id: order.id,
        order_number: order.order_number ?? "",
        // only set for domestic buy_label — webhook uses this to purchase inbound label
        // (never for a drop-off: the old site's webhook would buy one)
        shipping_rate_object_id: (!isInternational && data.shipping_method === "buy_label" && !isDropoff)
          ? (data.shipping_rate?.object_id ?? "")
          : "",
        is_international: isInternational ? "true" : "",
        // Drop-off paid online: the request waits for this payment (docs/dropoff/SPEC.md)
        ...(dropoff && appointmentId ? { shipping_method: "dropoff", dropoff_appointment_id: appointmentId } : {}),
        gift_card_id: giftCardId ?? "",
        gift_card_discount_cents: giftCardDiscountCents > 0 ? String(giftCardDiscountCents) : "",
        // Insurance, signature, slab crack — passed via metadata so the webhook can save them
        insurance_declared_value_cents: (INSURANCE_ENABLED && insuranceChargeCents > 0 && data.insurance_declared_value_cents)
          ? String(data.insurance_declared_value_cents)
          : "",
        insurance_type: (INSURANCE_ENABLED && insuranceChargeCents > 0 && data.insurance_type)
          ? data.insurance_type
          : "",
        add_signature_confirmation: signatureFeeCents > 0 ? "true" : "",
        slab_crack_count: slabCrackCount > 0 ? String(slabCrackCount) : "",
        pregrade_count: pregradeCount > 0 ? String(pregradeCount) : "",
        instagram_feature: data.instagram_feature ? "true" : "",
        loyalty_discount_percent: loyaltyDiscountPercent > 0 ? String(loyaltyDiscountPercent) : "",
        bulk_discount_percent: bulkDiscountCents > 0 && discountCents === bulkDiscountCents ? String(bulkPercent) : "",
        // Packages back paid for (one per tier), when more than one
        ...(returnShipments > 1 ? { return_shipments: String(returnShipments), return_bags: returnBags.slice(0, 500) } : {}),
        // Everything back together in one package: the confirmation email says so
        ...(together ? { return_ship_mode: "together", return_tiers: String(returnTierGroups.length), return_bags: returnBags.slice(0, 500) } : {}),
        // Picked up in Ridgewood (lib/pickup.ts): no return label
        ...(pickup ? { return_method: PICKUP_RETURN_METHOD } : {}),
      },
    });
  } catch (err) {
    console.error("Stripe session creation failed:", err);
    const ref = `PAYMENT_SETUP_FAILED-${Date.now().toString(36).toUpperCase()}`;
    const stripeMsg = err instanceof Error ? err.message : String(err);
    await stopCheckout("Payment session could not be created.");
    await logCheckoutError({
      ref,
      timestamp: new Date().toISOString(),
      code: "PAYMENT_SETUP_FAILED",
      actual_error: stripeMsg,
      customer_name: data.customer.name,
      customer_email: data.customer.email,
      customer_phone: data.customer.phone,
      tier: restorationTier ?? uniqueTiers.join("+"),
      card_count: data.cards.length,
      shipping_method: data.shipping_method,
      user_agent: userAgent,
    });
    return Response.json({
      error: "Payment setup failed. Please try again. If this keeps happening, DM @the_card_doc on Instagram.",
      code: "PAYMENT_SETUP_FAILED",
      ref,
    }, { status: 500 });
  }

  // Save Stripe session ID (on the order, and on the gift card hold)
  await admin.from("orders").update({ stripe_session_id: session.id }).eq("id", order.id);
  await attachGiftCardHold(admin, holdId, { sessionId: session.id });

  // Order update texts are automatic for a phone we can text (the notice under
  // the Phone field): the record is saved after this answer goes out, never
  // holding up or failing checkout (lib/sms-checkout.ts)
  recordOrderSmsConsentLater(orderSmsConsent({
    phone: data.customer.phone,
    email: data.customer.email,
    orderId: order.id,
    source: "restoration_checkout",
  }));

  return Response.json({ url: session.url });
}

/**
 * Tier slots held by cash drop-off orders past the hour a pending checkout
 * holds them (tierSlotUsage already counts younger ones): unpaid, not
 * cancelled, placed since the slots opened, with an active appointment.
 * Empty when the drop-off table can't be read (logged).
 */
async function cashDropoffSlotUsage(admin: ReturnType<typeof createAdminClient>, slotsOpenedAt: string | null): Promise<Record<string, number>> {
  const heldSince = Date.now() - SLOT_HOLD_MINUTES * 60 * 1000;
  type Row = { order_id: string | null; orders: { restoration_tier: string | null; payment_status: string | null; status: string | null; created_at: string; cards: { tier: string | null }[] | null } | null };
  const { data, error } = await admin
    .from("dropoff_appointments")
    .select("order_id, orders(restoration_tier, payment_status, status, created_at, cards(tier))")
    .eq("kind", "restoration")
    .eq("payment", "cash")
    .in("status", ["requested", "approved"])
    .not("order_id", "is", null)
    .limit(1000);
  if (error) {
    console.warn("Cash drop-off slot count unavailable:", error.message);
    return {};
  }
  const usage: Record<string, number> = {};
  for (const row of (data ?? []) as unknown as Row[]) {
    const o = row.orders;
    if (!o || o.payment_status !== "pending" || o.status === "cancelled") continue;
    const created = new Date(o.created_at).getTime();
    if (created >= heldSince) continue;
    if (slotsOpenedAt && created < new Date(slotsOpenedAt).getTime()) continue;
    for (const tier of slotTiersOfOrder(o.restoration_tier, (o.cards ?? []).map((c) => c.tier))) usage[tier] = (usage[tier] ?? 0) + 1;
  }
  return usage;
}
