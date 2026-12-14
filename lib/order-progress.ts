import { addBusinessDays, businessDaysBetween, isDay } from "@/lib/intake/business-days";
import { effectiveTier, isDngTier, normalizeTier, tierDisplayName, tierRank } from "@/lib/intake/codes";
import { ORDER_STATUSES, STATUS_TIMELINE, type OrderStatus } from "@/lib/constants";

/**
 * The order progress block at the top of the customer's order pages
 * (components/orders/order-progress.tsx), the same on the signed-in order page
 * and the public tracking page (owner, Dec 12 2026). Pure: the component reads
 * the rows, this works out what to draw. Three parts:
 *
 * 1. Estimated completion: the tier's turnaround range (min to max business
 *    days, restoration_settings) counted from the day the cards arrived
 *    (tier_bags.received_on). Before arrival: "Starts when your cards arrive".
 * 2. One day card per tier bag: "On day X of A-B business days", a pill (In
 *    progress, Slight delay past the max, Finished, Waiting for your cards)
 *    and a sentence (on track, or the delay note).
 * 3. The step card: the order's current status as a segmented bar, one
 *    segment per status of STATUS_TIMELINE the pages already show.
 *
 * Prep orders get no turnaround (parts 1 and 2 hidden). Cancelled and unpaid
 * orders show nothing; completed, shipped back and delivered orders show only
 * the step card, every segment full.
 */

/** The statuses the step bar walks through: the pages' StatusTrack, without "Awaiting Payment". */
export const STEP_STATUSES: OrderStatus[] = STATUS_TIMELINE.filter((s) => s !== "awaiting_payment");

/** Statuses that show the turnaround (parts 1 and 2). */
const TURNAROUND_STATUSES: readonly string[] = ["awaiting_cards", "received", "in_progress"];
/** Statuses where the work is finished: every segment full. */
const FINISHED_STATUSES: readonly string[] = ["completed", "shipped_back", "delivered"];

export type ProgressOrder = {
  status: string | null;
  restoration_tier?: string | null;
  service_type?: string | null;
};

export type ProgressBagRow = {
  id: string;
  tier: string | null;
  batch: number | null;
  received_on: string | null;
  due_date: string | null;
  turnaround_days: number | null;
  completed_at: string | null;
};

export type ProgressCardRow = { id: string; bag_id?: string | null; tier?: string | null; status?: string | null };

/** A tier's turnaround in business days (restoration_settings min / max). */
export type TierDays = { min: number | null; max: number | null };

export type DayCard = {
  key: string;
  /** Tier name; null when the order has one day card. */
  label: string | null;
  state: "waiting" | "running" | "delayed" | "done";
  /** Business day the cards are on (1 and up); null while waiting. */
  day: number | null;
  /** "10-15" or "15". */
  range: string;
  /** Cards in the bag, for "card" / "cards" in the delay note. */
  cards: number;
};

export type StepSegment = { status: OrderStatus; label: string; state: "done" | "current" | "next" };

export type OrderProgressView = {
  /** Null: no estimate to show (prep, finished, or no dates yet). */
  estimate: { kind: "range"; from: string; to: string } | { kind: "date"; on: string } | { kind: "waiting" } | null;
  dayCards: DayCard[];
  step: { status: OrderStatus; title: string; description: string; segments: StepSegment[] };
};

export function isPrepOrder(order: ProgressOrder): boolean {
  const t = normalizeTier(order.restoration_tier);
  return t === "prep" || (!t && order.service_type === "prep");
}

const rangeText = (d: TierDays) => (d.min != null && d.max != null && d.min < d.max ? `${d.min}-${d.max}` : `${d.max ?? d.min}`);

/** The step card's title and sentence for each status (our wording). */
export function stepText(status: OrderStatus, prep: boolean): { title: string; description: string } {
  const work = prep ? "Prep" : "Restoration";
  switch (status) {
    case "awaiting_cards":
      return { title: "Waiting for your cards", description: "We start as soon as your cards arrive and are checked in." };
    case "received":
      return { title: "Cards received", description: "Your cards are here, checked in and lined up to be worked on." };
    case "in_progress":
      return { title: `${work} in progress`, description: "Your cards are being worked on, one step at a time." };
    case "completed":
      return { title: `${work} complete`, description: "Your cards are finished and getting ready to go back to you." };
    case "shipped_back":
      return { title: "Shipped back", description: "Your cards are on their way back to you." };
    case "delivered":
      return { title: "Delivered", description: "Your cards were delivered. Thank you for trusting us with them." };
    default:
      return { title: ORDER_STATUSES[status]?.label ?? status, description: "" };
  }
}

