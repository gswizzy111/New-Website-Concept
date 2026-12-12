import { NextResponse } from "next/server";
import { requestPickupWithToken } from "@/lib/pickup-server";

// POST { token, slot }: requests a pickup time with the one-time link from the
// "Your cards are ready for pickup" email (lib/pickup-server.ts spends the
// token and books the slot as a pickup request). The time is a request until
// an admin approves it on /admin/dropoffs; the "request received" message goes
// out (no address).
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  slot_taken: "That time was just taken. Please pick another one.",
  invalid_slot: "That time isn't available. Please pick another one.",
  invalid_token: "This link has already been used or has expired. Reply to our email and we'll help you find a time.",
  already_requested: "You already have a pickup time requested or confirmed. Reply to our email if you need to change it.",
};
const FALLBACK = "We couldn't save your pickup time. Please try again, or reply to our email.";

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

  let result: Awaited<ReturnType<typeof requestPickupWithToken>>;
  try {
    result = await requestPickupWithToken(token, new Date(slot).toISOString());
  } catch (err) {
    console.error("[pickup request] failed:", err);
    return noStore({ error: FALLBACK }, 500);
  }
  if (!result.ok) {
    const status = result.reason === "slot_taken" || result.reason === "already_requested" ? 409 : result.reason === "error" ? 500 : 400;
    return noStore({ error: MESSAGES[result.reason] ?? FALLBACK, reason: result.reason }, status);
  }
  return noStore({ ok: true, slot: result.appt.slot_start });
}
