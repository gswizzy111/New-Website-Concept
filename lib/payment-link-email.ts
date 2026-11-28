import { businessName } from "@/lib/resend";
import { escapeHtml } from "@/lib/card-inquiries";
import { PAYMENT_LINK_HOURS, orderLabel } from "@/lib/order-repay";

/**
 * The email that brings a customer a new payment link for their order
 * (lib/payment-links.ts). Same look as the unpaid-order reminder
 * (lib/checkout-reminder-email.ts). Transactional: no discounts, no pressure,
 * no unsubscribe footer. Replies go to lib/resend.ts's reply-to address.
 */
export type PaymentLinkEmailInput = {
  orderNumber: string | number;
  customerName: string | null;
  amountCents: number;
  /** The Stripe Checkout page */
  paymentUrl: string;
};

function money(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function paymentLinkEmail(input: PaymentLinkEmailInput): { subject: string; html: string; text: string } {
  const order = orderLabel(input.orderNumber);
  // Only something that looks like a first name is used; anything else becomes
  // "there", so the email can't carry someone else's words
  const firstWord = (input.customerName ?? "").trim().split(/\s+/)[0] ?? "";
  const firstName = /^[\p{L}][\p{L}'’-]{0,29}$/u.test(firstWord) ? firstWord : "there";
  const intro = `Here's a new payment link for your order ${order}:`;
  const lifetime = `It works for ${PAYMENT_LINK_HOURS} hours.`;
  const button = `Pay ${money(input.amountCents)}`;

  const html = `
      <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(intro)} ${escapeHtml(lifetime)}</div>
      <div style="font-family:Helvetica,Arial,sans-serif;max-width:580px;margin:0 auto;color:#111">
        <div style="background:#a23200;border-radius:12px 12px 0 0;padding:24px;text-align:center">
          <p style="margin:0;color:#fed8c4;font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em">${escapeHtml(businessName)}</p>
          <h1 style="font-family:Georgia,'Times New Roman',serif;margin:6px 0 0;color:#fff;font-size:28px;font-weight:900">A new payment link</h1>
        </div>
        <div style="background:#fff;border:1px solid #e6e4e2;border-top:0;border-radius:0 0 12px 12px;padding:28px">
          <p style="margin:0 0 12px;font-size:15px;color:#333;line-height:1.6">Hi ${escapeHtml(firstName)},</p>
          <p style="margin:0 0 8px;font-size:15px;color:#333;line-height:1.6">${escapeHtml(intro)}</p>
          <div style="text-align:center;margin:28px 0">
            <a href="${escapeHtml(input.paymentUrl)}" style="display:inline-block;background:#a23200;color:#fff;padding:16px 40px;border-radius:8px;text-decoration:none;font-weight:700;font-size:17px">${escapeHtml(button)}</a>
          </div>
          <p style="margin:0 0 8px;font-size:13px;color:#555;line-height:1.6;word-break:break-all"><a href="${escapeHtml(input.paymentUrl)}" style="color:#a23200">${escapeHtml(input.paymentUrl)}</a></p>
          <p style="margin:0 0 20px;font-size:14px;color:#555;line-height:1.6">${escapeHtml(lifetime)}</p>
          <hr style="border:none;border-top:1px solid #e6e4e2;margin:24px 0">
          <p style="font-size:13px;color:#666;margin:0">Questions? Just reply to this email.</p>
        </div>
      </div>
    `;

  const text = [
    `Hi ${firstName},`,
    "",
    intro,
    input.paymentUrl,
    "",
    lifetime,
    "",
    "Questions? Just reply to this email.",
    "",
    businessName,
  ].join("\n");

  return { subject: `A new payment link for your order ${order}`, html, text };
}
