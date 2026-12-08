// End to end: the 1.25 x 2.25 in size for slot labels and signs (owner, Dec 7 2026: "in the places
// where I can create more labels, can u create an option to make the current ones but also an option
// to make 1.25 by 2.25 inch labels?"). In a real browser against the harness (fake Supabase), at 1440
// and 390 px: the Places page's print buttons show "Size: 50 × 80 mm"; picking 1.25 × 2.25 in there is
// kept on the device, every print button follows it, and the label pictures ask the route for
// ?stock=1.25x2.25in (254 x 457 dots). The printing guide and Receiving Settings show both sizes.
// The layout itself is tests/intake/labels-places.test.ts.
//
//   node tests/intake/e2e/label-size.mjs
//
// Screenshots go to tests/intake/e2e/out/label-size-*.png.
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

const DESK = "0e000ff1-0000-4000-8000-000000000001";
const created = "2026-11-20T15:00:00.000Z";
const place = (id, code, name, sort) => ({ id, code, name, kind: "other", station: null, serial: null, capacity: null, stage: null, due_date: null, sort, active: true, created_at: created, created_by: "setup" });

const h = await startHarness();
let browser;
try {
  await reset();
  await insertRows("locations", [place(DESK, "LOC-DESK", "DESK", 500)]);
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  async function open(page, url, ready) {
    await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }

  for (const phone of [false, true]) {
    const W = phone ? "390" : "1440";
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const asked = [];
    page.on("request", (r) => { if (r.url().includes("/api/admin/track/locations/labels")) asked.push(r.url()); });

    await open(page, "/admin/receiving/locations", page.getByRole("button", { name: "Print the DESK sign" }));
    const sizeLines = page.getByRole("button", { name: /^Size: / });
    check(`${W} places: print buttons show the size`, (await sizeLines.count()) >= 1 && flat(await sizeLines.first().innerText()) === "Size: 50 × 80 mm", flat(await sizeLines.first().innerText()));

    // Pick 1.25 x 2.25 in under the DESK sign button
    const sign = page.getByRole("button", { name: "Print the DESK sign" });
    const holder = sign.locator("xpath=..");
    await holder.getByRole("button", { name: /^Size: / }).click();
    await holder.getByRole("radio", { name: "1.25 × 2.25 in" }).click();
    const saved = await page.evaluate(() => localStorage.getItem("intake_place_label_size"));
    check(`${W} places: the size is kept on this device`, saved === "1.25x2.25in", String(saved));
    const lines = await sizeLines.allInnerTexts();
    check(`${W} places: every print button follows it`, lines.length > 0 && lines.every((t) => flat(t) === "Size: 1.25 × 2.25 in"), lines.map(flat).join(" | "));

    // Get the sign ready: the pictures ask the route for the small stock
    await sign.click();
    const print = page.getByRole("button", { name: /Print sign/ }).first();
    await print.waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => !document.body.innerText.includes("Getting the label ready"), null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const small = asked.find((u) => u.includes("stock=1.25x2.25in"));
    check(`${W} places: the label route is asked for 1.25 x 2.25 in`, !!small, asked.join(" , "));
    if (small) {
      const res = await page.request.get(small.includes("format=json") ? small : `${small}&format=json`);
      const body = await res.json().catch(() => null);
      check(`${W} places: 254 x 457 dot pictures`, body?.settings?.stock === "1.25x2.25in" && body?.settings?.pixels?.width === 254 && body?.settings?.pixels?.height === 457, JSON.stringify(body?.settings));
    }
    const printerLine = page.getByRole("button", { name: /^Printer: / }).first();
    check(`${W} places: the small labels print on the Katasymbol by default`, flat(await printerLine.innerText()) === "Printer: Katasymbol (image)", flat(await printerLine.innerText()));
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${W} places: no sideways scroll`, o <= 1, `${o}px`);
    await sign.scrollIntoViewIfNeeded().catch(() => {});
    await page.locator("text=DESK").first().scrollIntoViewIfNeeded().catch(() => {});
    await page.screenshot({ path: path.join(OUT, `label-size-places-${phone ? "phone" : "desktop"}.png`) });

    // The printing guide: the size choice (1.25 x 2.25 in picked) and the small labels' printer
    await open(page, "/admin/receiving/printing", page.getByRole("heading", { name: "Slot label and sign size" }));
    const choice = page.getByRole("radiogroup", { name: "Size of slot labels and signs" });
    check(`${W} guide: the size choice shows the device's pick`, (await choice.getByRole("radio", { name: /1\.25 × 2\.25 in/ }).getAttribute("aria-checked")) === "true");
    check(`${W} guide: a printer choice for the small labels`, (await page.getByRole("radiogroup", { name: "Printer for 1.25 × 2.25 in labels" }).count()) === 1);
    await choice.getByRole("radio", { name: /50 × 80 mm/ }).click();
    check(`${W} guide: back to 50 x 80 mm`, (await page.evaluate(() => localStorage.getItem("intake_place_label_size"))) === "50x80mm");
    await page.screenshot({ path: path.join(OUT, `label-size-guide-${phone ? "phone" : "desktop"}.png`), fullPage: true });

    // Receiving Settings: samples at both sizes
    await open(page, "/admin/receiving/settings", page.getByRole("heading", { name: "Slot labels and signs" }));
    const figs = page.locator("#place-labels-h ~ div figure");
    const caps = (await figs.allInnerTexts()).map(flat);
    check(`${W} settings: samples at both sizes`, caps.length === 4 && caps.filter((c) => c.endsWith("1.25 × 2.25 in")).length === 2, caps.join(" | "));
    await page.getByRole("heading", { name: "Slot labels and signs" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT, `label-size-settings-${phone ? "phone" : "desktop"}.png`) });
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
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
