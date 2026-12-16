import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { mayCheckIn } from "@/lib/jarvis";
import { checkInForJarvis, jarvisCheckIn } from "@/lib/jarvis-check-in";

/**
 * Jarvis checks in the cards of an order that came (lib/jarvis-check-in.ts).
 * Bearer key, see lib/jarvis.ts.
 *
 * GET ?cards=all | <cards.id>,<cards.id> → what would be checked in, and what
 * isn't there (JarvisCheckIn). Reads only.
 * POST { cards: "all" | ids, seen } → JarvisCheckedIn (the bags to label), only
 * while `seen` still matches what GET said; else 409 and nothing changes.
 */

const Cards = z.union([z.literal("all"), z.array(z.string().uuid()).min(1).max(500)]);
const Body = z.object({ cards: Cards, seen: z.string().max(40_000) });

type Ctx = { params: Promise<{ id: string }> };

async function open(request: Request, params: Ctx["params"]): Promise<{ id: string } | { response: Response }> {
  if (!mayCheckIn(request)) return { response: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return { response: Response.json({ error: "Order not found" }, { status: 404 }) };
  return { id };
}

const answer = (r: { ok: true } | { ok: false; status: number; error: string }) =>
  r.ok ? Response.json(r, { headers: { "Cache-Control": "private, no-store" } }) : Response.json({ error: r.error }, { status: r.status });

export async function GET(request: Request, { params }: Ctx) {
  const o = await open(request, params);
  if ("response" in o) return o.response;
  const asked = new URL(request.url).searchParams.get("cards") ?? "";
  const cards = Cards.safeParse(asked === "all" ? asked : asked.split(","));
  if (!cards.success) return Response.json({ error: "Which cards came?" }, { status: 400 });
  return answer(await jarvisCheckIn(createAdminClient(), o.id, cards.data));
}

export async function POST(request: Request, { params }: Ctx) {
  const o = await open(request, params);
  if ("response" in o) return o.response;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  return answer(await checkInForJarvis(createAdminClient(), { orderId: o.id, cardIds: body.data.cards, seen: body.data.seen }));
}
