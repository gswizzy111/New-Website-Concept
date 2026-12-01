import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SCANNER_NAME_MAX, cleanPrefix, cleanScannerName, prefixProblem, samePrefix, scannerRefusal, stripScannerPrefix, type ScannerRef,
} from "@/lib/intake/scanners";

/**
 * Scanners in the database (supabase/migrations/20261201_scanners.sql),
 * server only. The words and prefix rules are in lib/intake/scanners.ts.
 *
 * Before the migration is applied everything here answers "no scanners":
 * no prefix is taken off, a scanner id sent by a page is ignored (never
 * stored: card_moves has no scanner_id column yet), and the Scanners page
 * says the update isn't applied.
 */

export type ScannerRow = {
  id: string;
  name: string;
  prefix: string;
  assigned_username: string | null;
  active: boolean;
  created_at: string | null;
  created_by: string | null;
  last_scan_at: string | null;
  last_scan_by: string | null;
};

export const SCANNER_COLUMNS = "id, name, prefix, assigned_username, active, created_at, created_by, last_scan_at, last_scan_by";

export const SCANNERS_NOTICE =
  "The scanners database update (supabase/migrations/20261201_scanners.sql) isn't applied yet, so scanners can't be added. Scanning works as before.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The error means the scanners update isn't applied (no scanners table, no card_moves.scanner_id). */
export function isMissingScannerSchema(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code ?? "")) return true;
  const m = error.message ?? "";
  return /scanners|scanner_id|last_scan/i.test(m) && /does not exist|could not find|schema cache/i.test(m);
}

export function scannerRef(r: Pick<ScannerRow, "id" | "name" | "prefix" | "assigned_username" | "active">): ScannerRef {
  return { id: r.id, name: r.name, prefix: r.prefix, assignedUsername: r.assigned_username ?? null, active: r.active !== false };
}

/**
 * Every scanner, oldest first: `available` false before the migration (no
 * scanners, no error); `error` when the read failed for another reason.
 */
export async function loadScannerRows(admin: SupabaseClient): Promise<{ available: boolean; rows: ScannerRow[]; error: string | null }> {
  const { data, error } = await admin.from("scanners").select(SCANNER_COLUMNS).order("created_at", { ascending: true }).limit(200);
  if (error) return isMissingScannerSchema(error) ? { available: false, rows: [], error: null } : { available: true, rows: [], error: error.message };
  return { available: true, rows: (data ?? []) as ScannerRow[], error: null };
}

/**
 * The registered scanners (on and off) for prefix matching on a page: none
 * before the migration or when the read fails (a search box then works as
 * before; it never breaks over this).
 */
export async function loadScanners(admin: SupabaseClient): Promise<ScannerRef[]> {
  try {
    const read = await loadScannerRows(admin);
    if (read.error) console.warn("[scanners] not read:", read.error);
    return read.rows.map(scannerRef);
  } catch (e) {
    console.warn("[scanners] not read:", errText(e));
    return [];
  }
}

/**
 * A search box's text without a registered scanner's prefix (a scan into the
 * Receiving, Bags or Orders search: "S2CD-2549-P" searches for CD-2549-P).
 * The scanners are read only when there is text that could carry one;
 * unchanged when none matches, before the migration, or when the read fails.
 */
export async function withoutScannerPrefix(admin: SupabaseClient, raw: string | null | undefined): Promise<string | undefined> {
  if (typeof raw !== "string") return undefined;
  if (!raw.trim() || !looksScannedAnywhere(raw)) return raw;
  return stripScannerPrefix(raw, await loadScanners(admin));
}

/** Text that may be a scan behind a prefix: it has a link or one of our codes in it (else no read is needed). */
function looksScannedAnywhere(raw: string): boolean {
  return /http|\/q\/|CD-?\s?\d|LOC-/i.test(raw);
}

/** The last scan made with the scanner (best effort: a failed stamp never stops a scan). */
export async function stampScanner(admin: SupabaseClient, id: string, by: string | null): Promise<void> {
  try {
    const { error } = await admin.from("scanners").update({ last_scan_at: new Date().toISOString(), last_scan_by: by }).eq("id", id);
    if (error && !isMissingScannerSchema(error)) console.warn("[scanners] last scan not saved:", error.message);
  } catch (e) {
    console.warn("[scanners] last scan not saved:", errText(e));
  }
}

