import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Print } from "@/components/brand";
import { casePath, type CaseStudy } from "@/lib/case-studies";
import { cn } from "@/lib/utils";

// Alternate slight tilts, like prints laid on the table.
const TILT = [-1.6, 1.2, -0.8];

/**
 * One case study as a link: its photo as a portrait print, what kind of card
 * it is, the page's title and, on the index, its one-line summary.
 */
export function CaseTile({
  study,
  index = 0,
  summary = false,
  compact = false,
  as: Heading = "h3",
  sizes = "(min-width: 1024px) 380px, (min-width: 640px) 44vw, 88vw",
  className,
}: {
  study: CaseStudy;
  index?: number;
  summary?: boolean;
  /** Smaller title, for the five-across "More case studies" row. */
  compact?: boolean;
  as?: "h2" | "h3";
  sizes?: string;
  className?: string;
}) {
  return (
    <Link href={casePath(study)} className={cn("group flex h-full flex-col rounded-[14px] focus-visible:outline-offset-8", className)}>
      <Print
        src={study.thumb.src}
        alt={study.thumb.alt}
        aspect="4/5"
        position={study.thumb.position}
        tilt={TILT[index % TILT.length]}
        lift
        sizes={sizes}
      />
      <div className={cn("px-1", compact ? "mt-5" : "mt-6")}>
        <span className="label-caps block text-[14px] tracking-[0.08em] text-cobalt">
          {study.kind}
          {study.detail && <span className="text-ink-soft"> · {study.detail}</span>}
        </span>
        <Heading
          className={cn(
            "mt-2 font-display font-extrabold leading-[0.95] text-ink transition-colors duration-200 group-hover:text-cobalt",
            compact ? "text-[24px] md:text-[26px]" : "text-[28px] md:text-[32px]"
          )}
        >
          {study.title}
        </Heading>
        {summary && <p className="mt-3 text-[16px] leading-relaxed text-ink-soft">{study.summary}</p>}
      </div>
      <span className="mt-auto inline-flex items-center gap-2 px-1 pt-4 font-bold text-cobalt">
        See the case
        <ArrowRight aria-hidden className="size-4 transition-transform duration-200 group-hover:translate-x-[3px] motion-reduce:transition-none" strokeWidth={2} />
      </span>
    </Link>
  );
}
