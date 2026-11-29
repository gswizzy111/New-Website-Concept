import { isDay, toNyDate, weekday } from "@/lib/intake/business-days";
import { bagCode, followingTiers, isDngTier, normalizeTier, tierDisplayName, tierLetter, tierRank } from "@/lib/intake/codes";
import { computeDueDate } from "@/lib/intake/due-dates";
import { isBagComplete, keepsHistoricalCompletion } from "@/lib/intake/stage-plan";
import { isOpenBagsPlace, isReadyToShipPlace, isWithBag } from "@/lib/intake/tracking/bag-home";
import type { LocationKind } from "@/lib/intake/tracking/types";

/**
 * Changing the tier of cards already in a tier bag (owner, Nov 28 2026: "I
 * want to be able to change tiers after recieiving the cards even if its
 * already in the system"), worked out without the database. Pure (safe in
 * client components and tests); the server side is lib/intake/retier.ts.
 *
 * A card in a bag moves INTO THE ORDER'S BAG FOR ITS NEW TIER: the order's
 * bag of that tier that can still take cards (not in the Ready to ship bin;
 * an unfinished one first, then one received the same day, then the lowest
 * batch), else a new bag with the next Bag ID for that tier (CD-2549-G, or
 * CD-2549-G2 when a G exists that can't take cards), dated like a receipt:
 * the tier's turnaround from the day the cards arrived. Its Card ID, place,
 * steps, photos, notes, done state, price and payment stay as they are.
 */

/** What the tier routes answer with 409 { moveNeeded: true, plan, error } before anything is written. */
export type MovePlan = {
  /** The cards that change bag (refunded cards that go along are left out), by card number. */
  cards: { id: string; name: string; cardCode: string | null }[];
  /** One per bag the cards leave; `willBeRemoved`: it is left empty and goes away. */
  from: { bagId: string; bagCode: string; tier: string; willBeRemoved: boolean }[];
  /**
   * The bag they go into (`dueDate` yyyy-mm-dd: the new bag's, or the
   * existing bag's). `passedOver`: the order's bags of that tier that have a
   * return label (bought or being bought, or shipped): no card goes in a
   * labeled package, so the cards go in another bag (a new one when none).
   */
  to: { bagCode: string; tier: string; tierName: string; isNew: boolean; dueDate: string | null; passedOver?: string[] };
};

/** One move done (200 { ok: true, moves: MoveResult[] }). */
export type MoveResult = {
  /** `place` (extra, optional): where that bag is or goes, "Open bags box, under R", "on shelf DUE MON DEC 7". */
  to: { bagId: string; bagCode: string; isNew: boolean; dueDate: string | null; place?: string | null };
  from: { bagId: string; bagCode: string; removed: boolean }[];
  /** Bag IDs whose label must be printed now: the bag the cards went into, then the old bags that still exist. */
  reprint: string[];
};

export type RetierOrder = { id: string; order_number: string; status: string | null; payment_status: string | null; restoration_tier: string | null };
export type RetierCard = {
  id: string;
  card_name: string | null;
  card_code: string | null;
  card_seq: number | null;
  tier: string | null;
  status: string | null;
  completed: boolean | null;
  completed_at?: string | null;
  bag_id: string | null;
  received_at: string | null;
  /** cards.location_id (null: in the bag); undefined when the tracking columns aren't there. */
  location_id?: string | null;
};
export type RetierBag = {
  id: string;
  tier: string;
  batch: number;
  bag_code: string;
  received_on: string | null;
  due_date: string | null;
  due_status: string | null;
  completed_at: string | null;
  source: string | null;
  location_id?: string | null;
};
/** A place as the bag rules read it. */
export type RetierPlace = { code: string; kind: LocationKind };
/** A bag's live return label (bag_shipments claimed / purchased / shipped / delivered), by bag id. */
export type RetierLabels = ReadonlyMap<string, string>;

/**
 * Why cards can't leave a bag that has its return label (plain words): the
 * label lists what is in the package, so no card moves out of it.
 */
export function labelLockText(bagCode: string, status: string): string {
  if (status === "claimed") return `Bag ${bagCode}'s return label is being bought right now, so its cards can't move to another tier's bag.`;
  if (status === "shipped" || status === "delivered") return `Bag ${bagCode} has shipped already, so its cards can't move to another tier's bag.`;
  return `Bag ${bagCode} already has its return label, so its cards can't move to another tier's bag.`;
}

