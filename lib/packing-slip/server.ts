import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { businessName } from "@/lib/resend";
import { fetchAll } from "@/lib/fetch-all";
import { loadTierNames } from "@/lib/intake/data";
import { renderLabelPdf } from "@/lib/intake/labels/pdf";
import { layoutPackingSlip, slipFileName, slipLines, slipQrData, type PackingSlip, type SlipSize } from "./layout";
import { packingSlipUrl } from "./token";
import { slipEmailBlock } from "./email-html";

/**
 * The packing slip on the server: read an order's slip, draw its PDF, and
 * what an email that tells the customer to send cards in adds (the slip
 * attached, a "Print your packing slip" button and one line). Every email
 * helper here never throws: a slip that can't be made leaves the email as it
 * was, with the link only (or nothing).
 */

type Admin = SupabaseClient;

/** An order to make the slip of: by id, else by order number (exactly as stored). */
export type SlipOrderRef = { id?: string | null; orderNumber?: string | null };

type SlipOrderRow = { id: string; order_number: string; customer_name: string | null; restoration_tier: string | null };
type SlipCard = { id: string; card_name: string | null; tier: string | null; status: string | null; created_at: string | null };

const ORDER_COLUMNS = "id, order_number, customer_name, restoration_tier";

/** The order's slip, or null when there is no such order. Throws on a failed read. */
export async function loadPackingSlip(admin: Admin, ref: SlipOrderRef): Promise<PackingSlip | null> {
  let order: SlipOrderRow | null = null;
  if (ref.id) {
    const { data, error } = await admin.from("orders").select(ORDER_COLUMNS).eq("id", ref.id).maybeSingle();
    if (error) throw new Error(error.message);
    order = data as SlipOrderRow | null;
  } else if (ref.orderNumber?.trim()) {
    const n = ref.orderNumber.trim();
    const { data, error } = await admin.from("orders").select(ORDER_COLUMNS).in("order_number", [...new Set([n, n.toUpperCase()])]).limit(2);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as SlipOrderRow[];
    order = rows.find((r) => r.order_number === n) ?? (rows.length === 1 ? rows[0] : null);
  }
  if (!order) return null;
  const orderId = order.id;
  const [cards, tierNames] = await Promise.all([
    fetchAll<SlipCard>((from, to) =>
      admin.from("cards").select("id, card_name, tier, status, created_at").eq("order_id", orderId).order("created_at").order("id").range(from, to)),
    loadTierNames(admin).catch(() => ({})),
  ]);
  const live = cards.filter((c) => c.status !== "refunded");
  return {
    shopName: businessName,
    orderNumber: String(order.order_number),
    customerName: order.customer_name,
    qrData: slipQrData(String(order.order_number)),
    lines: slipLines(cards, order.restoration_tier, tierNames),
    cardCount: live.length,
  };
}

/** The slip as a one-page PDF (letter, or 4 x 6). */
export async function packingSlipPdf(slip: PackingSlip, size: SlipSize = "letter"): Promise<Uint8Array> {
  const { bytes } = await renderLabelPdf([layoutPackingSlip(slip, size)], { title: `Packing slip ${slip.orderNumber}`, actualSize: false });
  return bytes;
}

/** A Resend attachment: the PDF as base64. */
export type SlipAttachment = { filename: string; content: string };

/** What an email adds for the slip: its HTML block (the button and the line) and the PDF to attach (null when it couldn't be made). */
export type SlipForEmail = {
  /** The block with the slip attached. */
  html: string;
  /** The same email's block if it goes without the attachment (the link alone; "" when there is no link either). */
  htmlWithout: string;
  attachment: SlipAttachment | null;
};

/**
 * The slip for an email: the link (signed, lib/packing-slip/token.ts) and the
 * PDF attachment. Never throws: a failed read or drawing gives no attachment
 * (the link still goes); no secret gives no link (the attachment still goes).
 */
export async function packingSlipForEmail(admin: Admin, ref: SlipOrderRef & { orderNumber: string }): Promise<SlipForEmail> {
  let attachment: SlipAttachment | null = null;
  let number = ref.orderNumber;
  try {
    const slip = await loadPackingSlip(admin, ref);
    if (slip) {
      number = slip.orderNumber;
      attachment = { filename: slipFileName(slip.orderNumber), content: Buffer.from(await packingSlipPdf(slip)).toString("base64") };
    }
  } catch (err) {
    console.error(`Packing slip for order ${ref.orderNumber} not made (the email goes with the link only):`, err instanceof Error ? err.message : err);
  }
  const link = packingSlipUrl(number);
  return { html: slipEmailBlock(link, !!attachment), htmlWithout: slipEmailBlock(link, false), attachment };
}

/** The parts of an email payload the slip touches (Resend's CreateEmailOptions has them). */
type Payload = { html?: string; attachments?: { filename?: string | false; content?: string | Buffer }[] };

/** The same payload without the slip's PDF: its block says only the link. */
export function withoutSlipAttachment<P extends Payload>(payload: P, slip: SlipForEmail): P {
  const html = typeof payload.html === "string" ? payload.html.replace(slip.html, slip.htmlWithout) : payload.html;
  const attachments = (payload.attachments ?? []).filter((a) => !slip.attachment || a.filename !== slip.attachment.filename || a.content !== slip.attachment.content);
  const out = { ...payload, html } as P;
  if (attachments.length) out.attachments = attachments;
  else delete out.attachments;
  return out;
}

/**
 * Sends an email that carries the slip (`send` returns Resend's error
 * message, or null when sent). When Resend refuses it with the slip
 * attached, it goes once more without the slip's PDF (the link stays), so
 * an attachment problem never stops the email. Returns the final error (or
 * null) and whether the PDF went with it.
 */
export async function sendWithSlip<P extends Payload>(
  send: (payload: P) => Promise<string | null>,
  payload: P,
  slip: SlipForEmail,
): Promise<{ error: string | null; slipAttached: boolean }> {
  const first = await send(payload);
  if (!first || !slip.attachment) return { error: first, slipAttached: !first && !!slip.attachment };
  console.error("Email with the packing slip attached was refused; sending it with the slip's link only:", first);
  const again = await send(withoutSlipAttachment(payload, slip));
  return { error: again, slipAttached: false };
}
