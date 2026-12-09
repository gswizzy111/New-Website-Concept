import type { MetadataRoute } from "next";
import type { StaticImageData } from "next/image";
import { createAdminClient } from "@/lib/supabase/admin";
import { REELS } from "@/lib/reels";
import { CASE_STUDIES } from "@/lib/case-studies";

// Pages import their photos statically, so Next serves them at
// /_next/static/media/<name>.<hash>.<ext>; importing the same files here gives
// the same addresses (as components/marketing/guide.tsx does).
import specimenGyaradosBefore from "@/public/specimen-gyarados-before.jpg";
import specimenGyaradosAfter from "@/public/specimen-gyarados-after.jpg";
import gyaradosProcessBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosProcessAfter from "@/public/home/gyarados-process-after.jpg";
import charizardPsa from "@/public/home/charizard-psa.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import rayquazaCard from "@/public/home/all-cards/rayquaza.webp";
import mantle1952Card from "@/public/home/all-cards/mantle-1952.webp";
import jordan1986Card from "@/public/home/all-cards/jordan-1986.webp";
import mantlePair from "@/public/home/mantle-pair.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import garchomp from "@/public/home/garchomp.jpg";
import prepBulbasaurDelta from "@/public/home/prep-bulbasaur-delta.jpg";
import mantleInHand from "@/public/about/mantle-in-hand.jpg";
import mantleDetailBefore from "@/public/about/mantle-detail-before.jpg";

// The business domain, as in public/robots.txt and the /privacy canonical,
// whichever address serves this copy of the site (not NEXT_PUBLIC_APP_URL:
// before the domain switch that is the temporary domain)
const BASE = "https://thecarddoc1.com";

// No lastModified: the site doesn't track when each page last changed, and a
// date that is always "now" teaches search engines to ignore it.
export const revalidate = 86400;

const img = (photo: StaticImageData) => `${BASE}${photo.src}`;

// Real before/after and work photos (owner's photos), as each page renders them
const HOME_IMAGES = [
  specimenGyaradosBefore,
  specimenGyaradosAfter,
  gyaradosProcessBefore,
  gyaradosProcessAfter,
  charizardPsa,
  prepMicroscope,
  rayquazaCard,
  mantle1952Card,
  jordan1986Card,
].map(img);
const ABOUT_IMAGES = [specimenGyaradosBefore, specimenGyaradosAfter].map(img);
const FIX_IMAGES = [mantleDetailBefore, mantlePair, charmanderPair, garchomp].map(img);
const START_IMAGES = [mantleInHand, charmanderPair, garchomp].map(img);
const FAQ_IMAGES = [charmanderPair].map(img);
const SHOP_IMAGES = [charizardPsa].map(img);
const PREP_IMAGES = [prepBulbasaurDelta].map(img);
const RESTORATION_GUIDE_IMAGES = [mantlePair, specimenGyaradosBefore, specimenGyaradosAfter, charmanderPair].map(img);
const PREP_GUIDE_IMAGES = [prepBulbasaurDelta, prepMicroscope].map(img);
const GALLERY_IMAGES = [specimenGyaradosBefore, specimenGyaradosAfter, gyaradosProcessBefore, gyaradosProcessAfter, mantlePair, charmanderPair, garchomp].map(img);

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  let products: { slug: string }[] = [];
  try {
    const { data } = await createAdminClient().from("products").select("slug").eq("active", true);
    products = data ?? [];
  } catch {
    products = [];
  }
  return [
    { url: `${BASE}/`, changeFrequency: "weekly", priority: 1.0, images: HOME_IMAGES },
    { url: `${BASE}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/sms-terms`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/card-restoration`, changeFrequency: "weekly", priority: 0.95 },
    { url: `${BASE}/tier-selection`, changeFrequency: "weekly", priority: 0.95 },
    { url: `${BASE}/shop`, changeFrequency: "weekly", priority: 0.8, images: SHOP_IMAGES },
    { url: `${BASE}/psa-card-prep`, changeFrequency: "weekly", priority: 0.9 },
    { url: `${BASE}/tools/grading-calculator`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/prep`, changeFrequency: "weekly", priority: 0.95, images: PREP_IMAGES },
    { url: `${BASE}/start`, changeFrequency: "monthly", priority: 0.7, images: START_IMAGES },
    { url: `${BASE}/how-it-works`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${BASE}/terms`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/faq`, changeFrequency: "monthly", priority: 0.7, images: FAQ_IMAGES },
    { url: `${BASE}/what-we-can-fix`, changeFrequency: "monthly", priority: 0.8, images: FIX_IMAGES },
    { url: `${BASE}/guides`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/card-restoration`, changeFrequency: "monthly", priority: 0.8, images: RESTORATION_GUIDE_IMAGES },
    { url: `${BASE}/guides/why-prep-cards-before-psa-grading`, changeFrequency: "monthly", priority: 0.8, images: PREP_GUIDE_IMAGES },
    { url: `${BASE}/guides/can-a-creased-card-be-fixed`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/card-dents-and-corner-lifts`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/pokemon-card-restoration`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/sports-card-restoration`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/card-restoration-cost`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/how-long-does-card-restoration-take`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/prep-vs-restoration`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/is-it-ok-to-clean-cards-before-grading`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/psa-altered-cards`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/how-to-choose-a-card-restoration-service`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/is-card-restoration-worth-it`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/card-restoration-new-jersey`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${BASE}/guides/how-to-ship-trading-cards`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/psa-grading-scale`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/can-card-whitening-be-fixed`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/card-scratches`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/water-damaged-cards`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/card-surface-dirt-and-stains`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/psa-vs-bgs-vs-cgc-vs-tag`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/guides/one-piece-card-restoration`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/magic-the-gathering-card-restoration`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/yu-gi-oh-card-restoration`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/diy-card-restoration-kit-vs-professional`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/how-to-tell-if-a-card-was-restored`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/tools/centering-checker`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/how-to-store-trading-cards`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/psa-grade-lower-than-expected`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/cracking-a-graded-card-slab`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/case-studies`, changeFrequency: "monthly", priority: 0.7 },
    ...CASE_STUDIES.map((c) => ({ url: `${BASE}/case-studies/${c.slug}`, changeFrequency: "monthly" as const, priority: 0.6 })),
    { url: `${BASE}/guides/print-lines-and-factory-defects`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/before-and-after`, changeFrequency: "monthly", priority: 0.8, images: GALLERY_IMAGES },
    { url: `${BASE}/videos`, changeFrequency: "monthly", priority: 0.6 },
    ...REELS.filter((r) => r.slug && r.uploadDate).map((r) => ({
      url: `${BASE}/videos/${r.slug}`,
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
    { url: `${BASE}/subscribe`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${BASE}/about`, changeFrequency: "monthly", priority: 0.6, images: ABOUT_IMAGES },
    { url: `${BASE}/gift-cards`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/track`, changeFrequency: "monthly", priority: 0.5 },
    ...products.map((p) => ({ url: `${BASE}/shop/${p.slug}`, changeFrequency: "weekly" as const, priority: 0.5 })),
  ];
}
