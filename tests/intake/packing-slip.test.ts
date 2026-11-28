/**
 * The customer's packing slip (lib/packing-slip): the signed link's token,
 * the card list, the one-page layout on letter and 4 x 6 (everything on the
 * page, nothing overlapping, the QR big and holding the order's QR link),
 * the PDF the route sends, the email block, and the send that falls back to
 * the link when Resend refuses the attachment. Writes sample PDFs to
 * tests/intake/out/ (git-ignored).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { qrMatrix } from "@/lib/intake/labels/qr";
import { codeKind, normalizeCode } from "@/lib/intake/codes";
import {
  SLIP_PAGES, SLIP_QR_SIDE, SLIP_TEXT, isSlipSize, layoutPackingSlip, planPackingSlip, slipCardsText, slipFileName, slipLines, slipMoreText, slipQrData,
  type PackingSlip, type SlipSize,
} from "@/lib/packing-slip/layout";
import { SLIP_ATTACHED_TEXT, SLIP_BUTTON_TEXT, SLIP_EMAIL_LINE, slipEmailBlock } from "@/lib/packing-slip/email-html";
import { packingSlipPath, packingSlipToken, packingSlipUrl, verifyPackingSlipToken } from "@/lib/packing-slip/token";
import { packingSlipPdf, sendWithSlip, withoutSlipAttachment, type SlipForEmail } from "@/lib/packing-slip/server";
import type { LabelQr, LabelText } from "@/lib/intake/labels/types";
import {
  PRINT_BAGGY_TEXT, RECEIVE_AND_PRINT_TEXT, bagLabelsText, doneTitle, needsUnpaidConfirm, printRoute, printedText, receivePrintMode,
} from "@/lib/packing-slip/receive-print";
import { receiveActionMode } from "@/app/admin/receiving/open/[code]/_lib/view";

delete process.env.NEXT_PUBLIC_APP_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
delete process.env.PACKING_SLIP_SECRET;

const OUT = path.resolve("tests/intake/out");
mkdirSync(OUT, { recursive: true });

const slip = (over: Partial<PackingSlip> = {}): PackingSlip => ({
  shopName: "The Card Doc",
  orderNumber: "CD-2549",
  customerName: "Jordan Reyes",
  qrData: slipQrData("CD-2549"),
  lines: [
    { name: "Charizard", count: 2, tierName: "Gold" },
    { name: "Blastoise", count: 1, tierName: "Gold" },
    { name: "Michael Jordan 1986 Fleer Rookie", count: 1, tierName: "Platinum" },
  ],
  cardCount: 4,
  ...over,
});

const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Test Card Number ${i + 1}`, count: 1 + (i % 3 === 0 ? 1 : 0), tierName: i % 2 ? "Silver" : "Gold" }));

// ── The token ───────────────────────────────────────────────────────────────

test("the token: 32 url-safe characters, stable, per order, per secret; any case of the order number", () => {
  const a = packingSlipToken("CD-2549", "secret-a")!;
  assert.match(a, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(packingSlipToken("CD-2549", "secret-a"), a, "stable");
  assert.equal(packingSlipToken(" cd-2549 ", "secret-a"), a, "trimmed, any case");
  assert.notEqual(packingSlipToken("CD-2550", "secret-a"), a, "another order");
  assert.notEqual(packingSlipToken("CD-2549", "secret-b"), a, "another secret");
  assert.equal(packingSlipToken("CD-2549", null), null, "no secret: no token");
  assert.equal(packingSlipToken("  ", "secret-a"), null, "no order number");
});

test("verify: only that order's token opens it; anything else is refused", () => {
  const t = packingSlipToken("CD-2549", "secret-a")!;
  assert.equal(verifyPackingSlipToken("CD-2549", t, "secret-a"), true);
  assert.equal(verifyPackingSlipToken("cd-2549", t, "secret-a"), true);
  assert.equal(verifyPackingSlipToken("CD-2550", t, "secret-a"), false, "another order's token");
  assert.equal(verifyPackingSlipToken("CD-2549", t, "secret-b"), false, "another secret");
  for (const bad of [null, undefined, "", t.slice(1), `${t}x`, t.replace(/.$/, "!"), "a".repeat(32), " ".repeat(32)]) {
    assert.equal(verifyPackingSlipToken("CD-2549", bad, "secret-a"), false, `token ${JSON.stringify(bad)}`);
  }
  assert.equal(verifyPackingSlipToken("CD-2549", t, null), false, "no secret: nothing opens");
});

test("the link: /api/orders/<number>/packing-slip?token=…, with the server's secret (the service key unless PACKING_SLIP_SECRET)", () => {
  const t = packingSlipToken("CD-2549", "service-role-test-key");
  assert.equal(packingSlipPath("CD-2549"), `/api/orders/CD-2549/packing-slip?token=${t}`);
  assert.equal(packingSlipPath("CD-2549", { size: "4x6" }), `/api/orders/CD-2549/packing-slip?token=${t}&size=4x6`);
  assert.equal(packingSlipUrl("CD-2549"), `https://thecarddoc1.com/api/orders/CD-2549/packing-slip?token=${t}`);
  assert.equal(packingSlipPath("CD-2549", { secret: null }), null);
  process.env.PACKING_SLIP_SECRET = "own-secret";
  try {
    assert.equal(packingSlipPath("CD-2549"), `/api/orders/CD-2549/packing-slip?token=${packingSlipToken("CD-2549", "own-secret")}`);
    assert.equal(verifyPackingSlipToken("CD-2549", t), false, "the service key's token no longer opens it");
  } finally {
    delete process.env.PACKING_SLIP_SECRET;
  }
});

// ── The slip's data ─────────────────────────────────────────────────────────

test("the QR holds the order code's QR link (upper case, what /q and the Scan page read); none for a bare number", () => {
  assert.equal(slipQrData("CD-2549"), "HTTPS://THECARDDOC1.COM/Q/CD-2549");
  assert.equal(slipQrData("cd-2549"), "HTTPS://THECARDDOC1.COM/Q/CD-2549");
  const code = normalizeCode(slipQrData("CD-2549"));
  assert.equal(code, "CD-2549", "the scanner's read normalizes to the order code");
  assert.equal(codeKind(code), "order");
  assert.equal(slipQrData("1209"), null, "an old numeric order number is never a code");
});

test("card lines: same name and tier counted once, card's tier else the order's, refunded cards left out", () => {
  const lines = slipLines([
    { card_name: "Charizard", tier: null },
    { card_name: " charizard ", tier: null },
    { card_name: "Charizard", tier: "ultra_premium" },
    { card_name: "Blastoise", tier: "prep_standard" },
    { card_name: "Venusaur", tier: null, status: "refunded" },
    { card_name: "", tier: null },
  ], "premium", { premium: "Gold Restoration" });
  assert.deepEqual(lines, [
    { name: "Charizard", count: 2, tierName: "Gold Restoration" },
    { name: "Charizard", count: 1, tierName: "Platinum" },
    { name: "Blastoise", count: 1, tierName: "Prep" },
    { name: "Card", count: 1, tierName: "Gold Restoration" },
  ]);
  assert.deepEqual(slipLines([{ card_name: "Mew", tier: null }], null), [{ name: "Mew", count: 1, tierName: null }]);
  assert.equal(slipCardsText(1), "1 card");
  assert.equal(slipCardsText(3), "3 cards");
  assert.equal(slipMoreText(8), "+ 8 more cards on this order");
  assert.equal(slipMoreText(1), "+ 1 more card on this order");
  assert.equal(slipFileName("CD-2549"), "packing-slip-CD-2549.pdf");
  assert.equal(slipFileName("a/b c"), "packing-slip-a-b-c.pdf");
  assert.equal(isSlipSize("4x6"), true);
  assert.equal(isSlipSize("a4"), false);
});

// ── The layout ──────────────────────────────────────────────────────────────

const texts = (p: ReturnType<typeof layoutPackingSlip>) => p.elements.filter((e): e is LabelText => e.kind === "text");
const qrs = (p: ReturnType<typeof layoutPackingSlip>) => p.elements.filter((e): e is LabelQr => e.kind === "qr");

function checkPlan(size: SlipSize, s: PackingSlip) {
  const plan = planPackingSlip(s, size);
  const { width, height } = SLIP_PAGES[size];
  assert.equal(plan.page.width, width);
  assert.equal(plan.page.height, height);
  // Every box on the page, inside the margins
  for (const b of plan.boxes) {
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= width + 0.01 && b.y + b.h <= height + 0.01, `${size}: "${b.text ?? b.kind}" off the page (${JSON.stringify(b)})`);
  }
  // No text over another text or over the QR (the band's white text is inside the band)
  const solid = plan.boxes.filter((b) => b.kind !== "band");
  for (let i = 0; i < solid.length; i++) {
    for (let j = i + 1; j < solid.length; j++) {
      const a = solid[i];
      const b = solid[j];
      const overlap = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      assert.ok(!overlap, `${size}: "${a.text ?? a.kind}" overlaps "${b.text ?? b.kind}"`);
    }
  }
  return plan;
}

test("letter: band, order number huge, name, count, a 3 in QR with the order's QR link, every card line", () => {
  const s = slip();
  const plan = checkPlan("letter", s);
  const words = texts(plan.page).map((t) => t.text);
  for (const w of ["The Card Doc", SLIP_TEXT.title, SLIP_TEXT.inside, "ORDER", "CD-2549", "Jordan Reyes", "4 cards", "Charizard", "× 2", "Gold", "Platinum", `CARDS ON THIS ORDER (4)`]) {
    assert.ok(words.includes(w), `"${w}" not on the slip (${words.join(" | ")})`);
  }
  const qr = qrs(plan.page);
  assert.equal(qr.length, 1);
  assert.equal(qr[0].data, "HTTPS://THECARDDOC1.COM/Q/CD-2549");
  assert.equal(qr[0].size, SLIP_QR_SIDE.letter);
  assert.ok(qr[0].size >= 3 * 72, "QR at least 3 in on letter");
  // Module size on letter shrunk onto a 4 x 6 (fit to page: 4 / 8.5): still over 0.3 mm a module
  const modules = qrMatrix(qr[0].data).size;
  assert.ok(((qr[0].size * (4 / 8.5)) / modules / 72) * 25.4 > 0.3, "modules big enough even shrunk to 4 x 6");
  const number = texts(plan.page).find((t) => t.text === "CD-2549")!;
  assert.ok(number.size >= 72, `order number ${number.size} pt (at least 1 in)`);
  assert.equal(plan.shownLines, 3);
  assert.equal(plan.hiddenCards, 0);
  // The band's words are white on the black band
  const band = texts(plan.page).find((t) => t.text === SLIP_TEXT.inside)!;
  assert.equal(band.color, "paper");
});

test("4x6: one column, the QR 2 in and centered, the name and count on one line", () => {
  const plan = checkPlan("4x6", slip());
  const qr = qrs(plan.page)[0];
  assert.equal(qr.size, SLIP_QR_SIDE["4x6"]);
  assert.ok(Math.abs(qr.x + qr.size / 2 - 144) < 0.5, "centered");
  const words = texts(plan.page).map((t) => t.text);
  assert.ok(words.includes("Jordan Reyes · 4 cards"), words.join(" | "));
  assert.ok(words.includes(SLIP_TEXT.inside));
  assert.ok(plan.orderNumberSize >= 48, `order number ${plan.orderNumberSize} pt`);
  assert.equal(plan.shownLines, 3);
});

test("a long list: lines that don't fit become one '+ N more cards' line, never a second page", () => {
  for (const size of ["letter", "4x6"] as SlipSize[]) {
    const lines = many(60);
    const total = lines.reduce((n, l) => n + l.count, 0);
    const plan = checkPlan(size, slip({ lines, cardCount: total }));
    assert.ok(plan.shownLines > 0 && plan.shownLines < 60, `${size}: ${plan.shownLines} lines shown`);
    const hidden = lines.slice(plan.shownLines).reduce((n, l) => n + l.count, 0);
    assert.equal(plan.hiddenCards, hidden);
    assert.ok(texts(plan.page).some((t) => t.text === slipMoreText(hidden)), `${size}: no "+N more"`);
  }
  // Exactly as many as fit: no "+ more" line
  const fits = planPackingSlip(slip({ lines: many(60) }), "letter").shownLines + 1;
  const exact = planPackingSlip(slip({ lines: many(fits) }), "letter");
  assert.equal(exact.shownLines, fits);
  assert.equal(exact.hiddenCards, 0);
});

test("long names and odd text: cut to fit, emoji and other scripts never break it; no QR for a bare number", () => {
  const long = slip({
    customerName: "Maximilian Alexander Bartholomew-Featherstonehaugh III 🃏",
    orderNumber: "CD-1234567",
    qrData: slipQrData("CD-1234567"),
    lines: [{ name: "Pikachu Illustrator Promo CoroCoro Comic 1998 Japanese Super Long Card Name ✨ ピカチュウ", count: 12, tierName: "Diamond" }],
    cardCount: 12,
  });
  for (const size of ["letter", "4x6"] as SlipSize[]) {
    const plan = checkPlan(size, long);
    assert.ok(!texts(plan.page).some((t) => /🃏|✨/.test(t.text)), "emoji left out");
  }
  const bare = checkPlan("letter", slip({ orderNumber: "1209", qrData: slipQrData("1209") }));
  assert.equal(qrs(bare.page).length, 0);
  assert.ok(texts(bare.page).some((t) => t.text === "1209"));
});

test("the PDF: one page, letter 612 x 792 (4x6: 288 x 432), not forced to actual size", async () => {
  for (const [size, w, h] of [["letter", 612, 792], ["4x6", 288, 432]] as const) {
    const bytes = await packingSlipPdf(slip({ lines: many(8), cardCount: 11 }), size);
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), 1);
    const { width, height } = doc.getPage(0).getSize();
    assert.deepEqual([Math.round(width), Math.round(height)], [w, h]);
    assert.equal(doc.getTitle(), "Packing slip CD-2549");
    assert.ok(!doc.catalog.getViewerPreferences()?.getPrintScaling?.(), "no PrintScaling None (a 4 x 6 printer may fit it)");
    writeFileSync(path.join(OUT, `packing-slip-${size}.pdf`), bytes);
  }
  writeFileSync(path.join(OUT, "packing-slip-long.pdf"), await packingSlipPdf(slip({ lines: many(40), cardCount: 54 }), "letter"));
});

// ── Emails ──────────────────────────────────────────────────────────────────

test("the email block: the one line and the button with the signed link (escaped); attached-only and empty cases", () => {
  const link = "https://thecarddoc1.com/api/orders/CD-2549/packing-slip?token=abc&size=4x6";
  const html = slipEmailBlock(link, true);
  assert.ok(html.includes(SLIP_EMAIL_LINE));
  assert.equal(SLIP_EMAIL_LINE, "Print this and put it inside your package so we can check your cards in fast.");
  assert.ok(html.includes(`>${SLIP_BUTTON_TEXT}</a>`));
  assert.equal(SLIP_BUTTON_TEXT, "Print your packing slip");
  assert.ok(html.includes('href="https://thecarddoc1.com/api/orders/CD-2549/packing-slip?token=abc&amp;size=4x6"'));
  assert.equal(slipEmailBlock(link, false), html, "the link's block doesn't depend on the attachment");
  assert.ok(slipEmailBlock(null, true).includes(SLIP_ATTACHED_TEXT));
  assert.ok(!slipEmailBlock(null, true).includes("<a "));
  assert.equal(slipEmailBlock(null, false), "");
});

const SLIP: SlipForEmail = {
  html: "<div data-packing-slip>slip + attached</div>",
  htmlWithout: "<div data-packing-slip>slip link only</div>",
  attachment: { filename: "packing-slip-CD-2549.pdf", content: "JVBERi0=" },
};
const payload = () => ({
  from: "x@example.com", to: "pat@example.com", subject: "s",
  html: `<p>before</p>${SLIP.html}<p>after</p>`,
  attachments: [{ filename: "terms.pdf", content: "VEVSTVM=" }, SLIP.attachment!],
});

test("send: with the slip when Resend takes it; refused, once more without the slip's PDF (other attachments kept)", async () => {
  const sent: ReturnType<typeof payload>[] = [];
  const ok = await sendWithSlip(async (p) => { sent.push(p); return null; }, payload(), SLIP);
  assert.deepEqual(ok, { error: null, slipAttached: true });
  assert.equal(sent.length, 1);

  sent.length = 0;
  const refusedOnce = await sendWithSlip(async (p) => { sent.push(p); return sent.length === 1 ? "attachment too large" : null; }, payload(), SLIP);
  assert.deepEqual(refusedOnce, { error: null, slipAttached: false });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].attachments.map((a) => a.filename), ["terms.pdf"], "only the slip's PDF dropped");
  assert.ok(sent[1].html.includes("slip link only") && !sent[1].html.includes("slip + attached"));
  assert.ok(sent[1].html.startsWith("<p>before</p>") && sent[1].html.endsWith("<p>after</p>"), "the rest of the email unchanged");

  sent.length = 0;
  const refused = await sendWithSlip(async (p) => { sent.push(p); return "invalid recipient"; }, payload(), SLIP);
  assert.deepEqual(refused, { error: "invalid recipient", slipAttached: false });
  assert.equal(sent.length, 2);

  sent.length = 0;
  const noSlip = { ...SLIP, attachment: null };
  const plain = await sendWithSlip(async (p) => { sent.push(p); return "down"; }, { ...payload(), attachments: [] }, noSlip);
  assert.deepEqual(plain, { error: "down", slipAttached: false });
  assert.equal(sent.length, 1, "no slip attached: no second try");

  const only = withoutSlipAttachment({ html: SLIP.html, attachments: [SLIP.attachment!] }, SLIP);
  assert.equal(only.attachments, undefined, "no attachments left: the key is gone");
});

// ── Scanning it: the one tap's rules (lib/packing-slip/receive-print.ts, the scan landing) ──

test("the button: Awaiting Cards receives, an order in the shop prints, anything else has none", () => {
  assert.equal(receivePrintMode("awaiting_cards", "paid"), "receive");
  assert.equal(receivePrintMode("awaiting_cards", "pending"), "receive");
  assert.equal(receivePrintMode("awaiting_cards", "refunded"), "none", "a refunded order is never received");
  for (const s of ["received", "in_progress", "completed", "shipped_back", "delivered"]) assert.equal(receivePrintMode(s, "paid"), "print", s);
  for (const s of ["awaiting_payment", "cancelled", null, undefined, ""]) assert.equal(receivePrintMode(s, "paid"), "none", String(s));
  assert.equal(needsUnpaidConfirm("receive", "pending"), true);
  assert.equal(needsUnpaidConfirm("receive", null), true);
  assert.equal(needsUnpaidConfirm("receive", "paid"), false);
  assert.equal(needsUnpaidConfirm("print", "pending"), false, "printing never receives");
  assert.equal(RECEIVE_AND_PRINT_TEXT, "Cards arrived: receive and print bag label");
  assert.equal(PRINT_BAGGY_TEXT, "Print baggy label");
});

test("the scan landing's top action: receive for any Awaiting Cards code; Print baggy label only for an order code being worked", () => {
  assert.equal(receiveActionMode("order", "awaiting_cards", "paid"), "receive");
  assert.equal(receiveActionMode("bag", "awaiting_cards", "paid"), "receive");
  assert.equal(receiveActionMode("order", "received", "paid"), "print");
  assert.equal(receiveActionMode("order", "in_progress", "paid"), "print");
  assert.equal(receiveActionMode("bag", "received", "paid"), "none", "a bag label scanned: the page as before");
  for (const s of ["completed", "shipped_back", "delivered", "cancelled", "awaiting_payment"]) assert.equal(receiveActionMode("order", s, "paid"), "none", s);
});

test("printing in the same tap: a new tab on a computer, QZ Tray when connected, the share sheet on a phone, the Katasymbol's own button", () => {
  assert.equal(printRoute({ printer: "pdf", share: false, qz: false }), "tab");
  assert.equal(printRoute({ printer: "pdf", share: false, qz: true }), "qz");
  assert.equal(printRoute({ printer: "pdf", share: true, qz: false }), "share");
  assert.equal(printRoute({ printer: "katasymbol", share: true, qz: true }), "tap");
  assert.equal(bagLabelsText(1), "bag label");
  assert.equal(bagLabelsText(2), "2 bag labels");
  assert.equal(printedText("tab", 1), "The bag label opened in a new tab: print it from there.");
  assert.equal(printedText("tab", 2), "The 2 bag labels opened in a new tab: print them from there.");
  assert.equal(printedText("qz", 1), "Sent the bag label to the printer.");
  assert.equal(printedText("tap", 2), "Tap Print to print the 2 bag labels.");
  assert.equal(doneTitle("receive", true, 1), "Cards received");
  assert.equal(doneTitle("receive", false, 1), "Already received");
  assert.equal(doneTitle("print", false, 2), "Bag labels ready");
});
