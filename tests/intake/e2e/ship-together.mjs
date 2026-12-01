// End to end: ship tier bags together OR separately (owner, Dec 1 2026: "I want there to be an
// option to ship gold and silver orders or bronze and silver, etc... together instead of only
// seperate. should be options for both"). In a real browser against the harness (fake Supabase,
// the fake Shippo, emails kept by the mock; nothing real is bought or sent):
//
//   ship-together-pack        a 'together' order (CD-2913, Gold done, Silver not): the Gold bag's
//                             packing page says it waits for the other bag (and offers "Ship this
//                             bag now"), the ship queue doesn't list it; Silver done -> ONE entry
//                             in the ship queue, the packing page ticks Silver under "Ship together
//                             with", "Buy one label for 2 bags" buys ONE label for both, Mark
//                             shipped marks both with ONE email listing every card; the order page
//                             and its label history show one package
//   ship-together-order-page  a 'separate' order (CD-2914, Gold + Silver done): the order page's
//                             "Ship together (one label)" ticks both, asks (what the customer paid
//                             for, nothing refunded or charged), buys ONE label; each row reads
//                             "In one package with …"
//   ship-together-phone       390 px: the packing page and the order page, no sideways scroll
//
//   node tests/intake/e2e/ship-together.mjs
//   node tests/intake/e2e/ship-together.mjs --only ship-together-pack
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/ship-together.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/ship-together-*.png. The engine's rules are
// tests/intake/ship-together.test.ts.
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
const TOG = "0e000aa1-0000-4000-8000-000000000001";   // CD-2913: 'together', paid for one package back
const SEP = "0e000aa1-0000-4000-8000-000000000002";   // CD-2914: 'separate', paid for two
const T_G = "0e000bb1-0000-4000-8000-000000000001";   // CD-2913-G
const T_S = "0e000bb1-0000-4000-8000-000000000002";   // CD-2913-S
const S_G = "0e000bb1-0000-4000-8000-000000000003";   // CD-2914-G
const S_S = "0e000bb1-0000-4000-8000-000000000004";   // CD-2914-S
const T_SILVER_TODO = "0e000cc1-0000-4000-8000-000000000003";
const TERMS = "0e000dd1-0000-4000-8000-000000000001";
const EMAIL_T = "test.together@example.com";
const EMAIL_S = "test.separate@example.com";
const created = "2026-11-20T15:00:00.000Z";

const address = (name) => ({ name, street1: "100 Test Street", city: "Newark", state: "NJ", zip: "07102", country: "US" });
const order = (over) => ({
  customer_name: "Test Together", customer_phone: "555-0100",
  ship_from_address: address("Test Together"), ship_to_address: address("The shop"),
  inbound_method: "self_ship", inbound_cost_cents: 0, payment_status: "paid", payment_method: "stripe", restoration_photos: [],
  discount_cents: 0, discount_percent: 0, refunded_cents: 0, slab_crack_count: 0, instagram_feature: false, gift_card_discount_cents: 0,
  add_signature_confirmation: false, insurance_election: "declined", insurance_declared_value_cents: 0, insurance_type: null,
  customer_notes: null, admin_notes: null, internal_notes: null, due_date: null, restoration_tier: "premium",
  subtotal_cents: 36000, shipping_cents: 2400, total_cents: 38400, return_label_url: null, tracking_number: null,
  return_carrier: "USPS", return_service_level: "Priority Mail", status: "in_progress",
  terms_version_id: TERMS, created_at: created, updated_at: created, ...over,
});
const bag = (over) => ({
  batch: 1, received_on: "2026-11-20", due_date: "2026-12-10", due_status: "calculated", turnaround_days: 20, due_note: null,
  completed_at: null, completion_seen_at: null, label_printed_at: null, source: "receiving", created_at: created, created_by: "harness",
  location_id: null, located_at: null, ...over,
});
const done = { completed: true, completed_at: "2026-11-27T12:00:00.000Z" };
const card = (over) => ({
  card_set: "Base Set", card_year: "1999", estimated_value_cents: 15000, notes: null, photo_urls: [], service_ids: [], completed: false, completed_at: null,
  original_data: null, variation: null, grading_company: null, grade: null, cert_number: null, known_defects: null, slab_removal_selected: false,
  pregrade_selected: false, status: "in_progress", service_price_cents: 12000, discount_cents: 0, tax_cents: 0, refunded_cents: 0, current_round: 1,
  catalog_card_id: null, catalog_image_url: null, received_at: "2026-11-20T16:00:00.000Z", received_by: "harness",
  awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, ...over,
});