export type ScannerCheck = { ok: true; scannerId: string | null } | { ok: false; status: number; error: string };

/**
 * The server's own check of the scanner a page says made this request (the
 * Scan page sends the id of the scanner whose prefix it took off): refused
 * (409, plain words) when it belongs to another login or is switched off.
 * `scannerId` null: none sent (typed, a tap with no scan, another page). Not
 * stored (null) and not refused: none sent, a scanner removed meanwhile (its
 * prefix reads as unknown, which works as before), or the scanners update
 * not applied yet. A read that fails for another reason refuses (500): the
 * page's word alone is never trusted. A scanner it lets through gets its
 * last scan stamped (`by`, now).
 */
export async function checkScannerUse(admin: SupabaseClient, scannerId: unknown, by: string | null): Promise<ScannerCheck> {
  if (scannerId == null || scannerId === "") return { ok: true, scannerId: null };
  if (typeof scannerId !== "string" || !UUID.test(scannerId)) return { ok: false, status: 400, error: "Invalid scanner." };
  let row: ScannerRow | null;
  try {
    const { data, error } = await admin.from("scanners").select(SCANNER_COLUMNS).eq("id", scannerId).maybeSingle();
    if (error) {
      if (isMissingScannerSchema(error)) return { ok: true, scannerId: null };
      return { ok: false, status: 500, error: `Couldn't check the scanner. Nothing was changed. (${error.message})` };
    }
    row = (data as ScannerRow | null) ?? null;
  } catch (e) {
    return { ok: false, status: 500, error: `Couldn't check the scanner. Nothing was changed. (${errText(e)})` };
  }
  if (!row) return { ok: true, scannerId: null };
  const refusal = scannerRefusal(scannerRef(row), by);
  if (refusal) return { ok: false, status: 409, error: refusal };
  await stampScanner(admin, row.id, by);
  return { ok: true, scannerId: row.id };
}

// ── The Scanners page (/admin/receiving/scanners, /api/admin/scanners) ───────

/** The admin logins a scanner can be given to (admin_users usernames), active ones first. */
export async function loadAdminUsernames(admin: SupabaseClient): Promise<{ username: string; active: boolean }[]> {
  const { data, error } = await admin.from("admin_users").select("username, active").order("username").limit(500);
  if (error) {
    console.warn("[scanners] admin logins not read:", error.message);
    return [];
  }
  return ((data ?? []) as { username: string; active: boolean | null }[])
    .filter((r) => typeof r.username === "string" && r.username)
    .map((r) => ({ username: r.username, active: r.active !== false }));
}

type Fail = { ok: false; status: number; error: string };
type Saved = { ok: true; scanner: ScannerRow } | Fail;

/** The admin login named, as stored (any case), or the refusal. Null / "": no one. */
async function assignee(admin: SupabaseClient, raw: unknown): Promise<{ ok: true; username: string | null } | Fail> {
  if (raw == null || raw === "") return { ok: true, username: null };
  if (typeof raw !== "string" || raw.length > 200) return { ok: false, status: 400, error: "Pick a login from the list." };
  const wanted = raw.trim().toLowerCase();
  const logins = await loadAdminUsernames(admin);
  const hit = logins.find((l) => l.username.toLowerCase() === wanted);
  if (!hit) return { ok: false, status: 400, error: `There's no admin login called ${raw.trim().slice(0, 60)}.` };
  return { ok: true, username: hit.username };
}

/** A prefix another scanner has already (any case): its refusal; null when it is free. */
function prefixTaken(rows: readonly ScannerRow[], prefix: string, exceptId?: string): string | null {
  const other = rows.find((r) => r.id !== exceptId && samePrefix(r.prefix, prefix));
  return other ? `${other.name} already uses the prefix ${other.prefix}. Each scanner needs its own.` : null;
}

function nameProblem(name: string): string | null {
  if (!name) return "Give the scanner a name, like Scanner 2.";
  if (name.length > SCANNER_NAME_MAX) return `A name is at most ${SCANNER_NAME_MAX} characters.`;
  return null;
}

function saveError(error: { code?: string; message?: string }, what: string): Fail {
  if (isMissingScannerSchema(error)) return { ok: false, status: 409, error: SCANNERS_NOTICE };
  if (error.code === "23505") return { ok: false, status: 409, error: "Another scanner already uses that prefix. Each scanner needs its own." };
  if (error.code === "23503") return { ok: false, status: 400, error: "That login doesn't exist any more. Pick another." };
  return { ok: false, status: 500, error: `Couldn't ${what}. (${error.message ?? "unknown error"})` };
}

