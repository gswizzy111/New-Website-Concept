/**
 * The Instagram DMs (docs/instagram-updates.md). Pure. The wording follows
 * the order texts (lib/sms/templates.ts) without the texting lines; a step
 * update carries the step's explanation word for word (the owner's wording in
 * lib/restoration-stages.ts STAGE_INFO). Every update ends by asking for
 * UPDATES: each message the customer sends opens Instagram's 24-hour window
 * again, so the next update can reach them.
 */

import { STAGE_INFO } from "@/lib/restoration-stages";
import { smsContactEmail } from "@/lib/sms/templates";
import { INSTAGRAM_UPDATES_KEYWORD } from "@/lib/instagram/handle";

export type InstagramDmKind = "received" | "progress" | "completed" | "shipped";

const KEEP_POSTED = `Message ${INSTAGRAM_UPDATES_KEYWORD} anytime for the latest.`;

function orderLabel(orderNumber: string | number | null | undefined): string {
  return String(orderNumber ?? "").trim();
}

/** One update. Null for a step that isn't one of the restoration steps. */
export function instagramDmText(
  kind: InstagramDmKind,
  v: { orderNumber: string | number | null; step?: string | null; trackingUrl?: string | null; pickup?: boolean },
): string | null {
  const order = orderLabel(v.orderNumber);
  switch (kind) {
    case "received":
      return `The Card Doc: We received your cards for order ${order}. We'll message you here as they move along. ${KEEP_POSTED}`;
    case "progress": {
      const info = v.step && Object.prototype.hasOwnProperty.call(STAGE_INFO, v.step) ? STAGE_INFO[v.step] : undefined;
      if (!info) return null;
      return `The Card Doc: Update on order ${order}: ${info.explanation} ${KEEP_POSTED}`;
    }
    case "completed":
      return v.pickup
        ? `The Card Doc: Your cards for order ${order} are done! We'll email you so you can request a pickup time. ${KEEP_POSTED}`
        : `The Card Doc: Your cards for order ${order} are done! We'll send tracking here when they ship. ${KEEP_POSTED}`;
    case "shipped": {
      const url = (v.trackingUrl ?? "").trim();
      return url && /^https?:\/\/\S+$/.test(url)
        ? `The Card Doc: Order ${order} shipped! Track it: ${url}`
        : `The Card Doc: Order ${order} shipped and is on its way back to you.`;
    }
  }
}

export type StatusLineOrder = {
  order_number: string | number | null;
  status: string | null;
  step?: string | null;
  trackingUrl?: string | null;
  pickup?: boolean;
};

/** Where one order is now, for the reply to UPDATES. */
export function instagramStatusLine(o: StatusLineOrder): string {
  const order = `Order ${orderLabel(o.order_number)}`;
  switch (o.status) {
    case "awaiting_payment":
      return `${order}: waiting for payment.`;
    case "awaiting_cards":
      return `${order}: waiting for your cards to arrive.`;
    case "received":
      return `${order}: your cards are here and checked in.`;
    case "in_progress": {
      const info = o.step && Object.prototype.hasOwnProperty.call(STAGE_INFO, o.step) ? STAGE_INFO[o.step] : undefined;
      return info ? `${order}: in progress. ${info.explanation}` : `${order}: in progress.`;
    }
    case "completed":
      return o.pickup
        ? `${order}: done and ready for pickup. We'll email you so you can request a pickup time.`
        : `${order}: done! We'll send tracking here when it ships.`;
    case "shipped_back": {
      const url = (o.trackingUrl ?? "").trim();
      return url && /^https?:\/\/\S+$/.test(url) ? `${order}: shipped! Track it: ${url}` : `${order}: shipped and on its way back to you.`;
    }
    case "delivered":
      return `${order}: delivered.`;
    default:
      return `${order}: we're on it.`;
  }
}

/** The reply to UPDATES when the contact has orders. */
export function instagramLinkedReply(lines: string[]): string {
  return [
    "The Card Doc: You're all set! We'll message you here as your order moves along.",
    ...lines,
    `Message ${INSTAGRAM_UPDATES_KEYWORD} anytime for the latest, or STOP to turn these off.`,
  ].join("\n\n");
}

/** The reply to UPDATES when no order has their username. */
export function instagramNoOrderReply(handle: string | null): string {
  const who = handle ? `the Instagram username @${handle}` : "your Instagram username";
  return `The Card Doc: We couldn't find an order with ${who}. Add it in the Instagram field when you check out, then message ${INSTAGRAM_UPDATES_KEYWORD} again. Questions? Email ${smsContactEmail()}.`;
}

export const INSTAGRAM_STOP_REPLY = `The Card Doc: You won't get order updates here anymore. Message ${INSTAGRAM_UPDATES_KEYWORD} anytime to turn them back on.`;
