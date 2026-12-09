import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import mantlePair from "@/public/home/mantle-pair.jpg";
import gyaradosBefore from "@/public/specimen-gyarados-before.jpg";
import gyaradosAfter from "@/public/specimen-gyarados-after.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";

const PATH = "/guides/card-restoration";
const DESCRIPTION =
  "What card restoration can fix, what it can't, and how it works on Pokémon and sports cards: creases, dents, corner lifts, plus grading risks.";

export const metadata: Metadata = withOg(PATH, {
  title: "Card Restoration Guide: Creases, Dents & More | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can restoration remove any crease?",
    a: "No. On TCG cards, light to moderate creases can be reduced or eliminated, and deep creases can only be reduced. Creases that run fully through the card can't be fixed.",
  },
  {
    q: "Will PSA grade a restored card?",
    a: "Graders decide for themselves what counts as an alteration. PSA, CGC and BGS each have their own rules, and a restored card can be returned as altered or not graded. The Card Doc adds no material and only works with what's already on the card.",
  },
  {
    q: "Can you guarantee a grade or a PSA 10?",
    a: "No, and nobody honestly can. We restore to the best of our ability and give your card its best shot, but grading outcomes are never guaranteed.",
  },
  {
    q: "What if my card can't be improved?",
    a: "Every card is inspected on arrival to make that call before work begins. If we can't improve it, we refund the service cost and send it back. You cover shipping both ways.",
  },
  {
    q: "Can you restore a card that's already graded?",
    a: "Yes. Add slab cracking at checkout ($7 per card) and sign a separate Slab Removal Authorization for each slab. Opening a slab ends that holder's certification and carries its own risk to the card.",
  },
  {
    q: "Are my cards insured while you have them?",
    a: "No. The Card Doc does not currently insure customer cards while they are in our possession. Optional shipping insurance is available at checkout.",
  },
];

