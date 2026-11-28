import { resend, fromEmail, businessName } from "@/lib/resend";
import { siteUrl } from "@/lib/site-url";
import { escapeHtml } from "@/lib/card-inquiries";
import { createAdminClient } from "@/lib/supabase/admin";
import { packingSlipForEmail, sendWithSlip } from "@/lib/packing-slip/server";

/**
 * The customer's email with another prepaid label (an extra inbound label,
 * lib/inbound-labels/server.ts). Same look and steps as the label part of the
 * order confirmation (lib/confirmation-email.ts), plus the label's tracking
 * number. The staff note never goes in it. `slipHtml`: the packing slip's
 * block (lib/packing-slip: the line and "Print your packing slip"), under
 * the label's steps; the send attaches the slip itself.
 */
export function extraLabelEmail(p: { orderNumber: string; customerName: string | null; labelLink: string; trackingNumber: string | null; slipHtml?: string }): { subject: string; html: string } {
  const firstName = (p.customerName ?? "").trim().split(/\s+/)[0] || "there";
  const trackingUrl = `${siteUrl()}/orders/${encodeURIComponent(p.orderNumber)}`;
  const tracking = p.trackingNumber
    ? `<p style="margin:16px 0 0;font-size:13px;color:#7c2704">Tracking number: <strong style="font-family:monospace;font-size:14px">${escapeHtml(p.trackingNumber)}</strong></p>`
    : "";
  return {
    subject: `Your New Prepaid Shipping Label for Order #${p.orderNumber}`,
    html: `
      <div style="font-family:Helvetica,Arial,sans-serif;max-width:580px;margin:0 auto;color:#111">
        <div style="background:#a23200;border-radius:12px 12px 0 0;padding:24px;text-align:center">
          <p style="margin:0;color:#fed8c4;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em">${escapeHtml(businessName)}</p>
          <h1 style="font-family:Georgia,'Times New Roman',serif;margin:6px 0 0;color:#fff;font-size:28px;font-weight:900">New Shipping Label</h1>
        </div>
        <div style="background:#fff;border:1px solid #e6e4e2;border-top:0;border-radius:0 0 12px 12px;padding:28px">
          <p style="color:#666;margin:0 0 4px;font-size:13px">Order number</p>
          <p style="margin:0 0 20px;font-size:22px;font-weight:900;color:#111">#${escapeHtml(p.orderNumber)}</p>
          <p style="margin:0 0 20px;font-size:15px;color:#333;line-height:1.6">
            Hi ${escapeHtml(firstName)}! 👋 Here's another prepaid label for this order, so you can send us your next package of cards.
          </p>
          <div style="background:#fff5f0;border:2px solid #feb993;border-radius:12px;padding:24px;margin:24px 0">
            <p style="margin:0 0 6px;font-size:18px;font-weight:900;color:#5c1f08">📦 Your Prepaid Shipping Label Is Ready</p>
            <p style="margin:0 0 16px;color:#7c2704;font-size:14px;line-height:1.6">
              We've generated a prepaid label for you. Just:
            </p>
            <ol style="margin:0 0 16px;padding-left:20px;color:#7c2704;font-size:14px;line-height:2">
              <li>Package your cards securely in a bubble mailer or small box</li>
              <li>Print the label below and tape it to the outside</li>
              <li>Drop the package off at your nearest carrier location</li>
            </ol>
            <a href="${escapeHtml(p.labelLink)}" style="display:inline-block;background:#a23200;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px">⬇ Download Shipping Label (PDF)</a>
            ${tracking}
          </div>
          ${p.slipHtml ?? ""}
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
  };
}

/**
 * Sends it, with the packing slip attached (and its link). Returns Resend's
 * error message (it never throws for a refusal), or null when sent; a slip
 * attachment Resend refuses is dropped and the email sent again with the
 * slip's link only.
 */
export async function sendExtraLabelEmail(p: { orderNumber: string; customerName: string | null; customerEmail: string; labelLink: string; trackingNumber: string | null }): Promise<string | null> {
  const slip = await packingSlipForEmail(createAdminClient(), { orderNumber: p.orderNumber });
  const { subject, html } = extraLabelEmail({ ...p, slipHtml: slip.html });
  const { error } = await sendWithSlip(async (payload) => {
    try {
      const { error: sendError } = await resend.emails.send(payload);
      return sendError ? sendError.message || "Resend refused the email" : null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, { from: fromEmail, to: p.customerEmail, subject, html, ...(slip.attachment ? { attachments: [slip.attachment] } : {}) }, slip);
  return error;
}
