/** "Enter pregrade" on the Scan page (lib/intake/tracking/pregrade.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canEnterPregrade, pregradeResultProblem, withPregradeDone } from "@/lib/intake/tracking/pregrade";

test("offered on a card whose pre-grade is still to do, or an older order's unmarked ones", () => {
  assert.equal(canEnterPregrade({ pregrade: { status: "needed", result: null } }), true);
  assert.equal(canEnterPregrade({ pregrade: { status: "done", result: "9" } }), false);
  assert.equal(canEnterPregrade({ pregrade: null, orderPregrade: { owed: 2, marked: 0, done: 0 } }), true);
  assert.equal(canEnterPregrade({ pregrade: null, orderPregrade: { owed: 1, marked: 1, done: 0 } }), false, "the order's one pre-grade is on another card");
  assert.equal(canEnterPregrade({ pregrade: null, orderPregrade: null }), false);
  assert.equal(canEnterPregrade({ pregrade: { status: "needed", result: null }, refunded: true }), false);
  assert.equal(canEnterPregrade({ pregrade: { status: "needed", result: null }, dng: true }), false);
});

test("a grade must be typed, short, and not a scanned code", () => {
  assert.equal(pregradeResultProblem("PSA 8–9"), null);
  assert.equal(pregradeResultProblem(" 9.5 "), null);
  assert.equal(pregradeResultProblem("BGS 9.5 Gem Mint"), null);
  assert.match(pregradeResultProblem("   ") ?? "", /Enter the estimated grade/);
  assert.match(pregradeResultProblem("x".repeat(101)) ?? "", /under 100/);
  assert.match(pregradeResultProblem("CD-2549-01") ?? "", /scanned code/);
  assert.match(pregradeResultProblem("S1CD-2549-01") ?? "", /scanned code/);
  assert.match(pregradeResultProblem("LOC-CLAMP-09") ?? "", /scanned code/);
});

test("the card reads done at once; the order's counts follow", () => {
  const needed = withPregradeDone({ pregrade: { status: "needed", result: null }, orderPregrade: { owed: 2, marked: 2, done: 0 } }, " 9 ");
  assert.deepEqual(needed.pregrade, { status: "done", result: "9" });
  assert.deepEqual(needed.orderPregrade, { owed: 2, marked: 2, done: 1 });
  const older = withPregradeDone({ pregrade: null, orderPregrade: { owed: 2, marked: 0, done: 0 } }, "PSA 8");
  assert.deepEqual(older.orderPregrade, { owed: 2, marked: 1, done: 1 });
  assert.equal(withPregradeDone({ pregrade: { status: "needed", result: null }, orderPregrade: null }, "8").orderPregrade, null);
});
