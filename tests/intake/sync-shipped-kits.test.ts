/**
 * Kit orders in the ship queue's tracking sync (lib/intake/shipping/ship-scan.ts):
 * "the kits that have labels printed and have been scanned by in by usps
 * should not be in ship queue anymore" (owner, Dec 1 2026). Against the
 * in-memory Supabase stand-in (tests/intake/harness/mock-supabase.mjs), with
 * Shippo's tracking stubbed (a TrackPort, or Shippo's REST answer at fetch
 * for the cron route) and Resend caught at fetch. No real database, Shippo
 * or email.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { TrackInfo, TrackEvent } from "@/lib/intake/shipping/ship-scan-rules";
import type { TrackPort } from "@/lib/intake/shipping/ship-scan";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void; missingTables: Set<string> };
  close(): Promise<void>;
};

let mock: Mock;
let admin: SupabaseClient;
let scan: typeof import("@/lib/intake/shipping/ship-scan");
let rules: typeof import("@/lib/intake/shipping/ship-scan-rules");
let kitStatus: typeof import("@/lib/kit-order-status");
const sent: { to: unknown; subject: string }[] = [];
const realFetch = globalThis.fetch;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Dec 1 2026, 6:30 PM in New York. */
const NOW = new Date("2026-12-01T23:30:00Z");
const now = () => NOW;
const OLD = "2026-11-24T15:00:00.000Z"; // bought Tue Nov 24: more than 2 business days before Dec 1
const RECENT = new Date(NOW.getTime() - 5 * 60_000).toISOString();

// Kit orders
const K1 = id(1); // processing, label bought at checkout, USPS has it (TRANSIT)
const K2 = id(2); // processing, label still PRE_TRANSIT
const K3 = id(3); // cancelled (refunded): never checked
const K4 = id(4); // processing, label bought 5 minutes ago
const K5 = id(5); // processing, already DELIVERED
const K6 = id(6); // paid, no label yet (on the Kits tab, nothing to track)
const K7 = id(7); // shipped already (staff bought the label)
const K8 = id(8); // processing, refunded in full
const K9 = id(9); // processing, an older label saved without a labels list

