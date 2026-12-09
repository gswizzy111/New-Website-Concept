import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { CurrentYear } from "@/components/marketing/current-year";
import { BrandLogo } from "@/components/brand/brand-logo";
import { GUIDES } from "@/lib/guides";

const LINKS = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/sms-terms", label: "SMS Terms" },
  { href: "/affiliates", label: "Creator Portal" },
];

const SERVICE_LINKS = [
  { href: "/card-restoration", label: "Card restoration" },
  { href: "/psa-card-prep", label: "PSA prep" },
  { href: "/tier-selection", label: "Restoration prices" },
  { href: "/prep", label: "Prep prices" },
  { href: "/shop", label: "Kits" },
  { href: "/what-we-can-fix", label: "What we can fix" },
  { href: "/before-and-after", label: "Before and after" },
  { href: "/videos", label: "Videos" },
];

/** Footer list link: a 44px target that still wraps a long guide title. */
const NAV_LINK =
  "inline-flex min-h-11 items-center py-1.5 text-[15px] leading-snug font-semibold text-on-dark-muted transition-colors duration-150 hover:text-white hover:underline hover:decoration-sun hover:underline-offset-4";

/** A guide's title up to its colon ("Card Restoration: What It Fixes..." -> "Card Restoration"). */
function shortTitle(title: string) {
  return title.split(":")[0].trim();
}

/**
 * The ink footer: the framed mark and line, the contact line, Services and
 * Guides links, the legal links, and an oversized wordmark sign-off that
 * rises in and lights sun under a mouse pointer. `sprite` is accepted for older callers and no
 * longer drawn.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function Footer(_props: { sprite?: React.ReactNode } = {}) {
  return (
    <footer className="surface-ink relative mt-auto overflow-hidden">
      <div className="wrap pt-16 pb-8 md:pt-24">
        <div className="grid grid-cols-1 gap-12 md:grid-cols-[1.2fr_1fr] md:gap-16">
          <div className="flex flex-col gap-6">
            <Link href="/" aria-label="The Card Doc, home" className="self-start rounded-xl">
              <BrandLogo size={56} surface="dark" wordmarkClassName="text-[30px] md:text-[36px]" />
            </Link>
            <p className="max-w-md text-[17px] leading-relaxed text-on-dark-muted">
              Expert <Link href="/psa-card-prep" className="font-semibold text-white underline decoration-sun/60 underline-offset-4 hover:decoration-sun">PSA prep</Link> and <Link href="/card-restoration" className="font-semibold text-white underline decoration-sun/60 underline-offset-4 hover:decoration-sun">card restoration</Link>. Every card treated like it&apos;s worth a fortune.
            </p>
          </div>

          <div className="flex flex-col gap-3 md:items-start">
            <p className="eyebrow text-sun">Contact</p>
            <a
              href="https://www.instagram.com/the_card_doc"
              target="_blank"
              rel="noopener noreferrer"
              className="group self-start rounded-md font-heading text-[34px] leading-[0.95] font-black text-white transition-colors duration-200 hover:text-sun md:text-[44px] lg:whitespace-nowrap"
            >
              {/* The arrow stays on the handle's line: the handle and arrow
                  don't wrap apart, and the whole link draws one underline. */}
              <span className="draw-underline pb-1 group-hover:[background-size:100%_2px]">DM us on </span>
              <span className="whitespace-nowrap">
                <span className="draw-underline pb-1 group-hover:[background-size:100%_2px]">@the_card_doc</span>
                <ArrowUpRight
                  aria-hidden
                  className="ml-2 inline-block h-7 w-7 align-[-0.05em] text-sun transition-transform duration-300 ease-[cubic-bezier(.16,1,.3,1)] group-hover:translate-x-1 group-hover:-translate-y-1 md:h-9 md:w-9"
                  strokeWidth={1.75}
                />
              </span>
            </a>
            <a
              href="mailto:thecarddoc1@gmail.com"
              className="inline-flex min-h-11 items-center self-start rounded-md text-[17px] font-semibold text-white transition-colors duration-200 hover:text-sun hover:underline hover:decoration-sun hover:underline-offset-4"
            >
              Email us at thecarddoc1@gmail.com
            </a>
            <p className="text-[15px] text-on-dark-muted">We reply within 1 business day.</p>
            {/* Our video channels: linked from every page so search engines tie them to the site */}
            <p className="flex flex-wrap items-center gap-x-4 text-[15px] text-on-dark-muted">
              <span>Watch the work on</span>
              <a href="https://www.youtube.com/@Thecarddoc" target="_blank" rel="noopener noreferrer me" className="inline-flex min-h-11 items-center font-semibold text-white underline-offset-4 hover:text-sun hover:underline">YouTube</a>
              <a href="https://www.tiktok.com/@thecarddoc" target="_blank" rel="noopener noreferrer me" className="inline-flex min-h-11 items-center font-semibold text-white underline-offset-4 hover:text-sun hover:underline">TikTok</a>
            </p>
          </div>
        </div>

        {/* Site links: columns from md, wrapped rows on phones. Guides come
            from lib/guides.ts, so a new guide shows up here on its own. */}
        <nav
          aria-label="Footer"
          className="mt-14 grid grid-cols-1 gap-8 border-t border-line-dark pt-8 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-16 md:pt-10"
        >
          <div>
            <p id="footer-services" className="eyebrow flex min-h-11 items-center text-sun">Services</p>
            <ul aria-labelledby="footer-services" className="flex flex-wrap gap-x-5 md:flex-col md:gap-x-0">
              {SERVICE_LINKS.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className={NAV_LINK}>
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Link
              id="footer-guides"
              href="/guides"
              className="eyebrow group inline-flex min-h-11 items-center gap-1.5 rounded-md text-sun transition-colors duration-150 hover:text-white"
            >
              Guides
              <ArrowRight
                aria-hidden
                className="size-4 transition-transform duration-200 ease-[cubic-bezier(.16,1,.3,1)] group-hover:translate-x-0.5"
                strokeWidth={2}
              />
            </Link>
            <ul aria-labelledby="footer-guides" className="flex flex-wrap gap-x-5 md:grid md:grid-cols-2 md:gap-x-8">
              {GUIDES.map((g) => (
                <li key={g.href}>
                  <Link href={g.href} className={NAV_LINK}>
                    {shortTitle(g.title)}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </nav>

        <div className="mt-14 flex flex-col gap-3 border-t border-line-dark pt-5 sm:flex-row sm:items-center sm:justify-between">
          <ul className="flex flex-wrap items-center gap-x-6 gap-y-0">
            {LINKS.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className="inline-flex min-h-11 items-center text-sm font-semibold text-on-dark-muted transition-colors duration-150 hover:text-white hover:underline hover:decoration-sun hover:underline-offset-4"
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-sm text-on-dark-muted">
            &copy; <CurrentYear builtYear={new Date().getFullYear()} /> The Card Doc. All rights reserved.
          </p>
        </div>
      </div>

      {/* Sign-off: rises into place, lit sun under a mouse pointer */}
      <div aria-hidden className="overflow-hidden select-none">
        <div data-reveal="rise" className="mx-auto max-w-[100rem] px-2 md:px-4">
          <p className="wordmark wordmark-lit text-center font-display text-[17.6vw] leading-[0.78] font-black whitespace-nowrap uppercase tracking-[-0.01em] translate-y-[0.1em] 2xl:text-[17.5rem]">
            The Card Doc
          </p>
        </div>
      </div>
    </footer>
  );
}
