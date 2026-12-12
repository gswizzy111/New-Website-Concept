import { ORDER_STATUSES } from "@/lib/constants";
import { tierDisplayName } from "@/lib/intake/codes";
import { paymentBreakdown } from "@/lib/payment-breakdown";
import { INSTAGRAM_FEATURE_CENTS } from "@/lib/order-totals";
import { orderCharges, checkoutLines } from "@/lib/refund-options";
import { repaidCentsFromEvents } from "@/lib/order-repay";

/**
 * Claim documents: one PDF per order with everything the records hold that a
 * carrier claim (USPS insurance) asks for: sales receipt / invoice, the card
 * payment, the customer's declared values and signed record, every label and
 * shipment, the order's history and the card photos. This file turns the
 * order's records (read by load.ts) into the document's sections; pdf.ts
 * draws them. Pure: no database, no Stripe, no network.
 *
 * Nothing is made up: a section whose data is missing says "Not on record"
 * or is left out.
 */

export const NOT_ON_RECORD = "Not on record";
export const BUSINESS_NAME = "The Card Doc";
export const BUSINESS_WEBSITE = "thecarddoc1.com";

// ── The records ───────────────────────────────────────────────────────────────

type Address = Record<string, unknown> | null;

export type ClaimOrder = {
  id: string;
  order_number: string | number;
  created_at: string;
  status?: string | null;
  payment_status?: string | null;
  payment_method?: string | null;
  customer_name?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  ship_from_address?: Address;
  ship_to_address?: Address;
  inbound_method?: string | null;
  inbound_carrier?: string | null;
  inbound_service_level?: string | null;
  inbound_tracking_number?: string | null;
  inbound_tracking_url?: string | null;
  inbound_tracking_status?: string | null;
  inbound_label_url?: string | null;
  inbound_cost_cents?: number | null;
  shipping_label_url?: string | null;
  outbound_label_url?: string | null;
  outbound_tracking_number?: string | null;
  outbound_tracking_url?: string | null;
  outbound_tracking_status?: string | null;
  outbound_carrier?: string | null;
  outbound_service_level?: string | null;
  return_carrier?: string | null;
  return_service_level?: string | null;
  return_label_url?: string | null;
  return_shipments_charged?: number | null;
  tracking_number?: string | null;
  stripe_session_id?: string | null;
  stripe_payment_intent_id?: string | null;
  subtotal_cents?: number | null;
  shipping_cents?: number | null;
  total_cents?: number | null;
  discount_cents?: number | null;
  discount_percent?: number | null;
  loyalty_discount_percent?: number | null;
  restoration_tier?: string | null;
  insurance_declared_value_cents?: number | null;
  insurance_type?: string | null;
  insurance_election?: string | null;
  add_signature_confirmation?: boolean | null;
  refunded_cents?: number | null;
  slab_crack_count?: number | null;
  instagram_feature?: boolean | null;
  gift_card_code?: string | null;
  gift_card_discount_cents?: number | null;
  affiliate_code?: string | null;
  restoration_photos?: string[] | null;
};

export type ClaimCard = {
  id: string;
  card_name?: string | null;
  card_set?: string | null;
  card_year?: string | null;
  card_number?: string | null;
  variation?: string | null;
  grading_company?: string | null;
  grade?: string | null;
  cert_number?: string | null;
  card_code?: string | null;
  tier?: string | null;
  status?: string | null;
  estimated_value_cents?: number | null;
  original_data?: unknown;
  service_price_cents?: number | null;
  discount_cents?: number | null;
  tax_cents?: number | null;
  refunded_cents?: number | null;
  refunded_at?: string | null;
  photo_urls?: string[] | null;
  receiving_photo_urls?: string[] | null;
  created_at?: string | null;
};

export type ClaimService = { service_id?: string | null; service_name?: string | null; price_cents?: number | null; quantity?: number | null };
export type ClaimEvent = { event_type: string; description?: string | null; is_customer_visible?: boolean | null; created_at: string; metadata?: unknown };
export type ClaimRefund = {
  amount_cents?: number | null; refunded_at?: string | null; status?: string | null; stripe_refund_id?: string | null;
  card_id?: string | null; kind?: string | null; reason?: string | null;
};
export type ClaimSignature = {
  type: string; typed_full_name?: string | null; signed_at?: string | null; card_snapshot?: unknown;
  order_item_id?: string | null; document_title?: string | null; terms_version?: string | null;
};
export type ClaimAgreement = {
  kind?: string | null; version?: string | null; signer_name?: string | null; signed_at?: string | null;
  card_name?: string | null; declared_value_cents?: number | null;
};
export type ClaimBagShipment = {
  bag_code?: string | null;
  /** Bags shipped together in this one package (one label), the lead's first; absent for a bag alone. */
  bag_codes?: string[] | null;
  status?: string | null; carrier?: string | null; service?: string | null;
  tracking_number?: string | null; tracking_url?: string | null; label_url?: string | null;
  cost_cents?: number | null; insurance_cents?: number | null; order_label?: boolean | null;
  purchased_at?: string | null; shipped_at?: string | null; delivered_at?: string | null;
  replaced_at?: string | null; replaced_reason?: string | null; replaced_note?: string | null; created_at?: string | null;
};
export type ClaimInboundLabel = {
  status?: string | null; carrier?: string | null; service?: string | null; tracking_number?: string | null;
  tracking_url?: string | null; label_url?: string | null; cost_cents?: number | null; insurance_cents?: number | null;
  signature?: boolean | null; tracking_status?: string | null; purchased_at?: string | null; delivered_at?: string | null;
  created_at?: string | null; note?: string | null;
};

/**
 * Bags shipped together (bag_shipments.package_id, one label for several
 * bags) are ONE package on the claim: the row that bought the label (the
 * lead: id = package_id) with its carrier, service, cost and insurance, and
 * every Bag ID in it (`bag_codes`). A bag shipped alone is as it is. Pure.
 */
