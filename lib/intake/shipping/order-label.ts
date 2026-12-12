import "server-only";
import { isPickupOrder, PICKUP_NO_LABEL } from "@/lib/pickup";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PREVIEW_MESSAGE, PREVIEW_MODE } from "@/lib/preview";
import { DONE_STATUSES, emailCompletionNotesOnce } from "@/lib/completion-notes-email";
import {
  findLabelByMetadata, liveShippo, paidReturnInsuranceCents, purchaseReturnLabel, returnInsuranceCents,
  type BoughtLabel, type CustomsCard, type ShippoPort,
} from "@/lib/intake/shipping/bag-label";
import { sendReturnShippedEmail } from "@/lib/intake/shipping/shipped-email";
import {
  atTime, bagLabelsLive, boughtOnClaim, dropClaim, isMissingShipmentsTable, keepUnsavedLabel, labelColumns, readOrderClaim, releaseClaim,
  reopenAfterReplace, type OrderClaimRow,
} from "@/lib/intake/shipping/bag-shipments";
import {
  appendNote, CLAIM_STALE_MS, liveBags, parseReplace, replaceReasonText, replaceStatusBlock, SHIPMENT_COLUMNS, type ReplaceReason,
} from "@/lib/intake/shipping/types";
import { isRefundedOrder } from "@/lib/intake/refunded-order";
import { fetchAll } from "@/lib/fetch-all";

/**
 * POST /api/admin/orders/<id>/return-label: the order page's "Buy return
 * label" for the WHOLE order, moved here unchanged from the route so it can
 * claim the order first (and be tested). The one addition: before buying it
 * claims the order (a bag_shipments row with no bag, unique per order while
 * live), so a double tap buys one label, and it never buys while a bag of
 * the order has its own label on the packing page. The bag route checks for
 * this claim after writing its own, and this checks for bag claims after
 * writing this one, so the two never both buy.
 *
 * Answers are the route's: 200 { labelUrl, trackingNumber, notesEmailed? }
 * (or { labelUrl } when the order already has one), 400 / 404 / 422 / 500
 * { error }, plus 409 { error, inProgress } while another tap is buying and
 * 409 { error, staleClaim, claimedAt } for a purchase that never finished
 * and can't be checked in Shippo (POST again with retryStaleClaim: true
 * after checking Shippo). A stale purchase Shippo's history shows as bought
 * ("Order <number>" metadata) is saved, not bought again; one it shows as
 * never bought is released and bought. Before the bag_shipments migration it
 * buys without a claim, exactly as before.
 *
 * Once the label is saved on the order, the claim becomes its record
 * ('shipped', with who bought it), so the order page lists every label.
 *
 * "Buy another return label" (body.replace { labelUrl, reason, note? }: the
 * package came back or was lost): the order's current label must still be
 * `labelUrl` (else another tap bought the new one: 200 { labelUrl, existing:
 * true }, nothing bought). After the claim, that label is set aside as
 * 'replaced' (its record, or a new history row for a label bought before
 * these records, e.g. on the old site), the order's label fields leave it
 * and a Shipped Back / Delivered order is back to Completed
 * (reopenAfterReplace), then the new label is bought and saved exactly as a
 * first one (Shipped Back, the shipped email with the new tracking).
 *
 * A first label (not "Buy another") is refused (409) while the order ships
 * in 2 or more bags and one of them isn't finished, or a card isn't in a bag
 * (unfinishedBagsBlock): it would mark the order Shipped Back with a tier
 * still in the shop (CD-2383).
 */

type Deps = { shippo?: ShippoPort; preview?: boolean; now?: () => Date };
export type RouteAnswer = { status: number; body: Record<string, unknown> };

type Order = Record<string, unknown> & {
  id: string;
  order_number: string;
  status: string;
  customer_email?: string | null;
  return_label_url?: string | null;
};

const orderMetadata = (order: { order_number: unknown }) => `Order ${String(order.order_number)}`;
const IN_PROGRESS = "This order's return label is being bought right now. Wait a few seconds, then reload.";

