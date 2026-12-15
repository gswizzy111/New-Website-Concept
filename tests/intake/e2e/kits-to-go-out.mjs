// End to end: Kits That Have to Go Out (owner, Dec 15 2026: "another page in the left side ... all
// of the kits that have not been shipped yet ... a breakdown of the amount of each kits that have to
// go out and then also make the ability to see each individual order"). In a real browser against
// the harness (fake Supabase), at 1440 and 390 px: the sidebar opens it; the breakdown is the To Ship
// tab's (kits first, shipped, delivered and cancelled kits left out); every order waiting is listed
// oldest first and opens to its full Kit Orders card; a breakdown order number opens that order.
//
//   node tests/intake/e2e/kits-to-go-out.mjs
//
// Screenshots go to tests/intake/e2e/out/kits-to-go-out-*.png.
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
    // Waiting to ship: 7 restoration kits, 2 crease kits, 3 Dragons Breath tools (K1201-K1207)
    ...Array.from({ length: 5 }, () => kit("processing", [item(KIT, "The Official Card Doc Restoration Kit")], label)),
    kit("paid", [item(KIT, "The Official Card Doc Restoration Kit", 2), item(DRAGON, "Dragons Breath Tool", 3)]),
    kit("processing", [item(CREASE, "Card Doc Official Crease Kit", 2)], label),
    // Not waiting: shipped, delivered, cancelled, an old paid one with a label (K1208-K1211)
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
    // Sharp screenshots for people to look at
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl, deviceScaleFactor: phone ? 3 : 2 });
    const page = await ctx.newPage();
    const NAV = "Kits That Have to Go Out";

    // The sidebar opens it (on a phone, from the menu)
    await open(page, "/admin/shop-orders?tab=to-ship", page.locator("[data-kits-to-ship]"));
    if (phone) await page.getByRole("button", { name: "Toggle menu" }).click();
    await page.getByRole("link", { name: NAV }).first().click();
    await page.getByRole("heading", { name: NAV, level: 1 }).waitFor({ timeout: 60_000 });
    check(`${W} sidebar: opens the page`, page.url().endsWith("/admin/kits-to-go-out"), page.url());
    if (phone) await page.waitForTimeout(300);

    const total = flat(await page.locator("[data-kits-to-ship-total]").innerText());
    check(`${W} breakdown: 7 orders, 12 items`, total === "7 orders · 12 items", total);
    const kitRows = (await page.locator("section[aria-labelledby='to-ship-kits'] [data-to-ship-row]").allInnerTexts()).map(flat);
    check(`${W} breakdown: 7× restoration kits then 2× crease kits`,
      kitRows.length === 2 && kitRows[0].startsWith("7× The Official Card Doc Restoration Kit") && kitRows[1].startsWith("2× Card Doc Official Crease Kit"), kitRows.join(" | "));
    const other = (await page.locator("section[aria-labelledby='to-ship-other'] [data-to-ship-row]").allInnerTexts()).map(flat);
    check(`${W} breakdown: tools: 3× Dragons Breath`, other.length === 1 && other[0].startsWith("3× Dragons Breath Tool"), other.join(" | "));

    const listed = await page.locator("[data-kit-order]").evaluateAll((els) => els.map((e) => e.getAttribute("data-kit-order")));
    check(`${W} orders: the 7 waiting, oldest first`, listed.join(",") === "K1201,K1202,K1203,K1204,K1205,K1206,K1207", listed.join(","));
    const six = flat(await page.locator("[data-kit-order='K1206'] summary").innerText());
    check(`${W} orders: a row says what's in it and that it needs a label`,
      six.includes("Test Kit Buyer 6") && six.includes("2× The Official Card Doc Restoration Kit, 3× Dragons Breath Tool") && six.includes("Needs a label") && six.includes("Austin, TX"), six);
    check(`${W} orders: closed until opened`, (await page.locator("details[data-kit-order]:not([open])").count()) === 7);

    // A breakdown order number opens that order's full card
    await page.locator("section[aria-labelledby='to-ship-other']").getByRole("link", { name: "K1206" }).click();
    await page.locator("details[data-kit-order='K1206'][open]").waitFor({ timeout: 10_000 });
    const card = page.locator("details[data-kit-order='K1206'] > div");
    const cardText = flat(await card.innerText());
    check(`${W} order: opens to its Kit Orders card (items, ship-to, total)`,
      cardText.includes("Items Ordered") && cardText.includes("Ship To") && cardText.includes("kit6@example.com") && cardText.includes("$95.98"), cardText.slice(0, 200));
    check(`${W} order: other orders stay closed`, (await page.locator("details[data-kit-order][open]").count()) === 1);

    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${W} no sideways scroll`, sideways <= 1, `${sideways}px`);
    await page.screenshot({ path: path.join(OUT, `kits-to-go-out-${phone ? "phone" : "desktop"}.png`), fullPage: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, `kits-to-go-out-${phone ? "phone" : "desktop"}-top.png`) });

    // The Kit Orders To Ship tab is unchanged: order numbers stay plain text there
    await open(page, "/admin/shop-orders?tab=to-ship", page.locator("[data-kits-to-ship]"));
    check(`${W} kit orders To Ship tab: order numbers not linked`, (await page.locator("[data-kits-to-ship] a[href^='#order-']").count()) === 0);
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
