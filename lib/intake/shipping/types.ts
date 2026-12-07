import type { ShipCheckCard, ShipCheckResponse } from "@/lib/intake/tracking/types";
import { DNG_TIER_NAME, isDngTier } from "@/lib/intake/codes";

/**
 * Per-bag return labels ("ship each bag when it's done", owner, Nov 25 2026):
 * the shapes of the packing API (GET/POST /api/admin/intake/bags/<id>/ship-label,
 * POST /api/admin/intake/bags/<id>/shipped) and the pure rules behind them.
 * Pure: no database, safe in client components and tests. Server code is in
 * bag-label.ts (the Shippo purchase shared with the order page's route) and
 * bag-shipments.ts (claims, Mark shipped, delivered).
 */

export const BAG_SHIPMENT_STATUSES = ["claimed", "purchased", "shipped", "delivered", "failed", "voided", "replaced"] as const;
export type BagShipmentStatus = (typeof BAG_SHIPMENT_STATUSES)[number];
/** The statuses that hold the bag's one live shipment (the unique index in 20261125_bag_shipments.sql). */
export const LIVE_SHIPMENT_STATUSES: readonly BagShipmentStatus[] = ["claimed", "purchased", "shipped", "delivered"];
/** The bag has left the shop. */
export const SENT_SHIPMENT_STATUSES: readonly BagShipmentStatus[] = ["shipped", "delivered"];
/**
 * A label that can be replaced by another one ("Buy another return label":
 * the package came back, was lost, or the label can't be used): bought, and
 * shipped or not. The earlier row becomes 'replaced' (out of the live set).
 */
export const REPLACEABLE_SHIPMENT_STATUSES: readonly BagShipmentStatus[] = ["purchased", "shipped", "delivered"];
/** Rows that are a label (bought at some point): the order page's label history lists these. */
export const LABEL_SHIPMENT_STATUSES: readonly BagShipmentStatus[] = ["purchased", "shipped", "delivered", "replaced", "voided"];
/** A claim older than this with no answer is stale: the purchase may or may not have gone through. */
export const CLAIM_STALE_MS = 2 * 60_000;

// ─── Ship together or separately (owner, Dec 1 2026) ────────────────────────

/**
 * How the customer asked for a mixed-tier order to come back
 * (orders.return_ship_mode, 20261201_ship_together.sql): 'separate' = each
 * tier as soon as it's done (one package per tier bag, as before), 'together'
 * = everything in one package when all of it is done (return shipping charged
 * once). Staff may still combine or split bags either way.
 */
export const RETURN_SHIP_MODES = ["separate", "together"] as const;
export type ReturnShipMode = (typeof RETURN_SHIP_MODES)[number];

/**
 * The order's return ship mode: 'together' only when the column says so;
 * 'separate' when it is 'separate', missing (migration not applied), null or
 * anything else. Pure: safe in checkout, emails, client components.
 */
export function returnShipMode(order: { return_ship_mode?: string | null } | null | undefined): ReturnShipMode {
  return order?.return_ship_mode === "together" ? "together" : "separate";
}

/** The orders.return_ship_mode column isn't in the database (yet): 20261201_ship_together.sql not applied. */
export function isMissingShipModeColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = error.message ?? "";
  return /return_ship_mode/.test(msg) && (["42703", "PGRST204"].includes(error.code ?? "") || /does not exist|could not find|schema cache/i.test(msg));
}

/** The bag_shipments.package_id column isn't in the database (yet): 20261201_ship_together.sql not applied. */
export function isMissingPackageColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = error.message ?? "";
  return /package_id/.test(msg) && (["42703", "PGRST204"].includes(error.code ?? "") || /does not exist|could not find|schema cache/i.test(msg));
}

/** The customer's choice in plain words (the order page, the packing page, the ship queue). */
export function shipModeText(mode: ReturnShipMode): string {
  return mode === "together" ? "Everything together in one package" : "Each tier as soon as it's done";
}

/** Combining bags before 20261201_ship_together.sql is applied: refused, in plain words. */
export const TOGETHER_MIGRATION_ERROR =
  "Shipping bags together needs the database update supabase/migrations/20261201_ship_together.sql, which isn't applied yet. Buy each bag's label on its own. Nothing was bought.";

/** No automatic refund or charge when staff combine or split bags (owner, Dec 1 2026). */
export const TOGETHER_MONEY_NOTE = "Combining or splitting bags doesn't refund or charge the customer anything.";

/** "Customer paid for 2 return packages" / "Customer paid for 1 return package" / "No return shipping paid". */
export function paidPackagesText(paid: number | null): string {
  if (paid === null) return "No return shipping paid";
  return `Customer paid for ${paid} return ${paid === 1 ? "package" : "packages"}`;
}

/** The bag_shipments table isn't in the database (yet): migration 20261125_bag_shipments.sql not applied (PGRST205 / 42P01). */
export function isMissingShipmentsTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (["42P01", "PGRST205"].includes(error.code ?? "")) return true;
  return /bag_shipments/.test(error.message ?? "") && /does not exist|could not find|schema cache/i.test(error.message ?? "");
}

export const SHIPMENT_COLUMNS =
  "id, bag_id, order_id, status, carrier, service, tracking_number, tracking_url, label_url, shippo_transaction_id, shippo_rate_id, cost_cents, insurance_cents, order_label, claimed_at, purchased_at, shipped_at, delivered_at, email_sent_at, created_by, shipped_by, error, replaced_at, replaced_by, replaced_reason, replaced_note, replaces_id";
/** SHIPMENT_COLUMNS and the package (20261201_ship_together.sql); readers fall back to SHIPMENT_COLUMNS before it is applied. */
export const PACKAGE_COLUMNS = `${SHIPMENT_COLUMNS}, package_id`;

