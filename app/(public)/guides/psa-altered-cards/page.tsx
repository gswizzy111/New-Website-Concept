import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import mantlePair from "@/public/home/mantle-pair.jpg";
import gyaradosBefore from "@/public/specimen-gyarados-before.jpg";
import gyaradosAfter from "@/public/specimen-gyarados-after.jpg";

const PATH = "/guides/psa-altered-cards";
const DESCRIPTION =
  "What PSA, CGC Cards and Beckett publish about altered cards, pressing and cleaning, with links to each policy, plus where card restoration fits.";

// Grader policies as published (checked December 2026). Re-check these pages
// before changing any wording below that describes them.
const PSA_STANDARDS = "https://www.psacard.com/resources/gradingstandards";
const CGC_POLICIES = "https://www.cgccards.com/card-grading/cards-we-grade/";
const BECKETT_FAQ = "https://www.beckett.com/grading/faq";
const BECKETT_TRIMMING = "https://www.beckett.com/news/sports-card-trimming-how-to-spot-it-and-avoid-it/";

export const metadata: Metadata = withOg(PATH, {
  title: "Does PSA Detect Restoration or Pressing? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Does PSA detect card pressing?",
    a: "PSA's grading standards name crease pressing as a sign of altered stock (code N5). Whether a particular card is flagged is PSA's decision under its own rules, and a pressed card can be returned without a numeric grade.",
  },
  {
    q: "What does PSA consider altered?",
    a: "According to its grading standards: trimming, recoloring, restoration where the paper stock appears built up, altered stock such as crease pressing, scratch removal, enhanced gloss or a foreign substance, and cleaning with a whitener or a solution that removes stains. Those cards get a code instead of a number.",
  },
  {
    q: "Is card restoration allowed?",
    a: "You can have work done on a card you own. PSA, CGC Cards and Beckett each say they won't give a numeric grade to a card they find restored or altered. If you sell a restored card, tell the buyer.",
  },
  {
    q: "Can a restored card still be slabbed?",
    a: "Sometimes, as Authentic Altered. PSA offers it for several codes if you request it on the submission form, at its discretion, and CGC Cards' graders can choose it. Beckett says cards showing tampering or restoration are not cased. Fees are charged either way.",
  },
  {
    q: "Can The Card Doc guarantee my card won't come back altered?",
    a: "No. We add no material and only work with what's already on the card, but no grade is ever guaranteed. Graders decide under their own rules, and a restored card can be returned as altered or not graded.",
  },
];

