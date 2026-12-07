import { STAGES, adminStageLabel, currentStages, parseStageEvent } from "@/lib/restoration-stages";
import type { BagStageGroup, CardStageState, NextStep, StageEventRow, StageHistoryEntry } from "@/lib/intake/types";
import { DNG_LABEL, DNG_NO_STEP_TEXT, isDngCard, isNotWorkedOn } from "@/lib/intake/no-work";

export { DNG_LABEL, DNG_NO_STEP_TEXT };

/**
 * Per-card restoration progress over the 8 existing steps (STAGES in
 * lib/restoration-stages.ts, stored as order_events 'stage_update' rows),
 * worked out without the database. Pure (safe in client components and
 * tests); lib/intake/stages.ts does the writes.
 *
 * Staff can put a card at ANY step, in any order: skip ahead, go back, come
 * back to a step again (the owner, Nov 25 2026). A card's step is its newest
 * stage event of the round. The customer hears only about progress: see
 * stepEmailsCustomer().
 */

export const NOT_STARTED_LABEL = "Not started";
export const DONE_LABEL = "Done";
const LAST = STAGES.length - 1;

/** Index of a stored stage name in STAGES, -1 if unknown or null. */
export function stageIndex(stage: string | null | undefined): number {
  return stage ? (STAGES as readonly string[]).indexOf(stage) : -1;
}

/** The step after `stage` (null = not started) in STAGES order: the next stage, or "complete" after Final Dry. */
export function nextStepAfter(stage: string | null): NextStep {
  const i = stage === null ? -1 : stageIndex(stage);
  if (stage !== null && i === -1) throw new Error(`Unknown stage ${stage}`);
  if (i === LAST) return { kind: "complete", label: DONE_LABEL };
  const next = STAGES[i + 1];
  return { kind: "stage", stage: next, label: adminStageLabel(next) };
}

/**
 * The furthest of the 8 steps (its index in STAGES) the card reached in
 * `round`, from its stage events (any order; other cards' events and other
 * rounds are ignored); -1 when it has none this round.
 */
export function furthestStageIndex(cardId: string, round: number, events: readonly StageEventRow[]): number {
  let furthest = -1;
  for (const e of events) {
    const s = parseStageEvent(e);
    if (s && s.card_id === cardId && s.round === round) furthest = Math.max(furthest, stageIndex(s.stage));
  }
  return furthest;
}

/**
 * The customer email rule for a step change (pure). Moving a card to a step
 * PAST the furthest step it reached this round tells the customer, as before
 * (one "Restoration Update" email per order per request). Going back to an
 * earlier step (even one it skipped), or to a step it already reached this
 * round, sends nothing: the customer only ever hears about progress, never a
 * step that looks like a step back. A new round starts again from nothing
 * (furthest -1). `furthest`: furthestStageIndex() before the move.
 */
export function stepEmailsCustomer(target: string, furthest: number): boolean {
  const i = stageIndex(target);
  return i !== -1 && i > furthest;
}

/**
 * A card as currentStepOf() reads it. `status`: cards.status, when read (a
 * 'refunded' card is at no step); `tier`: the card's own tier (cards.tier),
 * when read (a DO NOT WORK / DNG card, 'dng', is at no step either); rows
 * without them are read as before.
 */
export type StepCard = { id: string; completed: boolean | null; current_round?: number | null; status?: string | null; tier?: string | null };

/** The label of a refunded card's step: it has none (it isn't worked on). */
export const REFUNDED_LABEL = "Refunded";

/**
 * A card that isn't worked on (lib/intake/no-work.ts): refunded (cards.status
 * 'refunded') or DO NOT WORK / DNG (cards.tier 'dng').
 */
const notWorked = (card: { status?: string | null; tier?: string | null }) => isNotWorkedOn(card);

