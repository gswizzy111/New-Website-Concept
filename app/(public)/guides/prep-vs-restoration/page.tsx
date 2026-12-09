import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";

const PATH = "/guides/prep-vs-restoration";
const DESCRIPTION =
  "Card prep vs restoration: what each service does, which one your card needs, and what to book if unsure. Prep is a surface clean; restoration fixes condition.";

export const metadata: Metadata = withOg(PATH, {
  title: "Prep vs Restoration: Which Do I Need? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Do I need restoration or just cleaning?",
    a: "If the card only has fingerprints, dust, dirt or residue on its surface, prep is the cleaning service. If it has dents, creases, lifts or other damage to its condition, that's restoration. Not sure? Book prep and add the note \"review all for restoration.\"",
  },
  {
    q: "Is prep included with restoration?",
    a: "Yes. Restoration includes prep. Every restoration order is prepped as part of the service, so you never need to add prep separately to a restoration order.",
  },
  {
    q: "What if I book restoration and my card only needs a clean?",
    a: "We downgrade it to Prep so you don't overpay.",
  },
  {
    q: "Does either service guarantee a grade?",
    a: "No. Graders make their own call, so no grade is ever guaranteed, whether a card was prepped or restored.",
  },
];

export default function PrepVsRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Prep vs Restoration"
      title="Card Prep vs Restoration: Which Do You Need?"
      headline="Card Prep vs Restoration: Which Service Do You Need?"
      description={DESCRIPTION}
      lead="Prep gets a card clean and ready to grade. Restoration works on the card's condition itself. Here's how to tell which one your card needs, and what to book if you're still not sure."
      photos={[
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep", caption: "Prep: a surface clean and full inspection" },
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Restoration: Mickey Mantle, before and after" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>What prep is</h2>
      <p>Prep is a surface clean and full inspection that gets your card submission-ready for grading, with nothing restorative. It removes what can safely be removed from the surface, like fingerprints, oils, dust and grime, before a grader sees the card.</p>
      <p>Prep does not include crease work, edge and corner work, dent removal or any restorative work. Your cards come back in a fresh penny sleeve and Card Saver, and you submit them to PSA, BGS, CGC or any grader yourself. We don&apos;t submit for you.</p>

      <h2>What restoration is</h2>
      <p>Restoration is hands-on work on the card&apos;s condition: dents, creases, lifts, dirt and more. Cards go through gentle rounds of humidity, specialized tool work, pressing, and resting in clamps to coax the card&apos;s original fibers back into place.</p>
      <p>Restoration includes prep. Every restoration finishes with full Prep, so you never need to add prep separately to a restoration order. Restoration also carries a risk that a grader treats it as an alteration and returns the card as altered or not graded. Prep is a surface clean, with nothing restorative.</p>

      <h2>Choose prep or restoration</h2>
      <p><strong>Choose prep if:</strong></p>
      <ul>
        <li>The card&apos;s only problem is on its surface: fingerprints, skin oils, dust, dirt or residue.</li>
        <li>You want it submission-ready for PSA, BGS or CGC, with nothing restorative.</li>
        <li>You&apos;re in the US or Puerto Rico. Prep is available there only.</li>
      </ul>
      <p><strong>Choose restoration if:</strong></p>
      <ul>
        <li>The card has a dent, crease, corner or edge lift, or other damage to its condition.</li>
        <li>You want the card itself improved, not just cleaned.</li>
        <li>You accept the risk that a grader treats restoration as an alteration.</li>
      </ul>

      <h2>How declared value fits in</h2>
      <p>Pick Restoration or Prep based on your card&apos;s current declared value: what it&apos;s worth right now, raw or graded, whichever it is today. Not its projected graded value, and not the PSA 10 price. You declare it when you book, and it sets your tier and price.</p>
      <ul>
        <li><strong>Prep</strong> is priced per card by declared value. Cards under $1,500 have a flat per-card price; cards $1,500 and over are 2% of declared value.</li>
        <li><strong>Restoration</strong> tiers all get the exact same care. You are only paying for turnaround speed and the card value each tier accepts.</li>
      </ul>
      <p>Pricing is never based on how damaged the card is.</p>

      <h2>Not sure? Book prep</h2>
      <p>If you can&apos;t tell whether a card needs restoration, book prep and add a note on the order (or a Post-it in the package) saying &ldquo;review all for restoration.&rdquo; We&apos;ll evaluate every card when it arrives and contact you about any good restoration candidates.</p>
      <p>Two promises cover the rest:</p>
      <ul>
        <li><strong>No unnecessary work.</strong> If a card booked for restoration only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</li>
        <li><strong>No surprise charges.</strong> If we spot fixable damage during a Prep order, we always contact you for permission before doing restoration work.</li>
      </ul>
      <p>You can also send photos first, free. Message <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram with the front, back and close-ups of any damage for an honest read before you spend anything.</p>
      <p>Graders make their own call, so no grade is ever guaranteed with either service.</p>

      <h2>Ready to book?</h2>
      <p>For a clean, submission-ready card, see pricing on the <Link href="/prep">PSA prep page</Link>. For dents, creases and lifts, see the <Link href="/tier-selection">restoration tiers</Link>. Want the details on each? Read <Link href="/guides/why-prep-cards-before-psa-grading">why prep cards before PSA grading</Link> or the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
    </GuidePage>
  );
}
