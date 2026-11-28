/**
 * Extra inbound labels ("Buy another label to send cards in", lib/inbound-labels):
 * the pure rules (rate, insurance, refusals, the list, "another package is on
 * its way"), the purchase with its claim (a double tap or two phones never buy
 * two) against the in-memory Supabase stand-in with a fake Shippo and email,
 * what happens before the migration is applied, and the migration itself in
 * PGlite (rerunnable, one claim per order, RLS on). No real Shippo, database
 * or email.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  NOT_SET_UP_TEXT, STALE_CLAIM_MS, addressProblem, anotherPackageLines, canClearClaim, cleanNote, cleanRequestId, entryStatus,
  inboundInsuranceCents, inboundLabelEntries, inboundShipmentBody, isMissingInboundLabels, labelRefusal, labelTransactionBody,
  paidInboundService, pickInboundRate, purchasedEventText, shippoProblem, trackingPatch,
  type InboundLabelRow, type LabelOrder, type ShippoRate,
} from "@/lib/inbound-labels/rules";
import { extraLabelEmail } from "@/lib/inbound-labels/email";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

const rate = (id: string, provider: string, name: string, amount: string): ShippoRate => ({ object_id: id, provider, amount, servicelevel: { name, token: name.toLowerCase().replace(/\s+/g, "_") } });
const RATES = [
  rate("r-ups", "UPS", "Ground", "4.10"),
  rate("r-ga", "USPS", "Ground Advantage", "5.40"),
  rate("r-pm", "USPS", "Priority Mail", "9.85"),
  rate("r-fx", "FedEx", "2Day", "21.00"),
];
const ADDR = { name: "Pat Collector", street1: "12 Main St", street2: "", city: "Springfield", state: "NJ", zip: "07081", country: "US" };
const SHOP = { name: "The Card Doc", street1: "1 Shop Rd", street2: "", city: "Freehold", state: "NJ", zip: "07728", country: "US", phone: "5550001111", email: "shop@example.com" };

function labelRow(over: Partial<InboundLabelRow>): InboundLabelRow {
  return {
    id: "00000000-0000-4000-8000-0000000000l1", order_id: "o", request_id: "req-00000001", status: "purchased",
    carrier: "USPS", service: "Ground Advantage", tracking_number: "9400111", tracking_url: null, label_url: "https://shippo/label.pdf",
    shippo_shipment_id: null, shippo_rate_id: null, shippo_transaction_id: "tx1", cost_cents: 540, insurance_cents: 0, signature: false,
    note: null, created_by: "gavin", created_at: "2026-11-28T15:00:00.000Z", purchased_at: "2026-11-28T15:00:05.000Z",
    delivered_at: null, tracking_status: null, emailed_at: "2026-11-28T15:00:06.000Z", email_error: null, error: null,
    ...over,
  };
}

// ─── Pure rules ──────────────────────────────────────────────────────────────

test("rate: the service the customer paid for when Shippo offers it, else the cheapest USPS, else the cheapest", () => {
  assert.deepEqual(pickInboundRate(RATES, { carrier: "USPS", service: "Priority Mail" }), { rate: RATES[2], why: "paid" });
  assert.deepEqual(pickInboundRate(RATES, { carrier: "USPS", service: "Priority Mail Express" }), { rate: RATES[1], why: "cheapest_usps" }, "not offered: cheapest USPS");
  assert.deepEqual(pickInboundRate(RATES, null), { rate: RATES[1], why: "cheapest_usps" }, "self-ship: cheapest USPS, not the cheaper UPS");
  assert.deepEqual(pickInboundRate([RATES[3], RATES[0]], null), { rate: RATES[0], why: "cheapest" });
  assert.equal(pickInboundRate([], null), null);
  assert.equal(pickInboundRate([{ ...RATES[1], object_id: "" }, { ...RATES[2], amount: "n/a" }], null), null, "no usable rate");
  assert.deepEqual(paidInboundService({ inbound_carrier: " USPS ", inbound_service_level: "Priority Mail" }), { carrier: "USPS", service: "Priority Mail" });
  assert.equal(paidInboundService({ inbound_carrier: null, inbound_service_level: "  " }), null);
});

test("insurance and signature follow the first label (the webhook's rule)", () => {
  assert.equal(inboundInsuranceCents({ insurance_type: "round_trip", insurance_declared_value_cents: 50000 }), 50000);
  assert.equal(inboundInsuranceCents({ insurance_type: "inbound", insurance_declared_value_cents: 12345 }), 12345);
  assert.equal(inboundInsuranceCents({ insurance_type: "return", insurance_declared_value_cents: 50000 }), 0, "return insures only the trip back");
  assert.equal(inboundInsuranceCents({ insurance_type: "none", insurance_declared_value_cents: 50000 }), 0);
  assert.equal(inboundInsuranceCents({ insurance_type: "round_trip", insurance_declared_value_cents: 0 }), 0);
  assert.equal(inboundInsuranceCents({ insurance_type: null, insurance_declared_value_cents: 50000 }), 0);

  const plain = labelTransactionBody("r1", { insuranceCents: 0, signature: false, metadata: "Order CD-1 inbound label x" });
  assert.deepEqual(plain, { rate: "r1", label_file_type: "PDF_4x6", async: false, metadata: "Order CD-1 inbound label x" });
  const both = labelTransactionBody("r1", { insuranceCents: 50000, signature: true, metadata: "m".repeat(150) });
  assert.deepEqual(both.extra, { signature_confirmation: "STANDARD", insurance: { amount: "500.00", currency: "USD", provider: "SHIPPO", content: "Trading cards" } });
  assert.equal((both.metadata as string).length, 100, "Shippo's metadata limit");
});

test("refusals: paid orders only, never cancelled, a full US address", () => {
  const ok = { payment_status: "paid", status: "in_progress", ship_from_address: ADDR };
  assert.equal(labelRefusal(ok), null);
  assert.match(labelRefusal({ ...ok, payment_status: "pending" })!, /Only a paid order/);
  assert.match(labelRefusal({ ...ok, payment_status: "refunded" })!, /refunded/);
  assert.match(labelRefusal({ ...ok, status: "cancelled" })!, /cancelled/);
  assert.match(labelRefusal({ ...ok, ship_from_address: null })!, /no customer address/);
  assert.equal(addressProblem({ ...ADDR, zip: "", city: " " }), "The customer's address is missing its city, ZIP code. Fix it under Customer first.");
  assert.match(addressProblem({ ...ADDR, country: "CA" })!, /outside the US/);
  assert.equal(addressProblem({ ...ADDR, country: undefined }), null, "no country = US");
  assert.equal(addressProblem({ ...ADDR, state: "PR" }), null, "Puerto Rico is a US state code here");
});

test("note and tap id are checked", () => {
  assert.equal(cleanNote("  second   batch "), "second batch");
  assert.equal(cleanNote(""), null);
  assert.equal(cleanNote(undefined), null);
  assert.equal(cleanNote("x".repeat(121)), false);
  assert.equal(cleanNote(5), false);
  assert.equal(cleanRequestId("6f1c2b0a-9d1e-4c55-8a71-0c2b4f6e7d10"), "6f1c2b0a-9d1e-4c55-8a71-0c2b4f6e7d10");
  assert.equal(cleanRequestId("short"), null);
  assert.equal(cleanRequestId("has space 123456"), null);
  assert.equal(cleanRequestId(12345678), null);
});

test("the shipment goes from the customer's address on the order to the shop", () => {
  const order = { customer_name: "Pat Collector", customer_email: "", customer_phone: "555-1234", ship_from_address: { ...ADDR, name: "" } } as unknown as LabelOrder;
  const body = inboundShipmentBody(order, SHOP);
  assert.deepEqual(body.address_from, { name: "Pat Collector", street1: "12 Main St", street2: "", city: "Springfield", state: "NJ", zip: "07081", country: "US", phone: "555-1234", email: "shop@example.com" });
  assert.deepEqual(body.address_to, SHOP);
  assert.deepEqual(body.parcels, [{ length: "12", width: "9", height: "2", distance_unit: "in", weight: "1", mass_unit: "lb" }]);
  assert.equal(body.async, false);
});

test("Shippo's problems read as one line; a missing table is recognised", () => {
  assert.equal(shippoProblem({ messages: [{ text: "Address not found" }, { text: "Try again" }] }, "x"), "Address not found; Try again");
  assert.equal(shippoProblem({ detail: "Invalid token" }, "x"), "Invalid token");
  assert.equal(shippoProblem({}, "status ERROR"), "status ERROR");
  for (const code of ["42P01", "PGRST205", "42703", "PGRST204"]) assert.ok(isMissingInboundLabels({ code }), code);
  assert.ok(isMissingInboundLabels({ message: "Could not find the table 'public.inbound_labels' in the schema cache" }));
  assert.ok(!isMissingInboundLabels({ code: "23505", message: "duplicate key" }));
  assert.ok(!isMissingInboundLabels(null));
  assert.match(NOT_SET_UP_TEXT, /labels history isn't set up yet/);
  assert.equal(
    purchasedEventText({ number: 2, by: "gavin", note: "second batch", carrier: "USPS", service: "Ground Advantage", costCents: 540, trackingNumber: "9400111" }),
    "Inbound label 2 bought by gavin (second batch): USPS Ground Advantage, $5.40. Tracking: 9400111. Another package for this order; the order's status doesn't change.",
  );
});

test("the list: the first label, then each extra; only bought labels are numbered", () => {
  const now = Date.parse("2026-11-28T16:00:00Z");
  const rows = [
    labelRow({ id: "b", created_at: "2026-11-28T15:30:00.000Z", note: "forgot a card" }),
    labelRow({ id: "a", status: "failed", created_at: "2026-11-28T15:00:00.000Z", error: "Shippo refused the label: bad address", tracking_number: null, label_url: null }),
    labelRow({ id: "c", status: "claimed", created_at: "2026-11-28T15:59:00.000Z", tracking_number: null, label_url: null, emailed_at: null }),
    labelRow({ id: "d", status: "claimed", created_at: "2026-11-28T15:40:00.000Z", tracking_number: null, label_url: null, emailed_at: null }),
  ];
  const order = { shipping_label_url: "https://shippo/first.pdf", inbound_tracking_number: "9400000", inbound_carrier: "USPS", inbound_service_level: "Priority Mail", firstLabelPath: "/api/shipping/label/o" };
  const entries = inboundLabelEntries(order, rows, now);
  assert.deepEqual(entries.map((e) => [e.id, e.number, e.status, e.labelPath]), [
    ["first", 1, "purchased", "/api/shipping/label/o"],
    ["a", null, "failed", null],
    ["b", 2, "purchased", "/api/shipping/inbound-label/b"],
    ["d", null, "unfinished", null],
    ["c", null, "buying", null],
  ]);
  assert.equal(entries[0].trackingUrl, "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400000");
  // Without a first label (self-ship), the first extra is label 1
  assert.deepEqual(inboundLabelEntries({ firstLabelPath: "/x" }, [rows[0]], now).map((e) => e.number), [1]);
  assert.equal(entryStatus({ status: "claimed", created_at: "2026-11-28T15:59:30.000Z", error: "Shippo didn't answer" }, now), "unfinished", "unknown outcome");
  assert.ok(canClearClaim({ status: "claimed", created_at: new Date(now - STALE_CLAIM_MS).toISOString(), error: null }, now));
  assert.ok(!canClearClaim({ status: "claimed", created_at: new Date(now - 1000).toISOString(), error: null }, now));
  assert.ok(!canClearClaim({ status: "purchased", created_at: "2026-11-01T00:00:00Z", error: "x" }, now));
});

test("another package is on its way: bought extras not delivered, and delivered this week", () => {
  const now = Date.parse("2026-11-30T16:00:00Z");
  const entries = inboundLabelEntries({ shipping_label_url: "https://shippo/first.pdf", inbound_tracking_number: "9400000", inbound_carrier: "USPS", firstLabelPath: "/f" }, [
    labelRow({ id: "x1", note: "second batch" }),
    labelRow({ id: "x2", created_at: "2026-11-28T15:10:00.000Z", tracking_number: "9400222", delivered_at: "2026-11-30T14:00:00.000Z" }),
    labelRow({ id: "x3", created_at: "2026-11-01T15:10:00.000Z", tracking_number: "9400333", delivered_at: "2026-11-05T14:00:00.000Z" }),
    labelRow({ id: "x4", status: "failed", created_at: "2026-11-28T15:20:00.000Z" }),
  ], now);
  // x3 was delivered weeks ago and x4 bought nothing: neither is pointed out
  assert.deepEqual(anotherPackageLines(entries, now).map((l) => [l.id, l.tone, l.text]), [
    ["x1", "coming", "Another package is on its way (tracking 9400111, USPS). Note: second batch."],
    ["x2", "arrived", "Another package was delivered Nov 30 (tracking 9400222, USPS)."],
  ]);
  assert.deepEqual(anotherPackageLines(inboundLabelEntries({ shipping_label_url: "https://shippo/first.pdf", firstLabelPath: "/f" }, [], now), now), [], "the first label is the order's own package");
});

test("tracking: delivered_at is set once, the status follows Shippo", () => {
  const at = "2026-11-30T15:00:00.000Z";
  assert.deepEqual(trackingPatch({ tracking_status: null, delivered_at: null }, "TRANSIT", at), { tracking_status: "TRANSIT" });
  assert.deepEqual(trackingPatch({ tracking_status: "TRANSIT", delivered_at: null }, "DELIVERED", at), { tracking_status: "DELIVERED", delivered_at: at });
  assert.equal(trackingPatch({ tracking_status: "DELIVERED", delivered_at: "2026-11-29T00:00:00Z" }, "DELIVERED", at), null);
  assert.equal(trackingPatch({ tracking_status: "TRANSIT", delivered_at: null }, null, at), null);
});

test("the customer's email: the label's link and tracking, the first label email's steps, no staff note", () => {
  const { subject, html } = extraLabelEmail({ orderNumber: "CD-2549", customerName: "Pat <b>Collector</b>", labelLink: "https://thecarddoc1.com/api/shipping/inbound-label/abc", trackingNumber: "9400111" });
  assert.equal(subject, "Your New Prepaid Shipping Label for Order #CD-2549");
  assert.ok(html.includes("Hi Pat!"));
  assert.ok(!html.includes("<b>Collector"), "the name is escaped");
  assert.ok(html.includes('href="https://thecarddoc1.com/api/shipping/inbound-label/abc"'));
  assert.ok(html.includes("📦 Your Prepaid Shipping Label Is Ready"));
  assert.ok(html.includes("Print the label below and tape it to the outside"));
  assert.ok(html.includes("9400111"));
  assert.ok(html.includes("/orders/CD-2549"));
});

// ─── The purchase, against the Supabase stand-in ────────────────────────────

let mock: Mock;
let admin: SupabaseClient;
let svc: typeof import("@/lib/inbound-labels/server");
let data: typeof import("@/lib/inbound-labels/data");

const PAID = "00000000-0000-4000-8000-00000000f001";   // self-ship, paid
const PREPAID = "00000000-0000-4000-8000-00000000f002"; // prepaid label, Priority Mail, round-trip insurance, signature
const UNPAID = "00000000-0000-4000-8000-00000000f003";
const REFUSING = "00000000-0000-4000-8000-00000000f004";
const FLAKY = "00000000-0000-4000-8000-00000000f005";
const ORDER = (id: string, number: string, over: Row = {}): Row => ({
  id, order_number: number, customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555", status: "in_progress",
  payment_status: "paid", inbound_method: "self_ship", ship_from_address: ADDR, ship_to_address: ADDR, subtotal_cents: 0, total_cents: 0,
  refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, created_at: "2026-11-20T15:00:00+00:00",
  shipping_label_url: null, inbound_tracking_number: null, inbound_carrier: null, inbound_service_level: null, insurance_type: null,
  insurance_declared_value_cents: null, add_signature_confirmation: false, ...over,
});

/** A fake Shippo: records calls; `hold` makes createShipment wait until released. */
function fakeShippo(opts: { tx?: (body: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>; rates?: ShippoRate[] } = {}) {
  const calls = { shipments: [] as Record<string, unknown>[], transactions: [] as Record<string, unknown>[] };
  let release: () => void = () => {};
  let gate: Promise<void> | null = null;
  let n = 0;
  return {
    calls,
    hold() { gate = new Promise((r) => { release = r; }); },
    release() { release(); gate = null; },
    api: {
      async createShipment(body: Record<string, unknown>) {
        calls.shipments.push(body);
        if (gate) await gate;
        return { object_id: `shp_${calls.shipments.length}`, rates: opts.rates ?? RATES };
      },
      async createTransaction(body: Record<string, unknown>) {
        calls.transactions.push(body);
        if (opts.tx) return opts.tx(body);
        n++;
        return { status: "SUCCESS", object_id: `tx_${n}`, label_url: `https://shippo-delivery.example/label_${n}.pdf?Expires=4102444800`, tracking_number: `94001110000${n}`, tracking_url_provider: `https://tools.usps.com/go/TrackConfirmAction?tLabels=94001110000${n}` };
      },
      async getTransaction() { return null; },
    },
  };
}

function fakeEmail(fail?: string) {
  const sent: { orderNumber: string; customerEmail: string; labelLink: string; trackingNumber: string | null }[] = [];
  return { sent, send: async (p: (typeof sent)[number] & { customerName: string | null }) => { sent.push(p); return fail ?? null; } };
}

const rowsOf = (orderId: string) => mock.store.table("inbound_labels").filter((r) => r.order_id === orderId);
const eventsOf = (orderId: string) => mock.store.table("order_events").filter((e) => e.order_id === orderId);
const orderRow = (id: string) => mock.store.table("orders").find((o) => o.id === id)!;

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  mock.store.load({
    tables: {
      orders: [
        ORDER(PAID, "CD-4001"),
        ORDER(PREPAID, "CD-4002", {
          inbound_method: "buy_label", shipping_label_url: "https://shippo-delivery.example/first.pdf", inbound_tracking_number: "9400999",
          inbound_carrier: "USPS", inbound_service_level: "Priority Mail", insurance_type: "round_trip", insurance_declared_value_cents: 50000,
          add_signature_confirmation: true, status: "received",
        }),
        ORDER(UNPAID, "CD-4003", { payment_status: "pending", status: "awaiting_payment" }),
        ORDER(REFUSING, "CD-4004"),
        ORDER(FLAKY, "CD-4005"),
      ],
      order_events: [], inbound_labels: [],
    },
  });
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  process.env.NEXT_PUBLIC_APP_URL = "https://thecarddoc1.com";
  svc = await import("@/lib/inbound-labels/server");
  data = await import("@/lib/inbound-labels/data");
});

