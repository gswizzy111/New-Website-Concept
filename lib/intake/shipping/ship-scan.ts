import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { PREVIEW_MODE } from "@/lib/preview";
import { setOrderStatus } from "@/lib/order-status";
import { markRestorationsDelivered, moveKitOrders } from "@/lib/sync-delivered";
import { setKitOrderStatus } from "@/lib/kit-order-status";
import { trackingCarrier } from "@/lib/tracking-carrier";
import { chunks } from "@/lib/intake/tracking/context";
import { markBagShipped, syncBagDeliveries } from "@/lib/intake/shipping/bag-shipments";
import {
  isMissingPackageColumn, isMissingShipmentsTable, isPackageLead, LIVE_SHIPMENT_STATUSES, PACKAGE_COLUMNS, SHIP_BACK_FROM, SHIPMENT_COLUMNS,
  type BagShipmentRow,
} from "@/lib/intake/shipping/types";
import { autoShippedLine, firstScan, isDelivered, isNotScannedYet, kitLabel, tooNewToCheck, type TrackEvent, type TrackInfo } from "@/lib/intake/shipping/ship-scan-rules";

/**
 * "Can you make it so the ship que pulls data from shippo so when the labels
 * show scanned at post office they leave the ship queue" (owner, Dec 1 2026).
 *
 * One sync for return labels bought but not shipped yet:
 *   - bag labels (bag_shipments 'purchased'; a package once, through its
 *     lead: the row that bought the label), and
 *   - whole-order labels (orders.return_label_url, order page or old site)
 *     of orders still received / in progress / completed, with no bag label;
 *   - kit labels (shop_orders 'processing' with a label: bought at checkout,
 *     the Ship Queue's Kits tab). "The kits that have labels printed and have
 *     been scanned by in by usps should not be in ship queue anymore" (owner,
 *     Dec 1 2026).
 * Each label's Shippo tracking (GET /tracks/{carrier}/{number}) is read; once
 * the carrier has the package (TRANSIT, DELIVERED or RETURNED anywhere in its
 * history: ship-scan-rules.ts `firstScan`) it is marked shipped through the
 * SAME code as a person would:
 *   - a bag: `markBagShipped` (the Mark shipped button): purchased -> shipped
 *     in one conditional statement (one email, whoever is first), the bag's
 *     history line, the order Shipped Back once every bag has gone;
 *   - a whole-order label: `setOrderStatus` shipped_back with its tracking
 *     (the order page's status button), only while the order still has the
 *     status it was read with (`onlyIfCurrent`);
 *   - a kit: `setKitOrderStatus` shipped (the Ship Queue's Mark as Shipped:
 *     the status only, a trigger stamps shipped_at, no email), only while it
 *     is still 'processing' and never once cancelled.
 * Then one staff-only line: "Marked shipped automatically: USPS scanned it
 * (Accepted at USPS Origin Facility, Dec 1 3:12 PM)." (order_events; kit
 * orders have no history table, so a kit's line goes to the logs). A
 * package Shippo says is DELIVERED already is then delivered by the
 * delivered sync's own code (`syncBagDeliveries` /
 * `markRestorationsDelivered` / `moveKitOrders`, as sync-delivered).
 *
 * Rules: replaced / voided / failed labels are never read (only 'purchased'
 * rows; a whole-order label that is a set-aside record is skipped); labels
 * bought in the last 15 minutes wait; each run checks at most `limit`
 * labels, `concurrency` at a time, within `budgetMs`; one label's error is
 * logged and the rest go on. Safe to run twice or at once: the conditional
 * writes above mean a second run (or a person tapping Mark shipped at the
 * same moment) sends no second email and writes no second line. Preview mode
 * does nothing. Never throws.
 */

/** store_config key: when the ship queue's tracking was last checked (ISO time). */
export const SHIP_TRACKING_CHECKED_KEY = "ship_tracking_checked_at";

/** Reads one package's tracking at a carrier (a Shippo carrier token: "usps", "ups", ...). Throws when Shippo can't answer. */
export type TrackPort = (trackingNumber: string, carrierToken: string) => Promise<TrackInfo>;

export type ShipScanDeps = {
  track?: TrackPort;
  now?: () => Date;
  preview?: boolean;
};

