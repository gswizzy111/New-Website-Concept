"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Camera, Play } from "lucide-react";
import { embedUrl, type Reel } from "@/lib/reels";
import { cn } from "@/lib/utils";

/**
 * A case study's video as a portrait print: the cover with the sun play
 * button until it's clicked, then YouTube's or Instagram's own player in
 * the same frame (nothing loads from them before that). It is a plain link
 * to the video until the page is interactive, and stays one for a video
 * that can't be embedded.
 */
export function CaseVideo({
  reel,
  priority,
  sizes = "(min-width: 1024px) 380px, 78vw",
  className,
}: {
  reel: Reel;
  priority?: boolean;
  sizes?: string;
  className?: string;
}) {
  const src = embedUrl(reel);
  const [playing, setPlaying] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  // The link that was clicked is gone: keyboard focus moves to the player.
  useEffect(() => {
    if (playing) frame.current?.focus();
  }, [playing]);

  return (
    <figure className={cn("print print-dark m-0 p-2 md:p-2.5", className)}>
      <div className="relative aspect-[9/16] overflow-hidden rounded-[3px] bg-ink">
        {playing && src ? (
          <iframe
            ref={frame}
            src={src}
            title={`${reel.title} (${reel.platform} video)`}
            allow="autoplay; encrypted-media; picture-in-picture; web-share"
            allowFullScreen
            className="absolute inset-0 h-full w-full border-0"
          />
        ) : (
          <a
            href={reel.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (!src || e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              setPlaying(true);
            }}
            aria-label={`Play ${reel.title} (${reel.platform} video)`}
            className="group absolute inset-0 block focus-visible:outline-offset-[-4px]"
          >
            <Image src={reel.cover} alt="" fill sizes={sizes} priority={priority} className="object-cover" />
            <span aria-hidden className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-ink/75 to-transparent" />
            <span aria-hidden className="absolute inset-0 grid place-items-center">
              <span className="grid size-16 place-items-center rounded-full bg-sun text-ink shadow-[0_0_0_3px_var(--white),0_10px_22px_-8px_rgba(8,12,40,0.6)] transition-transform duration-300 ease-[var(--ease-out)] group-hover:scale-110 group-focus-visible:scale-110 motion-reduce:transition-none md:size-[4.5rem]">
                <Play className="size-7 translate-x-0.5 fill-ink md:size-8" strokeWidth={1.75} />
              </span>
            </span>
            <span
              aria-hidden
              className="absolute bottom-3 left-3 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-white px-3 text-[13px] font-extrabold text-ink shadow-[0_6px_14px_-6px_rgba(8,12,40,0.55)]"
            >
              {reel.platform === "YouTube" ? (
                <Play className="size-4 fill-ink" strokeWidth={1.75} />
              ) : (
                <Camera className="size-4" strokeWidth={1.75} />
              )}
              {reel.platform}
            </span>
          </a>
        )}
      </div>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-1 pt-3 pb-0.5">
        <span className="caps font-display text-xl font-extrabold leading-none tracking-[0.02em] text-ink md:text-[22px]">
          {reel.title}
        </span>
        {reel.views && <span className="text-[15px] font-bold text-ink-soft tabular-nums">{reel.views}</span>}
      </figcaption>
    </figure>
  );
}
