/**
 * Texts customers send to our Telnyx number (app/api/webhooks/telnyx):
 * stored in sms_inbound (one row per Telnyx message ID, which is also what
 * stops a repeated webhook from being handled twice), opt-in/out keywords
 * recorded in sms_opt_events, HELP answered when Telnyx didn't, and every
 * real message emailed to the shop with the customer's name and order when
 * the phone matches a text consent. Shown in admin on /admin/texts.
 *
 * Nothing here throws. With the migration not applied yet
 * (20261128_sms_texts.sql) a text is still emailed to the shop.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { resend, fromEmail, replyToAddress } from "@/lib/resend";
import { escapeHtml } from "@/lib/card-inquiries";
import { siteUrl } from "@/lib/site-url";
import { isMissingTable } from "@/lib/sms/db";
import { formatPhone, maskPhone, toE164 } from "@/lib/sms/phone";
import { latestOptEvent, recordOptEvent } from "@/lib/sms/opt-outs";
import { sendOneOffSms } from "@/lib/sms/outbox";
import { SMS_HELP_TEXT } from "@/lib/sms/templates";
import type { InboundDecision, TelnyxEvent } from "@/lib/sms/webhook";

export type InboundText = Extract<TelnyxEvent, { type: "message.received" }>;

export type StoredInbound = {
  /** The sms_inbound row, when it was saved. */
  id: string | null;
  /** Telnyx sent this message before: it was already handled. */
  duplicate: boolean;
  /** The SMS tables don't exist yet. */
  notSetUp: boolean;
  error: string | null;
};

/** Who a phone number belongs to, from its text consents. */
export type InboundMatch = {
  orderId: string | null;
  orderNumber: string | null;
  name: string | null;
  email: string | null;
  /** The consent's source (restoration_checkout, waitlist ...). */
  source: string;
};

export type ConsentRow = {
  order_id: string | null;
  waitlist_id: string | null;
  email: string | null;
  source: string;
  created_at: string;
};

/** How long a stored message may be (a long MMS caption, say). */
const MAX_BODY = 2000;

/** The phone as the SMS tables key it: E.164 for US/Canada numbers, else as Telnyx sent it. */
export function inboundPhone(from: string): string {
  return toE164(from) ?? from.trim();
}

/** What sms_inbound.body stores: the text, plus a note when pictures came with it. Pure. */
export function inboundBody(e: Pick<InboundText, "text" | "media">): string {
  const text = (e.text ?? "").slice(0, MAX_BODY);
  const n = e.media.length;
  if (!n) return text;
  const note = `[${n} attachment${n === 1 ? "" : "s"}: see the forwarded email]`;
  return text.trim() ? `${text}\n${note}` : note;
}

/**
 * The best consent for a phone: the latest one with an order (that order is
 * what the customer is most likely texting about), else the latest waitlist
 * one, else the latest of any kind. Pure.
 */
export function pickConsent(rows: ConsentRow[]): ConsentRow | null {
  const sorted = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return sorted.find((r) => r.order_id) ?? sorted.find((r) => r.waitlist_id) ?? sorted[0] ?? null;
}

/**
 * Saves the text. A second webhook for the same Telnyx message (Telnyx
 * retries when an answer is slow) hits the unique telnyx_message_id and
 * comes back as a duplicate, so it is never forwarded or answered twice.
 */
export async function storeInbound(e: InboundText, decision: InboundDecision): Promise<StoredInbound> {
  if (PREVIEW_MODE) return { id: null, duplicate: false, notSetUp: true, error: null };
  try {
    const { data, error } = await createAdminClient()
      .from("sms_inbound")
      .insert({
        from_phone: inboundPhone(e.from),
        to_phone: e.to,
        body: inboundBody(e),
        telnyx_message_id: e.messageId,
        keyword: decision.kind,
      })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") return { id: null, duplicate: true, notSetUp: false, error: null };
      if (isMissingTable(error)) return { id: null, duplicate: false, notSetUp: true, error: null };
      console.error("[sms] inbound text not saved:", error.message);
      return { id: null, duplicate: false, notSetUp: false, error: error.message };
    }
    return { id: (data as { id?: string } | null)?.id ?? null, duplicate: false, notSetUp: false, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sms] inbound text not saved:", message);
    return { id: null, duplicate: false, notSetUp: false, error: message };
  }
}

