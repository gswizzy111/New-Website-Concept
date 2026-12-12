import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { addCalendarDays, isDay } from "@/lib/intake/business-days";
import { CHECKOUT_SESSION_MINUTES } from "@/lib/tier-slots";
import { BOOKING_DAYS_AHEAD, isClosedDay, isSlotInWindow, normalizeSlotIso, slotDay, slotsForDay } from "@/lib/dropoff/area";
import { getClosedDays } from "@/lib/dropoff/closed-days";

/**
 * Drop-off slot availability (docs/dropoff/SPEC.md). A slot is free when it is
 * inside the booking window, not on a closed day (Sundays and the owner's
 * blocked days, lib/dropoff/closed-days.ts) and no appointment holds it
 * (requested or approved). Online-pay requests whose order is still unpaid after the
 * checkout hour + 5 minutes are expired first, which frees their slots.
 */

type Admin = ReturnType<typeof createAdminClient>;

/** How long an unpaid online request holds its slot. */
export const ONLINE_HOLD_MINUTES = CHECKOUT_SESSION_MINUTES + 30; // room for a late or retried webhook

/** closed: the whole day is closed (Sunday or blocked), so the UI can say "Closed". */
export type SlotAvailability = { iso: string; available: boolean; closed?: boolean };

/**
 * Sets stale online holds to 'expired' and returns their ids. Safe to call
 * often (availability reads, booking, the reminder cron). If the write is
 * refused (preview mode) the ids are still returned, so callers can treat
 * those slots as free.
 */
export async function expireStaleHolds(admin: Admin = createAdminClient(), now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - ONLINE_HOLD_MINUTES * 60_000).toISOString();
  const { data: rows, error } = await admin
    .from("dropoff_appointments")
    .select("id, order_id")
    .eq("status", "requested")
    .eq("payment", "online")
    .lt("created_at", cutoff)
    .limit(500);
  if (error || !rows?.length) return [];

  const orderIds = [...new Set(rows.map((r) => r.order_id).filter((v): v is string => !!v))];
  const paid = new Set<string>();
  if (orderIds.length) {
    const { data: orders, error: ordersErr } = await admin.from("orders").select("id, payment_status").in("id", orderIds);
    if (ordersErr) return []; // can't tell who paid: expire nothing
    for (const o of orders ?? []) if (o.payment_status === "paid") paid.add(o.id);
  }
  const stale = rows.filter((r) => !r.order_id || !paid.has(r.order_id)).map((r) => r.id);
  if (!stale.length) return [];

  const { error: updErr } = await admin
    .from("dropoff_appointments")
    .update({ status: "expired" })
    .in("id", stale)
    .eq("status", "requested");
  if (updErr && updErr.code !== "PREVIEW") {
    console.error("dropoff: could not expire stale holds", updErr.message);
    return []; // still held in the database: don't offer those slots
  }
  return stale;
}

/** Slot starts (normalized ISO) held between two instants, minus the given expired ids. */
async function heldSlots(admin: Admin, fromIso: string, toIso: string, ignoreIds: ReadonlySet<string>): Promise<Set<string> | null> {
  const { data, error } = await admin
    .from("dropoff_appointments")
    .select("id, slot_start")
    .in("status", ["requested", "approved"])
    .gte("slot_start", fromIso)
    .lte("slot_start", toIso)
    .limit(1000);
  if (error) return null;
  const held = new Set<string>();
  for (const r of data ?? []) {
    if (ignoreIds.has(r.id)) continue;
    const iso = normalizeSlotIso(r.slot_start);
    if (iso) held.add(iso);
  }
  return held;
}

/**
 * Each New York day from fromYmd (days of them, 1-31) with its 16 slots and
 * whether each can be booked. If the database can't be read every slot shows
 * as unavailable (the unique index still guards bookings).
 */
