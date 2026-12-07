import { CRACKED_STAGE, STAGES, adminStageLabel } from "@/lib/restoration-stages";
import { isDay, weekday } from "@/lib/intake/business-days";
import { isLocationCode, qrUrl } from "@/lib/intake/codes";
import { DONE_LABEL, NOT_STARTED_LABEL } from "@/lib/intake/stage-plan";
import { isDeskCode } from "@/lib/intake/tracking/desk-codes";
import type { LocationKind, LocationRef, LocationRow, StepRelease, TrackLocation } from "@/lib/intake/tracking/types";
import { LOCATION_KINDS } from "@/lib/intake/tracking/types";
import { STATION_TYPES, stationName } from "@/lib/intake/tracking/stations";

/**
 * Places (locations) without the database: codes, names, shelf slots, views
 * and order. Pure (safe in client components and tests).
 */

/** The columns lib/intake/tracking reads from `locations`. */
export const LOCATION_COLUMNS = "id, code, name, kind, station, serial, capacity, stage, due_date, sort, active, created_at, created_by";
/** The columns of a LocationRef. */
export const LOCATION_REF_COLUMNS = "id, code, name, kind, station, serial, stage";

/** The Done shelf and Shipping, as seeded (supabase/migrations/20261124_card_tracking.sql). */
export const DONE_LOCATION_CODE = "LOC-DONE";
export const SHIP_LOCATION_CODE = "LOC-SHIP";
/** The Open bags box: one place (kind 'other') that holds bags, A-Z (bag-home.ts re-exports it). */
export const OPEN_BAGS_CODE = "LOC-OPEN-BAGS";

/**
 * Places (kind 'other') that hold any number of cards, like a desk (the owner,
 * Nov 30 2026: "I want to be able to put unlimited cards into cracked and
 * waiting to be worked on"); Nov 30: BOOK DRYING too; Dec 1: the SLAB CRACK
 * station, a work-station slot that keeps its step but holds any number).
 */
export const MULTI_CARD_PLACE_CODES: ReadonlySet<string> = new Set(["LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON", "LOC-BOOK-DRYING", "LOC-SLAB-CRACK-01", "LOC-BOOKS-FOR-HEAT-PRESS"]);

/**
 * The CRACKED AND WAITING TO BE WORKED ON pile (kind 'other', any number of
 * cards). Since Dec 6 2026 it is a step too (owner: "I want this pile to be
 * added into the steps that the customers can view"): a card put in it is at
 * CRACKED_STAGE, like a card put in a work-station slot is at the slot's
 * step (placeStep). Staff can put cards in it by hand, without scanning:
 * the "Cracked & waiting" buttons on the order page and the Scan page.
 */
export const CRACKED_PLACE_CODE = "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON";
export const CRACKED_PLACE_NAME = "CRACKED AND WAITING TO BE WORKED ON";

/** The CRACKED AND WAITING TO BE WORKED ON pile. */
export function isCrackedPile(loc: Pick<LocationRef, "code"> | null | undefined): boolean {
  return loc?.code === CRACKED_PLACE_CODE;
}

/** BOOK DRYING and BOOKS FOR HEAT PRESS (kind 'other', any number of cards). */
export const BOOK_DRYING_CODE = "LOC-BOOK-DRYING";
export const BOOKS_FOR_HEAT_PRESS_CODE = "LOC-BOOKS-FOR-HEAT-PRESS";

/**
 * Card piles (kind 'other', any number of cards) that are a step, like a
 * work-station slot: a card put in one is at its step, and a card moved to
 * another step by hand comes out of it. The Cracked pile since Dec 6 2026;
 * BOOK DRYING (Drying) and BOOKS FOR HEAT PRESS (Heat Press) since Dec 7
 * (owner: "if a card is at a step and then I press change step and move it
 * somewhere, it moves away from where it is right now. also when I move
 * stuff around with the scanners or pressing, I want that to be shown to
 * the customers").
 */
