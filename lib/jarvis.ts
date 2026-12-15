import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { ORDER_STATUSES } from "@/lib/constants";
import { isNotWorkedOn } from "@/lib/intake/no-work";
import { AUTO_COMPLETE_FROM, PAID } from "@/lib/intake/order-autocomplete";
import { noWorkText } from "@/lib/intake/stage-plan";

/**
 * Jarvis, the owner's voice assistant, marks a card done (owner, Dec 15 2026).
 * One ability only, through /api/jarvis/cards/[id]/done: no admin session, no
 * other route accepts its key. The site holds only the key's SHA-256
 * (`JARVIS_KEY_SHA256` in Netlify); the key itself is on the owner's computer.
 * Without that variable the route is closed.
 */

/** Who the order history names ("Marked done by Jarvis: ..."). */
export const JARVIS_ACTOR = "Jarvis";

export function isJarvis(request: Request): boolean {
  const want = process.env.JARVIS_KEY_SHA256?.trim().toLowerCase() ?? "";
  const key = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!/^[0-9a-f]{64}$/.test(want) || !key) return false;
  return timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(want, "hex"));
}

export type JarvisCard = {
  card: string;
  orderNumber: string | null;
  customer: string | null;
  orderStatus: string | null;
  done: boolean;
  /** Why it can't be marked done (refunded, DO NOT WORK / DNG). */
  blocked?: string;
  /** Marking it done now completes the order, which tells the customer. */
  completesOrder: boolean;
  /** The order has an email address for that. */
  hasEmail: boolean;
};

/** What Jarvis reads back before asking "Mark it done?". Reads only; null when there is no such card. */
export async function jarvisCard(admin: SupabaseClient, cardId: string): Promise<JarvisCard | null> {
  const { data: card, error } = await admin.from("cards").select("id, order_id, card_name, completed, status, tier").eq("id", cardId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!card) return null;
  const [order, cards] = await Promise.all([
    admin.from("orders").select("order_number, customer_name, customer_email, status, payment_status").eq("id", card.order_id).maybeSingle(),
    fetchAll((from, to) => admin.from("cards").select("id, completed, status, tier").eq("order_id", card.order_id).order("id").range(from, to)),
  ]);
  if (order.error) throw new Error(order.error.message);
  const o = order.data;
  const blocked = noWorkText(card);
  // The same rule as completeOrderIfAllDone, as if this card were done
  const othersDone = cards.every((c) => c.id === card.id || isNotWorkedOn(c) || c.completed === true);
  return {
    card: card.card_name?.trim() || "a card with no name",
    orderNumber: o?.order_number ?? null,
    customer: o?.customer_name?.trim() || null,
    orderStatus: ORDER_STATUSES[o?.status as keyof typeof ORDER_STATUSES]?.label ?? o?.status ?? null,
    done: card.completed === true,
    ...(blocked ? { blocked } : {}),
    completesOrder: !card.completed && !blocked && othersDone
      && (AUTO_COMPLETE_FROM as readonly string[]).includes(o?.status ?? "") && PAID.includes(o?.payment_status ?? ""),
    hasEmail: !!o?.customer_email?.trim(),
  };
}
