import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import charizardPsa from "@/public/home/charizard-psa.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/psa-grade-lower-than-expected";
const DESCRIPTION =
  "PSA grade lower than expected? Your honest options: PSA's Review service, keeping or selling the card, cracking and resubmitting, restoration, and better prep next time.";

/** PSA's own pages, cited in the article (checked December 2026). */
const PSA_REVIEW = "https://www.psacard.com/services/tradingcardgrading/review";
const PSA_FAQ = "https://www.psacard.com/support/faq";

export const metadata: Metadata = withOg(PATH, {
  title: "PSA Grade Lower Than Expected? Your Options | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charizardPsa,
  alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can PSA lower my grade if I send it for Review?",
    a: "PSA's Review page says there's no risk of losing your original labeling and grade if your card doesn't upgrade, and the certification number stays the same. Rules can change, so check PSA's current terms before you submit.",
  },
  {
    q: "How much does PSA's Review service cost?",
    a: "PSA's FAQ says Review is a paid service: you pay the full grading fee plus shipping, and you pick Review as the submission type in PSA's Online Submission Center. Check PSA's current fees before you send anything.",
  },
  {
    q: "Should I crack my card and resubmit it?",
    a: "Only if you accept the risks. PSA's FAQ says the certification is void once a card leaves its holder, the card can be damaged coming out, you pay to grade it again, and the new grade can come back the same or lower.",
  },
  {
    q: "Will prep or restoration get me a higher grade?",
    a: "No one can promise that. Graders make their own call, so no grade is ever guaranteed. Prep aims to keep fingerprints, oils, dirt and grime from being the reason a card falls short.",
  },
];

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export default function PsaGradeLowerGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="PSA Grade Lower Than Expected"
      title="PSA Grade Lower Than Expected? Your Options"
      headline="PSA Grade Lower Than Expected? Review, Resubmit or Keep It"
      description={DESCRIPTION}
      lead="A grade that comes back lower than you hoped stings, especially after the fees and the wait. You have a few real options, and each one has trade-offs. Here's what they are, what PSA's own pages say about them, and what to change before your next submission."
      photos={[
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>First, look at why</h2>
      <p>Before you spend more money, look at the card through the slab under bright, angled light. Graders judge centering, corners, edges and surface, and <Ext href={PSA_FAQ}>PSA&apos;s FAQ</Ext> says at least two professional graders must agree on a grade. If you can spot the problem, like a soft corner, a print line, off-center borders or a mark on the surface, the grade may be fair. If you honestly can&apos;t find it, the options below are worth weighing.</p>

      <h2>Option 1: Ask PSA to review it</h2>
      <p>PSA offers a Review service for cards it has already graded. According to <Ext href={PSA_REVIEW}>PSA&apos;s Review page</Ext>:</p>
      <ul>
        <li>Cards must be sent in their current PSA holders.</li>
        <li>If the card doesn&apos;t upgrade, there&apos;s no risk of losing the original label and grade.</li>
        <li>The certification number stays the same.</li>
      </ul>
      <p><Ext href={PSA_FAQ}>PSA&apos;s FAQ</Ext> adds the rules that cost you money and time:</p>
      <ul>
        <li><strong>It&apos;s paid.</strong> You pay the full grading fee plus shipping.</li>
        <li><strong>How to send it.</strong> You choose &quot;Review&quot; as the submission type in PSA&apos;s Online Submission Center.</li>
        <li><strong>Where it&apos;s offered.</strong> Review, Crossover and Reholder are only available through Classic Submission, not Assisted Submission or the PSA app.</li>
      </ul>
      <p>Review makes sense when you believe a card was misjudged. It doesn&apos;t change anything about the card: the same card goes back to the grader. PSA&apos;s fees and rules change, so check its current pages before you send anything.</p>

      <h2>Option 2: Keep it or sell it as is</h2>
      <p>Doing nothing is free. If the card is a keeper, the number on the label may matter less than it felt like on the day you saw it. If you&apos;d rather sell, a graded card is simple to sell: the buyer knows exactly what they&apos;re getting. Before you spend more, compare recent sales at the grade you got with the total cost of trying again, including fees, shipping and weeks of waiting.</p>

      <h2>Option 3: Crack it and resubmit</h2>
      <p>Some collectors take the card out of the slab and send it in raw again, hoping for a different result. Know the risks first:</p>
      <ul>
        <li><strong>The grade is gone.</strong> <Ext href={PSA_FAQ}>PSA&apos;s FAQ</Ext> says that once an item is taken out of its holder, the certification becomes null and void.</li>
        <li><strong>The card can be damaged.</strong> Opening a slab can scratch the surface or ding a corner or edge, which is the opposite of what you want.</li>
        <li><strong>No second grade is promised.</strong> You pay full grading again and wait again, and the new grade can come back the same or lower.</li>
      </ul>
      <p>If you&apos;re thinking about it, read our guide to <Link href="/guides/cracking-a-graded-card-slab">cracking a graded card slab</Link> before you try.</p>

      <h2>Option 4: Restoration</h2>
      <p>If the grade came down because of a crease, a dent or dirt, restoration can improve how the card looks. Go in with clear eyes:</p>
      <ul>
        <li><strong>Graders decide what counts as altered.</strong> <Ext href={PSA_FAQ}>PSA&apos;s FAQ</Ext> lists trimming, restoration, recoloration, altered stock and cleaning among the reasons it returns a card without a grade, and the full grading price is still charged. There is always a risk, low but not zero, that a grader detects restoration or returns a card as altered.</li>
        <li><strong>Disclose it when you sell.</strong> If a card has been restored, tell the buyer.</li>
      </ul>
      <p>Read more in our guide to <Link href="/guides/psa-altered-cards">altered cards at PSA</Link>, and see what restoration involves in the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>

      <h2>What to do differently next time</h2>
      <p>Some grades are lost before the card ever ships. Surface is one of the things graders judge, and fingerprints, skin oils, dust, dirt and grime on a card&apos;s surface can all count against the final grade. Under a grader&apos;s light and magnification, a print you can&apos;t see at your desk can show up clearly.</p>
      <ul>
        <li><strong>Handle cards by the edges</strong>, and keep them sleeved between pulls and shipping.</li>
        <li><strong>Look before you pay.</strong> Check every card under bright, angled light. If you find damage, it&apos;s cheaper to know now than after the grading fee.</li>
        <li><strong>Prep before you submit.</strong> The Card Doc surface-cleans and inspects each card so it&apos;s submission-ready for PSA, BGS or CGC, then returns it in a fresh penny sleeve and Card Saver. You submit it yourself.</li>
      </ul>
      <p>Graders make their own call, so no grade is ever guaranteed. What prep aims to do is keep fingerprints, oils, dirt and grime from being the reason a card falls short. Read <Link href="/guides/why-prep-cards-before-psa-grading">why prep cards before PSA grading</Link>, or see pricing on the <Link href="/prep">PSA prep page</Link>.</p>
    </GuidePage>
  );
}
