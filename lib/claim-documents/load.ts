import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stripe } from "@/lib/stripe";
import { orderPayments } from "@/lib/order-payments";
import {
  collapsePackages, photoPlan, type ClaimAgreement, type ClaimBagShipment, type ClaimBusiness, type ClaimCard, type ClaimData, type ClaimEvent,
  type ClaimInboundLabel, type ClaimOrder, type ClaimPhoto, type ClaimRefund, type ClaimService, type ClaimSignature,
  type StripePaymentRecord, type StripeRead,
} from "./model";

/**
 * Reads everything the claim documents print for one order: the order and
 * its cards, services, history, refunds, signed records, labels and
 * shipments from the database; its Stripe payments; its photos. Read-only:
 * it writes nothing anywhere (no database writes, Stripe reads only). A
 * missing table or a failed read leaves that part out rather than failing
 * the document; only the order itself must be read. Server only.
 */

const STRIPE_TIMEOUT_MS = 15_000;
const PHOTO_TIMEOUT_MS = 10_000;
const PHOTO_CONCURRENCY = 6;
/** Read at most this much of one photo */
const PHOTO_MAX_DOWNLOAD = 15 * 1024 * 1024;
/** Without a resizer, a photo bigger than this is left out */
const PHOTO_MAX_RAW = 3 * 1024 * 1024;
/** Photos are resized to fit this box (points print at 72 dpi: plenty for a 2-inch print) */
const PHOTO_MAX_PX = 1200;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The business's name, postal address, email and phone, from the settings the shipping labels and emails use. */
export function claimBusiness(): ClaimBusiness {
  const env = (k: string) => process.env[k]?.trim() || "";
  const street = [env("BUSINESS_SHIPPING_STREET1"), env("BUSINESS_SHIPPING_STREET2")].filter(Boolean);
  const cityLine = [env("BUSINESS_SHIPPING_CITY"), [env("BUSINESS_SHIPPING_STATE"), env("BUSINESS_SHIPPING_ZIP")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const lines = [...street, cityLine].filter(Boolean);
  return {
    addressLines: street.length && cityLine ? lines : null,
    // As the customer emails show it (lib/customer-email.ts), else the reply-to every email carries (lib/resend.ts)
    email: env("CONTACT_EMAIL") || env("BUSINESS_SHIPPING_EMAIL") || "thecarddoc1@gmail.com",
    phone: env("BUSINESS_SHIPPING_PHONE") || null,
    legalName: env("BUSINESS_SHIPPING_NAME") || null,
  };
}

/** A read that may fail (a table not migrated yet): its rows, or [] with the error logged. */
type BagShipmentClaimRow = ClaimBagShipment & { bag_id?: string | null; id?: string | null; package_id?: string | null };
const BAG_SHIPMENT_COLUMNS = "bag_id, status, carrier, service, tracking_number, tracking_url, label_url, cost_cents, insurance_cents, order_label, purchased_at, shipped_at, delivered_at, replaced_at, replaced_reason, replaced_note, created_at";

/**
 * The order's return labels, with the package each went in (bags shipped
 * together share bag_shipments.package_id); before
 * 20261201_ship_together.sql, without it (each label its own package).
 */
async function readBagShipments(admin: SupabaseClient, orderId: string): Promise<BagShipmentClaimRow[]> {
  const read = (columns: string) => admin.from("bag_shipments").select(columns).eq("order_id", orderId);
  try {
    const first = await read(`id, package_id, ${BAG_SHIPMENT_COLUMNS}`);
    if (!first.error || !/package_id/.test(first.error.message ?? "")) return rows<BagShipmentClaimRow>("bag shipments", Promise.resolve(first));
  } catch (e) {
    console.error("[claim documents] bag shipments not read:", errText(e));
    return [];
  }
  return rows<BagShipmentClaimRow>("bag shipments", read(BAG_SHIPMENT_COLUMNS));
}

async function rows<T>(label: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  try {
    const { data, error } = await q;
    if (error) { console.error(`[claim documents] ${label} not read:`, error.message); return []; }
    return (data ?? []) as T[];
  } catch (e) {
    console.error(`[claim documents] ${label} not read:`, errText(e));
    return [];
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took too long`)), ms); }),
  ]);
}

// ── Stripe (reads only) ───────────────────────────────────────────────────────

/** The order's Stripe payments (the checkout, then added cards, upgrades and payment links), each with its charge's card and receipt. */
export async function readStripePayments(order: ClaimOrder, admin: SupabaseClient): Promise<StripePaymentRecord[]> {
  const list = await orderPayments({
    id: order.id,
    stripe_session_id: order.stripe_session_id ?? null,
    stripe_payment_intent_id: order.stripe_payment_intent_id ?? null,
    customer_email: order.customer_email ?? null,
    created_at: order.created_at,
  }, admin);
  return Promise.all(list.map(async (p): Promise<StripePaymentRecord> => {
    const pi = await stripe.paymentIntents.retrieve(p.paymentIntentId, { expand: ["latest_charge"] });
    const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? (pi.latest_charge as Stripe.Charge) : null;
    const details = ch?.payment_method_details ?? null;
    const card = details?.card ?? null;
    const billing = ch?.billing_details ?? null;
    return {
      kind: p.kind,
      paymentIntentId: pi.id,
      chargeId: ch?.id ?? null,
      created: ch?.created ?? p.created,
      amountCents: p.amountCents,
      refundedCents: p.refundedCents,
      currency: ch?.currency ?? pi.currency ?? null,
      status: ch?.status ?? pi.status ?? null,
      methodType: details?.type ?? null,
      brand: card?.brand ?? null,
      last4: card?.last4 ?? null,
      expMonth: card?.exp_month ?? null,
      expYear: card?.exp_year ?? null,
      wallet: card?.wallet?.type ?? null,
      billingName: billing?.name ?? null,
      billingEmail: billing?.email ?? ch?.receipt_email ?? null,
      billingPostalCode: billing?.address?.postal_code ?? null,
      billingCountry: billing?.address?.country ?? null,
      receiptNumber: ch?.receipt_number ?? null,
      receiptUrl: ch?.receipt_url ?? null,
      statementDescriptor: ch?.calculated_statement_descriptor ?? null,
    };
  }));
}

async function stripeRead(order: ClaimOrder, admin: SupabaseClient): Promise<StripeRead> {
  if (!order.stripe_session_id && !order.stripe_payment_intent_id) return { state: "none" };
  if (!process.env.STRIPE_SECRET_KEY?.trim()) return { state: "unavailable", reason: "no Stripe key on this site" };
  try {
    return { state: "ok", payments: await withTimeout(readStripePayments(order, admin), STRIPE_TIMEOUT_MS, "Stripe") };
  } catch (e) {
    console.error("[claim documents] Stripe not read:", errText(e));
    return { state: "unavailable", reason: errText(e).slice(0, 160) };
  }
}

// ── Photos ────────────────────────────────────────────────────────────────────

/** Photos come only from the site's own storage, over https. */
function allowedPhotoUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const own = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname : null;
    return u.hostname === own || u.hostname.endsWith(".supabase.co");
  } catch {
    return false;
  }
}

export function imageFormat(b: Uint8Array): "jpg" | "png" | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  return null;
}

type Resizer = (bytes: Uint8Array) => Promise<Uint8Array>;
let resizerPromise: Promise<Resizer | null> | null = null;

/** sharp (installed with Next.js) when this server has it: turns the photo upright and makes it a small JPEG. */
function photoResizer(): Promise<Resizer | null> {
  resizerPromise ??= import("sharp")
    .then((m) => {
      const sharp = (m as unknown as { default: typeof import("sharp") }).default ?? (m as unknown as typeof import("sharp"));
      return async (bytes: Uint8Array) => new Uint8Array(
        await sharp(Buffer.from(bytes), { failOn: "none" })
          .rotate()
          .resize({ width: PHOTO_MAX_PX, height: PHOTO_MAX_PX, fit: "inside", withoutEnlargement: true })
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: 72 })
          .toBuffer(),
      );
    })
    .catch((e) => {
      console.error("[claim documents] no image resizer, photos go in as they are:", errText(e));
      return null;
    });
  return resizerPromise;
}

export async function fetchPhoto(url: string): Promise<{ image: { bytes: Uint8Array; format: "jpg" | "png" } } | { skipped: string }> {
  if (!allowedPhotoUrl(url)) return { skipped: "not a photo from the site's storage" };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) });
    if (!res.ok) return { skipped: `HTTP ${res.status}` };
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > PHOTO_MAX_DOWNLOAD) return { skipped: "too large" };
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > PHOTO_MAX_DOWNLOAD) return { skipped: "too large" };
    const format = imageFormat(bytes);
    if (!format) return { skipped: "not a JPG or PNG" };
    const resize = await photoResizer();
    if (resize) {
      try {
        return { image: { bytes: await resize(bytes), format: "jpg" } };
      } catch (e) {
        console.error("[claim documents] photo not resized:", errText(e));
      }
    }
    if (bytes.length > PHOTO_MAX_RAW) return { skipped: "too large" };
    return { image: { bytes, format } };
  } catch (e) {
    return { skipped: errText(e).slice(0, 80) };
  }
}

async function loadPhotos(plan: { key: string; url: string; caption: string }[], fetcher: typeof fetchPhoto): Promise<ClaimPhoto[]> {
  const out: ClaimPhoto[] = new Array(plan.length);
  let next = 0;
  const worker = async () => {
    while (next < plan.length) {
      const i = next++;
      const p = plan[i];
      const r = await fetcher(p.url);
      out[i] = { ...p, image: "image" in r ? r.image : null, ...("skipped" in r ? { skipped: r.skipped } : {}) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(PHOTO_CONCURRENCY, plan.length) }, worker));
  return out;
}

// ── Everything ────────────────────────────────────────────────────────────────

export type ClaimDeps = {
  now?: () => Date;
  stripe?: (order: ClaimOrder, admin: SupabaseClient) => Promise<StripeRead>;
  photo?: typeof fetchPhoto;
};

/** The order's records for the claim documents; null when there is no such order. */
export async function loadClaimData(admin: SupabaseClient, orderId: string, deps: ClaimDeps = {}): Promise<ClaimData | null> {
  const { data: order, error } = await admin.from("orders").select("*").eq("id", orderId).maybeSingle();
  if (error) throw new Error(`order not read: ${error.message}`);
  if (!order) return null;
  const o = order as ClaimOrder;

  const [cards, services, events, refundsRes, sigRows, agreements, bagRows, inboundLabels, dropoffs] = await Promise.all([
    rows<ClaimCard>("cards", admin.from("cards").select("*").eq("order_id", orderId).order("created_at", { ascending: true }).order("card_seq", { ascending: true, nullsFirst: false })),
    rows<ClaimService>("services", admin.from("order_services").select("service_id, service_name, price_cents, quantity").eq("order_id", orderId).order("created_at", { ascending: true })),
    rows<ClaimEvent>("history", admin.from("order_events").select("event_type, description, is_customer_visible, created_at, metadata").eq("order_id", orderId).order("created_at", { ascending: true })),
    admin.from("refunds").select("amount_cents, refunded_at, status, stripe_refund_id, card_id, kind, reason").eq("order_id", orderId).order("refunded_at", { ascending: true }),
    rows<ClaimSignature & { terms_version_id?: string | null }>("signatures", admin.from("signatures").select("type, typed_full_name, signed_at, card_snapshot, order_item_id, document_title, terms_version_id").eq("order_id", orderId).order("signed_at", { ascending: true })),
    rows<ClaimAgreement>("agreements", admin.from("order_agreements").select("kind, version, signer_name, signed_at, card_name, declared_value_cents").eq("order_id", orderId).order("signed_at", { ascending: true })),
    readBagShipments(admin, orderId),
    rows<ClaimInboundLabel>("inbound labels", admin.from("inbound_labels").select("status, carrier, service, tracking_number, tracking_url, label_url, cost_cents, insurance_cents, signature, tracking_status, purchased_at, delivered_at, created_at, note").eq("order_id", orderId).order("created_at", { ascending: true })),
    rows<{ dropoff_number: number | string | null }>("show drop-off", admin.from("show_dropoffs").select("dropoff_number").eq("order_id", orderId).limit(1)),
  ]);
  if (refundsRes.error) console.error("[claim documents] refund ledger not read:", refundsRes.error.message);

  // The Terms version each signature was made under, and each label's bag code
  const versionIds = [...new Set(sigRows.map((s) => s.terms_version_id).filter((v): v is string => !!v))];
  const bagIds = [...new Set(bagRows.map((b) => b.bag_id).filter((v): v is string => !!v))];
  const [versions, bags] = await Promise.all([
    versionIds.length ? rows<{ id: string; version: string }>("terms versions", admin.from("terms_versions").select("id, version").in("id", versionIds)) : Promise.resolve([]),
    bagIds.length ? rows<{ id: string; bag_code: string }>("bags", admin.from("tier_bags").select("id, bag_code").in("id", bagIds)) : Promise.resolve([]),
  ]);
  const versionOf = new Map(versions.map((v) => [v.id, v.version]));
  const bagCode = new Map(bags.map((b) => [b.id, b.bag_code]));

  const plan = photoPlan(cards, o);
  const [stripeResult, photos] = await Promise.all([
    (deps.stripe ?? stripeRead)(o, admin),
    loadPhotos(plan, deps.photo ?? fetchPhoto),
  ]);

  return {
    now: deps.now?.() ?? new Date(),
    business: claimBusiness(),
    order: o,
    cards,
    services,
    events,
    refunds: refundsRes.error ? null : ((refundsRes.data ?? []) as ClaimRefund[]),
    signatures: sigRows.map(({ terms_version_id, ...s }) => ({ ...s, terms_version: terms_version_id ? versionOf.get(terms_version_id) ?? null : null })),
    agreements,
    // (bags shipped together are one package: collapsePackages)
    bagShipments: collapsePackages(bagRows.map(({ bag_id, ...b }) => ({ ...b, bag_code: bag_id ? bagCode.get(bag_id) ?? null : null }))),
    inboundLabels,
    stripe: stripeResult,
    showDropoff: dropoffs[0] ?? null,
    photos,
  };
}
