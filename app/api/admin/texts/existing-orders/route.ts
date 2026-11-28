import { isAdmin } from "@/lib/admin-auth";
import { PREVIEW_MODE, PREVIEW_MESSAGE } from "@/lib/preview";
import { smsConfigured } from "@/lib/sms/config";
import { countExistingOrdersForTexts, startTextsForExistingOrders } from "@/lib/sms/existing-orders";

/**
 * Admin > Texts, "Start text updates for orders already in the shop"
 * (lib/sms/existing-orders.ts). GET: how many orders it would cover now.
 * POST { confirm: true }: gives each one its consent record, which queues
 * one intro text per order. Running it again finds 0 orders. Only once
 * Telnyx is set up, so the intro texts don't sit and expire.
 */
export async function GET() {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const result = await countExistingOrdersForTexts();
  if (result.error) return Response.json({ error: `Couldn't count the orders: ${result.error}` }, { status: 500 });
  return Response.json(result);
}

export async function POST(request: Request) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (PREVIEW_MODE) return Response.json({ error: PREVIEW_MESSAGE }, { status: 503 });
  const body = (await request.json().catch(() => ({}))) as { confirm?: unknown };
  if (body.confirm !== true) return Response.json({ error: "Confirm first." }, { status: 400 });
  if (!smsConfigured()) {
    return Response.json({ error: "Texts aren't set up yet (see Setup above), so nothing was started." }, { status: 409 });
  }
  const result = await startTextsForExistingOrders();
  if (result.notSetUp) {
    return Response.json({ error: "The text tables aren't in the database yet (migration 20261128_sms_texts.sql), so nothing was started." }, { status: 409 });
  }
  if (result.error) return Response.json({ error: result.error, started: result.started }, { status: 500 });
  return Response.json({ ok: true, started: result.started });
}
