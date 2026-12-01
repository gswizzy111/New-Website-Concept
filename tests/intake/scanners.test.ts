/**
 * Handheld scanners given to logins (owner, Dec 1 2026: "I want to basicly
 * assign each scanner to a user ... and then not be able to switch around";
 * "okay each scanner now has a prefix to it. can I assign them to users on
 * the website"). Pure parts: prefix matching and stripping
 * (lib/intake/scanners.ts), "Scan any label with this scanner" (detectPrefix),
 * which prefixes can be registered, the Scan page's flow (scan-flow.ts
 * scannerRead, saveCall carrying the scanner) and the Desk's holder picker.
 * The server side (moves refusing another login's scanner, scanner_id on
 * card_moves, the no-migration fallback): scanners-services.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectPrefix, looksScanned, matchScanner, prefixProblem, readScan, samePrefix, scannerRefusal, stripScannerPrefix, type ScannerRef,
} from "@/lib/intake/scanners";
import {
  afterLookup, afterScanProblem, planScan, saveCall, scannerRead, startFlow, type FlowState,
} from "@/components/intake/scan/scan-flow";
import { parseScan } from "@/components/intake/scan/parse";
import { holderBoxText, holderFromText } from "@/app/admin/receiving/desk/_lib/holders";
import type { LocationRef, TrackCardSummary, TrackLocationWithCount, TrackSlotSummary } from "@/lib/intake/tracking/types";

const LINK = "HTTPS://THECARDDOC1.COM/Q/CD-2549-P";

const scanner = (id: string, name: string, prefix: string, assignedUsername: string | null = null, active = true): ScannerRef =>
  ({ id, name, prefix, assignedUsername, active });
const S1 = scanner("00000000-0000-4000-8000-0000000a0001", "Scanner 1", "S", "swizz");
const S2 = scanner("00000000-0000-4000-8000-0000000a0002", "Scanner 2", "S2", "ofitch");
const S3 = scanner("00000000-0000-4000-8000-0000000a0003", "Scanner 3", "#3#");
const OFF = scanner("00000000-0000-4000-8000-0000000a0004", "Scanner 4", "S4", null, false);
const ALL = [S1, S2, S3, OFF];

// ─── Matching and stripping ─────────────────────────────────────────────

test("the longest registered prefix wins, in any case, with and without a link", () => {
  assert.equal(matchScanner(`S2${LINK}`, ALL)?.scanner.name, "Scanner 2");
  assert.equal(matchScanner(`S2${LINK}`, ALL)?.rest, LINK);
  assert.equal(matchScanner(`s2${LINK.toLowerCase()}`, ALL)?.scanner.name, "Scanner 2", "any case");
  assert.equal(matchScanner(`S${LINK}`, ALL)?.scanner.name, "Scanner 1", "the shorter prefix when the longer doesn't match");
  // The order the scanners are listed in doesn't matter
  assert.equal(matchScanner(`S2${LINK}`, [S2, S1])?.scanner.name, "Scanner 2");
  assert.equal(matchScanner(`S2${LINK}`, [S1, S2])?.scanner.name, "Scanner 2");
  // A bare code (no link): today's parser can't read it behind a prefix; stripped, it can
  assert.equal(parseScan("S2CD-2549-P"), null);
  assert.equal(matchScanner("S2CD-2549-P", ALL)?.rest, "CD-2549-P");
  assert.equal(matchScanner("s2cd-2549-03", ALL)?.rest, "cd-2549-03");
  assert.deepEqual(parseScan(matchScanner("s2cd-2549-03", ALL)!.rest), { code: "CD-2549-03", kind: "card" });
  assert.equal(matchScanner("#3#LOC-CLAMP-07", ALL)?.scanner.name, "Scanner 3");
  // Spaces around the prefix and the scan are fine
  assert.equal(matchScanner(`  S2 ${LINK}  `, ALL)?.rest, LINK);
});

test("no registered prefix: typed text, a pasted link, an unknown prefix are read as they are", () => {
  assert.equal(matchScanner(LINK, ALL), null, "a link with no prefix");
  assert.equal(matchScanner("CD-2549-P", ALL), null, "a typed code");
  assert.equal(matchScanner(`X9${LINK}`, ALL), null, "an unknown prefix");
  assert.equal(matchScanner(`S2${LINK}`, []), null, "no scanners yet");
  // A name typed into a search box is never cut, even when it starts like a prefix
  assert.equal(matchScanner("Snorlax", ALL), null);
  assert.equal(matchScanner("S2 Charizard", ALL), null);
  assert.equal(matchScanner("S2", ALL), null, "only the prefix: nothing after it");
  assert.equal(looksScanned(LINK), true);
  assert.equal(looksScanned("LOC-DESK"), true);
  assert.equal(looksScanned("charizard"), false);
  assert.equal(looksScanned("D-2549"), false, "not one of our codes (CD-, LOC-)");
});

test("stripScannerPrefix: the text without the prefix, unchanged when none matches", () => {
  assert.equal(stripScannerPrefix(`S2${LINK}`, ["S", "S2"]), LINK);
  assert.equal(stripScannerPrefix("s2CD-2549-P", ["S2"]), "CD-2549-P");
  assert.equal(stripScannerPrefix("S2CD-2549-P", ALL), "CD-2549-P", "scanners work as the list too");
  assert.equal(stripScannerPrefix("SCD-2549", ["S", "S2"]), "CD-2549");
  assert.equal(stripScannerPrefix("Snorlax", ["S"]), "Snorlax");
  assert.equal(stripScannerPrefix(" CD-2549 ", ["S"]), " CD-2549 ", "unchanged, as typed");
  assert.equal(stripScannerPrefix(`S2${LINK}`, []), `S2${LINK}`);
});

// ─── Who may use a scanner ──────────────────────────────────────────────

test("scannerRefusal: another login's scanner and a switched-off one are refused; an unassigned one works for anyone", () => {
  assert.equal(scannerRefusal(S2, "swizz"), "Scanner 2 belongs to ofitch. Sign in as ofitch to use it.");
  assert.equal(scannerRefusal(S2, "ofitch"), null);
  assert.equal(scannerRefusal(S2, "OFITCH"), null, "usernames in any case");
  assert.equal(scannerRefusal(S2, null), "Scanner 2 belongs to ofitch. Sign in as ofitch to use it.");
  assert.equal(scannerRefusal(S3, "swizz"), null, "given to no one: anyone");
  assert.equal(scannerRefusal(S3, "ofitch"), null);
  assert.match(scannerRefusal(OFF, "swizz")!, /^Scanner 4 is switched off/);
  assert.match(scannerRefusal({ ...S2, active: false }, "ofitch")!, /^Scanner 2 is switched off/, "off beats owner");
});

test("readScan: the scanner, the text to read, and the refusal", () => {
  assert.deepEqual(readScan(`S2${LINK}`, ALL, "ofitch"), { text: LINK, scanner: S2, refusal: null });
  assert.deepEqual(readScan(`S2${LINK}`, ALL, "swizz"), { text: LINK, scanner: S2, refusal: "Scanner 2 belongs to ofitch. Sign in as ofitch to use it." });
  assert.deepEqual(readScan(` ${LINK} `, ALL, "swizz"), { text: LINK, scanner: null, refusal: null });
});

// ─── "Scan any label with this scanner" ─────────────────────────────────

test("detectPrefix: the text before http, or before the code when there is no link", () => {
  assert.deepEqual(detectPrefix(`S2${LINK}`), { prefix: "S2", code: "CD-2549-P" });
  assert.deepEqual(detectPrefix(`S2 https://thecarddoc1.com/q/LOC-CLAMP-07\n`), { prefix: "S2", code: "LOC-CLAMP-07" });
  assert.deepEqual(detectPrefix(`[A]${LINK}`), { prefix: "[A]", code: "CD-2549-P" });
  assert.deepEqual(detectPrefix(LINK), { prefix: "", code: "CD-2549-P" }, "a scanner with no prefix");
  assert.deepEqual(detectPrefix("S2CD-2549-03"), { prefix: "S2", code: "CD-2549-03" });
  assert.deepEqual(detectPrefix("ABCDCD-2549"), { prefix: "ABCD", code: "CD-2549" });
  assert.deepEqual(detectPrefix("XLOC-DESK"), { prefix: "X", code: "LOC-DESK" });
  assert.deepEqual(detectPrefix("S2https://example.com/x"), { prefix: "S2", code: null }, "someone else's link: the prefix, no label");
  assert.equal(detectPrefix("hello"), null);
  assert.equal(detectPrefix(""), null);
});

test("prefixProblem: blank, too long, or how our own codes and links start", () => {
  assert.equal(prefixProblem("S2"), null);
  assert.equal(prefixProblem("#3#"), null);
  assert.equal(prefixProblem("A"), null);
  assert.match(prefixProblem("")!, /Scan a label/);
  assert.match(prefixProblem("x".repeat(31))!, /at most 30/);
  for (const p of ["C", "c", "CD", "CD-", "CD7", "L", "LO", "LOC", "loc-", "H", "http", "HTTPS://"]) {
    assert.match(prefixProblem(p) ?? "", /Our codes and links start like that/, p);
  }
  assert.equal(samePrefix("s2", " S2 "), true);
  assert.equal(samePrefix("S2", "S"), false);
});

// ─── The Scan page ──────────────────────────────────────────────────────

const CLAMP7: LocationRef = { id: "id-clamp7", code: "LOC-CLAMP-07", name: "CLAMP 07", kind: "station", station: "clamp", serial: 7, stage: "Clamp Work" };

function card(over: Partial<TrackCardSummary> = {}): TrackCardSummary {
  return {
    id: "card-1", code: "CD-2549-01", name: "Charizard", set: "Base Set", year: "1999", number: "4/102", tier: "premium", tierName: "Gold",
    customer: "Maria Reyes", orderNumber: "CD-2549", orderId: "order-1", bagId: "bag-1", bagCode: "CD-2549-G", dueDate: "2026-12-07",
    stage: null, stageLabel: "Not started", round: 1, done: false, refunded: false, awaiting: false, received: true,
    location: null, locatedAt: null, bagLocation: null, photoUrl: null, photos: [], photosUrl: "/p", cardUrl: "/admin/receiving/card/card-1",
    ...over,
  };
}

function emptySpot(loc: LocationRef): TrackSlotSummary {
  return {
    ...loc, stationName: null, capacity: 1, stageLabel: loc.stage, dueDate: null, sort: 0, active: true,
    createdAt: "2026-11-24T00:00:00Z", createdBy: null, qrUrl: `HTTPS://THECARDDOC1.COM/Q/${loc.code}`,
    cardCount: 0, free: true, overCapacity: false, cards: [], bags: [],
  };
}

const T0 = Date.parse("2026-12-01T15:00:00Z");

/** A card picked, and the first scan of CLAMP 07 waiting for its second. */
function waiting(): FlowState {
  const picked: FlowState = { ...startFlow(), screen: { kind: "card", card: card(), from: null } };
  const step = afterLookup(picked, { kind: "spot", spot: emptySpot(CLAMP7) }, T0);
  assert.equal(step.state.pending?.to.code, CLAMP7.code);
  return step.state;
}