/** "Add a scanner": name, prefix (unique in any case, not like our own codes), and the login it belongs to (or none). */
export async function createScanner(
  admin: SupabaseClient,
  input: { name: unknown; prefix: unknown; assignedUsername?: unknown; by: string | null },
): Promise<Saved> {
  const name = cleanScannerName(input.name);
  const prefix = cleanPrefix(input.prefix);
  const bad = nameProblem(name) ?? prefixProblem(prefix);
  if (bad) return { ok: false, status: 400, error: bad };
  const read = await loadScannerRows(admin);
  if (!read.available) return { ok: false, status: 409, error: SCANNERS_NOTICE };
  if (read.error) return { ok: false, status: 500, error: `Couldn't read the scanners. Nothing was saved. (${read.error})` };
  const taken = prefixTaken(read.rows, prefix);
  if (taken) return { ok: false, status: 409, error: taken };
  const who = await assignee(admin, input.assignedUsername);
  if (!who.ok) return who;
  const { data, error } = await admin.from("scanners")
    .insert({ name, prefix, assigned_username: who.username, active: true, created_by: input.by })
    .select(SCANNER_COLUMNS).single();
  if (error) return saveError(error, "add the scanner");
  return { ok: true, scanner: data as ScannerRow };
}

/** Rename, a new prefix, give it to another login (or no one), switch it off or on. */
export async function updateScanner(
  admin: SupabaseClient,
  input: { id: unknown; name?: unknown; prefix?: unknown; assignedUsername?: unknown; active?: unknown },
): Promise<Saved> {
  if (typeof input.id !== "string" || !UUID.test(input.id)) return { ok: false, status: 400, error: "Invalid scanner." };
  const patch: Partial<Pick<ScannerRow, "name" | "prefix" | "assigned_username" | "active">> = {};
  const read = await loadScannerRows(admin);
  if (!read.available) return { ok: false, status: 409, error: SCANNERS_NOTICE };
  if (read.error) return { ok: false, status: 500, error: `Couldn't read the scanners. Nothing was saved. (${read.error})` };
  const current = read.rows.find((r) => r.id === input.id);
  if (!current) return { ok: false, status: 404, error: "That scanner was removed. Reload the page." };
  if (input.name !== undefined) {
    const name = cleanScannerName(input.name);
    const bad = nameProblem(name);
    if (bad) return { ok: false, status: 400, error: bad };
    patch.name = name;
  }
  if (input.prefix !== undefined) {
    const prefix = cleanPrefix(input.prefix);
    const bad = prefixProblem(prefix) ?? prefixTaken(read.rows, prefix, current.id);
    if (bad) return { ok: false, status: bad.includes("already uses") ? 409 : 400, error: bad };
    patch.prefix = prefix;
  }
  if (input.assignedUsername !== undefined) {
    const who = await assignee(admin, input.assignedUsername);
    if (!who.ok) return who;
    patch.assigned_username = who.username;
  }
  if (input.active !== undefined) {
    if (typeof input.active !== "boolean") return { ok: false, status: 400, error: "Invalid request" };
    patch.active = input.active;
  }
  if (!Object.keys(patch).length) return { ok: true, scanner: current };
  const { data, error } = await admin.from("scanners").update(patch).eq("id", current.id).select(SCANNER_COLUMNS).maybeSingle();
  if (error) return saveError(error, "save the scanner");
  if (!data) return { ok: false, status: 404, error: "That scanner was removed. Reload the page." };
  return { ok: true, scanner: data as ScannerRow };
}

/** Remove a scanner: its prefix is read as unknown from now on (works for anyone, like a scanner with no prefix); its moves keep its id. */
export async function deleteScanner(admin: SupabaseClient, id: unknown): Promise<{ ok: true } | Fail> {
  if (typeof id !== "string" || !UUID.test(id)) return { ok: false, status: 400, error: "Invalid scanner." };
  const { data, error } = await admin.from("scanners").delete().eq("id", id).select("id");
  if (error) return saveError(error, "remove the scanner");
  if (!data?.length) return { ok: false, status: 404, error: "That scanner was removed already. Reload the page." };
  return { ok: true };
}
