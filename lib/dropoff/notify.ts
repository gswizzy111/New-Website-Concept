import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { resend, fromEmail, businessName, replyToAddress } from "@/lib/resend";
import { escapeHtml } from "@/lib/card-inquiries";
import { siteUrl } from "@/lib/site-url";
import { formatCurrency } from "@/lib/utils";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { formatSlot } from "@/lib/dropoff/area";
import { smsConfigured } from "@/lib/sms/config";
import { toE164, maskPhone } from "@/lib/sms/phone";
import { sendOneOffSms } from "@/lib/sms/outbox";
import { dropoffNextSendTime, queueDropoffSms } from "@/lib/sms/dropoff-queue";
import { dropoffSmsText, pickupSmsText, type DropoffSmsKind, type PickupSmsKind } from "@/lib/sms/templates";

/**
 * Drop-off appointment messages (docs/dropoff/SPEC.md): request received (no
 * address), approved and the 30-minute reminder (both with the exact address
 * from DROPOFF_ADDRESS, never from the repo), declined (with a reschedule
 * link). Each sends an email through Resend (checking `{ error }`) and, only
 * when the customer agreed to texts, a text logged in sms_messages.
 *
 * Texts: inside texting hours a drop-off text goes at once through
 * sendOneOffSms (kind 'reply', logged in sms_messages, opt-outs always
 * checked) after this file
 * checks the consent itself (the appointment's sms_consent or a consent saved
 * with the order). Texting hours (the owner, Dec 12 2026): 9:00 AM to 8:00 PM
 * New York time, whatever the order's address. Outside them the text is held
 * in sms_messages (kind 'dropoff', lib/sms/dropoff-queue.ts) and the send job
 * sends it at the next 9:00 AM; a reminder is never held (it would arrive
 * after the slot), its text is skipped and the email still goes.
 *
 * Never throws. Each function answers what happened, with the address and
 * number used and the exact reason when something didn't go, so the admin
 * sees it (app/api/admin/dropoffs/shared.ts deliveryReport()).
 */

export type DropoffNotifyResult = {
  email: "ok" | "error";
  /** queued: handed to Telnyx now; held: saved to go at smsSendAt (texting hours); skipped: not texted (smsNote says why). */
  sms: "queued" | "held" | "skipped" | "error";
  /** The address the email went (or tried to go) to. */
  emailTo: string;
  /** Resend's own words when the email failed. */
  emailError: string | null;
  /** The number texted (E.164), when there is one we can text. */
  smsTo: string | null;
  /** Why the text was skipped or failed. */
  smsNote: string | null;
  /** When a held text goes (ISO). */
  smsSendAt: string | null;
};

type EmailOutcome = { status: DropoffNotifyResult["email"]; to: string; error: string | null };
type TextOutcome = { status: DropoffNotifyResult["sms"]; to: string | null; note: string | null; sendAt: string | null };

function combine(email: EmailOutcome, sms: TextOutcome): DropoffNotifyResult {
  return {
    email: email.status,
    sms: sms.status,
    emailTo: email.to,
    emailError: email.error,
    smsTo: sms.to,
    smsNote: sms.note,
    smsSendAt: sms.sendAt,
  };
}

/** The appointment fields these messages read (a dropoff_appointments row). */
export type DropoffNotifyAppointment = {
  id: string;
  order_id: string | null;
  kind?: "restoration" | "prep" | string;
  slot_start: string;
  status?: string;
  payment: "online" | "cash" | string;
  customer_name: string | null;
  customer_email: string;
  customer_phone?: string | null;
  sms_consent?: boolean | null;
};

type OrderFacts = {
  order_number: string | null;
  total_cents: number | null;
  payment_status: string | null;
  state: string | null;
};

const CREATED_BY = "dropoff";