async function seed() {
  await reset();
  await insertRows("terms_versions", [{ id: TERMS, version: "1.1", effective_date: "2026-10-23", content_markdown: "Test Terms.", content_sha256: "x", pdf_url: null, created_at: "2026-10-23T12:00:00.000Z" }]);
  await insertRows("orders", [
    order({ id: TOG, order_number: "CD-2913", customer_email: EMAIL_T, return_ship_mode: "together", return_shipments_charged: 1, stripe_session_id: "cs_harness_tog", stripe_payment_intent_id: "pi_harness_tog" }),
    order({ id: SEP, order_number: "CD-2914", customer_name: "Test Separate", customer_email: EMAIL_S, ship_from_address: address("Test Separate"), return_ship_mode: "separate", return_shipments_charged: 2, stripe_session_id: "cs_harness_sep", stripe_payment_intent_id: "pi_harness_sep" }),
  ]);
  await insertRows("tier_bags", [
    bag({ id: T_G, order_id: TOG, tier: "premium", bag_code: "CD-2913-G" }), bag({ id: T_S, order_id: TOG, tier: "expedited", bag_code: "CD-2913-S" }),
    bag({ id: S_G, order_id: SEP, tier: "premium", bag_code: "CD-2914-G" }), bag({ id: S_S, order_id: SEP, tier: "expedited", bag_code: "CD-2914-S" }),
  ]);
  await insertRows("cards", [
    card({ id: "0e000cc1-0000-4000-8000-000000000001", order_id: TOG, bag_id: T_G, tier: "premium", card_name: "Test Charizard", card_seq: 1, card_code: "CD-2913-01", ...done, created_at: "2026-11-20T15:00:01.000Z" }),
    card({ id: "0e000cc1-0000-4000-8000-000000000002", order_id: TOG, bag_id: T_S, tier: "expedited", card_name: "Test Blastoise", card_seq: 2, card_code: "CD-2913-02", ...done, created_at: "2026-11-20T15:00:02.000Z" }),
    card({ id: T_SILVER_TODO, order_id: TOG, bag_id: T_S, tier: "expedited", card_name: "Test Squirtle", card_seq: 3, card_code: "CD-2913-03", created_at: "2026-11-20T15:00:03.000Z" }),
    card({ id: "0e000cc1-0000-4000-8000-000000000004", order_id: SEP, bag_id: S_G, tier: "premium", card_name: "Test Lugia", card_seq: 1, card_code: "CD-2914-01", ...done, created_at: "2026-11-20T15:00:04.000Z" }),
    card({ id: "0e000cc1-0000-4000-8000-000000000005", order_id: SEP, bag_id: S_S, tier: "expedited", card_name: "Test Togepi", card_seq: 2, card_code: "CD-2914-02", ...done, created_at: "2026-11-20T15:00:05.000Z" }),
  ]);
  await insertRows("order_services", [
    { id: crypto.randomUUID(), order_id: TOG, service_id: "premium", service_name: "Gold - Full Restoration & PSA Prep", price_cents: 12000, quantity: 3 },
    { id: crypto.randomUUID(), order_id: SEP, service_id: "premium", service_name: "Gold - Full Restoration & PSA Prep", price_cents: 12000, quantity: 2 },
  ]);
  await shippoConfig({ enabled: true });
}

