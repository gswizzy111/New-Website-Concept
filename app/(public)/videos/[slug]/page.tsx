import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { JsonLd } from "@/components/seo/json-ld";
import { cta } from "@/components/brand";
import { ORG_ID, SITE, breadcrumbs, canonical, withOg } from "@/lib/seo";
import { SERVICE_PAGE, WATCHABLE_REELS, embedUrl, reelBySlug, type Reel } from "@/lib/reels";

/**
 * One video per page (/videos/<slug>), so search engines can list it as a
 * video result: the player is in the page on load, with VideoObject and
 * BreadcrumbList data built from lib/reels.ts. Only videos with a verified
 * upload date get a page; any other slug is a 404.
 */

export const dynamicParams = false;

export function generateStaticParams() {
  return WATCHABLE_REELS.map((reel) => ({ slug: reel.slug }));
}

const SERVICE_NAME: Record<Reel["service"], string> = {
  restoration: "Card Restoration",
  prep: "PSA Prep",
};

/** "PT49S" or "PT1M5S" as "0:49" or "1:05". */
function clock(duration: string) {
  const m = duration.match(/^PT(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  return `${Number(m[1] ?? 0)}:${String(Number(m[2] ?? 0)).padStart(2, "0")}`;
}

function postedOn(uploadDate: string) {
  return new Date(uploadDate).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const reel = reelBySlug(slug);
  if (!reel) return {};
  const path = `/videos/${reel.slug}`;
  return withOg(path, {
    title: `${reel.title} ${SERVICE_NAME[reel.service]} Video | The Card Doc`,
    description: reel.description,
    alternates: canonical(path),
    openGraph: { images: [{ url: reel.coverPath, width: reel.cover.width, height: reel.cover.height, alt: reel.alt }] },
  });
}

export default async function VideoPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const reel = reelBySlug(slug);
  if (!reel) notFound();

  const path = `/videos/${reel.slug}`;
  const player = embedUrl(reel, { autoplay: false })!;
  const service = SERVICE_PAGE[reel.service];
  const length = reel.duration ? clock(reel.duration) : null;

  const data = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "VideoObject",
        "@id": `${SITE}${path}#video`,
        name: `${reel.title} ${SERVICE_NAME[reel.service].toLowerCase()}`,
        description: reel.description,
        thumbnailUrl: [`${SITE}${reel.coverPath}`],
        uploadDate: reel.uploadDate,
        ...(reel.duration ? { duration: reel.duration } : {}),
        embedUrl: player,
        url: `${SITE}${path}`,
        mainEntityOfPage: `${SITE}${path}`,
        publisher: { "@id": ORG_ID },
        inLanguage: "en-US",
      },
      { ...breadcrumbs([{ name: "Videos", path: "/videos" }, { name: reel.title, path }]), "@context": undefined },
    ],
  };

  return (
    <div className="min-h-screen overflow-x-clip surface-chalk">
      <JsonLd data={data} />

      <div className="wrap pt-8 pb-20 md:pt-12 md:pb-28">
        <Link
          href="/videos"
          className="-ml-1 inline-flex min-h-11 items-center gap-1.5 rounded-full px-1 text-sm font-bold text-cobalt underline-offset-4 hover:underline"
        >
          <ArrowLeft aria-hidden className="size-4" strokeWidth={2} />
          All videos
        </Link>

        <div className="mt-6 grid gap-10 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-16">
          <header className="lg:col-start-2 lg:row-start-1 lg:self-end">
            <p className="eyebrow mb-4 inline-flex items-center gap-2.5 text-cobalt">
              <span aria-hidden className="h-[3px] w-6 rounded-full bg-cobalt" />
              {SERVICE_NAME[reel.service]}
            </p>
            <h1 className="display-md text-ink">{reel.title}</h1>
            <p className="lead mt-5 text-ink-soft">{reel.description}</p>
          </header>

          {/* The player loads with the page (not on click), as search engines need for a video page. */}
          <div className="print mx-auto w-full max-w-[26rem] p-2 md:p-2.5 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mx-0">
            <iframe
              src={player}
              title={`${reel.title} (${reel.platform} video)`}
              loading="lazy"
              allow="encrypted-media; picture-in-picture; web-share"
              allowFullScreen
              className="block aspect-[9/16] h-auto w-full rounded-[3px] border-0 bg-ink"
            />
          </div>

          <div className="lg:col-start-2 lg:row-start-2">
            <dl className="flex flex-wrap gap-x-8 gap-y-3 border-y border-line py-4 text-[15px]">
              <div>
                <dt className="label-caps text-ink-soft">Posted</dt>
                <dd className="font-bold text-ink">
                  <time dateTime={reel.uploadDate}>{postedOn(reel.uploadDate)}</time>
                </dd>
              </div>
              {length && (
                <div>
                  <dt className="label-caps text-ink-soft">Length</dt>
                  <dd className="font-bold text-ink tabular-nums">{length}</dd>
                </div>
              )}
              <div>
                <dt className="label-caps text-ink-soft">On</dt>
                <dd className="font-bold text-ink">{reel.platform}</dd>
              </div>
            </dl>

            <div className="mt-8 flex flex-col items-start gap-5 sm:flex-row sm:items-center">
              <Link href={service.href} className={cta({ size: "lg" })}>
                {service.label}
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
              <a href={reel.href} target="_blank" rel="noopener noreferrer" className="tlink inline-flex min-h-11 items-center text-sm font-bold text-ink">
                Open on {reel.platform}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </div>
            {reel.service === "restoration" && (
              <p className="mt-6 text-[15px] font-medium text-ink-soft">Restoration results vary by card condition.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