export type BagShipmentRow = {
  id: string;
  bag_id: string;
  order_id: string;
  status: BagShipmentStatus;
  carrier: string | null;
  service: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  label_url: string | null;
  shippo_transaction_id: string | null;
  shippo_rate_id: string | null;
  cost_cents: number | null;
  insurance_cents: number | null;
  order_label: boolean;
  claimed_at: string;
  purchased_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  email_sent_at: string | null;
  created_by: string | null;
  shipped_by: string | null;
  error: string | null;
  replaced_at?: string | null;
  replaced_by?: string | null;
  replaced_reason?: string | null;
  replaced_note?: string | null;
  replaces_id?: string | null;
  /**
   * Several bags in one package (20261201_ship_together.sql): every row of
   * the package has the id of the row that bought the label (the "lead": it
   * holds the cost). Null or absent: the bag went in its own package.
   */
  package_id?: string | null;
};

export type BagShipment = {
  id: string;
  bagId: string;
  orderId: string;
  status: BagShipmentStatus;
  /** "USPS" */
  carrier: string | null;
  /** "Priority Mail" */
  service: string | null;
  trackingNumber: string | null;
  /** The carrier's tracking page (Shippo's tracking_url_provider). */
  trackingUrl: string | null;
  /** The 4x6 label PDF: print this. */
  labelUrl: string | null;
  costCents: number | null;
  insuranceCents: number | null;
  /** Also the order's return label (orders.return_label_url): the order's first. */
  orderLabel: boolean;
  claimedAt: string;
  purchasedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  createdBy: string | null;
  shippedBy: string | null;
  emailSentAt: string | null;
  error: string | null;
  /** The label this one replaced (another label for the same package), or null. */
  replacesId: string | null;
  /** Shipped together with other bags in one package (one label): the package's id, else null (or absent). */
  packageId?: string | null;
};

/**
 * A row as the pages show it. `lead`: the row that bought the package's label
 * (a bag shipped together with others): its cost and insured value are shown
 * on every bag of the package (only the lead's row holds them).
 */
export function shipmentView(r: BagShipmentRow, lead?: BagShipmentRow | null): BagShipment {
  const money = lead && lead.id !== r.id ? lead : r;
  return {
    id: r.id, bagId: r.bag_id, orderId: r.order_id, status: r.status,
    carrier: r.carrier, service: r.service, trackingNumber: r.tracking_number, trackingUrl: r.tracking_url,
    labelUrl: r.label_url, costCents: money.cost_cents, insuranceCents: money.insurance_cents, orderLabel: !!r.order_label,
    claimedAt: r.claimed_at, purchasedAt: r.purchased_at, shippedAt: r.shipped_at, deliveredAt: r.delivered_at,
    createdBy: r.created_by, shippedBy: r.shipped_by, emailSentAt: r.email_sent_at, error: r.error,
    replacesId: r.replaces_id ?? null, packageId: r.package_id ?? null,
  };
}

// ─── Several bags in one package (owner, Dec 1 2026) ────────────────────────

/** The package a row belongs to: its package_id, else its own id (a bag shipped alone). */
export const packageKey = (r: Pick<BagShipmentRow, "id" | "package_id">): string => r.package_id ?? r.id;

/** The row bought the package's label (a package's lead), or a bag shipped alone. */
export const isPackageLead = (r: Pick<BagShipmentRow, "id" | "package_id">): boolean => !r.package_id || r.package_id === r.id;

/**
 * The rows of a row's package that are in `statuses` (default: live), lead
 * first: just the row itself for a bag shipped alone.
 */
export function packageRowsOf<S extends Pick<BagShipmentRow, "id" | "package_id" | "status">>(
  shipments: readonly S[],
  row: S,
  statuses: readonly BagShipmentStatus[] = LIVE_SHIPMENT_STATUSES,
): S[] {
  if (!row.package_id) return [row];
  const rows = shipments.filter((s) => s.package_id === row.package_id && (s.id === row.id || statuses.includes(s.status)));
  return [...rows].sort((a, b) => Number(isPackageLead(b)) - Number(isPackageLead(a)));
}

/** "CD-2549-G + CD-2549-S" */
export const bagCodesText = (codes: readonly string[]): string => codes.join(" + ");

// ─── Another label (the package came back, was lost, ...) ──────────────────

/** Why another return label is bought (bag_shipments.replaced_reason), in the owner's three choices. */
export const REPLACE_REASONS = { came_back: "Came back to us", lost: "Lost", other: "Other" } as const;
export type ReplaceReason = keyof typeof REPLACE_REASONS;
export const REPLACE_NOTE_MAX = 200;

/** "Came back to us", "Lost: never arrived", "Other: label printed blurry" (the note after the reason). */
export function replaceReasonText(reason: string | null | undefined, note?: string | null): string {
  const base = reason && reason in REPLACE_REASONS ? REPLACE_REASONS[reason as ReplaceReason] : "Replaced";
  const n = note?.trim();
  return n ? `${base}: ${n}` : base;
}

/**
 * The `replace` part of a "Buy another return label" request: a reason
 * (came_back | lost | other) and an optional note (required for Other, at
 * most 200 characters). `target` is what the page showed as the label being
 * replaced (a bag's shipment id, or the order's label URL): when it isn't the
 * current label any more, another tap already replaced it and nothing is bought.
 */
