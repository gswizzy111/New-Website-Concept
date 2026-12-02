import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setOrderStatus } from "@/lib/order-status";
import { takesCardOut } from "@/lib/intake/tracking/bag-home";
import type { LocationRef } from "@/lib/intake/tracking/types";
import { SYSTEM_ACTOR } from "@/lib/event-by";

/**
 * The owner's rule (Dec 1 2026: "when I take a card out of the bag and move
 * it to somewhere, it gets marked as in progress"). Server only; callers
 * check admin access. Called by the tracking moves (moves.ts planAndRun:
 * the Scan page's move, the bag page's move to the desk, the Desk page's
 * Put in holder, POST /api/admin/track/assign and /move) after the cards'
 * moves are saved.
 *
 * A card going INTO a place where cards are worked on (a desk, a holder or
 * work-station slot, CRACKED AND WAITING, BOOK DRYING, any card place:
 * bag-home.ts takesCardOut) makes its order In Progress when the order is
 * still Cards Received ('received', START_FROM). The first such move is the
 * card coming out of its bag; a card already out before this rule (or after a
 * status change that failed) starts its order on its next move. Shelves, the
 * Open bags box, the Ready to ship bin, Done and Take out start nothing.
 *
 * The change goes through setOrderStatus() exactly as the admin status
 * button: the customer-visible 'Status updated to: In Progress' event (which
 * the dashboard and backlog read), the orders trigger, and the customer's
 * usual "Your cards are now being worked on by our team." email (no text:
 * the texts trigger only fires for received / completed / shipped_back).
 * Then one staff-only line records why ("Order In Progress automatically:
 * CD-2549-03 moved to DESK by gavin.").
 *
 * Never from Awaiting Payment / Awaiting Cards, never backwards (In Progress,
 * Completed, Shipped Back, Delivered stay), never for a cancelled order or an
 * order whose payment was refunded. Race-safe and safe to run twice: the
 * status changes only while it is still 'received' (setOrderStatus's
 * `onlyIfCurrent`), so a second move, or two phones at once, change and
 * email nothing more. Never throws: a failed status change is logged and
 * answered as a line for staff; the move itself is already saved.
 */

/** The statuses a move starts an order from (Cards Received only: the database has no other "not started" status). */
export const START_FROM = ["received"] as const;

export type OrderStartReason =
  /** Someone changed the status at the same moment (that request did the work). */
  | "taken"
  /** The status change failed (`error`); the move is saved. */
  | "failed";

export type OrderStart = {
  orderId: string;
  orderNumber: string | null;
  /** This request changed the order to In Progress. */
  started: boolean;
  /** The customer's status email went out (false: no address, or Resend refused it). */
  emailed: boolean;
  /** Why the order wasn't changed (only when `started` is false). */
  reason?: OrderStartReason;
  /** One plain line for staff: "CD-2549 is now In Progress.", or why it couldn't be. */
  message?: string;
  /** The failure behind `reason: "failed"`. */
  error?: string;
};

/** A move as this rule reads it (moves.ts PlannedMove). */
export type StartMove = { cardId: string; orderId: string; locationChanges: boolean };
/** An order as the tracking context read it. */
export type StartOrder = { id: string; order_number: string | null; status: string | null; payment_status?: string | null };
/** An order to start, with the first card that started it. */
export type StartCandidate = { orderId: string; orderNumber: string | null; cardId: string };

/** "CD-2549 is now In Progress." */
export function startedText(orderNumber: string | null): string {
  return `${orderNumber?.trim() || "The order"} is now In Progress.`;
}

/** "CD-2549 couldn't be marked In Progress (…). Change its status on the order page." */
export function startFailedText(orderNumber: string | null, error: string): string {
  return `${orderNumber?.trim() || "The order"} couldn't be marked In Progress (${error}). Change its status on the order page.`;
}

/**
 * Pure: the orders this request's saved moves start (see the file comment).
 * `target`: the place the cards went to (null: Done or Take out). Each order
 * once, with its first card; orders not Cards Received, or refunded, are left
 * out.
 */
export function ordersToStart(
  target: Pick<LocationRef, "code" | "kind"> | null,
  moves: readonly StartMove[],
  orders: ReadonlyMap<string, StartOrder>,
): StartCandidate[] {
  if (!takesCardOut(target)) return [];
  const out: StartCandidate[] = [];
  for (const m of moves) {
    if (!m.locationChanges || out.some((c) => c.orderId === m.orderId)) continue;
    const o = orders.get(m.orderId);
    if (!o || !(START_FROM as readonly string[]).includes(o.status ?? "")) continue;
    if (o.payment_status === "refunded") continue;
    out.push({ orderId: m.orderId, orderNumber: o.order_number ?? null, cardId: m.cardId });
  }
  return out;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Make one order In Progress, as the status button does, only while it is
 * still Cards Received. `cardCode` / `placeName` / `by`: for the staff-only
 * line. Never throws.
 */
export async function startOrder(
  admin: SupabaseClient,
  input: StartCandidate & { cardCode: string | null; placeName: string | null; by: string | null; customerEmail?: string | null },
): Promise<OrderStart> {
  const base = { orderId: input.orderId, orderNumber: input.orderNumber, started: false, emailed: false };
  let r: Awaited<ReturnType<typeof setOrderStatus>>;
  try {
    // An automatic step: its history lines are the system's (created_by); the staff line names who moved the card
    r = await setOrderStatus({ orderId: input.orderId, status: "in_progress", onlyIfCurrent: "received", by: SYSTEM_ACTOR }, admin);
  } catch (e) {
    r = { ok: false, httpStatus: 500, error: errText(e) };
  }
  if (!r.ok) {
    console.error("[intake] order In Progress on move failed (the move is saved):", input.orderId, r.error);
    return { ...base, reason: "failed", error: r.error, message: startFailedText(input.orderNumber, r.error) };
  }
  if (r.skipped) return { ...base, reason: "taken" };

  const who = input.by?.trim() || "admin";
  const card = input.cardCode?.trim() || "A card";
  const place = input.placeName?.trim();
  try {
    const { error } = await admin.from("order_events").insert({
      order_id: input.orderId,
      event_type: "order_auto_started",
      description: `Order In Progress automatically: ${card} moved${place ? ` to ${place}` : ""} by ${who}.`,
      metadata: { auto: true, by: who, card_id: input.cardId },
      is_customer_visible: false,
      created_by: SYSTEM_ACTOR,
    });
    if (error) console.error("[intake] order In Progress: who wasn't recorded:", input.orderId, error.message);
  } catch (e) {
    console.error("[intake] order In Progress: who wasn't recorded:", input.orderId, errText(e));
  }

  const hasEmail = !!input.customerEmail?.trim();
  return { ...base, started: true, emailed: hasEmail && !r.emailFailed, message: startedText(input.orderNumber) };
}

/** startOrder for each candidate, one after the other. Never throws. */
export async function startOrders(
  admin: SupabaseClient,
  candidates: readonly (StartCandidate & { cardCode: string | null; customerEmail?: string | null })[],
  placeName: string | null,
  by: string | null,
): Promise<OrderStart[]> {
  const out: OrderStart[] = [];
  for (const c of candidates) out.push(await startOrder(admin, { ...c, placeName, by }));
  return out;
}
