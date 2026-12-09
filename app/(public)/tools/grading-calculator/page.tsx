import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { CtaPanel, cta } from "@/components/brand";
import { ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { GradingCalculator } from "./calculator";
import charizardPsa from "@/public/home/charizard-psa.jpg";

// The prep price is read from the same store_config row the Prep page uses;
// refresh it every 10 minutes.
export const revalidate = 600;

const PATH = "/tools/grading-calculator";
const TITLE = "Is It Worth Grading My Card? PSA Grading Calculator | The Card Doc";
const DESCRIPTION =
  "Free grading calculator: enter your card's raw value, grading fee, shipping, prep and your own guesses for each grade to see if grading is worth it.";

export const metadata: Metadata = withOg(PATH, {
  title: TITLE,
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charizardPsa,
  alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove",
});

/** The PSA Prep per-card price for cards under $1,500 (as on /prep). */
async function getPrepStandardCents() {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("store_config")
      .select("value")
      .eq("key", "prep_standard_price_cents")
      .maybeSingle();
    const cents = parseInt(data?.value ?? "2500", 10);
    return Number.isFinite(cents) && cents >= 0 ? cents : 2500;
  } catch {
    return 2500;
  }
}

export default async function GradingCalculatorPage() {
  const prepStandardCents = await getPrepStandardCents();

  const structured = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebApplication",
        "@id": `${SITE}${PATH}#app`,
        name: "Is It Worth Grading My Card? Calculator",
        url: `${SITE}${PATH}`,
        description: DESCRIPTION,
        applicationCategory: "UtilitiesApplication",
        operatingSystem: "Any",
        browserRequirements: "Requires JavaScript",
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        provider: { "@id": ORG_ID },
        inLanguage: "en-US",
      },
      { ...breadcrumbs([{ name: "Grading Calculator", path: PATH }]), "@context": undefined },
    ],
  };

  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structured} />

      <section className="surface-chalk">
        <div className="wrap pt-12 pb-10 md:pt-20 md:pb-14">
          <PageHero
            eyebrow="Free Tool"
            title="Is It Worth Grading My Card?"
            lines={["Is It Worth", "Grading My Card?"]}
            lead="Put in your own numbers: what the card sells for raw, what grading will cost you, and what you think it's worth at each grade. The calculator shows whether grading is likely to pay off compared with selling it raw."
          />
        </div>
      </section>

      <section aria-label="Grading calculator" className="surface-chalk">
        <div className="wrap pb-16 md:pb-24">
          <GradingCalculator prepStandardCents={prepStandardCents} />
        </div>
      </section>

      <section aria-labelledby="math-heading" className="surface-white">
        <div className="wrap section-y">
          <div className="max-w-[44rem] text-[17px] leading-[1.7] text-ink">
            <p className="eyebrow mb-4 text-cobalt">How it works</p>
            <h2 id="math-heading" className="display-md text-ink">The math, in plain words</h2>
            <p className="mt-6">
              Every number comes from you. The calculator doesn&apos;t look up prices or guess grades. It only does the
              arithmetic, so the result is only as good as what you put in.
            </p>
            <ol className="mt-6 list-decimal space-y-4 pl-6 marker:font-bold marker:text-cobalt">
              <li>
                <strong>Total cost</strong> is everything you pay to get the card graded: the grading fee, plus shipping
                and insurance, plus prep if you&apos;re prepping it.
              </li>
              <li>
                <strong>Expected graded value</strong> is an average of your graded values, weighted by your chances. Each
                graded value is multiplied by your chance of getting that grade, and the results are added up. Whatever
                chance is left over after your top grades goes to the &ldquo;below&rdquo; row.
              </li>
              <li>
                <strong>Expected profit vs selling raw</strong> is the expected graded value, minus the total cost, minus
                the raw value. You give up the raw sale to grade the card, so the raw value counts against grading. Above
                zero, grading comes out ahead on average. Below zero, selling raw does.
              </li>
              <li>
                <strong>Break-even graded value</strong> is the raw value plus the total cost. The graded card has to sell
                for at least this much to match selling it raw.
              </li>
            </ol>
            <p className="mt-6">
              For example, with made-up numbers: if you think there&apos;s a 25% chance at a grade worth $200 and a 75%
              chance at a grade worth $80, the expected graded value is 0.25 &times; $200 + 0.75 &times; $80 = $110.
            </p>
            <p className="mt-4">
              An expected value is an average over many cards. One card gets one grade, so the real result will be one of
              your rows, not the average. Selling fees aren&apos;t included; if you want them counted, take them off your
              graded values before you enter them.
            </p>
            <p className="mt-4">
              Fingerprints, dust and residue can cost a card a grade. Read{" "}
              <Link href="/guides/why-prep-cards-before-psa-grading" className="font-semibold text-cobalt underline underline-offset-4">
                why prep cards before PSA grading
              </Link>
              .
            </p>
          </div>
        </div>
      </section>

      <section className="surface-chalk">
        <div className="wrap section-y">
          <CtaPanel
            tone="sun"
            title="Get your cards grade-ready"
            lead="We surface-clean and prep your cards so they're submission-ready for PSA, BGS or CGC."
            actions={
              <>
                <Link href="/prep" className={cta({ tone: "ink", size: "lg" })}>
                  See PSA prep pricing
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