export function parseReplace(raw: unknown, targetKey: "shipmentId" | "labelUrl"):
  | { ok: true; reason: ReplaceReason; note: string | null; target: string }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Say why another label is needed." };
  const r = raw as Record<string, unknown>;
  const reason = typeof r.reason === "string" ? r.reason : "";
  if (!(reason in REPLACE_REASONS)) return { ok: false, error: "Pick why another label is needed: Came back to us, Lost or Other." };
  const note = typeof r.note === "string" ? r.note.trim().replace(/\s+/g, " ") : "";
  if (note.length > REPLACE_NOTE_MAX) return { ok: false, error: `Keep the note under ${REPLACE_NOTE_MAX} characters.` };
  if (reason === "other" && !note) return { ok: false, error: "Say what happened (a few words) when the reason is Other." };
  const target = typeof r[targetKey] === "string" ? (r[targetKey] as string).trim() : "";
  if (!target || target.length > 2000) return { ok: false, error: "Reload the page: it doesn't say which label to replace." };
  return { ok: true, reason: reason as ReplaceReason, note: note || null, target };
}

/** One label of the order (the order page's history): a bag's or the whole order's, current or replaced. */
export type LabelHistoryEntry = {
  id: string;
  /** null: the whole order's label (bought on the order page or the old site). */
  bagId: string | null;
  bagCode: string | null;
  tierName: string | null;
  status: BagShipmentStatus;
  carrier: string | null;
  service: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  /** Tracking entered by hand (a label made somewhere else): no label file here, no cost. */
  manual?: true;
  costCents: number | null;
  /** When it was bought (purchased_at, else when the purchase started), or null (an old label with no record). */
  boughtAt: string | null;
  boughtBy: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  replacedAt: string | null;
  replacedBy: string | null;
  /** Why it was replaced ("Came back to us: customs"), when it was. */
  replacedWhy: string | null;
  /** This label replaces an earlier one (and why that one was replaced). */
  replacesWhy: string | null;
  /**
   * One label for several bags (shipped together): every bag in the package,
   * this entry's own first. Absent: the label is one bag's (or the order's).
   */
  packageBags?: { code: string; tierName: string }[];
};

/**
 * Every label of an order, newest first: the rows that are labels (bought,
 * shipped, delivered, replaced, voided; never a claim or a failed try), each
 * with its bag. `bagName(bagId)` gives the Bag ID and tier name. The bags of
 * one package (one label) are one entry: its lead's (the cost), naming every bag.
 */
export function labelHistory(
  rows: readonly (Omit<BagShipmentRow, "bag_id"> & { bag_id: string | null })[],
  bagName: (bagId: string) => { code: string; tierName: string } | null,
): LabelHistoryEntry[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const at = (r: { purchased_at: string | null; claimed_at: string }) => r.purchased_at ?? r.claimed_at;
  // (a package shipped with tracking entered by hand has no label file: labelUrl null, `manual`)
  const labels = rows.filter((r) => (LABEL_SHIPMENT_STATUSES as readonly string[]).includes(r.status) && (!!r.label_url || (!!r.bag_id && !!r.tracking_number)));
  // One entry per package: the lead's row (else the first one), naming every bag in it
  const packages = new Map<string, typeof labels>();
  for (const r of labels) if (r.package_id && r.bag_id) packages.set(r.package_id, [...(packages.get(r.package_id) ?? []), r]);
  return labels
    .filter((r) => {
      if (!r.package_id || !r.bag_id) return true;
      const group = packages.get(r.package_id) ?? [r];
      return (group.find((g) => g.id === r.package_id) ?? group[0]).id === r.id;
    })
    .map((r) => {
      const bag = r.bag_id ? bagName(r.bag_id) : null;
      const prior = r.replaces_id ? byId.get(r.replaces_id) : undefined;
      const group = r.package_id && r.bag_id ? packages.get(r.package_id) ?? [] : [];
      const packageBags = group.length > 1
        ? [r, ...group.filter((g) => g.id !== r.id)].map((g) => {
            const b = g.bag_id ? bagName(g.bag_id) : null;
            return { code: b?.code ?? "a bag", tierName: b?.tierName ?? "Bag" };
          })
        : null;
      return {
        id: r.id, bagId: r.bag_id, bagCode: bag?.code ?? null, tierName: bag?.tierName ?? null, status: r.status,
        carrier: r.carrier, service: r.service, trackingNumber: r.tracking_number, trackingUrl: r.tracking_url, labelUrl: r.label_url,
        ...(r.label_url ? {} : { manual: true as const }),
        costCents: r.cost_cents, boughtAt: r.purchased_at ?? (r.created_by || r.status !== "replaced" ? r.claimed_at : null),
        boughtBy: r.created_by, shippedAt: r.shipped_at, deliveredAt: r.delivered_at,
        replacedAt: r.replaced_at ?? null, replacedBy: r.replaced_by ?? null,
        replacedWhy: r.status === "replaced" ? replaceReasonText(r.replaced_reason, r.replaced_note) : null,
        replacesWhy: prior ? replaceReasonText(prior.replaced_reason, prior.replaced_note) : null,
        ...(packageBags ? { packageBags } : {}),
        sortAt: at(r),
      };
    })
    .sort((a, b) => Date.parse(b.sortAt) - Date.parse(a.sortAt) || (a.id < b.id ? 1 : -1))
    .map(({ sortAt: _sortAt, ...e }) => e);
}

