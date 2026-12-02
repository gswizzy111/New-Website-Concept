import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { businessAddress } from "@/lib/shippo";
import { siteUrl } from "@/lib/site-url";
import { sendExtraLabelEmail } from "@/lib/inbound-labels/email";
import { restShippo, type ShippoApi } from "@/lib/inbound-labels/shippo-rest";
import {
  INBOUND_LABEL_COLUMNS, LABEL_ORDER_COLUMNS, NOT_SET_UP_TEXT,
  canClearClaim, cleanNote, cleanRequestId, extraLabelPath, inboundInsuranceCents, inboundShipmentBody,
  isMissingInboundLabels, isStale, labelRefusal, labelTransactionBody, paidInboundService, pickInboundRate,
  purchasedEventText, rateCents, rateService, shippoProblem,
  type InboundLabelRow, type LabelOrder, type ShippoRate,
} from "@/lib/inbound-labels/rules";

/**
 * Buying extra inbound labels (server only). The route is
 * app/api/admin/orders/[id]/inbound-labels/route.ts; the rules are in
 * rules.ts. Every expected problem is a result, never a throw.
 */

type Admin = SupabaseClient;

export type { ShippoApi };

export type LabelEmail = (p: { orderNumber: string; customerName: string | null; customerEmail: string; labelLink: string; trackingNumber: string | null }) => Promise<string | null>;

export type BuyDeps = { shippo?: ShippoApi; sendEmail?: LabelEmail; shop?: typeof businessAddress; now?: () => number };

export type Refusal = { ok: false; status: number; error: string; notSetUp?: true; inProgress?: { id: string; createdAt: string; createdBy: string | null; canClear: boolean } };

export type BuyResult =
  | { ok: true; label: InboundLabelRow; number: number; repeated: boolean; emailed: boolean; emailError: string | null; saveError: string | null }
  | Refusal;

/** The label's number on the order (1 = the order's own first label; only labels that were bought count). */
async function labelNumber(admin: Admin, order: Pick<LabelOrder, "id" | "shipping_label_url">, row: InboundLabelRow): Promise<number> {
  const { data } = await admin.from("inbound_labels").select("id, created_at").eq("order_id", order.id).in("status", ["purchased", "voided"]).limit(200);
  const earlier = ((data ?? []) as { id: string; created_at: string }[])
    .filter((r) => r.id !== row.id && (r.created_at < row.created_at || (r.created_at === row.created_at && r.id < row.id))).length;
  return earlier + 1 + (order.shipping_label_url ? 1 : 0);
}

/** A staff-only history line; `by` is the admin who did it (order_events.created_by). */
async function event(admin: Admin, orderId: string, eventType: string, description: string, by: string | null) {
  const { error } = await admin.from("order_events").insert({ order_id: orderId, event_type: eventType, description, is_customer_visible: false, created_by: by });
  if (error) console.error(`[inbound-labels] ${eventType} event not saved (order ${orderId}):`, error.message);
}

/** What a repeat of a tap gets: its label when bought, else why not. */
function repeatedTap(row: InboundLabelRow, now: number): Refusal | null {
  if (row.status === "purchased") return null;
  if (row.status === "claimed") {
    return {
      ok: false, status: 409,
      error: canClearClaim(row, now)
        ? `This label's purchase never finished${row.error ? ` (${row.error})` : ""}. Check Shippo for it before buying another.`
        : "This label is still being bought. Wait a moment, then refresh the page.",
      inProgress: { id: row.id, createdAt: row.created_at, createdBy: row.created_by, canClear: canClearClaim(row, now) },
    };
  }
  return { ok: false, status: 409, error: `That try didn't buy a label: ${row.error ?? row.status}. Tap the button again to try once more.` };
}

/**
 * Buys one more label for the customer to send cards in: from the customer's
 * address on the order to the shop, with the service the customer paid for
 * when Shippo offers it (else the cheapest USPS rate) and the first label's
 * insurance and signature confirmation. Claims the row first (a double tap,
 * or two phones at once, never buy two), saves it, logs a staff-only order
 * event and emails the label to the customer. Never touches the order's own
 * label columns or its status.
 */
