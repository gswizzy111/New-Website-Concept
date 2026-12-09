import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Camera, Check, Clock, X } from "lucide-react";
import { BeforeAfter } from "@/components/motion/before-after";
import { JsonLd } from "@/components/seo/json-ld";
import { AcrylicHolder, CtaPanel, Print, Seamless, SectionHead, cta } from "@/components/brand";
import { FeaturedReview } from "@/components/marketing/comic-reviews";
import { ORG_ID, SITE, INSTAGRAM_URL, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { getLiveTiers, tierTurnaround, tierValueRange } from "@/lib/live-tiers";
import type { RestorationTier } from "@/lib/restoration-tiers";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRestorationsOpen, getSlotsOpenedAt } from "@/lib/store-config";
import { tierMaxSlots, tierSlotUsage } from "@/lib/tier-slots";
import { BULK_PLANS } from "@/lib/bulk-pricing";
import { PROCESS, RESULTS } from "@/lib/about";
import { REVIEWS, type Review } from "@/lib/reviews";
import { FAQ_SECTIONS } from "@/app/(public)/faq/faq-data";
import { cn } from "@/lib/utils";
import mantleBefore from "@/public/specimen-mantle-before.jpg";
import mantleAfter from "@/public/specimen-mantle-after.jpg";
import mantleDetail from "@/public/about/mantle-detail-before.jpg";
import gyaradosBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosAfter from "@/public/home/gyarados-process-after.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import garchomp from "@/public/home/garchomp.jpg";

/**
 * /card-restoration: the pillar page for "card restoration". It answers the
 * search on one page (what restoration fixes and can't, how mail-in works,
 * live pricing, the grading risk, real reviews, questions) and sends people
 * to /tier-selection to book. Every fact is the owner's, taken from the pages
 * and data files named beside it; prices are read live, never written here.
 * Visible copy uses no em dashes: where an owner line has one, it is set as a
 * comma, colon or full stop (ownerFaq, Item), the words unchanged.
 */

// Live prices and sold-out state, read on every request like /tier-selection
export const dynamic = "force-dynamic";

const PATH = "/card-restoration";
const LEAD =
  "Restoration for creases, dents, corner and edge lifts and surface cleaning on Pokémon, TCG and sports cards, done by hand and mailed in from anywhere in the US.";

export const metadata: Metadata = withOg(PATH, {
  title: { absolute: "Card Restoration Service for Pokémon & Sports Cards | The Card Doc" },
  description:
    "Card restoration for Pokémon, TCG and sports cards: creases, dents, corner and edge lifts and surface cleaning, by hand. Mail in from anywhere in the US.",
  alternates: canonical(PATH),
}, {
  src: charmanderPair,
  alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
});

// ── The owner's words ────────────────────────────────────────────────────

const OWNER_FAQ = FAQ_SECTIONS.flatMap((s) => s.items);

/**
 * One of the owner's FAQ entries (app/(public)/faq/faq-data.ts), word for
 * word, with each " — " set as `dash` in the answer (", " in the question)
 * and the sentence `drop` left out. Null if the question was renamed, so a
 * changed FAQ drops off here instead of showing stale text.
 */
function ownerFaq(q: string, { dash = ", ", drop }: { dash?: string; drop?: string } = {}) {
  const item = OWNER_FAQ.find((i) => i.q === q);
  if (!item) return null;
  const swap = (s: string, d: string) =>
    s.replace(/ — (\S)/g, (_, c: string) => (d === ". " ? `. ${c.toUpperCase()}` : `${d}${c}`));
  const a = drop ? item.a.replace(drop, "").replace(/\s+/g, " ").trim() : item.a;
  return { q: swap(item.q, ", "), a: swap(a, dash) };
}

const isQa = (x: { q: string; a: string } | null): x is { q: string; a: string } => !!x;

const PRICE_BASIS = ownerFaq("Does the price depend on how damaged the card is?");

const FAQ = [
  ownerFaq("What kinds of cards do you work on?", { dash: ": " }),
  PRICE_BASIS,
  ownerFaq("Is prep included with restoration?", { dash: ". " }),
  ownerFaq("What if you can't fix my card?", { dash: "; " }),
  // The line about tipping graders off is left out on purpose
  ownerFaq("Do you submit my card to PSA for me?", {
    drop: "Repeatedly submitting from our address could tip graders off, so this protects you too.",
  }),
].filter(isQa);

const ASK_FIRST = ownerFaq("Can I ask about my card before I order?", { dash: ". " });
const NO_GUARANTEE = ownerFaq("Can you guarantee a grade — or a PSA 10?", { dash: ". " });
const IF_ALTERED = ownerFaq("What if my card does come back altered?", { dash: ". " });
// Only the second sentence: this page gives no odds of detection
const NO_MATERIAL = OWNER_FAQ.find((i) => i.q.startsWith("Will PSA detect"))?.a.match(/We add no material[^.]*\./)?.[0];

/** A line from the owner's lists. A detail after " — " sits on its own line, one step quieter. */
type Item = { text: string; strong?: boolean };

