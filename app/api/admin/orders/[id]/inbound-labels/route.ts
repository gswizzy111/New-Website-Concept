import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminSession, isAdmin } from "@/lib/admin-auth";
import { buyExtraInboundLabel, clearUnfinishedClaim } from "@/lib/inbound-labels/server";
import { extraLabelPath } from "@/lib/inbound-labels/rules";
import { siteUrl } from "@/lib/site-url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Buy another label to send cards in" (admin order page): one more prepaid
 * inbound label for this order, claimed before it's bought so a double tap
 * never buys two (lib/inbound-labels/server.ts).
 *
 *   POST  { requestId, note? }  -> { ok, label, number, repeated, emailed, emailError, saveError, link }
 *   PATCH { labelId, action: "not_bought" } -> clears a purchase that never finished, once staff
 *                                              checked Shippo and no label was bought
 *
 * Refusals: { error, notSetUp? (the migration isn't applied: 503), inProgress? }.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Order not found." }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { requestId?: unknown; note?: unknown } | null;
  const by = (await getAdminSession())?.username ?? null;

  const result = await buyExtraInboundLabel(createAdminClient(), { orderId: id, requestId: body?.requestId, note: body?.note, by });
  if (!result.ok) {
    const { status, ok: _ok, ...rest } = result;
    void _ok;
    return Response.json(rest, { status });
  }
  // The permanent link (re-signs Shippo's link when it expires); Shippo's own when the row wasn't saved
  const link = result.saveError ? result.label.label_url : `${siteUrl()}${extraLabelPath(result.label.id)}`;
  return Response.json({ ...result, link });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { labelId?: unknown; action?: unknown } | null;
  if (!UUID.test(id) || typeof body?.labelId !== "string" || !UUID.test(body.labelId)) {
    return Response.json({ error: "Label not found." }, { status: 404 });
  }
  if (body.action !== "not_bought") return Response.json({ error: "Unknown action." }, { status: 400 });
  const by = (await getAdminSession())?.username ?? null;
  const result = await clearUnfinishedClaim(createAdminClient(), { orderId: id, labelId: body.labelId, by });
  if (!result.ok) {
    const { status, ok: _ok, ...rest } = result;
    void _ok;
    return Response.json(rest, { status });
  }
  return Response.json({ ok: true });
}
