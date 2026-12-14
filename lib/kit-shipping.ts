import { shippo, businessAddress } from "@/lib/shippo";
import {
  WeightUnitEnum,
  DistanceUnitEnum,
  CustomsDeclarationContentsTypeEnum,
  CustomsDeclarationNonDeliveryOptionEnum,
  CustomsDeclarationEelPfcEnum,
} from "shippo/models/components";
import type { ShippingAddress } from "@/lib/shipping-address";
import { offeredAtCheckout } from "@/lib/checkout-carriers";

/**
 * Kit shipping is priced from live carrier rates for the customer's address
 * and the speed they pick, plus handling: $2 in the US (the owner's call),
 * $10 abroad (as before). The rate they pick is bought as the outbound label
 * when they pay (the Stripe webhook, from metadata.kit_rate_object_id).
 */
export const DOMESTIC_HANDLING_CENTS = 200;
export const INTERNATIONAL_HANDLING_CENTS = 1000;

const BOX_KEYWORDS = ["official", "essential", "clamp"];

export type KitParcelItem = { name: string; quantity?: number };

/**
 * The kit parcel: a box for kits with tools, else a mailer, scaled by
 * quantity so several kits are quoted (and their label bought) at their real
 * weight. One box kit is 10x7x7 in, 4 lb; more box kits stack two wide
 * (10x14 in) and 7 in high per pair, 4 lb each. Mailer-only items are 6 oz
 * each (8x5x1 in, 1 in per extra item); inside a box they add their weight
 * only. A parcel over carrier limits is refused (kitParcelTooLarge).
 */
export function kitParcel(items: (string | KitParcelItem)[]) {
  let boxUnits = 0;
  let mailerUnits = 0;
  for (const raw of items) {
    const item = typeof raw === "string" ? { name: raw, quantity: 1 } : raw;
    const qty = Math.max(1, Math.min(99, Math.floor(item.quantity ?? 1) || 1));
    const name = item.name.toLowerCase();
    if (BOX_KEYWORDS.some((kw) => name.includes(kw))) boxUnits += qty;
    else mailerUnits += qty;
  }
  if (boxUnits > 0) {
    const pounds = boxUnits * 4 + (mailerUnits * 6) / 16;
    return {
      massUnit: WeightUnitEnum.Lb,
      weight: String(Math.round(pounds * 100) / 100),
      distanceUnit: DistanceUnitEnum.In,
      length: "10",
      width: boxUnits > 1 ? "14" : "7",
      height: String(7 * Math.ceil(boxUnits / 2)),
    };
  }
  const units = Math.max(1, mailerUnits);
  return {
    massUnit: WeightUnitEnum.Oz,
    weight: String(6 * units),
    distanceUnit: DistanceUnitEnum.In,
    length: "8",
    width: "5",
    height: String(units),
  };
}

/** USPS limits for one parcel: 108 in length plus girth, 70 lb. */
const MAX_LENGTH_PLUS_GIRTH_IN = 108;
const MAX_WEIGHT_LB = 70;

export const KIT_LARGE_ORDER_MESSAGE =
  "This order is too big to ship as one package. For large kit orders, DM us on Instagram @the_card_doc.";

/** True when the parcel is over the carrier size or weight limit. */
export function kitParcelTooLarge(parcel: ReturnType<typeof kitParcel>) {
  const [longest, a, b] = [parcel.length, parcel.width, parcel.height]
    .map(Number)
    .sort((x, y) => y - x);
  const pounds = parcel.massUnit === WeightUnitEnum.Lb ? Number(parcel.weight) : Number(parcel.weight) / 16;
  return longest + 2 * (a + b) > MAX_LENGTH_PLUS_GIRTH_IN || pounds > MAX_WEIGHT_LB;
}

export type KitRate = {
  id: string;
  provider: string;
  service: string;
  days: number | null;
  postageCents: number;
  /** What the customer pays: postage plus handling. */
  priceCents: number;
};

function handlingFor(country: string) {
  return country === "US" ? DOMESTIC_HANDLING_CENTS : INTERNATIONAL_HANDLING_CENTS;
}