/**
 * A repeated delivery of a STOP / START text (Telnyx sends it again after a
 * 500 or a slow answer): record its opt event again only when it's missing,
 * that is when the phone's latest event is a different one and nothing
 * newer than this text happened since (a later START must not be undone by
 * an old STOP's retry, nor the reverse). With no time on the text, only an
 * opt-out is re-recorded (the safe direction). No events at all: an opt-in
 * changes nothing. Pure.
 */
export function needsOptEventOnRetry(
  latest: { event: string; at: string } | null,
  want: "opt_out" | "opt_in",
  textSentAt: string | null,
): boolean {
  if (!latest) return want === "opt_out";
  if (latest.event === want) return false;
  const sent = textSentAt ? Date.parse(textSentAt) : NaN;
  const latestAt = Date.parse(latest.at);
  if (!Number.isFinite(sent)) return want === "opt_out";
  return !(Number.isFinite(latestAt) && latestAt > sent);
}

/**
 * Records STOP / START in sms_opt_events (source 'keyword') before Telnyx
 * gets its answer, so the send job sees an opt-out at once. Answers
 * { error } when the event should have been saved and wasn't: the webhook
 * then answers 500 so Telnyx sends it again, and the retry (a duplicate
 * text) records it (needsOptEventOnRetry). An opt-out is recorded even when
 * the text couldn't be saved (the safe direction); an opt-in waits for a
 * saved text, so an unsaved START is an error too (Telnyx retries).
 */