export type RetierKind = "card" | "order";

/** The bag the cards go into. */
export type RetierTarget = {
  /** The bag to reuse; null = make it. */
  existingId: string | null;
  code: string;
  tier: string;
  batch: number;
  /** A new bag's received day: the earliest day the moving cards arrived. */
  receivedOn: string | null;
  dueDate: string | null;
  dueStatus: string | null;
  turnaroundDays: number | null;
  source: "receiving" | "migration";
  /** A reused bag that was finished: the not-done cards reopen it. */
  reopens: boolean;
  /** A card that moves is out of its bag (a holder, a desk): the bag goes in the Open bags box. */
  toOpenBags: boolean;
};

export type RetierPlan = {
  tier: string;
  tierName: string;
  /** Every card that changes bag (refunded cards that go along with their bag included). */
  moving: { cardId: string; fromBagId: string }[];
  view: MovePlan;
  target: RetierTarget;
};

export type RetierPlanResult = { ok: true; plan: RetierPlan | null } | { ok: false; status: number; error: string };

const isRefunded = (c: Pick<RetierCard, "status">) => c.status === "refunded";
const cardWord = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

/** "Charizard", else its Card ID, else "This card". */
export function cardLabel(c: Pick<RetierCard, "card_name" | "card_code">): string {
  return c.card_name?.trim() || c.card_code || "This card";
}

/** (lib/intake/codes.ts followingTiers: the tiers that follow the order's; a restoration order's prep cards keep prep) */
export { followingTiers };

/**
 * The cards whose tier is `to` once the order's tier changes from `from` to
 * `to`, as PATCH /api/admin/orders/[id]/tier writes it: cards with no tier of
 * their own follow the order; when the tier changes, so do cards carrying the
 * old order tier (`followingTiers`: a prep order's prep cards under either
 * name); cards with their own tier keep it (and count when it is `to`
 * already), prep cards of a restoration order included.
 */
export function orderScope(cards: readonly Pick<RetierCard, "id" | "tier">[], from: string | null, to: string): string[] {
  const target = normalizeTier(to);
  const changes = from !== to;
  const follows = new Set(followingTiers(from));
  return cards.filter((c) => {
    const own = c.tier?.trim() ? c.tier : null;
    const after = own === null || (changes && follows.has(own)) ? target : normalizeTier(own);
    return after === target;
  }).map((c) => c.id);
}

/** The words for an order that can't have its cards moved: null when it can. */
export function orderClosedText(order: Pick<RetierOrder, "status" | "payment_status">): string | null {
  const why =
    order.status === "cancelled" ? "is cancelled" :
    order.status === "shipped_back" ? "was shipped back already" :
    order.status === "delivered" ? "was delivered already" :
    order.payment_status === "refunded" ? "was refunded" : null;
  return why ? `This order ${why}, so its cards can't move to another tier's bag.` : null;
}

/** The day a bagged card arrived: its bag's received day, else the New York day of its receipt. */
function arrivedOn(card: Pick<RetierCard, "received_at">, bag: Pick<RetierBag, "received_on"> | undefined): string | null {
  return (bag && isDay(bag.received_on) ? bag.received_on : null) ?? toNyDate(card.received_at);
}

/**
 * Plan a tier change for the cards in `scope` (their tier is `tier` after it:
 * one card, or orderScope for an order). Answers plan null when no bagged
 * card of the scope sits in a bag of another tier (nothing to move: the tier
 * changes as before), a refusal (409) when cards would move but can't, else
 * the move. Refused: an order cancelled, shipped back, delivered or refunded;
 * for one card, a card that is done or refunded; for an order, a card that is
 * done (change the others one at a time). For an order, refunded cards go
 * along with the cards of their bag (so no bag is left holding only them)
 * and never move alone. `turnarounds` / `holidays` date a new bag.
 */
