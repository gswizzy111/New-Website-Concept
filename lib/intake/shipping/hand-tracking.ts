import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { cachedTrackingStatus } from "@/lib/tracking-cache";
import { trackingCarrier } from "@/lib/tracking-carrier";
import { isListedCarrier, isMissingShipmentsTable } from "@/lib/intake/shipping/types";

type HandRow = { id: string; tracking_number: string | null; carrier: string | null };
type Lookup = (trackingNumber: string, carrierToken: string) => Promise<string | null>;

const shippoStatus: Lookup = async (n, token) => (await cachedTrackingStatus(n, token))?.trackingStatus?.status ?? null;

/**
 * Tracking entered by hand (a bag shipped with a label made somewhere else,
 * recordManualShipment in bag-shipments.ts) isn't in Shippo's transactions
 * list, so sync-delivered's map has no status for it. Each such package
 * still on its way (status 'shipped', no label file), at a listed carrier
 * (USPS, UPS, FedEx, DHL), is looked up in Shippo's tracking and added to a
 * copy of the map: its bag (and then the order) turns Delivered as usual.
 * Another carrier's package is never looked up: staff mark it by hand.
 * Never throws; a lookup that fails leaves that number out (next run).
 */
export async function withHandTracking(
  admin: SupabaseClient,
  known: ReadonlyMap<string, string>,
  lookup: Lookup = shippoStatus,
): Promise<Map<string, string>> {
  const out = new Map(known);
  let rows: HandRow[];
  try {
    rows = await fetchAll<HandRow>((from, to) => admin.from("bag_shipments").select("id, tracking_number, carrier")
      .eq("status", "shipped").is("label_url", null).not("tracking_number", "is", null).not("bag_id", "is", null)
      .order("id").range(from, to));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!isMissingShipmentsTable({ message })) console.error("[sync-delivered] typed-in tracking not read:", message);
    return out;
  }
  const todo = new Map<string, string>();
  for (const r of rows) {
    const n = r.tracking_number?.trim();
    if (n && !out.has(n) && isListedCarrier(r.carrier)) todo.set(n, trackingCarrier(n, r.carrier).token);
  }
  const list = [...todo];
  // A few at a time: each is one Shippo tracking call (cached 10 minutes)
  for (let i = 0; i < list.length; i += 5) {
    await Promise.all(list.slice(i, i + 5).map(async ([n, token]) => {
      try {
        const status = await lookup(n, token);
        if (status) out.set(n, status);
      } catch (e) {
        console.error("[sync-delivered] typed-in tracking lookup failed:", n, e instanceof Error ? e.message : e);
      }
    }));
  }
  return out;
}
