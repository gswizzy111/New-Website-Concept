import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/how-to-prep-cards-for-psa-grading";
const DESCRIPTION =
  "How to prep cards for PSA grading: safe handling, conservative cleaning, sleeving and packing, plus when a prep service makes sense.";

export const metadata: Metadata = withOg(PATH, {
  title: "How to Prep Cards for PSA Grading | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
});

const FAQ: GuideFaq[] = [
  {
    q: "What's the difference between prep and restoration?",
    a: "Prep is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. Restoration is hands-on work on the card's condition, such as dents, creases, lifts and dirt. Prep is about grading; restoration is about improving the card itself.",
  },
  {
    q: "Does prep guarantee a better grade?",
    a: "No. Graders make their own call, so no grade is ever guaranteed. Prep makes a card submission-ready. It doesn't change its physical condition.",
  },
  {
    q: "Do you submit my cards to PSA for me?",
    a: "No. Cards come back to you in a fresh penny sleeve and Card Saver, and you submit to PSA, BGS, CGC or any grader yourself.",
  },
  {
    q: "What if you find damage while prepping my card?",
    a: "We'll let you know, and you decide whether to add restoration. We never do extra work without asking you first.",
  },
  {
    q: "Is prep included with restoration?",
    a: "Yes. Every restoration order is prepped as part of the service. Prep is also available as its own service.",
  },
  {
    q: "How should I pack cards to send in for prep?",
    a: "Put each card in a penny sleeve, then a Card Saver 1 or toploader. Sandwich the holders between two pieces of rigid cardboard, wrap them in bubble wrap, and seal them in a padded mailer or small box so nothing shifts. Orders are accepted from the US and Puerto Rico only.",
  },
];

export default function PsaPrepGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="How to Prep Cards for PSA"
      title="How to Prep Cards for PSA Grading"
      headline="How to Prep Cards for PSA Grading"
      description={DESCRIPTION}
      lead="Grading prep is what you do to a card before it goes to PSA, BGS or CGC: clean what can safely be cleaned, inspect it closely, and pack it so it arrives the way it left. It won't change the card's condition, and no prep can guarantee a grade. But dirt or a fingerprint is easy to fix before submission and frustrating to see in a slab afterward."
      photos={[
        { src: prepBulbasaur, alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>What prep is (and isn&apos;t)</h2>
      <p>Prep is a surface clean and a full inspection that gets a card submission-ready. It is not restoration. It does not touch creases, edges and corners, or dents, and it does nothing restorative. If a card has physical damage, prep won&apos;t change that.</p>
      <p>Graders decide for themselves what treatment is acceptable. No one can promise how a grader will see a given card, and &ldquo;grade-ready&rdquo; is never a guarantee of a grade.</p>

      <h2>Before you start: handle cards safely</h2>
      <p>Careful handling matters as much as cleaning. A few habits go a long way:</p>
      <ul>
        <li><strong>Work clean.</strong> Wash and dry your hands, or wear nitrile gloves, so you don&apos;t add oils and fingerprints.</li>
        <li><strong>Hold cards by the edges.</strong> Keep your fingers off the surface, especially on holo and chrome cards.</li>
        <li><strong>Use a clean, soft, flat surface.</strong> A microfiber cloth on a clear table is enough. Keep drinks and food away.</li>
        <li><strong>Use good light.</strong> Bright, angled light shows fingerprints, dust and film you&apos;ll miss under a ceiling bulb. Magnification helps.</li>
      </ul>

      <h2>Inspect the card</h2>
      <p>Look at the front and back under that light, tilting the card to catch the surface. Check the corners, all four edges, and the surface for print lines, scratches, dents and creases. This tells you whether the card is worth submitting, and whether it&apos;s a prep job or a restoration question.</p>
      <p>Take dated photos of the front, back, corners and edges for your records.</p>

      <h2>Cleaning: keep it conservative</h2>
      <p>The goal is to remove loose dust and light smudges, nothing more.</p>
      <ul>
        <li><strong>Start dry.</strong> A gentle pass with a clean microfiber cloth handles most dust and light fingerprints.</li>
        <li><strong>No household products.</strong> Glass cleaner, alcohol, water, saliva, erasers and paper towels can damage card surfaces, coatings and foil, and some leave marks of their own.</li>
        <li><strong>Don&apos;t scrub or press hard.</strong> Pressure can scratch a surface or dent the card.</li>
        <li><strong>Don&apos;t try to fix damage.</strong> Pressing out a crease, flattening a bend or working a corner is restoration, and doing it at home without the right tools can make the card worse.</li>
        <li><strong>Stop when it won&apos;t come off.</strong> Stubborn residue, film or wax is a sign to stop, not to push harder.</li>
      </ul>

      <h2>Sleeve and pack it</h2>
      <p>Once the card is clean, protect it right away:</p>
      <ol>
        <li>Slide it into a fresh <strong>penny sleeve</strong>, top edge first, without catching the corners.</li>
        <li>Place the sleeved card in a <strong>semi-rigid holder</strong> such as a Card Saver 1. Check your grader&apos;s current submission guide for the holders it accepts.</li>
        <li>To ship, sandwich the holders between two pieces of rigid cardboard, wrap in bubble wrap, and seal inside a padded mailer or small box so nothing shifts.</li>
      </ol>

      <h2>When to use a prep service</h2>
      <p>DIY prep works for many cards. A prep service makes sense when:</p>
      <ul>
        <li><strong>The card is valuable</strong> and you don&apos;t want to risk handling it yourself.</li>
        <li><strong>There&apos;s residue a dry wipe won&apos;t remove.</strong></li>
        <li><strong>You&apos;re submitting a stack</strong> and want every card cleaned and inspected the same way.</li>
        <li><strong>You want a second opinion first.</strong> The Card Doc offers an optional Pre-Grade Assessment add-on: we assess each card and give you an estimated grade before you submit, so you know what to expect.</li>
        <li><strong>The card is slabbed</strong> and you want to resubmit. A Slab Crack add-on removes the card from its holder. You sign a separate Slab Removal Authorization for each slab, because opening a slab ends that holder&apos;s certification and carries its own risk to the card.</li>
      </ul>

      <h2>How The Card Doc&apos;s prep service works</h2>
      <p>The Card Doc surface-cleans and preps cards so they&apos;re submission-ready for PSA, BGS or CGC. Each card is cleaned and inspected, then returned in a fresh penny sleeve and Card Saver.</p>
      <ul>
        <li><strong>Pricing is per card, based on declared value.</strong> Cards under $1,500 have a flat per-card price; cards $1,500 and over are 2% of declared value. Orders of 10 or more cards get 10% off the per-card prep fee, and 20 or more get 15% off. Add-ons and shipping aren&apos;t discounted.</li>
        <li><strong>We don&apos;t submit for you.</strong> Your cards come back to you and you submit to PSA, BGS, CGC or any grader yourself.</li>
        <li><strong>No surprise work.</strong> If we find damage while prepping, we let you know and you decide whether to add restoration. We never do extra work without asking first.</li>
        <li><strong>Not sure if you need more than prep?</strong> Book prep and add a note saying &ldquo;review all for restoration.&rdquo; We&apos;ll evaluate every card when it arrives and contact you about any good restoration candidates.</li>
        <li>Prep is available to customers in the US and Puerto Rico.</li>
      </ul>
      <p>Graders make their own call, so no grade is ever guaranteed. What prep aims to do is keep dirt and residue from being the reason a card falls short.</p>
      <p>Ready to send cards in? See pricing and order on the <Link href="/prep">PSA prep page</Link>. Card has a crease or dent? Read the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
    </GuidePage>
  );
}
