import { businessDaysBetween, isDay } from "@/lib/intake/business-days";
import { isDngTier, normalizeTier, tierDisplayName, tierRank, effectiveTier } from "@/lib/intake/codes";

/**
 * The customer's turnaround bar (components/orders/turnaround-bar.tsx), the
 * same on the signed-in order page and the public tracking page (owner, Dec
 * 12 2026: "the same PSA Style turnaround time progress bar"). Pure: the
 * loader in the component reads the rows, this works out what to draw.
 *
 * Each tier bag (tier_bags) runs from the day its cards arrived (received_on)
 * to its due date (the tier's max turnaround in business days, lib/intake/
 * due-dates.ts). Bags with the same received day and due date share one bar;
 * otherwise one bar per bag, labelled with its tier. Before any bag has a
 * received day the order shows the tiers' estimated ranges instead. Past the
 * due date a bar stays full (never negative days) and turns sun yellow.
 */

/** Order statuses that show the bar; completed, shipped back, delivered, cancelled and unpaid orders don't. */
export const TURNAROUND_STATUSES: readonly string[] = ["awaiting_cards", "received", "in_progress"];

export type TurnaroundBagRow = {
  id: string;
  tier: string | null;
  batch: number | null;
  received_on: string | null;
  due_date: string | null;
  turnaround_days: number | null;
  completed_at: string | null;
};

export type TurnaroundCardRow = {
  id: string;
  bag_id?: string | null;
  tier?: string | null;
  status?: string | null;
  refunded_cents?: number | null;
  completed?: boolean | null;
};

export type TurnaroundBar = {
  key: string;
  /** Tier name(s); null when the order has a single bar. */
  label: string | null;
  receivedOn: string;
  dueDate: string;
  /** Business days the turnaround allows. */
  totalDays: number;
  /** Business days used so far, 0..totalDays (never past it, never negative). */
  elapsedDays: number;
  /** 0..100. */
  percent: number;
  state: "running" | "overdue" | "done";
  /** Cards in the bar, for "card" / "cards" in the delay note. */
  cards: number;
};

export type TurnaroundRange = { tier: string; name: string; range: string };

export type TurnaroundView =
  | { kind: "hidden" }
  | { kind: "pending"; ranges: TurnaroundRange[] }
  | { kind: "bars"; bars: TurnaroundBar[]; delayedCards: number };

export function buildTurnaround(input: {
  status: string | null | undefined;
  orderTier: string | null | undefined;
  bags: TurnaroundBagRow[];
  cards: TurnaroundCardRow[];
  today: string;
  holidays: ReadonlySet<string>;
  /** tier -> display name (restoration_settings.display_name). */
  names?: Readonly<Record<string, string>>;
  /** tier -> estimated range text ("10–15 business days"). */
  ranges?: Readonly<Record<string, string>>;
}): TurnaroundView {
  const { status, bags, cards, today, holidays, names, ranges = {} } = input;
  if (!status || !TURNAROUND_STATUSES.includes(status)) return { kind: "hidden" };

  const workBags = bags.filter((b) => !isDngTier(b.tier));
  const dated = workBags
    .filter((b) => isDay(b.received_on) && isDay(b.due_date) && b.due_date >= b.received_on)
    .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || (a.batch ?? 1) - (b.batch ?? 1));

  if (!dated.length) {
    // Nothing has arrived yet (or no bag has a due date): the tiers' estimated ranges
    if (status !== "awaiting_cards" && workBags.some((b) => isDay(b.received_on))) return { kind: "hidden" };
    const tiers = [...new Set(
      cards
        .filter((c) => !isDngTier(c.tier) && c.status !== "refunded")
        .map((c) => effectiveTier(c.tier, input.orderTier))
        .concat(cards.length ? [] : [normalizeTier(input.orderTier)])
        .filter((t): t is string => !!t && !isDngTier(t)),
    )].sort((a, b) => tierRank(a) - tierRank(b));
    return {
      kind: "pending",
      ranges: tiers.filter((t) => ranges[t]).map((t) => ({ tier: t, name: tierDisplayName(t, names), range: ranges[t] })),
    };
  }

  const liveCards = cards.filter((c) => !isDngTier(c.tier) && c.status !== "refunded");
  const cardsIn = (bagId: string) => liveCards.filter((c) => c.bag_id === bagId).length;

  // Bags that start and end on the same days share a bar
  const groups = new Map<string, TurnaroundBagRow[]>();
  for (const b of dated) {
    const k = `${b.received_on}|${b.due_date}|${b.completed_at ? "done" : "open"}`;
    groups.set(k, [...(groups.get(k) ?? []), b]);
  }
  const single = groups.size === 1;
  const nameCount = new Map<string, number>();
  for (const b of dated) {
    const n = tierDisplayName(b.tier, names);
    nameCount.set(n, (nameCount.get(n) ?? 0) + 1);
  }

  const bars: TurnaroundBar[] = [...groups.entries()].map(([key, group]) => {
    const first = group[0];
    const receivedOn = first.received_on as string;
    const dueDate = first.due_date as string;
    const span = Math.max(0, businessDaysBetween(receivedOn, dueDate, holidays));
    const totalDays = first.turnaround_days != null && first.turnaround_days > 0 ? Math.max(first.turnaround_days, span) : span;
    const done = group.every((b) => !!b.completed_at);
    const used = today <= receivedOn ? 0 : businessDaysBetween(receivedOn, today, holidays);
    const overdue = !done && today > dueDate;
    const elapsedDays = done || overdue ? totalDays : Math.min(Math.max(used, 0), totalDays);
    const percent = totalDays > 0 ? Math.round((elapsedDays / totalDays) * 100) : 100;
    const label = single
      ? null
      : [...new Set(group.map((b) => {
          const n = tierDisplayName(b.tier, names);
          return (nameCount.get(n) ?? 0) > 1 && (b.batch ?? 1) > 1 ? `${n} (batch ${b.batch})` : n;
        }))].join(" + ");
    return {
      key,
      label,
      receivedOn,
      dueDate,
      totalDays,
      elapsedDays,
      percent: Math.min(100, Math.max(0, percent)),
      state: done ? "done" : overdue ? "overdue" : "running",
      cards: group.reduce((n, b) => n + cardsIn(b.id), 0),
    };
  });

  const delayed = bars.filter((b) => b.state === "overdue");
  // A delayed bag with no cards counted (cards not linked yet): fall back to the order's cards
  const delayedCards = delayed.length ? (delayed.reduce((n, b) => n + b.cards, 0) || liveCards.length) : 0;
  return { kind: "bars", bars, delayedCards };
}

/** "Mon, Dec 21" for a stored day; the year only when it isn't this year's. */
export function turnaroundDay(day: string, today: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" as const }),
  });
}
