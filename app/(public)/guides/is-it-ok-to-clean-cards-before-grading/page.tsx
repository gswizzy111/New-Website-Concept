import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";

const PATH = "/guides/is-it-ok-to-clean-cards-before-grading";
const DESCRIPTION =
  "Should you clean cards before grading? Where PSA, CGC and TAG draw the line between removing dust, fingerprints and oils and altering a card.";

// Sources cited in the text (checked December 2026).
const CLLCT_PSA = "https://www.cllct.com/sports-collectibles/memorabilia/psa-clarifies-potential-card-cleaning-service-no-juice-no-wax";
const CGC_POLICY = "https://www.cgccards.com/card-grading/cards-we-grade/";
const TAG_CARD_CARE = "https://help.taggrading.com/en/articles/10581380-what-is-tag-card-care";

export const metadata: Metadata = withOg(PATH, {
  title: "Is It OK to Clean Cards Before Grading? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: prepMicroscope,
  alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep",
});

const FAQ: GuideFaq[] = [
  {
    q: "Should I clean my cards before grading?",
    a: "Getting dust, fingerprints and oils off the surface is worth it, because surface is part of the grade and anything on the card goes to the grader with it. What you don't want is to add anything: PSA, CGC and TAG all say sprays, waxes, polishes or chemical treatment can get a card treated as altered.",
  },
  {
    q: "Is cleaning cards considered altering?",
    a: "It depends on what the cleaning is. Removing dust, fingerprints and oils sitting on the surface is different from applying a substance or chemically treating a card. PSA's standards name foreign substances such as a cleaning spray or wax, CGC lists chemical cleaning as evidence of alteration, and TAG says polishes, waxes and cleaning sprays may be flagged. Each grader decides under its own rules.",
  },
  {
    q: "Does PSA clean cards?",
    a: "PSA president Ryan Hoge has said graders sometimes remove fingerprints or smudges, and in May 2025 PSA surveyed customers about an official wipe-down add-on, which he summed up as \"No juice, no wax.\" He also stressed it was simply a survey, so don't count on the grader to clean your card for you.",
  },
  {
    q: "Does prep guarantee a better grade?",
    a: "No. Graders make their own call, so no grade is ever guaranteed. The Card Doc's prep is a surface clean and inspection with nothing restorative. It makes a card submission-ready; it doesn't change its physical condition.",
  },
  {
    q: "Do you submit my cards to PSA for me?",
    a: "No. Cards come back to you in a fresh penny sleeve and Card Saver, and you submit to PSA, BGS, CGC or any grader yourself.",
  },
];