test("the Scan page refuses another login's scanner: nothing is looked up, nothing moves, the waiting move is dropped", () => {
  const state = waiting();
  const read = scannerRead(`S2HTTPS://THECARDDOC1.COM/Q/${CLAMP7.code}`, ALL, "swizz");
  assert.deepEqual(read, { ok: false, text: "Scanner 2 belongs to ofitch. Sign in as ofitch to use it." });
  // What the page does with a refusal: the problem shows, the second scan never happens
  const step = afterScanProblem(state, read.text);
  assert.equal(step.state.pending, null, "the move waiting for its second scan is gone");
  assert.equal(step.state.saving, null, "nothing saves");
  assert.equal(step.state.message?.title, "Scanner 2 belongs to ofitch. Sign in as ofitch to use it.");
  assert.equal(step.state.message?.tone, "error");
  assert.equal(step.sound, "refused");
  assert.equal(step.state.screen.kind, "card", "the picked card stays");
  // A switched-off scanner
  const off = scannerRead(`S4${LINK}`, ALL, "swizz");
  assert.equal(off.ok, false);
  assert.match(off.text, /^Scanner 4 is switched off/);
});

test("the Scan page takes an unassigned (or own) scanner's scan: the prefix comes off and its id goes with the save", () => {
  const state = waiting();
  const read = scannerRead(`#3#HTTPS://THECARDDOC1.COM/Q/${CLAMP7.code}`, ALL, "swizz");
  assert.deepEqual(read, { ok: true, text: `HTTPS://THECARDDOC1.COM/Q/${CLAMP7.code}`, scannerId: S3.id });
  assert.ok(read.ok);
  const parsed = parseScan(read.text);
  assert.deepEqual(parsed, { code: CLAMP7.code, kind: "location" });
  // The second scan of CLAMP 07: it saves, and the save carries the scanner
  const plan = planScan(state, parsed!.code, T0 + 2000);
  assert.equal(plan.do, "save");
  const call = plan.do === "save" ? saveCall(plan.save, read.scannerId) : null;
  assert.deepEqual(call, { route: "assign", body: { locationCode: CLAMP7.code, cardIds: ["card-1"], fromBag: true, scannerId: S3.id } });
  // Its own login's scanner works too; a bare code behind the prefix reads as the code
  const own = scannerRead("S2cd-2549-01", ALL, "ofitch");
  assert.deepEqual(own, { ok: true, text: "cd-2549-01", scannerId: S2.id });
  assert.deepEqual(parseScan(own.ok ? own.text : ""), { code: "CD-2549-01", kind: "card" });
});

