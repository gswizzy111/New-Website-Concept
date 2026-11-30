import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { pageFooter, type ClaimDoc, type DocElement } from "./model";

/**
 * Draws the claim documents (model.ts) as a plain, printable US Letter PDF:
 * Helvetica, black on white with one cobalt accent, a header with the
 * business and the order, numbered sections, bordered tables, the photos in
 * a grid, and "The Card Doc · Order CD-1516 · page N of M" on every page.
 */

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 50;
const WIDTH = PAGE_W - MARGIN * 2;
const BOTTOM = MARGIN + 18;
const INK = rgb(0.09, 0.09, 0.1);
const MUTED = rgb(0.38, 0.38, 0.4);
const LINE = rgb(0.8, 0.8, 0.82);
const FILL = rgb(0.95, 0.955, 0.965);
const ACCENT = rgb(0.129, 0.255, 0.847); // cobalt #2141D8 (DESIGN.md)

// The standard fonts draw WinAnsi only: a few common characters are swapped, anything else becomes "?"
const WIN_ANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const SWAPS: Record<string, string> = { "→": "->", "←": "<-", "≈": "~", "✓": "", "✔": "", "✅": "" };
export function printable(text: string): string {
  return Array.from(String(text ?? "").replace(/\t/g, " ").replace(/\r/g, "").replace(/[‐‑−]/g, "-").replace(/[   ]/g, " "))
    .map((ch) => {
      if (ch in SWAPS) return SWAPS[ch];
      const c = ch.codePointAt(0)!;
      if (ch === "\n" || (c >= 0x20 && c <= 0x7e) || (c >= 0xa1 && c <= 0xff) || WIN_ANSI_EXTRA.includes(ch)) return ch;
      // Emoji and their joiners/variation selectors: dropped
      if (c >= 0x1f000 || c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0x2600 && c <= 0x27bf)) return "";
      return "?";
    })
    .join("");
}

/** Lines of `text` that fit `width` (long words such as URLs and IDs are broken). */
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of printable(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/ +/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) lines.push(line);
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width) {
        let n = rest.length;
        while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > width) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

type Fonts = { regular: PDFFont; bold: PDFFont; italic: PDFFont };

