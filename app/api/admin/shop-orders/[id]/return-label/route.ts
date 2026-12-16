import { createAdminClient } from "@/lib/supabase/admin";
import { shippo, businessAddress } from "@/lib/shippo";
import { resend, fromEmail, businessName, replyToAddress } from "@/lib/resend";
import { escapeHtml } from "@/lib/card-inquiries";
import { shippoRateCarrier } from "@/lib/tracking-carrier";
import { WeightUnitEnum, DistanceUnitEnum } from "shippo/models/components";
import { isAdmin } from "@/lib/admin-auth";
import { stripe } from "@/lib/stripe";
import { ratesWithPaidService } from "@/lib/paid-shipping-rate";
import { offeredAtCheckout } from "@/lib/checkout-carriers";

const BOX_KEYWORDS = ["official", "essential", "clamp"];

function getParcel(items: { product_name: string }[] | null) {
  const names = (items ?? []).map((i) => i.product_name ?? "");
  const needsBox = names.some((n) => BOX_KEYWORDS.some((kw) => n.toLowerCase().includes(kw)));
  return needsBox
    ? { massUnit: WeightUnitEnum.Lb, weight: "4", distanceUnit: DistanceUnitEnum.In, length: "10", width: "7", height: "7" }
    : { massUnit: WeightUnitEnum.Oz, weight: "6", distanceUnit: DistanceUnitEnum.In, length: "8", width: "5", height: "1" };
}

type ShippingAddress = {
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

export type SavedLabel = {
  labelUrl: string;
  trackingNumber: string | null;
  /** The label's carrier and Shippo's tracking page (read by lib/tracking-carrier.ts) */
  carrier?: string | null;
  trackingUrl?: string | null;
  createdAt: string;
};

async function getOrder(id: string) {
  const admin = createAdminClient();
  const { data } = await admin.from("shop_orders").select("*").eq("id", id).single();
  return data;
}

function getExistingLabels(order: Record<string, unknown>): SavedLabel[] {
  // Try the new `labels` jsonb column first, fall back to the old single fields
  if (Array.isArray(order.labels) && order.labels.length > 0) return order.labels as SavedLabel[];
  if (order.return_label_url) {
    return [{ labelUrl: order.return_label_url as string, trackingNumber: (order.tracking_number as string | null) ?? null, createdAt: "" }];
  }
  return [];
}

async function authed() {
  return isAdmin();
}

// GET — return rates (always, so a new label can always be created)
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!await authed()) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const order = await getOrder(id);
    if (!order) return Response.json({ error: "Order not found" }, { status: 404 });

    const existingLabels = getExistingLabels(order as Record<string, unknown>);

    const addr = order.shipping_address as ShippingAddress | null;
    if (!addr?.street1) return Response.json({ error: "No shipping address on file" }, { status: 400 });

    // The shipping the customer picked at checkout ("USPS Priority Mail"),
    // kept on the Stripe session. Read alongside the rates; if it can't be
    // read, the cheapest rate is the default as before.
    const paidServicePromise: Promise<{ carrier: string | null; service: string } | null> = order.stripe_session_id
      ? stripe.checkout.sessions.retrieve(order.stripe_session_id as string)
          .then((s) => (s.metadata?.kit_shipping_service ? { carrier: s.metadata.kit_carrier || null, service: s.metadata.kit_shipping_service } : null))
          .catch(() => null)
      : Promise.resolve(null);

    const shipment = await shippo.shipments.create({
      addressFrom: businessAddress,
      addressTo: {
        name: order.customer_name ?? "",
        street1: addr.street1,
        street2: addr.street2 ?? "",
        city: addr.city,
        state: addr.state,
        zip: addr.zip,
        country: addr.country ?? "US",
        phone: order.customer_phone ?? "",
        email: order.customer_email ?? "",
      },
      parcels: [getParcel(order.items as { product_name: string }[] | null)],
      async: false,
    });

    // Carriers hidden at checkout can't buy labels (UPS: error 120121), so they
    // aren't offered here either; a kit paid for with UPS gets the cheapest USPS
    const rates = ratesWithPaidService((shipment.rates ?? []).filter((r) => offeredAtCheckout(r.provider)), await paidServicePromise)
      .map(({ rate: r, paid }) => ({
        objectId: r.objectId,
        provider: r.provider,
        service: r.servicelevel?.name ?? "",
        amount: r.amount,
        currency: r.currency,
        days: r.estimatedDays ?? null,
        paid,
      }));

    if (rates.length === 0) return Response.json({ error: "No shipping rates available for this address. Check that the address is complete." }, { status: 422 });

    return Response.json({ rates, existingLabels });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[return-label GET]", msg);
    return Response.json({ error: `Failed to get rates: ${msg}` }, { status: 500 });
  }
}

