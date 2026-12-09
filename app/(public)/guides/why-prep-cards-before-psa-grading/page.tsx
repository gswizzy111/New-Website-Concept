import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/why-prep-cards-before-psa-grading";
const DESCRIPTION =
  "Why prep cards before PSA grading: fingerprints, skin oils, dust, dirt and grime on a card's surface can all count against your final grade.";

export const metadata: Metadata = withOg(PATH, {
  title: "Why Prep Cards Before PSA Grading | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: prepBulbasaur,
  alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can fingerprints and dirt really lower a grade?",
    a: "Yes. Surface is one of the things graders judge, and fingerprints, oils, dust, dirt and grime on a card's surface can all count against its final grade. Prep removes what can safely be removed before the card is graded.",
  },
  {
    q: "My card looks clean. Does it still need prep?",
    a: "Often, yes. Fingerprints, light film and fine dust are hard to see under normal light, especially on holo and chrome cards. Under bright, angled light and magnification they show up clearly, and that's how a card gets looked at when it's graded.",
  },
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
    q: "Is prep included with restoration?",
    a: "Yes. Every restoration order is prepped as part of the service. Prep is also available as its own service.",
  },
];

export default function WhyPrepGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Why Prep Before PSA"
      title="Why Prep Cards Before PSA Grading"
      headline="Why Prep Cards Before PSA Grading"
      description={DESCRIPTION}
      lead="Unless you want to send your cards in with fingerprints, oils, dirt and grime on them, prep is the step you don't skip. Everything on a card's surface goes to the grader with it, and all of it can count against your final grade."
      photos={[
        { src: prepBulbasaur, alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
      ]}
      faq={FAQ}
      datePublished="2026-12-08T22:31:43-05:00"
      dateModified="2026-12-08T22:43:26-05:00"
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>Graders judge the surface</h2>
      <p>When a card is graded, it&apos;s judged on its centering, corners, edges and surface. Prep can&apos;t move centering or rebuild a corner, but the surface is where a lot of avoidable damage to a grade happens. A grader looks at the card under bright light and magnification, and anything sitting on the surface is part of what they see.</p>

      <h2>What&apos;s on your card right now</h2>
      <p>Most cards pick up more than you&apos;d think from packs, binders, toploaders and handling. Each of these can deduct from your final grade:</p>
      <ul>
        <li><strong>Fingerprints.</strong> One touch leaves a print, and holo and chrome cards show every one of them under a grader&apos;s light.</li>
        <li><strong>Skin oils.</strong> Oils leave a smudge or film on the surface and hold on to dust.</li>
        <li><strong>Dust and debris.</strong> Specks on the surface can read as marks, and whatever is on the card goes into the slab with it.</li>
        <li><strong>Dirt and grime.</strong> Years in boxes, binders and old sleeves leave a layer you may not notice until the card is under light.</li>
        <li><strong>Residue and film.</strong> Haze and residue from storage and handling dull the surface and can look like wear.</li>
      </ul>

      <h2>A slab is permanent</h2>
      <p>Once a card is graded, that grade is on the label. If dirt or a fingerprint pulled it down, trying again usually means cracking the slab and paying to grade it again, with another wait. Fixing it before you submit is the cheap, easy moment. After the slab is sealed, it isn&apos;t.</p>

      <h2>A small step for what you&apos;re already spending</h2>
      <p>Grading fees, shipping and weeks of waiting all go into every submission. Prep makes sure the card you send is clean, inspected and ready, so dirt and residue aren&apos;t the reason it falls short. Prep also catches damage you may have missed, before you pay to grade it.</p>

      <h2>How The Card Doc&apos;s prep helps</h2>
      <p>The Card Doc surface-cleans and preps cards so they&apos;re submission-ready for PSA, BGS or CGC. Each card is cleaned and inspected, then returned in a fresh penny sleeve and Card Saver.</p>
      <ul>
        <li><strong>Pricing is per card, based on declared value.</strong> Cards under $1,500 have a flat per-card price; cards $1,500 and over are 2% of declared value. Orders of 10 or more cards get 10% off the per-card prep fee, and 20 or more get 15% off. Add-ons and shipping aren&apos;t discounted.</li>
        <li><strong>Want a second opinion first?</strong> The optional Pre-Grade Assessment add-on gives you an estimated grade for each card before you submit, so you know what to expect.</li>
        <li><strong>No surprise work.</strong> If we find damage while prepping, we let you know and you decide whether to add restoration. We never do extra work without asking first.</li>
        <li><strong>We don&apos;t submit for you.</strong> Your cards come back to you and you submit to PSA, BGS, CGC or any grader yourself.</li>
        <li>Prep is available to customers in the US and Puerto Rico.</li>
      </ul>
      <p>Graders make their own call, so no grade is ever guaranteed. What prep aims to do is keep fingerprints, oils, dirt and grime from being the reason a card falls short.</p>
      <p>Ready to send cards in? See pricing and order on the <Link href="/prep">PSA prep page</Link>. Card has a crease or dent? Read the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
    </GuidePage>
  );
}
