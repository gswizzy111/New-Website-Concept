"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { Check, Trash2, X } from "lucide-react";
import {
  moveOutcome,
  moveQuestion,
  readTierReply,
  tierRequest,
  type TierMovePlan,
  type TierMoveResult,
  type TierMoveScope,
  type TierReply,
} from "@/lib/intake/tier-move-ui";
import { PrintOrderLabels } from "./print-order-labels";

/**
 * Changing a tier when cards are already in a tier bag (owner, Nov 28 2026):
 * the card moves into the order's bag for the new tier. Used by the order
 * page's tier selects (the order's and each card's) and the receiving
 * workspace's card rows.
 *
 * `useTierChange` sends the change (PATCH the card's or the order's tier
 * route). When bagged cards would move, the route writes nothing and answers
 * with the plan: the dialog asks "Move Charizard to Gold? It leaves bag
 * CD-2549-P and goes into bag CD-2549-G (new bag, due Mon Dec 7) …"
 * [Move to Gold] [Cancel], sends `confirmMove: true`, then shows the result:
 * which bag labels to print now (a "Print bag label" for each, through
 * PrintOrderLabels) and which old label to throw away. Words:
 * lib/intake/tier-move-ui.ts.
 */

type Flow =
  | { step: "confirm"; tier: string; plan: TierMovePlan; busy: boolean; problem: string | null }
  | { step: "result"; tier: string; plan: TierMovePlan; moves: TierMoveResult[] | null };

type Paper = { widthIn: number; heightIn: number };

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

async function sendTier(url: string, tier: string, confirmMove: boolean): Promise<TierReply> {
  try {
    const res = await fetch(url, {
      method: "PATCH",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tierRequest(tier, confirmMove)),
    });
    const body = (await res.json().catch(() => null)) as unknown;
    return readTierReply(res.status, body, confirmMove);
  } catch {
    return readTierReply(null, null, confirmMove);
  }
}

/**
 * One tier select's change, with the move confirm when bagged cards move.
 * `change(tier, plainConfirm)`: `plainConfirm` is the page's own question
 * (confirm(), as before) for a change that moves no bag; null sends straight
 * away: a bagged card's change (the server answers with the move to confirm
 * and writes nothing until then), or a change the page never asked about.
 * Render `dialog` outside any <label> (a click in it would reach the select).
 */
export function useTierChange({
  url,
  scope,
  orderId,
  orderNumber,
  returnFocusRef,
  paper,
}: {
  /** /api/admin/cards/<id>/tier or /api/admin/orders/<id>/tier */
  url: string;
  scope: TierMoveScope;
  orderId: string;
  orderNumber: string;
  /** Where the keyboard goes when the dialog closes (the select). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** The label stock when the page knows it (the print buttons skip reading the settings). */
  paper?: Paper;
}): { change: (tier: string, plainConfirm: string | null) => Promise<void>; busy: boolean; error: string; dialog: ReactNode } {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [flow, setFlow] = useState<Flow | null>(null);

  async function change(tier: string, plainConfirm: string | null) {
    if (busy || flow) return;
    if (plainConfirm !== null && !window.confirm(plainConfirm)) return;
    setBusy(true);
    setError("");
    const reply = await sendTier(url, tier, false);
    setBusy(false);
    if (reply.kind === "confirm") setFlow({ step: "confirm", tier, plan: reply.plan, busy: false, problem: null });
    else if (reply.kind === "refused") setError(reply.error);
    else router.refresh();
  }

  async function confirm() {
    if (!flow || flow.step !== "confirm" || flow.busy) return;
    const { tier, plan } = flow;
    setFlow({ ...flow, busy: true, problem: null });
    const reply = await sendTier(url, tier, true);
    if (reply.kind === "moved" || reply.kind === "changed") {
      setFlow({ step: "result", tier, plan, moves: reply.kind === "moved" ? reply.moves : null });
      router.refresh();
    } else if (reply.kind === "confirm") {
      // Something changed meanwhile (another device moved a card): ask again with the fresh plan
      setFlow({ step: "confirm", tier, plan: reply.plan, busy: false, problem: "This changed since it was shown. Check the move again." });
    } else {
      setFlow({ step: "confirm", tier, plan, busy: false, problem: reply.error });
    }
  }

  function close() {
    setFlow(null);
    requestAnimationFrame(() => returnFocusRef?.current?.focus());
  }

  const dialog = flow ? (
    <TierMoveDialog flow={flow} scope={scope} orderId={orderId} orderNumber={orderNumber} paper={paper} onConfirm={() => void confirm()} onClose={close} />
  ) : null;
  return { change, busy: busy || !!(flow?.step === "confirm" && flow.busy), error, dialog };
}