async function readCards(admin: SupabaseClient, orderId: string): Promise<CustomsCard[]> {
  const { data } = await admin
    .from("cards")
    .select("card_name, estimated_value_cents")
    .eq("order_id", orderId);
  return data ?? [];
}

type BagRow = { id: string; bag_code: string; tier: string };
type BagCardRow = { id: string; bag_id: string | null; status: string | null; tier: string | null; completed: boolean | null };

/** "A", "A and B", "A, B and C". */
const andList = (parts: readonly string[]) =>
  parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/**
 * Why the order can't have ONE label for the whole order yet, or null.
 * CD-2383 (owner, Dec 7 2026): a whole-order label bought on Nov 28 marked
 * the order Shipped Back (then Delivered) while its Bronze bag was still in
 * the shop. So when the order ships in 2 or more bags (returningBags /
 * liveBags) and one of them still has a live (non-refunded) card that isn't
 * done, or a live card isn't in a bag, the first whole-order label is
 * refused (409): each finished bag gets its own label from its row under
 * Return to Customer, or several go in one package under Ship together.
 * One bag, no tier bags, or a refunded order (its cards go back as they
 * are): null, as before. Read before the claim, so a refusal claims and buys
 * nothing; a read that fails refuses (500) rather than buy blind.
 */
async function unfinishedBagsBlock(admin: SupabaseClient, order: Order): Promise<RouteAnswer | null> {
  let bags: BagRow[];
  let cards: BagCardRow[];
  try {
    [bags, cards] = await Promise.all([
      fetchAll<BagRow>((from, to) => admin.from("tier_bags").select("id, bag_code, tier")
        .eq("order_id", order.id).order("id").range(from, to)),
      fetchAll<BagCardRow>((from, to) => admin.from("cards").select("id, bag_id, status, tier, completed")
        .eq("order_id", order.id).order("id").range(from, to)),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: 500, body: { error: `Couldn't check whether this order's bags are finished (${msg}). Nothing was bought.` } };
  }
  if (isRefundedOrder({ payment_status: order.payment_status as string | null | undefined }, cards)) return null;
  const { bags: returning, looseCards } = liveBags(bags, cards);
  if (returning.length < 2) return null;

  const unfinished = returning
    .map((b) => {
      const own = cards.filter((c) => c.bag_id === b.id && c.status !== "refunded");
      return { code: b.bag_code, total: own.length, done: own.filter((c) => !!c.completed).length };
    })
    .filter((b) => b.done < b.total)
    .sort((a, b) => a.code.localeCompare(b.code));
  if (!unfinished.length && !looseCards.length) return null;

  const parts: string[] = [];
  if (unfinished.length === 1) {
    const [u] = unfinished;
    parts.push(`Bag ${u.code} isn't finished yet (${u.done} of ${u.total} done)`);
  } else if (unfinished.length > 1) {
    parts.push(`Bags ${andList(unfinished.map((u) => `${u.code} (${u.done} of ${u.total} done)`))} aren't finished yet`);
  }
  if (looseCards.length) {
    parts.push(looseCards.length === 1 ? "1 card of this order isn't in a bag yet" : `${looseCards.length} cards of this order aren't in a bag yet`);
  }
  const them = unfinished.length + looseCards.length > 1 ? "them" : "it";
  return {
    status: 409,
    body: {
      error: `${parts.join(", and ")}, so one label for the whole order would leave ${them} behind. Buy each finished bag's label in its row under Return to Customer, or tick the finished bags under Ship together.`,
      unfinishedBags: unfinished.map((u) => u.code),
    },
  };
}

type Claim =
  | { kind: "claimed"; row: OrderClaimRow | null }
  | { kind: "recover"; row: OrderClaimRow; label: BoughtLabel }
  | { kind: "refused"; answer: RouteAnswer };

const refused = (status: number, body: Record<string, unknown>): Claim => ({ kind: "refused", answer: { status, body } });

/** Claim the order for its whole-order label, or say why not (or which bought label to save instead). */
async function claimOrder(admin: SupabaseClient, order: Order, opts: { retryStaleClaim: boolean; port: ShippoPort; now: () => Date; by: string | null }): Promise<Claim> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin.from("bag_shipments")
      .insert({ bag_id: null, order_id: order.id, status: "claimed", claimed_at: opts.now().toISOString(), created_by: opts.by })
      .select(SHIPMENT_COLUMNS)
      .single();
    if (!error && data) return { kind: "claimed", row: data as OrderClaimRow };
    // Before the migration: buy exactly as before, without a claim (only the bag flow says "not set up yet")
    if (isMissingShipmentsTable(error)) {
      console.warn("[restoration return-label] bag_shipments isn't in the database (20261125_bag_shipments.sql not applied): buying without the order claim, as before.");
      return { kind: "claimed", row: null };
    }
    if (error?.code !== "23505") {
      return refused(500, { error: `Couldn't start the purchase (${error?.message ?? "no row"}). Nothing was bought.` });
    }

    // Another tap holds the order
    const held = await readOrderClaim(admin, order.id);
    if (held.error) return refused(500, { error: `Couldn't check the purchase in progress (${held.error}). Nothing was bought.` });
    if (!held.row) continue; // released meanwhile: claim again
    const row = held.row;
    const kept = boughtOnClaim(row);
    if (kept) return { kind: "recover", row, label: kept };
    if (opts.now().getTime() - Date.parse(row.claimed_at) < CLAIM_STALE_MS) return refused(409, { error: IN_PROGRESS, inProgress: true });

    // Never finished: Shippo's history says whether it bought a label
    const lookup = await findLabelByMetadata(opts.port, orderMetadata(order), row.claimed_at);
    if (lookup.kind === "found") return { kind: "recover", row, label: lookup.label };
    if (lookup.kind === "pending") return refused(409, { error: "Shippo is still making this order's label. Wait a minute, then reload.", inProgress: true });
    if (lookup.kind === "unknown" && !opts.retryStaleClaim) {
      return refused(409, {
        error: `A label purchase for this order started at ${atTime(row.claimed_at)} and never finished, so it may or may not have been bought (${lookup.error}). Check Shippo's label history first; if this order has no label there, buy again.`,
        staleClaim: true,
        claimedAt: row.claimed_at,
      });
    }
    const released = await releaseClaim(admin, row,
      lookup.kind === "none" ? "Never finished; Shippo had no label for it, released to buy again." : "Never finished; released by staff to buy again.");
    if (!released.ok) return refused(500, { error: `Couldn't release the unfinished purchase (${released.error}). Nothing was bought.` });
  }
  return refused(409, { error: IN_PROGRESS, inProgress: true });
}