async function orderFacts(orderId: string | null): Promise<OrderFacts | null> {
  if (!orderId) return null;
  try {
    const { data, error } = await createAdminClient()
      .from("orders")
      .select("order_number, total_cents, payment_status, ship_from_address")
      .eq("id", orderId)
      .maybeSingle();
    if (error || !data) {
      if (error) console.error("[dropoff notify] order lookup failed:", error.message);
      return null;
    }
    const a = data.ship_from_address as Record<string, unknown> | null;
    const state = a && typeof a === "object" && typeof a.state === "string" ? a.state : null;
    return {
      order_number: data.order_number != null ? String(data.order_number) : null,
      total_cents: typeof data.total_cents === "number" ? data.total_cents : null,
      payment_status: (data.payment_status as string | null) ?? null,
      state,
    };
  } catch (err) {
    console.error("[dropoff notify] order lookup failed:", err);
    return null;
  }
}

/** Consent as order texts are gated: the box at checkout, or a consent saved with the order. */
async function hasTextConsent(appt: DropoffNotifyAppointment, phone: string): Promise<boolean> {
  if (appt.sms_consent === true) return true;
  if (!appt.order_id) return false;
  try {
    const { data, error } = await createAdminClient()
      .from("sms_consents")
      .select("phone_e164")
      .eq("order_id", appt.order_id)
      .order("created_at", { ascending: false })
      .limit(1);
    if (error) return false;
    return data?.[0]?.phone_e164 === phone;
  } catch {
    return false;
  }
}

async function sendText(
  appt: DropoffNotifyAppointment,
  _order: OrderFacts | null,
  kind: DropoffSmsKind | PickupSmsKind,
  text: string,
  opts: { mustSendBefore?: Date } = {},
): Promise<TextOutcome> {
  const out = (status: TextOutcome["status"], to: string | null, note: string | null, sendAt: string | null = null): TextOutcome => ({ status, to, note, sendAt });
  let to: string | null = null;
  try {
    const raw = (appt.customer_phone ?? "").trim();
    if (!raw) return out("skipped", null, "No phone number on this appointment.");
    to = toE164(raw);
    if (!to) return out("skipped", null, `${raw} isn't a US or Canada mobile number we can text.`);
    if (PREVIEW_MODE) return out("skipped", to, "Preview mode never sends texts.");
    if (!smsConfigured()) return out("skipped", to, "Texts aren't set up: TELNYX_API_KEY and TELNYX_FROM_NUMBER (+1XXXXXXXXXX) must be set in Netlify.");
    if (!(await hasTextConsent(appt, to))) return out("skipped", to, "No text consent saved for this number.");
    const now = new Date();
    if (opts.mustSendBefore && now >= opts.mustSendBefore) return out("skipped", to, "The appointment time has passed.");
    // Texting hours: 9 AM to 8 PM Eastern. Outside them the text waits in the
    // queue for the next 9 AM; a reminder can't wait (it would come after the slot)
    const next = dropoffNextSendTime(now);
    if (next) {
      if (opts.mustSendBefore) return out("skipped", to, "Outside texting hours (9 AM to 8 PM Eastern).");
      const q = await queueDropoffSms({
        to,
        text,
        sendAfter: next,
        orderId: appt.order_id,
        appointmentId: appt.id || null,
        createdBy: `${CREATED_BY}:${kind}`,
      });
      if (q.ok) return out("held", to, null, next.toISOString());
      if (/opted out/i.test(q.error)) return out("skipped", to, q.error);
      console.error(`[dropoff notify] ${kind} text to ${maskPhone(to)} not queued: ${q.error}`);
      return out("error", to, q.error);
    }
    const r = await sendOneOffSms({ to, text, kind: "reply", orderId: appt.order_id, createdBy: CREATED_BY, allowWithoutConsent: true });
    if (r.ok) return out("queued", to, null);
    // Opted out (STOP) is logged as skipped by sendOneOffSms
    if (/opted out/i.test(r.error ?? "")) return out("skipped", to, r.error);
    console.error(`[dropoff notify] ${kind} text to ${maskPhone(to)} failed: ${r.error}`);
    return out("error", to, r.error ?? "Telnyx refused the text.");
  } catch (err) {
    console.error(`[dropoff notify] ${kind} text failed:`, err);
    return out("error", to, err instanceof Error ? err.message : String(err));
  }
}

