// End to end: step piles and what customers see (owner, Dec 7 2026: "if a card is at a step and then
// I press change step and move it somewhere, it moves away from where it is right now. also when I
// move stuff around with the scanners or pressing, I want that to be shown to the customers"). In a
// real browser against the harness (fake Supabase, no real email), at 1440 and 390 px: a card typed
// into BOOK DRYING on the Scan page is at Drying, the customer's order page shows "Now: Drying" on
// its row and the step in Updates; Change step to Heat Press takes it out of BOOK DRYING.
//
//   node tests/intake/e2e/step-piles.mjs
//
// Screenshots go to tests/intake/e2e/out/step-piles-*.png.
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
const only = (() => {
  const i = process.argv.indexOf("--only");
  return i > 0 ? process.argv[i + 1].split(",") : null;
})();
const wanted = (name) => !only || only.includes(name);

const ORDER = "0e000aa1-0000-4000-8000-000000000001";       // CD-2931
const NUM = "CD-2931";
const BAG = "0e000bb1-0000-4000-8000-000000000001";         // CD-2931-G
const PILE = "0e000ee1-0000-4000-8000-000000000001";        // LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON
const DESK = "0e000ee1-0000-4000-8000-000000000002";        // LOC-DESK
const PILE_CODE = "LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON";
const created = "2026-11-20T15:00:00.000Z";
const address = (name) => ({ name, street1: "100 Test Street", city: "Newark", state: "NJ", zip: "07102", country: "US" });

const PILE_CARDS = [];
const DESK_CARDS = ["Test Gengar", "Test Snorlax"];
const DRYING = "0e000ee1-0000-4000-8000-000000000003";        // LOC-BOOK-DRYING
const EMAIL = "test.placesearch@example.com";

const place = (id, code, name, sort) => ({ id, code, name, kind: "other", station: null, serial: null, capacity: null, stage: null, due_date: null, sort, active: true, created_at: created, created_by: "setup" });