export type ShipScanOptions = {
  /** Labels checked this run at most (default 100). */
  limit?: number;
  /** Labels checked at once (default 4). */
  concurrency?: number;
  /** No new label is started after this long (default 20 s). */
  budgetMs?: number;
  /**
   * Skip the run when the last check (store_config) is more recent than this:
   * a page load's quick check. The run's start is written first, so page
   * loads at the same moment don't all ask Shippo.
   */
  minIntervalMs?: number;
  /** For the logs. */
  source?: string;
};

/** A label waiting to be scanned. */
export type ScanCandidate = {
  kind: "bag" | "order" | "kit";
  /** The lead row's id (a bag label), the order's id (a whole-order label) or the kit order's id (shop_orders). */
  id: string;
  /** orders.id, or the kit order's id (shop_orders) for a kit. */
  orderId: string;
  orderNumber: string;
  /** The lead's Bag ID, the order number for a whole-order label, or "K" and the kit order number (else a short id) for a kit. */
  code: string;
  /** Every Bag ID of the package (lead first); [] for a whole-order label. */
  bagCodes: string[];
  /** The lead's bag (a bag label). */
  bagId: string | null;
  orderStatus: string;
  trackingNumber: string;
  carrier: string | null;
  /** When the label was bought (a whole-order label with no record: the order's last update). */
  purchasedAt: string | null;
};

