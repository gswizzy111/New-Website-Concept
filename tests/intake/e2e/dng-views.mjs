// End to end: a DO NOT WORK / DNG card says so everywhere a person looks at it, and nobody can
// work it (owner, Nov 29 2026: "on some dropoff orders, there are cards we simply dont work on.
// For those I want a way to track them in our system and keep it organized while also letting
// the restorer know they arent being worked on"). In a real browser against the harness (fake
// Supabase, no real Stripe or email), at 1440 and 390 px: the admin order page's Cards list (the
// DO NOT WORK badge where Done sits, its note, "3/3 done · 1 DNG") and Restoration Stages (no
// buttons), the receiving card and bag pages, the scan landing, the Desk, the Scan page, and the
// customer's order page ("Not being worked on", no price, no tier name). No page scrolls sideways.
// The rules (no step, no Done, the routes' 409) are lib/intake's; the view helpers are
// tests/intake/dng-views.test.ts.
//
//   node tests/intake/e2e/dng-views.mjs                         both widths
//   node tests/intake/e2e/dng-views.mjs --only dng-views-phone
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/dng-views.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/dng-*.png.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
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
const wanted = (name) => !only || only.some((o) => (o.endsWith("*") ? name.startsWith(o.slice(0, -1)) : o === name));

// The words (lib/intake/no-work.ts)
const DNG = "DO NOT WORK";
const NOTE = "DO NOT WORK: this card isn't being worked on. It goes back to the customer as is.";
const CUSTOMER_PILL = "Not being worked on";

// ── Fake data: a drop-off order, three Gold cards done and one DO NOT WORK card on the desk ──
const ORDER = "0d000aa1-0000-4000-8000-000000000001";       // CD-2912, in progress, paid
const NUM = "CD-2912";
const EMAIL = "test.dngviews@example.com";
const BAG_G = "0d000bb1-0000-4000-8000-000000000001";       // CD-2912-G (Gold)
const BAG_X = "0d000bb1-0000-4000-8000-000000000002";       // CD-2912-X (DO NOT WORK / DNG)
const DESK = "0d000ee1-0000-4000-8000-000000000001";        // LOC-DESK
const CHARIZARD = "0d000cc1-0000-4000-8000-000000000001";
const VENUSAUR = "0d000cc1-0000-4000-8000-000000000002";
const PIKACHU = "0d000cc1-0000-4000-8000-000000000003";
const BLASTOISE = "0d000cc1-0000-4000-8000-000000000004";   // DO NOT WORK / DNG, on the desk
const DNG_CODE = "CD-2912-04";
const TERMS = "0d000dd1-0000-4000-8000-000000000001";
const created = "2026-11-20T15:00:00.000Z";

const address = (name) => ({ name, street1: "100 Test Street", city: "Newark", state: "NJ", zip: "07102", country: "US" });
const order = (over) => ({
  customer_name: "Test Dng Views", customer_email: EMAIL, customer_phone: "555-0100",
  ship_from_address: address("Test Dng Views"), ship_to_address: address("The shop"),
  inbound_method: "dropoff", inbound_cost_cents: 0, payment_status: "paid", payment_method: "stripe", restoration_photos: [],
  discount_cents: 0, discount_percent: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
  add_signature_confirmation: false, insurance_election: "declined", insurance_declared_value_cents: 0, insurance_type: null,
  customer_notes: null, admin_notes: null, internal_notes: null, due_date: null, restoration_tier: "premium",
  subtotal_cents: 36000, shipping_cents: 2400, total_cents: 38400, stripe_session_id: "cs_harness_dngviews", stripe_payment_intent_id: "pi_harness_dngviews",
  terms_version_id: TERMS, created_at: created, updated_at: created, ...over,
});
const card = (over) => ({
  card_set: "Base Set", card_year: "1999", estimated_value_cents: 15000, notes: null, photo_urls: [], service_ids: [], completed: false, completed_at: null,
  original_data: null, variation: null, grading_company: null, grade: null, cert_number: null, known_defects: null, slab_removal_selected: false,
  pregrade_selected: false, status: "in_progress", service_price_cents: 12000, discount_cents: 0, tax_cents: 0, refunded_cents: 0, current_round: 1,
  catalog_card_id: null, catalog_image_url: null, bag_id: BAG_G, received_at: "2026-11-20T16:00:00.000Z", received_by: "harness",
  awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, tier: "premium", order_id: ORDER, ...over,
});
const bag = (over) => ({
  order_id: ORDER, batch: 1, received_on: "2026-11-20", due_date: "2026-12-10", due_status: "calculated", turnaround_days: 20, due_note: null,
  completed_at: null, completion_seen_at: null, label_printed_at: null, source: "receiving", created_at: created, created_by: "harness",
  location_id: null, located_at: null, ...over,
});

