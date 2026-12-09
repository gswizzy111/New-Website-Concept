import type { StaticImageData } from "next/image";
import charizard from "@/public/reels/charizard.jpg";
import messi from "@/public/reels/messi.jpg";
import brady from "@/public/reels/brady.jpg";

/**
 * "Watch the work" on the home page: three videos, each with its own cover.
 * Covers share one shape (1137:2000, the Charizard cover's), saved in
 * /public/reels. `views` is shown under the title when set.
 *
 * Each video with a verified `uploadDate` also gets its own watch page at
 * /videos/<slug> (search engines index a video only from a page that is
 * mainly that one video). `uploadDate` and `duration` come from the platform
 * itself (YouTube's video details, Instagram's post data); never guess them.
 * Leave `uploadDate` out when it can't be checked: that video then gets no
 * watch page.
 */
export type Reel = {
  id: string;
  /** The watch page's address: /videos/<slug> */
  slug: string;
  title: string;
  href: string;
  platform: "YouTube" | "Instagram";
  views?: string;
  cover: StaticImageData;
  /** The same cover at its stable public address, for search data and the sitemap */
  coverPath: string;
  alt: string;
  /** One plain line on what the video shows */
  description: string;
  /** The service the video shows: restoration (/tier-selection) or prep (/prep) */
  service: "restoration" | "prep";
  /** When the platform says it was posted, ISO 8601 with offset */
  uploadDate?: string;
  /** Length, ISO 8601 (PT49S) */
  duration?: string;
};

export const REELS: Reel[] = [
  {
    id: "charizard",
    slug: "charizard-gold-star-restoration",
    title: "Charizard Gold Star",
    href: "https://youtube.com/shorts/UzuPoCmcv8k",
    platform: "YouTube",
    views: "8M Views",
    cover: charizard,
    coverPath: "/reels/charizard.jpg",
    alt: "A Charizard Gold Star Pokémon card after restoration, in a PSA slab, held in a blue glove",
    description: "A PSA 4 Charizard Gold Star restored by The Card Doc and sent back to PSA for a new grade.",
    service: "restoration",
    // YouTube's video details (publish date; length_seconds 49), checked Dec 8, 2026
    uploadDate: "2026-11-09T15:02:58-08:00",
    duration: "PT49S",
  },
  {
    id: "messi",
    slug: "lionel-messi-card-restoration",
    title: "Lionel Messi",
    href: "https://www.instagram.com/reel/DeXAmOXRtIQ/",
    platform: "Instagram",
    views: "400K Views",
    cover: messi,
    coverPath: "/reels/messi.jpg",
    alt: "A Lionel Messi card after restoration, in a Beckett slab, held over a steel bench",
    description: "A BGS 8 Lionel Messi rookie card restored by The Card Doc.",
    service: "restoration",
    // Instagram's post data (taken_at 1791733786; video duration_s 41), checked Dec 8, 2026
    uploadDate: "2026-10-11T11:49:46-04:00",
    duration: "PT41S",
  },
  {
    id: "brady",
    slug: "tom-brady-rookie-card-restoration",
    title: "Tom Brady",
    href: "https://www.instagram.com/reel/DeKl_T2yC-8/",
    platform: "Instagram",
    views: "100K Views",
    cover: brady,
    coverPath: "/reels/brady.jpg",
    alt: "A 2000 Bowman Tom Brady rookie card after restoration, in a PSA slab, held in black gloves",
    description: "A 2000 Bowman Tom Brady rookie card restored by The Card Doc, back from PSA with its grade.",
    service: "restoration",
    // Instagram's post data (taken_at 1791317026; video duration_s 32), checked Dec 8, 2026
    uploadDate: "2026-10-06T16:03:46-04:00",
    duration: "PT32S",
  },
];

/**
 * The address that plays a video inside the page, or null if it can't be
 * embedded. `autoplay` (the home page dialog, opened by a click) starts a
 * YouTube video at once; watch pages and search data use the plain player.
 */
export function embedUrl(reel: Reel, { autoplay = true }: { autoplay?: boolean } = {}): string | null {
  const yt = reel.href.match(/youtube\.com\/shorts\/([A-Za-z0-9_-]+)|youtu\.be\/([A-Za-z0-9_-]+)|[?&]v=([A-Za-z0-9_-]+)/);
  if (yt) return `https://www.youtube.com/embed/${yt[1] ?? yt[2] ?? yt[3]}${autoplay ? "?autoplay=1&playsinline=1" : "?playsinline=1"}`;
  const ig = reel.href.match(/^https:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p)\/([A-Za-z0-9_-]+)/);
  if (ig) return `https://www.instagram.com/reel/${ig[1]}/embed`;
  return null;
}

/** A video with its own watch page: a verified upload date and a player. */
export type WatchableReel = Reel & { uploadDate: string };

export function hasWatchPage(reel: Reel): reel is WatchableReel {
  return Boolean(reel.uploadDate) && embedUrl(reel) !== null;
}

/** The videos with a watch page, in home page order. */
export const WATCHABLE_REELS: WatchableReel[] = REELS.filter(hasWatchPage);

/** A video's watch page, or null if it has none. */
export function watchPath(reel: Reel): string | null {
  return hasWatchPage(reel) ? `/videos/${reel.slug}` : null;
}

export function reelBySlug(slug: string): WatchableReel | undefined {
  return WATCHABLE_REELS.find((r) => r.slug === slug);
}

/** The page that sells the service a video shows, and its button. */
export const SERVICE_PAGE: Record<Reel["service"], { href: string; label: string }> = {
  restoration: { href: "/tier-selection", label: "Book a Restoration" },
  prep: { href: "/prep", label: "PSA Prep Pricing" },
};
