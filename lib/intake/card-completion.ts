import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { currentStageOf, refreshBagCompletionForCard } from "@/lib/intake/stages";
import { completeOrderIfAllDone, type OrderAutoComplete } from "@/lib/intake/order-autocomplete";
import { returnCardsToBags } from "@/lib/intake/tracking/bag-places";
import { noWorkText } from "@/lib/intake/stage-plan";
import type { TrackBagPlace } from "@/lib/intake/tracking/types";
import { CARD_UNDONE_EVENT, cardsLine, doneLines, logCardLines } from "@/lib/intake/card-history";

export type ToggleCardResult =
  | { ok: true; completed: boolean; already?: true; orderCompletion?: OrderAutoComplete; bagPlaces?: TrackBagPlace[]; unbinned?: TrackBagPlace[] }
  | { ok: false; status: number; error: string };

/**
 * The order page's Done toggle (POST /api/admin/cards/[id]/complete), moved
 * here so it can be tested: flips cards.completed (and completed_at) and
 * refreshes the card's tier bag. When the card was just marked done it ends
 * like every other Done (done flow, Nov 25 2026): the card goes back in its
 * bag, out of any holder or desk (returnCardsToBags: location null, the slot
 * frees up, a card_moves 'done' row; `bagPlaces` says where the bag is), and
 * the order completes if it was the last card (completeOrderIfAllDone;
 * `orderCompletion` is its result). Un-doing a card never changes the
 * order's status or the card's place; its bag reopens, and a bag in the
 * Ready to ship bin goes back in the Open bags box (`unbinned`: "Take
 * REYES's bag out of the Ready to ship bin"). A refunded card is never marked
 * done (owner, Nov 29 2026: the order page shows "Refunded" in place of its
 * toggle): 409 REFUNDED_NO_STEP_TEXT, nothing written; nor is a DO NOT WORK /
 * DNG card (409 DNG_NO_STEP_TEXT: it isn't worked on). Admin access is
 * checked by the route. `onlyDone` (Jarvis, lib/jarvis.ts): only ever marks
 * done; a card that is done already is left as it is (`already: true`,
 * nothing written).
 */
export async function toggleCardCompletion(admin: SupabaseClient, input: { cardId: string; by: string | null; onlyDone?: true }): Promise<ToggleCardResult> {
  const id = input.cardId;

  // Read current value
  const { data: card, error: fetchErr } = await admin
    .from("cards")
    .select("completed, order_id, current_round, status, tier, card_name, card_code")
    .eq("id", id)
    .single();

  if (fetchErr || !card) {
    console.error("[card complete] fetch error:", fetchErr);
    return { ok: false, status: fetchErr ? 500 : 404, error: fetchErr?.message ?? "Card not found" };
  }

  if (input.onlyDone && card.completed) return { ok: true, completed: true, already: true };

  const newState = !card.completed;
  // Refunded or DO NOT WORK / DNG: not worked on, so never marked done (a page from before still shows the toggle)
  const noWork = newState ? noWorkText(card) : null;
  if (noWork) return { ok: false, status: 409, error: noWork };

  // Update and read back the actual persisted value
  const { data: updated, error: updateErr } = await admin
    .from("cards")
    .update({ completed: newState, completed_at: newState ? new Date().toISOString() : null })
    .eq("id", id)
    .select("completed")
    .single();

  if (updateErr || !updated) {
    console.error("[card complete] update error:", updateErr);
    return { ok: false, status: 500, error: updateErr?.message ?? "Update failed" };
  }

  // Who marked it done or un-marked it (staff only; never fails the toggle)
  if (card.order_id && updated.completed !== card.completed) {
    const named = { id, order_id: card.order_id as string, card_name: card.card_name as string | null, card_code: card.card_code as string | null };
    await logCardLines(admin, updated.completed
      ? doneLines([named], input.by)
      : [{ orderId: named.order_id, eventType: CARD_UNDONE_EVENT, description: cardsLine("Done un-marked", input.by, [named]), by: input.by, metadata: { card_ids: [id] } }]);
  }

  // Its tier bag completes or reopens with it (reopened: out of the Ready to ship bin)
  const { unbinned } = await refreshBagCompletionForCard(id, admin, input.by);

  if (updated.completed === true && card.order_id) {
    const orderId = card.order_id as string;
    // Back in its bag, out of any holder or desk (as the Scan page, Desk and step picker Done)
    const stageBefore = await currentStageOf(admin, { orderId, cardId: id, round: (card.current_round as number | null) ?? null });
    const home = await returnCardsToBags(admin, { cards: [{ id, stageBefore }], by: input.by });
    // The order's last card: the order becomes Completed (once; never undone here)
    const orderCompletion = await completeOrderIfAllDone(admin, orderId, input.by);
    if (!home.ok) return { ok: false, status: home.status, error: `Marked done, but not put back in the bag: ${home.error}` };
    return { ok: true, completed: true, orderCompletion, ...(home.bags.length ? { bagPlaces: home.bags } : {}) };
  }
  return { ok: true, completed: updated.completed as boolean, ...(unbinned.length ? { unbinned } : {}) };
}
