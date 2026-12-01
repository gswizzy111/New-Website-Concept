/**
 * Scanners on the server (lib/intake/scanners-server.ts and the tracking
 * moves, lib/intake/tracking/moves.ts, that the Scan page's routes call)
 * against the in-memory Supabase stand-in (tests/intake/harness/
 * mock-supabase.mjs): assign, move, release and done check the scanner again
 * and refuse one given to another login or switched off (409, nothing
 * written; the routes answer the result as it is, trackResponse); a scanner that passes is stored on card_moves (scanner_id) and
 * its last scan stamped; the Scanners page's add / change / remove; and the
 * fallback before supabase/migrations/20261201_scanners.sql is applied:
 * everything works as before, scanner features off. The pure rules:
 * scanners.test.ts.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
let moves: typeof import("@/lib/intake/tracking/moves");
let scanners: typeof import("@/lib/intake/scanners-server");
const realFetch = globalThis.fetch;

const ORDER = "00000000-0000-4000-8000-0000005c0001";
const BAG = "00000000-0000-4000-8000-0000005cb001";
const C = (n: number) => `00000000-0000-4000-8000-0000005cc0${String(n).padStart(2, "0")}`;
const CLAMP7 = "00000000-0000-4000-8000-0000005cf007";
const CLAMP8 = "00000000-0000-4000-8000-0000005cf008";
const DESK = "00000000-0000-4000-8000-0000005cf0d1";
const SC_SWIZZ = "00000000-0000-4000-8000-0000005ca001";   // Scanner 1, swizz's
const SC_OFITCH = "00000000-0000-4000-8000-0000005ca002";  // Scanner 2, ofitch's
const SC_ANYONE = "00000000-0000-4000-8000-0000005ca003";  // Scanner 3, no one's
const SC_OFF = "00000000-0000-4000-8000-0000005ca004";     // Scanner 4, switched off
const GONE = "00000000-0000-4000-8000-0000005ca0ff";       // never existed (removed meanwhile)

const card = (n: number, over: Row = {}): Row => ({
  id: C(n), order_id: ORDER, card_name: `Charizard ${n}`, card_set: "Base Set", card_year: "1999", card_number: `${n}/102`, variation: null,
  notes: null, photo_urls: [], catalog_image_url: null, tier: null, status: "active", completed: false, completed_at: null, current_round: 1,
  created_at: "2026-11-23T19:00:00+00:00", card_seq: n, card_code: `CD-5001-${String(n).padStart(2, "0")}`, bag_id: BAG,
  received_at: "2026-11-23T19:30:00+00:00", received_by: "swizz", awaiting_arrival: false, receiving_photo_urls: [], location_id: null,
  located_at: null, refunded_cents: 0, service_ids: [], slab_removal_selected: false, pregrade_selected: false, ...over,
});
const slot = (id: string, n: number): Row => ({
  id, code: `LOC-CLAMP-0${n}`, name: `CLAMP 0${n}`, kind: "station", station: "clamp", serial: n, stage: "Clamp Work", capacity: 1, sort: n,
  active: true, created_at: "2026-11-24T00:00:00+00:00",
});
const scannerRow = (id: string, name: string, prefix: string, assigned: string | null, active = true): Row => ({
  id, name, prefix, assigned_username: assigned, active, created_at: "2026-12-01T12:00:00+00:00", created_by: "swizz", last_scan_at: null, last_scan_by: null,
});

function seed() {
  mock.store.missingTables.clear();
  mock.store.load({
    tables: {
      orders: [{
        id: ORDER, order_number: "CD-5001", customer_name: "Pat Collector", customer_email: "pat@example.com", customer_phone: null, status: "in_progress",
        payment_status: "paid", restoration_tier: "premium", inbound_method: "self_ship", customer_notes: null,
        created_at: "2026-11-23T19:00:00+00:00", updated_at: "2026-11-23T19:00:00+00:00",
      }],
      tier_bags: [{
        id: BAG, order_id: ORDER, tier: "premium", batch: 1, bag_code: "CD-5001-G", received_on: "2026-11-23", due_date: "2026-12-14",
        due_status: "calculated", turnaround_days: 15, source: "receiving", created_at: "2026-11-23T19:30:00+00:00",
      }],
      cards: [card(1), card(2), card(3), card(4, { location_id: CLAMP8, located_at: "2026-11-30T10:00:00+00:00" })],
      order_events: [],
      locations: [
        slot(CLAMP7, 7), slot(CLAMP8, 8),
        { id: DESK, code: "LOC-DESK", name: "DESK", kind: "other", sort: 500, active: true, created_at: "2026-11-24T00:00:00+00:00" },
        { id: "00000000-0000-4000-8000-0000005cf0f1", code: "LOC-DONE", name: "Done", kind: "done", sort: 900, active: true, created_at: "2026-11-24T00:00:00+00:00" },
      ],
      card_moves: [],
      scanners: [
        scannerRow(SC_SWIZZ, "Scanner 1", "S1", "swizz"),
        scannerRow(SC_OFITCH, "Scanner 2", "S2", "ofitch"),
        scannerRow(SC_ANYONE, "Scanner 3", "S3", null),
        scannerRow(SC_OFF, "Scanner 4", "S4", null, false),
      ],
      admin_users: [
        { id: "00000000-0000-4000-8000-0000005caa01", username: "swizz", password_hash: "x", active: true, created_at: "2026-01-01T00:00:00+00:00" },
        { id: "00000000-0000-4000-8000-0000005caa02", username: "ofitch", password_hash: "x", active: true, created_at: "2026-01-01T00:00:00+00:00" },
      ],
      restoration_settings: [{ tier: "premium", display_name: "Gold", turnaround_min_days: 15, turnaround_max_days: 20 }],
      business_holidays: [],
    },
  });
}

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  // No real email: Resend's API answers here (a step email for a card going into a slot)
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      return new Response(JSON.stringify({ id: "email-1" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  moves = await import("@/lib/intake/tracking/moves");
  scanners = await import("@/lib/intake/scanners-server");
});

beforeEach(() => seed());

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

const rows = (t: string) => mock.store.table(t);
const cardRow = (n: number) => rows("cards").find((c) => c.id === C(n))!;
const scannerById = (id: string) => rows("scanners").find((s) => s.id === id)!;

// ─── The move routes check the scanner again ────────────────────────────

test("assign: another login's scanner is refused (409, plain words) and nothing is written", async () => {
  const res = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "swizz", scannerId: SC_OFITCH });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 409);
    assert.equal(res.error, "Scanner 2 belongs to ofitch. Sign in as ofitch to use it.");
  }
  assert.equal(cardRow(1).location_id, null, "the card didn't move");
  assert.equal(rows("card_moves").length, 0, "no history row");
  assert.equal(rows("order_events").length, 0, "no step");
  assert.equal(scannerById(SC_OFITCH).last_scan_at, null, "a refused scan isn't its last scan");
});

test("assign with the login's own scanner: moved, scanner_id stored, last scan stamped", async () => {
  const res = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "ofitch", scannerId: SC_OFITCH, sessionId: "00000000-0000-4000-8000-00000000abcd" });
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  assert.equal(cardRow(1).location_id, CLAMP7);
  const logged = rows("card_moves");
  assert.equal(logged.length, 1);
  assert.equal(logged[0].scanner_id, SC_OFITCH);
  assert.equal(logged[0].by, "ofitch");
  assert.equal(logged[0].session_id, "00000000-0000-4000-8000-00000000abcd");
  assert.equal(scannerById(SC_OFITCH).last_scan_by, "ofitch");
  assert.ok(scannerById(SC_OFITCH).last_scan_at, "last scan time stamped");
});

test("usernames match in any case; an unassigned scanner works for anyone", async () => {
  const mine = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "OFITCH", scannerId: SC_OFITCH });
  assert.equal(mine.ok, true, mine.ok ? "" : mine.error);
  const anyone = await moves.assignCards(admin, { locationCode: "LOC-DESK", cardIds: [C(2)], fromBag: true, by: "swizz", scannerId: SC_ANYONE });
  assert.equal(anyone.ok, true, anyone.ok ? "" : anyone.error);
  const logged = rows("card_moves").find((m) => m.card_id === C(2));
  assert.equal(logged?.scanner_id, SC_ANYONE);
  assert.equal(scannerById(SC_ANYONE).last_scan_by, "swizz");
});

test("a switched-off scanner is refused for everyone", async () => {
  const res = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "swizz", scannerId: SC_OFF });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 409);
    assert.match(res.error, /^Scanner 4 is switched off/);
  }
  assert.equal(cardRow(1).location_id, null);
  assert.equal(rows("card_moves").length, 0);
});

test("move, release and done refuse another login's scanner too, and store their own", async () => {
  const move = await moves.moveSlot(admin, { fromCode: "LOC-CLAMP-08", toCode: "LOC-CLAMP-07", cardIds: [C(4)], by: "swizz", scannerId: SC_OFITCH });
  assert.equal(move.ok, false);
  if (!move.ok) assert.equal(move.status, 409);
  const release = await moves.releaseCards(admin, { cardIds: [C(4)], fromCode: "LOC-CLAMP-08", by: "swizz", scannerId: SC_OFITCH });
  assert.equal(release.ok, false);
  if (!release.ok) assert.equal(release.error, "Scanner 2 belongs to ofitch. Sign in as ofitch to use it.");
  const done = await moves.markCardsDone(admin, { cardIds: [C(4)], fromCode: "LOC-CLAMP-08", by: "swizz", scannerId: SC_OFITCH });
  assert.equal(done.ok, false);
  if (!done.ok) assert.equal(done.status, 409);
  assert.equal(cardRow(4).location_id, CLAMP8, "still in CLAMP 08");
  assert.equal(cardRow(4).completed, false, "not done");
  assert.equal(rows("card_moves").length, 0);

  const ok = await moves.moveSlot(admin, { fromCode: "LOC-CLAMP-08", toCode: "LOC-CLAMP-07", cardIds: [C(4)], by: "swizz", scannerId: SC_SWIZZ });
  assert.equal(ok.ok, true, ok.ok ? "" : ok.error);
  const fin = await moves.markCardsDone(admin, { cardIds: [C(4)], fromCode: "LOC-CLAMP-07", by: "swizz", scannerId: SC_SWIZZ });
  assert.equal(fin.ok, true, fin.ok ? "" : fin.error);
  assert.deepEqual(rows("card_moves").map((m) => [m.action, m.scanner_id]), [["move", SC_SWIZZ], ["done", SC_SWIZZ]]);
});

test("no scanner sent (typed, a tap with no scan, another page): as before, no scanner_id", async () => {
  const res = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "swizz" });
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  assert.equal("scanner_id" in rows("card_moves")[0], false, "the column isn't even named");
  const nul = await moves.assignCards(admin, { locationCode: "LOC-DESK", cardIds: [C(2)], fromBag: true, by: "swizz", scannerId: null });
  assert.equal(nul.ok, true);
});

test("a scanner removed meanwhile is ignored (its prefix reads as unknown); a malformed id is 400", async () => {
  const gone = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "swizz", scannerId: GONE });
  assert.equal(gone.ok, true, gone.ok ? "" : gone.error);
  assert.equal("scanner_id" in rows("card_moves")[0], false);
  const bad = await moves.assignCards(admin, { locationCode: "LOC-DESK", cardIds: [C(2)], fromBag: true, by: "swizz", scannerId: "not-a-scanner" });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.status, 400);
});

test("checkScannerUse: the check every scan route makes (resolve's last scan stamp, the stages route)", async () => {
  assert.deepEqual(await scanners.checkScannerUse(admin, null, "swizz"), { ok: true, scannerId: null });
  assert.deepEqual(await scanners.checkScannerUse(admin, SC_SWIZZ, "swizz"), { ok: true, scannerId: SC_SWIZZ });
  assert.deepEqual(await scanners.checkScannerUse(admin, SC_SWIZZ, "ofitch"), {
    ok: false, status: 409, error: "Scanner 1 belongs to swizz. Sign in as swizz to use it.",
  });
  assert.equal(scannerById(SC_SWIZZ).last_scan_by, "swizz");
});

// ─── Before the migration ───────────────────────────────────────────────

test("before the scanners update: moves work as today, the scanner id is ignored, searches untouched, adding says why", async () => {
  mock.store.missingTables.add("scanners");
  const res = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "swizz", scannerId: SC_OFITCH });
  assert.equal(res.ok, true, res.ok ? "" : res.error);
  assert.equal(cardRow(1).location_id, CLAMP7);
  assert.equal("scanner_id" in rows("card_moves")[0], false, "no scanner_id written (the column doesn't exist yet)");
  const done = await moves.markCardsDone(admin, { cardIds: [C(1)], fromCode: "LOC-CLAMP-07", by: "swizz", scannerId: SC_SWIZZ });
  assert.equal(done.ok, true, done.ok ? "" : done.error);

  assert.deepEqual(await scanners.loadScanners(admin), []);
  assert.deepEqual(await scanners.loadScannerRows(admin), { available: false, rows: [], error: null });
  assert.equal(await scanners.withoutScannerPrefix(admin, "S2CD-5001-01"), "S2CD-5001-01");
  const add = await scanners.createScanner(admin, { name: "Scanner 5", prefix: "S5", by: "swizz" });
  assert.equal(add.ok, false);
  if (!add.ok) assert.match(add.error, /isn't applied yet/);
  assert.equal(scanners.isMissingScannerSchema({ code: "42703", message: "column card_moves.scanner_id does not exist" }), true);
});

// ─── Search boxes ───────────────────────────────────────────────────────

test("withoutScannerPrefix: a scan into a search box searches for the label's code", async () => {
  assert.equal(await scanners.withoutScannerPrefix(admin, "S2CD-5001-01"), "CD-5001-01");
  assert.equal(await scanners.withoutScannerPrefix(admin, "s1https://thecarddoc1.com/q/CD-5001-G"), "https://thecarddoc1.com/q/CD-5001-G");
  assert.equal(await scanners.withoutScannerPrefix(admin, "Snorlax"), "Snorlax");
  assert.equal(await scanners.withoutScannerPrefix(admin, "Pat Collector"), "Pat Collector");
  assert.equal(await scanners.withoutScannerPrefix(admin, undefined), undefined);
});

// ─── The Scanners page ──────────────────────────────────────────────────

test("add a scanner: name, prefix (unique in any case, not like our codes), the login it belongs to", async () => {
  const made = await scanners.createScanner(admin, { name: "  Scanner   5 ", prefix: " S5 ", assignedUsername: "OFITCH", by: "swizz" });
  assert.equal(made.ok, true, made.ok ? "" : made.error);
  if (made.ok) {
    assert.equal(made.scanner.name, "Scanner 5");
    assert.equal(made.scanner.prefix, "S5");
    assert.equal(made.scanner.assigned_username, "ofitch", "stored as the login is spelled");
    assert.equal(made.scanner.active, true);
    assert.equal(made.scanner.created_by, "swizz");
  }
  const dupe = await scanners.createScanner(admin, { name: "Scanner 6", prefix: "s2", by: "swizz" });
  assert.deepEqual(dupe, { ok: false, status: 409, error: "Scanner 2 already uses the prefix S2. Each scanner needs its own." });
  const ours = await scanners.createScanner(admin, { name: "Scanner 6", prefix: "CD", by: "swizz" });
  assert.equal(ours.ok, false);
  const nobody = await scanners.createScanner(admin, { name: "Scanner 6", prefix: "S6", assignedUsername: "someone", by: "swizz" });
  assert.deepEqual(nobody, { ok: false, status: 400, error: "There's no admin login called someone." });
  const unnamed = await scanners.createScanner(admin, { name: " ", prefix: "S6", by: "swizz" });
  assert.equal(unnamed.ok, false);
  const free = await scanners.createScanner(admin, { name: "Scanner 6", prefix: "S6", assignedUsername: "", by: "swizz" });
  assert.equal(free.ok && free.scanner.assigned_username, null);
});

test("give it to another login or no one, rename, switch off and on, a new prefix, remove", async () => {
  const give = await scanners.updateScanner(admin, { id: SC_ANYONE, assignedUsername: "swizz" });
  assert.equal(give.ok && give.scanner.assigned_username, "swizz");
  const refused = await moves.assignCards(admin, { locationCode: "LOC-CLAMP-07", cardIds: [C(1)], fromBag: true, by: "ofitch", scannerId: SC_ANYONE });
  assert.equal(refused.ok, false, "given to swizz now: ofitch can't switch to it");
  const free = await scanners.updateScanner(admin, { id: SC_ANYONE, assignedUsername: null });
  assert.equal(free.ok && free.scanner.assigned_username, null);
  const renamed = await scanners.updateScanner(admin, { id: SC_ANYONE, name: "Front desk scanner" });
  assert.equal(renamed.ok && renamed.scanner.name, "Front desk scanner");
  const off = await scanners.updateScanner(admin, { id: SC_ANYONE, active: false });
  assert.equal(off.ok && off.scanner.active, false);
  const on = await scanners.updateScanner(admin, { id: SC_ANYONE, active: true });
  assert.equal(on.ok && on.scanner.active, true);
  const taken = await scanners.updateScanner(admin, { id: SC_ANYONE, prefix: "S1" });
  assert.equal(taken.ok, false);
  if (!taken.ok) assert.equal(taken.status, 409);
  const same = await scanners.updateScanner(admin, { id: SC_ANYONE, prefix: "s3" });
  assert.equal(same.ok && same.scanner.prefix, "s3", "its own prefix in another case is fine");
  const removed = await scanners.deleteScanner(admin, SC_ANYONE);
  assert.deepEqual(removed, { ok: true });
  assert.equal(rows("scanners").some((s) => s.id === SC_ANYONE), false);
  assert.deepEqual(await scanners.deleteScanner(admin, SC_ANYONE), { ok: false, status: 404, error: "That scanner was removed already. Reload the page." });
  const missing = await scanners.updateScanner(admin, { id: SC_ANYONE, name: "x" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.status, 404);
});
