"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefundPanel } from "@/components/admin-ui/refund-panel";
import type { RefundPanelData } from "@/lib/refund-facts";
import { refreshDashboardMetrics } from "./dashboard-actions";

/**
 * Approve or deny one refund request. Approving is the order page's "Refund
 * or cancel" panel (components/admin-ui/refund-panel.tsx), posting to the
 * request (/api/admin/refund-requests/[id]): full, minus shipping & handling,
 * an amount for the order or for chosen cards, with the order's outcome and
 * the reason the customer reads. Deny says why, for support.
 */
export function RefundRequestReview({
  requestId,
  status,
  scope,
  cardIds,
  lastError,
  panel,
}: {
  requestId: string;
  status: "pending" | "processing" | "approved" | "denied";
  scope: "order" | "cards" | "other";
  cardIds: string[];
  lastError: string | null;
  panel: RefundPanelData | null;
}) {
  const router = useRouter();
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    const res = await fetch(`/api/admin/refund-requests/${requestId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const data = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) { setError(data?.error ?? "Something went wrong. Please try again."); router.refresh(); return; }
    await refreshDashboardMetrics().catch(() => router.refresh());
  }

  if (status === "processing") {
    return (
      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
        <p className="font-semibold">This refund is being issued.</p>
        <p className="text-xs mt-1">If it stays like this, check Stripe for the refund before resetting it, so it isn&apos;t refunded twice.</p>
        <button onClick={() => confirm("Checked Stripe and no refund went out for this request?") && send({ action: "reset" })} disabled={busy} className="mt-2 text-xs font-bold underline disabled:opacity-50">
          Reset to waiting
        </button>
        {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
      </div>
    );
  }

  const input = "h-9 w-full border border-border rounded-lg px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 bg-white";

  return (
    <div className="flex flex-col gap-3">
      {lastError && <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">Last try failed: {lastError}</p>}

      {panel ? (
        <RefundPanel target={{ kind: "request", requestId }} {...panel} requested={{ cardIds, scope }} startOpen />
      ) : (
        <p role="alert" className="text-sm font-semibold text-red-700">This order&apos;s refunds couldn&apos;t be read. Reload to try again.</p>
      )}

      <div className="flex flex-col gap-2 border-t border-border pt-3">
        {!denying ? (
          <button onClick={() => { setDenying(true); setError(""); }} disabled={busy} className="self-start h-9 px-4 rounded-lg border border-border text-sm font-bold text-red-600 hover:border-red-300">
            Deny this request…
          </button>
        ) : (
          <>
            <label htmlFor={`deny-${requestId}`} className="text-sm font-semibold">Why it&apos;s denied (support sees this)</label>
            <input id={`deny-${requestId}`} className={input} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => (note.trim() ? send({ action: "deny", note: note.trim() }) : setError("Say why, so support can tell the customer."))}
                disabled={busy}
                className="h-9 px-4 rounded-lg bg-red-600 text-white text-sm font-bold hover:bg-red-700 disabled:opacity-50"
              >
                {busy ? "Saving…" : "Deny request"}
              </button>
              <button onClick={() => setDenying(false)} disabled={busy} className="h-9 px-4 rounded-lg text-sm font-semibold text-muted-foreground">Back</button>
            </div>
          </>
        )}
        {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      </div>
    </div>
  );
}
