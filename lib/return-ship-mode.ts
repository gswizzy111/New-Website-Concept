import type { createAdminClient } from "@/lib/supabase/admin";
import { isMissingColumnError, returnShipMode, type ReturnShipMode } from "@/lib/return-shipping";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Whether orders.return_ship_mode exists (supabase/migrations/
 * 20261201_ship_together.sql). Until it does, the restoration checkout doesn't
 * offer "Everything together" (components/order-builder/builder.tsx) and
 * treats a request for it as 'separate' (app/api/checkout/route.ts), so an
 * order is never charged for one package while recorded as one per tier.
 * Any other read error counts as not ready too (the customer pays per tier,
 * as before). Server only.
 */
export async function shipTogetherReady(admin: Admin): Promise<boolean> {
  try {
    const { error } = await admin.from("orders").select("return_ship_mode").limit(1);
    if (!error) return true;
    if (!isMissingColumnError(error, "return_ship_mode")) console.error("Ship-together check failed:", error.message);
    return false;
  } catch (err) {
    console.error("Ship-together check failed:", err);
    return false;
  }
}

/**
 * An order's return ship mode, read from the database: 'separate' when the
 * column is missing (before the migration) or empty; `{ error }` for any
 * other read error. Server only.
 */
export async function readReturnShipMode(admin: Admin, orderId: string): Promise<ReturnShipMode | { error: string }> {
  const { data, error } = await admin.from("orders").select("return_ship_mode").eq("id", orderId).maybeSingle();
  if (error) {
    if (isMissingColumnError(error, "return_ship_mode")) return "separate";
    return { error: `the order's return shipping choice could not be read (${error.message})` };
  }
  return returnShipMode(data as { return_ship_mode?: string | null } | null);
}
