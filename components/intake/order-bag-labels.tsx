"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, LoaderCircle, PackageCheck, Printer, RotateCw, Truck } from "lucide-react";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { useLabelPrint } from "@/components/admin/labelife-print-button";
import { packCodePath } from "@/lib/intake/codes";
import {
  buyOutcome, markShippedQuestion, money, oneTapText, packagesPaidText, packageStatus, serviceName, shipOutcome, trackingHref, whenText,
  type PackageTone,
} from "@/lib/intake/packing-view";
import { REPLACE_NOTE_MAX, REPLACE_REASONS, type OrderBagLabel, type ReplaceReason } from "@/lib/intake/shipping/types";

/**
 * The admin order page's Shipping card, Return to Customer: one row per tier
 * bag (a prep bag R too), each with its own return label ("make it so that
 * we can create labels for the seperate tiers", the owner, Nov 28 2026).
 * Each row: tier, Bag ID, its state, tracking, and the one thing to do now,
 * through the same API as the bag's packing page (POST
 * /api/admin/intake/bags/<id>/ship-label and /shipped): "Buy return label for
 * this bag", then Print label and Mark shipped; once it has a label, "Buy
 * another return label" (the package came back, was lost) asks why first.
 * Every answer is shown as the API words it; then the page reloads. A
 * refunded order's bags are listed too (its cards still go back to the
 * customer), each row saying "Refunded order".
 */

const TONE: Record<PackageTone, string> = {
  done: "bg-green-100 text-green-800",
  label: "bg-blue-100 text-blue-800",
  ready: "bg-amber-100 text-amber-900",
  work: "bg-gray-100 text-gray-700",
};
const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const primary = `inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 ${focusRing}`;
const outline = `inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-border bg-white px-3 text-sm font-bold text-foreground hover:border-primary/40 disabled:opacity-50 ${focusRing}`;
const link = `inline-flex min-h-10 items-center gap-1 text-xs font-bold text-primary hover:underline ${focusRing}`;

const api = (bagId: string) => `/api/admin/intake/bags/${encodeURIComponent(bagId)}`;

function Spinner() {
  return <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />;
}

function PrintLabel({ labelUrl }: { labelUrl: string }) {
  const { status, print } = useLabelPrint(labelUrl, { fileName: "return-label.pdf" });
  return (
    <button type="button" onClick={() => print()} disabled={status === "sharing"} className={primary}>
      {status === "sharing" ? <Spinner /> : <Printer className="size-4" strokeWidth={1.75} aria-hidden="true" />}
      Print label
    </button>
  );
}

/** Why another label: Came back to us / Lost / Other (a note; required for Other). */
export function ReplaceReasonForm({ busy, onSubmit, onCancel, submitLabel = "Buy another label", idPrefix }: {
  busy: boolean;
  onSubmit: (reason: ReplaceReason, note: string) => void;
  onCancel: () => void;
  submitLabel?: string;
  idPrefix: string;
}) {
  const [reason, setReason] = useState<ReplaceReason | null>(null);
  const [note, setNote] = useState("");
  const needsNote = reason === "other" && !note.trim();
  return (
    <fieldset className="mt-2 flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <legend className="px-1 text-xs font-bold text-amber-900">Why another label?</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {(Object.keys(REPLACE_REASONS) as ReplaceReason[]).map((r) => (
          <label key={r} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold text-foreground">
            <input type="radio" name={`${idPrefix}-reason`} value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4 accent-primary" />
            {REPLACE_REASONS[r]}
          </label>
        ))}
      </div>
      <label htmlFor={`${idPrefix}-note`} className="text-xs font-semibold text-amber-900">
        What happened {reason === "other" ? "(needed for Other)" : "(optional)"}
      </label>
      <input
        id={`${idPrefix}-note`}
        type="text"
        value={note}
        maxLength={REPLACE_NOTE_MAX}
        onChange={(e) => setNote(e.target.value)}
        placeholder="e.g. didn't clear customs"
        className="min-h-10 rounded-lg border border-amber-300 bg-white px-2 text-sm text-foreground"
      />
      <p className="text-xs text-amber-900">
        The earlier label stays in the history below. It isn&apos;t refunded automatically: if it was never used, ask Shippo to refund it.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !reason || needsNote} onClick={() => reason && onSubmit(reason, note.trim())} className={primary}>
          {busy && <Spinner />}
          {submitLabel}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className={outline}>Cancel</button>
      </div>
    </fieldset>
  );
}

