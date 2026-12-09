import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, ExternalLink } from "lucide-react";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { CtaPanel, cta } from "@/components/brand";
import { ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { CenteringChecker } from "./centering-checker";
import mantleInHand from "@/public/about/mantle-in-hand.jpg";

const PATH = "/tools/centering-checker";
const DESCRIPTION =
  "Free card centering checker: line up guides on a photo of your card, or enter border widths in mm, to get left/right and top/bottom centering ratios like 55/45.";

// Grading companies' own pages, checked December 2026. Numbers below are
// quoted only where the page states them; BGS is linked without numbers.
const PSA_STANDARDS = "https://www.psacard.com/resources/cardgradingstandards";
const BGS_SCALE = "https://www.beckett.com/grading/scale";

export const metadata: Metadata = withOg(PATH, {
  title: "Card Centering Checker: Free PSA Centering Calculator | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantleInHand,
  alt: "A Mickey Mantle baseball card after restoration, held in a blue glove",
});

const DATA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebApplication",
      "@id": `${SITE}${PATH}#app`,
      name: "Card Centering Checker",
      alternateName: "PSA Centering Calculator",
      description: DESCRIPTION,
      url: `${SITE}${PATH}`,
      applicationCategory: "UtilitiesApplication",
      operatingSystem: "Any",
      browserRequirements: "Requires JavaScript and a modern web browser.",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      publisher: { "@id": ORG_ID },
      inLanguage: "en-US",
    },
    { ...breadcrumbs([{ name: "Card Centering Checker", path: PATH }]), "@context": undefined },
  ],
};

const STEPS = [
  {
    title: "Take a straight-on photo",
    body: "Lay the card flat, out of its holder if you can, and shoot from directly above so the edges look square. Any tilt stretches one border and skews the result.",
  },
  {
    title: "Set the blue lines",
    body: "Drag the four blue lines to the card's outer edges: left, right, top and bottom.",
  },
  {
    title: "Set the yellow lines",
    body: "Drag the four yellow lines to the inside edge of each border, where the printed frame or artwork begins.",
  },
  {
    title: "Read the ratios",
    body: "The checker compares opposite borders and shows each pair as a split like 55/45. 50/50 means both borders are the same width.",
  },
];

const link = "font-semibold text-cobalt underline underline-offset-4 hover:text-cobalt-deep";

export default function CenteringCheckerPage() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={DATA} />

      <section className="surface-chalk">
        <div className="wrap pt-12 pb-10 md:pt-20 md:pb-14">
          <PageHero
            eyebrow="Free tool"
            title="Card Centering Checker"
            lead="Check your card's centering before you submit. Pick a photo, line up the guides on the card's edges and borders, and get left/right and top/bottom ratios. Your photo never leaves your device."
          />
        </div>
      </section>

      <section className="surface-chalk">
        <div className="wrap pb-16 md:pb-24">
          <div className="rounded-[22px] bg-white p-4 shadow-[0_0_0_1px_var(--line),var(--panel-shadow)] sm:p-8">
            <CenteringChecker />
          </div>
        </div>
      </section>

      <section className="surface-white">
        <div className="wrap section-y grid gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-20">
          <div>
            <h2 className="display-md text-ink">How to check centering</h2>
            <ol className="mt-8 flex flex-col gap-6">
              {STEPS.map((s, i) => (
                <li key={s.title} className="grid grid-cols-[3rem_minmax(0,1fr)] gap-4">
                  <span aria-hidden className="grid size-12 place-items-center rounded-full bg-sun font-display text-[1.6rem] leading-none font-black text-ink">
                    {i + 1}
                  </span>
                  <div>
                    <h3 className="text-[19px] font-extrabold text-ink">{s.title}</h3>
                    <p className="mt-1.5 text-[16px] leading-relaxed text-ink-soft">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-8 text-[16px] leading-relaxed text-ink-soft">
              No photo handy? Switch to <strong className="text-ink">Enter borders in mm</strong> and type in the four border widths you measured with a ruler or calipers.
            </p>
          </div>

          <div>
            <h2 className="display-md text-ink">What PSA and BGS publish</h2>
            <div className="mt-8 flex flex-col gap-6 text-[16px] leading-relaxed text-ink">
              <div className="rounded-[22px] bg-chalk p-5 sm:p-6">
                <h3 className="font-display text-[1.75rem] leading-none font-extrabold">PSA</h3>
                <p className="mt-3 text-ink-soft">PSA&apos;s Card Grading Standards describe centering for each grade. In its words:</p>
                <ul className="mt-3 flex flex-col gap-3">
                  <li>
                    <strong>GEM-MT 10:</strong> &ldquo;not to exceed approximately 55/45 to 60/40 percent on the front, and 75/25 percent on the reverse.&rdquo;
                  </li>
                  <li>
                    <strong>MINT 9:</strong> &ldquo;Centering must be approximately 60/40 to 65/35 or better on the front and 90/10 or better on the reverse.&rdquo;
                  </li>
                </ul>
                <a href={PSA_STANDARDS} target="_blank" rel="noopener noreferrer" className={`mt-4 inline-flex min-h-11 items-center gap-1.5 ${link}`}>
                  PSA Card Grading Standards
                  <ExternalLink aria-hidden className="size-4" strokeWidth={1.75} />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>

              <div className="rounded-[22px] bg-chalk p-5 sm:p-6">
                <h3 className="font-display text-[1.75rem] leading-none font-extrabold">BGS (Beckett)</h3>
                <p className="mt-3 text-ink-soft">
                  Beckett gives centering its own subgrade and publishes front and back centering criteria for each BGS grade, including Pristine 10 and Gem Mint 9.5, on its grading scale. Check the numbers on Beckett&apos;s page before you submit.
                </p>
                <a href={BGS_SCALE} target="_blank" rel="noopener noreferrer" className={`mt-4 inline-flex min-h-11 items-center gap-1.5 ${link}`}>
                  Beckett grading scale
                  <ExternalLink aria-hidden className="size-4" strokeWidth={1.75} />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>

              <p className="text-[15px] text-ink-soft">
                Quoted from PSA&apos;s page as of December 2026. Grading companies can change their standards at any time, so their own pages are the final word. This checker gives an estimate only: centering is one part of a grade alongside corners, edges and surface, and the grader decides.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="surface-chalk">
        <div className="wrap section-y">
          <CtaPanel
            tone="sun"
            eyebrow="Before you submit"
            title="Centering looks good? Get the surface ready too."
            lead="Fingerprints, oils, dust and grime on a card's surface can count against its grade. Our PSA prep cleans and inspects each card so it's submission-ready."
            actions={
              <>
                <Link href="/prep" className={cta({ tone: "ink", size: "lg" })}>
                  See PSA prep
                  <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                </Link>
                <Link href="/guides/why-prep-cards-before-psa-grading" className={cta({ tone: "outline", size: "lg" })}>
                  Why prep before grading
                </Link>
              </>
            }
          />
        </div>
      </section>
    </div>
  );
}
