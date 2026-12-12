import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { siteUrl } from "@/lib/site-url";
import { isSlotInWindow, normalizeSlotIso } from "@/lib/dropoff/area";
import { expireStaleHolds, isSlotOnClosedDay } from "@/lib/dropoff/availability";

/*
 * README: drop-off appointment bookings (docs/dropoff/SPEC.md).
 *
 * Table public.dropoff_appointments (supabase/migrations/20261212_dropoff_appointments.sql).
 * One active appointment (requested or approved) per slot start, enforced by
 * the partial unique index dropoff_one_active_per_slot; an insert that hits it
 * (23505) is reported as 'slot_taken'. Stale unpaid online holds are expired
 * before every insert (lib/dropoff/availability.ts). Slots on closed days
 * (Sundays, the owner's blocked days) are refused as 'invalid_slot'.
 *
 * - createDropoffRequest(input): checkout calls this with the order it just
 *   created (status 'requested'). Prep orders live in public.orders: pass the
 *   order id as orderId for both kinds; for kind 'prep' it is also written to
 *   prep_order_id. Orders themselves store inbound_method = 'dropoff_appt'.
 * - approveAppointment(id, adminName): requested -> approved. Online requests
 *   are refused ('unpaid') until orders.payment_status = 'paid'. Sends nothing:
 *   the caller sends the approval (lib/dropoff/notify.ts) and sets
 *   approval_sent_at.
 * - declineAppointment(id, adminName, note?): requested/approved -> declined,
 *   frees the slot, mints a one-time reschedule token (SHA-256 stored) and
 *   returns the /dropoff/reschedule link for the caller to send.
 * - rescheduleWithToken(token, iso): uses the token once; books the new slot
 *   as a new 'requested' row copying the declined one.
 *
 * decided_at / decided_by record approvals and declines (the spec's
 * "approved_at/approved_by"). In preview mode every write is refused, and
 * these return { ok: false, reason: 'preview' }.
 */

type Admin = ReturnType<typeof createAdminClient>;

/** "pickup": a pickup of finished cards (lib/pickup-server.ts), booked by token, not at checkout */
export type DropoffKind = "restoration" | "prep" | "pickup";
/** "none": a pickup (nothing to pay; never expired as an unpaid online hold) */
export type DropoffPayment = "online" | "cash" | "none";
export type DropoffStatus = "requested" | "approved" | "declined" | "cancelled" | "expired";

export type DropoffCard = { name: string; set: string; year: string; value_cents: number; notes: string };

export type DropoffAppointment = {
  id: string;
  order_id: string | null;
  prep_order_id: string | null;
  kind: DropoffKind;
  slot_start: string;
  status: DropoffStatus;
  payment: DropoffPayment;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  sms_consent: boolean;
  cards: DropoffCard[];
  customer_note: string | null;
  admin_note: string | null;
  decided_at: string | null;
  decided_by: string | null;
  reminder_sent_at: string | null;
  approval_sent_at: string | null;
  reschedule_token_hash: string | null;
  /** The order's inbound_method when the customer switched it to a drop-off (lib/dropoff/switch.ts) */
  switched_from?: string | null;
  created_at: string;
};

export type DropoffRequestInput = {
  kind: DropoffKind;
  /** The order (restoration or prep; both are rows in public.orders). */
  orderId: string | null;
  payment: DropoffPayment;
  /** A slot start from slotsForDay(). */
  slotIso: string;
  customerName: string;
  customerEmail: string;
  customerPhone?: string | null;
  smsConsent?: boolean;
  /** Cash form rows; ignored shape problems are cleaned, not rejected. */
  cards?: Array<Partial<DropoffCard> & { value_cents?: number | string | null }>;
  customerNote?: string | null;
};

type Fail<R extends string> = { ok: false; reason: R | "preview" | "error" };

export type CreateResult = { ok: true; id: string } | Fail<"slot_taken" | "invalid_slot">;
export type ApproveResult = { ok: true; appt: DropoffAppointment } | Fail<"not_found" | "not_requested" | "unpaid">;
export type DeclineResult =
  | { ok: true; appt: DropoffAppointment; rescheduleToken: string; rescheduleUrl: string }
  | Fail<"not_found" | "not_active">;
export type RescheduleResult = { ok: true; id: string; appt: DropoffAppointment } | Fail<"invalid_token" | "invalid_slot" | "slot_taken">;

