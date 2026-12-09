import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import mantlePair from "@/public/home/mantle-pair.jpg";
import mantleDetail from "@/public/about/mantle-detail-before.jpg";
import messi from "@/public/reels/messi.jpg";
import brady from "@/public/reels/brady.jpg";

const PATH = "/guides/sports-card-restoration";
const DESCRIPTION =
  "Sports card restoration for baseball, basketball, football and hockey cards, vintage and modern: what it can fix, what it can't, and the grading risks.";

export const metadata: Metadata = withOg(PATH, {
  title: "Sports Card Restoration: Vintage & Modern | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you fix whitening or chipped corners on a sports card?",
    a: "No. Whitening and silvering (including edge and corner whitening), corner dings and corner wear, and edge wear and edge chipping are on our list of things we can't fix. Edge lifts and corner lifts that aren't wear can be worked on.",
  },
  {
    q: "Do you restore vintage baseball cards?",
    a: "Yes. We work on vintage and modern cards: baseball, basketball, football, hockey and others, including wax-residue cleanup on vintage cards.",
  },
  {
    q: "Will PSA or another grader know my card was restored?",
    a: "It might. There is always a risk that a grader detects the work or returns the card as altered. Graders can treat pressing and some other treatments as alteration, and each one decides under its own rules. We add no material and only work with what's already on the card.",
  },
  {
    q: "Can you guarantee a grade?",
    a: "No, and nobody honestly can. We restore to the best of our ability and give your card its best shot, but grading outcomes are never guaranteed.",
  },
  {
    q: "Can you restore a sports card that's already in a slab?",
    a: "Yes. Add slab cracking at checkout ($7 per card) and sign a separate Slab Removal Authorization for each slab. Cracked slabs come back raw in Card Savers, ready to resubmit.",
  },
];

export default function SportsCardRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Sports Card Restoration"
      title="Sports Card Restoration: Baseball, Vintage and Modern"
      headline="Sports Card Restoration: Baseball, Vintage and Modern Cards"
      description={DESCRIPTION}
      lead="Sports card restoration is careful, hands-on work that improves a baseball, basketball, football or hockey card's condition without adding anything to it. It can reduce a crease, push out a dent or clean grime off a surface. It can't undo wear, and it carries real grading risk. This guide covers both."
      photos={[
        { src: mantlePair, alt: "A cracked Mickey Mantle card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
        { src: mantleDetail, alt: "A close-up of the cracking across the Mickey Mantle card's cap, face and jersey", caption: "Mickey Mantle, before restoration" },
        { src: messi, alt: "A Lionel Messi card after restoration, in a Beckett slab, held over a steel bench", caption: "Lionel Messi, after restoration" },
        { src: brady, alt: "A 2000 Bowman Tom Brady rookie card after restoration, in a PSA slab, held in black gloves", caption: "Tom Brady, after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>What sports card restoration can fix</h2>
      <p>The Card Doc works on sports cards of all kinds, vintage and modern, including chrome cards (Topps Chrome, Panini) and metal cards (Metal Universe). On sports cards, this is what we can work on:</p>
      <ul>
        <li>Edge lifts and corner lifts (not wear)</li>
        <li>Dents and dimples</li>
        <li>Creases</li>
        <li>Surface dirt, fingerprints, film and residue, cleaned off or improved</li>
        <li>Minor stains, only if the stain is on the surface</li>
        <li>Minor bends, reduced with humidity work</li>
        <li>Water damage and warping</li>
      </ul>
      <p>On vintage cards, that includes wax-residue cleanup.</p>

      <h2>What it can&apos;t fix</h2>
      <p>Some damage is permanent because material is gone or the problem came from the factory. On sports cards, restoration can&apos;t fix:</p>
      <ul>
        <li>Whitening and silvering, including edge and corner whitening</li>
        <li>Centering or off-centering</li>
        <li>Corner dings and corner wear</li>
        <li>Edge wear and edge chipping</li>
        <li>Chrome-surface damage: roller lines, deep scratches and indentations</li>
        <li>Deep scratches</li>
        <li>Most factory defects</li>
      </ul>
      <p>The difference between a lift and wear matters. A lifted corner can be worked on. A worn, dinged or whitened corner can&apos;t, because restoration can&apos;t put back paper, ink or foil that has worn away. The full list is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>Baseball card restoration: the Mantle</h2>
      <p>The Mickey Mantle shown here came in with cracking across the face, cap and jersey. After restoration the cracking is reduced, but fine lines are still visible up close. Restoration reduces damage. It doesn&apos;t erase a card&apos;s history.</p>
      <p>Every card responds differently. Results vary, and restoration is never risk-free.</p>

      <h2>How the work is done</h2>
      <p>Methods are chosen card by card, and not every card needs every one: surface cleaning, crease reduction, controlled humidity treatment, precision heat pressing and precision tool work. A card goes through gentle rounds of humidity, tool work, pressing and resting in clamps, and several rounds are normal. Every restoration finishes with full prep.</p>
      <p>We never recolor or repaint, apply adhesives, or add or replace material.</p>

      <h2>Restoration and grading</h2>
      <p>If you plan to grade the card, know this going in:</p>
      <ul>
        <li><strong>Graders decide under their own rules.</strong> Grading companies can treat pressing and some other treatments as alteration. There is always a risk that a grader detects the work or returns the card as altered.</li>
        <li><strong>No grade is guaranteed.</strong> Nobody can honestly promise a PSA 10 or any specific grade.</li>
        <li><strong>Restoration can make things worse.</strong> Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</li>
        <li><strong>You submit it yourself.</strong> We ship your card back, and you send it to PSA, BGS, CGC or any grader you choose.</li>
      </ul>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>Restoration or prep?</h2>
      <p>Prep is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. If your card only needs a clean, <Link href="/prep">PSA prep</Link> is the right service. If a card booked for restoration only needs a clean, we downgrade it to Prep so you don&apos;t overpay. Not sure? Book prep and add the note &quot;review all for restoration,&quot; and we&apos;ll contact you about any good restoration candidates.</p>

      <h2>Getting started</h2>
      <p>Before you spend anything, DM photos of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read, free. Pricing is based on the card&apos;s declared value and the tier&apos;s turnaround, never on how damaged it is. We accept orders from the US and Puerto Rico.</p>
      <p>For Pokémon and other TCG cards too, read the full <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
    </GuidePage>
  );
}
