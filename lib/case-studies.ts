import type { StaticImageData } from "next/image";
import { RESULTS } from "@/lib/about";
import { REELS, type Reel } from "@/lib/reels";
import gyaradosBefore from "@/public/specimen-gyarados-before.jpg";
import gyaradosAfter from "@/public/specimen-gyarados-after.jpg";
import gyaradosProcessBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosProcessAfter from "@/public/home/gyarados-process-after.jpg";
import mantleBefore from "@/public/specimen-mantle-before.jpg";
import mantleAfter from "@/public/specimen-mantle-after.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";
import mantleDetail from "@/public/about/mantle-detail-before.jpg";
import mantleInHand from "@/public/about/mantle-in-hand.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import charmanderAfter from "@/public/home/charmander-after.jpg";

/**
 * Case studies (/case-studies and /case-studies/[slug]): one page per real
 * card the site already shows with photos.
 *
 * Rules for this file:
 * - Words only from the site as it stands: photo captions and alt text,
 *   lib/about.ts (RESULTS), lib/reels.ts, the restoration guide. Never add a
 *   step, method, grade, price or outcome the owner hasn't written. A card
 *   with nothing written about its damage says nothing about it (the video
 *   shows the work).
 * - No em dashes in visible copy (the owner's lists that use them stay on
 *   their own pages).
 * - Real photos only; a slider pair must be the same card, aligned.
 * - Left out for now, too thin for a page of their own: the Garchomp corner
 *   (one small crop), the Ditto (Bulbasaur, EX Delta Species) prep photo
 *   (prep, one photo) and the Charmander review (nothing on the site says
 *   it is this Charmander).
 */

export type CasePhoto = {
  src: StaticImageData;
  alt: string;
  /** "Before" or "After" chip on the photo, when it shows one state. */
  label?: "Before" | "After";
  /** Short caption under the photo. */
  caption?: string;
  /** "cover" crops to `aspect`; "contain" shows a composite whole. */
  fit?: "cover" | "contain";
  aspect?: string;
  position?: string;
  /** Background behind a contained photo (its own dark). */
  matte?: string;
  /** A cut-out-on-white photo, set on the studio sweep (Seamless). */
  seamless?: boolean;
};

export type CaseStudy = {
  slug: string;
  /** The page's H1. */
  title: string;
  /** The card's short name (breadcrumbs, links, the holder caption). */
  name: string;
  /** A short detail line, the site's own words. */
  detail?: string;
  kind: "TCG" | "Sports card";
  /** One line for search snippets and the index card. */
  summary: string;
  /** The paragraph under the H1. */
  lead: string;
  /** What the damage was, line by line. Empty when the site doesn't say. */
  damage: string[];
  /** How it came out, line by line. Empty when the site doesn't say. */
  result: string[];
  /** A drag-to-compare pair: the same card, aligned. */
  slider?: { before: StaticImageData; after: StaticImageData; beforeAlt: string; afterAlt: string };
  /** The hero photo when there is no slider and no video. */
  hero?: CasePhoto;
  /** More photos of the same card. */
  photos: CasePhoto[];
  /** The video of the work, from lib/reels.ts. */
  reel?: Reel;
  /** Index card, related links and the share image. */
  thumb: { src: StaticImageData; alt: string; position?: string };
  /** The What We Can Fix section for this kind of card. */
  fixAnchor: "tcg" | "sports";
};

function reel(id: string): Reel {
  const r = REELS.find((x) => x.id === id);
  if (!r) throw new Error(`Unknown reel ${id}`);
  return r;
}

const mantle = RESULTS.find((r) => r.id === "mickey-mantle");
const charmander = RESULTS.find((r) => r.id === "charmander");

const charizardReel = reel("charizard");
const bradyReel = reel("brady");
const messiReel = reel("messi");

