/**
 * DO NOT WORK / DNG (cards.tier 'dng'; owner, Nov 29 2026: "When I am picking
 * or switching tiers can we have one that says "DO NOT WORK/DNG" and costs
 * $0") where staff pick or switch a card's tier: it is in every staff tier
 * list, last; the tier routes accept it for a card (never as an order's tier);
 * it costs $0 on a manual / show drop-off order and is never in its service
 * line; it doesn't count for bulk pricing, upgrades or tier slots.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { DNG_TIER, DNG_TIER_NAME } from "@/lib/intake/codes";
import { DNG_BADGE_CLASSES, DNG_TIER_OPTION } from "@/lib/intake/no-work";
import { ORDER_TIER_CHANGE_TIERS, TIER_CHANGE_TIERS } from "@/lib/intake/retier";
import { DNG_CARD_CENTS, STAFF_CARD_TIERS, STAFF_TIER_OPTIONS, dngSelectClasses } from "@/lib/staff-tiers";
import {
  dollarsToCents, manualCardCents, manualFormCardCents, manualFormPriceCents, manualFormTotalCents, manualOrderTotalCents,
  manualServiceLines, manualServiceName, type ManualOrder, type ManualPrices,
} from "@/lib/manual-order-pricing";
import { RESTORATION_TIERS, type RestorationTier, type RestorationTierId } from "@/lib/restoration-tiers";
import { addedCardsBulkPercent, bulkCardCount, bulkDiscountPercent } from "@/lib/bulk-pricing";
import { upgradeFee } from "@/lib/upgrade-pricing";
import { slotTiersOfOrder, takesTierSlot } from "@/lib/tier-slots";
import { TIER_LABELS, tierLabel } from "@/lib/support-view";

// ── The lists ────────────────────────────────────────────────────────────────

test("every staff tier list has DO NOT WORK / DNG, last, named as staff see it", () => {
  assert.equal(STAFF_CARD_TIERS.at(-1), "dng");
  assert.deepEqual(STAFF_TIER_OPTIONS.at(-1), { value: "dng", label: "DO NOT WORK / DNG" });
  assert.deepEqual(STAFF_TIER_OPTIONS.map((o) => o.value), [...STAFF_CARD_TIERS]);
  // The receiving pages' restoration tiers, unchanged before it
  assert.deepEqual(STAFF_TIER_OPTIONS.slice(0, -1).map((o) => o.label), [
    "Prep", "Bronze restoration", "Silver restoration", "Gold restoration", "Platinum restoration", "Diamond restoration", "Fast Pass restoration",
  ]);
  // The order page's card switch adds the same option last (tier-switcher.tsx)
  assert.deepEqual(DNG_TIER_OPTION, { value: DNG_TIER, label: DNG_TIER_NAME });
  assert.equal(TIER_CHANGE_TIERS.at(-1), "dng");
  // Support / receiving labels
  assert.equal(TIER_LABELS.dng, "DO NOT WORK / DNG");
  assert.equal(tierLabel("dng"), "DO NOT WORK / DNG");
  assert.equal(tierLabel("premium"), "Gold");
});

test("a select showing DNG takes the badge's colours (white on red, black ring); other tiers keep their own", () => {
  assert.ok(dngSelectClasses("dng").includes(DNG_BADGE_CLASSES));
  assert.ok(dngSelectClasses(" DNG ").includes("bg-red-700"));
  assert.equal(dngSelectClasses("premium"), "");
  assert.equal(dngSelectClasses(null), "");
  assert.equal(dngSelectClasses(""), "");
});

// ── The routes' validation ──────────────────────────────────────────────────

test("the tier routes accept dng for a card, never as an order's tier", () => {
  // PATCH /api/admin/cards/[id]/tier checks TIER_CHANGE_TIERS
  assert.ok(TIER_CHANGE_TIERS.includes("dng"));
  for (const t of ["prep", "regular", "expedited", "premium", "ultra_premium", "elite", "fast_pass"]) assert.ok(TIER_CHANGE_TIERS.includes(t), t);
  // PATCH /api/admin/orders/[id]/tier checks ORDER_TIER_CHANGE_TIERS (DNG is set card by card)
  assert.ok(!ORDER_TIER_CHANGE_TIERS.includes("dng"));
  assert.deepEqual([...ORDER_TIER_CHANGE_TIERS, "dng"], [...TIER_CHANGE_TIERS]);
  // POST /api/admin/intake/orders/[orderId]/add-card: z.enum(STAFF_CARD_TIERS)
  const addCardTier = z.enum(STAFF_CARD_TIERS);
  assert.equal(addCardTier.safeParse("dng").success, true);
  assert.equal(addCardTier.safeParse("premium").success, true);
  assert.equal(addCardTier.safeParse("DO NOT WORK").success, false);
  assert.equal(addCardTier.safeParse("").success, false);
});

// ── $0 on a manual / show drop-off order ────────────────────────────────────

/** Bronze $75, Gold $119.99 (the defaults), Prep $25 */
const prices: ManualPrices = { tierCents: (id: RestorationTierId) => RESTORATION_TIERS[id].price_cents, prepCents: 2500 };

