import { createAdminClient } from "@/lib/supabase/admin";
import { adminName } from "@/app/api/admin/intake/orders/guard";
import { checkTrackingAnswer, syncShippedFromTracking } from "@/lib/intake/shipping/ship-scan";

/**
 * POST → { ok, checked, shipped, notScanned, checkedAt }: the Ship Queue's
 * "Check tracking now". Reads Shippo's tracking for the return labels and
 * kit labels bought and not marked shipped (at most 40, about 20 seconds)
 * and marks the ones the carrier scanned shipped, exactly as "Mark shipped"
 * does (the shipped email once; a staff-only "Marked shipped automatically:
 * …" line; a kit: its Mark as Shipped, no email). `shipped`: the Bag IDs
 * (every bag of a package), order numbers and kit order numbers ("K640")
 * marked shipped now; `notScanned`: labels bought more than 2 business days
 * ago and still not scanned; `checkedAt`: when it ran (also kept in
 * store_config `ship_tracking_checked_at` for the page). Full admins only;
 * no body. The every-30-minutes job (/api/cron/sync-shipped) does the same
 * for up to 100 labels.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };

export async function POST() {
  const who = await adminName();
  if ("response" in who) return who.response;
  const result = await syncShippedFromTracking(createAdminClient(), { limit: 40, concurrency: 4, budgetMs: 20_000, source: `button ${who.by}` });
  for (const e of result.errors) console.error(`[check-tracking] ${e.code || "labels"}: ${e.error}`);
  const { status, body } = checkTrackingAnswer(result);
  return Response.json(body, { status, headers: noStore });
}
