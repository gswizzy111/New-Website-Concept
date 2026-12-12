/**
 * Drop-off appointments: the public, client-safe facts (docs/dropoff/SPEC.md).
 * Only the general area lives here; the exact address is server-only
 * (lib/dropoff/address.ts) and is never in the repo.
 *
 * Slots are 15 minutes, Monday to Saturday, 11:00 AM to 3:00 PM New York time
 * (start times 11:00 ... 2:45, 16 a day). Sundays and the days the owner
 * blocks (store_config 'dropoff_closed_days', read on the server by
 * lib/dropoff/closed-days.ts) are closed: see isClosedDay(). Conversions go
 * through Intl with the America/New_York zone, so they are right on both
 * sides of DST.
 */
import { NY_TIME_ZONE, addCalendarDays, isDay, nyToday, toNyDate, weekday } from "@/lib/intake/business-days";

/** Value stored in orders.inbound_method for appointment orders ('dropoff' means cards already in hand). */
export const DROPOFF_APPT_INBOUND = "dropoff_appt" as const;

export const DROPOFF_AREA = { label: "Ridgewood, NJ 07450", lat: 40.9793, lng: -74.1165, radiusMeters: 1600 } as const;

export const DROPOFF_OPEN = "11:00";
export const DROPOFF_CLOSE = "15:00";
export const SLOT_MINUTES = 15;
export const BOOKING_LEAD_MINUTES = 120;
export const BOOKING_DAYS_AHEAD = 30;

const MINUTE = 60_000;

const hm = (t: string): number => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** New York's offset from UTC at an instant, in minutes (-300 in winter, -240 in summer). */
function nyOffsetMinutes(ms: number): number {
  const p: Record<string, number> = {};
  for (const part of partsFormat.formatToParts(new Date(ms))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return Math.round((asUtc - (ms - (ms % 1000))) / MINUTE);
}

/** The instant of a New York wall-clock time (day YYYY-MM-DD, minutes after midnight). */
function nyWallToMs(day: string, minutes: number): number {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  let ms = guess - nyOffsetMinutes(guess) * MINUTE;
  // Second pass in case the guess sat on the other side of a DST change
  ms = guess - nyOffsetMinutes(ms) * MINUTE;
  return ms;
}

/** ISO instants ("2026-12-13T16:00:00.000Z") of the day's 16 slot starts, New York; [] for a bad day. */
export function slotsForDay(dateYmd: string): string[] {
  if (!isDay(dateYmd)) return [];
  const out: string[] = [];
  for (let t = hm(DROPOFF_OPEN); t < hm(DROPOFF_CLOSE); t += SLOT_MINUTES) {
    out.push(new Date(nyWallToMs(dateYmd, t)).toISOString());
  }
  return out;
}

/** The same instant written the way slotsForDay writes it; null if it isn't a time. */
export function normalizeSlotIso(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The New York day (YYYY-MM-DD) a slot falls on; null if it isn't a time. */
export function slotDay(iso: string): string | null {
  return toNyDate(iso);
}

/** True when iso is one of the 16 slot starts of its New York day. */
export function isSlotStart(iso: string | null | undefined): boolean {
  const norm = normalizeSlotIso(iso);
  if (!norm) return false;
  const day = toNyDate(norm);
  return !!day && slotsForDay(day).includes(norm);
}

/** store_config key holding the owner's blocked days: a JSON array of "YYYY-MM-DD" strings. */
export const DROPOFF_CLOSED_DAYS_KEY = "dropoff_closed_days";

/** Real YYYY-MM-DD calendar days only, sorted and without repeats. */
export function cleanClosedDays(days: unknown): string[] {
  if (!Array.isArray(days)) return [];
  return [...new Set(days.filter(isDay))].sort();
}

/** True for a Sunday (New York day) or one of the blocked days. */
export function isClosedDay(ymd: string, closed: ReadonlyArray<string> = []): boolean {
  if (!isDay(ymd)) return true;
  return weekday(ymd) === 0 || closed.includes(ymd);
}

/** The bookable range: from now + 2 hours to the end of the 30th New York day ahead. */
export function bookingWindow(now: Date = new Date()): { earliestMs: number; lastDay: string } {
  return { earliestMs: now.getTime() + BOOKING_LEAD_MINUTES * MINUTE, lastDay: addCalendarDays(nyToday(now), BOOKING_DAYS_AHEAD) };
}

/** A slot start inside the booking window (doesn't check whether it's already held). */
export function isSlotInWindow(iso: string | null | undefined, now: Date = new Date()): boolean {
  const norm = normalizeSlotIso(iso);
  if (!norm || !isSlotStart(norm)) return false;
  const { earliestMs, lastDay } = bookingWindow(now);
  const day = toNyDate(norm) as string;
  return Date.parse(norm) >= earliestMs && day <= lastDay;
}

/** "Sat, Dec 13 at 11:15 AM" (New York time); "" if it isn't a time. */
export function formatSlot(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const date = d.toLocaleDateString("en-US", { timeZone: NY_TIME_ZONE, weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: NY_TIME_ZONE, hour: "numeric", minute: "2-digit" });
  return `${date} at ${time}`;
}

/** "11:15 AM" (New York time), for slot grids. */
export function formatSlotTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-US", { timeZone: NY_TIME_ZONE, hour: "numeric", minute: "2-digit" });
}
