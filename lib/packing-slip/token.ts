import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { siteUrl } from "@/lib/site-url";
import type { SlipSize } from "./layout";

/**
 * The customer's packing slip link (owner, Nov 28 2026: "they should print
 * out a QR code which when we scan it ... brings up our page"):
 *
 *   /api/orders/<order number>/packing-slip?token=<token>
 *
 * The token is an HMAC-SHA256 of the order number under a server secret
 * (PACKING_SLIP_SECRET when set, else SUPABASE_SERVICE_ROLE_KEY, which every
 * deploy has), so only the link we email or show on the customer's own order
 * page opens that order's slip: an order number alone, or another order's
 * token, opens nothing. The route checks the token before it reads anything.
 * Server only (the secret never reaches a browser). Changing the secret only
 * retires links already sent; the order page always shows a fresh one.
 */

/** 32 base64url characters: 192 bits of the HMAC. */
const TOKEN_LENGTH = 32;
const PURPOSE = "packing-slip:v1:";

/** The secret the tokens are signed with, or null when the server has none (then no link is offered). */
export function packingSlipSecret(): string | null {
  return process.env.PACKING_SLIP_SECRET?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null;
}

/** The order number as the token signs it: trimmed, upper case ("cd-2549" and "CD-2549" are one order). */
function signedNumber(orderNumber: string): string {
  return String(orderNumber ?? "").trim().toUpperCase();
}

/** The slip token of an order number; null without a secret or an order number. */
export function packingSlipToken(orderNumber: string, secret: string | null = packingSlipSecret()): string | null {
  const n = signedNumber(orderNumber);
  if (!secret || !n) return null;
  return createHmac("sha256", secret).update(PURPOSE + n).digest("base64url").slice(0, TOKEN_LENGTH);
}

/** Whether `token` is this order number's slip token (constant time; false for anything malformed). */
export function verifyPackingSlipToken(orderNumber: string, token: string | null | undefined, secret: string | null = packingSlipSecret()): boolean {
  const want = packingSlipToken(orderNumber, secret);
  const got = String(token ?? "");
  if (!want || got.length !== want.length || !/^[A-Za-z0-9_-]+$/.test(got)) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** The slip's path on this site, e.g. /api/orders/CD-2549/packing-slip?token=…; `size` "4x6" adds &size=4x6. Null without a secret. */
export function packingSlipPath(orderNumber: string, opts: { size?: SlipSize; secret?: string | null } = {}): string | null {
  const token = packingSlipToken(orderNumber, opts.secret === undefined ? packingSlipSecret() : opts.secret);
  if (!token) return null;
  const size = opts.size === "4x6" ? "&size=4x6" : "";
  return `/api/orders/${encodeURIComponent(String(orderNumber).trim())}/packing-slip?token=${token}${size}`;
}

/** The slip's full link for emails (siteUrl()). Null without a secret. */
export function packingSlipUrl(orderNumber: string, opts: { size?: SlipSize; secret?: string | null } = {}): string | null {
  const p = packingSlipPath(orderNumber, opts);
  return p ? `${siteUrl()}${p}` : null;
}
