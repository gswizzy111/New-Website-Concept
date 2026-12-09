import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { cta } from "@/components/brand/button-class";
import { GUIDES, type GuideLink } from "@/lib/guides";
import { SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";

export const metadata: Metadata = withOg("/guides", {
  title: "Card Restoration & PSA Prep Guides | The Card Doc",
  description: "Card restoration and PSA prep guides: what restoration fixes, what it costs, how long it takes, shipping cards safely and prepping cards for grading.",
  alternates: canonical("/guides"),
});

type SectionId = "restoration" | "grading" | "shipping" | "more";

/** Section order on the page, with a plain intro for each. */
const SECTIONS: { id: SectionId; title: string; intro?: string }[] = [
  {
    id: "restoration",
    title: "Restoration",
    intro: "What restoration fixes, damage type by damage type, what it costs and how long it takes.",
  },
  {
    id: "grading",
    title: "Grading and prep",
    intro: "Prepping cards for grading, how graders score them and what they call altered.",
  },
  {
    id: "shipping",
    title: "Shipping, storing and buying",
    intro: "Getting cards here safely, keeping them in shape and checking cards before you buy.",
  },
  { id: "more", title: "More guides" },
];

/**
 * Which section each guide sits in. lib/guides.ts keeps growing: a guide not
 * listed here lands in "More guides", so it always shows on the page.
 */
const SECTION_BY_HREF: Record<string, SectionId> = {
  "/guides/how-to-store-trading-cards": "shipping",
  "/guides/psa-grade-lower-than-expected": "grading",
  "/guides/print-lines-and-factory-defects": "grading",
  "/guides/cracking-a-graded-card-slab": "grading",
  // Restoration
  "/guides/card-restoration": "restoration",
  "/guides/can-a-creased-card-be-fixed": "restoration",
  "/guides/card-dents-and-corner-lifts": "restoration",
  "/guides/can-card-whitening-be-fixed": "restoration",
  "/guides/card-scratches": "restoration",
  "/guides/water-damaged-cards": "restoration",
  "/guides/card-surface-dirt-and-stains": "restoration",
  "/guides/pokemon-card-restoration": "restoration",
  "/guides/sports-card-restoration": "restoration",
  "/guides/magic-the-gathering-card-restoration": "restoration",
  "/guides/yu-gi-oh-card-restoration": "restoration",
  "/guides/one-piece-card-restoration": "restoration",
  "/guides/card-restoration-cost": "restoration",
  "/guides/how-long-does-card-restoration-take": "restoration",
  "/guides/is-card-restoration-worth-it": "restoration",
  "/guides/how-to-choose-a-card-restoration-service": "restoration",
  "/guides/prep-vs-restoration": "restoration",
  // Grading and prep
  "/guides/why-prep-cards-before-psa-grading": "grading",
  "/guides/is-it-ok-to-clean-cards-before-grading": "grading",
  "/guides/psa-grading-scale": "grading",
  "/guides/psa-vs-bgs-vs-cgc-vs-tag": "grading",
  "/guides/psa-altered-cards": "grading",
  // Shipping, storing and buying
  "/guides/how-to-ship-trading-cards": "shipping",
  "/guides/how-to-tell-if-a-card-was-restored": "shipping",
  "/guides/diy-card-restoration-kit-vs-professional": "shipping",
};

const TOOLS = [
  { href: "/tools/grading-calculator", label: "Grading calculator" },
  { href: "/tools/centering-checker", label: "Centering checker" },
  { href: "/before-and-after", label: "Before and after" },
  { href: "/videos", label: "Videos" },
];

function groupGuides(guides: readonly GuideLink[]) {
  const groups = new Map<SectionId, GuideLink[]>(SECTIONS.map((s) => [s.id, []]));
  for (const g of guides) groups.get(SECTION_BY_HREF[g.href] ?? "more")!.push(g);
  return SECTIONS.map((s) => ({ ...s, guides: groups.get(s.id)! })).filter((s) => s.guides.length > 0);
}

export default function GuidesPage() {
  const sections = groupGuides(GUIDES);

  return (
    <div className="min-h-screen surface-chalk">
      <JsonLd
        data={[
          breadcrumbs([{ name: "Guides", path: "/guides" }]),
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            itemListElement: GUIDES.map((g, i) => ({
              "@type": "ListItem",
              position: i + 1,
              name: g.title,
              url: `${SITE}${g.href}`,
            })),
          },
        ]}
      />
      <div className="wrap pt-12 pb-20 md:pt-20 md:pb-28">
        <PageHero eyebrow="Guides" title="Guides" lead="How restoration and grading prep actually work, written by the people who do it." />

        <nav aria-labelledby="guides-tools" className="mt-10 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <h2 id="guides-tools" className="font-display text-[1.25rem] leading-none font-extrabold tracking-wide text-ink uppercase sm:mr-2">
            Tools
          </h2>
          <ul className="flex flex-wrap gap-2.5">
            {TOOLS.map((t) => (
              <li key={t.href}>
                <Link href={t.href} className={cta({ tone: "outline", size: "sm" })}>
                  {t.label} <ArrowRight aria-hidden className="size-4" strokeWidth={2} />
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {sections.map((s) => (
          <section key={s.id} aria-labelledby={`guides-${s.id}`} className="mt-14 md:mt-20">
            <h2 id={`guides-${s.id}`} className="font-display text-[2.4rem] leading-[0.95] font-extrabold text-ink md:text-[3rem]">
              {s.title}
            </h2>
            {s.intro && <p className="mt-3 max-w-[60ch] text-[17px] leading-relaxed text-ink-soft">{s.intro}</p>}
            <ul className="mt-6 grid gap-5 md:grid-cols-2">
              {s.guides.map((g) => (
                <li key={g.href}>
                  <Link
                    href={g.href}
                    className="group flex h-full flex-col gap-3 rounded-[22px] bg-white p-6 shadow-[0_2px_4px_rgb(13_18_51/0.08),0_18px_40px_-16px_rgb(13_18_51/0.3)] transition-transform duration-200 hover:-translate-y-0.5 md:p-8"
                  >
                    <span className="font-display text-[1.9rem] leading-[1] font-extrabold text-ink group-hover:text-cobalt">{g.title}</span>
                    <span className="text-[16px] leading-relaxed text-ink-soft">{g.blurb}</span>
                    <span className="mt-auto inline-flex items-center gap-2 pt-2 font-bold text-cobalt">
                      Read the guide <ArrowRight aria-hidden className="size-4" strokeWidth={2} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
