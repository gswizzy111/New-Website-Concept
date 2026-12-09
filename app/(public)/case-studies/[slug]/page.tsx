import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, ArrowUpRight, Camera, ChevronRight, X } from "lucide-react";
import { BeforeAfter } from "@/components/motion/before-after";
import { AcrylicHolder, CtaPanel, Print, Seamless, cta } from "@/components/brand";
import { PageHero } from "@/components/marketing/page-hero";
import { CaseVideo } from "@/components/marketing/case-video";
import { CaseTile } from "@/components/marketing/case-tile";
import { JsonLd } from "@/components/seo/json-ld";
import { INSTAGRAM_URL, ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { PROCESS, REASONS } from "@/lib/about";
import {
  CASE_STUDIES,
  CASE_STUDIES_PATH,
  caseImages,
  casePath,
  caseStudy,
  type CasePhoto,
  type CaseStudy,
} from "@/lib/case-studies";
import { cn } from "@/lib/utils";

// Only the cards in lib/case-studies.ts have a page; anything else is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return CASE_STUDIES.map((c) => ({ slug: c.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const c = caseStudy(slug);
  if (!c) return {};
  const path = casePath(c);
  return withOg(path, {
    title: `${c.title} | The Card Doc`,
    description: c.summary,
    alternates: canonical(path),
    openGraph: { images: [{ url: c.thumb.src.src, width: c.thumb.src.width, height: c.thumb.src.height, alt: c.thumb.alt }] },
  });
}

const GUIDE = { href: "/guides/card-restoration", title: "Card Restoration: What It Fixes and How It Works" };
// "The results we show are our own work. We're upfront about what restoration can do, and what it can't."
const HONEST = REASONS.items.find((r) => r.title.startsWith("Genuine work"))?.body;

function structuredData(c: CaseStudy) {
  const url = `${SITE}${casePath(c)}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${url}#article`,
        headline: c.title,
        description: c.summary,
        url,
        mainEntityOfPage: url,
        image: caseImages(c).map((img) => `${SITE}${img.src}`),
        about: { "@type": "Thing", name: c.name },
        author: { "@id": ORG_ID },
        publisher: { "@id": ORG_ID },
        inLanguage: "en-US",
      },
      {
        ...breadcrumbs([
          { name: "Case Studies", path: CASE_STUDIES_PATH },
          { name: c.name, path: casePath(c) },
        ]),
        "@context": undefined,
      },
    ],
  };
}

/** One state of the card, or the card whole, as a print (or on the studio sweep when shot on white). */
function CasePrint({ photo, sizes, priority }: { photo: CasePhoto; sizes: string; priority?: boolean }) {
  const chip = photo.label && (
    <span className={cn("ba-label left-3", photo.label === "After" && "ba-label-after")}>{photo.label}</span>
  );
  return (
    <figure className="m-0">
      {photo.seamless ? (
        <Seamless src={photo.src} alt={photo.alt} aspect={photo.aspect} inset="4% 4% 3%" sizes={sizes} priority={priority}>
          {chip}
        </Seamless>
      ) : (
        <Print
          src={photo.src}
          alt={photo.alt}
          aspect={photo.aspect}
          position={photo.position}
          fit={photo.fit}
          matte={photo.matte}
          sizes={sizes}
          priority={priority}
        >
          {chip}
        </Print>
      )}
      {photo.caption && <figcaption className="mt-3 px-1 text-[15px] font-semibold leading-snug text-ink-soft">{photo.caption}</figcaption>}
    </figure>
  );
}

