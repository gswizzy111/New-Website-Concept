import { codeKind, effectiveTier, normalizeCode, qrUrl, tierDisplayName } from "@/lib/intake/codes";
import { text } from "@/lib/intake/labels/layout";
import { baselineIn, fitLine, printable, textWidth, truncate, wrapLines } from "@/lib/intake/labels/text";
import { FONT_METRICS } from "@/lib/intake/labels/fonts/metrics";
import type { FontRole, LabelElement, LabelPage } from "@/lib/intake/labels/types";

/**
 * The customer's packing slip (owner, Nov 28 2026): printed at home and put
 * inside the package, so when it ARRIVES staff scan its QR (the Eyoyo
 * scanner on the Scan page, or a phone's camera) and the order's scan
 * landing opens with one tap to receive the cards and print the bag labels.
 *
 * Pure (safe in tests and client code): the slip's words and data, and its
 * one page laid out with the bag labels' engine (lib/intake/labels: same
 * fonts, metrics and black-only elements), drawn by lib/packing-slip/pdf.ts.
 *
 *   letter (8.5 x 11 in): shop name and PACKING SLIP, a black band "Put this
 *     slip inside your package", the order number huge with the customer's
 *     name and card count beside a 3 in QR, then the cards ("Charizard × 2 ·
 *     Gold"), "+N more" when they don't fit.
 *   4x6 (a label printer): the same, one column, the QR 2 in and centered.
 *
 * Everything is large enough that the letter page printed "fit to page" on a
 * 4 x 6 label still scans (QR 1.4 in) and reads (order number about 45 pt).
 * The QR holds the order's own QR link (lib/intake/codes.ts qrUrl: HTTPS://
 * <SITE>/Q/CD-2549, upper case), which the Scan page and /q already read.
 */

export type SlipSize = "letter" | "4x6";

/** The slip's words, in one place (the e2e and the customer page use them too). */
export const SLIP_TEXT = {
  title: "PACKING SLIP",
  inside: "Put this slip inside your package",
  orderLabel: "ORDER",
  qrCaption: "We scan this when your package arrives",
  cardsHeading: "Cards on this order",
} as const;

/** One line of the card list: the same name and tier counted once ("Charizard × 2 · Gold"). */
export type SlipLine = { name: string; count: number; tierName: string | null };

/** Everything the slip shows. */
export type PackingSlip = {
  shopName: string;
  orderNumber: string;
  customerName: string | null;
  /** What the QR holds (slipQrData); null when the order number isn't a code /q reads (very old numeric orders): no QR then. */
  qrData: string | null;
  lines: SlipLine[];
  /** Cards on the order (refunded ones left out). */
  cardCount: number;
};

/** The QR content: the order code's QR link, HTTPS://<SITE>/Q/CD-2549 (null for an order number /q can't read). */
export function slipQrData(orderNumber: string): string | null {
  const code = normalizeCode(orderNumber);
  return code && codeKind(code) === "order" ? qrUrl(code) : null;
}

/** "3 cards", "1 card". */
export function slipCardsText(n: number): string {
  return `${n} ${n === 1 ? "card" : "cards"}`;
}

/** The last line when the cards don't all fit: "+ 8 more cards on this order". */
export function slipMoreText(n: number): string {
  return `+ ${n} more ${n === 1 ? "card" : "cards"} on this order`;
}

/** A card as the slip reads it: its name, own tier, and whether it was refunded (left out). */
export type SlipCardRow = { card_name: string | null; tier: string | null; status?: string | null };

/**
 * The card list: refunded cards left out; the same name (any case and
 * spacing) and tier counted once, in the order the cards were added; the
 * tier is the card's own, else the order's (`orderTier`), named as the admin
 * names it (`tierNames`), null when neither has one.
 */
export function slipLines(cards: readonly SlipCardRow[], orderTier: string | null, tierNames?: Readonly<Record<string, string>>): SlipLine[] {
  const out = new Map<string, SlipLine>();
  for (const c of cards) {
    if (c.status === "refunded") continue;
    const name = String(c.card_name ?? "").replace(/\s+/g, " ").trim() || "Card";
    const tier = effectiveTier(c.tier, orderTier);
    const key = `${name.toLowerCase()}|${tier ?? ""}`;
    const line = out.get(key);
    if (line) line.count++;
    else out.set(key, { name, count: 1, tierName: tier ? tierDisplayName(tier, tierNames) : null });
  }
  return [...out.values()];
}

