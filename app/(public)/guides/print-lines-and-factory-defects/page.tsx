import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import charizardPsa from "@/public/home/charizard-psa.jpg";

const PATH = "/guides/print-lines-and-factory-defects";
const DESCRIPTION =
  "Can print lines, roller lines and factory defects be fixed? No. They're on The Card Doc's can't-fix list. How PSA's PD qualifier and CGC treat them, and what prep can do.";

/** Sources cited in the article (checked December 2026). */
const CGC_DEFECTS = "https://www.cgccards.com/news/article/8433/tcg-production-defects";
const PSA_LINGO_P = "https://www.psacard.com/resources/lingo/p";
const PSA_STANDARDS = "https://www.psacard.com/resources/cardgradingstandards";

export const metadata: Metadata = withOg(PATH, {
  title: "Can Print Lines and Factory Defects Be Fixed? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you remove print lines or roller lines?",
    a: "No. Print lines and factory defects are on The Card Doc's can't-fix list for TCG cards, and chrome-surface roller lines and most factory defects are on the can't-fix list for sports cards.",
  },
  {
    q: "What does PD mean on a PSA label?",
    a: "PD stands for print defect. PSA's glossary says it means the card shows significant print flaws that cause it to fall below the minimum standard for the grade, such as print dots, print snow or print lines.",
  },
  {
    q: "Can holo bleed be fixed?",
    a: "Holo bleed isn't named on our lists, so we won't promise anything about it. DM a photo to @the_card_doc on Instagram for an honest read before you order.",
  },
  {
    q: "Will prep help a card with a print line?",
    a: "Prep can't remove a print line or any other factory flaw. It cleans fingerprints, oils, dust, dirt and grime off the surface, so those aren't added on top of what the factory left. No grade is ever guaranteed.",
  },
];

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export default function PrintLinesGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Print Lines and Factory Defects"
      title="Can Print Lines and Factory Defects Be Fixed?"
      headline="Can Print Lines and Factory Defects Be Fixed? Print Lines, Holo Bleed and PSA's PD"
      description={DESCRIPTION}
      lead="No. Print lines and factory defects are on The Card Doc's can't-fix list. They were made when the card was printed and cut, so restoration has nothing to work with. Here's how the graders treat them, and what prep can and can't do for a card that has one."
      photos={[
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
      datePublished="2026-12-09T08:49:42-05:00"
      dateModified="2026-12-09T08:49:42-05:00"
    >
      <h2>What the lists say</h2>
      <p>The <Link href="/what-we-can-fix">What We Can Fix</Link> page covers factory flaws for both card types:</p>
      <ul>
        <li><strong>TCG cards</strong> (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others): print lines and factory defects are on the can&apos;t list, along with tears, delamination and fading.</li>
        <li><strong>Sports cards:</strong> most factory defects are on the can&apos;t list, and so is chrome-surface damage: roller lines, deep scratches and indentations.</li>
      </ul>
      <p>Restoration works with what is already on the card. A print line or a roller line is part of how the card was made, not something that happened to it later. The Card Doc never recolors or repaints a card and never adds or replaces material, so a factory flaw can&apos;t be painted over or filled in.</p>

      <h2>What about holo bleed?</h2>
      <p>Collectors generally use holo bleed for holo foil that shows where it wasn&apos;t meant to. It isn&apos;t named on either of our lists, so we won&apos;t make promises about it here. If your card has it, DM a photo of the front, back and close-ups to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you order. It&apos;s free.</p>

      <h2>How PSA treats factory defects</h2>
      <p>PSA has a qualifier for this. <Ext href={PSA_LINGO_P}>PSA&apos;s glossary</Ext> defines PD (print defect) as a card that &quot;exhibits significant print flaws causing the card to fall below the minimum standard for the grade,&quot; and lists print dots, print snow (white patches) and print lines as examples. A qualifier is printed next to the number, like PSA 8 PD.</p>
      <p>Small print flaws don&apos;t always mean a qualifier. In <Ext href={PSA_STANDARDS}>PSA&apos;s grading standards</Ext>, a GEM-MT 10 allows for &quot;a slight printing imperfection, if it doesn&apos;t impair the overall appeal of the card,&quot; and a MINT 9 may show a minor printing imperfection. The standards also say qualifiers don&apos;t apply to cards that earn a half-point grade. For more on qualifiers like OC, ST and PD, see our <Link href="/guides/psa-grading-scale">PSA grading scale guide</Link>.</p>

      <h2>How CGC treats production defects</h2>
      <p>CGC explains its approach in <Ext href={CGC_DEFECTS}>How CGC Trading Cards Handles Production Defects</Ext>. It names printer&apos;s hickeys (spots from dust, lint or ink on the plate), roller lines (including holo roller lines on early Pokémon cards), rough edges from dull cutting blades, and corner flipping. CGC says it grades with the severity and prevalence of a defect in mind. Flaws that run across a whole set get the benefit of a slight curve, while flaws on only part of a print run are looked at more closely.</p>
      <p>The takeaway is the same for both graders: factory flaws are judged, not ignored, and each grader makes its own call.</p>

      <h2>What prep can and can&apos;t do</h2>
      <p><Link href="/prep">PSA prep</Link> is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. It can&apos;t remove a print line, a roller line or any other factory flaw, and it can&apos;t change centering.</p>
      <p>What it can do is take off the fingerprints, oils, dust, dirt and grime that sit on top of the card. A card with a print line already has one strike against it on surface. Prep aims to keep handling marks from becoming a second one.</p>

      <h2>Know what to expect before you submit</h2>
      <p>If you&apos;re not sure how much a factory flaw will cost a card, the optional Pre-Grade Assessment add-on on a prep order gives you an estimated grade for each card before you submit, so you know what to expect. It&apos;s an estimate, not a promise: graders make their own call, and no grade is ever guaranteed.</p>
      <p>See the full lists on <Link href="/what-we-can-fix">What We Can Fix</Link>, or read <Link href="/guides/card-scratches">Can Scratches Be Removed from a Card?</Link> if your card has surface marks that came after the factory.</p>
    </GuidePage>
  );
}
