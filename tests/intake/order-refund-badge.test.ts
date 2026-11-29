/**
 * The admin order lists' refund badges: what each order's badge says
 * (lib/order-refund-badge.ts), how much an order counts as refunded (the
 * refund ledger, else its own refunded_cents) and how the lists read it, 100
 * orders a query (lib/order-refund-totals.ts). The rendered badge
 * (components/admin-ui/refund-badge.tsx) is checked in the browser by the
 * e2e scenario "refund-badges-list".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { REFUND_BADGE_CLASSES, refundBadge, refundBadgeShowsStatus } from "@/lib/order-refund-badge";
import { LIVE_REFUND_STATUSES, REFUND_CHUNK, loadRefundedCents, refundedCentsOf } from "@/lib/order-refund-totals";

const paid = { paymentStatus: "paid", totalCents: 23998 };

test("a fully refunded order: payment_status 'refunded', or refunds that reach the total", () => {
  assert.deepEqual(refundBadge({ status: "delivered", paymentStatus: "refunded", refundedCents: 0, totalCents: 23998 }), { label: "Refunded", tone: "refunded" });
  assert.deepEqual(refundBadge({ status: "awaiting_cards", ...paid, refundedCents: 23998 }), { label: "Refunded", tone: "refunded" });
  // More than the total (an add-cards payment refunded too) is still a full refund
  assert.deepEqual(refundBadge({ status: "received", ...paid, refundedCents: 30000 }), { label: "Refunded", tone: "refunded" });
});

test("a partly refunded order says how much went back", () => {
  assert.deepEqual(refundBadge({ status: "in_progress", ...paid, refundedCents: 2500 }), { label: "Partly refunded $25.00", tone: "partial" });
  assert.deepEqual(refundBadge({ status: "shipped_back", ...paid, refundedCents: 1 }), { label: "Partly refunded $0.01", tone: "partial" });
  assert.deepEqual(refundBadge({ status: "delivered", ...paid, refundedCents: 123456, totalCents: 200000 }), { label: "Partly refunded $1,234.56", tone: "partial" });
  // A status Stripe has but the column doesn't allow, read defensively: no amount to show
  assert.deepEqual(refundBadge({ status: "received", paymentStatus: "partially_refunded", refundedCents: 0, totalCents: 5000 }), { label: "Partly refunded", tone: "partial" });
});

test("a cancelled order: Cancelled, Cancelled · refunded, Cancelled · partly refunded $X", () => {
  assert.deepEqual(refundBadge({ status: "cancelled", ...paid, refundedCents: 0 }), { label: "Cancelled", tone: "cancelled" });
  assert.deepEqual(refundBadge({ status: "cancelled", paymentStatus: null, refundedCents: null, totalCents: null }), { label: "Cancelled", tone: "cancelled" });
  assert.deepEqual(refundBadge({ status: "cancelled", paymentStatus: "refunded", refundedCents: 23998, totalCents: 23998 }), { label: "Cancelled · refunded", tone: "refunded" });
  assert.deepEqual(refundBadge({ status: "cancelled", paymentStatus: "refunded" }), { label: "Cancelled · refunded", tone: "refunded" });
  assert.deepEqual(refundBadge({ status: "cancelled", ...paid, refundedCents: 23998 }), { label: "Cancelled · refunded", tone: "refunded" });
  assert.deepEqual(refundBadge({ status: "cancelled", ...paid, refundedCents: 700 }), { label: "Cancelled · partly refunded $7.00", tone: "partial" });
});

test("no badge for an order that is neither refunded nor cancelled", () => {
  for (const status of ["awaiting_payment", "awaiting_cards", "received", "in_progress", "completed", "shipped_back", "delivered"]) {
    assert.equal(refundBadge({ status, ...paid, refundedCents: 0 }), null, status);
  }
  assert.equal(refundBadge({ status: "received", paymentStatus: "paid" }), null, "nothing known about refunds");
  assert.equal(refundBadge({ status: "received", ...paid, refundedCents: -500 }), null, "a negative figure counts as none");
  assert.equal(refundBadge({ status: "received", ...paid, refundedCents: Number.NaN }), null, "NaN counts as none");
  // A free order ($0) with nothing refunded isn't "refunded in full"
  assert.equal(refundBadge({ status: "completed", paymentStatus: "paid", refundedCents: 0, totalCents: 0 }), null);
  assert.equal(refundBadge({ status: "awaiting_payment", paymentStatus: "pending", refundedCents: 0, totalCents: 5000 }), null);
});

test("only a cancelled order's badge stands in for the status pill", () => {
  assert.equal(refundBadgeShowsStatus("cancelled"), true);
  for (const s of ["awaiting_cards", "received", "delivered", null, undefined]) assert.equal(refundBadgeShowsStatus(s), false, String(s));
  // ...and a cancelled order always has a badge, so its status is never lost
  assert.ok(refundBadge({ status: "cancelled" }));
});

test("tones: refunded red, partly amber, cancelled grey", () => {
  assert.match(REFUND_BADGE_CLASSES.refunded, /\bbg-red-100\b.*\btext-red-700\b/);
  assert.match(REFUND_BADGE_CLASSES.partial, /\bbg-amber-100\b.*\btext-amber-800\b/);
  assert.match(REFUND_BADGE_CLASSES.cancelled, /\bbg-gray-200\b.*\btext-gray-800\b/);
});

test("refunded cents: the ledger's live refunds when it has any row for the order, else the order's own figure", () => {
  assert.deepEqual([...LIVE_REFUND_STATUSES], ["succeeded", "pending", "requires_action"]);
  // No ledger rows: the order's own refunded_cents (refunds from before the ledger)
  assert.equal(refundedCentsOf({ refunded_cents: 4000, refunds: [] }), 4000);
  assert.equal(refundedCentsOf({ refunded_cents: null, refunds: null }), 0);
  // Ledger rows: succeeded, pending and requires_action count; failed and canceled don't
  assert.equal(refundedCentsOf({ refunded_cents: 0, refunds: [
    { amount_cents: 1000, status: "succeeded" }, { amount_cents: 200, status: "pending" }, { amount_cents: 30, status: "requires_action" },
    { amount_cents: 5000, status: "failed" }, { amount_cents: 7000, status: "canceled" },
  ] }), 1230);
  // A refund made in the Stripe Dashboard is in the ledger only
  assert.equal(refundedCentsOf({ refunded_cents: 0, refunds: [{ amount_cents: 2500, status: "succeeded" }] }), 2500);
  // The ledger is the record: a refund that later failed no longer counts, though refunded_cents still has it
  assert.equal(refundedCentsOf({ refunded_cents: 5000, refunds: [{ amount_cents: 5000, status: "failed" }] }), 0);
  assert.equal(refundedCentsOf({ refunded_cents: 9000, refunds: [{ amount_cents: 4000, status: "succeeded" }, { amount_cents: 5000, status: "failed" }] }), 4000);
});

/** A stand-in Supabase client: answers `orders` selects by id from `rows`, and records each query. */
function fakeAdmin(rows: Record<string, { refunded_cents: number | null; refunds: { amount_cents: number; status: string }[] }>, failChunk = -1) {
  const calls: { table: string; select: string; column: string; ids: string[] }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const admin = {
    from(table: string) {
      return {
        select(select: string) {
          return {
            in(column: string, ids: string[]) {
              const n = calls.push({ table, select, column, ids: [...ids] }) - 1;
              inFlight++;
              maxInFlight = Math.max(maxInFlight, inFlight);
              return new Promise((resolve) => setTimeout(() => {
                inFlight--;
                if (n === failChunk) resolve({ data: null, error: { message: "boom" } });
                else resolve({ data: ids.filter((id) => rows[id]).map((id) => ({ id, ...rows[id] })), error: null });
              }, 5));
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { admin, calls, maxInFlight: () => maxInFlight };
}

test("loadRefundedCents: one query per 100 orders (ledger embedded), a few at a time; only refunded orders in the map", async () => {
  const ids = Array.from({ length: 250 }, (_, i) => `o${i}`);
  const rows: Parameters<typeof fakeAdmin>[0] = {};
  for (const id of ids) rows[id] = { refunded_cents: 0, refunds: [] };
  rows.o3 = { refunded_cents: 0, refunds: [{ amount_cents: 2500, status: "succeeded" }] };
  rows.o150 = { refunded_cents: 4000, refunds: [] };
  rows.o249 = { refunded_cents: 0, refunds: [{ amount_cents: 900, status: "failed" }] };
  const { admin, calls, maxInFlight } = fakeAdmin(rows);
  const out = await loadRefundedCents(admin, [...ids, "o3", "", "o150"]);
  assert.deepEqual([...out.entries()].sort(), [["o150", 4000], ["o3", 2500]]);
  assert.equal(calls.length, 3, "250 distinct orders: 3 queries");
  assert.ok(calls.every((c) => c.table === "orders" && c.column === "id" && c.ids.length <= REFUND_CHUNK), "chunks of at most 100 ids");
  assert.deepEqual(calls.map((c) => c.ids.length), [100, 100, 50]);
  assert.equal(new Set(calls.flatMap((c) => c.ids)).size, 250, "each order read once");
  assert.match(calls[0].select, /refunded_cents/);
  assert.match(calls[0].select, /refunds\(amount_cents, status\)/);
  assert.ok(maxInFlight() > 1 && maxInFlight() <= 4, `in flight at once: ${maxInFlight()}`);
});

test("loadRefundedCents: nothing to read, no query; a chunk that fails is left out, the others still count", async () => {
  const none = fakeAdmin({});
  assert.equal((await loadRefundedCents(none.admin, [])).size, 0);
  assert.equal(none.calls.length, 0);

  const ids = Array.from({ length: 120 }, (_, i) => `o${i}`);
  const rows: Parameters<typeof fakeAdmin>[0] = {};
  for (const id of ids) rows[id] = { refunded_cents: 100, refunds: [] };
  const { admin } = fakeAdmin(rows, 0);
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { errors.push(a); };
  try {
    const out = await loadRefundedCents(admin, ids);
    assert.equal(out.size, 20, "the second chunk's 20 orders");
    assert.equal(errors.length, 1, "the failed chunk is logged");
  } finally {
    console.error = original;
  }
});