// ── Layout ──────────────────────────────────────────────────────────────────

/** Page sizes in points (72 per inch). */
export const SLIP_PAGES: Record<SlipSize, { width: number; height: number }> = {
  letter: { width: 612, height: 792 },
  "4x6": { width: 288, height: 432 },
};

/** The QR's side on each page (modules only; the page's white is the quiet zone). */
export const SLIP_QR_SIDE: Record<SlipSize, number> = { letter: 216, "4x6": 144 };

/** What the layout fitted, for tests and the route. */
export type SlipPlan = {
  page: LabelPage;
  size: SlipSize;
  orderNumberSize: number;
  /** Card lines printed; the rest are behind "+N more" (`hiddenCards` cards). */
  shownLines: number;
  hiddenCards: number;
  /** The ink every text (cap height to descender) and the QR take (x, y, w, h; y down), for overlap checks. */
  boxes: { kind: "text" | "qr" | "band"; x: number; y: number; w: number; h: number; text?: string }[];
};

type Spec = {
  margin: number;
  shop: number; title: number; titleTracking: number; ruleY: number; rule: number;
  bandTop: number; bandH: number; bandText: number; bandMin: number; radius: number;
  label: number; labelTracking: number; number: number; numberMin: number;
  name: number; nameLine: number; count: number;
  caption: number; gap: number;
  heading: number; headingTracking: number; row: number; rowH: number; tier: number;
};

const SPECS: Record<SlipSize, Spec> = {
  letter: {
    margin: 46, shop: 26, title: 11, titleTracking: 1.6, ruleY: 36, rule: 2,
    bandTop: 50, bandH: 62, bandText: 34, bandMin: 20, radius: 14,
    label: 12, labelTracking: 2, number: 104, numberMin: 36,
    name: 24, nameLine: 29, count: 15,
    caption: 10, gap: 28,
    heading: 12, headingTracking: 1.2, row: 14, rowH: 22, tier: 13,
  },
  "4x6": {
    margin: 14, shop: 16, title: 7, titleTracking: 1, ruleY: 22, rule: 1.5,
    bandTop: 30, bandH: 34, bandText: 19, bandMin: 11, radius: 9,
    label: 8, labelTracking: 1.5, number: 60, numberMin: 24,
    name: 13, nameLine: 16, count: 9,
    caption: 7.5, gap: 10,
    heading: 7.5, headingTracking: 0.8, row: 9, rowH: 12.5, tier: 8.5,
  },
};

/** How far ink reaches above the baseline (capitals, digits, ascenders) and below it (descenders), in points. */
const inkAbove = (font: FontRole, size: number) => (FONT_METRICS[font].capHeight / 1000) * size * 1.08;
const inkBelow = (font: FontRole, size: number) => (-FONT_METRICS[font].descent / 1000) * size * 0.85;

