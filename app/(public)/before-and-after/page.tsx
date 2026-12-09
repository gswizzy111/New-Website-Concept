import type { Metadata } from "next";
import Link from "next/link";
import type { StaticImageData } from "next/image";
import { ArrowDown, ArrowRight, BookOpen, Camera, ChevronsLeftRight } from "lucide-react";
import { BeforeAfter } from "@/components/motion/before-after";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { AcrylicHolder, CtaPanel, Print, Seamless, cta } from "@/components/brand";
import { PROCESS, REASONS, RESULTS } from "@/lib/about";
import { SERVICE_CARDS } from "@/lib/service-cards";
import { INSTAGRAM_URL, ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { cn } from "@/lib/utils";
import gyaradosBefore from "@/public/specimen-gyarados-before.jpg";
import gyaradosAfter from "@/public/specimen-gyarados-after.jpg";
import gyaradosProcessBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosProcessAfter from "@/public/home/gyarados-process-after.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import garchomp from "@/public/home/garchomp.jpg";

const PATH = "/before-and-after";
const TITLE = "Card Restoration Before and After";
const DESCRIPTION =
  "Card restoration before and after photos from The Card Doc: real Pokémon and baseball cards, with the crease, cracking or corner lift and what changed.";

export const metadata: Metadata = withOg(PATH, {
  title: `${TITLE} Photos | The Card Doc`,
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle card in a black glove next to the same card after restoration in a blue glove",
});

/**
 * A real photo and where it lives in /public, so the structured data and the
 * sitemap name the same stable address (not the hashed /_next copy).
 */
type Shot = { src: StaticImageData; path: string; alt: string; name: string };

type View =
  | { kind: "slider"; before: Shot; after: Shot; extra?: Shot }
  | { kind: "print"; shot: Shot }
  | { kind: "seamless"; shot: Shot };

type Entry = {
  id: string;
  card: string;
  detail?: string;
  /** The damage and the result, in words the site already uses (alts, lib/about.ts, What We Can Fix). */
  damage: string;
  /** Left out when the site has no words for the result of this card. */
  result?: string;
  note?: string;
  view: View;
};

const restoration = SERVICE_CARDS.find((s) => s.href === "/tier-selection");
const reasonGenuine = REASONS.items.find((r) => r.title === "Genuine work, transparent expectations");
const mantle = RESULTS.find((r) => r.id === "mickey-mantle");
const charmander = RESULTS.find((r) => r.id === "charmander");

// "Cracking across the face, cap and jersey, before and after. Fine lines…":
// the damage is the caption's first clause, the result its second sentence.
const mantleCaption = mantle?.caption.split(", before and after. ");

/** The hero pair: the Gyarados in full, before and after (as on the home page's process steps). */
const HERO_PAIR: Shot[] = [
  {
    src: gyaradosProcessBefore,
    path: "/home/gyarados-process-before.jpg",
    alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo",
    name: "Gold Star Gyarados before restoration",
  },
  {
    src: gyaradosProcessAfter,
    path: "/home/gyarados-process-after.jpg",
    alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
    name: "Gold Star Gyarados after restoration",
  },
];

// Every real before/after the site shows, in the words it already uses.
const ENTRIES: Entry[] = [
  {
    id: "gyarados",
    card: "Gold Star Gyarados",
    detail: "Delta Species",
    damage: "a crease runs from the top edge through the name bar into the artwork, and the colors are dull",
    result: "the crease is gone and the colors are bright",
    view: {
      kind: "slider",
      before: {
        src: gyaradosBefore,
        path: "/specimen-gyarados-before.jpg",
        alt: "Close-up of a Gyarados holo card before restoration: a crease runs from the top edge through the name bar into the artwork, and the colors are dull",
        name: "Gold Star Gyarados close-up before restoration",
      },
      after: {
        src: gyaradosAfter,
        path: "/specimen-gyarados-after.jpg",
        alt: "The same corner of the Gyarados card after restoration: the crease is gone and the colors are bright",
        name: "Gold Star Gyarados close-up after restoration",
      },
    },
  },
  ...(mantle && mantle.kind === "slider"
    ? [
        {
          id: mantle.id,
          card: mantle.card,
          detail: mantle.detail,
          damage: mantleCaption?.length === 2 ? mantleCaption[0] : mantle.caption,
          result: mantleCaption?.length === 2 ? mantleCaption[1] : undefined,
          view: {
            kind: "slider" as const,
            before: { src: mantle.before, path: "/specimen-mantle-before.jpg", alt: mantle.beforeAlt, name: "Mickey Mantle card before restoration" },
            after: { src: mantle.after, path: "/specimen-mantle-after.jpg", alt: mantle.afterAlt, name: "Mickey Mantle card after restoration" },
            extra: {
              src: mantlePair,
              path: "/home/mantle-pair.jpg",
              alt: "A cracked Mickey Mantle card in a black glove next to the same card after restoration in a blue glove",
              name: "Mickey Mantle card before and after restoration, in hand",
            },
          },
        },
      ]
    : []),
  {
    id: "charmander",
    card: charmander?.card ?? "Charmander",
    detail: charmander?.detail,
    damage: "worn and bent",
    note: charmander?.caption,
    view: {
      kind: "print",
      shot: {
        src: charmanderPair,
        path: "/home/charmander-pair.jpg",
        alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
        name: "Base Set Charmander before and after restoration",
      },
    },
  },
  {
    id: "garchomp",
    card: "Garchomp",
    // The label What We Can Fix pins on this photo (the owner's TCG list).
    damage: "Edge lifts and corner lifts",
    view: {
      kind: "seamless",
      shot: {
        src: garchomp,
        path: "/home/garchomp.jpg",
        alt: "A Garchomp holo Pokémon card corner, before and after restoration",
        name: "Garchomp holo card corner before and after restoration",
      },
    },
  },
];

function shotsOf(view: View): Shot[] {
  if (view.kind === "slider") return [view.before, view.after, ...(view.extra ? [view.extra] : [])];
  return [view.shot];
}

// ImageGallery (a CollectionPage) with each photo as an ImageObject, plus the
// breadcrumb trail. Only what is true: our photos, their alt text as captions.
function structuredData() {
  const images = [...ENTRIES.flatMap((e) => shotsOf(e.view)), ...HERO_PAIR];
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "ImageGallery",
        "@id": `${SITE}${PATH}#gallery`,
        url: `${SITE}${PATH}`,
        name: TITLE,
        description: DESCRIPTION,
        inLanguage: "en-US",
        isPartOf: { "@id": `${SITE}/#website` },
        publisher: { "@id": ORG_ID },
        about: { "@type": "Thing", name: "Trading card restoration" },
        associatedMedia: images.map((s) => ({
          "@type": "ImageObject",
          contentUrl: `${SITE}${s.path}`,
          url: `${SITE}${s.path}`,
          name: s.name,
          caption: s.alt,
          creditText: "The Card Doc",
          creator: { "@id": ORG_ID },
          copyrightHolder: { "@id": ORG_ID },
        })),
      },
      { ...breadcrumbs([{ name: "Before and After", path: PATH }]), "@context": undefined },
    ],
  };
}