export function planRetier(input: {
  kind: RetierKind;
  order: RetierOrder;
  /** Every card of the order. */
  cards: readonly RetierCard[];
  /** Every bag of the order. */
  bags: readonly RetierBag[];
  /** The places the bags and cards are at, by id. */
  places?: ReadonlyMap<string, RetierPlace>;
  /** The bags with a live return label (a labeled bag gives no card and takes none). */
  labels?: RetierLabels;
  scope: readonly string[];
  tier: string;
  tierNames?: Readonly<Record<string, string>>;
  turnarounds?: Readonly<Record<string, number | null>>;
  holidays?: ReadonlySet<string>;
}): RetierPlanResult {
  const { kind, order, cards, bags, places = new Map(), labels = new Map(), tierNames } = input;
  const tier = normalizeTier(input.tier);
  if (!tier) return { ok: false, status: 400, error: "Invalid tier" };
  const bagById = new Map(bags.map((b) => [b.id, b]));
  const inScope = new Set(input.scope);
  const wrongBag = cards.filter((c) => inScope.has(c.id) && c.bag_id && bagById.has(c.bag_id) && normalizeTier(bagById.get(c.bag_id)!.tier) !== tier);
  if (!wrongBag.length) return { ok: true, plan: null };

  const closed = orderClosedText(order);
  if (closed) return { ok: false, status: 409, error: closed };
  // A bag with its return label keeps its cards: the label (customs, insurance) is for what is in it
  const locked = [...new Set(wrongBag.filter((c) => !isRefunded(c)).map((c) => c.bag_id!))].find((id) => labels.has(id));
  if (locked) return { ok: false, status: 409, error: labelLockText(bagById.get(locked)!.bag_code, labels.get(locked)!) };

  const live = wrongBag.filter((c) => !isRefunded(c));
  if (kind === "card") {
    const c = wrongBag[0];
    if (isRefunded(c)) return { ok: false, status: 409, error: `${cardLabel(c)} was refunded, so its tier can't change.` };
    if (c.completed) return { ok: false, status: 409, error: `${cardLabel(c)} is marked done, so its tier can't change.` };
  } else {
    const done = live.filter((c) => c.completed);
    if (done.length === 1) {
      const c = done[0];
      const code = c.card_code ? ` (${c.card_code})` : "";
      return { ok: false, status: 409, error: `${cardLabel(c)}${code} is marked done, so the order's tier can't change: it would have to leave bag ${bagById.get(c.bag_id!)!.bag_code}. Change the other cards' tiers one at a time instead.` };
    }
    if (done.length > 1) {
      const codes = done.map((c) => c.card_code ?? cardLabel(c)).join(", ");
      return { ok: false, status: 409, error: `${done.length} cards that would move are marked done (${codes}), so the order's tier can't change. Change the other cards' tiers one at a time instead.` };
    }
  }
  // Refunded cards never move alone; they go along with the live cards of their bag
  if (!live.length) return { ok: true, plan: null };
  const liveBags = new Set(live.map((c) => c.bag_id!));
  const moving = wrongBag.filter((c) => !isRefunded(c) || liveBags.has(c.bag_id!));
  const movingIds = new Set(moving.map((c) => c.id));

  // The bags they leave, fastest tier first, then by batch
  const fromBags = [...new Set(moving.map((c) => c.bag_id!))].map((id) => bagById.get(id)!)
    .sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || a.tier.localeCompare(b.tier) || a.batch - b.batch);
  const from: MovePlan["from"] = fromBags.map((b) => ({
    bagId: b.id,
    bagCode: b.bag_code,
    tier: b.tier,
    willBeRemoved: cards.filter((c) => c.bag_id === b.id).every((c) => movingIds.has(c.id)),
  }));

  // The day they arrived (the earliest, when they come from bags received on different days)
  const days = live.map((c) => arrivedOn(c, bagById.get(c.bag_id!))).filter((d): d is string => !!d).sort();
  const receivedOn = days[0] ?? null;

  // A card at a holder or desk is out of its bag: the bag it goes into is then filed in the Open bags box
  const placeOf = (id: string | null | undefined): RetierPlace | null => (id ? places.get(id) ?? { code: "", kind: "other" } : null);
  const anyOut = moving.some((c) => !isWithBag(placeOf(c.location_id)));

  // The bag they go into: one of the order's bags of the new tier that can take cards, else a new one
  const cardsIn = (bagId: string) => cards.filter((c) => c.bag_id === bagId);
  const finished = (b: RetierBag) => !!b.completed_at || isBagComplete(cardsIn(b.id));
  const passedOver = bags.filter((b) => normalizeTier(b.tier) === tier && labels.has(b.id)).map((b) => b.bag_code);
  const canTake = (b: RetierBag) => {
    if (normalizeTier(b.tier) !== tier) return false;
    // No card goes in a package that has its return label
    if (labels.has(b.id)) return false;
    if (isReadyToShipPlace(placeOf(b.location_id))) return false;
    return !(b.completed_at && keepsHistoricalCompletion(b, order.status));
  };
  const reuse = bags.filter(canTake).sort((a, b) =>
    Number(finished(a)) - Number(finished(b))
    || Number(a.received_on !== receivedOn) - Number(b.received_on !== receivedOn)
    || a.batch - b.batch)[0];

  let target: RetierTarget;
  if (reuse) {
    target = {
      existingId: reuse.id, code: reuse.bag_code, tier, batch: reuse.batch, receivedOn: reuse.received_on,
      dueDate: reuse.due_date, dueStatus: reuse.due_status, turnaroundDays: null,
      source: reuse.source === "migration" ? "migration" : "receiving",
      reopens: finished(reuse),
      toOpenBags: anyOut && !isOpenBagsPlace(placeOf(reuse.location_id)),
    };
  } else {
    // Batches count per letter, as receiving numbers them (two unknown tiers never share a Bag ID)
    const letter = tierLetter(tier);
    const used = new Set(bags.map((b) => b.bag_code.toUpperCase()));
    let batch = 1 + Math.max(0, ...bags.filter((b) => tierLetter(b.tier) === letter).map((b) => b.batch));
    while (used.has(bagCode(order.order_number, tier, batch))) batch++;
    // A Historical Order Setup bag's cards stay historical (past turnaround settings are unknown: the date is for review)
    const source = fromBags.every((b) => b.source === "migration") ? "migration" : "receiving";
    const due = computeDueDate({
      receivedOn,
      turnaroundDays: input.turnarounds?.[tier] ?? null,
      holidays: input.holidays ?? new Set<string>(),
      historical: source === "migration",
      tier,
    });
    target = {
      existingId: null, code: bagCode(order.order_number, tier, batch), tier, batch, receivedOn,
      dueDate: due.due_date, dueStatus: due.due_status, turnaroundDays: due.turnaround_days,
      source, reopens: false, toOpenBags: anyOut,
    };
  }

  const shown = moving.filter((c) => !isRefunded(c))
    .sort((a, b) => (a.card_seq ?? Number.MAX_SAFE_INTEGER) - (b.card_seq ?? Number.MAX_SAFE_INTEGER) || (a.id < b.id ? -1 : 1));
  const tierName = tierDisplayName(tier, tierNames);
  return {
    ok: true,
    plan: {
      tier,
      tierName,
      moving: moving.map((c) => ({ cardId: c.id, fromBagId: c.bag_id! })),
      target,
      view: {
        cards: shown.map((c) => ({ id: c.id, name: cardLabel(c), cardCode: c.card_code })),
        from,
        to: { bagCode: target.code, tier, tierName, isNew: !target.existingId, dueDate: target.dueDate, ...(passedOver.length ? { passedOver } : {}) },
      },
    },
  };
}

