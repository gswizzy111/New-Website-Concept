import { smsApiKey, smsFromNumber, smsProfileId } from "@/lib/sms/config";

/**
 * One text through Telnyx's Messaging API v2 (POST /v2/messages,
 * developers.telnyx.com "Send a message"). Never throws, never logs the key.
 *
 * Request: { from, to, text, messaging_profile_id? } with
 * "Authorization: Bearer <TELNYX_API_KEY>". `idempotencyKey` (optional,
 * unused by the send job, which never resends) makes Telnyx answer a repeat
 * of the same request with the first result instead of sending again.
 *
 * Success: 200 { data: { id, to: [{ status }] } }. Errors:
 * { errors: [{ code, title, detail }] }. Messaging refusals come back at once
 * as 403xx codes (40300 "Blocked (STOP)": the recipient texted STOP to this
 * number or profile; 40310 "Invalid 'to' address"; 40333 "Spend limit
 * reached" ...). Delivery failures (40xxx) arrive later in message.finalized
 * webhooks (lib/sms/webhook.ts, markDelivery()).
 */
export type SendSmsResult = {
  /** Telnyx's message id when it took the text. */
  id: string | null;
  /** Telnyx's own error words ("Blocked (STOP): ..."), or ours for network trouble. */
  error: string | null;
  /** Telnyx's error code ("40300"), "http_<status>", "timeout", "network" or "not_configured". */
  code: string | null;
  /** True when Telnyx clearly refused (4xx), so the text surely did NOT go out. */
  definite: boolean;
  /** HTTP status, null when no answer came. */
  httpStatus?: number | null;
  /** A refusal worth trying again in a few minutes (429, queue full). Always definite. */
  retryLater?: boolean;
};

export const TELNYX_MESSAGES_URL = "https://api.telnyx.com/v2/messages";

/** Telnyx's "recipient opted out" refusal. */
export const TELNYX_OPTED_OUT_CODE = "40300";

/** Refusals that are about the moment, not the message: try again later. */
const RETRY_LATER_CODES = new Set(["10011", "40318"]);

type TelnyxError = { code?: string | number; title?: string; detail?: string };
type TelnyxBody = { data?: { id?: string }; errors?: TelnyxError[] } | null;

/** Telnyx's words for an error: "title: detail" (or whichever it sent). */
export function telnyxErrorText(e: TelnyxError | undefined, httpStatus: number): string {
  const title = (e?.title ?? "").trim();
  const detail = (e?.detail ?? "").trim();
  if (title && detail && !detail.toLowerCase().includes(title.toLowerCase())) return `${title}: ${detail}`;
  return detail || title || `Telnyx answered HTTP ${httpStatus}`;
}

/** Reads Telnyx's answer to POST /v2/messages. Pure. */
export function parseTelnyxSendResponse(httpStatus: number, body: unknown): SendSmsResult {
  const json = (body && typeof body === "object" ? body : null) as TelnyxBody;
  const id = typeof json?.data?.id === "string" && json.data.id ? json.data.id : null;
  if (httpStatus >= 200 && httpStatus < 300 && id) {
    return { id, error: null, code: null, definite: false, httpStatus, retryLater: false };
  }
  const first = Array.isArray(json?.errors) ? json.errors[0] : undefined;
  const code = first?.code !== undefined && first?.code !== null && String(first.code) ? String(first.code) : `http_${httpStatus}`;
  // A 2xx without an id: Telnyx took the request but we can't tell what happened
  if (httpStatus >= 200 && httpStatus < 300) {
    return { id: null, error: "Telnyx answered without a message id.", code, definite: false, httpStatus, retryLater: false };
  }
  // 409 "a request with the same Idempotency-Key is still processing": the first may still send
  const definite = httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 409;
  const retryLater = definite && (httpStatus === 429 || RETRY_LATER_CODES.has(code));
  return { id: null, error: telnyxErrorText(first, httpStatus), code, definite, httpStatus, retryLater };
}

export async function sendSms(
  to: string,
  text: string,
  opts?: { idempotencyKey?: string | null; timeoutMs?: number },
): Promise<SendSmsResult> {
  const key = smsApiKey();
  const from = smsFromNumber();
  if (!key || !from) {
    return { id: null, error: "Texts aren't set up (TELNYX_API_KEY and TELNYX_FROM_NUMBER).", code: "not_configured", definite: true, httpStatus: null, retryLater: false };
  }
  const profile = smsProfileId();
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
    accept: "application/json",
  };
  const idem = (opts?.idempotencyKey ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 255);
  if (idem) headers["idempotency-key"] = idem;

  let res: Response;
  try {
    res = await fetch(TELNYX_MESSAGES_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ from, to, text, ...(profile ? { messaging_profile_id: profile } : {}) }),
      signal: AbortSignal.timeout(opts?.timeoutMs ?? 10_000),
      cache: "no-store",
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    const timedOut = name === "TimeoutError" || name === "AbortError";
    return {
      id: null,
      error: timedOut ? "Telnyx didn't answer in time; the text may or may not have gone out." : `Couldn't reach Telnyx: ${err instanceof Error ? err.message : String(err)}`,
      code: timedOut ? "timeout" : "network",
      definite: false,
      httpStatus: null,
      retryLater: false,
    };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return parseTelnyxSendResponse(res.status, body);
}