export function collapsePackages<R extends ClaimBagShipment & { id?: string | null; package_id?: string | null }>(rows: readonly R[]): ClaimBagShipment[] {
  const plain = (r: R): ClaimBagShipment => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "id" && k !== "package_id")) as ClaimBagShipment;
  const groups = new Map<string, R[]>();
  for (const r of rows) if (r.package_id) groups.set(r.package_id, [...(groups.get(r.package_id) ?? []), r]);
  const out: ClaimBagShipment[] = [];
  const done = new Set<string>();
  for (const r of rows) {
    const pkg = r.package_id;
    if (!pkg) {
      out.push(plain(r));
      continue;
    }
    if (done.has(pkg)) continue;
    done.add(pkg);
    const group = groups.get(pkg) ?? [r];
    const lead = group.find((g) => g.id === pkg) ?? group[0];
    const codes = [lead, ...group.filter((g) => g !== lead)].map((g) => g.bag_code).filter((c): c is string => !!c);
    out.push({ ...plain(lead), ...(codes.length > 1 ? { bag_codes: codes } : {}) });
  }
  return out;
}

/** One Stripe payment, read-only (load.ts). */
export type StripePaymentRecord = {
  kind: "order" | "add_cards" | "tier_upgrade" | "order_repay";
  paymentIntentId: string;
  chargeId: string | null;
  /** Unix seconds */
  created: number;
  amountCents: number;
  refundedCents: number;
  currency: string | null;
  status: string | null;
  methodType: string | null;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  wallet: string | null;
  billingName: string | null;
  billingEmail: string | null;
  billingPostalCode: string | null;
  billingCountry: string | null;
  receiptNumber: string | null;
  receiptUrl: string | null;
  statementDescriptor: string | null;
};

export type StripeRead =
  | { state: "ok"; payments: StripePaymentRecord[] }
  | { state: "unavailable"; reason: string }
  /** Not paid through Stripe (no checkout session or payment on the order) */
  | { state: "none" };

export type ClaimPhoto = {
  key: string;
  url: string;
  caption: string;
  /** null when it couldn't be included */
  image: { bytes: Uint8Array; format: "jpg" | "png" } | null;
  skipped?: string;
};

export type ClaimBusiness = {
  addressLines: string[] | null;
  email: string | null;
  phone: string | null;
  /** The legal or shipping name when it isn't just "The Card Doc" */
  legalName: string | null;
};

export type ClaimData = {
  now: Date;
  business: ClaimBusiness;
  order: ClaimOrder;
  cards: ClaimCard[];
  services: ClaimService[];
  events: ClaimEvent[];
  /** null: the refund ledger couldn't be read */
  refunds: ClaimRefund[] | null;
  signatures: ClaimSignature[];
  agreements: ClaimAgreement[];
  bagShipments: ClaimBagShipment[];
  inboundLabels: ClaimInboundLabel[];
  stripe: StripeRead;
  showDropoff: { dropoff_number: number | string | null } | null;
  photos: ClaimPhoto[];
};

// ── The document ──────────────────────────────────────────────────────────────

export type Align = "left" | "right";
export type DocElement =
  | { type: "subheading"; text: string }
  | { type: "para"; text: string }
  | { type: "note"; text: string }
  | { type: "fields"; rows: [string, string][] }
  | { type: "amounts"; rows: { label: string; amount: string }[]; total?: { label: string; amount: string }[] }
  | { type: "table"; columns: { label: string; width: number; align?: Align }[]; rows: string[][]; footer?: string[] }
  | { type: "photos"; items: { caption: string; bytes: Uint8Array; format: "jpg" | "png" }[] };

export type DocSection = { heading: string; elements: DocElement[] };

export type ClaimDoc = {
  title: string;
  orderNumber: string;
  footer: string;
  business: { name: string; legalName: string | null; lines: string[] };
  meta: [string, string][];
  intro: string;
  guide: [string, string][];
  sections: DocSection[];
};

// ── Formatting ────────────────────────────────────────────────────────────────

const TZ = "America/New_York";

