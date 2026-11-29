// End to end: the order page's "Refund or cancel" panel (components/admin-ui/refund-panel.tsx)
// and the Refund Requests tab that shares it, in a real browser against the harness (fake
// Supabase, no real Stripe or email). Money never moves here: the refund POSTs are answered in
// the browser after checking what the panel sends (the refunds themselves are covered by
// tests/intake/refund-routes.test.ts with a fake Stripe). Cancelling without a refund needs no
// Stripe, so it goes through the real route.
//
//   node tests/intake/e2e/refund-panel.mjs                         every refund-panel-* scenario
//   node tests/intake/e2e/refund-panel.mjs --only refund-panel-phone
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/refund-panel.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/refund-panel-*.png.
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

// ── Fake data: the worked example ($268.75) and a few states ─────────────────
const PAID = "0f000aa1-0000-4000-8000-000000000001";      // CD-2901 in progress, paid, nothing refunded
const UNPAID = "0f000aa1-0000-4000-8000-000000000002";    // CD-2902 awaiting payment
const REFUNDED = "0f000aa1-0000-4000-8000-000000000003";  // CD-2903 cancelled, refunded in full
const PARTLY = "0f000aa1-0000-4000-8000-000000000004";    // CD-2904 in progress, $50.00 refunded
const CHARIZARD = "0f000cc1-0000-4000-8000-000000000001";
const BLASTOISE = "0f000cc1-0000-4000-8000-000000000002";
const TERMS = "0f000dd1-0000-4000-8000-000000000001";
const REQUEST = "0f000ee1-0000-4000-8000-000000000001";
// CD-2954: CD-2054's shape (before Terms v1.0, paid through Stripe; one line for the whole subtotal;
// slab cracking counted on the order, not the cards). CD-2959: CD-2609's shape (a show drop-off, no Stripe)
const PRE_TERMS = "0f000aa1-0000-4000-8000-000000000005";
const DROPOFF = "0f000aa1-0000-4000-8000-000000000006";
const NAMI = "0f000cc1-0000-4000-8000-000000000013";
const created = "2026-11-20T15:00:00.000Z";

const address = (name) => ({ name, street1: "100 Test Street", city: "Newark", state: "NJ", zip: "07102", country: "US" });
const order = (over) => ({
  customer_name: "Test Refund Customer", customer_email: "test.refund@example.com", customer_phone: "555-0100",
  ship_from_address: address("Test Refund Customer"), ship_to_address: address("The shop"),
  inbound_method: "buy_label", inbound_cost_cents: 0, payment_status: "paid", payment_method: "stripe", restoration_photos: [],
  discount_cents: 0, discount_percent: 0, refunded_cents: 0, slab_crack_count: 1, instagram_feature: false, gift_card_discount_cents: 0,
  add_signature_confirmation: true, insurance_election: "purchased", insurance_declared_value_cents: 50000, insurance_type: "round_trip",
  customer_notes: null, admin_notes: null, internal_notes: null, due_date: null, restoration_tier: "premium",
  subtotal_cents: 20000, shipping_cents: 2400, total_cents: 26875, stripe_session_id: "cs_harness_refund", stripe_payment_intent_id: "pi_harness_refund",
  terms_version_id: TERMS, created_at: created, updated_at: created, ...over,
});
const card = (over) => ({
  card_set: "Base Set", card_year: "1999", estimated_value_cents: 15000, notes: null, photo_urls: [], service_ids: [], completed: false, completed_at: null,
  original_data: null, variation: null, grading_company: null, grade: null, cert_number: null, known_defects: null, slab_removal_selected: false,
  pregrade_selected: false, status: "active", service_price_cents: 10000, discount_cents: 0, tax_cents: 662, refunded_cents: 0, current_round: 1,
  catalog_card_id: null, catalog_image_url: null, card_seq: null, card_code: null, bag_id: null, received_at: null, received_by: null,
  awaiting_arrival: false, receiving_photo_urls: [], location_id: null, located_at: null, tier: "premium", created_at: created, ...over,
});
const SNAPSHOT = {
  order_number: "CD-2901", cards: [], total_cents: 26875, choices: [],
  order_lines: [
    { name: "Prepaid shipping label, to us and back", cents: 2400 }, { name: "Signature confirmation", cents: 500 },
    { name: "Shipping insurance (to us and back), coverage $500.00", cents: 1650 }, { name: "Sales tax", cents: 1325 }, { name: "Tip", cents: 1000 },
  ],
};