// The owner's lists from /what-we-can-fix (app/(public)/what-we-can-fix/page.tsx), word for word.
const CATEGORIES: { id: string; title: string; subtitle?: string; can: Item[]; cannot: Item[] }[] = [
  {
    id: "sports",
    title: "Sports cards",
    can: [
      { text: "Edge lifts and corner lifts (not wear)" },
      { text: "Dents/dimples" },
      { text: "Creases" },
      { text: "Surface dirt, fingerprints, film/residue — cleaned off/improved" },
      { text: "Minor stains — only if the stain is on the surface" },
      { text: "Minor bends — reduced with humidity work" },
      { text: "Water damage/warping" },
    ],
    cannot: [
      { text: "Whitening / silvering, including edge and corner whitening" },
      { text: "Centering / off-centering" },
      { text: "Corner dings and corner wear" },
      { text: "Edge wear and edge chipping" },
      { text: "Chrome-surface damage: roller lines, deep scratches, and indentations" },
      { text: "Most Factory Defects" },
      { text: "Deep scratches" },
    ],
  },
  {
    id: "tcg",
    title: "TCG",
    subtitle: "(Pokémon, One Piece, Magic, Yu-Gi-Oh!, etc.)",
    can: [
      { text: "Edge lifts and corner lifts" },
      { text: "Dents, dimples, dings" },
      { text: "Surface cleaning — dirt, dust, grime, fingerprints, residue" },
      { text: "Creases — light/moderate reduced or eliminated; deep only reduced" },
      { text: "Holo lifting/blistering" },
      { text: "Holo polishing" },
      { text: "Water damage/warping" },
    ],
    cannot: [
      { text: "Whitening", strong: true },
      { text: "Deep Scratching" },
      { text: "Centering" },
      { text: "Deep creases; creases that fully extend through the card" },
      { text: "Chipping where material is gone" },
      { text: "Print lines / factory defects, tears, delamination, fading" },
    ],
  },
];

/** The six steps of /how-it-works: titles and notes word for word, one sentence of each body. */
const STEPS: { title: string; note: string; body: string }[] = [
  {
    title: "Choose Your Service, Tier, and Add-Ons",
    note: "(Tiers, services, and add-ons lock at checkout and cannot be changed afterward)",
    body: "Pick Restoration or Prep based on your card's current declared value (what it's worth right now, not its projected graded value).",
  },
  {
    title: "Book Your Order at thecarddoc1.com",
    note: "(Payment is collected in full at checkout)",
    body: "Add each card individually to your order with card details & current declared value, and 1 to 3 clear photos (required).",
  },
  {
    title: "Pack and Ship Your Cards",
    note: "(US & Puerto Rico orders only)",
    body: "Place each card in a penny sleeve, then inside a Card Saver 1 or toploader. Sandwich the holders between two pieces of rigid cardboard.",
  },
  {
    title: "Arrival, Check-In, and Evaluation",
    note: "(Allow 1 to 3 business days after carrier delivery for check-in)",
    body: "If we can't improve a restoration card, we refund the service cost and ship it back untouched (you only cover round-trip shipping).",
  },
  {
    title: "Hands-On Work",
    note: "(Order status: In Progress to Completed)",
    body: "Cards go through gentle rounds of humidity, specialized tool work, pressing, and resting in clamps to coax the card's original fibers back into place. Every restoration finishes with full Prep.",
  },
  {
    title: "Return Shipping",
    note: "(Order status: Shipped Back to Delivered)",
    body: "Your cards are placed in fresh penny sleeves and Card Savers (cracked slabs return raw in Card Savers, ready to resubmit), sandwiched between protective plates in a bubble mailer, and shipped home.",
  },
];

/** Three customer messages (lib/reviews.ts), as written. */
const REVIEW_PICKS = ["Crease restoration", "Charmander", "Ray"]
  .map((card) => REVIEWS.find((r) => r.card === card))
  .filter((r): r is Review => !!r);

const MANTLE = RESULTS.find((r) => r.id === "mickey-mantle");
const CHARMANDER = RESULTS.find((r) => r.id === "charmander");

// Each tier's metal, as on /tier-selection
const METAL: Record<string, string> = {
  regular: "metal-bronze",
  expedited: "metal-silver",
  premium: "metal-gold",
  ultra_premium: "metal-platinum",
  elite: "metal-diamond",
  fast_pass: "metal-rx",
};

// ── Live pricing ─────────────────────────────────────────────────────────

type TierState = { tier: RestorationTier; soldOut: boolean };

/**
 * The tiers at the admin's prices (getLiveTiers) and whether each is sold
 * out, counted the way /tier-selection counts it: closed by the admin, or
 * every slot taken. `verified` is false when restoration_settings can't be
 * read (preview without a backend, an outage): getLiveTiers then falls back
 * to the code defaults, so the page shows no prices rather than old ones.
 */