after(async () => {
  await mock?.close();
});

test("buy: claims, buys the cheapest USPS rate for a self-ship order, saves it, logs it for staff, emails the permanent link", async () => {
  const shippo = fakeShippo();
  const email = fakeEmail();
  const r = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "tap-00000001", note: " second batch ", by: "gavin" }, { shippo: shippo.api, sendEmail: email.send, shop: SHOP });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.equal(r.number, 1, "no first label on a self-ship order");
  assert.equal(r.repeated, false);
  assert.equal(r.emailed, true);
  assert.equal(r.saveError, null);
  assert.equal(shippo.calls.transactions.length, 1);
  assert.equal(shippo.calls.transactions[0].rate, "r-ga");
  assert.equal(shippo.calls.transactions[0].extra, undefined, "no insurance or signature on this order");
  assert.match(shippo.calls.transactions[0].metadata as string, /^Order CD-4001 inbound label /);
  assert.equal((shippo.calls.shipments[0].address_from as Row).zip, "07081");
  assert.equal((shippo.calls.shipments[0].address_to as Row).zip, "07728");

  const [row] = rowsOf(PAID);
  assert.equal(row.status, "purchased");
  assert.equal(row.note, "second batch");
  assert.equal(row.created_by, "gavin");
  assert.equal(row.carrier, "USPS");
  assert.equal(row.service, "Ground Advantage");
  assert.equal(row.cost_cents, 540);
  assert.equal(row.tracking_number, "940011100001");
  assert.equal(row.shippo_transaction_id, "tx_1");
  assert.equal(row.shippo_rate_id, "r-ga");
  assert.ok(row.purchased_at && row.emailed_at);

  assert.deepEqual(email.sent.map((e) => [e.customerEmail, e.labelLink, e.trackingNumber]), [
    ["pat@example.com", `https://thecarddoc1.com/api/shipping/inbound-label/${row.id}`, "940011100001"],
  ]);
  const ev = eventsOf(PAID);
  assert.deepEqual(ev.map((e) => [e.event_type, e.is_customer_visible]), [["inbound_label_purchased", false], ["label_emailed", false]]);
  assert.match(ev[0].description as string, /^Inbound label 1 bought by gavin \(second batch\): USPS Ground Advantage, \$5\.40\. Tracking: 940011100001\./);

  // The order itself is untouched: its first-label columns and its status
  const o = orderRow(PAID);
  assert.equal(o.shipping_label_url, null);
  assert.equal(o.inbound_tracking_number, null);
  assert.equal(o.status, "in_progress");
});