/**
 * A card's step right now, as EVERY view shows it (one rule, owner Nov 28
 * 2026: "When a card is marked as done, mark it as done and remove it from
 * any of the steps"): a done card is at no step (null: it is Done), whatever
 * its newest stage event says; so is a refunded card (owner, Nov 29 2026: a
 * refunded card is marked Refunded where Done would be; it leaves the work
 * steps as a done card does, and still goes back in its bag); any other card
 * is at its newest stage event of its current round (currentStages()), null
 * when it has none (not started, or a new round with no step yet). Stage
 * events are never deleted, so un-doing a card brings its last step back.
 * `events`: the order's order_events, NEWEST FIRST (other cards' and other
 * kinds are ignored).
 */
export function currentStepOf(card: StepCard, events: readonly StageEventRow[]): string | null {
  // (a DO NOT WORK / DNG card too: it is never worked on)
  if (card.completed || notWorked(card)) return null;
  return currentStages(events as StageEventRow[], { [card.id]: card.current_round ?? 1 })[card.id] ?? null;
}

/**
 * currentStepOf() for several cards at once (the order page, the support
 * page): card id -> its step; done cards, refunded cards and cards at no step
 * are left out, so a lookup of a done or refunded card finds nothing (never
 * "Clamp Work").
 */
export function currentStepsOf(cards: readonly StepCard[], events: readonly StageEventRow[]): Record<string, string> {
  const live = cards.filter((c) => !c.completed && !notWorked(c));
  const steps = currentStages(events as StageEventRow[], Object.fromEntries(live.map((c) => [c.id, c.current_round ?? 1])));
  const out: Record<string, string> = {};
  for (const c of live) if (steps[c.id]) out[c.id] = steps[c.id];
  return out;
}

/**
 * Why a done card can't be put at a step (POST /api/admin/orders/[id]/stage,
 * the order page): a done card is at no step. Shared with the order page.
 */
export const DONE_NO_STEP_TEXT = "This card is done, so it isn't at any step. Un-mark Done (or start the next round) to put it at a step again.";

/**
 * Why a refunded card can't be put at a step, marked done or start another
 * round (the order page's routes): it isn't worked on.
 */
export const REFUNDED_NO_STEP_TEXT = "This card was refunded, so it isn't worked on: no step, no Done, no new round. It still goes back to the customer in its bag.";

/**
 * The 409 for a card that isn't worked on (the step, Done and round routes),
 * or null for a card that is: REFUNDED_NO_STEP_TEXT for a refunded card,
 * DNG_NO_STEP_TEXT for a DO NOT WORK / DNG card ("This card is DO NOT WORK /
 * DNG, so it isn't worked on: no step, no Done, no new round. It goes back to
 * the customer as is."). Needs the card's `status` and own `tier`.
 */
export function noWorkText(card: { status?: string | null; tier?: string | null }): string | null {
  if (card.status === "refunded") return REFUNDED_NO_STEP_TEXT;
  if (isDngCard(card)) return DNG_NO_STEP_TEXT;
  return null;
}

/**
 * Why a done card can't go in a holder or on a desk (the Scan page, the
 * tracking assign / move routes): a done card goes back in its bag.
 * "CD-2549-03 is done: it goes back in its bag, not in a holder or on a
 * desk. To work on it again, un-mark Done on its order page or start the
 * next round."
 */
export function doneCardPlaceText(label: string): string {
  return `${label} is done: it goes back in its bag, not in a holder or on a desk. To work on it again, un-mark Done on its order page or start the next round.`;
}

type StageCard = StepCard & {
  completed_at?: string | null;
  received_at?: string | null;
  received_by?: string | null;
};

type EventMeta = { by?: unknown; bulk?: unknown; card_id?: unknown; round?: unknown };
const meta = (e: StageEventRow): EventMeta => (e.metadata && typeof e.metadata === "object" ? e.metadata as EventMeta : {});

/**
 * Who marked the card done: the newest 'cards_done' history line naming it
 * (lib/intake/card-history.ts, since Dec 2 2026; `events` newest first).
 * null when none was read (older cards, or a loader that reads only steps).
 */
