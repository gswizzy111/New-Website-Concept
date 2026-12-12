import { randomInt, timingSafeEqual } from "node:crypto";
import type { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { sha256 } from "@/lib/admin-session";
import { resend, fromEmail, businessName } from "@/lib/resend";
import { escapeHtml } from "@/lib/customer-email";

/**
 * "Add a past order": a signed-in customer adds an order placed under another
 * email (or before they had an account) by proving they control the order's
 * email, the way shops and airlines link bookings. We email a 6-digit code to
 * the order's email; typing it back links the order (or every order with that
 * email) to the account in order_account_links.
 *
 * Access rule for every account order page and route (canAccessOrder): the
 * order's email equals the account's confirmed email, OR a link row exists.
 * Schema: supabase/migrations/20261213_order_account_links.sql.
 */

type Admin = ReturnType<typeof createAdminClient>;

export const LINK_CODE_MINUTES = 15;
export const LINK_CODE_MAX_TRIES = 5;

/** The account's email, lowercased, only when it is confirmed. */
export function confirmedEmail(user: Pick<User, "email" | "email_confirmed_at"> | null | undefined) {
  const email = user?.email_confirmed_at ? user.email?.trim().toLowerCase() : undefined;
  return email || null;
}

/** Whether the order's email is the account's own confirmed email (both must exist). */
export function isOwnEmail(user: Pick<User, "email" | "email_confirmed_at">, orderEmail: string | null | undefined) {
  const account = confirmedEmail(user);
  return !!account && !!orderEmail && orderEmail.trim().toLowerCase() === account;
}

/**
 * Whether this signed-in account may see and manage the order: its own
 * confirmed email placed it, or the customer added it (order_account_links).
 * Links count only for a confirmed account too.
 */
export async function canAccessOrder(
  admin: Admin,
  user: Pick<User, "id" | "email" | "email_confirmed_at">,
  order: { id: string; customer_email: string | null },
) {
  if (!confirmedEmail(user)) return false;
  if (isOwnEmail(user, order.customer_email)) return true;
  const { data, error } = await admin
    .from("order_account_links")
    .select("id")
    .eq("user_id", user.id)
    .eq("order_id", order.id)
    .maybeSingle();
  if (error) console.error("Order link check failed:", error.message);
  return !!data;
}

/** The ids of the orders this account added. */
export async function linkedOrderIds(admin: Admin, userId: string): Promise<string[]> {
  const { data, error } = await admin.from("order_account_links").select("order_id").eq("user_id", userId);
  if (error) console.error("Reading linked orders failed:", error.message);
  return (data ?? []).map((r) => r.order_id as string);
}

/**
 * Every stored format an order number may have, from what a customer types
 * ("R1209", "1209", "CD-1209", "#1209"), like the tracking page. Kit orders
 * (K...) live elsewhere and give none.
 */
export function orderNumberCandidates(input: string): (string | number)[] {
  let cleaned = input.trim().toUpperCase().replace(/^#/, "").replace(/\s+/g, "");
  if (cleaned.startsWith("R")) cleaned = cleaned.slice(1);
  if (!cleaned || cleaned.startsWith("K")) return [];
  let numericPart = cleaned;
  if (numericPart.startsWith("CD-")) numericPart = numericPart.slice(3);
  else if (numericPart.startsWith("CD")) numericPart = numericPart.slice(2);
  if (!/^[A-Z0-9-]{1,40}$/.test(numericPart)) return [];
  const num = /^\d{1,12}$/.test(numericPart) ? parseInt(numericPart, 10) : NaN;
  return [...new Set<string | number>([`CD-${numericPart}`, numericPart, ...(isNaN(num) ? [] : [num])])];
}

/** A fresh 6-digit code. */
export function newLinkCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** What is stored for a code: SHA-256 of the request id and the code. */
export function linkCodeHash(requestId: string, code: string) {
  return sha256(`order-link:${requestId}:${code}`);
}

/** Constant-time comparison of two hex SHA-256 strings. */
export function sameHash(a: string, b: string) {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "R1209" for numeric order numbers, as on the account pages. */
export function orderLabel(orderNumber: string | number) {
  return /^\d+$/.test(String(orderNumber)) ? `R${orderNumber}` : String(orderNumber);
}

/**
 * The plain, short code email, sent to the order's email. Only the order
 * number, no other order details. Returns whether it was sent (Resend's
 * send() returns { error } and never throws).
 */
export async function sendLinkCodeEmail(to: string, orderNumber: string | number, code: string) {
  const label = escapeHtml(orderLabel(orderNumber));
  try {
    const { error } = await resend.emails.send({
      from: fromEmail,
      to,
      subject: `Your code to add order ${orderLabel(orderNumber)}: ${code}`,
      text:
        `Someone signed in to a ${businessName} account asked to add order ${orderLabel(orderNumber)} to it.\n\n` +
        `Your code: ${code}\n\n` +
        `It expires in ${LINK_CODE_MINUTES} minutes. If this wasn't you, ignore this email and nothing changes.`,
      html: `
        <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#111">
          <p>Someone signed in to a ${escapeHtml(businessName)} account asked to add order <strong>${label}</strong> to it.</p>
          <p style="margin:24px 0 8px;color:#666">Your code</p>
          <p style="font-size:32px;font-weight:900;letter-spacing:6px;margin:0 0 24px">${code}</p>
          <p>It expires in ${LINK_CODE_MINUTES} minutes. If this wasn't you, ignore this email and nothing changes.</p>
          <p style="font-size:13px;color:#999">${escapeHtml(businessName)}</p>
        </div>
      `,
    });
    if (error) {
      console.error("Order link code email failed:", error.message ?? error);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Order link code email failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
