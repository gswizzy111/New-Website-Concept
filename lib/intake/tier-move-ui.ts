import { isDay, nyToday, weekday } from "@/lib/intake/business-days";
import { followingTiers, normalizeTier } from "@/lib/intake/codes";

/**
 * Changing the tier of a card that is already in a tier bag, from the admin
 * pages (owner, Nov 28 2026: "I want to be able to change tiers after
 * recieiving the cards even if its already in the system."). The card moves
 * into the order's bag for the new tier (lib/intake/retier.ts). This module
 * is the pages' side, pure (safe in client components and tests): how the
 * tier routes' answers are read, and the words of the confirm and the result
 * that TierMoveDialog (components/intake/tier-move-dialog.tsx) shows.
 *
 * Routes: PATCH /api/admin/cards/[id]/tier and /api/admin/orders/[id]/tier,
 * body `{ tier, confirmMove? }`:
 * - 200 `{ ok: true }`: changed, nothing bagged moved (as before).
 * - 409 `{ moveNeeded: true, plan, error }`: bagged cards would move; nothing
 *   was written. The page asks, then sends `confirmMove: true`.
 * - 200 `{ ok: true, moves }`: moved (`moves: []` when a repeat found nothing
 *   left to move).
 * - Anything else: `{ error }`, shown as it is.
 */

/** What would move (409 `plan`): the cards, the bags they leave and the bag they go into. */
export type TierMovePlan = {
  cards: { id: string; name: string; cardCode: string | null }[];
  from: { bagId: string; bagCode: string; tier: string; willBeRemoved: boolean }[];
  /**
   * `dueDate`: yyyy-mm-dd, or null when the tier has no turnaround set.
   * `passedOver`: bags of the tier that have their return label (no card goes in them).
   */
  to: { bagCode: string; tier: string; tierName: string; isNew: boolean; dueDate: string | null; passedOver?: string[] };
};

/**
 * One move done (200 `moves[]`). `reprint`: bag ids whose label must be
 * printed now. `to.place` (optional): where that bag is or goes, as the done
 * flow words it ("Open bags box, under R", "on shelf DUE MON DEC 7").
 */
export type TierMoveResult = {
  to: { bagId: string; bagCode: string; isNew: boolean; dueDate: string | null; place?: string | null };
  from: { bagId: string; bagCode: string; removed: boolean }[];
  reprint: string[];
};

/** A tier route's answer, as the pages act on it. */
export type TierReply =
  | { kind: "changed" }
  | { kind: "moved"; moves: TierMoveResult[] }
  | { kind: "confirm"; plan: TierMovePlan; message: string }
  | { kind: "refused"; error: string };

/** Card or order: what the dialog's words are about. */
export type TierMoveScope = "card" | "order";

