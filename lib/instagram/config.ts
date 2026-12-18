import "server-only";

/**
 * Order updates by Instagram DM are on once both ManyChat settings are in
 * Netlify (docs/instagram-updates.md): MANYCHAT_API_KEY (ManyChat > Settings >
 * API) sends the DMs, MANYCHAT_WEBHOOK_SECRET (any long random string, also
 * put in ManyChat's External Request) lets ManyChat call
 * /api/webhooks/manychat. Until then checkout shows no Instagram field and
 * nothing is sent.
 */
export function manychatApiKey(): string | null {
  return (process.env.MANYCHAT_API_KEY ?? "").trim() || null;
}

export function manychatWebhookSecret(): string | null {
  const s = (process.env.MANYCHAT_WEBHOOK_SECRET ?? "").trim();
  // Short secrets are easy to guess: treat them as not set
  return s.length >= 24 ? s : null;
}

export function instagramUpdatesEnabled(): boolean {
  return !!manychatApiKey() && !!manychatWebhookSecret();
}
