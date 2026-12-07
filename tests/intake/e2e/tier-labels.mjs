// End to end: an order with more than one tier bag, shipped tier by tier or combined (owner, Dec 7
// 2026: "When there are multiple tiers in an order, I need to be able to see an option for seperate
// print buttons for each orders shipping label. I also need an option to combine shipments into one.
// If one tier has been shipped and the other hasnt, it also has to be able to be seen that one order
// was already shipped" and "When I do purchase one label for both packages, mark the entire order as
// shipped back and input that tracking #"). In a real browser against the harness (fake Supabase,
// the fake Shippo, emails kept by the mock; nothing real is bought or sent):
//
//   tier-labels-split    CD-2950, like CD-2383: a whole-order label bought on Nov 28 when only the
//                        Silver bag was done (the order then Delivered), the Bronze bag finished
//                        Dec 4. The order page shows Silver shipped and delivered with its own Print
//                        label, Bronze "Not shipped yet" with its own Buy; buying Bronze's label sets
//                        the order back to Completed, Mark shipped makes it Shipped Back with
//                        Bronze's tracking
//   tier-labels-combine  CD-2951, two bags done, no label: "Ship together (one label)" buys ONE label
//                        for both, the order is Shipped Back with that tracking at once (one email),
//                        each row then has its own Print label
//   tier-labels-phone    390 px: the order page, no sideways scroll
//
//   node tests/intake/e2e/tier-labels.mjs
//   node tests/intake/e2e/tier-labels.mjs --only tier-labels-split
//
// Screenshots go to tests/intake/e2e/out/tier-labels-*.png. The engine's rules are
// tests/intake/tier-labels.test.ts.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { startHarness, loadPlaywright, newAdminContext, reset, insertRows, dump, shippoConfig, serverErrorsSince } from "../harness/start.mjs";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const flat = (s) => s.replace(/\s+/g, " ").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30_000, every = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() >= end) return v;
    await sleep(every);
  }
}

const only = (() => {
  const i = process.argv.indexOf("--only");
  return i > 0 ? process.argv[i + 1].split(",") : null;
})();
const wanted = (name) => !only || only.some((o) => (o.endsWith("*") ? name.startsWith(o.slice(0, -1)) : o === name));

// ── Fake data ──
const SPLIT = "0e000ee1-0000-4000-8000-000000000001"; // CD-2950: whole-order label took Silver only
const COMBO = "0e000ee1-0000-4000-8000-000000000002"; // CD-2951: two bags done, no label yet
const SP_S = "0e000ee2-0000-4000-8000-000000000001";  // CD-2950-S (done Nov 25)
const SP_B = "0e000ee2-0000-4000-8000-000000000002";  // CD-2950-B (done Dec 4)
const CO_G = "0e000ee2-0000-4000-8000-000000000003";  // CD-2951-G
const CO_S = "0e000ee2-0000-4000-8000-000000000004";  // CD-2951-S
const TERMS = "0e000ee4-0000-4000-8000-000000000001";
const EMAIL_SPLIT = "test.split@example.com";
const EMAIL_COMBO = "test.combo@example.com";
const created = "2026-11-18T15:00:00.000Z";
const LABEL_BOUGHT = "2026-11-28T19:39:15.000Z";
const LEGACY_LABEL = "https://shippo-delivery.s3.amazonaws.com/legacy-cd2950.pdf";
const LEGACY_TRACKING = "9305520845500020889999";