function TierMoveDialog({
  flow,
  scope,
  orderId,
  orderNumber,
  paper,
  onConfirm,
  onClose,
}: {
  flow: Flow;
  scope: TierMoveScope;
  orderId: string;
  orderNumber: string;
  paper?: Paper;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const busy = flow.step === "confirm" && flow.busy;

  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    d.showModal();
    d.querySelector<HTMLElement>("[data-primary]")?.focus();
  }, []);

  // The answer replaces the question: the keyboard (and a screen reader) goes to it
  useEffect(() => {
    if (flow.step === "result") resultRef.current?.focus();
  }, [flow.step]);

  const question = flow.step === "confirm" ? moveQuestion(flow.plan, scope) : null;
  const outcome = flow.step === "result" ? moveOutcome(flow.plan, flow.moves, scope) : null;
  const title = question?.title ?? outcome?.title ?? "";

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${uid}-title`}
      aria-describedby={`${uid}-body`}
      onCancel={(e) => {
        // Esc while moving would hide the answer to a request still running
        if (busy) e.preventDefault();
      }}
      onClose={onClose}
      className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[90dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-white p-0 text-foreground shadow-2xl backdrop:bg-black/50 sm:inset-0 sm:m-auto sm:max-w-lg sm:rounded-2xl"
    >
      <div className="flex max-h-[90dvh] flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 id={`${uid}-title`} className="flex items-center gap-2 font-heading text-lg font-black text-foreground [overflow-wrap:anywhere]">
              {outcome && outcome.kind !== "nothing" && (
                <span aria-hidden className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-green-600 text-white">
                  <Check className="size-4" strokeWidth={2.25} />
                </span>
              )}
              {title}
            </h2>
            <p className="text-xs font-semibold text-muted-foreground">Order {orderNumber}</p>
          </div>
          <button
            type="button"
            onClick={() => !busy && ref.current?.close()}
            aria-label="Close"
            className={`-mr-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground ${focusRing}`}
          >
            <X className="size-5" strokeWidth={1.75} aria-hidden />
          </button>
        </div>

        <div className="flex flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-5">
          {question && (
            <div id={`${uid}-body`} className="flex flex-col gap-2 text-sm text-foreground">
              {question.lines.map((line, i) => (
                <p key={i} className={i === question.lines.length - 1 ? "text-muted-foreground" : ""}>
                  <Codes text={line} />
                </p>
              ))}
            </div>
          )}

          {outcome && (
            <div ref={resultRef} tabIndex={-1} id={`${uid}-body`} className="flex flex-col gap-4 rounded-lg outline-none">
              <div role="status" className="flex flex-col gap-1 text-sm font-semibold text-foreground">
                {outcome.lines.map((line, i) => (
                  <p key={i}>
                    <Codes text={line} />
                  </p>
                ))}
              </div>

              {outcome.prints.length > 0 && (
                <section aria-labelledby={`${uid}-print-h`} className="flex flex-col gap-2">
                  <p id={`${uid}-print-h`} className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
                    {outcome.prints.length === 1 ? "Print this label now" : `Print these ${outcome.prints.length} labels now`}
                  </p>
                  <ul className="flex flex-col gap-2">
                    {outcome.prints.map((p) => (
                      <li key={p.bagId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-border p-3">
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="font-mono text-base font-black text-foreground whitespace-nowrap">{p.bagCode || "Bag"}</p>
                          <p className="text-xs text-muted-foreground">
                            <Codes text={p.why} />
                          </p>
                        </div>
                        <PrintOrderLabels
                          orderId={orderId}
                          orderNumber={orderNumber}
                          bags={[{ id: p.bagId, code: p.bagCode || "bag" }]}
                          paper={paper}
                          variant="primary"
                        >
                          Print bag label
                        </PrintOrderLabels>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {outcome.throwAway.length > 0 && (
                <ul className="flex flex-col gap-2">
                  {outcome.throwAway.map((line, i) => (
                    <li key={i} className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950">
                      <Trash2 className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                      <span>
                        <Codes text={line} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {flow.step === "confirm" && flow.problem && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
              {flow.problem}
            </p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-border px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:px-5">
          {question ? (
            <>
              <button
                type="button"
                onClick={() => !busy && ref.current?.close()}
                aria-disabled={busy || undefined}
                className={`inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-white px-4 text-sm font-bold text-foreground hover:bg-muted ${busy ? "cursor-not-allowed opacity-60" : ""} ${focusRing}`}
              >
                Cancel
              </button>
              <button
                type="button"
                data-primary
                onClick={onConfirm}
                aria-disabled={busy || undefined}
                className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-foreground px-5 text-sm font-bold text-background hover:opacity-90 ${busy ? "cursor-wait opacity-60" : ""} ${focusRing}`}
              >
                {busy ? "Moving…" : question.confirm}
              </button>
            </>
          ) : (
            <button
              type="button"
              data-primary
              onClick={() => ref.current?.close()}
              className={`inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-white px-5 text-sm font-bold text-foreground hover:bg-muted ${focusRing}`}
            >
              Done
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** A sentence with each Bag or Card ID kept on one line ("CD-2549-G", never "CD-2549-" / "G"). */
function Codes({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\bCD-\d+(?:-[A-Z0-9]+)?\b)/).map((part, i) =>
        i % 2 ? (
          <span key={i} className="whitespace-nowrap font-semibold">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