export async function applyInboundOptEvent(e: InboundText, decision: InboundDecision, stored: StoredInbound): Promise<{ error: string | null }> {
  if (!decision.optEvent || stored.notSetUp) return { error: null };
  const phone = inboundPhone(e.from);
  if (stored.duplicate) {
    try {
      if (!needsOptEventOnRetry(await latestOptEvent(phone), decision.optEvent, e.occurredAt)) return { error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[sms] ${decision.optEvent} from ${maskPhone(phone)}: couldn't check it was recorded:`, message);
      return { error: message };
    }
  } else if (decision.optEvent === "opt_in" && !stored.id) {
    return { error: stored.error ?? "The text wasn't saved, so the opt-in waits for Telnyx's retry." };
  }
  const { error } = await recordOptEvent(phone, decision.optEvent, decision.keyword, "keyword");
  if (error) {
    console.error(`[sms] ${decision.optEvent} from ${maskPhone(phone)} not recorded:`, error);
    return { error };
  }
  return { error: null };
}

/**
 * The webhook's answer to a received text. An opt event that wasn't saved
 * answers 500, so Telnyx sends the webhook again. The slow part (HELP reply,
 * email to the shop) runs once: now for a first-time text that was saved, or
 * that has no opt event problem; never for a duplicate. Pure.
 */
export function inboundAnswer(stored: StoredInbound, optError: string | null): { status: 200 | 500; body: Record<string, unknown>; finishNow: boolean } {
  if (optError) return { status: 500, body: { error: "The opt-out or opt-in wasn't saved. Send it again." }, finishNow: !stored.duplicate && !!stored.id };
  if (stored.duplicate) return { status: 200, body: { ok: true, duplicate: true }, finishNow: false };
  return { status: 200, body: { ok: true }, finishNow: true };
}

/** Who the number belongs to: the best text consent and its order or waitlist row. */
export async function matchInboundPhone(phone: string): Promise<InboundMatch | null> {
  const e164 = toE164(phone);
  if (!e164 || PREVIEW_MODE) return null;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("sms_consents")
    .select("order_id, waitlist_id, email, source, created_at")
    .eq("phone_e164", e164)
    .order("created_at", { ascending: false })
    .limit(25);
  if (error) {
    if (!isMissingTable(error)) console.error("[sms] consent lookup failed:", error.message);
    return null;
  }
  const best = pickConsent((data ?? []) as ConsentRow[]);
  if (!best) return null;
  const match: InboundMatch = { orderId: best.order_id, orderNumber: null, name: null, email: best.email, source: best.source };
  if (best.order_id) {
    const { data: order, error: orderError } = await admin
      .from("orders")
      .select("order_number, customer_name, customer_email")
      .eq("id", best.order_id)
      .maybeSingle();
    if (orderError) console.error("[sms] order lookup failed:", orderError.message);
    const o = order as { order_number?: string | null; customer_name?: string | null; customer_email?: string | null } | null;
    if (o) {
      match.orderNumber = o.order_number ?? null;
      match.name = o.customer_name?.trim() || null;
      match.email = o.customer_email?.trim() || match.email;
    }
  } else if (best.waitlist_id) {
    const { data: row, error: rowError } = await admin
      .from("restoration_waitlist")
      .select("name, email")
      .eq("id", best.waitlist_id)
      .maybeSingle();
    if (rowError) console.error("[sms] waitlist lookup failed:", rowError.message);
    const w = row as { name?: string | null; email?: string | null } | null;
    if (w) {
      match.name = w.name?.trim() || null;
      match.email = w.email?.trim() || match.email;
    }
  }
  return match;
}

const SOURCE_LABELS: Record<string, string> = {
  restoration_checkout: "restoration checkout",
  prep_checkout: "PSA prep checkout",
  show_dropoff: "show drop-off",
  manual_order: "manual order",
  waitlist: "restoration waitlist",
};

/** The email that brings a customer's text to the shop. Pure. */
export function inboundForwardEmail(i: {
  from: string;
  text: string;
  media: { url: string; contentType: string | null }[];
  receivedAt: string | null;
  match: InboundMatch | null;
  /** Telnyx already answered it (a keyword it knows): for the note. */
  telnyxReplied?: boolean;
  site: string;
}): { subject: string; html: string; text: string } {
  const phone = formatPhone(inboundPhone(i.from));
  const m = i.match;
  const who = m?.name || phone;
  const when = (() => {
    const t = i.receivedAt ? Date.parse(i.receivedAt) : NaN;
    const d = Number.isFinite(t) ? new Date(t) : null;
    return d ? `${d.toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} ET` : null;
  })();
  const message = (i.text ?? "").trim();
  const subject = `Text from ${who}${m?.orderNumber ? ` (order ${m.orderNumber})` : ""}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  const textsUrl = `${i.site}/admin/texts`;
  const orderUrl = m?.orderId ? `${i.site}/admin/orders/${encodeURIComponent(m.orderId)}` : null;
  const media = i.media.slice(0, 10);
  const replyNote = m?.email
    ? `Replying to this email writes to ${m.email} by email, not by text. To answer by text, use the Texts page.`
    : "To answer by text, use the Texts page.";

  const esc = (v: string) => escapeHtml(v);
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;width:110px;vertical-align:top">${esc(label)}</td><td style="padding:4px 0">${value}</td></tr>`;
  const html = `
    <div style="font-family:sans-serif;max-width:560px;color:#111">
      <h2 style="margin:0 0 4px;font-size:18px">A customer texted the shop</h2>
      <p style="margin:0 0 16px;color:#6b7280;font-size:14px">${esc(who)}${m?.name ? ` &middot; ${esc(phone)}` : ""}${when ? ` &middot; ${esc(when)}` : ""}</p>
      <div style="white-space:pre-wrap;word-break:break-word;background:#f3f4f6;border-radius:8px;padding:14px 16px;font-size:15px;line-height:1.45">${message ? esc(message) : "<em>(no text)</em>"}</div>
      ${media.length ? `<p style="margin:12px 0 0;font-size:14px">Attachments (Telnyx keeps them 30 days): ${media.map((x, n) => `<a href="${esc(x.url)}" style="color:#1d4ed8">${esc(x.contentType ?? `file ${n + 1}`)}</a>`).join(", ")}</p>` : ""}
      <table style="margin-top:16px;border-collapse:collapse;font-size:14px">
        ${row("From", esc(phone))}
        ${m?.name ? row("Customer", `<strong>${esc(m.name)}</strong>`) : ""}
        ${m?.email ? row("Email", `<a href="mailto:${esc(m.email)}" style="color:#1d4ed8">${esc(m.email)}</a>`) : ""}
        ${m?.orderNumber || orderUrl ? row("Order", orderUrl ? `<a href="${esc(orderUrl)}" style="color:#1d4ed8">${esc(m?.orderNumber ?? "Open the order")}</a>` : esc(m?.orderNumber ?? "")) : ""}
        ${m ? row("Signed up", esc(`Text updates from the ${SOURCE_LABELS[m.source] ?? m.source}`)) : row("Signed up", "No text sign-up matches this number.")}
      </table>
      ${i.telnyxReplied ? `<p style="margin:12px 0 0;font-size:13px;color:#6b7280">Telnyx already sent its automatic reply to this one.</p>` : ""}
      <p style="margin:20px 0 0">
        <a href="${esc(textsUrl)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:700;font-size:14px">Reply by text</a>
      </p>
      <p style="margin:16px 0 0;font-size:12px;color:#6b7280">${esc(replyNote)}</p>
    </div>
  `;
  const text = [
    `A customer texted the shop${when ? ` (${when})` : ""}.`,
    "",
    message || "(no text)",
    ...(media.length ? ["", `Attachments: ${media.map((x) => x.url).join(" ")}`] : []),
    "",
    `From: ${phone}`,
    ...(m?.name ? [`Customer: ${m.name}`] : []),
    ...(m?.email ? [`Email: ${m.email}`] : []),
    ...(m?.orderNumber || orderUrl ? [`Order: ${[m?.orderNumber, orderUrl].filter(Boolean).join(" ")}`] : []),
    m ? `Signed up: text updates from the ${SOURCE_LABELS[m.source] ?? m.source}` : "Signed up: no text sign-up matches this number.",
    "",
    `Reply by text: ${textsUrl}`,
    replyNote,
  ].join("\n");
  return { subject, html, text };
}

/**
 * The slow part, after Telnyx has its 200 (route: after()): finds who
 * texted, answers HELP when Telnyx didn't, emails real messages to the shop
 * and notes the order and forwarding time on the row. Never throws.
 */
export async function finishInbound(e: InboundText, decision: InboundDecision, stored: StoredInbound): Promise<void> {
  if (PREVIEW_MODE || stored.duplicate) return;
  const phone = inboundPhone(e.from);
  try {
    let match: InboundMatch | null = null;
    try {
      match = await matchInboundPhone(phone);
    } catch (err) {
      console.error("[sms] matching an inbound text failed:", err instanceof Error ? err.message : err);
    }

    // Only for a saved first-time message: without the row a slow, retried
    // webhook could answer twice (and the saved text is what lets a reply go
    // to this number: sendOneOffSms checks for it). US/Canada numbers only.
    if (decision.sendHelp && stored.id && toE164(phone)) {
      const sent = await sendOneOffSms({ to: phone, text: SMS_HELP_TEXT, kind: "reply", orderId: match?.orderId ?? null, createdBy: "auto-reply (HELP)" });
      if (!sent.ok) console.error(`[sms] HELP reply to ${maskPhone(phone)} not sent:`, sent.error);
    }

    let forwardedAt: string | null = null;
    if (decision.forward) {
      const email = inboundForwardEmail({
        from: e.from,
        text: e.text,
        media: e.media,
        receivedAt: e.occurredAt,
        match,
        telnyxReplied: decision.telnyxReplied,
        site: siteUrl(),
      });
      const { error } = await resend.emails.send({
        from: fromEmail,
        to: replyToAddress,
        // The customer's email when we know it, else the shop's own (lib/resend.ts)
        ...(match?.email ? { replyTo: match.email } : {}),
        subject: email.subject,
        html: email.html,
        text: email.text,
      });
      // Resend reports failures here instead of throwing
      if (error) console.error(`[sms] text from ${maskPhone(phone)} not emailed to the shop:`, error.message);
      else forwardedAt = new Date().toISOString();
    }

    if (stored.id && (forwardedAt || match?.orderId)) {
      const { error } = await createAdminClient()
        .from("sms_inbound")
        .update({ ...(forwardedAt ? { forwarded_at: forwardedAt } : {}), ...(match?.orderId ? { order_id: match.orderId } : {}) })
        .eq("id", stored.id);
      if (error) console.error("[sms] inbound text not updated:", error.message);
    }
  } catch (err) {
    console.error(`[sms] handling a text from ${maskPhone(phone)} failed:`, err instanceof Error ? err.message : err);
  }
}
