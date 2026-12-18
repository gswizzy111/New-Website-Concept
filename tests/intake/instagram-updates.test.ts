/**
 * Order updates by Instagram DM (lib/instagram/*): usernames, the DM texts,
 * what the send job does with each queued DM, reading ManyChat's refusals,
 * and static checks of the migration. No network, no database.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { INSTAGRAM_FIELD_NOTE, instagramHandleOk, normalizeInstagramHandle, SHOP_INSTAGRAM_DM_URL } from "@/lib/instagram/handle";
import { instagramDmText, instagramLinkedReply, instagramNoOrderReply, instagramStatusLine, INSTAGRAM_STOP_REPLY } from "@/lib/instagram/templates";
import { decideInstagramDm, type DmOrder, type DmRow } from "@/lib/instagram/decide";
import { instagramContent, isWindowClosedError } from "@/lib/instagram/manychat";
import { STAGE_INFO } from "@/lib/restoration-stages";

test("usernames: @, spaces, case and profile links come off; impossible ones are null", () => {
  assert.equal(normalizeInstagramHandle("@The_Card_Doc"), "the_card_doc");
  assert.equal(normalizeInstagramHandle("  @@card.guy_22 "), "card.guy_22");
  assert.equal(normalizeInstagramHandle("https://www.instagram.com/Card.Guy/?hl=en"), "card.guy");
  assert.equal(normalizeInstagramHandle("instagram.com/cardguy"), "cardguy");
  assert.equal(normalizeInstagramHandle(""), null);
  assert.equal(normalizeInstagramHandle("card guy"), null);
  assert.equal(normalizeInstagramHandle("a".repeat(31)), null);
  assert.equal(normalizeInstagramHandle("emoji😀"), null);
  assert.equal(normalizeInstagramHandle(undefined), null);
  assert.equal(instagramHandleOk(""), true);
  assert.equal(instagramHandleOk("@ok.name"), true);
  assert.equal(instagramHandleOk("not ok"), false);
  assert.equal(SHOP_INSTAGRAM_DM_URL, "https://ig.me/m/the_card_doc");
});

test("texts: no em dashes; step DMs carry the owner's step explanation word for word", () => {
  const texts = [
    INSTAGRAM_FIELD_NOTE,
    INSTAGRAM_STOP_REPLY,
    instagramNoOrderReply("cardguy"),
    instagramNoOrderReply(null),
    instagramLinkedReply(["Order CD-1: done!"]),
    instagramDmText("received", { orderNumber: "CD-1" })!,
    instagramDmText("completed", { orderNumber: "CD-1" })!,
    instagramDmText("completed", { orderNumber: "CD-1", pickup: true })!,
    instagramDmText("shipped", { orderNumber: "CD-1", trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400" })!,
    instagramDmText("shipped", { orderNumber: "CD-1", trackingUrl: null })!,
  ];
  for (const t of texts) assert.ok(!t.includes("—"), t);
  for (const [stage, info] of Object.entries(STAGE_INFO)) {
    const t = instagramDmText("progress", { orderNumber: "CD-2745", step: stage });
    assert.ok(t?.includes(info.explanation), stage);
    assert.ok(t!.length < 1000);
  }
  assert.equal(instagramDmText("progress", { orderNumber: "CD-1", step: "Not a step" }), null);
  assert.match(instagramDmText("shipped", { orderNumber: "CD-9", trackingUrl: "https://x.test/t" })!, /Track it: https:\/\/x\.test\/t$/);
  assert.match(instagramDmText("shipped", { orderNumber: "CD-9", trackingUrl: "javascript:alert(1)" })!, /on its way back/);
  assert.match(instagramDmText("completed", { orderNumber: "CD-9", pickup: true })!, /pickup time/);
});

test("status lines: each status reads right", () => {
  assert.match(instagramStatusLine({ order_number: "CD-5", status: "awaiting_cards" }), /waiting for your cards/);
  assert.match(instagramStatusLine({ order_number: "CD-5", status: "in_progress", step: "Book" }), /in progress\. Your card is drying\./);
  assert.match(instagramStatusLine({ order_number: "CD-5", status: "in_progress", step: null }), /in progress\.$/);
  assert.match(instagramStatusLine({ order_number: "CD-5", status: "shipped_back", trackingUrl: "https://x.test/t" }), /Track it/);
  assert.match(instagramStatusLine({ order_number: "CD-5", status: "completed", pickup: true }), /ready for pickup/);
});

const row = (over: Partial<DmRow> = {}): DmRow => ({
  id: 1, order_id: "o1", subscriber_id: "1898082483", kind: "received", step: null, round: null, attempts: 0,
  created_at: "2026-12-18T15:00:00Z", ...over,
});
const order = (over: Partial<DmOrder> = {}): DmOrder => ({
  id: "o1", order_number: "CD-2745", status: "received", payment_status: "paid", return_method: null,
  tracking_number: null, outbound_tracking_number: null, outbound_carrier: null, outbound_tracking_url: null, ...over,
});
const ctx = (over: Partial<{ optedOut: boolean; contactGone: boolean; newerQueued: boolean; now: Date }> = {}) => ({
  optedOut: false, contactGone: false, newerQueued: false, now: new Date("2026-12-18T15:05:00Z"), ...over,
});

test("send job: sends while the status fits, skips everything else", () => {
  const sent = decideInstagramDm(row(), order(), ctx());
  assert.equal(sent.action, "send");
  assert.match((sent as { text: string }).text, /We received your cards for order CD-2745/);

  assert.deepEqual(decideInstagramDm(row(), null, ctx()), { action: "skip", reason: "order_gone" });
  assert.deepEqual(decideInstagramDm(row(), order({ status: "cancelled" }), ctx()), { action: "skip", reason: "order_cancelled" });
  assert.deepEqual(decideInstagramDm(row(), order({ payment_status: "refunded" }), ctx()), { action: "skip", reason: "order_cancelled" });
  assert.deepEqual(decideInstagramDm(row(), order(), ctx({ optedOut: true })), { action: "skip", reason: "opted_out" });
  assert.deepEqual(decideInstagramDm(row(), order(), ctx({ contactGone: true })), { action: "skip", reason: "contact_gone" });
  assert.deepEqual(decideInstagramDm(row(), order(), ctx({ now: new Date("2026-12-19T15:00:01Z") })), { action: "skip", reason: "expired" });
  assert.deepEqual(decideInstagramDm(row(), order({ status: "completed" }), ctx()), { action: "skip", reason: "status_changed" });
  assert.deepEqual(decideInstagramDm(row(), order(), ctx({ newerQueued: true })), { action: "skip", reason: "superseded" });
  assert.deepEqual(decideInstagramDm(row({ kind: "progress", step: "Nope" }), order({ status: "in_progress" }), ctx()), { action: "skip", reason: "unknown_step" });

  const step = decideInstagramDm(row({ kind: "progress", step: "Heat Press", round: 1 }), order({ status: "in_progress" }), ctx());
  assert.equal(step.action, "send");
  const shipped = decideInstagramDm(
    row({ kind: "shipped" }),
    order({ status: "shipped_back", tracking_number: "9400111", outbound_tracking_number: "9400111", outbound_carrier: "usps" }),
    ctx(),
  );
  assert.equal(shipped.action, "send");
  assert.match((shipped as { text: string }).text, /Track it: https:\/\//);
  // Delivered before the 2-minute wait ended: still worth sending
  assert.equal(decideInstagramDm(row({ kind: "shipped" }), order({ status: "delivered" }), ctx()).action, "send");
});

test("ManyChat: v2 Instagram content, and the 24-hour refusal is recognized", () => {
  assert.deepEqual(instagramContent(["hi"]), { version: "v2", content: { type: "instagram", messages: [{ type: "text", text: "hi" }] } });
  assert.ok(isWindowClosedError(`{"status":"error","message":"Content can't be sent to subscriber id 123 without message tag. Subscriber's last interaction was over 26h ago (more than 24 hours ago)"}`));
  assert.ok(!isWindowClosedError(`{"status":"error","message":"Subscriber does not exist"}`));
});

test("migration: additive, locked down, every function sets its search_path", () => {
  const sql = readFileSync(path.join(process.cwd(), "supabase/migrations/20261218_instagram_updates.sql"), "utf8");
  assert.ok(!/\bdrop table\b|\bdrop column\b|\btruncate\b|\bdelete from\b/i.test(sql));
  for (const t of ["instagram_contacts", "instagram_order_links", "instagram_messages"]) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
    assert.match(sql, new RegExp(`revoke all on table public\\.${t} from anon, authenticated`));
  }
  const fns = [...sql.matchAll(/create or replace function public\.(\w+)\(\)[\s\S]*?\$function\$;/g)];
  assert.ok(fns.length >= 4);
  for (const f of fns) assert.match(f[0], /set search_path to 'public'/, f[1]);
  // Same restoration steps as the step texts
  const steps = (s: string) => s.match(/v_stage not in \(([\s\S]*?)\)/)![1].replace(/\s+/g, " ");
  const smsSql = readFileSync(path.join(process.cwd(), "supabase/migrations/20261206_cracked_and_waiting_step.sql"), "utf8");
  assert.equal(steps(sql), steps(smsSql));
});
