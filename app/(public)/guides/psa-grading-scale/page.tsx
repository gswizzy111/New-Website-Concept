import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import charizardPsa from "@/public/home/charizard-psa.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/psa-grading-scale";
const DESCRIPTION =
  "The PSA grading scale from 1 to 10 explained: what a PSA 10 is, PSA 10 vs PSA 9, centering, qualifiers like OC and ST, and what prep can and can't change.";

/** Sources, cited inline. PSA's own pages first. */
const PSA_STANDARDS = "https://www.psacard.com/resources/cardgradingstandards";
const PSA_NO_GRADE = "https://www.psacard.com/resources/gradingstandards";
const QUALIFIER_SOURCE = "https://cardgrade.io/blog/psa-qualifiers-half-grades-explained";
const QUALIFIER_LIST_SOURCE = "https://pregradecards.com/blog/psa-qualifiers-explained-2026";
const QUALIFIER_VALUE_SOURCE =
  "https://prewarcards.com/2019/07/04/psa-grading-qualifiers-prices-value-effect-mk-oc-pd-of-st-mc-baseball-cards";

export const metadata: Metadata = withOg(PATH, {
  title: "PSA Grading Scale Explained: PSA 10 vs PSA 9 | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charizardPsa,
  alt: "A Charizard Gold Star card from Dragon Frontiers in a PSA slab graded VG-EX 4, held in a blue glove",
});

/** PSA's published centering tolerances (front / back, "or better"). Descriptions are plain summaries. */
const GRADES: { grade: string; name: string; meaning: string; front: string; back: string }[] = [
  { grade: "10", name: "Gem Mint (GEM-MT)", meaning: "Virtually perfect. Four sharp corners, sharp focus, full original gloss and no staining.", front: "About 55/45 to 60/40", back: "75/25" },
  { grade: "9", name: "Mint (MINT)", meaning: "A superb card with one minor flaw, such as a slight printing imperfection or slightly off-white borders.", front: "About 60/40 to 65/35", back: "90/10" },
  { grade: "8", name: "Near Mint-Mint (NM-MT)", meaning: "Looks Mint at first glance. A closer look shows a small flaw, like very slight fraying on a corner.", front: "About 65/35 to 70/30", back: "90/10" },
  { grade: "7", name: "Near Mint (NM)", meaning: "Slight surface wear you see up close, light fraying on some corners, most of the original gloss.", front: "About 70/30 to 75/25", back: "90/10" },
  { grade: "6", name: "Excellent-Mint (EX-MT)", meaning: "Visible wear or a printing defect that doesn't spoil the card's overall appeal.", front: "About 80/20", back: "90/10" },
  { grade: "5", name: "Excellent (EX)", meaning: "Minor corner rounding and more visible surface wear. Some gloss may be lost.", front: "About 85/15", back: "90/10" },
  { grade: "4", name: "Very Good-Excellent (VG-EX)", meaning: "Slightly rounded corners, noticeable wear, light scuffing or scratches, maybe a light crease.", front: "About 85/15", back: "90/10" },
  { grade: "3", name: "Very Good (VG)", meaning: "Noticeable rounding and wear, possible creasing, much of the gloss gone.", front: "About 90/10", back: "90/10" },
  { grade: "2", name: "Good (GD)", meaning: "Clearly rounded corners, obvious surface wear and possibly several creases.", front: "About 90/10", back: "90/10" },
  { grade: "1.5", name: "Fair (FR)", meaning: "Extreme wear and possibly heavy creasing, but the card is fully intact.", front: "About 90/10", back: "About 90/10" },
  { grade: "1", name: "Poor (PR)", meaning: "Defects so advanced that the eye appeal has nearly vanished. Pieces may be missing.", front: "Not listed", back: "Not listed" },
];

