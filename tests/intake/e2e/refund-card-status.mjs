// End to end: a refunded card says so where Done would be (owner, Nov 29 2026: "also when
// refunding a single card mark that card as refunded in bottom where we normally mark it as
// complete. Then on the customer end mark it as refunded when they look at the card status on
// their side of things"). In a real browser against the harness (fake Supabase, no real Stripe
// or email): the admin order page's Cards list and Restoration Stages, the order page's routes
// refusing a step and Done for a refunded card, and the customer's order page, at 1440 and 390 px.
// The money side (the refund itself) is tests/intake/refund-routes.test.ts; the intake rules are
// tests/intake/refund-card-status.test.ts.
//
//   node tests/intake/e2e/refund-card-status.mjs                                  every scenario
//   node tests/intake/e2e/refund-card-status.mjs --only refund-card-status-phone
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/refund-card-status.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/refund-card-status-*.png.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { startHarness, loadPlaywright, newAdminContext, reset, insertRows, dump, serverErrorsSince } from "../harness/start.mjs";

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

// ── Fake data: one order, three cards: done, refunded in full, partly refunded ──
const ORDER = "0f001aa1-0000-4000-8000-000000000001";       // CD-2911 in progress, paid, $138.25 refunded
const NUM = "CD-2911";
const EMAIL = "test.cardrefund@example.com";
const CHARIZARD = "0f001cc1-0000-4000-8000-000000000001";   // done
const BLASTOISE = "0f001cc1-0000-4000-8000-000000000002";   // refunded in full ($113.25), was at Clamp Work
const VENUSAUR = "0f001cc1-0000-4000-8000-000000000003";    // $25.00 refunded, at Humidor, still worked on
const TERMS = "0f001dd1-0000-4000-8000-000000000001";
const created = "2026-11-20T15:00:00.000Z";
const REFUNDED_NOTE = "Refunded: it isn't worked on. It still goes back to the customer in its bag.";
const REFUSED = "This card was refunded, so it isn't worked on: no step, no Done, no new round. It still goes back to the customer in its bag.";

const address = (name) => ({ name, street1: "100 Test Street", city: "Newark", state: "NJ", zip: "07102", country: "US" });
const order = (over) => ({
  customer_name: "Test Card Refund", customer_email: EMAIL, customer_phone: "555-0100",
  ship_from_address: address("Test Card Refund"), ship_to_address: address("The shop"),
  inbound_method: "self_ship", inbound_cost_cents: 0, payment_status: "paid", payment_method: "stripe", restoration_photos: [],
  discount_cents: 0, discount_percent: 0, refunded_cents: 13825, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
  add_signature_confirmation: false, insurance_election: "declined", insurance_declared_value_cents: 0, insurance_type: null,
  customer_notes: null, admin_notes: null, internal_notes: null, due_date: null, restoration_tier: "premium",
  subtotal_cents: 30000, shipping_cents: 2400, total_cents: 34000, stripe_session_id: "cs_harness_cardrefund", stripe_payment_intent_id: "pi_harness_cardrefund",
  terms_version_id: TERMS, created_at: created, updated_at: created, ...over,
});
const card = (over) => ({
  card_set: "Base Set", card_year: "1999", estimated_value_cents: 15000, notes: null, photo_urls: [], service_ids: [], completed: false, completed_at: null,
  original_data: null, variation: null, grading_company: null, grade: null, cert_number: null, known_defects: null, slab_removal_selected: false,
  pregrade_selected: false, status: "in_progress", service_price_cents: 10000, discount_cents: 0, tax_cents: 1325, refunded_cents: 0, current_round: 1,
  catalog_card_id: null, catalog_image_url: null, card_seq: null, card_code: null, bag_id: null, received_at: null, received_by: null,
  awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, tier: "premium", created_at: created, ...over,
});
const stageEvent = (cardId, stage, at) => ({
  id: crypto.randomUUID(), order_id: ORDER, event_type: "stage_update", description: `Stage: ${stage} [card:${cardId}]`,
  metadata: { card_id: cardId, stage, round: 1, by: "harness-admin" }, is_customer_visible: true, created_at: at,
});

