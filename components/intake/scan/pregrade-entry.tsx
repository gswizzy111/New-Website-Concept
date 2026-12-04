"use client";

import { useState } from "react";
import { PencilLine } from "lucide-react";
import type { TrackCardSummary } from "@/lib/intake/tracking/types";
import { PREGRADE_RESULT_MAX, canEnterPregrade, pregradeResultProblem } from "@/lib/intake/tracking/pregrade";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

/**
 * "Enter pregrade" on the picked card (lib/intake/tracking/pregrade.ts
 * canEnterPregrade): the estimated grade and optional notes, sent like the
 * order page's "Submit Pre-Grade" (saved, on the customer's order history and
 * emailed). Enter in the box never sends it (a scan typed into the box ends
 * with Enter): only the button does. Afterwards no box keeps focus, so the
 * scanner's next scan is caught again.
 */
export function PregradeEntry({ card, onSaved }: { card: TrackCardSummary; onSaved: (result: string, emailed: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!canEnterPregrade(card)) return null;

  function close() {
    setOpen(false);
    setError("");
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  async function submit() {
    const problem = pregradeResultProblem(result);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError("");
    const res = await fetch(`/api/admin/cards/${encodeURIComponent(card.id)}/pregrade`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "submit", result: result.trim(), notes: notes.trim() || undefined }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(res?.status === 401 ? "You're signed out. Sign in again, then try again." : (data.error ?? "Couldn't save the pregrade. Nothing was sent."));
      return;
    }
    const saved = result.trim();
    close();
    onSaved(saved, !!data.emailed);
  }

  if (!open) {
    return (
      <button
        type="button"
        data-pregrade-enter
        onClick={() => setOpen(true)}
        className={`mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full border-2 border-amber-500 bg-amber-50 px-4 text-base font-black text-amber-950 hover:bg-amber-100 ${focusRing}`}
      >
        <PencilLine className="size-4" strokeWidth={1.75} aria-hidden="true" />
        Enter pregrade
      </button>
    );
  }

  const box = "w-full rounded-lg border border-amber-300 bg-white px-3 text-base focus:outline-none focus:ring-2 focus:ring-amber-400";
  return (
    <div data-pregrade-form className="mt-2 flex flex-col gap-2 rounded-xl border-2 border-amber-500 bg-amber-50 p-3">
      <label className="flex flex-col gap-1 text-sm font-bold text-amber-950">
        Estimated grade
        <input
          autoFocus
          value={result}
          onChange={(e) => setResult(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
          placeholder="e.g. PSA 8–9"
          maxLength={PREGRADE_RESULT_MAX}
          autoComplete="off"
          enterKeyHint="done"
          className={`${box} h-12 text-lg font-bold`}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-bold text-amber-950">
        Notes for the customer (optional)
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} className={`${box} resize-none py-2`} />
      </label>
      {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy || !result.trim()}
          className={`inline-flex min-h-11 items-center rounded-full bg-amber-600 px-5 text-base font-black text-white hover:bg-amber-700 disabled:opacity-50 ${focusRing}`}
        >
          {busy ? "Sending…" : "Submit pregrade"}
        </button>
        <button type="button" onClick={close} disabled={busy} className={`inline-flex min-h-11 items-center rounded-full px-3 text-base font-bold text-amber-950 hover:bg-amber-100 ${focusRing}`}>
          Cancel
        </button>
      </div>
      <p className="text-xs text-amber-900">Submitting emails the customer their result.</p>
    </div>
  );
}
