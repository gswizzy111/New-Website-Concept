import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { DROPOFF_CLOSED_DAYS_KEY, cleanClosedDays } from "@/lib/dropoff/area";

/**
 * The owner's blocked drop-off days (docs/dropoff/SPEC.md), kept in
 * store_config under 'dropoff_closed_days' as a JSON array of "YYYY-MM-DD"
 * New York days and edited on /admin/dropoffs. Sundays are always closed
 * and are not stored (isClosedDay() in lib/dropoff/area.ts covers both).
 */

type Admin = ReturnType<typeof createAdminClient>;

/**
 * The blocked days, sorted. [] when the key isn't set; null when it can't be
 * read, so callers treat every day as unbookable rather than guess.
 */
export async function getClosedDays(admin: Admin = createAdminClient()): Promise<string[] | null> {
  try {
    const { data, error } = await admin.from("store_config").select("value").eq("key", DROPOFF_CLOSED_DAYS_KEY).maybeSingle();
    if (error) {
      console.error("dropoff: could not read closed days", error.message);
      return null;
    }
    if (!data?.value) return [];
    return cleanClosedDays(JSON.parse(data.value));
  } catch (e) {
    console.error("dropoff: closed days unreadable", e);
    return null;
  }
}

/** Saves the blocked days (cleaned, sorted, no repeats) and returns what was stored. */
export async function saveClosedDays(days: unknown, admin: Admin = createAdminClient()): Promise<{ ok: true; days: string[] } | { ok: false; error: string }> {
  const clean = cleanClosedDays(days);
  const { error } = await admin
    .from("store_config")
    .upsert({ key: DROPOFF_CLOSED_DAYS_KEY, value: JSON.stringify(clean), updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) return { ok: false, error: error.message };
  return { ok: true, days: clean };
}
