/**
 * The Completed section (/admin/receiving/completed) and its "New" count
 * leave out bags whose order is done with (the owner, Dec 7 2026: "Take
 * completed bags out of the completed bags section once they have been
 * completed"): Completed, Shipped Back, Delivered or cancelled. A bag of an
 * order still in progress stays, New or not. Run against the in-memory
 * Supabase stand-in (tests/intake/harness/mock-supabase.mjs).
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
  mock.store.load({ tables: { orders, tier_bags: bags, cards } });
  completed = await import("@/lib/intake/completed");
});

after(async () => {
  await mock?.close();
});

test("only bags of orders not finished are listed", async () => {
  const r = await completed.loadCompletedBags(50);
  assert.equal(r.error, null);
  assert.deepEqual(r.bags.map((b) => b.bag_code), ["CD-8002-G", "CD-8001-G"]);
  assert.equal(r.hasMore, false);
});

test("the New count leaves out finished orders' bags", async () => {
  // Unseen: CD-8001 (in progress), CD-8003 (completed), CD-8005 (delivered): only the open one counts
  assert.equal(await completed.countUnseenCompletedBags(), 1);
  assert.equal((await completed.loadCompletedBags(50)).unseen, 1);
});

test("marking the order completed takes its bag off the list", async () => {
  const o = mock.store.table("orders").find((x) => x.order_number === "CD-8001")!;
  o.status = "completed";
  const r = await completed.loadCompletedBags(50);
  assert.deepEqual(r.bags.map((b) => b.bag_code), ["CD-8002-G"]);
  assert.equal(r.unseen, 0);
  o.status = "in_progress";
});

test("paging counts only listed bags", async () => {
  const r = await completed.loadCompletedBags(1);
  assert.deepEqual(r.bags.map((b) => b.bag_code), ["CD-8002-G"]);
  assert.equal(r.hasMore, true);
});
