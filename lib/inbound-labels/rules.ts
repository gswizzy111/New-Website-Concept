/**
 * Extra inbound labels (pure: safe in client components and tests).
 *
 * The owner, Nov 28 2026: "make it so i can purchase multiple labels for the
 * same customer if they send it in another time". An order's first inbound
 * label stays in its own columns (orders.shipping_label_url,
 * inbound_tracking_number, ...); every label bought after it with "Buy another
 * label to send cards in" is a row of `inbound_labels`
 * (supabase/migrations/20261128_inbound_labels.sql). Server code:
 * lib/inbound-labels/server.ts (buying, claims), tracking.ts (Shippo tracking),
 * email.ts (the customer's email).
 */
import { ratesWithPaidService } from "@/lib/paid-shipping-rate";
import { trackingLink } from "@/lib/tracking-carrier";

export type InboundLabelStatus = "claimed" | "purchased" | "failed" | "voided";

/** A row of `inbound_labels`. */
export type InboundLabelRow = {
  id: string;
  order_id: string;
  request_id: string;
  status: InboundLabelStatus;
  carrier: string | null;
  service: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  label_url: string | null;
  shippo_shipment_id: string | null;
  shippo_rate_id: string | null;
  shippo_transaction_id: string | null;
  cost_cents: number | null;
  insurance_cents: number | null;
  signature: boolean | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
  purchased_at: string | null;
  delivered_at: string | null;
  tracking_status: string | null;
  emailed_at: string | null;
  email_error: string | null;
  error: string | null;
};

export const INBOUND_LABEL_COLUMNS =
  "id, order_id, request_id, status, carrier, service, tracking_number, tracking_url, label_url, shippo_shipment_id, shippo_rate_id, shippo_transaction_id, cost_cents, insurance_cents, signature, note, created_by, created_at, purchased_at, delivered_at, tracking_status, emailed_at, email_error, error";

export const INBOUND_LABELS_MIGRATION = "supabase/migrations/20261128_inbound_labels.sql";

/** What the button and the route say before the migration is applied. */
export const NOT_SET_UP_TEXT =
  `The labels history isn't set up yet, so another label can't be bought and saved here. Apply ${INBOUND_LABELS_MIGRATION} first. Until then, the order's first label still works as before.`;

/** The staff note's longest length (the table's check). */
export const NOTE_MAX = 120;

/** A claim this old (and still 'claimed') was cut off: staff check Shippo, then may clear it. */
export const STALE_CLAIM_MS = 3 * 60 * 1000;

/** The parcel the admin's label buttons quote (Regenerate label's: a large mailer, 1 lb). */
export const INBOUND_PARCEL = { length: "12", width: "9", height: "2", distance_unit: "in", weight: "1", mass_unit: "lb" } as const;

/**
 * True when a Supabase error says `inbound_labels` (or one of its columns)
 * isn't in the database yet.
 */
export function isMissingInboundLabels(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (["42P01", "PGRST205", "42703", "PGRST204"].includes(error.code ?? "")) return true;
  return /inbound_labels/.test(error.message ?? "") && /(does not exist|could not find|schema cache)/i.test(error.message ?? "");
}

/** A tap's id from the browser: 8 to 100 letters, digits, dashes or underscores; null otherwise. */
export function cleanRequestId(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(raw) ? raw : null;
}

/** The staff note: trimmed, one line, null when blank; `false` when too long. */
export function cleanNote(raw: unknown): string | null | false {
  if (raw == null) return null;
  if (typeof raw !== "string") return false;
  const note = raw.replace(/\s+/g, " ").trim();
  if (!note) return null;
  return note.length > NOTE_MAX ? false : note;
}

/** The order fields the rules read. */
export type LabelOrder = {
  id: string;
  order_number: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  ship_from_address: Record<string, string | null | undefined> | null;
  inbound_method: string | null;
  inbound_carrier: string | null;
  inbound_service_level: string | null;
  insurance_type: string | null;
  insurance_declared_value_cents: number | null;
  add_signature_confirmation: boolean | null;
  payment_status: string | null;
  status: string | null;
  shipping_label_url?: string | null;
  inbound_tracking_number?: string | null;
};

export const LABEL_ORDER_COLUMNS =
  "id, order_number, customer_name, customer_email, customer_phone, ship_from_address, inbound_method, inbound_carrier, inbound_service_level, insurance_type, insurance_declared_value_cents, add_signature_confirmation, payment_status, status, shipping_label_url, inbound_tracking_number";