test("the same tap again buys nothing: it gets the label it already bought", async () => {
  const shippo = fakeShippo();
  const email = fakeEmail();
  const r = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "tap-00000001", note: "second batch", by: "gavin" }, { shippo: shippo.api, sendEmail: email.send, shop: SHOP });
  assert.ok(r.ok && r.repeated && r.number === 1 && r.emailed);
  assert.equal(shippo.calls.shipments.length + shippo.calls.transactions.length, 0, "no Shippo call");
  assert.equal(email.sent.length, 0, "no second email");
  assert.equal(rowsOf(PAID).length, 1);
});

test("two taps at once (two phones): exactly one label is bought, the other is told one is being bought", async () => {
  const shippo = fakeShippo();
  const email = fakeEmail();
  shippo.hold();
  const deps = { shippo: shippo.api, sendEmail: email.send, shop: SHOP };
  const first = svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "phone-a-0001", by: "gavin" }, deps);
  // Wait until the first holds its claim (it is waiting on Shippo)
  for (let i = 0; i < 100 && shippo.calls.shipments.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  const second = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "phone-b-0001", by: "sam" }, deps);
  assert.ok(!second.ok && second.status === 409, JSON.stringify(second));
  if (second.ok) return;
  assert.match(second.error, /Another label for this order is being bought right now \(started at .* by gavin\)/);
  assert.equal(second.inProgress?.canClear, false);
  // The same tap as the one in flight: told to wait, nothing bought
  const sameAgain = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "phone-a-0001", by: "gavin" }, deps);
  assert.ok(!sameAgain.ok && /still being bought/.test(sameAgain.error));
  shippo.release();
  const done = await first;
  assert.ok(done.ok && done.number === 2);
  assert.equal(shippo.calls.transactions.length, 1, "one purchase");
  assert.deepEqual(rowsOf(PAID).map((r) => r.status).sort(), ["purchased", "purchased"]);
  assert.equal(email.sent.length, 1);
});

