export interface Service {
  id: string;
  name: string;
  short_description: string;
  full_description: string;
  price_cents: number;
  turnaround_days: number;
  display_order: number;
  active: boolean;
}

export interface CardEntry {
  id: string;
  card_name: string;
  card_set: string;
  card_year: string;
  card_number: string;
  variation?: string;
  grading_company?: string;
  grade?: string;
  cert_number?: string;
  known_defects?: string;
  estimated_value: string;
  notes: string;
  photo_urls: string[];
  service_ids: string[];
  tier?: import("@/lib/restoration-tiers").RestorationTierId;
  needs_slab_crack?: boolean;
  needs_pregrade?: boolean;
}

export interface CustomerInfo {
  name: string;
  email: string;
  phone: string;
  street1: string;
  street2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  /** Optional Instagram username for order updates by DM (lib/instagram/handle.ts) */
  instagram?: string;
}

export interface ShippingRate {
  object_id: string;
  carrier: string;
  service_level: string;
  /** What the order builder shows for this rate (the trip's price times the trips it pays for) */
  amount_cents: number;
  /**
   * One trip's price, as Shippo quoted it: the order's shipping is worked out
   * from it and the cards' tiers (lib/return-shipping.ts), so it follows the
   * cards. Missing on rates saved before it existed.
   */
  trip_cents?: number;
  days: number | null;
  duration_terms: string;
}

// "return" insures only the trip back (self-ship orders, where we don't buy the inbound label)
export type InsuranceType = "none" | "inbound" | "round_trip" | "return";

export interface InsuranceSelection {
  declaredValueCents: number;
  type: InsuranceType;
  chargeCents: number;
}
