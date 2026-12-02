/**
 * Who did it (order_events.created_by, Dec 2 2026) through the real admin
 * routes, against the in-memory Supabase stand-in
 * (tests/intake/harness/mock-supabase.mjs). The admin is signed in the real
 * way: a session row whose SHA-256 matches the admin_session cookie, read by
 * getAdminSession() through next/headers' cookies(). Next.js's request
 * storage is answered here (getStore on its two AsyncLocalStorage
 * instances), so cookies() returns this test's cookie outside a server.
 * Nothing leaves the machine.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cardEditChanges, customerChanges, orderEditDetails, paymentMethodLabel } from "@/app/api/admin/_lib/history";
import { actorText, photoChange } from "@/lib/admin-actor";

type Row = Record<string, unknown>;
type Mock = { url: string; store: { table(name: string): Row[]; load(seed: { tables: Record<string, Row[]> }): void }; close(): Promise<void> };
type Ctx<K extends string> = { params: Promise<Record<K, string>> };
type Handler<K extends string> = (req: Request, ctx: Ctx<K>) => Promise<Response>;

const TOKEN = "f00dbabe".repeat(8);
const ADMIN = "gswizz";
const ADMIN_ID = "00000000-0000-4000-8000-00000000a001";
const ORDER = "00000000-0000-4000-8000-000000000a01";
const CARD = "00000000-0000-4000-8000-00000000ca01";
const PHOTO_1 = "https://example.test/storage/v1/object/public/card-photos/a.jpg";
const PHOTO_2 = "https://example.test/storage/v1/object/public/card-photos/b.jpg";

let mock: Mock;
/** The admin_session cookie the next request carries (null: signed out). */
let cookie: string | null = TOKEN;

let patchCard: Handler<"id">;
let addCard: Handler<"id">;
let editOrder: Handler<"id">;
let editCustomer: Handler<"id">;
let setPaymentMethod: Handler<"id">;
let saveNotes: Handler<"id">;

// ── Next.js request storage: cookies() reads this test's cookie ──────────────
const nodeRequire = createRequire(import.meta.url);
{
  const { workAsyncStorage } = nodeRequire("next/dist/server/app-render/work-async-storage.external.js");
  const { workUnitAsyncStorage } = nodeRequire("next/dist/server/app-render/work-unit-async-storage.external.js");
  const jar = {
    get: (name: string) => (name === "admin_session" && cookie ? { name, value: cookie } : undefined),
    getAll: () => (cookie ? [{ name: "admin_session", value: cookie }] : []),
    has: (name: string) => name === "admin_session" && !!cookie,
  };
  workAsyncStorage.getStore = () => ({ route: "/api/admin/test" });
  workUnitAsyncStorage.getStore = () => ({ type: "private-cache", cookies: jar });
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const json = (method: string, body: unknown) =>
  new Request("http://localhost/api/admin/test", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = <K extends string>(params: Record<K, string>): Ctx<K> => ({ params: Promise.resolve(params) });
const events = () => mock.store.table("order_events").filter((e) => e.order_id === ORDER);

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock } = (await import(harness)) as { startMock: (o: { port: number; quiet: boolean }) => Promise<Mock> };
  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";

  ({ PATCH: patchCard } = await import("@/app/api/admin/cards/[id]/route"));
  ({ POST: addCard } = await import("@/app/api/admin/orders/[id]/cards/route"));
  ({ PATCH: editOrder } = await import("@/app/api/admin/orders/[id]/edit/route"));
  ({ PATCH: editCustomer } = await import("@/app/api/admin/orders/[id]/customer/route"));
  ({ PATCH: setPaymentMethod } = await import("@/app/api/admin/orders/[id]/payment-method/route"));
  ({ POST: saveNotes } = await import("@/app/api/admin/orders/[id]/notes/route"));
});

after(async () => {
  await mock?.close();
});

