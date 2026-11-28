import { after } from "next/server";
import { PREVIEW_MODE, PREVIEW_MESSAGE } from "@/lib/preview";
import { smsPublicKey } from "@/lib/sms/config";
import { decideInbound, parseTelnyxEvent, verifyTelnyxSignature } from "@/lib/sms/webhook";
import { applyInboundOptEvent, finishInbound, inboundPhone, storeInbound } from "@/lib/sms/inbound";
import { markDelivery } from "@/lib/sms/messages";
import { recordOptEvent } from "@/lib/sms/opt-outs";
import { maskPhone, toE164 } from "@/lib/sms/phone";

/**
 * Telnyx's messaging webhook: texts customers send us (message.received)
 * and what happened to the ones we sent (message.sent, message.finalized).
 *
 * Set up on the Telnyx messaging profile: webhook URL
 * https://thecarddoc1.com/api/webhooks/telnyx, API version 2. Every request
 * is checked against TELNYX_PUBLIC_KEY (Ed25519 signature over
 * "timestamp|body", at most 5 minutes old) before anything is read.
 *
 * Telnyx wants a 2xx within 2 seconds and retries anything else (3 times,
 * then the failover URL), so once the signature is good the answer is
 * always 200: the text is saved and STOP / START recorded first, and the
 * slow part (HELP reply, email to the shop) runs after the answer. A retry
 * of the same message is recognised by its Telnyx message ID and skipped.
 * STOP / START / HELP replies come from Telnyx itself (the profile's
 * opt-in/out settings); we answer HELP only when Telnyx didn't (lib/sms/webhook.ts).
 */
export async function POST(request: Request) {
  // Preview deploys never write (the middleware already answers 503 for /api/*)
  if (PREVIEW_MODE) return Response.json({ error: PREVIEW_MESSAGE }, { status: 503 });

  const publicKey = smsPublicKey();
  if (!publicKey) {
    console.error("Telnyx webhook received but TELNYX_PUBLIC_KEY is not set");
    return Response.json({ error: "Not configured" }, { status: 503 });
  }

  // The exact bytes Telnyx signed (parsing and re-serialising would change them)
  const raw = new Uint8Array(await request.arrayBuffer());
  const check = verifyTelnyxSignature(
    raw,
    request.headers.get("telnyx-signature-ed25519"),
    request.headers.get("telnyx-timestamp"),
    publicKey,
    Date.now(),
  );
  if (!check.ok) {
    if (check.reason === "bad_key" || check.reason === "no_key") {
      console.error("TELNYX_PUBLIC_KEY is not an Ed25519 public key (copy it from Telnyx: Keys & Credentials, Public Key)");
      return Response.json({ error: "Not configured" }, { status: 503 });
    }
    // Logged so a wrong key or a server clock problem shows up in the function log
    console.error("Telnyx webhook signature check failed:", check.reason);
    if (check.reason === "missing") return Response.json({ error: "Missing signature" }, { status: 401 });
    return Response.json({ error: check.reason === "stale" ? "Stale timestamp" : "Invalid signature" }, { status: 403 });
  }

  const event = parseTelnyxEvent(new TextDecoder().decode(raw));
  // Signed but not something we can use: retrying would never help
  if (!event) return Response.json({ ok: true, ignored: "unreadable" });
  if (event.type === "other") return Response.json({ ok: true, ignored: event.eventType });

  // message.sent / message.finalized: what happened to a text we sent
  if (event.type !== "message.received") {
    try {
      await markDelivery(event.messageId, event.status, event.error);
      // A carrier-side STOP block found on delivery: never text that number again
      if (event.status === "failed" && event.blockedByOptOut && event.to) {
        const phone = toE164(event.to) ?? event.to;
        const { error } = await recordOptEvent(phone, "opt_out", null, "carrier");
        if (error) console.error(`[sms] carrier opt-out for ${maskPhone(phone)} not recorded:`, error);
      }
    } catch (err) {
      console.error("[sms] delivery update failed:", err instanceof Error ? err.message : err);
    }
    return Response.json({ ok: true });
  }

  // message.received: a customer texted us
  const decision = decideInbound({ text: event.text, autoresponseType: event.autoresponseType });
  const stored = await storeInbound(event, decision);
  if (stored.duplicate) return Response.json({ ok: true, duplicate: true });
  try {
    await applyInboundOptEvent(event, decision, stored);
  } catch (err) {
    console.error(`[sms] opt event from ${maskPhone(inboundPhone(event.from))} failed:`, err instanceof Error ? err.message : err);
  }
  after(() => finishInbound(event, decision, stored));
  return Response.json({ ok: true });
}
