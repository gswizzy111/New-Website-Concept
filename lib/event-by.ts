/**
 * Who did it, in an order's history (owner, Dec 2 2026: "for when people are
 * updating cards logging them etc.. like any touchable information it says
 * which admin did this"). Every order_events row records it in `created_by`:
 * the admin's username for an admin action, or one of the names below.
 * Pure: safe in client components and tests (lib/admin-actor.ts reads the
 * signed-in admin on the server).
 */

/** Jobs, webhooks and automatic steps (auto-complete, In Progress on a move). */
export const SYSTEM_ACTOR = "system";
/** What the customer did (their checkout, their account). */
export const CUSTOMER_ACTOR = "customer";

/**
 * A staff line with the admin named, the way the history words it:
 * "Received 3 of 5 cards: Gold bag CD-2549-G (3)" -> "Received 3 of 5 cards
 * by gavin: Gold bag CD-2549-G (3)"; without a colon, " by gavin" at the end
 * (before a closing period). No name: the text as is.
 */
export function withBy(text: string, by: string | null | undefined): string {
  const who = by?.trim();
  if (!who) return text;
  const colon = text.indexOf(":");
  if (colon > 0) return `${text.slice(0, colon)} by ${who}${text.slice(colon)}`;
  return text.endsWith(".") ? `${text.slice(0, -1)} by ${who}.` : `${text} by ${who}`;
}