test("a prepaid-label order: the paid service, the first label's insurance and signature; the first label stays on the order", async () => {
  const shippo = fakeShippo();
  const email = fakeEmail();
  const r = await svc.buyExtraInboundLabel(admin, { orderId: PREPAID, requestId: "tap-prepaid-1", note: "forgot a card", by: "gavin" }, { shippo: shippo.api, sendEmail: email.send, shop: SHOP });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.equal(r.number, 2, "after the order's own label");
  const tx = shippo.calls.transactions[0];
  assert.equal(tx.rate, "r-pm", "Priority Mail, what the customer paid for");
  assert.deepEqual(tx.extra, { signature_confirmation: "STANDARD", insurance: { amount: "500.00", currency: "USD", provider: "SHIPPO", content: "Trading cards" } });
  const [row] = rowsOf(PREPAID);
  assert.equal(row.insurance_cents, 50000);
  assert.equal(row.signature, true);
  const o = orderRow(PREPAID);
  assert.equal(o.shipping_label_url, "https://shippo-delivery.example/first.pdf");
  assert.equal(o.inbound_tracking_number, "9400999");
  assert.equal(o.status, "received");

  const listed = await data.loadInboundLabels(admin, PREPAID);
  assert.ok(listed.ok && listed.rows.length === 1);
  if (!listed.ok) return;
  const entries = inboundLabelEntries({ ...o, firstLabelPath: `/api/shipping/label/${PREPAID}` } as never, listed.rows);
  assert.deepEqual(entries.map((e) => [e.number, e.first, e.trackingNumber]), [[1, true, "9400999"], [2, false, row.tracking_number]]);
  assert.deepEqual(anotherPackageLines(entries).map((l) => l.tone), ["coming"]);
});