export type ShipScanResult = {
  /** False when the labels couldn't be read at all (nothing was checked). */
  ok: boolean;
  /** Not run: preview mode, or checked a moment ago (`minIntervalMs`). */
  skipped?: "preview" | "recent";
  /** Labels whose tracking was read this run. */
  checked: number;
  /** Bag IDs (every bag of a package), order numbers (whole-order labels) and kit order numbers ("K640") marked shipped this run. */
  shipped: string[];
  /** Of those, the ones Shippo says are delivered already (the delivered sync ran for them). */
  delivered: string[];
  /** Labels bought more than 2 business days ago and still not scanned (one per Bag ID / order number / kit order number). */
  notScanned: { code: string; purchasedAt: string }[];
  /** Labels that couldn't be checked or marked (the rest went on). */
  errors: { code: string; error: string }[];
  /** Labels left for the next run (the limit or the time budget). */
  unfinished: number;
  /** When this check ran (or, skipped as recent, the last one). */
  checkedAt: string | null;
  /** Why `ok` is false. */
  error?: string;
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const LIVE = LIVE_SHIPMENT_STATUSES as readonly string[];
/** The order's timeline line both sites write when the order page buys its label (bag-shipments.ts readOrderLabelTimes reads it too). */
const LABEL_BOUGHT_LINE = "Return label purchased — %";
/** A whole-order label's record in these statuses was set aside or never finished: its label is never used. */
const NOT_A_LABEL = ["replaced", "voided", "failed", "claimed"];
/** When the labels to check are more than one run's limit, each half hour starts further along the list. */
const ROTATE_MS = 30 * 60_000;
const TRACK_TIMEOUT_MS = 8_000;

const toIso = (d: unknown): string | null => {
  if (d == null || d === "") return null;
  const t = d instanceof Date ? d : new Date(String(d));
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};

/**
 * Shippo's tracking for a number (GET /tracks/{carrier}/{tracking_number})
 * through the app's Shippo client (lib/shippo.ts, SHIPPO_API_TOKEN), as the
 * admin order page reads it (lib/tracking-cache.ts) but never cached: the
 * latest status and the full history. Throws when Shippo can't answer.
 */
export const shippoTrack: TrackPort = async (trackingNumber, carrierToken) => {
  const { shippo } = await import("@/lib/shippo");
  const t = await shippo.trackingStatus.get(trackingNumber, carrierToken, { timeoutMs: TRACK_TIMEOUT_MS });
  const event = (s: { status?: unknown; statusDetails?: unknown; statusDate?: unknown }): TrackEvent => ({
    status: String(s.status ?? ""),
    details: typeof s.statusDetails === "string" && s.statusDetails.trim() ? s.statusDetails.trim() : null,
    date: toIso(s.statusDate),
  });
  return {
    status: t.trackingStatus ? event(t.trackingStatus) : null,
    history: (t.trackingHistory ?? []).map(event),
  };
};

/** When the ship queue's tracking was last checked (store_config), or null. Never throws. */
export async function readShipTrackingCheckedAt(admin: SupabaseClient): Promise<string | null> {
  try {
    const { data, error } = await admin.from("store_config").select("value").eq("key", SHIP_TRACKING_CHECKED_KEY).maybeSingle();
    if (error || !data) return null;
    return toIso((data as { value: unknown }).value);
  } catch {
    return null;
  }
}

async function writeCheckedAt(admin: SupabaseClient, at: string): Promise<void> {
  const { error } = await admin.from("store_config")
    .upsert({ key: SHIP_TRACKING_CHECKED_KEY, value: at, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) console.error("[sync-shipped] last check time not saved:", error.message);
}

type ShipmentRow = Pick<BagShipmentRow, "id" | "bag_id" | "order_id" | "status" | "tracking_number" | "carrier" | "label_url" | "claimed_at" | "purchased_at" | "package_id">;
type OrderLabelRow = {
  id: string; order_number: string; status: string; return_label_url: string | null; tracking_number: string | null;
  outbound_tracking_number?: string | null; outbound_carrier?: string | null; updated_at?: string | null;
};
type RecordRow = { id: string; bag_id: string | null; order_id: string; status: string; label_url: string | null; purchased_at: string | null; claimed_at: string | null };

const SCAN_SHIPMENT_COLUMNS = "id, bag_id, order_id, status, tracking_number, carrier, label_url, claimed_at, purchased_at";
const ORDER_LABEL_COLUMNS = "id, order_number, status, return_label_url, tracking_number, outbound_tracking_number, outbound_carrier, updated_at";
const ORDER_LABEL_COLUMNS_PLAIN = "id, order_number, status, return_label_url, tracking_number";

async function inChunks<T>(ids: readonly string[], read: (part: string[]) => Promise<T[]>): Promise<T[]> {
  return (await Promise.all(chunks([...new Set(ids)]).map(read))).flat();
}

/** Bag labels bought and not shipped: one per package (its lead). [] before the bag_shipments migration. */
async function bagCandidates(admin: SupabaseClient): Promise<ScanCandidate[]> {
  const read = (columns: string) => fetchAll<ShipmentRow>((from, to) => admin.from("bag_shipments").select(columns)
    .eq("status", "purchased").not("bag_id", "is", null).order("id").range(from, to) as unknown as PromiseLike<{ data: ShipmentRow[] | null; error: { message: string } | null }>);
  let rows: ShipmentRow[];
  try {
    rows = await read(`${SCAN_SHIPMENT_COLUMNS}, package_id`);
  } catch (e) {
    const message = errText(e);
    // (the package column first: its message names bag_shipments too)
    if (isMissingPackageColumn({ message })) rows = await read(SCAN_SHIPMENT_COLUMNS);
    else if (isMissingShipmentsTable({ message })) return [];
    else throw e;
  }
  // A package is checked and marked once, through the row that bought its label
  const leads = rows.filter((r) => isPackageLead(r) && r.tracking_number?.trim());
  if (leads.length === 0) return [];
  const [bags, orders] = await Promise.all([
    inChunks(rows.map((r) => r.bag_id), async (part) => {
      const { data, error } = await admin.from("tier_bags").select("id, bag_code").in("id", part);
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; bag_code: string }[];
    }),
    inChunks(leads.map((r) => r.order_id), async (part) => {
      const { data, error } = await admin.from("orders").select("id, order_number, status").in("id", part);
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; order_number: string; status: string }[];
    }),
  ]);
  const codeOf = (bagId: string) => bags.find((b) => b.id === bagId)?.bag_code ?? null;
  const out: ScanCandidate[] = [];
  for (const lead of leads) {
    const order = orders.find((o) => o.id === lead.order_id);
    const code = codeOf(lead.bag_id);
    if (!order || !code) continue;
    const mates = lead.package_id
      ? rows.filter((r) => r.package_id === lead.package_id && r.id !== lead.id).map((r) => codeOf(r.bag_id)).filter((c): c is string => !!c).sort()
      : [];
    out.push({
      kind: "bag", id: lead.id, orderId: order.id, orderNumber: String(order.order_number), code, bagCodes: [code, ...mates], bagId: lead.bag_id,
      orderStatus: order.status, trackingNumber: lead.tracking_number!.trim(), carrier: lead.carrier, purchasedAt: lead.purchased_at ?? lead.claimed_at,
    });
  }
  return out;
}

