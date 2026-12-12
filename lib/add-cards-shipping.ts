import type { createAdminClient } from "@/lib/supabase/admin";
import { effectiveTier } from "@/lib/intake/codes";
import { addsReturnShipment, chargedTripCents, isMissingColumnError } from "@/lib/return-shipping";
import { readReturnShipMode } from "@/lib/return-ship-mode";
import { isPickupOrder } from "@/lib/pickup";

type Admin = ReturnType<typeof createAdminClient>;

export type AddCardsOrder = {
  id: string;
  restoration_tier?: string | null;
  shipping_cents?: number | null;
  inbound_method?: string | null;
};

export type AddCardsReturnShipping = {
  /** The added cards open a tier bag the order doesn't have yet */
  newBag: boolean;
  /** What that one more package back costs (0: no new bag, everything comes back together, or no price to charge it at) */
  cents: number;
  /** The order comes back together in one package (orders.return_ship_mode): the new bag rides in it */
  together?: boolean;
};

const positiveInt = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);

/**
 * Cards added to an order (app/api/orders/[orderNumber]/add-cards) on a tier
 * the order has no cards on yet come back in a package of their own, so they
 * pay for one more trip back (lib/return-shipping.ts), at the price the order
 * paid per trip at checkout. For an order checkout charged several packages
 * back, that price is on record: with its signature (the master signature's
 * card_snapshot.return_shipping, always saved before payment) and in its
 * checkout_initiated event. Otherwise it is the order's shipping over the
 * trips it paid for (the return_shipments_charged column once it exists, else
 * one package back, as every order before per-tier shipping). Cards on a tier
 * the order already has ride in that tier's package: nothing more. An order
 * the customer asked to get back together in one package (orders.return_ship_mode
 * 'together', the owner's Dec 1 2026 choice) has its return shipping charged
 * once: a new tier's cards ride in that package too, nothing more.
 *
 * `cards` are the order's cards when the caller has them (their tier only).
 */
export async function addCardsReturnShipping(
  admin: Admin,
  order: AddCardsOrder,
  addedTier: string,
  cards?: readonly { tier?: string | null }[],
): Promise<AddCardsReturnShipping | { error: string }> {
  let rows = cards;
  if (!rows) {
    const { data, error } = await admin.from("cards").select("tier").eq("order_id", order.id);
    if (error) return { error: `the order's cards could not be read (${error.message})` };
    rows = (data ?? []) as { tier: string | null }[];
  }
  const newBag = addsReturnShipment(rows.map((c) => effectiveTier(c.tier, order.restoration_tier)), addedTier);
  if (!newBag) return { newBag: false, cents: 0 };

  // Picked up in Ridgewood (orders.return_method 'pickup', lib/pickup.ts): nothing ships back, nothing more to pay
  const { data: method, error: methodError } = await admin.from("orders").select("return_method").eq("id", order.id).maybeSingle();
  if (methodError && !isMissingColumnError(methodError, "return_method")) {
    return { error: `the order could not be read (${methodError.message})` };
  }
  if (isPickupOrder(method as { return_method?: string | null } | null)) return { newBag: true, cents: 0 };

  // Everything back together: one package, already paid for ('separate' before the migration)
  const mode = await readReturnShipMode(admin, order.id);
  if (typeof mode !== "string") return { error: mode.error };
  if (mode === "together") return { newBag: true, cents: 0, together: true };

  // Checkout's own record, for an order it charged several packages back:
  // with the signature first (checkout stops if it can't be saved), then the
  // order's history
  const { data: signed, error: signedError } = await admin
    .from("signatures")
    .select("card_snapshot")
    .eq("order_id", order.id)
    .eq("type", "master_terms")
    .order("signed_at", { ascending: true })
    .limit(1);
  if (signedError) return { error: `the order's signature could not be read (${signedError.message})` };
  const snapshot = (signed?.[0]?.card_snapshot ?? null) as { return_shipping?: { trip_cents?: unknown } } | null;
  const signedTrip = positiveInt(snapshot?.return_shipping?.trip_cents);
  if (signedTrip) return { newBag: true, cents: signedTrip };

  const { data: started, error: startedError } = await admin
    .from("order_events")
    .select("metadata")
    .eq("order_id", order.id)
    .eq("event_type", "checkout_initiated")
    .order("created_at", { ascending: false })
    .limit(1);
  if (startedError) return { error: `the order's history could not be read (${startedError.message})` };
  const meta = (started?.[0]?.metadata ?? null) as { return_trip_cents?: unknown } | null;
  const recorded = positiveInt(meta?.return_trip_cents);
  if (recorded) return { newBag: true, cents: recorded };

  // The packages back paid for, once the column exists (missing: one)
  const { data: counted, error: countError } = await admin
    .from("orders")
    .select("return_shipments_charged")
    .eq("id", order.id)
    .maybeSingle();
  if (countError && !isMissingColumnError(countError, "return_shipments_charged")) {
    return { error: `the order could not be read (${countError.message})` };
  }
  const returns = positiveInt((counted as { return_shipments_charged?: unknown } | null)?.return_shipments_charged) ?? 1;
  return { newBag: true, cents: chargedTripCents(order, returns) };
}