/** Live rates for a kit order, cheapest first, one per carrier service (up to 5). */
export async function quoteKitRates(opts: {
  address: ShippingAddress;
  name: string;
  phone?: string;
  email?: string;
  /** Cart items with quantities (or bare names, counted once each). */
  items: (string | KitParcelItem)[];
  declaredValueCents: number;
}): Promise<KitRate[]> {
  const { address: a } = opts;
  const parcel = kitParcel(opts.items);
  const international = a.country !== "US";
  const shipment = await shippo.shipments.create({
    addressFrom: businessAddress,
    addressTo: {
      name: opts.name || "Customer",
      street1: a.street1,
      street2: a.street2 ?? "",
      city: a.city,
      state: a.state ?? "",
      zip: a.zip,
      country: a.country,
      ...(opts.phone ? { phone: opts.phone } : {}),
      ...(opts.email ? { email: opts.email } : {}),
    },
    parcels: [parcel],
    // Abroad, the label can only be bought later if the quote carries customs
    ...(international ? {
      customsDeclaration: {
        certify: true,
        certifySigner: businessAddress.name || "TCD",
        contentsType: CustomsDeclarationContentsTypeEnum.Merchandise,
        nonDeliveryOption: CustomsDeclarationNonDeliveryOptionEnum.Return,
        eelPfc: CustomsDeclarationEelPfcEnum.NOEEI3037A,
        items: [{
          description: "Card restoration kit supplies",
          quantity: 1,
          netWeight: parcel.weight,
          massUnit: parcel.massUnit,
          valueAmount: (Math.max(100, opts.declaredValueCents) / 100).toFixed(2),
          valueCurrency: "USD",
          originCountry: "US",
        }],
      },
    } : {}),
    async: false,
  });

  const handling = handlingFor(a.country);
  const seen = new Set<string>();
  return [...(shipment.rates ?? [])]
    .filter((r) => parseFloat(r.amount) > 0 && offeredAtCheckout(r.provider))
    .sort((x, y) => parseFloat(x.amount) - parseFloat(y.amount))
    .filter((r) => {
      const key = `${r.provider}|${r.servicelevel?.name ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 5)
    .map((r) => {
      const postageCents = Math.round(parseFloat(r.amount) * 100);
      return {
        id: r.objectId,
        provider: r.provider,
        service: r.servicelevel?.name ?? "",
        days: r.estimatedDays ?? null,
        postageCents,
        priceCents: postageCents + handling,
      };
    });
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Looks the chosen rate up at Shippo (never trusting the price the browser
 * sends) and checks it was quoted for this order's address.
 */
/** A parcel's weight in pounds, whatever unit it was quoted in. */
function poundsOf(weight: unknown, unit: unknown): number {
  const w = Number(weight);
  switch (String(unit ?? "lb").toLowerCase()) {
    case "oz": return w / 16;
    case "g": return w / 453.592;
    case "kg": return w * 2.20462;
    default: return w;
  }
}

/** True when a quoted Shippo parcel matches the parcel this cart ships in. */
function sameParcel(quoted: unknown, expected: ReturnType<typeof kitParcel>): boolean {
  if (!quoted || typeof quoted !== "object") return false;
  const q = quoted as Record<string, unknown>;
  const dims = (p: { length: unknown; width: unknown; height: unknown }) =>
    [p.length, p.width, p.height].map(Number).sort((a, b) => a - b);
  const qd = dims({ length: q.length, width: q.width, height: q.height });
  const ed = dims(expected);
  if (qd.some((d, i) => Math.abs(d - ed[i]) > 0.05)) return false;
  const qLb = poundsOf(q.weight, q.massUnit ?? q.mass_unit);
  const eLb = poundsOf(expected.weight, expected.massUnit);
  return Math.abs(qLb - eLb) <= 0.05;
}

/**
 * Looks up a rate the customer picked and checks it was quoted for this
 * address and, when given, for this cart's parcel (so a 1-kit quote can't pay
 * for a bigger order). Returns null when it doesn't match.
 */
export async function verifyKitRate(rateId: string, address: ShippingAddress, expectedParcel?: ReturnType<typeof kitParcel>): Promise<KitRate | null> {
  try {
    const rate = await shippo.rates.get(rateId);
    if (!offeredAtCheckout(rate.provider)) return null;
    const shipment = await shippo.shipments.get(rate.shipment);
    const to = shipment.addressTo;
    const sameAddress = norm(to?.street1) === norm(address.street1)
      && norm(to?.zip).slice(0, 5) === norm(address.zip).slice(0, 5)
      && (to?.country ?? "US").toUpperCase() === address.country;
    if (!sameAddress) return null;
    if (expectedParcel && !sameParcel(shipment.parcels?.[0], expectedParcel)) return null;
    const postageCents = Math.round(parseFloat(rate.amount) * 100);
    return {
      id: rate.objectId,
      provider: rate.provider,
      service: rate.servicelevel?.name ?? "",
      days: rate.estimatedDays ?? null,
      postageCents,
      priceCents: postageCents + handlingFor(address.country),
    };
  } catch (err) {
    console.error("Kit rate lookup failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export type KitLabel = {
  labelUrl: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  /** The rate's carrier (Shippo provider, e.g. "USPS", "UPS"), when the caller knows it. */
  carrier: string | null;
  /** Commercial invoice for customs, when the carrier makes one (international). */
  customsUrl: string | null;
};

/**
 * Buys the rate the customer picked at checkout as the outbound label.
 * Called once per paid order by the Stripe webhook. REST rather than the SDK
 * so the response's messages come back whole for the admin email.
 */
export async function buyKitLabel(rateId: string, international: boolean, carrier: string | null = null): Promise<{ label: KitLabel } | { error: string }> {
  try {
    const res = await fetch("https://api.goshippo.com/transactions/", {
      method: "POST",
      headers: {
        Authorization: `ShippoToken ${process.env.SHIPPO_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      // US: a 4x6 for the thermal printer; abroad: the full page the admin label route uses
      body: JSON.stringify({ rate: rateId, label_file_type: international ? "PDF" : "PDF_4x6", async: false }),
    });
    const tx = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (tx.status !== "SUCCESS" || !tx.label_url) {
      const messages = (tx.messages as { text?: string }[] | undefined) ?? [];
      const detail = messages.map((m) => m.text).filter(Boolean).join("; ") || (tx.detail as string | undefined) || `Shippo status ${tx.status ?? res.status}`;
      return { error: detail };
    }
    return {
      label: {
        labelUrl: tx.label_url as string,
        trackingNumber: (tx.tracking_number as string | undefined) || null,
        trackingUrl: (tx.tracking_url_provider as string | undefined) || null,
        carrier: carrier?.trim() || null,
        customsUrl: (tx.commercial_invoice_url as string | undefined) || null,
      },
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
