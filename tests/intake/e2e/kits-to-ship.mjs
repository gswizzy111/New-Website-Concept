// End to end: the Kit Orders page's To Ship tab (owner, Dec 8 2026: "a tab for the kits where it
// just does a breakdown of what needs to be shipped out? like if there is 7x full kits, 2x crease
// kit just a page that shows that"). In a real browser against the harness (fake Supabase), at 1440
// and 390 px: the tab adds up the kit orders waiting to ship (the Ship Queue's), kits first, and
// leaves out shipped, delivered and cancelled kits; the Ship Queue links to it.
// The counting itself is tests/intake/kit-ship-breakdown.test.ts.
//
//   node tests/intake/e2e/kits-to-ship.mjs
//
// Screenshots go to tests/intake/e2e/out/kits-to-ship-*.png.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, loadPlaywright, newAdminContext, reset, insertRows, serverErrorsSince } from "../harness/start.mjs";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const flat = (s) => s.replace(/\s+/g, " ").trim();

const KIT = "4385805f-a215-45bb-8d79-95af5f198627";
const CREASE = "08db18da-ae0c-4476-afff-1e9fd4d1579d";
const DRAGON = "0e8701bb-c86c-4dea-9d12-c667870bf57d";
const products = [
  { id: KIT, name: "The Official Card Doc Restoration Kit", slug: "restoration-kit", description: "", price_cents: 8999, category: "Kits", inventory_count: 50, active: true, images: [], weight_oz: 16, created_at: "2026-01-01T00:00:00Z", display_order: 0 },
  { id: CREASE, name: "Card Doc Official Crease Kit", slug: "crease-kit", description: "", price_cents: 4999, category: "Kits", inventory_count: 50, active: true, images: [], weight_oz: 12, created_at: "2026-01-01T00:00:00Z", display_order: 1 },
  { id: DRAGON, name: "Dragons Breath Tool", slug: "dragons-breath", description: "", price_cents: 1999, category: "Tools", inventory_count: 50, active: true, images: [], weight_oz: 4, created_at: "2026-01-01T00:00:00Z", display_order: 12 },
];
const item = (product_id, product_name, quantity = 1) => ({ product_id, product_name, quantity, price_cents: 1000 });
let n = 0;
const kit = (status, items, over = {}) => {
  n += 1;
  return {
    id: `0e000ab1-0000-4000-8000-${String(n).padStart(12, "0")}`, order_number: 1200 + n, stripe_session_id: `cs_harness_kit_${n}`,
    customer_name: `Test Kit Buyer ${n}`, customer_email: `kit${n}@example.com`, customer_phone: "555-0100",
    shipping_address: { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" },
    items, subtotal_cents: 8999, shipping_cents: 599, total_cents: 9598, refunded_cents: 0, status,
    tracking_number: null, return_label_url: null, labels: null, carrier: null, affiliate_code: null, shipped_at: null,
    created_at: `2026-12-0${Math.min(n, 9)}T15:00:00.000Z`, ...over,
  };
};
const label = { return_label_url: "https://shippo.test/x.pdf", labels: [{ labelUrl: "https://shippo.test/x.pdf", trackingNumber: "9334X", carrier: "USPS", createdAt: "2026-12-01T15:00:00Z" }], tracking_number: "9334X" };

const h = await startHarness();
let browser;
try {
  await reset();
  await insertRows("products", products);
  await insertRows("shop_orders", [
    // Waiting to ship: 7 restoration kits, 2 crease kits, 3 Dragons Breath tools
    ...Array.from({ length: 5 }, () => kit("processing", [item(KIT, "The Official Card Doc Restoration Kit")], label)),
    kit("paid", [item(KIT, "The Official Card Doc Restoration Kit", 2), item(DRAGON, "Dragons Breath Tool", 3)]),
    kit("processing", [item(CREASE, "Card Doc Official Crease Kit", 2)], label),
    // Not waiting: shipped, delivered, cancelled, an old paid one with a label
    kit("shipped", [item(KIT, "The Official Card Doc Restoration Kit", 4)], label),
    kit("delivered", [item(CREASE, "Card Doc Official Crease Kit", 9)], label),
    kit("cancelled", [item(DRAGON, "Dragons Breath Tool", 5)]),
    kit("paid", [item(KIT, "The Official Card Doc Restoration Kit", 6)], label),
  ]);
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  async function open(page, url, ready) {
    await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }

  for (const phone of [false, true]) {
    const W = phone ? "390" : "1440";
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();

    // The Ship Queue links to the totals
    await open(page, "/admin/ship-queue", page.getByRole("link", { name: /How many of each kit to pack/ }));
    await page.getByRole("link", { name: /How many of each kit to pack/ }).click();
    await page.locator("[data-kits-to-ship]").waitFor({ timeout: 60_000 });
    check(`${W} ship queue: links to the To Ship tab`, page.url().includes("/admin/shop-orders?tab=to-ship"), page.url());

    const tab = page.getByRole("link", { name: "To Ship", exact: true });
    check(`${W} kit orders: a To Ship tab`, await tab.isVisible());
    const total = flat(await page.locator("[data-kits-to-ship-total]").innerText());
    check(`${W} to ship: 7 orders, 12 items`, total === "7 orders · 12 items", total);

    const kits = page.locator("section[aria-labelledby='to-ship-kits'] [data-to-ship-row]");
    const kitRows = (await kits.allInnerTexts()).map(flat);
    check(`${W} to ship: kits first, 7× restoration kits then 2× crease kits`,
      kitRows.length === 2 && kitRows[0].startsWith("7× The Official Card Doc Restoration Kit") && kitRows[1].startsWith("2× Card Doc Official Crease Kit"), kitRows.join(" | "));
    check(`${W} to ship: each row lists its orders`, kitRows[0].includes("6 orders: K1201, K1202, K1203, K1204, K1205, K1206"), kitRows[0]);
    const other = (await page.locator("section[aria-labelledby='to-ship-other'] [data-to-ship-row]").allInnerTexts()).map(flat);
    check(`${W} to ship: tools and supplies: 3× Dragons Breath`, other.length === 1 && other[0].startsWith("3× Dragons Breath Tool"), other.join(" | "));
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${W} to ship: no sideways scroll`, sideways <= 1, `${sideways}px`);
    await page.screenshot({ path: path.join(OUT, `kits-to-ship-${phone ? "phone" : "desktop"}.png`), fullPage: true });
    await ctx.close();
  }

  const errs = serverErrorsSince(errorsAt);
  check("no server errors", errs.errors.length === 0, errs.errors.slice(0, 3).join(" | ").slice(0, 400));
} catch (e) {
  check("scenario ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
} finally {
  await browser?.close();
  await h.stop?.();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
