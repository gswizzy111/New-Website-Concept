/**
 * A card's refund starts at what the customer paid for it (the owner, Nov 29
 * 2026: "make the refund for cards autofill for what the customer payed but
 * then allow us to edit", and "make it so we can refund more than the order
 * for things like pre grade and slab cracking"): lib/refund-options.ts
 * cardRefundAmounts and its sources (a. saved prices, b. signed lines, c. the
 * order's lines, d. a share of the order), the add-on quick-adds, and the
 * loader's helpers (lib/refund-facts.ts). Pure: no database, no Stripe.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardRefundAmounts, shareOut, type CardRefundAmount, type RefundCardRow } from "@/lib/refund-options";
import { cardMoney, repaidCents, signedAddOns, signedUnits, tierPriceOf } from "@/lib/refund-facts";
import { RESTORATION_TIERS, type RestorationTier } from "@/lib/restoration-tiers";

// Today's prices (restoration_settings): Bronze $74.99, Silver $99.99, Gold $119.99, Platinum $149.99
const PRICES: Record<string, number> = { regular: 7499, expedited: 9999, premium: 11999, ultra_premium: 14999 };
const tierPrice = (c: RefundCardRow) => PRICES[c.tier ?? ""] ?? null;
const card = (id: string, over: Partial<RefundCardRow> = {}): RefundCardRow => ({ id, card_name: id, status: "active", ...over });
const pick = (a: CardRefundAmount) => [a.name, a.fullCents, a.leftCents, a.source, a.estimated];
const sum = (xs: (number | null)[]) => xs.reduce<number>((s, x) => s + (x ?? 0), 0);

test("shareOut: in proportion, the shares add up exactly", () => {
  assert.deepEqual(shareOut(26656, Array(10).fill(2500)), [2666, 2666, 2666, 2666, 2666, 2666, 2665, 2665, 2665, 2665]);
  assert.deepEqual(shareOut(6931, [4000, 2500]), [4265, 2666]);
  assert.deepEqual(shareOut(100, [0, 0]), [50, 50], "no weights: evenly");
  assert.equal(sum(shareOut(47446, [11999, 9999, 7499, 7499, 7499])), 47446);
  assert.deepEqual(shareOut(0, [1, 2]), [0, 0]);
});

test("a. saved prices are exact; b-d share what's left of the order's card money", () => {
  const cards = [
    card("Saved", { tier: "premium", service_price_cents: 10000, discount_cents: 0, tax_cents: 663 }),
    card("Gold", { tier: "premium" }),
    card("Silver", { tier: "expedited" }),
  ];
  const money = 10663 + 23455;
  const out = cardRefundAmounts(cards, { restoration_tier: "premium", subtotal_cents: 31998 }, [], { tierPrice, money: { cardsCents: money } });
  const [g, s] = shareOut(23455, [11999, 9999]);
  assert.deepEqual(out.map(pick), [["Saved", 10663, 10663, "saved", false], ["Gold", g, g, "share", true], ["Silver", s, s, "share", true]]);
  assert.equal(sum(out.map((a) => a.fullCents)), money, "the cards' figures add up to what was paid for them");
  // What already went back for a card comes off what's left of it, never below $0 (it may have gone above)
  const refunded = cardRefundAmounts([{ ...cards[0], refunded_cents: 12000 }], { subtotal_cents: 10000 }, []);
  assert.deepEqual([refunded[0].fullCents, refunded[0].refundedCents, refunded[0].leftCents], [10663, 12000, 0]);
});

test("b. the fee the customer signed for on the card weighs its share", () => {
  const cards = [card("Signed", { tier: "premium" }), card("Other", { tier: "premium" })];
  const out = cardRefundAmounts(cards, { restoration_tier: "premium", subtotal_cents: 21999 }, [], {
    tierPrice, signedFees: new Map([["Signed", 10000]]), money: { cardsCents: 23456 },
  });
  const [a, b] = shareOut(23456, [10000, 11999]);
  assert.deepEqual(out.map(pick), [["Signed", a, a, "signed", true], ["Other", b, b, "share", true]]);
  // The fee comes from the signed card's lines (its service line; slab removal and pregrade apart)
  const signed = signedAddOns([{ cards: [{ card_name: "Signed", services: [{ name: "Gold - Full Restoration & PSA Prep", cents: 10000 }, { name: "Slab removal (signed authorization)", cents: 700 }] }] }], cards);
  assert.deepEqual(signed.get("Signed"), { feeCents: 10000, slabCents: 700 });
});

test("c. a manual order's line without a service id (CD-2609: Gold Restoration, $119.99 x 11): each card $119.99, no tax", () => {
  const cards = Array.from({ length: 11 }, (_, i) => card(`Gold ${i + 1}`, { tier: "premium" }));
  for (const sid of [null, ""]) {
    const out = cardRefundAmounts(cards, { restoration_tier: "premium", subtotal_cents: 131989 }, [{ service_id: sid, price_cents: 11999, quantity: 11 }], { tierPrice, money: { cardsCents: 131989 } });
    assert.deepEqual(new Set(out.map((a) => JSON.stringify(pick(a).slice(1)))), new Set([JSON.stringify([11999, 11999, "lines", true])]), `service_id ${JSON.stringify(sid)}`);
  }
  // Its tier's own line (checkout orders): that price
  const tierLine = cardRefundAmounts([card("A", { tier: "premium" })], { subtotal_cents: 11999 }, [{ service_id: "premium", price_cents: 11999, quantity: 1 }], { money: { cardsCents: 12794 } });
  assert.deepEqual(pick(tierLine[0]), ["A", 12794, 12794, "lines", true]);
});

test("c. several prices on lines without an id: matched to the tiers by how many cards each has, when unambiguous", () => {
  const cards = [card("G1", { tier: "premium" }), card("G2", { tier: "premium" }), card("S1", { tier: "expedited" })];
  const lines = [{ service_id: "", price_cents: 11999, quantity: 2 }, { service_id: "", price_cents: 9999, quantity: 1 }];
  const out = cardRefundAmounts(cards, { subtotal_cents: 33997 }, lines, { money: { cardsCents: 33997 } });
  assert.deepEqual(out.map(pick), [["G1", 11999, 11999, "lines", true], ["G2", 11999, 11999, "lines", true], ["S1", 9999, 9999, "lines", true]]);
  // One Gold and one Silver against two lines of one each: which is which can't be told, so a share by tier price
  const two = cardRefundAmounts([cards[0], cards[2]], { subtotal_cents: 21998 }, [{ service_id: "", price_cents: 11999, quantity: 1 }, { service_id: "", price_cents: 9999, quantity: 1 }], { tierPrice, money: { cardsCents: 21998 } });
  assert.deepEqual(two.map(pick), [["G1", 11999, 11999, "share", true], ["S1", 9999, 9999, "share", true]]);
});

test("d. no lines: a share by tier price (prep by declared value), evenly when no tier says; it adds up", () => {
  // CD-2152's shape: PSA Prep, $2,000 and $500 cards (2% and $25.00), $69.31 paid
  const prepPrice = (c: RefundCardRow) => tierPriceOf(c, "prep", new Map(), { standardCents: 2500, slabCents: 700, pregradeCents: 500 });
  const prep = cardRefundAmounts([card("High", { tier: "prep", estimated_value_cents: 200000 }), card("Low", { tier: "prep", estimated_value_cents: 50000 })], { restoration_tier: "prep", subtotal_cents: 6500 }, [], { tierPrice: prepPrice, money: { cardsCents: 6931 } });
  assert.deepEqual(prep.map(pick), [["High", 4265, 4265, "share", true], ["Low", 2666, 2666, "share", true]]);
  // No tier anywhere: evenly ($266.56 over 10 cards)
  const even = cardRefundAmounts(Array.from({ length: 10 }, (_, i) => card(`C${i}`)), { subtotal_cents: 25000 }, [], { tierPrice: () => null, money: { cardsCents: 26656 } });
  assert.deepEqual(even.map((a) => a.fullCents), shareOut(26656, Array(10).fill(1)));
  assert.equal(sum(even.map((a) => a.fullCents)), 26656);
  // One card's tier unknown: it weighs what the others do on average
  const mixed = cardRefundAmounts([card("Gold", { tier: "premium" }), card("Unknown")], { subtotal_cents: 23998 }, [], { tierPrice, money: { cardsCents: 23998 } });
  assert.deepEqual(mixed.map((a) => a.fullCents), [11999, 11999]);
});

test("an add-cards payment's cards share that payment first", () => {
  const cards = [card("A", { tier: "premium" }), card("B", { tier: "premium" }), card("Added", { tier: "regular" })];
  const out = cardRefundAmounts(cards, { subtotal_cents: 31497 }, [], { tierPrice, money: { cardsCents: 30000, groups: [{ cardIds: ["Added"], cardsCents: 8000 }] } });
  assert.deepEqual(out.map((a) => a.fullCents), [11000, 11000, 8000]);
});

test("nothing paid: every card's figure is $0", () => {
  const out = cardRefundAmounts([card("A", { tier: "premium", service_price_cents: 11999, discount_cents: 0, tax_cents: 795, slab_removal_selected: true })], { subtotal_cents: 11999 }, [], { tierPrice, money: { cardsCents: 0 }, nothingPaid: true });
  assert.deepEqual([out[0].fullCents, out[0].leftCents], [0, 0]);
});

test("CD-2054's shape: slab cracking counted on the order (not the cards), one line for the whole subtotal: shares without the slab money, '+ Slab cracking $7.00' on every card", () => {
  const cards = [
    card("Lugia", { tier: "premium", estimated_value_cents: 300000 }), card("Luffy", { tier: "expedited", estimated_value_cents: 150000 }),
    card("Straw Hat", { tier: "regular", estimated_value_cents: 50000 }), card("Nami", { tier: "regular", estimated_value_cents: 100000 }),
    card("Zoro", { tier: "regular", estimated_value_cents: 50000 }),
  ];
  const order = { restoration_tier: null, subtotal_cents: 44498, slab_crack_count: 5 };
  // Paid $805.42 less shipping $26.96, signature $5.00, insurance $264.00: $509.46 for the cards, $35.00 of it slab cracking
  const out = cardRefundAmounts(cards, order, [{ service_id: "", price_cents: 44498, quantity: 1 }], { tierPrice, money: { cardsCents: 80542 - 2696 - 500 - 26400 } });
  const shares = shareOut(50946 - 3500, [11999, 9999, 7499, 7499, 7499]);
  assert.deepEqual(out.map((a) => a.fullCents), shares);
  assert.equal(sum(out.map((a) => a.fullCents)), 44498 + Math.round(44498 * 0.06625), "the subtotal and its tax");
  const nami = out[3];
  assert.deepEqual([nami.fullCents, nami.source, nami.estimated], [shares[3], "share", true]);
  assert.ok(Math.abs(nami.fullCents! - 7996) <= 1, `Nami: ${nami.fullCents}`);
  assert.deepEqual(out.map((a) => a.addOnOffers), Array(5).fill({ slab: { cents: 700, included: false } }));
});

test("add-on quick-adds: included when the card carries it, offered when the order had it, taxed where the order taxed add-ons", () => {
  // Restoration: one card flagged for slab removal ($7.00 in its figure); a pregrade line for two ($25.00 each), no card flagged
  const out = cardRefundAmounts(
    [card("Flagged", { tier: "premium", slab_removal_selected: true }), card("Plain", { tier: "premium" })],
    { restoration_tier: "premium", subtotal_cents: 23998, slab_crack_count: 1 },
    [{ service_id: "premium", price_cents: 11999, quantity: 2 }, { service_id: "pregrade", price_cents: 2500, quantity: 2 }],
    { money: { cardsCents: 25588 + 700 + 5000 } },
  );
  assert.deepEqual(out.map((a) => [a.name, a.fullCents, a.addOnOffers]), [
    ["Flagged", 12794 + 700, { slab: { cents: 700, included: true }, pregrade: { cents: 2500, included: false } }],
    ["Plain", 12794, { slab: { cents: 700, included: false }, pregrade: { cents: 2500, included: false } }],
  ]);
  // PSA Prep (add-ons taxed): slab cracking counted on the order, $7.00 at the settings plus tax
  const prep = cardRefundAmounts([card("P", { tier: "prep" })], { restoration_tier: "prep", subtotal_cents: 3200, slab_crack_count: 1 }, [], {
    prep: { slabCents: 700, pregradeCents: 500 }, money: { cardsCents: 3412 }, tierPrice: () => 2500,
  });
  assert.deepEqual(prep[0].addOnOffers, { slab: { cents: 700 + Math.round(700 * 0.06625), included: false } });
  assert.equal(prep[0].fullCents, 3412 - 746);
  // The price signed for on the order wins (any card's slab line, or "Pregrade x N")
  assert.deepEqual(signedUnits([{ order_lines: [{ name: "Prepaid shipping label, to us and back", cents: 2400 }, { name: "Pregrade x 2", cents: 5000 }] }], new Map([["x", { slabCents: 600 }]])), { slabCents: 600, pregradeCents: 2500 });
  // No add-on on the order: none offered
  assert.deepEqual(cardRefundAmounts([card("A", { tier: "premium" })], { subtotal_cents: 11999 }, [], { tierPrice, money: { cardsCents: 12794 } })[0].addOnOffers, {});
});

test("the loader's helpers: today's tier price, the order's card money, add-cards payments' cards, payment links", () => {
  const tiers = new Map<string, RestorationTier>(Object.entries(RESTORATION_TIERS).map(([id, t]) => [id, { ...t, price_cents: PRICES[id] ?? t.price_cents }]));
  const prep = { standardCents: 2500, slabCents: 700, pregradeCents: 500 };
  assert.equal(tierPriceOf(card("x", { tier: "regular" }), null, tiers, prep), 7499);
  assert.equal(tierPriceOf(card("x"), "expedited", tiers, prep), 9999, "the order's tier when the card has none");
  assert.equal(tierPriceOf(card("x", { tier: "prep", estimated_value_cents: 149999 }), null, tiers, prep), 2500);
  assert.equal(tierPriceOf(card("x", { tier: "prep", estimated_value_cents: 150000 }), null, tiers, prep), 3000);
  assert.equal(tierPriceOf(card("x"), null, tiers, prep), null);

  const facts = { paidCents: 50000 + 6380 + 10000, refundedCents: 10000, handlingRefundedCents: 0, charges: { shippingCents: 2400, packagesCents: 950, signatureCents: 500, insuranceCents: 1650, tipCents: 1000, fromSignedOrder: true } };
  const events = [
    { id: "e1", order_id: "o", created_at: "2026-11-22T15:00:00.000Z", event_type: "cards_added", description: "Customer added 1 card — additional payment of $63.80 received", metadata: { stripe_session_id: "cs", return_shipping_cents: 950 } },
    { id: "e2", order_id: "o", created_at: "2026-11-25T15:00:00.000Z", event_type: "payment_link_paid", description: "Payment received — $100.00 through a new payment link", metadata: { amount_cents: 10000 } },
  ];
  const cards = [card("Old", { created_at: "2026-11-20T15:00:00.000Z" }), card("Added", { created_at: "2026-11-22T14:59:58.000Z" })];
  const money = cardMoney({ id: "o", total_cents: facts.paidCents, refunded_cents: 10000, instagram_feature: true }, facts, events, cards, [{ service_id: "instagram_feature", price_cents: 25000, quantity: 1 }]);
  // Paid less the link's repayment, shipping and handling, the tip and the Instagram feature; the added card with its payment
  assert.deepEqual(money, { cardsCents: 66380 - 10000 - (2400 + 950 + 500 + 1650) - 1000 - 25000, groups: [{ cardIds: ["Added"], cardsCents: 6380 - 950 }] });
  const plain = cardMoney({ id: "o", total_cents: facts.paidCents, refunded_cents: 0 }, facts, events, cards, []);
  assert.equal(plain.cardsCents, 66380 - 10000 - (2400 + 950 + 500 + 1650) - 1000);
  assert.equal(repaidCents(events), 10000);
});
