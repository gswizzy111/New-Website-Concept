import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { effectiveTier } from "@/lib/intake/codes";
import { loadLabelBags } from "@/lib/intake/labels/data";
import { loadPreparePlan, prepareLabels } from "@/lib/intake/prepare-labels";
import { receiveCards } from "@/lib/intake/receiving";
import { shelvesFor } from "@/lib/intake/tracking/shelf";
import { JARVIS_ACTOR } from "@/lib/jarvis";

/**
 * Jarvis checks in cards that came in the mail or over the counter (owner,
 * Dec 15 2026: his mom says who the package is from and which cards are in it;
 * the cards are marked received and the baggy labels print). The same code as
 * the "Cards arrived: receive and print" button: Card IDs, tier bags with due
 * dates, Cards Received and its customer email. Anything staff would have to
 * decide (not paid, refunded, no tier) is refused and said out loud.
 */

type CheckInCard = {
  id: string;
  card_name: string | null;
  tier: string | null;
  status: string | null;
  bag_id: string | null;
  awaiting_arrival: boolean | null;
};

/** Orders whose cards can be checked in; the rest are unpaid, finished or cancelled. */
const OPEN_ORDERS = ["awaiting_cards", "received", "in_progress"];
const RECENT_DAYS = 14;

export type OrdersToCheckIn = {
  /** Orders with cards that aren't checked in yet. */
  waiting: { id: string; orderNumber: string; customer: string | null; ordered: string; paid: boolean; awaitingCards: boolean; cards: { id: string; name: string }[] }[];
  /** Orders with cards checked in during the last two weeks, newest first (to print their labels again). */
  recent: { id: string; orderNumber: string; customer: string | null }[];
};

/** What Jarvis matches "a package from ..." to, for the copy that has no access to the database. Reads only. */
export async function ordersToCheckIn(admin: SupabaseClient, now = new Date()): Promise<OrdersToCheckIn> {
  const orders = await fetchAll((from, to) =>
    admin.from("orders").select("id, order_number, customer_name, created_at, status, payment_status").in("status", OPEN_ORDERS).order("created_at").order("id").range(from, to));
  const cards = new Map<string, { id: string; name: string; waiting: boolean; came: string }[]>();
  for (let i = 0; i < orders.length; i += 100) {
    const ids = orders.slice(i, i + 100).map((o) => o.id);
    const rows = await fetchAll((from, to) =>
      admin.from("cards").select("id, order_id, card_name, status, bag_id, completed, received_at").in("order_id", ids).order("created_at").order("id").range(from, to));
    for (const c of rows) {
      const waiting = c.status !== "refunded" && !c.bag_id && !c.completed;
      cards.set(c.order_id, [...(cards.get(c.order_id) ?? []), { id: c.id, name: name(c), waiting, came: (c.bag_id && c.received_at) || "" }]);
    }
  }
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString();
  const who = (o: (typeof orders)[number]) => ({ id: o.id, orderNumber: o.order_number, customer: o.customer_name?.trim() || null });
  return {
    waiting: orders.map((o) => ({
      ...who(o), ordered: String(o.created_at).slice(0, 10), paid: o.payment_status === "paid", awaitingCards: o.status === "awaiting_cards",
      cards: (cards.get(o.id) ?? []).filter((c) => c.waiting).map((c) => ({ id: c.id, name: c.name })),
    })).filter((o) => o.cards.length),
    recent: orders.map((o) => ({ ...who(o), came: (cards.get(o.id) ?? []).map((c) => c.came).sort().at(-1) ?? "" }))
      .filter((o) => o.came >= since).sort((a, b) => b.came.localeCompare(a.came)).map(({ id, orderNumber, customer }) => ({ id, orderNumber, customer })),
  };
}

/** An order that isn't back with its owner yet, for "pull up ...": who it is from and which cards are on it. */
export type CurrentOrder = { id: string; orderNumber: string; customer: string | null; cards: string[] };

