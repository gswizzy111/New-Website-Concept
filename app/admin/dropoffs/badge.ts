import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The Drop-offs nav badge: requests an admin can decide now (cash requests,
 * online requests whose order is paid, and pickups of finished cards, kind
 * 'pickup' with payment 'none'). Online requests still awaiting payment don't count. 0 on any error (say, before the migration is applied).
 */
export async function countDropoffRequests(admin: SupabaseClient): Promise<number> {
  try {
    const [cash, paidOnline, pickups] = await Promise.all([
      admin.from("dropoff_appointments").select("id", { count: "exact", head: true }).eq("status", "requested").eq("payment", "cash"),
      admin
        .from("dropoff_appointments")
        .select("id, orders!inner(payment_status)", { count: "exact", head: true })
        .eq("status", "requested")
        .eq("payment", "online")
        .eq("orders.payment_status", "paid"),
      admin.from("dropoff_appointments").select("id", { count: "exact", head: true }).eq("status", "requested").eq("payment", "none"),
    ]);
    if (cash.error || paidOnline.error) return 0;
    // (pickups: 0 until 20261213_pickup_return.sql allows them)
    return (cash.count ?? 0) + (paidOnline.count ?? 0) + (pickups.error ? 0 : pickups.count ?? 0);
  } catch {
    return 0;
  }
}
