import "server-only";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { siteUrl } from "@/lib/site-url";
import { isMissingColumnError } from "@/lib/return-shipping";
import { isSlotInWindow, normalizeSlotIso } from "@/lib/dropoff/area";
import { expireStaleHolds, isSlotBookable } from "@/lib/dropoff/availability";
import { sha256, type DropoffAppointment } from "@/lib/dropoff/booking";
import { sendDropoffRequestReceived, sendPickupReady, type DropoffNotifyResult } from "@/lib/dropoff/notify";
import { PICKUP_RETURN_METHOD } from "@/lib/pickup";

/*
 * Pickup in Ridgewood, NJ (owner, Dec 13 2026; docs/dropoff/SPEC.md "Pickup as
 * a return option"). Server only.
 *
 * - Orders picked up store orders.return_method = 'pickup'
 *   (supabase/migrations/20261213_pickup_return.sql). No return label is ever
 *   bought for them (buyBagLabel and buyOrderReturnLabel refuse; the ship
 *   queue leaves them out: pickupOrderIdsAmong).
 * - When the order becomes Completed (lib/order-status.ts setOrderStatus, so
 *   the status button and the automatic completion alike), sendPickupReadyOnce
 *   claims orders.pickup_ready_sent_at, mints a one-time token (only its
 *   SHA-256 is stored, in orders.pickup_token_hash) and emails (and texts, with
 *   consent) the link /pickup/request?token=... The admin can send a fresh
 *   link from the order page (sendPickupLink, which replaces the old token).
 * - requestPickupWithToken spends the token and books the slot as a
 *   dropoff_appointments row with kind 'pickup' and payment 'none' (status
 *   'requested'). Pickups and drop-offs share the slots (the unique
 *   active-slot index). The admin approves it on /admin/dropoffs like a
 *   drop-off; approval, decline (reschedule link) and the 30-minute reminder
 *   go through lib/dropoff/notify.ts, which words them for a pickup.
 * - After the pickup the admin sets the order to Delivered (existing status).
 */

type Admin = SupabaseClient;

const UNIQUE_VIOLATION = "23505";

export type PickupOrder = {
  id: string;
  order_number: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  status: string | null;
  return_method: string | null;
};

const ORDER_COLUMNS = "id, order_number, customer_name, customer_email, customer_phone, status, return_method";

/** The ids among `ids` whose cards are picked up. Empty when the column isn't there yet or the read fails (logged). */
export async function pickupOrderIdsAmong(admin: Admin, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 200) {
    const { data, error } = await admin.from("orders").select("id").in("id", unique.slice(i, i + 200)).eq("return_method", PICKUP_RETURN_METHOD);
    if (error) {
      if (!isMissingColumnError(error, "return_method")) console.error("[pickup] couldn't read pickup orders:", error.message);
      return out;
    }
    for (const r of data ?? []) out.add(String(r.id));
  }
  return out;
}

/** The link the "ready for pickup" message carries. */
export function pickupRequestUrl(token: string): string {
  return `${siteUrl()}/pickup/request?token=${encodeURIComponent(token)}`;
}

export type PickupLinkResult =
  | { ok: true; sent: DropoffNotifyResult }
  | { ok: false; reason: "not_pickup" | "not_found" | "already_sent" | "no_email" | "preview" | "error"; error?: string };

/**
 * Mints a new one-time token for the order and sends the "ready for pickup"
 * message. `once`: only if it was never sent (claimed by setting
 * pickup_ready_sent_at where it is null, so two completions send one).
 */
async function sendLink(admin: Admin, orderId: string, once: boolean): Promise<PickupLinkResult> {
  if (PREVIEW_MODE) return { ok: false, reason: "preview" };
  const token = randomBytes(32).toString("base64url");
  let q = admin
    .from("orders")
    .update({ pickup_token_hash: sha256(token), pickup_ready_sent_at: new Date().toISOString() })
    .eq("id", orderId)
    .eq("return_method", PICKUP_RETURN_METHOD);
  if (once) q = q.is("pickup_ready_sent_at", null);
  const { data, error } = await q.select(ORDER_COLUMNS).maybeSingle();
  if (error) {
    if (isMissingColumnError(error, "return_method") || isMissingColumnError(error, "pickup_")) return { ok: false, reason: "not_pickup" };
    if (error.code === "PREVIEW") return { ok: false, reason: "preview" };
    console.error("[pickup] couldn't save the pickup link:", error.message);
    return { ok: false, reason: "error", error: error.message };
  }
  if (!data) {
    const { data: order } = await admin.from("orders").select("id, return_method").eq("id", orderId).maybeSingle();
    if (!order) return { ok: false, reason: "not_found" };
    return { ok: false, reason: order.return_method === PICKUP_RETURN_METHOD ? "already_sent" : "not_pickup" };
  }
  const order = data as PickupOrder;
  if (!order.customer_email?.trim()) return { ok: false, reason: "no_email" };
  const sent = await sendPickupReady(
    { id: order.id, order_number: order.order_number, customer_name: order.customer_name, customer_email: order.customer_email, customer_phone: order.customer_phone },
    pickupRequestUrl(token),
  );
  await admin.from("order_events").insert({
    order_id: order.id,
    event_type: "pickup_ready_sent",
    description: `Ready for pickup: link to request a pickup time sent${sent.email === "error" ? " (the email failed: use Send pickup link on the order page)" : ""}${sent.sms === "queued" ? ", texted too" : ""}.`,
    is_customer_visible: false,
    created_by: "system",
  });
  return { ok: true, sent };
}