async function seed() {
  await reset();
  await insertRows("terms_versions", [{ id: TERMS, version: "1.1", effective_date: "2026-10-23", content_markdown: "Test Terms.", content_sha256: "x", pdf_url: null, created_at: "2026-10-23T12:00:00.000Z" }]);
  await insertRows("orders", [
    order({ id: PAID, order_number: "CD-2901", status: "in_progress" }),
    order({ id: UNPAID, order_number: "CD-2902", status: "awaiting_payment", payment_status: "pending", stripe_payment_intent_id: null }),
    order({ id: REFUNDED, order_number: "CD-2903", status: "cancelled", payment_status: "refunded", refunded_cents: 26875 }),
    order({ id: PARTLY, order_number: "CD-2904", status: "in_progress", refunded_cents: 5000 }),
  ]);
  await insertRows("cards", [
    card({ id: CHARIZARD, order_id: PAID, card_name: "Test Charizard", slab_removal_selected: true, tax_cents: 663, cleaning_started_at: "2026-11-25T10:00:00.000Z", status: "in_progress" }),
    card({ id: BLASTOISE, order_id: PAID, card_name: "Test Blastoise" }),
  ]);
  await insertRows("order_services", [{ id: crypto.randomUUID(), order_id: PAID, service_id: "premium", service_name: "Gold - Full Restoration & PSA Prep", price_cents: 10000, quantity: 2 }]);
  const sig = (orderId) => ({
    id: crypto.randomUUID(), order_id: orderId, type: "master_terms", order_item_id: null, terms_version_id: TERMS, document_title: "Terms of Service v1.1",
    document_text: "Test master signature.", document_sha256: "x", typed_full_name: "Test Refund Customer", email: "test.refund@example.com",
    email_verified: false, signed_at: "2026-11-20T14:59:00.000Z", created_at: "2026-11-20T14:59:00.000Z", ip_address: "127.0.0.1", user_agent: "harness",
    signed_pdf_url: null, card_snapshot: SNAPSHOT,
  });
  await insertRows("signatures", [sig(PAID), sig(PARTLY)]);
  await insertRows("orders", [
    order({ id: PRE_TERMS, order_number: "CD-2954", status: "in_progress", restoration_tier: null, terms_version_id: null, subtotal_cents: 44498, shipping_cents: 2696, total_cents: 80542, insurance_declared_value_cents: 800000, slab_crack_count: 5 }),
    order({ id: DROPOFF, order_number: "CD-2959", status: "received", inbound_method: "dropoff", restoration_tier: "premium", terms_version_id: null, subtotal_cents: 35997, shipping_cents: 0, total_cents: 35997, add_signature_confirmation: false, insurance_election: "declined", insurance_declared_value_cents: null, insurance_type: null, slab_crack_count: 0, stripe_session_id: null, stripe_payment_intent_id: null }),
  ]);
  const plain = (id, orderId, name, tier, value) => card({ id, order_id: orderId, card_name: name, tier, estimated_value_cents: value, service_price_cents: null, discount_cents: null, tax_cents: null });
  await insertRows("cards", [
    plain("0f000cc1-0000-4000-8000-000000000010", PRE_TERMS, "Test Lugia", "premium", 300000),
    plain("0f000cc1-0000-4000-8000-000000000011", PRE_TERMS, "Test Luffy", "expedited", 150000),
    plain("0f000cc1-0000-4000-8000-000000000012", PRE_TERMS, "Test Straw Hat", "regular", 50000),
    plain(NAMI, PRE_TERMS, "Test Nami", "regular", 100000),
    plain("0f000cc1-0000-4000-8000-000000000014", PRE_TERMS, "Test Zoro", "regular", 50000),
    ...[1, 2, 3].map((i) => plain(`0f000cc1-0000-4000-8000-00000000002${i}`, DROPOFF, `Test Drop-off Gold ${i}`, "premium", 20000)),
  ]);
  await insertRows("order_services", [
    { id: crypto.randomUUID(), order_id: PRE_TERMS, service_id: "", service_name: "Bronze + Silver + Gold - Full Restoration & PSA Prep", price_cents: 44498, quantity: 1 },
    { id: crypto.randomUUID(), order_id: DROPOFF, service_id: null, service_name: "Gold Restoration", price_cents: 11999, quantity: 3 },
  ]);
  await insertRows("refunds", [
    { id: crypto.randomUUID(), source: "stripe", stripe_refund_id: "re_harness_full", amount_cents: 26875, currency: "usd", status: "succeeded", refunded_at: "2026-11-26T15:00:00.000Z", order_id: REFUNDED, kind: "restoration", synced_at: created },
    { id: crypto.randomUUID(), source: "stripe", stripe_refund_id: "re_harness_part", amount_cents: 5000, currency: "usd", status: "succeeded", refunded_at: "2026-11-26T15:00:00.000Z", order_id: PARTLY, kind: "restoration", shipping_cents: 0, synced_at: created },
  ]);
}

