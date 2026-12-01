// End to end: the Scanners page (/admin/receiving/scanners) and what it does on the Scan page
// (owner, Dec 1 2026: "I want to basicly assign each scanner to a user ... and then not be able to
// switch around"; "okay each scanner now has a prefix to it. can I assign them to users on the
// website"). In a real browser against the harness (fake Supabase), at 1440 and 390 px: the list
// (prefix, who it belongs to, last scan), "Add a scanner" (a scan into "Scan any label with this
// scanner" fills in the prefix), giving one to a login, switching one off; no page scrolls
// sideways. Then the Scan page: another login's scanner is refused with its words, the signed-in
// login's own scanner reads the label behind its prefix. The rules are lib/intake/scanners.ts
// (tests/intake/scanners.test.ts, scanners-services.test.ts).
//
//   node tests/intake/e2e/scanners-page.mjs                    both widths
//   node tests/intake/e2e/scanners-page.mjs --only scanners-page-phone
//   HARNESS_APP_URL=… HARNESS_MOCK_URL=… node tests/intake/e2e/scanners-page.mjs   reuse a running harness
//
// Screenshots go to tests/intake/e2e/out/scanners-*.png.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, loadPlaywright, newAdminContext, reset, insertRows, dump, serverErrorsSince } from "../harness/start.mjs";
import { ADMIN_USERNAME } from "../harness/seed.mjs";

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

const ME = ADMIN_USERNAME;                                  // harness-admin, signed in
const OTHER = "ofitch";
const SC_OTHER = "5ca00000-0000-4000-8000-000000000002";    // Scanner 2, ofitch's, prefix S2
const SC_MINE = "5ca00000-0000-4000-8000-000000000001";     // Scanner 1, harness-admin's, prefix S1
const SC_FREE = "5ca00000-0000-4000-8000-000000000003";     // Scanner 3, no one's, prefix S3
const created = "2026-12-01T12:00:00.000Z";

async function seed() {
  await reset();
  await insertRows("admin_users", [{ id: "5caaaaaa-0000-4000-8000-000000000002", username: OTHER, password_hash: "pbkdf2$harness$not-a-real-hash", active: true, created_at: created, last_login_at: null, email: null }]);
  await insertRows("scanners", [
    { id: SC_MINE, name: "Scanner 1", prefix: "S1", assigned_username: ME, active: true, created_at: created, created_by: ME, last_scan_at: "2026-12-01T15:04:00.000Z", last_scan_by: ME },
    { id: SC_OTHER, name: "Scanner 2", prefix: "S2", assigned_username: OTHER, active: true, created_at: "2026-12-01T12:01:00.000Z", created_by: ME, last_scan_at: null, last_scan_by: null },
    { id: SC_FREE, name: "Scanner 3", prefix: "S3", assigned_username: null, active: true, created_at: "2026-12-01T12:02:00.000Z", created_by: ME, last_scan_at: null, last_scan_by: null },
  ]);
}