/**
 * The order just became Completed: if its cards are picked up, send the
 * "ready for pickup" message once. Never throws; does nothing for other orders.
 */
export async function sendPickupReadyOnce(admin: Admin, orderId: string): Promise<PickupLinkResult> {
  try {
    return await sendLink(admin, orderId, true);
  } catch (e) {
    console.error("[pickup] ready message failed:", e);
    return { ok: false, reason: "error", error: e instanceof Error ? e.message : String(e) };
  }
}

/** Admin: send a fresh pickup link (the old one stops working). */
export async function sendPickupLink(admin: Admin, orderId: string): Promise<PickupLinkResult> {
  try {
    return await sendLink(admin, orderId, false);
  } catch (e) {
    return { ok: false, reason: "error", error: e instanceof Error ? e.message : String(e) };
  }
}

/** The order a pickup token belongs to (unused), for showing the page; null if unknown or used. */
export async function orderForPickupToken(token: string): Promise<PickupOrder | null> {
  if (!token || token.length > 200) return null;
  try {
    const { data, error } = await createAdminClient()
      .from("orders")
      .select(ORDER_COLUMNS)
      .eq("pickup_token_hash", sha256(token))
      .eq("return_method", PICKUP_RETURN_METHOD)
      .maybeSingle();
    if (error) return null;
    return (data as PickupOrder | null) ?? null;
  } catch {
    return null;
  }
}

export type PickupRequestResult =
  | { ok: true; id: string; appt: DropoffAppointment }
  | { ok: false; reason: "invalid_token" | "invalid_slot" | "slot_taken" | "already_requested" | "preview" | "error" };

/**
 * Spends a pickup token and books the slot as a pickup request. The token is
 * claimed first (cleared), and given back when the slot can't be booked, so
 * the customer can pick another time with the same link.
 */
export async function requestPickupWithToken(token: string, iso: string): Promise<PickupRequestResult> {
  if (!token || token.length > 200) return { ok: false, reason: "invalid_token" };
  const slot = normalizeSlotIso(iso);
  if (!slot || !isSlotInWindow(slot)) return { ok: false, reason: "invalid_slot" };
  if (PREVIEW_MODE) return { ok: false, reason: "preview" };

  const admin = createAdminClient();
  const hash = sha256(token);
  const { data: claimed, error: claimErr } = await admin
    .from("orders")
    .update({ pickup_token_hash: null })
    .eq("pickup_token_hash", hash)
    .eq("return_method", PICKUP_RETURN_METHOD)
    .select(ORDER_COLUMNS)
    .maybeSingle();
  if (claimErr) {
    if (claimErr.code === "PREVIEW") return { ok: false, reason: "preview" };
    console.error("[pickup] couldn't use the token:", claimErr.message);
    return { ok: false, reason: "error" };
  }
  if (!claimed) return { ok: false, reason: "invalid_token" };
  const order = claimed as PickupOrder;
  const giveBack = async () => {
    await admin.from("orders").update({ pickup_token_hash: hash }).eq("id", order.id).is("pickup_token_hash", null);
  };

  // One active pickup per order: an earlier request still waiting or approved stands
  const { data: active, error: activeErr } = await admin
    .from("dropoff_appointments")
    .select("id")
    .eq("order_id", order.id)
    .eq("kind", "pickup")
    .in("status", ["requested", "approved"])
    .limit(1);
  if (activeErr) {
    await giveBack();
    return { ok: false, reason: "error" };
  }
  if (active?.length) return { ok: false, reason: "already_requested" };

  // Open days and times as for drop-offs (lib/dropoff/availability.ts)
  if (!(await isSlotBookable(slot).catch(() => false))) {
    await giveBack();
    return { ok: false, reason: "slot_taken" };
  }

  await expireStaleHolds(admin).catch(() => []);
  const { data, error } = await admin
    .from("dropoff_appointments")
    .insert({
      kind: "pickup",
      order_id: order.id,
      prep_order_id: null,
      payment: "none",
      slot_start: slot,
      status: "requested",
      customer_name: (order.customer_name ?? "").trim() || "Customer",
      customer_email: (order.customer_email ?? "").trim().toLowerCase(),
      customer_phone: order.customer_phone?.trim() || null,
      sms_consent: false,
      cards: [],
    })
    .select("*")
    .single();
  if (error) {
    await giveBack();
    if (error.code === UNIQUE_VIOLATION) return { ok: false, reason: "slot_taken" };
    console.error("[pickup] couldn't book the pickup:", error.message);
    return { ok: false, reason: "error" };
  }
  const appt = data as DropoffAppointment;
  await admin.from("order_events").insert({
    order_id: order.id,
    event_type: "pickup_requested",
    description: `Pickup requested for ${new Date(slot).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} (New York time)`,
    is_customer_visible: false,
    created_by: "customer",
  });
  // "We got your pickup request" (no address); never fails the booking
  await sendDropoffRequestReceived(appt).catch((e) => console.error("[pickup] request-received message failed:", e));
  return { ok: true, id: appt.id, appt };
}
