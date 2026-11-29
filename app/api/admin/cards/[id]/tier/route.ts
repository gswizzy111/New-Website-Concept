import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminSession } from "@/lib/admin-auth";
import { TIER_CHANGE_TIERS, changeCardTier, tierChangeResponse } from "@/lib/intake/retier";

/**
 * Switch one card's tier (e.g. one card on a prep order to a restoration).
 * Price and payment are left as they are, and the customer isn't emailed.
 * TIER_CHANGE_TIERS (lib/intake/retier.ts) includes DO NOT WORK / DNG ('dng',
 * staff only, $0): switching to or from it moves no money either, and a
 * bagged card moves into the order's DNG bag (X), or out of it, after the
 * same confirm as any tier.
 *
 * PATCH { tier, confirmMove?: boolean }
 * -> 200 { ok: true }                       the card isn't in a bag of another tier (as before)
 * -> 409 { moveNeeded: true, plan, error }  it is: nothing written; send again with confirmMove: true
 * -> 200 { ok: true, moves: MoveResult[] }  with confirmMove: moved into the order's bag for the new tier
 *                                           (moves: [] when nothing was left to move)
 * -> 409 { error }                          refused: the card is done or refunded, the order is closed
 * -> 400 Invalid tier, 401, 404, 500
 * The rules: lib/intake/retier.ts (MovePlan, MoveResult in lib/intake/retier-plan.ts).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession();
  if (session?.role !== "admin") return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = ((await req.json().catch(() => null)) ?? {}) as { tier?: unknown; confirmMove?: unknown };
  const tier = typeof body.tier === "string" ? body.tier : "";
  if (!TIER_CHANGE_TIERS.includes(tier)) {
    return Response.json({ error: "Invalid tier" }, { status: 400 });
  }

  const result = await changeCardTier(createAdminClient(), {
    cardId: id,
    tier,
    confirmMove: body.confirmMove === true,
    by: session.username ?? null,
  });
  return tierChangeResponse(result);
}
