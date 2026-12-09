import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";

const PATH = "/guides/one-piece-card-restoration";
const DESCRIPTION =
  "One Piece card restoration: what it can fix (dents, lifts, light creases, dirty foils), what it can't (whitening, centering, print lines) and when prep fits better.";

export const metadata: Metadata = withOg(PATH, {
  title: "One Piece Card Restoration: What It Can and Can't Fix | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charmanderPair,
  alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can restoration fix centering on a One Piece card?",
    a: "No. Centering is set when the card is printed and cut, and it's on the list of things restoration can't fix. The same goes for print lines and other factory defects.",
  },
  {
    q: "Can you fix white specks on the corners of a One Piece card?",
    a: "No. Whitening means material is gone from the edge or corner, and restoration can't put it back. A lifted corner or edge is different: those can be worked on.",
  },
  {
    q: "My One Piece card is a fresh pull. Do I need restoration or prep?",
    a: "If nothing is bent, dented, lifted or creased, prep is usually the fit. PSA Prep is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. If a restoration card only needs a clean when it arrives, we downgrade it to Prep so you don't overpay.",
  },
  {
    q: "Will a grader know my One Piece card was restored?",
    a: "There is always a risk that a grader detects restoration or returns the card as altered. The Card Doc adds no material and only works with what's already on the card, but each grader decides what counts as altered under its own rules.",
  },
];

export default function OnePieceCardRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="One Piece Card Restoration"
      title="One Piece Card Restoration"
      headline="One Piece Card Restoration: What It Can Fix, What It Can't, and When to Prep Instead"
      description={DESCRIPTION}
      lead="One Piece card restoration starts with an honest look at what is actually wrong with the card. The One Piece Card Game is young, so most cards worth grading are recent pulls, and a lot of what keeps them from a top grade came out of the pack that way. This guide sorts out what restoration can work on, what it can't, and when prep is the better call."
      photos={[
        {
          src: prepMicroscope,
          alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep",
          caption: "Not a One Piece card: a Pokémon card's back being cleaned under a microscope during prep. The same surface work applies to any TCG card.",
        },
        {
          src: charmanderPair,
          alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
          caption: "Not a One Piece card: a Pokémon Charmander, Base Set 46/102, before and after restoration.",
        },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>Why One Piece cards are a different case</h2>
      <p>Bandai released the One Piece Card Game in English on December 2, 2022, with Romance Dawn (OP-01). Almost every One Piece card is modern, so you rarely see decades of play wear or binder dents from childhood. What collectors chase are the parallel cards, the alternate-art versions of a card, and many of those have a textured foil surface.</p>
      <p>Condition problems on One Piece cards tend to fall into two groups:</p>
      <ul>
        <li><strong>Damage after the pack:</strong> a corner bumped in a loose toploader, a dent from a rubber band, a lifted edge, fingerprints and film on a foil. This is where restoration can help.</li>
        <li><strong>Problems from the factory:</strong> off-center cuts and print lines. Collectors who grade One Piece cards often name these as the reasons a fresh pull misses a top grade. Restoration doesn&apos;t change either one.</li>
      </ul>
      <p>Knowing which group your card&apos;s problem is in saves you money before you order anything.</p>

      <h2>What restoration can work on</h2>
      <p>The Card Doc works on One Piece and other TCG cards, such as Pokémon, Magic and Yu-Gi-Oh!. On these cards, we can work on:</p>
      <ul>
        <li>Edge lifts and corner lifts</li>
        <li>Dents, dimples, dings</li>
        <li>Surface cleaning: dirt, dust, grime, fingerprints, residue</li>
        <li>Creases: light/moderate reduced or eliminated; deep only reduced</li>
        <li>Holo lifting/blistering</li>
        <li>Holo polishing</li>
        <li>Water damage/warping</li>
      </ul>
      <p>Methods are chosen card by card: surface cleaning, controlled humidity treatment, precision heat pressing and fine hand-tool work. We never recolor or repaint, apply adhesives, or add or replace material.</p>

      <h2>What it can&apos;t fix, and why that matters for One Piece</h2>
      <ul>
        <li><strong>Whitening</strong></li>
        <li>Deep scratching</li>
        <li>Centering</li>
        <li>Deep creases; creases that fully extend through the card</li>
        <li>Chipping where material is gone</li>
        <li>Print lines / factory defects, tears, delamination, fading</li>
      </ul>
      <p>Several of these line up with the most common One Piece complaints. Many One Piece cards have dark, colored borders, so a white speck at a corner or along an edge stands out, and whitening means material is gone. Centering and print lines come from the printing. Textured foil on parallels can pick up fine scratches that only show under strong, angled light, and deep scratching can&apos;t be fixed.</p>
      <p>So before you pay for restoration on a One Piece card, look at it under a bright light. If the problem is centering, print lines or whitening, restoration is the wrong service for that card. The full list, sports cards included, is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>When prep is the better fit</h2>
      <p>Plenty of One Piece cards have nothing to restore. They are clean pulls that picked up fingerprints, dust or film between the pack and the sleeve. For those, <Link href="/prep">PSA prep</Link> is the service: a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. And if you book restoration and the card only needs a clean when it arrives, we downgrade it to Prep so you don&apos;t overpay.</p>

      <h2>Grading One Piece cards</h2>
      <p>PSA, BGS and CGC all grade One Piece cards. PSA holds the largest population of graded One Piece cards, BGS gives four subgrades (centering, corners, edges and surface), and CGC is often picked as the lower-cost option. Whichever you choose:</p>
      <ul>
        <li><strong>Graders decide what counts as altered.</strong> There is always a risk that a grader detects the work or returns the card as altered. Each grader makes that call under its own rules.</li>
        <li><strong>No grade is guaranteed.</strong> Restoration can&apos;t fix centering or print lines, and those still count against the card.</li>
        <li><strong>Restoration can make things worse.</strong> Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</li>
      </ul>
      <p>If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>How to send your One Piece cards</h2>
      <p>The Card Doc is a mail-in restoration and grading-prep shop in Ridgewood, New Jersey, taking orders from the US and Puerto Rico.</p>
      <ol>
        <li><strong>Ask first, free.</strong> DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything.</li>
        <li><strong>Pick a tier.</strong> Pricing is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and the tier&apos;s turnaround, never on how damaged it is.</li>
        <li><strong>Ship it in.</strong> Penny sleeve, then a Card Saver 1 or toploader, between rigid cardboard, packed so nothing shifts.</li>
        <li><strong>Evaluation.</strong> Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways).</li>
      </ol>
      <p>Ready to send a card? See current tiers and availability on the <Link href="/tier-selection">card restoration page</Link>. For holo surfaces, creases and dents in more depth, read the <Link href="/guides/pokemon-card-restoration">Pokémon card restoration guide</Link>.</p>
      <p className="text-sm text-ink-soft">
        Sources:{" "}
        <a href="https://en.onepiece-cardgame.com/products/boosters/op01.php" target="_blank" rel="noopener noreferrer">One Piece Card Game, OP-01 Romance Dawn</a>;{" "}
        <a href="https://www.misprint.com/posts/psa-vs-bgs-vs-cgc-one-piece-cards" target="_blank" rel="noopener noreferrer">Misprint, PSA vs BGS vs CGC for One Piece cards</a>.
      </p>
    </GuidePage>
  );
}