/**
 * Whole-order labels (order page, old site) of orders not shipped back yet.
 * Left out: an order with a live bag label (the bag labels above: its
 * return_label_url is only their mirror), a label that is a bag's, a record
 * set aside (replaced / voided) or never finished, a purchase in progress,
 * a label with no tracking number, and a label a bag label was started
 * after (CD-2383): a bag finished after the order's label was bought gets
 * its own, and buying it sets the order back to Completed with the order's
 * label still on it, so that label (long scanned) never marks the order
 * Shipped Back again (with the customer's email) when the bag's purchase
 * failed or its label was voided. The bag's own label ships the order.
 */
async function orderCandidates(admin: SupabaseClient): Promise<ScanCandidate[]> {
  const read = (columns: string) => fetchAll<OrderLabelRow>((from, to) => admin.from("orders").select(columns)
    .in("status", [...SHIP_BACK_FROM]).not("return_label_url", "is", null).order("id").range(from, to) as unknown as PromiseLike<{ data: OrderLabelRow[] | null; error: { message: string } | null }>);
  let orders: OrderLabelRow[];
  try {
    orders = await read(ORDER_LABEL_COLUMNS);
  } catch (e) {
    // An older database without the outbound_* columns: the order's tracking number alone
    if (!/column/i.test(errText(e))) throw e;
    orders = await read(ORDER_LABEL_COLUMNS_PLAIN);
  }
  if (orders.length === 0) return [];
  let records: RecordRow[] = [];
  try {
    records = await inChunks(orders.map((o) => o.id), (part) => fetchAll<RecordRow>((from, to) => admin.from("bag_shipments")
      .select("id, bag_id, order_id, status, label_url, purchased_at, claimed_at").in("order_id", part).order("id").range(from, to)));
  } catch (e) {
    if (!isMissingShipmentsTable({ message: errText(e) })) throw e;
  }
  // When the label was bought, for an order with a bag label and no record of its whole-order label
  // (the old site, or bought before the records): its newest "Return label purchased" line
  const recordOf = (o: OrderLabelRow) => records.find((r) => r.order_id === o.id && !r.bag_id && !!r.label_url && r.label_url === o.return_label_url) ?? null;
  const unrecorded = orders.filter((o) => !recordOf(o) && records.some((r) => r.order_id === o.id && r.bag_id)).map((o) => o.id);
  let lines: { id: string; order_id: string; created_at: string }[] | null = [];
  if (unrecorded.length) {
    try {
      lines = await inChunks(unrecorded, (part) => fetchAll<{ id: string; order_id: string; created_at: string }>((from, to) => admin.from("order_events")
        .select("id, order_id, created_at").in("order_id", part).ilike("description", LABEL_BOUGHT_LINE).order("id").range(from, to)));
    } catch (e) {
      // Unknown: those orders wait for the next run (never shipped back from a label that may have gone)
      console.error("[sync-shipped] when whole-order labels were bought wasn't read:", errText(e));
      lines = null;
    }
  }
  const out: ScanCandidate[] = [];
  for (const o of orders) {
    const own = records.filter((r) => r.order_id === o.id);
    if (own.some((r) => r.bag_id && LIVE.includes(r.status))) continue;
    const same = own.filter((r) => r.label_url && r.label_url === o.return_label_url);
    if (same.some((r) => r.bag_id || NOT_A_LABEL.includes(r.status))) continue;
    if (own.some((r) => !r.bag_id && r.status === "claimed")) continue;
    const outbound = o.outbound_tracking_number?.trim() || null;
    const tracking = outbound ?? (o.tracking_number?.trim() || null);
    if (!tracking) continue;
    const record = same.find((r) => !r.bag_id) ?? null;
    // A bag label started after this label was bought: that bag wasn't in its package (bag labels are
    // refused for the bags it took), so this label went already and the bag's own label ships the order
    if (own.some((r) => r.bag_id)) {
      if (!record && lines === null) continue;
      const bought = record
        ? Date.parse(record.purchased_at ?? record.claimed_at ?? "")
        : Math.max(...(lines ?? []).filter((e) => e.order_id === o.id).map((e) => Date.parse(e.created_at)).filter((t) => !Number.isNaN(t)));
      if (Number.isFinite(bought) && own.some((r) => r.bag_id && r.claimed_at && Date.parse(r.claimed_at) > bought)) continue;
    }
    out.push({
      kind: "order", id: o.id, orderId: o.id, orderNumber: String(o.order_number), code: String(o.order_number), bagCodes: [], bagId: null,
      orderStatus: o.status, trackingNumber: tracking, carrier: outbound ? o.outbound_carrier ?? null : null,
      purchasedAt: record?.purchased_at ?? o.updated_at ?? null,
    });
  }
  return out;
}