test("no registered prefix (typed, a pasted link, an unknown prefix, no scanners yet): as before, no scanner id", () => {
  assert.deepEqual(scannerRead(LINK, ALL, "swizz"), { ok: true, text: LINK, scannerId: null });
  assert.deepEqual(scannerRead("clamp 7", ALL, "swizz"), { ok: true, text: "clamp 7", scannerId: null });
  assert.deepEqual(scannerRead(`ZZ${LINK}`, ALL, "swizz"), { ok: true, text: `ZZ${LINK}`, scannerId: null });
  assert.deepEqual(scannerRead(`S2${LINK}`, [], "swizz"), { ok: true, text: `S2${LINK}`, scannerId: null });
  // An unknown prefix before a link still reads (normalizeCode finds /q/CODE anywhere)
  assert.deepEqual(parseScan(`ZZ${LINK}`), { code: "CD-2549-P", kind: "bag" });
  // Saves without a scanner have no scannerId at all (the routes work as before)
  const save = { kind: "done" as const, card: card({ location: CLAMP7 }) };
  assert.deepEqual(saveCall(save), { route: "done", body: { cardIds: ["card-1"], fromCode: CLAMP7.code } });
  assert.deepEqual(saveCall(save, null), { route: "done", body: { cardIds: ["card-1"], fromCode: CLAMP7.code } });
});

