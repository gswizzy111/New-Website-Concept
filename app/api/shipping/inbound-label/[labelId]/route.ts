import { createAdminClient } from "@/lib/supabase/admin";
import { workingExtraLabelUrl } from "@/lib/inbound-labels/data";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The permanent link to an extra prepaid inbound label (an order's second,
// third... label, lib/inbound-labels), the same as /api/shipping/label/[orderId]
// is for the first: it sends the customer to the stored Shippo label while that
// still works, else asks Shippo for a freshly signed one. The label id is
// unguessable, like the Shippo link it stands in for.
export async function GET(_req: Request, { params }: { params: Promise<{ labelId: string }> }) {
  const { labelId } = await params;
  if (!UUID.test(labelId)) return new Response("Label not found", { status: 404 });

  const url = await workingExtraLabelUrl(createAdminClient(), labelId).catch((e) => {
    console.error("[inbound label link]", labelId, e);
    return null;
  });
  if (!url) {
    return new Response(
      "We couldn't find a shipping label for this order. Please reply to your order email and we'll send a new one.",
      { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  }
  return Response.redirect(url, 302);
}
