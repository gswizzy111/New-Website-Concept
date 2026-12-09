import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import { getLiveTiers, tierPrice, tierTurnaround, tierValueRange } from "@/lib/live-tiers";
import { getRestorationsOpen } from "@/lib/store-config";
import { CASE_STUDY } from "@/lib/reviews";
import mantlePair from "@/public/home/mantle-pair.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import gyaradosBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosAfter from "@/public/home/gyarados-process-after.jpg";

// Prices are the admin's live settings (restoration_settings via
// getLiveTiers(), the defaults when unreadable), read per request like
// /tier-selection, so this page never shows a stale or hard-coded price.
export const dynamic = "force-dynamic";

const PATH = "/guides/is-card-restoration-worth-it";
const DESCRIPTION =
  "Is card restoration worth it? When it makes sense, when it doesn't, how graders treat restored cards, selling a restored card, and current prices.";

export const metadata: Metadata = withOg(PATH, {
  title: "Is Card Restoration Worth It? An Honest Guide | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const INSTAGRAM = "https://www.instagram.com/the_card_doc";

const FAQ: GuideFaq[] = [
  {
    q: "Is restoration worth it if I plan to grade the card?",
    a: "It can be, as long as you accept the risk going in. Each grader decides under its own rules, and a restored card can come back marked altered or not graded at all. Nobody can honestly guarantee a grade or tell you the odds.",
  },
  {
    q: "Is it worth restoring a low-value card?",
    a: "Usually not for money alone. Price is set by the tier, not the damage, so if the card is worth less than the restoration price plus shipping, restoring it won't pay off. If the card means something to you, that's a different call, and only you can make it.",
  },
  {
    q: "Should I tell a buyer a card was restored?",
    a: "Yes. Say it plainly in the listing and to anyone you sell or trade it to. A buyer should know what they're paying for, and being upfront protects you if the card is graded or resold later.",
  },
  {
    q: "How do I know if my card is worth restoring before I pay?",
    a: "Use the free photo review. Message @the_card_doc on Instagram with the front, back and close-ups of any damage for an honest read on what's possible before you spend anything.",
  },
];

export default async function IsCardRestorationWorthItGuide() {
  const [tiers, restorationsOpen] = await Promise.all([getLiveTiers(), getRestorationsOpen()]);

  // The lowest per-card price checkout charges today, from live settings.
  const flatTiers = tiers.filter((t) => t.pricing_type !== "percentage");
  const cheapest = flatTiers.reduce<(typeof flatTiers)[number] | undefined>(
    (low, t) => (!low || t.price_cents < low.price_cents ? t : low),
    undefined
  );

  return (
    <GuidePage
      path={PATH}
      crumb="Is Card Restoration Worth It?"
      title="Is Card Restoration Worth It?"
      headline="Is Card Restoration Worth It? When It Makes Sense and When It Doesn't"
      description={DESCRIPTION}
      lead="Sometimes yes, sometimes no. It depends on what the card is worth, what's wrong with it, and what you plan to do with it next. This guide walks through each of those honestly, including the cases where we'd tell you to keep your money."
      photos={[
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
        { src: charmanderPair, alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration" },
        { src: gyaradosBefore, alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo" },
        { src: gyaradosAfter, alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration tiers"
    >
      {!restorationsOpen && (
        <p>
          <strong>Restorations are closed right now.</strong> Pricing is still shown on the{" "}
          <Link href="/tier-selection">restoration page</Link>, where you can join the waitlist to hear when we reopen.
        </p>
      )}

      <h2>When restoration makes sense</h2>
      <ul>
        <li><strong>It&apos;s for your personal collection.</strong> If the card is staying in your binder or on your shelf, how it looks is what matters. If a card is strictly for your personal collection (not being graded), say so in your order notes so we know which techniques are on the table.</li>
        <li><strong>It has sentimental value.</strong> A card from your childhood or one that was passed down to you can be worth restoring whatever its price guide says.</li>
        <li><strong>The damage hurts its eye appeal and is fixable.</strong> Dents, dimples, edge and corner lifts, creases, surface dirt and residue, water damage and warping are the kinds of damage restoration can work on. On TCG cards, light to moderate creases can be reduced or eliminated, and deep creases can only be reduced.</li>
      </ul>

      <h2>When it doesn&apos;t</h2>
      <ul>
        <li><strong>The card is worth less than the work.</strong> If its value is lower than the restoration price plus shipping both ways, you&apos;ll spend more than the card is worth, unless it matters to you for other reasons.</li>
        <li><strong>It&apos;s headed to a grader that treats the work as alteration.</strong> If a clean, unaltered grade is the whole point, restoration may work against you. If a card&apos;s original graded status matters more to you than how it looks, restoration may not be the right call.</li>
        <li><strong>The damage is on the can&apos;t-fix list.</strong> Restoration works with what is already there. On TCG cards it can&apos;t fix whitening, deep scratching, centering, deep creases or creases that run fully through the card, chipping where material is gone, or print lines, factory defects, tears, delamination and fading. On sports cards it can&apos;t fix whitening, centering, corner and edge wear, chrome-surface damage, deep scratches or most factory defects. See the full lists on <Link href="/what-we-can-fix">What We Can Fix</Link>.</li>
      </ul>

      <h2>The grading reality</h2>
      <p>The Card Doc adds no material and only works with what&apos;s already on the card. That doesn&apos;t decide how a grader sees it. Each grader makes its own call under its own rules:</p>
      <ul>
        <li>There is always a risk that a grader detects the work or returns the card as altered.</li>
        <li>A restored card can also come back downgraded or not graded at all.</li>
        <li>No grade is guaranteed, and nobody can honestly tell you the odds for your card.</li>
      </ul>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. Our <Link href="/terms">Terms of Service</Link> also spell out that restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</p>

      <h2>When it does work out</h2>
      <p>
        One case from our client reviews: a {CASE_STUDY.card} bought for {CASE_STUDY.paid}, “damaged” with an edge lift. It was sent in and came back a {CASE_STUDY.grade}, worth over {CASE_STUDY.worth}. That&apos;s one card, not a promise. Every card responds differently, and results vary.
      </p>

      <h2>Selling a restored card</h2>
      <p>If you sell or trade a restored card, tell the buyer it was restored. Put it in the listing, not just in a message after the sale. A buyer deserves to know what they&apos;re getting, and an honest listing protects you if the card is graded or resold down the line.</p>

      <h2>What it costs today</h2>
      <p>
        Pricing is per card, by tier. The tier is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and turnaround, never on how damaged it is. Every tier gets the same work.
        {cheapest && <> The lowest price right now is {tierPrice(cheapest)} on {cheapest.name}.</>}
      </p>
      <ul>
        {tiers.map((t) => (
          <li key={t.id}>
            <strong>{t.name}:</strong> {tierPrice(t)}. Card value: {tierValueRange(t)}. Turnaround: {tierTurnaround(t).replace(/\u2013/g, " to ")} (est.).
          </li>
        ))}
      </ul>
      <p>
        Shipping is quoted from your ZIP code at checkout. Every card is inspected on arrival, and if we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways). For how the work itself is done, see our <Link href="/guides/card-restoration">card restoration guide</Link>.
      </p>

      <h2>Ask before you spend anything</h2>
      <p>
        Still not sure? Use the free photo review: message{" "}
        <a href={INSTAGRAM} target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram with the front, back, and close-ups of any damage, and we&apos;ll give you an honest read on what&apos;s possible before you spend anything. When you&apos;re ready, pick a tier on the <Link href="/tier-selection">restoration page</Link>.
      </p>
    </GuidePage>
  );
}
