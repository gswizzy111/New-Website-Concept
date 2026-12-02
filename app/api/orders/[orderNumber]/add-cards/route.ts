import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CardFieldsSchema, SigningSchema, cardDetails, checkoutConsents, signingChoices, masterSignatureInput, signingError, type AuthorizedOrder } from "@/lib/checkout-signing";
import { recordConsents, recordSignatures, signingContext } from "@/lib/signatures";
import { ensureTermsVersion } from "@/lib/terms-versions";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe } from "@/lib/stripe";
import { RESTORATION_TIERS, applyDbOverride, getCardPriceCents, diamondMinCents } from "@/lib/restoration-tiers";
import type { RestorationTierId } from "@/lib/restoration-tiers";
import { addedCardsBulkPercent } from "@/lib/bulk-pricing";
import { MAX_CARD_PHOTOS } from "@/lib/site-config";
import { siteUrl } from "@/lib/site-url";
import { getSlotsOpenedAt } from "@/lib/store-config";
import { tierMaxSlots, tierSlotUsage } from "@/lib/tier-slots";
import { hasUnappliedUpgrade } from "@/lib/pending-upgrade";
import { addCardsReturnShipping } from "@/lib/add-cards-shipping";
import { returnShippingName } from "@/lib/return-shipping";

const TAX_RATE = 0.06625;

/** Stripe's metadata limits: 50 keys, 500 characters a value. */
const METADATA_MAX_KEYS = 50;
const METADATA_MAX_CHARS = 500;

type AddedCardInput = { name: string; card_set?: string; card_year?: string; declaredValueCents: number; photoUrls: string[] };

/**
 * One card's short details for the checkout, kept within Stripe's limits.
 * Both sites' webhooks add the cards from the add_cards_pending event; these
 * are the fallback if it is missing. card_<i> keeps the shape both read:
 * {n: name, s: set, y: year, v: declared value, p: photo URLs}. When the
 * photos don't fit in it, they move to card_<i>_p (only this site's webhook
 * reads that key; the old site's adds the card without photos). A name or set
 * too long even without photos is cut short.
 */
function cardMetadata(c: AddedCardInput, i: number): Record<string, string> {
  const details = { n: c.name, s: c.card_set || undefined, y: c.card_year || undefined, v: c.declaredValueCents || undefined };
  const photos = c.photoUrls.length ? c.photoUrls : undefined;
  const whole = JSON.stringify({ ...details, p: photos });
  if (whole.length <= METADATA_MAX_CHARS) return { [`card_${i}`]: whole };

  // Without the photos; then, if still too long, a character at a time off the longer of name and set
  const name = Array.from(details.n);
  const set = Array.from(details.s ?? "");
  let entry = "";
  for (;;) {
    entry = JSON.stringify({ ...details, n: name.join(""), s: set.length ? set.join("") : undefined });
    if (entry.length <= METADATA_MAX_CHARS || (!name.length && !set.length)) break;
    if (set.length > name.length) set.pop();
    else name.pop();
  }
  if (entry.length > METADATA_MAX_CHARS) entry = JSON.stringify({ n: "", v: details.v });
  const out: Record<string, string> = { [`card_${i}`]: entry };

  // The photos in their own key, as many as fit
  const kept: string[] = [];
  for (const url of photos ?? []) {
    if (JSON.stringify([...kept, url]).length <= METADATA_MAX_CHARS) kept.push(url);
  }
  if (kept.length) out[`card_${i}_p`] = JSON.stringify(kept);
  return out;
}

/** What Stripe would refuse in this metadata, or null. */
function metadataProblem(metadata: Record<string, string>): string | null {
  const keys = Object.keys(metadata);
  if (keys.length > METADATA_MAX_KEYS) return `${keys.length} metadata keys (Stripe allows ${METADATA_MAX_KEYS})`;
  const long = keys.find((k) => k.length > 40 || metadata[k].length > METADATA_MAX_CHARS);
  return long ? `metadata ${long} is too long` : null;
}

const CardSchema = z.object({
  name: z.string().trim().min(1).max(200),
  // Required: every card needs its own declared value (Terms Section 4)
  declaredValueCents: z.number().int().positive(),
  photoUrls: z.array(z.string()).max(MAX_CARD_PHOTOS).optional().default([]),
}).extend(CardFieldsSchema.shape);

