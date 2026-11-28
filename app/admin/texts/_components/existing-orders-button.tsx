"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * "Start text updates for orders already in the shop" (POST
 * /api/admin/texts/existing-orders). The page shows the count first; the
 * button asks once more before anything is saved.
 */
export function ExistingOrdersButton({ count, disabledReason }: { count: number; disabledReason: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function start() {
    if (!confirm(`Start text updates for ${count} order${count === 1 ? "" : "s"}? Each one gets an intro text first, then the usual updates.`)) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/admin/texts/existing-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({ ok: false, message: data.error ?? "Nothing was started." });
      } else {
        const n = Number(data.started ?? 0);
        setResult({ ok: true, message: n ? `Started for ${n} order${n === 1 ? "" : "s"}. Their intro texts go out over the next runs (every 5 minutes, 9am to 8pm their time).` : "No orders needed it." });
      }
      router.refresh();
    } catch {
      setResult({ ok: false, message: "Couldn't reach the server. Nothing was started." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-amber-800">Do this after Telnyx approves your campaign, or these texts fail.</p>
      <button
        type="button"
        onClick={start}
        disabled={busy || count === 0 || !!disabledReason}
        className="h-9 px-4 bg-primary text-primary-foreground rounded-lg text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-40"
      >
        {busy ? "Starting…" : "Start text updates for orders already in the shop"}
      </button>
      {disabledReason && <p className="text-xs text-muted-foreground">{disabledReason}</p>}
      {result && (
        <p role="status" className={`text-sm font-medium ${result.ok ? "text-green-700" : "text-red-600"}`}>{result.message}</p>
      )}
    </div>
  );
}