async function sendEmail(to: string, subject: string, html: string, what: string): Promise<EmailOutcome> {
  const address = (to ?? "").trim();
  if (!address) return { status: "error", to: "", error: "No email address on this appointment." };
  if (!process.env.RESEND_API_KEY?.trim()) return { status: "error", to: address, error: "RESEND_API_KEY isn't set in Netlify, so no email can go out." };
  try {
    const { error } = await resend.emails.send({ from: fromEmail, to: address, subject, html });
    if (error) {
      console.error(`[dropoff notify] ${what} email: Resend refused it:`, error.message);
      return { status: "error", to: address, error: `Resend refused it: ${error.message}` };
    }
    return { status: "ok", to: address, error: null };
  } catch (err) {
    console.error(`[dropoff notify] ${what} email failed:`, err);
    return { status: "error", to: address, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Email layout ─────────────────────────────────────────────────────────────

const COBALT = "#1f3fbf";

function firstName(appt: DropoffNotifyAppointment): string {
  return (appt.customer_name ?? "").trim().split(/\s+/)[0] || "there";
}

function row(label: string, valueHtml: string): string {
  return `<tr><td style="padding:6px 12px 6px 0;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#74716e;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:6px 0;font-size:15px;color:#111">${valueHtml}</td></tr>`;
}

function layout(heading: string, bodyHtml: string): string {
  const contact = escapeHtml(replyToAddress);
  return `
    <div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">
      <h1 style="font-size:22px;font-weight:900;margin-bottom:4px">${escapeHtml(heading)}</h1>
      ${bodyHtml}
      <p style="font-size:14px;color:#666;">Questions? Reply to this email or write to <a href="mailto:${contact}" style="color:${COBALT}">${contact}</a>.</p>
      <p style="font-size:13px;color:#999">${escapeHtml(businessName)}</p>
    </div>`;
}

function button(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;background:${COBALT};color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:700;font-size:14px;margin:8px 0 24px">${escapeHtml(label)}</a>`;
}

function panel(inner: string): string {
  return `<div style="background:#f6f7fb;border:1px solid #e3e6ef;border-radius:12px;padding:16px 20px;margin:20px 0">${inner}</div>`;
}

function orderUrl(order: OrderFacts | null): string | null {
  return order?.order_number ? `${siteUrl()}/orders/${encodeURIComponent(order.order_number)}` : null;
}

function cashTotal(appt: DropoffNotifyAppointment, order: OrderFacts | null): string | null {
  if (appt.payment !== "cash") return null;
  return order?.total_cents != null ? formatCurrency(order.total_cents) : null;
}

function paymentLineHtml(appt: DropoffNotifyAppointment, order: OrderFacts | null): string {
  if (appt.payment === "cash") {
    const total = cashTotal(appt, order);
    return total
      ? `Pay in cash when you hand over your cards, before any work starts. Please bring the exact total: <strong>${escapeHtml(total)}</strong>.`
      : "Pay in cash when you hand over your cards, before any work starts. Please bring the exact order total.";
  }
  return "Your order is already paid online. Nothing to pay at drop-off.";
}

const ADDRESS_LATER = "We'll send the exact address separately.";

// ── The four messages ────────────────────────────────────────────────────────

/** Right after the request is made: what we got and that we'll confirm. Never the address. */
export async function sendDropoffRequestReceived(appt: DropoffNotifyAppointment): Promise<DropoffNotifyResult> {
  if (appt.kind === "pickup") return sendPickupRequestReceived(appt);
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const url = orderUrl(order);
  const payment = appt.payment === "cash"
    ? "Cash at drop-off. Payment is due up front, in cash when you drop off your cards, before any work starts."
    : order?.payment_status === "paid"
      ? "Paid online."
      : "Online. Your request is reviewed once the payment goes through.";
  const html = layout(
    "We got your drop-off request",
    `<p>Hi ${escapeHtml(firstName(appt))}, thanks! Your drop-off time is a request until we approve it. We'll email${appt.sms_consent ? " and text" : ""} you as soon as it's confirmed, with the exact address in Ridgewood, NJ.</p>
     ${panel(`<table style="border-collapse:collapse">${row("Requested", escapeHtml(slot))}${order?.order_number ? row("Order", escapeHtml(order.order_number)) : ""}${row("Payment", escapeHtml(payment))}</table>`)}
     ${url ? button(url, "View your order") : ""}`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, `Drop-off request received: ${slot}`, html, "request received"),
    sendText(appt, order, "dropoff_received", dropoffSmsText("dropoff_received", { orderNumber: order?.order_number, slot })),
  ]);
  return combine(email, sms);
}

/** Approved: the exact address, date and time, what to bring and how payment works. */
export async function sendDropoffApproved(appt: DropoffNotifyAppointment): Promise<DropoffNotifyResult> {
  if (appt.kind === "pickup") return sendPickupApproved(appt);
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const address = getDropoffAddress();
  const url = orderUrl(order);
  const total = cashTotal(appt, order);
  const bring = [
    "Your cards (the ones on your order)",
    order?.order_number ? `Your order number: ${order.order_number}` : "Your order number",
    appt.payment === "cash" ? (total ? `The exact total in cash: ${total}` : "The exact order total in cash") : null,
  ].filter(Boolean) as string[];
  const html = layout(
    "Your drop-off is confirmed",
    `<p>Hi ${escapeHtml(firstName(appt))}, your drop-off time is approved. See you then!</p>
     ${panel(`<table style="border-collapse:collapse">${row("When", `<strong>${escapeHtml(slot)}</strong>`)}${row("Where", address ? `<strong>${escapeHtml(address)}</strong>` : escapeHtml(ADDRESS_LATER))}${order?.order_number ? row("Order", escapeHtml(order.order_number)) : ""}</table>`)}
     <p style="margin:0 0 6px;font-weight:700">What to bring</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:1.6">${bring.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>
     <p style="font-weight:700;margin:0 0 6px">Payment</p>
     <p style="margin:0 0 16px">${paymentLineHtml(appt, order)}</p>
     <p style="font-size:14px;color:#444">We'll send a reminder 30 minutes before. Can't make it? Reply to this email and we'll find another time.</p>
     ${url ? button(url, "View your order") : ""}`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, `Drop-off confirmed: ${slot}`, html, "approved"),
    sendText(appt, order, "dropoff_approved", dropoffSmsText("dropoff_approved", { orderNumber: order?.order_number, slot, address, cashTotal: appt.payment === "cash" ? total ?? "the exact order total" : null })),
  ]);
  return combine(email, sms);
}

