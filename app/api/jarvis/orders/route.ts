import { createAdminClient } from "@/lib/supabase/admin";
import { isJarvis, mayCheckIn } from "@/lib/jarvis";
import { currentOrders, ordersToCheckIn } from "@/lib/jarvis-check-in";

/**
 * GET → the orders Jarvis can match a package to (OrdersToCheckIn): names,
 * order numbers and card names only. Bearer key, see lib/jarvis.ts.
 * GET ?list=current → { orders: CurrentOrder[] }, every order that isn't back
 * with its owner yet, to pull one up. The owner's own Jarvis only.
 */
export async function GET(request: Request) {
  const current = new URL(request.url).searchParams.get("list") === "current";
  if (!(current ? isJarvis(request) : mayCheckIn(request))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const admin = createAdminClient();
  return Response.json(current ? { orders: await currentOrders(admin) } : await ordersToCheckIn(admin), { headers: { "Cache-Control": "private, no-store" } });
}
