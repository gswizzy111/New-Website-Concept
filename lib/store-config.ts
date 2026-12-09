import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The Kit Club price as stored in store_config, or null when there is no row
 * or the read fails. Structured data uses this so it never publishes the
 * fallback; getSubscriptionPriceCents() behaves exactly as before.
 */
export async function readSubscriptionPriceCents(): Promise<number | null> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("store_config")
      .select("value")
      .eq("key", "subscription_price_cents")
      .single();
    if (data?.value) return parseInt(data.value, 10);
  } catch {}
  return null;
}

export async function getSubscriptionPriceCents(): Promise<number> {
  return (await readSubscriptionPriceCents()) ?? 8999;
}

export async function getRestorationsOpen(): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("store_config")
      .select("value")
      .eq("key", "restorations_open")
      .single();
    if (data?.value === "false") return false;
  } catch {}
  return true;
}

export async function getSlotsOpenedAt(): Promise<string | null> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("store_config")
      .select("value")
      .eq("key", "slots_opened_at")
      .single();
    return data?.value ?? null;
  } catch {}
  return null;
}

/** Whether the site-wide "sold out, join the waitlist?" pop-up shows (Store Settings). Off if unreadable. */
export async function getSoldOutPopupOn(): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("store_config")
      .select("value")
      .eq("key", "sold_out_popup")
      .single();
    return data?.value === "true";
  } catch {}
  return false;
}
