/**
 * The Completed section (/admin/receiving/completed) lists finished bags and
 * every Completed order that hasn't shipped (Dec 10 2026: "All completed
 * orders that havent been shipped should populate there"): its bags that go
 * back, finished or not, or the order itself when it has no bags. It leaves
 * out orders Shipped Back, Delivered or cancelled, a Completed order with a
 * whole-order return label, and bags on their way back on their own ("If
 * they have already been shipped back or even if shipping info is inputted,
 * do not include them"): a label bought, tracking typed in, shipped or
 * delivered. The "New" count stays only for orders still being worked on
 * (Dec 7 2026: "Take completed bags out of the completed bags section once
 * they have been completed"). Run against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };

let mock: Mock;
let completed: typeof import("@/lib/intake/completed");

const ORDERS: [string, string][] = [
  ["in_progress", "CD-8001"], ["received", "CD-8002"], ["completed", "CD-8003"],
  ["shipped_back", "CD-8004"], ["delivered", "CD-8005"], ["cancelled", "CD-8006"],
];

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  const orders: Row[] = [];
  const bags: Row[] = [];
  const cards: Row[] = [];
  ORDERS.forEach(([status, num], i) => {
    const id = `00000000-0000-4000-8000-0000000f${String(i + 1).padStart(4, "0")}`;
    const bagId = `00000000-0000-4000-8000-0000000b${String(i + 1).padStart(4, "0")}`;
    orders.push({
      id, order_number: num, customer_name: `Pat ${num}`, status, payment_status: "paid",
      created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00",
    });
    bags.push({
      id: bagId, order_id: id, bag_code: `${num}-G`, tier: "premium", received_on: "2026-11-21", due_date: "2026-12-10",
      completed_at: `2026-12-0${i + 1}T15:00:00+00:00`, completion_seen_at: i % 2 ? "2026-12-07T12:00:00+00:00" : null,
      created_at: "2026-11-21T15:00:00+00:00",
    });
    cards.push({
      id: `00000000-0000-4000-8000-0000000c${String(i + 1).padStart(4, "0")}`, order_id: id, bag_id: bagId, card_code: `${num}-01`, card_seq: 1,
      card_name: "Charizard", card_set: "Base Set", card_number: "4/102", card_year: "1999", completed: true,
      completed_at: `2026-12-0${i + 1}T15:00:00+00:00`, status: "active", tier: "premium", photo_urls: [], receiving_photo_urls: [],
      catalog_image_url: null, created_at: "2026-11-20T15:00:00+00:00",
    });
  });
  // CD-2364's shape: an order still in progress whose Platinum bag went back on its own (delivered),
  // one whose bag's tracking was typed in (shipped), one with a label bought, one with only a failed try
  const extra: [string, string, string | null][] = [
    ["CD-8101", "delivered", "9305520845500020932372"], ["CD-8102", "shipped", "1Z999AA10123456784"],
    ["CD-8103", "purchased", "9400111202600000000001"], ["CD-8104", "failed", null],
  ];
  const shipments: Row[] = [];
  extra.forEach(([num, shipStatus, tracking], i) => {
    const id = `00000000-0000-4000-8000-0000001f${String(i + 1).padStart(4, "0")}`;
    const bagId = `00000000-0000-4000-8000-0000001b${String(i + 1).padStart(4, "0")}`;
    orders.push({ id, order_number: num, customer_name: `Pat ${num}`, status: "in_progress", payment_status: "paid", created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-11-20T15:00:00+00:00" });
    bags.push({
      id: bagId, order_id: id, bag_code: `${num}-P`, tier: "ultra_premium", received_on: "2026-11-21", due_date: "2026-12-10",
      completed_at: `2026-11-2${i + 1}T15:00:00+00:00`, completion_seen_at: null, created_at: "2026-11-21T15:00:00+00:00",
    });
    shipments.push({
      id: `00000000-0000-4000-8000-0000001a${String(i + 1).padStart(4, "0")}`, bag_id: bagId, order_id: id, status: shipStatus,
      tracking_number: tracking, label_url: shipStatus === "shipped" || shipStatus === "failed" ? null : "https://shippo-delivery.s3.amazonaws.com/x.pdf",
      claimed_at: "2026-11-25T15:00:00+00:00", created_at: "2026-11-25T15:00:00+00:00",
    });
  });
  // Completed orders that haven't shipped (Dec 10 2026: "All completed orders that havent been shipped
  // should populate there"): CD-8201 with a bag whose cards aren't ticked, CD-8202 with no bags; and ones
  // that don't show: CD-8203 (a whole-order return label), CD-8204 (its only bag's card refunded),
  // CD-8205 (its finished bag's tracking typed in)
  const events: Row[] = [];
  const done: [string, string | null, "open" | "none" | "refunded" | "shipped"][] = [
    ["CD-8201", null, "open"], ["CD-8202", null, "none"], ["CD-8203", "https://shippo-delivery.s3.amazonaws.com/w.pdf", "none"],
    ["CD-8204", null, "refunded"], ["CD-8205", null, "shipped"],
  ];
  done.forEach(([num, returnLabel, shape], i) => {
    const id = `00000000-0000-4000-8000-0000002f${String(i + 1).padStart(4, "0")}`;
    const bagId = `00000000-0000-4000-8000-0000002b${String(i + 1).padStart(4, "0")}`;
    orders.push({
      id, order_number: num, customer_name: `Pat ${num}`, status: "completed", payment_status: "paid", return_label_url: returnLabel,
      created_at: "2026-11-20T15:00:00+00:00", updated_at: "2026-12-01T15:00:00+00:00",
    });
    const card = (n: number, name: string, extra: Row = {}) => ({
      id: `00000000-0000-4000-8000-0000002c${String(i + 1).padStart(2, "0")}${String(n).padStart(2, "0")}`, order_id: id, bag_id: null,
      card_code: null, card_seq: n, card_name: name, card_set: "Base Set", card_number: null, card_year: "1999", completed: false,
      completed_at: null, status: "active", tier: "premium", photo_urls: [], receiving_photo_urls: [], catalog_image_url: null,
      created_at: "2026-11-20T15:00:00+00:00", ...extra,
    });
    if (shape === "none") {
      cards.push(card(2, "Venusaur"), card(1, "Blastoise"));
    } else {
      bags.push({
        id: bagId, order_id: id, bag_code: `${num}-G`, tier: "premium", received_on: "2026-11-21", due_date: "2026-12-10",
        completed_at: shape === "shipped" ? "2026-12-07T15:00:00+00:00" : null, completion_seen_at: null, created_at: "2026-11-21T15:00:00+00:00",
      });
      cards.push(card(1, "Charizard", {
        bag_id: bagId, card_code: `${num}-01`,
        ...(shape === "refunded" ? { status: "refunded" } : {}),
        ...(shape === "shipped" ? { completed: true, completed_at: "2026-12-07T15:00:00+00:00" } : {}),
      }));
      if (shape === "shipped") {
        shipments.push({
          id: `00000000-0000-4000-8000-0000002a${String(i + 1).padStart(4, "0")}`, bag_id: bagId, order_id: id, status: "shipped",
          tracking_number: "1Z999AA10123456799", label_url: null, claimed_at: "2026-12-08T15:00:00+00:00", created_at: "2026-12-08T15:00:00+00:00",
        });
      }
    }
  });
  events.push(
    { id: "00000000-0000-4000-8000-0000002e0001", order_id: "00000000-0000-4000-8000-0000002f0001", description: "Status updated to: Received", created_at: "2026-11-21T15:00:00+00:00" },
    { id: "00000000-0000-4000-8000-0000002e0002", order_id: "00000000-0000-4000-8000-0000002f0001", description: "Status updated to: Completed", created_at: "2026-12-08T15:00:00+00:00" },
    { id: "00000000-0000-4000-8000-0000002e0003", order_id: "00000000-0000-4000-8000-0000002f0002", description: "Order completed automatically: last card done by gavin.", created_at: "2026-12-09T15:00:00+00:00" },
  );
  mock.store.load({ tables: { orders, tier_bags: bags, cards, bag_shipments: shipments, order_events: events } });
  completed = await import("@/lib/intake/completed");
});

after(async () => {
  await mock?.close();
});

const label = (b: { bag_code: string | null; order: { order_number: string | null } }) => b.bag_code ?? b.order.order_number;

test("finished bags of orders not shipped, and Completed orders' bags and bagless orders, are listed", async () => {
  const r = await completed.loadCompletedBags(50);
  assert.equal(r.error, null);
  // CD-8202: Completed, no bags (its own entry); CD-8201-G: a Completed order's bag not all done (dated by the
  // order's completion); CD-8003-G: a Completed order's finished bag. Not: CD-8203 (whole-order label),
  // CD-8204 (its only bag fully refunded), CD-8205 (its bag's tracking typed in), Shipped Back, Delivered,
  // cancelled, or CD-8101..8103's bags (on their way back on their own). CD-8104's failed try keeps it here.
  assert.deepEqual(r.bags.map(label), ["CD-8202", "CD-8201-G", "CD-8003-G", "CD-8002-G", "CD-8001-G", "CD-8104-P"]);
  assert.equal(r.hasMore, false);
  const byLabel = new Map(r.bags.map((b) => [label(b), b]));
  const bagless = byLabel.get("CD-8202")!;
  assert.equal(bagless.kind, "order");
  assert.equal(bagless.isNew, false);
  assert.equal(bagless.order_completed_at, "2026-12-09T15:00:00+00:00");
  assert.deepEqual(bagless.cards.map((c) => c.card_name), ["Blastoise", "Venusaur"]);
  assert.equal(bagless.cardCount, 2);
  const open = byLabel.get("CD-8201-G")!;
  assert.equal(open.kind, "bag");
  assert.equal(open.completed_at, null);
  assert.equal(open.order_completed_at, "2026-12-08T15:00:00+00:00");
  assert.equal(open.isNew, false);
  // A Completed order's bag is listed but never New; an order still in progress keeps its New bag
  assert.equal(byLabel.get("CD-8003-G")!.isNew, false);
  assert.equal(byLabel.get("CD-8001-G")!.isNew, true);
});

test("the New count leaves out Completed and shipped orders' bags and bags that shipped", async () => {
  // Unseen: CD-8001 (in progress), CD-8003 (completed), CD-8005 (delivered), CD-8101..8104 (in progress:
  // delivered, typed-in tracking, label bought, failed try), CD-8205 (completed, shipped): CD-8001 and CD-8104 count
  assert.equal(await completed.countUnseenCompletedBags(), 2);
  assert.equal((await completed.loadCompletedBags(50)).unseen, 2);
});

test("marking the order completed keeps its bag listed, no longer New", async () => {
  const o = mock.store.table("orders").find((x) => x.order_number === "CD-8001")!;
  o.status = "completed";
  const r = await completed.loadCompletedBags(50);
  assert.deepEqual(r.bags.map(label), ["CD-8202", "CD-8201-G", "CD-8003-G", "CD-8002-G", "CD-8001-G", "CD-8104-P"]);
  assert.equal(r.bags.find((b) => b.bag_code === "CD-8001-G")!.isNew, false);
  assert.equal(r.unseen, 1);
  o.status = "in_progress";
});

test("a Completed order leaves once it is Shipped Back or its bag's label is bought", async () => {
  const o = mock.store.table("orders").find((x) => x.order_number === "CD-8202")!;
  o.status = "shipped_back";
  const shipments = mock.store.table("bag_shipments");
  const bag = mock.store.table("tier_bags").find((b) => b.bag_code === "CD-8003-G")!;
  shipments.push({
    id: "00000000-0000-4000-8000-0000003a0001", bag_id: bag.id, order_id: bag.order_id, status: "purchased",
    tracking_number: "9400111202600000000099", label_url: "https://shippo-delivery.s3.amazonaws.com/y.pdf",
    claimed_at: "2026-12-10T15:00:00+00:00", created_at: "2026-12-10T15:00:00+00:00",
  });
  const r = await completed.loadCompletedBags(50);
  assert.deepEqual(r.bags.map(label), ["CD-8201-G", "CD-8002-G", "CD-8001-G", "CD-8104-P"]);
  o.status = "completed";
  shipments.splice(shipments.findIndex((s) => s.id === "00000000-0000-4000-8000-0000003a0001"), 1);
});

test("paging counts only listed entries", async () => {
  const r = await completed.loadCompletedBags(1);
  assert.deepEqual(r.bags.map(label), ["CD-8202"]);
  assert.equal(r.hasMore, true);
  const r2 = await completed.loadCompletedBags(2);
  assert.deepEqual(r2.bags.map(label), ["CD-8202", "CD-8201-G"]);
  assert.equal(r2.hasMore, true);
  const all = await completed.loadCompletedBags(6);
  assert.equal(all.bags.length, 6);
  assert.equal(all.hasMore, false);
});