beforeEach(() => {
  cookie = TOKEN;
  const created = "2026-12-01T15:00:00.000Z";
  mock.store.load({
    tables: {
      admin_users: [{ id: ADMIN_ID, username: ADMIN, password_hash: "pbkdf2$test$not-a-real-hash", active: true, created_at: created }],
      admin_sessions: [{
        token_hash: sha256(TOKEN), role: "admin", admin_user_id: ADMIN_ID, accountant_id: null, support_id: null,
        created_at: created, expires_at: "2099-01-01T00:00:00.000Z",
      }],
      accountant_access: [],
      support_access: [],
      orders: [{
        id: ORDER, order_number: "CD-2701", status: "received", payment_status: "paid", stripe_session_id: null,
        customer_name: "Ann Lee", customer_email: "ann@example.test", customer_phone: "2015550101",
        ship_from_address: { name: "Ann Lee", street1: "1 Main St", city: "Ramsey", state: "NJ", zip: "07446", country: "US" },
        ship_to_address: {}, subtotal_cents: 7499, total_cents: 7499, refunded_cents: 0, slab_crack_count: 0,
        instagram_feature: false, gift_card_discount_cents: 0, customer_notes: null, admin_notes: null,
        payment_method: null, restoration_photos: [], created_at: created,
      }],
      cards: [{
        id: CARD, order_id: ORDER, card_name: "Charizard", card_set: "Base", card_year: "1999", card_number: "4/102",
        estimated_value_cents: 5000, notes: null, photo_urls: [PHOTO_1], service_ids: [], completed: false,
        slab_removal_selected: false, pregrade_selected: false, status: "active", refunded_cents: 0, current_round: 1,
        awaiting_arrival: false, receiving_photo_urls: [], created_at: created,
      }],
      order_events: [],
      card_catalog: [],
    },
  });
});

// ── The routes ──────────────────────────────────────────────────────────────

test("card PATCH: one staff-only line naming the admin, with the fields changed and created_by", async () => {
  const res = await patchCard(
    json("PATCH", { card_name: "Charizard Holo", estimated_value_cents: 8000, photo_urls: [PHOTO_1, PHOTO_2], card_set: "Base" }),
    ctx({ id: CARD }),
  );
  assert.equal(res.status, 200, await res.clone().text());
  const card = mock.store.table("cards").find((c) => c.id === CARD)!;
  assert.equal(card.card_name, "Charizard Holo");

  const lines = events();
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.equal(line.event_type, "card_edited");
  assert.equal(line.is_customer_visible, false);
  assert.equal(line.created_by, ADMIN);
  assert.equal(
    line.description,
    "Card 'Charizard' edited by gswizz: name (now 'Charizard Holo'), value ($50.00 → $80.00), photos (+1)",
  );
  const meta = line.metadata as { card_id: string; changes: Record<string, { from: unknown; to: unknown }> };
  assert.equal(meta.card_id, CARD);
  assert.deepEqual(Object.keys(meta.changes).sort(), ["card_name", "estimated_value_cents", "photo_urls"]);
  assert.deepEqual(meta.changes.estimated_value_cents, { from: 5000, to: 8000 });
});

test("card PATCH that changes nothing writes no line; signed out changes nothing", async () => {
  const same = await patchCard(json("PATCH", { card_name: "Charizard", card_set: "Base", photo_urls: [PHOTO_1] }), ctx({ id: CARD }));
  assert.equal(same.status, 200);
  assert.equal(events().length, 0);

  cookie = null;
  const out = await patchCard(json("PATCH", { card_name: "Blastoise" }), ctx({ id: CARD }));
  assert.equal(out.status, 401);
  assert.equal(mock.store.table("cards").find((c) => c.id === CARD)!.card_name, "Charizard");
  assert.equal(events().length, 0);
});

test("card PATCH: photos removed and notes cleared read as such", async () => {
  mock.store.table("cards")[0].notes = "corner crease";
  const res = await patchCard(json("PATCH", { photo_urls: [], notes: "" }), ctx({ id: CARD }));
  assert.equal(res.status, 200);
  const [line] = events();
  assert.equal(line.description, "Card 'Charizard' edited by gswizz: notes (cleared), photos (−1)");
  assert.equal(line.created_by, ADMIN);
});

test("card added on the order page: a staff-only line with created_by", async () => {
  const res = await addCard(json("POST", { card_name: "Pikachu" }), ctx({ id: ORDER }));
  assert.equal(res.status, 200, await res.clone().text());
  const { card } = (await res.json()) as { card: { id: string } };
  const [line] = events();
  assert.equal(line.event_type, "card_added");
  assert.equal(line.description, "Card 'Pikachu' added by gswizz");
  assert.equal(line.is_customer_visible, false);
  assert.equal(line.created_by, ADMIN);
  assert.deepEqual(line.metadata, { card_id: card.id });
});