function doneBy(cardId: string, events: readonly StageEventRow[]): string | null {
  for (const e of events) {
    if (e.event_type !== "cards_done") continue;
    const m = meta(e) as { card_ids?: unknown; by?: unknown };
    if (Array.isArray(m.card_ids) && m.card_ids.includes(cardId)) return typeof m.by === "string" && m.by.trim() ? m.by : null;
  }
  return null;
}
const timeOf = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/**
 * Where a card is now, what's done and left, and its history.
 * `events`: the order's order_events, NEWEST FIRST (as currentStages() wants);
 * only 'stage_update' and 'round_started' rows of this card are used. A
 * refunded card (`status` 'refunded', when the row has it) is at no step:
 * currentLabel "Refunded", nothing left or next (doneStages keeps the steps
 * it reached this round, for its history). A DO NOT WORK / DNG card (its own
 * `tier` 'dng', when the row has it) the same, with currentLabel "DO NOT WORK".
 */
export function cardStageState(card: StageCard, events: readonly StageEventRow[]): CardStageState {
  const round = card.current_round ?? 1;
  const completed = !!card.completed;
  // Refunded or DO NOT WORK (when the row says so): at no step, whatever it reached, and nothing next
  const refunded = notWorked(card);
  const label = card.status === "refunded" ? REFUNDED_LABEL : DNG_LABEL;
  // Done, refunded or DO NOT WORK: at no step (currentStepOf, the rule every view follows)
  const current = currentStepOf(card, events);
  const idx = refunded ? -1 : completed ? STAGES.length : stageIndex(current);

  const history: StageHistoryEntry[] = [];
  let updatedAt: string | null = null;
  // Oldest first (events come newest first; keep the order of equal times)
  [...events].reverse().forEach((e) => {
    if (e.event_type === "stage_update") {
      const s = parseStageEvent(e);
      if (!s || s.card_id !== card.id) return;
      const m = meta(e);
      history.push({
        kind: "stage", at: e.created_at, by: typeof m.by === "string" ? m.by : null, round: s.round, stage: s.stage,
        label: s.round > 1 ? `Round ${s.round} · ${adminStageLabel(s.stage)}` : adminStageLabel(s.stage),
        bulk: m.bulk === true,
      });
      if (s.round === round) updatedAt = e.created_at;
    } else if (e.event_type === "round_started") {
      const m = meta(e);
      if (m.card_id !== card.id) return;
      const r = Number(m.round) || round;
      history.push({ kind: "round_started", at: e.created_at, by: typeof m.by === "string" ? m.by : null, round: r, stage: null, label: `Round ${r} started`, bulk: false });
    }
  });
  if (card.received_at) {
    history.push({ kind: "received", at: card.received_at, by: card.received_by ?? null, round: 1, stage: null, label: "Received", bulk: false });
  }
  if (completed && card.completed_at) {
    history.push({ kind: "completed", at: card.completed_at, by: doneBy(card.id, events), round, stage: null, label: DONE_LABEL, bulk: false });
    updatedAt = card.completed_at;
  }
  history.sort((a, b) => timeOf(a.at) - timeOf(b.at));

  // Steps are taken in any order: "done" means reached this round, not "before the current one"
  const reached = new Set(history.filter((h) => h.kind === "stage" && h.round === round).map((h) => h.stage));
  return {
    round,
    completed,
    currentIndex: idx,
    current,
    currentLabel: refunded ? label : completed ? DONE_LABEL : current ? adminStageLabel(current) : NOT_STARTED_LABEL,
    doneStages: refunded ? STAGES.filter((s) => reached.has(s)) : completed ? [...STAGES] : STAGES.filter((s) => s !== current && reached.has(s)),
    remainingStages: refunded || completed ? [] : STAGES.filter((s) => s !== current && !reached.has(s)),
    furthestIndex: furthestStageIndex(card.id, round, events),
    next: refunded || completed ? null : nextStepAfter(idx === -1 ? null : current),
    updatedAt,
    history,
  };
}

