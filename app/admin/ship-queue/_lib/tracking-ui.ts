/**
 * Words and checks for the Ship Queue's tracking pieces (the "Check tracking
 * now" button, "Tracking checked 3:12 PM", the "Not scanned yet" pill). Pure:
 * safe in client components and tests (tests/intake/ship-queue-tracking-ui.test.ts).
 */
import {
  DEFAULT_HOLIDAYS, NY_TIME_ZONE, businessDaysBetween, holidaySet, nyToday, toNyDate,
} from "@/lib/intake/business-days";

/** What POST /api/admin/ship-queue/check-tracking answers. */
export type CheckTrackingResult = {
  ok: boolean;
  checked: number;
  shipped: string[];
  notScanned: { code: string; purchasedAt: string }[];
  checkedAt: string;
};

/** store_config key the tracking check writes its last run time to (may not exist yet). */
export const TRACKING_CHECKED_AT_KEY = "ship_tracking_checked_at";

/** A label still unscanned this many business days after it was bought gets the pill. */
export const NOT_SCANNED_BUSINESS_DAYS = 2;

const DEFAULT_HOLIDAY_SET = holidaySet(DEFAULT_HOLIDAYS);

/**
 * The label was bought more than 2 business days ago (New York days,
 * weekends and holidays skipped).
 * TODO: switch to `isNotScannedYet` from lib/intake/shipping/ once it is
 * exported there (this is the local fallback with the same rule).
 */
export function isNotScannedYet(
  purchasedAt: string | null | undefined,
  now: Date = new Date(),
  holidays: ReadonlySet<string> = DEFAULT_HOLIDAY_SET,
): boolean {
  const bought = toNyDate(purchasedAt);
  if (!bought) return false;
  return businessDaysBetween(bought, nyToday(now), holidays) > NOT_SCANNED_BUSINESS_DAYS;
}

// ICU puts a narrow no-break space before AM/PM on some runtimes: one plain
// space everywhere, so the server's and the browser's text match.
const plain = (s: string) => s.replace(/[  ]/g, " ");

const dayParts = new Intl.DateTimeFormat("en-US", { timeZone: NY_TIME_ZONE, weekday: "short", month: "short", day: "numeric" });
const clock = new Intl.DateTimeFormat("en-US", { timeZone: NY_TIME_ZONE, hour: "numeric", minute: "2-digit" });

const valid = (ts: string | null | undefined): Date | null => {
  if (!ts) return null;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "Mon Nov 30" (New York day). */
export function shortDay(ts: string | null | undefined): string {
  const d = valid(ts);
  if (!d) return "";
  const p = Object.fromEntries(dayParts.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.month} ${p.day}`;
}

/** "3:12 PM" today, else "Mon Nov 30, 3:12 PM" (New York time). */
export function checkedAtText(ts: string | null | undefined, now: Date = new Date()): string {
  const d = valid(ts);
  if (!d) return "";
  const time = plain(clock.format(d));
  return toNyDate(d) === nyToday(now) ? time : `${shortDay(ts)}, ${time}`;
}

/** "Label bought Mon Nov 30, not scanned yet." */
export function notScannedText(purchasedAt: string | null | undefined): string {
  const day = shortDay(purchasedAt);
  return day ? `Label bought ${day}, not scanned yet.` : "Label bought, not scanned yet.";
}

const SHOW_CODES = 6;

/** "Checked 5 labels · 2 shipped (CD-2549-G, CD-2551)" or "Checked 5 labels · none scanned yet". */
export function checkSummary(r: Pick<CheckTrackingResult, "checked" | "shipped">): string {
  const checked = `Checked ${r.checked} label${r.checked === 1 ? "" : "s"}`;
  if (r.shipped.length === 0) return `${checked} · none scanned yet`;
  const shown = r.shipped.slice(0, SHOW_CODES).join(", ");
  const more = r.shipped.length > SHOW_CODES ? ` and ${r.shipped.length - SHOW_CODES} more` : "";
  return `${checked} · ${r.shipped.length} shipped (${shown}${more})`;
}

/** The route's answer, or null when it isn't the expected shape. */
export function parseCheckResult(data: unknown): CheckTrackingResult | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.ok !== true || typeof d.checked !== "number") return null;
  const shipped = Array.isArray(d.shipped) ? d.shipped.filter((c): c is string => typeof c === "string") : [];
  const notScanned = Array.isArray(d.notScanned)
    ? d.notScanned.filter((x): x is { code: string; purchasedAt: string } =>
        !!x && typeof x === "object" && typeof (x as { code?: unknown }).code === "string")
    : [];
  const checkedAt = typeof d.checkedAt === "string" && valid(d.checkedAt) ? d.checkedAt : new Date().toISOString();
  return { ok: true, checked: d.checked, shipped, notScanned, checkedAt };
}

/** The later of two times (either may be missing or not a time). */
export function laterTime(a: string | null | undefined, b: string | null | undefined): string | null {
  const da = valid(a);
  const db = valid(b);
  if (!da) return db ? b! : null;
  if (!db) return a!;
  return db.getTime() > da.getTime() ? b! : a!;
}
