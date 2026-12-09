import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import { getLiveTiers, tierPrice, tierTurnaround, tierValueRange } from "@/lib/live-tiers";
import { getRestorationsOpen } from "@/lib/store-config";
import { BULK_PLANS, bulkDiscountCentsOf, bulkDiscountPercent, isBulkEligible } from "@/lib/bulk-pricing";
import { PREGRADE_CENTS, SLAB_CRACK_CENTS, TAX_RATE } from "@/lib/order-totals";
import { SIGNATURE_FEE_CENTS } from "@/lib/site-config";
import charizardPsa from "@/public/home/charizard-psa.jpg";
import gyaradosBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosAfter from "@/public/home/gyarados-process-after.jpg";

// Prices are the admin's live settings (restoration_settings via
// getLiveTiers(), the defaults when unreadable), read per request like
// /tier-selection, so this page never shows a stale or hard-coded price.
export const dynamic = "force-dynamic";

const PATH = "/guides/card-restoration-cost";
const DESCRIPTION =
  "How much card restoration costs at The Card Doc: current tier prices, what sets the price, bulk pricing, add-ons, return shipping and a worked example.";

export const metadata: Metadata = withOg(PATH, {
  title: "How Much Does Card Restoration Cost? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: gyaradosAfter,
  alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
});

