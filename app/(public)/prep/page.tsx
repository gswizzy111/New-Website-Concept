import Link from "next/link";
import { ArrowRight, ClipboardCheck, Clock, Hammer, Plus, X } from "lucide-react";
import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { PixelViewContent } from "@/components/pixel-view-content";
import { PageHero } from "@/components/marketing/page-hero";
import { ReviewsBand } from "@/components/marketing/comic-reviews";
import { TrustPills } from "@/components/marketing/trust-pills";
import { JsonLd } from "@/components/seo/json-ld";
import { ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { BulkSwitch } from "@/app/(public)/tier-selection/bulk-switch";
import { BULK_PLANS, bulkPriceCents } from "@/lib/bulk-pricing";
import { Print, SectionHead, cta } from "@/components/brand";
import { GUIDES } from "@/lib/guides";
import bulbasaurDelta from "@/public/home/prep-bulbasaur-delta.jpg";
import { FAQ_SECTIONS, type FaqItem } from "../faq/faq-data";

// Prep questions shown at the bottom, taken word for word from the FAQ
// (by question, so an FAQ edit shows here too).
const PREP_QUESTIONS = [
  "What's the difference between prep and restoration?",
  "What if you find damage while prepping my card?",
  "I'm not sure if I need restoration — what should I book?",
  "How will my cards be shipped back?",
  "Can I cancel my order?",
];
const PREP_FAQ: FaqItem[] = PREP_QUESTIONS.flatMap((q) =>
  FAQ_SECTIONS.flatMap((s) => s.items).filter((it) => it.q === q)
);


// Static, refreshed every minute; prep settings and testimonial saves in this
// site's admin refresh it at once (revalidatePath in their admin routes).
export const revalidate = 60;

export const metadata: Metadata = withOg("/prep", {
  title: "PSA Prep: Grading Prep for PSA, BGS & CGC | The Card Doc",
  description: "Card grading prep before you submit to PSA, BGS or CGC: surface cleaning and submission-ready packing. $25/card under $1,500; 2% of declared value above.",
  alternates: canonical("/prep"),
}, {
  src: bulbasaurDelta,
  alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
});

async function getPrepPrices() {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("store_config")
      .select("key, value")
      .in("key", ["prep_standard_price_cents", "prep_pre_grade_price_cents", "prep_slab_crack_price_cents", "prep_open"]);
    const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
    return {
      standardPriceCents: parseInt(map.prep_standard_price_cents ?? "2500", 10),
      preGradePriceCents: parseInt(map.prep_pre_grade_price_cents ?? "500", 10),
      slabCrackPriceCents: parseInt(map.prep_slab_crack_price_cents ?? "700", 10),
      isOpen: (map.prep_open ?? "true") !== "false",
    };
  } catch {
    return { standardPriceCents: 2500, preGradePriceCents: 500, slabCrackPriceCents: 700, isOpen: true };
  }
}

