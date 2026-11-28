import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { isMissingTable } from "@/lib/sms/db";

/**
 * Opt-out and opt-in state per phone (sms_opt_events, append-only: the
 * latest event is the current state; SQL: sms_opted_out(phone)).
 *
 * Keywords: the whole message, any case, ignoring surrounding quotes and
 * end punctuation ("Stop.", " stop "). Telnyx's messaging profiles act on
 * the same standard words (STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT /
 * START, UNSTOP / HELP, INFO) and block texts to an opted-out number with
 * error 40300; we keep our own record too, so nothing is even tried.
 */
const OPT_OUT_WORDS = new Set(["STOP", "STOPALL", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "OPT OUT", "OPT-OUT", "REVOKE"]);
const OPT_IN_WORDS = new Set(["START", "UNSTOP", "SUBSCRIBE", "OPTIN", "OPT IN", "OPT-IN"]);
const HELP_WORDS = new Set(["HELP", "INFO"]);

/** The whole message as one keyword, or null for anything else. Pure. */
export function parseKeyword(text: string): "opt_out" | "opt_in" | "help" | null {
  const word = String(text ?? "")
    .trim()
    .replace(/[.!?,;:"'‘’“”]+$/g, "")
    .replace(/^["'‘’“”]+/g, "")
    .replace(/\s+/g, " ")
    .toUpperCase();
  if (!word) return null;
  if (OPT_OUT_WORDS.has(word)) return "opt_out";
  if (OPT_IN_WORDS.has(word)) return "opt_in";
  if (HELP_WORDS.has(word)) return "help";
  return null;
}

/**
 * Latest event wins: true when the phone's last event is an opt-out. When
 * the check itself fails it answers true, so nobody is texted by mistake;
 * before the migration is applied it answers false (nothing is sent then).
 */
export async function isOptedOut(phoneE164: string): Promise<boolean> {
  let res;
  try {
    res = await createAdminClient()
    .from("sms_opt_events")
    .select("event")
    .eq("phone_e164", phoneE164)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1);
  } catch (err) {
    console.error("[sms] opt-out check failed:", err instanceof Error ? err.message : String(err));
    return true;
  }
  const { data, error } = res;
  if (error) {
    if (isMissingTable(error)) return false;
    // Can't tell: treat as opted out so nobody is texted by mistake
    console.error("[sms] opt-out check failed:", error.message);
    return true;
  }
  return data?.[0]?.event === "opt_out";
}

/**
 * The phone's latest opt event, or null when it has none (or the migration
 * isn't applied). Throws when it can't be read, so a caller can ask Telnyx
 * to send the webhook again.
 */
export async function latestOptEvent(phoneE164: string): Promise<{ event: "opt_out" | "opt_in"; at: string } | null> {
  const { data, error } = await createAdminClient()
    .from("sms_opt_events")
    .select("event, created_at")
    .eq("phone_e164", phoneE164)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1);
  if (error) {
    if (isMissingTable(error)) return null;
    throw new Error(`opt-out check failed: ${error.message}`);
  }
  const row = data?.[0] as { event?: string; created_at?: string } | undefined;
  if (row?.event !== "opt_out" && row?.event !== "opt_in") return null;
  return { event: row.event, at: String(row.created_at ?? "") };
}

/** Saves a STOP / START (or a carrier's opt-out). Never throws; preview mode writes nothing. */
export async function recordOptEvent(
  phoneE164: string,
  event: "opt_out" | "opt_in",
  keyword: string | null,
  source: "keyword" | "carrier" | "admin",
): Promise<{ error: string | null }> {
  if (PREVIEW_MODE) return { error: null };
  try {
    const { error } = await createAdminClient().from("sms_opt_events").insert({
      phone_e164: phoneE164,
      event,
      keyword: keyword ? keyword.slice(0, 40) : null,
      source,
    });
    if (error) {
      console.error("[sms] opt event not saved:", error.message);
      return { error: error.message };
    }
    return { error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sms] opt event not saved:", message);
    return { error: message };
  }
}