export async function buyExtraInboundLabel(
  admin: Admin,
  input: { orderId: string; requestId: unknown; note?: unknown; by: string | null },
  deps: BuyDeps = {},
): Promise<BuyResult> {
  const shippo = deps.shippo ?? restShippo;
  const sendEmail = deps.sendEmail ?? sendExtraLabelEmail;
  const shop = deps.shop ?? businessAddress;
  const now = deps.now ?? Date.now;

  const requestId = cleanRequestId(input.requestId);
  if (!requestId) return { ok: false, status: 400, error: "Missing or bad request id. Reload the page and try again." };
  const note = cleanNote(input.note);
  if (note === false) return { ok: false, status: 400, error: "Keep the note to 120 characters or fewer." };

  const { data: orderData, error: orderError } = await admin.from("orders").select(LABEL_ORDER_COLUMNS).eq("id", input.orderId).maybeSingle();
  if (orderError) return { ok: false, status: 500, error: `The order couldn't be read: ${orderError.message}` };
  if (!orderData) return { ok: false, status: 404, error: "Order not found." };
  const order = orderData as unknown as LabelOrder;

  // The same tap again: its label, or why it has none (read before any refusal, so a repeat of a bought label still gets it)
  const { data: sameTap, error: sameTapError } = await admin.from("inbound_labels").select(INBOUND_LABEL_COLUMNS)
    .eq("order_id", order.id).eq("request_id", requestId).maybeSingle();
  if (sameTapError) {
    if (isMissingInboundLabels(sameTapError)) return { ok: false, status: 503, error: NOT_SET_UP_TEXT, notSetUp: true };
    return { ok: false, status: 500, error: `The labels history couldn't be read: ${sameTapError.message}` };
  }
  if (sameTap) return finishRepeat(admin, order, sameTap as InboundLabelRow, now());

  const refusal = labelRefusal(order);
  if (refusal) return { ok: false, status: 400, error: refusal };
  if (!shop.street1 || !shop.city || !shop.zip) {
    return { ok: false, status: 500, error: "The shop's shipping address isn't set (BUSINESS_SHIPPING_* settings), so no label can be made." };
  }

  // ── Claim ──────────────────────────────────────────────────────────────
  const { data: claimed, error: claimError } = await admin.from("inbound_labels")
    .insert({ order_id: order.id, request_id: requestId, status: "claimed", note, created_by: input.by })
    .select(INBOUND_LABEL_COLUMNS).single();
  if (claimError) {
    if (isMissingInboundLabels(claimError)) return { ok: false, status: 503, error: NOT_SET_UP_TEXT, notSetUp: true };
    if (claimError.code === "23505") return claimTaken(admin, order, requestId, now());
    return { ok: false, status: 500, error: `The label couldn't be claimed, so nothing was bought: ${claimError.message}` };
  }
  const claim = claimed as InboundLabelRow;

  // Nothing bought yet: a failure from here to the purchase lets the claim go
  const fail = async (status: number, error: string): Promise<Refusal> => {
    const { error: saveError } = await admin.from("inbound_labels").update({ status: "failed", error: error.slice(0, 500) }).eq("id", claim.id).eq("status", "claimed");
    if (saveError) console.error("[inbound-labels] failed claim not released:", claim.id, saveError.message);
    await event(admin, order.id, "label_failed", `Another inbound label could not be bought${input.by ? ` (tried by ${input.by})` : ""}: ${error.slice(0, 300)}. Nothing was charged.`, input.by);
    return { ok: false, status, error };
  };

  // ── Rates ──────────────────────────────────────────────────────────────
  let shipment: Record<string, unknown>;
  try {
    shipment = await shippo.createShipment(inboundShipmentBody(order, shop));
  } catch (e) {
    return fail(502, `Shippo couldn't quote the label: ${e instanceof Error ? e.message : String(e)}`);
  }
  const rates = (Array.isArray(shipment.rates) ? shipment.rates : []) as ShippoRate[];
  const pick = pickInboundRate(rates, paidInboundService(order));
  if (!pick) return fail(502, `Shippo offered no rate for this address: ${shippoProblem(shipment, "no rates returned")}`);

  const insuranceCents = inboundInsuranceCents(order);
  const signature = order.add_signature_confirmation === true;
  const quoted = {
    shippo_shipment_id: typeof shipment.object_id === "string" ? shipment.object_id : null,
    shippo_rate_id: pick.rate.object_id,
    carrier: pick.rate.provider ?? null,
    service: rateService(pick.rate) || null,
    cost_cents: rateCents(pick.rate),
    insurance_cents: insuranceCents,
    signature,
  };
  // Saved before buying, so a purchase that's cut off still says what it was buying
  const { error: quoteError } = await admin.from("inbound_labels").update(quoted).eq("id", claim.id);
  if (quoteError) return fail(500, `The label's details couldn't be saved, so nothing was bought: ${quoteError.message}`);

  // ── Buy ────────────────────────────────────────────────────────────────
  let tx: Record<string, unknown>;
  try {
    tx = await shippo.createTransaction(labelTransactionBody(pick.rate.object_id, {
      insuranceCents, signature, metadata: `Order ${order.order_number} inbound label ${claim.id}`,
    }));
  } catch (e) {
    // Shippo may have bought it: the claim stays, with the reason, until staff check Shippo
    const why = `Shippo didn't answer (${e instanceof Error ? e.message : String(e)}), so it isn't known whether the label was bought`;
    await admin.from("inbound_labels").update({ error: why.slice(0, 500) }).eq("id", claim.id);
    return {
      ok: false, status: 502,
      error: `${why}. Check Shippo's transactions for order ${order.order_number} before buying another.`,
      inProgress: { id: claim.id, createdAt: claim.created_at, createdBy: claim.created_by, canClear: true },
    };
  }
  if (tx.status !== "SUCCESS" || typeof tx.label_url !== "string" || !tx.label_url) {
    // Shippo still working on it, or its server failing mid-request: the label may exist
    const httpStatus = Number(tx.http_status ?? 0);
    if (tx.status === "QUEUED" || tx.status === "WAITING" || (!tx.status && httpStatus >= 500)) {
      const why = tx.status
        ? `Shippo is still making the label (status ${String(tx.status)})`
        : `Shippo answered with an error (HTTP ${httpStatus}), so it isn't known whether the label was bought`;
      await admin.from("inbound_labels").update({ error: why, shippo_transaction_id: typeof tx.object_id === "string" ? tx.object_id : null }).eq("id", claim.id);
      return {
        ok: false, status: 502,
        error: `${why}. Check Shippo's transactions for order ${order.order_number} before buying another.`,
        inProgress: { id: claim.id, createdAt: claim.created_at, createdBy: claim.created_by, canClear: true },
      };
    }
    return fail(502, `Shippo refused the label: ${shippoProblem(tx, `status ${String(tx.status ?? "unknown")}`)}`);
  }

  // ── Save ───────────────────────────────────────────────────────────────
  const labelUrl = tx.label_url;
  const trackingNumber = typeof tx.tracking_number === "string" && tx.tracking_number.trim() ? tx.tracking_number.trim() : null;
  const bought = {
    ...quoted,
    status: "purchased" as const,
    label_url: labelUrl,
    tracking_number: trackingNumber,
    tracking_url: typeof tx.tracking_url_provider === "string" && tx.tracking_url_provider ? tx.tracking_url_provider : null,
    shippo_transaction_id: typeof tx.object_id === "string" ? tx.object_id : null,
    purchased_at: new Date(now()).toISOString(),
    error: null,
  };
  // The truth wins, whatever the row says now (staff may have cleared it meanwhile)
  const { data: savedRows, error: saveErr } = await admin.from("inbound_labels").update(bought).eq("id", claim.id).select(INBOUND_LABEL_COLUMNS);
  const saved = (savedRows?.[0] as InboundLabelRow | undefined) ?? null;
  const saveError = saveErr ? saveErr.message : saved ? null : "the label's row is gone";
  const label: InboundLabelRow = saved ?? { ...claim, ...bought };
  const number = await labelNumber(admin, order, label);

  await event(admin, order.id, "inbound_label_purchased", purchasedEventText({
    number, by: input.by, note, carrier: bought.carrier, service: bought.service, costCents: bought.cost_cents, trackingNumber,
  }) + (saveError ? ` NOT SAVED (${saveError}): label ${labelUrl}` : ""), input.by);

  // ── Email ──────────────────────────────────────────────────────────────
  // The permanent link re-signs the label when Shippo's link expires; without a saved row, Shippo's own link
  const labelLink = saveError ? labelUrl : `${siteUrl()}${extraLabelPath(claim.id)}`;
  const { emailed, emailError } = await emailLabel(admin, order, claim.id, labelLink, trackingNumber, sendEmail, now, input.by);

  return {
    ok: true, label: { ...label, ...(emailed ? { emailed_at: new Date(now()).toISOString(), email_error: null } : { email_error: emailError }) },
    number, repeated: false, emailed, emailError,
    saveError: saveError ? `The label was bought but its record couldn't be saved (${saveError}). Don't buy another: it's in the order's Activity with its link.` : null,
  };
}

