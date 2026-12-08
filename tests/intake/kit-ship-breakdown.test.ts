/**
 * The Kit Orders page's To Ship tab (lib/kit-ship-breakdown.ts): which kit
 * orders are waiting to ship (the Ship Queue's Kits tab, checked against the
 * in-memory Supabase stand-in with the same filter) and what they add up to,
 * by product and size, kits first ("11× The Official Card Doc Restoration Kit").
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { KITS_TO_SHIP_FILTER, isKitToShip, kitShipBreakdown, type KitProduct, type KitShipOrder } from "@/lib/kit-ship-breakdown";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let mock: Mock;

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
});
after(async () => {
  await mock?.close();
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const KIT = "4385805f-a215-45bb-8d79-95af5f198627";
const CREASE_KIT = "08db18da-ae0c-4476-afff-1e9fd4d1579d";
const DRAGON = "0e8701bb-c86c-4dea-9d12-c667870bf57d";
const GLOVES = "8b6ff699-a1c5-4b23-b046-073e709789a9";
const PAPER = "5e97eec7-85e9-4f52-8a42-16b3a1947aea";
const PRODUCTS: KitProduct[] = [
  { id: KIT, name: "The Official Card Doc Restoration Kit", category: "Kits", display_order: 0 },
  { id: CREASE_KIT, name: "Card Doc Official Crease Kit", category: "Kits", display_order: 1 },
  { id: DRAGON, name: "Dragons Breath Tool", category: "Tools", display_order: 12 },
  { id: PAPER, name: "The Docs Clamping Paper (8 count)", category: "Storage", display_order: 15 },
  { id: GLOVES, name: "The Doc's Exam Gloves — Latex-Free, Card-Safe (4- Pair)", category: "Cleaning", display_order: 16 },
];

const item = (product_id: string, product_name: string, quantity = 1, size: string | null = null) => ({ product_id, product_name, quantity, price_cents: 1000, ...(size ? { size } : {}) });

test("waiting to ship: kits being packed and paid kits without a label, as the Ship Queue's filter picks them", async () => {
  const rows: Row[] = [
    { id: id(1), status: "processing", return_label_url: "https://shippo.test/1.pdf" }, // label bought at checkout
    { id: id(2), status: "processing", return_label_url: null },
    { id: id(3), status: "paid", return_label_url: null }, // needs a label
    { id: id(4), status: "paid", return_label_url: "https://shippo.test/4.pdf" }, // old July rows: not in the queue
    { id: id(5), status: "shipped", return_label_url: "https://shippo.test/5.pdf" },
    { id: id(6), status: "delivered", return_label_url: "https://shippo.test/6.pdf" },
    { id: id(7), status: "cancelled", return_label_url: null },
    { id: id(8), status: "cancelled", return_label_url: "https://shippo.test/8.pdf" },
  ];
  mock.store.load({ tables: { shop_orders: rows } });
  const admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  const { data, error } = await admin.from("shop_orders").select("id").or(KITS_TO_SHIP_FILTER);
  assert.equal(error, null);
  const byFilter = (data ?? []).map((r) => r.id as string).sort();
  const byPredicate = rows.filter((r) => isKitToShip(r as { status: string; return_label_url: string | null })).map((r) => r.id as string).sort();
  assert.deepEqual(byFilter, [id(1), id(2), id(3)]);
  assert.deepEqual(byPredicate, byFilter, "isKitToShip and the filter agree");
});

test("breakdown: adds up each product across orders, kits first, most needed first, with the orders each is in", () => {
  const orders: KitShipOrder[] = [
    { id: id(11), order_number: 1201, created_at: "2026-12-01T10:00:00Z", items: [item(KIT, "The Official Card Doc Restoration Kit"), item(DRAGON, "Dragons Breath Tool")] },
    { id: id(12), order_number: 1203, created_at: "2026-12-03T10:00:00Z", items: [item(KIT, "The Official Card Doc Restoration Kit", 2), item(CREASE_KIT, "Card Doc Official Crease Kit")] },
    // Saved under the kit's older name: counted with it, shown with today's name
    { id: id(13), order_number: 1202, created_at: "2026-12-02T10:00:00Z", items: [item(KIT, "The Card Doc Restoration Kit"), item(PAPER, "The Docs Clamping Paper (8 count)", 3)] },
    { id: id(14), order_number: 1204, created_at: "2026-12-04T10:00:00Z", items: [item(CREASE_KIT, "Card Doc Official Crease Kit"), item("subscription", "Monthly Kit Club")] },
  ];
  const b = kitShipBreakdown(orders, PRODUCTS);
  assert.equal(b.orderCount, 4);
  assert.equal(b.itemCount, 1 + 1 + 2 + 1 + 1 + 3 + 1 + 1);
  assert.deepEqual(
    b.kits.map((r) => [r.quantity, r.name, r.orders, r.orderNumbers]),
    [
      [4, "The Official Card Doc Restoration Kit", 3, ["K1201", "K1202", "K1203"]],
      [2, "Card Doc Official Crease Kit", 2, ["K1203", "K1204"]],
      [1, "Monthly Kit Club", 1, ["K1204"]],
    ],
  );
  assert.deepEqual(
    b.other.map((r) => [r.quantity, r.name, r.orders]),
    [
      [3, "The Docs Clamping Paper (8 count)", 1],
      [1, "Dragons Breath Tool", 1],
    ],
  );
});

test("breakdown: sizes are their own rows; a product no longer in the shop keeps its saved name; odd quantities count as 1", () => {
  const gloves = "The Doc's Exam Gloves — Latex-Free, Card-Safe (4- Pair)";
  const orders: KitShipOrder[] = [
    { id: id(21), order_number: 1301, items: [item(GLOVES, `${gloves} — Medium`, 1, "Medium"), item(GLOVES, `${gloves} — Large`, 2, "Large")] },
    { id: id(22), order_number: 1302, items: [item(GLOVES, `${gloves} — Medium`, 1, "Medium"), { product_id: "gone-1", product_name: "Card Doc Clamp Kit — Small", size: "Small", quantity: "2" }] },
    { id: id(23), order_number: null, items: [{ product_id: "gone-2", product_name: "Old Polish", quantity: 0 }, null, "junk"] },
    { id: id(24), order_number: 1304, items: null },
  ];
  const b = kitShipBreakdown(orders, PRODUCTS);
  assert.equal(b.orderCount, 4);
  assert.deepEqual(b.kits, []);
  assert.deepEqual(
    b.other.map((r) => [r.quantity, r.name, r.size, r.orderNumbers]),
    [
      [2, gloves, "Large", ["K1301"]],
      [2, gloves, "Medium", ["K1301", "K1302"]],
      [2, "Card Doc Clamp Kit", "Small", ["K1302"]],
      [1, "Old Polish", null, [`#${id(23).slice(0, 8)}`]],
    ],
  );
  assert.equal(b.itemCount, 1 + 2 + 1 + 2 + 1);
  assert.deepEqual(kitShipBreakdown([], PRODUCTS), { kits: [], other: [], orderCount: 0, itemCount: 0 });
});
