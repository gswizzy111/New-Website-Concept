import { resend, fromEmail, businessName } from "@/lib/resend";
import { siteUrl } from "@/lib/site-url";
import { labelHref } from "@/lib/label-link";
import { escapeHtml } from "@/lib/card-inquiries";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendDropoffConfirmationEmail } from "@/lib/dropoff-confirmation-email";
import { packingSlipForEmail, sendWithSlip } from "@/lib/packing-slip/server";

export type ConfirmationOrder = {
  /** Links the label through the permanent link, which never expires. */
  id?: string;
  order_number: string;
  customer_name: string | null;
  customer_email: string;
  shipping_label_url: string | null;
  /** "dropoff": the cards are already here, so the drop-off confirmation goes instead; "dropoff_appt": a drop-off appointment, no shipping address */
  inbound_method?: string | null;
};

/**
 * The order confirmation with next steps: the prepaid label when the order
 * has one, otherwise where to ship the cards, and the packing slip to put in
 * the package (attached, with its link; lib/packing-slip). Sent by "Resend
 * Confirmation" and every time "Regenerate label" makes a new label. Throws
 * if Resend refuses the email (a refused slip attachment is sent again
 * without it first).
 */
export async function sendOrderConfirmationEmail(order: ConfirmationOrder): Promise<void> {
  if (order.inbound_method === "dropoff") {
    const { data: cards } = order.id
      ? await createAdminClient().from("cards").select("card_name").eq("order_id", order.id).order("created_at")
      : { data: [] };
    const sendError = await sendDropoffConfirmationEmail(order, (cards ?? []).map((c) => c.card_name as string));
    if (sendError) throw new Error(sendError);
    return;
  }
  const appUrl = siteUrl();
  const firstName = (order.customer_name ?? "").split(" ")[0] || "there";
  const trackingUrl = `${appUrl}/orders/${order.order_number}`;
  const labelUrl = order.shipping_label_url ? (order.id ? labelHref(order.id, true) : order.shipping_label_url) : null;

  // A drop-off appointment ('dropoff_appt'): never the shipping address; the
  // exact drop-off address goes only in the approval email (lib/dropoff/notify.ts)
  const shippingSection = order.inbound_method === "dropoff_appt"
    ? `<div style="background:#fefce8;border:2px solid #fbbf24;border-radius:12px;padding:24px;margin:24px 0">
        <p style="margin:0;color:#92400e;font-size:15px;line-height:1.6">Your drop-off request is received. We'll email you the address once it's approved.</p>
      </div>`
    : labelUrl
    ? `<div style="background:#fff5f0;border:2px solid #feb993;border-radius:12px;padding:24px;margin:24px 0">
        <p style="margin:0 0 6px;font-size:18px;font-weight:900;color:#5c1f08">📦 Your Prepaid Shipping Label Is Ready</p>
        <p style="margin:0 0 16px;color:#7c2704;font-size:14px;line-height:1.6">
          We've generated a prepaid label for you. Just:
        </p>
        <ol style="margin:0 0 16px;padding-left:20px;color:#7c2704;font-size:14px;line-height:2">
          <li>Package your cards securely in a bubble mailer or small box</li>
          <li>Print the label below and tape it to the outside</li>
          <li>Drop the package off at your nearest carrier location</li>
        </ol>
        <a href="${escapeHtml(labelUrl)}" style="display:inline-block;background:#a23200;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px">⬇ Download Shipping Label (PDF)</a>
      </div>`
    : `<div style="background:#fefce8;border:2px solid #fbbf24;border-radius:12px;padding:24px;margin:24px 0">
        <p style="margin:0 0 6px;font-size:18px;font-weight:900;color:#78350f">📬 Ship Your Cards To Us</p>
        <p style="margin:0 0 12px;color:#92400e;font-size:14px;line-height:1.6">
          Please send your cards using a tracked, insured shipping method (USPS Priority, UPS, or FedEx recommended).
        </p>
        <ol style="margin:0 0 16px;padding-left:20px;color:#92400e;font-size:14px;line-height:2">
          <li>Package your cards securely in a bubble mailer or small box</li>
          <li>Write your order number <strong>#${escapeHtml(order.order_number)}</strong> on the inside</li>
          <li>Ship to the address below and save your tracking number</li>
        </ol>
        <div style="background:#fff8e1;border:1px solid #fde68a;border-radius:8px;padding:14px">
          <p style="margin:0;color:#78350f;font-weight:700;font-size:15px;line-height:1.8">
            ${process.env.BUSINESS_SHIPPING_NAME ?? "The Card Doc"}<br>
            ${process.env.BUSINESS_SHIPPING_STREET1 ?? ""}${process.env.BUSINESS_SHIPPING_STREET2 ? `<br>${process.env.BUSINESS_SHIPPING_STREET2}` : ""}<br>
            ${process.env.BUSINESS_SHIPPING_CITY ?? ""}, ${process.env.BUSINESS_SHIPPING_STATE ?? ""} ${process.env.BUSINESS_SHIPPING_ZIP ?? ""}<br>
            United States
          </p>
        </div>
      </div>`;

  const slip = await packingSlipForEmail(createAdminClient(), { id: order.id ?? null, orderNumber: order.order_number });

  const { error } = await sendWithSlip(async (payload) => {
    try {
      const { error: sendError } = await resend.emails.send(payload);
      return sendError ? sendError.message || "Resend refused the email" : null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, {
    from: fromEmail,
    to: order.customer_email,
    subject: `Order Confirmed — ${businessName} #${order.order_number}`,
    html: `
      <div style="font-family:Helvetica,Arial,sans-serif;max-width:580px;margin:0 auto;color:#111">
        <div style="background:#a23200;border-radius:12px 12px 0 0;padding:24px;text-align:center">
          <p style="margin:0;color:#fed8c4;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em">${businessName}</p>
          <h1 style="font-family:Georgia,'Times New Roman',serif;margin:6px 0 0;color:#fff;font-size:28px;font-weight:900">Order Confirmed ✓</h1>
        </div>
        <div style="background:#fff;border:1px solid #e6e4e2;border-top:0;border-radius:0 0 12px 12px;padding:28px">
          <p style="color:#666;margin:0 0 4px;font-size:13px">Order number</p>
          <p style="margin:0 0 20px;font-size:22px;font-weight:900;color:#111">#${escapeHtml(order.order_number)}</p>
          <p style="margin:0 0 20px;font-size:15px;color:#333;line-height:1.6">
            Hi ${escapeHtml(firstName)}! 👋 Thank you for your order. Here's what to do next to get your cards to us.
          </p>
          ${shippingSection}
          ${slip.html}
          <div style="text-align:center;margin:24px 0">
            <a href="${escapeHtml(trackingUrl)}" style="display:inline-block;background:#111;color:#fff;padding:13px 28px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px">View Your Order Status →</a>
          </div>
          <hr style="border:none;border-top:1px solid #e6e4e2;margin:24px 0">
          <p style="font-size:13px;color:#666;margin:0 0 6px">Questions? We're always happy to help:</p>
          <p style="font-size:13px;color:#333;margin:0">
            Instagram: <a href="https://instagram.com/the_card_doc" style="color:#a23200;font-weight:600">@the_card_doc</a>
          </p>
        </div>
      </div>
    `,
    ...(slip.attachment ? { attachments: [slip.attachment] } : {}),
  }, slip);
  if (error) throw new Error(error);
}