async function emailLabel(admin: Admin, order: LabelOrder, labelId: string, labelLink: string, trackingNumber: string | null, sendEmail: LabelEmail, now: () => number, by: string | null) {
  let emailed = false;
  let emailError: string | null = null;
  if (order.customer_email) {
    try {
      emailError = await sendEmail({ orderNumber: order.order_number, customerName: order.customer_name, customerEmail: order.customer_email, labelLink, trackingNumber });
      emailed = !emailError;
    } catch (e) {
      emailError = e instanceof Error ? e.message : String(e);
    }
  } else {
    emailError = "No customer email on this order";
  }
  if (emailError) console.error("[inbound-labels] label email not sent:", order.order_number, emailError);
  await admin.from("inbound_labels")
    .update(emailed ? { emailed_at: new Date(now()).toISOString(), email_error: null } : { email_error: emailError?.slice(0, 500) ?? null })
    .eq("id", labelId);
  await event(admin, order.id, emailed ? "label_emailed" : "label_email_failed", emailed
    ? `Another shipping label emailed to ${order.customer_email}${by ? ` by ${by}` : ""}.`
    : `Another shipping label could not be emailed: ${emailError}`, by);
  return { emailed, emailError };
}

/** A repeat of a tap whose row exists. */
async function finishRepeat(admin: Admin, order: LabelOrder, row: InboundLabelRow, now: number): Promise<BuyResult> {
  const refused = repeatedTap(row, now);
  if (refused) return refused;
  return { ok: true, label: row, number: await labelNumber(admin, order, row), repeated: true, emailed: !!row.emailed_at, emailError: row.email_error, saveError: null };
}

