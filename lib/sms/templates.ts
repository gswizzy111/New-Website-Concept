/**
 * The exact texts. Pure, GSM-7 characters only (no curly quotes, no emoji,
 * no em dashes): one GSM-7 segment is 160 characters, anything else drops
 * a segment to 70. Each one fits one segment with a real order number
 * (CD-12345) and a USPS tracking link (75 characters); tests/intake/
 * sms-core.test.ts checks it. Every text says how to opt out.
 */

import { STAGE_INFO } from "@/lib/restoration-stages";

export type OrderSmsKind = "intro" | "confirmed" | "received" | "completed" | "shipped";

/** Where questions go (the same fallback as lib/resend.ts's reply-to). */
export function smsContactEmail(): string {
  return (process.env.CONTACT_EMAIL ?? "").trim() || "thecarddoc1@gmail.com";
}

export function orderSmsText(
  kind: OrderSmsKind,
  v: { orderNumber: string; trackingUrl?: string | null },
): string {
  const order = gsm(String(v.orderNumber ?? "").trim());
  switch (kind) {
    // The first text to an order already in the shop when texts started (Admin > Texts)
    case "intro":
      return `The Card Doc: We now send updates by text. You'll get one as order ${order} moves along. Msg & data rates may apply. Reply STOP to opt out.`;
    // Right after the order is paid (CTIA: the first text confirms the program)
    case "confirmed":
      return `The Card Doc: Thanks for order ${order}! We'll text when your cards arrive, are done and ship. Msg & data rates may apply. Reply HELP for help, STOP to cancel.`;
    case "received":
      return `The Card Doc: We received your cards for order ${order}. We'll text you when they're done. Reply STOP to opt out.`;
    case "completed":
      return `The Card Doc: Your cards for order ${order} are done! We'll text you tracking when they ship. Reply STOP to opt out.`;
    case "shipped": {
      const url = (v.trackingUrl ?? "").trim();
      return url && /^https?:\/\/\S+$/.test(url)
        ? `The Card Doc: Order ${order} shipped! Track it: ${url} Reply STOP to opt out.`
        : `The Card Doc: Order ${order} shipped and is on its way back to you. Reply STOP to opt out.`;
    }
  }
}

export const SMS_HELP_TEXT = `The Card Doc: order updates by text. Questions? Email ${smsContactEmail()}. Msg & data rates may apply. Reply STOP to opt out.`;

/**
 * A restoration step the order's cards just entered (lib/restoration-stages.ts
 * STAGES), with the step's explanation word for word (the owner's wording in
 * STAGE_INFO). The same text in every round. Null for a step that isn't one
 * of the 8.
 */
export function progressSmsText(stage: string, v: { orderNumber: string }): string | null {
  const info = Object.prototype.hasOwnProperty.call(STAGE_INFO, stage) ? STAGE_INFO[stage] : undefined;
  if (!info) return null;
  const order = gsm(String(v.orderNumber ?? "").trim());
  return `The Card Doc: Update on order ${order}: ${gsm(info.explanation)} Reply STOP to opt out.`;
}

/** Right after someone joins the restoration waitlist with the text box ticked. */
export const SMS_WAITLIST_CONFIRM_TEXT = "The Card Doc: You're on the restoration waitlist. We'll text you when spots open. Msg & data rates may apply. Reply HELP for help, STOP to cancel.";

export const SMS_STOP_TEXT = "The Card Doc: You're unsubscribed and won't get more texts. Reply START to opt back in.";

/** Confirmation after START (Telnyx's opt-in auto-reply usually covers it). */
export const SMS_START_TEXT = "The Card Doc: You're subscribed to order updates again. Msg & data rates may apply. Reply STOP to opt out, HELP for help.";

/** Adds " Reply STOP to opt out." unless the text already mentions STOP. */
export function withStopLine(text: string): string {
  const t = text.trim();
  if (/\bstop\b/i.test(t)) return t;
  return `${t}${/[.!?]$/.test(t) ? "" : "."} Reply STOP to opt out.`;
}

const GSM_REPLACEMENTS: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "‛": "'",
  "“": '"', "”": '"', "„": '"',
  "–": "-", "—": "-", "―": "-", "−": "-",
  "…": "...", " ": " ", "•": "-",
};

/** Swaps the usual typographic characters for plain ones. */
export function gsm(text: string): string {
  return text.replace(/[‘’‚‛“”„–—―−… •]/g, (c) => GSM_REPLACEMENTS[c] ?? c);
}

// GSM 03.38 basic set plus the extension table (which costs 2 characters)
const GSM_BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€\f";

