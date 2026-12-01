import { businessDaysBetween, DEFAULT_HOLIDAYS, NY_TIME_ZONE, nyToday, toNyDate } from "@/lib/intake/business-days";

/**
 * "When the labels show scanned at post office they leave the ship queue"
 * (owner, Dec 1 2026): the pure rules of the tracking sync
 * (lib/intake/shipping/ship-scan.ts). No database, no Shippo: safe in client
 * components and tests.
 *
 * A return label bought and not marked shipped is checked against Shippo's
 * tracking (GET /tracks/{carrier}/{tracking_number}). Once the carrier has
 * the package it is marked shipped exactly as "Mark shipped" does.
 */

/** One tracking event as Shippo gives it (tracking_status, or one of tracking_history). */
export type TrackEvent = {
  /** PRE_TRANSIT | TRANSIT | DELIVERED | RETURNED | FAILURE | UNKNOWN */
  status: string;
  /** "Accepted at USPS Origin Facility" */
  details: string | null;
  /** ISO time the carrier scanned it, or null when Shippo gave none. */
  date: string | null;
};

/** A package's tracking: the latest status and the full history (oldest first, as Shippo lists it). */
export type TrackInfo = {
  status: TrackEvent | null;
  history: TrackEvent[];
};

/**
 * Statuses that mean the carrier has the package. PRE_TRANSIT ("Shipping
 * Label Created, USPS Awaiting Item") and UNKNOWN never count; FAILURE alone
 * doesn't either (it isn't proof of a scan), so such a label stays for
 * staff to look at.
 */
export const CARRIER_HAS_IT: readonly string[] = ["TRANSIT", "DELIVERED", "RETURNED"];

/** A label bought less than this long ago isn't checked yet (the purchase and its save may still be finishing). */
export const SCAN_CHECK_DELAY_MS = 15 * 60_000;

/** A label still not scanned this many business days after it was bought gets the "Not scanned yet" flag. */
export const NOT_SCANNED_BUSINESS_DAYS = 2;

const HOLIDAYS: ReadonlySet<string> = new Set(DEFAULT_HOLIDAYS.map((h) => h.day));

const time = (iso: string | null) => {
  if (!iso) return Number.NaN;
  return Date.parse(iso);
};

/**
 * The first event that shows the carrier has the package (TRANSIT,
 * DELIVERED or RETURNED, anywhere in the history: e.g. "Accepted at USPS
 * Origin Facility"), or the current status when the history has none of
 * them but the status does. Null while it is still waiting for the carrier.
 */
export function firstScan(track: TrackInfo | null | undefined): TrackEvent | null {
  if (!track) return null;
  const history = (track.history ?? [])
    .map((e, i) => ({ e, i }))
    // Oldest first (Shippo's order); events with a date are put in date order, keeping Shippo's order otherwise
    .sort((a, b) => {
      const ta = time(a.e.date);
      const tb = time(b.e.date);
      if (Number.isNaN(ta) || Number.isNaN(tb) || ta === tb) return a.i - b.i;
      return ta - tb;
    })
    .map((x) => x.e);
  const first = history.find((e) => CARRIER_HAS_IT.includes(String(e.status).toUpperCase()));
  if (first) return first;
  if (track.status && CARRIER_HAS_IT.includes(String(track.status.status).toUpperCase())) return track.status;
  return null;
}

/** Whether the package's tracking says it was delivered already. */
export const isDelivered = (track: TrackInfo | null | undefined): boolean =>
  String(track?.status?.status ?? "").toUpperCase() === "DELIVERED";

const STATUS_WORDS: Record<string, string> = { TRANSIT: "In transit", DELIVERED: "Delivered", RETURNED: "Returned to sender" };

const scanFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TIME_ZONE, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

/** "Dec 1 3:12 PM" (New York time), or null for no / a bad time. */
export function scanTimeText(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const part = (type: string) => scanFormat.formatToParts(d).find((p) => p.type === type)?.value ?? "";
  return `${part("month")} ${part("day")} ${part("hour")}:${part("minute")} ${part("dayPeriod")}`;
}