export function money(cents: number | null | undefined): string {
  const n = typeof cents === "number" && Number.isFinite(cents) ? Math.round(cents) : 0;
  const s = `$${(Math.abs(n) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return n < 0 ? `-${s}` : s;
}

const validDate = (v: string | number | Date | null | undefined): Date | null => {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "Oct 20, 2026" (New York) */
export function day(v: string | number | Date | null | undefined): string {
  const d = validDate(v);
  return d ? d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric" }) : NOT_ON_RECORD;
}

/** "Oct 20, 2026, 7:50 PM ET" (New York) */
export function dayTime(v: string | number | Date | null | undefined): string {
  const d = validDate(v);
  if (!d) return NOT_ON_RECORD;
  const date = d.toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  return `${date}, ${time} ET`;
}

const unixDayTime = (sec: number) => dayTime(new Date(sec * 1000));
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const or = (v: unknown, fallback = NOT_ON_RECORD) => str(v) || fallback;
const cents = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

/** The order number as the customer saw it ("CD-1516"; old numeric orders "R123"). */
export function displayOrderNumber(n: string | number): string {
  const s = String(n ?? "").trim();
  return /^\d+$/.test(s) ? `R${s}` : s || "order";
}

/** CD-1516-claim-documents.pdf */
export function claimFilename(orderNumber: string | number): string {
  const safe = displayOrderNumber(orderNumber).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "order";
  return `${safe}-claim-documents.pdf`;
}

/** "11 Terenure Road East, Rathgar D06Y291, IE" as lines; null when there's nothing. */
export function addressLines(a: Address, opts: { withName?: boolean } = {}): string[] | null {
  if (!a || typeof a !== "object") return null;
  const cityLine = [str(a.city), [str(a.state), str(a.zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const lines = [
    opts.withName ? str(a.name) : "",
    str(a.street1),
    str(a.street2),
    cityLine,
    str(a.country),
  ].filter(Boolean);
  return lines.length ? lines : null;
}

const PAYMENT_STATUS: Record<string, string> = {
  paid: "Paid", pending: "Pending (not paid)", refunded: "Refunded", failed: "Failed", partially_refunded: "Partly refunded",
};
const PAYMENT_METHOD: Record<string, string> = {
  card: "Card", gift_card: "Gift card", cash: "Cash", venmo: "Venmo", zelle: "Zelle", check: "Check", other: "Other", stripe: "Stripe",
};
const PAYMENT_KIND: Record<StripePaymentRecord["kind"], string> = {
  order: "Original checkout", add_cards: "Cards added later", tier_upgrade: "Tier upgrade", order_repay: "Payment link",
};
const INSURANCE_TYPE: Record<string, string> = {
  round_trip: "Round trip (to The Card Doc and back)", return: "Return trip only", inbound: "Trip in only", none: "None",
};

const statusLabel = (s: string | null | undefined) =>
  s ? (ORDER_STATUSES as Record<string, { label: string }>)[s]?.label ?? s : NOT_ON_RECORD;

const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "Visa ending 4242 (exp 04/2028)" */
function cardLine(p: StripePaymentRecord): string {
  if (p.brand || p.last4) {
    const brand = p.brand ? capitalize(p.brand === "amex" ? "American Express" : p.brand) : "Card";
    const exp = p.expMonth && p.expYear ? ` (exp ${String(p.expMonth).padStart(2, "0")}/${p.expYear})` : "";
    const wallet = p.wallet ? `, via ${capitalize(p.wallet.replace(/_/g, " "))}` : "";
    return `${brand}${p.last4 ? ` ending ${p.last4}` : ""}${exp}${wallet}`;
  }
  return p.methodType ? capitalize(p.methodType.replace(/_/g, " ")) : NOT_ON_RECORD;
}

// ── Cards ─────────────────────────────────────────────────────────────────────

/** "Blastoise" and its details: "1999 · #2 · Shadowless · PSA 9, cert #123" */
export function cardName(c: ClaimCard): string {
  return str(c.card_name) || "Card";
}

export function cardDetails(c: ClaimCard): string {
  const holder = [str(c.grading_company), str(c.grade)].filter(Boolean).join(" ");
  const parts = [
    str(c.card_set) ? `Set: ${str(c.card_set)}` : "",
    str(c.card_year) ? `Year: ${str(c.card_year)}` : "",
    str(c.card_number) ? `#${str(c.card_number).replace(/^#/, "")}` : "",
    str(c.variation),
    holder ? `${holder}${str(c.cert_number) ? `, cert #${str(c.cert_number)}` : ""}` : str(c.cert_number) ? `Cert #${str(c.cert_number)}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/** The declared value the customer gave at checkout, and today's if an admin changed it since. */
export function declaredValues(c: ClaimCard): { checkout: number | null; now: number | null } {
  const now = cents(c.estimated_value_cents);
  const orig = c.original_data && typeof c.original_data === "object" ? (c.original_data as Record<string, unknown>) : null;
  if (orig && "estimated_value_cents" in orig) return { checkout: cents(orig.estimated_value_cents), now };
  return { checkout: now, now };
}

function refundState(c: ClaimCard): string {
  const refunded = cents(c.refunded_cents) ?? 0;
  if (c.status === "refunded") return `Refunded${refunded > 0 ? ` (${money(refunded)})` : ""}${c.refunded_at ? `, ${day(c.refunded_at)}` : ""}`;
  if (refunded > 0) return `Partly refunded (${money(refunded)})`;
  return "No";
}

// ── Photos ────────────────────────────────────────────────────────────────────

export const PHOTOS_PER_CARD = 3;
export const ORDER_PHOTOS = 6;

/** Which photos go in, with their captions: up to 3 per card (the customer's, then those taken on arrival), then the order's restoration photos. */
export function photoPlan(cards: readonly ClaimCard[], order: Pick<ClaimOrder, "restoration_photos">): { key: string; url: string; caption: string }[] {
  const plan: { key: string; url: string; caption: string }[] = [];
  const clean = (list: unknown) => (Array.isArray(list) ? list.filter((u): u is string => typeof u === "string" && /^https:\/\//i.test(u.trim())).map((u) => u.trim()) : []);
  cards.forEach((c, i) => {
    const mine = clean(c.photo_urls);
    const arrival = clean(c.receiving_photo_urls);
    // At least one arrival photo when there is one: it shows the card as it reached the shop
    const arrivalTake = Math.min(arrival.length, Math.max(1, PHOTOS_PER_CARD - mine.length));
    const mineTake = Math.min(mine.length, PHOTOS_PER_CARD - arrivalTake);
    const label = `Card ${i + 1}: ${cardName(c)}`;
    mine.slice(0, mineTake).forEach((url, j) => plan.push({ key: `c${i}-p${j}`, url, caption: `${label}, customer's photo ${j + 1}` }));
    arrival.slice(0, arrivalTake).forEach((url, j) => plan.push({ key: `c${i}-r${j}`, url, caption: `${label}, photo on arrival ${j + 1}` }));
  });
  clean(order.restoration_photos).slice(0, ORDER_PHOTOS).forEach((url, j) => plan.push({ key: `o-${j}`, url, caption: `Order photo ${j + 1} (restoration)` }));
  return plan;
}

// ── Events ────────────────────────────────────────────────────────────────────

const SHIPPING_EVENT_TYPES = new Set(["cards_received", "bag_label_bought", "label_regenerated", "label_emailed", "address_updated", "inbound_label_bought", "label_failed"]);
const SHIPPING_WORDS = /\b(received|shipped|delivered|label|tracking|in transit|address)\b/i;

/** "[card:uuid]" in a history line reads as the card's name. */
function readable(text: string | null | undefined, cards: readonly ClaimCard[]): string {
  const names = new Map(cards.map((c) => [c.id, cardName(c)]));
  return (text ?? "").replace(/\s*\[card:([0-9a-f-]{36})\]/gi, (_m, id: string) => (names.has(id) ? ` (${names.get(id)})` : "")).trim();
}

const byTime = <T extends { created_at: string }>(list: readonly T[]) =>
  [...list].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

export function shippingEvents(events: readonly ClaimEvent[]): ClaimEvent[] {
  return byTime(events).filter((e) =>
    SHIPPING_EVENT_TYPES.has(e.event_type) || (e.event_type === "status_updated" && SHIPPING_WORDS.test(e.description ?? "")));
}

export function customerTimeline(events: readonly ClaimEvent[]): ClaimEvent[] {
  return byTime(events).filter((e) => e.is_customer_visible === true);
}

// ── Money ─────────────────────────────────────────────────────────────────────

/** The order page's Payment Breakdown, with the tip named and the catch-all line in plain words. */
export function invoiceLines(d: Pick<ClaimData, "order" | "cards" | "services" | "events" | "signatures">) {
  const masters = d.signatures.filter((s) => s.type === "master_terms").sort((a, b) => String(a.signed_at ?? "").localeCompare(String(b.signed_at ?? "")));
  // The tip, as the customer signed for it at checkout (lib/refund-options.ts)
  const charges = orderCharges(d.order, checkoutLines(masters.map((s) => s.card_snapshot)));
  const instagram = d.services.find((s) => s.service_id === "instagram_feature");
  const pregrade = d.services.find((s) => s.service_id === "pregrade");
  return paymentBreakdown(
    {
      order: d.order,
      cards: d.cards.map((c) => ({ tier: c.tier ?? null })),
      instagramPaidCents: instagram?.price_cents ?? INSTAGRAM_FEATURE_CENTS,
      pregradeService: pregrade ? { price_cents: pregrade.price_cents ?? 0, quantity: pregrade.quantity ?? 1 } : null,
      repaidCents: repaidCentsFromEvents(d.events),
    },
    {
      tipCents: charges.tipCents,
      tierLabel: (t) => tierDisplayName(t),
      otherLabel: "Other charges (add-ons not itemized in the order record)",
    },
  );
}

const LIVE_REFUND = new Set(["succeeded", "pending", "requires_action"]);

// ── Building the document ─────────────────────────────────────────────────────

export function buildClaimDoc(d: ClaimData): ClaimDoc {
  const o = d.order;
  const orderNumber = displayOrderNumber(o.order_number);
  const sections: DocSection[] = [];
  const cardById = new Map(d.cards.map((c, i) => [c.id, { c, i }]));

  // 1. Customer
  const custAddress = addressLines(o.ship_from_address ?? null);
  sections.push({
    heading: "Customer",
    elements: [{
      type: "fields",
      rows: [
        ["Name", or(o.customer_name)],
        ["Email", or(o.customer_email)],
        ["Phone", or(o.customer_phone)],
        ["Address", custAddress ? custAddress.join("\n") : NOT_ON_RECORD],
        ...((): [string, string][] => {
          const name = str((o.ship_from_address as Record<string, unknown> | null)?.name);
          return name && name.toLowerCase() !== str(o.customer_name).toLowerCase() ? [["Name on the address", name]] : [];
        })(),
        ["Return address", custAddress ? "Same as the address above" : NOT_ON_RECORD],
      ],
    }],
  });

  // 2. Invoice / bill of sale / sales receipt
  const invoice: DocElement[] = [];
  const paidVia = o.stripe_session_id || o.stripe_payment_intent_id
    ? `Card payment through Stripe online checkout${o.payment_method && o.payment_method !== "card" ? ` (recorded as ${PAYMENT_METHOD[o.payment_method] ?? o.payment_method})` : ""}`
    : o.payment_method ? PAYMENT_METHOD[o.payment_method] ?? o.payment_method : NOT_ON_RECORD;
  invoice.push({
    type: "fields",
    rows: [
      ["Seller", `${BUSINESS_NAME} (${BUSINESS_WEBSITE})`],
      ["Buyer", or(o.customer_name)],
      ["Order number", orderNumber],
      ["Order date", dayTime(o.created_at)],
      ["Payment status", o.payment_status ? PAYMENT_STATUS[o.payment_status] ?? o.payment_status : NOT_ON_RECORD],
      ["Paid via", paidVia],
      ...(d.showDropoff ? [["Taken at", `Card show drop-off${d.showDropoff.dropoff_number != null ? ` #${d.showDropoff.dropoff_number}` : ""}`] as [string, string]] : []),
      ...(str(o.affiliate_code) ? [["Coupon / affiliate code", str(o.affiliate_code)] as [string, string]] : []),
      ...(str(o.gift_card_code) ? [["Gift card", str(o.gift_card_code)] as [string, string]] : []),
    ],
  });

  const svc = d.services.filter((s) => (s.price_cents ?? 0) !== 0 || str(s.service_name));
  if (svc.length) {
    invoice.push({ type: "subheading", text: "Services on the order" });
    invoice.push({
      type: "table",
      columns: [{ label: "Service", width: 0.55 }, { label: "Qty", width: 0.1, align: "right" }, { label: "Unit price", width: 0.17, align: "right" }, { label: "Amount", width: 0.18, align: "right" }],
      rows: svc.map((s) => {
        const q = s.quantity ?? 1;
        return [or(s.service_name, s.service_id ?? "Service"), String(q), money(s.price_cents), money((s.price_cents ?? 0) * q)];
      }),
    });
  }

  const priced = d.cards.filter((c) => c.service_price_cents != null);
  if (priced.length) {
    invoice.push({ type: "subheading", text: "Price of each card" });
    invoice.push({
      type: "table",
      columns: [{ label: "Card", width: 0.4 }, { label: "Tier", width: 0.15 }, { label: "Service", width: 0.15, align: "right" }, { label: "Discount", width: 0.15, align: "right" }, { label: "Tax", width: 0.15, align: "right" }],
      rows: priced.map((c) => [
        `${(cardById.get(c.id)?.i ?? 0) + 1}. ${cardName(c)}`,
        c.tier ? tierDisplayName(c.tier) : o.restoration_tier ? tierDisplayName(o.restoration_tier) : "",
        money(c.service_price_cents),
        c.discount_cents ? money(-(c.discount_cents)) : "",
        c.tax_cents != null ? money(c.tax_cents) : "",
      ]),
    });
  }

  const { rows: lines, totalCents } = invoiceLines(d);
  invoice.push({ type: "subheading", text: "Payment breakdown" });
  const refundRows = (d.refunds ?? []).filter((r) => !r.status || LIVE_REFUND.has(r.status));
  const ledgerRefunded = refundRows.reduce((s, r) => s + (cents(r.amount_cents) ?? 0), 0);
  const refunded = Math.max(cents(o.refunded_cents) ?? 0, ledgerRefunded);
  invoice.push({
    type: "amounts",
    rows: lines.map((l) => ({ label: l.label, amount: money(l.cents) })),
    total: [
      { label: d.showDropoff ? "Show drop-off total" : "Total charged", amount: money(totalCents) },
      ...(refunded > 0 ? [{ label: "Refunded", amount: money(-refunded) }, { label: "Net paid", amount: money(Math.max(0, totalCents - refunded)) }] : []),
    ],
  });

  // Payments made after the checkout (added cards, upgrades, payment links), as the order's history records them
  const later = byTime(d.events).filter((e) => ["cards_added", "tier_upgraded", "payment_link_paid"].includes(e.event_type));
  if (later.length) {
    invoice.push({ type: "subheading", text: "Payments after the checkout (included in the total above)" });
    invoice.push({ type: "table", columns: [{ label: "Date", width: 0.3 }, { label: "Payment", width: 0.7 }], rows: later.map((e) => [dayTime(e.created_at), readable(e.description, d.cards)]) });
  }

  invoice.push({ type: "subheading", text: "Refunds" });
  if (d.refunds === null) {
    invoice.push({ type: "para", text: refunded > 0 ? `The refund records couldn't be read. The order shows ${money(refunded)} refunded.` : "The refund records couldn't be read." });
  } else if (refundRows.length) {
    invoice.push({
      type: "table",
      columns: [{ label: "Date", width: 0.24 }, { label: "Amount", width: 0.14, align: "right" }, { label: "For", width: 0.3 }, { label: "Stripe refund ID", width: 0.32 }],
      rows: byTime(refundRows.map((r) => ({ ...r, created_at: r.refunded_at ?? "" }))).map((r) => [
        r.refunded_at ? dayTime(r.refunded_at) : NOT_ON_RECORD,
        money(r.amount_cents),
        r.card_id && cardById.has(r.card_id) ? `Card ${cardById.get(r.card_id)!.i + 1}: ${cardName(cardById.get(r.card_id)!.c)}` : "Order",
        or(r.stripe_refund_id, "-") + (r.status && r.status !== "succeeded" ? ` (${r.status})` : ""),
      ]),
      footer: ["Total refunded", money(ledgerRefunded), "", ""],
    });
    if ((cents(o.refunded_cents) ?? 0) > ledgerRefunded) invoice.push({ type: "note", text: `The order record shows ${money(o.refunded_cents)} refunded in all, more than the refunds listed (some were made before refunds were itemized).` });
  } else if (refunded > 0) {
    invoice.push({ type: "para", text: `The order record shows ${money(refunded)} refunded (no itemized refund on record).` });
  } else {
    invoice.push({ type: "para", text: "No refunds on record. Net paid equals the total charged." });
  }
  sections.push({ heading: "Invoice / bill of sale / sales receipt", elements: invoice });

  // 3. Payment record (credit card billing)
  const pay: DocElement[] = [];
  const refs: [string, string][] = [
    ...(str(o.stripe_session_id) ? [["Stripe checkout session", str(o.stripe_session_id)] as [string, string]] : []),
    ...(str(o.stripe_payment_intent_id) ? [["Stripe payment intent", str(o.stripe_payment_intent_id)] as [string, string]] : []),
  ];
  const confirmed = byTime(d.events).filter((e) => e.event_type === "payment_received");
  if (d.stripe.state === "ok" && d.stripe.payments.length) {
    pay.push({ type: "para", text: "Read from Stripe, the card processor, when this document was made." });
    d.stripe.payments.forEach((p, i) => {
      pay.push({ type: "subheading", text: `Payment ${i + 1}: ${PAYMENT_KIND[p.kind]}` });
      pay.push({
        type: "fields",
        rows: [
          ["Date", unixDayTime(p.created)],
          ["Amount", `${money(p.amountCents)}${p.currency && p.currency.toLowerCase() !== "usd" ? ` ${p.currency.toUpperCase()}` : ""}`],
          ["Payment method", cardLine(p)],
          ...(p.billingName ? [["Cardholder", p.billingName] as [string, string]] : []),
          ...(p.billingEmail ? [["Billing email", p.billingEmail] as [string, string]] : []),
          ...(p.billingPostalCode || p.billingCountry ? [["Billing postal code", [p.billingPostalCode, p.billingCountry].filter(Boolean).join(", ")] as [string, string]] : []),
          ["Status", p.status ? capitalize(p.status) : NOT_ON_RECORD],
          ["Refunded on Stripe", p.refundedCents > 0 ? money(p.refundedCents) : "None"],
          ...(p.statementDescriptor ? [["On the card statement as", p.statementDescriptor] as [string, string]] : []),
          ["Stripe charge ID", or(p.chargeId)],
          ["Stripe payment intent", p.paymentIntentId],
          ["Receipt number", or(p.receiptNumber)],
          ["Stripe receipt", or(p.receiptUrl)],
        ],
      });
    });
    if (d.stripe.payments.some((p) => p.receiptUrl)) pay.push({ type: "note", text: "The Stripe receipt link opens Stripe's own hosted receipt for that payment, which is proof of payment from the card processor." });
    if (refs.length) pay.push({ type: "fields", rows: refs });
  } else if (d.stripe.state === "ok") {
    pay.push({ type: "para", text: "Stripe holds no completed payment for this order's checkout." });
    if (refs.length) pay.push({ type: "fields", rows: refs });
  } else if (d.stripe.state === "none") {
    pay.push({ type: "para", text: `No Stripe checkout or payment is stored on this order${d.showDropoff ? " (taken at a card show drop-off)" : ""}.` });
    pay.push({ type: "fields", rows: [["Paid via", o.payment_method ? PAYMENT_METHOD[o.payment_method] ?? o.payment_method : NOT_ON_RECORD]] });
  } else {
    pay.push({ type: "para", text: `Payment record unavailable: Stripe couldn't be read${d.stripe.reason ? ` (${d.stripe.reason})` : ""}. Download this document again later to include it.` });
    if (refs.length) pay.push({ type: "fields", rows: refs });
  }
  if (confirmed.length) {
    pay.push({ type: "subheading", text: "Payment confirmations in the order history" });
    pay.push({ type: "table", columns: [{ label: "Date", width: 0.3 }, { label: "Entry", width: 0.7 }], rows: confirmed.map((e) => [dayTime(e.created_at), readable(e.description, d.cards)]) });
  }
  sections.push({ heading: "Payment record (credit card billing)", elements: pay });

  // 4. Statement of value / items shipped
  const val: DocElement[] = [];
  val.push({ type: "para", text: "Declared value (as stated by the customer at checkout). Each value is the customer's own statement of the card's value, recorded when the order was placed. It is not an appraisal by The Card Doc." });
  let declaredTotal = 0;
  let anyValue = false;
  let changedNote = false;
  val.push({
    type: "table",
    columns: [{ label: "#", width: 0.05 }, { label: "Card", width: 0.45 }, { label: "Card ID", width: 0.14 }, { label: "Declared value", width: 0.18, align: "right" }, { label: "Refunded", width: 0.18 }],
    rows: d.cards.map((c, i) => {
      const v = declaredValues(c);
      if (v.checkout != null) { declaredTotal += v.checkout; anyValue = true; }
      const changed = v.now != null && v.checkout != null && v.now !== v.checkout;
      if (changed) changedNote = true;
      const details = cardDetails(c);
      return [
        String(i + 1),
        `${cardName(c)}${details ? `\n${details}` : ""}${c.tier ? `\nTier: ${tierDisplayName(c.tier)}` : ""}`,
        or(c.card_code, "-"),
        v.checkout != null ? `${money(v.checkout)}${changed ? `*` : ""}` : NOT_ON_RECORD,
        refundState(c),
      ];
    }),
    footer: anyValue ? ["", `Total declared value (${d.cards.length} card${d.cards.length === 1 ? "" : "s"})`, "", money(declaredTotal), ""] : undefined,
  });
  if (!d.cards.length) val.push({ type: "para", text: "No cards on record for this order." });
  if (changedNote) {
    const notes = d.cards.map((c, i) => ({ v: declaredValues(c), i })).filter(({ v }) => v.now != null && v.checkout != null && v.now !== v.checkout);
    val.push({ type: "note", text: `* Changed on the order record after checkout: ${notes.map(({ v, i }) => `card ${i + 1} now shows ${money(v.now)}`).join("; ")}.` });
  }
  const insuredValue = cents(o.insurance_declared_value_cents);
  const insType = str(o.insurance_type);
  val.push({ type: "subheading", text: "Shipping insurance bought from The Card Doc" });
  val.push({
    type: "fields",
    rows: [
      ["Insurance", insuredValue && insType && insType !== "none"
        ? `${INSURANCE_TYPE[insType] ?? insType}, declared value ${money(insuredValue)}`
        : o.insurance_election === "declined" ? "Declined by the customer at checkout" : "None on record"],
      ...(o.insurance_election && o.insurance_election !== "declined" ? [["Choice at checkout", capitalize(o.insurance_election)] as [string, string]] : []),
    ],
  });

  // The customer's signed record of the values
  val.push({ type: "subheading", text: "Signed record of values" });
  const masters = d.signatures.filter((s) => s.type === "master_terms").sort((a, b) => String(a.signed_at ?? "").localeCompare(String(b.signed_at ?? "")));
  const slabs = d.signatures.filter((s) => s.type === "slab_removal");
  const oldSigned = byTime(d.events).filter((e) => e.event_type === "customer_signed" || e.event_type === "terms_accepted");
  let signedAny = false;
  for (const s of masters) {
    signedAny = true;
    val.push({ type: "para", text: `Signed by ${or(s.typed_full_name)} on ${dayTime(s.signed_at)}${s.terms_version ? ` (Terms of Service v${s.terms_version})` : s.document_title ? ` (${s.document_title})` : ""}, with the declared values and services below.` });
    const snap = (s.card_snapshot ?? null) as { cards?: unknown; order_lines?: unknown; total_cents?: unknown } | null;
    const sCards = Array.isArray(snap?.cards) ? (snap!.cards as Record<string, unknown>[]) : [];
    if (sCards.length) {
      val.push({
        type: "table",
        columns: [{ label: "Card as signed", width: 0.45 }, { label: "Declared value", width: 0.17, align: "right" }, { label: "Services signed for", width: 0.38 }],
        rows: sCards.map((c, i) => {
          const holder = [str(c.grading_company), str(c.grade)].filter(Boolean).join(" ");
          const title = [str(c.card_year), str(c.card_set), str(c.card_name)].filter(Boolean).join(" ")
            + (str(c.card_number) ? ` #${str(c.card_number).replace(/^#/, "")}` : "")
            + (str(c.variation) ? ` (${str(c.variation)})` : "")
            + (holder || str(c.cert_number) ? `\n${holder || "Graded holder"}${str(c.cert_number) ? `, cert #${str(c.cert_number)}` : ""}` : "");
          const services = Array.isArray(c.services) ? (c.services as Record<string, unknown>[]) : [];
          return [
            `${i + 1}. ${title || "Card"}`,
            cents(c.declared_value_cents) != null ? money(cents(c.declared_value_cents)) : "Not given",
            services.map((l) => `${str(l.name)}${cents(l.cents) != null ? `: ${money(cents(l.cents))}` : ""}`).join("\n") || "-",
          ];
        }),
      });
    }
    const oLines = Array.isArray(snap?.order_lines) ? (snap!.order_lines as Record<string, unknown>[]) : [];
    if (oLines.length || cents(snap?.total_cents) != null) {
      val.push({
        type: "amounts",
        rows: oLines.map((l) => ({ label: str(l.name), amount: cents(l.cents) != null ? money(cents(l.cents)) : "" })),
        total: cents(snap?.total_cents) != null ? [{ label: "Total signed for", amount: money(cents(snap?.total_cents)) }] : undefined,
      });
    }
  }
  for (const s of slabs) {
    signedAny = true;
    const card = s.order_item_id ? cardById.get(s.order_item_id) : undefined;
    val.push({ type: "para", text: `${or(s.document_title, "Slab Removal Authorization")}${card ? ` for card ${card.i + 1} (${cardName(card.c)})` : ""}: signed by ${or(s.typed_full_name)} on ${dayTime(s.signed_at)}.` });
  }
  for (const a of d.agreements) {
    signedAny = true;
    val.push({
      type: "para",
      text: `${or(a.kind, "Agreement")}${a.version ? ` v${a.version}` : ""}${a.card_name ? ` for ${a.card_name}` : ""}${cents(a.declared_value_cents) != null ? `, declared value ${money(a.declared_value_cents)}` : ""}: signed by ${or(a.signer_name)} on ${dayTime(a.signed_at)}.`,
    });
  }
  for (const e of oldSigned) {
    signedAny = true;
    val.push({ type: "para", text: `${dayTime(e.created_at)}: ${readable(e.description, d.cards)}` });
  }
  if (!signedAny) val.push({ type: "para", text: "No signed record on file for this order." });
  sections.push({ heading: "Statement of value / items shipped", elements: val });

  // 5. Shipping record
  const ship: DocElement[] = [];
  const inboundHow = o.inbound_method === "buy_label" ? "Prepaid label bought from The Card Doc at checkout"
    : o.inbound_method === "self_ship" ? "The customer shipped the cards on their own"
    : o.inbound_method === "dropoff_appt" ? "Drop-off appointment: the customer handed the cards over in person"
    : o.inbound_method ? o.inbound_method : NOT_ON_RECORD;
  const shopAddress = addressLines(o.ship_to_address ?? null, { withName: true });
  ship.push({ type: "subheading", text: "Cards sent to The Card Doc" });
  ship.push({
    type: "fields",
    rows: [
      ["How", inboundHow],
      ...(o.inbound_method === "buy_label" ? [["Carrier and service", [str(o.inbound_carrier), str(o.inbound_service_level)].filter(Boolean).join(" ") || NOT_ON_RECORD] as [string, string]] : []),
      ["Tracking number", or(o.inbound_tracking_number)],
      ...(str(o.inbound_tracking_url) ? [["Tracking link", str(o.inbound_tracking_url)] as [string, string]] : []),
      ...(str(o.inbound_tracking_status) ? [["Last tracking status", str(o.inbound_tracking_status)] as [string, string]] : []),
      ...(o.inbound_method === "buy_label" ? [["Label", str(o.shipping_label_url) || str(o.inbound_label_url) ? "On file" : NOT_ON_RECORD] as [string, string]] : []),
      ...((cents(o.inbound_cost_cents) ?? 0) > 0 ? [["Label cost", money(o.inbound_cost_cents)] as [string, string]] : []),
      ["Sent to", shopAddress ? shopAddress.join(", ") : NOT_ON_RECORD],
    ],
  });
  if (d.inboundLabels.length) {
    ship.push({ type: "subheading", text: "More labels to send cards in" });
    d.inboundLabels.forEach((l, i) => {
      ship.push({
        type: "fields",
        rows: [
          ["Label", `${i + 2} of the order${l.status ? ` (${l.status})` : ""}`],
          ["Carrier and service", [str(l.carrier), str(l.service)].filter(Boolean).join(" ") || NOT_ON_RECORD],
          ["Tracking number", or(l.tracking_number)],
          ...(str(l.tracking_url) ? [["Tracking link", str(l.tracking_url)] as [string, string]] : []),
          ...(str(l.tracking_status) ? [["Last tracking status", str(l.tracking_status)] as [string, string]] : []),
          ...(cents(l.cost_cents) != null ? [["Label cost", money(l.cost_cents)] as [string, string]] : []),
          ...((cents(l.insurance_cents) ?? 0) > 0 ? [["Insured for", money(l.insurance_cents)] as [string, string]] : []),
          ...(l.signature ? [["Signature confirmation", "Yes"] as [string, string]] : []),
          ["Bought", l.purchased_at ? dayTime(l.purchased_at) : NOT_ON_RECORD],
          ...(l.delivered_at ? [["Delivered", dayTime(l.delivered_at)] as [string, string]] : []),
        ],
      });
    });
  }

  ship.push({ type: "subheading", text: "Cards returned to the customer" });
  const paidService = o.inbound_service_level
    ? [str(o.inbound_carrier), str(o.inbound_service_level)].filter(Boolean).join(" ")
    : o.return_service_level ? [str(o.return_carrier), str(o.return_service_level)].filter(Boolean).join(" ") : "";
  const returnInsured = (o.insurance_type === "round_trip" || o.insurance_type === "return") && (insuredValue ?? 0) > 0;
  const outboundSame = !o.outbound_tracking_number || o.outbound_tracking_number === o.tracking_number;
  ship.push({
    type: "fields",
    rows: [
      ["Return service paid for", paidService || NOT_ON_RECORD],
      ["Shipping charged", (cents(o.shipping_cents) ?? 0) > 0
        ? `${money(o.shipping_cents)} (${o.inbound_method === "buy_label" ? "prepaid label, to The Card Doc and back" : "return shipping"})`
        : NOT_ON_RECORD],
      ...((o.return_shipments_charged ?? 1) > 1 ? [["Packages back paid for", `${o.return_shipments_charged} (one per tier)`] as [string, string]] : []),
      ["Return tracking number", or(o.tracking_number)],
      ...(outboundSame && (str(o.outbound_carrier) || str(o.outbound_service_level)) ? [["Carrier and service", [str(o.outbound_carrier), str(o.outbound_service_level)].filter(Boolean).join(" ")] as [string, string]] : []),
      ...(outboundSame && str(o.outbound_tracking_url) ? [["Tracking link", str(o.outbound_tracking_url)] as [string, string]] : []),
      ...(str(o.outbound_tracking_status) ? [["Last tracking status", str(o.outbound_tracking_status)] as [string, string]] : []),
      ...(!outboundSame ? [["Return label", `${[str(o.outbound_carrier), str(o.outbound_service_level)].filter(Boolean).join(" ")} tracking ${str(o.outbound_tracking_number)}${str(o.outbound_tracking_url) ? ` (${str(o.outbound_tracking_url)})` : ""}`] as [string, string]] : []),
      ["Return label", str(o.return_label_url) || str(o.outbound_label_url) ? "On file"
        : d.bagShipments.some((b) => b.label_url || b.tracking_number) ? "See the return labels and packages below" : NOT_ON_RECORD],
      ["Signature confirmation", o.add_signature_confirmation ? "Yes (paid for)" : "No"],
      ["Return insurance", returnInsured ? `Insured, declared value ${money(insuredValue)}` : "None on record"],
      ["Shipped from", d.business.addressLines ? [BUSINESS_NAME, ...d.business.addressLines].join(", ") : NOT_ON_RECORD],
      ["Returned to", custAddress ? custAddress.join(", ") : NOT_ON_RECORD],
    ],
  });

  if (d.bagShipments.length) {
    ship.push({ type: "subheading", text: "Return labels and packages" });
    const sorted = [...d.bagShipments].sort((a, b) => String(a.purchased_at ?? a.created_at ?? "").localeCompare(String(b.purchased_at ?? b.created_at ?? "")));
    sorted.forEach((b, i) => {
      ship.push({
        type: "fields",
        rows: [
          ["Package", `${i + 1}${(b.bag_codes?.length ?? 0) > 1 ? `: bags ${b.bag_codes!.join(" + ")} (one package)` : b.bag_code ? `: bag ${b.bag_code}` : b.order_label ? ": the whole order" : ""}${b.status ? ` (${b.status})` : ""}`],
          ["Carrier and service", [str(b.carrier), str(b.service)].filter(Boolean).join(" ") || NOT_ON_RECORD],
          ["Tracking number", or(b.tracking_number)],
          ...(str(b.tracking_url) ? [["Tracking link", str(b.tracking_url)] as [string, string]] : []),
          ...(cents(b.cost_cents) != null ? [["Label cost", money(b.cost_cents)] as [string, string]] : []),
          ["Insured for", (cents(b.insurance_cents) ?? 0) > 0 ? money(b.insurance_cents) : "No insurance on this label"],
          ["Bought", b.purchased_at ? dayTime(b.purchased_at) : NOT_ON_RECORD],
          ...(b.shipped_at ? [["Shipped", dayTime(b.shipped_at)] as [string, string]] : []),
          ...(b.delivered_at ? [["Delivered", dayTime(b.delivered_at)] as [string, string]] : []),
          ...(b.replaced_at ? [["Replaced", `${dayTime(b.replaced_at)}${b.replaced_reason ? `: ${b.replaced_reason}` : ""}${b.replaced_note ? ` (${b.replaced_note})` : ""}`] as [string, string]] : []),
        ],
      });
    });
  }

  const shipEvents = shippingEvents(d.events);
  ship.push({ type: "subheading", text: "Shipping history" });
  if (shipEvents.length) {
    ship.push({ type: "table", columns: [{ label: "Date", width: 0.28 }, { label: "Entry", width: 0.72 }], rows: shipEvents.map((e) => [dayTime(e.created_at), readable(e.description, d.cards)]) });
  } else {
    ship.push({ type: "para", text: "No shipping entries in the order history." });
  }
  sections.push({ heading: "Shipping record", elements: ship });

  // 6. Order history
  const timeline = customerTimeline(d.events);
  sections.push({
    heading: "Order history (online transaction printout)",
    elements: [
      { type: "para", text: `The order's timeline from ${BUSINESS_NAME}'s online order system: the entries shown to the customer, oldest first.` },
      {
        type: "table",
        columns: [{ label: "Date", width: 0.28 }, { label: "Entry", width: 0.72 }],
        rows: [[dayTime(o.created_at), `Order ${orderNumber} placed online`], ...timeline.map((e) => [dayTime(e.created_at), readable(e.description, d.cards)])],
      },
      { type: "fields", rows: [["Status now", statusLabel(o.status)]] },
    ],
  });

  // 7. Photos
  const included = d.photos.filter((p) => p.image);
  const skipped = d.photos.length - included.length;
  const photoEls: DocElement[] = [];
  if (included.length) photoEls.push({ type: "photos", items: included.map((p) => ({ caption: p.caption, bytes: p.image!.bytes, format: p.image!.format })) });
  else photoEls.push({ type: "para", text: d.photos.length ? "The photos on file couldn't be included." : "No photos on file for this order." });
  if (skipped > 0 && included.length) photoEls.push({ type: "note", text: `${skipped} more photo${skipped === 1 ? "" : "s"} on file couldn't be included (not a JPG or PNG, too large, or not reachable).` });
  sections.push({ heading: "Photos", elements: photoEls });

  // Header
  const legal = d.business.legalName && d.business.legalName.toLowerCase() !== BUSINESS_NAME.toLowerCase() ? d.business.legalName : null;
  const businessLines = [
    ...(d.business.addressLines ?? [`Address: ${NOT_ON_RECORD}`]),
    [d.business.email, d.business.phone].filter(Boolean).join("  ·  "),
    BUSINESS_WEBSITE,
  ].filter(Boolean);
  const numbered = sections.map((s, i) => ({ ...s, heading: `${i + 1}. ${s.heading}` }));
  const at = (name: string) => numbered.findIndex((s) => s.heading.includes(name)) + 1;
  return {
    title: `${orderNumber} claim documents`,
    orderNumber,
    footer: `${BUSINESS_NAME} · Order ${orderNumber}`,
    business: { name: BUSINESS_NAME, legalName: legal, lines: businessLines },
    meta: [
      ["Document date", day(d.now)],
      ["Order number", orderNumber],
      ["Order date", day(o.created_at)],
      ["Order status", statusLabel(o.status)],
    ],
    intro: `Order records for a shipping claim, taken from ${BUSINESS_NAME}'s order system on ${day(d.now)}. Anything the records don't hold is marked "${NOT_ON_RECORD}".`,
    guide: [
      ["Sales receipt, invoice or bill of sale", `Section ${at("Invoice")}`],
      ["Credit card billing statement", `Section ${at("Payment record")}`],
      ["Statement of value", `Section ${at("Statement of value")} (declared by the customer)`],
      ["Printouts of the online transaction", `Sections ${at("Shipping record")} and ${at("Order history")}`],
    ],
    sections: numbered,
  };
}

/** The footer of each page: "The Card Doc · Order CD-1516 · page 2 of 5". */
export const pageFooter = (doc: Pick<ClaimDoc, "footer">, page: number, pages: number) => `${doc.footer} · page ${page} of ${pages}`;
