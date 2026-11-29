import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminSession } from "@/lib/admin-auth";
import { DNG_ORDER_TIER_TEXT, ORDER_TIER_CHANGE_TIERS, changeOrderTier, tierChangeResponse } from "@/lib/intake/retier";

/**
 * Switch an order's tier (e.g. a prep order to a restoration). Price and
 * payment are left as they are. Cards with no tier of their own follow the
 * order, and so do cards carrying the old order tier or a prep tier; cards
 * given their own different tier keep it.
 *
 * PATCH { tier, confirmMove?: boolean }
 * -> 200 { ok: true }                       no card that follows is in a bag of another tier (as before)
 * -> 409 { moveNeeded: true, plan, error }  some are: nothing written; send again with confirmMove: true
 * -> 200 { ok: true, moves: MoveResult[] }  with confirmMove: they moved into the order's bag for the new
 *                                           tier, then the tier was saved (moves: [] when nothing was left to move)
 * -> 409 { error }                          refused: a card that would move is done, the order is closed
 * -> 400 Invalid tier, 401, 404, 500
 * The rules: lib/intake/retier.ts (MovePlan, MoveResult in lib/intake/retier-plan.ts).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession();
  if (session?.role !== "admin") return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = ((await req.json().catch(() => null)) ?? {}) as { tier?: unknown; confirmMove?: unknown };
  const tier = typeof body.tier === "string" ? body.tier : "";
  if (tier === "dng") return Response.json({ error: DNG_ORDER_TIER_TEXT }, { status: 400 });
  if (!ORDER_TIER_CHANGE_TIERS.includes(tier)) {
    return Response.json({ error: "Invalid tier" }, { status: 400 });
  }

  const result = await changeOrderTier(createAdminClient(), {
    orderId: id,
    tier,
    confirmMove: body.confirmMove === true,
    by: session.username ?? null,
  });
  return tierChangeResponse(result);
}