export async function renderClaimPdf(doc: ClaimDoc): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(printable(doc.title));
  pdf.setSubject(printable(`Order ${doc.orderNumber}`));
  pdf.setAuthor("The Card Doc");
  pdf.setCreator("The Card Doc admin");
  pdf.setProducer("The Card Doc admin");
  const f: Fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    italic: await pdf.embedFont(StandardFonts.HelveticaOblique),
  };

  let page: PDFPage = pdf.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  const newPage = () => { page = pdf.addPage([PAGE_W, PAGE_H]); y = PAGE_H - MARGIN; };
  /** Starts a new page unless `h` more points fit. */
  const ensure = (h: number) => { if (y - h < BOTTOM) newPage(); };
  const text = (t: string, x: number, yy: number, font: PDFFont, size: number, color = INK) =>
    page.drawText(printable(t), { x, y: yy, size, font, color });
  const lines = (t: string, font: PDFFont, size: number, color = INK, indent = 0, gapAfter = 0) => {
    const lh = size * 1.36;
    for (const l of wrap(t, font, size, WIDTH - indent)) {
      ensure(lh);
      page.drawText(l, { x: MARGIN + indent, y: y - size, size, font, color });
      y -= lh;
    }
    y -= gapAfter;
  };

  // ── Header (page 1) ──
  {
    const metaW = 196;
    const leftW = WIDTH - metaW - 20;
    const top = y;
    text(doc.business.name, MARGIN, y - 20, f.bold, 22);
    let ly = y - 30;
    if (doc.business.legalName) { text(doc.business.legalName, MARGIN, ly - 9, f.regular, 9, MUTED); ly -= 12; }
    for (const l of doc.business.lines) {
      for (const w of wrap(l, f.regular, 9, leftW)) { page.drawText(w, { x: MARGIN, y: ly - 9, size: 9, font: f.regular, color: MUTED }); ly -= 12; }
    }
    // The order box, top right
    const rowH = 15;
    const boxH = doc.meta.length * rowH + 12;
    const bx = PAGE_W - MARGIN - metaW;
    page.drawRectangle({ x: bx, y: top - boxH, width: metaW, height: boxH, color: FILL, borderColor: LINE, borderWidth: 0.6 });
    doc.meta.forEach(([label, value], i) => {
      const yy = top - 6 - (i + 1) * rowH + 4;
      text(label, bx + 8, yy, f.regular, 8.5, MUTED);
      const v = printable(value);
      let size = 9.5;
      while (size > 7 && f.bold.widthOfTextAtSize(v, size) > metaW - 96) size -= 0.5;
      page.drawText(v, { x: bx + metaW - 8 - f.bold.widthOfTextAtSize(v, size), y: yy, size, font: f.bold, color: INK });
    });
    y = Math.min(ly, top - boxH) - 16;
    page.drawRectangle({ x: MARGIN, y: y - 3, width: WIDTH, height: 3, color: ACCENT });
    y -= 22;
    text(`Claim documents: order ${doc.orderNumber}`, MARGIN, y, f.bold, 16);
    y -= 12;
    lines(doc.intro, f.regular, 9.5, MUTED, 0, 6);
    // Where each document the claim form asks for is
    if (doc.guide.length) {
      const labelW = 230, pad = 5, size = 8.5;
      text("FOR THE CLAIM FORM", MARGIN, y - 8, f.bold, 7.5, MUTED);
      y -= 13;
      for (const [label, where] of doc.guide) {
        const h = 16;
        page.drawRectangle({ x: MARGIN, y: y - h, width: WIDTH, height: h, borderColor: LINE, borderWidth: 0.5 });
        page.drawRectangle({ x: MARGIN, y: y - h, width: labelW, height: h, color: FILL });
        text(label, MARGIN + pad, y - h + 5, f.bold, size);
        text(where, MARGIN + labelW + pad, y - h + 5, f.regular, size);
        y -= h;
      }
      y -= 6;
    }
  }

  // ── Elements ──
  const fields = (rows: [string, string][]) => {
    const size = 9, pad = 5, labelW = 150, lh = 11.8;
    for (const [label, value] of rows) {
      const labelLines = wrap(label, f.bold, size, labelW - pad * 2);
      const valueLines = wrap(value || "-", f.regular, size, WIDTH - labelW - pad * 2);
      const n = Math.max(labelLines.length, valueLines.length);
      const h = n * lh + pad * 2 - 2;
      ensure(h);
      page.drawRectangle({ x: MARGIN, y: y - h, width: labelW, height: h, color: FILL });
      page.drawRectangle({ x: MARGIN, y: y - h, width: WIDTH, height: h, borderColor: LINE, borderWidth: 0.5 });
      labelLines.forEach((l, i) => page.drawText(l, { x: MARGIN + pad, y: y - pad - size + 1 - i * lh, size, font: f.bold, color: INK }));
      valueLines.forEach((l, i) => page.drawText(l, { x: MARGIN + labelW + pad, y: y - pad - size + 1 - i * lh, size, font: f.regular, color: INK }));
      y -= h;
    }
    y -= 10;
  };

  const amounts = (el: Extract<DocElement, { type: "amounts" }>) => {
    const size = 9.5, pad = 5, amountW = 96, lh = 12.5;
    const rowH = (label: string, font: PDFFont) => wrap(label, font, size, WIDTH - amountW - pad * 2).length * lh + pad * 2 - 2;
    const all = [...el.rows.map((r) => rowH(r.label, f.regular)), ...(el.total ?? []).map((t) => rowH(t.label, f.bold))];
    const tableH = all.reduce((a, b) => a + b, 0);
    if (tableH < PAGE_H - MARGIN * 2 - 80) ensure(tableH + 6);
    const row = (label: string, amount: string, font: PDFFont, rule: "light" | "heavy" | "none") => {
      const ls = wrap(label, font, size, WIDTH - amountW - pad * 2);
      const h = ls.length * lh + pad * 2 - 2;
      ensure(h);
      if (rule === "heavy") page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 1, color: INK });
      ls.forEach((l, i) => page.drawText(l, { x: MARGIN + pad, y: y - pad - size + 1 - i * lh, size, font, color: INK }));
      if (amount) {
        const a = printable(amount);
        page.drawText(a, { x: PAGE_W - MARGIN - pad - font.widthOfTextAtSize(a, size), y: y - pad - size + 1, size, font, color: INK });
      }
      y -= h;
      page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.5, color: LINE });
    };
    if (el.rows.length) page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.5, color: LINE });
    for (const r of el.rows) row(r.label, r.amount, f.regular, "none");
    (el.total ?? []).forEach((t, i) => row(t.label, t.amount, f.bold, i === 0 ? "heavy" : "none"));
    y -= 10;
  };

  const table = (el: Extract<DocElement, { type: "table" }>) => {
    const size = 8.5, pad = 4.5, lh = 11;
    const widths = el.columns.map((c) => c.width * WIDTH);
    const xs = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const cellLines = (cells: string[], font: PDFFont) => cells.map((c, i) => wrap(c ?? "", font, size, widths[i] - pad * 2));
    const drawRow = (cells: string[], font: PDFFont, kind: "head" | "body" | "foot") => {
      const ls = cellLines(cells, font);
      const h = Math.max(1, ...ls.map((l) => l.length)) * lh + pad * 2 - 2;
      if (kind === "head") page.drawRectangle({ x: MARGIN, y: y - h, width: WIDTH, height: h, color: FILL });
      if (kind === "foot") page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 1, color: INK });
      ls.forEach((cl, i) => cl.forEach((l, j) => {
        const w = font.widthOfTextAtSize(l, size);
        const x = el.columns[i].align === "right" ? xs[i] + widths[i] - pad - w : xs[i] + pad;
        page.drawText(l, { x, y: y - pad - size + 1 - j * lh, size, font, color: kind === "head" ? MUTED : INK });
      }));
      y -= h;
      page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.5, color: LINE });
    };
    const head = el.columns.map((c) => c.label.toUpperCase());
    const headH = Math.max(1, ...cellLines(head, f.bold).map((l) => l.length)) * lh + pad * 2 - 2;
    const firstH = Math.max(1, ...cellLines(el.rows[0] ?? [""], f.regular).map((l) => l.length)) * lh + pad * 2 - 2;
    ensure(headH + firstH);
    drawRow(head, f.bold, "head");
    for (const r of el.rows) {
      const h = Math.max(1, ...cellLines(r, f.regular).map((l) => l.length)) * lh + pad * 2 - 2;
      if (y - h < BOTTOM) { newPage(); drawRow(head, f.bold, "head"); }
      drawRow(r, f.regular, "body");
    }
    if (el.footer) {
      const h = Math.max(1, ...cellLines(el.footer, f.bold).map((l) => l.length)) * lh + pad * 2 - 2;
      ensure(h);
      drawRow(el.footer, f.bold, "foot");
    }
    y -= 10;
  };

  const photos = async (items: Extract<DocElement, { type: "photos" }>["items"]) => {
    const cols = 3, gap = 14, cellW = (WIDTH - gap * (cols - 1)) / cols, maxH = 210, capSize = 7.8, capLh = 9.6;
    const embedded: { img: PDFImage; caption: string }[] = [];
    for (const it of items) {
      try {
        const img = it.format === "png" ? await pdf.embedPng(it.bytes) : await pdf.embedJpg(it.bytes);
        embedded.push({ img, caption: it.caption });
      } catch {
        // A file that isn't really a JPG/PNG: left out
      }
    }
    for (let i = 0; i < embedded.length; i += cols) {
      const row = embedded.slice(i, i + cols).map((e) => {
        const scale = Math.min(cellW / e.img.width, maxH / e.img.height, 1.5);
        const caps = wrap(e.caption, f.regular, capSize, cellW).slice(0, 3);
        return { ...e, w: e.img.width * scale, h: e.img.height * scale, caps };
      });
      const imgH = Math.max(...row.map((r) => r.h));
      const rowH = imgH + 6 + Math.max(...row.map((r) => r.caps.length)) * capLh + 12;
      ensure(rowH);
      row.forEach((r, j) => {
        const x = MARGIN + j * (cellW + gap);
        const ix = x + (cellW - r.w) / 2;
        const iy = y - imgH + (imgH - r.h);
        page.drawImage(r.img, { x: ix, y: iy, width: r.w, height: r.h });
        page.drawRectangle({ x: ix, y: iy, width: r.w, height: r.h, borderColor: LINE, borderWidth: 0.5 });
        r.caps.forEach((c, k) => page.drawText(c, { x, y: y - imgH - 6 - capSize - k * capLh, size: capSize, font: f.regular, color: MUTED }));
      });
      y -= rowH;
    }
  };

  /** About how much room an element needs to start (its first row, or all of a short amounts table), so a heading never sits alone at a page's foot. */
  const startHeight = (el: DocElement | undefined): number => {
    if (!el) return 0;
    switch (el.type) {
      case "amounts": {
        const n = el.rows.length + (el.total?.length ?? 0);
        const h = n * 20 + 10;
        return h < PAGE_H - MARGIN * 2 - 80 ? h : 60;
      }
      case "table": return 48;
      case "fields": return 22 * Math.min(3, el.rows.length);
      case "photos": return 240;
      default: return 28;
    }
  };

  for (const section of doc.sections) {
    ensure(48 + startHeight(section.elements[0]) + (section.elements[0]?.type === "para" ? startHeight(section.elements[1]) : 0));
    y -= 12;
    page.drawRectangle({ x: MARGIN, y: y - 15, width: 3.5, height: 15, color: ACCENT });
    text(section.heading, MARGIN + 10, y - 12, f.bold, 13);
    y -= 21;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.6, color: LINE });
    y -= 8;
    for (const [k, el] of section.elements.entries()) {
      switch (el.type) {
        case "subheading":
          ensure(22 + startHeight(section.elements[k + 1]));
          y -= 4;
          lines(el.text, f.bold, 10, INK, 0, 3);
          break;
        case "para":
          lines(el.text, f.regular, 9.3, INK, 0, 6);
          break;
        case "note":
          lines(el.text, f.italic, 8, MUTED, 0, 6);
          break;
        case "fields":
          fields(el.rows);
          break;
        case "amounts":
          amounts(el);
          break;
        case "table":
          table(el);
          break;
        case "photos":
          await photos(el.items);
          break;
      }
    }
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const footer = printable(pageFooter(doc, i + 1, pages.length));
    const size = 7.5;
    const w = f.regular.widthOfTextAtSize(footer, size);
    p.drawLine({ start: { x: MARGIN, y: MARGIN - 14 }, end: { x: PAGE_W - MARGIN, y: MARGIN - 14 }, thickness: 0.4, color: LINE });
    p.drawText(footer, { x: (PAGE_W - w) / 2, y: MARGIN - 26, size, font: f.regular, color: MUTED });
  });
  return pdf.save();
}
