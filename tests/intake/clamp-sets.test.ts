/**
 * Clamp sets (lib/intake/tracking/locations.ts createClampSets): one physical
 * clamp carries CLAMP, HUMIDITY PRESS and DRYING labels with the same number,
 * so Places adds them together (owner, Dec 8 2026: "make sure that I can add
 * x amount of each and have it equal"). Against the in-memory Supabase
 * stand-in (tests/intake/harness/mock-supabase.mjs).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
let mock: Mock;
let admin: SupabaseClient;
let locations: typeof import("@/lib/intake/tracking/locations");
let stations: typeof import("@/lib/intake/tracking/stations");

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  locations = await import("@/lib/intake/tracking/locations");
  stations = await import("@/lib/intake/tracking/stations");
});
after(async () => {
  await mock?.close();
});

const slot = (station: string, label: string, stage: string, serial: number, over: Row = {}): Row => ({
  id: `00000000-0000-4000-8000-${station.length}${String(serial).padStart(11, "0")}`,
  code: `LOC-${label.replace(/ /g, "-")}-${String(serial).padStart(2, "0")}`, name: `${label} ${String(serial).padStart(2, "0")}`,
  kind: "station", station, serial, capacity: 1, stage, due_date: null, sort: serial, active: true, created_at: "2026-12-01T20:00:00Z", created_by: "gswizz", ...over,
});
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const serials = (station: string) => mock.store.table("locations").filter((l) => l.station === station).map((l) => l.serial as number).sort((a, b) => a - b);

test("a clamp set adds Clamp, Humidity Press and Drying with the same new numbers, after the highest any of them has", async () => {
  // Tonight's mix-up: Drying has 2 switched-off numbers past the others (56, 57)
  mock.store.load({
    tables: {
      locations: [
        ...range(1, 55).map((n) => slot("clamp", "CLAMP", "Clamp Work", n)),
        ...range(1, 55).map((n) => slot("humidity-press", "HUMIDITY PRESS", "Humidity Press", n)),
        ...range(1, 57).map((n) => slot("drying", "DRYING", "Book", n, n > 55 ? { active: false } : {})),
      ],
    },
  });
  const r = await locations.createClampSets(admin, { count: 3, by: "gswizz" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  if (!r.ok) return;
  assert.deepEqual([r.from, r.to, r.skipped], [58, 60, []]);
  // In label order: number by number, Clamp, Humidity Press, Drying
  assert.deepEqual(r.created.map((l) => l.name), [
    "CLAMP 58", "HUMIDITY PRESS 58", "DRYING 58",
    "CLAMP 59", "HUMIDITY PRESS 59", "DRYING 59",
    "CLAMP 60", "HUMIDITY PRESS 60", "DRYING 60",
  ]);
  assert.deepEqual(r.created.map((l) => [l.code, l.stage, l.capacity, l.kind]).slice(0, 3), [
    ["LOC-CLAMP-58", "Clamp Work", 1, "station"],
    ["LOC-HUMIDITY-PRESS-58", "Humidity Press", 1, "station"],
    ["LOC-DRYING-58", "Book", 1, "station"],
  ]);
  // All three end at the same number
  for (const s of stations.CLAMP_SET_STATIONS) assert.equal(Math.max(...serials(s)), 60, s);

  // The next set follows on for all three
  const next = await locations.createClampSets(admin, { count: 1, by: "gswizz" });
  assert.ok(next.ok && next.from === 61 && next.created.length === 3);
});

test("clamp sets: a count from 1 to 66 (66 x 3 = 198 slots); nothing else is made", async () => {
  mock.store.load({ tables: { locations: [] } });
  for (const count of [0, 67, 2.5, Number.NaN]) {
    const r = await locations.createClampSets(admin, { count, by: "gswizz" });
    assert.ok(!r.ok && r.status === 400, `count ${count}`);
  }
  assert.equal(mock.store.table("locations").length, 0);
  const first = await locations.createClampSets(admin, { count: 2, by: "gswizz" });
  assert.ok(first.ok && first.from === 1 && first.created.map((l) => l.name).join() === "CLAMP 01,HUMIDITY PRESS 01,DRYING 01,CLAMP 02,HUMIDITY PRESS 02,DRYING 02");
  // Other station types are left alone
  assert.ok(mock.store.table("locations").every((l) => stations.isClampSetStation(l.station as string)));
  assert.ok(stations.isClampSetStation("drying") && !stations.isClampSetStation("heat-press") && !stations.isClampSetStation(null));
});
