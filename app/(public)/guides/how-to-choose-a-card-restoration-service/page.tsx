import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import mantleDetailBefore from "@/public/about/mantle-detail-before.jpg";
import mantleInHand from "@/public/about/mantle-in-hand.jpg";

const PATH = "/guides/how-to-choose-a-card-restoration-service";
const DESCRIPTION =
  "How to choose a card restoration service: the questions to ask any restorer before you ship a card, and the red flags that should stop you.";

export const metadata: Metadata = withOg(PATH, {
  title: "How to Choose a Card Restoration Service | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantleInHand,
  alt: "A Mickey Mantle baseball card after restoration, held in a blue nitrile glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "What is the best card restoration service?",
    a: "The best one for your card is the one that answers the hard questions clearly and in writing: what it adds to a card, what happens if a card can't be improved, how cards are insured, and what it says about grading. Be wary of any service that promises undetectable work or a guaranteed grade.",
  },
  {
    q: "Can a restorer guarantee PSA won't detect the work?",
    a: "No. Graders decide for themselves what counts as restored or altered, and their rules can change. Anyone promising undetectable work is promising something that isn't theirs to promise.",
  },
  {
    q: "Should I send photos before I choose a restorer?",
    a: "Yes, if the restorer offers a photo review. The front, the back and close-ups of the damage in good light are usually enough for an honest first read. Photos can miss defects, so the final call comes when the card is inspected in hand.",
  },
  {
    q: "Does The Card Doc insure cards while it has them?",
    a: "No. The Card Doc does not currently insure customer cards while they are in its possession. Optional shipping insurance is available at checkout, and the details are in the Terms of Service.",
  },
];

export default function ChooseRestorationServiceGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="How to Choose a Restoration Service"
      title="How to Choose a Card Restoration Service"
      headline="How to Choose a Card Restoration Service: A Buyer's Checklist"
      description={DESCRIPTION}
      lead="Sending a card to a restorer means handing over something you may not be able to replace. This checklist covers the questions worth asking any restoration service before you ship, and the red flags that should stop you. At the end, you'll see how The Card Doc answers the same questions."
      photos={[
        { src: mantleDetailBefore, alt: "Close-up of a Mickey Mantle card before restoration, with cracks across the cap, face and jersey", caption: "Mickey Mantle, before restoration" },
        { src: mantleInHand, alt: "A Mickey Mantle baseball card after restoration, held in a blue nitrile glove", caption: "Mickey Mantle, after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration tiers"
    >
      <h2>Why the choice matters</h2>
      <p>Restoration is hands-on work on a physical card. Done well, it can reduce a crease, push out a dent or lift grime off a surface. Done badly, it can leave a card worse than it arrived, or get it flagged when it&apos;s graded. Most of what separates a careful restorer from a risky one is visible before you pay, as long as you ask.</p>

      <h2>Questions to ask any restorer</h2>
      <ol>
        <li><strong>What do you add to the card?</strong> Ask directly whether they use paint, recoloring, ink, adhesives, fillers or replacement card stock. Adding material is a different kind of work from cleaning, pressing and reshaping what&apos;s already there. Get the answer in writing.</li>
        <li><strong>Do you explain your methods?</strong> You don&apos;t need trade secrets, but you should know the general techniques that will touch your card, such as cleaning, humidity, pressing and tool work. A restorer who won&apos;t say is asking for blind trust.</li>
        <li><strong>Is my card insured, and when?</strong> There are three separate stretches: shipping in, time in the shop, and shipping back. Ask about each one. A shop without coverage for cards in its possession isn&apos;t automatically a bad choice, but you should know before you ship and decide whether to buy shipping insurance.</li>
        <li><strong>What happens if my card can&apos;t be improved?</strong> Some damage can&apos;t be fixed. Ask whether cards are inspected before work starts, whether the service fee comes back if the answer is no, and what happens if work has started and the result disappoints you.</li>
        <li><strong>Are your terms written down?</strong> Pricing, refunds, cancellation, risk and liability belong in written terms you can read before paying, not scattered across direct messages.</li>
        <li><strong>Will you photograph my card?</strong> Ask whether they take photos when the card arrives and when the work is done. Either way, take your own dated photos of the front, back, corners and edges before you ship.</li>
        <li><strong>What is the turnaround, and when does it start?</strong> Ask whether the clock starts at order, delivery or check-in, whether shipping time is included, and whether the number is an estimate or a promise.</li>
        <li><strong>How do you talk about grading?</strong> This is the most telling question. Graders such as PSA, BGS and CGC decide for themselves what counts as restored or altered. An honest restorer tells you that detection is possible and that no grade is guaranteed.</li>
      </ol>

      <h2>Red flags</h2>
      <ul>
        <li>Promises that the work is &ldquo;undetectable&rdquo; or &ldquo;grader-proof.&rdquo;</li>
        <li>A guaranteed grade, a guaranteed PSA 10 or a guaranteed increase in value.</li>
        <li>Vague answers about what goes onto the card, or refusal to say.</li>
        <li>No written terms, or terms that only exist in a chat thread.</li>
        <li>Claims of insurance with no written details on who is covered, for what, and when.</li>
        <li>Before-and-after photos that don&apos;t clearly show the same card, or that aren&apos;t the restorer&apos;s own work.</li>
        <li>No way to ask questions or send photos before you pay.</li>
      </ul>
      <p>None of these prove a restorer is dishonest. Together, they tell you how much you&apos;re being asked to take on faith.</p>

      <h2>How The Card Doc answers these</h2>
      <p>The Card Doc is a mail-in restoration and grading-prep shop in Ridgewood, New Jersey. Here are our answers to the same checklist, taken from our <Link href="/faq">FAQ</Link>, <Link href="/how-it-works">How It Works</Link> and <Link href="/terms">Terms of Service</Link>.</p>
      <ul>
        <li><strong>What we add:</strong> nothing. We never recolor or repaint, apply adhesives, or add or replace material.</li>
        <li><strong>Our methods:</strong> surface cleaning, crease reduction, controlled humidity treatment, precision heat pressing and precision tool work, chosen card by card. Not every card needs every one.</li>
        <li><strong>Insurance:</strong> we do not currently insure customer cards while they are in our possession. Optional shipping insurance is available at checkout.</li>
        <li><strong>Cards we can&apos;t improve:</strong> every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched, and you cover shipping both ways. If a card only needs a clean, we downgrade it to Prep. Once cleaning has started, the service fee is generally non-refundable.</li>
        <li><strong>Written terms:</strong> our <Link href="/terms">Terms of Service</Link> are public, and you sign them at checkout.</li>
        <li><strong>Photos:</strong> when we open your package, we log every card and take &ldquo;before&rdquo; photos. Our Terms don&apos;t promise before-and-after photos of every card, so keep your own too.</li>
        <li><strong>Turnaround:</strong> estimates start when your order reaches Cards Received (or on arrival for Fast Pass) and don&apos;t include shipping time. They are estimates, not deadlines.</li>
        <li><strong>Grading:</strong> there is always a risk, low but not zero, that a grader detects restoration or returns a card as altered. We never guarantee a grade. We don&apos;t submit cards to graders for you; they come back in a fresh penny sleeve and Card Saver for you to submit yourself.</li>
        <li><strong>Asking first:</strong> DM photos of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for a free, honest read before you spend anything.</li>
      </ul>
      <p>For what restoration can and can&apos;t fix, read the <Link href="/guides/card-restoration">card restoration guide</Link>. When you&apos;re ready, see current tiers and availability on the <Link href="/tier-selection">card restoration page</Link>.</p>
    </GuidePage>
  );
}
