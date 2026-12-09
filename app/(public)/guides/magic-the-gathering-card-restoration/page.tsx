import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import garchomp from "@/public/home/garchomp.jpg";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";

const PATH = "/guides/magic-the-gathering-card-restoration";
const DESCRIPTION =
  "Magic: The Gathering card restoration: curled foils, black-bordered vintage, dents, lifts and creases, what can't be fixed, and what to know before grading.";

export const metadata: Metadata = withOg(PATH, {
  title: "Magic: The Gathering Card Restoration & Foil Curl | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: garchomp,
  alt: "A Garchomp holo Pokémon card corner, before and after restoration",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you flatten a curled Magic foil?",
    a: "Water damage and warping are on the list of what we can work on, and a curled foil is a kind of warping. Foils curl because the paper and the foil layer react to humidity differently, so every card is a card-by-card call. DM a photo first, and keep the card away from big humidity swings afterward.",
  },
  {
    q: "Can you fix whitening on a black-bordered Magic card?",
    a: "No. Whitening means material is gone from the edge or corner, and restoration can't put it back. A lifted corner or edge is different: those can be worked on.",
  },
  {
    q: "Are the rounded corners on my Alpha card damage?",
    a: "No. Alpha cards were cut with a more rounded corner than Beta and later printings. That's how the card was made, not wear.",
  },
  {
    q: "Will a grader know my Magic card was restored?",
    a: "There is always a risk that a grader detects restoration or returns the card as altered. The Card Doc adds no material and only works with what's already on the card, but each grader decides what counts as altered under its own rules.",
  },
];

