import type { SupabaseClient } from "@supabase/supabase-js";
import { withBy } from "@/lib/event-by";

/**
 * Staff-only order history lines for card changes that wrote none before
 * (owner, Dec 2 2026: "for when people are updating cards logging them etc..
 * like any touchable information it says which admin did this"): a card
 * marked done or un-marked, a receiving photo added, replaced or removed.
 * Each names the admin in its text and in `created_by`. Moves are not here:
 * card_moves already records each one with its `by`.
 */

/** A card as a history line names it: "CD-2549-03 (Charizard)", else the name or the Card ID. */
export function cardWords(c: { card_code?: string | null; card_name?: string | null }): string {
  const code = c.card_code?.trim();
  const name = c.card_name?.trim();
  if (code && name) return `${code} (${name})`;
  return code || name || "a card";
}

/** "Marked done by gavin: CD-2549-03 (Charizard), CD-2549-04 (Pikachu)" (at most 20 named, then "and N more"). */
export function cardsLine(head: string, by: string | null, cards: readonly { card_code?: string | null; card_name?: string | null }[]): string {
  const named = cards.slice(0, 20).map(cardWords);
  const more = cards.length > named.length ? `, and ${cards.length - named.length} more` : "";
  return withBy(`${head}: ${named.join(", ")}${more}`, by);
}

export const CARDS_DONE_EVENT = "cards_done";
export const CARD_UNDONE_EVENT = "card_undone";
export const RECEIVING_PHOTO_EVENT = "receiving_photo";

export type CardHistoryLine = {
  orderId: string;
  eventType: string;
  description: string;
  by: string | null;
  metadata?: Record<string, unknown>;
};

/** Writes the lines (staff only, `created_by` = by). Never throws: false when they couldn't be saved (logged). */
export async function logCardLines(admin: SupabaseClient, lines: readonly CardHistoryLine[]): Promise<boolean> {
  if (!lines.length) return true;
  try {
    const { error } = await admin.from("order_events").insert(lines.map((l) => ({
      order_id: l.orderId,
      event_type: l.eventType,
      description: l.description,
      metadata: { ...(l.metadata ?? {}), by: l.by },
      is_customer_visible: false,
      created_by: l.by,
    })));
    if (!error) return true;
    console.error("[card history] line not saved:", error.message);
  } catch (e) {
    console.error("[card history] line not saved:", e instanceof Error ? e.message : e);
  }
  return false;
}

/** One "Marked done" line per order for the cards a request newly marked done. */
export function doneLines(
  cards: readonly { id: string; order_id: string; card_code?: string | null; card_name?: string | null }[],
  by: string | null,
): CardHistoryLine[] {
  const perOrder = new Map<string, typeof cards[number][]>();
  for (const c of cards) perOrder.set(c.order_id, [...(perOrder.get(c.order_id) ?? []), c]);
  return [...perOrder].map(([orderId, list]) => ({
    orderId,
    eventType: CARDS_DONE_EVENT,
    description: cardsLine("Marked done", by, list),
    by,
    metadata: { card_ids: list.map((c) => c.id) },
  }));
}