export async function getAvailability(fromYmd: string, days: number): Promise<Record<string, SlotAvailability[]>> {
  const count = Math.min(Math.max(Math.floor(Number(days) || 0), 1), BOOKING_DAYS_AHEAD + 1);
  if (!isDay(fromYmd)) return {};
  const dayList = Array.from({ length: count }, (_, i) => addCalendarDays(fromYmd, i));
  const slotsByDay = dayList.map((d) => [d, slotsForDay(d)] as const);
  const all = slotsByDay.flatMap(([, s]) => s);

  const now = new Date();
  const admin = createAdminClient();
  let held: Set<string> | null = null;
  let closedList: string[] | null = null;
  try {
    const expired = new Set(await expireStaleHolds(admin, now));
    [held, closedList] = await Promise.all([heldSlots(admin, all[0], all[all.length - 1], expired), getClosedDays(admin)]);
  } catch (e) {
    console.error("dropoff: availability read failed", e);
  }

  const out: Record<string, SlotAvailability[]> = {};
  for (const [day, slots] of slotsByDay) {
    if (isClosedDay(day, closedList ?? [])) {
      out[day] = slots.map((iso) => ({ iso, available: false, closed: true }));
      continue;
    }
    out[day] = slots.map((iso) => ({ iso, available: held !== null && closedList !== null && !held.has(iso) && isSlotInWindow(iso, now) }));
  }
  return out;
}

/** True when the slot's New York day is closed (Sunday or blocked), or the closed days can't be read. */
export async function isSlotOnClosedDay(iso: string, admin: Admin = createAdminClient()): Promise<boolean> {
  const day = slotDay(iso);
  if (!day) return true;
  const closed = await getClosedDays(admin);
  return closed === null || isClosedDay(day, closed);
}

/** A valid slot start, inside the booking window, not on a closed day and not held by anyone. */
export async function isSlotBookable(iso: string): Promise<boolean> {
  const norm = normalizeSlotIso(iso);
  if (!norm || !isSlotInWindow(norm)) return false;
  const admin = createAdminClient();
  try {
    if (await isSlotOnClosedDay(norm, admin)) return false;
    const expired = new Set(await expireStaleHolds(admin));
    const held = await heldSlots(admin, norm, norm, expired);
    return held !== null && !held.has(norm);
  } catch {
    return false;
  }
}

/**
 * A customer who left Stripe and came back still holds their own unpaid online
 * request for the slot. Cancel those holds (same email, same slot, order not
 * paid) so they can check out again for the same time.
 */
export async function releaseOwnUnpaidHolds(slotIso: string, email: string): Promise<void> {
  const norm = normalizeSlotIso(slotIso);
  const mail = (email ?? "").trim().toLowerCase();
  if (!norm || !mail) return;
  const admin = createAdminClient();
  const { data: rows, error } = await admin
    .from("dropoff_appointments")
    .select("id, order_id, customer_email")
    .eq("slot_start", norm)
    .eq("status", "requested")
    .eq("payment", "online")
    .limit(20);
  if (error || !rows?.length) return;
  const mine = rows.filter((r) => (r.customer_email ?? "").trim().toLowerCase() === mail);
  if (!mine.length) return;
  const orderIds = mine.map((r) => r.order_id).filter((v): v is string => !!v);
  const paid = new Set<string>();
  if (orderIds.length) {
    const { data: orders, error: oErr } = await admin.from("orders").select("id, payment_status").in("id", orderIds);
    if (oErr) return;
    for (const o of orders ?? []) if (o.payment_status === "paid") paid.add(o.id);
  }
  const ids = mine.filter((r) => !r.order_id || !paid.has(r.order_id)).map((r) => r.id);
  if (!ids.length) return;
  const { error: updErr } = await admin.from("dropoff_appointments").update({ status: "cancelled" }).in("id", ids).eq("status", "requested");
  if (updErr && updErr.code !== "PREVIEW") console.error("dropoff: could not release the customer's own hold", updErr.message);
}