/** True when every character is in the GSM-7 alphabet. */
export function isGsm7(text: string): boolean {
  for (const c of text) if (!GSM_BASIC.includes(c) && !GSM_EXT.includes(c)) return false;
  return true;
}

/** How many SMS segments the text costs (GSM-7: 160 / 153 per part; UCS-2: 70 / 67). */
export function smsSegments(text: string): number {
  if (!text) return 0;
  if (isGsm7(text)) {
    let len = 0;
    for (const c of text) len += GSM_EXT.includes(c) ? 2 : 1;
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }
  const len = [...text].reduce((n, c) => n + (c.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

// ── Drop-off appointments (lib/dropoff/notify.ts) ────────────────────────────

export type DropoffSmsKind = "dropoff_received" | "dropoff_approved" | "dropoff_declined" | "dropoff_reminder";

/**
 * Drop-off appointment texts. `slot` is the formatted time ("Sat, Dec 13 at
 * 11:15 AM"); `address` the exact drop-off address (approved and reminder
 * only, never in the received text); `cashTotal` the amount to bring in cash
 * ("$123.45") for a cash order, null when it was paid online. These can run
 * past one segment (the address); GSM-7 only.
 */
export function dropoffSmsText(
  kind: DropoffSmsKind,
  v: { orderNumber?: string | null; slot: string; address?: string | null; cashTotal?: string | null; paid?: boolean; rescheduleUrl?: string | null },
): string {
  const order = gsm(String(v.orderNumber ?? "").trim());
  const forOrder = order ? ` for order ${order}` : "";
  const slot = gsm(v.slot);
  const address = gsm((v.address ?? "").trim());
  const where = address ? ` at ${address}` : ". We'll send the exact address separately";
  const pay = v.cashTotal ? ` Please bring ${gsm(v.cashTotal)} in cash.` : " Your order is already paid.";
  switch (kind) {
    case "dropoff_received":
      return `The Card Doc: We got your drop-off request${forOrder} for ${slot}. We'll text you once it's approved. Reply STOP to opt out.`;
    case "dropoff_approved":
      return `The Card Doc: Your drop-off${forOrder} is confirmed for ${slot}${where}.${pay} Reply STOP to opt out.`;
    case "dropoff_declined": {
      const url = (v.rescheduleUrl ?? "").trim();
      const lost = v.paid ? " Your paid order is not lost." : "";
      return `The Card Doc: We can't take your drop-off on ${slot}.${lost} Pick a new time: ${url} Reply STOP to opt out.`;
    }
    case "dropoff_reminder":
      return `The Card Doc: Reminder: your drop-off is ${slot}${where}.${pay} Reply STOP to opt out.`;
  }
}

// ── Pickup in Ridgewood (lib/pickup.ts, lib/dropoff/notify.ts) ──────────────

export type PickupSmsKind = "pickup_ready" | "pickup_received" | "pickup_approved" | "pickup_declined" | "pickup_reminder";

/**
 * Pickup texts (cards picked up in Ridgewood instead of shipped back). `url`:
 * the one-time link to request a pickup time (ready) or pick a new one
 * (declined); `slot` the formatted time; `address` the exact address
 * (approved and reminder only). GSM-7 only.
 */
export function pickupSmsText(
  kind: PickupSmsKind,
  v: { orderNumber?: string | null; slot?: string | null; address?: string | null; url?: string | null },
): string {
  const order = gsm(String(v.orderNumber ?? "").trim());
  const forOrder = order ? ` for order ${order}` : "";
  const slot = gsm((v.slot ?? "").trim());
  const address = gsm((v.address ?? "").trim());
  const where = address ? ` at ${address}` : ". We'll send the exact address separately";
  const url = (v.url ?? "").trim();
  switch (kind) {
    case "pickup_ready":
      return `The Card Doc: Your cards${forOrder} are ready for pickup in Ridgewood, NJ. Request a pickup time: ${url} Reply STOP to opt out.`;
    case "pickup_received":
      return `The Card Doc: We got your pickup request${forOrder} for ${slot}. We'll text you once it's approved. Reply STOP to opt out.`;
    case "pickup_approved":
      return `The Card Doc: Your pickup${forOrder} is confirmed for ${slot}${where}. Reply STOP to opt out.`;
    case "pickup_declined":
      return `The Card Doc: We can't do your pickup on ${slot}. Pick a new time: ${url} Reply STOP to opt out.`;
    case "pickup_reminder":
      return `The Card Doc: Reminder: your pickup is ${slot}${where}. Reply STOP to opt out.`;
  }
}
