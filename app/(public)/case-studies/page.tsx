import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { CtaPanel, cta } from "@/components/brand";
import { PageHero } from "@/components/marketing/page-hero";
import { CaseTile } from "@/components/marketing/case-tile";
import { JsonLd } from "@/components/seo/json-ld";
import { REASONS } from "@/lib/about";
import { CASE_STUDIES, CASE_STUDIES_PATH, casePath } from "@/lib/case-studies";
import { ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";

const DESCRIPTION =
  "Real cards restored by The Card Doc, one page each: a Gold Star Gyarados crease, a cracked Mickey Mantle, a Base Set Charmander and more, before and after.";

export const metadata: Metadata = withOg(CASE_STUDIES_PATH, {
  title: "Card Restoration Case Studies: Before & After | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(CASE_STUDIES_PATH),
});

// "The results we show are our own work. We're upfront about what restoration can do, and what it can't."
const LEAD = REASONS.items.find((r) => r.title.startsWith("Genuine work"))?.body;

function structuredData() {
  const url = `${SITE}${CASE_STUDIES_PATH}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${url}#page`,
        name: "Card Restoration Case Studies",
        description: DESCRIPTION,
        url,
        publisher: { "@id": ORG_ID },
        inLanguage: "en-US",
        mainEntity: {
          "@type": "ItemList",
          itemListElement: CASE_STUDIES.map((c, i) => ({
            "@type": "ListItem",
            position: i + 1,
            name: c.title,
            url: `${SITE}${casePath(c)}`,
          })),
        },
      },
      { ...breadcrumbs([{ name: "Case Studies", path: CASE_STUDIES_PATH }]), "@context": undefined },
    ],
  };
}

export default function CaseStudiesPage() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structuredData()} />

      <section className="surface-chalk">
        <div className="wrap pt-12 pb-16 md:pt-20 md:pb-24">
          <PageHero
            eyebrow="Case Studies"
            title="Restoration Case Studies"
            lines={["Restoration", "Case Studies"]}
            lead={LEAD}
            actions={
              <Link href="/tier-selection" className={cta({ size: "lg" })}>
                Book Restoration
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            }
          />

          <ul data-reveal="stagger" className="mt-14 grid gap-x-8 gap-y-14 sm:grid-cols-2 md:mt-20 lg:grid-cols-3 lg:gap-x-10 lg:gap-y-16">
            {CASE_STUDIES.map((c, i) => (
              <li key={c.slug}>
                <CaseTile study={c} index={i} summary as="h2" />
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="surface-white">
        <div className="wrap py-16 md:py-24">
          <CtaPanel
            tone="ink"
            title="Not sure if your card qualifies?"
            lead="Check the full breakdown on What We Can Fix, then see current tiers and availability."
            actions={
              <>
                <Link href="/tier-selection" className={cta({ size: "lg" })}>
                  Book Restoration
                  <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                </Link>
                <Link href="/what-we-can-fix" className={cta({ tone: "outline-light", size: "lg" })}>
                  What We Can Fix
                </Link>
                <Link href="/guides/card-restoration" className={cta({ tone: "outline-light", size: "lg" })}>
                  Restoration Guide
                </Link>
              </>
            }
          />
        </div>
      </section>
    </div>
  );
}
