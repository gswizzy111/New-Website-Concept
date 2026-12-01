import { createAdminClient } from "@/lib/supabase/admin";
import { json, readJson, trackAdmin } from "@/lib/intake/tracking/http";
import {
  createScanner, deleteScanner, loadScannerRows, scannerRef, updateScanner, type ScannerRow,
} from "@/lib/intake/scanners-server";

export const dynamic = "force-dynamic";

/**
 * The handheld scanners (lib/intake/scanners.ts; the Scanners page,
 * /admin/receiving/scanners). Full admins only: accountants, support staff
 * and an admin in "View as Support" get 401 (trackAdmin).
 *
 *   GET                 → { available, scanners: ScannerRef[], me } (the Scan page and the Desk's
 *                          holder picker read it to take prefixes off scans; available false before
 *                          supabase/migrations/20261201_scanners.sql: no scanners)
 *   POST   { name, prefix, assignedUsername? }               → { scanner }   400 / 409 { error }
 *   PATCH  { id, name?, prefix?, assignedUsername?, active? } → { scanner }   400 / 404 / 409 { error }
 *   DELETE { id }                                             → { ok: true }  404 { error }
 *
 * assignedUsername: an admin_users username (any case), or null / "" for
 * anyone. A prefix is unique in any case and can't look like our own codes
 * or links ("CD", "LOC", "http": prefixProblem).
 */

const row = (r: ScannerRow) => ({ ...scannerRef(r), lastScanAt: r.last_scan_at, lastScanBy: r.last_scan_by, createdAt: r.created_at, createdBy: r.created_by });

export async function GET() {
  const admin = await trackAdmin();
  if ("response" in admin) return admin.response;
  const read = await loadScannerRows(createAdminClient());
  if (read.error) return json({ error: `Couldn't read the scanners. (${read.error})` }, 500);
  return json({ available: read.available, scanners: read.rows.map(scannerRef), me: admin.by });
}

export async function POST(request: Request) {
  const admin = await trackAdmin();
  if ("response" in admin) return admin.response;
  const body = await readJson(request);
  if (!body) return json({ error: "Invalid request" }, 400);
  const result = await createScanner(createAdminClient(), { name: body.name, prefix: body.prefix, assignedUsername: body.assignedUsername, by: admin.by });
  return result.ok ? json({ scanner: row(result.scanner) }) : json({ error: result.error }, result.status);
}

export async function PATCH(request: Request) {
  const admin = await trackAdmin();
  if ("response" in admin) return admin.response;
  const body = await readJson(request);
  if (!body) return json({ error: "Invalid request" }, 400);
  const result = await updateScanner(createAdminClient(), {
    id: body.id,
    ...("name" in body ? { name: body.name } : {}),
    ...("prefix" in body ? { prefix: body.prefix } : {}),
    ...("assignedUsername" in body ? { assignedUsername: body.assignedUsername } : {}),
    ...("active" in body ? { active: body.active } : {}),
  });
  return result.ok ? json({ scanner: row(result.scanner) }) : json({ error: result.error }, result.status);
}

export async function DELETE(request: Request) {
  const admin = await trackAdmin();
  if ("response" in admin) return admin.response;
  const body = await readJson(request);
  const id = body?.id ?? new URL(request.url).searchParams.get("id");
  const result = await deleteScanner(createAdminClient(), id);
  return result.ok ? json({ ok: true }) : json({ error: result.error }, result.status);
}
