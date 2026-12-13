import { ChevronRight, CircleHelp } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { nyToday } from "@/lib/intake/business-days";
import { loadHolidays } from "@/lib/intake/due-dates";
import { getLiveTiers } from "@/lib/live-tiers";
import {
  buildOrderProgress,
  delayNote,
  progressDay,
  type DayCard,
  type OrderProgressView,
  type ProgressBagRow,
  type ProgressCardRow,
  type ProgressOrder,
  type TierDays,
} from "@/lib/order-progress";
import { StatusPill } from "@/components/account/portal";
import { cn } from "@/lib/utils";

/**
 * The order progress block, first on the customer's order pages: the
 * signed-in order page (app/account/orders/[id]) and the public tracking page
 * (app/orders/[orderNumber]), the same component and numbers
 * (lib/order-progress.ts). Three parts: the estimated completion dates, a day
 * card per tier bag, and the step card with its segmented bar. Reads only the
 * order's tier bag dates, the tier settings and the newest customer-visible
 * event's time. On a failed read it still shows the step card.
 */
export async function OrderProgress({
  order,
  cards,
  timelineHref = "#order-timeline",
}: {
  order: ProgressOrder & { id: string; updated_at?: string | null; created_at?: string | null };
  cards: ProgressCardRow[];
  /** Where "View full timeline" goes: the page's Status section. */
  timelineHref?: string;
}) {
  const today = nyToday();
  let bags: ProgressBagRow[] = [];
  let holidays: ReadonlySet<string> = new Set();
  let tierDays: Record<string, TierDays> = {};
  let names: Record<string, string> = {};
  let lastEventAt: string | null = null;
  try {
    const admin = createAdminClient();
    const [bagRes, hol, tiers, lastEvent] = await Promise.all([
      admin.from("tier_bags").select("id, tier, batch, received_on, due_date, turnaround_days, completed_at").eq("order_id", order.id),
      loadHolidays(admin),
      getLiveTiers(),
      admin.from("order_events").select("created_at").eq("order_id", order.id).eq("is_customer_visible", true)
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (bagRes.error) throw new Error(bagRes.error.message);
    bags = (bagRes.data ?? []) as ProgressBagRow[];
    holidays = hol;
    tierDays = Object.fromEntries(tiers.map((t) => [t.id, { min: t.turnaround_min_days ?? null, max: t.turnaround_max_days ?? null }]));
    names = Object.fromEntries(tiers.map((t) => [t.id, t.name]));
    lastEventAt = (lastEvent.data?.created_at as string | undefined) ?? null;
  } catch (e) {
    console.error("[order-progress] turnaround not read:", e instanceof Error ? e.message : e);
    bags = [];
    tierDays = {};
  }
  const view = buildOrderProgress({ order, bags, cards, today, holidays, tierDays, names });
  if (!view) return null;
  const updated = [lastEventAt, order.updated_at ?? null, order.created_at ?? null].filter((t): t is string => !!t && !Number.isNaN(Date.parse(t)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  return <OrderProgressBlock view={view} today={today} updatedAt={updated} timelineHref={timelineHref} />;
}

/** "Dec 10, 2026" in New York. */
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });

const CARD = "rounded-[22px] bg-white text-ink shadow-[0_0_0_1px_var(--line),var(--panel-shadow)]";

/** What the block draws, from a worked-out view. Presentational. */
export function OrderProgressBlock({
  view,
  today,
  updatedAt,
  timelineHref = "#order-timeline",
}: {
  view: OrderProgressView;
  today: string;
  updatedAt: string | null;
  timelineHref?: string;
}) {
  const { estimate, dayCards, step } = view;
  return (
    <section aria-label="Order progress" className="flex flex-col gap-4" data-order-progress>
      {/* 1. Estimated completion */}
      {estimate && (
        <div className="px-1 pb-1">
          <p className="text-[15px] font-semibold text-ink-soft">Estimated completion</p>
          {estimate.kind === "waiting" ? (
            <p className="mt-1 font-heading text-[1.75rem] leading-[1.05] font-extrabold text-ink">Starts when your cards arrive</p>
          ) : (
            <p className="mt-1 font-heading text-[2.5rem] leading-[0.95] font-black tracking-[-0.01em] text-ink sm:text-[3.25rem]">
              {estimate.kind === "range" ? (
                <>
                  <span className="whitespace-nowrap">{progressDay(estimate.from, today)}</span>
                  {" - "}
                  <span className="whitespace-nowrap">{progressDay(estimate.to, today)}</span>
                </>
              ) : (
                <span className="whitespace-nowrap">{progressDay(estimate.on, today)}</span>
              )}
            </p>
          )}
        </div>
      )}

      {/* 2. The day each tier bag is on */}
      {dayCards.map((c) => <DayCardPanel key={c.key} card={c} />)}

      {/* 3. The current step */}
      <div className={CARD}>
        <div className="p-5 sm:p-7">
          <h2 className="font-heading text-[2rem] leading-[1] font-black text-ink sm:text-[2.25rem]">{step.title}</h2>
          <ol className="mt-5 flex gap-1.5" aria-label="Order steps">
            {step.segments.map((s) => (
              <li
                key={s.status}
                aria-current={s.state === "current" ? "step" : undefined}
                className={cn("h-3 flex-1 rounded-full", s.state === "done" && "bg-success", s.state === "next" && "bg-muted")}
                style={s.state === "current" ? { backgroundImage: "repeating-linear-gradient(-45deg, var(--success) 0 6px, color-mix(in srgb, var(--success) 45%, white) 6px 12px)" } : undefined}
              >
                <span className="sr-only">{s.label}: {s.state === "done" ? "done" : s.state === "current" ? "current step" : "not yet"}</span>
              </li>
            ))}
          </ol>
          {step.description && <p className="mt-5 text-[16px] leading-relaxed text-ink">{step.description}</p>}
          {updatedAt && <p className="mt-2 text-sm text-ink-soft">Last updated: {longDate(updatedAt)}</p>}
        </div>
        <a
          href={timelineHref}
          className="flex min-h-14 items-center justify-between rounded-b-[22px] border-t border-line px-5 text-[15px] font-bold text-ink transition-colors hover:bg-chalk focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-cobalt sm:px-7"
        >
          View full timeline
          <ChevronRight aria-hidden className="size-5 text-ink-soft" strokeWidth={1.75} />
        </a>
      </div>
    </section>
  );
}

function DayCardPanel({ card }: { card: DayCard }) {
  const pill =
    card.state === "waiting" ? <StatusPill tone="muted">Waiting for your cards</StatusPill>
    : card.state === "delayed" ? <StatusPill tone="sun">Slight delay</StatusPill>
    : card.state === "done" ? <StatusPill tone="ink">Finished</StatusPill>
    : <StatusPill tone="success">In progress</StatusPill>;
  const sentence =
    card.state === "delayed" ? delayNote(card.cards)
    : card.state === "running" ? "Your order is on track for the estimated completion date."
    : card.state === "done" ? (card.cards > 1 ? "These cards are finished." : "This card is finished.")
    : "Day 1 is the first business day after your cards arrive.";
  return (
    <div className={cn(CARD, "p-5 sm:p-7")} data-day-card={card.state}>
      {card.label && <p className="label-caps mb-3 text-[15px] text-ink-soft">{card.label}</p>}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <p className="font-heading text-[2.25rem] leading-[0.95] font-black whitespace-nowrap text-ink sm:text-[2.5rem]">
            {card.day != null ? `On day ${card.day}` : "Not started"}
          </p>
          <div className="mt-1.5 flex items-center gap-1 text-[15px] text-ink-soft">
            <span>{card.day != null ? `of ${card.range} business days` : `${card.range} business days`}</span>
            <BusinessDaysHelp />
          </div>
        </div>
        <div className="shrink-0 pt-1">{pill}</div>
      </div>
      <div className={cn("mt-5 border-t border-line pt-4", card.state === "delayed" && "-mx-2 rounded-[14px] border-t-0 bg-sun-tint px-4 py-3.5")}>
        <p className="text-[15px] leading-relaxed text-ink">{sentence}</p>
      </div>
    </div>
  );
}

/** The (?) next to "business days": what counts. No script: a <details> popover. */
function BusinessDaysHelp() {
  return (
    <details className="group relative">
      <summary className="grid size-11 cursor-pointer list-none place-items-center rounded-full text-ink-soft hover:text-ink focus-visible:outline-3 focus-visible:outline-cobalt [&::-webkit-details-marker]:hidden -my-3 -ml-2">
        <CircleHelp aria-hidden className="size-[18px]" strokeWidth={1.75} />
        <span className="sr-only">What are business days?</span>
      </summary>
      <div className="absolute top-full right-0 z-10 mt-1 w-[min(17rem,calc(100vw-5rem))] rounded-[14px] bg-ink p-3.5 text-sm leading-snug text-white shadow-[var(--pop-shadow)] sm:right-auto sm:left-0">
        Business days are Monday to Friday. Weekends and holidays don&apos;t count.
      </div>
    </details>
  );
}