test("manual order route: a DNG card is $0 whatever the custom price, the other cards as before", () => {
  const order: ManualOrder = {
    restoration_tier: "premium",
    price_per_card_cents: 4000,
    cards: [{ tier: "premium" }, { tier: "dng" }, { tier: "dng", price_per_card_cents: 9900 }, {}, { tier: "prep" }, { tier: "regular" }],
  };
  // PSA Prep is Prep's price ($25), never the order's custom price
  assert.deepEqual(order.cards.map((c) => manualCardCents(c, order, prices)), [11999, 0, 0, 11999, 2500, 7500]);
  assert.equal(DNG_CARD_CENTS, 0);
  // The total is the other cards' only
  assert.equal(manualOrderTotalCents(order, prices), 11999 + 11999 + 2500 + 7500);
  const withoutDng = { ...order, cards: order.cards.filter((c) => c.tier !== "dng") };
  assert.equal(manualOrderTotalCents(order, prices), manualOrderTotalCents(withoutDng, prices));
});

test("manual order route: a typed price wins over the card's service, except on a DNG card", () => {
  const order: ManualOrder = {
    restoration_tier: "premium",
    price_per_card_cents: 4000,
    cards: [
      { tier: "prep", price_override_cents: 2000 },
      { tier: "prep", price_override_cents: 10000 },
      { tier: "premium", price_override_cents: 9000 },
      { price_override_cents: 0 },
      { tier: "dng", price_override_cents: 5000 },
      { tier: "prep" },
    ],
  };
  assert.deepEqual(order.cards.map((c) => manualCardCents(c, order, prices)), [2000, 10000, 9000, 0, 0, 2500]);
  assert.equal(manualOrderTotalCents(order, prices), 2000 + 10000 + 9000 + 2500);
});

test("manual order route: service lines add up to the total, one per service and price, never a DNG card", () => {
  const order: ManualOrder = { restoration_tier: "regular", cards: [{ tier: "dng" }, { tier: "regular" }, { tier: "dng" }, {}] };
  assert.deepEqual(manualServiceLines(order, prices), [{ service_name: "Bronze Restoration", price_cents: 7500, quantity: 2 }]);
  // Mixed services and typed prices: a line each, in card order
  const mixed: ManualOrder = {
    price_per_card_cents: 3000,
    cards: [{ tier: "premium" }, {}, { tier: "prep" }, { tier: "prep", price_override_cents: 2000 }, {}, { tier: "prep" }, { tier: "dng" }],
  };
  const lines = manualServiceLines(mixed, prices);
  assert.deepEqual(lines, [
    { service_name: "Gold Restoration", price_cents: 11999, quantity: 1 },
    { service_name: "Manual Restoration Order", price_cents: 3000, quantity: 2 },
    { service_name: "PSA Prep", price_cents: 2500, quantity: 2 },
    { service_name: "PSA Prep", price_cents: 2000, quantity: 1 },
  ]);
  assert.equal(lines.reduce((sum, l) => sum + l.price_cents * l.quantity, 0), manualOrderTotalCents(mixed, prices));
  // The reports read a line's name: Prep cards say PSA Prep, whatever the order's tier
  assert.equal(manualServiceName({ tier: "prep" }, { restoration_tier: "premium" }), "PSA Prep");
  assert.equal(manualServiceName({}, { restoration_tier: "premium" }), "Gold Restoration");
  assert.equal(manualServiceName({}, {}), "Manual Restoration Order");
  // Only DNG cards: $0, so no line (a $0 line would also turn a prep-only order into a restoration in the reports)
  const allDng: ManualOrder = { price_per_card_cents: 3000, cards: [{ tier: "dng" }, { tier: "dng" }] };
  assert.equal(manualOrderTotalCents(allDng, prices), 0);
  assert.deepEqual(manualServiceLines(allDng, prices), []);
  // $0 for other reasons (Diamond has no declared value on a manual order): still no line, as before
  const diamond: ManualOrder = { cards: [{ tier: "elite" }] };
  assert.deepEqual(manualServiceLines(diamond, { ...prices, tierCents: () => 0 }), []);
});