/** Declined: the slot is free again; a link to pick a new time, and a paid order isn't lost. */
export async function sendDropoffDeclined(appt: DropoffNotifyAppointment, rescheduleUrl: string): Promise<DropoffNotifyResult> {
  if (appt.kind === "pickup") return sendPickupDeclined(appt, rescheduleUrl);
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const paid = order?.payment_status === "paid";
  const html = layout(
    "Please pick a new drop-off time",
    `<p>Hi ${escapeHtml(firstName(appt))}, sorry, we can't take your drop-off on <strong>${escapeHtml(slot)}</strong>.</p>
     ${paid
       ? `<p>${order?.order_number ? `Your order ${escapeHtml(order.order_number)} is paid and is not lost.` : "Your order is paid and is not lost."} Just choose another time that works for you.</p>`
       : "<p>Your order is not lost. Just choose another time that works for you.</p>"}
     ${button(rescheduleUrl, "Pick a new time")}
     <p style="font-size:13px;color:#666">This link works once.</p>`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, "Please pick a new drop-off time", html, "declined"),
    sendText(appt, order, "dropoff_declined", dropoffSmsText("dropoff_declined", { slot, paid, rescheduleUrl })),
  ]);
  return combine(email, sms);
}

/** 30 minutes before: time, exact address and payment reminder. The text is skipped if it can't go before the slot. */
export async function sendDropoffReminder(appt: DropoffNotifyAppointment): Promise<DropoffNotifyResult> {
  if (appt.kind === "pickup") return sendPickupReminder(appt);
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const address = getDropoffAddress();
  const total = cashTotal(appt, order);
  const url = orderUrl(order);
  const html = layout(
    "See you soon",
    `<p>Hi ${escapeHtml(firstName(appt))}, a reminder that your card drop-off is coming up.</p>
     ${panel(`<table style="border-collapse:collapse">${row("When", `<strong>${escapeHtml(slot)}</strong>`)}${row("Where", address ? `<strong>${escapeHtml(address)}</strong>` : escapeHtml(ADDRESS_LATER))}${order?.order_number ? row("Order", escapeHtml(order.order_number)) : ""}</table>`)}
     <p style="margin:0 0 16px">${paymentLineHtml(appt, order)}</p>
     ${url ? button(url, "View your order") : ""}`,
  );
  const start = new Date(appt.slot_start);
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, `Reminder: drop-off ${slot}`, html, "reminder"),
    sendText(
      appt,
      order,
      "dropoff_reminder",
      dropoffSmsText("dropoff_reminder", { orderNumber: order?.order_number, slot, address, cashTotal: appt.payment === "cash" ? total ?? "the exact order total" : null }),
      { mustSendBefore: Number.isFinite(start.getTime()) ? start : new Date() },
    ),
  ]);
  return combine(email, sms);
}