/** Why this order can't get another label now (a plain sentence), or null when it can. */
export function labelRefusal(order: Pick<LabelOrder, "payment_status" | "status" | "ship_from_address">): string | null {
  if (order.status === "cancelled") return "This order is cancelled, so it can't get another label.";
  if (order.payment_status !== "paid") {
    return order.payment_status === "refunded"
      ? "This order was refunded, so it can't get another label."
      : "Only a paid order can get another label. This one isn't paid yet.";
  }
  return addressProblem(order.ship_from_address);
}

/** What's missing from the customer's address on the order (the label's sender), or null. */
export function addressProblem(addr: LabelOrder["ship_from_address"]): string | null {
  if (!addr) return "The order has no customer address. Add it under Customer first.";
  const missing = (["street1", "city", "state", "zip"] as const).filter((k) => !String(addr[k] ?? "").trim());
  if (missing.length) {
    const names: Record<string, string> = { street1: "street", city: "city", state: "state", zip: "ZIP code" };
    return `The customer's address is missing its ${missing.map((k) => names[k]).join(", ")}. Fix it under Customer first.`;
  }
  const country = String(addr.country ?? "US").trim().toUpperCase() || "US";
  if (country !== "US") return "The customer's address is outside the US. This button buys US labels only (no customs form).";
  return null;
}

/**
 * The insurance the first inbound label got (the Stripe webhook's rule): the
 * declared value when the customer bought insurance for the trip in
 * (inbound or round trip, not "return"), else 0.
 */
export function inboundInsuranceCents(order: Pick<LabelOrder, "insurance_type" | "insurance_declared_value_cents">): number {
  const cents = order.insurance_declared_value_cents ?? 0;
  const type = (order.insurance_type ?? "").trim();
  return cents > 0 && type !== "" && type !== "none" && type !== "return" ? Math.round(cents) : 0;
}

/** The service the customer paid for on the trip in (a prepaid label order), or null. */
export function paidInboundService(order: Pick<LabelOrder, "inbound_carrier" | "inbound_service_level">): { carrier: string | null; service: string } | null {
  const service = order.inbound_service_level?.trim();
  return service ? { carrier: order.inbound_carrier?.trim() || null, service } : null;
}

/** A Shippo rate as the REST API returns it. */
export type ShippoRate = {
  object_id: string;
  amount: string;
  currency?: string;
  provider: string;
  servicelevel?: { name?: string | null; token?: string | null } | null;
  estimated_days?: number | null;
};

export type RatePick = { rate: ShippoRate; why: "paid" | "cheapest_usps" | "cheapest" };

/**
 * The rate to buy: the service the customer paid for when Shippo offers it
 * (what the checkout label used), else the cheapest USPS rate, else the
 * cheapest (Regenerate label's rule). Null when there's no usable rate.
 */
export function pickInboundRate(rates: ShippoRate[], paid: { carrier?: string | null; service?: string | null } | null): RatePick | null {
  const usable = rates.filter((r) => r?.object_id && Number.isFinite(parseFloat(r.amount)) && parseFloat(r.amount) > 0);
  if (!usable.length) return null;
  const paidRate = paid ? ratesWithPaidService(usable, paid, usable.length).find((r) => r.paid)?.rate : undefined;
  if (paidRate) return { rate: paidRate, why: "paid" };
  const usps = usable.filter((r) => (r.provider ?? "").toUpperCase().includes("USPS"));
  const pool = usps.length ? usps : usable;
  const cheapest = [...pool].sort((a, b) => parseFloat(a.amount) - parseFloat(b.amount))[0];
  return { rate: cheapest, why: usps.length ? "cheapest_usps" : "cheapest" };
}

/** "Priority Mail" (the service level's name, else its token). */
export function rateService(rate: ShippoRate): string {
  return rate.servicelevel?.name?.trim() || rate.servicelevel?.token?.trim() || "";
}

/** A rate's price in cents. */
export function rateCents(rate: ShippoRate): number {
  return Math.round(parseFloat(rate.amount) * 100);
}

type Address = { name: string; street1: string; street2: string; city: string; state: string; zip: string; country: string; phone: string; email: string };

/** Shippo's shipment body (REST, snake case): from the customer's address on the order to the shop. */
export function inboundShipmentBody(order: LabelOrder, shop: Address): Record<string, unknown> {
  const addr = order.ship_from_address ?? {};
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    address_from: {
      name: s(addr.name) || s(order.customer_name) || "Customer",
      street1: s(addr.street1),
      street2: s(addr.street2),
      city: s(addr.city),
      state: s(addr.state),
      zip: s(addr.zip),
      country: s(addr.country).toUpperCase() || "US",
      phone: s(addr.phone) || s(order.customer_phone) || shop.phone,
      // USPS refuses a label whose sender has no email
      email: s(order.customer_email) || shop.email,
    },
    address_to: { ...shop, country: shop.country || "US" },
    parcels: [{ ...INBOUND_PARCEL }],
    async: false,
  };
}

