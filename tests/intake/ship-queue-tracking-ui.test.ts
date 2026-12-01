/** Ship Queue tracking pieces (app/admin/ship-queue/_lib/tracking-ui.ts, the page and its button). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  checkedAtText, checkSummary, isNotScannedYet, laterTime, notScannedText, parseCheckResult, shortDay,
} from "@/app/admin/ship-queue/_lib/tracking-ui";

// Tue Dec 1 2026, 3:12 PM in New York (EST, UTC-5)
const NOW = new Date("2026-12-01T20:12:00Z");

test("not scanned yet: bought more than 2 business days ago (New York days)", () => {
  // Mon Nov 30 -> Tue Dec 1 is 1 business day
  assert.equal(isNotScannedYet("2026-11-30T15:00:00Z", NOW), false);
  // Fri Nov 27 -> Mon, Tue = 2: not yet
  assert.equal(isNotScannedYet("2026-11-27T15:00:00Z", NOW), false);
  // Wed Nov 25 -> (Thanksgiving off) Fri, Mon, Tue = 3
  assert.equal(isNotScannedYet("2026-11-25T15:00:00Z", NOW), true);
  // Bought on Thanksgiving (Thu Nov 26) -> Fri, Mon, Tue = 3
  assert.equal(isNotScannedYet("2026-11-26T15:00:00Z", NOW), true);
  // 11:30 PM Nov 27 in New York is Nov 28 in UTC: the New York day counts (Fri -> 2)
  assert.equal(isNotScannedYet("2026-11-28T04:30:00Z", NOW), false);
  // Missing or not a time: no pill
  assert.equal(isNotScannedYet(null, NOW), false);
  assert.equal(isNotScannedYet("nope", NOW), false);
});

test("bought date and checked time read in New York time", () => {
  assert.equal(shortDay("2026-11-30T15:00:00Z"), "Mon Nov 30");
  assert.equal(notScannedText("2026-11-30T15:00:00Z"), "Label bought Mon Nov 30, not scanned yet.");
  assert.equal(notScannedText(null), "Label bought, not scanned yet.");
  assert.equal(checkedAtText("2026-12-01T20:12:00Z", NOW), "3:12 PM");
  assert.equal(checkedAtText("2026-11-30T20:12:00Z", NOW), "Mon Nov 30, 3:12 PM");
  assert.equal(checkedAtText(null, NOW), "");
});

test("check summary: shipped codes, or none scanned yet", () => {
  assert.equal(checkSummary({ checked: 5, shipped: ["CD-2549-G", "CD-2551"] }), "Checked 5 labels · 2 shipped (CD-2549-G, CD-2551)");
  assert.equal(checkSummary({ checked: 4, shipped: [] }), "Checked 4 labels · none scanned yet");
  assert.equal(checkSummary({ checked: 1, shipped: [] }), "Checked 1 label · none scanned yet");
  const many = Array.from({ length: 8 }, (_, i) => `CD-${100 + i}`);
  assert.equal(
    checkSummary({ checked: 9, shipped: many }),
    "Checked 9 labels · 8 shipped (CD-100, CD-101, CD-102, CD-103, CD-104, CD-105 and 2 more)",
  );
});

test("the route's answer is read defensively", () => {
  const r = parseCheckResult({ ok: true, checked: 3, shipped: ["CD-1", 7], notScanned: [{ code: "CD-2", purchasedAt: "2026-11-25T15:00:00Z" }, null], checkedAt: "2026-12-01T20:12:00Z" });
  assert.deepEqual(r, { ok: true, checked: 3, shipped: ["CD-1"], notScanned: [{ code: "CD-2", purchasedAt: "2026-11-25T15:00:00Z" }], checkedAt: "2026-12-01T20:12:00Z" });
  assert.equal(parseCheckResult({ ok: false, error: "Not functional yet" }), null);
  assert.equal(parseCheckResult(null), null);
  assert.equal(parseCheckResult({ ok: true }), null);
  // A missing checkedAt becomes now
  assert.ok(parseCheckResult({ ok: true, checked: 0, shipped: [], notScanned: [] })?.checkedAt);
});

test("last checked: the later of store_config's time and this session's", () => {
  assert.equal(laterTime("2026-12-01T20:00:00Z", "2026-12-01T20:12:00Z"), "2026-12-01T20:12:00Z");
  assert.equal(laterTime("2026-12-01T20:30:00Z", "2026-12-01T20:12:00Z"), "2026-12-01T20:30:00Z");
  assert.equal(laterTime(null, "2026-12-01T20:12:00Z"), "2026-12-01T20:12:00Z");
  assert.equal(laterTime("2026-12-01T20:12:00Z", null), "2026-12-01T20:12:00Z");
  assert.equal(laterTime(null, null), null);
});

test("the page shows the button, the note and the pill", () => {
  const dir = path.join(process.cwd(), "app", "admin", "ship-queue");
  const page = readFileSync(path.join(dir, "page.tsx"), "utf8");
  const button = readFileSync(path.join(dir, "_components", "check-tracking-button.tsx"), "utf8");
  assert.match(page, /<CheckTrackingButton lastCheckedAt=\{trackingCheckedAt\} \/>/);
  assert.match(page, /TRACKING_CHECKED_AT_KEY/);
  assert.match(page, /Not scanned yet<\/span>/);
  assert.match(page, /notScannedText\(boughtAt\)/);
  assert.match(button, /"\/api\/admin\/ship-queue\/check-tracking", \{ method: "POST" \}/);
  assert.match(button, /router\.refresh\(\)/);
  assert.match(button, /Check tracking now/);
  assert.match(button, /Packages leave this list once USPS scans them \(checked every 30 minutes\)\./);
});