type KitRow = {
  id: string; order_number: number | string | null; status: string | null; tracking_number: string | null; return_label_url: string | null;
  labels: unknown; carrier: string | null; created_at: string | null; total_cents: number | null; refunded_cents: number | null;
};
const KIT_COLUMNS = "id, order_number, status, tracking_number, return_label_url, labels, carrier, created_at, total_cents, refunded_cents";
/**
 * Kit statuses whose bought label waits for the carrier: 'processing' (the
 * label bought at checkout; the Kits tab lists these). A kit whose label
 * staff buy is marked shipped by that purchase; a 'paid' kit with a label
 * isn't on the Kits tab (old-site records the delivered sync skips too).
 */
export const KIT_SCAN_FROM = ["processing"] as const;

/** "K640" (as the Kit Orders page shows it), else the id's first 8 characters. */
export const kitCode = (o: { id: string; order_number?: number | string | null }) =>
  o.order_number != null && String(o.order_number).trim() ? `K${o.order_number}` : o.id.slice(0, 8);

/** Refunded in full (and not cancelled): staff decide, it isn't shipped by tracking. */
const fullyRefunded = (o: Pick<KitRow, "total_cents" | "refunded_cents">) =>
  (o.total_cents ?? 0) > 0 && (o.refunded_cents ?? 0) >= (o.total_cents ?? 0);

/**
 * Kit orders with a bought label and a tracking number, not shipped yet
 * (`KIT_SCAN_FROM`; never cancelled, delivered or refunded in full).
 */
async function kitCandidates(admin: SupabaseClient): Promise<ScanCandidate[]> {
  const kits = await fetchAll<KitRow>((from, to) => admin.from("shop_orders").select(KIT_COLUMNS)
    .in("status", [...KIT_SCAN_FROM]).order("id").range(from, to) as unknown as PromiseLike<{ data: KitRow[] | null; error: { message: string } | null }>);
  const out: ScanCandidate[] = [];
  for (const k of kits) {
    if (fullyRefunded(k)) continue;
    const label = kitLabel(k);
    if (!label?.trackingNumber) continue;
    const code = kitCode(k);
    out.push({
      kind: "kit", id: k.id, orderId: k.id, orderNumber: k.order_number == null ? "" : String(k.order_number), code, bagCodes: [], bagId: null,
      orderStatus: String(k.status), trackingNumber: label.trackingNumber, carrier: label.carrier, purchasedAt: label.boughtAt,
    });
  }
  return out;
}

/**
 * Every label waiting to be scanned, oldest purchase first. `errors`: a part
 * that couldn't be read (the other part is still returned).
 */
export async function loadScanCandidates(admin: SupabaseClient): Promise<{ candidates: ScanCandidate[]; errors: string[] }> {
  const errors: string[] = [];
  const [bags, orders, kits] = await Promise.all([
    bagCandidates(admin).catch((e) => { errors.push(`Bag labels couldn't be read: ${errText(e)}`); return [] as ScanCandidate[]; }),
    orderCandidates(admin).catch((e) => { errors.push(`Whole-order labels couldn't be read: ${errText(e)}`); return [] as ScanCandidate[]; }),
    kitCandidates(admin).catch((e) => { errors.push(`Kit labels couldn't be read: ${errText(e)}`); return [] as ScanCandidate[]; }),
  ]);
  const at = (c: ScanCandidate) => (c.purchasedAt ? Date.parse(c.purchasedAt) : 0) || 0;
  const candidates = [...bags, ...orders, ...kits].sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id));
  return { candidates, errors };
}