async function seed() {
  await reset();
  await insertRows("orders", [{
    id: ORDER, order_number: NUM, status: "in_progress",
    customer_name: "Test Place Search", customer_email: "test.placesearch@example.com", customer_phone: "555-0100",
    ship_from_address: address("Test Place Search"), ship_to_address: address("The shop"),
    inbound_method: "dropoff", inbound_cost_cents: 0, payment_status: "paid", payment_method: "stripe", restoration_photos: [],
    discount_cents: 0, discount_percent: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
    add_signature_confirmation: false, insurance_election: "declined", insurance_declared_value_cents: 0, insurance_type: null,
    customer_notes: null, admin_notes: null, internal_notes: null, due_date: null, restoration_tier: "premium",
    subtotal_cents: 96000, shipping_cents: 0, total_cents: 96000, stripe_session_id: "cs_harness_placesearch", stripe_payment_intent_id: "pi_harness_placesearch",
    terms_version_id: null, created_at: created, updated_at: created,
  }]);
  await insertRows("locations", [place(PILE, PILE_CODE, "CRACKED AND WAITING TO BE WORKED ON", 400), place(DESK, "LOC-DESK", "DESK", 500), place(DRYING, "LOC-BOOK-DRYING", "BOOK DRYING", 450)]);
  await insertRows("tier_bags", [{
    id: BAG, order_id: ORDER, tier: "premium", bag_code: `${NUM}-G`, batch: 1, received_on: "2026-11-20", due_date: "2026-12-10", due_status: "calculated",
    turnaround_days: 20, due_note: null, completed_at: null, completion_seen_at: null, label_printed_at: null, source: "receiving",
    created_at: created, created_by: "harness", location_id: null, located_at: null,
  }]);
  const all = [...PILE_CARDS.map((n) => [n, PILE]), ...DESK_CARDS.map((n) => [n, DESK])];
  await insertRows("cards", all.map(([name, at], i) => ({
    id: `0e000cc1-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, card_name: name, card_seq: i + 1, card_code: `${NUM}-${String(i + 1).padStart(2, "0")}`,
    card_set: "Base Set", card_year: "1999", estimated_value_cents: 15000, notes: null, photo_urls: [], service_ids: [], completed: false, completed_at: null,
    original_data: null, variation: null, grading_company: null, grade: null, cert_number: null, known_defects: null, slab_removal_selected: false,
    pregrade_selected: false, status: "in_progress", service_price_cents: 12000, discount_cents: 0, tax_cents: 0, refunded_cents: 0, current_round: 1,
    catalog_card_id: null, catalog_image_url: null, bag_id: BAG, received_at: "2026-11-20T16:00:00.000Z", received_by: "harness",
    awaiting_arrival: false, receiving_photo_urls: [], location_id: at, located_at: `2026-11-28T15:00:${String(i).padStart(2, "0")}.000Z`, tier: "premium",
    order_id: ORDER, created_at: `2026-11-20T15:00:${String(i + 1).padStart(2, "0")}.000Z`,
  })));
}

const GENGAR = "0e000cc1-0000-4000-8000-000000000001";
const GENGAR_CODE = "CD-2931-01";

const h = await startHarness();
let browser;
try {
  await seed();
  // Gengar reached Humidity Press yesterday (customer visible); Snorlax not started
  await insertRows("order_events", [{
    id: "0e000dd1-0000-4000-8000-000000000001", order_id: ORDER, event_type: "stage_update", description: `Stage: Humidity Press [card:${GENGAR}]`,
    metadata: { card_id: GENGAR, stage: "Humidity Press", round: 1, by: "setup" }, is_customer_visible: true, created_at: "2026-12-06T15:00:00.000Z", created_by: "setup",
  }]);
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  async function open(page, url, ready) {
    await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }
  const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
  const page = await ctx.newPage();
  const customerUrl = `/orders/${NUM}?email=${encodeURIComponent(EMAIL)}`;

  // The customer page before: Gengar at Humidity press
  {
    const heading = page.getByRole("heading", { name: /^Your Cards \(2\)$/ });
    await open(page, customerUrl, heading);
    const row = page.locator(`[data-card-row="${GENGAR}"]`);
    check("customer: Gengar's row says Now: Humidity press", flat(await row.locator("[data-card-step]").innerText().catch(() => "")) === "Now: Humidity press", flat(await row.innerText()));
    const snorlax = page.locator('[data-card-row="0e000cc1-0000-4000-8000-000000000002"]');
    check("customer: a card at no step has no Now line", (await snorlax.locator("[data-card-step]").count()) === 0);
  }

  // The Scan page: Gengar, then BOOK DRYING (twice: card, then place)
  async function typeCode(code) {
    const box = page.locator("input[name='code']").first();
    if (!(await box.isVisible().catch(() => false))) await page.getByRole("button", { name: /^type a code instead$/i }).first().click();
    await box.waitFor({ timeout: 30_000 });
    await box.fill(code);
    await box.press("Enter");
  }
  {
    await open(page, "/admin/scan", page.locator('[data-scanner="ready"]').first());
    // Warm the dev server's routes first (a cold compile can take longer than the 30 s a move waits for its second scan)
    await typeCode("LOC-BOOK-DRYING");
    await page.locator('[data-screen="place"], [data-screen="list"]').first().waitFor({ timeout: 120_000 }).catch(() => {});
    await typeCode(GENGAR_CODE);
    await page.locator('[data-screen="card"]').first().waitFor({ timeout: 60_000 });
    // The handheld scanner (keys typed fast with nothing focused); the same label twice, 2 s apart (a quicker repeat is one scan)
    const scanLabel = async (code) => {
      await page.evaluate(() => { const a = document.activeElement; if (a && a !== document.body && typeof a.blur === "function") a.blur(); });
      await page.keyboard.type(`HTTPS://THECARDDOC1.COM/Q/${code}`, { delay: 10 });
      await page.keyboard.press("Enter");
    };
    await page.waitForTimeout(2200);
    await scanLabel("LOC-BOOK-DRYING");
    await page.getByText(/scan BOOK DRYING again to move CD-2931-01 here/i).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2200);
    const moved = page.waitForResponse((r) => /\/api\/admin\/track\/(move|assign)$/.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 60_000 });
    await scanLabel("LOC-BOOK-DRYING");
    await moved;
    await page.getByText(/Step: Drying/).first().waitFor({ timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const body = flat(await page.locator("body").innerText());
    check("scan: into BOOK DRYING says the step is Drying", /Step: Drying/.test(body), body.slice(body.indexOf("Scan "), body.indexOf("Scan ") + 400));
    await page.screenshot({ path: path.join(OUT, "step-piles-scan.png") });
  }

  // The customer page after: Now: Drying, and the step in Updates
  {
    const heading = page.getByRole("heading", { name: /^Your Cards \(2\)$/ });
    await open(page, customerUrl, heading);
    const row = page.locator(`[data-card-row="${GENGAR}"]`);
    check("customer: Gengar's row says Now: Drying", flat(await row.locator("[data-card-step]").innerText().catch(() => "")) === "Now: Drying", flat(await row.innerText()));
    const updates = flat(await page.getByRole("heading", { name: "Updates" }).locator("xpath=..").innerText().catch(() => ""));
    check("customer: Updates lists Drying for Gengar", updates.includes("Drying") && updates.includes("Test Gengar"), updates.slice(0, 300));
    await row.screenshot({ path: path.join(OUT, "step-piles-customer-row.png") });
    for (const phone of [false, true]) {
      const c = await newAdminContext(browser, { phone, appUrl: h.appUrl });
      const p = await c.newPage();
      await open(p, customerUrl, p.getByRole("heading", { name: /^Your Cards \(2\)$/ }));
      const o = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${phone ? 390 : 1440} customer page: no sideways scroll`, o <= 1, `${o}px`);
      await p.locator(`[data-card-row="${GENGAR}"]`).locator("xpath=../..").screenshot({ path: path.join(OUT, `step-piles-customer-${phone ? "phone" : "desktop"}.png`) });
      await c.close();
    }
  }

  // Change step to Heat Press on the Scan page: out of BOOK DRYING
  {
    await open(page, "/admin/scan", page.locator('[data-scanner="ready"]').first());
    await typeCode(GENGAR_CODE);
    await page.locator('[data-screen="card"]').first().waitFor({ timeout: 60_000 });
    const change = page.getByRole("button", { name: /^Change step$/ }).first();
    await change.click();
    await page.getByRole("button", { name: /^Heat Press$/ }).first().click();
    await page.getByText(/out of BOOK DRYING/).first().waitFor({ timeout: 60_000 }).catch(() => {});
    const body = flat(await page.locator("body").innerText());
    check("scan: Change step to Heat Press takes it out of BOOK DRYING", /Took CD-2931-01 out of BOOK DRYING \(now Heat Press\)/.test(body), body.slice(body.indexOf("Scan "), body.indexOf("Scan ") + 500));
    await page.screenshot({ path: path.join(OUT, "step-piles-change-step.png") });
  }
  await ctx.close();

  const errs = serverErrorsSince(errorsAt);
  check("no server errors", errs.errors.length === 0, errs.errors.slice(0, 3).join(" | ").slice(0, 400));
} catch (e) {
  check("scenario ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
} finally {
  await browser?.close();
  await h.stop?.();
}
fs.writeFileSync(path.join(OUT, "step-piles-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
