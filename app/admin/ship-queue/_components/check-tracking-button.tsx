"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/admin-ui/button";
import { checkSummary, checkedAtText, laterTime, parseCheckResult } from "../_lib/tracking-ui";

/**
 * "Check tracking now" for the Ship Queue: asks Shippo about the bought,
 * unshipped labels (POST /api/admin/ship-queue/check-tracking), says what it
 * found, then reloads the list so scanned packages drop off. Also shows when
 * tracking was last checked (store_config, or this session's last check).
 */
export function CheckTrackingButton({ lastCheckedAt }: { lastCheckedAt: string | null }) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [sessionCheckedAt, setSessionCheckedAt] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const busy = checking || refreshing;
  const checkedAt = laterTime(lastCheckedAt, sessionCheckedAt);

  async function check() {
    if (busy) return;
    setChecking(true);
    setMessage("");
    setError("");
    try {
      const res = await fetch("/api/admin/ship-queue/check-tracking", { method: "POST" });
      const data = await res.json().catch(() => null);
      const result = res.ok ? parseCheckResult(data) : null;
      if (!result) {
        const said = data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
          ? (data as { error: string }).error
          : "";
        setError(said || "Could not check tracking. Try again in a minute.");
        return;
      }
      setSessionCheckedAt(result.checkedAt);
      setMessage(checkSummary(result));
      startRefresh(() => router.refresh());
    } catch {
      setError("Could not check tracking. Check your connection and try again.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="mt-3 flex flex-col gap-2" data-tracking-check>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="button" variant="outline" size="lg" onClick={check} disabled={busy} className="px-3 font-semibold">
          {busy
            ? <Loader2 strokeWidth={1.75} aria-hidden className="motion-safe:animate-spin" />
            : <RefreshCw strokeWidth={1.75} aria-hidden />}
          {checking ? "Checking tracking…" : refreshing ? "Updating list…" : "Check tracking now"}
        </Button>
        {checkedAt && (
          <p className="text-xs text-muted-foreground" data-tracking-checked-at>
            Tracking checked {checkedAtText(checkedAt)}
          </p>
        )}
      </div>
      <p role="status" aria-live="polite" className={message ? "text-sm font-semibold text-foreground break-words" : "sr-only"}>
        {message}
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-700 break-words">{error}</p>
      )}
      <p className="text-xs text-muted-foreground">
        Packages leave this list once USPS scans them (checked every 30 minutes).
      </p>
    </div>
  );
}
