// End to end: the search box over a place's cards (owner, Dec 7 2026: "in the spots where there
// can be multiple cards, u can also search so like in the cracked and waiting to be worked on,
// there is a search bar where I can search for specific cards in that location"). In a real
// browser against the harness (fake Supabase), at 1440 and 390 px: the Scan page's list for the
// Cracked pile (narrows as you type, says how many match, Enter picks the only match, Esc and
// Clear empty it) and the Desk page (narrows the panels; "Select all" picks the ones shown).
// The matching itself is tests/intake/place-card-search.test.ts.
//
//   node tests/intake/e2e/place-search.mjs
//   node tests/intake/e2e/place-search.mjs --only place-search-phone
//
// Screenshots go to tests/intake/e2e/out/place-search-*.png.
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

const PILE_CARDS = ["Test Charizard", "Test Venusaur", "Test Pikachu", "Test Blastoise", "Test Mewtwo"];
const DESK_CARDS = ["Test Gengar", "Test Snorlax", "Test Dragonite"];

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
  await insertRows("locations", [place(PILE, PILE_CODE, "CRACKED AND WAITING TO BE WORKED ON", 400), place(DESK, "LOC-DESK", "DESK", 500)]);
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

const h = await startHarness();
let browser;
try {
  await seed();
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  async function open(page, url, ready) {
    await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }

  for (const phone of [false, true]) {
    const name = phone ? "place-search-phone" : "place-search-desktop";
    if (!wanted(name)) continue;
    const W = phone ? "390" : "1440";
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

    // ── The Scan page: the Cracked pile's list ──
    {
      await open(page, "/admin/scan", page.locator('[data-scanner="ready"]').first());
      const box = page.locator("input[name='code']").first();
      if (!(await box.isVisible().catch(() => false))) await page.getByRole("button", { name: /^type a code instead$/i }).first().click();
      await box.waitFor({ timeout: 30_000 });
      await box.fill(PILE_CODE);
      await box.press("Enter");
      const list = page.locator('[data-screen="list"]');
      await list.waitFor({ timeout: 60_000 });
      const rows = list.locator("[data-card-row]");
      await rows.first().waitFor({ timeout: 30_000 });
      check(`${W} scan: the pile lists its 5 cards`, (await rows.count()) === 5, String(await rows.count()));
      const search = page.getByRole("searchbox", { name: /Search the cards in CRACKED AND WAITING TO BE WORKED ON/ });
      check(`${W} scan: the pile has a search box`, await search.isVisible());
      const status = list.locator("[data-place-search-status]");

      await search.fill("zard");
      check(`${W} scan: "zard" leaves Charizard`, (await rows.count()) === 1 && flat(await rows.first().innerText()).includes("Test Charizard"), flat(await list.innerText()).slice(0, 200));
      check(`${W} scan: it says 1 of 5 matches`, flat(await status.innerText()) === "1 of 5 cards matches.", await status.innerText());
      await page.screenshot({ path: path.join(OUT, `place-search-scan-${phone ? "phone" : "desktop"}.png`) });

      await search.fill("CD 2931 0");
      check(`${W} scan: a code with a space finds all of them`, (await rows.count()) === 5);
      await search.fill("mewtwo xyz");
      check(`${W} scan: no match says so and hides the list`, (await rows.count()) === 0 && flat(await status.innerText()) === "No cards here match “mewtwo xyz”.", await status.innerText());

      await search.press("Escape");
      check(`${W} scan: Esc empties the box and every card is back`, (await search.inputValue()) === "" && (await rows.count()) === 5);

      await search.fill("pika");
      await list.locator("[data-place-search-clear]").click();
      check(`${W} scan: Clear empties it`, (await search.inputValue()) === "" && (await rows.count()) === 5);

      await search.fill("blastoise");
      await search.press("Enter");
      await page.locator('[data-screen="list"]').waitFor({ state: "detached", timeout: 30_000 }).catch(() => {});
      const body = flat(await page.locator("body").innerText());
      check(`${W} scan: Enter picks the only match`, (await page.locator('[data-screen="list"]').count()) === 0 && body.includes("Test Blastoise"), body.slice(0, 200));
      const o = await sideways();
      check(`${W} scan: no sideways scroll`, o <= 1, `${o}px`);
    }

    // ── The Desk page ──
    {
      const heading = page.getByRole("heading", { name: "Test Gengar" });
      await open(page, "/admin/receiving/desk", heading);
      const search = page.getByRole("searchbox", { name: /Search the cards on DESK/ });
      check(`${W} desk: a search box over the panels`, await search.isVisible());
      const panels = page.getByRole("list", { name: "Cards on DESK" }).locator(":scope > li");
      check(`${W} desk: 3 panels`, (await panels.count()) === 3, String(await panels.count()));
      await search.fill("snor");
      check(`${W} desk: "snor" leaves Snorlax`, (await panels.count()) === 1 && flat(await panels.first().innerText()).includes("Test Snorlax"));
      const all = page.getByRole("button", { name: /^Select all 1 shown$/ });
      check(`${W} desk: Select all counts the cards shown`, await all.isVisible());
      await all.click();
      check(`${W} desk: it picks only those`, (await page.getByRole("group", { name: "Picked cards" }).innerText()).includes("1 picked"));
      await page.screenshot({ path: path.join(OUT, `place-search-desk-${phone ? "phone" : "desktop"}.png`) });
      await search.fill("");
      check(`${W} desk: emptied, all 3 are back`, (await panels.count()) === 3);
      const o = await sideways();
      check(`${W} desk: no sideways scroll`, o <= 1, `${o}px`);
    }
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
fs.writeFileSync(path.join(OUT, "place-search-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