test("Shippo refuses: nothing bought, the claim is let go, staff see why, no email; the next tap works", async () => {
  const refusing = fakeShippo({ tx: () => ({ status: "ERROR", messages: [{ text: "Insufficient account balance" }] }) });
  const email = fakeEmail();
  const r = await svc.buyExtraInboundLabel(admin, { orderId: REFUSING, requestId: "tap-refused-1", by: "gavin" }, { shippo: refusing.api, sendEmail: email.send, shop: SHOP });
  assert.ok(!r.ok && r.status === 502);
  if (r.ok) return;
  assert.equal(r.error, "Shippo refused the label: Insufficient account balance");
  assert.deepEqual(rowsOf(REFUSING).map((x) => [x.status, x.error]), [["failed", "Shippo refused the label: Insufficient account balance"]]);
  assert.deepEqual(eventsOf(REFUSING).map((e) => [e.event_type, e.is_customer_visible]), [["label_failed", false]]);
  assert.equal(email.sent.length, 0);
  // The same tap again doesn't retry the purchase
  const again = await svc.buyExtraInboundLabel(admin, { orderId: REFUSING, requestId: "tap-refused-1", by: "gavin" }, { shippo: refusing.api, sendEmail: email.send, shop: SHOP });
  assert.ok(!again.ok && /didn't buy a label/.test(again.error));
  assert.equal(refusing.calls.transactions.length, 1);
  // A new tap buys
  const ok = await svc.buyExtraInboundLabel(admin, { orderId: REFUSING, requestId: "tap-refused-2", by: "gavin" }, { shippo: fakeShippo().api, sendEmail: email.send, shop: SHOP });
  assert.ok(ok.ok && ok.number === 1, "a failed try has no number");
});

test("Shippo doesn't answer: the claim stays (it may have bought), later taps are held until staff clear it", async () => {
  const silent = fakeShippo({ tx: () => { throw new Error("socket hang up"); } });
  const email = fakeEmail();
  const deps = { shippo: silent.api, sendEmail: email.send, shop: SHOP };
  const r = await svc.buyExtraInboundLabel(admin, { orderId: REFUSING, requestId: "tap-lost-0001", by: "gavin" }, deps);
  assert.ok(!r.ok && r.status === 502 && r.inProgress?.canClear);
  if (r.ok) return;
  assert.match(r.error, /isn't known whether the label was bought.*Check Shippo's transactions for order CD-4004/);
  const claim = rowsOf(REFUSING).find((x) => x.request_id === "tap-lost-0001")!;
  assert.equal(claim.status, "claimed");

  const blocked = await svc.buyExtraInboundLabel(admin, { orderId: REFUSING, requestId: "tap-lost-0002", by: "sam" }, deps);
  assert.ok(!blocked.ok && blocked.status === 409 && blocked.inProgress?.canClear && blocked.inProgress.id === claim.id);
  if (blocked.ok) return;
  assert.match(blocked.error, /never finished.*if none was bought, clear it/);
  assert.equal(silent.calls.transactions.length, 1, "nothing more was bought");

  // Clearing: only that order's unfinished claim; then another label can be bought
  assert.equal((await svc.clearUnfinishedClaim(admin, { orderId: PAID, labelId: claim.id as string, by: "gavin" })).ok, false, "another order's label");
  const cleared = await svc.clearUnfinishedClaim(admin, { orderId: REFUSING, labelId: claim.id as string, by: "gavin" });
  assert.ok(cleared.ok);
  assert.equal(rowsOf(REFUSING).find((x) => x.id === claim.id)!.status, "failed");
  assert.match(rowsOf(REFUSING).find((x) => x.id === claim.id)!.error as string, /^Cleared by gavin: no label was bought/);
  const twice = await svc.clearUnfinishedClaim(admin, { orderId: REFUSING, labelId: claim.id as string, by: "gavin" });
  assert.ok(!twice.ok && twice.status === 409);
  const next = await svc.buyExtraInboundLabel(admin, { orderId: REFUSING, requestId: "tap-lost-0003", by: "gavin" }, { ...deps, shippo: fakeShippo().api });
  assert.ok(next.ok && next.number === 2);
});

test("Shippo's server fails mid-purchase (5xx): kept as unknown, never let go as if nothing was bought", async () => {
  const flaky = fakeShippo({ tx: () => ({ detail: "Bad gateway", http_status: 502 }) });
  const r = await svc.buyExtraInboundLabel(admin, { orderId: FLAKY, requestId: "tap-5xx-00001", by: "gavin" }, { shippo: flaky.api, sendEmail: fakeEmail().send, shop: SHOP });
  assert.ok(!r.ok && r.status === 502 && r.inProgress?.canClear);
  if (r.ok) return;
  assert.match(r.error, /HTTP 502.*isn't known whether the label was bought/);
  assert.equal(rowsOf(FLAKY)[0].status, "claimed");
  // A 4xx is a refusal: nothing bought, the claim is let go
  await svc.clearUnfinishedClaim(admin, { orderId: FLAKY, labelId: rowsOf(FLAKY)[0].id as string, by: "gavin" });
  const refused = await svc.buyExtraInboundLabel(admin, { orderId: FLAKY, requestId: "tap-4xx-00001", by: "gavin" }, { shippo: fakeShippo({ tx: () => ({ detail: "Invalid rate", http_status: 400 }) }).api, sendEmail: fakeEmail().send, shop: SHOP });
  assert.ok(!refused.ok && refused.error === "Shippo refused the label: Invalid rate" && !refused.inProgress);
  assert.deepEqual(rowsOf(FLAKY).map((x) => x.status), ["failed", "failed"]);
});

test("a fresh claim can't be cleared; a bought label can't be cleared", async () => {
  const now = Date.now();
  const fresh = { id: "00000000-0000-4000-8000-00000000c0c0", order_id: PAID, request_id: "fresh-claim-1", status: "claimed", created_at: new Date(now).toISOString() };
  await fetch(`${mock.url}/__rows/inbound_labels`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([{ ...fresh, order_id: UNPAID }]) });
  const r = await svc.clearUnfinishedClaim(admin, { orderId: UNPAID, labelId: fresh.id, by: "gavin" }, now + 1000);
  assert.ok(!r.ok && r.status === 409 && /still being bought/.test(r.error));
  const later = await svc.clearUnfinishedClaim(admin, { orderId: UNPAID, labelId: fresh.id, by: "gavin" }, now + STALE_CLAIM_MS + 1000);
  assert.ok(later.ok, "cut off: clearable");
  const bought = rowsOf(PAID).find((x) => x.status === "purchased")!;
  const no = await svc.clearUnfinishedClaim(admin, { orderId: PAID, labelId: bought.id as string, by: "gavin" });
  assert.ok(!no.ok && /bought already/.test(no.error));
});

test("refused before any claim: unpaid, a bad tap id, a long note, no such order", async () => {
  const shippo = fakeShippo();
  const deps = { shippo: shippo.api, sendEmail: fakeEmail().send, shop: SHOP };
  const before = mock.store.table("inbound_labels").length;
  const unpaid = await svc.buyExtraInboundLabel(admin, { orderId: UNPAID, requestId: "tap-unpaid-01", by: "gavin" }, deps);
  assert.ok(!unpaid.ok && unpaid.status === 400 && /Only a paid order/.test(unpaid.error));
  const badId = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "x", by: "gavin" }, deps);
  assert.ok(!badId.ok && badId.status === 400);
  const longNote = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "tap-long-note", note: "n".repeat(121), by: "gavin" }, deps);
  assert.ok(!longNote.ok && /120 characters/.test(longNote.error));
  const none = await svc.buyExtraInboundLabel(admin, { orderId: "00000000-0000-4000-8000-0000000fffff", requestId: "tap-none-0001", by: "gavin" }, deps);
  assert.ok(!none.ok && none.status === 404);
  const noShop = await svc.buyExtraInboundLabel(admin, { orderId: PAID, requestId: "tap-noshop-01", by: "gavin" }, { ...deps, shop: { ...SHOP, street1: "" } });
  assert.ok(!noShop.ok && /BUSINESS_SHIPPING_/.test(noShop.error));
  assert.equal(mock.store.table("inbound_labels").length, before, "no claim row");
  assert.equal(shippo.calls.shipments.length, 0, "Shippo never asked");
});