export const STEP_PILES: ReadonlyMap<string, string> = new Map([
  [CRACKED_PLACE_CODE, CRACKED_STAGE],
  [BOOK_DRYING_CODE, "Book"],
  [BOOKS_FOR_HEAT_PRESS_CODE, "Heat Press"],
]);

/** The step of a step pile (STEP_PILES), else null. */
export function pileStep(loc: Pick<LocationRef, "code"> | null | undefined): string | null {
  return (loc?.code && STEP_PILES.get(loc.code)) || null;
}

/**
 * The step a card takes in this place: a work-station slot's step, a step
 * pile's (STEP_PILES), else null (desks, shelves, other places keep the
 * card's step).
 */
export function placeStep(loc: Pick<LocationRef, "kind" | "code" | "stage"> | null | undefined): string | null {
  if (!loc) return null;
  if (loc.kind === "station") return loc.stage ?? null;
  return pileStep(loc);
}

/** What a one-card holder holds (holdsOneCard). */
export const ONE_CARD = 1;

/**
 * The owner's rule (Nov 26 2026: "I want every single sticker station thingy
 * to only be able to hold one card other than my desk"): every holder with a
 * QR sticker holds at most ONE card. That is every work-station slot (kind
 * 'station') and every other place (kind 'other') that is not a desk
 * (LOC-DESK, LOC-DESK-<NAME>: isDeskCode) and not the Open bags box (it holds
 * bags). Desks have no limit (unless one is set on the desk). Shelves, Done
 * and Shipping hold bags, or are legacy: unchanged. The server enforces it
 * whatever the stored capacity column says, and `force` never bypasses it
 * (moves.ts).
 */
export function holdsOneCard(loc: Pick<LocationRow, "kind" | "code"> | null | undefined): boolean {
  if (!loc) return false;
  if (MULTI_CARD_PLACE_CODES.has(loc.code)) return false;
  if (loc.kind === "station") return true;
  return loc.kind === "other" && !isDeskCode(loc.code) && loc.code !== OPEN_BAGS_CODE;
}


/** The cards a place holds: 1 for a one-card holder (holdsOneCard) whatever is stored, else the stored capacity (null = no limit). */
export function placeCapacity(loc: Pick<LocationRow, "kind" | "code" | "capacity">): number | null {
  return holdsOneCard(loc) ? ONE_CARD : loc.capacity ?? null;
}

/** The stage key card_moves stores for a finished card. */
export const DONE_STAGE_KEY = "done";

export function isLocationKind(v: unknown): v is LocationKind {
  return typeof v === "string" && (LOCATION_KINDS as readonly string[]).includes(v);
}

export function isStage(v: unknown): v is string {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}

/** A stage value of card_moves (stored name, "done" or null) as staff read it. */
export function moveStageLabel(stage: string | null): string {
  if (stage === null) return NOT_STARTED_LABEL;
  if (stage === DONE_STAGE_KEY) return DONE_LABEL;
  return adminStageLabel(stage);
}

const MAX_SLUG = 36; // "LOC-" + 36 = 40: the /q links and the sign-in `next` accept codes up to 40

/** "Back shelf #2" -> "BACK-SHELF-2" (A-Z, 0-9, single dashes, at most 36 characters; "PLACE" if nothing is left). */
export function locationSlug(name: string, max = MAX_SLUG): string {
  const s = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const cut = s.slice(0, max).replace(/-+$/, "");
  return cut || "PLACE";
}

/**
 * Codes kept for the places made for us: a due-date shelf slot
 * (LOC-SHELF-20261207) and a numbered slot of a station type (LOC-CLAMP-07),
 * so a place named "Clamp 07" or "Shelf 20261207" never takes the code that
 * slot or shelf will need.
 */
export function isReservedPlaceCode(code: string): boolean {
  if (/^LOC-SHELF-\d{8}$/.test(code)) return true;
  return STATION_TYPES.some((t) => new RegExp(`^LOC-${t.key.toUpperCase()}-\\d+$`).test(code));
}

