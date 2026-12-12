/**
 * The order's per-card breakdown (lib/card-price-sheet.ts): each card's name,
 * picture, service level and price, the order's other charges, and a total
 * the rows always add up to.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CUSTOMER_DNG_SERVICE, buildCardSheet, cardDetail, sheetImage, sheetServiceLabel, type SheetCard } from "@/lib/card-price-sheet";
import { cardRefundAmounts, type CardRefundAmount, type OrderCharges } from "@/lib/refund-options";
import { DNG_TIER_NAME } from "@/lib/intake/codes";

const noCharges: OrderCharges = { shippingCents: 0, packagesCents: 0, signatureCents: 0, insuranceCents: 0, tipCents: 0, fromSignedOrder: false };

function amount(id: string, fullCents: number | null, extra: Partial<CardRefundAmount> = {}): CardRefundAmount {
  return {
    id, name: id, fullCents, addOnsCents: 0, refundedCents: 0, leftCents: fullCents, source: "saved",
    estimated: false, refunded: false, workStarted: false, addOnOffers: {}, ...extra,
  };
}

test("service levels: restoration tiers, PSA Prep, and DNG named for each audience", () => {
  assert.equal(sheetServiceLabel("premium", "customer"), "Gold Restoration");
  assert.equal(sheetServiceLabel("ultra_premium", "staff"), "Platinum Restoration");
  assert.equal(sheetServiceLabel("regular", "customer"), "Bronze Restoration");
  assert.equal(sheetServiceLabel("prep", "customer"), "PSA Prep");
  assert.equal(sheetServiceLabel("prep_standard", "staff"), "PSA Prep");
  assert.equal(sheetServiceLabel("dng", "staff"), DNG_TIER_NAME);
  assert.equal(sheetServiceLabel(" DNG ", "customer"), CUSTOMER_DNG_SERVICE);
  // The customer never reads the staff tier name
  assert.notEqual(sheetServiceLabel("dng", "customer"), DNG_TIER_NAME);
  assert.equal(sheetServiceLabel(null, "customer"), "Restoration");
});

test("a card's picture: the customer's photo, else ours from receiving; the catalog's picture for staff only", () => {
  const card: SheetCard = { id: "a", card_name: "Charizard", photo_urls: [], receiving_photo_urls: ["r1.jpg"], catalog_image_url: "cat.png" };
  assert.deepEqual(sheetImage({ ...card, photo_urls: ["mine.jpg"] }, "customer"), { src: "mine.jpg", href: "mine.jpg", kind: "photo" });
  assert.deepEqual(sheetImage(card, "customer"), { src: "r1.jpg", href: "r1.jpg", kind: "photo" });
  const bare = { ...card, receiving_photo_urls: [] };
  assert.equal(sheetImage(bare, "customer"), null);
  assert.deepEqual(sheetImage(bare, "staff"), { src: "cat.png", href: "cat.png", kind: "reference" });
  assert.equal(cardDetail({ card_year: "1999", card_set: "Base Set", card_number: "4" }), "1999 · Base Set · #4");
  assert.equal(cardDetail({ card_set: "Jungle", card_number: "#12" }), "Jungle · #12");
  assert.equal(cardDetail({}), null);
});

test("a manual order with saved prices: each card's price, and a total that is their sum", () => {
  const cards: SheetCard[] = [
    { id: "a", card_name: "Charizard", tier: "premium" },
    { id: "b", card_name: "Blastoise", tier: "prep" },
    { id: "c", card_name: "Venusaur", tier: "dng" },
  ];
  const sheet = buildCardSheet({
    audience: "customer",
    cards,
    amounts: [amount("a", 11999), amount("b", 2000), amount("c", 0)],
    facts: { paidCents: 13999, refundedCents: 0, charges: noCharges },
    repaidCents: 0,
    shippingLabel: "Shipping",
  });
  assert.deepEqual(sheet.rows.map((r) => [r.name, r.service, r.priceCents]), [
    ["Charizard", "Gold Restoration", 11999],
    ["Blastoise", "PSA Prep", 2000],
    ["Venusaur", CUSTOMER_DNG_SERVICE, 0],
  ]);
  assert.equal(sheet.cardsCents, 13999);
  assert.deepEqual(sheet.lines, []);
  assert.equal(sheet.totalCents, 13999);
  assert.equal(sheet.estimated, false);
});

test("a checkout order: shipping, signature, insurance and tip under the cards, a gift card as the difference", () => {
  const charges: OrderCharges = { shippingCents: 1500, packagesCents: 800, signatureCents: 350, insuranceCents: 600, tipCents: 1000, fromSignedOrder: true };
  const sheet = buildCardSheet({
    audience: "customer",
    cards: [{ id: "a", card_name: "Pikachu", tier: "expedited" }],
    amounts: [amount("a", 10000, { addOnOffers: { slab: { cents: 700, included: true }, pregrade: { cents: 500, included: false } } })],
    // Paid: 10000 + 1500 + 800 + 350 + 600 + 1000 - a 2500 gift card
    facts: { paidCents: 11750, refundedCents: 0, charges },
    repaidCents: 0,
    shippingLabel: "Return shipping",
    giftCardCents: 2500,
  });
  assert.deepEqual(sheet.rows[0].addOns, ["Slab removal"]);
  assert.deepEqual(sheet.lines.map((l) => [l.label, l.cents]), [
    ["Return shipping", 2300],
    ["Signature confirmation", 350],
    ["Shipping insurance", 600],
    ["Tip", 1000],
    ["Gift card", -2500],
  ]);
  assert.equal(sheet.cardsCents + sheet.lines.reduce((s, l) => s + l.cents, 0), sheet.totalCents);
});

test("worked-out prices are marked, refunds and payments again come after the total", () => {
  const sheet = buildCardSheet({
    audience: "staff",
    cards: [{ id: "a", card_name: "Mew", tier: "regular" }, { id: "b", card_name: "Mewtwo", tier: "regular" }],
    amounts: [
      amount("a", 7500, { source: "share", estimated: true, refundedCents: 7500, refunded: true }),
      amount("b", 7500, { source: "share", estimated: true }),
    ],
    // A payment link brought 2000 back after the refund: in total_cents, not more of the order
    facts: { paidCents: 17000, refundedCents: 7500, charges: noCharges },
    repaidCents: 2000,
    shippingLabel: "Shipping",
  });
  assert.equal(sheet.totalCents, 15000);
  assert.equal(sheet.estimated, true);
  assert.deepEqual(sheet.lines, []);
  assert.equal(sheet.rows[0].refunded, true);
  assert.equal(sheet.netCents, 15000 - 7500 + 2000);
});

test("an order whose cards cost less than it paid shows the rest as other charges; a card nothing prices shows no price", () => {
  const sheet = buildCardSheet({
    audience: "customer",
    cards: [{ id: "a", card_name: "Lugia" }, { id: "b", card_name: "Ho-Oh" }],
    amounts: [amount("a", 5000), amount("b", null, { source: "share", estimated: true })],
    facts: { paidCents: 6000, refundedCents: 0, charges: noCharges },
    repaidCents: 0,
    shippingLabel: "Shipping",
  });
  assert.equal(sheet.rows[1].priceCents, null);
  assert.equal(sheet.rows[1].estimated, false);
  assert.deepEqual(sheet.lines, [{ key: "difference", label: "Other charges", cents: 1000 }]);
});

test("with the refund engine: an old manual order's single line shares out, a DNG card patched to $0 takes no share", () => {
  // Two Gold cards and a DNG one, one line for the two priced cards (as the route saved it)
  const cards = [
    { id: "1", card_name: "A", tier: "premium" },
    { id: "2", card_name: "B", tier: "premium" },
    { id: "3", card_name: "C", tier: "dng", service_price_cents: 0, discount_cents: 0, tax_cents: 0 },
  ];
  const amounts = cardRefundAmounts(cards, { restoration_tier: "premium", subtotal_cents: 23998 }, [{ price_cents: 11999, quantity: 2 }], {
    money: { cardsCents: 23998 },
  });
  const sheet = buildCardSheet({
    audience: "staff",
    cards,
    amounts,
    orderTier: "premium",
    facts: { paidCents: 23998, refundedCents: 0, charges: noCharges },
    repaidCents: 0,
    shippingLabel: "Shipping",
  });
  assert.deepEqual(sheet.rows.map((r) => r.priceCents), [11999, 11999, 0]);
  assert.equal(sheet.rows[2].service, DNG_TIER_NAME);
  assert.deepEqual(sheet.lines, []);
});
