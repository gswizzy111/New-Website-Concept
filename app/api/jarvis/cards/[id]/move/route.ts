import { createAdminClient } from "@/lib/supabase/admin";
import { bagSentences } from "@/lib/intake/tracking/bag-home";
import { assignCards, releaseCards } from "@/lib/intake/tracking/moves";
import { isJarvis, JARVIS_ACTOR, JARVIS_BAG, jarvisMove } from "@/lib/jarvis";

/**
 * Jarvis moves one card (lib/jarvis.ts).
 * GET ?to=<place code | BAG> → what the card is and what the move would do
 * (JarvisMove); writes nothing. POST { to, seen } → the Scan page's move (or
 * Take out, for BAG), with the same rules, history, step and emails. `seen` is
 * what the GET answered and the owner heard before saying yes: if anything has
 * changed since, 409 and nothing is written.
 */
type Ctx = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refuse = (error: string, status: number) => Response.json({ error }, { status });

export async function GET(request: Request, { params }: Ctx) {
  if (!isJarvis(request)) return refuse("Unauthorized", 401);
  const { id } = await params;
  const to = new URL(request.url).searchParams.get("to")?.trim();
  if (!UUID.test(id)) return refuse("Card not found", 404);
  if (!to) return refuse("Say where the card goes.", 400);
  const move = await jarvisMove(createAdminClient(), id, to);
  if (!move.ok) return refuse(move.error, move.status);
  const { ok: _ok, ...body } = move;
  void _ok;
  return Response.json(body);
}

export async function POST(request: Request, { params }: Ctx) {
  if (!isJarvis(request)) return refuse("Unauthorized", 401);
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { to?: unknown; seen?: unknown } | null;
  if (!UUID.test(id)) return refuse("Card not found", 404);
  if (typeof body?.to !== "string" || !body.to.trim()) return refuse("Say where the card goes.", 400);

  const admin = createAdminClient();
  const now = await jarvisMove(admin, id, body.to);
  if (!now.ok) return refuse(now.error, now.status);
  if (now.already) return Response.json({ moved: false, already: true });
  if (now.blocked) return refuse(now.blocked, 409);
  if (body.seen !== now.seen) return refuse("Something changed since you were asked. Nothing was moved.", 409);

  const common = { cardIds: [id], by: JARVIS_ACTOR };
  const result = now.to === null && body.to.trim().toUpperCase() === JARVIS_BAG
    ? await releaseCards(admin, common)
    : await assignCards(admin, { ...common, locationCode: body.to });
  if (!result.ok) return refuse(result.error, result.status);
  const card = result.results.find((r) => r.cardId === id);
  if (!card?.ok) return refuse(card?.message ?? "Nothing was moved.", 409);
  const notes = [
    ...(result.orderStarts ?? []).map((s) => s.message),
    bagSentences(result.bags ?? [], 0),
  ].filter(Boolean);
  return Response.json({
    moved: card.changed,
    ...(card.changed ? {} : { already: true }),
    emailed: result.emailedOrders.length > 0 || (result.orderStarts ?? []).some((s) => s.emailed),
    ...(notes.length ? { message: notes.join(" ") } : {}),
  });
}
