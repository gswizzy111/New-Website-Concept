import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { rescheduleWithToken } from "@/lib/dropoff/booking";
import { sendDropoffRequestReceived, type DropoffNotifyAppointment } from "@/lib/dropoff/notify";

// POST { token, slot }: picks a new drop-off time with the one-time link from
// the "Please pick a new drop-off time" email (rescheduleWithToken in
// lib/dropoff/booking.ts checks and spends the token). The new time is a
// request again until an admin approves it, so it sends the "request
// received" message (no address).
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  slot_taken: "That time was just taken. Please pick another one.",
  invalid_slot: "That time isn't available. Please pick another one.",
  invalid_token: "This link has already been used or has expired. Reply to our email and we'll help you find a time.",
  used_token: "This link has already been used or has expired. Reply to our email and we'll help you find a time.",
  expired_token: "This link has already been used or has expired. Reply to our email and we'll help you find a time.",
};
const FALLBACK = "We couldn't change your drop-off time. Please try again, or reply to our email.";

function noStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  let body: { token?: unknown; slot?: unknown };
  try {
    body = await request.json();
  } catch {
    return noStore({ error: "Invalid request." }, 400);
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const slot = typeof body.slot === "string" ? body.slot.trim() : "";
  if (!token || token.length > 200) return noStore({ error: MESSAGES.invalid_token, reason: "invalid_token" }, 400);
  if (!slot || !Number.isFinite(Date.parse(slot))) return noStore({ error: MESSAGES.invalid_slot, reason: "invalid_slot" }, 400);

  let result: unknown;
  try {
    result = await rescheduleWithToken(token, new Date(slot).toISOString());
  } catch (err) {
    console.error("[dropoff reschedule] failed:", err);
    return noStore({ error: FALLBACK }, 500);
  }

  const r = (result ?? {}) as { ok?: boolean; id?: unknown; reason?: unknown };
  if (r.ok !== true) {
    const reason = typeof r.reason === "string" ? r.reason : "failed";
    const status = reason === "slot_taken" ? 409 : 400;
    return noStore({ error: MESSAGES[reason] ?? FALLBACK, reason }, status);
  }

  // Tell the customer the new request is in (never holds up the answer on failure)
  if (typeof r.id === "string" && r.id) {
    try {
      const { data: appt } = await createAdminClient().from("dropoff_appointments").select("*").eq("id", r.id).maybeSingle();
      if (appt) await sendDropoffRequestReceived(appt as DropoffNotifyAppointment);
    } catch (err) {
      console.error("[dropoff reschedule] request-received message failed:", err);
    }
  }

  return noStore({ ok: true, slot: new Date(slot).toISOString() });
}
