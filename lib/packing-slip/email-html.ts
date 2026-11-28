import { escapeHtml } from "@/lib/card-inquiries";

/**
 * What every email that tells a customer to send cards in adds for the
 * packing slip (pure): one line and a "Print your packing slip" button (the
 * signed link, lib/packing-slip/token.ts); the slip itself is attached too
 * (lib/packing-slip/server.ts). Same look as the emails' other boxes.
 */

export const SLIP_EMAIL_LINE = "Print this and put it inside your package so we can check your cards in fast.";
export const SLIP_BUTTON_TEXT = "Print your packing slip";
/** Only when there is no link (no server secret) but the PDF is attached. */
export const SLIP_ATTACHED_TEXT = "Your packing slip is attached to this email as a PDF.";

/**
 * The block: the line, then the button (`link`); with no link, the line and
 * "attached" when the PDF is (`attached`); "" when there is neither.
 */
export function slipEmailBlock(link: string | null, attached: boolean): string {
  if (!link && !attached) return "";
  const button = link
    ? `<a href="${escapeHtml(link)}" style="display:inline-block;background:#111;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px">${SLIP_BUTTON_TEXT}</a>`
    : `<p style="margin:0;color:#33405e;font-size:14px;line-height:1.6">${SLIP_ATTACHED_TEXT}</p>`;
  return `<div data-packing-slip style="background:#f4f6fb;border:2px solid #c9d3ea;border-radius:12px;padding:20px 24px;margin:24px 0">
        <p style="margin:0 0 14px;color:#1f2a44;font-size:15px;font-weight:700;line-height:1.6">${SLIP_EMAIL_LINE}</p>
        ${button}
      </div>`;
}
