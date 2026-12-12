/**
 * Drop-off, client-safe constants: the public area (the town, never the exact
 * address), opening hours and slot rules. The exact address is server-only
 * (lib/dropoff/address.ts, DROPOFF_ADDRESS).
 */

export const DROPOFF_AREA = { label: "Ridgewood, NJ 07450", lat: 40.9793, lng: -74.1165, radiusMeters: 1600 } as const;
export const DROPOFF_OPEN = "11:00";
export const DROPOFF_CLOSE = "15:00";
export const SLOT_MINUTES = 15;
export const BOOKING_LEAD_MINUTES = 120;
export const BOOKING_DAYS_AHEAD = 30;

const TZ = "America/New_York";

/** New York's offset from UTC, in minutes, at an instant (-300 or -240). */
function nyOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"));
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

/** The instant of a New York wall-clock time on a day. */
function nyInstant(dateYmd: string, minutesOfDay: number): Date {
  const [y, m, d] = dateYmd.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, 0, minutesOfDay);
  let guess = new Date(wall - nyOffsetMinutes(new Date(wall)) * 60000);
  guess = new Date(wall - nyOffsetMinutes(guess) * 60000);
  return guess;
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** ISO instants of the day's slot starts (11:00 to 2:45 PM New York, 16 slots). */
export function slotsForDay(dateYmd: string): string[] {
  const out: string[] = [];
  for (let t = toMinutes(DROPOFF_OPEN); t < toMinutes(DROPOFF_CLOSE); t += SLOT_MINUTES) {
    out.push(nyInstant(dateYmd, t).toISOString());
  }
  return out;
}

/** "Sat, Dec 13 at 11:15 AM" (New York time). */
export function formatSlot(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  return `${day} at ${time}`;
}