/** One bag of the order page's Shipping card (its own return label: "create labels for the separate tiers"). */
export type OrderBagLabel = {
  bagId: string;
  bagCode: string;
  tier: string;
  tierName: string;
  cardCount: number;
  doneCount: number;
  /** The bag's live label (bought, being bought, shipped, delivered). */
  shipment: BagShipment | null;
  next: PackingNext;
  /** Why it can't be bought now (plain words), else null. */
  blocked: string | null;
  canReplace: boolean;
  /** The bag has had a label (live or set aside): the order ships bag by bag. */
  hadLabel: boolean;
  /** A bought label saved nowhere yet: the packing page saves it. */
  unsavedLabel: string | null;
  /**
   * The order is refunded (payment, or every card): its cards still go back,
   * so the bag may get its label; the row says "Refunded order"
   * (bagLabelStatusBlock). `cardCount` then counts every card in the bag.
   */
  refundedOrder: boolean;
  /** Its label is one package with other bags (shipped together): those bags. [] when it went (or goes) alone. */
  packageBags: { bagId: string; bagCode: string; tierName: string }[];
  /**
   * A 'together' order (the customer asked for one package) whose other bags
   * aren't all done: this bag waits for them (plain sentence), else null.
   * Staff may still ship it now on its own.
   */
  waiting: string | null;
  /**
   * The bag went in the package of the order's whole-order label (bought on
   * the order page or the old site: every bag finished when it was bought),
   * so it has no label of its own: that label, its tracking and whether it
   * was delivered. Null otherwise.
   */
  orderLabel: OrderLabelOnBag | null;
  /**
   * The order has a whole-order label, but this bag wasn't finished when it
   * was bought, so it wasn't in that package and ships with its own label:
   * the plain sentence that says so. Null otherwise.
   */
  outsideOrderLabel: string | null;
};

/** The order's whole-order label as a bag that went in its package shows it. */
export type OrderLabelOnBag = {
  labelUrl: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  carrier: string | null;
  service: string | null;
  /** When it was bought (its record, else the order's timeline); null when not known. */
  boughtAt: string | null;
  /** When the order's timeline says it was delivered; null when not (yet). */
  deliveredAt: string | null;
  /** Shipped (the order went Shipped Back with it) or delivered. */
  status: "shipped" | "delivered";
};

/** The order page's Return to Customer: each bag's label, the whole-order label, every label so far. */
export type OrderReturnShipping = {
  /** False before the bag_shipments migration (the order page is then as before). */
  ready: boolean;
  /** Each bag with live (non-refunded) cards, fastest tier first (a refunded order: each bag with cards, returningBags). */
  bags: OrderBagLabel[];
  /** A label bought for the whole order (order page or old site), not a bag's: it covers the bags finished when it was bought. */
  orderLabel: { labelUrl: string; trackingNumber: string | null } | null;
  /**
   * The bags that went in the whole-order label's package (`orderLabel`):
   * null when it covers every bag (the order ships one bag, or when it was
   * bought isn't known). A bag finished after it was bought isn't in it.
   */
  orderLabelBagIds: string[] | null;
  /** Every label of the order, newest first. */
  history: LabelHistoryEntry[];
  /** How the customer asked for the cards back (orders.return_ship_mode; 'separate' before the migration). */
  shipMode: ReturnShipMode;
  /** Bags can be combined into one package (20261201_ship_together.sql applied). */
  packagesReady: boolean;
  /**
   * The bags to tick at first for one label together: a 'together' order
   * whose every bag can be bought now, or the bags of a package whose label
   * was set aside for another one; else none.
   */
  suggestedTogether: string[];
};

/** A rate offered for a return label (the order page's GET return-label shape). */
export type ShipRate = {
  objectId: string;
  provider: string;
  service: string;
  amount: string;
  currency: string;
  days: number | null;
  /** The service the customer paid for at checkout. */
  paid: boolean;
};

/** Every bag of the order that has live (non-refunded) cards, with how far it got. */
export type PackageSummary = {
  bagId: string;
  bagCode: string;
  tierName: string;
  cardCount: number;
  doneCount: number;
  status: BagShipmentStatus | "none";
  trackingNumber: string | null;
  /** Its live label's package (packageKey): bags with the same one go in one package. Null: no label yet. */
  packageId?: string | null;
};

/** One other bag of the order, as the "Ship together with" ticks show it. */
export type TogetherBag = {
  bagId: string;
  bagCode: string;
  tierName: string;
  cardCount: number;
  doneCount: number;
  /** It can go in this package now (done, in its bag, no label of its own). */
  canJoin: boolean;
  /** It has a label of its own (being bought, bought, shipped or delivered), or is in this package already. */
  hasLabel: boolean;
  /** Why not (plain words: "2 of 3 done", "Has its own label"), else null. */
  why: string | null;
};

/** The packing page's "ship together" part (owner, Dec 1 2026: "options for both"). */
export type ShipTogether = {
  /** How the customer asked for the cards back ('separate' before the migration). */
  mode: ReturnShipMode;
  /** Bags can be combined (20261201_ship_together.sql applied). */
  ready: boolean;
  /** Packages back the customer paid for (packagesPaidFor), null when no return shipping was paid. */
  packagesPaid: number | null;
  /** The order's other bags that go back to the customer, fastest tier first. */
  others: TogetherBag[];
  /** Ticked at first: a 'together' order's other bags that can join (or a set-aside package's bags); else none. */
  suggested: string[];
  /** A 'together' order whose other bags aren't all done: this bag waits (plain sentence), else null. */
  waiting: string | null;
  /** The bags in this bag's package (it and the others), when its label covers more than one bag. */
  packageBags?: { bagId: string; bagCode: string; tierName: string }[];
};

/** What the packing page should offer next. */
export type PackingNext = "buy" | "print_and_ship" | "shipped" | "delivered" | "blocked" | "wait";

