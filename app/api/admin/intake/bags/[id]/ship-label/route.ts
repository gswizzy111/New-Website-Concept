import { createAdminClient } from "@/lib/supabase/admin";
import { adminName, UUID } from "@/app/api/admin/intake/orders/guard";
import { buyBagLabel, loadPacking } from "@/lib/intake/shipping/bag-shipments";
import { parseReplace, parseTogether } from "@/lib/intake/shipping/types";

/**
 * The packing page's return label for ONE bag ("ship each bag when done").
 * Full admins only. Contract: lib/intake/INTERFACES.md "Packing" and
 * lib/intake/shipping/types.ts.
 *
 * GET [?rates=1] → PackingResponse: the bag's ship check, its shipment (or
 *   the order page's whole-order label), every package of the order, and
 *   with ?rates=1 the Shippo rates (the customer's paid service flagged).
 * POST { rateObjectId?, insuranceDeclaredValueCents?, retryStaleClaim?, replace? } →
 *   { shipment, existing, orderLabel, message }. Claims the bag first, so
 *   two taps buy one label; repeating answers the label already bought.
 *   Refused (409) when the ship check fails, the order already has a
 *   whole-order label, or a purchase is in progress / unfinished.
 *   `replace: { shipmentId, reason: came_back | lost | other, note? }`:
 *   "Buy another return label" (the package came back or was lost): the
 *   bag's current label (the one the page showed) is set aside as replaced,
 *   then a new one is bought the same way (a label for several bags: for
 *   every bag of its package again).
 *   `together: [bagId, ...]`: other bags of the same order to ship in the
 *   same package, ONE label for all ("Ship together with"); each must be done
 *   and have no label of its own, else 409 and nothing is bought. Every bag
 *   in the package then has that shipment. 409 `packagesReady: false` before
 *   supabase/migrations/20261201_ship_together.sql.
 *   `split: true`: staff chose to split. A 'together' order's label that
 *   leaves out a bag still to ship is refused without it (409 `splitNeeded`);
 *   a package released or set aside with nothing live is bought again for
 *   the same bags unless it is sent.
 */

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await adminName();
  if ("response" in who) return who.response;
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Bag not found" }, { status: 404, headers: noStore });
  const rates = new URL(req.url).searchParams.get("rates") === "1";
  const answer = await loadPacking(createAdminClient(), id, { rates });
  return Response.json(answer.body, { status: answer.status, headers: noStore });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await adminName();
  if ("response" in who) return who.response;
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Bag not found" }, { status: 404, headers: noStore });

  const text = await req.text().catch(() => "");
  let body: Record<string, unknown> = {};
  if (text.trim()) {
    if (text.length > 10_000) return Response.json({ error: "Request too large." }, { status: 400, headers: noStore });
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      body = parsed as Record<string, unknown>;
    } catch {
      return Response.json({ error: "The request wasn't valid JSON." }, { status: 400, headers: noStore });
    }
  }
  if (body.rateObjectId !== undefined && body.rateObjectId !== null && (typeof body.rateObjectId !== "string" || body.rateObjectId.length > 100)) {
    return Response.json({ error: "rateObjectId must be a Shippo rate id." }, { status: 400, headers: noStore });
  }

  let replace: { shipmentId: string; reason: "came_back" | "lost" | "other"; note: string | null } | null = null;
  if (body.replace !== undefined && body.replace !== null) {
    const parsed = parseReplace(body.replace, "shipmentId");
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400, headers: noStore });
    replace = { shipmentId: parsed.target, reason: parsed.reason, note: parsed.note };
  }

  const together = parseTogether(body.together);
  if (!together.ok) return Response.json({ error: together.error }, { status: 400, headers: noStore });

  const answer = await buyBagLabel(createAdminClient(), {
    bagId: id,
    together: together.bagIds,
    split: body.split === true,
    by: who.by,
    rateObjectId: (body.rateObjectId as string | null | undefined) ?? null,
    insuranceDeclaredValueCents: body.insuranceDeclaredValueCents,
    retryStaleClaim: body.retryStaleClaim === true,
    replace,
  });
  return Response.json(answer.body, { status: answer.status, headers: noStore });
}
