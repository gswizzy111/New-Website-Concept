import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminSession } from "@/lib/admin-auth";
import { cardGate, gateFacts, type GateCard } from "@/lib/work-gates";
import { DNG_NO_STEP_TEXT, isDngCard } from "@/lib/intake/no-work";

const Body = z.object({ action: z.enum(["start_cleaning", "start_slab_opening", "undo_cleaning", "undo_slab_opening"]) });

/**
 * Start cleaning or slab opening on one card. Refused unless every required
 * signature is in place (lib/work-gates.ts); the time is the server's.
 * A start pressed by mistake can be undone: the card goes back to how it was
 * (active, unless the other work has started) and the undo is logged. A DO
 * NOT WORK / DNG card is never started (409 DNG_NO_STEP_TEXT).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession();
  if (session?.role !== "admin") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { id } = await params;
  const admin = createAdminClient();
  const { data: card } = await admin.from("cards").select("*").eq("id", id).single();
  if (!card) return Response.json({ error: "Card not found" }, { status: 404 });

  if (parsed.data.action === "undo_cleaning" || parsed.data.action === "undo_slab_opening") {
    const cleaning = parsed.data.action === "undo_cleaning";
    const column = cleaning ? "cleaning_started_at" : "slab_opening_started_at";
    const byColumn = cleaning ? "cleaning_started_by" : "slab_opening_started_by";
    const startedAt: string | null = card[column];
    if (!startedAt) return Response.json({ error: `${cleaning ? "Cleaning" : "Slab opening"} hasn't been started on this card.` }, { status: 409 });
    if (card.status === "refunded") return Response.json({ error: "This card was refunded." }, { status: 409 });
    const otherStarted = cleaning ? card.slab_opening_started_at : card.cleaning_started_at;
    const { data: undone, error } = await admin.from("cards")
      .update({ [column]: null, [byColumn]: null, ...(otherStarted ? {} : { status: "active" }) })
      .eq("id", id)
      .eq(column, startedAt)
      .select("id");
    if (error) return Response.json({ error: error.message }, { status: 500 });
    if (!undone?.length) return Response.json({ error: "This card changed in the meantime. Refresh the page and try again." }, { status: 409 });
    await admin.from("order_events").insert({
      order_id: card.order_id,
      event_type: cleaning ? "cleaning_undone" : "slab_opening_undone",
      description: `${cleaning ? "Cleaning" : "Slab opening"} start undone on ${card.card_name} by ${session.username} (it was started ${startedAt}${card[byColumn] ? ` by ${card[byColumn]}` : ""})`,
      is_customer_visible: false,
      created_by: session.username,
    });
    return Response.json({ ok: true });
  }

  // DO NOT WORK / DNG: nothing is started on it (an undo above still works)
  if (isDngCard(card)) return Response.json({ error: DNG_NO_STEP_TEXT }, { status: 409 });
  const gate = cardGate(card as GateCard, await gateFacts(admin, card.order_id));
  const cleaning = parsed.data.action === "start_cleaning";
  if (cleaning ? !gate.canStartCleaning : !gate.canStartSlab) {
    const why = gate.missing.length ? `Missing: ${gate.missing.join(", ")}.` : "Already started or not available for this card.";
    return Response.json({ error: `Can't start ${cleaning ? "cleaning" : "slab opening"}. ${why}` }, { status: 409 });
  }
  const now = new Date().toISOString();
  const column = cleaning ? "cleaning_started_at" : "slab_opening_started_at";
  const { error } = await admin.from("cards")
    .update({ [column]: now, [cleaning ? "cleaning_started_by" : "slab_opening_started_by"]: session.username, status: "in_progress" })
    .eq("id", id)
    .is(column, null);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  await admin.from("order_events").insert({
    order_id: card.order_id,
    event_type: cleaning ? "cleaning_started" : "slab_opening_started",
    description: `${cleaning ? "Cleaning" : "Slab opening"} started on ${card.card_name} by ${session.username}`,
    is_customer_visible: false,
    created_by: session.username,
  });
  return Response.json({ ok: true, at: now });
}