test("every save the Scan page makes carries the scanner id", () => {
  const id = S3.id;
  const inHolder = card({ location: CLAMP7 });
  const to = { code: "LOC-CLAMP-08", name: "CLAMP 08", kind: "station" as const, desk: false };
  assert.equal(saveCall({ kind: "move", card: inHolder, to }, id).body.scannerId, id);
  assert.equal(saveCall({ kind: "move", card: card(), to }, id).body.scannerId, id);
  assert.equal(saveCall({ kind: "done", card: inHolder }, id).body.scannerId, id);
  assert.equal(saveCall({ kind: "done", card: card() }, id).body.scannerId, id);
  assert.equal(saveCall({ kind: "takeout", card: inHolder }, id).body.scannerId, id);
  const step = saveCall({ kind: "step", card: card({ stage: "Humidor" }), target: "Book" }, id);
  assert.equal(step.route, "stages");
  assert.equal(step.body.scannerId, id);
});

// ─── The Desk's holder picker ───────────────────────────────────────────

test("the Desk's holder picker takes a scanner's prefix off, and refuses another login's scanner", () => {
  const holder = {
    ...CLAMP7, stationName: "Clamp", capacity: 1, stageLabel: "Clamp Work", dueDate: null, sort: 0, active: true,
    createdAt: "2026-11-24T00:00:00Z", createdBy: null, qrUrl: "", cardCount: 0, bagCount: 0, free: true,
  } as unknown as TrackLocationWithCount;
  const scanned = `S2HTTPS://THECARDDOC1.COM/Q/${CLAMP7.code}`;
  const mine = holderBoxText(scanned, ALL, "ofitch");
  assert.deepEqual(mine, { text: `HTTPS://THECARDDOC1.COM/Q/${CLAMP7.code}`, refusal: null });
  assert.deepEqual(holderFromText(mine.text, [holder]), { ok: true, code: CLAMP7.code, name: "CLAMP 07" });
  const theirs = holderBoxText(scanned, ALL, "swizz");
  assert.equal(theirs.refusal, "Scanner 2 belongs to ofitch. Sign in as ofitch to use it.");
  // Typed text, or no scanners: unchanged
  assert.deepEqual(holderBoxText("clamp 7", ALL, "swizz"), { text: "clamp 7", refusal: null });
  assert.deepEqual(holderBoxText(scanned, [], "swizz"), { text: scanned, refusal: null });
});
