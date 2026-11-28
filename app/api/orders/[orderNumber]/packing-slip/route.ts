import { createAdminClient } from "@/lib/supabase/admin";
import { isSlipSize, slipFileName } from "@/lib/packing-slip/layout";
import { loadPackingSlip, packingSlipPdf } from "@/lib/packing-slip/server";
import { verifyPackingSlipToken } from "@/lib/packing-slip/token";

/**
 * The customer's packing slip (lib/packing-slip): a one-page PDF with the
 * order number, their name, the cards and the order's QR, to put inside the
 * package they send. Opened from the order confirmation email's "Print your
 * packing slip" or the customer's order page, both with the order's signed
 * token (?token=); &size=4x6 lays it out for a 4 x 6 label printer.
 *
 * The token is checked before anything is read, so a wrong or missing one
 * (or another order's) is the same 404 as an order that doesn't exist: the
 * link only ever shows the one order it was made for.
 */

const HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };
const notFound = () => new Response("Not found", { status: 404, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });

export async function GET(request: Request, { params }: { params: Promise<{ orderNumber: string }> }) {
  const { orderNumber } = await params;
  const url = new URL(request.url);
  if (!verifyPackingSlipToken(orderNumber, url.searchParams.get("token"))) return notFound();
  const asked = url.searchParams.get("size");
  const size = isSlipSize(asked) ? asked : "letter";
  try {
    const slip = await loadPackingSlip(createAdminClient(), { orderNumber });
    if (!slip) return notFound();
    const bytes = await packingSlipPdf(slip, size);
    return new Response(Buffer.from(bytes), {
      headers: {
        ...HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${slipFileName(slip.orderNumber)}"`,
      },
    });
  } catch (err) {
    console.error(`Packing slip for ${orderNumber} failed:`, err instanceof Error ? err.message : err);
    return new Response("We couldn't make your packing slip just now. Please try again in a moment.", {
      status: 500,
      headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}
