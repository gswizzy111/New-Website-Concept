"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Truck } from "lucide-react";
import { manualOutcome, manualQuestion, manualSplitNote, type ManualOutcome } from "@/lib/intake/packing-view";
import { cleanTrackingNumber, MANUAL_CARRIERS, parseManualShipment, type ManualShipmentRequest } from "@/lib/intake/shipping/types";

/**
 * "Enter tracking by hand" (owner, Dec 7 2026: "allow me to input shipping
 * info for certain parts of an order and have that tier shipped back with
 * the other still not"): a bag (or several, one package) shipped with a
 * label made somewhere else (the post office counter, another site). Staff
 * type the carrier (USPS, UPS, FedEx, DHL, or another name), the tracking
 * number and, if they like, the service; checked here as the API checks it
 * (parseManualShipment), then a confirm step says plainly that it marks the
 * bag shipped and emails the customer that tracking. The caller posts
 * (postManualTracking: POST /api/admin/intake/bags/<id>/ship-manual), shows
 * the answer and refreshes. A 409 for a 'together' order (`splitNeeded`)
 * asks whether the package went on its own, then posts again with
 * split: true. Used by the order page's bag rows and Ship together, and the
 * packing page.
 */

/** What staff typed, checked (the tracking number cleaned: no spaces or dashes, upper case). */
export type ManualEntry = { carrier: string; trackingNumber: string; service?: string };

/** POST ship-manual's body: ManualShipmentRequest, plus `split` (ship this package without the other bags of a 'together' order). */
export type ManualBody = ManualShipmentRequest & { split?: boolean };