/** GET /api/admin/intake/bags/<bagId>/ship-label[?rates=1] */
export type PackingResponse = {
  bag: { id: string; code: string; tier: string; tierName: string };
  order: { id: string; orderNumber: string; customer: string | null; status: string; international: boolean; hasAddress: boolean };
  check: ShipCheckResponse;
  /** The bag's live shipment (claimed / purchased / shipped / delivered). */
  shipment: BagShipment | null;
  /** The newest failed attempt, when there is no live shipment. */
  lastFailure: { at: string; error: string } | null;
  /** A return label bought for the whole order on the order page (or the old site): it covers this bag, so no bag label is sold. */
  orderLabel: { labelUrl: string; trackingNumber: string | null } | null;
  /**
   * The order has a whole-order label, but this bag wasn't finished when it
   * was bought: it wasn't in that package and needs its own label (plain
   * sentence). Null otherwise.
   */
  outsideOrderLabel?: string | null;
  packages: PackageSummary[];
  /** False until supabase/migrations/20261125_bag_shipments.sql is applied. */
  shipmentsReady: boolean;
  canBuy: boolean;
  /**
   * The bag's label is bought (shipped or not) and another one may be bought
   * instead ("Buy another return label": POST with `replace`).
   */
  canReplace: boolean;
  /** Every label this bag has had, newest first (the replaced ones say why). */
  history: LabelHistoryEntry[];
  /** Why a label can't be bought now (plain sentence), else null. */
  blocked: string | null;
  next: PackingNext;
  /** Ship together or separately: the customer's choice and the other bags that may share this package. */
  together?: ShipTogether;
  /** A refunded order: its cards still go back (bagLabelStatusBlock); the page says "Refunded order". */
  refundedOrder?: true;
  /**
   * The order's DO NOT WORK / DNG cards that go in THIS package (dngCarrier):
   * listed under DNG_ADD_HEADING, each "in bag CD-2549-X" or "still in CLAMP
   * 07" (status "dng" / "in_slot"). While one is out of its bag the label
   * waits (`blocked`). Absent: none to add here.
   */
  dngCards?: ShipCheckCard[];
  /**
   * One plain line about the DNG cards when they don't go in this package:
   * this is the DNG bag ("This is the DO NOT WORK / DNG bag, so it gets no
   * label of its own: …"), or another bag took them ("The DO NOT WORK cards go
   * back in bag CD-2549-G's package."). Absent: nothing to say.
   */
  dngNote?: string;
  rates?: ShipRate[];
  ratesError?: string;
  /**
   * next "wait" only: the purchase bought this label but couldn't save it.
   * Show the link and offer "Save this label": POST {} saves it (200,
   * existing: true); nothing new is bought, no warning needed.
   */
  unsavedLabel?: { labelUrl: string };
  /**
   * Set when this page load did (or tried) something for the order: every
   * bag has shipped, so the order was set to Shipped Back now ("Every bag has
   * shipped: the order is now Shipped Back."), or that failed and says why.
   */
  notice?: string;
};

/**
 * POST /api/admin/intake/bags/<bagId>/ship-label body (all optional: {} = one
 * tap). `replace`: "Buy another return label" for the bag's current label
 * (`shipmentId`, the one the page showed): it is marked replaced with the
 * reason, then a new label is bought exactly as a first one.
 */
export type BuyBagLabelRequest = {
  rateObjectId?: string;
  insuranceDeclaredValueCents?: number;
  retryStaleClaim?: boolean;
  replace?: { shipmentId: string; reason: ReplaceReason; note?: string };
  /**
   * Other bags of the same order to ship in the same package (one label for
   * all: "Ship together with"). Each must be done and have no label of its
   * own; every bag in the package then gets this shipment.
   */
  together?: string[];
};

/** POST /api/admin/intake/bags/<bagId>/ship-label 200. `packageBags`: the Bag IDs in the package when it holds more than one bag. */
export type BuyBagLabelResponse = {
  shipment: BagShipment;
  existing: boolean;
  orderLabel: boolean;
  message: string;
  packageBags?: string[];
  /**
   * One label for every bag still to ship (owner, Dec 7 2026): the package
   * was marked shipped as it was bought (the customer emailed its tracking)
   * and the order moved to Shipped Back with that tracking number.
   */
  shippedNow?: true;
  /** With `shippedNow`: the order's status after it. */
  orderStatus?: string;
};

/** At most this many bags in one `together` request (an order has a handful of tier bags). */
export const TOGETHER_MAX = 12;

/** The `together` part of a POST ship-label body: bag ids (uuids), no repeats; an error in plain words otherwise. */
export function parseTogether(raw: unknown): { ok: true; bagIds: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, bagIds: [] };
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return { ok: false, error: "together must be a list of bag ids." };
  const ids = [...new Set((raw as string[]).map((x) => x.trim()).filter(Boolean))];
  if (ids.length > TOGETHER_MAX) return { ok: false, error: `At most ${TOGETHER_MAX} bags go in one package.` };
  if (ids.some((x) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))) return { ok: false, error: "Reload the page: a bag to ship together isn't valid." };
  return { ok: true, bagIds: ids };
}

/** POST /api/admin/intake/bags/<bagId>/shipped 200. */
export type MarkShippedResponse = {
  shipment: BagShipment;
  /** The Bag IDs that went in this package, when it held more than one bag (each now reads shipped). */
  packageBags?: string[];
  alreadyShipped: boolean;
  emailed: boolean;
  emailFailed?: true;
  orderShipped: boolean;
  orderStatus: string;
  notesEmailed?: string;
  packages: PackageSummary[];
  message: string;
};

/**
 * Order statuses a bag label may be bought in: the cards are in the shop. Not
 * shipped_back: an order only gets there when every bag has shipped (or when
 * staff shipped it back by hand), so a bag label then would be a second one.
 */
export const LABEL_ORDER_STATUSES: readonly string[] = ["received", "in_progress", "completed"];
/**
 * Order statuses another label may be bought in ("Buy another return
 * label"): the cards are in the shop, or the package went out and came back
 * or was lost (the order is then set back to Completed until it ships again).
 */
export const REPLACE_ORDER_STATUSES: readonly string[] = [...LABEL_ORDER_STATUSES, "shipped_back", "delivered"];

