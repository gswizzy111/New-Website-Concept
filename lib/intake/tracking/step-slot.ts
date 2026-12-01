import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks } from "@/lib/intake/tracking/context";
import { LOCATION_REF_COLUMNS, leavesSlotOnStep, locationRef } from "@/lib/intake/tracking/places";
import type { LocationRef, LocationRow, StepRelease } from "@/lib/intake/tracking/types";

/**
 * A step changed by hand leaves the slot of another step (owner, Dec 1 2026:
 * "if I press change step, it moves from its original step and goes to that.
 * like if It is in slab crack #1 and then i manually move it to humidity
 * press, it moves away from slab crack #1"), server only. Every hand step
 * change runs through here: the stages route (advanceCards: the Scan page's
 * "Change step", the card, bag and Completed pages' step picker, the Bags
 * board) and the order page's step buttons (setCardStage). Same pattern as
 * the Done's returnCardsToBags (bag-places.ts):
 *
 *  1. readCardSpots, BEFORE the step is written: where each card is.
 *  2. leaveOtherStations, after: a card in a work-station slot (kind
 *     'station') whose stage isn't its new step is taken out (location null,
 *     "out, in hand", the state Take out leaves), only while it is still in
 *     that slot (a card another phone moved meanwhile is left alone), and a
 *     card_moves 'release' row is written right after (step before and
 *     after, by, scanner_id when the request has one). A desk, CRACKED AND
 *     WAITING, BOOK DRYING, any other place, a slot at that step, or no
 *     place (its bag): nothing moves (leavesSlotOnStep).
 * Safe to run twice: a card already out is in no slot, so nothing is written.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A card and the place it was read in (null: no place, i.e. in its bag). */
export type CardSpot = { id: string; orderId: string; bagId: string | null; code: string | null; place: LocationRef | null };

/** Where the cards are now, with their place (read before the step is written). Throws on a failed read. */
export async function readCardSpots(admin: SupabaseClient, cardIds: readonly string[]): Promise<CardSpot[]> {
  const ids = [...new Set(cardIds)].filter((id) => UUID.test(id));
  if (!ids.length) return [];
  type Row = { id: string; order_id: string; bag_id: string | null; card_code: string | null; location_id: string | null };
  const rows = (await Promise.all(chunks(ids).map(async (part) => {
    const { data, error } = await admin.from("cards").select("id, order_id, bag_id, card_code, location_id").in("id", part);
    if (error) throw new Error(error.message);
    return (data ?? []) as Row[];
  }))).flat();
  const placeIds = [...new Set(rows.map((r) => r.location_id).filter((id): id is string => !!id))];
  const places = (await Promise.all(chunks(placeIds).map(async (part) => {
    const { data, error } = await admin.from("locations").select(LOCATION_REF_COLUMNS).in("id", part);
    if (error) throw new Error(error.message);
    return (data ?? []) as Pick<LocationRow, "id" | "code" | "name" | "kind" | "station" | "serial" | "stage">[];
  }))).flat();
  const byId = new Map(places.map((p) => [p.id, locationRef(p)]));
  return rows.map((r) => ({
    id: r.id,
    orderId: r.order_id,
    bagId: r.bag_id ?? null,
    code: r.card_code ?? null,
    // A place no longer listed: somewhere that isn't a slot (left alone)
    place: r.location_id ? byId.get(r.location_id) ?? null : null,
  }));
}

export type StepLeaveResult =
  | { ok: true; released: StepRelease[]; freed: LocationRef[] }
  | { ok: false; status: number; error: string };

/**
 * After the step is written: the `cards` (each with its step before and its
 * new step) sitting in a slot of another step (`spots`, from readCardSpots)
 * come out of it, each group's 'release' card_moves rows right after its
 * move (a failed write stops there and answers it: never a silent unlogged
 * move). `released`: the cards taken out and the slot each left; `freed`:
 * those slots now empty (best effort).
 */
export async function leaveOtherStations(
  admin: SupabaseClient,
  input: {
    spots: readonly CardSpot[];
    cards: readonly { id: string; stageBefore: string | null; stageAfter: string }[];
    by: string | null;
    scannerId?: string | null;
  },
): Promise<StepLeaveResult> {
  const spotOf = new Map(input.spots.map((s) => [s.id, s]));
  const stepOf = new Map(input.cards.map((c) => [c.id, c]));
  const leaving = new Map<string, { from: LocationRef; spots: CardSpot[] }>();
  for (const c of input.cards) {
    const spot = spotOf.get(c.id);
    if (!spot?.place || !leavesSlotOnStep(spot.place, c.stageAfter)) continue;
    const group = leaving.get(spot.place.id) ?? { from: spot.place, spots: [] };
    if (!group.spots.some((s) => s.id === spot.id)) group.spots.push(spot);
    leaving.set(spot.place.id, group);
  }
  if (!leaving.size) return { ok: true, released: [], freed: [] };

  const scannerId = input.scannerId && UUID.test(input.scannerId) ? input.scannerId : null;
  const released: StepRelease[] = [];
  for (const { from, spots } of leaving.values()) {
    for (const part of chunks(spots)) {
      // Only cards still in that slot: one another phone moved meanwhile is left where it is now
      const { data, error } = await admin.from("cards").update({ location_id: null, located_at: null })
        .in("id", part.map((s) => s.id)).eq("location_id", from.id).select("id");
      if (error) return { ok: false, status: 500, error: `Couldn't take the card out of ${from.name}. (${error.message})` };
      const moved = new Set((data ?? []).map((r) => r.id as string));
      const out = part.filter((s) => moved.has(s.id));
      if (!out.length) continue;
      const { error: logErr } = await admin.from("card_moves").insert(out.map((s) => ({
        card_id: s.id,
        order_id: s.orderId,
        bag_id: s.bagId,
        from_location_id: from.id,
        to_location_id: null,
        stage_before: stepOf.get(s.id)?.stageBefore ?? null,
        stage_after: stepOf.get(s.id)!.stageAfter,
        action: "release",
        by: input.by,
        session_id: null,
        // Only written when there is one (the column comes with the scanners update)
        ...(scannerId ? { scanner_id: scannerId } : {}),
      })));
      if (logErr) return { ok: false, status: 500, error: `Couldn't save the move out of ${from.name}. (${logErr.message})` };
      released.push(...out.map((s) => ({ cardId: s.id, code: s.code, from, stage: stepOf.get(s.id)!.stageAfter })));
    }
  }

  // Slots left empty (best effort: the moves are saved)
  let freed: LocationRef[] = [];
  const left = [...new Map(released.map((r) => [r.from.id, r.from])).values()];
  if (left.length) {
    try {
      const still = new Set<string>();
      for (const part of chunks(left.map((l) => l.id))) {
        const { data, error } = await admin.from("cards").select("location_id").in("location_id", part);
        if (error) throw new Error(error.message);
        for (const r of data ?? []) still.add(r.location_id as string);
      }
      freed = left.filter((l) => !still.has(l.id));
    } catch (e) {
      console.warn("[tracking] freed slots not read:", errText(e));
    }
  }
  return { ok: true, released, freed };
}