test("order edit records created_by and names the admin and what changed", async () => {
  const res = await editOrder(
    json("PATCH", { cards: [{ id: CARD, name: "Charizard 1st" }, { id: null, name: "Pikachu" }], notes: "Rush please", due_date: null }),
    ctx({ id: ORDER }),
  );
  assert.equal(res.status, 200, await res.clone().text());
  const lines = events();
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.equal(line.event_type, "order_edited");
  assert.equal(line.created_by, ADMIN);
  assert.equal(line.is_customer_visible, false);
  assert.equal(
    line.description,
    "Order updated by gswizz: 2 cards, total unchanged. added 'Pikachu'; renamed 'Charizard' → 'Charizard 1st'; notes changed",
  );
});

test("customer details edit: staff-only line with the fields and created_by", async () => {
  const res = await editCustomer(
    json("PATCH", {
      customer_name: "Ann Lee", customer_email: "ann.lee@example.test", customer_phone: "2015550101",
      street1: "2 Oak Ave", street2: "", city: "Ramsey", state: "NJ", zip: "07446",
    }),
    ctx({ id: ORDER }),
  );
  assert.equal(res.status, 200, await res.clone().text());
  const [line] = events();
  assert.equal(line.event_type, "customer_info_edited");
  assert.equal(line.created_by, ADMIN);
  assert.equal(line.is_customer_visible, false);
  assert.equal(line.description, "Customer details edited by gswizz: email ('ann@example.test' → 'ann.lee@example.test'), address");
});

test("Paid via change: staff-only line naming both methods", async () => {
  const res = await setPaymentMethod(json("PATCH", { paymentMethod: "venmo" }), ctx({ id: ORDER }));
  assert.equal(res.status, 200, await res.clone().text());
  const [line] = events();
  assert.equal(line.event_type, "payment_method_changed");
  assert.equal(line.description, "Paid via changed by gswizz: not set → Venmo");
  assert.equal(line.created_by, ADMIN);
  // The same method again: nothing new
  await setPaymentMethod(json("PATCH", { paymentMethod: "venmo" }), ctx({ id: ORDER }));
  assert.equal(events().length, 1);
});

test("restoration notes: the first save is the held line (by the admin), a later edit gets its own line", async () => {
  const first = await saveNotes(json("POST", { notes: "Pressed twice." }), ctx({ id: ORDER }));
  assert.equal(first.status, 200, await first.clone().text());
  let lines = events();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].event_type, "completion_notes_held");
  assert.equal(lines[0].created_by, ADMIN);

  const second = await saveNotes(json("POST", { notes: "Pressed three times." }), ctx({ id: ORDER }));
  assert.equal(second.status, 200);
  lines = events();
  assert.equal(lines.length, 2);
  const edit = lines.find((e) => e.event_type === "completion_notes_saved")!;
  assert.equal(edit.description, "Restoration notes edited by gswizz");
  assert.equal(edit.created_by, ADMIN);
  assert.equal(edit.is_customer_visible, false);

  // Saved again unchanged: no new line
  await saveNotes(json("POST", { notes: "Pressed three times." }), ctx({ id: ORDER }));
  assert.equal(events().length, 2);
});

// ── The wording (pure) ──────────────────────────────────────────────────────

test("history wording: changes, photos, names", () => {
  assert.equal(photoChange(["a", "b"], ["b", "c", "d"]), "+2/−1");
  assert.equal(photoChange(["a"], ["a"]), "");
  assert.equal(actorText(null), "admin");
  assert.equal(actorText(" gswizz "), "gswizz");
  assert.equal(paymentMethodLabel("gift_card"), "Gift Card");
  assert.equal(paymentMethodLabel(null), "not set");
  // Empty text and null are the same value
  assert.deepEqual(cardEditChanges({ card_set: null, notes: "" }, { card_set: "", notes: null }), []);
  assert.deepEqual(cardEditChanges({ photo_urls: ["a", "b"] }, { photo_urls: ["b", "a"] }).map((c) => c.text), ["photos (reordered)"]);
  assert.deepEqual(
    customerChanges({ customer_phone: "" }, { customer_phone: "2015550101" }).map((c) => c.text),
    ["phone (none → '2015550101')"],
  );
  assert.deepEqual(
    orderEditDetails({ before: [{ id: "c1", card_name: "A" }, { id: "c2", card_name: "B" }], cards: [{ id: "c1", name: "A" }], dueBefore: "2026-12-10", dueAfter: "2026-12-12" }),
    ["removed 'B'", "due date 2026-12-10 → 2026-12-12"],
  );
});