/** Why another label can't be bought for this order's status, or null. */
export function replaceStatusBlock(status: string): string | null {
  return REPLACE_ORDER_STATUSES.includes(status) ? null : orderStatusBlock(status);
}

/** Order statuses that move to shipped_back when the last bag ships. */
export const SHIP_BACK_FROM: readonly string[] = ["received", "in_progress", "completed"];

/** Why the order's status doesn't allow a bag label, or null. */
export function orderStatusBlock(status: string): string | null {
  if (LABEL_ORDER_STATUSES.includes(status)) return null;
  if (status === "delivered") return "This order is already delivered.";
  if (status === "shipped_back") return "This order is already shipped back.";
  if (status === "cancelled") return "This order is cancelled.";
  if (status === "awaiting_payment" || status === "awaiting_cards") return "This order's cards haven't been received.";
  return `A return label can't be bought while the order is "${status}".`;
}

/** `tier`: the card's own tier (cards.tier), when read: 'dng' is DO NOT WORK / DNG. */
type CardLike = { id: string; bag_id: string | null; status: string | null; tier?: string | null; awaiting_arrival?: boolean | null; received_at?: string | null; completed?: boolean | null };
type BagLike = { id: string; bag_code: string; tier: string };

/**
 * A refunded order's bags still ship back (lib/intake/refunded-order.ts: its
 * payment refunded, or every card): "Print labels" bags its cards, refunded
 * ones too, and those cards still go back to the customer. So such a bag may
 * get its own return label, and its row on the order page says "Refunded
 * order". A full refund sets the order to 'cancelled' (lib/refunds.ts), and
 * one refunded card by card may still be Awaiting Cards (its bags hold only
 * the cards that are here: lib/intake/prepare-labels.ts); neither stops the
 * label. Every other status rule is as for any order.
 * `replacing`: "Buy another return label" (replaceStatusBlock).
 */
export const REFUNDED_LABEL_STATUSES: readonly string[] = ["cancelled", "awaiting_cards"];

export function bagLabelStatusBlock(status: string, opts: { refundedOrder?: boolean; replacing?: boolean } = {}): string | null {
  if (opts.refundedOrder && REFUNDED_LABEL_STATUSES.includes(status)) return null;
  return opts.replacing ? replaceStatusBlock(status) : orderStatusBlock(status);
}

/**
 * The bags that go back to the customer: those with live (non-refunded)
 * cards, and for a refunded order (`refundedOrder`) every bag with a card in
 * it, refunded ones included (its cards go back as they are).
 */
export function returningBags<B extends BagLike>(bags: readonly B[], cards: readonly CardLike[], refundedOrder: boolean): B[] {
  if (!refundedOrder) return liveBags(bags, cards).bags;
  const withCards = new Set(cards.map((c) => c.bag_id).filter(Boolean) as string[]);
  return bags.filter((b) => withCards.has(b.id));
}

/**
 * Bags with at least one non-refunded card ("non-refunded bags"), and the
 * non-refunded cards in no bag. A loose card keeps the order from being
 * shipped back (or delivered) automatically: it is still part of the order,
 * not yet bagged or still awaiting arrival, as it keeps the order from being
 * completed. Staff settle it (receive, refund) or set the status by hand.
 *
 * DO NOT WORK / DNG cards (owner, Nov 29 2026) never make a package of their
 * own: their bag (tier 'dng', letter X) is left out, and they go back in the
 * package of another bag of the order (dngCarrier). Only an order whose
 * every non-refunded card is DNG ships its DNG bag, as its one package.
 */
export function liveBags<B extends BagLike>(bags: readonly B[], cards: readonly CardLike[]): { bags: B[]; looseCards: CardLike[] } {
  const live = cards.filter((c) => c.status !== "refunded");
  const counted = dngShipsAlone(cards) ? live : live.filter((c) => !isDngCardLike(c));
  const withCards = new Set(counted.map((c) => c.bag_id).filter(Boolean) as string[]);
  return {
    bags: bags.filter((b) => withCards.has(b.id) && (!isDngTier(b.tier) || dngShipsAlone(cards))),
    looseCards: live.filter((c) => !c.bag_id),
  };
}

const isDngCardLike = (c: Pick<CardLike, "tier">) => isDngTier(c.tier);

/**
 * Every card of the order that isn't refunded is DO NOT WORK / DNG (and
 * there is one): the DNG bag is the order's package, and ships as usual.
 */
export function dngShipsAlone(cards: readonly Pick<CardLike, "status" | "tier">[]): boolean {
  const live = cards.filter((c) => c.status !== "refunded");
  return live.length > 0 && live.every(isDngCardLike);
}

/** The words on a DO NOT WORK bag's packing page, and its ship check's block: no label of its own. */
export const DNG_BAG_TEXT = `This is the ${DNG_TIER_NAME} bag, so it gets no label of its own: its cards go back as they are, in the package of another bag of this order.`;

/** The heading of the DO NOT WORK cards on the packing page of the bag that takes them. */
export const DNG_ADD_HEADING = "DO NOT WORK cards to add to this package";

/**
 * Which package takes the order's DO NOT WORK / DNG cards (they never get a
 * label of their own; owner, Nov 29 2026). Pure.
 *
 * - `dngCardIds`: the non-refunded DNG cards in a bag (received), by bag order.
 * - `carrier`: the returning bag (liveBags) whose return label was bought
 *   first (claimed, bought, shipped, delivered, or replaced since): the DNG
 *   cards went, or go, in that package. Null while no returning bag has a
 *   label yet: then every returning bag (`listOn`) lists them, so whichever
 *   is packed first takes them, and once its label is bought it is the
 *   carrier and the others stop listing them.
 * - `listOn`: the bags whose packing check lists the DNG cards
 *   ("DO NOT WORK cards to add to this package").
 * - An order whose every live card is DNG ships its DNG bag itself: nothing
 *   to carry (`listOn` empty, `alone` true).
 */
