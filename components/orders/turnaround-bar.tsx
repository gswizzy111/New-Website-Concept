import { Clock, PackageOpen } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { nyToday } from "@/lib/intake/business-days";
import { loadHolidays, loadTurnarounds } from "@/lib/intake/due-dates";
import { getLiveTiers, tierTurnaround } from "@/lib/live-tiers";
import {
  buildTurnaround,
  turnaroundDay,
  TURNAROUND_STATUSES,
  type TurnaroundBagRow,
  type TurnaroundBar as Bar,
  type TurnaroundCardRow,
  type TurnaroundView,
} from "@/lib/turnaround-progress";
import { PANEL, PANEL_LABEL, PANEL_TITLE, StatusPill } from "@/components/account/portal";
import { cn } from "@/lib/utils";

/**
 * The turnaround bar on the customer's order pages: the signed-in order page
 * (app/account/orders/[id]) and the public tracking page
 * (app/orders/[orderNumber]), the same component and the same numbers
 * (lib/turnaround-progress.ts). It reads only the order's tier bags' dates
 * and the tier settings, never anything the pages don't already show.
 * Renders nothing on a failed read.
 */
export async function TurnaroundBar({
  order,
  cards,
  heading = "title",
}: {
  order: { id: string; status: string | null; restoration_tier?: string | null };
  cards: TurnaroundCardRow[];
  /** "title" for a full-width page (tracking), "label" for a side column (account). */
  heading?: "title" | "label";
}) {
  if (!order.status || !TURNAROUND_STATUSES.includes(order.status)) return null;
  let view: TurnaroundView;
  const today = nyToday();
  try {
    const admin = createAdminClient();
    const [{ data: bags, error }, holidays, tiers, turnarounds] = await Promise.all([
      admin.from("tier_bags").select("id, tier, batch, received_on, due_date, turnaround_days, completed_at").eq("order_id", order.id),
      loadHolidays(admin),
      getLiveTiers(),
      loadTurnarounds(admin).catch(() => ({}) as Record<string, number | null>),
    ]);
    if (error) throw new Error(error.message);
    const names: Record<string, string> = Object.fromEntries(tiers.map((t) => [t.id, t.name]));
    const ranges: Record<string, string> = Object.fromEntries(tiers.map((t) => [t.id, tierTurnaround(t)]));
    if (turnarounds.prep) ranges.prep = `Up to ${turnarounds.prep} business days`;
    view = buildTurnaround({
      status: order.status,
      orderTier: order.restoration_tier,
      bags: (bags ?? []) as TurnaroundBagRow[],
      cards,
      today,
      holidays,
      names,
      ranges,
    });
  } catch (e) {
    console.error("[turnaround] not shown:", e instanceof Error ? e.message : e);
    return null;
  }
  return <TurnaroundPanel view={view} today={today} heading={heading} />;
}

/** The delay note (owner, Dec 12 2026), "card" or "cards" by how many are delayed. */
export function delayNote(cards: number): string {
  return cards > 1
    ? "Your cards are experiencing a slight delay. Not every card needs the same amount of work, and some take longer to get right. We're working on them as carefully and quickly as we can."
    : "Your card is experiencing a slight delay. Not every card needs the same amount of work, and some take longer to get right. We're working on it as carefully and quickly as we can.";
}

/** What the bar draws, from a worked-out view. Presentational. */
export function TurnaroundPanel({ view, today, heading = "title" }: { view: TurnaroundView; today: string; heading?: "title" | "label" }) {
  if (view.kind === "hidden") return null;
  if (view.kind === "bars" && !view.bars.length) return null;
  return (
    <section aria-labelledby="turnaround-h" className={PANEL} data-turnaround={view.kind}>
      <h2 id="turnaround-h" className={heading === "title" ? `${PANEL_TITLE} mb-5` : PANEL_LABEL}>Turnaround</h2>

      {view.kind === "pending" ? (
        <div>
          <div aria-hidden className="h-3 rounded-full bg-chalk shadow-[inset_0_0_0_1.5px_var(--line)]" />
          <p className="mt-4 flex items-start gap-2 text-[15px] font-semibold text-ink">
            <PackageOpen aria-hidden className="mt-0.5 size-[18px] shrink-0 text-cobalt" strokeWidth={1.75} />
            Your turnaround starts when your cards arrive.
          </p>
          {view.ranges.length > 0 && (
            <dl className="mt-3 flex flex-col gap-1.5 text-sm">
              {view.ranges.map((r) => (
                <div key={r.tier} className="flex flex-wrap justify-between gap-x-3">
                  <dt className="text-ink-soft">{view.ranges.length > 1 ? r.name : `Estimated (${r.name})`}</dt>
                  <dd className="font-semibold text-ink">{r.range}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          {view.bars.map((b) => <BarRow key={b.key} bar={b} today={today} />)}
          {view.delayedCards > 0 && (
            <div className="flex items-start gap-3 rounded-[14px] bg-sun-tint px-4 py-3.5" data-turnaround-delay>
              <Clock aria-hidden className="mt-0.5 size-[18px] shrink-0 text-ink" strokeWidth={1.75} />
              <p className="text-[15px] text-ink">{delayNote(view.delayedCards)}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function BarRow({ bar, today }: { bar: Bar; today: string }) {
  const overdue = bar.state === "overdue";
  const done = bar.state === "done";
  return (
    <div data-turnaround-bar={bar.state}>
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        {bar.label && <p className="label-caps text-[15px] text-ink">{bar.label}</p>}
        {done ? (
          <StatusPill tone="success">Finished</StatusPill>
        ) : overdue ? (
          <StatusPill tone="sun">Slight delay</StatusPill>
        ) : (
          <p className="text-sm text-ink-soft">
            Est. finish: <span className="font-bold text-ink">{turnaroundDay(bar.dueDate, today)}</span>
          </p>
        )}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={bar.totalDays}
        aria-valuenow={bar.elapsedDays}
        aria-valuetext={done ? "Finished" : `${bar.elapsedDays} of ${bar.totalDays} business days${overdue ? ", slight delay" : ""}`}
        aria-label={bar.label ? `${bar.label} turnaround` : "Turnaround"}
        className="h-3 overflow-hidden rounded-full bg-chalk shadow-[inset_0_0_0_1px_var(--line)]"
      >
        <div
          className={cn("h-full rounded-full", done ? "bg-success" : overdue ? "bg-sun" : "bg-cobalt")}
          style={{ width: `${Math.max(bar.percent, bar.percent > 0 ? 4 : 0)}%` }}
        />
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-3 text-[13px] text-ink-soft">
        <span>
          <span className="font-bold text-ink">{bar.elapsedDays}</span> of {bar.totalDays} business days
        </span>
        <span>Received {turnaroundDay(bar.receivedOn, today)}</span>
      </div>
    </div>
  );
}
