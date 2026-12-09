import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import gyaradosProcessBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosProcessAfter from "@/public/home/gyarados-process-after.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/card-scratches";
const DESCRIPTION =
  "Can scratches be removed from a card? Deep scratches can't be fixed. Restoration can reduce scuffs and scratches, and holo polishing is on the TCG list.";

export const metadata: Metadata = withOg(PATH, {
  title: "Can Scratches Be Removed from a Card? Holo & Surface | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: gyaradosProcessAfter,
  alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can deep scratches be removed?",
    a: "No. Deep scratches are on The Card Doc's can't-fix list for both sports cards and TCG cards.",
  },
  {
    q: "Can you fix roller lines on chrome cards?",
    a: "No. Chrome-surface damage, including roller lines, deep scratches and indentations, is on the can't-fix list for sports cards.",
  },
  {
    q: "Do you polish holo cards?",
    a: "Yes. Holo polishing is on the TCG list of things The Card Doc can work on. Methods are chosen card by card, and pricing is based on the card's declared value and the tier's turnaround, never on how damaged it is.",
  },
  {
    q: "Will a grader know a scratch was worked on?",
    a: "There is always a risk that a grader detects restoration or returns a card as altered. Each grader decides what counts as altered under its own rules, and no grade is ever guaranteed.",
  },
];

export default function CardScratchesGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Card Scratches"
      title="Can Scratches Be Removed from a Card?"
      headline="Can Scratches Be Removed from a Card? Surface and Holo Scratches"
      description={DESCRIPTION}
      lead="It depends on how deep they are. Deep scratches are on The Card Doc's can't-fix list for sports cards and TCG cards. Restoration can reduce scuffs and scratches that aren't deep, and on TCG cards holo polishing is on the list of things we can work on. Reduce is the honest word: results vary card by card."
      photos={[
        {
          src: gyaradosProcessBefore,
          alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo",
          caption: "Gold Star Gyarados, before: creased along the top, dull across the holo",
        },
        {
          src: gyaradosProcessAfter,
          alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
          caption: "The same card after restoration",
        },
        {
          src: prepMicroscope,
          alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep",
        },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>What the lists say about scratches</h2>
      <p>The <Link href="/what-we-can-fix">What We Can Fix</Link> page splits scratches by depth and by card type:</p>
      <ul>
        <li><strong>TCG cards</strong> (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others): holo polishing is on the can list. Deep scratching is on the can&apos;t list.</li>
        <li><strong>Sports cards:</strong> deep scratches are on the can&apos;t list, and so is chrome-surface damage: roller lines, deep scratches and indentations.</li>
      </ul>
      <p>Restoration works with what is already on the card. It can&apos;t put back paper, ink or foil that has worn away. The Card Doc never recolors or repaints a card, and never adds or replaces material, so a deep scratch can&apos;t be filled in or painted over.</p>

      <h2>Holo scratches and dull holos</h2>
      <p>Holo and chrome cards show every fingerprint under a grader&apos;s light. On TCG cards, holo polishing is one of the things The Card Doc can work on, alongside surface cleaning. On the Gold Star Gyarados shown here, the holo was dull before restoration and bright after.</p>
      <p>Holo lifting and blistering are on the TCG list too. They&apos;re a different problem from scratches, but worth mentioning if your holo has more than one thing going on.</p>
      <p>Chrome sports cards are a different case. Chrome-surface damage, including roller lines, deep scratches and indentations, is on the can&apos;t-fix list.</p>

      <h2>Deep or not deep?</h2>
      <p>Where a scratch falls is a call made card by card. Before you spend anything, DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read. It&apos;s free.</p>
      <p>Every card is also inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways).</p>

      <h2>When prep is enough</h2>
      <p>Not every mark is a scratch. Haze and residue from storage and handling dull the surface and can look like wear. If what&apos;s on the card is fingerprints, film or residue, a surface clean may be all it needs, and that&apos;s what <Link href="/prep">PSA prep</Link> is: a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative.</p>
      <p>If a card booked for restoration only needs a clean, we downgrade it to Prep so you don&apos;t overpay. Not sure which you need? Book prep and add a note on the order saying review all for restoration. We&apos;ll evaluate every card when it arrives and contact you about any good restoration candidates.</p>

      <h2>Results and grading</h2>
      <p>Every card responds differently. Results vary, and restoration is never risk-free. Surface is one of the things graders judge, so any scratch that remains is part of what they see.</p>
      <p>Graders decide for themselves what counts as altered, each under its own rules. There is always a risk that a grader detects restoration or returns a card as altered, and nobody can honestly promise a PSA 10 or any specific grade.</p>
      <p>See the full lists on <Link href="/what-we-can-fix">What We Can Fix</Link>, read the <Link href="/guides/card-restoration">card restoration guide</Link>, or see current tiers on the <Link href="/tier-selection">card restoration page</Link>.</p>
    </GuidePage>
  );
}