async function seed() {
  await reset();
  await insertRows("terms_versions", [{ id: TERMS, version: "1.1", effective_date: "2026-10-23", content_markdown: "Test Terms.", content_sha256: "x", pdf_url: null, created_at: "2026-10-23T12:00:00.000Z" }]);
  await insertRows("orders", [order({ id: ORDER, order_number: NUM, status: "in_progress" })]);
  await insertRows("locations", [{ id: DESK, code: "LOC-DESK", name: "DESK", kind: "other", station: null, serial: null, capacity: null, stage: null, due_date: null, sort: 500, active: true, created_at: created, created_by: "setup" }]);
  await insertRows("tier_bags", [
    bag({ id: BAG_G, tier: "premium", bag_code: `${NUM}-G` }),
    bag({ id: BAG_X, tier: "dng", bag_code: `${NUM}-X`, due_date: null, due_status: "pending", turnaround_days: null }),
  ]);
  const done = { completed: true, completed_at: "2026-11-27T12:00:00.000Z" };
  await insertRows("cards", [
    card({ id: CHARIZARD, card_name: "Test Charizard", card_seq: 1, card_code: `${NUM}-01`, ...done, created_at: "2026-11-20T15:00:01.000Z" }),
    card({ id: VENUSAUR, card_name: "Test Venusaur", card_seq: 2, card_code: `${NUM}-02`, ...done, created_at: "2026-11-20T15:00:02.000Z" }),
    card({ id: PIKACHU, card_name: "Test Pikachu", card_seq: 3, card_code: `${NUM}-03`, ...done, created_at: "2026-11-20T15:00:03.000Z" }),
    card({
      id: BLASTOISE, card_name: "Test Blastoise", card_seq: 4, card_code: DNG_CODE, tier: "dng", bag_id: BAG_X, service_price_cents: 0,
      location_id: DESK, located_at: "2026-11-28T15:00:00.000Z", created_at: "2026-11-20T15:00:04.000Z",
    }),
  ]);
  await insertRows("order_services", [{ id: crypto.randomUUID(), order_id: ORDER, service_id: "premium", service_name: "Gold - Full Restoration & PSA Prep", price_cents: 12000, quantity: 3 }]);
  await insertRows("signatures", [{
    id: crypto.randomUUID(), order_id: ORDER, type: "master_terms", order_item_id: null, terms_version_id: TERMS, document_title: "Terms of Service v1.1",
    document_text: "Test master signature.", document_sha256: "x", typed_full_name: "Test Dng Views", email: EMAIL,
    email_verified: false, signed_at: "2026-11-20T14:59:00.000Z", created_at: "2026-11-20T14:59:00.000Z", ip_address: "127.0.0.1", user_agent: "harness",
    signed_pdf_url: null, card_snapshot: { order_number: NUM, cards: [], total_cents: 38400, choices: [], order_lines: [] },
  }]);
}