/**
 * Shippo's transaction body: the webhook's extras (signature confirmation,
 * Shippo insurance for the trip in) and our label id in the metadata, so a
 * purchase that never finished can be found in Shippo.
 */
export function labelTransactionBody(
  rateId: string,
  opts: { insuranceCents: number; signature: boolean; metadata: string },
): Record<string, unknown> {
  const body: Record<string, unknown> = { rate: rateId, label_file_type: "PDF_4x6", async: false, metadata: opts.metadata.slice(0, 100) };
  if (opts.signature || opts.insuranceCents > 0) {
    body.extra = {
      ...(opts.signature ? { signature_confirmation: "STANDARD" } : {}),
      ...(opts.insuranceCents > 0
        ? { insurance: { amount: (opts.insuranceCents / 100).toFixed(2), currency: "USD", provider: "SHIPPO", content: "Trading cards" } }
        : {}),
    };
  }
  return body;
}

/** Shippo's reason a shipment or transaction failed, as one line. */
export function shippoProblem(res: Record<string, unknown> | null | undefined, fallback: string): string {
  const messages = Array.isArray(res?.messages) ? (res!.messages as Array<{ text?: unknown }>) : [];
  const text = messages.map((m) => (typeof m?.text === "string" ? m.text.trim() : "")).filter(Boolean).join("; ")
    || (typeof res?.detail === "string" ? res.detail : "");
  return (text || fallback).slice(0, 300);
}

/** "$5.40" */
export function dollars(cents: number | null | undefined): string {
  return `$${((cents ?? 0) / 100).toFixed(2)}`;
}

/** The staff-only order history line for a bought label. */
export function purchasedEventText(p: { number: number; by: string | null; note: string | null; carrier: string | null; service: string | null; costCents: number | null; trackingNumber: string | null }): string {
  const service = [p.carrier, p.service].filter(Boolean).join(" ") || "Shippo";
  return `Inbound label ${p.number} bought${p.by ? ` by ${p.by}` : ""}${p.note ? ` (${p.note})` : ""}: ${service}, ${dollars(p.costCents)}. Tracking: ${p.trackingNumber ?? "N/A"}. Another package for this order; the order's status doesn't change.`;
}

/** Where the permanent link to an extra label lives (it re-signs Shippo's link when it expires). */
export function extraLabelPath(labelId: string): string {
  return `/api/shipping/inbound-label/${labelId}`;
}

// ─── The list on the order page ──────────────────────────────────────────────

export type EntryStatus = "purchased" | "buying" | "unfinished" | "failed" | "voided";

/** One inbound label of an order, first or extra, for the order page. */
export type InboundLabelEntry = {
  /** "first" for the order's own label, else the inbound_labels id */
  id: string;
  /** 1 = the first label; only bought labels (purchased, voided) have a number */
  number: number | null;
  first: boolean;
  status: EntryStatus;
  carrier: string | null;
  service: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  /** Path of the permanent label link (null when there's no label) */
  labelPath: string | null;
  costCents: number | null;
  note: string | null;
  createdBy: string | null;
  createdAt: string | null;
  purchasedAt: string | null;
  deliveredAt: string | null;
  trackingStatus: string | null;
  emailedAt: string | null;
  emailError: string | null;
  error: string | null;
};

/**
 * Every inbound label of the order: the first (the order's own columns,
 * when it has a label) then the extras, oldest first. `now` decides when a
 * claim counts as unfinished.
 */
export function inboundLabelEntries(
  order: { shipping_label_url?: string | null; inbound_tracking_number?: string | null; inbound_carrier?: string | null; inbound_service_level?: string | null; firstLabelPath: string },
  rows: InboundLabelRow[],
  now = Date.now(),
): InboundLabelEntry[] {
  const out: InboundLabelEntry[] = [];
  if (order.shipping_label_url) {
    const tn = order.inbound_tracking_number?.trim() || null;
    out.push({
      id: "first", number: 1, first: true, status: "purchased",
      carrier: order.inbound_carrier ?? null, service: order.inbound_service_level ?? null,
      trackingNumber: tn, trackingUrl: tn ? trackingLink(tn, order.inbound_carrier) : null,
      labelPath: order.firstLabelPath, costCents: null, note: null, createdBy: null, createdAt: null,
      purchasedAt: null, deliveredAt: null, trackingStatus: null, emailedAt: null, emailError: null, error: null,
    });
  }
  const sorted = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  let bought = out.length;
  for (const r of sorted) {
    const tn = r.tracking_number?.trim() || null;
    const wasBought = r.status === "purchased" || r.status === "voided";
    out.push({
      id: r.id, number: wasBought ? ++bought : null, first: false, status: entryStatus(r, now),
      carrier: r.carrier, service: r.service, trackingNumber: tn,
      trackingUrl: tn ? trackingLink(tn, r.carrier, r.tracking_url) : null,
      labelPath: r.status === "purchased" && r.label_url ? extraLabelPath(r.id) : null,
      costCents: r.cost_cents, note: r.note, createdBy: r.created_by, createdAt: r.created_at,
      purchasedAt: r.purchased_at, deliveredAt: r.delivered_at, trackingStatus: r.tracking_status,
      emailedAt: r.emailed_at, emailError: r.email_error, error: r.error,
    });
  }
  return out;
}

