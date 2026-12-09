import type { MetadataRoute } from "next";
import { createAdminClient } from "@/lib/supabase/admin";

// The business domain, as in public/robots.txt and the /privacy canonical,
// whichever address serves this copy of the site (not NEXT_PUBLIC_APP_URL:
// before the domain switch that is the temporary domain)
const BASE = "https://thecarddoc1.com";

// No lastModified: the site doesn't track when each page last changed, and a
// date that is always "now" teaches search engines to ignore it.
export const revalidate = 86400;

const img = (path: string) => `${BASE}${path}`;

// Real before/after and work photos from /public (owner's photos)
const HOME_IMAGES = [
  "/specimen-gyarados-before.jpg",
  "/specimen-gyarados-after.jpg",
  "/home/gyarados-process-before.jpg",
  "/home/gyarados-process-after.jpg",
  "/home/charizard-psa.jpg",
  "/home/prep-microscope.jpg",
  "/home/all-cards/rayquaza.webp",
  "/home/all-cards/mantle-1952.webp",
  "/home/all-cards/jordan-1986.webp",
].map(img);
const FIX_IMAGES = ["/home/mantle-pair.jpg", "/home/charmander-pair.jpg", "/home/garchomp.jpg"].map(img);
const PREP_IMAGES = ["/home/prep-bulbasaur-delta.jpg"].map(img);
const RESTORATION_GUIDE_IMAGES = [
  "/home/mantle-pair.jpg",
  "/specimen-gyarados-before.jpg",
  "/specimen-gyarados-after.jpg",
  "/home/charmander-pair.jpg",
].map(img);
const PREP_GUIDE_IMAGES = ["/home/prep-bulbasaur-delta.jpg", "/home/prep-microscope.jpg"].map(img);

// The "Watch the work" videos on the home page (lib/reels.ts), with our own covers
const HOME_VIDEOS: NonNullable<MetadataRoute.Sitemap[number]["videos"]> = [
  {
    title: "Charizard Gold Star card restoration",
    description: "A Charizard Gold Star Pokémon card restored by The Card Doc.",
    thumbnail_loc: img("/reels/charizard.jpg"),
    player_loc: "https://www.youtube.com/embed/UzuPoCmcv8k",
  },
  {
    title: "Lionel Messi card restoration",
    description: "A Lionel Messi card restored by The Card Doc.",
    thumbnail_loc: img("/reels/messi.jpg"),
    player_loc: "https://www.instagram.com/reel/DeXAmOXRtIQ/embed",
  },
  {
    title: "Tom Brady rookie card restoration",
    description: "A 2000 Bowman Tom Brady rookie card restored by The Card Doc.",
    thumbnail_loc: img("/reels/brady.jpg"),
    player_loc: "https://www.instagram.com/reel/DeKl_T2yC-8/embed",
  },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  let products: { slug: string }[] = [];
  try {
    const { data } = await createAdminClient().from("products").select("slug").eq("active", true);
    products = data ?? [];
  } catch {
    products = [];
  }
  return [
    { url: `${BASE}/`, changeFrequency: "weekly", priority: 1.0, images: HOME_IMAGES, videos: HOME_VIDEOS },
    { url: `${BASE}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/sms-terms`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/tier-selection`, changeFrequency: "weekly", priority: 0.95 },
    { url: `${BASE}/shop`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${BASE}/prep`, changeFrequency: "weekly", priority: 0.95, images: PREP_IMAGES },
    { url: `${BASE}/start`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/how-it-works`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${BASE}/terms`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/faq`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/what-we-can-fix`, changeFrequency: "monthly", priority: 0.8, images: FIX_IMAGES },
    { url: `${BASE}/guides`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/guides/card-restoration`, changeFrequency: "monthly", priority: 0.8, images: RESTORATION_GUIDE_IMAGES },
    { url: `${BASE}/guides/why-prep-cards-before-psa-grading`, changeFrequency: "monthly", priority: 0.8, images: PREP_GUIDE_IMAGES },
    { url: `${BASE}/subscribe`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${BASE}/about`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/gift-cards`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${BASE}/track`, changeFrequency: "monthly", priority: 0.5 },
    ...products.map((p) => ({ url: `${BASE}/shop/${p.slug}`, changeFrequency: "weekly" as const, priority: 0.7 })),
  ];
}