const CURRENT_RECORD = ["purchased", "shipped", "delivered"];

/**
 * The order page's label is on the order: the claim becomes that label's
 * record ('shipped': this label ships the order), so the order page lists it
 * with who bought it. An older current record in the way (a label cleared
 * by hand) is set aside first. If the record can't be kept, the claim is
 * deleted (else marked failed) so it never holds the order.
 */
async function endClaim(admin: SupabaseClient, row: OrderClaimRow | null, label: BoughtLabel, opts: { by: string | null; insuranceCents: number | null; now: () => Date }) {
  if (!row) return;
  const at = opts.now().toISOString();
  const record = () => admin.from("bag_shipments").update({
    status: "shipped", ...labelColumns(label), insurance_cents: opts.insuranceCents, purchased_at: at, shipped_at: at,
    created_by: row.created_by ?? opts.by, error: null,
  }).eq("id", row.id).eq("status", "claimed").select("id");
  let kept = await record();
  if (kept.error?.code === "23505") {
    const { error: asideErr } = await admin.from("bag_shipments")
      .update({ status: "replaced", replaced_at: at, replaced_by: opts.by, replaced_reason: "other", replaced_note: "A newer label was bought on the order page." })
      .eq("order_id", row.order_id).is("bag_id", null).in("status", CURRENT_RECORD);
    if (!asideErr) kept = await record();
  }
  if (!kept.error && (kept.data?.length ?? 0) > 0) return;
  if (kept.error) console.error("[restoration return-label] label record not kept:", kept.error.message);
  const { error } = await admin.from("bag_shipments").delete().eq("id", row.id).eq("status", "claimed");
  if (!error) return;
  // Can't delete: at least stop it holding the order
  const { error: e2 } = await admin.from("bag_shipments")
    .update({ status: "failed", error: appendNote(row.error, "Done: the label is saved on the order.") }).eq("id", row.id).eq("status", "claimed");
  if (e2) console.error("[restoration return-label] order claim not cleared:", e2.message);
}