async function loadPricing(): Promise<{ verified: boolean; open: boolean; tiers: TierState[] }> {
  const [tiers, open, slotsOpenedAt] = await Promise.all([getLiveTiers(), getRestorationsOpen(), getSlotsOpenedAt()]);

  let verified = false;
  let settings: Record<string, { is_open?: boolean | null; max_slots?: number | null }> = {};
  // null: the count couldn't be read, so no tier is called sold out for lack of slots
  let slotCounts: Record<string, number> | null = null;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("restoration_settings").select("tier, is_open, max_slots");
    if (!error && data && data.length > 0) {
      verified = true;
      settings = Object.fromEntries(
        (data as { tier: string; is_open: boolean | null; max_slots: number | null }[]).map((r) => [r.tier, r])
      );
    }
    if (verified && open) {
      try {
        slotCounts = await tierSlotUsage(admin, slotsOpenedAt);
      } catch (err) {
        console.error("Card restoration page: slot count failed:", err);
      }
    }
  } catch (err) {
    console.error("Card restoration page: restoration settings unreadable:", err);
  }

  return {
    verified,
    open,
    tiers: tiers.map((tier) => {
      const s = settings[tier.id];
      const max = tierMaxSlots(tier.id, s?.max_slots);
      const left = max !== null && slotCounts ? Math.max(0, max - (slotCounts[tier.id] ?? 0)) : null;
      return { tier, soldOut: s?.is_open === false || left === 0 };
    }),
  };
}

/** Admin-set tier text (e.g. Fast Pass's description) with " — " shown as a comma. */
const noDash = (s: string) => s.replace(/\s+—\s+/g, ", ");

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

function priceParts(t: RestorationTier): { big: string; note: string } {
  if (t.pricing_type === "percentage") {
    return { big: `${Math.round((t.pricing_rate ?? 0) * 1000) / 10}%`, note: "of declared card value" };
  }
  return { big: dollars(t.price_cents), note: "per card" };
}

const isFixed = (t: RestorationTier) => t.pricing_type !== "percentage" && t.price_cents > 0;

function structuredData(states: TierState[], verified: boolean, open: boolean) {
  const fixed = states.filter((s) => isFixed(s.tier));
  const prices = fixed.map((s) => s.tier.price_cents / 100);
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Service",
        "@id": `${SITE}${PATH}#service`,
        name: "Card Restoration",
        serviceType: "Trading card restoration",
        description: LEAD,
        url: `${SITE}${PATH}`,
        image: [`${SITE}${mantleAfter.src}`, `${SITE}${gyaradosAfter.src}`],
        provider: { "@id": ORG_ID },
        areaServed: ["US", "PR"],
        ...(verified && fixed.length > 0
          ? {
              offers: {
                "@type": "AggregateOffer",
                priceCurrency: "USD",
                lowPrice: Math.min(...prices).toFixed(2),
                highPrice: Math.max(...prices).toFixed(2),
                offerCount: fixed.length,
                offers: fixed.map(({ tier, soldOut }) => ({
                  "@type": "Offer",
                  name: tier.name,
                  description: tier.description,
                  price: (tier.price_cents / 100).toFixed(2),
                  priceCurrency: "USD",
                  availability: soldOut || !open ? "https://schema.org/SoldOut" : "https://schema.org/InStock",
                  url: `${SITE}/tier-selection`,
                })),
              },
            }
          : {}),
      },
      { ...breadcrumbs([{ name: "Card Restoration", path: PATH }]), "@context": undefined },
    ],
  };
}

// ── Pieces ───────────────────────────────────────────────────────────────

function ItemText({ item }: { item: Item }) {
  const [main, ...rest] = item.text.split(" — ");
  return (
    <span className={item.strong ? "font-extrabold" : undefined}>
      {main}
      {rest.length > 0 && <span className="block text-[14px] text-ink-soft md:text-[15px]">{rest.join(", ")}</span>}
    </span>
  );
}

function FixList({ kind, items }: { kind: "can" | "cannot"; items: Item[] }) {
  const can = kind === "can";
  const Icon = can ? Check : X;
  return (
    <div>
      <h4 className="label-caps flex items-center gap-2.5 text-[17px] text-ink">
        <span aria-hidden className={cn("grid size-7 place-items-center rounded-full", can ? "bg-success-tint text-success" : "bg-ink text-sun")}>
          <Icon className="size-3.5" strokeWidth={2.75} />
        </span>
        {can ? "Things We CAN Work on" : "Things we CANNOT fix"}
      </h4>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {items.map((item) => (
          <li key={item.text} className="flex items-start gap-3 py-3 text-[15px] leading-snug md:text-base">
            <Icon aria-hidden className={cn("mt-[0.2rem] size-4 shrink-0", can ? "text-success" : "text-ink-soft")} strokeWidth={2.5} />
            <ItemText item={item} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A small label on a gallery photo: the owner's own words. */
function Tag({ children }: { children: React.ReactNode }) {
  return <span className="label-caps rounded-[5px] bg-ink px-2.5 py-1.5 text-[14px] leading-none text-white">{children}</span>;
}

function Caption({ title, tag, children }: { title: string; tag?: string; children?: React.ReactNode }) {
  return (
    <figcaption className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="caps font-display text-[24px] font-black leading-none text-ink">{title}</span>
      {tag && <Tag>{tag}</Tag>}
      {children && <span className="block w-full max-w-[52ch] text-[15px] leading-relaxed text-ink-soft">{children}</span>}
    </figcaption>
  );
}

/** "@the_card_doc" in the owner's text, as a link to Instagram. */
function WithHandle({ text, className }: { text: string; className?: string }) {
  const parts = text.split("@the_card_doc");
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && (
            <a href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" className={className}>
              @the_card_doc<span className="sr-only"> on Instagram (opens in a new tab)</span>
            </a>
          )}
        </span>
      ))}
    </>
  );
}

