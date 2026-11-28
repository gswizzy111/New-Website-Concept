import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { toE164 } from "@/lib/sms/phone";
import { SMS_CONSENT_VERSION, type SmsConsentSource } from "@/lib/sms/consent-text";

/**
 * Saves one text-message consent (sms_consents, append-only) with the exact
 * wording the customer saw. Call it after the order (or waitlist) row
 * exists, and never let it hold up or fail the request: it never throws,
 * logs a failed insert with console.error and answers { error }. No phone,
 * or preview mode: nothing happens. A new consent doesn't undo an earlier
 * STOP: that number gets texts again only after it texts START (Telnyx
 * blocks it until then too).
 */
export async function recordSmsConsent(i: {
  phone: string;
  email?: string | null;
  source: SmsConsentSource;
  consentText: string;
  orderId?: string | null;
  waitlistId?: string | null;
}): Promise<{ error: string | null }> {
  try {
    if (PREVIEW_MODE) return { error: null };
    if (!String(i.phone ?? "").trim()) return { error: null };
    const phone = toE164(i.phone);
    if (!phone) return { error: "Not a US or Canada phone number, so no text consent was saved." };
    if (!String(i.consentText ?? "").trim()) return { error: "No consent wording." };
    const { error } = await createAdminClient().from("sms_consents").insert({
      phone_e164: phone,
      phone_raw: String(i.phone).trim().slice(0, 40),
      email: (typeof i.email === "string" ? i.email.trim().toLowerCase() : "") || null,
      order_id: i.orderId ?? null,
      waitlist_id: i.waitlistId ?? null,
      source: i.source,
      consent_text: i.consentText,
      consent_version: SMS_CONSENT_VERSION,
    });
    if (error) {
      console.error("[sms] consent not saved:", error.message);
      return { error: error.message };
    }
    return { error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sms] consent not saved:", message);
    return { error: message };
  }
}
