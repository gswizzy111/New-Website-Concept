import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { breadcrumbs, canonical, withOg } from "@/lib/seo";

export const metadata: Metadata = withOg("/guides", {
  title: "Card Restoration & PSA Prep Guides | The Card Doc",
  description: "Plain guides from The Card Doc on card restoration and on prepping cards for PSA grading.",
  alternates: canonical("/guides"),
});

const GUIDES = [
  {
    href: "/guides/card-restoration",
    title: "Card Restoration: What It Fixes and How It Works",
    blurb: "Creases, dents, corner lifts and cleaning: what restoration can and can't do, and the grading risks.",
  },
  {
    href: "/guides/how-to-prep-cards-for-psa-grading",
    title: "How to Prep Cards for PSA Grading",
    blurb: "Safe handling, conservative cleaning, sleeving and packing, and when a prep service makes sense.",
  },
];

export default function GuidesPage() {
  return (
    <div className="min-h-screen surface-chalk">
      <JsonLd data={breadcrumbs([{ name: "Guides", path: "/guides" }])} />
      <div className="wrap pt-12 pb-20 md:pt-20 md:pb-28">
        <PageHero eyebrow="Guides" title="Guides" lead="How restoration and grading prep actually work, written by the people who do it." />
        <ul className="mt-10 grid gap-5 md:grid-cols-2">
          {GUIDES.map((g) => (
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
      </div>
    </div>
  );
}
