import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { BrandLogo, cta, type CtaTone } from "@/components/brand";
import { INSTAGRAM_URL, canonical, withOg } from "@/lib/seo";

/**
 * Link-in-bio hub for the YouTube, TikTok and Instagram profiles. Not a search
 * page: noindex, canonical to itself. The buttons carry no UTM tags (tags on
 * internal links would restart the visit's campaign in GA4); tag the bio URL
 * itself per platform instead, e.g. /links?utm_source=youtube&utm_medium=social.
 * lib/tracking-guard.ts only blocks email/token-style parameters, so utm_* is safe.
 */
export const metadata: Metadata = withOg("/links", {
  title: "Links | The Card Doc",
  description: "Expert PSA prep and card restoration. Every card treated like it's worth a fortune.",
  alternates: canonical("/links"),
  robots: { index: false, follow: true },
});

const LINKS: { href: string; label: string; tone: CtaTone }[] = [
  { href: "/card-restoration", label: "Card restoration", tone: "sun" },
  { href: "/psa-card-prep", label: "PSA card prep", tone: "sun" },
  { href: "/tier-selection", label: "Restoration prices", tone: "outline" },
  { href: "/prep", label: "Prep prices", tone: "outline" },
  { href: "/shop", label: "DIY kits", tone: "outline" },
  { href: "/videos", label: "Watch the work", tone: "outline" },
];

const BUTTON = "w-full justify-between text-left";

export default function LinksPage() {
  return (
    <div className="surface-chalk">
      <div className="mx-auto flex w-full max-w-md flex-col items-center px-4 pt-8 pb-12 md:pt-14">
        <BrandLogo size={72} wordmark={false} priority />
        <h1 className="mt-4 font-display text-[34px] font-black uppercase leading-none text-ink">The Card Doc</h1>
        <p className="mt-3 text-center text-[16px] leading-snug text-ink-soft">
          Expert PSA prep and card restoration. Every card treated like it&apos;s worth a fortune.
        </p>

        <ul className="mt-7 flex w-full flex-col gap-3">
          {LINKS.map((l) => (
            <li key={l.href}>
              <Link href={l.href} className={cta({ tone: l.tone, size: "lg", className: BUTTON })}>
                {l.label}
                <ArrowRight aria-hidden className="size-5" strokeWidth={1.75} />
              </Link>
            </li>
          ))}
          <li>
            <a href={INSTAGRAM_URL} target="_blank" rel="noopener noreferrer" className={cta({ tone: "ink", size: "lg", className: BUTTON })}>
              <span className="flex flex-col leading-tight">
                Free Photo Review
                <span className="text-[13px] font-semibold opacity-80">DM us on @the_card_doc</span>
              </span>
              <span className="sr-only">on Instagram (opens in a new tab)</span>
              <ArrowUpRight aria-hidden className="size-5" strokeWidth={1.75} />
            </a>
          </li>
          <li>
            <Link href="/guides" className={cta({ tone: "outline", size: "lg", className: BUTTON })}>
              Guides
              <ArrowRight aria-hidden className="size-5" strokeWidth={1.75} />
            </Link>
          </li>
        </ul>
      </div>
    </div>
  );
}