/** So the owner's Jarvis can tell which order he means without searching. Newest first. Reads only. */
export async function currentOrders(admin: SupabaseClient): Promise<CurrentOrder[]> {
  const orders = await fetchAll((from, to) =>
    admin.from("orders").select("id, order_number, customer_name, created_at").in("status", [...OPEN_ORDERS, "completed"])
      .order("created_at", { ascending: false }).order("id").range(from, to));
  const groups = Array.from({ length: Math.ceil(orders.length / 100) }, (_, i) => orders.slice(i * 100, i * 100 + 100).map((o) => o.id));
  const rows = (await Promise.all(groups.map((ids) => fetchAll((from, to) =>
    admin.from("cards").select("order_id, card_name, status").in("order_id", ids).order("created_at").order("id").range(from, to))))).flat();
  const cards = new Map<string, string[]>();
  for (const c of rows) if (c.status !== "refunded") cards.set(c.order_id, [...(cards.get(c.order_id) ?? []), name(c)]);
  return orders.map((o) => ({ id: o.id, orderNumber: o.order_number, customer: o.customer_name?.trim() || null, cards: cards.get(o.id) ?? [] }));
}

export type JarvisBag = { id: string; tier: string; cards: string[] };

export type JarvisCheckIn = {
  orderNumber: string;
  customer: string | null;
  /** The cards to check in now. */
  here: string[];
  /** The order's other cards that aren't checked in: not in this package. */
  missing: string[];
  /** Bags the order has already (to print their labels again). */
  bags: JarvisBag[];
  /** Why it can't be checked in by voice. */
  blocked?: string;
  emailsCustomer: boolean;
  /** Everything above that matters, for POST: it must still be the same then. */
  seen: string;
};

type Fail = { ok: false; status: number; error: string };
const name = (c: { card_name: string | null }) => c.card_name?.trim() || "a card with no name";
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

async function bagsOf(admin: SupabaseClient, orderId: string): Promise<JarvisBag[]> {
  const { bags, error } = await loadLabelBags(admin, { orderId });
  if (error) throw new Error(error);
  return bags.filter((b) => b.cards.length).map((b) => ({ id: b.id, tier: b.tierName, cards: b.cards.map((c) => c.name.trim() || "a card with no name") }));
}

async function load(admin: SupabaseClient, orderId: string, cardIds: "all" | readonly string[]) {
  const loaded = await loadPreparePlan(admin, orderId);
  if (!loaded.ok) return loaded;
  const { plan } = loaded;
  const [order, rows, bags] = await Promise.all([
    admin.from("orders").select("customer_name, customer_email, restoration_tier").eq("id", orderId).single(),
    fetchAll<CheckInCard>((from, to) =>
      admin.from("cards").select("id, card_name, tier, status, bag_id, awaiting_arrival").eq("order_id", orderId).order("created_at").order("id").range(from, to)),
    bagsOf(admin, orderId),
  ]);
  if (order.error) throw new Error(order.error.message);

  const waiting = rows.filter((c) => c.status !== "refunded" && !c.bag_id);
  if (cardIds !== "all" && cardIds.some((id) => !rows.some((c) => c.id === id))) {
    return { ok: false, status: 400, error: "One of those cards isn't on this order." } satisfies Fail;
  }
  const here = cardIds === "all" ? waiting : waiting.filter((c) => cardIds.includes(c.id));
  const missing = waiting.filter((c) => !here.includes(c));

  // An order already marked received: the button bags all its cards that came with it, never a part of them
  const later = new Set(plan.addedLater.map((c) => c.id));
  const together = plan.mode === "bag_in_shop" ? waiting.filter((c) => !c.awaiting_arrival && !later.has(c.id)) : [];
  const noTier = new Set([...plan.tierQuestions, ...plan.addedLaterQuestions].filter((q) => q.needsAnswer).flatMap((q) => q.cardIds));
  for (const c of here) if (c.awaiting_arrival && !effectiveTier(c.tier, order.data.restoration_tier)) noTier.add(c.id);
  const untiered = here.filter((c) => noTier.has(c.id));

  let blocked: string | undefined;
  if (plan.refunded) blocked = "This order was refunded.";
  else if (plan.mode === "not_allowed") blocked = plan.reason ?? "This order can't be checked in.";
  else if (here.length && plan.payment !== "paid") blocked = "This order hasn't been paid.";
  else if (here.length && together.some((c) => !here.includes(c))) {
    blocked = `This order is already marked received, so its ${together.length} cards have to be checked in together: ${list(together.map(name))}.`;
  } else if (untiered.length) blocked = `The order doesn't say which tier ${list(untiered.map(name))} ${untiered.length === 1 ? "is" : "are"}.`;

  const emailsCustomer = !blocked && !!here.length && plan.mode === "receive_first" && !!order.data.customer_email?.trim();
  const info: JarvisCheckIn = {
    orderNumber: plan.orderNumber,
    customer: order.data.customer_name?.trim() || null,
    here: here.map(name),
    missing: missing.map(name),
    bags,
    ...(blocked ? { blocked } : {}),
    emailsCustomer,
    seen: JSON.stringify([plan.mode, emailsCustomer, here.map((c) => c.id), missing.map((c) => c.id)]),
  };
  return { ok: true as const, info, plan, here };
}

