/**
 * Text-message opt-in on the restoration waitlist (pure: no network, no
 * database). The form and its API route share it, so the browser and the
 * server agree on when a phone is good enough for texts.
 */
import { toE164 } from "@/lib/sms/phone";

/**
 * The phone stays optional, but once the text box is ticked it must be a
 * number we can text (lib/sms/phone.ts: US or Canada, +1). Only a real `true`
 * counts as ticked. Returns what to fix, or null when the sign-up can go ahead.
 */
export function waitlistSmsProblem(phone: string | null | undefined, smsOptIn: unknown): string | null {
  if (smsOptIn !== true) return null;
  if (!(phone ?? "").trim()) return "Enter your phone number to get a text, or untick the text box.";
  if (!toE164(phone)) return "Texts need a 10-digit US phone number. Check the number, or untick the text box.";
  return null;
}
