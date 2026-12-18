import { z } from "zod";
import { normalizeInstagramHandle } from "@/lib/instagram/handle";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe } from "@/lib/stripe";
import { itemAmounts } from "@/lib/item-pricing";
import { bulkDiscountCentsOf, bulkDiscountPercent } from "@/lib/bulk-pricing";
import {
  CardFieldsSchema, SigningSchema, cardDetails, checkoutConsents, signingChoices, masterSignatureInput, signingError, slabSignatureFor, slabSignatureInput, usd,
  type AuthorizedOrder,
} from "@/lib/checkout-signing";
import { recordConsents, recordSignatures, signingContext, type SignatureInput } from "@/lib/signatures";
import { ensureTermsVersion, type TermsVersionRow } from "@/lib/terms-versions";
import { shippingRate } from "@/lib/inbound-rate";
import { MAX_CARD_PHOTOS } from "@/lib/site-config";
import { US_STATES } from "@/lib/constants";
import { siteUrl } from "@/lib/site-url";
import { findCode } from "@/lib/creator-portal";
import { withRefusalTracking } from "@/lib/checkout-funnel-server";
import { CHECKOUT_SESSION_MINUTES } from "@/lib/tier-slots";
import { orderSmsConsent } from "@/lib/sms-checkout";
import { recordOrderSmsConsentLater } from "@/lib/sms-checkout-server";
import { isSlotBookable, releaseOwnUnpaidHolds } from "@/lib/dropoff/availability";
import { createDropoffRequest } from "@/lib/dropoff/booking";
import { formatSlot } from "@/lib/dropoff/area";
import { sendDropoffRequestReceived } from "@/lib/dropoff/notify";
import { PICKUP_RATE, PICKUP_RETURN_LINE, PICKUP_RETURN_METHOD, PICKUP_STRIPE_NOTE } from "@/lib/pickup";

const CardSchema = z.object({
  card_name: z.string().trim().min(1).max(200),
  // Required: every card needs its own declared value (Terms Section 4)
  declared_value_cents: z.number().int().positive(),
  photo_urls: z.array(z.string().url()).max(MAX_CARD_PHOTOS).optional().default([]),
  needs_slab_crack: z.boolean().optional(),
}).extend(CardFieldsSchema.shape);

