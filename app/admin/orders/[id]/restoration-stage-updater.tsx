"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CardCompletionToggle } from "./card-completion-toggle";

import { CRACKED_STAGE, STAGES, adminStageLabel } from "@/lib/restoration-stages";
import { CRACKED_PLACE_CODE } from "@/lib/intake/tracking/places";
import { DONE_NO_STEP_TEXT } from "@/lib/intake/stage-plan";
import { REFUNDED_CARD_NOTE } from "@/lib/card-refund-badge";
import { REFUND_BADGE_CLASSES, type RefundBadge } from "@/lib/order-refund-badge";
import { DNG_NOTE } from "@/lib/intake/no-work";
import { DngBadge } from "@/components/intake/dng-badge";

export { STAGES };

interface Card {
  id: string;
  card_name: string;
  completed: boolean;
  round: number;
  /** Refunded in full (cards.status 'refunded'): not worked on, so no steps, Done or new round. */
  refunded?: boolean;
  /** "Refunded" / "Partly refunded $X" (lib/card-refund-badge.ts), or null. */
  refundBadge?: RefundBadge | null;
  /** DO NOT WORK / DNG (cards.tier 'dng', lib/intake/no-work.ts): not worked on, so no steps, Done or new round. */
  dng?: boolean;
  /** Arrived through Receiving (lib/intake/tracking/summaries.ts isReceived); left out: as arrived. */
  received?: boolean;
}

/**
 * The order page's Restoration Stages: each card's 9 steps as buttons, its
 * Done toggle and "Start Round N". `stageByCard` is currentStepsOf()
 * (lib/intake/stage-plan.ts): a done card is at no step, so it shows as
 * Done with no step highlighted and no step buttons (owner, Nov 28 2026:
 * "When a card is marked as done, mark it as done and remove it from any of
 * the steps"); un-marking Done brings its last step back. A refunded card
 * (owner, Nov 29 2026) is at no step either: it shows "Refunded" with no step
 * buttons, no Done toggle and no new round. So does a DO NOT WORK / DNG card
 * (owner, Nov 29 2026), with "DO NOT WORK" and its note.
 */
