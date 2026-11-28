/**
 * The packing slip in every email that tells a customer to send cards in
 * (lib/packing-slip), against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs), Resend answered here:
 *
 * - the Stripe webhook's order confirmation (fulfilPaidOrder): restoration
 *   self-ship and prepaid label, and the PSA prep confirmation;
 * - "Resend Confirmation" / "Regenerate label" (lib/confirmation-email.ts),
 *   never for a drop-off;
 * - the extra inbound label email (lib/inbound-labels/email.ts).
 *
 * Each gets the slip attached (a one-page letter PDF of that order), the
 * "Print your packing slip" button with the order's signed link, and the one
 * line, with everything else as it was. Resend refusing the attachment sends
 * the email again with the link only; a slip that can't be made never stops
 * the email.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";
import type Stripe from "stripe";
import { SLIP_BUTTON_TEXT, SLIP_EMAIL_LINE } from "@/lib/packing-slip/email-html";
import { verifyPackingSlipToken } from "@/lib/packing-slip/token";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void };
  close(): Promise<void>;
};
type Sent = { to: string | string[]; subject: string; html?: string; attachments?: { filename: string; content: string }[] };

let mock: Mock;
let POST: (req: Request) => Promise<Response>;
let stripeLib: Stripe;
let confirmation: typeof import("@/lib/confirmation-email");
let extraLabel: typeof import("@/lib/inbound-labels/email");
const realFetch = globalThis.fetch;
const sent: Sent[] = [];
/** Refuse a send whose attachments match (Resend answers 422), to try the fallback. */
let refuse: ((body: Sent) => boolean) | null = null;
const SECRET = "whsec_test_packing_slip";
const SERVICE_KEY = "service-role-slip-test";

const ORDER = "00000000-0000-4000-8000-000000000501";
const order = (patch: Row = {}): Row => ({
  id: ORDER, order_number: "CD-4501", customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555",
  status: "awaiting_payment", payment_status: "pending", restoration_tier: "premium", inbound_method: "self_ship",
  ship_from_address: { street1: "1 Main St", city: "Newark", state: "NJ", zip: "07102" }, ship_to_address: {},
  subtotal_cents: 9380, shipping_cents: 0, total_cents: 10000, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false,
  gift_card_discount_cents: 0, discount_cents: 0, stripe_session_id: "cs_slip", stripe_payment_intent_id: null,
  created_at: "2026-11-27T15:00:00+00:00", updated_at: "2026-11-27T15:00:00+00:00",
  ...patch,
});
const cards = (orderId = ORDER): Row[] => [
  { id: "00000000-0000-4000-8000-0000000005c1", order_id: orderId, card_name: "Charizard", tier: null, status: "pending", created_at: "2026-11-27T15:00:01+00:00" },
  { id: "00000000-0000-4000-8000-0000000005c2", order_id: orderId, card_name: "Charizard", tier: null, status: "pending", created_at: "2026-11-27T15:00:02+00:00" },
  { id: "00000000-0000-4000-8000-0000000005c3", order_id: orderId, card_name: "Blastoise", tier: "ultra_premium", status: "pending", created_at: "2026-11-27T15:00:03+00:00" },
];

function session(patch: Partial<Stripe.Checkout.Session> & { metadata?: Record<string, string> }): Stripe.Checkout.Session {
  return {
    id: "cs_slip", object: "checkout.session", mode: "payment", status: "complete", payment_status: "paid",
    amount_total: 10000, amount_subtotal: 10000, currency: "usd", customer_email: "pat@example.com",
    customer_details: { email: "pat@example.com", name: "Pat Collector" }, payment_intent: "pi_slip",
    created: Math.floor(Date.now() / 1000) - 60, metadata: { order_id: ORDER, order_number: "CD-4501" },
    ...patch,
  } as unknown as Stripe.Checkout.Session;
}

let eventSeq = 0;
async function deliver(s: Stripe.Checkout.Session): Promise<{ status: number; body: Row }> {
  const payload = JSON.stringify({
    id: `evt_slip_${++eventSeq}`, object: "event", type: "checkout.session.completed", api_version: "2025-10-29.clover",
    created: Math.floor(Date.now() / 1000), data: { object: s },
  });
  const header = stripeLib.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  const res = await POST(new Request("http://localhost/api/webhooks/stripe", { method: "POST", body: payload, headers: { "stripe-signature": header } }));
  return { status: res.status, body: (await res.json()) as Row };
}