type OrderLabelOrder = Order & {
  tracking_number?: string | null;
  outbound_tracking_number?: string | null;
  outbound_carrier?: string | null;
  outbound_service_level?: string | null;
  outbound_tracking_url?: string | null;
};

/**
 * The whole-order label `labelUrl` set aside for another one: its record
 * becomes 'replaced' with the reason, or (a label bought before these
 * records, on either site) a 'replaced' history row is written from the
 * order's return_* fields. Then the order's label fields leave it and a
 * Shipped Back / Delivered order is back to Completed (reopenAfterReplace),
 * with a staff-only line. Returns the replaced row (the new label's replaces_id).
 */
async function setAsideOrderLabel(
  admin: SupabaseClient,
  order: OrderLabelOrder,
  replace: { reason: ReplaceReason; note: string | null },
  opts: { by: string | null; now: () => Date },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const labelUrl = order.return_label_url as string;
  const at = opts.now().toISOString();
  const aside = { status: "replaced", replaced_at: at, replaced_by: opts.by, replaced_reason: replace.reason, replaced_note: replace.note };
  const { data, error } = await admin.from("bag_shipments").select(SHIPMENT_COLUMNS)
    .eq("order_id", order.id).is("bag_id", null).eq("label_url", labelUrl);
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []) as OrderClaimRow[];
  const current = rows.find((r) => CURRENT_RECORD.includes(r.status));
  let row: OrderClaimRow | null = rows.find((r) => r.status === "replaced") ?? null;
  if (current) {
    const { data: marked, error: markErr } = await admin.from("bag_shipments").update(aside).eq("id", current.id).eq("status", current.status).select(SHIPMENT_COLUMNS);
    if (markErr) return { ok: false, error: markErr.message };
    row = ((marked ?? []) as OrderClaimRow[])[0] ?? row;
  } else if (!row) {
    // Bought before these records (the old site, or before this update): its history row, from the order
    const { data: made, error: insErr } = await admin.from("bag_shipments").insert({
      bag_id: null, order_id: order.id, label_url: labelUrl,
      tracking_number: order.outbound_tracking_number ?? order.tracking_number ?? null, tracking_url: order.outbound_tracking_url ?? null,
      carrier: order.outbound_carrier ?? null, service: order.outbound_service_level ?? null, claimed_at: at, ...aside,
    }).select(SHIPMENT_COLUMNS).single();
    if (insErr || !made) return { ok: false, error: insErr?.message ?? "no row" };
    row = made as OrderClaimRow;
  }
  if (!row) return { ok: false, error: "the earlier label's record changed meanwhile" };

  const reopened = await reopenAfterReplace(admin, order.id, row, null);
  const was = [[row.carrier, row.service].filter(Boolean).join(" "), row.tracking_number ? `tracking ${row.tracking_number}` : ""].filter(Boolean).join(", ");
  const { error: eventErr } = await admin.from("order_events").insert({
    order_id: order.id,
    event_type: "return_label_replaced",
    created_by: opts.by,
    description: `Return label set aside for another one (${replaceReasonText(replace.reason, replace.note)}) by ${opts.by ?? "staff"}.${was ? ` Earlier label: ${was}.` : ""}${reopened.ok && reopened.to !== reopened.from ? " The order is back to Completed until it ships again." : ""}`,
    is_customer_visible: false,
    metadata: {
      shipment_id: row.id, reason: replace.reason, note: replace.note, by: opts.by, label_url: labelUrl,
      ...(reopened.ok ? { order_status_from: reopened.from, order_status_to: reopened.to } : {}),
    },
  });
  if (eventErr) console.error("[restoration return-label] replacement not logged:", eventErr.message);
  if (!reopened.ok) return { ok: false, error: `the order couldn't be updated (${reopened.error})` };
  return { ok: true, id: row.id };
}