const FAQ: GuideFaq[] = [
  {
    q: "What is a PSA 10?",
    a: "A PSA 10, or Gem Mint, is the top grade on PSA's scale. According to PSA's grading standards, it's a virtually perfect card, with front centering within about 55/45 to 60/40 and back centering within 75/25.",
  },
  {
    q: "What's the difference between a PSA 10 and a PSA 9?",
    a: "According to PSA, a PSA 9 (Mint) can have one minor flaw, such as a slight printing imperfection or slightly off-white borders, and its centering can be looser: about 60/40 to 65/35 on the front and 90/10 on the back. A PSA 10 has to be virtually perfect.",
  },
  {
    q: "Can prep turn a PSA 9 into a PSA 10?",
    a: "Nobody can promise that. Prep removes fingerprints, oils, dust, dirt and grime that can count against a grade, but it can't change centering, corners, edges or factory print flaws. Graders make their own call, so no grade is ever guaranteed.",
  },
  {
    q: "What does OC mean on a PSA label?",
    a: "Off-center. A qualifier like OC means the card meets the criteria for the number on the label except in one area. With OC, that area is centering.",
  },
];

export default function PsaGradingScaleGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="PSA Grading Scale"
      title="The PSA Grading Scale, Explained"
      headline="PSA Grading Scale Explained: What a PSA 10 Is, and PSA 10 vs PSA 9"
      description={DESCRIPTION}
      lead="PSA grades cards from 1 to 10 on centering, corners, edges and surface. Here's what each grade means, what separates a PSA 10 from a PSA 9, and which of those things are still in your hands before you submit."
      photos={[
        { src: charizardPsa, alt: "A Charizard Gold Star card from Dragon Frontiers in a PSA slab graded VG-EX 4, held in a blue glove" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>How the PSA scale works</h2>
      <p>
        According to <a href={PSA_STANDARDS}>PSA&apos;s published card grading standards</a>, every card gets a number from 1 (Poor) to 10 (Gem Mint). Graders judge four things: centering, corners, edges and surface. PSA also says a small variance may be allowed on occasion based on a card&apos;s overall eye appeal, so the standards are a guide, not a formula.
      </p>
      <p>
        Cards between PSA 2 and PSA 9 can also earn a half-point grade, such as an 8.5, when they show high-end qualities for their grade. According to PSA, centering is the main focus for a half point, and qualifiers don&apos;t apply to half-point grades.
      </p>

      <h2>PSA grades 1 to 10</h2>
      <p>
        The descriptions below are our plain summaries. Centering is PSA&apos;s published tolerance, front and back, &quot;or better&quot;. A reading of 60/40 means one border takes up 60% of the space and the opposite border 40%.
      </p>
      <div className="mb-6 overflow-x-auto rounded-[22px] border border-line bg-white">
        <table className="w-full min-w-[36rem] border-collapse text-left text-[15px] leading-snug">
          <caption className="sr-only">PSA grades 1 to 10 with plain descriptions and PSA&apos;s centering tolerances</caption>
          <thead>
            <tr className="border-b border-line text-sm text-ink-soft">
              <th scope="col" className="px-4 py-3 font-bold">Grade</th>
              <th scope="col" className="px-4 py-3 font-bold">What it means</th>
              <th scope="col" className="px-4 py-3 font-bold">Front</th>
              <th scope="col" className="px-4 py-3 font-bold">Back</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {GRADES.map((g) => (
              <tr key={g.grade} className="align-top">
                <th scope="row" className="px-4 py-3 font-normal">
                  <span className="block font-display text-2xl leading-none font-extrabold">{g.grade}</span>
                  <span className="mt-1 block text-sm text-ink-soft">{g.name}</span>
                </th>
                <td className="px-4 py-3">{g.meaning}</td>
                <td className="px-4 py-3 whitespace-nowrap">{g.front}</td>
                <td className="px-4 py-3 whitespace-nowrap">{g.back}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>What is a PSA 10?</h2>
      <p>
        A PSA 10 is Gem Mint, the top of the scale. PSA describes it as a virtually perfect card. According to <a href={PSA_STANDARDS}>PSA&apos;s standards</a>, front centering has to land within about 55/45 to 60/40 and back centering within 75/25, and the corners, edges and surface all have to hold up under the grader&apos;s light and magnification.
      </p>

      <h2>PSA 10 vs PSA 9</h2>
      <p>
        A PSA 9 is allowed one minor flaw. A PSA 10 is allowed close to none. Centering is tighter too: about 60/40 to 65/35 on the front for a 9, against about 55/45 to 60/40 for a 10, and 90/10 on the back for a 9, against 75/25 for a 10.
      </p>
      <p>
        That one flaw is often the whole difference. It might be centering that&apos;s slightly off, a touch of whitening on a corner, a print line, or something sitting on the surface like a fingerprint or a speck of debris. Some of those were set at the factory. Others were picked up later.
      </p>

      <h2>Qualifiers: OC, ST, PD, OF, MK, MC</h2>
      <p>
        A qualifier is printed next to the grade, like &quot;PSA 8 (OC)&quot;. <a href={QUALIFIER_SOURCE}>According to cardgrade.io</a>, PSA defines a qualified card as one that meets the criteria for its grade but misses the standard in one area. The qualifier names that area (definitions summarized from <a href={QUALIFIER_LIST_SOURCE}>PreGradeCards</a> and PSA):
      </p>
      <ul>
        <li><strong>OC, off-center.</strong> Centering is outside the tolerance for the grade on the label.</li>
        <li><strong>ST, staining.</strong> A noticeable stain or discoloration.</li>
        <li><strong>PD, print defect.</strong> A notable printing flaw from the factory.</li>
        <li><strong>OF, out of focus.</strong> The printed image is noticeably blurry.</li>
        <li><strong>MK, marks.</strong> Writing, stamps or other marks on the card.</li>
        <li><strong>MC, miscut.</strong> A factory cut that&apos;s off the intended line.</li>
      </ul>
      <p>
        Collectors generally value a qualified grade below the same number without one, <a href={QUALIFIER_VALUE_SOURCE}>according to Prewar Cards</a>.
      </p>

      <h2>Authentic and Authentic Altered</h2>
      <p>
        Not every card gets a number. According to <a href={PSA_NO_GRADE}>PSA&apos;s grading standards</a>, a card can come back ungraded for reasons including evidence of trimming, restoration, recoloration, altered stock, or cleaning with a whitener or solution. At the grader&apos;s discretion, and only if it was requested on the submission form, such a card can be slabbed instead as:
      </p>
      <ul>
        <li><strong>Authentic.</strong> The card is genuine but gets no number grade, for example because it&apos;s miscut or undersized.</li>
        <li><strong>Authentic Altered.</strong> The card is genuine, but PSA found evidence of alteration, such as trimming, restoration or recoloring.</li>
      </ul>

      <h2>What prep can and can&apos;t change</h2>
      <p>
        Some of what PSA judges is decided the day a card is printed and cut. Some of it is picked up afterwards, in packs, binders, toploaders and hands. Prep deals with the second kind.
      </p>
      <p><strong>What prep can help with:</strong></p>
      <ul>
        <li>Fingerprints and skin oils on the surface</li>
        <li>Dust, debris and loose specks</li>
        <li>Surface dirt, grime and light residue from storage</li>
      </ul>
      <p><strong>What prep can&apos;t change:</strong></p>
      <ul>
        <li><strong>Centering.</strong> It&apos;s fixed at the factory. Measure yours with our <Link href="/tools/centering-checker">centering checker</Link> before you submit.</li>
        <li><strong>Corners and edges.</strong> Prep doesn&apos;t include corner or edge work.</li>
        <li><strong>Print lines and print defects.</strong> These are factory flaws in the card itself.</li>
        <li><strong>Creases, dents and scratches.</strong> That&apos;s restoration, not prep.</li>
      </ul>
      <p>
        Fingerprints, oils, dirt and grime can all count against a grade, and they&apos;re the part you can still deal with before a card is sealed in a slab. Graders make their own call, so no grade is ever guaranteed. Prep aims to keep the surface from being the reason a card falls short. For more, read <Link href="/guides/why-prep-cards-before-psa-grading">why prep cards before PSA grading</Link>.
      </p>
      <p>
        Ready to send cards in? See pricing and order on the <Link href="/prep">PSA prep page</Link>.
      </p>
    </GuidePage>
  );
}