// ── Pickup in Ridgewood (lib/pickup.ts) ──────────────────────────────────────
//
// Pickup appointments are dropoff_appointments rows with kind 'pickup' and
// payment 'none': the cards are done and the order is paid, so there is
// nothing to bring but the order number. The four functions above hand
// pickup rows to these, so the admin routes, the reschedule page and the
// reminder cron work the same. Plain, short wording, no em dashes.

/** The order is done: a one-time link to request a pickup time. Never the address. */
export async function sendPickupReady(
  order: { id: string; order_number: string | null; customer_name: string | null; customer_email: string; customer_phone: string | null },
  requestUrl: string,
): Promise<DropoffNotifyResult> {
  const appt: DropoffNotifyAppointment = {
    id: "",
    order_id: order.id,
    kind: "pickup",
    slot_start: "",
    payment: "none",
    customer_name: order.customer_name,
    customer_email: order.customer_email,
    customer_phone: order.customer_phone,
    sms_consent: false,
  };
  const facts = await orderFacts(order.id);
  const number = facts?.order_number ?? order.order_number;
  const html = layout(
    "Your cards are ready for pickup",
    `<p>Hi ${escapeHtml(firstName(appt))}, your cards${number ? ` for order ${escapeHtml(number)}` : ""} are done and ready for pickup in Ridgewood, NJ.</p>
     <p>Pick a day and time that works for you. Pickups are Monday to Saturday from 11:00 AM to 3:00 PM. Your time is a request until we approve it, and we'll send the exact address once it's approved.</p>
     ${button(requestUrl, "Request a pickup time")}
     <p style="font-size:13px;color:#666">This link works once.</p>`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(order.customer_email, "Your cards are ready for pickup", html, "pickup ready"),
    sendText(appt, facts, "pickup_ready", pickupSmsText("pickup_ready", { orderNumber: number, url: requestUrl })),
  ]);
  return combine(email, sms);
}

/** A pickup time was requested: what we got and that we'll confirm. Never the address. */
async function sendPickupRequestReceived(appt: DropoffNotifyAppointment): Promise<DropoffNotifyResult> {
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const url = orderUrl(order);
  const html = layout(
    "We got your pickup request",
    `<p>Hi ${escapeHtml(firstName(appt))}, thanks! Your pickup time is a request until we approve it. We'll email you as soon as it's confirmed, with the exact address in Ridgewood, NJ.</p>
     ${panel(`<table style="border-collapse:collapse">${row("Requested", escapeHtml(slot))}${order?.order_number ? row("Order", escapeHtml(order.order_number)) : ""}</table>`)}
     ${url ? button(url, "View your order") : ""}`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, `Pickup request received: ${slot}`, html, "pickup request received"),
    sendText(appt, order, "pickup_received", pickupSmsText("pickup_received", { orderNumber: order?.order_number, slot })),
  ]);
  return combine(email, sms);
}