function TierTile({ state, featured }: { state: TierState; featured: boolean }) {
  const { tier, soldOut } = state;
  const { big, note } = priceParts(tier);
  const chip = soldOut ? "Sold out" : tier.badge;
  return (
    <li
      className={cn(
        "relative flex flex-col overflow-hidden rounded-2xl bg-white p-5 md:p-6",
        featured && !soldOut ? "shadow-[0_0_0_3px_var(--sun),var(--panel-shadow)]" : "shadow-[0_0_0_1px_var(--line),var(--panel-shadow)]"
      )}
    >
      <span aria-hidden className={cn("metal absolute inset-x-0 top-0 h-1.5", METAL[tier.id] ?? METAL.regular, soldOut && "grayscale")} />
      <div className="flex min-h-8 items-start justify-between gap-3">
        <h3 className="caps font-display text-[30px] font-black leading-[0.9] text-ink md:text-[34px]">{tier.name}</h3>
        {chip && (
          <span
            className={cn(
              "inline-flex min-h-7 shrink-0 items-center rounded-full px-3 text-[12px] font-extrabold tracking-[0.06em] whitespace-nowrap uppercase",
              soldOut ? "bg-chalk text-ink-soft" : featured ? "bg-sun text-ink" : "bg-cobalt text-white"
            )}
          >
            {chip}
          </span>
        )}
      </div>
      <p className="mt-1.5 text-[15px] leading-snug text-ink-soft">{noDash(tier.description)}</p>
      <p className="mt-4 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="font-display text-[48px] font-black leading-[0.85] tracking-[-0.01em] text-ink tabular-nums lining-nums md:text-[56px]">
          {big}
        </span>
        <span className="label-caps text-[13px] text-cobalt">{note}</span>
      </p>
      <div className="mt-auto pt-5">
        <dl className="grid grid-cols-2 gap-x-4 border-t-2 border-ink pt-3 text-[15px]">
          <div>
            <dt className="label-caps text-[13px] text-ink-soft">Turnaround</dt>
            <dd className="font-bold text-ink">
              {tierTurnaround(tier)} <span className="text-xs font-medium text-ink-soft">(est.)</span>
            </dd>
          </div>
          <div>
            <dt className="label-caps text-[13px] text-ink-soft">Card value</dt>
            <dd className="font-bold text-ink">{tierValueRange(tier)}</dd>
          </div>
        </dl>
      </div>
    </li>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="status" className="surface-sun mt-10 flex items-start gap-4 rounded-2xl p-5 md:items-center md:p-6">
      <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-ink text-sun">
        <Clock className="size-5" strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <p className="caps font-display text-[24px] font-black leading-[0.95] text-ink md:text-[28px]">{title}</p>
        <p className="mt-1.5 text-[15px] font-medium leading-relaxed text-ink md:text-base">{children}</p>
      </div>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────

export default async function CardRestorationPage() {
  const { verified, open, tiers } = await loadPricing();
  const fixed = tiers.filter((s) => isFixed(s.tier));
  const fromPrice = verified && fixed.length > 0 ? dollars(Math.min(...fixed.map((s) => s.tier.price_cents))) : null;
  const allSoldOut = verified && tiers.length > 0 && tiers.every((s) => s.soldOut);
  const diamond = tiers.find((s) => s.tier.id === "elite")?.tier.name ?? "Diamond";
  const [bulk10, bulk20] = [BULK_PLANS.find((p) => p.id === "10"), BULK_PLANS.find((p) => p.id === "20")];

  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structuredData(tiers, verified, open)} />

      {/* ── Hero: the headline, the lead, the Mantle slider in its holder, the action ── */}
      <section aria-labelledby="hero-heading" className="surface-cobalt relative isolate overflow-hidden">
        <span aria-hidden className="halftone-dots -right-[10%] -top-[18%] h-[120%] w-[70%]" />
        <div className="wrap grid gap-x-14 pt-7 pb-16 sm:pt-10 md:pt-14 md:pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] lg:grid-rows-[auto_1fr] lg:pt-16 xl:grid-cols-[minmax(0,1fr)_minmax(0,35rem)] xl:gap-x-20">
          <div className="lg:col-start-1 lg:row-start-1">
            <p className="hero-in eyebrow mb-4 inline-flex items-center gap-2.5 text-sun">
              <span aria-hidden className="h-[3px] w-6 rounded-full bg-sun" />
              The Card Doc · Ridgewood, NJ
            </p>
            <h1
              id="hero-heading"
              className="hero-in font-display text-[clamp(3.25rem,14.2vw,6rem)] font-black leading-[0.86] tracking-[-0.012em] lg:text-[clamp(4.25rem,6.6vw,6.5rem)]"
            >
              <span className="block text-white">Card</span> <span className="block text-sun">Restoration</span>
            </h1>
            <p
              className="hero-in mt-5 max-w-[34rem] text-[clamp(1.0625rem,1.5vw,1.3125rem)] font-medium leading-[1.5] text-[#e6ebff] [text-wrap:pretty] md:mt-7"
              style={{ ["--d" as string]: 120 }}
            >
              {LEAD}
            </p>
          </div>

          <div className="relative mx-auto mt-7 w-full max-w-[26rem] sm:mt-10 sm:max-w-[30rem] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-2 lg:max-w-none lg:self-start">
            <div className="hero-in relative z-[1] lg:rotate-[1.5deg]" style={{ ["--d" as string]: 160 }}>
              <AcrylicHolder title={MANTLE?.card ?? "Mickey Mantle"} detail={MANTLE?.detail}>
                <BeforeAfter
                  before={mantleBefore}
                  after={mantleAfter}
                  beforeAlt={MANTLE?.kind === "slider" ? MANTLE.beforeAlt : "A Mickey Mantle card before restoration, cracked across the face and jersey"}
                  afterAlt={MANTLE?.kind === "slider" ? MANTLE.afterAlt : "The same Mickey Mantle baseball card after restoration"}
                  sizes="(min-width: 1280px) 560px, (min-width: 1024px) 496px, (min-width: 640px) 480px, 92vw"
                  priority
                />
              </AcrylicHolder>
            </div>
          </div>

          <div className="hero-in mt-9 lg:col-start-1 lg:row-start-2 lg:mt-9" style={{ ["--d" as string]: 240 }}>
            <div className="grid gap-3.5 sm:flex sm:flex-wrap sm:gap-4">
              <Link href="/tier-selection" className={cta({ size: "xl", className: "w-full sm:w-auto" })}>
                See restoration pricing
                <ArrowRight aria-hidden className="size-6" strokeWidth={2} />
              </Link>
              <Link href="/what-we-can-fix" className={cta({ tone: "outline-light", size: "xl", className: "w-full sm:w-auto" })}>
                What we can fix
              </Link>
            </div>
            <ul className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 text-[15px] font-bold text-white">
              {fromPrice && (
                <li>
                  From <span className="font-display text-[24px] font-black leading-none text-sun tabular-nums">{fromPrice}</span> per card
                </li>
              )}
              <li>
                <a
                  href={INSTAGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 underline decoration-sun decoration-2 underline-offset-4 hover:decoration-white"
                >
                  <Camera aria-hidden className="size-5 text-sun" strokeWidth={1.75} />
                  Free Photo Review
                  <span className="sr-only">on Instagram (opens in a new tab)</span>
                </a>
              </li>
              {!open && <li className="text-[#e6ebff]">Restorations are currently closed.</li>}
            </ul>
          </div>
        </div>
      </section>

      {/* ── What it can fix, and what it can't ── */}
      <section id="what-we-can-fix" aria-labelledby="fix-heading" className="surface-chalk scroll-mt-24">
        <div className="wrap section-y">
          <SectionHead
            id="fix-heading"
            title="What card restoration can fix"
            lead={<>Restoration has real limits. Here&apos;s an honest breakdown.</>}
            actions={
              <Link href="/what-we-can-fix" className={cta({ tone: "outline", size: "md" })}>
                The full breakdown
                <ArrowRight aria-hidden className="size-4" strokeWidth={2} />
              </Link>
            }
          />

          {/* Real cards: each a different crop and card */}
          <div data-reveal="stagger" className="mt-12 grid grid-cols-2 gap-x-4 gap-y-10 md:mt-16 md:gap-x-6 lg:grid-cols-12">
            <figure className="col-span-2 m-0 lg:col-span-6">
              <div className="grid grid-cols-2 gap-3 md:gap-4">
                <Print
                  src={gyaradosBefore}
                  alt="A Gold Star Gyarados card before restoration, creased along the top and dull across the holo"
                  aspect="1200/796"
                  border="sm"
                  tilt={-1.5}
                  sizes="(min-width: 1024px) 300px, 45vw"
                >
                  <span aria-hidden className="ba-label left-2">Before</span>
                </Print>
                <Print
                  src={gyaradosAfter}
                  alt="The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright"
                  aspect="1200/796"
                  border="sm"
                  tilt={1.5}
                  sizes="(min-width: 1024px) 300px, 45vw"
                >
                  <span aria-hidden className="ba-label ba-label-after right-2">After</span>
                </Print>
              </div>
              <Caption title="Gyarados" tag="Creases" />
            </figure>

            <figure className="m-0 lg:col-span-3">
              <Print
                src={charmanderPair}
                alt="A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration"
                aspect="576/513"
                fit="contain"
                matte="#0e1330"
                border="sm"
                tilt={-1}
                sizes="(min-width: 1024px) 280px, 45vw"
              />
              <Caption title={CHARMANDER?.card ?? "Charmander"}>{CHARMANDER?.detail}</Caption>
            </figure>

            <figure className="m-0 lg:col-span-3">
              <Seamless
                src={garchomp}
                alt="A Garchomp holo Pokémon card corner, before and after restoration"
                aspect="576/513"
                inset="6% 0 0 0"
                position="0% 100%"
                floor={false}
                sizes="(min-width: 1024px) 280px, 45vw"
              />
              <figcaption className="mt-4">
                <Tag>Edge lifts and corner lifts</Tag>
              </figcaption>
            </figure>
          </div>

          {/* The owner's lists, one panel per card type */}
          <div className="mt-14 grid gap-6 md:mt-20 lg:grid-cols-2 lg:gap-8">
            {CATEGORIES.map((c) => (
              <section
                key={c.id}
                aria-labelledby={`${c.id}-title`}
                data-reveal
                className="rounded-2xl bg-white p-6 shadow-[0_0_0_1px_var(--line),var(--panel-shadow)] md:p-8"
              >
                <h3 id={`${c.id}-title`} className="display-sm text-ink">
                  {c.title}
                </h3>
                {c.subtitle && <p className="mt-1.5 text-[15px] font-semibold text-ink-soft">{c.subtitle}</p>}
                <div className="mt-6 grid gap-8 sm:grid-cols-2 sm:gap-6 lg:grid-cols-1 xl:grid-cols-2">
                  <FixList kind="can" items={c.can} />
                  <FixList kind="cannot" items={c.cannot} />
                </div>
              </section>
            ))}
          </div>
        </div>
      </section>

      {/* ── How mail-in restoration works ── */}
      <section aria-labelledby="steps-heading" className="surface-ink">
        <div className="wrap section-y">
          <SectionHead
            id="steps-heading"
            tone="dark"
            title="How mail-in restoration works"
            lead="Mail us your cards from anywhere in the US, we do the work by hand in our shop, and we ship them back ready for grading or your personal collection."
          />
          <ol data-reveal="stagger" className="mt-12 grid gap-x-10 gap-y-10 border-t border-line-dark pt-10 md:mt-16 md:grid-cols-2 lg:grid-cols-3 lg:gap-y-14">
            {STEPS.map((step, i) => (
              <li key={step.title} className="min-w-0">
                <span aria-hidden className="block font-display text-[72px] font-black leading-[0.8] tracking-[-0.02em] text-sun md:text-[88px]">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3 className="mt-4 font-display text-[26px] font-extrabold leading-[0.98] text-white md:text-[30px]">
                  <span className="sr-only">Step {i + 1}: </span>
                  {step.title}
                </h3>
                <p className="mt-2 text-[14px] font-semibold text-sun">{step.note}</p>
                <p className="mt-3 max-w-[48ch] text-[15px] leading-relaxed text-on-dark-muted md:text-base">{step.body}</p>
              </li>
            ))}
          </ol>

          {ASK_FIRST && (
            <div data-reveal className="mt-14 flex flex-col gap-6 rounded-2xl bg-ink-2 p-6 shadow-[inset_0_0_0_1px_var(--line-dark)] md:mt-20 md:flex-row md:items-center md:justify-between md:p-8">
              <div className="max-w-[60ch]">
                <h3 className="font-display text-[28px] font-extrabold leading-none text-white md:text-[34px]">{ASK_FIRST.q}</h3>
                <p className="mt-3 text-[15px] leading-relaxed text-on-dark-muted md:text-base">
                  <WithHandle text={ASK_FIRST.a} className="font-bold text-white underline decoration-sun decoration-2 underline-offset-4 hover:decoration-white" />
                </p>
              </div>
              <Link href="/how-it-works" className={cta({ tone: "outline-light", size: "lg", className: "shrink-0" })}>
                How it works
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            </div>
          )}
        </div>
      </section>

      {/* ── How the work is done (lib/about.ts) ── */}
      <section aria-labelledby="methods-heading" className="surface-white">
        <div className="wrap section-y grid items-start gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="min-w-0">
            <SectionHead id="methods-heading" title="How the work is done" lead={PROCESS.lead} />
            <ol data-reveal="stagger" className="mt-10 divide-y divide-line border-y border-line">
              {PROCESS.methods.map((m, i) => (
                <li key={m.id} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-4 py-5 md:grid-cols-[3rem_minmax(0,1fr)]">
                  <span aria-hidden className="font-display text-[28px] font-black leading-none text-cobalt tabular-nums md:text-[32px]">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div>
                    <h3 className="text-lg font-extrabold leading-snug text-ink">{m.name}</h3>
                    <p className="mt-1 text-[15px] leading-relaxed text-ink-soft md:text-base">{m.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-2.5">
              <p className="label-caps mr-1 text-[24px] leading-none text-ink">We never</p>
              <ul className="contents">
                {PROCESS.never.map((item) => (
                  <li
                    key={item}
                    className="inline-flex min-h-9 items-center gap-2 rounded-full bg-chalk px-3.5 text-sm font-bold text-ink shadow-[inset_0_0_0_1px_var(--line)]"
                  >
                    <X aria-hidden className="size-3.5 text-cobalt" strokeWidth={2.5} />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <p className="mt-6 max-w-[56ch] text-[15px] font-semibold leading-relaxed text-ink md:text-base">{PROCESS.honesty}</p>
          </div>
          <Print
            src={mantleDetail}
            alt={PROCESS.photo.alt}
            aspect="880/760"
            position="38% 32%"
            tilt={2.5}
            border="lg"
            caption={PROCESS.photo.caption}
            sizes="(min-width: 1024px) 384px, 80vw"
            className="mx-auto w-full max-w-[22rem] lg:sticky lg:top-28 lg:max-w-none"
          />
        </div>
      </section>

      {/* ── Pricing, live ── */}
      <section id="pricing" aria-labelledby="pricing-heading" className="surface-chalk scroll-mt-24">
        <div className="wrap section-y">
          <SectionHead
            id="pricing-heading"
            title="Card restoration pricing"
            lead="Every tier gets the exact same care. You are only paying for turnaround speed and the card value each tier accepts."
          />

          {!open ? (
            <Notice title="Restorations are currently closed.">
              Join the waitlist on the{" "}
              <Link href="/tier-selection" className="font-bold underline decoration-2 underline-offset-4">
                pricing page
              </Link>{" "}
              to hear when we reopen.
            </Notice>
          ) : allSoldOut ? (
            <Notice title="Every tier is sold out right now.">
              See the{" "}
              <Link href="/tier-selection" className="font-bold underline decoration-2 underline-offset-4">
                pricing page
              </Link>{" "}
              for openings and the waitlist.
            </Notice>
          ) : null}

          {verified ? (
            <>
              <ul className="mt-10 grid gap-5 md:mt-12 md:grid-cols-2 md:gap-6 lg:grid-cols-3 lg:gap-7">
                {tiers.map((s) => (
                  <TierTile key={s.tier.id} state={s} featured={s.tier.id === "premium" && !!s.tier.badge} />
                ))}
              </ul>
              <div className="mt-8 max-w-[68ch] space-y-2 text-[15px] leading-relaxed text-ink-soft md:text-base">
                {PRICE_BASIS && <p>{PRICE_BASIS.a.replace(/^No\. /, "")}</p>}
                {bulk10 && bulk20 && (
                  <p>
                    <span className="font-bold text-ink">Bulk pricing:</span> {bulk10.percent}% off orders of {bulk10.minCards} or more cards,{" "}
                    {bulk20.percent}% off orders of {bulk20.minCards} or more cards. {diamond} is excluded.
                  </p>
                )}
              </div>
            </>
          ) : (
            <p className="mt-10 max-w-[60ch] text-[17px] leading-relaxed text-ink">
              Current prices, turnarounds and open slots for every tier are on the pricing page.
            </p>
          )}

          <div className="mt-10 flex flex-col gap-4 sm:flex-row sm:flex-wrap">
            <Link href="/tier-selection" className={cta({ size: "lg" })}>
              See restoration pricing
              <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
            </Link>
            <Link href="/prep" className={cta({ tone: "outline", size: "lg" })}>
              PSA Prep Pricing
            </Link>
          </div>
        </div>
      </section>

      {/* ── Grading: the graders decide ── */}
      <section aria-labelledby="grading-heading" className="surface-white">
        <div className="wrap py-16 md:py-24">
          <div data-reveal className="surface-sun grid gap-x-14 gap-y-8 rounded-2xl p-6 sm:p-8 md:p-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
            <div>
              <h2 id="grading-heading" className="display-md text-ink">
                Graders decide what counts as altered
              </h2>
              <p className="mt-5 max-w-[44ch] text-[17px] leading-relaxed text-ink">
                Cards can be flagged as altered: professional graders can detect restoration and may give an &apos;Altered&apos; designation. Graders make their own call under their own rules.
              </p>
            </div>
            <dl className="divide-y divide-ink/15 border-y border-ink/15 text-[15px] leading-relaxed text-ink md:text-base">
              {NO_MATERIAL && (
                <div className="py-4">
                  <dt className="label-caps text-[15px] text-cobalt-deep">What we do</dt>
                  <dd className="mt-1">{NO_MATERIAL}</dd>
                </div>
              )}
              {NO_GUARANTEE && (
                <div className="py-4">
                  <dt className="label-caps text-[15px] text-cobalt-deep">{NO_GUARANTEE.q}</dt>
                  <dd className="mt-1">{NO_GUARANTEE.a}</dd>
                </div>
              )}
              {IF_ALTERED && (
                <div className="py-4">
                  <dt className="label-caps text-[15px] text-cobalt-deep">{IF_ALTERED.q}</dt>
                  <dd className="mt-1">{IF_ALTERED.a}</dd>
                </div>
              )}
              <div className="py-4">
                <dt className="label-caps text-[15px] text-cobalt-deep">Personal collection</dt>
                <dd className="mt-1">
                  Let us know if a card is strictly for your Personal Collection (not being graded) so we know which techniques are on the table.
                </dd>
              </div>
              <div className="py-4">
                <dt className="label-caps text-[15px] text-cobalt-deep">The fine print</dt>
                <dd className="mt-1">
                  Our{" "}
                  <Link href="/terms" className="font-bold underline decoration-2 underline-offset-4">
                    Terms of Service
                  </Link>{" "}
                  spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      {/* ── Reviews: the customers' own words ── */}
      {REVIEW_PICKS.length > 0 && (
        <section aria-labelledby="pillar-reviews-heading" className="surface-chalk">
          <div className="wrap section-y">
            <h2 id="pillar-reviews-heading" data-reveal className="display-lg max-w-4xl text-ink">
              What our customers say
            </h2>
            <div className="mt-12 grid gap-12 md:mt-16 lg:grid-cols-12 lg:items-start lg:gap-14">
              <FeaturedReview className="lg:col-span-6" />
              <ul aria-label="Customer messages" data-reveal="stagger" className="grid gap-4 md:gap-5 lg:col-span-6">
                {REVIEW_PICKS.map((r) => (
                  <li key={r.quote}>
                    <figure className="m-0 rounded-[14px] bg-white p-5 shadow-[0_0_0_1px_var(--line),var(--panel-shadow)] md:p-6">
                      {r.card && (
                        <p className="label-caps m-0 inline-flex items-center gap-2 text-[13px] text-cobalt">
                          <span aria-hidden className="inline-block h-3.5 w-2.5 rounded-[2px] border-2 border-cobalt" />
                          {r.card}
                        </p>
                      )}
                      <blockquote className="relative m-0 mt-3 rounded-[18px] rounded-bl-[6px] bg-chalk px-4 py-3.5">
                        <p className="m-0 text-[15px] leading-relaxed text-ink md:text-base">“{r.quote}”</p>
                      </blockquote>
                      <figcaption className="mt-3 pl-1 text-[13px] font-bold text-ink-soft">{r.from}</figcaption>
                    </figure>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* ── Questions, then where to read more ── */}
      <section aria-labelledby="faq-heading" className="surface-white">
        <div className="wrap section-y">
          <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div>
              <h2 id="faq-heading" className="display-md text-ink">
                Card restoration questions
              </h2>
              <Link href="/faq" className="tlink mt-5 inline-block font-bold text-cobalt">
                All questions
              </Link>
            </div>
            <dl className="divide-y divide-line border-y border-line">
              {FAQ.map(({ q, a }) => (
                <div key={q} className="py-5 md:py-6">
                  <dt className="text-lg font-extrabold leading-snug text-ink md:text-xl">{q}</dt>
                  <dd className="mt-2 max-w-[66ch] text-[15px] leading-relaxed text-ink-soft md:text-base">{a}</dd>
                </div>
              ))}
            </dl>
          </div>

          <nav aria-labelledby="more-heading" className="mt-16 md:mt-24">
            <h2 id="more-heading" className="label-caps text-[18px] text-ink">
              Keep reading
            </h2>
            <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { href: "/guides/card-restoration", title: "Card restoration guide", line: "What restoration fixes, what it can't, and how it works." },
                { href: "/what-we-can-fix", title: "What we can fix", line: "The full lists for sports cards and TCG." },
                { href: "/prep", title: "PSA prep", line: "Prep is a surface clean and full inspection that gets your card submission-ready for grading." },
                { href: "/how-it-works", title: "How it works", line: "Every step, order status and key policy." },
              ].map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    className="lift group flex h-full flex-col rounded-2xl bg-chalk p-5 shadow-[0_0_0_1px_var(--line)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-cobalt md:p-6"
                  >
                    <span className="flex items-center justify-between gap-3 font-display text-[24px] font-extrabold leading-none text-ink">
                      {l.title}
                      <ArrowRight aria-hidden className="size-5 shrink-0 text-cobalt transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" strokeWidth={2} />
                    </span>
                    <span className="mt-2.5 text-[15px] leading-relaxed text-ink-soft">{l.line}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          {/* Related guides: each guide's own title (lib/guides.ts) */}
          <nav aria-labelledby="pillar-guides-heading" className="mt-10">
            <h2 id="pillar-guides-heading" className="label-caps text-[13px] text-ink-soft">Related guides</h2>
            <ul className="mt-1 flex flex-wrap gap-x-6">
              {[
                { href: "/guides/card-restoration-cost", title: "How Much Does Card Restoration Cost?" },
                { href: "/guides/how-long-does-card-restoration-take", title: "How Long Does Card Restoration Take?" },
                { href: "/guides/is-card-restoration-worth-it", title: "Is Card Restoration Worth It?" },
                { href: "/guides/can-a-creased-card-be-fixed", title: "Can a Creased Card Be Fixed?" },
                { href: "/guides/card-dents-and-corner-lifts", title: "Card Dents and Corner Lifts: What Restoration Can Fix" },
                { href: "/guides/pokemon-card-restoration", title: "Pokémon Card Restoration and Repair" },
                { href: "/guides/sports-card-restoration", title: "Sports Card Restoration: Baseball, Vintage and Modern" },
                { href: "/guides/psa-altered-cards", title: "Does PSA Detect Restoration? What Graders Call Altered" },
                { href: "/guides/how-to-choose-a-card-restoration-service", title: "How to Choose a Card Restoration Service" },
                { href: "/before-and-after", title: "Before and after" },
                { href: "/videos", title: "Videos" },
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

      {/* ── Closing call to action ── */}
      <section className="surface-chalk">
        <div className="wrap py-16 md:py-24">
          <CtaPanel
            tone="cobalt"
            title="Ready to restore your collection?"
            lead="Submit your cards for restoration and see the difference professional care can make."
            actions={
              <>
                <Link href="/tier-selection" className={cta({ size: "lg" })}>
                  See restoration pricing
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
    </div>
  );
}