type Outcome =
  | { kind: "waiting" }
  | { kind: "shipped"; delivered: boolean }
  /** Someone (a person, another run) marked it first, or its label changed: nothing written here. */
  | { kind: "gone" }
  /** `scanned`: the carrier has it, but it couldn't be marked (so it isn't "not scanned"). */
  | { kind: "error"; error: string; scanned?: boolean };

/** The candidate is still what was read: the same label, not shipped, not set aside. */
async function stillWaiting(admin: SupabaseClient, c: ScanCandidate): Promise<boolean> {
  if (c.kind === "kit") {
    const { data, error } = await admin.from("shop_orders").select(KIT_COLUMNS).eq("id", c.id).maybeSingle();
    if (error) throw new Error(error.message);
    const k = data as KitRow | null;
    return !!k && k.status === c.orderStatus && !fullyRefunded(k) && kitLabel(k)?.trackingNumber === c.trackingNumber;
  }
  if (c.kind === "bag") {
    const { data, error } = await admin.from("bag_shipments").select("status, tracking_number").eq("id", c.id).maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as { status: string; tracking_number: string | null } | null;
    return !!row && row.status === "purchased" && row.tracking_number?.trim() === c.trackingNumber;
  }
  const { data, error } = await admin.from("orders").select("*").eq("id", c.id).maybeSingle();
  if (error) throw new Error(error.message);
  const o = data as OrderLabelRow | null;
  if (!o || o.status !== c.orderStatus || !o.return_label_url) return false;
  const tracking = o.outbound_tracking_number?.trim() || o.tracking_number?.trim() || null;
  return tracking === c.trackingNumber;
}

/** `by`: "USPS scan" (the carrier's name + " scan"), the line's created_by. */
async function logAutoShipped(admin: SupabaseClient, c: ScanCandidate, line: string, scan: TrackEvent, track: TrackInfo, by: string): Promise<void> {
  const { error } = await admin.from("order_events").insert({
    order_id: c.orderId,
    event_type: "shipped_by_tracking",
    description: line,
    is_customer_visible: false,
    created_by: by,
    metadata: {
      tracking_number: c.trackingNumber,
      scan_status: scan.status,
      scanned_at: scan.date,
      tracking_status: track.status?.status ?? null,
      ...(c.kind === "bag" ? { shipment_id: c.id, bag_codes: c.bagCodes } : { whole_order_label: true }),
    },
  });
  if (error) console.error(`[sync-shipped] ${c.code}: history line not written:`, error.message);
}

async function checkOne(admin: SupabaseClient, c: ScanCandidate, track: TrackPort, deps: { now?: () => Date; preview: boolean }): Promise<Outcome> {
  const carrier = trackingCarrier(c.trackingNumber, c.carrier);
  const info = await track(c.trackingNumber, carrier.token);
  const scan = firstScan(info);
  if (!scan) return { kind: "waiting" };
  try {
    return await markScanned(admin, c, carrier.name, scan, info, deps);
  } catch (e) {
    return { kind: "error", error: errText(e), scanned: true };
  }
}

