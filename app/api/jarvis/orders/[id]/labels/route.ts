import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { mayCheckIn } from "@/lib/jarvis";
import { getLabelSettings, loadLabelBags } from "@/lib/intake/labels/data";
import { labelResponse } from "@/lib/intake/labels/respond";

/**
 * The baggy labels Jarvis prints after checking cards in. Bearer key, see
 * lib/jarvis.ts.
 *
 * GET ?bags=<id>,<id>[&stock=4x6] → PDF, one page per bag of the order.
 * POST { bagIds } → records that they printed (tier_bags.label_printed_at), as
 * /api/admin/intake/labels/printed does.
 */

const Bags = z.array(z.string().uuid()).min(1).max(100);

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  if (!mayCheckIn(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const ids = Bags.safeParse((new URL(request.url).searchParams.get("bags") ?? "").split(","));
  if (!z.string().uuid().safeParse(id).success || !ids.success) return Response.json({ error: "Unknown bags." }, { status: 400 });
  const admin = createAdminClient();
  const [{ bags, error }, settings] = await Promise.all([loadLabelBags(admin, { orderId: id }), getLabelSettings(admin)]);
  if (error) return Response.json({ error }, { status: 500 });
  const asked = bags.filter((b) => b.cards.length && ids.data.includes(b.id));
  if (!asked.length) return Response.json({ error: "This order has no cards in bags yet." }, { status: 404 });
  return labelResponse(request, asked, settings, asked[0].orderNumber || "order");
}

export async function POST(request: Request, { params }: Ctx) {
  if (!mayCheckIn(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = z.object({ bagIds: Bags }).safeParse(await request.json().catch(() => null));
  if (!z.string().uuid().safeParse(id).success || !body.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { error } = await createAdminClient().from("tier_bags").update({ label_printed_at: new Date().toISOString() })
    .eq("order_id", id).in("id", body.data.bagIds);
  return error ? Response.json({ error: error.message }, { status: 500 }) : Response.json({ ok: true });
}
