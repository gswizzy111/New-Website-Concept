// End to end: "Buy another label to send cards in" (lib/inbound-labels) in a real
// browser against the harness (fake Supabase, no real Shippo or email). Nothing
// here buys a label: the purchase itself is covered by
// tests/intake/inbound-labels.test.ts with a fake Shippo; the browser's buy
// request is answered in the browser.
//
//   node tests/intake/e2e/inbound-labels.mjs
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/inbound-labels.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/inbound-labels-*.png.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, loadPlaywright, newAdminContext, reset, insertRows, dump, serverErrorsSince } from "../harness/start.mjs";
import { IDS, ORDER_NUMBERS } from "../harness/seed.mjs";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const SELF = IDS.noDateOrder;      // self-ship, received, paid: no first label
const PREPAID = IDS.inProgressOrder; // prepaid label order whose first label was never made
const UNPAID = "0e0000aa-0000-4000-8000-000000000001";
const BOUGHT = "0e0000bb-0000-4000-8000-000000000001";
const STALE = "0e0000bb-0000-4000-8000-000000000002";
const TRACKING = "9400100000000000000001";

const h = await startHarness();
let browser;
try {
  await reset();
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  await insertRows("orders", [{
    id: UNPAID, order_number: "CD-2999", customer_name: "Test Unpaid", customer_email: "test.unpaid@example.com", customer_phone: "555",
    status: "awaiting_payment", payment_status: "pending", inbound_method: "self_ship", ship_from_address: { street1: "1 A St", city: "Philadelphia", state: "PA", zip: "19103" },
    ship_to_address: {}, subtotal_cents: 0, total_cents: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
    created_at: ago(600),
  }]);
  await insertRows("inbound_labels", [
    {
      id: BOUGHT, order_id: SELF, request_id: "seed-bought-0001", status: "purchased", carrier: "USPS", service: "Ground Advantage",
      tracking_number: TRACKING, tracking_url: null, label_url: "https://example.com/inbound-label.pdf", shippo_transaction_id: "tx_seed",
      cost_cents: 540, insurance_cents: 0, signature: false, note: "second batch", created_by: "harness-admin",
      created_at: ago(2 * 24 * 60), purchased_at: ago(2 * 24 * 60), delivered_at: null, tracking_status: null, emailed_at: ago(2 * 24 * 60), email_error: null, error: null,
    },
    {
      id: STALE, order_id: SELF, request_id: "seed-stale-0001", status: "claimed", carrier: "USPS", service: "Ground Advantage",
      note: null, created_by: "harness-admin", created_at: ago(10), error: null,
    },
  ]);

  // Signed out: the admin route refuses before anything
  const signedOut = await fetch(`${h.appUrl}/api/admin/orders/${SELF}/inbound-labels`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: "signed-out-0001" }) });
  check("signed out: POST is refused", signedOut.status === 401, `HTTP ${signedOut.status}`);

  // The permanent link of a bought extra label (next dev can answer a route's very first request,
  // while it is still compiling it, with its own HTML 404 page: warm it up first)
  await fetch(`${h.appUrl}/api/shipping/inbound-label/${BOUGHT}`, { redirect: "manual" }).catch(() => null);
  const link = await fetch(`${h.appUrl}/api/shipping/inbound-label/${BOUGHT}`, { redirect: "manual" });
  check("permanent link redirects to the stored label", link.status === 302 && link.headers.get("location") === "https://example.com/inbound-label.pdf", `HTTP ${link.status} ${link.headers.get("location")}`);
  const noLink = await fetch(`${h.appUrl}/api/shipping/inbound-label/${STALE}`, { redirect: "manual" });
  check("permanent link of a label that wasn't bought is 404", noLink.status === 404, `HTTP ${noLink.status}`);

  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const before = serverErrorsSince(0).offset;

  // ── Desktop: the order page ──────────────────────────────────────────
  const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
  const page = await ctx.newPage();
  await page.goto(`/admin/orders/${SELF}`, { waitUntil: "load", timeout: 240_000 });
  const panel = page.locator("#inbound-labels");
  await panel.waitFor({ timeout: 60_000 });
  const text = await page.locator("body").innerText();
  check("order page: the panel", text.includes("Labels to send cards in") && text.includes("Buy another label to send cards in"));
  check("order page: another package is on its way", text.includes(`Another package is on its way (tracking ${TRACKING}, USPS). Note: second batch.`));
  check("order page: the bought label is listed as label 1 with its tracking", (await panel.innerText()).includes("Label 1") && (await panel.innerText()).includes(TRACKING));
  check("order page: the unfinished purchase is shown", (await panel.innerText()).includes("Never finished"));
  await panel.screenshot({ path: path.join(OUT, "inbound-labels-panel-desktop.png") });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(OUT, "inbound-labels-order-top-desktop.png") });

  // Clear the unfinished purchase (staff checked Shippo)
  await panel.getByRole("button", { name: "It wasn't bought: clear it" }).first().click();
  await panel.getByRole("button", { name: "Yes, none was bought" }).click();
  await panel.getByText("Cleared. You can buy another label now.").waitFor({ timeout: 30_000 });
  const afterClear = (await dump()).tables.inbound_labels.find((r) => r.id === STALE);
  check("clearing marks the claim failed", afterClear?.status === "failed" && /^Cleared by harness-admin: no label was bought/.test(afterClear?.error ?? ""), `${afterClear?.status} ${afterClear?.error}`);
  // The page refreshes: the cleared try moves under "tries that didn't buy a label"
  const refreshed = await panel.getByText("Never finished", { exact: true }).waitFor({ state: "detached", timeout: 60_000 }).then(() => true, () => false);
  check("after clearing, the list refreshes", refreshed && (await panel.innerText()).includes("1 try that didn't buy a label"));

  // Open the form; the purchase itself is answered in the browser (no Shippo here)
  let sent = null;
  await page.route(`**/api/admin/orders/${SELF}/inbound-labels`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent = route.request().postDataJSON();
    await route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        ok: true, number: 2, repeated: false, emailed: true, emailError: null, saveError: null,
        link: `${h.appUrl}/api/shipping/inbound-label/${BOUGHT}`,
        label: { carrier: "USPS", service: "Ground Advantage", cost_cents: 540, tracking_number: "9400100000000000000002", label_url: "https://example.com/inbound-label.pdf" },
      }),
    });
  });
  await panel.getByRole("button", { name: "Buy another label to send cards in" }).click();
  await panel.getByLabel("Note (only staff see it)").fill("forgot a card");
  const formText = await panel.innerText();
  check("form: from, to, service and email", /From\s+Test Customer E, 100 Test Street, Philadelphia, PA 19103/.test(formText) && formText.includes("The cheapest USPS rate") && formText.includes("The label goes to test.customer.e@example.com"));
  await panel.screenshot({ path: path.join(OUT, "inbound-labels-form-desktop.png") });
  await panel.getByRole("button", { name: "Buy label and email it" }).click();
  await panel.getByText("Label 2 bought: USPS Ground Advantage, $5.40.").waitFor({ timeout: 30_000 });
  check("buy: the request carries a tap id and the note", typeof sent?.requestId === "string" && sent.requestId.length >= 8 && sent?.note === "forgot a card", JSON.stringify(sent));
  const doneText = await panel.innerText();
  check("buy: shows the label to print and copy, and that it was emailed", doneText.includes("Open label to print") && doneText.includes("Copy link") && doneText.includes("Emailed to test.customer.e@example.com."));
  await panel.screenshot({ path: path.join(OUT, "inbound-labels-bought-desktop.png") });
  await page.unroute(`**/api/admin/orders/${SELF}/inbound-labels`);

  // Refusals from the real route (no Shippo call): a bad tap id, an unpaid order
  const bad = await ctx.request.post(`/api/admin/orders/${SELF}/inbound-labels`, { data: { requestId: "x" } });
  check("route: a bad tap id is 400", bad.status() === 400, `HTTP ${bad.status()}`);
  const unpaid = await ctx.request.post(`/api/admin/orders/${UNPAID}/inbound-labels`, { data: { requestId: "unpaid-tap-0001" } });
  const unpaidBody = await unpaid.json().catch(() => ({}));
  check("route: an unpaid order is refused, nothing claimed", unpaid.status() === 400 && /Only a paid order/.test(unpaidBody.error ?? "") && !(await dump()).tables.inbound_labels.some((r) => r.order_id === UNPAID), `HTTP ${unpaid.status()} ${unpaidBody.error}`);
  await page.goto(`/admin/orders/${UNPAID}`, { waitUntil: "load", timeout: 240_000 });
  const unpaidPanel = await page.locator("#inbound-labels").innerText();
  check("order page: an unpaid order's button is off, with why", unpaidPanel.includes("Only a paid order can get another label."));

  // A prepaid-label order whose first label was never made: the form says to regenerate that one
  await page.goto(`/admin/orders/${PREPAID}`, { waitUntil: "load", timeout: 240_000 });
  await page.locator("#inbound-labels").getByRole("button", { name: "Buy another label to send cards in" }).click();
  check("form: points to Regenerate label for a missing first label", (await page.locator("#inbound-labels").innerText()).includes("use Regenerate label under Shipping"));

  // ── Receiving ────────────────────────────────────────────────────────
  await page.goto(`/admin/receiving/${SELF}`, { waitUntil: "load", timeout: 240_000 });
  // The page streams in after its loading skeleton
  await page.getByRole("heading", { name: "Test Customer E" }).waitFor({ timeout: 60_000 });
  const recv = await page.locator("body").innerText();
  check("Receiving (order): another package is on its way", recv.includes(`Another package is on its way (tracking ${TRACKING}, USPS).`) && recv.includes("+ Add a card"));
  await page.screenshot({ path: path.join(OUT, "inbound-labels-receiving-desktop.png") });
  await page.goto("/admin/receiving", { waitUntil: "load", timeout: 240_000 });
  await page.getByRole("heading", { name: "Receiving", exact: true }).waitFor({ timeout: 60_000 });
  const list = await page.locator("#extra-packages-h").locator("..").innerText().catch(() => "");
  check("Receiving (list): extra packages on the way", list.includes("Extra packages on the way") && list.includes(ORDER_NUMBERS.noDateOrder) && list.includes(TRACKING));
  await ctx.close();

  // ── Phone ────────────────────────────────────────────────────────────
  const phone = await newAdminContext(browser, { phone: true, appUrl: h.appUrl });
  const p2 = await phone.newPage();
  await p2.goto(`/admin/orders/${SELF}`, { waitUntil: "load", timeout: 240_000 });
  await p2.locator("#inbound-labels").scrollIntoViewIfNeeded();
  await p2.locator("#inbound-labels").getByRole("button", { name: "Buy another label to send cards in" }).click();
  await p2.locator("#inbound-labels").screenshot({ path: path.join(OUT, "inbound-labels-panel-phone.png") });
  const overflow = await p2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("phone: no sideways scroll", !overflow);
  await p2.goto(`/admin/receiving/${SELF}`, { waitUntil: "load", timeout: 240_000 });
  await p2.getByText("Another package is on its way").waitFor({ timeout: 60_000 });
  await p2.screenshot({ path: path.join(OUT, "inbound-labels-receiving-phone.png") });
  await phone.close();

  const errors = serverErrorsSince(before).errors.filter((e) => /inbound|Unhandled|TypeError|ReferenceError/i.test(e));
  check("no server errors from these pages", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await browser?.close();
  await h.stop();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
