// End to end: the customer's packing slip (lib/packing-slip) in a real browser against the harness
// (fake Supabase, emails captured by the mock, no real Shippo or Stripe).
//
//   slip-customer-*  the customer's order page: the QR and "Print your packing slip" (signed link);
//                    the slip PDF (letter and 4x6); a wrong or another order's token opens nothing
//   slip-email-*     the admin's manual order (online) and "Resend Confirmation": the slip attached
//                    with its button and line; a drop-off gets none
//   slip-scan-*      the slip's printed QR (decoded from the PDF) opened by a signed-in phone or
//                    computer: the scan landing of an Awaiting Cards order changes nothing on its
//                    own; ONE tap "Cards arrived: receive and print bag label" receives the cards
//                    (status, bag, the customer's one email) and prints the bag label; then
//                    "Print baggy label" reprints with no change; an unpaid order asks first
//   slip-phone-*     the same at 390 px: the button on the first screen, no sideways scroll
//
//   node tests/intake/e2e/packing-slip.mjs
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/packing-slip.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/slip-*.png.
import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { startHarness, loadPlaywright, newAdminContext, reset, insertRows, dump, serverErrorsSince } from "../harness/start.mjs";
import { LABELS_ANY_IDS, LABELS_ANY_ORDER_NUMBERS, LABELS_ANY_CUSTOMERS, buildLabelsAnySeed } from "../harness/seed.mjs";

const require = createRequire(import.meta.url);
const jsQR = require("jsqr");

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${String(detail).slice(0, 300)})` : ""}`);
  return !!ok;
};
const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
async function until(fn, ms = 20_000, every = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, every));
  }
}

// The words the pages use (lib/packing-slip)
const UI = {
  receive: "Cards arrived: receive and print bag label",
  printBaggy: "Print baggy label",
  slipButton: "Print your packing slip",
  slipLine: "Print this and put it inside your package so we can check your cards in fast.",
  unpaidConfirm: "This order hasn't been paid. Receive anyway?",
  unpaidTick: "Yes, receive it anyway",
  unpaidMissing: "Tick the box to receive an order that hasn't been paid.",
};

const AWAIT = LABELS_ANY_IDS.awaitingOrder; // CD-2610: Awaiting Cards, paid, prepaid label, 3 Silver cards
const AWAIT_NUM = LABELS_ANY_ORDER_NUMBERS.awaitingOrder;
const AWAIT_EMAIL = LABELS_ANY_CUSTOMERS.awaitingOrder.email;
const OTHER_NUM = LABELS_ANY_ORDER_NUMBERS.unpaidOrder; // CD-2620 (awaiting payment)
const UNPAID = "0f5110aa-0000-4000-8000-000000000001"; // CD-2995: Awaiting Cards, NOT paid
const UNPAID_NUM = "CD-2995";
const UNPAID_EMAIL = "test.slip.unpaid@example.com";
const SERVICE_KEY = "placeholder-service"; // the harness's SUPABASE_SERVICE_ROLE_KEY (the slip tokens' secret)
const token = (orderNumber) => createHmac("sha256", SERVICE_KEY).update(`packing-slip:v1:${orderNumber.toUpperCase()}`).digest("base64url").slice(0, 32);

const tables = async () => (await dump()).tables;
const orderRow = (t, id) => t.orders.find((o) => o.id === id);
const bagsOf = (t, id) => (t.tier_bags ?? []).filter((b) => b.order_id === id);
const mailsTo = (mails, to) => mails.filter((m) => [].concat(m.to ?? []).includes(to));
function state(d, id, email) {
  const t = d.tables;
  return {
    status: orderRow(t, id)?.status,
    bags: bagsOf(t, id).map((b) => b.bag_code).sort(),
    received: t.cards.filter((c) => c.order_id === id && c.received_at).length,
    events: t.order_events.filter((e) => e.order_id === id).length,
    emails: mailsTo(d.emails, email).length,
  };
}

