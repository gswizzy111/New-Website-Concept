"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { NOTE_MAX, TRACKING_BADGE, dollars, type InboundLabelEntry } from "@/lib/inbound-labels/rules";

/** One label of the order, as the server page hands it over. */
export type PanelEntry = InboundLabelEntry & {
  /** The permanent label link to copy and send (absolute) */
  link: string | null;
  /** Live Shippo tracking (at most 10 minutes old), when looked up */
  track: { status: string | null; details: string | null; eta: string | null } | null;
};

export type BuySummary = {
  from: string;
  to: string;
  service: string;
  insurance: string | null;
  signature: boolean;
  email: string | null;
};

type BuyResponse = {
  ok?: boolean;
  error?: string;
  notSetUp?: boolean;
  inProgress?: { id: string; canClear: boolean };
  number?: number;
  label?: { carrier: string | null; service: string | null; cost_cents: number | null; tracking_number: string | null; label_url: string | null };
  link?: string | null;
  repeated?: boolean;
  emailed?: boolean;
  emailError?: string | null;
  saveError?: string | null;
};

function newRequestId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function when(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center min-h-9 px-3 rounded-lg border border-border bg-white text-xs font-bold text-foreground hover:border-primary/40 hover:text-primary transition-colors"
    >
      <span aria-live="polite">{state === "copied" ? "Copied ✓" : state === "failed" ? "Select it and copy" : label}</span>
    </button>
  );
}

function StatusBadge({ entry }: { entry: PanelEntry }) {
  if (entry.status === "buying") return <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">Being bought…</span>;
  if (entry.status === "unfinished") return <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">Never finished</span>;
  if (entry.status === "voided") return <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">Voided</span>;
  const status = entry.deliveredAt ? "DELIVERED" : entry.track?.status ?? entry.trackingStatus ?? (entry.trackingNumber ? "UNKNOWN" : null);
  if (!status) return null;
  const badge = TRACKING_BADGE[status] ?? { label: status, cls: "bg-gray-100 text-gray-600" };
  return <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.label}</span>;
}

/**
 * "Labels to send cards in" on the admin order page: every prepaid label the
 * customer can ship cards to us with (the order's first, then each extra),
 * and "Buy another label to send cards in" (POST /api/admin/orders/[id]/inbound-labels).
 */
