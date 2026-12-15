import { createAdminClient } from "@/lib/supabase/admin";
import { toggleCardCompletion } from "@/lib/intake/card-completion";
import { isJarvis, JARVIS_ACTOR, jarvisCard } from "@/lib/jarvis";

/**
 * Jarvis marks one card done (lib/jarvis.ts).
 * GET → what the card is and what marking it done would do (JarvisCard);
 * writes nothing. POST { completesOrder } → the order page's Done, but it only
 * ever marks done, never un-marks. `completesOrder` is what the owner was told
 * before saying yes: if that has changed since, 409 and nothing is written,
 * because completing an order emails the customer.
 */
type Ctx = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function read(request: Request, { params }: Ctx) {
  if (!isJarvis(request)) return { refused: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  const { id } = await params;
  const admin = createAdminClient();
  try {
    const card = UUID.test(id) ? await jarvisCard(admin, id) : null;
    return card ? { id, admin, card } : { refused: Response.json({ error: "Card not found" }, { status: 404 }) };
  } catch (e) {
    console.error("[jarvis] couldn't read the card:", id, e instanceof Error ? e.message : e);
    return { refused: Response.json({ error: "Couldn't read the card. Nothing was changed." }, { status: 500 }) };
  }
}

export async function GET(request: Request, ctx: Ctx) {
  const r = await read(request, ctx);
  return r.refused ?? Response.json(r.card);
}

export async function POST(request: Request, ctx: Ctx) {
  const r = await read(request, ctx);
  if (r.refused) return r.refused;
  if (r.card.done) return Response.json({ done: true, already: true });

  const body = (await request.json().catch(() => null)) as { completesOrder?: unknown } | null;
  if (body?.completesOrder !== r.card.completesOrder) {
    return Response.json({ error: "The order changed since you were asked. Nothing was changed." }, { status: 409 });
  }

  const result = await toggleCardCompletion(r.admin, { cardId: r.id, by: JARVIS_ACTOR, onlyDone: true });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({
    done: true,
    ...(result.already ? { already: true } : {}),
    orderCompleted: result.orderCompletion?.completed === true,
    emailed: result.orderCompletion?.emailed === true,
    ...(result.orderCompletion?.message ? { message: result.orderCompletion.message } : {}),
  });
}
