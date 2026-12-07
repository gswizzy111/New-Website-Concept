import { money, serviceName, trackingHref, whenText } from "@/lib/intake/packing-view";
import type { LabelHistoryEntry } from "@/lib/intake/shipping/types";

/**
 * The admin order page's Shipping card: every return label the order has
 * had, newest first (the owner, Nov 28 2026: buying another label when a
 * package came back or was lost keeps the earlier one here). Each: when it
 * was bought and by whom, the bag (or the whole order; or every bag of one
 * package shipped together), carrier and service,
 * tracking, its state, and for a label set aside when, by whom and why.
 * Tracking entered by hand (a label made somewhere else, `manual`) reads
 * "Entered by hand" and has no label PDF to open.
 * Server component; nothing to press.
 */

const STATUS: Record<string, { text: string; cls: string }> = {
  purchased: { text: "Bought, not shipped", cls: "bg-blue-100 text-blue-800" },
  shipped: { text: "Shipped", cls: "bg-cyan-100 text-cyan-800" },
  delivered: { text: "Delivered", cls: "bg-green-100 text-green-800" },
  replaced: { text: "Replaced", cls: "bg-amber-100 text-amber-900" },
  voided: { text: "Voided", cls: "bg-gray-100 text-gray-700" },
};

export function LabelHistory({ entries }: { entries: readonly LabelHistoryEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <details className="group mt-4" open={entries.some((e) => e.status === "replaced") || undefined}>
      <summary className="cursor-pointer list-none text-xs font-bold uppercase tracking-widest text-muted-foreground hover:text-foreground">
        <span className="group-open:hidden">▸ </span><span className="hidden group-open:inline">▾ </span>
        Return labels ({entries.length})
      </summary>
      <ol aria-label="Every return label of this order" className="mt-2 flex flex-col divide-y divide-border rounded-lg border border-border">
        {entries.map((e) => {
          // (typed in by hand, but Mark shipped didn't finish: no label was bought)
          const st = e.manual && e.status === "purchased"
            ? { text: "Saved, not shipped", cls: STATUS.purchased.cls }
            : STATUS[e.status] ?? { text: e.status, cls: "bg-gray-100 text-gray-700" };
          const href = e.trackingNumber ? trackingHref({ trackingNumber: e.trackingNumber, carrier: e.carrier, trackingUrl: e.trackingUrl }) : null;
          const what = serviceName(e);
          const bought = e.manual
            ? ["Entered by hand", e.boughtAt ? whenText(e.boughtAt) : null, e.boughtBy ? `by ${e.boughtBy}` : null].filter(Boolean).join(" ")
            : [e.boughtAt ? whenText(e.boughtAt) : "Bought before label records", e.boughtBy ? `by ${e.boughtBy}` : null].filter(Boolean).join(" ");
          return (
            <li key={e.id} className="flex flex-col gap-0.5 px-3 py-2 text-xs" data-label-status={e.status} data-entered-by-hand={e.manual || undefined}>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-bold text-foreground">
                  {e.packageBags
                    ? `One package: ${e.packageBags.map((b) => `${b.tierName} ${b.code}`).join(" + ")}`
                    : e.bagCode ? `${e.tierName ?? "Bag"} ${e.bagCode}` : "Whole order"}
                </span>
                <span className={`rounded-full px-2 py-0.5 font-bold ${st.cls}`}>{st.text}</span>
              </p>
              <p className="text-muted-foreground">
                {bought}
                {what ? ` · ${what}` : ""}
                {money(e.costCents) ? ` · ${money(e.costCents)}` : ""}
              </p>
              {e.trackingNumber && (
                <p className="font-mono break-all">
                  {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.trackingNumber}</a> : e.trackingNumber}
                </p>
              )}
              {e.replacedWhy && (
                <p className="font-semibold text-amber-900 break-words">
                  Replaced{e.replacedAt ? ` ${whenText(e.replacedAt)}` : ""}{e.replacedBy ? ` by ${e.replacedBy}` : ""}: {e.replacedWhy}
                </p>
              )}
              {e.replacesWhy && <p className="text-muted-foreground break-words">Another label for the same package ({e.replacesWhy})</p>}
              {e.labelUrl && (
                <a href={e.labelUrl} target="_blank" rel="noopener noreferrer" className="w-fit text-primary hover:underline">Open label PDF</a>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