/** $75 or $99.99: cents only when there are some. */
function usd(cents: number): string {
  const whole = cents % 100 === 0;
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

const bulk10 = BULK_PLANS.find((p) => p.id === "10")!;
const bulk20 = BULK_PLANS.find((p) => p.id === "20")!;

const FAQ: GuideFaq[] = [
  {
    q: "Does a more damaged card cost more to restore?",
    a: "No. Price is set by the tier you pick, and tiers are based on the card's declared value and turnaround, never on how damaged it is. Every tier gets the same work.",
  },
  {
    q: "What is declared value?",
    a: "It's what the card is worth today, in its current condition. Each tier accepts cards up to a set value, so a higher-value card needs a higher tier. The top tier is priced as a share of declared value instead of a flat price per card.",
  },
  {
    q: "How does bulk pricing work?",
    a: `An order of ${bulk10.minCards} or more cards gets ${bulk10.percent}% off the per-card price, and ${bulk20.minCards} or more gets ${bulk20.percent}% off. It applies to every tier priced per card. It doesn't stack with creator codes or loyalty discounts: your order gets whichever discount is biggest.`,
  },
  {
    q: "What if my card can't be improved?",
    a: "Every card is inspected on arrival. If we can't improve a restoration card, we refund the service cost and ship it back untouched. You cover shipping both ways.",
  },
];

export default async function CardRestorationCostGuide() {
  const [tiers, restorationsOpen] = await Promise.all([getLiveTiers(), getRestorationsOpen()]);

  const flatTiers = tiers.filter((t) => t.pricing_type !== "percentage");
  const shareTier = tiers.find((t) => t.pricing_type === "percentage");
  const fastPass = tiers.find((t) => t.id === "fast_pass");

  // Worked example: the first bulk step on the Gold tier (or the first
  // per-card tier), one card in a slab. Every number comes from live data
  // and the checkout's own constants.
  const exTier = flatTiers.find((t) => t.id === "premium") ?? flatTiers.find((t) => isBulkEligible(t.id)) ?? flatTiers[0];
  const exCards = bulk10.minCards;
  const exBase = exTier ? exTier.price_cents * exCards : 0;
  const exPercent = bulkDiscountPercent(exCards);
  const exDiscount = bulkDiscountCentsOf(exBase, exPercent);
  const exAfter = exBase - exDiscount;
  const exTax = Math.round(exAfter * TAX_RATE);
  const exTotal = exAfter + exTax + SLAB_CRACK_CENTS;
  const taxRate = `${Math.round(TAX_RATE * 100000) / 1000}%`;

  return (
    <GuidePage
      path={PATH}
      crumb="Card Restoration Cost"
      title="How Much Does Card Restoration Cost?"
      headline="How Much Does Card Restoration Cost? Tiers, Bulk Pricing and Add-ons"
      description={DESCRIPTION}
      lead="Card restoration at The Card Doc is priced per card by tier. The tier sets the price, the turnaround and the highest card value it accepts. This guide shows the current prices, what moves them, and what a real order adds up to."
      photos={[
        { src: gyaradosBefore, alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo" },
        { src: gyaradosAfter, alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright" },
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      {!restorationsOpen && (
        <p>
          <strong>Restorations are closed right now.</strong> Pricing is still shown on the{" "}
          <Link href="/tier-selection">restoration page</Link>, where you can join the waitlist to hear when we reopen.
        </p>
      )}

      <h2>Current restoration prices</h2>
      <p>These are the prices checkout charges today, per card:</p>
      <ul>
        {tiers.map((t) => (
          <li key={t.id}>
            <strong>{t.name}:</strong> {tierPrice(t)}. Card value: {tierValueRange(t)}. Turnaround: {tierTurnaround(t).replace(/\u2013/g, " to ")}{t.id === "fast_pass" ? "" : " (est.)"}.
          </li>
        ))}
      </ul>
      <p>Turnaround times are rough estimates, not a guarantee.</p>

      <h2>What sets the price</h2>
      <p>Two things decide which tier a card goes in, and so what it costs:</p>
      <ul>
        <li>
          <strong>Declared value.</strong> What the card is worth today, in its current condition. Each tier accepts cards up to a set value, so a more valuable card needs a higher tier.
          {shareTier && <> {shareTier.name} is for cards worth {tierValueRange(shareTier).toLowerCase()} and is priced at {tierPrice(shareTier)} rather than a flat fee.</>}
        </li>
        <li>
          <strong>Turnaround.</strong> Higher tiers move your cards through faster.
          {fastPass && <> {fastPass.name} skips the restoration queue.</>}
        </li>
      </ul>
      <p>Damage does not change the price. A light corner lift and a deep dent cost the same on the same tier, and every tier gets the same work. You only pay for speed and the card value each tier accepts.</p>

      <h2>Bulk pricing</h2>
      <p>
        Bigger orders cost less per card: {bulk10.minCards} or more cards take {bulk10.percent}% off the per-card price, and {bulk20.minCards} or more take {bulk20.percent}% off. It covers every tier priced per card.
        {shareTier && <> {shareTier.name} cards aren&apos;t discounted, but they still count toward the total.</>}
      </p>
      <p>Bulk pricing doesn&apos;t stack with creator codes or returning-customer loyalty discounts. Checkout applies whichever one saves you the most.</p>

      <h2>Add-ons</h2>
      <ul>
        <li><strong>Slab cracking, {usd(SLAB_CRACK_CENTS)} per card.</strong> For a card in a PSA, BGS or other graded slab. Each slab needs its own signed Slab Removal Authorization.</li>
        <li><strong>Pregrade, {usd(PREGRADE_CENTS)} per card.</strong> We pregrade the card so you know what grade to expect before you decide whether to send it off.</li>
        <li><strong>Signature confirmation, {usd(SIGNATURE_FEE_CENTS)}.</strong> Added to a prepaid label to us.</li>
        <li><strong>Shipping insurance.</strong> Optional. Checkout asks you to buy it or decline it, and it&apos;s priced on the amount you insure.</li>
      </ul>
      <p>Bulk pricing and discount codes never apply to add-ons or shipping.</p>

      <h2>Return shipping and tips</h2>
      <p>Shipping is quoted live from your ZIP code at checkout. With our prepaid label you pay that rate for the trip to us and the trip back. If you send the cards in yourself, you pay only for the trip back.</p>
      <p>Each tier is worked and shipped back in its own package, so an order that mixes tiers pays for one return package per tier, unless you choose to have everything shipped back together.</p>
      <p>A tip at checkout is completely optional. Gift cards never cover it.</p>
      <p>Sales tax ({taxRate}) applies to the cards after any discount.</p>

      {exTier && (
        <>
          <h2>A worked example</h2>
          <p>
            Say you send {exCards} cards on {exTier.name}, and one of them is in a graded slab:
          </p>
          <ul>
            <li>{exCards} cards at {usd(exTier.price_cents)}: {usd(exBase)}</li>
            {exDiscount > 0 && <li>Bulk pricing, {exPercent}% off: minus {usd(exDiscount)}</li>}
            <li>Sales tax on {usd(exAfter)}: {usd(exTax)}</li>
            <li>Slab cracking, 1 card: {usd(SLAB_CRACK_CENTS)}</li>
            <li><strong>Before shipping: {usd(exTotal)}</strong></li>
          </ul>
          <p>Shipping and any insurance depend on your address and choices, so checkout adds them last. Use the order summary there to see the exact total before you pay.</p>
        </>
      )}

      <h2>Before you order</h2>
      <p>
        Not sure a card is worth restoring? DM photos to{" "}
        <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for a free, honest read first. Learn more in our <Link href="/guides/card-restoration">card restoration guide</Link>, check{" "}
        <Link href="/what-we-can-fix">What We Can Fix</Link>, then pick a tier on the <Link href="/tier-selection">restoration page</Link>.
      </p>
    </GuidePage>
  );
}