test("the email fails: the label is still bought and saved, and staff are told to send the link", async () => {
  const email = fakeEmail("You can only send testing emails to your own address");
  const r = await svc.buyExtraInboundLabel(admin, { orderId: PREPAID, requestId: "tap-email-fail", by: "gavin" }, { shippo: fakeShippo().api, sendEmail: email.send, shop: SHOP });
  assert.ok(r.ok && !r.emailed && r.emailError === "You can only send testing emails to your own address");
  if (!r.ok) return;
  const row = rowsOf(PREPAID).find((x) => x.id === r.label.id)!;
  assert.equal(row.status, "purchased");
  assert.equal(row.email_error, "You can only send testing emails to your own address");
  assert.equal(row.emailed_at ?? null, null);
  const last = eventsOf(PREPAID).at(-1)!;
  assert.equal(last.event_type, "label_email_failed");
});

test("the permanent link serves the stored label, and a re-signed one once Shippo's link expires", async () => {
  const bought = rowsOf(PAID).find((x) => x.status === "purchased")!;
  assert.equal(await data.workingExtraLabelUrl(admin, bought.id as string), bought.label_url);
  const expired = "https://shippo-delivery.example/old.pdf?Expires=1000";
  await admin.from("inbound_labels").update({ label_url: expired }).eq("id", bought.id as string);
  const resigned = await data.workingExtraLabelUrl(admin, bought.id as string, {
    createShipment: async () => ({}), createTransaction: async () => ({}),
    getTransaction: async (id) => ({ object_id: id, label_url: "https://shippo-delivery.example/new.pdf?Expires=4102444800" }),
  });
  assert.equal(resigned, "https://shippo-delivery.example/new.pdf?Expires=4102444800");
  assert.equal(rowsOf(PAID).find((x) => x.id === bought.id)!.label_url, resigned, "saved");
  const failed = rowsOf(REFUSING).find((x) => x.status === "failed")!;
  assert.equal(await data.workingExtraLabelUrl(admin, failed.id as string), null, "no label for a failed try");
  assert.equal(await data.workingExtraLabelUrl(admin, "00000000-0000-4000-8000-0000000fffff"), null);
});