async function seed() {
  await reset();
  await insertRows("terms_versions", [{ id: TERMS, version: "1.1", effective_date: "2026-10-23", content_markdown: "Test Terms.", content_sha256: "x", pdf_url: null, created_at: "2026-10-23T12:00:00.000Z" }]);
  await insertRows("orders", [order({ id: ORDER, order_number: NUM, status: "in_progress" })]);
  await insertRows("cards", [
    card({ id: CHARIZARD, order_id: ORDER, card_name: "Test Charizard", completed: true, completed_at: "2026-11-27T12:00:00.000Z", created_at: "2026-11-20T15:00:01.000Z" }),
    card({ id: BLASTOISE, order_id: ORDER, card_name: "Test Blastoise", status: "refunded", refunded_cents: 11325, refunded_at: "2026-11-28T15:00:00.000Z", created_at: "2026-11-20T15:00:02.000Z" }),
    card({ id: VENUSAUR, order_id: ORDER, card_name: "Test Venusaur", refunded_cents: 2500, created_at: "2026-11-20T15:00:03.000Z" }),
  ]);
  await insertRows("order_services", [{ id: crypto.randomUUID(), order_id: ORDER, service_id: "premium", service_name: "Gold - Full Restoration & PSA Prep", price_cents: 10000, quantity: 3 }]);
  await insertRows("order_events", [
    stageEvent(BLASTOISE, "Humidor", "2026-11-25T10:00:00.000Z"),
    stageEvent(BLASTOISE, "Clamp Work", "2026-11-26T10:00:00.000Z"),
    stageEvent(VENUSAUR, "Humidor", "2026-11-26T11:00:00.000Z"),
    { id: crypto.randomUUID(), order_id: ORDER, event_type: "refund_explained", description: "Refunded $113.25 for Test Blastoise: We weren't able to make a meaningful improvement to this card, so we've refunded it.", metadata: { request_id: "harness-req-1", amount_cents: 11325, card_ids: [BLASTOISE] }, is_customer_visible: true, created_at: "2026-11-28T15:00:00.000Z" },
  ]);
  await insertRows("signatures", [{
    id: crypto.randomUUID(), order_id: ORDER, type: "master_terms", order_item_id: null, terms_version_id: TERMS, document_title: "Terms of Service v1.1",
    document_text: "Test master signature.", document_sha256: "x", typed_full_name: "Test Card Refund", email: EMAIL,
    email_verified: false, signed_at: "2026-11-20T14:59:00.000Z", created_at: "2026-11-20T14:59:00.000Z", ip_address: "127.0.0.1", user_agent: "harness",
    signed_pdf_url: null, card_snapshot: { order_number: NUM, cards: [], total_cents: 34000, choices: [], order_lines: [] },
  }]);
  await insertRows("refunds", [
    { id: crypto.randomUUID(), source: "stripe", stripe_refund_id: "re_harness_card_1", amount_cents: 11325, currency: "usd", status: "succeeded", refunded_at: "2026-11-28T15:00:00.000Z", order_id: ORDER, card_id: BLASTOISE, kind: "restoration", shipping_cents: 0, synced_at: created },
    { id: crypto.randomUUID(), source: "stripe", stripe_refund_id: "re_harness_card_2", amount_cents: 2500, currency: "usd", status: "succeeded", refunded_at: "2026-11-28T15:05:00.000Z", order_id: ORDER, card_id: VENUSAUR, kind: "restoration", shipping_cents: 0, synced_at: created },
  ]);
}