export function InboundLabelsPanel({
  orderId,
  entries,
  setUp,
  loadError,
  refusal,
  firstMissing,
  summary,
}: {
  orderId: string;
  entries: PanelEntry[];
  /** False until supabase/migrations/20261128_inbound_labels.sql is applied */
  setUp: boolean;
  /** The sentence to show when it isn't set up, or the history couldn't load */
  loadError: string | null;
  /** Why this order can't get another label now, or null */
  refusal: string | null;
  /** A prepaid-label order whose first label was never made */
  firstMissing: boolean;
  summary: BuySummary;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; clearId: string | null } | null>(null);
  const [done, setDone] = useState<BuyResponse | null>(null);
  const [clearing, setClearing] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<string | null>(null);
  const [cleared, setCleared] = useState("");
  // The last tap's answer was lost: keep its id, so tapping again finds that label instead of buying a second
  const [lostAnswer, setLostAnswer] = useState(false);

  const bought = entries.filter((e) => e.number != null);
  const pending = entries.filter((e) => e.status === "buying" || e.status === "unfinished");
  const failed = entries.filter((e) => e.status === "failed");
  const canBuy = setUp && !refusal;

  function start() {
    setOpen(true);
    setDone(null);
    setError(null);
    setCleared("");
    if (!lostAnswer || !requestId) setRequestId(newRequestId());
  }

  async function buy() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/inbound-labels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, note }),
      });
      const data = (await res.json().catch(() => ({}))) as BuyResponse;
      setLostAnswer(false);
      if (!res.ok || !data.ok) {
        setError({ text: data.error ?? "The label wasn't bought. Try again.", clearId: data.inProgress?.canClear ? data.inProgress.id : null });
        // A refusal that ended this try (nothing in flight for it) gets a fresh id next time
        if (!data.inProgress) setRequestId(newRequestId());
        router.refresh();
        return;
      }
      setDone(data);
      setOpen(false);
      setNote("");
      router.refresh();
    } catch {
      // The answer was lost: the same id again finds this tap's label instead of buying a second
      setLostAnswer(true);
      setError({ text: "No answer from the site. Tap Buy again: it finds this same label instead of buying a second.", clearId: null });
    } finally {
      setBusy(false);
    }
  }

  async function clear(labelId: string) {
    setClearing(labelId);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/inbound-labels`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ labelId, action: "not_bought" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError({ text: data.error ?? "Not cleared. Try again.", clearId: null });
        return;
      }
      setError(null);
      setConfirmClear(null);
      setCleared("Cleared. You can buy another label now.");
      setRequestId(newRequestId());
      router.refresh();
    } catch {
      setError({ text: "Network error. Not cleared.", clearId: null });
    } finally {
      setClearing(null);
    }
  }

  const clearControl = (labelId: string) => confirmClear === labelId ? (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold text-red-800">Only if Shippo shows no label for it. Clear it?</span>
      <button type="button" onClick={() => clear(labelId)} disabled={clearing === labelId} className="min-h-9 px-3 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 disabled:opacity-50">
        {clearing === labelId ? "Clearing…" : "Yes, none was bought"}
      </button>
      <button type="button" onClick={() => setConfirmClear(null)} className="min-h-9 px-3 rounded-lg border border-border bg-white text-xs font-bold">Cancel</button>
    </div>
  ) : (
    <button type="button" onClick={() => setConfirmClear(labelId)} className="mt-2 min-h-9 px-3 rounded-lg border border-red-300 bg-white text-xs font-bold text-red-700 hover:bg-red-50">
      It wasn&apos;t bought: clear it
    </button>
  );

  return (
    <section id="inbound-labels" aria-labelledby="inbound-labels-h" className="scroll-mt-20 bg-white rounded-xl border border-border p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
        <h2 id="inbound-labels-h" className="font-heading font-black text-lg text-foreground">Labels to send cards in</h2>
        <span className="text-xs font-semibold text-muted-foreground">{bought.length} label{bought.length === 1 ? "" : "s"}</span>
      </div>
      <p className="text-xs text-muted-foreground mb-4">
        Prepaid labels the customer ships cards to you with. The order keeps its first label; each label bought here is another package for the same order. Its cards go in through Receiving, and the order&apos;s status doesn&apos;t change.
      </p>

      {bought.length === 0 && pending.length === 0 && (
        <p className="mb-4 text-sm text-muted-foreground">No prepaid label on this order yet.</p>
      )}

      {(bought.length > 0 || pending.length > 0) && (
        <ul className="mb-4 flex flex-col gap-3">
          {[...bought, ...pending].map((e) => (
            <li key={e.id} className={`rounded-lg border p-3 ${e.status === "unfinished" ? "border-red-200 bg-red-50" : e.status === "buying" ? "border-amber-200 bg-amber-50" : "border-border"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-bold text-sm text-foreground">
                  {e.number != null ? `Label ${e.number}` : "New label"}
                  {e.first ? <span className="font-medium text-muted-foreground"> · first label</span> : e.note ? <span className="font-medium text-muted-foreground"> · {e.note}</span> : null}
                </p>
                <StatusBadge entry={e} />
              </div>
              {(e.carrier || e.service) && <p className="text-xs text-muted-foreground mt-0.5">{[e.carrier, e.service].filter(Boolean).join(" ")}{e.costCents != null ? ` · ${dollars(e.costCents)}` : ""}</p>}
              {e.trackingNumber && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {e.trackingUrl ? (
                    <a href={e.trackingUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-sm font-semibold text-foreground underline underline-offset-2 break-all">{e.trackingNumber}</a>
                  ) : (
                    <span className="font-mono text-sm font-semibold text-foreground break-all">{e.trackingNumber}</span>
                  )}
                  <CopyButton text={e.trackingNumber} label="Copy tracking" />
                </div>
              )}
              {e.track?.details && !e.deliveredAt && <p className="text-xs text-blue-800 mt-1">{e.track.details}</p>}
              {e.track?.eta && !e.deliveredAt && (
                <p className="text-xs font-semibold text-blue-900 mt-0.5">ETA: {new Date(e.track.eta).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</p>
              )}
              {!e.first && e.status === "purchased" && (
                <p className="text-xs text-muted-foreground mt-1">
                  Bought {when(e.purchasedAt ?? e.createdAt)}{e.createdBy ? ` by ${e.createdBy}` : ""}
                  {e.deliveredAt ? ` · Delivered ${when(e.deliveredAt)}` : ""}
                  {" · "}
                  {e.emailedAt ? "Emailed to the customer" : <span className="font-semibold text-amber-700">Not emailed{e.emailError ? ` (${e.emailError})` : ""}: copy the link and send it</span>}
                </p>
              )}
              {e.status === "buying" && <p className="text-xs text-amber-800 mt-1">Started {when(e.createdAt)}{e.createdBy ? ` by ${e.createdBy}` : ""}. Refresh in a moment.</p>}
              {e.status === "unfinished" && (
                <div className="mt-1">
                  <p className="text-xs text-red-800">
                    Started {when(e.createdAt)}{e.createdBy ? ` by ${e.createdBy}` : ""} and never finished{e.error ? `: ${e.error}` : ""}. Check Shippo&apos;s transactions for this order before buying another.
                  </p>
                  {clearControl(e.id)}
                </div>
              )}
              {e.labelPath && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <a href={e.labelPath} target="_blank" rel="noopener noreferrer" className="inline-flex items-center min-h-9 px-3 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold hover:bg-blue-100 transition-colors">
                    📄 Open label to print
                  </a>
                  {e.link && <CopyButton text={e.link} label="Copy link" />}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {failed.length > 0 && (
        <details className="mb-4 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-semibold min-h-9 inline-flex items-center">{failed.length} tr{failed.length === 1 ? "y" : "ies"} that didn&apos;t buy a label</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {failed.map((e) => (
              <li key={e.id}>{when(e.createdAt)}{e.createdBy ? ` (${e.createdBy})` : ""}: {e.error ?? "not bought"}</li>
            ))}
          </ul>
        </details>
      )}

      {done && (
        <div role="status" className="mb-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-900">
          <p className="font-bold">
            {done.repeated ? "Already bought: " : ""}Label {done.number} bought{done.label?.carrier || done.label?.service ? `: ${[done.label?.carrier, done.label?.service].filter(Boolean).join(" ")}` : ""}{done.label?.cost_cents != null ? `, ${dollars(done.label.cost_cents)}` : ""}.
          </p>
          {done.label?.tracking_number && (
            <p className="mt-1 flex flex-wrap items-center gap-2">
              Tracking <span className="font-mono font-semibold break-all">{done.label.tracking_number}</span>
              <CopyButton text={done.label.tracking_number} label="Copy tracking" />
            </p>
          )}
          <p className="mt-1">
            {done.emailed ? `Emailed to ${summary.email}.` : `Not emailed (${done.emailError ?? "unknown error"}). Copy the link and send it to the customer.`}
          </p>
          {done.link && (
            <div className="mt-2 flex flex-wrap gap-2">
              <a href={done.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center min-h-9 px-3 rounded-lg bg-green-700 text-white text-xs font-bold hover:bg-green-800">📄 Open label to print</a>
              <CopyButton text={done.link} label="Copy link" />
            </div>
          )}
          {done.saveError && <p role="alert" className="mt-2 font-semibold text-red-700">{done.saveError}</p>}
        </div>
      )}

      {cleared && <p role="status" className="mb-3 text-sm font-semibold text-green-700">{cleared}</p>}

      {!canBuy ? (
        <div>
          <button type="button" disabled className="inline-flex items-center min-h-11 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-bold opacity-40 cursor-not-allowed">
            Buy another label to send cards in
          </button>
          <p className={`mt-2 text-xs ${setUp ? "text-muted-foreground" : "text-amber-800"}`}>{setUp ? refusal : loadError}</p>
        </div>
      ) : !open ? (
        <button type="button" onClick={start} className="inline-flex items-center min-h-11 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-bold hover:bg-primary/90 transition-colors">
          Buy another label to send cards in
        </button>
      ) : (
        <div className="rounded-lg border border-border bg-secondary/40 p-4">
          <p className="font-heading font-black text-base text-foreground mb-3">Buy another label to send cards in</p>
          <label htmlFor="inbound-label-note" className="block text-xs font-bold uppercase tracking-widest text-muted-foreground mb-1">Note (only staff see it)</label>
          <input
            id="inbound-label-note"
            type="text"
            value={note}
            maxLength={NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
            placeholder="second batch, forgot a card"
            className="w-full h-11 border border-border rounded-lg px-3 text-base sm:text-sm bg-white focus:outline-none focus:border-primary transition-colors"
          />
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="font-bold text-muted-foreground">From</dt><dd className="text-foreground">{summary.from}</dd>
            <dt className="font-bold text-muted-foreground">To</dt><dd className="text-foreground">{summary.to}</dd>
            <dt className="font-bold text-muted-foreground">Service</dt><dd className="text-foreground">{summary.service}</dd>
            <dt className="font-bold text-muted-foreground">Insurance</dt><dd className="text-foreground">{summary.insurance ?? "None (none was bought for the trip in)"}</dd>
            {summary.signature && (<><dt className="font-bold text-muted-foreground">Signature</dt><dd className="text-foreground">Signature confirmation, as on the first label</dd></>)}
            <dt className="font-bold text-muted-foreground">Email</dt>
            <dd className="text-foreground">{summary.email ? `The label goes to ${summary.email}` : "No email on this order: copy the label's link and send it yourself"}</dd>
          </dl>
          {firstMissing && (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              This order&apos;s first label was never made. For that one, use Regenerate label under Shipping. Buy here only for another package.
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Shippo charges the shop for the label.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={buy} disabled={busy} className="inline-flex items-center min-h-11 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-bold hover:bg-primary/90 transition-colors disabled:opacity-50">
              {busy ? "Buying…" : summary.email ? "Buy label and email it" : "Buy label"}
            </button>
            <button type="button" onClick={() => { setOpen(false); setError(null); }} disabled={busy} className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-white text-sm font-bold disabled:opacity-50">
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <p>{error.text}</p>
          {error.clearId && clearControl(error.clearId)}
        </div>
      )}
    </section>
  );
}