/**
 * Place codes to try for a new place named `name`, in order: LOC-<SLUG>,
 * then LOC-<SLUG>-2 ... LOC-<SLUG>-99 (the slug shortened so every code stays
 * within 40 characters). Codes kept for shelf and station slots are left out.
 */
export function locationCodeCandidates(name: string): string[] {
  const base = locationSlug(name);
  const out = [`LOC-${base}`];
  for (let n = 2; n <= 99; n++) {
    const suffix = `-${n}`;
    out.push(`LOC-${locationSlug(base, MAX_SLUG - suffix.length)}${suffix}`);
  }
  return out.filter((c) => isLocationCode(c) && !isReservedPlaceCode(c));
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/** A due date's shelf slot code: "2026-12-07" -> "LOC-SHELF-20261207". */
export function shelfSlotCode(dueDate: string): string {
  if (!isDay(dueDate)) throw new Error(`Not a YYYY-MM-DD date: ${dueDate}`);
  return `LOC-SHELF-${dueDate.replaceAll("-", "")}`;
}

/** A due date's shelf slot name: "2026-12-07" -> "DUE MON DEC 7". */
export function shelfSlotName(dueDate: string): string {
  if (!isDay(dueDate)) throw new Error(`Not a YYYY-MM-DD date: ${dueDate}`);
  const [, m, d] = dueDate.split("-").map(Number);
  return `DUE ${WEEKDAYS[weekday(dueDate)]} ${MONTHS[m - 1]} ${d}`;
}

/** A shelf slot's sort key: the date as a number (20261207), so slots list in due-date order. */
export function shelfSlotSort(dueDate: string): number {
  if (!isDay(dueDate)) throw new Error(`Not a YYYY-MM-DD date: ${dueDate}`);
  return Number(dueDate.replaceAll("-", ""));
}

/** A locations row as the pages show it (`capacity`: the owner's one-card rule applied, placeCapacity). */
export function locationView(row: LocationRow): TrackLocation {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    station: row.station ?? null,
    stationName: row.kind === "station" ? stationName(row.station) : null,
    serial: row.serial ?? null,
    capacity: placeCapacity(row),
    stage: row.stage,
    stageLabel: row.stage ? adminStageLabel(row.stage) : null,
    dueDate: row.due_date,
    sort: row.sort ?? 0,
    active: row.active !== false,
    createdAt: row.created_at,
    createdBy: row.created_by,
    qrUrl: qrUrl(row.code),
  };
}

export function locationRef(row: Pick<LocationRow, "id" | "code" | "name" | "kind"> & Partial<Pick<LocationRow, "station" | "serial" | "stage">>): LocationRef {
  return { id: row.id, code: row.code, name: row.name, kind: row.kind, station: row.station ?? null, serial: row.serial ?? null, stage: row.stage ?? null };
}

/** A work-station slot (holds cards at a step), as opposed to a shelf, Done, Shipping or other place. */
export function isSlot(loc: Pick<LocationRow, "kind"> | null | undefined): boolean {
  return loc?.kind === "station";
}

/**
 * A step changed by hand (the Scan page's "Change step", the step picker, the
 * order page's step buttons) takes the card out of a work-station slot that
 * holds another step (owner, Dec 1 2026: "if It is in slab crack #1 and then
 * i manually move it to humidity press, it moves away from slab crack #1").
 * The step piles (STEP_PILES: CRACKED AND WAITING, BOOK DRYING, BOOKS FOR
 * HEAT PRESS) are steps too, so a card moved to another step leaves them the
 * same way. A desk or any other place keeps the card, and so does a slot (or
 * a pile) at that same step, or no place (its bag).
 */
export function leavesSlotOnStep(loc: Pick<LocationRef, "kind" | "code" | "stage"> | null | undefined, stage: string): boolean {
  if (loc?.kind === "station") return loc.stage !== stage;
  const step = pileStep(loc);
  return !!step && stage !== step;
}