/** The slip laid out on one page of `size` (letter by default). Never more than one page: lines that don't fit become "+N more". */
export function planPackingSlip(slip: PackingSlip, size: SlipSize = "letter"): SlipPlan {
  const s = SPECS[size];
  const { width: W, height: H } = SLIP_PAGES[size];
  const M = s.margin;
  const CW = W - 2 * M;
  const els: LabelElement[] = [];
  const boxes: SlipPlan["boxes"] = [];
  /** A text whose baseline is `y`. */
  const putAt = (t: string, x: number, y: number, sz: number, font: FontRole, color: "ink" | "paper" = "ink", tracking = 0) => {
    const el = text(t, x, y, sz, font, color, tracking);
    els.push(el);
    boxes.push({ kind: "text", x, y: y - inkAbove(font, sz), w: el.width, h: inkAbove(font, sz) + inkBelow(font, sz), text: t });
    return el;
  };
  /** A text in a line box `lineHeight` × its size high that starts at `top`. */
  const put = (t: string, x: number, top: number, sz: number, font: FontRole, color: "ink" | "paper" = "ink", tracking = 0, lineHeight = 1.2) =>
    putAt(t, x, baselineIn(top, font, sz, lineHeight), sz, font, color, tracking);

  // Header: the shop's name, PACKING SLIP at the right, a rule
  const shop = fitLine(printable(slip.shopName || "The Card Doc", "display900"), "display900", s.shop, CW * 0.62, s.shop * 0.6);
  const shopBaseline = baselineIn(M, "display900", shop.size, 1);
  putAt(shop.text, M, shopBaseline, shop.size, "display900");
  const titleW = textWidth(SLIP_TEXT.title, "body800", s.title, s.titleTracking);
  putAt(SLIP_TEXT.title, M + CW - titleW, shopBaseline, s.title, "body800", "ink", s.titleTracking);
  els.push({ kind: "line", x1: M, y1: M + s.ruleY, x2: M + CW, y2: M + s.ruleY, width: s.rule, color: "ink" });

  // The band: "Put this slip inside your package", white on black
  const bandTop = M + s.bandTop;
  els.push({ kind: "rect", x: M, y: bandTop, w: CW, h: s.bandH, fill: "ink", radius: s.radius });
  boxes.push({ kind: "band", x: M, y: bandTop, w: CW, h: s.bandH });
  const band = fitLine(SLIP_TEXT.inside, "display900", s.bandText, CW - 2 * s.radius, s.bandMin);
  const bandX = M + (CW - textWidth(band.text, "display900", band.size)) / 2;
  els.push(text(band.text, bandX, baselineIn(bandTop, "display900", band.size, s.bandH / band.size), band.size, "display900", "paper"));

  const top = bandTop + s.bandH + s.gap;
  const qrSide = slip.qrData ? SLIP_QR_SIDE[size] : 0;
  const name = printable(slip.customerName, "body700");
  const count = slipCardsText(slip.cardCount);
  let blockBottom: number;
  let numberSize: number;

  if (size === "letter") {
    // Order number, name and count on the left; the QR on the right with its caption under it
    const leftW = qrSide ? CW - qrSide - 28 : CW;
    put(SLIP_TEXT.orderLabel, M, top, s.label, "body800", "ink", s.labelTracking, 1);
    const num = fitLine(printable(slip.orderNumber, "display900"), "display900", s.number, leftW, s.numberMin);
    numberSize = num.size;
    let y = top + s.label + 4;
    put(num.text, M, y, num.size, "display900", "ink", 0, 1);
    y += num.size * 1.02 + 10;
    if (name) {
      for (const line of wrapLines(name, "body700", s.name, leftW, 2)) {
        put(line, M, y, s.name, "body700", "ink", 0, s.nameLine / s.name);
        y += s.nameLine;
      }
    }
    put(count, M, y + 2, s.count, "body400", "ink", 0, 1.3);
    y += s.count * 1.3 + 2;
    let qrBottom = top;
    if (slip.qrData) {
      const qx = M + CW - qrSide;
      els.push({ kind: "qr", data: slip.qrData, x: qx, y: top, size: qrSide, alt: `QR code for order ${slip.orderNumber}` });
      boxes.push({ kind: "qr", x: qx, y: top, w: qrSide, h: qrSide });
      qrBottom = top + qrSide + 8;
      for (const line of wrapLines(SLIP_TEXT.qrCaption, "body700", s.caption, qrSide, 2)) {
        put(line, qx + (qrSide - textWidth(line, "body700", s.caption)) / 2, qrBottom, s.caption, "body700", "ink", 0, 1.3);
        qrBottom += s.caption * 1.3;
      }
    }
    blockBottom = Math.max(y, qrBottom);
  } else {
    // One column, centered: ORDER, the number, the name and count, then the QR and its caption
    const center = (t: string, font: FontRole, sz: number, tracking = 0) => M + (CW - textWidth(t, font, sz, tracking)) / 2;
    put(SLIP_TEXT.orderLabel, center(SLIP_TEXT.orderLabel, "body800", s.label, s.labelTracking), top, s.label, "body800", "ink", s.labelTracking, 1);
    const num = fitLine(printable(slip.orderNumber, "display900"), "display900", s.number, CW, s.numberMin);
    numberSize = num.size;
    let y = top + s.label + 2;
    put(num.text, center(num.text, "display900", num.size), y, num.size, "display900", "ink", 0, 1);
    y += num.size * 1.02 + 4;
    const who = [name, count].filter(Boolean).join(" · ");
    const fitted = fitLine(who, "body700", s.name, CW, s.name * 0.7);
    put(fitted.text, center(fitted.text, "body700", fitted.size), y, fitted.size, "body700", "ink", 0, s.nameLine / s.name);
    y += s.nameLine + 6;
    if (slip.qrData) {
      const qx = M + (CW - qrSide) / 2;
      els.push({ kind: "qr", data: slip.qrData, x: qx, y, size: qrSide, alt: `QR code for order ${slip.orderNumber}` });
      boxes.push({ kind: "qr", x: qx, y, w: qrSide, h: qrSide });
      y += qrSide + 5;
      const cap = fitLine(SLIP_TEXT.qrCaption, "body700", s.caption, CW, s.caption * 0.8);
      put(cap.text, center(cap.text, "body700", cap.size), y, cap.size, "body700", "ink", 0, 1.3);
      y += cap.size * 1.3;
    }
    blockBottom = y;
  }

  // The cards: a rule, the heading, then one row per line (name × count, tier at the right)
  let y = blockBottom + s.gap * 0.7;
  els.push({ kind: "line", x1: M, y1: y, x2: M + CW, y2: y, width: Math.max(0.75, s.rule / 2), color: "ink" });
  y += s.heading * 0.9;
  const heading = `${SLIP_TEXT.cardsHeading.toUpperCase()} (${slip.cardCount})`;
  put(heading, M, y, s.heading, "body800", "ink", s.headingTracking, 1.2);
  y += s.heading * 1.2 + s.rowH * 0.25;

  const bottom = H - M;
  const fits = Math.max(0, Math.floor((bottom - y) / s.rowH));
  const lines = slip.lines;
  const shownLines = lines.length <= fits ? lines.length : Math.max(0, fits - 1);
  const hiddenCards = lines.slice(shownLines).reduce((n, l) => n + l.count, 0);
  for (const line of lines.slice(0, shownLines)) {
    const tier = line.tierName ? printable(line.tierName, "body400") : "";
    const tierW = tier ? textWidth(tier, "body400", s.tier) : 0;
    const times = line.count > 1 ? `× ${line.count}` : "";
    const timesW = times ? textWidth(times, "body400", s.row) + s.row * 0.4 : 0;
    const nameW = CW - (tier ? tierW + s.row : 0) - timesW;
    const cardName = truncate(printable(line.name, "body700") || "Card", "body700", s.row, Math.max(s.row * 3, nameW));
    const el = put(cardName, M, y, s.row, "body700", "ink", 0, s.rowH / s.row);
    if (times) put(times, M + el.width + s.row * 0.4, y, s.row, "body400", "ink", 0, s.rowH / s.row);
    if (tier) put(tier, M + CW - tierW, y + (s.row - s.tier) * 0.5, s.tier, "body400", "ink", 0, s.rowH / s.row);
    els.push({ kind: "line", x1: M, y1: y + s.rowH, x2: M + CW, y2: y + s.rowH, width: 0.5, color: "ink", dash: [1, 2] });
    y += s.rowH;
  }
  if (hiddenCards > 0) {
    put(slipMoreText(hiddenCards), M, y, s.row, "body400", "ink", 0, s.rowH / s.row);
    y += s.rowH;
  }

  return {
    page: { width: W, height: H, elements: els, cardCodes: [] },
    size,
    orderNumberSize: numberSize,
    shownLines,
    hiddenCards,
    boxes,
  };
}

/** The slip's one page. */
export function layoutPackingSlip(slip: PackingSlip, size: SlipSize = "letter"): LabelPage {
  return planPackingSlip(slip, size).page;
}

/** "packing-slip-CD-2549.pdf" */
export function slipFileName(orderNumber: string): string {
  const safe = String(orderNumber).replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "order";
  return `packing-slip-${safe}.pdf`;
}

export function isSlipSize(v: unknown): v is SlipSize {
  return v === "letter" || v === "4x6";
}
