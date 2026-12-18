import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { manychatWebhookSecret } from "@/lib/instagram/config";
import { normalizeInstagramHandle } from "@/lib/instagram/handle";
import { instagramContent } from "@/lib/instagram/manychat";
import { dmTrackingUrl } from "@/lib/instagram/decide";
import {
  INSTAGRAM_STOP_REPLY,
  instagramLinkedReply,
  instagramNoOrderReply,
  instagramStatusLine,
} from "@/lib/instagram/templates";

/**
 * ManyChat's keyword automation (UPDATES, STOP) calls this with an External
 * Request when someone DMs the shop's Instagram (docs/instagram-updates.md).
 * The body carries their ManyChat contact ID, Instagram username and what
 * they typed. UPDATES links every order saved with that username to them, so
 * the order's updates are DMed to them (lib/instagram/outbox.ts), and answers
 * with where each order is now. STOP turns the DMs off until the next
 * UPDATES. The answer is ManyChat's v2 content (for a Dynamic Block) plus
 * `reply`, the same text (for an External Request's response mapping).
 *
 * Only ManyChat knows MANYCHAT_WEBHOOK_SECRET: it comes in an
 * "x-webhook-secret" header, "Authorization: Bearer", or ?key=.
 */

const MAX_ORDERS_SHOWN = 3;

function secretOk(request: Request): boolean {
  const want = manychatWebhookSecret();
  if (!want) return false;
  const url = new URL(request.url);
  const auth = request.headers.get("authorization") ?? "";
  const got =
    request.headers.get("x-webhook-secret") ??
    (auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : null) ??
    url.searchParams.get("key") ??
    "";
  const a = createHash("sha256").update(got.trim()).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

function str(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function answer(text: string, status = 200) {
  return Response.json({ ...instagramContent([text]), reply: text }, { status });
}

const STAGE_FROM_DESCRIPTION = /^Stage: (.+?) \[card:(.+)\]$/;

export async function POST(request: Request) {
  if (!secretOk(request)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const nested = (body.subscriber && typeof body.subscriber === "object" ? body.subscriber : {}) as Record<string, unknown>;
  const subscriberId = str(body.subscriber_id) ?? str(body.user_id) ?? str(body.contact_id) ?? str(body.id) ?? str(nested.id);
  if (!subscriberId || !/^[0-9]{1,20}$/.test(subscriberId)) {
    return Response.json({ error: "Missing subscriber_id (the ManyChat contact ID)" }, { status: 400 });
  }
  const handle = normalizeInstagramHandle(
    str(body.ig_username) ?? str(body.instagram_username) ?? str(body.username) ?? str(nested.ig_username) ?? "",
  );
  const text = (str(body.text) ?? str(body.last_input_text) ?? str(body.message) ?? str(nested.last_input_text) ?? "").toUpperCase();
  const stop = /^\s*(STOP|UNSUBSCRIBE|CANCEL)\b/.test(text);

  const admin = createAdminClient();
  const now = new Date().toISOString();

  // The contact: their username (kept when ManyChat didn't send one), when
  // they last wrote, and STOP
  const { data: existing } = await admin
    .from("instagram_contacts")
    .select("subscriber_id, ig_username")
    .eq("subscriber_id", subscriberId)
    .maybeSingle();
  const contactFields = {
    ig_username: handle ?? existing?.ig_username ?? null,
    last_inbound_at: now,
    opted_out_at: stop ? now : null,
  };
  const { error: contactErr } = existing
    ? await admin.from("instagram_contacts").update(contactFields).eq("subscriber_id", subscriberId)
    : await admin.from("instagram_contacts").insert({ subscriber_id: subscriberId, ...contactFields });
  if (contactErr) {
    console.error("[webhooks/manychat] contact not saved:", contactErr.message);
    return Response.json({ error: "Could not save the contact" }, { status: 500 });
  }

  // Whatever was waiting for them is answered now (or no longer wanted)
  await admin
    .from("instagram_messages")
    .update({ status: "skipped", skip_reason: stop ? "opted_out" : "answered_by_reply" })
    .eq("subscriber_id", subscriberId)
    .in("status", ["queued", "window_closed"]);

  if (stop) return answer(INSTAGRAM_STOP_REPLY);

  // Link every order saved with their username (a year back at most)
  const username = contactFields.ig_username;
  if (username) {
    const { data: matches } = await admin
      .from("orders")
      .select("id")
      .eq("instagram_handle", username)
      .neq("status", "cancelled")
      .gte("created_at", new Date(Date.now() - 365 * 86_400_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(20);
    if (matches?.length) {
      const { error: linkErr } = await admin
        .from("instagram_order_links")
        .upsert(
          matches.map((o) => ({ order_id: o.id, subscriber_id: subscriberId, linked_by: "dm" })),
          { onConflict: "order_id,subscriber_id", ignoreDuplicates: true },
        );
      if (linkErr) console.error("[webhooks/manychat] orders not linked:", linkErr.message);
    }
  }

  // Where each of their orders is now
  const { data: links } = await admin.from("instagram_order_links").select("order_id").eq("subscriber_id", subscriberId).limit(50);
  const ids = (links ?? []).map((l) => l.order_id as string);
  const { data: orders } = ids.length
    ? await admin
        .from("orders")
        .select("id, order_number, status, payment_status, return_method, created_at, tracking_number, outbound_tracking_number, outbound_carrier, outbound_tracking_url")
        .in("id", ids)
        .order("created_at", { ascending: false })
    : { data: [] };
  const live = (orders ?? []).filter(
    (o) => o.status !== "cancelled" && o.status !== "awaiting_payment" && o.payment_status !== "refunded",
  );
  const open = live.filter((o) => o.status !== "delivered");
  const shown = (open.length ? open : live).slice(0, open.length ? MAX_ORDERS_SHOWN : 1);
  if (!shown.length) return answer(instagramNoOrderReply(username));

  // The restoration step of orders in progress: their latest step event
  const steps = new Map<string, string>();
  const inProgress = shown.filter((o) => o.status === "in_progress").map((o) => o.id as string);
  if (inProgress.length) {
    const { data: events } = await admin
      .from("order_events")
      .select("order_id, description, metadata, created_at")
      .in("order_id", inProgress)
      .eq("event_type", "stage_update")
      .order("created_at", { ascending: false })
      .limit(100);
    for (const e of events ?? []) {
      if (steps.has(e.order_id as string)) continue;
      const meta = (e.metadata && typeof e.metadata === "object" ? e.metadata : {}) as Record<string, unknown>;
      const step = str(meta.stage) ?? (String(e.description ?? "").match(STAGE_FROM_DESCRIPTION)?.[1] ?? null);
      if (step) steps.set(e.order_id as string, step);
    }
  }

  const lines = shown.map((o) =>
    instagramStatusLine({
      order_number: o.order_number,
      status: o.status,
      step: steps.get(o.id as string) ?? null,
      trackingUrl: o.status === "shipped_back" || o.status === "delivered" ? dmTrackingUrl(o) : null,
      pickup: o.return_method === "pickup",
    }),
  );
  return answer(instagramLinkedReply(lines));
}
