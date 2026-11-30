import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { loadClaimData } from "@/lib/claim-documents/load";
import { buildClaimDoc, claimFilename } from "@/lib/claim-documents/model";
import { renderClaimPdf } from "@/lib/claim-documents/pdf";

// Claim documents (the order page's "📄 Claim documents"): one PDF with
// everything on record for a shipping claim (USPS insurance asks for the
// receipt, the card payment, a statement of value and the online
// transaction). Read-only: it writes nothing anywhere. Stripe and the photos
// can take a few seconds.
export const maxDuration = 60;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  try {
    const data = await loadClaimData(createAdminClient(), id);
    if (!data) return Response.json({ error: "Order not found" }, { status: 404 });
    const bytes = await renderClaimPdf(buildClaimDoc(data));
    return new Response(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${claimFilename(data.order.order_number)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    console.error("[claim documents]", id, e instanceof Error ? e.message : e);
    return Response.json({ error: "The claim documents couldn't be made. Try again in a minute." }, { status: 500 });
  }
}