/** A row's state for staff: a claim with an unknown outcome, or older than STALE_CLAIM_MS, is "unfinished". */
export function entryStatus(r: Pick<InboundLabelRow, "status" | "created_at" | "error">, now = Date.now()): EntryStatus {
  if (r.status === "claimed") return r.error || isStale(r.created_at, now) ? "unfinished" : "buying";
  return r.status;
}

export function isStale(createdAt: string, now = Date.now()): boolean {
  const t = new Date(createdAt).getTime();
  return Number.isFinite(t) && now - t >= STALE_CLAIM_MS;
}

/** May staff clear this claim as "not bought"? Only a claim whose outcome is unknown or that was cut off. */
export function canClearClaim(r: Pick<InboundLabelRow, "status" | "created_at" | "error">, now = Date.now()): boolean {
  return r.status === "claimed" && (!!r.error || isStale(r.created_at, now));
}

// ─── "Another package is on its way" ─────────────────────────────────────────

/** How long a delivered extra package is still pointed out ("delivered Nov 30: receive its cards"). */
export const ARRIVED_DAYS = 7;

export type PackageLine = { id: string; number: number | null; tone: "coming" | "arrived"; text: string; trackingNumber: string | null; trackingUrl: string | null };

/** "Nov 30" in New York. */
export function nyShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
}

/**
 * The extra packages to point out on the order page and in Receiving: each
 * bought extra label not delivered yet ("Another package is on its way
 * (tracking …)"), and one delivered in the last ARRIVED_DAYS days. The first
 * label is never one (it is the order's own package).
 */
export function anotherPackageLines(entries: InboundLabelEntry[], now = Date.now()): PackageLine[] {
  const lines: PackageLine[] = [];
  for (const e of entries) {
    if (e.first || e.status !== "purchased") continue;
    const tracking = e.trackingNumber ? `tracking ${e.trackingNumber}${e.carrier ? `, ${e.carrier}` : ""}` : "no tracking number yet";
    const note = e.note ? ` Note: ${e.note}.` : "";
    if (!e.deliveredAt) {
      lines.push({ id: e.id, number: e.number, tone: "coming", text: `Another package is on its way (${tracking}).${note}`, trackingNumber: e.trackingNumber, trackingUrl: e.trackingUrl });
    } else if (now - new Date(e.deliveredAt).getTime() < ARRIVED_DAYS * 24 * 60 * 60 * 1000) {
      lines.push({ id: e.id, number: e.number, tone: "arrived", text: `Another package was delivered ${nyShortDate(e.deliveredAt)} (${tracking}).${note}`, trackingNumber: e.trackingNumber, trackingUrl: e.trackingUrl });
    }
  }
  return lines;
}

/** What changes on a label when Shippo says `status` (pure). */
export function trackingPatch(row: Pick<InboundLabelRow, "tracking_status" | "delivered_at">, status: string | null | undefined, nowIso: string): Partial<InboundLabelRow> | null {
  if (!status) return null;
  const patch: Partial<InboundLabelRow> = {};
  if (status !== row.tracking_status) patch.tracking_status = status;
  if (status === "DELIVERED" && !row.delivered_at) patch.delivered_at = nowIso;
  return Object.keys(patch).length ? patch : null;
}

/** Shippo tracking statuses as the admin shows them (the order page's badges). */
export const TRACKING_BADGE: Record<string, { label: string; cls: string }> = {
  UNKNOWN: { label: "Label Created", cls: "bg-gray-100 text-gray-600" },
  PRE_TRANSIT: { label: "Label Created", cls: "bg-gray-100 text-gray-600" },
  TRANSIT: { label: "In Transit", cls: "bg-blue-100 text-blue-700" },
  DELIVERED: { label: "Delivered", cls: "bg-green-100 text-green-700" },
  RETURNED: { label: "Returned", cls: "bg-orange-100 text-orange-700" },
  FAILURE: { label: "Issue", cls: "bg-red-100 text-red-700" },
};