const Body = z.object({
  email: z.string().email(),
  cards: z.array(CardSchema).min(1).max(20),
}).extend(SigningSchema.shape);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ orderNumber: string }> }
) {
  const { orderNumber } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = Body.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });

  const { email, cards } = parsed.data;

  // The added cards are signed for like a new order: the Terms of Service v1.0
  // and e-sign consent.
  const signingProblem = signingError(parsed.data);
  if (signingProblem) return Response.json(signingProblem, { status: 400 });
  const admin = createAdminClient();

  const { data: order } = await admin
    .from("orders")
    .select("id, order_number, customer_email, status, restoration_tier, subtotal_cents, total_cents, shipping_cents, inbound_method, inbound_carrier, inbound_service_level, return_carrier, return_service_level")
    .eq("order_number", orderNumber)
    .single();

  if (!order) return Response.json({ error: "Order not found" }, { status: 404 });
  if ((order.customer_email ?? "").toLowerCase() !== email.toLowerCase())
    return Response.json({ error: "Email does not match this order" }, { status: 403 });
  if (order.status !== "awaiting_cards")
    return Response.json({ error: "Cards can only be added before they are received" }, { status: 409 });
  // A paid upgrade not on the order yet: the cards would be priced at the old tier
  if ((await hasUnappliedUpgrade(order)) === true)
    return Response.json({ error: "Your last upgrade payment is still being processed. Please try again in a few minutes." }, { status: 409 });

  // Added cards take the order's tier (an order with cards on several tiers:
  // Bronze). Orders that aren't restorations (prep) can't add cards here.
  const tierId = (order.restoration_tier ?? "regular") as RestorationTierId;
  if (!RESTORATION_TIERS[tierId]) {
    return Response.json({ error: "Cards can't be added to this order online." }, { status: 409 });
  }

  // Priced as the admin set the tier (restoration_settings), like checkout
  const { data: tierSetting, error: tierSettingError } = await admin
    .from("restoration_settings")
    .select("tier, is_open, max_slots, display_name, price_cents, pricing_rate, min_card_value_cents")
    .eq("tier", tierId)
    .maybeSingle();
  if (tierSettingError) {
    console.error("Tier settings unavailable:", tierSettingError.message);
    return Response.json({ error: "We couldn't load our prices. Please try again in a moment." }, { status: 503 });
  }
  const tier = applyDbOverride(RESTORATION_TIERS[tierId], tierSetting);

  // A tier's card-value cap is an eligibility condition (Terms 9.2)
  const overCap = tier.max_card_value_cents === null ? undefined : cards.find((c) => c.declaredValueCents > tier.max_card_value_cents!);
  if (overCap) {
    return Response.json({
      error: `${overCap.name} is declared above the ${tier.name} tier's $${(tier.max_card_value_cents! / 100).toLocaleString()} cap, so it can't be added to this order. Please place a new order for it with a higher tier.`,
      code: "TIER_CAP",
    }, { status: 400 });
  }
  // Each Diamond card must itself meet the Diamond minimum (lib/restoration-tiers.ts)
  const minCents = diamondMinCents(tier.id, tier);
  const underMin = minCents === null ? undefined : cards.find((c) => c.declaredValueCents < minCents);
  if (underMin) {
    return Response.json({
      error: `${underMin.name} is declared below the ${tier.name} tier's $${(minCents! / 100).toLocaleString()} minimum per card, so it can't be added to this order. Please place a new order for it with a different tier.`,
      code: "TIER_MIN",
    }, { status: 400 });
  }

  // One slot is one order: cards added on a tier the order already counts in
  // take no new slot. An order with cards on several tiers counts once in each
  // of its cards' tiers, so its first Bronze card takes a Bronze slot, checked
  // like an upgrade (paid orders since the slots opened; lib/tier-slots.ts).
  if (!order.restoration_tier) {
    const { count: cardsOnTier, error: cardsOnTierError } = await admin
      .from("cards")
      .select("id", { count: "exact", head: true })
      .eq("order_id", order.id)
      .eq("tier", tierId);
    if (cardsOnTierError) {
      console.error("Order cards unavailable:", cardsOnTierError.message);
      return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
    }
    if (!cardsOnTier) {
      if (tierSetting?.is_open === false)
        return Response.json({ error: `The ${tier.name} tier is currently closed, so cards can't be added to this order right now.`, code: "TIER_CLOSED" }, { status: 409 });
      const maxSlots = tierMaxSlots(tierId, tierSetting?.max_slots);
      if (maxSlots !== null) {
        let usage: Record<string, number>;
        try {
          usage = await tierSlotUsage(admin, await getSlotsOpenedAt(), { paidOnly: true });
        } catch (err) {
          console.error("Tier slot count failed:", err);
          return Response.json({ error: "We couldn't check how many spots are left. Please try again in a moment." }, { status: 503 });
        }
        if ((usage[tierId] ?? 0) + 1 > maxSlots)
          return Response.json({ error: `Sorry, the ${tier.name} tier is sold out, so cards can't be added to this order right now.`, code: "TIER_SOLD_OUT" }, { status: 409 });
      }
    }
  }

  const cardPrices = cards.map((c) => getCardPriceCents(tier, c.declaredValueCents));
  const listSubtotalCents = cardPrices.reduce((a, b) => a + b, 0);
  if (listSubtotalCents <= 0) return Response.json({ error: "Could not compute price" }, { status: 400 });

  // Bulk pricing: the order's new size (cards on it + these) sets the percent.
  // DO NOT WORK / DNG cards (staff only, $0) don't count (bulkCardCount, lib/bulk-pricing.ts)
  const { count: cardsOnOrder } = await admin
    .from("cards")
    .select("id", { count: "exact", head: true })
    .eq("order_id", order.id)
    .or("tier.is.null,tier.neq.dng");
  const bulkPercent = addedCardsBulkPercent(tier.id, cardsOnOrder ?? 0, cards.length);
  const bulkDiscountCents = Math.round(listSubtotalCents * bulkPercent / 100);
  const subtotalCents = listSubtotalCents - bulkDiscountCents;

  const taxCents = Math.round(subtotalCents * TAX_RATE);

  // Cards on a tier the order has no cards on yet come back in their own
  // package: one more trip back, at the price the order paid per trip
  // (lib/add-cards-shipping.ts). Never taxed, never bulk-discounted.
  const returnShipping = await addCardsReturnShipping(admin, order, tier.id);
  if ("error" in returnShipping) {
    console.error(`Add-cards return shipping for ${orderNumber} unavailable: ${returnShipping.error}`);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 503 });
  }
  const returnShippingCents = returnShipping.cents;
  const shippingService = [order.inbound_carrier ?? order.return_carrier, order.inbound_service_level ?? order.return_service_level].filter(Boolean).join(" ");
  const returnLineName = `${returnShippingName(1, `${tier.name} bag`)}${shippingService ? `, ${shippingService}` : ""}`;

  const totalCents = subtotalCents + taxCents + returnShippingCents;

  // The checkout's metadata, built and checked against Stripe's limits before
  // anything is signed, so a signature is never recorded for a checkout Stripe
  // would refuse. The pending event's id is chosen here and used when it is saved.
  const pendingEventId = randomUUID();
  const metadata: Record<string, string> = {
    type: "add_cards",
    order_id: order.id,
    order_number: String(orderNumber),
    tier: tier.id,
    card_count: String(cards.length),
    pending_event_id: pendingEventId,
    subtotal_cents: String(subtotalCents),
    ...(bulkPercent > 0 ? { bulk_discount_percent: String(bulkPercent), bulk_discount_cents: String(bulkDiscountCents) } : {}),
    // One more package back (a new tier bag): not in subtotal_cents, never taxed
    ...(returnShippingCents > 0 ? { return_shipping_cents: String(returnShippingCents), return_shipments: "1" } : {}),
    ...Object.fromEntries(cards.flatMap((c, i) => Object.entries(cardMetadata(c, i)))),
  };
  // Photo keys are only a fallback: dropped (last first) if there are too many keys
  for (const key of Object.keys(metadata).filter((k) => k.endsWith("_p")).reverse()) {
    if (Object.keys(metadata).length <= METADATA_MAX_KEYS) break;
    delete metadata[key];
  }
  const tooLarge = metadataProblem(metadata);
  if (tooLarge) {
    console.error(`Add-cards checkout for ${orderNumber} not started: ${tooLarge}`);
    return Response.json({ error: "Payment setup failed. Please try again." }, { status: 500 });
  }

  let terms;
  try {
    terms = await ensureTermsVersion(admin);
  } catch (err) {
    console.error("Terms version unavailable:", err);
    return Response.json({ error: "We couldn't load the Terms of Service. Please try again in a moment.", code: "TERMS_UNAVAILABLE" }, { status: 500 });
  }
  // Exactly what the customer is authorizing, recorded with the signature
  const authorized: AuthorizedOrder = {
    order_number: order.order_number,
    cards: cards.map((c, i) => ({
      ...cardDetails({ ...c, card_name: c.name }, c.declaredValueCents),
      services: [{ name: `${tier.name} - Full Restoration & PSA Prep (added card)`, cents: cardPrices[i] }],
    })),
    order_lines: [
      ...(bulkDiscountCents > 0 ? [{ name: `Bulk discount (${bulkPercent}%)`, cents: -bulkDiscountCents }] : []),
      ...(returnShippingCents > 0 ? [{ name: returnLineName, cents: returnShippingCents }] : []),
      { name: "Sales tax", cents: taxCents },
    ],
    total_cents: totalCents,
    choices: signingChoices(parsed.data),
  };
  const ctx = await signingContext(request, email);
  const signed = await recordSignatures(admin, [masterSignatureInput(order.id, terms, parsed.data.terms!.signer_name, authorized)], ctx);
  const consentError = "error" in signed ? null : await recordConsents(admin, checkoutConsents(order.id, parsed.data), ctx);
  if ("error" in signed || consentError) {
    return Response.json({ error: "We couldn't save your signature. Please try again." }, { status: 500 });
  }

  // The added cards' full details wait here until payment (Stripe metadata is too small for them)
  const { data: pending } = await admin.from("order_events").insert({
    created_by: "customer",
    id: pendingEventId,
    order_id: order.id,
    event_type: "add_cards_pending",
    description: `Terms of Service v${terms.version} signed by ${parsed.data.terms!.signer_name.trim()} to add ${cards.length} card${cards.length !== 1 ? "s" : ""} (awaiting payment)`,
    is_customer_visible: false,
    // prices: what each card is charged (the admin's tier price), for the webhook.
    // return_shipping_cents and total_cents: the package back this payment
    // includes, so the reports can keep it out of the taxed sales
    metadata: {
      cards, terms_version_id: terms.id, prices: cardPrices,
      ...(returnShippingCents > 0 ? { return_shipping_cents: returnShippingCents, total_cents: totalCents } : {}),
    },
  }).select("id").single();
  // pending_event_id stays even if the save looked like it failed (its reply
  // can be lost after it committed): a webhook that can't find the row falls
  // back to the short details in card_<i> anyway
  if (!pending) console.error(`add_cards_pending for ${order.order_number} may not have been saved`);

  const appUrl = siteUrl();

  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: order.customer_email,
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `Add ${cards.length} Card${cards.length !== 1 ? "s" : ""} — ${tier.name} Restoration${bulkPercent > 0 ? ` (${bulkPercent}% bulk discount)` : ""}`,
            },
            unit_amount: subtotalCents,
          },
          quantity: 1,
        },
        ...(taxCents > 0
          ? [
              {
                price_data: {
                  currency: "usd",
                  product_data: { name: "Sales Tax (6.625%)" },
                  unit_amount: taxCents,
                },
                quantity: 1,
              },
            ]
          : []),
        ...(returnShippingCents > 0
          ? [
              {
                price_data: {
                  currency: "usd",
                  product_data: { name: `Return Shipping (${tier.name} bag)${shippingService ? `, ${shippingService}` : ""}` },
                  unit_amount: returnShippingCents,
                },
                quantity: 1,
              },
            ]
          : []),
      ],
      // The payment itself names its order, so admin refunds can find it
      payment_intent_data: { metadata: { order_id: order.id, type: "add_cards" } },
      success_url: `${appUrl}/orders/${orderNumber}?email=${encodeURIComponent(email)}&added=1`,
      cancel_url: `${appUrl}/orders/${orderNumber}?email=${encodeURIComponent(email)}`,
      metadata,
    });
  } catch (err) {
    console.error("Add-cards session creation failed:", err);
    return Response.json({ error: "Payment setup failed. Please try again." }, { status: 500 });
  }

  return Response.json({ url: session.url });
}