const address = (name) => ({ name, street1: "100 Test Street", city: "Newark", state: "NJ", zip: "07102", country: "US" });
const order = (over) => ({
  customer_name: "Test Split", customer_phone: "555-0100",
  ship_from_address: address("Test Split"), ship_to_address: address("The shop"),
  inbound_method: "self_ship", inbound_cost_cents: 0, payment_status: "paid", payment_method: "stripe", restoration_photos: [],
  discount_cents: 0, discount_percent: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
  add_signature_confirmation: false, insurance_election: "declined", insurance_declared_value_cents: 0, insurance_type: null,
  customer_notes: null, admin_notes: null, internal_notes: null, due_date: null, restoration_tier: "regular",
  subtotal_cents: 20000, shipping_cents: 2400, total_cents: 22400, return_label_url: null, tracking_number: null,
  return_carrier: "USPS", return_service_level: "Priority Mail", status: "in_progress", return_ship_mode: "separate", return_shipments_charged: 2,
  terms_version_id: TERMS, created_at: created, updated_at: created, ...over,
});
const bag = (over) => ({
  batch: 1, received_on: "2026-11-18", due_date: "2026-12-10", due_status: "calculated", turnaround_days: 20, due_note: null,
  completed_at: null, completion_seen_at: null, label_printed_at: null, source: "receiving", created_at: created, created_by: "harness",
  location_id: null, located_at: null, ...over,
});
const card = (over) => ({
  card_set: "Base Set", card_year: "1999", estimated_value_cents: 15000, notes: null, photo_urls: [], service_ids: [], completed: true,
  original_data: null, variation: null, grading_company: null, grade: null, cert_number: null, known_defects: null, slab_removal_selected: false,
  pregrade_selected: false, status: "in_progress", service_price_cents: 10000, discount_cents: 0, tax_cents: 0, refunded_cents: 0, current_round: 1,
  catalog_card_id: null, catalog_image_url: null, received_at: "2026-11-18T16:00:00.000Z", received_by: "harness",
  awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, ...over,
});

