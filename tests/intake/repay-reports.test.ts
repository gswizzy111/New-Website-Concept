/**
 * Reports with a payment link (lib/sales-report.ts, app/admin/tax/tax-rows.ts):
 * an order paid, refunded in full, then paid again by a link counts its own
 * sale on the day it was first paid, the refund on the day the money went
 * back, and the link's payment on its own day, with the same share of each of
 * the order's parts. Against the in-memory Supabase stand-in.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let admin: SupabaseClient;
let report: typeof import("@/lib/sales-report");
let tax: typeof import("@/app/admin/tax/tax-rows");

const ORDER = "00000000-0000-4000-8000-000000000301";
const OTHER = "00000000-0000-4000-8000-000000000302";

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  const base = {
    customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: "555", ship_to_address: {},
    ship_from_address: { city: "Newark", state: "NJ", country: "US" }, restoration_tier: "premium", inbound_method: "self_ship",
    slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0, discount_cents: 0,
  };
  mock.store.load({
    tables: {
      orders: [
        // $90.00 + $4.04 shipping + $5.96 tax = $100.00; refunded, then paid again by a $100.00 link (total $200.00)
        { ...base, id: ORDER, order_number: "CD-6001", status: "in_progress", payment_status: "paid", subtotal_cents: 9000, shipping_cents: 404, total_cents: 20000, refunded_cents: 10000, created_at: "2026-11-01T14:00:00+00:00" },
        // An ordinary order with added cards, to check nothing else moved
        { ...base, id: OTHER, order_number: "CD-6002", status: "awaiting_cards", payment_status: "paid", subtotal_cents: 10000, shipping_cents: 0, total_cents: 16000, refunded_cents: 0, created_at: "2026-11-02T14:00:00+00:00" },
      ],
      order_events: [
        { id: "00000000-0000-4000-8000-00000000e001", order_id: ORDER, event_type: "payment_received", description: "Payment confirmed via Stripe", created_at: "2026-11-01T14:01:00+00:00" },
        { id: "00000000-0000-4000-8000-00000000e002", order_id: ORDER, event_type: "payment_link_paid", description: "Payment received — $100.00 through a new payment link", created_at: "2026-11-10T15:00:00+00:00", metadata: { amount_cents: 10000 } },
        { id: "00000000-0000-4000-8000-00000000e003", order_id: OTHER, event_type: "payment_received", description: "Payment confirmed via Stripe", created_at: "2026-11-02T14:01:00+00:00" },
        { id: "00000000-0000-4000-8000-00000000e004", order_id: OTHER, event_type: "cards_added", description: "Customer added 1 card — additional payment of $53.00 received", created_at: "2026-11-03T14:00:00+00:00" },
      ],
      refunds: [{ id: "00000000-0000-4000-8000-00000000f001", order_id: ORDER, amount_cents: 10000, status: "succeeded", refunded_at: "2026-11-05T16:00:00+00:00", kind: "restoration" }],
      shop_orders: [], show_dropoffs: [], order_services: [],
    },
  });
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  report = await import("@/lib/sales-report");
  tax = await import("@/app/admin/tax/tax-rows");
});

after(async () => {
  await mock?.close();
});

test("the order's own sale, the refund and the link's payment each on their own day; net is what's held", async () => {
  const data = await report.loadReport(admin, { start: report.etDayStart("2026-11-01"), end: report.etDayStart("2026-12-01") }, { kits: false });
  const mine = data.sales.filter((s) => s.order.id === ORDER).map((s) => [s.type, report.etDateOf(s.at), s.total_cents, s.subtotal_cents, s.shipping_cents, s.discount_cents]);
  assert.deepEqual(mine, [
    ["order", "2026-11-01", 10000, 9000, 404, 0],
    ["payment_link_paid", "2026-11-10", 10000, 9000, 404, 0],
  ]);
  assert.equal(data.sales.find((s) => s.order.id === ORDER)!.order.repaid_cents, 10000);
  assert.deepEqual(data.refunds.map((r) => [report.etDateOf(r.at), r.amount_cents]), [["2026-11-05", 10000]]);
  const sales = data.sales.filter((s) => s.order.id === ORDER).reduce((n, s) => n + s.total_cents, 0);
  assert.equal(sales - data.refunds.reduce((n, r) => n + r.amount_cents, 0), 10000, "net: the one payment Stripe still holds");

  // Added cards on another order count as before
  assert.deepEqual(data.sales.filter((s) => s.order.id === OTHER).map((s) => [s.type, s.total_cents, s.subtotal_cents, s.discount_cents]), [
    ["order", 10700, 10000 - Math.round(5300 / 1.06625), 0],
    ["cards_added", 5300, Math.round(5300 / 1.06625), 0],
  ]);
});

test("tax rows: the refund and the link's payment each take the order's whole parts, not half", async () => {
  const rows = (await tax.taxRowsForYear(admin, 2026)).filter((r) => r.order_id === ORDER);
  const pick = (r: (typeof rows)[number]) => [r.kind, r.note, r.subtotal_cents, r.shipping_cents, r.tax_cents, r.total_cents];
  assert.deepEqual(rows.map(pick), [
    ["sale", "Paid again (payment link)", 9000, 404, 596, 10000],
    ["refund", "Refund", -9000, -404, -596, -10000],
    ["sale", null, 9000, 404, 596, 10000],
  ]);
});