/** The newest whole-order label set aside with no current record after it: the label a new purchase replaces. */
async function pendingOrderReplacement(admin: SupabaseClient, orderId: string): Promise<string | null> {
  const { data, error } = await admin.from("bag_shipments").select("id, status, replaced_at")
    .eq("order_id", orderId).is("bag_id", null).in("status", ["replaced", ...CURRENT_RECORD]).order("claimed_at", { ascending: false }).limit(5);
  if (error || !data?.length) return null;
  const rows = data as { id: string; status: string; replaced_at: string | null }[];
  if (rows.some((r) => CURRENT_RECORD.includes(r.status))) return null;
  return rows.find((r) => r.status === "replaced")?.id ?? null;
}

/**
 * Save the label on the order exactly as the route always has (shipped
 * back, the event, the customer's shipped email, the completion notes once),
 * then end the claim. A label that can't be saved stays on the claim, so the
 * next tap saves it instead of buying another.
 */
async function saveOnOrder(
  admin: SupabaseClient,
  order: Order,
  label: BoughtLabel,
  claim: OrderClaimRow | null,
  opts: { by: string | null; insuranceCents: number | null; now: () => Date },
): Promise<RouteAnswer> {
  const id = order.id;
  const { labelUrl, trackingNumber, trackingUrl, carrier: rateCarrier } = label;
  const carrier = { provider: rateCarrier.provider, service: rateCarrier.service };

  const labelFields = {
    return_label_url: labelUrl,
    tracking_number: trackingNumber ?? null,
    status: "shipped_back",
  };
  // The carrier goes with the label (and the tracking number it belongs to),
  // so tracking is looked up with the right one, not always USPS
  let { error: saveErr } = await admin
    .from("orders")
    .update({
      ...labelFields,
      outbound_tracking_number: trackingNumber ?? null,
      outbound_carrier: carrier.provider,
      outbound_service_level: carrier.service,
      outbound_tracking_url: trackingUrl,
    })
    .eq("id", id);
  if (saveErr) {
    console.error("[restoration return-label] saving with carrier failed, retrying without:", saveErr.message);
    ({ error: saveErr } = await admin.from("orders").update(labelFields).eq("id", id));
  }
  if (saveErr) {
    console.error("[restoration return-label] label bought but not saved:", saveErr.message, labelUrl);
    if (claim) await keepUnsavedLabel(admin, claim.id, label, null);
    return { status: 500, body: { error: `The label was bought but couldn't be saved on the order (${saveErr.message}). Don't buy another: open it here and keep the link: ${labelUrl}` } };
  }

  await admin.from("order_events").insert({
    order_id: id,
    event_type: "status_updated",
    description: trackingNumber
      ? `Return label purchased — marked Shipped Back. Tracking: ${trackingNumber}`
      : "Return label purchased — marked Shipped Back.",
    is_customer_visible: true,
    created_by: opts.by,
  });

  if (order.customer_email && trackingNumber) {
    await sendReturnShippedEmail(order, { trackingNumber, trackingUrl });
  }

  // Shipping it back means the work is done: the customer gets the restoration notes (once)
  const notesEmailed = DONE_STATUSES.includes(order.status as string) ? null : await emailCompletionNotesOnce(admin, id, { by: opts.by });

  await endClaim(admin, claim, label, opts);
  return { status: 200, body: { labelUrl, trackingNumber, ...(notesEmailed ? { notesEmailed } : {}) } };
}