/** One labelled fact under a card: the damage, the result, the service. */
function Fact({ label, dark, children }: { label: string; dark: boolean; children: React.ReactNode }) {
  return (
    <div className={cn("grid gap-1.5 border-t py-4 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-5", dark ? "border-line-dark" : "border-line")}>
      <dt className={cn("label-caps pt-0.5 text-[15px]", dark ? "text-sun" : "text-cobalt")}>{label}</dt>
      <dd className={cn("m-0 text-[16px] leading-relaxed first-letter:uppercase md:text-[17px]", dark ? "text-white" : "text-ink")}>
        {children}
      </dd>
    </div>
  );
}

function Photos({ entry, dark }: { entry: Entry; dark: boolean }) {
  const v = entry.view;
  if (v.kind === "slider") {
    return (
      <div className="grid gap-8">
        <AcrylicHolder tone={dark ? "glass" : "light"} title={entry.card} detail={entry.detail} className="mx-auto w-full max-w-[34rem]">
          <BeforeAfter
            before={v.before.src}
            after={v.after.src}
            beforeAlt={v.before.alt}
            afterAlt={v.after.alt}
            sizes="(min-width: 1152px) 540px, (min-width: 1024px) 52vw, 92vw"
          />
        </AcrylicHolder>
        {v.extra && (
          <Seamless
            src={v.extra.src}
            alt={v.extra.alt}
            aspect="1446/902"
            inset="4% 4% 3%"
            sizes="(min-width: 1024px) 640px, 92vw"
            className="mx-auto w-full max-w-[40rem]"
          >
            <span className="ba-label left-3">Before</span>
            <span className="ba-label ba-label-after right-3">After</span>
          </Seamless>
        )}
      </div>
    );
  }
  if (v.kind === "print") {
    return (
      <Print
        src={v.shot.src}
        alt={v.shot.alt}
        surface={dark ? "dark" : "light"}
        border="lg"
        tilt={-1.5}
        sizes="(min-width: 1024px) 520px, 88vw"
        className="mx-auto w-full max-w-[32rem]"
      >
        <span className="ba-label left-2.5">Before</span>
        <span className="ba-label ba-label-after right-2.5">After</span>
      </Print>
    );
  }
  return (
    <Seamless
      src={v.shot.src}
      alt={v.shot.alt}
      aspect="16/11"
      backdrop="white"
      // The photo is a corner crop whose cards run off its left and bottom
      // edges: set flush to those edges, as on What We Can Fix.
      inset="6% 0 0 0"
      position="0% 100%"
      floor={false}
      sizes="(min-width: 1024px) 640px, 92vw"
      className="mx-auto w-full max-w-[40rem]"
    />
  );
}

