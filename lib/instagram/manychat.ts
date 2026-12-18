import "server-only";
import { manychatApiKey } from "@/lib/instagram/config";

/**
 * ManyChat's Sending API for Instagram (docs/instagram-updates.md). ManyChat
 * passes a DM to Instagram only inside the 24-hour window after the
 * contact's last message; outside it the API refuses ("without a message
 * tag"), which comes back as windowClosed. Never throws.
 */

const SEND_URL = "https://api.manychat.com/fb/sending/sendContent";
const TIMEOUT_MS = 8_000;

export type ManychatSendResult =
  | { ok: true }
  | { ok: false; windowClosed: boolean; retry: boolean; error: string };

/** ManyChat's v2 content: one or more Instagram text messages. */
export function instagramContent(texts: string[]) {
  return {
    version: "v2" as const,
    content: {
      type: "instagram" as const,
      messages: texts.map((text) => ({ type: "text" as const, text })),
    },
  };
}

/** True when ManyChat's refusal is Instagram's 24-hour rule. */
export function isWindowClosedError(text: string): boolean {
  return /message tag|24 ?h|24 hours|messaging window|outside (of )?the (allowed )?window/i.test(text);
}

export async function sendInstagramDm(subscriberId: string, text: string): Promise<ManychatSendResult> {
  const key = manychatApiKey();
  if (!key) return { ok: false, windowClosed: false, retry: false, error: "MANYCHAT_API_KEY is not set" };
  const id = Number(subscriberId);
  let res: Response;
  try {
    res = await fetch(SEND_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        subscriber_id: Number.isSafeInteger(id) ? id : subscriberId,
        data: instagramContent([text]),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, windowClosed: false, retry: true, error: `ManyChat unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
  const body = await res.text().catch(() => "");
  let status = "";
  try {
    status = String((JSON.parse(body) as { status?: unknown }).status ?? "");
  } catch {
    // not JSON
  }
  if (res.ok && status === "success") return { ok: true };
  const error = `ManyChat ${res.status}: ${body.slice(0, 500)}`;
  if (isWindowClosedError(body)) return { ok: false, windowClosed: true, retry: false, error };
  return { ok: false, windowClosed: false, retry: res.status === 429 || res.status >= 500, error };
}