/** What Jarvis reads back before asking "Is that right?". Reads only. `cardIds`: the cards in the package, or every card not checked in yet. */
export async function jarvisCheckIn(admin: SupabaseClient, orderId: string, cardIds: "all" | readonly string[]): Promise<({ ok: true } & JarvisCheckIn) | Fail> {
  const l = await load(admin, orderId, cardIds);
  return l.ok ? { ok: true, ...l.info } : l;
}

export type JarvisCheckedIn = {
  ok: true;
  /** The bags the cards went into: the labels to print. */
  bags: JarvisBag[];
  emailed: boolean;
  /** Something staff should know (the order's status or the email didn't go through). */
  message?: string;
};

/** After the yes: checks the cards in, only while `seen` still matches what was read back. */
export async function checkInForJarvis(
  admin: SupabaseClient,
  input: { orderId: string; cardIds: "all" | readonly string[]; seen: string },
): Promise<JarvisCheckedIn | Fail> {
  const l = await load(admin, input.orderId, input.cardIds);
  if (!l.ok) return l;
  const { info, plan, here } = l;
  if (info.blocked) return { ok: false, status: 409, error: info.blocked };
  if (info.seen !== input.seen) return { ok: false, status: 409, error: "That order just changed, so nothing was checked in. Ask me again." };
  if (!here.length) return { ok: false, status: 409, error: "Those cards are already checked in." };

  // Cards left out of an earlier package (awaiting_arrival) go through the Receive button's own code; the rest through "Print labels"
  const late = here.filter((c) => c.awaiting_arrival).map((c) => c.id);
  const rest = here.filter((c) => !c.awaiting_arrival).map((c) => c.id);
  let emailed = false;
  let message: string | undefined;
  if (rest.length) {
    const r = await prepareLabels(admin, { orderId: input.orderId, confirmReceive: true, onlyArrived: rest, includeAddedLater: rest, by: JARVIS_ACTOR });
    if (!r.ok) return { ok: false, status: r.status, error: r.error };
    emailed = r.response.emailed;
    if (plan.mode === "receive_first" && !r.response.orderStatusChanged) message = "The order may still say Awaiting Cards. Check its page.";
    else if (info.emailsCustomer && !emailed) message = "The customer's email didn't go out.";
  }
  if (late.length) {
    const r = await receiveCards(admin, { orderId: input.orderId, cardIds: late, by: JARVIS_ACTOR, markOthersAwaiting: false });
    if (!r.ok) return { ok: false, status: r.status, error: r.error };
    await shelvesFor(admin, r.bags, JARVIS_ACTOR);
  }

  const { data: after, error } = await admin.from("cards").select("bag_id").in("id", here.map((c) => c.id));
  if (error) throw new Error(error.message);
  const into = new Set((after ?? []).map((c) => c.bag_id));
  return { ok: true, bags: (await bagsOf(admin, input.orderId)).filter((b) => into.has(b.id)), emailed, ...(message ? { message } : {}) };
}
