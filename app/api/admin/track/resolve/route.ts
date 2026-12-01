import { createAdminClient } from "@/lib/supabase/admin";
import { resolveTrackCode } from "@/lib/intake/tracking/resolve";
import { json, resultResponse, trackAdmin } from "@/lib/intake/tracking/http";
import { checkScannerUse } from "@/lib/intake/scanners-server";

export const dynamic = "force-dynamic";

/**
 * GET ?code=<slot | bag | order | Card ID, or its QR link>
 *   → 200 ResolveResponse: { kind: "location", code, location: TrackSlotSummary } (the slot, its
 *     cards, capacity, free, desks: the switched-on desks for "Move to my desk")
 *     | { kind: "bag", code, bag } | { kind: "order", code, order }
 *     (cards with their slots) | { kind: "card", code, card }
 *   → 400 { error } not a code; 404 { error } nothing has it
 * &scanner=<id>: the scanner whose prefix the Scan page took off this scan;
 * one this login may use gets its last scan stamped (the Scanners page's
 * "Last scan"); one it may not is 409 { error } (the page refuses it first).
 */
export async function GET(request: Request) {
  const admin = await trackAdmin();
  if ("response" in admin) return admin.response;
  const code = new URL(request.url).searchParams.get("code") ?? "";
  if (!code.trim()) return json({ error: "Scan a code." }, 400);
  const client = createAdminClient();
  const scanner = new URL(request.url).searchParams.get("scanner");
  // The scanner's check (and its last-scan stamp) runs beside the lookup, so a scan is no slower
  const [check, found] = await Promise.all([
    scanner ? checkScannerUse(client, scanner, admin.by) : null,
    resolveTrackCode(client, code),
  ]);
  if (check && !check.ok) return json({ error: check.error }, check.status);
  return resultResponse(found);
}
