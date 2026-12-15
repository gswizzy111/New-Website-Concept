import { businessDaysToDue, DEFAULT_HOLIDAY_SET, isDay, nyToday } from "@/lib/intake/business-days";

// Dates on the tracking pages (card, bag, completed). Stored days
// ('YYYY-MM-DD': received_on, due_date) are calendar days and are shown as
// they are; timestamps are shown in New York time, like the rest of the admin.

/** "Mon, Dec 7, 2026" for a stored day ('2026-12-07'); "—" when missing. */
export function dayText(day: string | null | undefined, weekday = true): string {
  if (!isDay(day)) return "—";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    ...(weekday ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "Nov 23, 2026, 4:12 PM" in New York time; "—" when missing. */
export function nyDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "Nov 23, 2026" in New York time; "—" when missing. */
export function nyDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" });
}

/**
 * Business days from today (New York) to `day` (lib/intake/business-days.ts
 * businessDaysToDue): negative when past, at least -1 once it is.
 */
export function daysUntil(day: string | null | undefined, holidays: ReadonlySet<string> = DEFAULT_HOLIDAY_SET): number | null {
  if (!isDay(day)) return null;
  return businessDaysToDue(day, nyToday(), holidays);
}

/** "Due today", "Due in 3 business days", "2 business days overdue". */
export function dueHint(day: string | null | undefined, holidays: ReadonlySet<string> = DEFAULT_HOLIDAY_SET): string | null {
  const n = daysUntil(day, holidays);
  if (n === null) return null;
  if (n === 0) return day === nyToday() ? "Due today" : "Due in under 1 business day";
  if (n > 0) return `Due in ${n} business day${n === 1 ? "" : "s"}`;
  return `${-n} business day${n === -1 ? "" : "s"} overdue`;
}