function EntrySection({ entry, index }: { entry: Entry; index: number }) {
  // Ink and white alternate, so no colour leads two blocks in a row.
  const dark = index % 2 === 0;
  const flip = index % 2 === 1;
  const isSlider = entry.view.kind === "slider";
  return (
    <section
      id={entry.id}
      aria-labelledby={`${entry.id}-title`}
      className={cn("scroll-mt-24", dark ? "surface-ink" : index === ENTRIES.length - 1 ? "surface-chalk" : "surface-white")}
    >
      <article className="wrap section-y grid gap-y-8 lg:grid-cols-12 lg:grid-rows-[auto_auto] lg:gap-x-16 lg:gap-y-6">
        <header data-reveal className={cn("lg:col-span-5 lg:row-start-1 lg:self-end", flip ? "lg:col-start-1" : "lg:col-start-8")}>
          <div className="flex items-baseline gap-4 md:gap-5">
            <span aria-hidden className={cn("font-display text-[56px] font-black leading-none tracking-[-0.02em] md:text-[88px]", dark ? "text-sun" : "text-cobalt")}>
              {String(index + 1).padStart(2, "0")}
            </span>
            <h2 id={`${entry.id}-title`} className={cn("caps min-w-0 font-display text-[40px] font-black leading-[0.9] md:text-[56px]", dark ? "text-white" : "text-ink")}>
              {entry.card}
            </h2>
          </div>
          {entry.detail && <p className={cn("mt-3 text-[15px] font-bold", dark ? "text-sun" : "text-cobalt")}>{entry.detail}</p>}
        </header>

        <div data-reveal className={cn("min-w-0 lg:col-span-7 lg:row-span-2 lg:row-start-1 lg:self-center", flip ? "lg:col-start-6" : "lg:col-start-1")}>
          <Photos entry={entry} dark={dark} />
        </div>

        <div data-reveal className={cn("lg:col-span-5 lg:row-start-2 lg:self-start", flip ? "lg:col-start-1" : "lg:col-start-8")}>
          <dl className="m-0">
            <Fact label="The damage" dark={dark}>{entry.damage}</Fact>
            {entry.result && <Fact label="The result" dark={dark}>{entry.result}</Fact>}
            {restoration && (
              <Fact label="Service" dark={dark}>
                <Link
                  href={restoration.href}
                  className={cn(
                    "font-bold underline decoration-2 underline-offset-4",
                    dark ? "text-white decoration-sun hover:decoration-white" : "text-ink decoration-cobalt hover:text-cobalt"
                  )}
                >
                  {restoration.name}
                </Link>
              </Fact>
            )}
          </dl>
          {entry.note && <p className={cn("mt-4 text-[15px] leading-relaxed", dark ? "text-on-dark-muted" : "text-ink-soft")}>{entry.note}</p>}
          {isSlider && (
            <p className={cn("mt-6 flex items-center gap-3 text-sm font-medium", dark ? "text-on-dark-muted" : "text-ink-soft")}>
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-sun text-ink">
                <ChevronsLeftRight className="size-4" strokeWidth={2} />
              </span>
              Drag the handle, or use the arrow keys, to compare.
            </p>
          )}
        </div>
      </article>
    </section>
  );
}