/** The slip PDF's QR, as a phone camera or the scanner reads it: the page drawn at 150 dpi, decoded with jsQR. */
function decodeSlipQr(pdfBytes, name) {
  const dir = fs.mkdtempSync(path.join(OUT, "slip-qr-"));
  const pdfPath = path.join(dir, "slip.pdf");
  fs.writeFileSync(pdfPath, pdfBytes);
  execFileSync("pdftoppm", ["-r", "150", "-gray", pdfPath, path.join(dir, "page")]);
  const pgm = fs.readdirSync(dir).find((f) => f.endsWith(".pgm"));
  const buf = fs.readFileSync(path.join(dir, pgm));
  // P5 <w> <h> <max>\n<bytes>
  const header = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(buf.subarray(0, 64).toString("latin1"));
  const [w, h] = [Number(header[1]), Number(header[2])];
  const px = buf.subarray(header[0].length);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = px[i]; rgba[i * 4 + 3] = 255; }
  execFileSync("pdftoppm", ["-r", "80", "-png", pdfPath, path.join(OUT, name)]);
  fs.rmSync(dir, { recursive: true, force: true });
  return jsQR(rgba, w, h)?.data ?? null;
}

/** Records print signs in a browser context: new tabs, downloads, GETs of the label routes, window.open. */
async function watchPrints(ctx) {
  await ctx.addInitScript(() => {
    const log = (window.__harnessPrints = []);
    const open = window.open;
    window.open = function (...args) { log.push({ kind: "open", url: String(args[0] ?? ""), at: Date.now() }); return open.apply(window, args); };
  });
  const w = { requests: [], pages: [], downloads: [], posts: [] };
  const onDownload = (d) => w.downloads.push({ name: d.suggestedFilename(), url: d.url(), at: Date.now() });
  ctx.on("page", (p) => { w.pages.push({ page: p, at: Date.now() }); p.on("download", onDownload); });
  ctx.on("request", (r) => {
    if (r.method() === "GET" && r.url().includes("/api/admin/intake/labels/")) w.requests.push({ url: r.url(), at: Date.now() });
    if (r.method() === "POST" && r.url().includes("/prepare-labels")) w.posts.push({ url: r.url(), body: r.postData(), at: Date.now() });
  });
  return w;
}
const labelGets = (w, t0) => w.requests.filter((r) => r.at >= t0 && /\/api\/admin\/intake\/labels\/order\//.test(r.url) && !/format=json/.test(r.url));

const h = await startHarness();
let browser;
try {
  await reset();
  const seed = buildLabelsAnySeed().tables;
  for (const [table, rows] of Object.entries(seed)) if (rows.length) await insertRows(table, rows);
  const base = seed.orders.find((o) => o.id === AWAIT);
  await insertRows("orders", [{
    ...base, id: UNPAID, order_number: UNPAID_NUM, customer_name: "Test Slip Unpaid", customer_email: UNPAID_EMAIL,
    payment_status: "pending", inbound_method: "self_ship", inbound_tracking_number: null, inbound_carrier: null,
  }]);
  const baseCard = seed.cards.find((c) => c.order_id === AWAIT);
  await insertRows("cards", [{ ...baseCard, id: "0f5110cc-0000-4000-8000-000000000001", order_id: UNPAID, card_name: "Test Slip Unpaid Card", tier: "expedited" }]);

  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const logFrom = serverErrorsSince(0).offset;

  // ── slip-customer: the customer's order page and the slip PDF ─────────────
  const anon = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, baseURL: h.appUrl, ignoreHTTPSErrors: true });
  const cp = await anon.newPage();
  await cp.goto(`/orders/${AWAIT_NUM}?email=${encodeURIComponent(AWAIT_EMAIL)}`, { waitUntil: "load", timeout: 240_000 });
  const panel = cp.getByRole("region", { name: "Your Packing Slip" });
  const panelSeen = await panel.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  check("slip-customer: the order page (Awaiting Cards) shows the packing slip panel", panelSeen);
  let slipHref = null;
  if (panelSeen) {
    const text = flat(await panel.innerText());
    check("slip-customer: the panel's line and button", text.includes(UI.slipLine) && text.includes(UI.slipButton), text);
    check("slip-customer: the order's QR is on the page", (await panel.getByRole("img", { name: `QR code for order ${AWAIT_NUM}` }).count()) === 1);
    slipHref = await panel.getByRole("link", { name: UI.slipButton }).getAttribute("href");
    check("slip-customer: the button links the signed slip", slipHref === `/api/orders/${AWAIT_NUM}/packing-slip?token=${token(AWAIT_NUM)}`, slipHref);
    await panel.screenshot({ path: path.join(OUT, "slip-customer-panel-desktop.png") });
  }
  const slipRes = await anon.request.get(`/api/orders/${AWAIT_NUM}/packing-slip?token=${token(AWAIT_NUM)}`);
  const slipBytes = await slipRes.body();
  let slipDoc = null;
  try { slipDoc = await PDFDocument.load(slipBytes); } catch { /* not a PDF */ }
  check("slip-customer: the link gives a one-page letter PDF", slipRes.status() === 200 && /application\/pdf/.test(slipRes.headers()["content-type"] ?? "") && slipDoc?.getPageCount() === 1 && Math.round(slipDoc.getPage(0).getSize().width) === 612 && Math.round(slipDoc.getPage(0).getSize().height) === 792,
    `HTTP ${slipRes.status()} ${slipRes.headers()["content-type"]} ${slipDoc?.getPageCount()} page(s)`);
  check("slip-customer: no-store, not indexed", /no-store/.test(slipRes.headers()["cache-control"] ?? "") && /noindex/.test(slipRes.headers()["x-robots-tag"] ?? ""));
  const small = await anon.request.get(`/api/orders/${AWAIT_NUM}/packing-slip?token=${token(AWAIT_NUM)}&size=4x6`);
  const smallDoc = await PDFDocument.load(await small.body()).catch(() => null);
  check("slip-customer: &size=4x6 gives a 4 x 6 page", small.status() === 200 && smallDoc && Math.round(smallDoc.getPage(0).getSize().width) === 288 && Math.round(smallDoc.getPage(0).getSize().height) === 432);
  if (smallDoc) {
    const f = path.join(OUT, "slip-pdf-4x6.pdf");
    fs.writeFileSync(f, await small.body());
    execFileSync("pdftoppm", ["-r", "110", "-png", "-singlefile", f, path.join(OUT, "slip-pdf-4x6")]);
  }
  const refused = [];
  for (const [what, url] of [
    ["no token", `/api/orders/${AWAIT_NUM}/packing-slip`],
    ["a wrong token", `/api/orders/${AWAIT_NUM}/packing-slip?token=${token(AWAIT_NUM).slice(0, -1)}A`],
    ["another order's token", `/api/orders/${AWAIT_NUM}/packing-slip?token=${token(OTHER_NUM)}`],
    ["an order that doesn't exist", `/api/orders/CD-99999/packing-slip?token=${token("CD-99999")}`],
  ]) {
    const r = await anon.request.get(url);
    if (r.status() !== 404 || /pdf/.test(r.headers()["content-type"] ?? "")) refused.push(`${what}: HTTP ${r.status()}`);
  }
  check("slip-customer: no token, a wrong one, another order's, or an unknown order: 404, nothing shown", refused.length === 0, refused.join("; "));
  const own = await anon.request.get(`/api/orders/${OTHER_NUM}/packing-slip?token=${token(OTHER_NUM)}`);
  check("slip-customer: each order's own token opens its own slip", own.status() === 200);
  // An order no longer awaiting cards shows no slip panel (checked after receiving, below)

  // The printed QR, read back from the PDF like a camera
  const decoded = slipDoc ? decodeSlipQr(slipBytes, "slip-pdf-letter") : null;
  const wantQr = `${h.appUrl}/Q/${AWAIT_NUM}`.toUpperCase();
  check("slip-scan: the slip's printed QR reads back as the order's QR link (HTTPS?://<SITE>/Q/CD-2610)", decoded === wantQr, `${decoded} vs ${wantQr}`);

  // ── slip-email: the admin's manual order (online) and Resend Confirmation ───
  const ctx = await newAdminContext(browser, { phone: false, appUrl: h.appUrl });
  const prints = await watchPrints(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const manualEmail = "test.slip.manual@example.com";
  const made = await ctx.request.post("/api/admin/orders", {
    data: {
      order_type: "online", customer_name: "Test Slip Manual", customer_email: manualEmail, inbound_method: "self_ship",
      street1: "1 Test St", city: "Philadelphia", state: "PA", zip: "19103", restoration_tier: "premium",
      cards: [{ card_name: "Test Slip Card A", tier: "premium" }, { card_name: "Test Slip Card A", tier: "premium" }, { card_name: "Test Slip Prep Card", tier: "prep" }],
    },
  });
  const madeBody = await made.json().catch(() => ({}));
  check("slip-email: the manual online order is made", made.status() === 200 && madeBody.orderNumber, `HTTP ${made.status()} ${JSON.stringify(madeBody).slice(0, 200)}`);
  const checkMail = async (what, to, subject, number) => {
    const mail = await until(async () => mailsTo((await dump()).emails, to).find((m) => subject.test(m.subject ?? "")), 15_000);
    if (!check(`${what}: sent`, mail, mail?.subject)) return;
    const html = mail.html ?? "";
    const href = /href="([^"]*\/packing-slip\?token=[^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, "&");
    check(`${what}: the line and the "Print your packing slip" button with the signed link`, html.includes(UI.slipLine) && html.includes(`>${UI.slipButton}</a>`) && href?.endsWith(`/api/orders/${number}/packing-slip?token=${token(number)}`), href);
    const att = (mail.attachments ?? []).find((a) => a.filename === `packing-slip-${number}.pdf`);
    const doc = att ? await PDFDocument.load(Buffer.from(att.content, "base64")).catch(() => null) : null;
    check(`${what}: packing-slip-${number}.pdf attached (one page)`, doc?.getPageCount() === 1, (mail.attachments ?? []).map((a) => a.filename).join(", "));
    return { mail, doc, att };
  };
  if (madeBody.orderNumber) {
    const got = await checkMail("slip-email (manual order)", manualEmail, new RegExp(`Order Confirmed — .* #${madeBody.orderNumber}$`), madeBody.orderNumber);
    if (got?.att) {
      fs.writeFileSync(path.join(OUT, "slip-email-manual.pdf"), Buffer.from(got.att.content, "base64"));
      check("slip-email (manual order): the email's words are kept", ["📬 Ship Your Cards To Us", "on the inside", "View Your Order Status →"].every((w) => got.mail.html.includes(w)));
    }
  }
  const dropEmail = "test.slip.dropoff@example.com";
  const drop = await ctx.request.post("/api/admin/orders", { data: { order_type: "dropoff", customer_name: "Test Slip Dropoff", customer_email: dropEmail, restoration_tier: "premium", cards: [{ card_name: "Test Slip Drop Card", tier: "premium" }] } });
  const dropMail = drop.status() === 200 ? await until(async () => mailsTo((await dump()).emails, dropEmail)[0], 15_000) : null;
  check("slip-email (drop-off): its confirmation has no packing slip", dropMail && !(dropMail.html ?? "").includes(UI.slipLine) && !(dropMail.attachments ?? []).length, dropMail?.subject ?? `HTTP ${drop.status()}`);
  const resent = await ctx.request.post("/api/admin/orders/resend-confirmations", { data: { orderIds: [AWAIT] } });
  check("slip-email (Resend Confirmation): sent", resent.status() === 200 && (await resent.json()).sent === 1);
  await checkMail("slip-email (Resend Confirmation)", AWAIT_EMAIL, new RegExp(`^Order Confirmed — .* #${AWAIT_NUM}$`), AWAIT_NUM);

  // ── slip-scan: the QR opens the landing; one tap receives and prints ───────
  const before = state(await dump(), AWAIT, AWAIT_EMAIL);
  const postsAt = Date.now();
  await page.goto(decoded ?? `/Q/${AWAIT_NUM}`, { waitUntil: "load", timeout: 240_000 });
  const landed = await until(async () => /\/admin\/receiving\/open\/CD-2610$/.test(new URL(page.url()).pathname) || null, 30_000);
  check("slip-scan: the QR link opens the order's scan landing", landed, page.url());
  const btn = page.getByRole("button", { name: UI.receive });
  const seen = await btn.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  check("slip-scan: an Awaiting Cards order's landing shows ONE big \"Cards arrived: receive and print bag label\"", seen && (await btn.count()) === 1);
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: path.join(OUT, "slip-scan-landing-desktop.png") });
  check("slip-scan: opening it changed nothing (status, bags, cards, events, emails; no POST)", JSON.stringify(state(await dump(), AWAIT, AWAIT_EMAIL)) === JSON.stringify(before) && !prints.posts.some((p) => p.at >= postsAt),
    JSON.stringify(state(await dump(), AWAIT, AWAIT_EMAIL)));
  const pageText = flat(await page.locator("main").innerText().catch(() => page.locator("body").innerText()));
  check("slip-scan: the button says what the tap does", pageText.includes("The order moves to Cards Received and the customer gets the usual cards-received email."));

  if (seen) {
    const t0 = Date.now();
    const posted = page.waitForResponse((r) => r.url().includes("/prepare-labels") && r.request().method() === "POST", { timeout: 120_000 });
    await btn.click();
    const res = await posted.catch(() => null);
    const body = res ? await res.json().catch(() => null) : null;
    const sentBody = res ? JSON.parse(res.request().postData() ?? "{}") : null;
    check("slip-scan: ONE tap POSTs prepare-labels { confirmReceive: true } -> 200", res?.status() === 200 && sentBody?.confirmReceive === true && sentBody?.allowUnpaid === undefined, `${res?.status()} ${JSON.stringify(sentBody)} ${JSON.stringify(body).slice(0, 200)}`);
    const printed = await until(async () => labelGets(prints, t0).length || prints.pages.some((p) => p.at >= t0 && /labels\/order\//.test(p.page.url())) ? true : null, 30_000);
    const gets = labelGets(prints, t0);
    check("slip-scan: the same tap prints: the bag label PDF opens in the tab the tap opened (no second tap)", printed, gets.map((g) => g.url.replace(/^https?:\/\/[^/]+/, "")).join(", "));
    if (gets[0]) {
      const pdf = await ctx.request.get(gets[0].url);
      const doc = await PDFDocument.load(await pdf.body()).catch(() => null);
      check("slip-scan: the label PDF has one page per bag (1)", doc?.getPageCount() === 1, `${doc?.getPageCount()}`);
    }
    const panelText = flat(await page.getByRole("status").filter({ hasText: "Cards received" }).first().innerText({ timeout: 30_000 }).catch(() => ""));
    check("slip-scan: the page says what happened", panelText.includes("Cards received") && panelText.includes("The bag label opened in a new tab: print it from there.") && /emailed|cards-received email/.test(panelText), panelText);
    await page.screenshot({ path: path.join(OUT, "slip-scan-received-desktop.png") });
    const d = await dump();
    const after = state(d, AWAIT, AWAIT_EMAIL);
    check("slip-scan: the order is Cards Received, all 3 cards in bag CD-2610-S", after.status === "received" && JSON.stringify(after.bags) === JSON.stringify(["CD-2610-S"]) && after.received === 3, JSON.stringify(after));
    check("slip-scan: the customer got exactly one email (cards received)", after.emails === before.emails + 1, mailsTo(d.emails, AWAIT_EMAIL).slice(-1)[0]?.subject);
    const stamped = await until(async () => bagsOf(await tables(), AWAIT).every((b) => b.label_printed_at) || null, 15_000);
    check("slip-scan: the bag is stamped as labelled", stamped);

    // Opened again (a second scan): the order is in the shop now, so "Print baggy label"
    const before2 = state(await dump(), AWAIT, AWAIT_EMAIL);
    await page.goto(`/admin/receiving/open/${AWAIT_NUM}`, { waitUntil: "load", timeout: 120_000 });
    const again = page.getByRole("button", { name: UI.printBaggy });
    const againSeen = await again.waitFor({ timeout: 60_000 }).then(() => true, () => false);
    check("slip-scan: scanned again after receiving: the primary action is \"Print baggy label\" (no receive button)", againSeen && (await page.getByRole("button", { name: UI.receive }).count()) === 0);
    await page.screenshot({ path: path.join(OUT, "slip-scan-received-again-desktop.png") });
    if (againSeen) {
      const t1 = Date.now();
      await again.click();
      const reprinted = await until(async () => labelGets(prints, t1).length || null, 30_000);
      check("slip-scan: \"Print baggy label\" prints in one tap", reprinted);
      await page.waitForTimeout(1_500);
      check("slip-scan: reprinting changed nothing (status, bags, events, emails) and POSTed nothing", JSON.stringify(state(await dump(), AWAIT, AWAIT_EMAIL)) === JSON.stringify(before2) && !prints.posts.some((p) => p.at >= t1),
        JSON.stringify(state(await dump(), AWAIT, AWAIT_EMAIL)));
    }
    // The customer's page no longer offers the slip once the cards are in
    await cp.goto(`/orders/${AWAIT_NUM}?email=${encodeURIComponent(AWAIT_EMAIL)}`, { waitUntil: "load", timeout: 120_000 });
    await cp.getByRole("heading", { name: "Your Cards (3)" }).waitFor({ timeout: 60_000 }).catch(() => {});
    check("slip-customer: after the cards arrived, the order page shows no slip panel", (await cp.getByRole("region", { name: "Your Packing Slip" }).count()) === 0);
  }
  check("slip-scan: no browser errors on the landing", errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
  await anon.close();

  // ── slip-phone: an unpaid order at 390 px ─────────────────────────────────
  const phone = await newAdminContext(browser, { phone: true, appUrl: h.appUrl });
  const pprints = await watchPrints(phone);
  const pp = await phone.newPage();
  const perrors = [];
  pp.on("pageerror", (e) => perrors.push(e.message));
  const ubefore = state(await dump(), UNPAID, UNPAID_EMAIL);
  await pp.goto(`/Q/${UNPAID_NUM}`, { waitUntil: "load", timeout: 240_000 });
  const pbtn = pp.getByRole("button", { name: UI.receive });
  const pseen = await pbtn.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  check("slip-phone: the landing opens from the QR link on a phone", pseen, pp.url());
  if (pseen) {
    const box = await pbtn.boundingBox();
    const vh = pp.viewportSize()?.height ?? 664;
    check("slip-phone: the button is on the first screen (390 wide)", box && box.y >= 0 && box.y + box.height <= vh, JSON.stringify(box));
    const over = await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check("slip-phone: no sideways scroll", over <= 1, `${over}px`);
    check("slip-phone: an unpaid order asks the Receive button's question first", flat(await pp.locator("body").innerText()).includes(UI.unpaidConfirm));
    await pp.screenshot({ path: path.join(OUT, "slip-phone-landing-unpaid-390.png") });
    const tp = Date.now();
    await pbtn.click();
    await pp.getByText(UI.unpaidMissing).waitFor({ timeout: 10_000 }).catch(() => {});
    await pp.waitForTimeout(800);
    check("slip-phone: a tap without the tick asks for it and sends nothing", (await pp.getByText(UI.unpaidMissing).count()) === 1 && !pprints.posts.some((p) => p.at >= tp) && JSON.stringify(state(await dump(), UNPAID, UNPAID_EMAIL)) === JSON.stringify(ubefore));
    await pp.getByLabel(UI.unpaidTick).check();
    const posted = pp.waitForResponse((r) => r.url().includes("/prepare-labels") && r.request().method() === "POST", { timeout: 120_000 });
    await pbtn.click();
    const res = await posted.catch(() => null);
    const sentBody = res ? JSON.parse(res.request().postData() ?? "{}") : null;
    check("slip-phone: ticked, one tap receives it (confirmReceive + allowUnpaid) -> 200", res?.status() === 200 && sentBody?.confirmReceive === true && sentBody?.allowUnpaid === true, `${res?.status()} ${JSON.stringify(sentBody)}`);
    const printed = await until(async () => labelGets(pprints, tp).length || null, 30_000);
    check("slip-phone: and prints the bag label", printed);
    await pp.getByRole("status").filter({ hasText: "Cards received" }).first().waitFor({ timeout: 30_000 }).catch(() => {});
    await pp.screenshot({ path: path.join(OUT, "slip-phone-received-390.png") });
    const uafter = state(await dump(), UNPAID, UNPAID_EMAIL);
    check("slip-phone: the unpaid order is received into its Silver bag", uafter.status === "received" && JSON.stringify(uafter.bags) === JSON.stringify([`${UNPAID_NUM}-S`]), JSON.stringify(uafter));
  }
  check("slip-phone: no browser errors", perrors.length === 0, perrors.slice(0, 3).join(" | "));
  // The customer's panel at 390
  const cphone = await browser.newContext({ ...loadPlaywright().devices["iPhone 13"], deviceScaleFactor: 1, baseURL: h.appUrl, ignoreHTTPSErrors: true });
  const cpp = await cphone.newPage();
  await insertRows("orders", [{ ...base, id: "0f5110aa-0000-4000-8000-000000000002", order_number: "CD-2996", customer_name: "Test Slip Phone", customer_email: "test.slip.phone@example.com" }]);
  await cpp.goto(`/orders/CD-2996?email=${encodeURIComponent("test.slip.phone@example.com")}`, { waitUntil: "load", timeout: 120_000 });
  const cpanel = cpp.getByRole("region", { name: "Your Packing Slip" });
  if (await cpanel.waitFor({ timeout: 60_000 }).then(() => true, () => false)) {
    await cpanel.scrollIntoViewIfNeeded();
    await cpanel.screenshot({ path: path.join(OUT, "slip-customer-panel-390.png") });
    const over = await cpp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check("slip-customer: the panel at 390 px, no sideways scroll", over <= 1, `${over}px`);
  } else check("slip-customer: the panel at 390 px", false, "not shown");
  await cphone.close();
  await phone.close();

  const serverErrors = serverErrorsSince(logFrom).errors.filter((e) => !/Shippo|shippo|goshippo|401/.test(e));
  check("slip: no server errors", serverErrors.length === 0, serverErrors.slice(0, 3).join(" | "));
} finally {
  await browser?.close();
  await h.stop();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