export function RestorationStageUpdater({
  orderId,
  cards,
  stageByCard,
}: {
  orderId: string;
  cards: Card[];
  stageByCard: Record<string, string>;
}) {
  const [loading, setLoading] = useState<string | null>(null); // "cardId:stage", "cardId:round" or "all:cracked"
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();

  // Cards that can go in the CRACKED AND WAITING pile by hand: worked on, not done, not started or at Slab cracking
  const crackedIdx = (STAGES as readonly string[]).indexOf(CRACKED_STAGE);
  const canCrack = (card: Card) =>
    !card.refunded && !card.dng && !card.completed && card.received !== false && (STAGES as readonly string[]).indexOf(stageByCard[card.id] ?? "") < crackedIdx;
  const crackable = cards.filter(canCrack);

  /**
   * Owner, Dec 6 2026: put cards "cracked and waiting to be worked on" by
   * hand, no scan. The same as scanning them into the CRACKED AND WAITING TO
   * BE WORKED ON pile (POST /api/admin/track/assign): in the pile, at that
   * step, the customer emailed when it's new for them.
   */
  async function toCracked(cardIds: string[], key: string) {
    setLoading(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/track/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationCode: CRACKED_PLACE_CODE, cardIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Couldn't move the card. Try again.");
        return;
      }
      const refused = Array.isArray(data.results) ? data.results.filter((r: { ok?: boolean }) => r && r.ok === false) : [];
      if (refused.length) setError(refused.map((r: { name?: string | null; code?: string | null; message?: string }) => `${r.code ?? r.name ?? "Card"}: ${r.message ?? "Not moved."}`).join(" "));
      // What happened, when a card moved (a refusal alone is the error above)
      if (typeof data.message === "string" && data.message && Number(data.changed) > 0) {
        setNotice(`${data.message}${Array.isArray(data.emailedOrders) && data.emailedOrders.length ? " Customer emailed." : ""}`);
      }
      router.refresh();
    } catch {
      setError("Network error. Reload to check what was saved.");
    } finally {
      setLoading(null);
    }
  }

  async function setStage(cardId: string, stage: string) {
    if (stageByCard[cardId] === stage) return;
    const key = `${cardId}:${stage}`;
    // Cracked and Waiting is the pile: the card goes in it too
    if (stage === CRACKED_STAGE) return toCracked([cardId], key);
    setLoading(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, card_id: cardId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Couldn't save the stage. Try again.");
        // Done meanwhile (409): show it as done
        if (res.status === 409) router.refresh();
        return;
      }
      router.refresh();
    } catch {
      setError("Network error. Try again.");
    } finally {
      setLoading(null);
    }
  }

  async function startRound(cardId: string) {
    setLoading(`${cardId}:round`);
    setError(null);
    try {
      const res = await fetch(`/api/admin/cards/${cardId}/round`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error ?? "Couldn't start the next round");
      router.refresh();
    } catch {
      setError("Network error. Try again.");
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="bg-white rounded-xl border border-purple-200 p-6">
      <h2 className="font-heading font-black text-lg text-foreground mb-1">Restoration Stages</h2>
      <p className="text-xs text-muted-foreground mb-5">Track each card through the restoration process. Click a stage to mark it current. The customer is emailed when a card reaches a step it hasn&apos;t reached yet this round; going back sends no email.</p>
      {/* Owner, Dec 6 2026: cracked cards go in the pile by hand (every other step is scanned in) */}
      {crackable.length > 1 && (
        <button
          type="button"
          data-cracked-all
          onClick={() => toCracked(crackable.map((c) => c.id), "all:cracked")}
          disabled={loading !== null}
          className="mb-4 w-full rounded-xl bg-amber-400 px-4 py-3 text-sm font-black text-amber-950 hover:bg-amber-500 disabled:opacity-60"
        >
          {loading === "all:cracked" ? "Moving…" : `Move all ${crackable.length} cards to Cracked & waiting`}
        </button>
      )}
      {error && <p role="alert" className="text-xs text-red-600 mb-3">{error}</p>}
      {notice && <p role="status" className="text-xs font-semibold text-green-700 mb-3">{notice}</p>}

      <div className="flex flex-col divide-y divide-border">
        {cards.map((card) => {
          // Done, refunded or DO NOT WORK: at no step (stageByCard has none for it either)
          const refunded = !!card.refunded;
          const dng = !refunded && !!card.dng;
          const done = card.completed && !refunded && !dng;
          const currentStage = done || refunded || dng ? null : stageByCard[card.id] ?? null;
          const currentIdx = (STAGES as readonly string[]).indexOf(currentStage ?? "");
          const canStartNextRound = !refunded && !dng && (done || currentStage === STAGES[STAGES.length - 1]);
          const badge = card.refundBadge ?? null;

          return (
            <div key={card.id} data-stage-card={card.id} data-stage-state={refunded ? "refunded" : dng ? "dng" : done ? "done" : "open"} className="py-4 first:pt-0 last:pb-0">
              <div className="flex items-center justify-between gap-2 mb-3">
                {/* Wraps on a phone: a "Partly refunded $X" pill goes under the name instead of off the page */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                  <p className={`text-sm font-bold truncate max-w-full ${refunded ? "text-gray-500" : "text-foreground"}`}>{card.card_name}</p>
                  {card.round > 1 && (
                    <span className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-600 text-white">Round {card.round}</span>
                  )}
                  {refunded ? (
                    <span data-card-refund-badge="refunded" className={`shrink-0 text-xs font-bold px-2 py-0.5 rounded-full ${REFUND_BADGE_CLASSES.refunded}`}>Refunded</span>
                  ) : dng ? (
                    <DngBadge />
                  ) : done ? (
                    <span className="shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-700">Done</span>
                  ) : currentStage ? (
                    <span className="shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full bg-purple-100 text-purple-700">
                      {currentStage}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">Not started</span>
                  )}
                  {!refunded && badge && (
                    <span data-card-refund-badge={badge.tone} className={`shrink-0 text-xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${REFUND_BADGE_CLASSES[badge.tone]}`}>{badge.label}</span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {canCrack(card) && (
                    <button
                      type="button"
                      data-cracked-card={card.id}
                      onClick={() => toCracked([card.id], `${card.id}:${CRACKED_STAGE}`)}
                      disabled={loading !== null}
                      className="px-3 py-1.5 rounded-lg bg-amber-400 text-xs font-black text-amber-950 hover:bg-amber-500 disabled:opacity-50"
                    >
                      {loading === `${card.id}:${CRACKED_STAGE}` ? "…" : "Cracked & waiting"}
                    </button>
                  )}
                  {canStartNextRound && (
                    <button
                      onClick={() => startRound(card.id)}
                      disabled={loading !== null}
                      className="px-2.5 py-1 rounded-lg border border-purple-300 text-xs font-bold text-purple-700 hover:bg-purple-50 disabled:opacity-50"
                    >
                      {loading === `${card.id}:round` ? "…" : `Start Round ${card.round + 1}`}
                    </button>
                  )}
                  {!refunded && !dng && <CardCompletionToggle key={`${card.id}:${card.round}`} cardId={card.id} initialCompleted={card.completed} />}
                </div>
              </div>

              {refunded ? (
                <p className="text-xs text-muted-foreground">{REFUNDED_CARD_NOTE}</p>
              ) : dng ? (
                <p data-dng-note className="text-sm font-bold text-red-800">{DNG_NOTE}</p>
              ) : done ? (
                <p className="text-xs text-muted-foreground">{DONE_NO_STEP_TEXT}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {STAGES.map((stage, i) => {
                    const isDone = currentIdx > i;
                    const isCurrent = stage === currentStage;
                    const key = `${card.id}:${stage}`;

                    return (
                      <button
                        key={stage}
                        onClick={() => setStage(card.id, stage)}
                        disabled={loading !== null}
                        title={adminStageLabel(stage)}
                        aria-pressed={isCurrent}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-60 ${
                          isCurrent
                            ? "bg-purple-600 text-white border-purple-600"
                            : isDone
                            ? "bg-purple-50 text-purple-400 border-purple-100 line-through"
                            : "border-border text-muted-foreground hover:border-purple-400 hover:text-purple-700"
                        }`}
                      >
                        <span className={`w-4 h-4 rounded-full flex-shrink-0 flex items-center justify-center text-[10px] font-bold ${
                          isCurrent ? "bg-white text-purple-600" : isDone ? "bg-purple-300 text-white" : "bg-muted text-muted-foreground"
                        }`}>
                          {isDone ? "✓" : i + 1}
                        </span>
                        {loading === key ? "…" : adminStageLabel(stage)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