const h = await startHarness();
let browser;
try {
  await seed();
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  const overflowOf = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  async function open(page, url, ready) {
    await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }

  for (const phone of [false, true]) {
    const name = phone ? "dng-views-phone" : "dng-views-desktop";
    if (!wanted(name)) continue;
    const W = phone ? "390" : "1440";
    const tag = phone ? "phone" : "desktop";
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const noSideways = async (where) => {
      const o = await overflowOf(page);
      check(`${W} ${where}: no sideways scroll`, o <= 1, `${o}px`);
    };
    const width = await page.evaluate(() => window.innerWidth).catch(() => 0);

    // ── The admin order page: Cards list and Restoration Stages ──
    {
      const heading = page.getByRole("heading", { name: /^Cards \(4\)$/ });
      await open(page, `/admin/orders/${ORDER}`, heading);
      const cards = heading.locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
      const pill = cards.locator("[data-cards-done]");
      check(`${W} order page: the done pill counts the DNG card apart, green`, flat(await pill.innerText()) === "3/3 done · 1 DNG" && (await pill.getAttribute("data-cards-done")) === "all", flat(await pill.innerText()));
      const row = cards.locator(`[data-card-row="${BLASTOISE}"]`);
      const text = flat(await row.innerText());
      check(`${W} order page: the DNG card row is DO NOT WORK, with its note`, (await row.getAttribute("data-card-state")) === "dng" && text.includes(NOTE), text.slice(0, 220));
      check(`${W} order page: no Done toggle on the DNG card`, (await row.getByRole("button", { name: /Mark Done|^Done$/ }).count()) === 0);
      check(`${W} order page: the other cards keep their Done toggle`, (await cards.locator(`[data-card-row="${CHARIZARD}"]`).getByRole("button", { name: "Done" }).count()) === 1);
      const badge = row.locator("[data-dng-badge]").first();
      const badgeBox = await badge.boundingBox();
      const headBox = await row.locator("div").first().boundingBox();
      check(`${W} order page: the DO NOT WORK badge says so, where Done sits (right of the header)`,
        (await badge.innerText()).trim() === DNG && badgeBox && headBox && badgeBox.x + badgeBox.width > headBox.x + headBox.width - 40 && badgeBox.x + badgeBox.width <= (width || 1440) + 0.5,
        JSON.stringify({ badgeBox, headBox }));
      await noSideways("order page");
      await row.scrollIntoViewIfNeeded();
      await cards.screenshot({ path: path.join(OUT, `dng-order-cards-${tag}.png`) });

      const stages = page.locator("h2", { hasText: "Restoration Stages" }).locator("xpath=..");
      const sRow = stages.locator(`[data-stage-card="${BLASTOISE}"]`);
      const sText = flat(await sRow.innerText());
      check(`${W} stages: the DNG card shows DO NOT WORK and its note, no step buttons, no Done, no new round`,
        (await sRow.getAttribute("data-stage-state")) === "dng" && sText.includes(DNG) && sText.includes(NOTE) && (await sRow.getByRole("button").count()) === 0, sText.slice(0, 200));
      check(`${W} stages: a done card still has its buttons (Done toggle, Start Round 2)`, (await stages.locator(`[data-stage-card="${CHARIZARD}"]`).getByRole("button").count()) >= 1);
      await stages.screenshot({ path: path.join(OUT, `dng-order-stages-${tag}.png`) });
    }

    // ── The receiving card page: DO NOT WORK, no step picker ──
    {
      const step = page.locator("[data-current-step]");
      await open(page, `/admin/receiving/card/${BLASTOISE}`, step);
      check(`${W} card page: Current step is DO NOT WORK`, flat(await step.innerText()) === DNG, flat(await step.innerText()));
      check(`${W} card page: the DO NOT WORK note`, flat(await page.locator("[data-dng-note]").first().innerText()) === NOTE);
      check(`${W} card page: no step to pick`, (await page.getByRole("button", { name: /Humidor|Clamp Work|Final Dry/ }).count()) === 0 && (await page.getByRole("group", { name: /^Step for/ }).count()) === 0);
      check(`${W} card page: the DO NOT WORK badge in the header`, (await page.locator("header [data-dng-badge]").count()) === 1);
      await noSideways("card page");
      await page.screenshot({ path: path.join(OUT, `dng-card-page-${tag}.png`), fullPage: true });
    }

    // ── The receiving bag page of the DO NOT WORK bag ──
    {
      const list = page.locator("[data-dng-cards]");
      await open(page, `/admin/receiving/bag/${BAG_X}`, list);
      check(`${W} bag page: the DO NOT WORK bag says so`, flat(await page.locator("[data-dng-note]").first().innerText()) === NOTE && (await page.locator("header [data-dng-badge]").count()) === 1);
      check(`${W} bag page: its card is listed DO NOT WORK, with no step picker`, flat(await list.innerText()).includes("Test Blastoise") && (await page.getByRole("button", { name: /Humidor|Change step/ }).count()) === 0, flat(await list.innerText()).slice(0, 160));
      await noSideways("bag page");
      await page.screenshot({ path: path.join(OUT, `dng-bag-page-${tag}.png`), fullPage: true });
    }

    // ── The scan landing (the order's QR) ──
    {
      const panel = page.locator(`[data-open-card="${BLASTOISE}"]`);
      await open(page, `/admin/receiving/open/${NUM}`, panel);
      const t = flat(await panel.innerText());
      check(`${W} scan landing: the DNG card is DO NOT WORK, with its note`, (await panel.getAttribute("data-open-state")) === "dng" && (await panel.locator("[data-dng-badge]").innerText()).trim() === DNG && t.includes(NOTE), t.slice(0, 220));
      check(`${W} scan landing: no Move or Done on the DNG card`, (await panel.getByRole("button", { name: /Move|Done/ }).count()) === 0);
      await noSideways("scan landing");
      await panel.scrollIntoViewIfNeeded();
      await panel.screenshot({ path: path.join(OUT, `dng-scan-landing-${tag}.png`) });
    }

    // ── The Desk: the DNG card on it ──
    {
      const heading = page.getByRole("heading", { name: "Test Blastoise" });
      await open(page, `/admin/receiving/desk`, heading);
      const panel = heading.locator("xpath=ancestor::li[1]");
      const t = flat(await panel.innerText());
      check(`${W} desk: the DNG card says DO NOT WORK and its note`, (await panel.locator("[data-dng-badge]").innerText()).trim() === DNG && t.includes(NOTE), t.slice(0, 220));
      check(`${W} desk: Put in holder and Done are off; Take out works`,
        (await panel.getByRole("button", { name: "Put in holder" }).isDisabled()) && (await panel.getByRole("button", { name: /^Done$/ }).isDisabled()) && !(await panel.getByRole("button", { name: "Take out" }).isDisabled()));
      await noSideways("desk");
      await panel.screenshot({ path: path.join(OUT, `dng-desk-${tag}.png`) });
    }

    // ── The Scan page: the DNG card typed in ──
    {
      await open(page, "/admin/scan", page.locator('[data-scanner="ready"]').first());
      const box = page.getByRole("textbox", { name: /scan|code/i }).or(page.locator("input[data-scan-input], input[name='code']")).first();
      if (!(await box.isVisible().catch(() => false))) await page.getByRole("button", { name: /^type a code instead$/i }).first().click();
      await box.waitFor({ timeout: 30_000 });
      await box.fill(DNG_CODE);
      await box.press("Enter");
      const note = page.locator("[data-dng-note]").first();
      await note.waitFor({ timeout: 60_000 }).catch(() => {});
      const body = flat(await page.locator("body").innerText());
      check(`${W} scan: the picked DNG card says DO NOT WORK and its note`, (await note.count()) === 1 && flat(await note.innerText()) === NOTE && (await page.locator("[data-dng-badge]").count()) >= 1, body.slice(0, 240));
      check(`${W} scan: its step reads DO NOT WORK`, flat(await page.locator("[data-card-step]").first().innerText().catch(() => "")) === DNG);
      check(`${W} scan: no Done and no Change step for it`, (await page.getByRole("button", { name: /^Done$|^Change step$/ }).count()) === 0);
      await noSideways("scan page");
      await page.screenshot({ path: path.join(OUT, `dng-scan-${tag}.png`), fullPage: !phone });
    }

    // ── The customer's order page ──
    {
      const heading = page.getByRole("heading", { name: /^Your Cards \(4\)$/ });
      await open(page, `/orders/${NUM}?email=${encodeURIComponent(EMAIL)}`, heading);
      const panel = heading.locator("xpath=..");
      const row = panel.locator(`[data-card-row="${BLASTOISE}"]`);
      const t = flat(await row.innerText());
      check(`${W} customer: the DNG card says Not being worked on`, t.includes("Test Blastoise") && (await row.locator("[data-card-dng]").innerText()).trim() === CUSTOMER_PILL, t);
      check(`${W} customer: no price and no tier name on it`, !/\$/.test(t) && !/DNG|DO NOT WORK/i.test(t), t);
      check(`${W} customer: the staff words appear nowhere on the page`, !/DO NOT WORK|\bDNG\b/.test(flat(await page.locator("body").innerText())));
      check(`${W} customer: the other cards have no pill`, (await panel.locator(`[data-card-row="${CHARIZARD}"] [data-card-dng], [data-card-row="${CHARIZARD}"] [data-card-refund]`).count()) === 0);
      const box = await row.locator("[data-card-dng]").boundingBox();
      check(`${W} customer: the pill is on screen`, box && box.x >= 0 && box.x + box.width <= (width || 1440) + 0.5, JSON.stringify(box));
      await noSideways("customer page");
      await panel.screenshot({ path: path.join(OUT, `dng-customer-${tag}.png`) });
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
fs.writeFileSync(path.join(OUT, "dng-views-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