export function dngCarrier<B extends BagLike>(
  bags: readonly B[],
  cards: readonly CardLike[],
  shipments: readonly Pick<BagShipmentRow, "bag_id" | "status" | "claimed_at">[],
): { dngCardIds: string[]; carrier: string | null; listOn: string[]; alone: boolean } {
  const alone = dngShipsAlone(cards);
  const bagIds = new Set(bags.map((b) => b.id));
  const dngCardIds = cards.filter((c) => c.status !== "refunded" && isDngCardLike(c) && c.bag_id && bagIds.has(c.bag_id)).map((c) => c.id);
  if (alone || !dngCardIds.length) return { dngCardIds, carrier: null, listOn: [], alone };
  const returning = liveBags(bags, cards).bags;
  const ids = new Set(returning.map((b) => b.id));
  const labeled = shipments
    .filter((s) => s.bag_id && ids.has(s.bag_id) && [...LIVE_SHIPMENT_STATUSES, "replaced"].includes(s.status))
    .sort((a, b) => Date.parse(a.claimed_at) - Date.parse(b.claimed_at));
  const carrier = labeled[0]?.bag_id ?? null;
  return { dngCardIds, carrier, listOn: carrier ? [carrier] : returning.map((b) => b.id), alone };
}

/**
 * Every bag with live cards, with its live shipment's status. `tierName` turns
 * a tier key into its display name.
 */
export function packageSummaries<B extends BagLike>(
  bags: readonly B[],
  cards: readonly CardLike[],
  shipments: readonly BagShipmentRow[],
  tierName: (tier: string) => string,
  /** A refunded order: every bag with cards, every card counted (returningBags). */
  refundedOrder = false,
): PackageSummary[] {
  const live = returningBags(bags, cards, refundedOrder);
  return live.map((b) => {
    const own = cards.filter((c) => c.bag_id === b.id && (refundedOrder || c.status !== "refunded"));
    const s = shipments.find((x) => x.bag_id === b.id && LIVE_SHIPMENT_STATUSES.includes(x.status)) ?? null;
    return {
      bagId: b.id, bagCode: b.bag_code, tierName: tierName(b.tier), cardCount: own.length,
      doneCount: own.filter((c) => !!c.completed).length,
      status: s?.status ?? "none", trackingNumber: s?.tracking_number ?? null,
      packageId: s ? packageKey(s) : null,
    };
  });
}

/**
 * Whether the order has gone back: every bag with live cards has a shipped
 * (or delivered) shipment and no live card sits outside a bag.
 */
export function everyBagShipped(
  bags: readonly BagLike[],
  cards: readonly CardLike[],
  shipments: readonly BagShipmentRow[],
  /** Bags that went in the package of the order's whole-order label (bought on the order page or the old site): sent too. */
  sentWithOrderLabel: readonly string[] = [],
): boolean {
  const { bags: live, looseCards } = liveBags(bags, cards);
  if (live.length === 0 || looseCards.length > 0) return false;
  return live.every((b) => sentWithOrderLabel.includes(b.id) || shipments.some((s) => s.bag_id === b.id && SENT_SHIPMENT_STATUSES.includes(s.status)));
}

/** Every bag with live cards has a delivered shipment. */
export function everyBagDelivered(bags: readonly BagLike[], cards: readonly CardLike[], shipments: readonly BagShipmentRow[]): boolean {
  const { bags: live, looseCards } = liveBags(bags, cards);
  if (live.length === 0 || looseCards.length > 0) return false;
  return live.every((b) => shipments.some((s) => s.bag_id === b.id && s.status === "delivered"));
}

/**
 * The paid return insurance floor for one bag's label. The order's insured
 * value (round trip or return insurance) is the floor today. When the order
 * ships in several bags, it is split across them by their cards' declared
 * values (each share rounded up, so the bags together cover at least what
 * the customer paid to insure), or each bag gets the whole value when a
 * live card of the order has no declared value (never under-insured).
 * `bagCards` / `orderCards`: the bag's and the order's non-refunded cards.
 */
export function bagInsuranceFloorCents(
  order: { insurance_type?: string | null; insurance_declared_value_cents?: number | null },
  bagCards: readonly { estimated_value_cents?: number | null }[],
  orderCards: readonly { estimated_value_cents?: number | null }[],
  liveBagCount: number,
): number {
  const paid = (order.insurance_type === "round_trip" || order.insurance_type === "return") && (order.insurance_declared_value_cents ?? 0) > 0
    ? (order.insurance_declared_value_cents as number)
    : 0;
  if (paid === 0 || liveBagCount <= 1 || bagCards.length === 0) return paid;
  const valued = (c: { estimated_value_cents?: number | null }) => typeof c.estimated_value_cents === "number" && c.estimated_value_cents > 0;
  if (!orderCards.every(valued) || !bagCards.every(valued)) return paid;
  const sum = (cs: readonly { estimated_value_cents?: number | null }[]) => cs.reduce((t, c) => t + (c.estimated_value_cents as number), 0);
  const total = sum(orderCards);
  if (total <= 0) return paid;
  return Math.min(paid, Math.ceil((paid * sum(bagCards)) / total));
}

/**
 * The customer order page's return tracking: one entry per package when the
 * order ships in more than one (or when its only shipped package isn't the
 * order's tracking number yet); [] means "show the order's single tracking
 * number as before".
 */
