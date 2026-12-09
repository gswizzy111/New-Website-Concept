import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import garchomp from "@/public/home/garchomp.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";

const PATH = "/guides/card-dents-and-corner-lifts";
const DESCRIPTION =
  "Card dent repair and bent corners: what dents, binder dents and corner lifts are, how they differ from whitening and wear, and what restoration can do.";

export const metadata: Metadata = withOg(PATH, {
  title: "Card Dent Repair & Bent Corner Fixes | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charmanderPair,
  alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you remove a dent from a card?",
    a: "Dents and dimples are on the list of damage The Card Doc can work on, for both sports cards and TCG cards. Every card responds differently, so results vary, and restoration is never risk-free.",
  },
  {
    q: "Can you fix a bent card corner?",
    a: "A lifted corner, yes: edge lifts and corner lifts are on the list. Corner wear and whitening, where material has worn away, can't be fixed. On sports cards, corner dings can't be fixed either.",
  },
  {
    q: "Will a grader know the dent was fixed?",
    a: "There is always a risk that a grader detects the work or returns the card as altered. Each grader decides what counts as altered under its own rules, and no grade is guaranteed.",
  },
  {
    q: "Does a bigger dent cost more to fix?",
    a: "No. Pricing is based on the card's declared value and the tier's turnaround, never on how damaged it is.",
  },
];

export default function CardDentsAndCornerLiftsGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Card Dents and Corner Lifts"
      title="Card Dents and Corner Lifts: What Restoration Can Fix"
      headline="Card Dents and Corner Lifts: What Restoration Can Fix"
      description={DESCRIPTION}
      lead="A dented card or a lifted corner is one of the most common things collectors ask about. Both are on the list of damage restoration can work on. This guide explains what dents and corner lifts are, how they differ from whitening and wear, and what to expect if you send one in."
      photos={[
        { src: garchomp, alt: "A Garchomp holo Pokémon card corner, before and after restoration", caption: "Garchomp, before and after restoration" },
        { src: charmanderPair, alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration", caption: "Charmander, before and after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>What a dent is</h2>
      <p>A dent is a spot where the card has been pressed in. Collectors call them dents, dimples or dings, and a binder dent is the name many use for one picked up in a binder. Whatever the name, the card stock has been pushed out of shape, but the paper, ink and foil are all still there.</p>

      <h2>What a corner lift is</h2>
      <p>A corner lift, or an edge lift, is a corner or edge that has bent up or away from the rest of the card. It&apos;s usually what people mean by a bent card corner. Like a dent, nothing is missing: the material is just out of place. Minor bends across a sports card are on the list too, reduced with humidity work.</p>

      <h2>Dents and lifts are not whitening or wear</h2>
      <p>This is the line that decides whether a card is a candidate. Dents and lifts are problems of shape. Whitening, wear and chipping are problems of missing material: the color or surface on an edge or corner has worn away.</p>
      <p>Restoration works with what is already on the card. It can&apos;t put back paper, ink or foil that has worn off. That&apos;s why the sports card list reads &quot;Edge lifts and corner lifts (not wear)&quot;. A corner can be lifted and worn at the same time, and only the lift is something restoration can address.</p>
      <p>Restoration can&apos;t fix:</p>
      <ul>
        <li>Whitening, on any card, including edge and corner whitening on sports cards</li>
        <li>Corner dings and corner wear, edge wear and edge chipping on sports cards</li>
        <li>Chrome-surface damage on sports cards, including indentations</li>
        <li>Chipping where material is gone, tears and delamination on TCG cards</li>
      </ul>
      <p>One detail worth noticing: on TCG cards, dings are on the list of things restoration can work on. On sports cards, corner dings are on the list it can&apos;t fix.</p>

      <h2>What restoration can do</h2>
      <p>For dents and lifts, The Card Doc&apos;s lists include:</p>
      <ul>
        <li><strong>Sports cards:</strong> edge lifts and corner lifts (not wear), dents and dimples, and minor bends, reduced with humidity work.</li>
        <li><strong>TCG cards</strong> (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others): edge lifts and corner lifts, and dents, dimples and dings.</li>
      </ul>
      <p>Methods are chosen card by card, and not every card needs every one. The ones that apply to this kind of damage are:</p>
      <ul>
        <li><strong>Controlled humidity treatment:</strong> measured moisture that helps the card&apos;s fibers settle back into place.</li>
        <li><strong>Precision heat pressing:</strong> heat and pressure, applied with care, to flatten and settle the card.</li>
        <li><strong>Precision tool work:</strong> fine hand tools for dents, and for edge and corner lifts.</li>
      </ul>
      <p>Several rounds are normal, and every restoration at The Card Doc finishes with full prep. The Card Doc never recolors or repaints, applies adhesives, or adds or replaces material.</p>

      <h2>Results vary</h2>
      <p>Every card responds differently. Results vary, and restoration is never risk-free. Restoration reduces damage. It doesn&apos;t erase a card&apos;s history. Our <Link href="/terms">Terms of Service</Link> spell out the risk: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</p>

      <h2>Grading: the grader decides</h2>
      <p>If you plan to grade the card, the grader makes the call, not us. There is always a risk that a grader detects the work or returns the card as altered, and each grader decides what counts as altered under its own rules. No grade is guaranteed.</p>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>Before you send a dented card</h2>
      <ol>
        <li><strong>Ask first, free.</strong> DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything.</li>
        <li><strong>Pricing.</strong> It&apos;s based on the card&apos;s declared value and the tier&apos;s turnaround, never on how damaged it is.</li>
        <li><strong>Evaluation.</strong> Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways).</li>
        <li><strong>Already graded?</strong> Add slab cracking at checkout ($7 per card) and sign a Slab Removal Authorization for each slab.</li>
      </ol>
      <p>Check the full breakdown on <Link href="/what-we-can-fix">What We Can Fix</Link>, or read the broader <Link href="/guides/card-restoration">card restoration guide</Link>. Ready to book? See current tiers and availability on the <Link href="/tier-selection">card restoration page</Link>.</p>
    </GuidePage>
  );
}