async function markScanned(
  admin: SupabaseClient, c: ScanCandidate, carrierName: string, scan: TrackEvent, info: TrackInfo, deps: { now?: () => Date; preview: boolean },
): Promise<Outcome> {
  if (!(await stillWaiting(admin, c))) return { kind: "gone" };
  const delivered = isDelivered(info);
  const line = autoShippedLine(carrierName, scan);
  // Who did it, in every history line this writes: the carrier's scan ("USPS scan")
  const by = `${carrierName} scan`;

  if (c.kind === "kit") {
    // The Ship Queue's Mark as Shipped (the status only; shipped_at by trigger), only from the status read
    const res = await setKitOrderStatus(admin, { id: c.id, status: "shipped", onlyIfCurrent: c.orderStatus });
    // Cancelled (409) or gone (404) meanwhile: nothing written
    if (!res.ok) return res.httpStatus === 500 ? { kind: "error", error: res.error, scanned: true } : { kind: "gone" };
    if (res.skipped) return { kind: "gone" };
    // Kit orders keep no history rows: the staff line goes to the logs
    console.log(`[sync-shipped] kit ${c.code} (${c.id}): ${line}`);
    return { kind: "shipped", delivered };
  }

  if (c.kind === "bag") {
    // The Mark shipped button's own code: one conditional move, one email
    const res = await markBagShipped(admin, { bagId: c.bagId!, by }, { preview: deps.preview, now: deps.now });
    if (!res.ok) return { kind: "error", error: res.body.error, scanned: true };
    if (res.body.alreadyShipped) return { kind: "gone" };
    const extra = res.body.emailFailed ? " The customer's shipped email didn't send." : "";
    await logAutoShipped(admin, c, `${line}${extra}`, scan, info, by);
    return { kind: "shipped", delivered };
  }

  // A whole-order label: the status button's code, only from the status it was read with
  const res = await setOrderStatus({ orderId: c.orderId, status: "shipped_back", trackingNumber: c.trackingNumber, onlyIfCurrent: c.orderStatus, by }, admin);
  if (!res.ok) return { kind: "error", error: res.error, scanned: true };
  if (res.skipped) return { kind: "gone" };
  const extra = res.emailFailed ? " The customer's shipped email didn't send." : "";
  await logAutoShipped(admin, c, `${line}${extra}`, scan, info, by);
  return { kind: "shipped", delivered };
}

/**
 * What POST /api/admin/ship-queue/check-tracking answers for a run: `shipped`
 * holds Bag IDs, order numbers and kit order numbers ("K640"); 500 when the
 * labels couldn't be read at all.
 */
export function checkTrackingAnswer(result: ShipScanResult): { status: number; body: Record<string, unknown> } {
  return {
    status: result.ok ? 200 : 500,
    body: {
      ok: result.ok,
      checked: result.checked,
      shipped: result.shipped,
      notScanned: result.notScanned,
      checkedAt: result.checkedAt,
      ...(result.ok ? {} : { error: `Tracking couldn't be checked: ${result.error ?? "the labels couldn't be read"}. Nothing was changed.` }),
    },
  };
}

/**
 * The Ship Queue page's quick check on load, for `after()` (never holds the
 * page): at most 25 labels in about 10 seconds, and nothing when the
 * tracking was checked in the last 10 minutes (the cron, the button or
 * another page load). Never throws.
 */
export async function syncShippedQuietly(admin: SupabaseClient): Promise<ShipScanResult | null> {
  try {
    const result = await syncShippedFromTracking(admin, { limit: 25, concurrency: 4, budgetMs: 10_000, minIntervalMs: 10 * 60_000, source: "page" });
    if (!result.ok) console.error("[sync-shipped page] failed:", result.error);
    else if (result.shipped.length) console.log("[sync-shipped page] marked shipped:", result.shipped.join(", "));
    return result;
  } catch (e) {
    console.error("[sync-shipped page] failed:", errText(e));
    return null;
  }
}

/**
 * Check the tracking of every label bought and not shipped (at most
 * `limit`), mark the scanned ones shipped, and record when it ran. See the
 * file's comment. Never throws.
 */