/** Approved: the exact address, date and time, and what to bring. */
async function sendPickupApproved(appt: DropoffNotifyAppointment): Promise<DropoffNotifyResult> {
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const address = getDropoffAddress();
  const url = orderUrl(order);
  const html = layout(
    "Your pickup is confirmed",
    `<p>Hi ${escapeHtml(firstName(appt))}, your pickup time is approved. See you then!</p>
     ${panel(`<table style="border-collapse:collapse">${row("When", `<strong>${escapeHtml(slot)}</strong>`)}${row("Where", address ? `<strong>${escapeHtml(address)}</strong>` : escapeHtml(ADDRESS_LATER))}${order?.order_number ? row("Order", escapeHtml(order.order_number)) : ""}</table>`)}
     <p style="margin:0 0 16px">Please bring your order number${order?.order_number ? ` (${escapeHtml(order.order_number)})` : ""}.</p>
     <p style="font-size:14px;color:#444">We'll send a reminder 30 minutes before. Can't make it? Reply to this email and we'll find another time.</p>
     ${url ? button(url, "View your order") : ""}`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, `Pickup confirmed: ${slot}`, html, "pickup approved"),
    sendText(appt, order, "pickup_approved", pickupSmsText("pickup_approved", { orderNumber: order?.order_number, slot, address })),
  ]);
  return combine(email, sms);
}

/** Declined: the slot is free again; a link to pick a new time. */
async function sendPickupDeclined(appt: DropoffNotifyAppointment, rescheduleUrl: string): Promise<DropoffNotifyResult> {
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const html = layout(
    "Please pick a new pickup time",
    `<p>Hi ${escapeHtml(firstName(appt))}, sorry, we can't do your pickup on <strong>${escapeHtml(slot)}</strong>.</p>
     <p>Your cards are safe with us. Just choose another time that works for you.</p>
     ${button(rescheduleUrl, "Pick a new time")}
     <p style="font-size:13px;color:#666">This link works once.</p>`,
  );
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, "Please pick a new pickup time", html, "pickup declined"),
    sendText(appt, order, "pickup_declined", pickupSmsText("pickup_declined", { slot, url: rescheduleUrl })),
  ]);
  return combine(email, sms);
}

/** 30 minutes before: time and exact address. The text is skipped if it can't go before the slot. */
async function sendPickupReminder(appt: DropoffNotifyAppointment): Promise<DropoffNotifyResult> {
  const order = await orderFacts(appt.order_id);
  const slot = formatSlot(appt.slot_start);
  const address = getDropoffAddress();
  const url = orderUrl(order);
  const html = layout(
    "See you soon",
    `<p>Hi ${escapeHtml(firstName(appt))}, a reminder that your card pickup is coming up.</p>
     ${panel(`<table style="border-collapse:collapse">${row("When", `<strong>${escapeHtml(slot)}</strong>`)}${row("Where", address ? `<strong>${escapeHtml(address)}</strong>` : escapeHtml(ADDRESS_LATER))}${order?.order_number ? row("Order", escapeHtml(order.order_number)) : ""}</table>`)}
     ${url ? button(url, "View your order") : ""}`,
  );
  const start = new Date(appt.slot_start);
  const [email, sms] = await Promise.all([
    sendEmail(appt.customer_email, `Reminder: pickup ${slot}`, html, "pickup reminder"),
    sendText(
      appt,
      order,
      "pickup_reminder",
      pickupSmsText("pickup_reminder", { orderNumber: order?.order_number, slot, address }),
      { mustSendBefore: Number.isFinite(start.getTime()) ? start : new Date() },
    ),
  ]);
  return combine(email, sms);
}
