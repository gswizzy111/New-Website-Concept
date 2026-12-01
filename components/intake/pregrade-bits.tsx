import { ArrowRight, Award, Check } from "lucide-react";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { orderPagePath, pregradeBadgeText, PREGRADE_MARK_LINK, type PregradeListView } from "@/lib/intake/tracking/pregrade";
import type { TrackCardPregrade } from "@/lib/intake/tracking/types";

/**
 * Pre-grades on the Scan page and the scan landing (owner, Dec 1 2026: "when
 * I pull up the scan page and scan on an order I need to be able to see if it
 * needs a pregrade"; words in lib/intake/tracking/pregrade.ts). No hooks:
 * used by server and client components alike.
 */

const focusRing = "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-500/40";

/**
 * A card's pre-grade: "PREGRADE" (strong amber: it still needs one), "Pregrade
 * done · 9" (green), nothing when the card has none. `lg`: the picked card.
 */
export function PregradeBadge({ pregrade, size = "md" }: { pregrade: TrackCardPregrade | null | undefined; size?: "md" | "lg" }) {
  const text = pregradeBadgeText(pregrade);
  if (!pregrade || !text) return null;
  if (pregrade.status === "needed") {
    return (
      <span
        data-pregrade="needed"
        className={`inline-flex items-center gap-1 rounded-full border-2 border-amber-600 bg-amber-400 font-black uppercase tracking-wide text-gray-950 ${size === "lg" ? "px-3 py-1 text-base" : "px-2.5 py-0.5 text-sm"}`}
      >
        <Award className={size === "lg" ? "size-5 shrink-0" : "size-4 shrink-0"} strokeWidth={1.75} aria-hidden="true" />
        {text}
      </span>
    );
  }
  return (
    <span data-pregrade="done" className={`inline-flex items-center gap-0.5 rounded-full bg-green-100 font-bold text-green-800 ${size === "lg" ? "px-2.5 py-0.5 text-sm" : "px-2 py-0.5 text-xs"}`}>
      <Check className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      {text}
    </span>
  );
}

/**
 * The top of a bag's or order's list: "2 cards need a pregrade" (amber, bold;
 * "Pregrade done on 2 cards" in green when every one is done), and the
 * order-level banner for an older order that only has the count: "This
 * order paid for 3 pre-grades: check which cards." with how many are done,
 * and a link to the order page (where staff mark the cards). Nothing when
 * the list has no pre-grade at all.
 */
export function PregradeSummary({ view, className = "" }: { view: PregradeListView; className?: string }) {
  if (!view.headline && !view.banner) return null;
  return (
    <div data-pregrade-summary="" className={`flex flex-col items-start gap-2 ${className}`}>
      {view.headline && (
        <p
          data-pregrade-headline={view.needed > 0 ? "needed" : "done"}
          className={view.needed > 0
            ? "inline-flex items-center gap-1.5 rounded-xl border-2 border-amber-600 bg-amber-400 px-3 py-1.5 text-base font-black text-gray-950"
            : "inline-flex items-center gap-1 text-sm font-bold text-green-800"}
        >
          {view.needed > 0
            ? <Award className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            : <Check className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />}
          {view.headline}
        </p>
      )}
      {view.banner && (
        <div data-pregrade-banner="" role="note" className="w-full rounded-xl border-2 border-amber-500 bg-amber-50 px-3 py-2.5 text-amber-950">
          <p className="flex items-start gap-2 text-base font-black leading-snug">
            <Award className="mt-0.5 size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0 break-words">{view.banner.title}</span>
          </p>
          {view.banner.sub && <p className="mt-1 pl-7 text-sm font-semibold">{view.banner.sub}</p>}
          {view.banner.orderId && (
            <AdminLink
              href={orderPagePath(view.banner.orderId)}
              className={`mt-1 ml-7 inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-bold underline underline-offset-2 hover:no-underline ${focusRing}`}
            >
              {PREGRADE_MARK_LINK}
              <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </AdminLink>
          )}
        </div>
      )}
    </div>
  );
}