const h = await startHarness();
let browser;
try {
  await seed();
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;

  /** The admin order page's Cards section (the "Cards (3)" panel near the bottom). */
  async function openCards(page) {
    await page.goto(`/admin/orders/${ORDER}`, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    const heading = page.getByRole("heading", { name: /^Cards \(3\)$/ });
    await heading.waitFor({ timeout: 60_000 });
    return heading.locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  }
  const rowOf = (section, id) => section.locator(`[data-card-row="${id}"]`);
  /** The Restoration Stages row of a card. */
  const stageRow = (page, name) => page.locator("h2", { hasText: "Restoration Stages" }).locator("xpath=..").locator("div.py-4", { hasText: name });
  const overflowOf = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  /** The customer's order page; returns its "Your Cards" panel. */
  async function openCustomer(page) {
    await page.goto(`/orders/${NUM}?email=${encodeURIComponent(EMAIL)}`, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    const heading = page.getByRole("heading", { name: /^Your Cards \(3\)$/ });
    await heading.waitFor({ timeout: 60_000 });
    return heading.locator("xpath=..");
  }

  // ── refund-card-status-desktop: the order page at 1440 px ───────────────
  if (wanted("refund-card-status-desktop")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const cards = await openCards(page);

    const pill = cards.locator("[data-cards-done]");
    check("1440: the done pill counts the refunded card apart", flat(await pill.innerText()) === "1/2 done · 1 refunded" && (await pill.getAttribute("data-cards-done")) === "some", flat(await pill.innerText()));

    const blastoise = rowOf(cards, BLASTOISE);
    const bText = flat(await blastoise.innerText());
    check("1440: the refunded card is greyed, says Refunded where the toggle sits, and why", (await blastoise.getAttribute("data-card-state")) === "refunded" && bText.includes("Refunded") && bText.includes(REFUNDED_NOTE), bText.slice(0, 200));
    check("1440: the refunded card has no Mark Done / Done toggle", (await blastoise.getByRole("button", { name: /Mark Done|^Done$/ }).count()) === 0);
    const badge = blastoise.locator('[data-card-refund-badge="refunded"]');
    const badgeBox = await badge.boundingBox();
    const headBox = await blastoise.locator("div").first().boundingBox();
    check("1440: the Refunded badge sits at the right of the card's header, where Done is on the others", badgeBox && headBox && badgeBox.x + badgeBox.width > headBox.x + headBox.width - 40, JSON.stringify({ badgeBox, headBox }));
    const bg = await blastoise.locator("div").first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const doneBg = await rowOf(cards, CHARIZARD).locator("div").first().evaluate((el) => getComputedStyle(el).backgroundColor);
    check("1440: grey, not the green of a done card", bg !== doneBg && (await rowOf(cards, CHARIZARD).getAttribute("data-card-state")) === "done", `${bg} vs ${doneBg}`);

    const venusaur = rowOf(cards, VENUSAUR);
    const vText = flat(await venusaur.innerText());
    check("1440: the partly refunded card says how much and keeps its toggle", vText.includes("Partly refunded $25.00") && (await venusaur.getByRole("button", { name: "Mark Done" }).count()) === 1, vText.slice(0, 160));
    check("1440: the done card is as before (Done toggle)", (await rowOf(cards, CHARIZARD).getByRole("button", { name: "Done" }).count()) === 1);
    await cards.screenshot({ path: path.join(OUT, "refund-card-status-cards-desktop.png") });

    // Restoration Stages: no steps, no Done, no new round for the refunded card
    const stages = stageRow(page, "Test Blastoise");
    const sText = flat(await stages.innerText());
    check("1440 stages: the refunded card shows Refunded and no step buttons", sText.includes("Refunded") && sText.includes(REFUNDED_NOTE) && (await stages.getByRole("button").count()) === 0, sText.slice(0, 200));
    const vStages = stageRow(page, "Test Venusaur");
    check("1440 stages: the partly refunded card keeps its steps, at Humidor, with its amount", (await vStages.getByRole("button", { name: "Humidor" }).getAttribute("aria-pressed")) === "true" && flat(await vStages.innerText()).includes("Partly refunded $25.00"));
    await page.locator("h2", { hasText: "Restoration Stages" }).locator("xpath=..").screenshot({ path: path.join(OUT, "refund-card-status-stages-desktop.png") });

    // The routes refuse a step and Done for the refunded card (a page from before the refund)
    const before = (await dump()).tables.order_events.filter((e) => e.event_type === "stage_update").length;
    const step = await ctx.request.post(`/api/admin/orders/${ORDER}/stage`, { data: { stage: "Final Dry", card_id: BLASTOISE } });
    const stepBody = await step.json().catch(() => ({}));
    check("route: no step for a refunded card (409, why)", step.status() === 409 && stepBody.error === REFUSED, `${step.status()} ${JSON.stringify(stepBody)}`);
    const done = await ctx.request.post(`/api/admin/cards/${BLASTOISE}/complete`);
    const doneBody = await done.json().catch(() => ({}));
    check("route: a refunded card isn't marked done (409, why)", done.status() === 409 && doneBody.error === REFUSED, `${done.status()} ${JSON.stringify(doneBody)}`);
    const round = await ctx.request.post(`/api/admin/cards/${BLASTOISE}/round`);
    check("route: no new round for a refunded card", round.status() === 409, `${round.status()}`);
    const after = await dump();
    check("route: nothing written (no stage event, so no step email or text; still not done)",
      after.tables.order_events.filter((e) => e.event_type === "stage_update").length === before
        && after.tables.cards.find((c) => c.id === BLASTOISE).completed === false
        && (after.emails ?? []).length === 0,
      `${after.tables.order_events.length} events, ${(after.emails ?? []).length} emails`);

    // Mark the partly refunded card done (the real route): every card worked on is done, the pill turns green
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/admin/cards/${VENUSAUR}/complete`) && r.request().method() === "POST", { timeout: 60_000 }),
      venusaur.getByRole("button", { name: "Mark Done" }).click(),
    ]);
    check("1440: Mark Done on the partly refunded card works", res.status() === 200, `${res.status()}`);
    await page.waitForFunction(() => document.querySelector("[data-cards-done]")?.getAttribute("data-cards-done") === "all", null, { timeout: 60_000 }).catch(() => {});
    const pillAfter = cards.locator("[data-cards-done]");
    check("1440: the pill is green once every other card is done: 2/2 done · 1 refunded", flat(await pillAfter.innerText()) === "2/2 done · 1 refunded" && (await pillAfter.getAttribute("data-cards-done")) === "all", flat(await pillAfter.innerText()));
    await cards.screenshot({ path: path.join(OUT, "refund-card-status-cards-all-done-desktop.png") });
    await ctx.close();
  }

  // ── refund-card-status-phone: the order page at 390 px ──────────────────
  if (wanted("refund-card-status-phone")) {
    const ctx = await newAdminContext(browser, { phone: true, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const cards = await openCards(page);
    const width = await page.evaluate(() => window.innerWidth);
    check("390: phone width", width === 390, `${width}px`);
    check("390: the order page doesn't scroll sideways", (await overflowOf(page)) <= 1, `${await overflowOf(page)}px`);
    for (const [id, sel, name] of [[BLASTOISE, '[data-card-refund-badge="refunded"]', "Refunded"], [VENUSAUR, '[data-card-refund-badge="partial"]', "Partly refunded"]]) {
      const box = await rowOf(cards, id).locator(sel).first().boundingBox();
      check(`390: the ${name} badge is on screen, one line`, box && box.x >= 0 && box.x + box.width <= width + 0.5 && box.height <= 28, JSON.stringify(box));
    }
    check("390: no toggle on the refunded card", (await rowOf(cards, BLASTOISE).getByRole("button", { name: /Mark Done|^Done$/ }).count()) === 0);
    await cards.screenshot({ path: path.join(OUT, "refund-card-status-cards-phone.png") });
    const stages = page.locator("h2", { hasText: "Restoration Stages" }).locator("xpath=..");
    if (await stages.count()) await stages.screenshot({ path: path.join(OUT, "refund-card-status-stages-phone.png") });
    await ctx.close();
  }

  // ── refund-card-status-customer: the customer's order page, 1440 and 390 ──
  if (wanted("refund-card-status-customer")) {
    for (const phone of [false, true]) {
      const label = phone ? "390" : "1440";
      const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
      const page = await ctx.newPage();
      const panel = await openCustomer(page);
      const row = (id) => panel.locator(`[data-card-row="${id}"]`);
      const b = flat(await row(BLASTOISE).innerText());
      const v = flat(await row(VENUSAUR).innerText());
      const c = flat(await row(CHARIZARD).innerText());
      check(`${label} customer: the refunded card says Refunded`, b.includes("Test Blastoise") && (await row(BLASTOISE).locator('[data-card-refund="refunded"]').innerText()).trim() === "Refunded", b);
      check(`${label} customer: the partly refunded card says Partly refunded $25.00`, v.includes("Test Venusaur") && (await row(VENUSAUR).locator('[data-card-refund="partial"]').innerText()).trim() === "Partly refunded $25.00", v);
      check(`${label} customer: a card with nothing refunded has no pill`, (await row(CHARIZARD).locator("[data-card-refund]").count()) === 0, c);
      const width = await page.evaluate(() => window.innerWidth);
      check(`${label} customer: no sideways scroll`, (await overflowOf(page)) <= 1, `${await overflowOf(page)}px`);
      const box = await row(VENUSAUR).locator("[data-card-refund]").boundingBox();
      check(`${label} customer: the pill is on screen`, box && box.x >= 0 && box.x + box.width <= width + 0.5, JSON.stringify(box));
      // The page's own wording elsewhere is unchanged (the refund's line in Updates, as written by the refund)
      check(`${label} customer: the updates list the refund line as before`, flat(await page.locator("body").innerText()).includes("Refunded $113.25 for Test Blastoise"));
      await panel.screenshot({ path: path.join(OUT, `refund-card-status-customer-${phone ? "phone" : "desktop"}.png`) });
      await ctx.close();
    }
  }

  const errs = serverErrorsSince(errorsAt);
  check("no server errors", errs.errors.length === 0, errs.errors.slice(0, 3).join(" | ").slice(0, 400));
} catch (e) {
  check("scenario ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
} finally {
  await browser?.close();
  await h.stop?.();
}
fs.writeFileSync(path.join(OUT, "refund-card-status-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