/** A card as advanceCards() sees it. */
export type AdvanceCard = {
  id: string;
  current: string | null;     // current stage this round (null = not started)
  completed: boolean;
  refunded: boolean;
  /** DO NOT WORK / DNG (cards.tier 'dng'): never moved, like a refunded card. Absent: false. */
  dng?: boolean;
  awaiting: boolean;          // flagged awaiting_arrival
  round: number;
  /** furthestStageIndex() this round (for the email rule); default: the current step's index. */
  furthest?: number;
};

/** Why a card was left alone. `already_there`: it is at the target step already (a repeat changes nothing). */
export type SkipReason = "different_stage" | "already_there" | "done" | "refunded" | "dng" | "awaiting_arrival" | "not_on_order";

export type AdvancePlan = {
  target: NextStep;
  /**
   * Cards to give a stage_update event (stage = target). `email`: a new step
   * for the customer (stepEmailsCustomer): it goes in the one customer email;
   * otherwise no email. Every step event shows on the customer's page.
   */
  moves: { cardId: string; stage: string; round: number; email: boolean }[];
  /** Cards to mark done (target "complete"). */
  completes: string[];
  /** Cards left alone, with why and where they are. */
  skipped: { cardId: string; reason: SkipReason; current: string | null }[];
};

/**
 * Put the chosen cards at `toStage`: any of the 8 steps, earlier or later
 * than where they are (skip ahead, go back), or "complete" (done, like the
 * Done toggle, from any step). Without `toStage` it is the old one-tap
 * advance: the step after `fromStage` ("complete" after Final Dry).
 *
 * Two people tapping at once never clobber each other: a card moves only
 * while its step is still the one the page showed, `fromStages[cardId]` if
 * given, else `fromStage` (null = not started); a card at another step by
 * now is skipped (`different_stage`), never overwritten. A card already at
 * the target is skipped as `already_there` (so a repeat changes nothing);
 * done, refunded, DO NOT WORK / DNG and not-received cards are skipped too.
 */
export function planAdvance(input: {
  cards: readonly AdvanceCard[];
  cardIds: readonly string[];
  /** The step every card is at now (null = not started); undefined = given per card in `fromStages`. */
  fromStage?: string | null;
  /** The step each card is at now (null = not started), by card id. */
  fromStages?: Readonly<Record<string, string | null>>;
  toStage?: string | "complete";
}): { ok: true; plan: AdvancePlan } | { ok: false; status: number; error: string } {
  const { fromStage, fromStages } = input;
  const known = (s: string | null | undefined) => s == null || stageIndex(s) !== -1;
  if (!known(fromStage) || (fromStages && !Object.values(fromStages).every(known))) return { ok: false, status: 400, error: "Unknown stage" };
  let target: NextStep;
  if (input.toStage === undefined) {
    if (fromStage === undefined) return { ok: false, status: 400, error: "Pick the step to move the cards to." };
    target = nextStepAfter(fromStage);
  } else if (input.toStage === "complete") target = { kind: "complete", label: DONE_LABEL };
  else if (stageIndex(input.toStage) === -1) return { ok: false, status: 400, error: "Unknown stage" };
  else target = { kind: "stage", stage: input.toStage, label: adminStageLabel(input.toStage) };

  const ids = [...new Set(input.cardIds)];
  if (!ids.length) return { ok: false, status: 400, error: "Pick at least one card." };
  const expectedOf = (id: string): string | null | undefined =>
    fromStages && Object.prototype.hasOwnProperty.call(fromStages, id) ? fromStages[id] : fromStage;
  if (ids.some((id) => expectedOf(id) === undefined)) {
    return { ok: false, status: 400, error: "Missing the step a card is at now. Reload the page and try again." };
  }
  const byId = new Map(input.cards.map((c) => [c.id, c]));
  const plan: AdvancePlan = { target, moves: [], completes: [], skipped: [] };
  for (const id of ids) {
    const c = byId.get(id);
    if (!c) plan.skipped.push({ cardId: id, reason: "not_on_order", current: null });
    else if (c.refunded) plan.skipped.push({ cardId: id, reason: "refunded", current: c.current });
    else if (c.dng) plan.skipped.push({ cardId: id, reason: "dng", current: null });
    else if (c.completed) plan.skipped.push({ cardId: id, reason: "done", current: null });
    else if (c.awaiting) plan.skipped.push({ cardId: id, reason: "awaiting_arrival", current: c.current });
    else if (target.kind === "stage" && c.current === target.stage) plan.skipped.push({ cardId: id, reason: "already_there", current: c.current });
    else if (c.current !== expectedOf(id)) plan.skipped.push({ cardId: id, reason: "different_stage", current: c.current });
    else if (target.kind === "complete") plan.completes.push(id);
    else {
      const furthest = c.furthest ?? stageIndex(c.current);
      plan.moves.push({ cardId: id, stage: target.stage, round: c.round, email: stepEmailsCustomer(target.stage, furthest) });
    }
  }
  return { ok: true, plan };
}