export default function CardRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Card Restoration"
      title="Card Restoration: What It Fixes and How It Works"
      headline="Card Restoration: What It Fixes and How It Works"
      description={DESCRIPTION}
      lead="Card restoration is careful, hands-on work that improves a trading card's condition without adding anything to it. It can reduce a crease, push out a dent, settle a lifted corner or clean grime off a surface. It also has real limits and real risk. This guide covers both."
      photos={[
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
        { src: gyaradosBefore, alt: "Close-up of a Gold Star Gyarados Pokémon card before restoration, with a crease running from the top edge into the artwork" },
        { src: gyaradosAfter, alt: "The same corner of the Gold Star Gyarados Pokémon card after restoration, with the crease gone" },
        { src: charmanderPair, alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration" },
      ]}
      faq={FAQ}
      datePublished="2026-12-08T22:31:43-05:00"
      dateModified="2026-12-08T22:38:08-05:00"
      ctaHref="/tier-selection"
      ctaLabel="See restoration tiers"
    >
      <h2>What card restoration can fix</h2>
      <p>What can be improved depends on the card. Sports cards and TCG cards (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others) each have their own list.</p>
      <p><strong>Sports cards: what we can work on</strong></p>
      <ul>
        <li>Edge lifts and corner lifts (not wear)</li>
        <li>Dents and dimples</li>
        <li>Creases</li>
        <li>Surface dirt, fingerprints, film and residue, cleaned off or improved</li>
        <li>Minor stains, only if the stain is on the surface</li>
        <li>Minor bends, reduced with humidity work</li>
        <li>Water damage and warping</li>
      </ul>
      <p><strong>TCG cards: what we can work on</strong></p>
      <ul>
        <li>Edge lifts and corner lifts</li>
        <li>Dents, dimples and dings</li>
        <li>Surface cleaning: dirt, dust, grime, fingerprints and residue</li>
        <li>Creases: light to moderate creases reduced or eliminated; deep creases only reduced</li>
        <li>Holo lifting and blistering</li>
        <li>Holo polishing</li>
        <li>Water damage and warping</li>
      </ul>

      <h2>What restoration cannot fix</h2>
      <p>Some damage is permanent because material is gone or the problem was printed into the card. On sports cards, that includes whitening and silvering (including edge and corner whitening), centering, corner dings and corner wear, edge wear and chipping, chrome-surface damage such as roller lines, deep scratches and indentations, and most factory defects.</p>
      <p>On TCG cards, restoration can&apos;t fix whitening, deep scratching, centering, deep creases or creases that run fully through the card, chipping where material is gone, or print lines, factory defects, tears, delamination and fading.</p>
      <p>Restoration works with what is already there. It can&apos;t put back paper, ink or foil that has worn away. The full list is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>How the work is done</h2>
      <p>Restoration is not one technique. Methods are chosen card by card, and not every card needs every one:</p>
      <ul>
        <li><strong>Surface cleaning:</strong> lifting dirt, grime and residue from the surface.</li>
        <li><strong>Crease reduction:</strong> reducing the look of <Link href="/what-we-can-fix">creases and dents</Link>.</li>
        <li><strong>Controlled humidity treatment:</strong> measured moisture that helps the card&apos;s fibers settle back into place.</li>
        <li><strong>Precision heat pressing:</strong> heat and pressure, applied with care, to flatten and settle the card.</li>
        <li><strong>Precision tool work:</strong> fine hand tools for dents, and for edge and corner lifts.</li>
      </ul>
      <p>In practice, a card goes through gentle rounds of humidity, tool work, pressing and resting in clamps, and several rounds are normal. Every restoration at The Card Doc finishes with full prep.</p>
      <p>There are also things The Card Doc never does: recolor or repaint, apply adhesives, or add or replace material.</p>

      <h2>What to expect from the result</h2>
      <p>Every card responds differently. Results vary, and restoration is never risk-free. On the Mickey Mantle shown here, the cracking across the face, cap and jersey was reduced, but fine lines are still visible up close. Restoration reduces damage. It doesn&apos;t erase a card&apos;s history.</p>

      <h2>Restoration and grading: the honest part</h2>
      <p>If you plan to grade the card, know this going in:</p>
      <ul>
        <li><strong>Graders set the rules.</strong> Each grader decides for itself what counts as an alteration. PSA, CGC and BGS each have their own policies, and a restored card can be returned as altered or not graded.</li>
        <li><strong>No grade is guaranteed.</strong> Nobody can honestly promise a PSA 10 or any specific grade.</li>
        <li><strong>Restoration can make things worse.</strong> Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</li>
      </ul>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. If a card&apos;s original graded status matters more to you than how it looks, restoration may not be the right call.</p>
      <p>If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>How restoration works at The Card Doc</h2>
      <p>The Card Doc is a mail-in restoration and grading-prep shop in Ridgewood, New Jersey, started by two collectors, Owen and Gavin, who still work on customer cards. Orders come from the US and Puerto Rico.</p>
      <ol>
        <li><strong>Ask first, free.</strong> DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything.</li>
        <li><strong>Pick a tier.</strong> Pricing is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and the tier&apos;s turnaround, never on how damaged it is. Every tier gets the same work. You only pay for speed and the card value each tier accepts.</li>
        <li><strong>Ship it in.</strong> Penny sleeve, then a Card Saver 1 or toploader, between rigid cardboard, packed so nothing shifts.</li>
        <li><strong>Evaluation.</strong> Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways). If a card only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</li>
        <li><strong>Return.</strong> Cards come back in fresh penny sleeves and Card Savers, ready for you to submit to the grader of your choice.</li>
      </ol>
      <p>Not sure your card qualifies? Check the full breakdown on <Link href="/what-we-can-fix">What We Can Fix</Link>, then see current tiers and availability on the <Link href="/tier-selection">card restoration page</Link>. Just need a clean before grading? See <Link href="/prep">PSA prep</Link> and <Link href="/guides/why-prep-cards-before-psa-grading">why prep matters before grading</Link>.</p>
    </GuidePage>
  );
}