test("manual order form: PSA Prep at Prep's price, typed prices, and $0 for each DNG card", () => {
  const tiers: RestorationTier[] = Object.values(RESTORATION_TIERS);
  const custom = 4000;
  const prep = 2500;
  assert.equal(manualFormCardCents(tiers, "dng", custom, prep), 0);
  assert.equal(manualFormCardCents(tiers, "premium", custom, prep), 11999);
  assert.equal(manualFormCardCents(tiers, "custom", custom, prep), custom);
  assert.equal(manualFormCardCents(tiers, "prep", custom, prep), prep);
  assert.equal(manualFormCardCents(tiers, "", custom, prep), custom);
  // A typed price wins, except on a DNG card
  assert.equal(manualFormPriceCents(tiers, { tier: "prep", overrideCents: 2000 }, custom, prep), 2000);
  assert.equal(manualFormPriceCents(tiers, { tier: "premium", overrideCents: 10000 }, custom, prep), 10000);
  assert.equal(manualFormPriceCents(tiers, { tier: "dng", overrideCents: 10000 }, custom, prep), 0);
  assert.equal(manualFormPriceCents(tiers, { tier: "prep", overrideCents: null }, custom, prep), prep);
  const cards = [{ tier: "premium" }, { tier: "dng" }, { tier: "" }, { tier: "dng" }, { tier: "prep", overrideCents: 2000 }];
  assert.equal(manualFormTotalCents(tiers, cards, custom, prep), 11999 + custom + 2000);
  assert.equal(manualFormTotalCents(tiers, [{ tier: "dng" }, { tier: "dng" }], custom, prep), 0);
});

test("manual order form: a typed price in dollars", () => {
  assert.equal(dollarsToCents("20"), 2000);
  assert.equal(dollarsToCents("$1,250.5"), 125050);
  assert.equal(dollarsToCents("19.99"), 1999);
  assert.equal(dollarsToCents(".5"), 50);
  assert.equal(dollarsToCents("0"), 0);
  assert.equal(dollarsToCents(""), null);
  assert.equal(dollarsToCents("abc"), null);
  assert.equal(dollarsToCents("1.234"), null);
  assert.equal(dollarsToCents("1.2.3"), null);
});

// ── Bulk pricing, upgrades and tier slots ignore DNG cards ──────────────────

test("bulk pricing counts every card but DNG ones", () => {
  const ten = Array.from({ length: 10 }, () => ({ tier: "regular" as string | null }));
  assert.equal(bulkCardCount(ten), 10);
  assert.equal(bulkDiscountPercent(bulkCardCount(ten)), 10);
  // 9 priced cards and a DNG card: below 10, no bulk discount
  const nineAndDng = [...ten.slice(0, 9), { tier: "dng" }];
  assert.equal(bulkCardCount(nineAndDng), 9);
  assert.equal(bulkDiscountPercent(bulkCardCount(nineAndDng)), 0);
  assert.equal(addedCardsBulkPercent("regular", bulkCardCount(nineAndDng), 0), 0);
  // Cards without a tier of their own still count
  assert.equal(bulkCardCount([{ tier: null }, {}, { tier: "DNG" }]), 2);
  // 20 with 2 DNG: 18, the 10% step
  const twenty = [...Array.from({ length: 18 }, () => ({ tier: "premium" })), { tier: "dng" }, { tier: "dng" }];
  assert.equal(bulkDiscountPercent(bulkCardCount(twenty)), 10);
});

test("an upgrade never charges a DNG card, and DNG cards don't count for its bulk percent", () => {
  const bronze = { tier: "regular", status: "active", service_price_cents: 7500 };
  const dng = { tier: "dng", status: "active", service_price_cents: 7500 };
  // Bronze $75 -> Silver $99.99: $24.99 a card
  const one = upgradeFee([bronze, dng], "regular", 7500, 9999);
  assert.equal(one.cardCount, 1);
  assert.equal(one.chargeCents, 2499);
  // 10 Bronze cards would be 10% off; 9 and a DNG card aren't
  const nine = upgradeFee([...Array.from({ length: 9 }, () => bronze), dng], "regular", 7500, 9999);
  assert.equal(nine.cardCount, 9);
  assert.equal(nine.bulkPercent, 0);
  assert.equal(nine.chargeCents, 9 * 2499);
  // Only DNG cards: nothing to charge (the route answers 400)
  assert.equal(upgradeFee([dng], "regular", 7500, 9999).chargeCents, 0);
  // Refunded cards still pay nothing, as before
  assert.equal(upgradeFee([bronze, { ...bronze, status: "refunded" }], "regular", 7500, 9999).cardCount, 1);
});

test("DNG takes no tier slot", () => {
  assert.equal(takesTierSlot("dng"), false);
  assert.equal(takesTierSlot("regular"), true);
  assert.equal(takesTierSlot(null), false);
  // An order counts in its tier, whatever DNG cards it has
  assert.deepEqual(slotTiersOfOrder("premium", ["premium", "dng"]), ["premium"]);
  // Cards on several tiers (no order tier): once in each, never in "dng"
  assert.deepEqual(slotTiersOfOrder(null, ["regular", "dng", "regular", "prep", null]), ["regular", "prep"]);
  assert.deepEqual(slotTiersOfOrder(null, ["dng", "dng"]), []);
  assert.deepEqual(slotTiersOfOrder(null, []), []);
});
