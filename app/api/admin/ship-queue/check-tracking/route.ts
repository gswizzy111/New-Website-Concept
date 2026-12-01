import { createAdminClient } from "@/lib/supabase/admin";
import { adminName } from "@/app/api/admin/intake/orders/guard";
import { syncShippedFromTracking } from "@/lib/intake/shipping/ship-scan";

/**
 * POST → { ok, checked, shipped, notScanned, checkedAt }: the Ship Queue's
 * "Check tracking now". Reads Shippo's tracking for the return labels bought
 * and not marked shipped (at most 40, about 20 seconds) and marks the ones
 * the carrier scanned shipped, exactly as "Mark shipped" does (the shipped
 * email once; a staff-only "Marked shipped automatically: …" line).
 * `shipped`: the Bag IDs (every bag of a package) and order numbers marked
 * shipped now; `notScanned`: labels bought more than 2 business days ago and
 * still not scanned; `checkedAt`: when it ran (also kept in store_config
 * `ship_tracking_checked_at` for the page). Full admins only; no body.
 * The every-30-minutes job (/api/cron/sync-shipped) does the same for up to
 * 100 labels.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };

export async function POST() {
  const who = await adminName();
  if ("response" in who) return who.response;
  const result = await syncShippedFromTracking(createAdminClient(), { limit: 40, concurrency: 4, budgetMs: 20_000, source: `button ${who.by}` });
  for (const e of result.errors) console.error(`[check-tracking] ${e.code || "labels"}: ${e.error}`);
  const body = {
    ok: result.ok,
    checked: result.checked,
    shipped: result.shipped,
    notScanned: result.notScanned,
    checkedAt: result.checkedAt,
    ...(result.ok ? {} : { error: `Tracking couldn't be checked: ${result.error ?? "the labels couldn't be read"}. Nothing was changed.` }),
  };
  return Response.json(body, { status: result.ok ? 200 : 500, headers: noStore });
}