export function buildOrderProgress(input: {
  order: ProgressOrder;
  bags: ProgressBagRow[];
  cards: ProgressCardRow[];
  today: string;
  holidays: ReadonlySet<string>;
  /** tier -> business days (restoration_settings; prep has none). */
  tierDays: Readonly<Record<string, TierDays>>;
  /** tier -> display name. */
  names?: Readonly<Record<string, string>>;
}): OrderProgressView | null {
  const { order, bags, cards, today, holidays, tierDays, names } = input;
  const status = order.status as OrderStatus | null;
  if (!status || !STEP_STATUSES.includes(status)) return null; // cancelled, unpaid
  const prep = isPrepOrder(order);

  // The step card
  const finished = FINISHED_STATUSES.includes(status);
  const at = STEP_STATUSES.indexOf(status);
  const segments: StepSegment[] = STEP_STATUSES.map((s, i) => ({
    status: s,
    label: ORDER_STATUSES[s].label,
    state: finished || i < at ? "done" : i === at ? "current" : "next",
  }));
  const step = { status, ...stepText(status, prep), segments };

  if (prep || !TURNAROUND_STATUSES.includes(status)) return { estimate: null, dayCards: [], step };

  const live = cards.filter((c) => !isDngTier(c.tier) && c.status !== "refunded");
  const daysFor = (tier: string | null | undefined): TierDays | null => {
    const d = tierDays[normalizeTier(tier) ?? ""];
    return d && (d.min != null || d.max != null) ? d : null;
  };

  // Bags with a received day, worked under a tier that has a turnaround (never prep or DO NOT WORK)
  const dated = bags
    .filter((b) => !isDngTier(b.tier) && normalizeTier(b.tier) !== "prep" && isDay(b.received_on))
    .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || (a.batch ?? 1) - (b.batch ?? 1));

  if (!dated.length) {
    if (status !== "awaiting_cards") return { estimate: null, dayCards: [], step };
    // Before arrival: the range of each tier on the order
    const tiers = [...new Set(live.map((c) => effectiveTier(c.tier, order.restoration_tier)).concat(live.length ? [] : [normalizeTier(order.restoration_tier)]))]
      .filter((t): t is string => !!t && t !== "prep" && !isDngTier(t) && !!daysFor(t))
      .sort((a, b) => tierRank(a) - tierRank(b));
    if (!tiers.length) return { estimate: null, dayCards: [], step };
    return {
      estimate: { kind: "waiting" },
      dayCards: tiers.map((t) => ({
        key: t,
        label: tiers.length > 1 ? tierDisplayName(t, names) : null,
        state: "waiting",
        day: null,
        range: rangeText(daysFor(t)!),
        cards: live.filter((c) => effectiveTier(c.tier, order.restoration_tier) === t).length,
      })),
      step,
    };
  }

  let earliest: string | null = null;
  let latest: string | null = null;
  const nameCount = new Map<string, number>();
  for (const b of dated) nameCount.set(tierDisplayName(b.tier, names), (nameCount.get(tierDisplayName(b.tier, names)) ?? 0) + 1);

  const dayCards: DayCard[] = dated.map((b) => {
    const tier = daysFor(b.tier);
    const received = b.received_on as string;
    // The tier's CURRENT turnaround (admin settings) wins, so a change there shows to
    // customers at once; the bag's saved turnaround is only a fallback
    const max = tier?.max ?? b.turnaround_days ?? null;
    const min = tier?.min != null && max != null ? Math.min(tier.min, max) : tier?.min ?? null;
    const maxDate = max != null ? addBusinessDays(received, max, holidays) : isDay(b.due_date) ? b.due_date : null;
    const minDate = min != null ? addBusinessDays(received, min, holidays) : null;
    if (minDate && (!earliest || minDate < earliest)) earliest = minDate;
    if (maxDate && (!latest || maxDate > latest)) latest = maxDate;
    const done = !!b.completed_at;
    const delayed = !done && !!maxDate && today > maxDate;
    const used = today <= received ? 0 : businessDaysBetween(received, today, holidays);
    const n = tierDisplayName(b.tier, names);
    return {
      key: b.id,
      label: dated.length > 1 ? ((nameCount.get(n) ?? 0) > 1 && (b.batch ?? 1) > 1 ? `${n} (batch ${b.batch})` : n) : null,
      state: done ? "done" : delayed ? "delayed" : "running",
      day: Math.max(1, used),
      range: rangeText({ min, max }),
      cards: live.filter((c) => c.bag_id === b.id).length || (dated.length === 1 ? live.length : 0),
    };
  });

  const from = earliest as string | null;
  const to = latest as string | null;
  const estimate = from && to && from < to ? { kind: "range" as const, from, to } : to || from ? { kind: "date" as const, on: (to ?? from) as string } : null;
  return { estimate, dayCards, step };
}

/** The delay note (owner, Dec 12 2026), "card" or "cards". */
export function delayNote(cards: number): string {
  return cards > 1
    ? "Your cards are experiencing a slight delay. Not every card needs the same amount of work, and some take longer to get right. We're working on them as carefully and quickly as we can."
    : "Your card is experiencing a slight delay. Not every card needs the same amount of work, and some take longer to get right. We're working on it as carefully and quickly as we can.";
}

/** "Mar 10" for a stored day; the year only when it isn't this year's. */
export function progressDay(day: string, today: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" as const }),
  });
}