function BagRow({ row, customerEmail, paidService }: { row: OrderBagLabel; customerEmail: string | null; paidService: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<null | "buy" | "ship">(null);
  const busyRef = useRef(false);
  const [ask, setAsk] = useState<null | "buy" | "ship" | "another">(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; labelUrl?: string | null } | null>(null);
  const s = row.shipment;
  const status = packageStatus({ status: s?.status ?? "none", cardCount: row.cardCount, doneCount: row.doneCount });
  const href = s ? trackingHref(s) : null;
  const facts = s ? [serviceName(s), money(s.costCents)].filter(Boolean).join(" · ") : "";

  async function run(kind: "buy" | "ship", fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    try {
      await fn();
    } catch {
      setNotice({ ok: false, text: "Couldn't reach the server. Check the connection, then try again." });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const buy = (body: Record<string, unknown>) => run("buy", async () => {
    setNotice(null);
    const res = await fetch(`${api(row.bagId)}/ship-label`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = buyOutcome(res.status, await res.json().catch(() => null));
    setNotice(out.ok ? { ok: true, text: out.message } : { ok: false, text: out.message, labelUrl: out.labelUrl });
    setAsk(null);
    router.refresh();
  });

  const ship = () => run("ship", async () => {
    setNotice(null);
    const res = await fetch(`${api(row.bagId)}/shipped`, { method: "POST" });
    const out = shipOutcome(res.status, await res.json().catch(() => null));
    setNotice({ ok: out.ok, text: out.message });
    setAsk(null);
    router.refresh();
  });

  return (
    <li className="flex flex-col gap-1.5 px-3 py-3" data-bag-code={row.bagCode} aria-labelledby={`bag-${row.bagId}-title`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={`bag-${row.bagId}-title`} className="flex flex-wrap items-baseline gap-x-2 font-sans text-sm font-bold text-foreground">
          <span>{row.tierName}</span>
          <span className="font-mono text-xs font-black">{row.bagCode}</span>
        </h3>
        <span className="text-xs text-muted-foreground">{row.cardCount === 1 ? "1 card" : `${row.cardCount} cards`}</span>
        {/* A refunded order's cards still go back to the customer, done or not: no "N of M done" before its label */}
        {(!row.refundedOrder || s) && <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${TONE[status.tone]}`}>{status.text}</span>}
        {row.refundedOrder && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-800">Refunded order</span>}
      </div>
      {s && (s.trackingNumber || facts) && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {facts && <span>{facts}</span>}
          {s.trackingNumber && (href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="font-mono text-primary hover:underline break-all">{s.trackingNumber}</a>
          ) : <span className="font-mono break-all">{s.trackingNumber}</span>)}
          {s.shippedAt && <span>Shipped {whenText(s.shippedAt)}</span>}
        </p>
      )}
      {row.next === "blocked" && row.blocked && <p className="text-xs text-muted-foreground break-words">{row.blocked}</p>}
      {row.next === "wait" && row.blocked && <p className="text-xs font-semibold text-amber-800 break-words">{row.blocked}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {row.next === "buy" && ask !== "buy" && (
          <button type="button" onClick={() => setAsk("buy")} disabled={busy !== null} className={primary}>
            <PackageCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Buy return label for this bag
          </button>
        )}
        {row.next === "print_and_ship" && s?.labelUrl && <PrintLabel labelUrl={s.labelUrl} />}
        {row.next === "print_and_ship" && ask !== "ship" && (
          <button type="button" onClick={() => setAsk("ship")} disabled={busy !== null} className={outline}>
            <Truck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Mark shipped
          </button>
        )}
        {row.canReplace && ask !== "another" && (
          <button type="button" onClick={() => setAsk("another")} disabled={busy !== null} className={outline}>
            <RotateCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Buy another return label
          </button>
        )}
        <AdminLink href={packCodePath(row.bagCode)} className={`${link} ml-auto`}>Packing page →</AdminLink>
      </div>

      {ask === "buy" && (
        <div role="group" aria-label={`Buy the return label for bag ${row.bagCode}`} className="mt-1 flex flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3">
          <p className="text-sm text-blue-900">Buy the return label for bag {row.bagCode}? {oneTapText(paidService)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => buy({})} disabled={busy !== null} className={primary}>
              {busy === "buy" && <Spinner />}
              {busy === "buy" ? "Buying the label…" : "Yes, buy label"}
            </button>
            <button type="button" onClick={() => setAsk(null)} disabled={busy !== null} className={outline}>Cancel</button>
            <AdminLink href={packCodePath(row.bagCode)} className={link}>Choose another rate →</AdminLink>
          </div>
        </div>
      )}
      {ask === "ship" && (
        <div role="group" aria-label={`Mark bag ${row.bagCode} shipped`} className="mt-1 flex flex-col gap-2 rounded-lg border border-border bg-secondary/40 p-3">
          <p className="text-sm text-foreground">{markShippedQuestion(customerEmail)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={ship} disabled={busy !== null} className={primary}>
              {busy === "ship" && <Spinner />}
              Yes, mark shipped
            </button>
            <button type="button" onClick={() => setAsk(null)} disabled={busy !== null} className={outline}>Cancel</button>
          </div>
        </div>
      )}
      {ask === "another" && s && (
        <ReplaceReasonForm
          idPrefix={`another-${row.bagId}`}
          busy={busy === "buy"}
          onCancel={() => setAsk(null)}
          onSubmit={(reason, note) => buy({ replace: { shipmentId: s.id, reason, ...(note ? { note } : {}) } })}
        />
      )}
      {notice && (
        <div role={notice.ok ? "status" : "alert"} className={`rounded-lg border px-3 py-2 text-xs font-semibold break-words ${notice.ok ? "border-green-300 bg-green-50 text-green-900" : "border-red-300 bg-red-50 text-red-800"}`}>
          {notice.text}
          {notice.labelUrl && (
            <a href={notice.labelUrl} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center gap-1 underline">
              <ExternalLink className="size-3" strokeWidth={1.75} aria-hidden="true" />
              Open the label that was bought
            </a>
          )}
        </div>
      )}
    </li>
  );
}

export function OrderBagLabels({ rows, customerEmail, paidService, packagesPaid }: {
  rows: OrderBagLabel[];
  customerEmail: string | null;
  paidService: string | null;
  /** Packages back the customer paid for (packagesPaidFor: one per tier bag), null when no return shipping was paid. */
  packagesPaid: number | null;
}) {
  if (rows.length === 0) return null;
  const sent = rows.filter((r) => r.shipment?.status === "shipped" || r.shipment?.status === "delivered").length;
  // More bags than packages paid for (an order from before per-tier shipping, a tier change): staff see it before buying
  const short = packagesPaid !== null && rows.length > packagesPaid;
  return (
    <section aria-labelledby="bag-labels-title" className="mt-1">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 id="bag-labels-title" className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
          {rows.length === 1 ? "Its bag" : `Bags (${rows.length}, one label each)`}
        </h3>
        <p className="text-xs font-semibold text-muted-foreground">
          <span className={short ? "text-amber-800" : undefined}>{packagesPaidText(packagesPaid)}</span>
          {rows.length > 1 && <> · {sent} of {rows.length} shipped</>}
        </p>
      </div>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {rows.map((r) => <BagRow key={r.bagId} row={r} customerEmail={customerEmail} paidService={paidService} />)}
      </ul>
    </section>
  );
}
