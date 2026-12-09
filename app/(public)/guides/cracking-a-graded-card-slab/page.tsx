import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import charizardPsa from "@/public/home/charizard-psa.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";

/**
 * Facts on this page come from the code and the Terms, not from memory:
 * $7 per card (SLAB_FEE_CENTS in lib/legal/agreements-v1.ts, the restoration
 * checkout's 700, prep's prep_slab_crack_price_cents default), one signed
 * Slab Removal Authorization per slab (components/checkout/
 * slab-authorization-dialog.tsx), risks from Terms v1.1 Section 7, and PSA's
 * Review as PSA's own FAQ describes it (psacard.com/faq).
 */

const PATH = "/guides/cracking-a-graded-card-slab";
const DESCRIPTION =
  "Thinking of cracking a PSA slab to restore or resubmit? The real risks, the $7 slab cracking service, the signed authorization and the alternatives.";

export const metadata: Metadata = withOg(PATH, {
  title: "Slab Cracking Service: Should You Crack Your PSA Slab? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charizardPsa,
  alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "How much is your slab cracking service?",
    a: "$7 per card, added at checkout on a restoration or PSA Prep order. Each slab needs its own signed Slab Removal Authorization naming the card. If you don't sign, that slab isn't opened and the $7 comes off.",
  },
  {
    q: "Should I crack my PSA slab and resubmit it?",
    a: "Only if you're ready to give up the current grade. Opening the slab ends that holder's certification, the card can be damaged in the process, and a new grade can come back higher, the same or lower. If you just disagree with a PSA grade, look at PSA's paid Review service first.",
  },
  {
    q: "Can my card be damaged when the slab is opened?",
    a: "Yes. The holder can shatter, and tools, debris and holder edges can scratch, dent, crease or chip the card, even by accident. You sign for these risks card by card.",
  },
  {
    q: "Will a grader accept a card that was restored after cracking?",
    a: "Each grader decides under its own rules. There is always a risk, low but not zero, that the work is detected or the card comes back altered.",
  },
];

export default function CrackingASlabGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Cracking a Slab"
      title="Cracking a Graded Card Slab: Should You?"
      headline="Slab Cracking: Should You Crack Your PSA Slab to Restore or Resubmit?"
      description={DESCRIPTION}
      lead="Slab cracking means opening a graded holder to get the raw card out. People do it to restore a card and grade it again, to try for a better grade, or to hold the card itself. It also ends that holder's certification and puts the card at risk. Here is what to weigh before you crack one."
      photos={[
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>Why people crack a slab</h2>
      <ul>
        <li><strong>Restore, then resubmit.</strong> A card graded with a dent, a crease, a lifted corner or grime on the surface is sealed in with that damage. The only way to work on it is to take it out.</li>
        <li><strong>Hoping for a better grade.</strong> Some collectors think a card was graded too low and want another try. Crack and resubmit, and the card goes back as a new submission. The new grade can come back higher, the same or lower.</li>
        <li><strong>Display.</strong> Some people simply want the card raw, for a binder, a frame or a different holder.</li>
      </ul>

      <h2>The real risks</h2>
      <p>Section 7 of our <Link href="/terms">Terms of Service</Link>, quoted in full in the Slab Removal Authorization you sign, spells out what can go wrong. In plain words:</p>
      <ul>
        <li><strong>The holder can break.</strong> Opening it can fracture, splinter or shatter the plastic.</li>
        <li><strong>The card can be hurt.</strong> Tools, pressure, debris and holder edges can scratch, dent, tear, bend, crease or chip the card, including by accident.</li>
        <li><strong>Some holders are trouble.</strong> A holder can be tight, damaged, resealed or irregular, and that may not show until opening starts.</li>
        <li><strong>The certification ends.</strong> Breaking the seal ends the holder&apos;s certification. The old grade may stay in the grader&apos;s records, but it is not a grade for the raw card.</li>
        <li><strong>The holder may not come back.</strong> We don&apos;t promise to return the holder, its pieces, the label or inserts unless we agree to it in writing and it&apos;s possible.</li>
      </ul>
      <p>The card can be partly or completely destroyed and lose much of its value. A $7 fee is not insurance.</p>

      <h2>Restoring a card that came out of a slab</h2>
      <p>If the card is being restored, the grading question doesn&apos;t end when the slab opens. Graders decide for themselves what counts as altered, restored or acceptable, under their own rules, for any work done after the card leaves the holder. There is always a risk, low but not zero, that the work is detected or the card comes back altered. Nobody can honestly give you odds or promise a grade.</p>
      <p>If a card&apos;s graded status matters more to you than how it looks, leave it in the slab. If a restored card does come back altered, the fallback is to crack it out and sell it raw. See the <Link href="/guides/card-restoration">card restoration guide</Link> for what restoration can and can&apos;t fix.</p>

      <h2>How slab cracking works at The Card Doc</h2>
      <ol>
        <li><strong>Add it per card.</strong> On a restoration or PSA Prep order, choose slab cracking for each slabbed card. It&apos;s $7 per card.</li>
        <li><strong>Sign for that card.</strong> Choosing it opens the Slab Removal Authorization for that card. It names the card, shows Section 7 in full, and you sign it with a checkbox and your typed full legal name. Close it without signing and the slab comes off the order, along with its $7.</li>
        <li><strong>Nothing opens before you sign.</strong> No slab is opened until every required authorization for the order is in place. You get a signed PDF by email.</li>
        <li><strong>Back to you raw.</strong> Cracked slabs come back raw in Card Savers, ready to resubmit. We don&apos;t submit cards to PSA or any other grader for you.</li>
      </ol>
      <p>Read the full text before you order: <Link href="/agreements/slab-removal">Slab Removal Authorization</Link>.</p>

      <h2>Alternatives to cracking</h2>
      <ul>
        <li><strong>Keep it slabbed.</strong> Leaving a card in its holder is always an option, and often the right one.</li>
        <li><strong>Ask PSA for a Review.</strong> If you think a PSA grade is wrong, PSA offers Review, a paid resubmission you choose as the Submission Type in its Online Submission Center. PSA says you are responsible for the full grading fee and shipping. See <a href="https://www.psacard.com/faq" target="_blank" rel="noopener noreferrer">PSA&apos;s FAQ</a>. Other graders set their own options, so check with yours.</li>
        <li><strong>Get a read first.</strong> Book <Link href="/prep">PSA prep</Link> with a &quot;review&quot; note: for slabbed cards, we assess grade-bump potential without cracking the slab. Or DM photos to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for a free, honest read before you spend anything.</li>
      </ul>
    </GuidePage>
  );
}