/** The request body. */
export function tierRequest(tier: string, confirmMove = false): { tier: string; confirmMove?: true } {
  return confirmMove ? { tier, confirmMove: true } : { tier };
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const dayOrNull = (v: unknown): string | null => (isDay(v) ? v : null);

function readPlan(v: unknown): TierMovePlan | null {
  if (!isObj(v) || !Array.isArray(v.cards) || !Array.isArray(v.from) || !isObj(v.to)) return null;
  const to = v.to;
  if (!isStr(to.bagCode) || !isStr(to.tier)) return null;
  const cards = v.cards.filter(isObj).filter((c) => isStr(c.id)).map((c) => ({
    id: c.id as string,
    name: isStr(c.name) ? c.name : "",
    cardCode: isStr(c.cardCode) ? c.cardCode : null,
  }));
  const from = v.from.filter(isObj).filter((b) => isStr(b.bagId) && isStr(b.bagCode)).map((b) => ({
    bagId: b.bagId as string,
    bagCode: b.bagCode as string,
    tier: isStr(b.tier) ? b.tier : "",
    willBeRemoved: b.willBeRemoved === true,
  }));
  return {
    cards,
    from,
    to: {
      bagCode: to.bagCode,
      tier: to.tier,
      tierName: isStr(to.tierName) && to.tierName.trim() ? to.tierName : to.tier,
      isNew: to.isNew === true,
      dueDate: dayOrNull(to.dueDate),
      ...(Array.isArray(to.passedOver) && to.passedOver.some(isStr) ? { passedOver: to.passedOver.filter(isStr) } : {}),
    },
  };
}

function readMove(v: unknown): TierMoveResult | null {
  if (!isObj(v) || !isObj(v.to) || !isStr(v.to.bagId) || !isStr(v.to.bagCode)) return null;
  const place = isStr(v.to.place) && v.to.place.trim() ? v.to.place.trim() : null;
  return {
    to: { bagId: v.to.bagId, bagCode: v.to.bagCode, isNew: v.to.isNew === true, dueDate: dayOrNull(v.to.dueDate), ...(place ? { place } : {}) },
    from: (Array.isArray(v.from) ? v.from : [])
      .filter(isObj)
      .filter((b) => isStr(b.bagId) && isStr(b.bagCode))
      .map((b) => ({ bagId: b.bagId as string, bagCode: b.bagCode as string, removed: b.removed === true })),
    reprint: (Array.isArray(v.reprint) ? v.reprint : []).filter(isStr),
  };
}

/**
 * Reads a tier route's answer. `status` null: no answer (the request
 * failed); `confirming`: it was the confirmed move (safe to send again: a
 * card is never moved twice).
 */
export function readTierReply(status: number | null, body: unknown, confirming = false): TierReply {
  if (status === null) {
    return {
      kind: "refused",
      error: confirming
        ? "No answer from the server. Check the connection, then tap the button again: a card is never moved twice."
        : "No connection. Check it, then try again.",
    };
  }
  const b = isObj(body) ? body : {};
  if (status >= 200 && status < 300) {
    if (Array.isArray(b.moves)) return { kind: "moved", moves: b.moves.map(readMove).filter((m): m is TierMoveResult => !!m) };
    return { kind: "changed" };
  }
  if (status === 409 && b.moveNeeded === true) {
    const plan = readPlan(b.plan);
    if (plan) return { kind: "confirm", plan, message: isStr(b.error) ? b.error : "" };
  }
  if (status === 401) return { kind: "refused", error: "You're signed out. Sign in again, then try again." };
  return { kind: "refused", error: isStr(b.error) && b.error.trim() ? b.error : `Couldn't change the tier (${status}).` };
}

// ── Which changes ask the server for a plan first ────────────────────────────

/**
 * A card's tier change goes straight to the server (which answers with the
 * move to confirm, writing nothing) when the card is in a bag and its tier
 * really changes; any other change keeps the page's own "Switch …?" confirm.
 */
export function cardChangeAsksServer(card: { bagged: boolean; tier: string | null }, to: string): boolean {
  return card.bagged && normalizeTier(card.tier) !== normalizeTier(to);
}

/**
 * An order's tier change moves bagged cards (the order route's rule, as
 * cardsMovedByOrderTier in lib/intake/tier-lock.ts): a bagged card follows
 * the order when it has no tier of its own or the old order tier (a prep
 * order's prep cards under either name: followingTiers; a restoration
 * order's prep cards keep prep), and moves when that changes its tier.
 * `baggedTiers`: the own tier (cards.tier) of each bagged card.
 */
export function orderChangeAsksServer(baggedTiers: readonly (string | null)[], from: string | null, to: string): boolean {
  const follows = new Set(followingTiers(from));
  return baggedTiers.some((t) => {
    const own = t?.trim() ? t : null;
    if (own !== null && !follows.has(own)) return false;
    return normalizeTier(own ?? from) !== normalizeTier(to);
  });
}

// ── Words ────────────────────────────────────────────────────────────────────

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "due Mon Dec 7" (the year only when it isn't this year's: "due Mon Jan 4, 2027"), "no due date yet". */
export function dueWords(day: string | null | undefined, today: string = nyToday()): string {
  if (!isDay(day)) return "no due date yet";
  const [y, m, d] = day.split("-").map(Number);
  const year = isDay(today) && today.slice(0, 4) === day.slice(0, 4) ? "" : `, ${y}`;
  return `due ${WEEKDAYS[weekday(day)]} ${MONTHS[m - 1]} ${d}${year}`;
}

/** A card's name for a sentence: its name, else its Card ID, else "this card". */
function cardName(c: { name: string; cardCode: string | null }): string {
  return c.name.trim() || c.cardCode || "this card";
}

/** "A and B", "A, B and C". */
function andList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * "Charizard", "Charizard and Blastoise", "Charizard, Blastoise and
 * Venusaur", "Charizard, Blastoise, Venusaur and 4 more"; a name that
 * appears twice gets its Card ID ("Charizard (CD-2549-03)").
 */
export function cardNames(cards: readonly { name: string; cardCode: string | null }[], max = 3): string {
  const names = cards.map(cardName);
  const repeated = new Set(names.filter((n, i) => names.indexOf(n) !== i));
  const words = cards.map((c, i) => (repeated.has(names[i]) && c.cardCode && c.cardCode !== names[i] ? `${names[i]} (${c.cardCode})` : names[i]));
  if (words.length > max + 1) return `${words.slice(0, max).join(", ")} and ${words.length - max} more`;
  return andList(words);
}

/** "bag CD-2549-P", "bags CD-2549-P and CD-2549-S". */
export function bagWords(codes: readonly string[]): string {
  const unique = [...new Set(codes)];
  return `${unique.length === 1 ? "bag" : "bags"} ${andList(unique)}`;
}

/** "(new bag, due Mon Dec 7)", "(due Mon Dec 7)", "(new bag, no due date yet)". */
function targetNote(to: { isNew: boolean; dueDate: string | null }, today: string): string {
  return `(${to.isNew ? "new bag, " : ""}${dueWords(to.dueDate, today)})`;
}

const NO_CHANGE = "Price and payment don't change, and the customer isn't emailed.";

export type MoveQuestion = {
  title: string;
  /** Sentences under the title, in order. */
  lines: string[];
  /** The button that sends `confirmMove: true`. */
  confirm: string;
};

/**
 * The confirm: "Move Charizard to Gold?" / "It leaves bag CD-2549-P and goes
 * into bag CD-2549-G (new bag, due Mon Dec 7)." / "Price and payment don't
 * change, and the customer isn't emailed." [Move to Gold]. An order's change
 * ("Switch this order to Gold?") names the bagged cards that move.
 */
export function moveQuestion(plan: TierMovePlan, scope: TierMoveScope, today: string = nyToday()): MoveQuestion {
  const tier = plan.to.tierName;
  const n = plan.cards.length;
  const one = n === 1;
  const fromCodes = plan.from.map((b) => b.bagCode);
  const removed = [...new Set(plan.from.filter((b) => b.willBeRemoved).map((b) => b.bagCode))];
  const into = `bag ${plan.to.bagCode} ${targetNote(plan.to, today)}`;
  const leaves = one ? "leaves" : "leave";
  const goes = one ? "goes" : "go";
  const from = fromCodes.length ? `${leaves} ${bagWords(fromCodes)} and ${goes} into ${into}` : `${goes} into ${into}`;

  // No card named (only refunded cards go along): "The cards"
  const who = n ? cardNames(plan.cards) : "The cards";
  const lines: string[] = [];
  if (scope === "card") {
    lines.push(`${one ? "It" : who} ${from}.`);
  } else {
    const moving = one ? "Its bagged card moves" : n ? `Its ${n} bagged cards move` : "Its bagged cards move";
    lines.push(`${moving}: ${n ? who : "they"} ${from}.`);
  }
  const passed = plan.to.passedOver ?? [];
  if (passed.length) {
    lines.push(passed.length === 1
      ? `Bag ${passed[0]} has its return label already, so no card goes in it.`
      : `${bagWords(passed).replace(/^bags/, "Bags")} have their return labels already, so no card goes in them.`);
  }
  if (removed.length) {
    lines.push(
      removed.length === 1
        ? `Bag ${removed[0]} is empty after that, so it is removed.`
        : `${bagWords(removed).replace(/^bags/, "Bags")} are empty after that, so they are removed.`,
    );
  }
  lines.push(NO_CHANGE);

  if (scope === "order") return { title: `Switch this order to ${tier}?`, lines, confirm: `Switch to ${tier}` };
  return { title: `Move ${one ? cardName(plan.cards[0]) : n ? `${n} cards` : "this card"} to ${tier}?`, lines, confirm: `Move to ${tier}` };
}

export type LabelToPrint = { bagId: string; bagCode: string; why: string };

export type MoveOutcome = {
  /** moved: cards changed bag; changed: the tier changed and no bag did; nothing: a repeat found nothing left to move. */
  kind: "moved" | "changed" | "nothing";
  title: string;
  lines: string[];
  /** Bag labels to print now, the bag the cards went into first ("Print bag label" each). */
  prints: LabelToPrint[];
  /** "Throw away the old CD-2549-P label: …", one per bag removed. */
  throwAway: string[];
};

/**
 * The result: "Moved to Gold" / "Charizard now goes in bag CD-2549-G (new
 * bag, due Mon Dec 7). If it's in bag CD-2549-P now, move it over." (and
 * where the bag is, when the route says: "Bag CD-2549-G: Open bags box,
 * under R.") and the labels to print (`reprint`: the bag it went into and
 * the old bags still there, whose labels still list it), plus "Throw away
 * the old CD-2549-P label" for a bag that was removed. `moves` null: the route changed the
 * tier without moving anything (nothing was in a bag any more); `[]`: a
 * repeat found nothing left to move.
 */
export function moveOutcome(
  plan: TierMovePlan,
  moves: readonly TierMoveResult[] | null,
  scope: TierMoveScope,
  today: string = nyToday(),
): MoveOutcome {
  const tier = plan.to.tierName;
  const one = plan.cards.length === 1;
  const done = scope === "order" ? `Switched to ${tier}` : `Moved to ${tier}`;
  if (moves === null) {
    return { kind: "changed", title: done, lines: [`The tier is ${tier} now. No bag changed, so there's no label to print.`], prints: [], throwAway: [] };
  }
  if (!moves.length) {
    return {
      kind: "nothing",
      title: "Already moved",
      lines: [`Nothing left to move: ${one ? "it is" : "they are"} in the ${tier} bag already.`],
      prints: [],
      throwAway: [],
    };
  }

  const targets = [...new Map(moves.map((m) => [m.to.bagId, m.to])).values()];
  const froms = [...new Map(moves.flatMap((m) => m.from).map((b) => [b.bagId, b])).values()].filter((b) => !targets.some((t) => t.bagId === b.bagId));
  const subject = plan.cards.length ? cardNames(plan.cards) : "The cards";
  const lines: string[] = [];
  if (targets.length === 1) {
    lines.push(`${subject} now ${one ? "goes" : "go"} in bag ${targets[0].bagCode} ${targetNote(targets[0], today)}.`);
  } else {
    lines.push(`${subject} now ${one ? "goes" : "go"} in ${bagWords(targets.map((t) => t.bagCode))}.`);
  }
  if (froms.length) lines.push(`If ${one ? "it's" : "they're"} in ${bagWords(froms.map((b) => b.bagCode))} now, move ${one ? "it" : "them"} over.`);
  for (const t of targets) if (t.place) lines.push(`Bag ${t.bagCode}: ${t.place.replace(/\.$/, "")}.`);

  const reprint = new Set(moves.flatMap((m) => m.reprint));
  const prints: LabelToPrint[] = [];
  for (const t of targets) {
    if (!reprint.has(t.bagId)) continue;
    prints.push({
      bagId: t.bagId,
      bagCode: t.bagCode,
      why: t.isNew ? "New bag: it needs its label." : `${one ? subject : plan.cards.length ? `${plan.cards.length} cards` : "Cards"} joined it: reprint its label.`,
    });
  }
  for (const b of froms) {
    if (b.removed || !reprint.has(b.bagId)) continue;
    prints.push({ bagId: b.bagId, bagCode: b.bagCode, why: `Its label still lists ${one ? subject : "the cards that left"}: reprint it.` });
  }
  // A bag the route asks to reprint that neither list names (it never should)
  for (const id of reprint) {
    if (!prints.some((p) => p.bagId === id) && !froms.some((b) => b.bagId === id && b.removed)) {
      prints.push({ bagId: id, bagCode: "", why: "Reprint its label." });
    }
  }
  const throwAway = froms.filter((b) => b.removed).map((b) => `Throw away the old ${b.bagCode} label: that bag is empty and was removed.`);
  return { kind: "moved", title: done, lines, prints, throwAway };
}
