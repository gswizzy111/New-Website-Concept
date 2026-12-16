import { createAdminClient } from "@/lib/supabase/admin";
import { mayCheckIn } from "@/lib/jarvis";
import { ordersToCheckIn } from "@/lib/jarvis-check-in";

/**
 * GET → the orders Jarvis can match a package to (OrdersToCheckIn): names,
 * order numbers and card names only. Bearer key, see lib/jarvis.ts.
 */
export async function GET(request: Request) {
  if (!mayCheckIn(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(await ordersToCheckIn(createAdminClient()), { headers: { "Cache-Control": "private, no-store" } });
}
