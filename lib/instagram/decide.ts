/**
 * Whether a queued Instagram DM still goes out, and its text. Pure (tested in
 * tests/intake/instagram-updates.test.ts). The same rules as the order texts
 * (lib/sms/outbox.ts): never for a cancelled or refunded order or a contact
 * who said STOP; never a day late; only while the order's status still fits;
 * and only the newest of the order's waiting DMs (a newer one makes it
 * pointless).
 */

import { instagramDmText, type InstagramDmKind } from "@/lib/instagram/templates";
import { trackingLink } from "@/lib/tracking-carrier";

export type DmRow = {
  id: number;
  order_id: string;
  subscriber_id: string;
  kind: InstagramDmKind;
  step: string | null;
  round: number | null;
  attempts: number;
  created_at: string;
};

export type DmOrder = {
  id: string;
  order_number: string | number | null;
  status: string | null;
  payment_status: string | null;
  return_method: string | null;
  tracking_number: string | null;
  outbound_tracking_number: string | null;
  outbound_carrier: string | null;
  outbound_tracking_url: string | null;
};

export type DmDecision = { action: "send"; text: string } | { action: "skip"; reason: string };

const MAX_AGE_MS = 24 * 60 * 60_000;
const STATUS_RANK: Record<string, number> = {
  awaiting_payment: 0, awaiting_cards: 1, received: 2, in_progress: 3, completed: 4, shipped_back: 5, delivered: 6,
};
/** The order statuses each DM fits */
const KIND_RANKS: Record<InstagramDmKind, [number, number]> = {
  received: [2, 3], progress: [2, 3], completed: [4, 4], shipped: [5, 6],
};

/** The return tracking link exactly as the order pages build it (as lib/sms/outbox.ts orderTrackingUrl). */
export function dmTrackingUrl(order: Pick<DmOrder, "tracking_number" | "outbound_tracking_number" | "outbound_carrier" | "outbound_tracking_url">): string | null {
  const n = order.tracking_number?.trim();
  if (!n) return null;
  return order.outbound_tracking_number === order.tracking_number
    ? trackingLink(n, order.outbound_carrier ?? null, order.outbound_tracking_url ?? null)
    : trackingLink(n);
}

export function decideInstagramDm(
  row: DmRow,
  order: DmOrder | null,
  ctx: { optedOut: boolean; contactGone: boolean; newerQueued: boolean; now: Date },
): DmDecision {
  if (!order) return { action: "skip", reason: "order_gone" };
  if (order.status === "cancelled" || order.payment_status === "refunded") return { action: "skip", reason: "order_cancelled" };
  if (ctx.contactGone) return { action: "skip", reason: "contact_gone" };
  if (ctx.optedOut) return { action: "skip", reason: "opted_out" };
  if (ctx.now.getTime() - new Date(row.created_at).getTime() > MAX_AGE_MS) return { action: "skip", reason: "expired" };
  const rank = STATUS_RANK[order.status ?? ""];
  const [min, max] = KIND_RANKS[row.kind] ?? [-1, -1];
  if (rank === undefined || rank < min || rank > max) return { action: "skip", reason: "status_changed" };
  if (ctx.newerQueued) return { action: "skip", reason: "superseded" };
  const text = instagramDmText(row.kind, {
    orderNumber: order.order_number,
    step: row.step,
    trackingUrl: row.kind === "shipped" ? dmTrackingUrl(order) : null,
    pickup: order.return_method === "pickup",
  });
  if (!text) return { action: "skip", reason: "unknown_step" };
  return { action: "send", text };
}
