import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A kit order's status change: the body of POST
 * /api/admin/shop-orders/[id]/status (the Ship Queue's "Mark as Shipped" /
 * "Revert to Processing", the Kit Orders page), shared with the Ship Queue's
 * tracking sync (lib/intake/shipping/ship-scan.ts), so a kit the carrier
 * scanned is marked shipped exactly as a person would: the status only (a
 * trigger stamps shipped_at, supabase/migrations/20261027_kits.sql); no
 * email and no history row (kit orders have neither on this change). A
 * cancelled order never changes (it has been refunded).
 *
 * `onlyIfCurrent` (the sync): change it only while the order still has this
 * status; otherwise nothing is written and the answer is `skipped`.
 */
export type KitStatusResult =
  | { ok: true; skipped?: undefined }
  | { ok: true; skipped: true; current: string | null }
  | { ok: false; httpStatus: 404 | 409 | 500; error: string };

export async function setKitOrderStatus(
  admin: SupabaseClient,
  { id, status, onlyIfCurrent }: { id: string; status: string; onlyIfCurrent?: string },
): Promise<KitStatusResult> {
  // A cancelled order has been refunded: it can't be moved back into the queue
  let query = admin
    .from("shop_orders")
    .update({ status })
    .eq("id", id)
    .or("status.is.null,status.neq.cancelled");
  if (onlyIfCurrent !== undefined) query = query.eq("status", onlyIfCurrent);
  const { data: updated, error } = await query.select("id");
  if (error) return { ok: false, httpStatus: 500, error: error.message };
  if (!updated?.length) {
    const { data: row } = await admin.from("shop_orders").select("status").eq("id", id).maybeSingle();
    if (row?.status === "cancelled") return { ok: false, httpStatus: 409, error: "This order was cancelled." };
    if (row && onlyIfCurrent !== undefined) return { ok: true, skipped: true, current: (row.status as string | null) ?? null };
    return { ok: false, httpStatus: 404, error: "Order not found" };
  }
  return { ok: true };
}