// POST — purchase the chosen rate and append to the labels list
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
  if (!await authed()) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const order = await getOrder(id);
  if (!order) return Response.json({ error: "Order not found" }, { status: 404 });
  // Cancelled and refunded: no postage, and the order must not become shipped
  if (order.status === "cancelled") return Response.json({ error: "This order was cancelled." }, { status: 409 });

  const body = await req.json().catch(() => ({}));
  const { rateObjectId, insuranceDeclaredValueCents } = body;
  if (!rateObjectId) return Response.json({ error: "Missing rateObjectId" }, { status: 400 });

  // A rate from a carrier that can't buy labels (UPS) is refused before buying
  const { provider: rateProvider } = await shippoRateCarrier(rateObjectId);
  if (rateProvider && !offeredAtCheckout(rateProvider)) {
    return Response.json({ error: `${rateProvider} labels can't be bought right now. Get rates again and pick a USPS rate.` }, { status: 409 });
  }

  const hasInsurance = typeof insuranceDeclaredValueCents === "number" && insuranceDeclaredValueCents > 0;

  // Use direct REST API — Shippo SDK's TransactionCreateRequest has no `extra` field and strips it silently
  const txBody: Record<string, unknown> = {
    rate: rateObjectId,
    label_file_type: "PDF_4x6",
    async: false,
  };
  if (hasInsurance) {
    txBody.extra = {
      insurance: {
        amount: (insuranceDeclaredValueCents / 100).toFixed(2),
        currency: "USD",
        provider: "SHIPPO",
        content: "Trading cards",
      },
    };
  }
  const txRes = await fetch("https://api.goshippo.com/transactions/", {
    method: "POST",
    headers: {
      "Authorization": `ShippoToken ${process.env.SHIPPO_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(txBody),
  });
  const transaction = await txRes.json() as Record<string, unknown>;

  if (transaction.status !== "SUCCESS" || !transaction.label_url) {
    const messages = (transaction.messages as {text:string}[] | undefined) ?? [];
    const detail = messages.map((m) => m.text).join("; ") || JSON.stringify(transaction);
    return Response.json({ error: `Label purchase failed: ${detail}` }, { status: 500 });
  }

  const zplContent: null = null;

  const trackingNumber = (transaction.tracking_number as string) ?? null;
  const trackingUrl = (transaction.tracking_url_provider as string) ?? null;

  const { provider } = await shippoRateCarrier(rateObjectId);
  const newLabel: SavedLabel = {
    labelUrl: transaction.label_url as string,
    trackingNumber,
    ...(provider ? { carrier: provider } : {}),
    ...(trackingUrl ? { trackingUrl } : {}),
    createdAt: new Date().toISOString(),
  };

  const existingLabels = getExistingLabels(order as Record<string, unknown>);
  const allLabels = [...existingLabels, newLabel];

  const admin = createAdminClient();

  // Try saving with the labels JSONB column; fall back to just the scalar fields
  // if the column doesn't exist yet (avoids silent data loss).
  const { error: saveErr } = await (admin as any)
    .from("shop_orders")
    .update({
      labels: allLabels,
      return_label_url: transaction.label_url as string,
      tracking_number: trackingNumber,
      status: "shipped",
    })
    .eq("id", id);

  if (saveErr) {
    // Column missing — save just the scalar fields so nothing is lost
    await admin
      .from("shop_orders")
      .update({
        return_label_url: transaction.label_url as string,
        tracking_number: trackingNumber,
        status: "shipped",
      })
      .eq("id", id);
  }

  // Send shipping notification email on first label only
  if (existingLabels.length === 0 && order.customer_email && trackingNumber) {
    const firstName = escapeHtml((order.customer_name as string)?.split(" ")[0] || "there");
    const contact = escapeHtml(replyToAddress);

    try {
      const { error: emailError } = await resend.emails.send({
        from: fromEmail,
        to: order.customer_email as string,
        subject: `Your order is on the way! — ${businessName}`,
        html: `
          <div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">
            <h1 style="font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:900;margin-bottom:4px">Your order has shipped!</h1>
            <p>Hi ${firstName}, your kit order is on its way to you.</p>

            <div style="background:#fbfaf9;border:1px solid #e6e4e2;border-radius:12px;padding:20px;margin:20px 0">
              <p style="margin:0 0 6px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#2d2b29">Tracking Number</p>
              <p style="margin:0 0 10px;font-family:monospace;font-size:22px;font-weight:900;color:#1e1d1a;letter-spacing:0.05em">${escapeHtml(trackingNumber)}</p>
              ${trackingUrl
                ? `<a href="${escapeHtml(trackingUrl)}" style="display:inline-block;background:#2d2b29;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;font-weight:700;font-size:14px">Track Your Package →</a>`
                : ""}
            </div>

            <p style="font-size:14px;color:#666;">You can also copy the tracking number above and paste it on your carrier's website to follow your package.</p>
            <p style="font-size:13px;color:#666;margin-top:24px">Questions? Email us at <a href="mailto:${contact}" style="color:#c34104">${contact}</a></p>
            <p style="font-size:13px;color:#999">${businessName}</p>
          </div>
        `,
      });
      if (emailError) console.error("Failed to send shipping email:", emailError.message);
    } catch (err) {
      console.error("Failed to send shipping email:", err);
    }
  }

  return Response.json({ newLabel, allLabels, zplContent });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[return-label POST]", msg);
    return Response.json({ error: `Failed to purchase label: ${msg}` }, { status: 500 });
  }
}
