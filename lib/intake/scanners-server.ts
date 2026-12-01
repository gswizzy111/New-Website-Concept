import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scannerRefusal, type ScannerRef } from "@/lib/intake/scanners";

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
