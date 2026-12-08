// End to end: Places → Add slots → "Clamp set" (owner, Dec 8 2026: "make sure that I can add x amount
// of each and have it equal"). In a real browser against the harness (fake Supabase), at 1440 and 390 px:
// the Clamp set is the first choice, its preview names the same numbers for all three (after Drying's
// switched-off extra number), adding makes them, and the new labels are offered in one batch; picking
// Clamp, Humidity Press or Drying alone shows a warning. The adding itself is tests/intake/clamp-sets.test.ts.
//
//   node tests/intake/e2e/clamp-sets.mjs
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
let k = 0;
const slot = (station, label, stage, serial, active = true) => ({
  id: `0e000cd1-0000-4000-8000-${String(++k).padStart(12, "0")}`, code: `LOC-${label.replace(/ /g, "-")}-${String(serial).padStart(2, "0")}`,
  name: `${label} ${String(serial).padStart(2, "0")}`, kind: "station", station, serial, capacity: 1, stage, due_date: null, sort: serial, active,
  created_at: "2026-12-01T20:00:00Z", created_by: "setup",
});

const h = await startHarness();
let browser;
try {
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  for (const phone of [false, true]) {
    const W = phone ? "390" : "1440";
    await reset();
    k = 0;
    await insertRows("locations", [
      ...[1, 2, 3].map((n) => slot("clamp", "CLAMP", "Clamp Work", n)),
      ...[1, 2, 3].map((n) => slot("humidity-press", "HUMIDITY PRESS", "Humidity Press", n)),
      ...[1, 2, 3, 4].map((n) => slot("drying", "DRYING", "Book", n, n < 4)),
    ]);
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();
    await page.goto("/admin/receiving/locations", { waitUntil: "load", timeout: 240_000 });
    const select = page.getByRole("combobox", { name: "Station" });
    await select.waitFor({ timeout: 60_000 });
    check(`${W} clamp set is the first choice`, (await select.inputValue()) === "clamp-set");
    await page.getByRole("spinbutton", { name: "How many" }).fill("2");
    const preview = flat(await page.locator("[data-clamp-set-preview]").innerText());
    check(`${W} preview: the same numbers for all three, after Drying 04`, preview.startsWith("Makes CLAMP, HUMIDITY PRESS and DRYING 05 to 06: 6 slots"), preview);
    await page.getByRole("button", { name: "Add 2 of each" }).click();
    const status = page.getByRole("status").filter({ hasText: "Added" });
    await status.waitFor({ timeout: 60_000 });
    const said = flat(await status.innerText());
    check(`${W} adds them`, said.includes("Added CLAMP, HUMIDITY PRESS and DRYING 05 to 06 (6 slots)"), said);
    check(`${W} one batch of labels in clamp order`, await page.getByRole("button", { name: "Labels for the new slots (6)" }).isVisible());
    await page.screenshot({ path: path.join(OUT, `clamp-sets-${phone ? "phone" : "desktop"}.png`) });
    await select.selectOption("drying");
    check(`${W} Drying alone warns`, await page.locator("[data-clamp-set-warning]").isVisible());
    await select.selectOption("heat-press");
    check(`${W} Heat Press alone doesn't`, (await page.locator("[data-clamp-set-warning]").count()) === 0);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${W} no sideways scroll`, sideways <= 1, `${sideways}px`);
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
