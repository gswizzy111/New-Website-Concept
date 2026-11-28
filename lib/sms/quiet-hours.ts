/**
 * Quiet hours for order texts: they go out 9:00 to 20:00 in the customer's
 * time zone, taken from the state on the order's address. A state that
 * spans two zones (Florida's panhandle, West Texas ...) must be inside the
 * window in both, so nobody is texted before 9 or after 8 wherever they are
 * in it. Unknown or missing state (drop-off orders, waitlist texts): 12:00
 * to 20:00 New York time, which is 9:00 to 17:00 on the Pacific coast, so
 * it's inside 9:00-20:00 anywhere in the continental US. Pure.
 */

export type SendWindow = { zones: string[]; openHour: number; closeHour: number; known: boolean };

const ET = "America/New_York";
const CT = "America/Chicago";
const MT = "America/Denver";
const PT = "America/Los_Angeles";

// Two-letter code -> zone(s). Main zone first.
const STATE_ZONES: Record<string, string[]> = {
  AL: [CT], AK: ["America/Anchorage"], AZ: ["America/Phoenix"], AR: [CT], CA: [PT],
  CO: [MT], CT: [ET], DE: [ET], DC: [ET], FL: [ET, CT], GA: [ET], HI: ["Pacific/Honolulu"],
  ID: [MT, PT], IL: [CT], IN: ["America/Indiana/Indianapolis", CT], IA: [CT], KS: [CT],
  KY: [ET, CT], LA: [CT], ME: [ET], MD: [ET], MA: [ET], MI: ["America/Detroit"], MN: [CT],
  MS: [CT], MO: [CT], MT: [MT], NE: [CT, MT], NV: [PT], NH: [ET], NJ: [ET], NM: [MT],
  NY: [ET], NC: [ET], ND: [CT, MT], OH: [ET], OK: [CT], OR: [PT], PA: [ET], RI: [ET],
  SC: [ET], SD: [CT, MT], TN: [CT, ET], TX: [CT, MT], UT: [MT], VT: [ET], VA: [ET],
  WA: [PT], WV: [ET], WI: [CT], WY: [MT],
  PR: ["America/Puerto_Rico"], VI: ["America/St_Thomas"], GU: ["Pacific/Guam"],
  AS: ["Pacific/Pago_Pago"], MP: ["Pacific/Saipan"],
  // Canada (+1 numbers)
  ON: ["America/Toronto"], QC: ["America/Toronto"], NS: ["America/Halifax"], NB: ["America/Moncton"],
  PE: ["America/Halifax"], NL: ["America/St_Johns"], MB: ["America/Winnipeg"], SK: ["America/Regina"],
  AB: ["America/Edmonton"], BC: ["America/Vancouver"], YT: ["America/Whitehorse"],
  NT: ["America/Yellowknife"], NU: ["America/Iqaluit"],
};

const STATE_NAMES: Record<string, string> = {
  ALABAMA: "AL", ALASKA: "AK", ARIZONA: "AZ", ARKANSAS: "AR", CALIFORNIA: "CA", COLORADO: "CO",
  CONNECTICUT: "CT", DELAWARE: "DE", "DISTRICT OF COLUMBIA": "DC", "WASHINGTON DC": "DC", "WASHINGTON D C": "DC",
  FLORIDA: "FL", GEORGIA: "GA", HAWAII: "HI", IDAHO: "ID", ILLINOIS: "IL", INDIANA: "IN", IOWA: "IA",
  KANSAS: "KS", KENTUCKY: "KY", LOUISIANA: "LA", MAINE: "ME", MARYLAND: "MD", MASSACHUSETTS: "MA",
  MICHIGAN: "MI", MINNESOTA: "MN", MISSISSIPPI: "MS", MISSOURI: "MO", MONTANA: "MT", NEBRASKA: "NE",
  NEVADA: "NV", "NEW HAMPSHIRE": "NH", "NEW JERSEY": "NJ", "NEW MEXICO": "NM", "NEW YORK": "NY",
  "NORTH CAROLINA": "NC", "NORTH DAKOTA": "ND", OHIO: "OH", OKLAHOMA: "OK", OREGON: "OR",
  PENNSYLVANIA: "PA", "RHODE ISLAND": "RI", "SOUTH CAROLINA": "SC", "SOUTH DAKOTA": "SD",
  TENNESSEE: "TN", TEXAS: "TX", UTAH: "UT", VERMONT: "VT", VIRGINIA: "VA", WASHINGTON: "WA",
  "WEST VIRGINIA": "WV", WISCONSIN: "WI", WYOMING: "WY", "PUERTO RICO": "PR",
  "US VIRGIN ISLANDS": "VI", "VIRGIN ISLANDS": "VI", GUAM: "GU", "AMERICAN SAMOA": "AS",
  "NORTHERN MARIANA ISLANDS": "MP", ONTARIO: "ON", QUEBEC: "QC", "NOVA SCOTIA": "NS",
  "NEW BRUNSWICK": "NB", "PRINCE EDWARD ISLAND": "PE", "NEWFOUNDLAND AND LABRADOR": "NL",
  NEWFOUNDLAND: "NL", MANITOBA: "MB", SASKATCHEWAN: "SK", ALBERTA: "AB", "BRITISH COLUMBIA": "BC",
  YUKON: "YT", "NORTHWEST TERRITORIES": "NT", NUNAVUT: "NU",
};

/** No state to go by: 12:00-20:00 Eastern (9:00-17:00 Pacific). */
export const UNKNOWN_STATE_WINDOW: SendWindow = { zones: [ET], openHour: 12, closeHour: 20, known: false };

/** The send window for a state ("TX", "Texas", " tx ") or null / unknown. */
export function sendWindowForState(state: string | null | undefined): SendWindow {
  const raw = String(state ?? "").trim().toUpperCase().replace(/[.\s]+/g, " ").trim();
  const code = STATE_ZONES[raw] ? raw : STATE_NAMES[raw];
  const zones = code ? STATE_ZONES[code] : undefined;
  if (zones) return { zones, openHour: 9, closeHour: 20, known: true };
  return UNKNOWN_STATE_WINDOW;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function minutesOfDay(at: Date, zone: string): number {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "numeric", hourCycle: "h23" });
    formatters.set(zone, f);
  }
  let h = 0;
  let m = 0;
  for (const p of f.formatToParts(at)) {
    if (p.type === "hour") h = Number(p.value) % 24;
    else if (p.type === "minute") m = Number(p.value);
  }
  return h * 60 + m;
}

/** True when `at` is inside the window in every zone of it. */
export function insideWindow(at: Date, w: SendWindow): boolean {
  return w.zones.every((z) => {
    const mins = minutesOfDay(at, z);
    return mins >= w.openHour * 60 && mins < w.closeHour * 60;
  });
}

/**
 * When the text may go: null when it may go now, else the next moment the
 * window opens (checked in 5-minute steps, at most 3 days ahead).
 */
export function nextSendTime(now: Date, w: SendWindow): Date | null {
  if (insideWindow(now, w)) return null;
  const step = 5 * 60_000;
  let t = Math.ceil(now.getTime() / step) * step;
  if (t === now.getTime()) t += step;
  const limit = now.getTime() + 3 * 24 * 3_600_000;
  for (; t <= limit; t += step) {
    if (insideWindow(new Date(t), w)) return new Date(t);
  }
  // A window that never opens (can't happen with real zones): an hour from now
  return new Date(now.getTime() + 3_600_000);
}