export async function buyOrderReturnLabel(
  admin: SupabaseClient,
  input: { orderId: string; body: Record<string, unknown>; by?: string | null },
  deps: Deps = {},
): Promise<RouteAnswer> {
  const id = input.orderId;
  const port = deps.shippo ?? liveShippo;
  const now = () => deps.now?.() ?? new Date();
  const by = input.by ?? null;

  const { data } = await admin.from("orders").select("*").eq("id", id).single();
  const order = data as OrderLabelOrder | null;
  if (!order) return { status: 404, body: { error: "Order not found" } };
  // Picked up in Ridgewood (orders.return_method 'pickup', lib/pickup.ts): never a return label
  if (isPickupOrder(order as unknown as { return_method?: string | null })) return { status: 409, body: { error: PICKUP_NO_LABEL } };

  // "Buy another return label": why, and which label the page showed
  let replace: { reason: ReplaceReason; note: string | null; labelUrl: string } | null = null;
  if (input.body.replace !== undefined && input.body.replace !== null) {
    const parsed = parseReplace(input.body.replace, "labelUrl");
    if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
    replace = { reason: parsed.reason, note: parsed.note, labelUrl: parsed.target };
  }

  // A label already: answered, never a second one (a double tap) unless another
  // one was asked for, for THIS label (else another tap bought it already)
  if (order.return_label_url && (!replace || order.return_label_url !== replace.labelUrl)) {
    return { status: 200, body: { labelUrl: order.return_label_url, ...(replace ? { existing: true } : {}) } };
  }

  const { rateObjectId, insuranceDeclaredValueCents: adminInsuranceCents } = input.body;
  if (!rateObjectId) return { status: 400, body: { error: "Missing rateObjectId" } };
  if (deps.preview ?? PREVIEW_MODE) return { status: 503, body: { error: PREVIEW_MESSAGE } };
  const replacing = !!replace && !!order.return_label_url;
  if (replacing) {
    const block = replaceStatusBlock(order.status);
    if (block) return { status: 409, body: { error: block } };
    // A bag's label (the order's first bag label is mirrored here) is replaced from that bag
    const { data: owned, error: ownErr } = await admin.from("bag_shipments").select("bag_id")
      .eq("order_id", id).eq("label_url", order.return_label_url as string).not("bag_id", "is", null).limit(1);
    if (ownErr && !isMissingShipmentsTable(ownErr)) return { status: 500, body: { error: `Couldn't check whose label this is (${ownErr.message}). Nothing was bought.` } };
    if (!ownErr && owned?.length) {
      return { status: 409, body: { error: "This label is one bag's: buy another one from that bag's row under Return to Customer (or its packing page)." } };
    }
  } else {
    // A first label while a bag of a multi-bag order isn't finished would mark the order
    // Shipped Back with that tier still here (CD-2383): refused before the claim, nothing bought
    // (not when an earlier tap bought a label it couldn't save: that one is saved below, nothing new bought)
    const pending = await readOrderClaim(admin, id);
    const unfinished = pending.row && boughtOnClaim(pending.row) ? null : await unfinishedBagsBlock(admin, order);
    if (unfinished) return unfinished;
  }

  // Claim the order first: a double tap buys one label
  const claimed = await claimOrder(admin, order, { retryStaleClaim: input.body.retryStaleClaim === true, port, now, by });
  if (claimed.kind === "refused") return claimed.answer;
  // A purchase that never finished bought this label: save it, buy nothing new
  if (claimed.kind === "recover") return saveOnOrder(admin, order, claimed.label, claimed.row, { by, insuranceCents: claimed.row.insurance_cents, now });
  const claim = claimed.row;

  if (replacing && claim) {
    // After our claim: still the label the page showed? Then set it aside
    const { data: fresh, error: freshErr } = await admin.from("orders").select("*").eq("id", id).maybeSingle();
    if (freshErr || !fresh) {
      await dropClaim(admin, claim, "Released: the order couldn't be read again.");
      return { status: 500, body: { error: `Couldn't read the order again (${freshErr?.message ?? "not found"}). Nothing was bought.` } };
    }
    const now2 = fresh as OrderLabelOrder;
    if (now2.return_label_url && now2.return_label_url !== replace!.labelUrl) {
      await dropClaim(admin, claim, "Released: the order's label changed meanwhile.");
      return { status: 200, body: { labelUrl: now2.return_label_url, existing: true } };
    }
    if (now2.return_label_url) {
      // A bag the order's label didn't take has its own label now: that label is only the other
      // bags' package, and setting it aside would leave them unshipped. Checked before anything changes
      const first = await bagLabelsLive(admin, id);
      if (first.error || first.live) {
        await dropClaim(admin, claim, first.error ? "Released: the bag labels couldn't be checked." : "Released: a bag has its own label.");
        return first.error
          ? { status: 500, body: { error: `Couldn't check this order's bag labels (${first.error}). Nothing was bought.` } }
          : { status: 409, body: { error: "A bag of this order has its own return label, so the order's label isn't replaced from here. Nothing was bought or changed." } };
      }
      const aside = await setAsideOrderLabel(admin, now2, replace!, { by, now });
      if (!aside.ok) {
        await dropClaim(admin, claim, `Released: the earlier label couldn't be set aside (${aside.error}).`);
        return { status: 500, body: { error: `Couldn't set the earlier label aside (${aside.error}). Nothing was bought.` } };
      }
      Object.assign(order, { return_label_url: null, status: (await admin.from("orders").select("status").eq("id", id).maybeSingle()).data?.status ?? order.status });
      await admin.from("bag_shipments").update({ replaces_id: aside.id }).eq("id", claim.id);
    }
  } else if (claim) {
    // A label set aside earlier whose new one wasn't bought then: this is it
    const pending = await pendingOrderReplacement(admin, id);
    if (pending) await admin.from("bag_shipments").update({ replaces_id: pending }).eq("id", claim.id);
  }

  // A bag of this order is getting its own label on the packing page (ship
  // each bag when done): a whole-order label now would be a second one.
  // Checked after our claim (the bag route checks for ours after its own)
  const bags = await bagLabelsLive(admin, id);
  if (bags.error || bags.live) {
    if (claim) await dropClaim(admin, claim, bags.error ? "Released: the bag labels couldn't be checked." : "Released: a bag label is live.");
    return bags.error
      ? { status: 500, body: { error: `Couldn't check this order's bag labels (${bags.error}). Nothing was bought.` } }
      : { status: 409, body: { error: "A return label for one of this order's bags is being bought on the packing page. Reload to see it; each bag ships with its own label." } };
  }

  // The customer's paid return insurance (round trip, or return only) is the floor:
  // an admin amount can raise it, never lower it
  const insuranceCents = returnInsuranceCents(paidReturnInsuranceCents(order), adminInsuranceCents);

  // International: a fresh shipment+transaction with customs; domestic: the
  // chosen rate with the insurance (lib/intake/shipping/bag-label.ts). The
  // metadata finds this label in Shippo's history if the answer is lost
  const bought = await purchaseReturnLabel({
    order, rateObjectId: String(rateObjectId), insuranceCents, customsCards: () => readCards(admin, id), metadata: orderMetadata(order),
  }, port);
  if (!bought.ok) {
    if (claim) {
      if (bought.definite) {
        // Shippo said no: nothing was bought, tapping again retries
        const released = await releaseClaim(admin, claim, bought.error.slice(0, 1000));
        if (!released.ok) console.error("[restoration return-label] claim not released:", released.error);
      } else {
        // No clear answer: keep the claim, so the next tap checks Shippo before buying
        const { error } = await admin.from("bag_shipments")
          .update({ error: appendNote(claim.error, bought.error.slice(0, 1000)) }).eq("id", claim.id).eq("status", "claimed");
        if (error) console.error("[restoration return-label] claim note not saved:", error.message);
        return { status: bought.status, body: { error: `${bought.error} Shippo didn't answer clearly, so a label may or may not have been bought: tap again in a few minutes and it is checked in Shippo first.` } };
      }
    }
    return { status: bought.status, body: { error: bought.error } };
  }
  return saveOnOrder(admin, order, bought, claim, { by, insuranceCents: !bought.international && insuranceCents > 0 ? insuranceCents : null, now });
}