/** POST /api/admin/intake/bags/<bagId>/ship-manual. Throws only when the server can't be reached. */
export async function postManualTracking(bagId: string, body: ManualBody): Promise<ManualOutcome> {
  const res = await fetch(`/api/admin/intake/bags/${encodeURIComponent(bagId)}/ship-manual`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return manualOutcome(res.status, await res.json().catch(() => null));
}

const OTHER = "__other";
const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

function Spinner() {
  return <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />;
}

type Step =
  | { kind: "edit" }
  | { kind: "confirm"; entry: ManualEntry }
  | { kind: "split"; entry: ManualEntry; leftOut: string[] };

export function ManualTrackingForm({ idPrefix, codes, customerEmail, splitNote = null, staysNote = null, busy, large = false, onSubmit, onCancel }: {
  idPrefix: string;
  /** The Bag IDs in this package (the bag posted from first). */
  codes: readonly string[];
  customerEmail: string | null;
  /** Known before posting: the package leaves out bags of a 'together' order (manualSplitNote). Shown on the confirm step. */
  splitNote?: string | null;
  /** The order's other bags that stay not shipped (manualStaysText). Shown on the confirm step. */
  staysNote?: string | null;
  busy: boolean;
  /** The packing page's larger controls. */
  large?: boolean;
  /**
   * Post it. `split`: staff said the package went on its own after the API
   * asked (409 splitNeeded). Resolves to the API's outcome (null: it couldn't
   * be reached); the caller shows the message and refreshes.
   */
  onSubmit: (entry: ManualEntry, split: boolean) => Promise<ManualOutcome | null>;
  onCancel: () => void;
}) {
  const [carrierPick, setCarrierPick] = useState("");
  const [otherCarrier, setOtherCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [service, setService] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "edit" });
  const firstRef = useRef<HTMLSelectElement>(null);
  const yesRef = useRef<HTMLButtonElement>(null);

  // Keyboard focus follows the step: the carrier when the form opens (or comes back), the Yes button to confirm
  useEffect(() => {
    (step.kind === "edit" ? firstRef.current : yesRef.current)?.focus();
  }, [step.kind]);

  const box = large
    ? "flex flex-col gap-3 rounded-xl border-2 border-border bg-secondary/40 p-3"
    : "mt-1 flex flex-col gap-2 rounded-lg border border-border bg-secondary/40 p-3";
  const button = large ? "min-h-12 rounded-xl px-4" : "min-h-10 rounded-lg px-3";
  const primary = `inline-flex ${button} items-center justify-center gap-1.5 bg-primary text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 ${focusRing}`;
  const outline = `inline-flex ${button} items-center justify-center gap-1.5 border border-border bg-white text-sm font-bold text-foreground hover:border-primary/40 disabled:opacity-50 ${focusRing}`;
  // 16px on phones (no zoom on focus), 14px from sm up
  const field = `${large ? "min-h-12 rounded-xl" : "min-h-10 rounded-lg"} w-full border border-border bg-white px-2.5 text-base text-foreground sm:text-sm ${focusRing}`;
  const labelCls = "text-xs font-semibold text-foreground";
  const pkg = codes.length > 1 ? "this package" : "this bag";

  const cleaned = cleanTrackingNumber(tracking);
  const typed = tracking.trim();

  function next() {
    if (carrierPick === OTHER && !otherCarrier.trim()) {
      setError("Type the carrier's name.");
      return;
    }
    const checked = parseManualShipment({ carrier: carrierPick === OTHER ? otherCarrier : carrierPick, trackingNumber: tracking, service });
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(null);
    setStep({ kind: "confirm", entry: { carrier: checked.carrier, trackingNumber: checked.trackingNumber, ...(checked.service ? { service: checked.service } : {}) } });
  }

  async function send(entry: ManualEntry, split: boolean) {
    const out = await onSubmit(entry, split);
    // Saved: the caller closes the form. Couldn't reach the server: stay here to try again
    if (!out || out.ok) return;
    if (out.splitNeeded && !split) setStep({ kind: "split", entry, leftOut: out.leftOut });
    else setStep({ kind: "edit" });
  }

  if (step.kind === "confirm") {
    return (
      <div role="group" aria-labelledby={`${idPrefix}-confirm`} className={box} data-manual-tracking="confirm">
        {/* (as each page's own confirm reads: the packing page's Confirm, the order page's Mark shipped question) */}
        <p id={`${idPrefix}-confirm`} className={`${large ? "text-[15px] font-semibold leading-snug" : "text-sm"} text-foreground break-words`}>
          {manualQuestion(step.entry, codes, customerEmail)}
        </p>
        {splitNote && <p className="text-sm text-amber-900 break-words">{splitNote}</p>}
        {!splitNote && staysNote && <p className="text-xs text-muted-foreground break-words">{staysNote}</p>}
        <div className="flex flex-wrap gap-2">
          <button ref={yesRef} type="button" onClick={() => send(step.entry, false)} disabled={busy} aria-busy={busy || undefined} className={primary}>
            {busy ? <Spinner /> : <Truck className="size-4" strokeWidth={1.75} aria-hidden="true" />}
            {busy ? "Saving…" : "Yes, mark shipped"}
          </button>
          <button type="button" onClick={() => setStep({ kind: "edit" })} disabled={busy} className={outline}>Back</button>
        </div>
      </div>
    );
  }

  if (step.kind === "split") {
    return (
      <div role="group" aria-labelledby={`${idPrefix}-split`} className={box} data-manual-tracking="split">
        <p id={`${idPrefix}-split`} className="text-sm font-semibold text-amber-900 break-words">{manualSplitNote(step.leftOut)}</p>
        <p className="text-sm text-foreground">Did {pkg} go on its own? Then it is marked shipped and the other bags ship later.</p>
        <div className="flex flex-wrap gap-2">
          <button ref={yesRef} type="button" onClick={() => send(step.entry, true)} disabled={busy} aria-busy={busy || undefined} className={primary}>
            {busy ? <Spinner /> : <Truck className="size-4" strokeWidth={1.75} aria-hidden="true" />}
            {busy ? "Saving…" : "Yes, it went on its own"}
          </button>
          <button type="button" onClick={() => setStep({ kind: "edit" })} disabled={busy} className={outline}>Back</button>
        </div>
      </div>
    );
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        next();
      }}
      aria-labelledby={`${idPrefix}-title`}
      className={box}
      data-manual-tracking="edit"
    >
      <div>
        <p id={`${idPrefix}-title`} className="text-sm font-bold text-foreground">Enter tracking by hand</p>
        <p className="text-xs text-muted-foreground">For a label made somewhere else (the post office, another site). Nothing is bought here.</p>
      </div>
      {/* One column: the order page's Shipping card is a narrow sidebar */}
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${idPrefix}-carrier`} className={labelCls}>Carrier</label>
          <select
            ref={firstRef}
            id={`${idPrefix}-carrier`}
            value={carrierPick}
            onChange={(e) => setCarrierPick(e.target.value)}
            disabled={busy}
            className={field}
          >
            <option value="">Choose the carrier</option>
            {MANUAL_CARRIERS.map((c) => <option key={c} value={c}>{c}</option>)}
            <option value={OTHER}>Other</option>
          </select>
        </div>
        {carrierPick === OTHER && (
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${idPrefix}-other`} className={labelCls}>Carrier name</label>
            <input
              id={`${idPrefix}-other`}
              type="text"
              value={otherCarrier}
              maxLength={30}
              autoComplete="off"
              onChange={(e) => setOtherCarrier(e.target.value)}
              aria-describedby={`${idPrefix}-other-hint`}
              disabled={busy}
              className={field}
            />
            {/* (isListedCarrier: only USPS, UPS, FedEx and DHL are followed by the daily delivery check) */}
            <p id={`${idPrefix}-other-hint`} className="text-xs text-muted-foreground">Delivery isn&apos;t checked here for other carriers.</p>
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${idPrefix}-tracking`} className={labelCls}>Tracking number</label>
          <input
            id={`${idPrefix}-tracking`}
            type="text"
            value={tracking}
            maxLength={60}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setTracking(e.target.value)}
            aria-describedby={`${idPrefix}-tracking-hint`}
            disabled={busy}
            className={`${field} font-mono`}
          />
          <p id={`${idPrefix}-tracking-hint`} className="text-xs text-muted-foreground break-all">
            {cleaned && cleaned !== typed ? `Saved as ${cleaned}` : "Spaces and dashes are dropped."}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${idPrefix}-service`} className={labelCls}>
            Service <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input
            id={`${idPrefix}-service`}
            type="text"
            value={service}
            maxLength={60}
            autoComplete="off"
            placeholder="e.g. Priority Mail"
            onChange={(e) => setService(e.target.value)}
            disabled={busy}
            className={field}
          />
        </div>
      </div>
      {error && <p role="alert" className="text-xs font-semibold text-red-800 break-words">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={primary}>Continue</button>
        <button type="button" onClick={onCancel} disabled={busy} className={outline}>Cancel</button>
      </div>
    </form>
  );
}
