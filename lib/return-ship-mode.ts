import type { createAdminClient } from "@/lib/supabase/admin";
import { isMissingColumnError, returnShipMode, type ReturnShipMode } from "@/lib/return-shipping";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Whether orders.return_ship_mode can record a choice (supabase/migrations/
 * 20261201_ship_together.sql): 'ready'; 'missing' only when the database
 * says the column isn't there (before the migration); 'error' for any other
 * failure (a timeout, PostgREST down), which says nothing about the column.
 * Server only.
 */
export type ShipTogetherColumn = "ready" | "missing" | "error";

export async function shipTogetherColumn(admin: Admin): Promise<ShipTogetherColumn> {
  try {
    const { error } = await admin.from("orders").select("return_ship_mode").limit(1);
    if (!error) return "ready";
    if (isMissingColumnError(error, "return_ship_mode")) return "missing";
    console.error("Ship-together check failed:", error.message);
    return "error";
  } catch (err) {
    console.error("Ship-together check failed:", err);
    return "error";
  }
}

/**
 * Whether the order builder offers "Everything together"
 * (components/order-builder/builder.tsx): only when the column is ready. A
 * failed check just leaves the choice out of the page (the customer pays per
 * tier, as before). The checkout itself uses shipTogetherColumn, which tells
 * a missing column from a failed read. Server only.
 */
export async function shipTogetherReady(admin: Admin): Promise<boolean> {
  return (await shipTogetherColumn(admin)) === "ready";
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
