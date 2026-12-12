import type { ShippingRate } from "@/lib/types";

/*
 * Pickup in Ridgewood, NJ as a return option (owner, Dec 13 2026;
 * docs/dropoff/SPEC.md "Pickup as a return option"). Client-safe: no address
 * here (the exact address is server-only, lib/dropoff/address.ts).
 *
 * Checkout: in place of a return shipping rate the customer can pick
 * "Pick up in Ridgewood, NJ" at $0, whatever the inbound method. Orders store
 * orders.return_method = 'pickup' (null: shipped back, as before). No return
 * label is bought for them. With "Ship them myself" or a drop-off there is no
 * rate to look up, so the builder carries PICKUP_RATE in selectedRate; with a
 * prepaid label the rate is the trip to us (charged once) and the request says
 * return_method 'pickup'.
 */

export const PICKUP_RETURN_METHOD = "pickup" as const;
export type ReturnMethod = "ship" | "pickup";

/** The option's title at checkout (customer wording). */
export const PICKUP_OPTION_TITLE = "Pick up in Ridgewood, NJ";
/** The line under it (customer wording). */
export const PICKUP_OPTION_LINE =
  "We'll email you when your cards are ready so you can request a pickup time. The exact address comes once your time is approved.";
/** The signed text's return line (with cents 0: "- Return: Pick up in Ridgewood, NJ: $0.00"). */
export const PICKUP_RETURN_LINE = "Return: Pick up in Ridgewood, NJ";
/** The Stripe page's note (custom text above the Pay button; no $0 line item is sent). */
export const PICKUP_STRIPE_NOTE = "Return: Pick up in Ridgewood, NJ ($0.00). We'll email you when your cards are ready so you can request a pickup time.";
/** Admin pages: the return method. */
export const PICKUP_ADMIN_LABEL = "Pickup in Ridgewood, NJ";

/** Why a return label is refused for a pickup order (bag and whole-order label buys). */
export const PICKUP_NO_LABEL =
  "This order is picked up in Ridgewood, NJ, so no return label is bought. Nothing was bought. Once the customer has their cards, set the order to Delivered.";

/** The rate id the builder uses for pickup (never a Shippo rate). */
export const PICKUP_RATE_ID = "pickup";

/** Stands in for a return rate when the cards are picked up (self-ship and drop-off). */
export const PICKUP_RATE: ShippingRate = {
  object_id: PICKUP_RATE_ID,
  carrier: "Pickup",
  service_level: "Ridgewood, NJ",
  amount_cents: 0,
  trip_cents: 0,
  days: null,
  duration_terms: "",
};

export const isPickupRate = (r: { object_id?: string | null } | null | undefined): boolean => r?.object_id === PICKUP_RATE_ID;

/** An order whose cards are picked up in Ridgewood (orders.return_method). */
export const isPickupOrder = (o: { return_method?: string | null } | null | undefined): boolean => o?.return_method === PICKUP_RETURN_METHOD;