export function returnPackagesToShow<S extends { status: string; tracking_number: string | null; id?: string; package_id?: string | null }>(
  orderTrackingNumber: string | null,
  shipments: readonly S[],
): S[] {
  // Bags shipped together are one package: its first row stands for it
  const seen = new Set<string>();
  const sent = shipments.filter((s) => {
    if (!(SENT_SHIPMENT_STATUSES as readonly string[]).includes(s.status) || !s.tracking_number) return false;
    if (!s.package_id) return true;
    if (seen.has(s.package_id)) return false;
    seen.add(s.package_id);
    return true;
  });
  if (sent.length === 0) return [];
  if (sent.length === 1 && orderTrackingNumber && sent[0].tracking_number === orderTrackingNumber) return [];
  return sent;
}

/**
 * The shipment that left the shop last (the newest shipped_at among the
 * shipped and delivered ones), or null. Its tracking number is the one the
 * order carries once every bag has shipped: both sites' order pages and the
 * old site's sync mark an order delivered from orders.tracking_number alone.
 */
export function latestSentShipment<S extends { status: string; shipped_at?: string | null; purchased_at?: string | null; claimed_at?: string | null }>(
  shipments: readonly S[],
): S | null {
  let best: S | null = null;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const s of shipments) {
    if (!(SENT_SHIPMENT_STATUSES as readonly string[]).includes(s.status)) continue;
    const at = Date.parse(s.shipped_at ?? s.purchased_at ?? s.claimed_at ?? "");
    const t = Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
    if (!best || t >= bestAt) {
      best = s;
      bestAt = t;
    }
  }
  return best;
}

/**
 * A shipment's error column only grows: a release or a lost label adds its
 * note after what was there (the "Bought but not saved: <url>" note must
 * never be overwritten). Kept under 2,000 characters, newest notes kept.
 */
export function appendNote(existing: string | null | undefined, note: string): string {
  const joined = existing?.trim() ? `${existing.trim()} | ${note}` : note;
  return joined.length > 2000 ? `…${joined.slice(-1999)}` : joined;
}

/** "Charizard, Blastoise, Venusaur and 2 more" (at most `max` names). */
export function cardList(names: readonly string[], max = 5): string {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length <= max) return clean.join(", ");
  return `${clean.slice(0, max).join(", ")} and ${clean.length - max} more`;
}

// ─── Tracking entered by hand (owner, Dec 7 2026) ────────────────────────────

/**
 * "Allow me to input shipping info for certain parts of an order and have
 * that tier shipped back with the other still not" (the owner, Dec 7 2026):
 * a bag (or several, one package) shipped with a label made somewhere else
 * (the post office, another site). POST
 * /api/admin/intake/bags/<bagId>/ship-manual with this body records it as
 * that bag's shipment (no label file, `labelUrl` null) and marks it shipped
 * at once, exactly as Mark shipped: the customer's email with the tracking,
 * and the order goes Shipped Back only once every bag has gone. Needs
 * supabase/migrations/20261207_manual_tracking.sql.
 */
export type ManualShipmentRequest = {
  /** "USPS", "UPS", "FedEx", "DHL", or another carrier's name. */
  carrier: string;
  trackingNumber: string;
  /** "Priority Mail" (optional). */
  service?: string;
  /** Other bags of the same order that went in the same package. */
  together?: string[];
  /** Staff chose to ship this package on its own (a 'together' order: 409 `splitNeeded` without it). */
  split?: boolean;
};

/** The carriers offered on the form (any other name may be typed). */
export const MANUAL_CARRIERS: readonly string[] = ["USPS", "UPS", "FedEx", "DHL"];

/** A carrier on the form (USPS, UPS, FedEx, DHL): its tracking can be followed through Shippo; another name can't. */
export const isListedCarrier = (name: string | null | undefined): boolean =>
  !!name && MANUAL_CARRIERS.some((x) => x.toLowerCase() === name.trim().toLowerCase());

/** The 200 answer of POST ship-manual: Mark shipped's answer, marked as entered by hand. */
export type ManualShipmentResponse = MarkShippedResponse & { manual: true };

/** A tracking number as typed: spaces and dashes dropped, upper case; null when it can't be one. */
export function cleanTrackingNumber(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const n = raw.replace(/[\s-]+/g, "").toUpperCase();
  return /^[A-Z0-9]{8,40}$/.test(n) ? n : null;
}

/** The ship-manual body, checked: carrier, tracking number, service, other bags; an error in plain words otherwise. */
export function parseManualShipment(raw: unknown):
  | { ok: true; carrier: string; trackingNumber: string; service: string | null; together: string[] }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Send the carrier and the tracking number." };
  const b = raw as Record<string, unknown>;
  const typed = typeof b.carrier === "string" ? b.carrier.trim().replace(/\s+/g, " ") : "";
  // (a listed carrier in its own spelling: "usps" is USPS)
  const carrier = MANUAL_CARRIERS.find((x) => x.toLowerCase() === typed.toLowerCase()) ?? typed;
  if (!carrier) return { ok: false, error: "Choose the carrier." };
  if (carrier.length > 30) return { ok: false, error: "The carrier's name is too long (30 characters at most)." };
  const trackingNumber = cleanTrackingNumber(b.trackingNumber);
  if (!trackingNumber) return { ok: false, error: "Type the tracking number (8 to 40 letters and digits)." };
  let service: string | null = null;
  if (b.service !== undefined && b.service !== null && b.service !== "") {
    if (typeof b.service !== "string" || b.service.trim().length > 60) return { ok: false, error: "The service is too long (60 characters at most)." };
    service = b.service.trim().replace(/\s+/g, " ") || null;
  }
  const together = parseTogether(b.together);
  if (!together.ok) return { ok: false, error: together.error };
  return { ok: true, carrier, trackingNumber, service, together: together.bagIds };
}