const UNIQUE_VIOLATION = "23505";
const MAX_CARDS = 200;

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const text = (v: unknown, max: number): string => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);
const textOrNull = (v: unknown, max: number): string | null => text(v, max) || null;

/** Cash-form rows cleaned to [{name,set,year,value_cents,notes}]; rows with no name are dropped. */
export function cleanCards(cards: DropoffRequestInput["cards"]): DropoffCard[] {
  if (!Array.isArray(cards)) return [];
  const out: DropoffCard[] = [];
  for (const c of cards.slice(0, MAX_CARDS)) {
    if (!c || typeof c !== "object") continue;
    const name = text(c.name, 200);
    if (!name) continue;
    const cents = Math.round(Number(c.value_cents));
    out.push({
      name,
      set: text(c.set, 200),
      year: text(c.year, 10),
      value_cents: Number.isFinite(cents) && cents >= 0 && cents <= 100_000_000 ? cents : 0,
      notes: text(c.notes, 1000),
    });
  }
  return out;
}

const refused = (code: string | undefined): boolean => PREVIEW_MODE || code === "PREVIEW";

/** Books a slot as a request (status 'requested'). */
export async function createDropoffRequest(input: DropoffRequestInput): Promise<CreateResult> {
  const slot = normalizeSlotIso(input.slotIso);
  if (!slot || !isSlotInWindow(slot)) return { ok: false, reason: "invalid_slot" };
  if (input.kind !== "restoration" && input.kind !== "prep") return { ok: false, reason: "error" };
  if (input.payment !== "online" && input.payment !== "cash") return { ok: false, reason: "error" };
  const name = text(input.customerName, 200);
  const email = text(input.customerEmail, 320).toLowerCase();
  if (!name || !email) return { ok: false, reason: "error" };
  if (PREVIEW_MODE) return { ok: false, reason: "preview" };

  const admin = createAdminClient();
  if (await isSlotOnClosedDay(slot, admin)) return { ok: false, reason: "invalid_slot" };
  await expireStaleHolds(admin).catch(() => []);
  const { data, error } = await admin
    .from("dropoff_appointments")
    .insert({
      kind: input.kind,
      order_id: input.orderId ?? null,
      prep_order_id: input.kind === "prep" ? input.orderId ?? null : null,
      payment: input.payment,
      slot_start: slot,
      status: "requested",
      customer_name: name,
      customer_email: email,
      customer_phone: textOrNull(input.customerPhone, 40),
      sms_consent: !!input.smsConsent,
      cards: cleanCards(input.cards),
      customer_note: textOrNull(input.customerNote, 2000),
    })
    .select("id")
    .single();
  if (error) {
    if (error.code === UNIQUE_VIOLATION) return { ok: false, reason: "slot_taken" };
    if (refused(error.code)) return { ok: false, reason: "preview" };
    console.error("dropoff: could not save the request", error.message);
    return { ok: false, reason: "error" };
  }
  return { ok: true, id: data.id as string };
}

async function loadAppointment(admin: Admin, id: string): Promise<DropoffAppointment | null> {
  const { data } = await admin.from("dropoff_appointments").select("*").eq("id", id).maybeSingle();
  return (data as DropoffAppointment | null) ?? null;
}

async function orderPaid(admin: Admin, orderId: string | null): Promise<boolean> {
  if (!orderId) return false;
  const { data } = await admin.from("orders").select("payment_status").eq("id", orderId).maybeSingle();
  return data?.payment_status === "paid";
}

/** Approves a request. Online requests must be paid first. */
export async function approveAppointment(id: string, adminName: string): Promise<ApproveResult> {
  if (PREVIEW_MODE) return { ok: false, reason: "preview" };
  const admin = createAdminClient();
  const appt = await loadAppointment(admin, id);
  if (!appt) return { ok: false, reason: "not_found" };
  if (appt.status !== "requested") return { ok: false, reason: "not_requested" };
  if (appt.payment === "online" && !(await orderPaid(admin, appt.order_id))) return { ok: false, reason: "unpaid" };

  const { data, error } = await admin
    .from("dropoff_appointments")
    .update({ status: "approved", decided_at: new Date().toISOString(), decided_by: text(adminName, 200) || null })
    .eq("id", id)
    .eq("status", "requested")
    .select("*")
    .maybeSingle();
  if (error) {
    if (refused(error.code)) return { ok: false, reason: "preview" };
    console.error("dropoff: could not approve", error.message);
    return { ok: false, reason: "error" };
  }
  if (!data) return { ok: false, reason: "not_requested" };
  return { ok: true, appt: data as DropoffAppointment };
}

