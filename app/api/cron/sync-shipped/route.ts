import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { syncShippedFromTracking } from "@/lib/intake/shipping/ship-scan";

// Runs every 30 minutes via netlify/functions/cron-sync-shipped.mjs. Return
// labels and kit labels bought and not marked shipped (the Ship Queue): once Shippo's
// tracking shows the carrier scanned the package, it is marked shipped
// exactly as "Mark shipped" does (the customer's shipped email, once), so it
// leaves the queue (lib/intake/shipping/ship-scan.ts). At most 100 labels a
// run; the rest are checked at the next one.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  // As the other cron routes, plus: no secret set means no access
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Preview deploys write nothing
  if (PREVIEW_MODE) {
    return Response.json({ preview: true, skipped: true });
  }

  const result = await syncShippedFromTracking(createAdminClient(), { limit: 100, concurrency: 4, budgetMs: 20_000, source: "cron" });
  const summary = {
    ok: result.ok, checked: result.checked, shipped: result.shipped, delivered: result.delivered,
    notScanned: result.notScanned.length, errors: result.errors.length, unfinished: result.unfinished, checkedAt: result.checkedAt,
    ...(result.error ? { error: result.error } : {}),
  };
  if (result.ok) console.log("[cron/sync-shipped]", JSON.stringify(summary));
  else console.error("[cron/sync-shipped] failed:", JSON.stringify(summary));
  for (const e of result.errors) console.error(`[cron/sync-shipped] ${e.code || "labels"}: ${e.error}`);
  return Response.json(summary, { status: result.ok ? 200 : 500 });
}