export default function PsaAlteredCardsGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="PSA and Altered Cards"
      title="Does PSA Detect Restoration? What Graders Call Altered"
      headline="Does PSA Detect Restoration? What PSA, CGC and Beckett Call Altered"
      description={DESCRIPTION}
      lead="Every grading company sets its own rules on altered cards and applies them card by card. Here is what PSA, CGC Cards and Beckett publish about restoration, pressing and cleaning, with a link to each policy, and how restoration from The Card Doc fits in."
      photos={[
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
        { src: gyaradosBefore, alt: "Close-up of a Gold Star Gyarados Pokémon card before restoration, with a crease running from the top edge into the artwork" },
        { src: gyaradosAfter, alt: "The same corner of the Gold Star Gyarados Pokémon card after restoration, with the crease gone" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>The short answer</h2>
      <p>You can have work done on a card you own. Whether a grader will put a number on it is a separate question, and only the grader answers it. PSA, CGC Cards and Beckett all say in their published policies that cards showing restoration or alteration can be returned without a numeric grade, and PSA and CGC Cards name pressing and cleaning specifically.</p>
      <p>So a restored card can come back as altered, or not graded at all. Nobody outside the grading company can decide that for you, and we won&apos;t pretend otherwise.</p>

      <h2>What PSA considers altered</h2>
      <p>PSA&apos;s <a href={PSA_STANDARDS} target="_blank" rel="noopener noreferrer">grading standards</a> say it does not give a numeric grade to cards that show evidence of trimming, recoloring, restoration or other tampering. Instead, the card gets a code explaining why. The ones that matter most for restoration:</p>
      <ul>
        <li><strong>N2, Evidence of Restoration:</strong> when the card&apos;s paper stock appears to have been built up.</li>
        <li><strong>N5, Altered Stock:</strong> characteristics that appear to show some form of alteration. PSA&apos;s examples include paper restoration, crease pressing, scratch removal, enhanced gloss and a foreign substance.</li>
        <li><strong>N7, Evidence of Cleaning:</strong> when a whitener is used on the borders, or a solution is used to remove wax, candy, gum or tobacco stains.</li>
      </ul>
      <p>PSA also says that for several of these codes, a card can be encapsulated as &ldquo;Authentic Altered&rdquo; at its discretion, but only if you list that on the submission form. The grading fee is charged either way.</p>
      <p>So, does PSA look for pressing? Yes: crease pressing is named in its own standards. How any one card is judged is PSA&apos;s call.</p>

      <h2>CGC Cards</h2>
      <p>CGC Cards&apos; <a href={CGC_POLICIES} target="_blank" rel="noopener noreferrer">Cards We Grade &amp; Policies</a> page says cards its graders determine to be altered in any form, and cards that are cleaned or restored, don&apos;t receive a numeric grade. Cards with evidence of tampering are returned as &ldquo;Evidence of Tampering/Alteration,&rdquo; and the examples it lists include trimming, restoration, chemical cleaning, pressing and stain removal. The grading fee is charged. CGC Cards also says its graders reserve the right to decide whether a card gets a numeric grade, an Authentic designation or Authentic Altered.</p>

      <h2>Beckett (BGS)</h2>
      <p>Beckett&apos;s <a href={BECKETT_FAQ} target="_blank" rel="noopener noreferrer">grading FAQ</a> says cards showing evidence of counterfeiting, tampering or restoration are charged the full amount for the service chosen and are not cased in a graded holder. For a card sent in another company&apos;s holder, it says a card that appears altered or restored is charged the review fee and returned in its original holder with an explanation. The FAQ doesn&apos;t list pressing or cleaning separately.</p>

      <h2>Trimming</h2>
      <p>Trimming means cutting down a card&apos;s edges, for example to hide edge wear or improve centering. PSA&apos;s <a href={PSA_STANDARDS} target="_blank" rel="noopener noreferrer">grading standards</a> list it first among the codes: <strong>N1, Evidence of Trimming</strong>, when a card&apos;s edge appears to have been altered. PSA describes the signs as a hooked appearance along the edge, unusually sharp or uncommon edges for the issue, an inconsistent tone to the color of the edge, or a wavy, unnatural look to the edges. Like several other codes, N1 can qualify for Authentic Altered at the grader&apos;s discretion if you request it on the submission form. CGC Cards also lists trimming among its examples of tampering.</p>
      <p>For buyers, Beckett&apos;s <a href={BECKETT_TRIMMING} target="_blank" rel="noopener noreferrer">article on trimming</a> says a ruler isn&apos;t enough, because a trimmed card doesn&apos;t have to be undersized. It suggests checking all four edges for consistency, watching for corners that stick out past the edge, and following each edge end to end with a 10x loupe, comparing against known good copies of the same issue.</p>
      <p>Our <Link href="/about">About page</Link> lists what we never do: &ldquo;Recolor or repaint&rdquo;, &ldquo;Apply adhesives&rdquo;, &ldquo;Add or replace material&rdquo;.</p>

      <h2>Where restoration fits</h2>
      <p>At The Card Doc we add no material and only work with what&apos;s already on the card. We never recolor or repaint, apply adhesives, or add or replace material. Depending on the card, the work can include surface cleaning, controlled humidity, precision heat pressing and fine tool work.</p>
      <p>Be clear-eyed about that list: pressing and cleaning are named in grader policies. Working only with what&apos;s on the card doesn&apos;t mean a grader will see it as unaltered. Graders decide under their own rules, a restored card can be returned as altered or not graded, and no grade is ever guaranteed.</p>
      <p>If a card&apos;s graded status matters more to you than how it looks, restoration may not be the right call. Cards already in a slab need slab cracking, which takes a signed Slab Removal Authorization for each slab, and opening a slab ends that holder&apos;s certification.</p>

      <h2>Only need a clean? Start with prep</h2>
      <p>If a card just needs a surface clean and full inspection before grading, with nothing restorative, look at <Link href="/prep">PSA prep</Link>. Not sure which one a card needs? Book prep and add a note saying &ldquo;review all for restoration.&rdquo; We&apos;ll evaluate every card when it arrives and contact you about any good restoration candidates. We never do extra work without asking you first. Graders also decide for themselves whether any cleaning is acceptable, so prep doesn&apos;t guarantee a grade either.</p>

      <h2>Selling a restored card: disclose it</h2>
      <p>If you sell a card that has been restored, say so in the listing and describe what was done. A buyer who knows can decide and price it fairly, and you aren&apos;t leaving them to find out from a grader. That goes for raw cards and for cards later graded as Authentic Altered.</p>
      <p>Want to see what&apos;s possible first? Check <Link href="/what-we-can-fix">What We Can Fix</Link> and the <Link href="/guides/card-restoration">card restoration guide</Link>, then see current tiers and pricing on the <Link href="/tier-selection">card restoration page</Link>.</p>
    </GuidePage>
  );
}