/** The claim insert clashed: the same tap (raced), or another label of this order being bought now. */
async function claimTaken(admin: Admin, order: LabelOrder, requestId: string, now: number): Promise<BuyResult> {
  const { data: same } = await admin.from("inbound_labels").select(INBOUND_LABEL_COLUMNS).eq("order_id", order.id).eq("request_id", requestId).maybeSingle();
  if (same) return finishRepeat(admin, order, same as InboundLabelRow, now);
  const { data: other, error } = await admin.from("inbound_labels").select(INBOUND_LABEL_COLUMNS).eq("order_id", order.id).eq("status", "claimed").limit(1).maybeSingle();
  if (error || !other) return { ok: false, status: 409, error: "Another label for this order was being bought at the same moment. Refresh the page to see it." };
  const row = other as InboundLabelRow;
  const at = new Date(row.created_at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  const stale = canClearClaim(row, now);
  return {
    ok: false, status: 409,
    error: stale
      ? `A label purchase started at ${at}${row.created_by ? ` by ${row.created_by}` : ""} never finished${row.error ? ` (${row.error})` : ""}. Check Shippo's transactions for order ${order.order_number} before buying another; if none was bought, clear it.`
      : `Another label for this order is being bought right now (started at ${at}${row.created_by ? ` by ${row.created_by}` : ""}). Refresh in a moment.`,
    inProgress: { id: row.id, createdAt: row.created_at, createdBy: row.created_by, canClear: stale },
  };
}

/**
 * Staff checked Shippo and no label was bought for an unfinished claim:
 * mark it failed so another label can be bought. Only a claim that was cut
 * off (older than STALE_CLAIM_MS) or whose outcome is unknown.
 */
export async function clearUnfinishedClaim(
  admin: Admin,
  input: { orderId: string; labelId: string; by: string | null },
  now = Date.now(),
): Promise<{ ok: true } | Refusal> {
  const { data, error } = await admin.from("inbound_labels").select(INBOUND_LABEL_COLUMNS).eq("id", input.labelId).eq("order_id", input.orderId).maybeSingle();
  if (error) {
    if (isMissingInboundLabels(error)) return { ok: false, status: 503, error: NOT_SET_UP_TEXT, notSetUp: true };
    return { ok: false, status: 500, error: error.message };
  }
  const row = data as InboundLabelRow | null;
  if (!row) return { ok: false, status: 404, error: "That label isn't on this order." };
  if (row.status !== "claimed") return { ok: false, status: 409, error: `That label is ${row.status === "purchased" ? "bought" : row.status} already, so there's nothing to clear.` };
  if (!canClearClaim(row, now)) return { ok: false, status: 409, error: "That label is still being bought. Wait a few minutes before clearing it." };
  const why = `Cleared${input.by ? ` by ${input.by}` : ""}: no label was bought${row.error ? ` (${row.error})` : isStale(row.created_at, now) ? " (the purchase was cut off)" : ""}`;
  const { data: cleared, error: clearError } = await admin.from("inbound_labels").update({ status: "failed", error: why.slice(0, 500) })
    .eq("id", row.id).eq("status", "claimed").select("id");
  if (clearError) return { ok: false, status: 500, error: clearError.message };
  if (!cleared?.length) return { ok: false, status: 409, error: "That label changed meanwhile. Refresh the page." };
  await event(admin, input.orderId, "label_failed", `${why}. Another label can be bought now.`, input.by);
  return { ok: true };
}
