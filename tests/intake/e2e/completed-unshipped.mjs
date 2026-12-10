// End to end: the Completed section lists every Completed order that hasn't shipped (Dec 10 2026: "All
// completed orders that havent been shipped should populate there"). In a real browser against the harness
// (fake Supabase), at 1440 and 390 px: a Completed order with no bags shows as itself (No bags, Open order),
// one whose bag isn't all ticked shows its bag dated by the order's completion, both say Not shipped yet and
// neither is New; a Shipped Back order's finished bag doesn't show. The rules are
// tests/intake/completed-bags-finished.test.ts.
//
//   node tests/intake/e2e/completed-unshipped.mjs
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
const id = (kind, n) => `0e00c0${kind}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const ORDERS = [
  // [number, status, bag: "none" | "open" | "done"]
  ["CD-9301", "completed", "none"],
  ["CD-9302", "completed", "open"],
  ["CD-9303", "shipped_back", "done"],
];

const h = await startHarness();
let browser;
try {
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  for (const phone of [false, true]) {
    const W = phone ? "390" : "1440";
    await reset();
    const orders = [], bags = [], cards = [], events = [];
    ORDERS.forEach(([num, status, bag], i) => {
      const orderId = id("01", i + 1);
      const bagId = id("02", i + 1);
      orders.push({
        id: orderId, order_number: num, customer_name: `Robin ${num}`, customer_email: `robin${i + 1}@example.com`,
        status, payment_status: "paid", total_cents: 5000, created_at: "2026-11-20T15:00:00Z", updated_at: "2026-12-08T15:00:00Z",
      });
      if (bag !== "none") {
        bags.push({
          id: bagId, order_id: orderId, bag_code: `${num}-G`, tier: "premium", received_on: "2026-11-21", due_date: "2026-12-12",
          completed_at: bag === "done" ? "2026-12-06T15:00:00Z" : null, completion_seen_at: null, created_at: "2026-11-21T15:00:00Z",
        });
      }
      cards.push({
        id: id("03", i + 1), order_id: orderId, bag_id: bag === "none" ? null : bagId, card_code: `${num}-01`, card_seq: 1,
        card_name: `Card of ${num}`, card_set: "Base Set", card_number: null, card_year: "1999", completed: bag === "done",
        completed_at: bag === "done" ? "2026-12-06T15:00:00Z" : null, status: "active", tier: "premium",
        photo_urls: [], receiving_photo_urls: [], catalog_image_url: null, created_at: "2026-11-20T15:00:00Z",
      });
      if (status === "completed") {
        events.push({
          id: id("04", i + 1), order_id: orderId, event_type: "status_change", description: "Status updated to: Completed",
          created_at: `2026-12-0${8 + i}T15:00:00Z`,
        });
      }
    });
    await insertRows("orders", orders);
    await insertRows("tier_bags", bags);
    await insertRows("cards", cards);
    await insertRows("order_events", events);

    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();
    await page.goto("/admin/receiving/completed", { waitUntil: "load", timeout: 240_000 });
    await page.getByRole("heading", { name: "Completed" }).waitFor({ timeout: 60_000 });
    const items = page.locator("main li").filter({ has: page.getByText("Not shipped yet") });
    const text = flat(await page.locator("main").innerText());
    check(`${W} the bagless Completed order is listed`, text.includes("#CD-9301") && text.includes("No bags"), text.slice(0, 300));
    check(`${W} the Completed order's open bag is listed`, text.includes("CD-9302-G"));
    check(`${W} the Shipped Back order's bag isn't`, !text.includes("CD-9303"));
    check(`${W} both say Not shipped yet`, (await items.count()) === 2, String(await items.count()));
    check(`${W} neither is New`, !/\bNew\b/.test(text.replace(/\d+ new/gi, "")));
    const bagless = page.locator("main li").filter({ hasText: "No bags" }).first();
    check(`${W} the bagless one opens the order`, (await bagless.getByRole("link", { name: "Open order" }).getAttribute("href")) === `/admin/orders/${id("01", 1)}`);
    const open = page.locator("main li").filter({ hasText: "CD-9302-G" }).first();
    check(`${W} the open bag is dated by the order's completion`, flat(await open.innerText()).includes("Order completed"), flat(await open.innerText()).slice(0, 200));
    check(`${W} newest first`, text.indexOf("CD-9302-G") < text.indexOf("#CD-9301"), "CD-9302 completed Dec 9, CD-9301 Dec 8");
    await page.screenshot({ path: path.join(OUT, `completed-unshipped-${phone ? "phone" : "desktop"}.png`), fullPage: true });
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${W} no sideways scroll`, sideways <= 1, `${sideways}px`);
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
