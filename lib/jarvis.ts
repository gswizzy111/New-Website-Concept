import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { ORDER_STATUSES } from "@/lib/constants";
import { isNotWorkedOn } from "@/lib/intake/no-work";
import { AUTO_COMPLETE_FROM, PAID } from "@/lib/intake/order-autocomplete";
import { noWorkText } from "@/lib/intake/stage-plan";
import { takesCardOut } from "@/lib/intake/tracking/bag-home";
import { previewMove } from "@/lib/intake/tracking/moves";

/**
 * Jarvis, the owner's voice assistant, marks a card done, moves a card and
 * checks in cards that came (owner, Dec 15 2026). Only through
 * /api/jarvis/cards/[id]/done and /move, and /api/jarvis/orders/[id]/check-in
 * and /labels (lib/jarvis-check-in.ts): no admin session, no other route
 * accepts its key. The site holds only the key's SHA-256
 * (`JARVIS_KEY_SHA256` in Netlify); the key itself is on the owner's computer.
 * Without that variable the routes are closed.
 *
 * His mom's computer has its own key (`JARVIS_CHECK_IN_KEY_SHA256`), which
 * opens only /api/jarvis/orders: it checks packages in and prints their labels,
 * and can't mark cards done or move them. Delete that variable and redeploy to
 * turn only her computer off.
 */

/** Who the order history names ("Marked done by Jarvis: ..."). */
export const JARVIS_ACTOR = "Jarvis";

function holdsKey(request: Request, sha256: string | undefined): boolean {
  const want = sha256?.trim().toLowerCase() ?? "";
  const key = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!/^[0-9a-f]{64}$/.test(want) || !key) return false;
  return timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(want, "hex"));
}

/** The owner's own Jarvis. */
export const isJarvis = (request: Request) => holdsKey(request, process.env.JARVIS_KEY_SHA256);

/** For /api/jarvis/orders only: the owner's Jarvis, or the one that only checks packages in. */
export const mayCheckIn = (request: Request) => isJarvis(request) || holdsKey(request, process.env.JARVIS_CHECK_IN_KEY_SHA256);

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
    orderStatus: statusLabel(o?.status),
    done: card.completed === true,
    ...(blocked ? { blocked } : {}),
    completesOrder: !card.completed && !blocked && othersDone
      && (AUTO_COMPLETE_FROM as readonly string[]).includes(o?.status ?? "") && PAID.includes(o?.payment_status ?? ""),
    hasEmail: !!o?.customer_email?.trim(),
  };
}

const statusLabel = (status: string | null | undefined) =>
  ORDER_STATUSES[status as keyof typeof ORDER_STATUSES]?.label ?? status ?? null;

/** What Jarvis calls "back in its bag" instead of a place's code. */
export const JARVIS_BAG = "BAG";

export type JarvisMove = {
  card: string;
  orderNumber: string | null;
  customer: string | null;
  orderStatus: string | null;
  /** Place names; null: in its bag. */
  from: string | null;
  to: string | null;
  /** It is there already: nothing to do. */
  already: boolean;
  /** Why it can't go there. */
  blocked?: string;
  /** Its new step, when the move changes it. */
  step?: string;
  /** The move makes the order In Progress. */
  startsOrder: boolean;
  /** The customer gets an email because of it. */
  emailsCustomer: boolean;
  /** Everything above that matters, for POST: it must still be the same then. */
  seen: string;
};

/**
 * What Jarvis reads back before asking "Move it?". Reads only. `to`: a place's
 * code, or JARVIS_BAG. Only to where cards are worked on (a station, a desk, a
 * pile) or back in the bag: shelves and Shipping hold bags, and Done is its own
 * request.
 */
export async function jarvisMove(
  admin: SupabaseClient,
  cardId: string,
  to: string,
): Promise<({ ok: true } & JarvisMove) | { ok: false; status: number; error: string }> {
  const p = await previewMove(admin, { cardId, locationCode: to.trim().toUpperCase() === JARVIS_BAG ? null : to });
  if (!p.ok) return p;
  const blocked = p.refusal?.replace(/ Add anyway\?$/, "")
    ?? (p.target && !takesCardOut(p.target) ? `Cards can't be moved to ${p.target.name} by voice, only to a station, a desk or a pile, or back in the bag.` : undefined);
  const move = blocked ? null : p.move;
  const startsOrder = !!move && p.startsOrder;
  const emailsCustomer = !!p.order?.customer_email?.trim() && (startsOrder || !!move?.email);
  const step = move?.stageEvent ? p.result.stageLabel : undefined;
  return {
    ok: true,
    card: p.card.card_name?.trim() || "a card with no name",
    orderNumber: p.order?.order_number ?? null,
    customer: p.order?.customer_name?.trim() || null,
    orderStatus: statusLabel(p.order?.status),
    from: p.from?.name ?? null,
    to: p.target?.name ?? null,
    already: !blocked && !move,
    ...(blocked ? { blocked } : {}),
    ...(step ? { step } : {}),
    startsOrder,
    emailsCustomer,
    seen: JSON.stringify([p.from?.code ?? null, p.target?.code ?? null, step ?? null, startsOrder, emailsCustomer]),
  };
}