// Drop off (docs/dropoff/SPEC.md): the cards the customer says they'll bring
// (the cash form's rows, prefilled from the order's cards and editable)
const DropoffCardSchema = z.object({
  name: z.string().trim().min(1).max(200),
  set: z.string().trim().max(200).optional().nullable(),
  year: z.string().trim().max(20).optional().nullable(),
  value_cents: z.number().int().min(0).max(100_000_000).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

const DropoffSchema = z.object({
  // The requested 15-minute slot start (an ISO instant); availability checks it
  slot_iso: z.string().min(10).max(40),
  payment: z.enum(["online", "cash"]),
  cards: z.array(DropoffCardSchema).max(200).optional().default([]),
});

const NJ_TAX_RATE = 0.06625;
const HIGH_VALUE_THRESHOLD_CENTS = 150000; // $1,500

const Body = z.object({
  customer_name: z.string().min(1),
  customer_email: z.string().email(),
  customer_phone: z.string().min(7),
  // Optional Instagram username for order updates by DM; one that can't be a username is left off
  customer_instagram: z.string().max(200).optional(),
  cards: z.array(CardSchema).min(1, "Please add at least one card."),
  add_pre_grade: z.boolean().optional().default(false),
  // "dropoff": the customer brings the cards to us (Ridgewood, NJ); it is
  // priced like self_ship (return shipping only, no inbound label or insurance)
  shipping_method: z.enum(["buy_label", "self_ship", "dropoff"]),
  dropoff: DropoffSchema.optional(),
  // The rate the customer picked from /api/prep/rates; its price is looked up
  // again at Shippo (shipping_amount_cents from the browser is not used)
  shipping_rate_object_id: z.string().optional(),
  // "pickup": picked up in Ridgewood, NJ, $0 (lib/pickup.ts); missing or "ship": shipped back, as before
  return_method: z.enum(["ship", "pickup"]).optional(),
  shipping_amount_cents: z.number().int().min(0).optional().default(0),
  country: z.string().length(2).optional().default("US"),
  street1: z.string().optional(),
  street2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  insurance_election: z.enum(["purchased", "declined"]).nullable().optional(),
  add_insurance: z.boolean().optional().default(false),
  insurance_amount_cents: z.number().int().min(0).max(1_000_000).optional().default(0),
  social_handle: z.string().optional(),
  customer_notes: z.string().optional(),
  affiliate_code: z.string().optional(),
}).extend(SigningSchema.shape);

async function getPrepPrices(admin: ReturnType<typeof createAdminClient>) {
  try {
    const { data } = await admin
      .from("store_config")
      .select("key, value")
      .in("key", ["prep_standard_price_cents", "prep_pre_grade_price_cents", "prep_slab_crack_price_cents", "prep_open"]);
    const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
    return {
      standardPriceCents: parseInt(map.prep_standard_price_cents ?? "2500", 10),
      preGradePriceCents: parseInt(map.prep_pre_grade_price_cents ?? "500", 10),
      slabCrackPriceCents: parseInt(map.prep_slab_crack_price_cents ?? "700", 10),
      isOpen: (map.prep_open ?? "true") !== "false",
    };
  } catch {
    return { standardPriceCents: 2500, preGradePriceCents: 500, slabCrackPriceCents: 700, isOpen: true };
  }
}

function cardPrepCents(declaredValueCents: number, standardPriceCents: number): number {
  if (declaredValueCents >= HIGH_VALUE_THRESHOLD_CENTS) return Math.round(declaredValueCents * 0.02);
  return standardPriceCents;
}

// Shippo SHIPPO-provider insurance: ~1.5% of declared value, min $1.00
function estimateInsuranceCents(declaredValueCents: number): number {
  return Math.max(100, Math.round(declaredValueCents * 0.015));
}

// Records refusals for the admin's Checkout Funnel (lib/checkout-funnel-server.ts)
export async function POST(request: Request) {
  return withRefusalTracking("prep", request, () => createPrepCheckout(request));
}

async function createPrepCheckout(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body) return Response.json({ error: "Invalid request body" }, { status: 400 });

  const parsed = Body.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Invalid data", details: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;

  // Terms of Service v1.0 (lib/checkout-signing.ts): the master signature and
  // e-sign consent are required
  const signingProblem = signingError(d);
  if (signingProblem) return Response.json(signingProblem, { status: 400 });

  // Shipping insurance is a required choice (Terms 15.2, 15.4). Through us it
  // covers only our prepaid label's trip in.
  if (d.insurance_election !== "purchased" && d.insurance_election !== "declined") {
    return Response.json({ error: "Please choose whether to buy or decline shipping insurance.", code: "INSURANCE_ELECTION_REQUIRED" }, { status: 400 });
  }
  if (d.insurance_election === "purchased" && (d.shipping_method !== "buy_label" || !(d.insurance_amount_cents > 0))) {
    return Response.json({ error: "Insurance through us needs a prepaid label and an amount to insure. Enter one, or decline shipping insurance.", code: "INSURANCE_INCOMPLETE" }, { status: 400 });
  }

  // Drop off: a requested time is required, and it must still be open
  const isDropoff = d.shipping_method === "dropoff";
  const dropoff = isDropoff ? d.dropoff : undefined;
  if (isDropoff && !dropoff) {
    return Response.json({ error: "Choose a drop-off date and time, and how you'll pay.", code: "DROPOFF_INCOMPLETE" }, { status: 400 });
  }
  if (dropoff) await releaseOwnUnpaidHolds(dropoff.slot_iso, d.customer_email ?? "");
  if (dropoff && !(await isSlotBookable(dropoff.slot_iso))) {
    return Response.json({ error: "That drop-off time was just taken or is no longer available. Please pick another time.", code: "DROPOFF_SLOT_TAKEN" }, { status: 409 });
  }
  const payCash = dropoff?.payment === "cash";

  // Slab removal goes ahead only for cards with their own signed authorization
  // naming the card; any other slab selection is dropped, with its fee.
  const slabSigned = d.cards.map((c, i) => (c.needs_slab_crack ? slabSignatureFor(d, i) : null));
  const slabCrackCount = slabSigned.filter(Boolean).length;
  const droppedSlabs = d.cards.filter((c, i) => c.needs_slab_crack && !slabSigned[i]).map((c) => c.card_name.trim());

  // PSA Prep is US and Puerto Rico only (Puerto Rico is a US state code here).
  const country = (d.country ?? "US").toUpperCase();
  if (country !== "US") {
    return Response.json({
      error: "PSA Prep takes US and Puerto Rico addresses only.",
      code: "PREP_US_ONLY",
    }, { status: 400 });
  }

  // Server-side address validation: the prepaid label ships from it, and the
  // cards come back to it either way.
  if (!d.street1?.trim() || !d.city?.trim() || !d.zip?.trim()) {
    return Response.json({
      error: d.shipping_method === "buy_label"
        ? "Full address is required to generate a prepaid label."
        : "Full address is required so we can ship your cards back.",
    }, { status: 400 });
  }
  if (!d.state?.trim()) {
    return Response.json({ error: "State is required for US addresses." }, { status: 400 });
  }
  if (!US_STATES.some((s) => s.value === d.state!.trim().toUpperCase())) {
    return Response.json({ error: "Choose your state." }, { status: 400 });
  }

  const admin = createAdminClient();
  const prices = await getPrepPrices(admin);
  let terms: TermsVersionRow;
  try {
    terms = await ensureTermsVersion(admin);
  } catch (err) {
    console.error("Terms version unavailable:", err);
    return Response.json({ error: "We couldn't load the Terms of Service. Please try again in a moment.", code: "TERMS_UNAVAILABLE" }, { status: 500 });
  }

  if (!prices.isOpen) {
    return Response.json({ error: "Prep is currently paused. Please check back soon." }, { status: 400 });
  }

  // Calculate pricing using server-authoritative DB prices
  const cardPrices = d.cards.map((c) => cardPrepCents(c.declared_value_cents, prices.standardPriceCents));
  const prepSubtotal = cardPrices.reduce((sum, price) => sum + price, 0);
  const preGradeSubtotal = d.add_pre_grade ? d.cards.length * prices.preGradePriceCents : 0;
  const slabCrackSubtotal = slabCrackCount * prices.slabCrackPriceCents;
  const serviceSubtotal = prepSubtotal + preGradeSubtotal + slabCrackSubtotal;

  // Creator or coupon code: discount looked up server-side, off the service
  // subtotal (prep, Pre-Grade Assessment and slab removal), as on thecarddoc1.com
  let validatedAffiliateCode: string | null = null;
  let codePercent = 0;
  if (d.affiliate_code?.trim()) {
    const affiliate = await findCode(d.affiliate_code);
    if (!affiliate) return Response.json({ error: "That creator or coupon code isn't valid." }, { status: 400 });
    validatedAffiliateCode = affiliate.code;
    codePercent = affiliate.discount_percent;
  }
  const codeDiscountCents = codePercent > 0 ? Math.round(serviceSubtotal * codePercent / 100) : 0;

  // Bulk pricing (10+ cards 10% off, 20+ 15% off; lib/bulk-pricing.ts): off
  // the per-card prep fee of every card, including cards $1,500 and over (2% of
  // value), never the add-ons (Pre-Grade Assessment, slab removal), shipping or
  // insurance. Discounts don't combine: as at the restoration checkout, the
  // bulk discount applies only when it is bigger than the code's. A valid code
  // stays on the order either way (the creator is credited, as at restoration).
  const bulkPercent = bulkDiscountPercent(d.cards.length);
  const bulkCents = bulkDiscountCentsOf(prepSubtotal, bulkPercent);
  const bulkWon = bulkCents > codeDiscountCents;
  const discountCents = bulkWon ? bulkCents : codeDiscountCents;
  const discountPercent = discountCents > 0 ? (bulkWon ? bulkPercent : codePercent) : 0;
  const discountLabel = bulkWon ? null : validatedAffiliateCode;
  // NJ sales tax, on what is charged for the services after the discount (as
  // at the restoration checkout)
  const taxCents = Math.round((serviceSubtotal - discountCents) * NJ_TAX_RATE);

  // Shipping is priced from the Shippo rate quoted for this address (never the
  // browser's price). The prepaid label's rate (to us) is paid twice, to us and
  // back; sending the cards in your own way still pays for the trip back, once,
  // at the rate quoted from us to you. Every card here is PSA prep, one tier
  // bag (R), so one package back (lib/return-shipping.ts): restoration cards
  // can't be on a prep checkout, nor added to a prep order.
  // Picked up in Ridgewood (lib/pickup.ts): no trip back is charged and no
  // return label is ever bought. Sent our own way (self-ship or drop-off),
  // there is no rate to look up; with a prepaid label its rate is the trip to us, once.
  const pickup = d.return_method === "pickup";
  const rate = pickup && d.shipping_method !== "buy_label"
    ? { amountCents: 0, carrier: PICKUP_RATE.carrier, serviceLevel: PICKUP_RATE.service_level }
    : d.shipping_rate_object_id
    ? await shippingRate(d.shipping_rate_object_id, d.zip ?? "", d.shipping_method === "buy_label" ? "in" : "back", country)
    : null;
  if (!rate) {
    return Response.json(
      { error: "Your shipping quote expired. Check shipping rates again and choose an option.", code: "RATE_EXPIRED" },
      { status: 400 }
    );
  }
  const shippingAmountCents = rate.amountCents * (d.shipping_method === "buy_label" ? (pickup ? 1 : 2) : (pickup ? 0 : 1));
  // Only a prepaid label is bought after payment (by the webhook)
  const shippingRateObjectId: string | null = d.shipping_method === "buy_label" ? (d.shipping_rate_object_id ?? null) : null;

  const hasInsurance = d.insurance_election === "purchased" && (d.insurance_amount_cents ?? 0) > 0;
  const insuranceCents = hasInsurance ? estimateInsuranceCents(d.insurance_amount_cents ?? 0) : 0;

  const totalCents = serviceSubtotal - discountCents + taxCents + shippingAmountCents + insuranceCents;

  const shipFromAddress = (d.street1 && d.city) ? {
    name: d.customer_name,
    street1: d.street1,
    street2: d.street2 ?? null,
    city: d.city,
    state: d.state ?? null,
    zip: d.zip,
    country,
  } : {};

  // Create draft order in DB
  const { data: order, error: orderErr } = await admin.from("orders").insert({
    customer_name: d.customer_name,
    customer_email: d.customer_email,
    customer_phone: d.customer_phone,
    // Order updates by Instagram DM (supabase/migrations/20261218_instagram_updates.sql)
    ...(normalizeInstagramHandle(d.customer_instagram) ? { instagram_handle: normalizeInstagramHandle(d.customer_instagram) } : {}),
    ship_from_address: shipFromAddress,
    ship_to_address: {
      name: process.env.BUSINESS_SHIPPING_NAME ?? "TCD",
      street1: process.env.BUSINESS_SHIPPING_STREET1 ?? "",
      city: process.env.BUSINESS_SHIPPING_CITY ?? "",
      state: process.env.BUSINESS_SHIPPING_STATE ?? "",
      zip: process.env.BUSINESS_SHIPPING_ZIP ?? "",
      country: "US",
    },
    // A drop-off appointment is stored as 'dropoff_appt' (cards not here yet);
    // 'dropoff' already means cards in hand (admin and card-show orders)
    inbound_method: d.shipping_method === "dropoff" ? "dropoff_appt" : d.shipping_method,
    restoration_tier: "prep",
    subtotal_cents: serviceSubtotal,
    shipping_cents: shippingAmountCents,
    // The service paid for: the prepaid label's, or the trip back for self-ship
    ...(d.shipping_method === "buy_label"
      ? { inbound_carrier: rate.carrier, inbound_service_level: rate.serviceLevel }
      : pickup
      ? {}
      : { return_carrier: rate.carrier, return_service_level: rate.serviceLevel }),
    // Picked up in Ridgewood (supabase/migrations/20261213_pickup_return.sql): never a return label
    ...(pickup ? { return_method: PICKUP_RETURN_METHOD } : {}),
    total_cents: totalCents,
    customer_notes: [d.customer_notes, d.social_handle ? `Social: @${d.social_handle}` : ""].filter(Boolean).join("\n\n") || null,
    status: payCash ? "awaiting_cards" : "awaiting_payment",
    payment_status: "pending",
    slab_crack_count: slabCrackCount,
    terms_version_id: terms.id,
    insurance_election: d.insurance_election,
    // Read by the admin breakdown and the reports, as on restoration orders
    ...(discountCents > 0 ? { discount_cents: discountCents, discount_percent: discountPercent } : {}),
    // Credits the creator (lib/creator-portal.ts and the admin Affiliates page count it)
    ...(validatedAffiliateCode ? { affiliate_code: validatedAffiliateCode } : {}),
  }).select("id, order_number").single();

  if (orderErr || !order) {
    console.error("Failed to create prep order:", orderErr);
    return Response.json({ error: "Failed to create order. Please try again." }, { status: 500 });
  }

  // Insert cards (the order's items), each with what it cost: its prep price
  // and its share of the discount and of the tax on the rest, for per-card refunds
  // A code's discount also covers the add-ons; the cards carry only the prep
  // fee's share of it (as on thecarddoc1.com). Bulk is only on the prep fee.
  const cardDiscountCents = bulkWon ? discountCents : (codePercent > 0 ? Math.round(prepSubtotal * codePercent / 100) : 0);
  const amounts = itemAmounts(cardPrices, cardDiscountCents, undefined, NJ_TAX_RATE);
  const cardIds = d.cards.map(() => randomUUID());
  const { error: cardsErr } = await admin.from("cards").insert(
    d.cards.map((c, i) => ({
      id: cardIds[i],
      order_id: order.id,
      card_name: c.card_name.trim(),
      card_set: c.card_set ?? null,
      card_year: c.card_year ?? null,
      card_number: c.card_number ?? null,
      variation: c.variation ?? null,
      grading_company: c.grading_company ?? null,
      grade: c.grade ?? null,
      cert_number: c.cert_number ?? null,
      known_defects: c.known_defects ?? null,
      estimated_value_cents: c.declared_value_cents,
      photo_urls: c.photo_urls ?? [],
      service_ids: [],
      tier: "prep",
      slab_removal_selected: !!slabSigned[i],
      pregrade_selected: d.add_pre_grade,
      status: "active",
      ...amounts[i],
    }))
  );

  // Exactly what the customer is authorizing, recorded with the master signature
  const authorized: AuthorizedOrder = {
    order_number: order.order_number,
    cards: d.cards.map((c, i) => ({
      ...cardDetails(c, c.declared_value_cents),
      services: [
        { name: "Grading prep", cents: cardPrices[i] },
        ...(d.add_pre_grade ? [{ name: "Pre-Grade Assessment", cents: prices.preGradePriceCents }] : []),
        ...(slabSigned[i] ? [{ name: "Slab removal (signed authorization)", cents: prices.slabCrackPriceCents }] : []),
      ],
    })),
    order_lines: [
      ...(discountCents > 0 ? [{ name: discountLabel ? `Discount (${discountLabel})` : "Discount", cents: -discountCents }] : []),
      ...(pickup
        ? [
            d.shipping_method === "buy_label"
              ? { name: `Prepaid shipping label, to us, ${rate.carrier} ${rate.serviceLevel}`, cents: shippingAmountCents }
              : dropoff
              ? { name: `Getting the cards to us: drop-off requested in Ridgewood, NJ, ${formatSlot(dropoff.slot_iso)} (New York time), paid ${payCash ? "in cash at drop-off, before work starts" : "online now"}` }
              : { name: "Shipping to us: you send the cards yourself" },
            { name: PICKUP_RETURN_LINE, cents: 0 },
          ]
        : d.shipping_method === "buy_label"
        ? [{ name: "Prepaid shipping label, to us and back", cents: shippingAmountCents }]
        : [
            dropoff
              ? { name: `Getting the cards to us: drop-off requested in Ridgewood, NJ, ${formatSlot(dropoff.slot_iso)} (New York time), paid ${payCash ? "in cash at drop-off, before work starts" : "online now"}` }
              : { name: "Shipping to us: you send the cards yourself" },
            { name: `Return shipping to you, ${rate.carrier} ${rate.serviceLevel}`, cents: shippingAmountCents },
          ]),
      hasInsurance
        ? { name: `Shipping insurance, coverage ${usd(d.insurance_amount_cents ?? 0)}`, cents: insuranceCents }
        : { name: "Shipping insurance: declined" },
      { name: "Sales tax", cents: taxCents },
    ],
    total_cents: totalCents,
    choices: signingChoices(d),
  };

  // The signatures and consents must be on file before payment
  const ctx = await signingContext(request, d.customer_email);
  const signatureInputs: SignatureInput[] = [
    masterSignatureInput(order.id, terms, d.terms!.signer_name, authorized),
    ...d.cards.flatMap((c, i) => {
      const sig = slabSigned[i];
      return sig ? [slabSignatureInput(order.id, terms, cardIds[i], { ...c, declared_value_cents: c.declared_value_cents }, sig.signer_name)] : [];
    }),
  ];
  const signed = cardsErr ? { error: cardsErr.message } : await recordSignatures(admin, signatureInputs, ctx);
  const consentError = "error" in signed ? null : await recordConsents(admin, checkoutConsents(order.id, d), ctx);
  if ("error" in signed || consentError) {
    console.error("Prep checkout records failed:", "error" in signed ? signed.error : consentError);
    await admin.from("orders").update({ status: "cancelled", internal_notes: "Checkout stopped: the signed records could not be saved." }).eq("id", order.id);
    return Response.json({ error: "We couldn't save your signed order. Please try again." }, { status: 500 });
  }
  await admin.from("order_events").insert({
    created_by: "customer",
    order_id: order.id,
    event_type: "terms_signed",
    description: [
      `Terms of Service v${terms.version} signed by ${d.terms!.signer_name.trim()}`,
      slabCrackCount ? `Slab Removal Authorization × ${slabCrackCount}` : "",
      droppedSlabs.length ? `slab removal dropped (not authorized): ${droppedSlabs.join(", ")}` : "",
      `shipping insurance ${d.insurance_election}`,
    ].filter(Boolean).join("; "),
    is_customer_visible: false,
  });

  // Insert pre-grade service row if selected
  if (d.add_pre_grade && d.cards.length > 0) {
    await admin.from("order_services").insert({
      order_id: order.id,
      service_id: "pre_grade_assessment",
      service_name: "Pre-Grade Assessment",
      price_cents: prices.preGradePriceCents,
      quantity: d.cards.length,
    });
  }

  // Order update texts are automatic for a phone we can text (the notice under
  // the Phone field; lib/sms-checkout.ts). Drop-off messages follow the same gate.
  const smsConsent = orderSmsConsent({
    phone: d.customer_phone,
    email: d.customer_email,
    orderId: order.id,
    source: "prep_checkout",
  });

  // Drop off: the appointment request is made with the order (status
  // 'requested'), so the slot is held; the database allows one active request
  // per slot, so a race lands here as slot_taken.
  let dropoffId: string | null = null;
  if (dropoff) {
    const orderCards = d.cards.map((c) => ({
      name: c.card_name.trim(),
      set: c.card_set ?? null,
      year: c.card_year ?? null,
      value_cents: c.declared_value_cents,
      notes: null,
    }));
    const booked = await createDropoffRequest({
      orderId: order.id,
      kind: "prep",
      slotIso: dropoff.slot_iso,
      payment: dropoff.payment,
      customerName: d.customer_name.trim(),
      customerEmail: d.customer_email.trim(),
      customerPhone: d.customer_phone.trim() || null,
      smsConsent: smsConsent !== null,
      // The cash form's cards; online requests (or an empty form) list the order's cards
      cards: (payCash && dropoff.cards.length > 0 ? dropoff.cards : orderCards).map((c) => ({
        name: c.name, set: c.set ?? undefined, year: c.year ?? undefined, value_cents: c.value_cents ?? undefined, notes: c.notes ?? undefined,
      })),
      customerNote: d.customer_notes?.trim() || null,
    });
    if (!booked.ok) {
      // Signed records are permanent, so the order is cancelled, not deleted
      await admin.from("orders").update({ status: "cancelled", internal_notes: `Checkout stopped: drop-off request not saved (${booked.reason}).` }).eq("id", order.id);
      return booked.reason === "slot_taken"
        ? Response.json({ error: "That drop-off time was just taken. Please pick another time.", code: "DROPOFF_SLOT_TAKEN" }, { status: 409 })
        : Response.json({ error: "That drop-off time isn't available. Please pick another time.", code: "DROPOFF_INVALID_SLOT" }, { status: 400 });
    }
    dropoffId = booked.id;
  }

  // Frees a held drop-off slot when the order can't go ahead
  async function releaseDropoff() {
    if (!dropoffId) return;
    const { error } = await admin.from("dropoff_appointments").update({ status: "cancelled" }).eq("id", dropoffId).eq("status", "requested");
    if (error) console.error("Failed to release drop-off slot:", error);
  }

  // Tells the customer the request is in (no address until it's approved);
  // never fails the order
  async function notifyDropoffRequested() {
    if (!dropoffId) return;
    try {
      const { data: appt } = await admin.from("dropoff_appointments").select("*").eq("id", dropoffId).maybeSingle();
      if (appt) await sendDropoffRequestReceived(appt);
    } catch (err) {
      console.error("Drop-off request email failed:", err);
    }
  }

  // Cash at drop-off: no Stripe. The order stays unpaid (payment_status
  // 'pending') and goes on the admin's To Be Paid list, marked paid there when
  // the cash is handed over, before any work starts.
  if (dropoff && payCash) {
    const slotDay = new Date(dropoff.slot_iso).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const { error: unpaidErr } = await admin.from("unpaid_orders").insert({
      order_id: order.id,
      customer_name: d.customer_name.trim().slice(0, 200),
      customer_email: d.customer_email.trim().toLowerCase().slice(0, 320),
      customer_phone: d.customer_phone.trim().slice(0, 40),
      description: `Cash at drop-off: PSA prep order ${order.order_number}, ${d.cards.length} card${d.cards.length === 1 ? "" : "s"}`.slice(0, 500),
      amount_cents: totalCents,
      due_date: /^\d{4}-\d{2}-\d{2}$/.test(slotDay) ? slotDay : null,
      notes: "Cash at drop-off",
      created_by: "customer",
    });
    if (unpaidErr) {
      console.error("Failed to add cash drop-off order to To Be Paid:", unpaidErr);
      await releaseDropoff();
      await admin.from("orders").update({ status: "cancelled", internal_notes: "Checkout stopped: the cash order could not be added to To Be Paid." }).eq("id", order.id);
      return Response.json({ error: "We couldn't save your order. Please try again." }, { status: 500 });
    }
    await admin.from("order_events").insert({
      created_by: "customer",
      order_id: order.id,
      event_type: "dropoff_requested",
      description: `Drop-off requested for ${formatSlot(dropoff.slot_iso)}; paying cash at drop-off`,
      is_customer_visible: false,
    });
    recordOrderSmsConsentLater(smsConsent);
    await notifyDropoffRequested();
    return Response.json({ url: `${siteUrl()}/checkout/dropoff-requested?token=${dropoffId}` });
  }

  const appUrl = siteUrl();

  // Build Stripe line items
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lineItems: any[] = [
    {
      price_data: {
        currency: "usd",
        product_data: {
          name: `Prep × ${d.cards.length} card${d.cards.length !== 1 ? "s" : ""}`,
          description: `$${(prices.standardPriceCents / 100).toFixed(2)}/card under $1,500 · 2% for cards $1,500+`,
        },
        unit_amount: prepSubtotal,
      },
      quantity: 1,
    },
  ];

  if (preGradeSubtotal > 0) {
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: {
          name: `Pre-Grade Assessment × ${d.cards.length} card${d.cards.length !== 1 ? "s" : ""}`,
          description: `$${(prices.preGradePriceCents / 100).toFixed(2)} per card`,
        },
        unit_amount: preGradeSubtotal,
      },
      quantity: 1,
    });
  }

  if (slabCrackSubtotal > 0) {
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: { name: `Slab Crack Service × ${slabCrackCount}` },
        unit_amount: slabCrackSubtotal,
      },
      quantity: 1,
    });
  }

  if (taxCents > 0) {
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: { name: "NJ Sales Tax (6.625%)" },
        unit_amount: taxCents,
      },
      quantity: 1,
    });
  }

  if (shippingAmountCents > 0) {
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: {
          name: d.shipping_method === "buy_label"
            ? (pickup ? "Prepaid Shipping Label (inbound)" : "Prepaid Shipping Label (inbound + return)")
            : `Return Shipping — ${rate.carrier} ${rate.serviceLevel}`,
        },
        unit_amount: shippingAmountCents,
      },
      quantity: 1,
    });
  }

  if (insuranceCents > 0) {
    lineItems.push({
      price_data: {
        currency: "usd",
        product_data: {
          name: "Shipment Insurance",
          description: `Covers loss/damage in transit on declared value of $${((d.insurance_amount_cents ?? 0) / 100).toFixed(2)}`,
        },
        unit_amount: insuranceCents,
      },
      quantity: 1,
    });
  }

  // The discount goes to Stripe as a fixed-amount coupon, as at the
  // restoration checkout: Stripe refuses negative line items, and a percent
  // coupon would also come off tax and shipping (and, for bulk, the add-ons),
  // so the charge would not match totalCents.
  let stripeDiscounts: Stripe.Checkout.SessionCreateParams["discounts"] = undefined;
  if (discountCents > 0) {
    try {
      const coupon = await stripe.coupons.create({
        amount_off: discountCents,
        currency: "usd",
        duration: "once",
        name: (discountLabel
          ? `${discountPercent}% Off — ${discountLabel}`
          : `Bulk discount (${discountPercent}% off, ${d.cards.length} cards)`).slice(0, 40),
      });
      stripeDiscounts = [{ coupon: coupon.id }];
    } catch (err) {
      console.error("Failed to create Stripe coupon:", err);
      await releaseDropoff();
      // Signed records are permanent, so the unpaid order is cancelled, not deleted
      await admin.from("orders").update({ status: "cancelled", internal_notes: "Payment session could not be created." }).eq("id", order.id);
      return Response.json({ error: "Payment session could not be created. Please try again." }, { status: 500 });
    }
  }

  let session: Awaited<ReturnType<typeof stripe.checkout.sessions.create>>;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: d.customer_email,
      line_items: lineItems,
      discounts: stripeDiscounts,
      // Closes after an hour like restoration's (lib/tier-slots.ts), so the
      // shipping rate and the unpaid-order reminder link stay current
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_MINUTES * 60,
      // The confirmation page (order number, prepaid label) that also reports
      // the purchase to Meta, as restoration checkouts do
      success_url: `${appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/prep/order`,
      // Picked up in Ridgewood: said on the payment page (no $0 line item)
      ...(pickup ? { custom_text: { submit: { message: PICKUP_STRIPE_NOTE } } } : {}),
      metadata: {
        service_type: "prep",
        order_id: order.id,
        slab_crack_count: String(slabCrackCount),
        add_pre_grade: d.add_pre_grade ? "true" : "false",
        is_international: "false",
        affiliate_code: validatedAffiliateCode ?? "",
        // For the record in Stripe; neither site's webhook changes a prep order's totals
        ...(bulkWon ? { bulk_discount_percent: String(bulkPercent), bulk_discount_cents: String(discountCents) } : {}),
        ...(shippingRateObjectId ? { shipping_rate_object_id: shippingRateObjectId } : {}),
        ...(dropoffId ? { dropoff_appointment_id: dropoffId } : {}),
        ...(pickup ? { return_method: PICKUP_RETURN_METHOD } : {}),
        ...(hasInsurance ? {
          insurance_declared_value_cents: String(d.insurance_amount_cents),
          insurance_type: "SHIPPO",
        } : {}),
      },
    });
  } catch (err) {
    console.error("Stripe session creation failed:", err);
    await releaseDropoff();
    // Signed records are permanent, so the unpaid order is cancelled, not deleted
    await admin.from("orders").update({ status: "cancelled", internal_notes: "Payment session could not be created." }).eq("id", order.id);
    return Response.json({ error: "Payment session could not be created. Please try again." }, { status: 500 });
  }

  await admin.from("orders").update({ stripe_session_id: session.id }).eq("id", order.id);

  // Order update texts are automatic for a phone we can text (the notice under
  // the Phone field): the record is saved after this answer goes out, never
  // holding up or failing checkout (lib/sms-checkout.ts)
  recordOrderSmsConsentLater(smsConsent);

  if (dropoff) {
    await admin.from("order_events").insert({
      created_by: "customer",
      order_id: order.id,
      event_type: "dropoff_requested",
      description: `Drop-off requested for ${formatSlot(dropoff.slot_iso)}; paying online (awaiting payment)`,
      is_customer_visible: false,
    });
    // The "request received" email goes once the order is paid (online) or
    // at once for cash; an online request is "Awaiting payment" until then
  }

  return Response.json({ url: session.url });
}