/** `tier`: the card's own tier, when read (a DO NOT WORK / DNG card isn't worked on). */
type CompletionCard = { completed: boolean | null; completed_at?: string | null; status: string | null; tier?: string | null };

/**
 * A bag is complete when it has a card that is worked on and every such card
 * is done: refunded and DO NOT WORK / DNG cards don't count, so a DO NOT WORK
 * bag (or one whose every card was refunded) is never complete.
 */
export function isBagComplete(cards: readonly CompletionCard[]): boolean {
  const live = cards.filter((c) => !notWorked(c));
  return live.length > 0 && live.every((c) => !!c.completed);
}

/**
 * The tier_bags change that keeps completed_at in step with the cards, or
 * null when none is needed: set it once complete (the last card's done time,
 * else `now`; an existing time is kept), clear it (and the seen mark) when a
 * card reopens.
 */
export function bagCompletionPatch(
  bag: { completed_at: string | null; source?: string | null },
  cards: readonly CompletionCard[],
  now: string,
  orderStatus?: string | null,
): { completed_at: string | null; completion_seen_at?: null } | null {
  const complete = isBagComplete(cards);
  if (complete && !bag.completed_at) {
    const last = cards.filter((c) => !notWorked(c)).map((c) => c.completed_at).filter((t): t is string => !!t)
      .sort((a, b) => timeOf(a) - timeOf(b)).pop();
    return { completed_at: last ?? now };
  }
  if (!complete && bag.completed_at && !keepsHistoricalCompletion(bag, orderStatus)) return { completed_at: null, completion_seen_at: null };
  return null;
}

/**
 * A Historical Order Setup bag of a finished order (completed, shipped back,
 * delivered) stays completed even though older orders' cards were never
 * ticked done: finished historical orders are never reopened.
 */
export function keepsHistoricalCompletion(bag: { source?: string | null }, orderStatus?: string | null): boolean {
  return bag.source === "migration" && ["completed", "shipped_back", "delivered"].includes(orderStatus ?? "");
}

/** Cards grouped by step for bulk moves: not started, the 8 steps in order, done. Refunded and DO NOT WORK / DNG cards are left out. */
export function stageGroups(cards: readonly { id: string; refunded: boolean; dng?: boolean; stage: CardStageState }[]): BagStageGroup[] {
  const groups = new Map<string, BagStageGroup>();
  for (const c of cards) {
    if (c.refunded || c.dng) continue;
    const key = c.stage.completed ? "done" : c.stage.current ?? "not_started";
    const g = groups.get(key) ?? {
      key,
      stage: c.stage.completed ? null : c.stage.current,
      completed: c.stage.completed,
      label: c.stage.currentLabel,
      cardIds: [],
    };
    g.cardIds.push(c.id);
    groups.set(key, g);
  }
  const rank = (g: BagStageGroup) => (g.completed ? STAGES.length + 1 : g.stage ? stageIndex(g.stage) + 1 : 0);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}
