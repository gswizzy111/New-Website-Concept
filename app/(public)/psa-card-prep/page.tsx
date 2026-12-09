import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, ClipboardCheck, Hammer, MapPin, Search, Sparkles, Layers, X } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { BULK_PLANS, bulkPriceCents } from "@/lib/bulk-pricing";
import { CtaPanel, Print, SectionHead, Sticker, cta } from "@/components/brand";
import { FAQ_SECTIONS } from "@/app/(public)/faq/faq-data";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

/**
 * Pillar page for "PSA card prep" searches. "PSA prep" alone is swamped by
 * medical results, so every heading says "card". Prices come from
 * store_config exactly as /prep loads them, bulk pricing from
 * lib/bulk-pricing.ts; nothing here is hard-coded but the $1,500 / 2% rule,
 * which /prep and the prep checkout keep in code too.
 */

const PATH = "/psa-card-prep";

export const dynamic = "force-dynamic";

export const metadata: Metadata = withOg(PATH, {
  title: "PSA Card Prep Service: Grading Prep for Trading Cards | The Card Doc",
  description:
    "PSA card prep for trading cards: a surface clean and inspection so your cards are submission-ready for PSA, BGS or CGC. You submit to the grader yourself.",
  alternates: canonical(PATH),
}, {
  src: prepBulbasaur,
  alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
});

// Same query and fallbacks as app/(public)/prep/page.tsx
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

// Cards $1,500 and over are 2% of declared value, less the bulk percent (as on /prep)
const HIGH_VALUE_EXAMPLE_CENTS = Math.round(200000 * 0.02);
function valueRate(percent: number) {
  return `${Number((2 * (100 - percent) / 100).toFixed(2))}%`;
}

// Five answers from the FAQ, word for word, minus the "tip graders off" sentence
const FAQ_PICKS = [
  "Do you submit my card to PSA for me?",
  "What if you find damage while prepping my card?",
  "How will my cards be shipped back?",
  "Can I cancel my order?",
  "Where are you located?",
];
const FAQ_ITEMS = FAQ_PICKS.flatMap((q) => {
  const item = FAQ_SECTIONS.flatMap((s) => s.items).find((i) => i.q === q);
  if (!item) return [];
  return [{ q: item.q, a: item.a.replace(/\s*[^.]*tip graders off[^.]*\./i, "") }];
});

// The guide's own words (app/(public)/guides/why-prep-cards-before-psa-grading)
const ON_YOUR_CARD = [
  { title: "Fingerprints.", body: "One touch leaves a print, and holo and chrome cards show every one of them under a grader's light." },
  { title: "Skin oils.", body: "Oils leave a smudge or film on the surface and hold on to dust." },
  { title: "Dust and debris.", body: "Specks on the surface can read as marks, and whatever is on the card goes into the slab with it." },
  { title: "Dirt and grime.", body: "Years in boxes, binders and old sleeves leave a layer you may not notice until the card is under light." },
  { title: "Residue and film.", body: "Haze and residue from storage and handling dull the surface and can look like wear." },
];

const INCLUDED = [
  {
    Icon: Sparkles,
    title: "Surface clean",
    body: "Each card is surface-cleaned. Prep removes what can safely be removed before the card is graded.",
  },
  {
    Icon: Search,
    title: "Full inspection",
    body: "Prep also catches damage you may have missed, before you pay to grade it. If we find damage while prepping, we let you know and you decide whether to add restoration.",
  },
  {
    Icon: Layers,
    title: "Penny sleeve + Card Saver",
    body: "Each card is returned in a fresh penny sleeve and Card Saver, ready for you to submit.",
  },
];

const NOT_INCLUDED = ["Crease work", "Edge & corner work", "Dent removal", "Any restorative work"];