test("before the migration: nothing is claimed or bought, and the button's sentence explains why", async () => {
  // PostgREST's answer for a table it doesn't have, for inbound_labels only
  const missing: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/rest/v1/inbound_labels")) {
      return new Response(JSON.stringify({ code: "PGRST205", details: null, hint: null, message: "Could not find the table 'public.inbound_labels' in the schema cache" }), { status: 404, headers: { "content-type": "application/json" } });
    }
    return fetch(input, init);
  };
  const bare = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false }, global: { fetch: missing } });
  const shippo = fakeShippo();
  const r = await svc.buyExtraInboundLabel(bare, { orderId: PAID, requestId: "tap-no-table-1", by: "gavin" }, { shippo: shippo.api, sendEmail: fakeEmail().send, shop: SHOP });
  assert.ok(!r.ok && r.status === 503 && r.notSetUp && r.error === NOT_SET_UP_TEXT);
  assert.equal(shippo.calls.shipments.length + shippo.calls.transactions.length, 0, "never buys without a claim");
  const listed = await data.loadInboundLabels(bare, PAID);
  assert.ok(!listed.ok && listed.notSetUp);
  assert.equal(await data.workingExtraLabelUrl(bare, "00000000-0000-4000-8000-0000000fffff"), null);
  const cleared = await svc.clearUnfinishedClaim(bare, { orderId: PAID, labelId: "00000000-0000-4000-8000-0000000fffff", by: null });
  assert.ok(!cleared.ok && cleared.notSetUp);
});