export default function BeforeAndAfterPage() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <JsonLd data={structuredData()} />

      {/* Header: the title, the owner's line on genuine work, and the Gyarados in full */}
      <section className="surface-chalk">
        <div className="wrap grid items-center gap-x-16 gap-y-10 pt-12 pb-14 md:pt-20 md:pb-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
          <div className="min-w-0">
            <PageHero
              eyebrow="Gallery"
              title={TITLE}
              lines={["Card Restoration", "Before and After"]}
              lead={reasonGenuine?.body}
              actions={
                <>
                  <Link href="/tier-selection" className={cta({ size: "lg" })}>
                    Book Restoration
                    <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                  </Link>
                  <Link href="/guides/card-restoration" className={cta({ tone: "outline", size: "lg" })}>
                    <BookOpen aria-hidden className="size-5" strokeWidth={1.75} />
                    Restoration Guide
                  </Link>
                </>
              }
            />
            <nav aria-label="Cards on this page" className="hero-in mt-8 flex flex-wrap gap-2.5" style={{ ["--d" as string]: 420 }}>
              {ENTRIES.map((e) => (
                <a
                  key={e.id}
                  href={`#${e.id}`}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 text-[15px] font-bold text-ink shadow-[0_0_0_1px_var(--line)] transition-[box-shadow,color] duration-200 ease-[var(--ease-out)] hover:text-cobalt hover:shadow-[0_0_0_2px_var(--cobalt)]"
                >
                  {e.card}
                  <ArrowDown aria-hidden className="size-4" strokeWidth={2} />
                </a>
              ))}
            </nav>
          </div>

          {/* Two prints of the same Gyarados, before over after */}
          <div className="relative mx-auto aspect-[10/9] w-full max-w-[24rem] sm:max-w-[28rem] lg:max-w-none">
            <Print
              src={HERO_PAIR[0].src}
              alt={HERO_PAIR[0].alt}
              aspect="1200/796"
              tilt={-4}
              border="md"
              enterDelay={120}
              priority
              sizes="(min-width: 1024px) 340px, 72vw"
              className="absolute top-0 left-0 w-[78%]"
            >
              <span className="ba-label left-2.5">Before</span>
            </Print>
            <Print
              src={HERO_PAIR[1].src}
              alt={HERO_PAIR[1].alt}
              aspect="1200/796"
              tilt={3}
              border="md"
              enterDelay={240}
              priority
              sizes="(min-width: 1024px) 340px, 72vw"
              className="absolute right-0 bottom-0 w-[78%]"
            >
              <span className="ba-label ba-label-after right-2.5">After</span>
            </Print>
          </div>
        </div>
      </section>

      {ENTRIES.map((entry, i) => (
        <EntrySection key={entry.id} entry={entry} index={i} />
      ))}

      {/* Closing: the honest line, then the call to action */}
      <section className="surface-white">
        <div className="wrap py-16 md:py-24">
          <p data-reveal className="lead mb-10 max-w-[56ch] font-semibold text-ink md:mb-14">
            {PROCESS.honesty}
          </p>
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
                  <span className="sr-only"> (opens in a new tab)</span>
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
                <Link href="/guides/card-restoration" className={cta({ tone: "outline-light", size: "lg" })}>
                  <BookOpen aria-hidden className="size-5" strokeWidth={1.75} />
                  Restoration Guide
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