const shippedEmails = (d, to) => d.emails.filter((e) => /on the way/i.test(e.subject ?? "") && [].concat(e.to).includes(to));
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
    // (next dev may answer a route 404 while it recompiles files changed meanwhile: once more)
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
  const stepTitle = (page) => page.locator("#pack-step").innerText().then(flat).catch(() => "");

  // ── ship-together-pack ──
  if (wanted("ship-together-pack")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    try {
      // Gold done, Silver not: Gold waits
      await open(page, "/admin/receiving/pack/CD-2913-G", page.getByRole("heading", { level: 1, name: "Test Together" }));
      await until(async () => (/Waits for the other bags/.test(await stepTitle(page)) ? true : null));
      const waiting = flat(await page.locator("[data-together-waiting]").innerText().catch(() => ""));
      check("pack: a 'together' order's finished bag waits for the other bag", /^Waits for the other bags$/.test(await stepTitle(page))
        && waiting === "The customer asked for everything in one package, so this bag waits for CD-2913-S (1 of 2 done). Keep it in the Ready to ship bin, or ship it now on its own.", waiting);
      check("pack: staff can still ship it on its own (\"Ship this bag now\"), no buy button", (await page.getByRole("button", { name: /^Ship this bag now$/ }).count()) === 1
        && (await page.getByRole("button", { name: /^Buy return label$/ }).count()) === 0);
      const stepPanel = flat(await page.locator("section[aria-labelledby='pack-step']").innerText().catch(() => ""));
      check("pack: what the customer paid for, nothing refunded or charged", stepPanel.includes("Customer paid for 1 return package. Combining or splitting bags doesn't refund or charge the customer anything."), stepPanel.slice(0, 300));
      await page.screenshot({ path: path.join(OUT, "ship-together-waiting-desktop.png"), fullPage: true });

      await open(page, "/admin/ship-queue?tab=restoration", page.getByRole("heading", { name: /Ship Queue/ }));
      check("ship queue: the waiting bag isn't listed on its own", (await page.locator('a[href="/admin/receiving/pack/CD-2913-G"]').count()) === 0);

      // Silver done: one package
      const doneRes = await ctx.request.fetch("/api/admin/track/done", { method: "POST", data: { cardIds: [T_SILVER_TODO] }, failOnStatusCode: false });
      check("setup: the last Silver card marked done", doneRes.status() === 200, String(doneRes.status()));
      await open(page, "/admin/ship-queue?tab=restoration", page.getByRole("heading", { name: /Ship Queue/ }));
      const entryLink = page.locator('a[href="/admin/receiving/pack/CD-2913-G"]');
      await entryLink.first().waitFor({ timeout: 60_000 }).catch(() => {});
      const entry = entryLink.first().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
      const et = flat(await entry.innerText().catch(() => ""));
      check("ship queue: ONE entry for both bags (one package), every card listed", (await entryLink.count()) === 1 && (await page.locator('a[href="/admin/receiving/pack/CD-2913-S"]').count()) === 0
        && et.includes("One package: 2 bags, one label · The customer asked for everything together") && et.includes("Bag CD-2913-S") && /Cards in this package \(3\)/i.test(et)
        && (await entryLink.first().innerText()).includes("Pack and ship these bags together"), et.slice(0, 300));
      await entry.screenshot({ path: path.join(OUT, "ship-together-queue-desktop.png") }).catch(() => {});

      // The order page, every bag ready: one label for both is the primary action; a bag's own label is "Ship this bag on its own"
      await open(page, `/admin/orders/${TOG}`, page.locator("#shipping [data-ship-together]"));
      {
        const box = page.locator("#shipping [data-ship-together]");
        const both = (await box.getByRole("checkbox", { checked: true }).count()) === 2;
        check("order page ('together', all ready): both bags pre-ticked, \"Buy one label for 2 bags\"", both && (await box.getByRole("button", { name: /^Buy one label for 2 bags$/ }).count()) === 1);
        const row = page.locator("#shipping li[data-bag-code='CD-2913-G']");
        const own = row.getByRole("button", { name: /^Ship this bag on its own$/ });
        check("order page: a bag's own label is the secondary \"Ship this bag on its own\"", (await own.count()) === 1 && (await row.getByRole("button", { name: /^Buy return label for this bag$/ }).count()) === 0);
        await own.click();
        const q = flat(await row.getByRole("group").innerText().catch(() => ""));
        check("order page: it asks with the split question", q.startsWith("The customer asked for everything in one package. Ship bag CD-2913-G on its own now?"), q.slice(0, 200));
        await page.screenshot({ path: path.join(OUT, "ship-together-split-ask-desktop.png"), fullPage: false });
      }

      await open(page, "/admin/receiving/pack/CD-2913-G", page.getByRole("heading", { level: 1, name: "Test Together" }));
      await until(async () => (/^Ready to ship$/.test(await stepTitle(page)) ? true : null));
      const ticks = page.getByRole("group", { name: "Ship together with" });
      const silverTick = ticks.getByRole("checkbox", { name: /CD-2913-S/ });
      check("pack: \"Ship together with\" ticks the Silver bag at first", (await silverTick.count()) === 1 && (await silverTick.isChecked()));
      const buy = page.getByRole("button", { name: /^Buy one label for 2 bags$/ });
      check("pack: the button buys one label for 2 bags", (await buy.count()) === 1);
      await page.screenshot({ path: path.join(OUT, "ship-together-ready-desktop.png"), fullPage: true });
      // Unticked, the bag alone splits the customer's package: "Ship this bag on its own" asks first (nothing posted)
      {
        let posted = 0;
        const onReq = (req) => { if (req.method() === "POST" && req.url().includes("/ship-label")) posted++; };
        page.on("request", onReq);
        await silverTick.uncheck();
        const alone = page.getByRole("button", { name: /^Ship this bag on its own$/ });
        check("pack: unticked, the button is \"Ship this bag on its own\"", (await alone.count()) === 1);
        await alone.click();
        const ask = page.getByRole("group", { name: "Yes, ship this bag on its own" });
        await ask.waitFor({ timeout: 10_000 }).catch(() => {});
        const q = flat(await ask.innerText().catch(() => ""));
        check("pack: it asks first, with the customer's choice; nothing bought yet", q.startsWith("The customer asked for everything in one package. Ship bag CD-2913-G on its own now?") && posted === 0, q.slice(0, 200));
        await ask.getByRole("button", { name: "Cancel" }).click();
        await silverTick.check();
        page.off("request", onReq);
      }
      const r = await tapPost(page, buy, `/api/admin/intake/bags/${T_G}/ship-label`);
      check("pack: POST together [Silver] -> 200, both bags in the package", r.status === 200 && JSON.stringify(r.sent) === JSON.stringify({ together: [T_S] })
        && JSON.stringify(r.body?.packageBags) === JSON.stringify(["CD-2913-G", "CD-2913-S"]), JSON.stringify({ status: r.status, sent: r.sent, body: r.body }).slice(0, 300));
      let d = await dump();
      const rows = d.tables.bag_shipments.filter((x) => x.order_id === TOG);
      check("pack: ONE label at Shippo, one row per bag sharing it", goodTx(d).length === 1 && rows.length === 2 && rows.every((x) => x.status === "purchased" && x.package_id === rows[0].package_id && x.label_url === rows[0].label_url),
        JSON.stringify(rows.map((x) => [x.bag_id, x.status, x.package_id, x.cost_cents])));
      await until(async () => (/^Label bought$/.test(await stepTitle(page)) ? true : null));
      check("pack: the page says it's one package", flat(await page.locator("[data-package-bags]").innerText().catch(() => "")) === "One package: bags CD-2913-G + CD-2913-S. Put every bag's cards in it.");

      await page.getByRole("button", { name: /^Mark shipped$/ }).click();
      const group = page.getByRole("group", { name: /^Yes, mark shipped$/ });
      await group.waitFor({ timeout: 10_000 });
      const q = flat(await group.innerText());
      check("pack: Mark shipped asks for the package", q.includes(`Mark this package (bags CD-2913-G + CD-2913-S) shipped? The customer will be emailed the tracking number (${EMAIL_T}).`), q);
      const m = await tapPost(page, page.getByRole("button", { name: /^Yes, mark shipped$/ }), `/api/admin/intake/bags/${T_G}/shipped`);
      d = await dump();
      const mails = shippedEmails(d, EMAIL_T);
      const after = d.tables.bag_shipments.filter((x) => x.order_id === TOG);
      check("pack: both bags shipped, ONE email listing every card, the order Shipped Back", m.status === 200 && after.every((x) => x.status === "shipped") && mails.length === 1
        && /Test Charizard/.test(mails[0].html) && /Test Blastoise/.test(mails[0].html) && /Test Squirtle/.test(mails[0].html)
        && d.tables.orders.find((o) => o.id === TOG).status === "shipped_back", JSON.stringify({ status: m.status, msg: m.body?.message, mails: mails.length }).slice(0, 300));

      // The order page: one package
      await open(page, `/admin/orders/${TOG}`, page.locator("#shipping li[data-bag-code='CD-2913-G']"));
      const card = page.locator("#shipping");
      const g = flat(await card.locator("li[data-bag-code='CD-2913-G']").innerText());
      check("order page: each row says it went in one package", g.includes("In one package with CD-2913-S") && flat(await card.locator("li[data-bag-code='CD-2913-S']").innerText()).includes("In one package with CD-2913-G"), g.slice(0, 200));
      check("order page: the customer's choice is shown", flat(await card.locator("[data-ship-mode]").innerText().catch(() => "")).includes("Customer chose: Everything together in one package"));
      // (folded under "Return labels (1)", so not by role: hidden elements have none)
      const hist = card.locator('ol[aria-label="Every return label of this order"]');
      const ht = flat(await hist.textContent().catch(() => "") ?? "");
      check("order page: the label history has ONE entry naming both bags", (await hist.locator("li").count()) === 1 && ht.includes("One package: Gold CD-2913-G + Silver CD-2913-S"), ht.slice(0, 200));
      await card.screenshot({ path: path.join(OUT, "ship-together-order-desktop.png") });
    } catch (e) {
      check("ship-together-pack ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
    } finally {
      await ctx.close();
    }
  }

  // ── ship-together-order-page ──
  if (wanted("ship-together-order-page")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    try {
      const before = goodTx(await dump()).length;
      await open(page, `/admin/orders/${SEP}`, page.locator("#shipping [data-ship-together]"));
      const box = page.locator("#shipping [data-ship-together]");
      const mode = flat(await page.locator("#shipping [data-ship-mode]").innerText());
      check("order page: the customer's choice, what they paid for, no refund or charge", mode.includes("Customer chose: Each tier as soon as it's done")
        && mode.includes("Customer paid for 2 return packages. Combining or splitting bags doesn't refund or charge the customer anything."), mode);
      check("order page: nothing ticked for a 'separate' order", (await box.getByRole("checkbox", { checked: true }).count()) === 0 && (await box.getByRole("button", { name: /^Tick 2 or more bags$/ }).isDisabled()));
      await box.getByRole("checkbox", { name: /CD-2914-G/ }).check();
      await box.getByRole("checkbox", { name: /CD-2914-S/ }).check();
      await box.getByRole("button", { name: /^Buy one label for 2 bags$/ }).click();
      const ask = flat(await box.getByRole("group").innerText());
      check("order page: it asks first, saying what the customer paid for", ask.includes("Buy ONE return label for bags CD-2914-G + CD-2914-S? They go back in one package. Customer paid for 2 return packages."), ask);
      const r = await tapPost(page, box.getByRole("button", { name: /^Yes, buy one label$/ }), `/api/admin/intake/bags/${S_G}/ship-label`);
      check("order page: POST on the first bag with together [the other] -> 200", r.status === 200 && JSON.stringify(r.sent) === JSON.stringify({ together: [S_S] }), JSON.stringify({ status: r.status, sent: r.sent }).slice(0, 200));
      const rowG = page.locator("#shipping li[data-bag-code='CD-2914-G']");
      const ok = await until(async () => (/Label bought, not shipped/.test(flat(await rowG.innerText().catch(() => ""))) ? true : null));
      const gt = flat(await rowG.innerText());
      const st = flat(await page.locator("#shipping li[data-bag-code='CD-2914-S']").innerText());
      check("order page: both rows show the one label (\"In one package with …\")", !!ok && gt.includes("In one package with CD-2914-S") && st.includes("In one package with CD-2914-G") && /Label bought, not shipped/.test(st), `${gt} / ${st}`.slice(0, 300));
      const d = await dump();
      check("order page: ONE label at Shippo", goodTx(d).length - before === 1, String(goodTx(d).length - before));
      await page.locator("#shipping").screenshot({ path: path.join(OUT, "ship-together-order-page-desktop.png") });
    } catch (e) {
      check("ship-together-order-page ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
    } finally {
      await ctx.close();
    }
  }

  // ── ship-together-phone ──
  if (wanted("ship-together-phone")) {
    await seed();
    await (async () => {
      const ctx = await newAdminContext(browser, { phone: true, appUrl: h.appUrl });
      const page = await ctx.newPage();
      try {
        await ctx.request.fetch("/api/admin/track/done", { method: "POST", data: { cardIds: [T_SILVER_TODO] }, failOnStatusCode: false });
        await open(page, "/admin/receiving/pack/CD-2913-G", page.getByRole("group", { name: "Ship together with" }));
        check("390 packing page: no sideways scroll", (await overflowOf(page)) <= 1, `${await overflowOf(page)}px`);
        await page.screenshot({ path: path.join(OUT, "ship-together-pack-phone.png"), fullPage: true });
        await open(page, `/admin/orders/${SEP}`, page.locator("#shipping [data-ship-together]"));
        check("390 order page: no sideways scroll", (await overflowOf(page)) <= 1, `${await overflowOf(page)}px`);
        await page.locator("#shipping").screenshot({ path: path.join(OUT, "ship-together-order-phone.png") });
      } catch (e) {
        check("ship-together-phone ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
      } finally {
        await ctx.close();
      }
    })();
  }

  const errs = serverErrorsSince(errorsAt);
  check("no server errors", errs.errors.length === 0, errs.errors.slice(0, 3).join(" | ").slice(0, 400));
} catch (e) {
  check("scenario ran to the end", false, e instanceof Error ? e.stack?.split("\n").slice(0, 3).join(" ") : String(e));
} finally {
  await browser?.close();
  await h.stop?.();
}
fs.writeFileSync(path.join(OUT, "ship-together-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