const h = await startHarness();
let browser;
try {
  await seed();
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;

  /** Opens the order page; returns the panel. */
  async function openOrder(page, id) {
    // next dev can answer a route's first requests, while it is still compiling it, with a 404: wait and try again
    for (let tries = 0; ; tries++) {
      const res = await page.goto(`/admin/orders/${id}`, { waitUntil: "load", timeout: 240_000 });
      if (res?.status() !== 404 || tries >= 6) break;
      await page.waitForTimeout(5_000);
    }
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    const panel = page.locator("#refund-or-cancel");
    await panel.waitFor({ timeout: 60_000 });
    return panel;
  }
  /** Answers the refund POST in the browser and keeps what the panel sent. */
  async function answerRefund(page, id, reply) {
    const sent = [];
    await page.route(`**/api/admin/orders/${id}/refund`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sent.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    });
    return sent;
  }

  // ── refund-panel-desktop: 1440 px, minus shipping & handling, full, partial for cards ──
  if (wanted("refund-panel-desktop")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const panel = await openOrder(page, PAID);
    const panelBox = await panel.boundingBox();
    const headerBox = await page.getByRole("heading", { name: /^Order #CD-2901$/ }).boundingBox();
    check("1440: the panel is at the top, above the order's header", panelBox && headerBox && panelBox.y < headerBox.y, `panel y ${panelBox?.y}, header y ${headerBox?.y}`);
    const closed = flat(await panel.innerText());
    check("1440: closed, it shows the money and the status", closed.includes("Refund or cancel") && closed.includes("Paid $268.75 · refunded $0.00 · $268.75 can still go back") && closed.includes("Status: In Progress"), closed.slice(0, 200));
    check("1440: no old Refund box in the right column", (await page.getByRole("button", { name: "Issue Refund" }).count()) === 0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, "refund-panel-closed-desktop.png") });

    await panel.getByRole("button", { name: "Refund or cancel…" }).click();
    const opts = flat(await panel.innerText());
    check("1440: the choices with their amounts", ["Full refund · $268.75", "Refund minus shipping & handling · $223.25", "Partial refund", "No refund", "Cancel the order", "Keep the order going"].every((t) => opts.includes(t)), opts.slice(0, 300));

    await panel.getByLabel(/Refund minus shipping & handling/).check();
    const kept = flat(await panel.innerText());
    check("1440: minus shipping keeps the label, signature and insurance; the tip goes back", ["We keep", "Prepaid shipping label, to us and back $24.00", "Signature confirmation $5.00", "Keep the shipping insurance $16.50", "Keep the tip $10.00", "Kept $45.50 · back to the customer $223.25"].every((t) => kept.includes(t)), kept.slice(0, 400));
    check("1440: insurance kept and tip refunded by default", (await panel.getByLabel("Keep the shipping insurance").isChecked()) && !(await panel.getByLabel("Keep the tip").isChecked()));
    await panel.getByLabel("Keep the tip").check();
    check("1440: keeping the tip too: $213.25", flat(await panel.innerText()).includes("back to the customer $213.25"));
    await panel.getByLabel("Keep the tip").uncheck();
    check("1440: minus shipping keeps the order going by default", await panel.getByLabel(/Keep the order going/).isChecked());
    await panel.getByRole("button", { name: "Review" }).click();
    check("1440: no reason picked: refused with why", (await panel.getByRole("alert").innerText()).includes("Pick the reason the customer will be told."));
    await panel.getByLabel("Reason (required)").selectOption("no_improvement");
    check("1440: the sentence the customer reads", flat(await panel.innerText()).includes("The customer reads: “We weren't able to make a meaningful improvement to this card, so we've refunded it.”"));
    await panel.getByLabel(/Staff note/).fill("came back the same");
    await panel.screenshot({ path: path.join(OUT, "refund-panel-choices-desktop.png") });
    await panel.getByRole("button", { name: "Review" }).click();
    const sum = flat(await panel.innerText());
    check("1440: the check step says what goes back, what's kept, the order, the reason, the email",
      ["Check before you confirm", "Back to the customer $223.25", "We keep $45.50 (Prepaid shipping label, to us and back $24.00, Signature confirmation $5.00, Shipping insurance $16.50)", "Still paid after it $45.50", "Keeps going (stays In Progress)", "Reason they read “We weren't able", "To test.refund@example.com", "Staff note came back the same"].every((t) => sum.includes(t)), sum.slice(0, 500));
    await panel.screenshot({ path: path.join(OUT, "refund-panel-check-desktop.png") });
    const sent = await answerRefund(page, PAID, { ok: true, amountCents: 22325, emailed: true, cancelled: false });
    await panel.getByRole("button", { name: "Refund $223.25", exact: true }).click();
    await panel.getByText("Refunded $223.25.").waitFor({ timeout: 30_000 });
    const b = sent[0] ?? {};
    check("1440: it sends the choice, the confirmed amount, the reason, the refunded total it showed and a tap id",
      b.kind === "minus_shipping" && b.outcome === "keep" && b.keepInsurance === true && b.keepTip === false && b.expectedCents === 22325
        && b.reasonCode === "no_improvement" && b.sendEmail === true && b.note === "came back the same" && b.seenRefundedCents === 0 && /^[0-9a-f-]{36}$/.test(b.requestId ?? ""),
      JSON.stringify(b));

    // Full refund: cancels by default
    await page.waitForLoadState("networkidle").catch(() => {});
    await panel.getByRole("button", { name: "Refund or cancel…" }).click();
    await panel.getByLabel(/^Full refund/).check();
    check("1440: a full refund cancels the order by default", await panel.getByLabel(/Cancel the order/).isChecked());
    await panel.getByLabel("Reason (required)").selectOption("customer_cancel");
    await panel.getByRole("button", { name: "Review" }).click();
    const fullSum = flat(await panel.innerText());
    check("1440: the check step: cancelled, cards go back", fullSum.includes("Cancelled: work stops and the cards go back to the customer") && (await panel.getByRole("button", { name: "Refund $268.75 and cancel the order" }).count()) === 1, fullSum.slice(0, 300));
    // Three answers in turn: nothing refunded (502, no partial); part refunded (502, partial);
    // done, but the order wasn't cancelled
    await page.unroute(`**/api/admin/orders/${PAID}/refund`);
    const replies = [
      { status: 502, body: { error: "Stripe is having trouble" } },
      { status: 502, body: { error: "Refunded $200.00 of $268.75. The rest failed: Stripe is having trouble. Press Confirm again without reloading the page.", partial: true, amountCents: 20000 } },
      { status: 200, body: { ok: true, amountCents: 26875, cancelled: false, emailed: true } },
    ];
    const taps = [];
    await page.route(`**/api/admin/orders/${PAID}/refund`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      taps.push(route.request().postDataJSON());
      const r = replies[Math.min(taps.length - 1, replies.length - 1)];
      await route.fulfill({ status: r.status, contentType: "application/json", body: JSON.stringify(r.body) });
    });
    const confirmFull = panel.getByRole("button", { name: "Refund $268.75 and cancel the order" });
    await confirmFull.click();
    await panel.getByRole("alert").getByText("Stripe is having trouble").waitFor({ timeout: 30_000 });
    await confirmFull.click();
    await panel.getByRole("alert").getByText(/Press Confirm again without reloading the page/).waitFor({ timeout: 30_000 });
    await confirmFull.click();
    await panel.getByText("Refunded $268.75.").waitFor({ timeout: 30_000 });
    check("1440: nothing refunded (no partial): the next tap has a fresh id", taps.length === 3 && taps[1].requestId !== taps[0].requestId, taps.map((t) => t.requestId).join(" "));
    check("1440: part refunded: Confirm again keeps the same id, so it finishes that refund", taps[2]?.requestId === taps[1]?.requestId);
    check("1440: every tap sends the refunded total the page showed", taps.every((t) => t.seenRefundedCents === 0 && t.expectedCents === 26875));
    check("1440: a cancel that didn't happen is reported, not claimed", flat(await panel.innerText()).includes("Refunded $268.75. The order was not cancelled: check it and cancel it again.") && !flat(await panel.innerText()).includes("and cancelled the order"));
    await page.unroute(`**/api/admin/orders/${PAID}/refund`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await panel.getByRole("button", { name: "Refund or cancel…" }).click();

    // Partial for chosen cards: each starts at what's left of its whole price
    await panel.getByLabel(/^Partial refund/).check();
    await panel.getByRole("checkbox", { name: /Test Charizard/ }).check();
    const charizard = panel.getByLabel("Amount for Test Charizard");
    check("1440: picking Charizard fills its whole price (fee, tax, slab): $113.63", (await charizard.inputValue()) === "113.63", await charizard.inputValue());
    check("1440: the card list says work started", flat(await panel.innerText()).includes("$113.63 left · work started"));
    await panel.getByRole("checkbox", { name: /Test Blastoise/ }).check();
    await charizard.fill("50");
    check("1440: the total follows the amounts", flat(await panel.innerText()).includes("Total $156.62"));
    await panel.getByLabel("Reason (required)").selectOption("other");
    await panel.getByLabel("What the customer reads").fill("Sorry for the wait on these two.");
    await panel.getByLabel(/Keep the order going/).check();
    await panel.screenshot({ path: path.join(OUT, "refund-panel-partial-cards-desktop.png") });
    await panel.getByRole("button", { name: "Review" }).click();
    check("1440: the check step names the cards", flat(await panel.innerText()).includes("$156.62 to their card, through Stripe, for Test Charizard, Test Blastoise"));
    const sent2 = await answerRefund(page, PAID, { ok: true, amountCents: 15662, emailed: true, cancelled: false });
    await panel.getByRole("button", { name: "Refund $156.62", exact: true }).click();
    await panel.getByText("Refunded $156.62.").waitFor({ timeout: 30_000 });
    const c = sent2[0] ?? {};
    check("1440: partial for cards sends each card's amount, and the typed reason",
      c.kind === "partial" && JSON.stringify(c.cards) === JSON.stringify([{ cardId: CHARIZARD, amountCents: 5000 }, { cardId: BLASTOISE, amountCents: 10662 }]) && c.expectedCents === 15662 && c.reasonCode === "other" && c.reasonText === "Sorry for the wait on these two." && c.amountCents === undefined,
      JSON.stringify(c));

    // Other states: partly refunded, refunded and cancelled
    const partly = await openOrder(page, PARTLY);
    const pt = flat(await partly.innerText());
    check("1440: a partly refunded order shows its badge and what's left", pt.includes("Partly refunded $50.00") && pt.includes("Paid $268.75 · refunded $50.00 · $218.75 can still go back"), pt.slice(0, 200));
    await partly.getByRole("button", { name: "Refund or cancel…" }).click();
    check("1440: minus shipping net of the earlier $50.00: $173.25", flat(await partly.innerText()).includes("Refund minus shipping & handling · $173.25"));
    const done = await openOrder(page, REFUNDED);
    const dt = flat(await done.innerText());
    check("1440: a refunded, cancelled order: its badge, nothing more to do", dt.includes("Cancelled · refunded") && (await done.getByRole("button").count()) === 0, dt.slice(0, 200));
    await done.screenshot({ path: path.join(OUT, "refund-panel-refunded-desktop.png") });
    await ctx.close();
  }

  // ── refund-panel-phone: 390 px, the whole flow, no sideways scroll ───────
  if (wanted("refund-panel-phone")) {
    const ctx = await newAdminContext(browser, { phone: true, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const panel = await openOrder(page, PAID);
    const width = await page.evaluate(() => window.innerWidth);
    const overflow = async () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check("390: phone width", width === 390, `${width}px`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, "refund-panel-closed-phone.png") });
    await panel.getByRole("button", { name: "Refund or cancel…" }).click();
    await panel.getByLabel(/Refund minus shipping & handling/).check();
    await panel.getByLabel("Reason (required)").selectOption("slab_not_cracked");
    check("390: choices open: no sideways scroll", (await overflow()) <= 1, `${await overflow()}px`);
    await panel.screenshot({ path: path.join(OUT, "refund-panel-choices-phone.png") });
    await panel.getByLabel(/^Partial refund/).check();
    await panel.getByRole("checkbox", { name: /Test Charizard/ }).check();
    check("390: card amounts: no sideways scroll", (await overflow()) <= 1, `${await overflow()}px`);
    await panel.screenshot({ path: path.join(OUT, "refund-panel-partial-cards-phone.png") });
    await panel.getByRole("button", { name: "Review" }).click();
    const sum = flat(await panel.innerText());
    // (on a phone the labels are small capitals: compare without case)
    check("390: the check step", /back to the customer \$113\.63/i.test(sum) && sum.includes("Keeps going (stays In Progress)"), sum.slice(0, 200));
    check("390: check step: no sideways scroll", (await overflow()) <= 1, `${await overflow()}px`);
    await panel.screenshot({ path: path.join(OUT, "refund-panel-check-phone.png") });
    const confirmBox = await panel.getByRole("button", { name: "Refund $113.63", exact: true }).boundingBox();
    check("390: the confirm button is a comfortable tap", confirmBox && confirmBox.height >= 40, `${confirmBox?.height}px`);
    await ctx.close();
  }

  // ── refund-panel-cancel: cancel an unpaid order through the real route (no Stripe) ──
  if (wanted("refund-panel-cancel")) {
    const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const panel = await openOrder(page, UNPAID);
    const t = flat(await panel.innerText());
    check("unpaid: says so, offers only cancelling", t.includes("Not paid ($268.75 due).") && (await panel.getByRole("button", { name: "Cancel the order…" }).count()) === 1, t.slice(0, 200));
    await panel.getByRole("button", { name: "Cancel the order…" }).click();
    check("unpaid: only 'No refund', already picked; cancelling", (await panel.getByLabel(/^Full refund/).count()) === 0 && (await panel.getByLabel(/^No refund/).isChecked()) && (await panel.getByLabel(/Cancel the order/).isChecked()));
    await panel.getByLabel(/Staff note/).fill("never paid");
    await panel.getByRole("button", { name: "Review" }).click();
    check("unpaid: the check step", flat(await panel.innerText()).includes("Back to the customer Nothing"));
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/admin/orders/${UNPAID}/refund`) && r.request().method() === "POST", { timeout: 60_000 }),
      panel.getByRole("button", { name: "Cancel the order", exact: true }).click(),
    ]);
    const body = await res.json().catch(() => ({}));
    check("unpaid: the real route cancels it", res.status() === 200 && body.cancelled === true, `${res.status()} ${JSON.stringify(body)}`);
    await panel.getByText("Order cancelled.").waitFor({ timeout: 30_000 }).catch(() => {});
    const d = await dump();
    const o = d.tables.orders.find((x) => x.id === UNPAID);
    const evs = d.tables.order_events.filter((e) => e.order_id === UNPAID);
    check("unpaid: cancelled, still unpaid; the status line and the staff note", o.status === "cancelled" && o.payment_status === "pending"
      && evs.some((e) => e.event_type === "status_updated" && e.description === "Status updated to: Cancelled")
      && evs.some((e) => e.event_type === "order_cancelled" && e.description === "Cancelled without a refund by harness-admin: never paid."),
      `${o.status} ${o.payment_status} ${evs.map((e) => e.event_type).join(",")}`);
    const mails = (d.emails ?? []).filter((m) => [m.to].flat().includes("test.refund@example.com"));
    check("unpaid: the customer got the order-cancelled email", mails.length === 1 && /Your order has been cancelled/.test(mails[0].html ?? ""), `${mails.length} emails`);
    await page.reload({ waitUntil: "load" });
    check("unpaid: the badge says Cancelled", flat(await page.locator("#refund-or-cancel").innerText()).includes("Cancelled"));

    // The route's own refusals, before anything is refunded
    const signedOut = await fetch(`${h.appUrl}/api/admin/orders/${PAID}/refund`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "full", outcome: "cancel" }) });
    check("route: signed out is refused", signedOut.status === 401, `HTTP ${signedOut.status}`);
    const noReason = await ctx.request.post(`/api/admin/orders/${PAID}/refund`, { data: { kind: "full", outcome: "cancel", requestId: "harness-tap-0001", expectedCents: 26875 } });
    check("route: a refund without a reason is refused", noReason.status() === 400 && (await noReason.json()).error === "Pick the reason the customer will be told.", `HTTP ${noReason.status()}`);
    const noId = await ctx.request.post(`/api/admin/orders/${PAID}/refund`, { data: { kind: "full", outcome: "cancel", reasonCode: "adjustment" } });
    check("route: a refund without a tap id is refused", noId.status() === 400, `HTTP ${noId.status()}`);
    const noOutcome = await ctx.request.post(`/api/admin/orders/${PAID}/refund`, { data: { kind: "full", reasonCode: "adjustment", requestId: "harness-tap-0002" } });
    check("route: no outcome is refused", noOutcome.status() === 400 && (await noOutcome.json()).error === "Pick what happens to the order.", `HTTP ${noOutcome.status()}`);
    const after = (await dump()).tables;
    check("route: nothing was refunded or changed", after.refunds.filter((r) => r.order_id === PAID).length === 0 && after.orders.find((x) => x.id === PAID).status === "in_progress");
    await ctx.close();
  }

  // ── refund-panel-requests: the Refund Requests tab uses the same panel ───
  if (wanted("refund-panel-requests")) {
    await insertRows("refund_requests", [{
      id: REQUEST, order_id: PAID, scope: "cards", card_ids: [CHARIZARD], reason: "Customer says the crease is still there.", requested_by: "support-sam",
      status: "pending", decided_by: null, decided_at: null, decision_note: null, refunded_cents: null, last_error: null, stripe_refund_ids: [], created_at: "2026-11-28T15:00:00.000Z",
    }]);
    for (const phone of [false, true]) {
      const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
      const page = await ctx.newPage();
      await page.goto("/admin?tab=refunds", { waitUntil: "load", timeout: 240_000 });
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
      const panel = page.locator(`#refund-or-cancel-${REQUEST}`);
      await panel.waitFor({ timeout: 60_000 });
      const t = flat(await panel.innerText());
      const label = phone ? "390" : "1440";
      check(`${label} requests tab: the panel, open, partial for the requested card`, t.includes("Refund minus shipping & handling · $223.25") && (await panel.getByLabel(/^Partial refund/).isChecked()) && (await panel.getByRole("checkbox", { name: /Test Charizard/ }).isChecked()) && t.includes("requested"), t.slice(0, 200));
      check(`${label} requests tab: its note goes to support, and Deny stays`, t.includes("Note for support (optional)") && (await page.getByRole("button", { name: "Deny this request…" }).count()) === 1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${label} requests tab: no sideways scroll`, overflow <= 1, `${overflow}px`);
      await panel.screenshot({ path: path.join(OUT, `refund-panel-requests-${phone ? "phone" : "desktop"}.png`) });
      if (!phone) {
        let sent = null;
        await page.route(`**/api/admin/refund-requests/${REQUEST}`, async (route) => {
          sent = route.request().postDataJSON();
          await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, amountCents: 11363, failed: [] }) });
        });
        await panel.getByLabel("Reason (required)").selectOption("no_improvement");
        await panel.getByRole("button", { name: "Review" }).click();
        await panel.getByRole("button", { name: "Refund $113.63", exact: true }).click();
        await panel.getByText("Refunded $113.63.").waitFor({ timeout: 30_000 }).catch(() => {});
        // The page re-renders after a refund: let it finish before the tab closes
        await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
        check("1440 requests tab: approving posts the same choices to the request, with the refunded total it showed", sent?.action === "approve" && sent?.mode === "cards" && JSON.stringify(sent?.cards) === JSON.stringify([{ cardId: CHARIZARD, amountCents: 11363 }]) && sent?.reasonCode === "no_improvement" && sent?.outcome === "keep" && sent?.seenRefundedCents === 0, JSON.stringify(sent));
      }
      await ctx.close();
    }
  }

  // ── refund-panel-card-paid: a card starts at what the customer paid for it; raise it, add its slab cracking ──
  if (wanted("refund-panel-card-paid")) {
    for (const phone of [false, true]) {
      const label = phone ? "390" : "1440";
      const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
      const page = await ctx.newPage();
      const panel = await openOrder(page, PRE_TERMS);
      await panel.getByRole("button", { name: "Refund or cancel…" }).click();
      await panel.getByLabel(/^Partial refund/).check();
      const list = flat(await panel.innerText());
      // $805.42 paid less shipping, signature, insurance and the 5 slab crackings: $474.46 for the cards,
      // shared by today's tier prices: Bronze $79.96
      check(`${label} card-paid: every card shows what was paid for it, estimated`, ["Test Nami", "Paid $79.96 · $79.96 left (estimated)", "Paid $127.95 · $127.95 left (estimated)"].every((t) => list.includes(t)), list.slice(0, 400));
      await panel.getByRole("checkbox", { name: /Test Nami/ }).check();
      const box = panel.getByLabel("Amount for Test Nami");
      check(`${label} card-paid: ticking Nami fills $79.96`, (await box.inputValue()) === "79.96", await box.inputValue());
      const slab = panel.getByRole("button", { name: /Slab cracking \$7\.00/ });
      check(`${label} card-paid: '+ Slab cracking $7.00' is offered (the order paid for slab cracking)`, (await slab.count()) === 1 && (await slab.innerText()).startsWith("+"));
      await slab.click();
      check(`${label} card-paid: one tap adds it`, (await box.inputValue()) === "86.96" && (await slab.getAttribute("aria-pressed")) === "true", await box.inputValue());
      check(`${label} card-paid: more than the card's figure says the extra comes off the order`, flat(await panel.innerText()).includes("More than this card's $79.96: the extra comes off the rest of the order."));
      await slab.click();
      check(`${label} card-paid: a second tap takes it off`, (await box.inputValue()) === "79.96" && (await slab.getAttribute("aria-pressed")) === "false");
      await box.fill("127");
      check(`${label} card-paid: the box stays editable; above the figure, the note`, flat(await panel.innerText()).includes("More than this card's $79.96: the extra comes off the rest of the order."));
      check(`${label} card-paid: no sideways scroll`, (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
      await panel.screenshot({ path: path.join(OUT, `refund-panel-card-paid-${phone ? "phone" : "desktop"}.png`) });
      if (!phone) {
        await panel.getByLabel("Reason (required)").selectOption("other");
        await panel.getByLabel("What the customer reads").fill("Not worth the time or money to crack.");
        await panel.getByRole("button", { name: "Review" }).click();
        check("1440 card-paid: the check step: $127.00 for Nami", flat(await panel.innerText()).includes("$127.00 to their card, through Stripe, for Test Nami"));
        const sent = await answerRefund(page, PRE_TERMS, { ok: true, amountCents: 12700, emailed: true, cancelled: false });
        await panel.getByRole("button", { name: "Refund $127.00", exact: true }).click();
        await panel.getByText("Refunded $127.00.").waitFor({ timeout: 30_000 });
        check("1440 card-paid: it sends $127.00 for Nami", JSON.stringify(sent[0]?.cards) === JSON.stringify([{ cardId: NAMI, amountCents: 12700 }]) && sent[0]?.expectedCents === 12700, JSON.stringify(sent[0]));

        // A show drop-off: nothing can go back through Stripe, and it says so
        const drop = await openOrder(page, DROPOFF);
        const d = flat(await drop.innerText());
        check("1440 card-paid: a drop-off (no Stripe) says no refund can go through Stripe, and offers only cancelling",
          d.includes("Paid $359.97 outside Stripe") && d.includes("No refund can go through Stripe here") && (await drop.getByRole("button", { name: "Cancel the order…" }).count()) === 1 && (await drop.getByRole("button", { name: "Refund or cancel…" }).count()) === 0, d.slice(0, 300));
        await drop.screenshot({ path: path.join(OUT, "refund-panel-dropoff-desktop.png") });
      }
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
fs.writeFileSync(path.join(OUT, "refund-panel-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
