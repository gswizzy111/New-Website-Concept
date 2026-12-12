import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { shippo } from "@/lib/shippo";

/*
 * Switching an order that was going to be shipped to us (self_ship, or a
 * prepaid label: buy_label) into a drop-off appointment, from the customer's
 * account (POST /api/account/orders/[id]/dropoff). The request books a slot
 * like any drop-off (lib/dropoff/booking.ts) and stores the order's
 * inbound_method in dropoff_appointments.switched_from; the order itself turns
 * 'dropoff_appt' only when the admin approves. Nothing is voided or refunded
 * automatically (a prepaid label stays the admin's call).
 *
 * Eligible when:
 *   - the order is awaiting its cards (status 'awaiting_cards', not refunded)
 *     and none of its cards has been received (cards.received_at);
 *   - it ships in with 'self_ship' (always) or 'buy_label' whose inbound label
 *     has no carrier scan yet (Shippo; a failed check counts as scanned);
 *   - no active (requested / approved) appointment exists for it.
 * The manual 'dropoff' value (cards already in hand) and 'dropoff_appt' are
 * never eligible.
 */

type Admin = ReturnType<typeof createAdminClient>;

export const SWITCHABLE_INBOUND = ["self_ship", "buy_label"] as const;

export type SwitchOrder = {
  id: string;
  status: string | null;
  payment_status: string | null;
  inbound_method: string | null;
  inbound_tracking_number?: string | null;
  inbound_carrier?: string | null;
};

export type SwitchEligibility =
  | { eligible: true; prepaidLabel: boolean }
  | { eligible: false; reason: "not_awaiting" | "method" | "received" | "scanned" | "active" | "error" };

/** Whether the order can be switched; `cheap` skips the Shippo check (lists). */
export async function dropoffSwitchEligibility(
  admin: Admin,
  order: SwitchOrder,
  opts: { cheap?: boolean; inboundStatus?: string | null } = {},
): Promise<SwitchEligibility> {
  const quick = quickEligibility(order);
  if (quick) return quick;

  const [received, active] = await Promise.all([
    admin.from("cards").select("id", { count: "exact", head: true }).eq("order_id", order.id).not("received_at", "is", null),
    admin.from("dropoff_appointments").select("id", { count: "exact", head: true }).eq("order_id", order.id).in("status", ["requested", "approved"]),
  ]);
  if (received.error || active.error) return { eligible: false, reason: "error" };
  if ((received.count ?? 0) > 0) return { eligible: false, reason: "received" };
  if ((active.count ?? 0) > 0) return { eligible: false, reason: "active" };

  const prepaidLabel = order.inbound_method === "buy_label";
  if (prepaidLabel && order.inbound_tracking_number && !opts.cheap) {
    const st = opts.inboundStatus !== undefined ? opts.inboundStatus : await inboundTrackingStatus(order);
    if (st === null || SCANNED.has(st)) return { eligible: false, reason: "scanned" };
  }
  return { eligible: true, prepaidLabel };
}

/** The checks that need no reads, or null when they pass. */
function quickEligibility(order: SwitchOrder): SwitchEligibility | null {
  if (order.status !== "awaiting_cards" || order.payment_status === "refunded") return { eligible: false, reason: "not_awaiting" };
  if (!(SWITCHABLE_INBOUND as readonly string[]).includes(order.inbound_method ?? "")) return { eligible: false, reason: "method" };
  return null;
}

/**
 * For the order list: which of these orders may be offered the switch.
 * Reads cards and appointments in two queries; skips the Shippo check (the
 * order page and the route make it).
 */
export async function switchableOrderIds(admin: Admin, orders: SwitchOrder[]): Promise<Set<string>> {
  const out = new Set<string>();
  const candidates = orders.filter((o) => !quickEligibility(o));
  if (candidates.length === 0) return out;
  const ids = candidates.map((o) => o.id);
  const [received, active] = await Promise.all([
    admin.from("cards").select("order_id").in("order_id", ids).not("received_at", "is", null),
    admin.from("dropoff_appointments").select("order_id").in("order_id", ids).in("status", ["requested", "approved"]),
  ]);
  if (received.error || active.error) return out;
  const blocked = new Set<string>([
    ...(received.data ?? []).map((r) => r.order_id as string),
    ...(active.data ?? []).map((r) => r.order_id as string),
  ]);
  for (const id of ids) if (!blocked.has(id)) out.add(id);
  return out;
}

/** Shippo statuses that mean the carrier has the package. */
const SCANNED = new Set(["TRANSIT", "DELIVERED", "RETURNED", "FAILURE"]);

function shippoCarrierToken(carrier: string) {
  const map: Record<string, string> = { USPS: "usps", FedEx: "fedex", UPS: "ups", DHL: "dhl", DHLExpress: "dhl_express" };
  return map[carrier] ?? carrier.toLowerCase().replace(/\s+/g, "_");
}

/** The inbound label's Shippo status ("UNKNOWN" when none), or null when the check failed. */
export async function inboundTrackingStatus(order: Pick<SwitchOrder, "inbound_tracking_number" | "inbound_carrier">): Promise<string | null> {
  if (!order.inbound_tracking_number) return "UNKNOWN";
  try {
    const track = await shippo.trackingStatus.get(
      order.inbound_tracking_number,
      order.inbound_carrier ? shippoCarrierToken(order.inbound_carrier) : "usps",
    );
    return track.trackingStatus?.status ?? "UNKNOWN";
  } catch {
    return null;
  }
}
