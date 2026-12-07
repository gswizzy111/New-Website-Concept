import { createAdminClient } from "@/lib/supabase/admin";
import { adminName, UUID } from "@/app/api/admin/intake/orders/guard";
import { recordManualShipment } from "@/lib/intake/shipping/bag-shipments";
import { parseManualShipment } from "@/lib/intake/shipping/types";

/**
 * POST { carrier, trackingNumber, service?, together?, split? } →
 * ManualShipmentResponse (lib/intake/shipping/types.ts): "Enter tracking by
 * hand" for a bag (or several, one package) shipped with a label made
 * somewhere else. Saved as the bag's shipment and marked shipped at once
 * (the customer's email with that tracking; the order goes Shipped Back
 * only once every bag has gone). Refused (409) like buying its label: the
 * order's return label took the bag, the ship check fails, the bag already
 * has a label, or a 'together' order would be split without `split: true`.
 * The same tracking number again answers as Mark shipped's repeat.
 * Full admins only.
 */

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await adminName();
  if ("response" in who) return who.response;
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: "Bag not found" }, { status: 404, headers: noStore });

  const text = await req.text().catch(() => "");
  if (text.length > 10_000) return Response.json({ error: "Request too large." }, { status: 400, headers: noStore });
  let raw: unknown = null;
  try {
    raw = text.trim() ? JSON.parse(text) : null;
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400, headers: noStore });
  }
  const input = parseManualShipment(raw);
  if (!input.ok) return Response.json({ error: input.error }, { status: 400, headers: noStore });
  const split = !!raw && typeof raw === "object" && (raw as { split?: unknown }).split === true;

  const answer = await recordManualShipment(createAdminClient(), {
    bagId: id, by: who.by, carrier: input.carrier, trackingNumber: input.trackingNumber, service: input.service,
    together: input.together, split,
  });
  return Response.json(answer.body, { status: answer.status, headers: noStore });
}