export const CASE_STUDIES: CaseStudy[] = [
  {
    slug: "gold-star-gyarados-crease",
    title: "Gold Star Gyarados Crease Restoration",
    name: "Gold Star Gyarados",
    detail: "Delta Species",
    kind: "TCG",
    // Home and About slider alt text, the home process photos' alt text.
    summary:
      "A Gold Star Gyarados Pokémon card with a crease from the top edge into the artwork, before and after restoration by The Card Doc.",
    lead:
      "A crease ran from the top edge through the name bar into the artwork, and the colors were dull. After restoration, the crease is gone and the colors are bright.",
    damage: [
      "A crease from the top edge through the name bar into the artwork",
      "Dull colors across the holo",
    ],
    result: ["The crease is gone", "The colors and the holo are bright"],
    slider: {
      before: gyaradosBefore,
      after: gyaradosAfter,
      beforeAlt:
        "Close-up of a Gold Star Gyarados Pokémon card before restoration: a crease runs from the top edge through the name bar into the artwork, and the colors are dull",
      afterAlt: "The same corner of the Gold Star Gyarados card after restoration: the crease is gone and the colors are bright",
    },
    photos: [
      {
        src: gyaradosProcessBefore,
        alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo",
        label: "Before",
        aspect: "1200/796",
      },
      {
        src: gyaradosProcessAfter,
        alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
        label: "After",
        aspect: "1200/796",
      },
    ],
    thumb: {
      src: gyaradosProcessAfter,
      alt: "A Gold Star Gyarados Pokémon card after restoration",
      position: "28% 50%",
    },
    fixAnchor: "tcg",
  },
  {
    slug: "mickey-mantle-cracking",
    title: "Cracked Mickey Mantle Card Restoration",
    name: "Mickey Mantle",
    detail: mantle?.detail ?? "Banner, cap, face and jersey",
    kind: "Sports card",
    // lib/about.ts RESULTS and PROCESS, the restoration guide.
    summary:
      "A cracked Mickey Mantle baseball card, before and after restoration by The Card Doc: cracking across the face, cap and jersey, reduced.",
    lead:
      mantle?.caption ??
      "Cracking across the face, cap and jersey, before and after. Fine lines are still visible up close: restoration reduces damage, it doesn't erase a card's history.",
    damage: ["Cracks across the cap, face and jersey"],
    result: [
      "The cracking across the face, cap and jersey was reduced",
      "Fine lines are still visible up close",
    ],
    slider: {
      before: mantleBefore,
      after: mantleAfter,
      beforeAlt: "A Mickey Mantle card before restoration, cracked across the face and jersey",
      afterAlt: "The same Mickey Mantle baseball card after restoration",
    },
    photos: [
      {
        src: mantlePair,
        alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
        caption: "Mickey Mantle, before and after restoration",
        aspect: "1446/902",
        seamless: true,
      },
      {
        src: mantleDetail,
        alt: "Close-up of a Mickey Mantle card before restoration, with cracks across the cap, face and jersey",
        label: "Before",
        caption: "Mickey Mantle, before restoration",
        aspect: "880/760",
        position: "38% 32%",
      },
    ],
    thumb: {
      src: mantleInHand,
      alt: "A Mickey Mantle baseball card after restoration, held in a blue nitrile glove",
      position: "50% 40%",
    },
    fixAnchor: "sports",
  },
  {
    slug: "base-set-charmander",
    title: "Base Set Charmander Restoration",
    name: "Base Set Charmander",
    detail: charmander?.detail ?? "Base Set, 46/102",
    kind: "TCG",
    // lib/about.ts RESULTS, the What We Can Fix photo's alt text.
    summary:
      "A Base Set Charmander Pokémon card (46/102), worn and bent before restoration, beside the same card after restoration by The Card Doc.",
    lead: "A Base Set Charmander, worn and bent before restoration, beside the same card after restoration.",
    damage: ["Worn and bent"],
    result: [],
    hero: {
      src: charmanderPair,
      alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
      caption: charmander?.caption ?? "Before and after restoration, side by side.",
      aspect: "576/513",
      fit: "contain",
      matte: "#0e1330",
    },
    photos: [
      {
        src: charmanderAfter,
        alt: "A Base Set Charmander Pokémon card after restoration",
        label: "After",
        aspect: "364/503",
      },
    ],
    thumb: {
      src: charmanderAfter,
      alt: "A Base Set Charmander Pokémon card after restoration",
      position: "50% 30%",
    },
    fixAnchor: "tcg",
  },
  {
    slug: "gold-star-charizard",
    title: "Gold Star Charizard Restoration",
    name: "Gold Star Charizard",
    kind: "TCG",
    // lib/reels.ts and the home page's video list (app/sitemap.ts).
    summary: "A Charizard Gold Star Pokémon card restored by The Card Doc. Watch the work on YouTube.",
    lead: "A Charizard Gold Star Pokémon card restored by The Card Doc.",
    damage: [],
    result: [],
    reel: charizardReel,
    photos: [],
    thumb: {
      src: charizardReel.cover,
      alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove",
      position: "50% 34%",
    },
    fixAnchor: "tcg",
  },
  {
    slug: "tom-brady-2000-bowman-rookie",
    title: "Tom Brady 2000 Bowman Rookie Card Restoration",
    name: "Tom Brady",
    detail: "2000 Bowman rookie card",
    kind: "Sports card",
    // lib/reels.ts and the home page's video list (app/sitemap.ts).
    summary: "A 2000 Bowman Tom Brady rookie card restored by The Card Doc. Watch the work on Instagram.",
    lead: "A 2000 Bowman Tom Brady rookie card restored by The Card Doc.",
    damage: [],
    result: [],
    reel: bradyReel,
    photos: [],
    thumb: {
      src: bradyReel.cover,
      alt: "A 2000 Bowman Tom Brady rookie card in a PSA slab, held in black gloves",
      position: "50% 55%",
    },
    fixAnchor: "sports",
  },
  {
    slug: "lionel-messi",
    title: "Lionel Messi Card Restoration",
    name: "Lionel Messi",
    kind: "Sports card",
    // lib/reels.ts and the home page's video list (app/sitemap.ts).
    summary: "A Lionel Messi card restored by The Card Doc. Watch the work on Instagram.",
    lead: "A Lionel Messi card restored by The Card Doc.",
    damage: [],
    result: [],
    reel: messiReel,
    photos: [],
    thumb: {
      src: messiReel.cover,
      alt: "A Lionel Messi card in a Beckett slab, held over a steel bench",
      position: "50% 66%",
    },
    fixAnchor: "sports",
  },
];

export function caseStudy(slug: string): CaseStudy | undefined {
  return CASE_STUDIES.find((c) => c.slug === slug);
}

export const CASE_STUDIES_PATH = "/case-studies";

export function casePath(c: CaseStudy) {
  return `${CASE_STUDIES_PATH}/${c.slug}`;
}

/** Every photo a case shows, for search data. */
export function caseImages(c: CaseStudy): StaticImageData[] {
  return [
    ...(c.slider ? [c.slider.after, c.slider.before] : []),
    ...(c.hero ? [c.hero.src] : []),
    ...(c.reel ? [c.reel.cover] : []),
    ...c.photos.map((p) => p.src),
  ];
}