/**
 * The staff-only history line: "Marked shipped automatically: USPS scanned
 * it (Accepted at USPS Origin Facility, Dec 1 3:12 PM)." The event and time
 * are Shippo's.
 */
export function autoShippedLine(carrierName: string, scan: TrackEvent): string {
  const what = scan.details?.trim() || STATUS_WORDS[String(scan.status).toUpperCase()] || "scanned";
  const when = scanTimeText(scan.date);
  return `Marked shipped automatically: ${carrierName} scanned it (${[what, when].filter(Boolean).join(", ")}).`;
}

/** A label bought too recently to check (or with no purchase time at all: then it is old enough). */
export function tooNewToCheck(purchasedAt: string | null | undefined, now: Date): boolean {
  const t = time(purchasedAt ?? null);
  if (Number.isNaN(t)) return false;
  return now.getTime() - t < SCAN_CHECK_DELAY_MS;
}

/**
 * The Ship Queue's small amber "Not scanned yet" flag: the label was bought
 * more than 2 business days ago (New York days, Monday-Friday, not a
 * holiday) and the carrier hasn't scanned it. Bought Monday: flagged from
 * Thursday. False with no purchase time.
 */
export function isNotScannedYet(
  purchasedAt: string | null | undefined,
  now: Date = new Date(),
  holidays: ReadonlySet<string> = HOLIDAYS,
): boolean {
  const day = toNyDate(purchasedAt ?? null);
  if (!day) return false;
  return businessDaysBetween(day, nyToday(now), holidays) > NOT_SCANNED_BUSINESS_DAYS;
}

/** One entry of a kit order's `labels` (shop_orders.labels, newest last): what the label routes and the Stripe webhook save. */
export type KitLabelEntry = {
  labelUrl?: string | null;
  trackingNumber?: string | null;
  carrier?: string | null;
  createdAt?: string | null;
};

/** The kit order columns `kitLabel` reads. */
export type KitLabelSource = {
  labels?: unknown;
  return_label_url?: string | null;
  tracking_number?: string | null;
  carrier?: string | null;
  created_at?: string | null;
};

/**
 * A kit order's bought label (the Ship Queue's Kits tab and its tracking
 * sync), or null when it has none: its tracking number (the
 * `tracking_number` column the label routes write, else the newest `labels`
 * entry's), its carrier (that entry's, else the order's `carrier`) and when
 * it was bought (the newest entry's `createdAt`; an older label saved
 * without one: the order's `created_at`, as the checkout buys it then).
 */
export function kitLabel(o: KitLabelSource): { trackingNumber: string | null; carrier: string | null; boughtAt: string | null } | null {
  const entries = (Array.isArray(o.labels) ? o.labels : []).filter((e): e is KitLabelEntry => !!e && typeof e === "object");
  if (entries.length === 0 && !o.return_label_url) return null;
  // Newest: the latest createdAt (entries are appended, so the last one when the times tie or are missing)
  let newest: KitLabelEntry | null = null;
  for (const e of entries) {
    if (!newest) { newest = e; continue; }
    const te = time(e.createdAt ?? null);
    const tn = time(newest.createdAt ?? null);
    if (Number.isNaN(tn) || !(te < tn)) newest = e;
  }
  const trackingNumber = o.tracking_number?.trim() || newest?.trackingNumber?.trim() || null;
  const fromEntry = !!newest && newest.trackingNumber?.trim() === trackingNumber;
  const carrier = (fromEntry ? newest?.carrier?.trim() : null) || o.carrier?.trim() || null;
  const stamped = newest?.createdAt && !Number.isNaN(time(newest.createdAt)) ? newest.createdAt : null;
  return { trackingNumber, carrier, boughtAt: stamped ?? o.created_at ?? null };
}