export default async function PsaCardPrepPage() {
  const prices = await getPrepPrices();

  const structured = [
    {
      "@context": "https://schema.org",
      "@type": "Service",
      "@id": `${SITE}${PATH}#service`,
      name: "PSA Card Prep Service",
      serviceType: "Trading card grading submission prep",
      description: "Surface clean and inspection so trading cards are submission-ready for PSA, BGS or CGC.",
      url: `${SITE}${PATH}`,
      provider: { "@id": ORG_ID },
      areaServed: ["US", "PR"],
      offers: BULK_PLANS.map((p) => ({
        "@type": "Offer",
        name: p.percent > 0 ? `Cards under $1,500, ${p.label}` : "Cards under $1,500",
        price: (bulkPriceCents(prices.standardPriceCents, p.percent) / 100).toFixed(2),
        priceCurrency: "USD",
        eligibleQuantity: { "@type": "QuantitativeValue", minValue: p.minCards, unitText: "cards" },
        url: `${SITE}/prep`,
      })),
    },
    breadcrumbs([{ name: "PSA Card Prep Service", path: PATH }]),
  ];

  const seePricing = (
    <Link href="/prep" className={cta({ size: "lg" })}>
      See PSA prep pricing
      <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
    </Link>
  );

  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structured} />

      {/* ── First screen: what it is, a real prep photo, the way to pricing ── */}
      <section className="surface-chalk">
        <div className="wrap grid grid-cols-[minmax(0,1fr)] items-center gap-x-16 gap-y-10 pt-10 pb-16 md:pt-16 md:pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <PageHero
            eyebrow="Trading Card Grading Prep"
            title="PSA Card Prep Service"
            lines={["PSA Card Prep", "Service"]}
            lead="We surface-clean and inspect your trading cards so they're submission-ready for PSA, BGS or CGC, and you submit to the grader yourself."
            actions={seePricing}
          />
          <div className="relative mx-auto w-full max-w-[17rem] sm:max-w-[20rem] lg:max-w-none">
            <Print
              src={prepBulbasaur}
              alt="A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it"
              aspect="900/1200"
              tilt={-2.5}
              lift
              priority
              enterDelay={120}
              sizes="(min-width: 1024px) 384px, 320px"
              className="w-full"
            />
            <Sticker tone="sun" size="lg" tilt={-4} pop className="absolute -bottom-4 -left-3 sm:-left-6">
              We do all cards.
            </Sticker>
          </div>
        </div>
      </section>

      {/* ── Why prep ── */}
      <section aria-labelledby="why-prep-heading" className="surface-white">
        <div className="wrap section-y grid grid-cols-[minmax(0,1fr)] gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] lg:gap-16">
          <div>
            <SectionHead
              id="why-prep-heading"
              size="md"
              title="Why prep cards before PSA grading"
              lead="Unless you want to send your cards in with fingerprints, oils, dirt and grime on them, prep is the step you don't skip. Everything on a card's surface goes to the grader with it, and all of it can count against your final grade."
            />
            <ul className="mt-10 grid gap-x-8 gap-y-6 sm:grid-cols-2">
              {ON_YOUR_CARD.map(({ title, body }) => (
                <li key={title} className="border-t-2 border-ink pt-4">
                  <p className="font-display text-[26px] font-extrabold leading-none text-ink">{title}</p>
                  <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">{body}</p>
                </li>
              ))}
              <li className="rounded-2xl bg-sun-tint p-5">
                <p className="font-display text-[26px] font-extrabold leading-none text-ink">A slab is permanent</p>
                <p className="mt-2 text-[15px] leading-relaxed text-ink">
                  Once a card is graded, that grade is on the label. Cleaning it before you submit is the cheap, easy moment.
                </p>
              </li>
            </ul>
            <p className="mt-10 text-[15px] text-ink">
              <Link href="/guides/why-prep-cards-before-psa-grading" className="tlink font-bold text-cobalt">
                Read why prep matters before PSA grading
              </Link>
            </p>
          </div>
          <Print
            src={prepMicroscope}
            alt="Cleaning the back of a Pokémon card under a digital microscope during PSA prep"
            aspect="4/5"
            position="50% 42%"
            tilt={2}
            sizes="(min-width: 1024px) 320px, 80vw"
            className="mx-auto w-full max-w-[18rem] lg:sticky lg:top-28 lg:max-w-none lg:self-start"
          />
        </div>
      </section>

      {/* ── What's included ── */}
      <section aria-labelledby="included-heading" className="surface-ink">
        <div className="wrap section-y">
          <SectionHead id="included-heading" tone="dark" size="md" title="What's included in PSA card prep" />
          <ol className="mt-10 grid gap-5 md:grid-cols-3">
            {INCLUDED.map(({ Icon, title, body }, i) => (
              <li key={title} className="rounded-2xl bg-ink-2 p-6 shadow-[0_0_0_1px_var(--line-dark)] md:p-7">
                <div className="flex items-center justify-between">
                  <span aria-hidden className="grid size-12 place-items-center rounded-xl bg-sun text-ink">
                    <Icon className="size-6" strokeWidth={1.75} />
                  </span>
                  <span aria-hidden className="font-display text-[44px] font-black leading-none text-sun tabular-nums">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                </div>
                <h3 className="mt-6 font-display text-[28px] font-extrabold leading-none text-white">{title}</h3>
                <p className="mt-3 text-[15px] leading-relaxed text-on-dark-muted">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ── What it isn't ── */}
      <section aria-labelledby="isnt-heading" className="surface-chalk">
        <div className="wrap section-y">
          <SectionHead id="isnt-heading" size="md" title="What PSA card prep isn't" />
          <div className="mt-10 grid gap-5 lg:grid-cols-2">
            <div className="rounded-2xl bg-white p-6 shadow-[0_0_0_1px_var(--line)] md:p-8">
              <h3 className="display-sm text-ink">Not restoration</h3>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-soft">
                Prep is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative.
              </p>
              <ul className="mt-6 grid gap-x-6 gap-y-3 min-[400px]:grid-cols-2">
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
            </div>
            <div className="rounded-2xl bg-white p-6 shadow-[0_0_0_1px_var(--line)] md:p-8">
              <h3 className="display-sm text-ink">No grade guarantee</h3>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-soft">
                Graders make their own call, so no grade is ever guaranteed. Prep makes a card submission-ready. It doesn&apos;t change its physical condition.
              </p>
              <p className="mt-6 text-[15px] leading-relaxed text-ink-soft">
                What prep aims to do is keep fingerprints, oils, dirt and grime from being the reason a card falls short.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ── Pricing (store_config + lib/bulk-pricing.ts, as on /prep) ── */}
      <section aria-labelledby="pricing-heading" className="surface-white">
        <div className="wrap section-y">
          <SectionHead id="pricing-heading" size="md" title="PSA card prep pricing" />
          <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:items-start lg:gap-12">
            <div className="overflow-hidden rounded-2xl bg-white shadow-[0_0_0_1px_var(--line),var(--panel-shadow)]">
              <table className="w-full table-fixed border-collapse text-left">
                <caption className="surface-ink px-5 py-5 text-left md:px-8 md:py-6">
                  <span className="block font-display text-[26px] font-extrabold leading-none text-white md:text-[30px]">Per card, based on declared value</span>
                </caption>
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className="label-caps w-[30%] px-5 py-4 text-[13px] text-ink-soft md:px-8">Cards</th>
                    <th scope="col" className="label-caps px-3 py-4 text-right text-[13px] text-cobalt">Cards under $1,500</th>
                    <th scope="col" className="label-caps px-5 py-4 text-right text-[13px] text-cobalt md:px-8">Cards $1,500 and over</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {BULK_PLANS.map((p) => (
                    <tr key={p.id}>
                      <th scope="row" className="px-5 py-5 font-display text-[22px] font-extrabold leading-none text-ink md:px-8 md:text-[26px]">
                        {p.label}
                        {p.percent > 0 && <span className="mt-1.5 block font-sans text-[13px] font-semibold text-ink-soft">{p.percent}% off</span>}
                      </th>
                      <td className="px-3 py-5 text-right font-display text-[30px] font-black leading-none text-ink tabular-nums lining-nums md:text-[40px]">
                        {fmt(bulkPriceCents(prices.standardPriceCents, p.percent))}
                      </td>
                      <td className="px-5 py-5 text-right md:px-8">
                        <span className="block font-display text-[30px] font-black leading-none text-ink tabular-nums lining-nums md:text-[40px]">{valueRate(p.percent)}</span>
                        <span className="mt-1.5 block text-[13px] text-ink-soft">
                          $2,000 card = {fmt(bulkPriceCents(HIGH_VALUE_EXAMPLE_CENTS, p.percent))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-line bg-chalk/60 px-5 py-5 text-[14px] leading-relaxed text-ink-soft md:px-8">
                Bulk pricing is applied automatically at checkout to every card. Add-ons and shipping aren&apos;t discounted. The bulk discount doesn&apos;t combine with other codes: you get whichever discount is bigger.
              </div>
            </div>

            <div className="flex flex-col gap-6">
              <div>
                <h3 className="display-sm text-ink">Available Add-Ons</h3>
                <ul className="mt-5 grid gap-4">
                  {[
                    {
                      Icon: ClipboardCheck,
                      title: "Pre-Grade Assessment",
                      price: prices.preGradePriceCents,
                      body: "Gives you an estimated grade for each card before you submit, so you know what to expect.",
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
                          <h4 className="font-display text-[24px] font-extrabold leading-none text-ink">{title}</h4>
                          <span className="font-display text-[24px] font-black leading-none text-cobalt tabular-nums">+{fmt(price)}/card</span>
                        </div>
                        <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">{body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-sm text-ink-soft">Add-ons are selected during the order process.</p>
              </div>
              <p className="flex items-center gap-3 rounded-2xl bg-chalk px-5 py-4 text-[15px] font-bold text-ink">
                <MapPin aria-hidden className="size-5 shrink-0 text-cobalt" strokeWidth={1.75} />
                Prep is available to customers in the US and Puerto Rico.
              </p>
              <div>{seePricing}</div>
            </div>
          </div>
        </div>
      </section>

      {/* ── FAQ (faq-data.ts, verbatim) ── */}
      <section aria-labelledby="prep-faq-heading" className="surface-chalk">
        <div className="wrap section-y grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-16">
          <SectionHead id="prep-faq-heading" size="md" title="PSA card prep questions" />
          <dl className="divide-y divide-line border-y border-line">
            {FAQ_ITEMS.map(({ q, a }) => (
              <div key={q} className="py-6">
                <dt className="text-lg font-extrabold leading-snug text-ink">{q}</dt>
                <dd className="mt-2 text-[16px] leading-relaxed text-ink-soft">{a}</dd>
              </div>
            ))}
          </dl>
          {/* Related guides: each guide's own title (lib/guides.ts) */}
          <nav aria-labelledby="prep-guides-heading" className="lg:col-span-2">
            <h2 id="prep-guides-heading" className="label-caps text-[13px] text-ink-soft">Related guides</h2>
            <ul className="mt-1 flex flex-wrap gap-x-6">
              {[
                { href: "/guides/is-it-ok-to-clean-cards-before-grading", title: "Is It OK to Clean Cards Before Grading?" },
                { href: "/guides/psa-grading-scale", title: "PSA Grading Scale Explained" },
                { href: "/guides/psa-vs-bgs-vs-cgc-vs-tag", title: "PSA vs BGS vs CGC vs TAG: Which Grading Company Is Best?" },
                { href: "/guides/prep-vs-restoration", title: "Card Prep vs Restoration: Which Do You Need?" },
                { href: "/guides/psa-grade-lower-than-expected", title: "PSA Grade Lower Than Expected? Your Options" },
                { href: "/tools/centering-checker", title: "Centering checker" },
                { href: "/tools/grading-calculator", title: "Grading calculator" },
              ].map((g) => (
                <li key={g.href}>
                  <Link
                    href={g.href}
                    className="inline-flex min-h-11 items-center text-[15px] font-semibold text-ink-soft underline decoration-sun decoration-2 underline-offset-4 hover:text-cobalt"
                  >
                    {g.title}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </section>

      {/* ── Closing ── */}
      <div className="surface-chalk">
        <div className="wrap pb-20 md:pb-28">
          <CtaPanel
            tone="cobalt"
            title="Get Your Cards Grade-Ready"
            lead="Prices, add-ons and ordering are on the PSA prep page."
            actions={
              <Link href="/prep" className={cta({ size: "lg" })}>
                See PSA prep pricing
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            }
          />
        </div>
      </div>
    </div>
  );
}
