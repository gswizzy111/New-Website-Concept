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
    if (v === "error") {
      // lib/dropoff/notify.ts gives the reason beside it
      const why = text(key === "email" ? r.emailError : r.smsNote);
      out.push(why ? `${label} failed: ${why}` : `${label} failed.`);
      continue;
    }
    if (v && typeof v === "object") {
      const e = text((v as Record<string, unknown>).error);
      if (e) out.push(`${label} failed: ${e}`);
      else if ((v as Record<string, unknown>).ok === false) out.push(`${label} failed.`);
    }
  }
  for (const [key, label] of [["emailError", "Email"], ["smsError", "Text"]] as const) {
    if (key === "emailError" && r.email === "error") continue; // reported above
    const e = text(r[key]);
    if (e) out.push(`${label} failed: ${e}`);
  }
  if (out.length === 0 && r.ok === false) out.push(`The ${what} couldn't be sent.`);
  return out;
}

/** "(201) 555-1234" from "+12015551234". */
function phoneLabel(e164: string | null | undefined): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 ?? "");
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : (e164 ?? "");
}

/** "Sat, Dec 13 at 9:00 AM" (New York) */
function sendAtLabel(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "the next opening";
  return d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
}

export type DeliveryReport = {
  /** One line per channel, for the admin: "Email sent to x@y.com." "Text sent to (201) 555-1234." */
  lines: string[];
  /** True when nothing failed (a customer with no phone or no consent is not a failure). */
  ok: boolean;
};

/**
 * What a notify call (lib/dropoff/notify.ts DropoffNotifyResult) did, in
 * plain words: where the email and text went, or exactly why not.
 */
export function deliveryReport(result: unknown): DeliveryReport {
  if (!result || typeof result !== "object") return { lines: ["Nothing was sent: no answer from the message code."], ok: false };
  const r = result as Record<string, unknown>;
  const lines: string[] = [];
  let ok = true;
  const emailTo = typeof r.emailTo === "string" ? r.emailTo : "";
  if (r.email === "ok") lines.push(`Email sent to ${emailTo || "the customer"}.`);
  else {
    ok = false;
    lines.push(`Email${emailTo ? ` to ${emailTo}` : ""} failed: ${(text(r.emailError) ?? "unknown error").replace(/\.$/, "")}.`);
  }
  const smsTo = typeof r.smsTo === "string" ? phoneLabel(r.smsTo) : "";
  const note = text(r.smsNote);
  switch (r.sms) {
    case "queued":
      lines.push(`Text sent to ${smsTo}.`);
      break;
    case "held":
      lines.push(`Text to ${smsTo} is queued for ${typeof r.smsSendAt === "string" ? sendAtLabel(r.smsSendAt) : "the next opening"} Eastern (texts go 9 AM to 8 PM).`);
      break;
    case "error":
      ok = false;
      lines.push(`Text${smsTo ? ` to ${smsTo}` : ""} failed: ${note ?? "unknown error"}`);
      break;
    default:
      // Not set up is a problem to fix; no phone or no consent is just how it is
      if (note && /set up|TELNYX/i.test(note)) ok = false;
      lines.push(`No text${smsTo ? ` to ${smsTo}` : ""}: ${note ?? "skipped."}`);
  }
  return { lines, ok };
}