// ─── Words ───────────────────────────────────────────────────────────────────

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "due Mon Dec 7" (", 2027" when not this year), "no due date yet". `today`: New York's day. */
export function dueWords(day: string | null | undefined, today: string): string {
  if (!isDay(day)) return "no due date yet";
  const [y, m, d] = day.split("-").map(Number);
  const year = isDay(today) && today.slice(0, 4) === day.slice(0, 4) ? "" : `, ${y}`;
  return `due ${WEEKDAYS[weekday(day)]} ${MONTHS[m - 1]} ${d}${year}`;
}

/** "bag CD-2549-P", "bags CD-2549-P, CD-2549-P2". */
function bagsWord(codes: readonly string[]): string {
  return `${codes.length === 1 ? "bag" : "bags"} ${codes.join(", ")}`;
}

/** "CD-2549-G (new bag, due Mon Dec 7)" / "CD-2549-G (due Mon Dec 14)"; a DO NOT WORK bag "CD-2549-X (new bag, no work)". */
function toWords(to: Pick<MovePlan["to"], "bagCode" | "isNew" | "dueDate"> & { tier?: string | null }, today: string, newWord = "new bag"): string {
  const due = isDngTier(to.tier) ? "no work" : dueWords(to.dueDate, today);
  return `${to.bagCode} (${to.isNew ? `${newWord}, ` : ""}${due})`;
}