/** Declines a request (or an approved appointment), frees its slot and mints a reschedule link. */
export async function declineAppointment(id: string, adminName: string, note?: string | null): Promise<DeclineResult> {
  if (PREVIEW_MODE) return { ok: false, reason: "preview" };
  const admin = createAdminClient();
  const token = randomBytes(32).toString("base64url");
  const patch: Record<string, unknown> = {
    status: "declined",
    decided_at: new Date().toISOString(),
    decided_by: text(adminName, 200) || null,
    reschedule_token_hash: sha256(token),
  };
  const adminNote = textOrNull(note, 2000);
  if (adminNote) patch.admin_note = adminNote;

  const { data, error } = await admin
    .from("dropoff_appointments")
    .update(patch)
    .eq("id", id)
    .in("status", ["requested", "approved"])
    .select("*")
    .maybeSingle();
  if (error) {
    if (refused(error.code)) return { ok: false, reason: "preview" };
    console.error("dropoff: could not decline", error.message);
    return { ok: false, reason: "error" };
  }
  if (!data) {
    const exists = await loadAppointment(admin, id);
    return { ok: false, reason: exists ? "not_active" : "not_found" };
  }
  return {
    ok: true,
    appt: data as DropoffAppointment,
    rescheduleToken: token,
    rescheduleUrl: `${siteUrl()}/dropoff/reschedule?token=${encodeURIComponent(token)}`,
  };
}

/** The declined appointment a reschedule token belongs to (for showing the page); null if unused/unknown. */
export async function appointmentForRescheduleToken(token: string): Promise<DropoffAppointment | null> {
  if (!token || token.length > 200) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("dropoff_appointments")
    .select("*")
    .eq("reschedule_token_hash", sha256(token))
    .eq("status", "declined")
    .maybeSingle();
  return (data as DropoffAppointment | null) ?? null;
}

/** Uses a one-time reschedule token: books iso as a new request copying the declined appointment. */
export async function rescheduleWithToken(token: string, iso: string): Promise<RescheduleResult> {
  if (!token || token.length > 200) return { ok: false, reason: "invalid_token" };
  const slot = normalizeSlotIso(iso);
  if (!slot || !isSlotInWindow(slot)) return { ok: false, reason: "invalid_slot" };
  if (PREVIEW_MODE) return { ok: false, reason: "preview" };

  const admin = createAdminClient();
  if (await isSlotOnClosedDay(slot, admin)) return { ok: false, reason: "invalid_slot" };
  const hash = sha256(token);
  // Claim the token first, so it works once
  const { data: old, error: claimErr } = await admin
    .from("dropoff_appointments")
    .update({ reschedule_token_hash: null })
    .eq("reschedule_token_hash", hash)
    .eq("status", "declined")
    .select("*")
    .maybeSingle();
  if (claimErr) {
    if (refused(claimErr.code)) return { ok: false, reason: "preview" };
    return { ok: false, reason: "error" };
  }
  if (!old) return { ok: false, reason: "invalid_token" };
  const prev = old as DropoffAppointment;
  const giveBack = async () => {
    await admin.from("dropoff_appointments").update({ reschedule_token_hash: hash }).eq("id", prev.id).is("reschedule_token_hash", null);
  };

  await expireStaleHolds(admin).catch(() => []);
  const { data, error } = await admin
    .from("dropoff_appointments")
    .insert({
      kind: prev.kind,
      order_id: prev.order_id,
      prep_order_id: prev.prep_order_id,
      payment: prev.payment,
      slot_start: slot,
      status: "requested",
      customer_name: prev.customer_name,
      customer_email: prev.customer_email,
      customer_phone: prev.customer_phone,
      sms_consent: prev.sms_consent,
      cards: prev.cards ?? [],
      customer_note: prev.customer_note,
      // A switched order stays a switch (approval then sets its inbound_method)
      ...(prev.switched_from ? { switched_from: prev.switched_from } : {}),
    })
    .select("*")
    .single();
  if (error) {
    await giveBack();
    if (error.code === UNIQUE_VIOLATION) return { ok: false, reason: "slot_taken" };
    console.error("dropoff: could not reschedule", error.message);
    return { ok: false, reason: "error" };
  }
  return { ok: true, id: data.id as string, appt: data as DropoffAppointment };
}