async function seed() {
  await reset();
  await insertRows("terms_versions", [{ id: TERMS, version: "1.1", effective_date: "2026-10-23", content_markdown: "Test Terms.", content_sha256: "x", pdf_url: null, created_at: "2026-10-23T12:00:00.000Z" }]);
  await insertRows("orders", [
    order({
      id: SPLIT, order_number: "CD-2950", customer_email: EMAIL_SPLIT, status: "delivered", stripe_session_id: "cs_harness_split", stripe_payment_intent_id: "pi_harness_split",
      return_label_url: LEGACY_LABEL, tracking_number: LEGACY_TRACKING, outbound_tracking_number: LEGACY_TRACKING, outbound_carrier: "USPS", outbound_service_level: "Priority Mail",
      outbound_tracking_url: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${LEGACY_TRACKING}`,
    }),
    order({ id: COMBO, order_number: "CD-2951", customer_name: "Test Combo", customer_email: EMAIL_COMBO, ship_from_address: address("Test Combo"), stripe_session_id: "cs_harness_combo", stripe_payment_intent_id: "pi_harness_combo" }),
  ]);
  await insertRows("tier_bags", [
    bag({ id: SP_S, order_id: SPLIT, tier: "expedited", bag_code: "CD-2950-S", completed_at: "2026-11-25T16:41:47.000Z" }),
    bag({ id: SP_B, order_id: SPLIT, tier: "regular", bag_code: "CD-2950-B", completed_at: "2026-12-04T18:35:14.000Z" }),
    bag({ id: CO_G, order_id: COMBO, tier: "premium", bag_code: "CD-2951-G", completed_at: "2026-11-27T12:00:00.000Z" }),
    bag({ id: CO_S, order_id: COMBO, tier: "expedited", bag_code: "CD-2951-S", completed_at: "2026-11-27T12:00:00.000Z" }),
  ]);
  await insertRows("cards", [
    card({ id: "0e000ee3-0000-4000-8000-000000000001", order_id: SPLIT, bag_id: SP_S, tier: "expedited", card_name: "Test Regirock", card_seq: 2, card_code: "CD-2950-02", completed_at: "2026-11-25T16:41:47.000Z", created_at: "2026-11-18T15:00:02.000Z" }),
    card({ id: "0e000ee3-0000-4000-8000-000000000002", order_id: SPLIT, bag_id: SP_B, tier: "regular", card_name: "Test Houndoom", card_seq: 1, card_code: "CD-2950-01", completed_at: "2026-12-04T18:35:14.000Z", created_at: "2026-11-18T15:00:01.000Z" }),
    card({ id: "0e000ee3-0000-4000-8000-000000000003", order_id: COMBO, bag_id: CO_G, tier: "premium", card_name: "Test Lugia", card_seq: 1, card_code: "CD-2951-01", completed_at: "2026-11-27T12:00:00.000Z", created_at: "2026-11-18T15:00:03.000Z" }),
    card({ id: "0e000ee3-0000-4000-8000-000000000004", order_id: COMBO, bag_id: CO_S, tier: "expedited", card_name: "Test Togepi", card_seq: 2, card_code: "CD-2951-02", completed_at: "2026-11-27T12:00:00.000Z", created_at: "2026-11-18T15:00:04.000Z" }),
  ]);
  await insertRows("order_services", [
    { id: crypto.randomUUID(), order_id: SPLIT, service_id: "regular", service_name: "Bronze - Full Restoration & PSA Prep", price_cents: 10000, quantity: 2 },
    { id: crypto.randomUUID(), order_id: COMBO, service_id: "premium", service_name: "Gold - Full Restoration & PSA Prep", price_cents: 10000, quantity: 2 },
  ]);
  // The whole-order label's lines on the timeline (as both sites write them)
  await insertRows("order_events", [
    { id: crypto.randomUUID(), order_id: SPLIT, event_type: "status_updated", description: `Return label purchased — marked Shipped Back. Tracking: ${LEGACY_TRACKING}`, is_customer_visible: true, created_by: null, created_at: LABEL_BOUGHT, metadata: null },
    { id: crypto.randomUUID(), order_id: SPLIT, event_type: "status_updated", description: "Marked Delivered — confirmed via Shippo transaction tracking.", is_customer_visible: true, created_by: "USPS scan", created_at: "2026-12-06T14:01:32.000Z", metadata: null },
  ]);
  await shippoConfig({ enabled: true });
}

const shippedEmails = (d, to) => d.emails.filter((e) => /on the way|shipped/i.test(e.subject ?? "") && [].concat(e.to).includes(to));
const goodTx = (d) => (d.shippo?.transactions ?? []).filter((x) => x.status === "SUCCESS");

const h = await startHarness();
let browser;
try {
  await seed();
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  const overflowOf = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  async function open(page, url, ready) {
    const res = await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    if (res?.status() === 404) {
      await sleep(3000);
      await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    }
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }
  async function tapPost(page, button, part) {
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(part) && r.request().method() === "POST", { timeout: 120_000 }),
      button.click(),
    ]);
    let body = null;
    try { body = await res.json(); } catch { /* not json */ }
    let sent = null;
    try { sent = res.request().postDataJSON(); } catch { /* no body */ }
    return { status: res.status(), body, sent };
  }
  const rowOf = (page, code) => page.locator(`#shipping li[data-bag-code='${code}']`);
  const rowText = async (page, code) => flat(await rowOf(page, code).innerText().catch(() => ""));

  // ── tier-labels-split ──
  if (wanted("tier-labels-split")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    try {
      await open(page, `/admin/orders/${SPLIT}`, rowOf(page, "CD-2950-B"));
      const s = await rowText(page, "CD-2950-S");
      const b = await rowText(page, "CD-2950-B");
      check("split: Silver reads shipped/delivered (not \"already bought\" blocked)", /Delivered/.test(s) && !/doesn't need its own/.test(s) && s.includes(LEGACY_TRACKING), s.slice(0, 300));
      check("split: Silver has its own Print label", (await rowOf(page, "CD-2950-S").getByRole("button", { name: /^Print label$/ }).count()) === 1);
      check("split: Bronze reads \"Not shipped yet\"", /Not shipped yet/.test(b), b.slice(0, 300));
      check("split: Bronze has its own Buy", (await rowOf(page, "CD-2950-B").getByRole("button", { name: /^Buy return label for this bag$/ }).count()) === 1);
      const summary = flat(await page.locator("#shipping [data-tier-summary]").innerText().catch(() => ""));
      check("split: a summary says one tier shipped and one didn't", /CD-2950-S/.test(summary) && /CD-2950-B/.test(summary) && /not shipped/i.test(summary), summary.slice(0, 300));
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-split-before-desktop.png") });

      // Buy Bronze's label: the order goes back to Completed (tracking cleared), one label at Shippo
      const before = goodTx(await dump()).length;
      await rowOf(page, "CD-2950-B").getByRole("button", { name: /^Buy return label for this bag$/ }).click();
      const r = await tapPost(page, rowOf(page, "CD-2950-B").getByRole("button", { name: /^Yes, buy label$/ }), `/api/admin/intake/bags/${SP_B}/ship-label`);
      let d = await dump();
      let o = d.tables.orders.find((x) => x.id === SPLIT);
      check("split: Bronze's label bought (200), ONE label at Shippo", r.status === 200 && goodTx(d).length - before === 1, JSON.stringify({ status: r.status, msg: r.body?.message ?? r.body?.error }).slice(0, 300));
      check("split: the order is back to Completed, the old tracking left it", o.status === "completed" && o.tracking_number === null && o.return_label_url === LEGACY_LABEL, JSON.stringify([o.status, o.tracking_number, o.return_label_url]));
      check("split: a staff-only line says why", d.tables.order_events.some((e) => e.order_id === SPLIT && /set back to Completed/.test(e.description ?? "") && e.is_customer_visible === false));

      // Mark shipped: the order is Shipped Back with Bronze's tracking, the customer emailed once
      await until(async () => ((await rowOf(page, "CD-2950-B").getByRole("button", { name: /^Mark shipped$/ }).count()) === 1 ? true : null));
      await rowOf(page, "CD-2950-B").getByRole("button", { name: /^Mark shipped$/ }).click();
      const m = await tapPost(page, rowOf(page, "CD-2950-B").getByRole("button", { name: /^Yes, mark shipped$/ }), `/api/admin/intake/bags/${SP_B}/shipped`);
      d = await dump();
      o = d.tables.orders.find((x) => x.id === SPLIT);
      const row = d.tables.bag_shipments.find((x) => x.bag_id === SP_B && x.status === "shipped");
      check("split: Mark shipped -> the order Shipped Back with Bronze's tracking", m.status === 200 && o.status === "shipped_back" && !!row && o.tracking_number === row.tracking_number,
        JSON.stringify({ status: m.status, order: [o.status, o.tracking_number], row: row?.tracking_number, msg: m.body?.message }).slice(0, 300));
      check("split: one shipped email to the customer", shippedEmails(d, EMAIL_SPLIT).length === 1, String(shippedEmails(d, EMAIL_SPLIT).length));
      await open(page, `/admin/orders/${SPLIT}`, rowOf(page, "CD-2950-B"));
      const b2 = await rowText(page, "CD-2950-B");
      check("split: both rows now read shipped, each with its own Print label", /Shipped|In transit/i.test(b2) && (await page.locator("#shipping li[data-bag-code] >> role=button[name=/^Print label$/]").count()) === 2, b2.slice(0, 200));
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-split-after-desktop.png") });
    } catch (e) {
      check("tier-labels-split ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
    } finally {
      await ctx.close();
    }
  }

  // ── tier-labels-combine ──
  if (wanted("tier-labels-combine")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    try {
      const before = goodTx(await dump()).length;
      await open(page, `/admin/orders/${COMBO}`, page.locator("#shipping [data-ship-together]"));
      check("combine: each bag has its own Buy", (await rowOf(page, "CD-2951-G").getByRole("button", { name: /^Buy return label for this bag$/ }).count()) === 1
        && (await rowOf(page, "CD-2951-S").getByRole("button", { name: /^Buy return label for this bag$/ }).count()) === 1);
      const box = page.locator("#shipping [data-ship-together]");
      await box.getByRole("checkbox", { name: /CD-2951-G/ }).check();
      await box.getByRole("checkbox", { name: /CD-2951-S/ }).check();
      await box.getByRole("button", { name: /^Buy one label for 2 bags$/ }).click();
      const ask = flat(await box.getByRole("group").innerText());
      check("combine: it asks first and says the order goes Shipped Back", /Shipped Back/.test(ask), ask.slice(0, 300));
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-combine-ask-desktop.png") });
      const r = await tapPost(page, box.getByRole("button", { name: /^Yes, buy one label$/ }), `/api/admin/intake/bags/${CO_G}/ship-label`);
      const d = await dump();
      const o = d.tables.orders.find((x) => x.id === COMBO);
      const rows = d.tables.bag_shipments.filter((x) => x.order_id === COMBO);
      check("combine: ONE label at Shippo, both bags shipped in one package", r.status === 200 && r.body?.shippedNow === true && goodTx(d).length - before === 1
        && rows.length === 2 && rows.every((x) => x.status === "shipped" && x.package_id === rows[0].package_id),
        JSON.stringify({ status: r.status, body: r.body?.message, rows: rows.map((x) => [x.status, x.package_id]) }).slice(0, 300));
      check("combine: the order is Shipped Back with that label's tracking", o.status === "shipped_back" && !!rows[0]?.tracking_number && o.tracking_number === rows[0].tracking_number,
        JSON.stringify([o.status, o.tracking_number, rows[0]?.tracking_number]));
      check("combine: ONE shipped email listing both cards", shippedEmails(d, EMAIL_COMBO).length === 1 && /Test Lugia/.test(shippedEmails(d, EMAIL_COMBO)[0]?.html ?? "") && /Test Togepi/.test(shippedEmails(d, EMAIL_COMBO)[0]?.html ?? ""),
        String(shippedEmails(d, EMAIL_COMBO).length));
      await open(page, `/admin/orders/${COMBO}`, rowOf(page, "CD-2951-G"));
      check("combine: each row has its own Print label", (await rowOf(page, "CD-2951-G").getByRole("button", { name: /^Print label$/ }).count()) === 1
        && (await rowOf(page, "CD-2951-S").getByRole("button", { name: /^Print label$/ }).count()) === 1);
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-combine-after-desktop.png") });
    } catch (e) {
      check("tier-labels-combine ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
    } finally {
      await ctx.close();
    }
  }

  // ── tier-labels-manual: one tier shipped with tracking typed in, the other still here ──
  if (wanted("tier-labels-manual")) {
    await seed();
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    try {
      const before = goodTx(await dump()).length;
      await open(page, `/admin/orders/${COMBO}`, rowOf(page, "CD-2951-S"));
      const row = rowOf(page, "CD-2951-S");
      await row.getByRole("button", { name: /^Enter tracking by hand$/ }).click();
      await row.getByLabel("Carrier", { exact: true }).selectOption("USPS");
      await row.getByLabel("Tracking number").fill("9400 1112 0260-0000 0000 77");
      await row.getByRole("button", { name: /^Continue$/ }).click();
      const ask = flat(await row.locator("[data-manual-tracking='confirm']").innerText().catch(() => ""));
      check("manual: it asks first and says the customer is emailed", /email/i.test(ask) && /CD-2951-S/.test(ask), ask.slice(0, 300));
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-manual-ask-desktop.png") });
      const r = await tapPost(page, row.getByRole("button", { name: /^Yes, mark shipped$/ }), `/api/admin/intake/bags/${CO_S}/ship-manual`);
      let d = await dump();
      let o = d.tables.orders.find((x) => x.id === COMBO);
      const sRow = d.tables.bag_shipments.find((x) => x.bag_id === CO_S);
      check("manual: Silver saved and shipped with the typed tracking, nothing bought", r.status === 200 && r.body?.manual === true && sRow?.status === "shipped"
        && sRow?.tracking_number === "9400111202600000000077" && sRow?.label_url === null && sRow?.carrier === "USPS" && goodTx(d).length === before,
        JSON.stringify({ status: r.status, msg: r.body?.message ?? r.body?.error, row: sRow && [sRow.status, sRow.tracking_number, sRow.label_url] }).slice(0, 300));
      check("manual: the order is NOT Shipped Back (Gold still here)", o.status !== "shipped_back" && o.status !== "delivered", o.status);
      check("manual: one shipped email with that tracking", shippedEmails(d, EMAIL_COMBO).length === 1 && /9400111202600000000077/.test(shippedEmails(d, EMAIL_COMBO)[0]?.html ?? ""), String(shippedEmails(d, EMAIL_COMBO).length));
      check("manual: a staff-only line says it was typed in", d.tables.order_events.some((e) => e.order_id === COMBO && /Tracking entered by hand/.test(e.description ?? "") && e.is_customer_visible === false));
      await open(page, `/admin/orders/${COMBO}`, rowOf(page, "CD-2951-G"));
      const sText = await rowText(page, "CD-2951-S");
      const gText = await rowText(page, "CD-2951-G");
      check("manual: Silver reads Entered by hand, no Print label", /Entered by hand/.test(sText) && /9400111202600000000077/.test(sText) && (await rowOf(page, "CD-2951-S").getByRole("button", { name: /^Print label$/ }).count()) === 0, sText.slice(0, 300));
      check("manual: Gold still offers Buy and Enter tracking", (await rowOf(page, "CD-2951-G").getByRole("button", { name: /^Buy return label for this bag$/ }).count()) === 1
        && (await rowOf(page, "CD-2951-G").getByRole("button", { name: /^Enter tracking by hand$/ }).count()) === 1, gText.slice(0, 300));
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-manual-after-desktop.png") });

      // The second tier typed in too: the order goes Shipped Back with ITS tracking
      const g = rowOf(page, "CD-2951-G");
      await g.getByRole("button", { name: /^Enter tracking by hand$/ }).click();
      await g.getByLabel("Carrier", { exact: true }).selectOption("UPS");
      await g.getByLabel("Tracking number").fill("1Z999AA10123456784");
      await g.getByRole("button", { name: /^Continue$/ }).click();
      const r2 = await tapPost(page, g.getByRole("button", { name: /^Yes, mark shipped$/ }), `/api/admin/intake/bags/${CO_G}/ship-manual`);
      d = await dump();
      o = d.tables.orders.find((x) => x.id === COMBO);
      check("manual: last tier typed in -> order Shipped Back with its tracking", r2.status === 200 && o.status === "shipped_back" && o.tracking_number === "1Z999AA10123456784",
        JSON.stringify({ status: r2.status, order: [o.status, o.tracking_number], msg: r2.body?.message ?? r2.body?.error }).slice(0, 300));
      check("manual: two shipped emails in all (one per package)", shippedEmails(d, EMAIL_COMBO).length === 2, String(shippedEmails(d, EMAIL_COMBO).length));
    } catch (e) {
      check("tier-labels-manual ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
    } finally {
      await ctx.close();
    }
  }

  // ── tier-labels-phone ──
  if (wanted("tier-labels-phone")) {
    await seed();
    const ctx = await newAdminContext(browser, { phone: true, appUrl: h.appUrl });
    const page = await ctx.newPage();
    try {
      await open(page, `/admin/orders/${SPLIT}`, rowOf(page, "CD-2950-B"));
      check("390 order page: no sideways scroll", (await overflowOf(page)) <= 1, `${await overflowOf(page)}px`);
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "tier-labels-split-phone.png") });
    } catch (e) {
      check("tier-labels-phone ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
    } finally {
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
fs.writeFileSync(path.join(OUT, "tier-labels-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