function fmt(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

// Cards $1,500 and over are priced at 2% of declared value; bulk pricing takes
// its percent off that too (10% off 2% = 1.8%, 15% off = 1.7%)
const HIGH_VALUE_EXAMPLES_CENTS = [Math.round(200000 * 0.02), Math.round(500000 * 0.02)] as const;

function valueRate(percent: number) {
  return `${Number((2 * (100 - percent) / 100).toFixed(2))}%`;
}

export default async function PrepPage() {
  const prices = await getPrepPrices();
  const structured = [
    {
      "@context": "https://schema.org",
      "@type": "Service",
      "@id": `${SITE}/prep#service`,
      name: "PSA Prep",
      serviceType: "Trading card grading submission prep",
      description: "Grade-ready submission prep for PSA, BGS & CGC.",
      url: `${SITE}/prep`,
      provider: { "@id": ORG_ID },
      areaServed: ["US", "PR"],
      offers: {
        "@type": "Offer",
        name: "Cards under $1,500",
        price: (prices.standardPriceCents / 100).toFixed(2),
        priceCurrency: "USD",
        url: `${SITE}/prep`,
      },
    },
    breadcrumbs([{ name: "PSA Prep", path: "/prep" }]),
  ];

  const NOT_INCLUDED = ["Crease work", "Edge & corner work", "Dent removal", "Any restorative work"];
  const priceCls = "font-display text-[64px] font-black leading-[0.82] tracking-[-0.01em] text-ink tabular-nums lining-nums md:text-[80px]";
  const wasCls = "mb-1 text-base font-semibold text-ink-soft line-through";

  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structured} />
      <PixelViewContent contentName="PSA Prep" contentCategory="Prep" />

      {/* Paused: a sun notice across the top of the page */}
      {!prices.isOpen && (
        <div className="surface-sun border-b border-ink/10">
          <div className="wrap flex items-center gap-4 py-5 md:py-6">
            <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-ink text-sun">
              <Clock className="size-5" strokeWidth={1.75} />
            </span>
            <p className="text-base font-bold leading-snug text-ink md:text-lg">Prep is temporarily paused — check back soon.</p>
          </div>
        </div>
      )}

      <section aria-labelledby="prep-pricing-heading" className="surface-chalk">
        {/* Phones: one flex column (both grids below are display: contents), so the
            pricing card comes right after the hero and the warning photo follows it
            (order-1). The warning holds nothing focusable, so tab order is unchanged.
            From md up the grids are back and nothing moves. */}
        <div className="wrap pt-6 pb-16 md:pt-10 md:pb-24 max-md:flex max-md:flex-col max-md:gap-10">
          {/* Header, with the cleaning warning and the Bulbasaur Delta Species photo */}
          <div className="contents grid-cols-[minmax(0,1fr)] items-center gap-x-16 gap-y-7 md:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
            <div>
              <PageHero
                eyebrow="Prep Service"
                title="Get Your Cards Grade-Ready"
                lines={["Get Your Cards", "Grade-Ready"]}
                lead={<>We surface-clean and prep your cards so they&apos;re submission-ready. Graders make their own call, so no grade is ever guaranteed.</>}
              />
              <TrustPills align="start" className="hero-in mt-8 hidden md:block" />
            </div>
            {/* The warning, then the Ditto (Bulbasaur, EX Delta Species) photo. */}
            {/* Side by side and compact, so the prices start in the first screen. */}
            <figure className="hero-in m-0 grid w-full max-md:order-1 grid-cols-[minmax(0,1fr)_7.5rem] items-center gap-x-5 sm:grid-cols-[minmax(0,1fr)_9.5rem] lg:grid-cols-[minmax(0,1fr)_15.5rem]">
              <h2 className="caps font-display text-[clamp(1.5rem,6vw,2.125rem)] font-black leading-[0.95] tracking-[0.005em] text-ink [text-wrap:balance]">
                <span className="mb-3 block h-1.5 w-14 rounded-full bg-sun" aria-hidden />
                DONT LEAVE <span className="text-cobalt">DIRT or RESIDUE</span> on your card before Grading!
              </h2>
              <Print
                src={bulbasaurDelta}
                alt="A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it"
                aspect="900/1200"
                tilt={2.5}
                lift
                priority
                sizes="(min-width: 1024px) 248px, 152px"
                className="w-full"
              />
            </figure>
          </div>

          <div className="contents gap-10 md:mt-10 md:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-start lg:gap-12">
            {/* Pricing, per number of cards (bulk pricing, lib/bulk-pricing.ts), as on the Restorations page */}
            <BulkSwitch stacked note="Bulk pricing is applied automatically at checkout to every card. Add-ons and shipping aren't discounted.">
              <div className="overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_var(--line),var(--panel-shadow)]">
                <div className="surface-ink px-6 py-6 md:px-8 md:py-7">
                  <h2 id="prep-pricing-heading" className="display-md text-white">Prep Pricing</h2>
                  <p className="mt-2.5 text-[15px] font-medium text-on-dark-muted">Per card — price based on declared value</p>
                </div>

                <div className="divide-y divide-line">
                  <div className="flex flex-col gap-5 px-6 py-7 sm:flex-row sm:items-end sm:justify-between sm:gap-6 md:px-8">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2.5 font-display text-[28px] font-extrabold leading-none text-ink">
                        <span aria-hidden className="h-[18px] w-[13px] shrink-0 rounded-[3px] bg-cobalt" />
                        Cards under $1,500
                      </p>
                      <p className="mt-2.5 text-[15px] leading-relaxed text-ink-soft">Surface clean, penny sleeve + semi-rigid holder</p>
                    </div>
                    <div className="shrink-0 sm:text-right">
                      {/* One price per plan; the switch above shows the chosen one */}
                      {BULK_PLANS.map((p) => (
                        <div key={p.id} data-plan={p.id} className="flex flex-wrap items-end gap-x-3 sm:justify-end">
                          {p.percent > 0 && (
                            <span className={wasCls} aria-label={`was ${fmt(prices.standardPriceCents)}`}>{fmt(prices.standardPriceCents)}</span>
                          )}
                          <span className={priceCls}>{fmt(bulkPriceCents(prices.standardPriceCents, p.percent))}</span>
                        </div>
                      ))}
                      <p className="label-caps mt-2.5 text-[13px] text-cobalt">per card</p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-5 px-6 py-7 sm:flex-row sm:items-end sm:justify-between sm:gap-6 md:px-8">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2.5 font-display text-[28px] font-extrabold leading-none text-ink">
                        <span aria-hidden className="h-[18px] w-[13px] shrink-0 rounded-[3px] bg-sun-deep" />
                        Cards $1,500 and over
                      </p>
                      {/* The examples per plan; the switch above shows the chosen one */}
                      {BULK_PLANS.map((p) => (
                        <p key={p.id} data-plan={p.id} className="mt-2.5 text-[15px] leading-relaxed text-ink-soft">
                          {/* One inline box (the shown plan's <p> is display: flex): a wrap
                              falls after the dot, never before it; from md up each example stays on one line */}
                          <span>
                            e.g. <span className="md:whitespace-nowrap">$2,000 card = {fmt(bulkPriceCents(HIGH_VALUE_EXAMPLES_CENTS[0], p.percent))}&nbsp;&nbsp;·</span>{" "}
                            <span className="md:whitespace-nowrap">$5,000 card = {fmt(bulkPriceCents(HIGH_VALUE_EXAMPLES_CENTS[1], p.percent))}</span>
                          </span>
                        </p>
                      ))}
                    </div>
                    <div className="shrink-0 sm:text-right">
                      {/* One rate per plan (2% of value, less the bulk percent) */}
                      {BULK_PLANS.map((p) => (
                        <div key={p.id} data-plan={p.id} className="flex flex-wrap items-end gap-x-3 sm:justify-end">
                          {p.percent > 0 && (
                            <span className={wasCls} aria-label="was 2%">2%</span>
                          )}
                          <span className={priceCls}>{valueRate(p.percent)}</span>
                        </div>
                      ))}
                      <p className="label-caps mt-2.5 text-[13px] text-cobalt">of declared value</p>
                    </div>
                  </div>
                </div>

                <div className="border-t border-line bg-chalk/60 px-6 py-6 md:px-8">
                  {prices.isOpen ? (
                    <Link href="/prep/order" className={cta({ size: "lg", className: "w-full" })}>
                      Order Prep
                      <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                    </Link>
                  ) : (
                    <div className="flex min-h-[58px] w-full cursor-not-allowed items-center justify-center rounded-full bg-white font-display text-lg font-extrabold uppercase tracking-[0.05em] text-ink-soft shadow-[inset_0_0_0_1.5px_var(--line)]">
                      Currently Paused
                    </div>
                  )}
                </div>
              </div>
            </BulkSwitch>

            <div className="flex flex-col gap-8 max-md:order-1">
              {/* Not included */}
              <div className="rounded-2xl bg-white p-6 shadow-[0_0_0_1px_var(--line)] md:p-8">
                <p className="eyebrow text-cobalt">Prep does not include:</p>
                <ul className="mt-5 grid gap-x-6 gap-y-3 min-[400px]:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                  {NOT_INCLUDED.map((item) => (
                    <li key={item} className="flex items-center gap-3 text-[15px] font-bold text-ink">
                      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-chalk text-ink">
                        <X className="size-3.5" strokeWidth={2.75} />
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="mt-7 border-t border-line pt-6 text-[15px] text-ink">
                  Need restoration?{" "}
                  <Link href="/tier-selection" className="tlink font-bold text-cobalt">
                    See our Restoration tiers
                  </Link>
                </p>
                <p className="mt-3 text-sm text-ink-soft">
                  <Link href="/guides/why-prep-cards-before-psa-grading" className="tlink font-semibold text-ink-soft hover:text-cobalt">
                    Why prep before PSA grading
                  </Link>
                </p>
              </div>

              {/* From the FAQ (faq-data.ts), the owner's words: who submits to the grader */}
              <div className="rounded-2xl bg-white p-6 shadow-[0_0_0_1px_var(--line)] md:p-8">
                <h2 className="font-display text-[24px] font-extrabold leading-tight text-ink">Do you submit my card to PSA for me?</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">
                  No. We ship your card back to you in a fresh penny sleeve and Card Saver, and you submit to PSA, BGS, CGC, or any grader yourself.
                </p>
              </div>

              {/* Add-ons */}
              <div>
                <h2 className="display-sm text-ink">Available Add-Ons</h2>
                <ul className="mt-5 grid gap-4">
                  {[
                    {
                      Icon: ClipboardCheck,
                      title: "Pre-Grade Assessment",
                      price: prices.preGradePriceCents,
                      body: "We assess each card and give you an estimated grade before you submit — so you know what to expect.",
                    },
                    {
                      Icon: Hammer,
                      title: "Slab Crack",
                      price: prices.slabCrackPriceCents,
                      body: "Already graded? We carefully crack the slab and include the raw card in your prep order.",
                    },
                  ].map(({ Icon, title, price, body }) => (
                    <li key={title} className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-4 rounded-2xl bg-white p-5 shadow-[0_0_0_1px_var(--line)] md:p-6">
                      <span aria-hidden className="grid size-11 place-items-center rounded-xl bg-cobalt-wash text-cobalt">
                        <Icon className="size-5" strokeWidth={1.75} />
                      </span>
                      <div>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <h3 className="font-display text-[24px] font-extrabold leading-none text-ink">{title}</h3>
                          <span className="font-display text-[24px] font-black leading-none text-cobalt tabular-nums">+{fmt(price)}/card</span>
                        </div>
                        <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">{body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-sm text-ink-soft">Add-ons are selected during the order process.</p>
              </div>
            </div>
          </div>
          {/* Related guides: each guide's own title (lib/guides.ts); the prep
              guide is already linked in the "Prep does not include" panel. */}
          <nav aria-labelledby="prep-guides-heading" className="max-md:order-1 md:mt-12">
            <h2 id="prep-guides-heading" className="label-caps text-[13px] text-ink-soft">Related guides</h2>
            <ul className="mt-1 flex flex-wrap gap-x-6">
              {["/guides/is-it-ok-to-clean-cards-before-grading", "/guides/prep-vs-restoration"]
                .flatMap((href) => GUIDES.filter((g) => g.href === href))
                .map((g) => (
                  <li key={g.href}>
                    <Link href={g.href} className="tlink min-h-11 text-[15px] font-semibold text-ink-soft hover:text-cobalt">
                      {g.title}
                    </Link>
                  </li>
                ))}
            </ul>
          </nav>
          {/* Phones: the trust facts follow the prices, as on the Restorations page. */}
          <TrustPills align="start" className="max-md:order-1 md:hidden" />
        </div>
      </section>

      <ReviewsBand title="What Our Customers Say" compact id="prep-reviews-heading" />

      {/* Prep questions, word for word from the FAQ */}
      <section aria-labelledby="prep-faq-heading" className="surface-chalk">
        <div className="wrap section-y">
          <SectionHead
            id="prep-faq-heading"
            title="Questions about prep"
            size="md"
            actions={
              <Link href="/faq" className={cta({ tone: "outline", size: "md" })}>
                All questions
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            }
          />
          <div className="mt-8 flex max-w-4xl flex-col gap-2.5 md:mt-10">
            {PREP_FAQ.map((item) => (
              <details
                key={item.q}
                className="group rounded-[18px] bg-white shadow-[0_0_0_1px_var(--line)] transition-shadow duration-200 open:shadow-[0_0_0_1.5px_var(--ink),var(--panel-shadow)] motion-reduce:transition-none"
              >
                <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-4 rounded-[18px] px-5 py-4 text-[17px] leading-snug font-bold text-ink select-none focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-cobalt md:px-6 md:text-[18px] [&::-webkit-details-marker]:hidden">
                  <span className="flex-1">{item.q}</span>
                  <span
                    aria-hidden
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-chalk text-ink transition-[rotate,background-color] duration-300 ease-[var(--ease-out)] group-hover:bg-cobalt-wash group-open:rotate-45 group-open:bg-sun motion-reduce:transition-none"
                  >
                    <Plus className="size-4" strokeWidth={2.5} />
                  </span>
                </summary>
                <p className="max-w-[65ch] px-5 pb-6 text-[16px] leading-relaxed text-ink-soft md:px-6 md:text-[17px]">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
