import { createAdminClient } from "@/lib/supabase/admin";
import { searchCards } from "@/lib/intake/tracking/resolve";
import { resultResponse, trackAdmin } from "@/lib/intake/tracking/http";

export const dynamic = "force-dynamic";

/**
 * GET ?q=<Card ID, Bag ID, order number, show drop-off number, phone, card name / set /
 *   number or customer name> (2+ characters)
 *   → 200 SearchResponse { query, cards: TrackCardSummary[] (at most 30; cards still to do
 *     first, then by due date), truncated, close (spelled a little differently, when
 *     fewer than 5 cards are found) }; 400 { error }
 * Cards that went through Receiving (a Card ID), plus cards of orders in the shop not
 * checked in yet (searchCards in lib/intake/tracking/resolve.ts).
 */
export async function GET(request: Request) {
  const admin = await trackAdmin();
  if ("response" in admin) return admin.response;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  return resultResponse(await searchCards(createAdminClient(), q));
}