export default function CleanBeforeGradingGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Cleaning Before Grading"
      title="Is It OK to Clean Cards Before Grading?"
      headline="Is It OK to Clean Cards Before Grading? Where PSA, CGC and TAG Draw the Line"
      description={DESCRIPTION}
      lead="Taking dust, fingerprints and oils off a card's surface is not the same as altering it. Adding something to the card, or treating it with chemicals, is where the graders draw the line. Here's what PSA, CGC and TAG have said, and why a clean surface matters for your grade."
      photos={[
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
        { src: prepBulbasaur, alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>The short answer</h2>
      <p>&ldquo;Cleaning&rdquo; covers two very different things. One is removing what&apos;s sitting on top of a card: dust, fingerprints, skin oils and grime. The other is putting something on the card or into it, like a spray, a wax or a chemical treatment. The major graders treat the second as alteration. The line that matters is between taking something off the surface and adding something to the card.</p>

      <h2>Where PSA stands</h2>
      <p>In 2024, PSA added language to its grading standards covering cases &ldquo;when any foreign substance is applied to the surface of a card, such as a cleaning spray or wax.&rdquo; Cards found with foreign substances can be treated as altered, and as <a href={CLLCT_PSA} target="_blank" rel="noopener noreferrer">cllct reported</a>, PSA has since deactivated certifications on cards where substances were detected.</p>
      <p>In May 2025, PSA surveyed customers about a possible add-on to wipe cards before grading. PSA president Ryan Hoge said the idea was relevant because more cards are going straight to grading from eBay, where collectors never get to inspect or wipe them, and noted that graders already sometimes remove fingerprints or smudges. Asked for more clarity, his answer was &ldquo;No juice, no wax.&rdquo; PSA told cllct the service would be strictly a wipe, likely with a microfiber cloth, with nothing else touching the card. Hoge also stressed it was &ldquo;simply a survey,&rdquo; not a launched service.</p>
      <p>So PSA&apos;s line is clear: removing fingerprints and smudges is something its own graders do, and anything applied to the surface is a problem.</p>

      <h2>Where CGC stands</h2>
      <p><a href={CGC_POLICY} target="_blank" rel="noopener noreferrer">CGC Cards&apos; grading policies</a> say altered cards won&apos;t receive a numeric grade. Its list of evidence of tampering or alteration includes &ldquo;chemical cleaning, pressing and stain removal,&rdquo; alongside trimming, restoration and power erasing.</p>

      <h2>Where TAG stands</h2>
      <p>TAG Grading includes <a href={TAG_CARD_CARE} target="_blank" rel="noopener noreferrer">TAG Card Care</a> with its grading. It removes fingerprints and debris before imaging and encapsulation, using a deionizing process and pressurized air, and TAG says &ldquo;No chemicals or foreign substances are applied to the card during this service.&rdquo; TAG also warns that aftermarket polishes, waxes and cleaning sprays may be flagged in its system as altered.</p>

      <h2>Removing versus adding</h2>
      <p>Put those together and the line is consistent across all three graders.</p>
      <p><strong>Removing what sits on the surface:</strong></p>
      <ul>
        <li>Loose dust and debris</li>
        <li>Fingerprints and smudges</li>
        <li>Skin oils and light grime</li>
      </ul>
      <p><strong>Adding to or changing the card, which graders treat as alteration:</strong></p>
      <ul>
        <li>Sprays, polishes or waxes left on the surface</li>
        <li>Chemical cleaning or stain removal</li>
        <li>Pressing, trimming, recoloring or any other change to the card itself</li>
      </ul>
      <p>Graders decide under their own rules. Each company sets and applies its own standards, those standards can change, and the call on your card is theirs. If you&apos;re unsure about a specific card, check the grader&apos;s current policy before you submit.</p>

      <h2>Why surface dirt still counts</h2>
      <p>Skipping the clean isn&apos;t a safe default either. A card is graded on its centering, corners, edges and surface, and the surface is looked at under bright light and magnification. Fingerprints, oils, dust and grime all show up there, and all of them can count against your final grade. It&apos;s the reason PSA asked collectors about a wipe service and the reason TAG cleans cards before imaging.</p>
      <p>Once a card is slabbed, the grade is on the label. If a fingerprint pulled it down, the only way to try again is to crack the slab and pay to grade it again, with another wait.</p>

      <h2>Where The Card Doc&apos;s prep fits</h2>
      <p>The Card Doc&apos;s prep is aimed at what&apos;s sitting on the surface: dust, fingerprints, oils and grime. Each card gets a surface clean and a full inspection so it&apos;s submission-ready.</p>
      <ul>
        <li><strong>Nothing restorative.</strong> No crease work, dent removal, edge or corner work, or any other restorative work.</li>
        <li><strong>Returned ready to submit.</strong> Cards come back in a fresh penny sleeve and Card Saver.</li>
        <li><strong>You submit.</strong> We don&apos;t send cards to PSA, BGS, CGC or any grader for you.</li>
        <li><strong>No grade is guaranteed.</strong> Graders make their own call.</li>
      </ul>
      <p>Want the full case for prep? Read <Link href="/guides/why-prep-cards-before-psa-grading">why prep cards before PSA grading</Link>, or see pricing and order on the <Link href="/prep">PSA prep page</Link>.</p>
    </GuidePage>
  );
}
