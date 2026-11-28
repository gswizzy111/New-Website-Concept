import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cachedTrackingStatus, type TrackingSnapshot } from "@/lib/tracking-cache";
import { trackingCarrier } from "@/lib/tracking-carrier";
import { trackingPatch, type InboundLabelRow } from "@/lib/inbound-labels/rules";

/**
 * Live tracking of extra inbound labels for the admin pages (the order page
 * and Receiving), the same cached Shippo lookup the order page uses for the
 * first label (at most 10 minutes old). The sync jobs (lib/sync-delivered.ts)
 * only follow return labels, so this is where an extra label's
 * `delivered_at` / `tracking_status` get saved. It never changes the order:
 * the cards that arrive are handled by Receiving.
 */

/**
 * Tracking for each bought extra label with a number (by label id), at most
 * `max` lookups. A delivered label isn't looked up again. Saves what changed;
 * never throws.
 */
export async function extraLabelTracking(admin: SupabaseClient, rows: InboundLabelRow[], max = 20): Promise<Map<string, TrackingSnapshot>> {
  const out = new Map<string, TrackingSnapshot>();
  const open = rows.filter((r) => r.status === "purchased" && r.tracking_number && !r.delivered_at).slice(0, max);
  const snapshots = await Promise.all(open.map((r) => cachedTrackingStatus(r.tracking_number, trackingCarrier(r.tracking_number!, r.carrier).token)));
  const nowIso = new Date().toISOString();
  await Promise.all(open.map(async (r, i) => {
    const snap = snapshots[i];
    if (!snap) return;
    out.set(r.id, snap);
    const patch = trackingPatch(r, snap.trackingStatus?.status, nowIso);
    if (!patch) return;
    let q = admin.from("inbound_labels").update(patch).eq("id", r.id);
    if (patch.delivered_at) q = q.is("delivered_at", null);
    const { error } = await q;
    if (error) console.error("[inbound-labels] tracking not saved:", r.id, error.message);
    else Object.assign(r, patch);
  }));
  return out;
}