/**
 * The 409's one sentence before a move (nothing written yet): "Charizard is in
 * bag CD-2549-P: changing its tier to Gold moves it to bag CD-2549-G (new bag,
 * due Mon Dec 7)."; an order: "3 cards are in bag CD-2549-P: changing the
 * order to Gold moves them to bag CD-2549-G (new bag, due Mon Dec 7)."
 */
export function moveNeededText(kind: RetierKind, plan: MovePlan, today: string): string {
  const codes = plan.from.map((f) => f.bagCode);
  const one = plan.cards.length === 1;
  const who = one ? plan.cards[0].name : cardWord(plan.cards.length);
  const change = kind === "card" ? `changing ${one ? "its" : "their"} tier` : "changing the order";
  const passed = plan.to.passedOver?.length
    ? plan.to.passedOver.length === 1
      ? ` Bag ${plan.to.passedOver[0]} has its return label already, so no card goes in it.`
      : ` Bags ${plan.to.passedOver.join(", ")} have their return labels already, so no card goes in them.`
    : "";
  return `${who} ${one ? "is" : "are"} in ${bagsWord(codes)}: ${change} to ${plan.to.tierName} moves ${one ? "it" : "them"} to bag ${toWords(plan.to, today)}.${passed}`;
}

/** The move part of the staff-only tier_changed line. */
export type MovedWords = {
  /** Live cards moved (refunded ones that went along aren't counted). */
  count: number;
  /** The one card's name, when one card moved. */
  name: string | null;
  fromCodes: string[];
  removedCodes: string[];
  to: { bagCode: string; isNew: boolean; dueDate: string | null; tier?: string | null };
};

/**
 * The staff-only order_events 'tier_changed' line:
 *   card  "Charizard: tier changed from Platinum to Gold by gavin; moved from bag CD-2549-P to CD-2549-G (new, due Mon Dec 7); bag CD-2549-P was left empty and removed"
 *   order "Tier changed from Platinum to Gold by gavin; 3 cards moved from bag CD-2549-P to CD-2549-G (new, due Mon Dec 7)"
 * Without a move it is the line the routes always wrote. A move with the
 * tier already right (a card left in a bag of another tier) says "moved ...
 * to match its Gold tier".
 */
export function retierEventText(input: {
  kind: RetierKind;
  /** The card's name (card changes). */
  name?: string | null;
  fromLabel: string;
  toLabel: string;
  by: string | null;
  tierChanged: boolean;
  moved?: MovedWords | null;
  today: string;
}): string {
  const by = input.by ?? "admin";
  const m = input.moved && input.moved.count > 0 ? input.moved : null;
  const where = m ? `from ${bagsWord(m.fromCodes)} to ${toWords(m.to, input.today, "new")}` : "";
  const removed = m?.removedCodes.length
    ? `; ${bagsWord(m.removedCodes)} ${m.removedCodes.length === 1 ? "was" : "were"} left empty and removed`
    : "";
  const head = input.kind === "card" ? `${input.name ?? "Card"}: ` : "";
  if (input.tierChanged) {
    const base = `${head}${input.kind === "card" ? "tier" : "Tier"} changed from ${input.fromLabel} to ${input.toLabel} by ${by}`;
    if (!m) return base;
    const what = input.kind === "card" ? "moved" : `${m.count === 1 && m.name ? m.name : cardWord(m.count)} moved`;
    return `${base}; ${what} ${where}${removed}`;
  }
  if (!m) return `${head}tier ${input.toLabel} kept by ${by}`;
  if (input.kind === "card") return `${head}moved ${where} to match its ${input.toLabel} tier, by ${by}${removed}`;
  return `${m.count === 1 && m.name ? m.name : cardWord(m.count)} moved ${where} to match the order's ${input.toLabel} tier, by ${by}${removed}`;
}