export default function MagicCardRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Magic: The Gathering Card Restoration"
      title="Magic: The Gathering Card Restoration"
      headline="Magic: The Gathering Card Restoration: Foil Curl, Vintage Borders and What Can Be Fixed"
      description={DESCRIPTION}
      lead="Magic: The Gathering card restoration covers the same basics as any TCG card, plus a problem Magic players and collectors know well: the curled foil. Magic also spans more than thirty years of printings, from thin early stock with black borders to modern borderless foils. This guide covers what restoration can and can't do across all of it, and what to know before you grade."
      photos={[
        {
          src: garchomp,
          alt: "A Garchomp holo Pokémon card corner, before and after restoration",
          caption: "Not a Magic card: a Pokémon holo corner, before and after restoration, shown as an example of the same kind of TCG corner work.",
        },
        {
          src: prepBulbasaur,
          alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
          caption: "Not a Magic card: a Pokémon card during prep, the surface clean that comes before grading.",
        },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>Curled foils</h2>
      <p>Foil Magic cards are known for curling, sometimes straight out of the pack. A foil card is a paper base with a metal foil layer on the front. The paper takes on and gives up moisture and changes size as it does, while the foil layer doesn&apos;t, so the card bows. Heat, cold and humidity swings all make it worse, and shipping can do it too. Marketplaces such as TCGplayer treat a curled foil as a condition issue.</p>
      <p>Water damage and warping are on our list of what we can work on, and a curl is a kind of warping. But a foil&apos;s curl comes from how the card is built, so whether a given foil is a good candidate is a card-by-card call. Send a photo first. Whatever happens to the card, the humidity swings that curled it once can curl it again, so store foils somewhere steady.</p>

      <h2>Vintage Magic: borders, corners and card stock</h2>
      <p>Older Magic cards bring their own condition traps:</p>
      <ul>
        <li><strong>Black borders.</strong> Alpha, Beta and other black-bordered printings show every white spot at a corner or edge. Whitening means material is gone, and it can&apos;t be fixed.</li>
        <li><strong>Alpha corners.</strong> Alpha was cut with a more rounded corner than Beta and later sets. That is how the card was made, not damage, and there is nothing to repair.</li>
        <li><strong>Thin early stock.</strong> Early cards were often shuffled and played hard, and edge wear is common. Chipping where material is gone can&apos;t be fixed, but dents, dings and lifted edges can be worked on.</li>
        <li><strong>Centering.</strong> Vintage Magic centering varies a lot, and the narrow borders make it easy to see. Centering can&apos;t be fixed.</li>
      </ul>

      <h2>What restoration can work on</h2>
      <p>The Card Doc works on Magic and other TCG cards, such as Pokémon, One Piece and Yu-Gi-Oh!. On these cards, we can work on:</p>
      <ul>
        <li>Edge lifts and corner lifts</li>
        <li>Dents, dimples, dings</li>
        <li>Surface cleaning: dirt, dust, grime, fingerprints, residue</li>
        <li>Creases: light/moderate reduced or eliminated; deep only reduced</li>
        <li>Holo lifting/blistering</li>
        <li>Holo polishing</li>
        <li>Water damage/warping</li>
      </ul>
      <p>Methods are chosen card by card: surface cleaning, controlled humidity treatment, precision heat pressing and fine hand-tool work. Several rounds are normal. We never recolor or repaint, apply adhesives, or add or replace material.</p>

      <h2>What restoration can&apos;t fix on Magic cards</h2>
      <ul>
        <li><strong>Whitening</strong></li>
        <li>Deep scratching</li>
        <li>Centering</li>
        <li>Deep creases; creases that fully extend through the card</li>
        <li>Chipping where material is gone</li>
        <li>Print lines / factory defects, tears, delamination, fading</li>
      </ul>
      <p>Modern foils and borderless cards deserve a note here: with art running to the edge and a reflective surface, scratches show easily, and deep scratching can&apos;t be fixed. The full list, sports cards included, is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>Grading Magic cards</h2>
      <p>PSA, BGS and CGC all grade Magic cards. BGS gives four subgrades, and CGC has graded some of the earliest Magic cards in existence. Whichever you choose:</p>
      <ul>
        <li><strong>Graders decide what counts as altered.</strong> There is always a risk that a grader detects the work or returns the card as altered. Each grader makes that call under its own rules.</li>
        <li><strong>No grade is guaranteed.</strong> Nobody can honestly promise a specific grade.</li>
        <li><strong>Restoration can make things worse.</strong> Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</li>
      </ul>
      <p>Many Magic cards are played, not slabbed. If a card is only for your personal collection or your deck, say so in your order notes so we know which techniques are on the table. If a card only needs a clean before grading, <Link href="/prep">PSA prep</Link> is the service for it.</p>

      <h2>How to send your Magic cards</h2>
      <ol>
        <li><strong>Ask first, free.</strong> DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram. For a curled foil, include a side-on shot so the curl shows.</li>
        <li><strong>Pick a tier.</strong> Pricing is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and the tier&apos;s turnaround, never on how damaged it is.</li>
        <li><strong>Ship it in.</strong> Penny sleeve, then a Card Saver 1 or toploader, between rigid cardboard, packed so nothing shifts.</li>
        <li><strong>Evaluation.</strong> Every card is inspected on arrival. If a card only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</li>
      </ol>
      <p>The Card Doc is a mail-in shop in Ridgewood, New Jersey, taking orders from the US and Puerto Rico. See current tiers on the <Link href="/tier-selection">card restoration page</Link>, and for holo surfaces, creases and dents in more depth, read the <Link href="/guides/pokemon-card-restoration">Pokémon card restoration guide</Link>.</p>
      <p className="text-sm text-ink-soft">
        Sources:{" "}
        <a href="https://articles.starcitygames.com/2021/03/24/three-ways-wizards-of-the-coast-can-fix-their-foil-problem/" target="_blank" rel="noopener noreferrer">Star City Games on foil curl</a>;{" "}
        <a href="https://help.tcgplayer.com/hc/en-us/articles/1500004077722-What-do-I-do-with-curling-foils" target="_blank" rel="noopener noreferrer">TCGplayer, curling foils</a>;{" "}
        <a href="https://www.cgccards.com/news/article/8558/cgc-trading-cards-early-magic/" target="_blank" rel="noopener noreferrer">CGC on early Magic and Alpha corners</a>.
      </p>
    </GuidePage>
  );
}