const label = (n: string, createdAt: string, over: Row = {}): Row => ({
  labelUrl: `https://shippo.test/${n}.pdf`, trackingNumber: n, carrier: "USPS", trackingUrl: `https://tools.usps.com/track?n=${n}`, createdAt, ...over,
});
const kit = (kid: string, num: number, over: Row = {}): Row => ({
  id: kid, order_number: num, stripe_session_id: `cs_${num}`, customer_name: "Pat Reyes", customer_email: `k${num}@example.com`, customer_phone: "555-0100",
  shipping_address: { street1: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" },
  items: [{ product_id: "kit-basic", product_name: "Restoration Kit", quantity: 1, price_cents: 4999 }],
  subtotal_cents: 4999, shipping_cents: 599, total_cents: 5598, refunded_cents: 0, status: "processing",
  tracking_number: null, return_label_url: null, labels: null, carrier: null, affiliate_code: null, shipped_at: null,
  created_at: "2026-11-24T14:59:00.000Z", ...over,
});
const withLabel = (n: string, createdAt = OLD, over: Row = {}): Row => ({
  labels: [label(n, createdAt)], return_label_url: `https://shippo.test/${n}.pdf`, tracking_number: n, ...over,
});

function seed() {
  mock.store.load({
    tables: {
      shop_orders: [
        kit(K1, 640, withLabel("9334K1")),
        kit(K2, 641, withLabel("9334K2")),
        kit(K3, 642, { ...withLabel("9334K3"), status: "cancelled", refunded_cents: 5598 }),
        kit(K4, 643, withLabel("9334K4", RECENT)),
        kit(K5, 644, withLabel("9334K5")),
        kit(K6, 645, { status: "paid" }),
        kit(K7, 646, { ...withLabel("9334K7"), status: "shipped", shipped_at: "2026-11-25T15:00:00.000Z" }),
        kit(K8, 647, { ...withLabel("9334K8"), refunded_cents: 5598 }),
        kit(K9, 648, { return_label_url: "https://shippo.test/9334K9.pdf", tracking_number: "9334K9" }),
      ],
      orders: [],
      bag_shipments: [],
      tier_bags: [],
      order_events: [],
      store_config: [],
    },
  });
}

// ─── Shippo's tracking, stubbed ──────────────────────────────────────────────

const ev = (status: string, details: string, date: string): TrackEvent => ({ status, details, date });
const LABEL_CREATED = ev("PRE_TRANSIT", "Shipping Label Created, USPS Awaiting Item", "2026-11-24T15:05:00Z");
const ACCEPTED = ev("TRANSIT", "Accepted at USPS Origin Facility", "2026-12-01T20:12:00Z");
const preTransit = (): TrackInfo => ({ status: LABEL_CREATED, history: [LABEL_CREATED] });
const inTransit = (): TrackInfo => {
  const latest = ev("TRANSIT", "Arrived at USPS Regional Facility", "2026-12-01T23:00:00Z");
  return { status: latest, history: [LABEL_CREATED, ACCEPTED, latest] };
};
const deliveredTrack = (): TrackInfo => {
  const latest = ev("DELIVERED", "Delivered, In/At Mailbox", "2026-12-01T22:00:00Z");
  return { status: latest, history: [LABEL_CREATED, ACCEPTED, latest] };
};

/** Tracking by number (anything else: still PRE_TRANSIT); an Error is thrown as Shippo failing. */
let tracks: Record<string, TrackInfo | Error> = {};
/** Runs while a number's tracking is read (e.g. staff cancelling the kit at that moment). */
let during: Record<string, () => void> = {};
const trackCalls: string[] = [];
const track: TrackPort = async (n, carrier) => {
  trackCalls.push(`${carrier}:${n}`);
  during[n]?.();
  const t = tracks[n];
  if (t instanceof Error) throw t;
  return t ?? preTransit();
};
const run = (over: Parameters<typeof scan.syncShippedFromTracking>[1] = {}) =>
  scan.syncShippedFromTracking(admin, { limit: 100, concurrency: 3, budgetMs: 30_000, ...over }, { track, now, preview: false });

const kitRow = (kid: string) => mock.store.table("shop_orders").find((k) => k.id === kid)!;
/** The Ship Queue's Kits tab query (app/admin/ship-queue/page.tsx). */
const kitsTab = async () => {
  const { data, error } = await admin.from("shop_orders").select("id")
    .or("status.eq.processing,and(status.eq.paid,return_label_url.is.null)");
  assert.equal(error, null);
  return (data ?? []).map((k) => k.id as string);
};

const shippoTrackJson = (n: string, info: TrackInfo) => {
  const status = (e: TrackEvent, i: number) => ({
    object_created: e.date, object_updated: e.date, object_id: `trk_${n}_${i}`, status: e.status, status_details: e.details, status_date: e.date,
    location: { city: "Austin", state: "TX", zip: "78701", country: "US" },
  });
  return { carrier: "usps", tracking_number: n, messages: [], eta: null, tracking_status: info.status ? status(info.status, 99) : null, tracking_history: info.history.map(status) };
};

before(async () => {
  process.env.SHIPPO_API_TOKEN ??= "shippo_test_dummy";
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  const resendBase = process.env.RESEND_BASE_URL ?? "https://api.resend.com";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(resendBase) || url.startsWith("https://api.resend.com")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push({ to: body.to, subject: body.subject });
      return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.includes("goshippo.com")) {
      const u = new URL(url);
      const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
      const m = /\/tracks\/([^/]+)\/([^/]+)\/?$/.exec(u.pathname);
      if (method === "GET" && m) {
        const n = decodeURIComponent(m[2]);
        trackCalls.push(`${m[1]}:${n}`);
        const t = tracks[n];
        if (t instanceof Error) return new Response(JSON.stringify({ detail: t.message }), { status: 500, headers: { "Content-Type": "application/json" } });
        return new Response(JSON.stringify(shippoTrackJson(n, t ?? preTransit())), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`a test reached Shippo: ${method} ${url}`);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  admin = createClient(mock.url, "service-role-test-key", { auth: { persistSession: false } });
  scan = await import("@/lib/intake/shipping/ship-scan");
  rules = await import("@/lib/intake/shipping/ship-scan-rules");
  kitStatus = await import("@/lib/kit-order-status");
});

beforeEach(() => {
  seed();
  sent.length = 0;
  trackCalls.length = 0;
  tracks = {};
  during = {};
  mock.store.missingTables.clear();
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

// ─── The pure rules ──────────────────────────────────────────────────────────

test("kitLabel: the newest label's tracking, carrier and purchase time; none without a label", () => {
  assert.deepEqual(rules.kitLabel(kitRow(K1)), { trackingNumber: "9334K1", carrier: "USPS", boughtAt: OLD });
  assert.equal(rules.kitLabel(kitRow(K6)), null, "no label yet");
  // An older label saved without a labels list: the order's columns and created_at
  assert.deepEqual(rules.kitLabel(kitRow(K9)), { trackingNumber: "9334K9", carrier: null, boughtAt: "2026-11-24T14:59:00.000Z" });
  // A second label bought: the newest one
  const two = { labels: [label("OLD1", "2026-11-20T15:00:00Z", { carrier: "UPS" }), label("NEW2", "2026-11-28T15:00:00Z")], tracking_number: "NEW2", return_label_url: "x" };
  assert.deepEqual(rules.kitLabel(two), { trackingNumber: "NEW2", carrier: "USPS", boughtAt: "2026-11-28T15:00:00Z" });
  // No tracking column: the newest entry's
  assert.equal(rules.kitLabel({ labels: [label("ONLY", OLD)] })?.trackingNumber, "ONLY");
  // The Kits tab's amber pill: bought more than 2 business days ago
  assert.equal(rules.isNotScannedYet(rules.kitLabel(kitRow(K2))!.boughtAt, NOW), true);
  assert.equal(rules.isNotScannedYet(rules.kitLabel(kitRow(K4))!.boughtAt, NOW), false);
  assert.equal(scan.kitCode({ id: K1, order_number: 640 }), "K640");
  assert.equal(scan.kitCode({ id: K1, order_number: null }), K1.slice(0, 8));
});

// ─── The sync ────────────────────────────────────────────────────────────────

test("a kit at PRE_TRANSIT stays on the Kits tab, flagged Not scanned yet; nothing changes", async () => {
  const before = mock.store.table("shop_orders").map((k) => ({ ...k }));
  const r = await run();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.shipped, []);
  assert.deepEqual(mock.store.table("shop_orders"), before);
  assert.equal(sent.length, 0);
  // Checked: the processing kits with a label, not the one bought 5 minutes ago, the cancelled, shipped, unlabelled or refunded ones
  assert.deepEqual([...trackCalls].sort(), ["usps:9334K1", "usps:9334K2", "usps:9334K5", "usps:9334K9"]);
  assert.equal(r.checked, 4);
  assert.ok(r.notScanned.some((x) => x.code === "K641" && x.purchasedAt === OLD));
  assert.ok(!r.notScanned.some((x) => x.code === "K643"), "bought 5 minutes ago");
  assert.ok((await kitsTab()).includes(K2));
});

test("a kit at TRANSIT is marked shipped through Mark as Shipped's code and leaves the Kits tab", async () => {
  tracks["9334K1"] = inTransit();
  const r = await run();
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.shipped, ["K640"]);
  assert.equal(kitRow(K1).status, "shipped");
  // The label and its tracking are untouched
  assert.equal(kitRow(K1).tracking_number, "9334K1");
  assert.equal((kitRow(K1).labels as unknown[]).length, 1);
  // Mark as Shipped sends no email for a kit (the customer had the tracking number at checkout): neither does the sync
  assert.equal(sent.length, 0);
  // Kit orders have no history table: nothing goes into the restoration orders' history
  assert.equal(mock.store.table("order_events").length, 0);
  assert.ok(!r.notScanned.some((x) => x.code === "K640"));
  const tab = await kitsTab();
  assert.ok(!tab.includes(K1), "gone from the Kits tab");
  assert.ok(tab.includes(K2) && tab.includes(K6), "the rest stay");
  // Exactly what the person's button writes
  seed();
  const byHand = await kitStatus.setKitOrderStatus(admin, { id: K1, status: "shipped" });
  assert.deepEqual(byHand, { ok: true });
  assert.equal(kitRow(K1).status, "shipped");
});

test("a kit Shippo says is delivered already: shipped, then delivered as sync-delivered moves kits", async () => {
  tracks["9334K5"] = deliveredTrack();
  const r = await run();
  assert.deepEqual([r.shipped, r.delivered], [["K644"], ["K644"]]);
  assert.equal(kitRow(K5).status, "delivered");
  assert.equal(sent.length, 0);
  assert.equal(kitRow(K1).status, "processing");
});

test("cancelled, shipped and fully refunded kits are skipped, and a kit cancelled while its tracking is read stays cancelled", async () => {
  for (const n of ["9334K3", "9334K7", "9334K8", "9334K4"]) tracks[n] = inTransit();
  const r = await run();
  for (const n of ["9334K3", "9334K7", "9334K8", "9334K4"]) assert.ok(!trackCalls.some((c) => c.endsWith(`:${n}`)), `${n} not looked up`);
  assert.deepEqual(r.shipped, []);
  assert.deepEqual([kitRow(K3).status, kitRow(K7).status, kitRow(K8).status, kitRow(K4).status], ["cancelled", "shipped", "processing", "processing"]);

  // Cancel & Refund claims the kit as cancelled at the moment the sync reads its tracking
  seed();
  tracks["9334K1"] = inTransit();
  during["9334K1"] = () => { kitRow(K1).status = "cancelled"; };
  const raced = await run();
  assert.deepEqual(raced.shipped, []);
  assert.equal(kitRow(K1).status, "cancelled");
  assert.deepEqual(raced.errors, []);

  // The shared code never moves a cancelled kit, with or without the sync's condition
  assert.deepEqual(await kitStatus.setKitOrderStatus(admin, { id: K3, status: "shipped" }), { ok: false, httpStatus: 409, error: "This order was cancelled." });
  assert.deepEqual(await kitStatus.setKitOrderStatus(admin, { id: K3, status: "shipped", onlyIfCurrent: "processing" }), { ok: false, httpStatus: 409, error: "This order was cancelled." });
  assert.deepEqual(await kitStatus.setKitOrderStatus(admin, { id: id(99), status: "shipped" }), { ok: false, httpStatus: 404, error: "Order not found" });
  assert.deepEqual(await kitStatus.setKitOrderStatus(admin, { id: K7, status: "shipped", onlyIfCurrent: "processing" }), { ok: true, skipped: true, current: "shipped" });
  assert.equal(kitRow(K3).status, "cancelled");
});

test("running twice (one after the other, or at once) changes nothing more", async () => {
  tracks["9334K1"] = inTransit();
  const first = await run();
  assert.deepEqual(first.shipped, ["K640"]);
  const snapshot = mock.store.table("shop_orders").map((k) => ({ ...k }));
  const second = await run();
  assert.deepEqual(second.shipped, []);
  assert.deepEqual(mock.store.table("shop_orders"), snapshot);
  assert.equal(trackCalls.filter((c) => c === "usps:9334K1").length, 1, "a shipped kit isn't looked up again");
  assert.equal(sent.length, 0);

  // Two at once (a cron run and the button): marked once
  seed();
  const both = await Promise.all([run(), run()]);
  assert.equal(both.flatMap((x) => x.shipped).filter((c) => c === "K640").length, 1);
  assert.equal(kitRow(K1).status, "shipped");
  assert.equal(sent.length, 0);
});

test("one Shippo error doesn't stop the rest", async () => {
  tracks["9334K1"] = new Error("Shippo timed out");
  tracks["9334K2"] = inTransit();
  tracks["9334K9"] = inTransit();
  const r = await run({ concurrency: 1 });
  assert.ok(r.ok);
  assert.deepEqual(r.errors, [{ code: "K640", error: "Shippo timed out" }]);
  assert.deepEqual([...r.shipped].sort(), ["K641", "K648"]);
  assert.deepEqual([kitRow(K1).status, kitRow(K2).status, kitRow(K9).status], ["processing", "shipped", "shipped"]);
  assert.ok(r.notScanned.some((x) => x.code === "K640"), "still not known to be scanned");
});

test("kits share the run's budget: at most `limit` labels a run", async () => {
  const limited = await run({ limit: 2 });
  assert.equal(limited.checked, 2);
  assert.equal(limited.unfinished, 2);
});

test("Check tracking now's answer and the cron route list kits by their order number", async () => {
  tracks["9334K1"] = inTransit();
  const r = await run();
  const answer = scan.checkTrackingAnswer(r);
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.shipped, ["K640"]);
  assert.ok((answer.body.notScanned as { code: string }[]).some((x) => x.code === "K641"));
  assert.equal(scan.checkTrackingAnswer({ ...r, ok: false, error: "boom" }).status, 500);

  // The cron route, with the real Shippo client (answered at fetch)
  seed();
  trackCalls.length = 0;
  const { GET } = await import("@/app/api/cron/sync-shipped/route");
  const was = process.env.CRON_SECRET;
  try {
    process.env.CRON_SECRET = "cron-test-secret";
    tracks["9334K2"] = inTransit();
    const res = await GET(new Request("https://shop.example.test/api/cron/sync-shipped", { headers: { authorization: "Bearer cron-test-secret" } }));
    const body = await res.json() as { ok: boolean; shipped: string[] };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.ok(body.shipped.includes("K641"), JSON.stringify(body));
    assert.ok(trackCalls.includes("usps:9334K2"));
    assert.equal(kitRow(K2).status, "shipped");
    assert.equal(sent.length, 0);
  } finally {
    if (was === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = was;
  }
});
