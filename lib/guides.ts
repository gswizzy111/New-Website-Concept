/**
 * Every guide under /guides, in reading order. GuidePage uses it for the
 * "More guides" block (the current guide is left out). Titles match each
 * guide's H1; blurbs match the /guides index.
 */

export type GuideLink = { href: string; title: string; blurb: string };

export const GUIDES: readonly GuideLink[] = [
  {
    href: "/guides/card-restoration",
    title: "Card Restoration: What It Fixes and How It Works",
    blurb: "Creases, dents, corner lifts and cleaning: what restoration can and can't do, and the grading risks.",
  },
  {
    href: "/guides/why-prep-cards-before-psa-grading",
    title: "Why Prep Cards Before PSA Grading",
    blurb: "Fingerprints, oils, dirt and grime can all cost you points. Why prep matters before you submit.",
  },
];