/**
 * What staff read after a step change took cards out of their slots:
 * "Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the
 * HUMIDITY PRESS slot to put it in." Several: "Took CD-2549-01, CD-2549-02
 * out of SLAB CRACK 01 (now Humidity Press). Scan a HUMIDITY PRESS slot for
 * each to put it in." (from different slots: "Took 2 cards out of their
 * slots (now Humidity Press): CD-2549-01 from SLAB CRACK 01, CD-2549-02 from
 * HUMIDOR 02. …"). One step per request (the first card's). "" for none.
 */
export function stepLeftSlotText(released: readonly Pick<StepRelease, "code" | "from" | "stage">[]): string {
  if (!released.length) return "";
  const stage = released[0].stage;
  const now = `(now ${adminStageLabel(stage)})`;
  const station = STATION_TYPES.find((t) => t.stage === stage);
  const spots = station ? station.name.toUpperCase() : null;
  // The Cracked pile's step has no slots: the pile itself (any number of cards)
  const pile = stage === CRACKED_STAGE ? ` Put ${released.length === 1 ? "it" : "them"} in ${CRACKED_PLACE_NAME}.` : "";
  const what = (r: Pick<StepRelease, "code">) => r.code ?? "the card";
  if (released.length === 1) {
    const r = released[0];
    return `Took ${what(r)} out of ${r.from.name} ${now}.${spots ? ` Scan the ${spots} slot to put it in.` : pile}`;
  }
  const scan = spots ? ` Scan a ${spots} slot for each to put it in.` : pile;
  const froms = [...new Set(released.map((r) => r.from.name))];
  if (froms.length === 1) return `Took ${released.map(what).join(", ")} out of ${froms[0]} ${now}.${scan}`;
  return `Took ${released.length} cards out of their slots ${now}: ${released.map((r) => `${what(r)} from ${r.from.name}`).join(", ")}.${scan}`;
}

/** Room for `adding` more cards next to `holding` (capacity null = no limit). */
export function hasRoom(capacity: number | null | undefined, holding: number, adding = 1): boolean {
  return capacity == null || holding + adding <= capacity;
}

const KIND_RANK: Record<LocationKind, number> = { station: 0, shelf: 1, done: 2, shipping: 3, other: 4 };

const stationRank = (key: string | null | undefined) => {
  const i = STATION_TYPES.findIndex((t) => t.key === key);
  return i === -1 ? STATION_TYPES.length : i;
};

/**
 * Place order for lists: slots by station type (in step order) then number,
 * shelf slots by due date, Done, Shipping, then other places; within a kind
 * by sort, then name.
 */
export function compareLocations(
  a: Pick<LocationRow, "kind" | "stage" | "due_date" | "sort" | "name"> & Partial<Pick<LocationRow, "station" | "serial">>,
  b: Pick<LocationRow, "kind" | "stage" | "due_date" | "sort" | "name"> & Partial<Pick<LocationRow, "station" | "serial">>,
): number {
  const k = (KIND_RANK[a.kind] ?? 9) - (KIND_RANK[b.kind] ?? 9);
  if (k) return k;
  if (a.kind === "station") {
    const t = stationRank(a.station) - stationRank(b.station);
    if (t) return t;
    if ((a.station ?? "") !== (b.station ?? "")) return (a.station ?? "") < (b.station ?? "") ? -1 : 1;
    const s = (STAGES as readonly string[]).indexOf(a.stage ?? "") - (STAGES as readonly string[]).indexOf(b.stage ?? "");
    if (s) return s;
    if ((a.serial ?? 0) !== (b.serial ?? 0)) return (a.serial ?? 0) - (b.serial ?? 0);
  }
  if (a.kind === "shelf" && (a.due_date ?? "") !== (b.due_date ?? "")) return (a.due_date ?? "9999") < (b.due_date ?? "9999") ? -1 : 1;
  if ((a.sort ?? 0) !== (b.sort ?? 0)) return (a.sort ?? 0) - (b.sort ?? 0);
  return a.name.localeCompare(b.name);
}
