"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

const btn = "h-9 px-4 rounded-lg text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed transition-colors";

type Result = { ok?: boolean; error?: string; sent?: string[]; warnings?: string[] };

/** What went out (and what didn't), every line once. */
function reportLines(data: Result): string[] {
  return [...new Set([...(data.sent ?? []), ...(data.warnings ?? [])])];
}

/** Approve / Decline (with an optional note) for one drop-off request. */
export function DropoffActions({ id, canApprove, approveBlockedReason }: { id: string; canApprove: boolean; approveBlockedReason?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [problems, setProblems] = useState<string[]>([]);

  async function call(action: "approve" | "decline", body: Record<string, unknown>) {
    setBusy(action);
    setProblems([]);
    const res = await fetch(`/api/admin/dropoffs/${id}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const data: Result = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      const message = data.error ?? (res ? "Something went wrong" : "Couldn't reach the server");
      setProblems([message]);
      toast.error(message);
      return;
    }
    const done = action === "approve" ? "Approved" : "Declined";
    const lines = reportLines(data);
    if (data.warnings?.length) {
      // The row moves to another tab on refresh, so the problems stay up until dismissed
      toast.error(`${done}, but not everything went out.`, { description: lines.join(" "), duration: Infinity, closeButton: true });
    } else if (action === "approve") {
      toast.success("Approved.", { description: lines.join(" ") || "The customer was emailed the address.", duration: 12000, closeButton: true });
    } else {
      toast.success("Declined. The customer was emailed a link to pick a new time.");
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!canApprove || busy !== null}
          title={!canApprove ? approveBlockedReason : undefined}
          onClick={() => confirm("Approve this drop-off? The customer gets the exact address by email (and text if they opted in).") && call("approve", {})}
          className={`${btn} bg-green-600 text-white hover:bg-green-700`}
        >
          {busy === "approve" ? "Approving…" : "Approve"}
        </button>
        {!declining && (
          <button type="button" disabled={busy !== null} onClick={() => setDeclining(true)} className={`${btn} border border-border bg-white text-foreground hover:bg-secondary`}>
            Decline
          </button>
        )}
        {!canApprove && approveBlockedReason && <span className="text-xs text-muted-foreground">{approveBlockedReason}</span>}
      </div>

      {declining && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/40 p-3">
          <label className="flex flex-col gap-1 text-xs font-semibold text-foreground">
            Note to the customer (optional)
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={1000}
              rows={3}
              className="w-full rounded-md border border-border bg-white px-2 py-1.5 text-sm font-normal"
              placeholder="e.g. That time is taken, could you pick another?"
            />
          </label>
          <p className="text-xs text-muted-foreground">The slot is freed and the customer is emailed a link to pick a new time. Refunds stay on the order page.</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy !== null} onClick={() => call("decline", { note: note.trim() || undefined })} className={`${btn} bg-red-600 text-white hover:bg-red-700`}>
              {busy === "decline" ? "Declining…" : "Decline request"}
            </button>
            <button type="button" disabled={busy !== null} onClick={() => setDeclining(false)} className={`${btn} border border-border bg-white`}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {problems.length > 0 && (
        <ul className="rounded-lg border border-red-300 bg-red-50 p-2 text-xs text-red-900 list-disc pl-6">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
    </div>
  );
}

/**
 * Resend confirmation (approved appointments): the approval email and text
 * again. Shows exactly what went out under the button.
 */
export function ResendConfirmation({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const router = useRouter();

  async function resend() {
    if (!confirm("Send the confirmation email and text (with the exact address) to this customer again?")) return;
    setBusy(true);
    setResult(null);
    const res = await fetch(`/api/admin/dropoffs/${id}/resend`, { method: "POST" }).catch(() => null);
    const data: Result = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      const message = data.error ?? (res ? "Something went wrong" : "Couldn't reach the server");
      setResult({ ok: false, lines: [message] });
      toast.error(message);
      return;
    }
    const lines = reportLines(data);
    const ok = !data.warnings?.length;
    setResult({ ok, lines });
    if (ok) toast.success("Confirmation sent again.", { description: lines.join(" ") });
    else toast.error("Not everything went out.", { description: lines.join(" ") });
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={resend}
        disabled={busy}
        className="h-8 w-fit px-3 rounded-lg border border-border bg-white text-xs font-bold text-foreground hover:bg-secondary disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        {busy ? "Sending…" : "Resend confirmation"}
      </button>
      {result && (
        <p role="status" className={`text-xs ${result.ok ? "text-green-800" : "text-red-800"}`}>
          {result.lines.join(" ")}
        </p>
      )}
    </div>
  );
}