/** "The damage" or "After restoration": the site's own words, one per line. */
function FactList({ title, items, tone }: { title: string; items: string[]; tone: "before" | "after" }) {
  const after = tone === "after";
  return (
    <div className={cn("rounded-2xl p-6 md:p-8", after ? "bg-sun-tint" : "bg-chalk")}>
      <h3 className="flex items-center gap-3 font-display text-[28px] font-black leading-none text-ink md:text-[32px]">
        <span aria-hidden className={cn("h-[18px] w-[13px] shrink-0 rounded-[3px]", after ? "bg-sun-deep" : "bg-ink")} />
        {title}
      </h3>
      <ul className="mt-5 divide-y divide-line border-t border-line">
        {items.map((item) => (
          <li key={item} className="py-3.5 text-[16px] leading-relaxed text-ink md:text-[17px]">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default async function CaseStudyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const c = caseStudy(slug);
  if (!c) notFound();

  const others = CASE_STUDIES.filter((o) => o.slug !== c.slug);
  const fixHref = `/what-we-can-fix#${c.fixAnchor}`;
  const hasFacts = c.damage.length > 0 || c.result.length > 0;
  const sideBySide = hasFacts && c.photos.length === 1;

  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structuredData(c)} />

      {/* ── The card ─────────────────────────────────────────────────── */}
      <section className="surface-chalk">
        <div className="wrap grid items-center gap-x-16 gap-y-12 pt-8 pb-14 md:pt-12 md:pb-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)]">
          <div className="min-w-0">
            <nav aria-label="Breadcrumb" className="hero-in mb-7 md:mb-9">
              <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[15px] font-semibold text-ink-soft">
                <li>
                  <Link href={CASE_STUDIES_PATH} className="tlink">
                    Case Studies
                  </Link>
                </li>
                <li aria-hidden>
                  <ChevronRight className="size-4" strokeWidth={2} />
                </li>
                <li aria-current="page" className="text-ink">
                  {c.name}
                </li>
              </ol>
            </nav>
            <PageHero
              eyebrow="Case study"
              title={c.title}
              lead={c.lead}
              actions={
                <>
                  <Link href="/tier-selection" className={cta({ size: "lg" })}>
                    Book Restoration
                    <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                  </Link>
                  <Link href={fixHref} className={cta({ tone: "outline", size: "lg" })}>
                    What We Can Fix
                  </Link>
                </>
              }
            />
            <ul aria-label="About this card" className="hero-in mt-8 flex flex-wrap gap-2.5" style={{ ["--d" as string]: 380 }}>
              {[c.kind, c.detail].filter((f): f is string => Boolean(f)).map((fact) => (
                <li
                  key={fact}
                  className="inline-flex min-h-9 items-center rounded-full bg-white px-3.5 text-sm font-bold text-ink shadow-[0_0_0_1px_var(--line)]"
                >
                  {fact}
                </li>
              ))}
            </ul>
          </div>

          <div className="hero-in relative mx-auto w-full min-w-0" style={{ ["--d" as string]: 140 }}>
            {c.slider ? (
              <AcrylicHolder tone="light" title={c.name} detail={c.detail} className="mx-auto max-w-[32rem]">
                <BeforeAfter
                  before={c.slider.before}
                  after={c.slider.after}
                  beforeAlt={c.slider.beforeAlt}
                  afterAlt={c.slider.afterAlt}
                  sizes="(min-width: 1024px) 480px, 92vw"
                  priority
                />
              </AcrylicHolder>
            ) : c.reel ? (
              <div className="mx-auto w-full max-w-[19rem] md:max-w-[22rem]">
                <CaseVideo reel={c.reel} priority />
                <a
                  href={c.reel.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tlink mt-5 inline-flex items-center gap-1.5 px-1 text-sm font-bold text-ink"
                >
                  Open on {c.reel.platform}
                  <ArrowUpRight aria-hidden className="size-4" strokeWidth={2} />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
            ) : c.hero ? (
              <div className="mx-auto w-full max-w-[30rem]">
                <CasePrint photo={c.hero} sizes="(min-width: 1024px) 480px, 92vw" priority />
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* ── What it came in with, how it came out, more photos ──────── */}
      {(hasFacts || c.photos.length > 0) && (
        <section aria-labelledby="case-heading" className="surface-white">
          <div className="wrap section-y">
            <h2 id="case-heading" data-reveal className="display-md text-ink">
              {c.name}, before and after
            </h2>

            {/* One photo sits beside the notes; two or more get their own row under them. */}
            <div className={cn("mt-10 grid gap-10 md:mt-12", sideBySide && "md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] md:items-start md:gap-14")}>
              {hasFacts && (
                <div
                  data-reveal="stagger"
                  className={cn("grid gap-5 md:gap-6", c.damage.length > 0 && c.result.length > 0 && !sideBySide && "md:grid-cols-2")}
                >
                  {c.damage.length > 0 && <FactList title="The damage" items={c.damage} tone="before" />}
                  {c.result.length > 0 && <FactList title="After restoration" items={c.result} tone="after" />}
                </div>
              )}

              {c.photos.length > 0 && (
                <div
                  data-reveal="stagger"
                  className={cn("grid gap-6 md:gap-8", c.photos.length > 1 && "md:grid-cols-2 md:items-start")}
                >
                  {c.photos.map((p) => (
                    <CasePrint
                      key={p.src.src}
                      photo={p}
                      sizes={c.photos.length > 1 ? "(min-width: 768px) 46vw, 92vw" : "(min-width: 768px) 320px, 92vw"}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* ── The honest part ─────────────────────────────────────────── */}
      <section aria-labelledby="honest-heading" className="surface-ink">
        <div className="wrap section-y grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <div data-reveal>
            <h2 id="honest-heading" className="display-md text-white">
              The honest part
            </h2>
            <p className="lead mt-6 text-on-dark-muted">{PROCESS.honesty}</p>
            {HONEST && <p className="mt-4 max-w-[56ch] text-[17px] leading-relaxed text-on-dark-muted">{HONEST}</p>}
            <div className="mt-9 flex flex-wrap items-center gap-x-3 gap-y-2.5">
              <p className="label-caps mr-2 text-[26px] leading-none text-sun md:text-[30px]">We never</p>
              <ul className="contents">
                {PROCESS.never.map((item) => (
                  <li
                    key={item}
                    className="inline-flex min-h-9 items-center gap-2 rounded-full bg-ink-2 px-3.5 text-sm font-bold text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18)]"
                  >
                    <X aria-hidden className="size-3.5 text-sun" strokeWidth={2.5} />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <ul data-reveal="stagger" aria-label="Read more" className="flex flex-col gap-4 self-start">
            {[
              { href: GUIDE.href, label: "Guide", title: GUIDE.title },
              { href: fixHref, label: c.kind === "TCG" ? "TCG" : "Sports cards", title: "What we can (and can't) fix" },
              { href: "/tier-selection", label: "Restoration", title: "Restoration Pricing" },
            ].map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className="group flex items-center justify-between gap-5 rounded-2xl bg-ink-2 px-6 py-5 shadow-[inset_0_0_0_1px_var(--line-dark)] transition-colors duration-200 hover:bg-[#1d2556] md:px-7"
                >
                  <span className="min-w-0">
                    <span className="label-caps block text-[14px] tracking-[0.08em] text-sun">{l.label}</span>
                    <span className="mt-1.5 block font-display text-[24px] font-extrabold leading-[1] text-white md:text-[26px]">{l.title}</span>
                  </span>
                  <ArrowRight
                    aria-hidden
                    className="size-5 shrink-0 text-sun transition-transform duration-200 group-hover:translate-x-[3px] motion-reduce:transition-none"
                    strokeWidth={2}
                  />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ── Call to action ──────────────────────────────────────────── */}
      <section className="surface-chalk">
        <div className="wrap py-16 md:py-24">
          <CtaPanel
            tone="cobalt"
            title="Not sure if your card qualifies?"
            lead={
              <>
                DM us a photo on Instagram at{" "}
                <a
                  href={INSTAGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-white underline decoration-sun decoration-2 underline-offset-4 hover:decoration-white"
                >
                  @the_card_doc
                </a>{" "}
                before placing an order.
              </>
            }
            actions={
              <>
                <Link href="/tier-selection" className={cta({ size: "lg" })}>
                  Book Restoration
                  <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                </Link>
                <a href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" className={cta({ tone: "outline-light", size: "lg" })}>
                  <Camera aria-hidden className="size-5" strokeWidth={1.75} />
                  DM us on Instagram
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </>
            }
          />
        </div>
      </section>

      {/* ── The other cases ─────────────────────────────────────────── */}
      <section aria-labelledby="more-heading" className="surface-white">
        <div className="wrap section-y">
          <div data-reveal className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6">
            <h2 id="more-heading" className="display-md text-ink">
              More case studies
            </h2>
            <Link href={CASE_STUDIES_PATH} className={cta({ tone: "outline", size: "md" })}>
              All case studies
              <ArrowRight aria-hidden className="size-4" strokeWidth={2} />
            </Link>
          </div>
          <ul
            data-reveal="stagger"
            className="no-scrollbar -mx-[var(--gut)] mt-10 flex snap-x snap-mandatory gap-6 overflow-x-auto px-[var(--gut)] pt-2 pb-6 md:mx-0 md:mt-12 md:grid md:grid-cols-3 md:gap-8 md:overflow-visible md:px-0 lg:grid-cols-5"
          >
            {others.map((o, i) => (
              <li key={o.slug} className="w-[66%] max-w-[260px] shrink-0 snap-start md:w-auto md:max-w-none">
                <CaseTile study={o} index={i} compact sizes="(min-width: 1024px) 220px, (min-width: 768px) 30vw, 62vw" />
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