const h = await startHarness();
let browser;
try {
  const { chromium } = loadPlaywright();
  browser = await chromium.launch();
  const errorsAt = serverErrorsSince(0).offset;
  const overflowOf = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  async function open(page, url, ready) {
    await page.goto(url, { waitUntil: "load", timeout: 240_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    if (ready) await ready.waitFor({ timeout: 60_000 });
  }

  for (const phone of [false, true]) {
    const name = phone ? "scanners-page-phone" : "scanners-page-desktop";
    if (!wanted(name)) continue;
    await seed();
    const W = phone ? "390" : "1440";
    const tag = phone ? "phone" : "desktop";
    const ctx = await newAdminContext(browser, { phone, appUrl: h.appUrl });
    const page = await ctx.newPage();
    const noSideways = async (where) => {
      const o = await overflowOf(page);
      check(`${W} ${where}: no sideways scroll`, o <= 1, `${o}px`);
    };

    // ── The list ──
    const list = page.locator("[data-scanner-list]");
    await open(page, "/admin/receiving/scanners", list);
    const row = (n) => page.locator(`[data-scanner-row="${n}"]`);
    check(`${W} list: three scanners`, (await page.locator("[data-scanner-row]").count()) === 3);
    check(`${W} list: Scanner 2's prefix and owner`, (await row("Scanner 2").locator("[data-prefix]").innerText()).trim() === "S2"
      && (await row("Scanner 2").getByLabel("Belongs to").inputValue()) === OTHER);
    check(`${W} list: Scanner 1's last scan, with who made it`, flat(await row("Scanner 1").locator("[data-last-scan]").innerText()).includes(`Dec 1, 2026, 10:04 AM by ${ME}`), flat(await row("Scanner 1").locator("[data-last-scan]").innerText()));
    check(`${W} list: no scans yet says so`, flat(await row("Scanner 3").locator("[data-last-scan]").innerText()) === "No scans yet");
    await noSideways("scanners list");

    // ── Add a scanner: a scan fills in the prefix ──
    const form = page.locator("[data-add-scanner]");
    await form.getByLabel("Name").fill("Scanner 9");
    const capture = form.locator("[data-prefix-capture]");
    await capture.click();
    await page.keyboard.type("S9HTTPS://THECARDDOC1.COM/Q/CD-2549-P", { delay: 5 });
    await page.keyboard.press("Enter");
    const detected = form.locator("[data-detected-prefix]");
    await page.waitForFunction(() => document.querySelector("[data-detected-prefix]")?.getAttribute("data-detected-prefix") === "S9", null, { timeout: 10_000 }).catch(() => {});
    check(`${W} add: the scan fills in the prefix S9 and shows it`, (await detected.getAttribute("data-detected-prefix")) === "S9" && (await detected.locator("[data-prefix]").innerText()).trim() === "S9", flat(await detected.innerText()));
    check(`${W} add: the scan says what it read`, flat(await form.innerText()).includes("Read CD-2549-P. Prefix found."));
    await form.getByLabel("Belongs to").selectOption(ME);
    await page.screenshot({ path: path.join(OUT, `scanners-add-${tag}.png`), fullPage: true });
    await form.getByRole("button", { name: "Add scanner" }).click();
    await row("Scanner 9").waitFor({ timeout: 30_000 });
    const db = await dump();
    const nine = db.tables.scanners.find((s) => s.name === "Scanner 9");
    check(`${W} add: saved with its prefix and login`, nine?.prefix === "S9" && nine?.assigned_username === ME && nine?.active === true, JSON.stringify(nine));
    check(`${W} add: said who can use it`, flat(await form.innerText()).includes(`Scanner 9 added. Only ${ME} can scan with it.`));

    // ── A prefix like our own codes is refused before it is sent ──
    await form.getByLabel(/^Prefix/).fill("CD");
    check(`${W} add: "CD" can't be a prefix`, flat(await form.innerText()).includes("Our codes and links start like that") && (await form.getByRole("button", { name: "Add scanner" }).isDisabled()));
    await form.getByLabel(/^Prefix/).fill("");

    // ── Give Scanner 3 to ofitch; switch Scanner 9 off ──
    await row("Scanner 3").getByLabel("Belongs to").selectOption(OTHER);
    await row("Scanner 3").getByText(`Only ${OTHER} can scan with it now.`).waitFor({ timeout: 30_000 });
    check(`${W} assign: saved`, (await dump()).tables.scanners.find((s) => s.id === SC_FREE)?.assigned_username === OTHER);
    await row("Scanner 9").getByRole("button", { name: "Switch off" }).click();
    await row("Scanner 9").locator("[data-scanner-off]").waitFor({ timeout: 30_000 });
    check(`${W} switch off: saved and shown`, (await dump()).tables.scanners.find((s) => s.name === "Scanner 9")?.active === false);
    await noSideways("scanners after changes");
    await page.screenshot({ path: path.join(OUT, `scanners-list-${tag}.png`), fullPage: true });

    // ── The Scan page (desktop only): another login's scanner is refused; mine reads the label ──
    if (!phone) {
      await open(page, "/admin/scan", page.locator('[data-scanner="ready"]').first());
      const panel = page.locator("[data-scan-panel]");
      await page.keyboard.type("S2HTTPS://THECARDDOC1.COM/Q/LOC-DONE", { delay: 5 });
      await page.keyboard.press("Enter");
      await page.getByText("Scanner 2 belongs to ofitch. Sign in as ofitch to use it.").first().waitFor({ timeout: 30_000 }).catch(() => {});
      check(`${W} scan: another login's scanner is refused with its words`, flat(await panel.innerText()).includes("Scanner 2 belongs to ofitch. Sign in as ofitch to use it."), flat(await panel.innerText()).slice(0, 200));
      await page.screenshot({ path: path.join(OUT, `scanners-scan-refused-${tag}.png`) });
      await page.waitForTimeout(800);
      await page.keyboard.type("S9HTTPS://THECARDDOC1.COM/Q/LOC-DONE", { delay: 5 });
      await page.keyboard.press("Enter");
      await page.getByText(/^Scanner 9 is switched off/).first().waitFor({ timeout: 30_000 }).catch(() => {});
      check(`${W} scan: a switched-off scanner is refused`, /Scanner 9 is switched off/.test(flat(await panel.innerText())), flat(await panel.innerText()).slice(0, 200));
      await page.waitForTimeout(800);
      await page.keyboard.type("S1HTTPS://THECARDDOC1.COM/Q/LOC-DONE", { delay: 5 });
      await page.keyboard.press("Enter");
      await page.waitForTimeout(2500);
      const t = flat(await panel.innerText());
      check(`${W} scan: my own scanner's scan is read (the DONE sign, no card picked)`, !/belongs to|switched off|isn't one of our/i.test(t) && /pick|card/i.test(t), t.slice(0, 200));
      const stamped = (await dump()).tables.scanners.find((s) => s.id === SC_MINE);
      check(`${W} scan: my scanner's last scan is stamped`, stamped?.last_scan_by === ME && stamped?.last_scan_at > "2026-12-01T15:04:00.000Z", JSON.stringify(stamped));
    }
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
fs.writeFileSync(path.join(OUT, "scanners-page-results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
