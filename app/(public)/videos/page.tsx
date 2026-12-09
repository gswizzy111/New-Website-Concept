import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { PageHero } from "@/components/marketing/page-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { cta } from "@/components/brand";
import { breadcrumbs, canonical, withOg } from "@/lib/seo";
import { REELS, watchPath } from "@/lib/reels";

export const metadata: Metadata = withOg("/videos", {
  title: "Card Restoration Videos | The Card Doc",
  description: "Card restoration videos: short clips of Pokémon and sports cards restored by The Card Doc, including PSA and BGS graded cards, each on its own page to watch.",
  alternates: canonical("/videos"),
});

// Alternate slight tilts, like prints laid on the table (as on the home page).
const TILT = [-1.6, 1.2, -0.8];

/**
 * Every video in lib/reels.ts as a portrait print. A video with its own
 * watch page links there; one without opens on its platform.
 */
export default function VideosPage() {
  return (
    <div className="min-h-screen overflow-x-clip surface-chalk">
      <JsonLd data={breadcrumbs([{ name: "Videos", path: "/videos" }])} />
      <div className="wrap pt-12 pb-20 md:pt-20 md:pb-28">
        <PageHero eyebrow="Videos" title="Watch the work" lead="Short videos of cards we've restored. Pick one to watch it." />

        <ul className="mt-12 grid grid-cols-1 gap-8 min-[480px]:grid-cols-2 md:mt-16 md:grid-cols-3 md:gap-9">
          {REELS.map((reel, i) => {
            const path = watchPath(reel);
            const body = (
              <>
                <span className="relative block aspect-[1137/2000] overflow-hidden rounded-[3px] bg-white">
                  <Image
                    src={reel.cover}
                    alt={reel.alt}
                    fill
                    sizes="(min-width: 1280px) 380px, (min-width: 768px) 30vw, (min-width: 480px) 45vw, 90vw"
                    className="object-cover"
                  />
                </span>
                <span className="caps mt-3 block px-1 font-display text-2xl font-extrabold leading-none tracking-[0.02em] text-ink">
                  {reel.title}
                </span>
                <span className="mt-2 block px-1 text-[15px] leading-snug text-ink-soft">{reel.description}</span>
                <span className="mt-3 inline-flex items-center gap-2 px-1 pb-1 font-bold text-cobalt">
                  {path ? "Watch the video" : `Watch on ${reel.platform}`}
                  <ArrowRight aria-hidden className="size-4" strokeWidth={2} />
                </span>
              </>
            );
            const cls = "print print-lift group block h-full p-2 md:p-2.5 focus-visible:outline-offset-4";
            const style = { ["--tilt" as string]: `${TILT[i % TILT.length]}deg` };
            return (
              <li key={reel.id} className="mx-auto w-full max-w-[22rem]">
                {path ? (
                  <Link href={path} className={cls} style={style}>
                    {body}
                  </Link>
                ) : (
                  <a href={reel.href} target="_blank" rel="noopener noreferrer" className={cls} style={style}>
                    {body}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                )}
              </li>
            );
          })}
        </ul>

        <div className="mt-14 flex flex-col gap-5 border-t border-line pt-8 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[15px] font-medium text-ink-soft">Restoration results vary by card condition.</p>
          <Link href="/tier-selection" className={cta({ size: "lg", className: "self-start sm:self-auto" })}>
            Book a Restoration
            <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
          </Link>
        </div>
      </div>
    </div>
  );
}
