import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Helpers for the Drop-offs admin routes. The booking and notify functions
 * are owned by other modules (lib/dropoff/booking.ts, lib/dropoff/notify.ts);
 * their results are read loosely here so a failure always reaches the admin.
 */

export type ApptRow = {
  id: string;
  order_id: string | null;
  status: string;
  payment: string;
  slot_start: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  orders: { order_number: string | null; payment_status: string | null } | null;
  [key: string]: unknown;
};

export async function loadAppointment(admin: ReturnType<typeof createAdminClient>, id: string) {
  return admin
    .from("dropoff_appointments")
    .select("*, orders:orders!dropoff_appointments_order_id_fkey(order_number, payment_status)")
    .eq("id", id)
    .maybeSingle<ApptRow>();
}

const text = (v: unknown): string | null => {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (v instanceof Error) return v.message;
  if (typeof v === "object" && "message" in v && typeof (v as { message: unknown }).message === "string") return (v as { message: string }).message;
  return null;
};

/** Why a booking call failed, or null when it didn't say it failed. */
export function failureOf(result: unknown, fallback: string): string | null {
  if (result === false) return fallback;
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  if (r.ok === false) return text(r.error) ?? text(r.message) ?? (typeof r.reason === "string" ? reasonText(r.reason) : null) ?? fallback;
  return text(r.error);
}

function reasonText(reason: string): string {
  switch (reason) {
    case "slot_taken": return "That time is already taken by another appointment.";
    case "not_found": return "This request no longer exists.";
    case "not_requested":
    case "already_decided": return "This request was already decided.";
    case "unpaid": return "The order isn't paid yet.";
    default: return reason.replace(/_/g, " ");
  }
}

/**
 * The problems a send reported (email and text). Accepts the shapes a notify
 * function may return: { error }, { errors: [] }, { email: { error }, sms: { error } },
 * { emailError, smsError } or { ok: false }.
 */
export function sendProblems(result: unknown, what: string): string[] {
  if (result === false) return [`The ${what} couldn't be sent.`];
  if (!result || typeof result !== "object") return [];
  const r = result as Record<string, unknown>;
  const out: string[] = [];
  const top = text(r.error);
  if (top) out.push(`The ${what} couldn't be sent: ${top}`);
  if (Array.isArray(r.errors)) for (const e of r.errors) { const t = text(e) ?? (typeof e === "object" ? JSON.stringify(e) : null); if (t) out.push(`${what}: ${t}`); }
  for (const [key, label] of [["email", "Email"], ["sms", "Text"], ["text", "Text"]] as const) {
    const v = r[key];
    if (v === "error") { out.push(`${label} failed.`); continue; }
    if (v && typeof v === "object") {
      const e = text((v as Record<string, unknown>).error);
      if (e) out.push(`${label} failed: ${e}`);
      else if ((v as Record<string, unknown>).ok === false) out.push(`${label} failed.`);
    }
  }
  for (const [key, label] of [["emailError", "Email"], ["smsError", "Text"]] as const) {
    const e = text(r[key]);
    if (e) out.push(`${label} failed: ${e}`);
  }
  if (out.length === 0 && r.ok === false) out.push(`The ${what} couldn't be sent.`);
  return out;
}
