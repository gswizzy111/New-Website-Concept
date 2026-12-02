import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminSession } from "@/lib/admin-auth";
import { CUSTOMER_ACTOR, SYSTEM_ACTOR } from "@/lib/event-by";

/**
 * Who did it (the owner, Dec 2 2026: "like any touchable information it says
 * which admin did this"). The name written to order_events.created_by for a
 * change made from the admin: the admin's username; a support member's name
 * (else their email); an accountant's email. null when nobody is signed in.
 * Jobs and webhooks write ACTOR_SYSTEM, customer actions ACTOR_CUSTOMER.
 * Never shown on customer pages.
 */
export async function adminActor(): Promise<string | null> {
  const session = await getAdminSession();
  if (!session) return null;
  if (session.preview) return session.username; // an admin in "View as Support" is still that admin
  if (session.role === "support") return session.name?.trim() || session.username;
  return session.username;
}

/** The same names as lib/event-by.ts (pure, for client code and tests). */
export const ACTOR_SYSTEM = SYSTEM_ACTOR;
export const ACTOR_CUSTOMER = CUSTOMER_ACTOR;

/** The name a history line's text uses for the admin ("admin" if nobody is known). */
export function actorText(by: string | null | undefined): string {
  return by?.trim() || "admin";
}

/**
 * A staff-only history line (is_customer_visible false) for a change made in
 * the admin, with `created_by`. The change is already saved, so a line that
 * can't be written is reported in the server log and never fails the request.
 */
export async function logStaffEvent(
  admin: SupabaseClient,
  line: { orderId: string; eventType: string; description: string; by: string | null; metadata?: Record<string, unknown> },
): Promise<void> {
  const { error } = await admin.from("order_events").insert({
    order_id: line.orderId,
    event_type: line.eventType,
    description: line.description,
    is_customer_visible: false,
    created_by: line.by,
    ...(line.metadata ? { metadata: line.metadata } : {}),
  });
  if (error) console.error(`[history] ${line.eventType} not logged for order ${line.orderId}:`, error.message);
}

/** "+2", "−1", "+1/−1": photos added and removed between two lists (empty when the same set). */
export function photoChange(before: readonly string[] | null | undefined, after: readonly string[] | null | undefined): string {
  const was = new Set((before ?? []).filter(Boolean));
  const now = new Set((after ?? []).filter(Boolean));
  const added = [...now].filter((u) => !was.has(u)).length;
  const removed = [...was].filter((u) => !now.has(u)).length;
  return [added ? `+${added}` : "", removed ? `−${removed}` : ""].filter(Boolean).join("/");
}