export async function syncShippedFromTracking(admin: SupabaseClient, opts: ShipScanOptions = {}, deps: ShipScanDeps = {}): Promise<ShipScanResult> {
  const now = () => deps.now?.() ?? new Date();
  const preview = deps.preview ?? PREVIEW_MODE;
  const limit = Math.max(0, opts.limit ?? 100);
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const budgetMs = opts.budgetMs ?? 20_000;
  const track = deps.track ?? shippoTrack;
  const tag = `[sync-shipped${opts.source ? ` ${opts.source}` : ""}]`;
  const base = (over: Partial<ShipScanResult>): ShipScanResult =>
    ({ ok: true, checked: 0, shipped: [], delivered: [], notScanned: [], errors: [], unfinished: 0, checkedAt: null, ...over });

  // Preview deploys write nothing (and have no Shippo key)
  if (preview) return base({ skipped: "preview" });

  const started = Date.now();
  const startedAt = now();
  if (opts.minIntervalMs !== undefined) {
    const last = await readShipTrackingCheckedAt(admin);
    if (last && startedAt.getTime() - Date.parse(last) < opts.minIntervalMs) return base({ skipped: "recent", checkedAt: last });
    // Claim this run first, so page loads at the same moment don't all ask Shippo
    await writeCheckedAt(admin, startedAt.toISOString());
  }

  let loaded: Awaited<ReturnType<typeof loadScanCandidates>>;
  try {
    loaded = await loadScanCandidates(admin);
  } catch (e) {
    return base({ ok: false, error: errText(e) });
  }
  if (loaded.errors.length) for (const e of loaded.errors) console.error(tag, e);
  const all = loaded.candidates;
  // Nothing could be read (bag, whole-order and kit labels)
  if (loaded.errors.length === 3) return base({ ok: false, error: loaded.errors.join(" ") });

  // Bought in the last 15 minutes: next run. More than one run's worth: start further along each half hour
  const ready = all.filter((c) => !tooNewToCheck(c.purchasedAt, startedAt));
  const offset = ready.length > limit && limit > 0 ? (Math.floor(startedAt.getTime() / ROTATE_MS) * limit) % ready.length : 0;
  const todo = [...ready.slice(offset), ...ready.slice(0, offset)].slice(0, limit);

  const outcomes = new Map<string, Outcome>();
  let next = 0;
  let checked = 0;
  const worker = async () => {
    while (next < todo.length && Date.now() - started < budgetMs) {
      const c = todo[next++];
      try {
        const outcome = await checkOne(admin, c, track, { now: deps.now, preview });
        checked++;
        outcomes.set(c.id, outcome);
        if (outcome.kind === "error") console.error(`${tag} ${c.code}: ${outcome.error}`);
      } catch (e) {
        outcomes.set(c.id, { kind: "error", error: errText(e) });
        console.error(`${tag} ${c.code}: ${errText(e)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));

  const codesOf = (c: ScanCandidate) => (c.kind === "bag" ? c.bagCodes : [c.code]);
  const shippedC = all.filter((c) => outcomes.get(c.id)?.kind === "shipped");
  const deliveredC = shippedC.filter((c) => (outcomes.get(c.id) as { delivered?: boolean }).delivered);

  // Delivered already: the delivered sync's own code, for just these packages
  if (deliveredC.length) {
    try {
      const bagTracking = new Map(deliveredC.filter((c) => c.kind === "bag").map((c) => [c.trackingNumber, "DELIVERED"] as const));
      if (bagTracking.size) {
        const bags = await syncBagDeliveries(admin, bagTracking, [], (ids) => markRestorationsDelivered(admin, ids, { onlyFrom: ["shipped_back"] }), { now: deps.now });
        if (bags.failed) console.error(`${tag} delivered packages not all updated; sync-delivered will finish them`);
      }
      const orderIds = deliveredC.filter((c) => c.kind === "order").map((c) => c.orderId);
      if (orderIds.length) await markRestorationsDelivered(admin, orderIds, { onlyFrom: ["shipped_back"] });
      const kitIds = deliveredC.filter((c) => c.kind === "kit").map((c) => c.id);
      if (kitIds.length) await moveKitOrders(admin, kitIds, "delivered", ["shipped"]);
    } catch (e) {
      console.error(`${tag} delivered step failed (sync-delivered will finish it):`, errText(e));
    }
  }

  const left = all.filter((c) => {
    const o = outcomes.get(c.id);
    return !o || o.kind === "waiting" || (o.kind === "error" && !o.scanned);
  });
  const checkedAt = now().toISOString();
  await writeCheckedAt(admin, checkedAt);
  return base({
    checked,
    shipped: shippedC.flatMap(codesOf),
    delivered: deliveredC.flatMap(codesOf),
    notScanned: left
      .filter((c) => isNotScannedYet(c.purchasedAt, startedAt))
      .flatMap((c) => codesOf(c).map((code) => ({ code, purchasedAt: c.purchasedAt! }))),
    errors: [
      ...loaded.errors.map((error) => ({ code: "", error })),
      ...all.flatMap((c) => {
        const o = outcomes.get(c.id);
        return o?.kind === "error" ? [{ code: c.code, error: o.error }] : [];
      }),
    ],
    unfinished: ready.length - outcomes.size,
    checkedAt,
  });
}
