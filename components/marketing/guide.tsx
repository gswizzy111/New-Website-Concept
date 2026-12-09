import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { cta } from "@/components/brand";
import { ORG_ID, SITE, breadcrumbs } from "@/lib/seo";

/**
 * A long-form guide page (/guides/*): header, real photos, the article, an
 * FAQ and one call to action. Search engines get Article, FAQPage and
 * BreadcrumbList data built from the same content readers see.
 */

export type GuideFaq = { q: string; a: string };
export type GuidePhoto = { src: StaticImageData; alt: string; caption?: string };

export function GuidePage({
  path,
  crumb,
  title,
  headline,
  description,
  lead,
  photos,
  faq,
  ctaHref,
  ctaLabel,
  children,
}: {
  path: string;
  crumb: string;
  /** The H1 */
  title: string;
  /** Article headline for search data (≤110 characters) */
  headline: string;
  description: string;
  lead: string;
  photos: GuidePhoto[];
  faq: GuideFaq[];
  ctaHref: string;
  ctaLabel: string;
  children: React.ReactNode;
}) {
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${SITE}${path}#article`,
        headline,
        description,
        url: `${SITE}${path}`,
        mainEntityOfPage: `${SITE}${path}`,
        image: photos.map((p) => `${SITE}${p.src.src}`),
        author: { "@id": ORG_ID },
        publisher: { "@id": ORG_ID },
        inLanguage: "en-US",
      },
      {
        "@type": "FAQPage",
        "@id": `${SITE}${path}#faq`,
        mainEntity: faq.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
      },
      { ...breadcrumbs([{ name: "Guides", path: "/guides" }, { name: crumb, path }]), "@context": undefined },
    ],
  };

  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={data} />

      <section className="surface-chalk">
        <div className="wrap pt-12 pb-12 md:pt-20 md:pb-16">
          <PageHero
            eyebrow="Guide"
            title={title}
            lead={lead}
            actions={
              <Link href={ctaHref} className={cta({ size: "lg" })}>
                {ctaLabel}
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            }
          />
        </div>
      </section>

      <section className="surface-chalk">
        <div className="wrap grid gap-12 pb-20 md:pb-28 lg:grid-cols-[minmax(0,44rem)_minmax(0,1fr)] lg:gap-16">
          <article
            className={[
              "max-w-[44rem] text-[17px] leading-[1.7] text-ink",
              "[&_h2]:mt-12 [&_h2]:mb-4 [&_h2]:font-display [&_h2]:text-[2rem] [&_h2]:leading-[1] [&_h2]:font-extrabold [&_h2]:text-ink md:[&_h2]:text-[2.4rem]",
              "[&_h2:first-child]:mt-0 [&_p]:mb-4 [&_strong]:font-bold",
              "[&_ul]:mb-5 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6 [&_ol]:mb-5 [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-6",
              "[&_a]:font-semibold [&_a]:text-cobalt [&_a]:underline [&_a]:underline-offset-4",
            ].join(" ")}
          >
            {children}

            <h2 id="guide-faq">Questions</h2>
            <dl className="divide-y divide-line border-y border-line">
              {faq.map(({ q, a }) => (
                <div key={q} className="py-5">
                  <dt className="text-lg font-extrabold leading-snug text-ink">{q}</dt>
                  <dd className="mt-2 text-ink-soft">{a}</dd>
                </div>
              ))}
            </dl>

            <div className="mt-12">
              <Link href={ctaHref} className={cta({ size: "lg" })}>
                {ctaLabel}
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            </div>
          </article>

          <aside aria-label="Photos" className="flex flex-col gap-6 lg:sticky lg:top-28 lg:self-start">
            {photos.map((p, i) => (
              <figure key={p.src.src} className="overflow-hidden rounded-[22px] bg-white shadow-[0_2px_4px_rgb(13_18_51/0.08),0_18px_40px_-16px_rgb(13_18_51/0.3)]">
                {/* The first photo is in the first screen on desktop: don't lazy-load it */}
                <Image src={p.src} alt={p.alt} sizes="(min-width: 1024px) 30vw, 92vw" loading={i === 0 ? "eager" : "lazy"} className="h-auto w-full" />
                {p.caption && <figcaption className="px-4 py-3 text-sm text-ink-soft">{p.caption}</figcaption>}
              </figure>
            ))}
          </aside>
        </div>
      </section>
    </div>
  );
}