// ─── The migration, in a real PostgreSQL (PGlite) ───────────────────────────

type PgLite = { exec(sql: string): Promise<unknown>; query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> };
const pglite = await import("@electric-sql/pglite" as string).catch(() => null) as { PGlite: new () => PgLite } | null;

test("migration: additive and rerunnable, one claim per order, RLS on with no policies", { skip: pglite ? false : "PGlite isn't installed" }, async () => {
  const db = new pglite!.PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create table orders (id uuid primary key default gen_random_uuid(), order_number text);
  `);
  const sql = readFileSync(path.join(process.cwd(), "supabase/migrations/20261128_inbound_labels.sql"), "utf8");
  await db.exec(sql);
  await db.exec(sql); // rerun
  const o = "00000000-0000-0000-0000-0000000000a1";
  await db.exec(`insert into orders (id, order_number) values ('${o}', 'CD-1')`);
  const claim = (req: string, status = "claimed") => db.query("insert into inbound_labels (order_id, request_id, status) values ($1, $2, $3) returning id, status, created_at", [o, req, status]);
  const first = await claim("tap-0000001");
  assert.equal((first.rows[0] as { status: string }).status, "claimed");
  await assert.rejects(claim("tap-0000002"), /inbound_labels_one_claim_per_order/, "a second claim while one is in flight");
  await assert.rejects(claim("tap-0000001", "failed"), /inbound_labels_order_request_key/, "the same tap twice");
  await db.query("update inbound_labels set status = 'purchased' where request_id = 'tap-0000001'");
  await claim("tap-0000002");
  await db.query("update inbound_labels set status = 'failed' where request_id = 'tap-0000002'");
  await claim("tap-0000003");
  await assert.rejects(claim("short"), /check/, "request id length");
  await assert.rejects(claim("tap-0000004", "lost"), /check/, "status values");
  await assert.rejects(db.query("insert into inbound_labels (order_id, request_id, status, note) values ($1, 'tap-0000005', 'failed', $2)", [o, "n".repeat(121)]), /check/);
  const rls = await db.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where relname = 'inbound_labels'");
  assert.equal(rls.rows[0].relrowsecurity, true);
  const policies = await db.query<{ n: number }>("select count(*)::int n from pg_policies where tablename = 'inbound_labels'");
  assert.equal(policies.rows[0].n, 0);
  // Deleting the order takes its labels
  await db.exec(`delete from orders where id = '${o}'`);
  const left = await db.query<{ n: number }>("select count(*)::int n from inbound_labels");
  assert.equal(left.rows[0].n, 0);
});
