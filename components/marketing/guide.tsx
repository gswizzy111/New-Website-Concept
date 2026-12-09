import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { cta } from "@/components/brand";
import { ORG_ID, SITE, breadcrumbs } from "@/lib/seo";
import { GUIDES } from "@/lib/guides";

/**
 * A long-form guide page (/guides/*): header, real photos, the article, an
 * FAQ, the call to action and links to the other guides. Search engines get
 * Article, FAQPage and BreadcrumbList data built from the same content
 * readers see.
 */

export type GuideFaq = { q: string; a: string };
export type GuidePhoto = { src: StaticImageData; alt: string; caption?: string };

const PANEL_SHADOW = "shadow-[0_2px_4px_rgb(13_18_51/0.08),0_18px_40px_-16px_rgb(13_18_51/0.3)]";

function GuideFigure({ photo, sizes, className = "" }: { photo: GuidePhoto; sizes: string; className?: string }) {
  return (
    <figure className={`overflow-hidden rounded-[22px] bg-white ${PANEL_SHADOW} ${className}`}>
      <Image src={photo.src} alt={photo.alt} sizes={sizes} className="h-auto w-full" />
      {photo.caption && <figcaption className="px-4 py-3 text-sm text-ink-soft">{photo.caption}</figcaption>}
    </figure>
  );
}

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
  midCta = true,
  datePublished,
  dateModified,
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
  /** Repeat the call to action between the article and the FAQ */
  midCta?: boolean;
  /** First published, ISO 8601 with the New York offset (2026-12-08T22:31:43-05:00) */
  datePublished?: string;
  /** Last changed, ISO 8601 with the New York offset */
  dateModified?: string;
  children: React.ReactNode;
}) {
  const updated = dateModified ?? datePublished;
  const [firstPhoto] = photos;
  // Six others, starting after this guide in the list so each page links to a
  // different set (every guide still gets links from the hub and its neighbours)
  const others = GUIDES.filter((g) => g.href !== path);
  const at = Math.max(0, GUIDES.findIndex((g) => g.href === path));
  const moreGuides = [...others.slice(at), ...others.slice(0, at)].slice(0, 6);
  const ctaLink = (size: "md" | "lg") => (
    <Link href={ctaHref} className={cta({ size })}>
      {ctaLabel}
      <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
    </Link>
  );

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
        ...(datePublished && { datePublished }),
        ...(dateModified && { dateModified }),
        author: { "@type": "Organization", "@id": ORG_ID, name: "The Card Doc", url: `${SITE}/` },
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
            actions={ctaLink("lg")}
          />
          {updated && (
            <p className="hero-in mt-6 text-sm text-ink-soft" style={{ ["--d" as string]: 400 }}>
              Updated{" "}
              <time dateTime={updated}>
                {new Date(updated).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "long", day: "numeric", year: "numeric" })}
              </time>
            </p>
          )}
          {/* Phones and tablets: the first photo right under the hero. At lg
              and up it lives in the photo column instead; each copy is
              display:none at the other width, so screen readers and the
              (lazy) image loader only ever see one. */}
          {firstPhoto && (
            <GuideFigure photo={firstPhoto} sizes="(min-width: 640px) 36rem, 92vw" className="mt-10 max-w-xl lg:hidden" />
          )}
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
              "[&_a:not(.btn)]:font-semibold [&_a:not(.btn)]:text-cobalt [&_a:not(.btn)]:underline [&_a:not(.btn)]:underline-offset-4",
            ].join(" ")}
          >
            {children}

            {midCta && <div className="mt-10 border-t border-line pt-8">{ctaLink("md")}</div>}

            <h2 id="guide-faq">Questions</h2>
            <dl className="divide-y divide-line border-y border-line">
              {faq.map(({ q, a }) => (
                <div key={q} className="py-5">
                  <dt className="text-lg font-extrabold leading-snug text-ink">{q}</dt>
                  <dd className="mt-2 text-ink-soft">{a}</dd>
                </div>
              ))}
            </dl>

            <div className="mt-12">{ctaLink("lg")}</div>
          </article>

          <aside
            aria-label="Photos"
            className={`${photos.length > 1 ? "flex" : "hidden lg:flex"} flex-col gap-6 lg:sticky lg:top-28 lg:self-start`}
          >
            {photos.map((p, i) => (
              <GuideFigure
                key={p.src.src}
                photo={p}
                sizes="(min-width: 1024px) 30vw, 92vw"
                className={i === 0 ? "hidden lg:block" : undefined}
              />
            ))}
          </aside>
        </div>
      </section>

      {moreGuides.length > 0 && (
        <section aria-labelledby="more-guides" className="surface-chalk">
          <div className="wrap pb-20 md:pb-28">
            <div className="border-t border-line pt-12 md:pt-16">
              <h2 id="more-guides" className="font-display text-[2rem] leading-[1] font-extrabold text-ink md:text-[2.4rem]">
                More guides
              </h2>
              <ul className="mt-8 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                {moreGuides.map((g) => (
                  <li key={g.href}>
                    <Link
                      href={g.href}
                      className={`group flex h-full flex-col gap-3 rounded-[22px] bg-white p-6 ${PANEL_SHADOW} transition-transform duration-200 ease-[cubic-bezier(.16,1,.3,1)] hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0`}
                    >
                      <span className="font-display text-[1.6rem] leading-[1] font-extrabold text-ink group-hover:text-cobalt md:text-[1.75rem]">
                        {g.title}
                      </span>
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
        </section>
      )}
    </div>
  );
}