function load(tables: Record<string, Row[]>) {
  mock.store.load({
    tables: {
      orders: [], order_events: [], order_payment_links: [], stripe_webhook_claims: [], backlog_events: [], gift_cards: [],
      signatures: [], refunds: [], show_dropoffs: [], cards: [], restoration_settings: [{ tier: "premium", display_name: "Gold" }],
      ...tables,
    },
  });
  sent.length = 0;
  refuse = null;
}

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
  delete process.env.PACKING_SLIP_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  process.env.ADMIN_NOTIFY_EMAIL = "staff@example.com";
  process.env.ADMIN_NOTIFICATION_EMAIL = "alerts@example.com";
  process.env.SHIPPO_API_TOKEN = "shippo_test_placeholder";
  delete process.env.NEXT_PUBLIC_APP_URL;
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Sent;
      if (refuse?.(body)) {
        return new Response(JSON.stringify({ name: "validation_error", message: "Attachment refused", statusCode: 422 }), { status: 422, headers: { "Content-Type": "application/json" } });
      }
      sent.push(body);
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("https://api.goshippo.com/transactions")) {
      return Response.json({ status: "SUCCESS", label_url: "https://shippo.example/label.pdf", tracking_number: "9400SLIP", object_id: "tx_slip", tracking_url_provider: "https://track.example/9400SLIP" });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  ({ POST } = await import("@/app/api/webhooks/stripe/route"));
  ({ stripe: stripeLib } = await import("@/lib/stripe"));
  confirmation = await import("@/lib/confirmation-email");
  extraLabel = await import("@/lib/inbound-labels/email");
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

beforeEach(() => load({}));

const customerMail = (subject: RegExp) => {
  const m = sent.filter((x) => x.to === "pat@example.com" || (Array.isArray(x.to) && x.to.includes("pat@example.com"))).find((x) => subject.test(x.subject));
  assert.ok(m, `no customer email "${subject}" (sent: ${sent.map((x) => x.subject).join(" | ")})`);
  return m;
};

/** The slip in an email: the line, the button with this order's signed link, and the attached one-page letter PDF. */
async function checkSlip(m: Sent, orderNumber = "CD-4501", { attached = true } = {}) {
  const html = m.html ?? "";
  assert.ok(html.includes(SLIP_EMAIL_LINE), "the line");
  assert.ok(html.includes(`>${SLIP_BUTTON_TEXT}</a>`), "the button");
  const href = new RegExp(`href="https://thecarddoc1\\.com/api/orders/${orderNumber}/packing-slip\\?token=([A-Za-z0-9_-]+)"`).exec(html);
  assert.ok(href, "the button's link");
  assert.ok(verifyPackingSlipToken(orderNumber, href![1], SERVICE_KEY), "the link's token is this order's");
  const slip = (m.attachments ?? []).find((a) => a.filename === `packing-slip-${orderNumber}.pdf`);
  if (!attached) {
    assert.equal(slip, undefined, "no slip attached");
    return;
  }
  assert.ok(slip, `no packing-slip-${orderNumber}.pdf attached (${(m.attachments ?? []).map((a) => a.filename).join(", ")})`);
  const doc = await PDFDocument.load(Buffer.from(slip!.content, "base64"));
  assert.equal(doc.getPageCount(), 1);
  assert.deepEqual(doc.getPage(0).getSize(), { width: 612, height: 792 });
  assert.equal(doc.getTitle(), `Packing slip ${orderNumber}`);
}

test("webhook, restoration self-ship: the confirmation keeps its words and gets the slip (attached, button, line) under the ship-to steps", async () => {
  load({ orders: [order()], cards: cards() });
  const r = await deliver(session({}));
  assert.deepEqual(r.body, { received: true });
  assert.deepEqual(sent.map((m) => m.subject), ["📦 New Restoration Order #CD-4501 — Pat Collector", "Restoration Order Confirmed — The Card Doc #CD-4501"]);
  const m = customerMail(/Restoration Order Confirmed/);
  await checkSlip(m);
  const html = m.html ?? "";
  for (const kept of ["📬 Ship Your Cards To Us", "Write your order number <strong>#CD-4501</strong> on the inside", "View Your Order Status →", "Thank you for your restoration order."]) {
    assert.ok(html.includes(kept), `kept: ${kept}`);
  }
  assert.ok(html.indexOf("Ship Your Cards To Us") < html.indexOf(SLIP_EMAIL_LINE) && html.indexOf(SLIP_EMAIL_LINE) < html.indexOf("View Your Order Status"), "the slip comes after the steps, before the status button");
  assert.equal(sent[0].attachments, undefined, "the admin's email has no slip");
});

test("webhook, prepaid label: the label's steps and button stay, the slip is added", async () => {
  load({ orders: [order({ inbound_method: "buy_label" })], cards: cards() });
  await deliver(session({ metadata: { order_id: ORDER, order_number: "CD-4501", shipping_rate_object_id: "rate_1" } }));
  const m = customerMail(/Restoration Order Confirmed/);
  await checkSlip(m);
  const html = m.html ?? "";
  assert.ok(html.includes("📦 Your Prepaid Shipping Label Is Ready") && html.includes("⬇ Download Shipping Label (PDF)"));
  assert.ok(html.indexOf("Download Shipping Label") < html.indexOf(SLIP_EMAIL_LINE));
});

test("webhook, PSA prep: the prep confirmation gets the slip", async () => {
  load({ orders: [order({ restoration_tier: "prep_standard" })], cards: cards().map((c) => ({ ...c, tier: "prep" })) });
  await deliver(session({ metadata: { order_id: ORDER, order_number: "CD-4501", service_type: "prep" } }));
  const m = customerMail(/Prep Order Confirmed/);
  await checkSlip(m);
  assert.ok((m.html ?? "").includes("Thank you for your prep order."));
});

test("webhook: Resend refuses the attachment, so the confirmation goes again with the link only; no 'email failed' note", async () => {
  load({ orders: [order()], cards: cards() });
  refuse = (b) => (b.attachments ?? []).some((a) => a.filename.startsWith("packing-slip-"));
  await deliver(session({}));
  const m = customerMail(/Restoration Order Confirmed/);
  await checkSlip(m, "CD-4501", { attached: false });
  const failed = mock.store.table("order_events").filter((e) => e.order_id === ORDER && e.event_type === "email_failed");
  assert.equal(failed.length, 0);
});

test("webhook: an order with no cards on record still gets its slip (0 cards); a slip that can't be read never stops the email", async () => {
  load({ orders: [order()] });
  await deliver(session({}));
  await checkSlip(customerMail(/Restoration Order Confirmed/));
});

test("Resend Confirmation / Regenerate label: the slip for a shipped-in order (by id or number); none for a drop-off", async () => {
  load({ orders: [order({ status: "awaiting_cards", payment_status: "paid" })], cards: cards() });
  await confirmation.sendOrderConfirmationEmail({ id: ORDER, order_number: "CD-4501", customer_name: "Pat Collector", customer_email: "pat@example.com", shipping_label_url: null });
  await checkSlip(customerMail(/^Order Confirmed — The Card Doc #CD-4501$/));
  sent.length = 0;
  await confirmation.sendOrderConfirmationEmail({ order_number: "CD-4501", customer_name: "Pat Collector", customer_email: "pat@example.com", shipping_label_url: "https://shippo.example/label.pdf" });
  const m = customerMail(/^Order Confirmed/);
  await checkSlip(m);
  assert.ok((m.html ?? "").includes("Your Prepaid Shipping Label Is Ready"));

  sent.length = 0;
  load({ orders: [order({ status: "received", payment_status: "paid", inbound_method: "dropoff" })], cards: cards() });
  await confirmation.sendOrderConfirmationEmail({ id: ORDER, order_number: "CD-4501", customer_name: "Pat Collector", customer_email: "pat@example.com", shipping_label_url: null, inbound_method: "dropoff" });
  assert.equal(sent.length, 1);
  assert.ok(!(sent[0].html ?? "").includes(SLIP_EMAIL_LINE), "no slip for a drop-off");
  assert.equal(sent[0].attachments, undefined);

  // Refused attachment: sent again with the link only, nothing thrown
  load({ orders: [order({ status: "awaiting_cards", payment_status: "paid" })], cards: cards() });
  refuse = (b) => (b.attachments ?? []).length > 0;
  await confirmation.sendOrderConfirmationEmail({ id: ORDER, order_number: "CD-4501", customer_name: "Pat Collector", customer_email: "pat@example.com", shipping_label_url: null });
  await checkSlip(customerMail(/^Order Confirmed/), "CD-4501", { attached: false });
});

test("the extra inbound label email: the label's steps and tracking stay, the slip is added", async () => {
  load({ orders: [order({ status: "awaiting_cards", payment_status: "paid" })], cards: cards() });
  const err = await extraLabel.sendExtraLabelEmail({
    orderNumber: "CD-4501", customerName: "Pat Collector", customerEmail: "pat@example.com",
    labelLink: "https://thecarddoc1.com/api/shipping/inbound-label/abc", trackingNumber: "9400111",
  });
  assert.equal(err, null);
  const m = customerMail(/^Your New Prepaid Shipping Label for Order #CD-4501$/);
  await checkSlip(m);
  const html = m.html ?? "";
  assert.ok(html.includes("9400111") && html.includes("Print the label below and tape it to the outside"));
  assert.ok(html.indexOf("9400111") < html.indexOf(SLIP_EMAIL_LINE));
});
