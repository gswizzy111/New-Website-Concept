"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Keyboard, LoaderCircle, PackageCheck, Printer, RotateCw, TriangleAlert, Truck } from "lucide-react";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { useLabelPrint } from "@/components/admin/labelife-print-button";
import { packCodePath } from "@/lib/intake/codes";
import { ManualTrackingForm, postManualTracking, type ManualEntry } from "@/components/intake/manual-tracking-form";
import {
  bagRowPackages, bagRowSent, buyOutcome, dayText, isLastPackage, isManualShipment, lastPackageNote, manualSplitNote, manualStaysText, markShippedQuestion, money,
  oneTapText, orderLabelPackageText, packagesPaidText, packageStatus, packageWithText, partialQuestion, serviceName, shipModeLine, shipOutcome, splitQuestion,
  tierShipSummary, togetherMoneyLine, togetherQuestion, trackingHref, whenText,
  type ManualOutcome, type PackageTone,
} from "@/lib/intake/packing-view";
import {
  paidPackagesText, REPLACE_NOTE_MAX, REPLACE_REASONS, TOGETHER_MONEY_NOTE, type OrderBagLabel, type ReplaceReason, type ReturnShipMode,
} from "@/lib/intake/shipping/types";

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
 *
 * Ship together or separately (owner, Dec 1 2026): "Ship together" ticks the
 * bags that can be bought now and buys ONE label for them (POST ship-label
 * on the first with `together`: the rest); every ticked bag then shows that
 * label ("In one package with …") and Mark shipped on any of them ships the
 * package. The customer's choice and what they paid for are shown, with
 * "Combining or splitting bags doesn't refund or charge the customer
 * anything". A 'together' order's finished bag that waits for the others
 * says so, and its button reads "Ship this bag now" (asks first).
 *
 * Several tiers, shipped at different times (owner, Dec 7 2026: "separate
 * print buttons for each orders shipping label", "combine shipments into
 * one", "it also has to be able to be seen that one order was already
 * shipped"): every row with a label of its own has its own Print label
 * (shipped and delivered too); a bag that went in the package of the order's
 * whole-order label reads Shipped / Delivered with that label's tracking and
 * its own Print label; a bag that label didn't take says so in amber and
 * keeps its Buy. Above the rows, which tiers went and which didn't
 * (data-tier-summary), in red when the order reads Shipped Back or Delivered
 * but a bag is still here. Ship together for the order's last bags says
 * buying it marks the order Shipped Back with that label's tracking.
 *
 * Tracking entered by hand (owner, Dec 7 2026: "allow me to input shipping
 * info for certain parts of an order and have that tier shipped back with
 * the other still not"): each row that can still buy its label (amber
 * "outside order label" rows too) also offers "Enter tracking by hand" for
 * a label made somewhere else, and Ship together offers "Enter tracking for
 * ticked bags" (ManualTrackingForm: POST .../ship-manual, from the first
 * ticked bag with `together`: the rest). It marks that package shipped and
 * emails the customer the tracking; the other bags stay not shipped. A
 * typed-in shipment has no label file: its row reads "Entered by hand" with
 * the carrier, service and tracking, and has no Print label.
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
/** A secondary, quieter action ("Enter tracking by hand"). */
const quiet = `inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-xs font-bold text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50 ${focusRing}`;

const api = (bagId: string) => `/api/admin/intake/bags/${encodeURIComponent(bagId)}`;

function Spinner() {
  return <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />;
}

/** One bag's label. `quiet`: the package already went (a reprint), so it isn't the row's main button. */
function PrintLabel({ labelUrl, quiet = false }: { labelUrl: string; quiet?: boolean }) {
  const { status, print } = useLabelPrint(labelUrl, { fileName: "return-label.pdf" });
  return (
    <button type="button" onClick={() => print()} disabled={status === "sharing"} className={quiet ? outline : primary}>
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

function BagRow({ row, customerEmail, paidService, splitting = false, alone = false, orderLabelMates = [], leftOut = [], othersLeft = [] }: {
  row: OrderBagLabel;
  customerEmail: string | null;
  paidService: string | null;
  /** A 'together' order: the other bags with no label yet (Bag IDs), which a package of this bag alone leaves out. */
  leftOut?: readonly string[];
  /** The order's other bags not shipped yet (Bag IDs): they stay not shipped when this one is. */
  othersLeft?: readonly string[];
  /** The other bags that went in the whole-order label's package with this one (row.orderLabel): their Bag IDs. */
  orderLabelMates?: readonly string[];
  /**
   * A 'together' order with other bags still to ship: this bag's own label
   * splits the customer's one package, so its button is "Ship this bag on its
   * own" (secondary), asks with the split question and posts split: true.
   */
  splitting?: boolean;
  /** The bag's earlier package (set aside or given up) is suggested again: its own label posts split: true (this bag only). */
  alone?: boolean;
}) {
  const packageCodes = row.packageBags.length ? [row.bagCode, ...row.packageBags.map((b) => b.bagCode)] : null;
  const router = useRouter();
  const [busy, setBusy] = useState<null | "buy" | "ship" | "manual">(null);
  const busyRef = useRef(false);
  const [ask, setAsk] = useState<null | "buy" | "ship" | "another" | "manual">(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; labelUrl?: string | null } | null>(null);
  const s = row.shipment;
  // Tracking typed in by hand (a label made somewhere else): no label file, so nothing to print
  const manual = isManualShipment(s);
  // Went in the package of the order's whole-order label: shipped (or delivered) with that label, no label of its own
  const ol = row.orderLabel;
  const baseStatus = packageStatus({ status: ol?.status ?? s?.status ?? "none", cardCount: row.cardCount, doneCount: row.doneCount });
  // (typed in, but Mark shipped didn't finish: there is no label, so not "Label bought")
  const status = manual && !ol && s?.status === "purchased" ? { text: "Tracking saved, not shipped", tone: baseStatus.tone } : baseStatus;
  const href = s ? trackingHref(s) : null;
  const facts = s ? [serviceName(s), money(s.costCents)].filter(Boolean).join(" · ") : "";
  const olHref = ol ? trackingHref(ol) : null;
  const olService = ol ? serviceName(ol) : null;
  const olShipped = ol ? dayText(ol.boughtAt) : null;
  const olDelivered = ol ? dayText(ol.deliveredAt) : null;
  // Every label of its own prints from its row, before and after it ships (reprints too)
  const ownLabel = s?.labelUrl && (row.next === "print_and_ship" || row.next === "shipped" || row.next === "delivered") ? s.labelUrl : null;

  async function run(kind: "buy" | "ship" | "manual", fn: () => Promise<void>) {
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

  // "Enter tracking by hand": split as the buy button does (a 'together' order's bag going on its own), or once staff said so
  const canEnter = row.next === "buy";
  const splitNote = (row.waiting || splitting) && leftOut.length ? manualSplitNote(leftOut) : null;
  async function enter(entry: ManualEntry, split: boolean): Promise<ManualOutcome | null> {
    let out = null as ManualOutcome | null;
    await run("manual", async () => {
      setNotice(null);
      const answer = await postManualTracking(row.bagId, { ...entry, ...(split || row.waiting || splitting || alone ? { split: true } : {}) });
      out = answer;
      setNotice({ ok: answer.ok, text: answer.message });
      // An error keeps the form (and what was typed) open to fix it; the page reloads either way
      if (answer.ok) setAsk(null);
      router.refresh();
    });
    return out;
  }

  return (
    <li className="flex flex-col gap-1.5 px-3 py-3" data-bag-code={row.bagCode} aria-labelledby={`bag-${row.bagId}-title`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={`bag-${row.bagId}-title`} className="flex flex-wrap items-baseline gap-x-2 font-sans text-sm font-bold text-foreground">
          <span>{row.tierName}</span>
          <span className="font-mono text-xs font-black">{row.bagCode}</span>
        </h3>
        <span className="text-xs text-muted-foreground">{row.cardCount === 1 ? "1 card" : `${row.cardCount} cards`}</span>
        {/* A refunded order's cards still go back to the customer, done or not: no "N of M done" before its label */}
        {(!row.refundedOrder || s || ol) && <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${TONE[status.tone]}`}>{status.text}</span>}
        {row.refundedOrder && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-800">Refunded order</span>}
      </div>
      {s && (s.trackingNumber || facts) && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {manual && <span className="rounded-full border border-border bg-secondary px-2 py-0.5 font-bold text-foreground" data-entered-by-hand>Entered by hand</span>}
          {facts && <span>{facts}</span>}
          {s.trackingNumber && (href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="font-mono text-primary hover:underline break-all">{s.trackingNumber}</a>
          ) : <span className="font-mono break-all">{s.trackingNumber}</span>)}
          {s.shippedAt && <span>Shipped {whenText(s.shippedAt)}</span>}
          {s.deliveredAt && <span>Delivered {whenText(s.deliveredAt)}</span>}
        </p>
      )}
      {ol && (olService || ol.trackingNumber || olShipped || olDelivered) && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {olService && <span>{olService}</span>}
          {ol.trackingNumber && (olHref ? (
            <a href={olHref} target="_blank" rel="noopener noreferrer" className="font-mono text-primary hover:underline break-all">{ol.trackingNumber}</a>
          ) : <span className="font-mono break-all">{ol.trackingNumber}</span>)}
          {olShipped && <span>Shipped {olShipped}</span>}
          {olDelivered && <span>Delivered {olDelivered}</span>}
        </p>
      )}
      {ol && <p className="text-xs font-bold text-blue-800" data-order-label-package>{orderLabelPackageText(orderLabelMates)}</p>}
      {packageCodes && <p className="text-xs font-bold text-blue-800" data-package-with>{packageWithText(row.packageBags.map((b) => b.bagCode))}</p>}
      {row.outsideOrderLabel && (
        <p className="flex items-start gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs font-bold text-amber-900 break-words" data-outside-order-label>
          <TriangleAlert className="mt-px size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{row.outsideOrderLabel}</span>
        </p>
      )}
      {row.next === "blocked" && row.blocked && !ol && <p className="text-xs text-muted-foreground break-words">{row.blocked}</p>}
      {row.next === "wait" && row.blocked && <p className="text-xs font-semibold text-amber-800 break-words">{row.blocked}</p>}
      {row.next === "buy" && row.waiting && <p className="text-xs font-semibold text-amber-800 break-words" data-together-waiting>{row.waiting}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {row.next === "buy" && ask !== "buy" && (
          <button type="button" onClick={() => setAsk("buy")} disabled={busy !== null} className={row.waiting || splitting ? outline : primary}>
            <PackageCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {row.waiting ? "Ship this bag now" : splitting ? "Ship this bag on its own" : "Buy return label for this bag"}
          </button>
        )}
        {canEnter && ask !== "manual" && (
          <button type="button" onClick={() => setAsk("manual")} disabled={busy !== null} className={quiet}>
            <Keyboard className="size-4" strokeWidth={1.75} aria-hidden="true" />
            Enter tracking by hand
          </button>
        )}
        {ownLabel && <PrintLabel labelUrl={ownLabel} quiet={row.next !== "print_and_ship"} />}
        {ol && <PrintLabel labelUrl={ol.labelUrl} quiet />}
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
          <p className="text-sm text-blue-900">
            {row.waiting || splitting ? `${splitQuestion(row.bagCode)} ` : alone ? `Buy the return label for bag ${row.bagCode} on its own? ` : `Buy the return label for bag ${row.bagCode}? `}
            {oneTapText(paidService)}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => buy(row.waiting || splitting || alone ? { split: true } : {})} disabled={busy !== null} className={primary}>
              {busy === "buy" && <Spinner />}
              {busy === "buy" ? "Buying the label…" : row.waiting || splitting ? "Yes, ship it on its own" : "Yes, buy label"}
            </button>
            <button type="button" onClick={() => setAsk(null)} disabled={busy !== null} className={outline}>Cancel</button>
            <AdminLink href={packCodePath(row.bagCode)} className={link}>Choose another rate →</AdminLink>
          </div>
        </div>
      )}
      {ask === "ship" && (
        <div role="group" aria-label={`Mark bag ${row.bagCode} shipped`} className="mt-1 flex flex-col gap-2 rounded-lg border border-border bg-secondary/40 p-3">
          <p className="text-sm text-foreground">{markShippedQuestion(customerEmail, packageCodes)}</p>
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
      {ask === "manual" && canEnter && (
        <ManualTrackingForm
          idPrefix={`manual-${row.bagId}`}
          codes={[row.bagCode]}
          customerEmail={customerEmail}
          splitNote={splitNote}
          staysNote={manualStaysText(othersLeft)}
          busy={busy === "manual"}
          onSubmit={enter}
          onCancel={() => setAsk(null)}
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

/**
 * "Ship together": the bags whose label can be bought now, ticked to go in
 * ONE package with one label (POST ship-label on the first ticked bag with
 * `together`: the others). Asks first, saying what the customer paid for;
 * when the ticked bags are every bag still to ship, also that buying it
 * marks them shipped and the order Shipped Back with that label's tracking
 * (the server does: BuyBagLabelResponse shippedNow). "Enter tracking for
 * ticked bags": the ticked bags went in one package with a label made
 * somewhere else (POST ship-manual on the first, `together`: the others).
 */
function ShipTogetherBox({ rows, suggested, packagesPaid, paidService, mode, customerEmail }: {
  rows: OrderBagLabel[];
  suggested: readonly string[];
  packagesPaid: number | null;
  paidService: string | null;
  mode: ReturnShipMode;
  customerEmail: string | null;
}) {
  const router = useRouter();
  const buyable = rows.filter((r) => r.next === "buy");
  const [ticked, setTicked] = useState<string[]>(() => suggested.filter((id) => buyable.some((r) => r.bagId === id)));
  const [ask, setAsk] = useState<null | "buy" | "manual">(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; labelUrl?: string | null } | null>(null);
  if (buyable.length < 2) return null;
  const chosen = buyable.filter((r) => ticked.includes(r.bagId));
  const codes = chosen.map((r) => r.bagCode);
  // A 'together' order: the bags still to ship that this label leaves out (then it's a split: asked, and posted with split: true).
  // A bag that went in the whole-order label's package has gone already
  const leftOut = mode === "together" ? rows.filter((r) => !r.shipment && !r.orderLabel && !ticked.includes(r.bagId)).map((r) => r.bagCode) : [];
  // Every bag still to ship is ticked: the order's last package, shipped (and the order Shipped Back) as it is bought
  const last = isLastPackage(rows, chosen.map((r) => r.bagId));

  async function buyTogether() {
    if (busyRef.current || chosen.length < 2) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const [first, ...rest] = chosen;
      const res = await fetch(`${api(first.bagId)}/ship-label`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ together: rest.map((r) => r.bagId), ...(leftOut.length ? { split: true } : {}) }),
      });
      const out = buyOutcome(res.status, await res.json().catch(() => null));
      setNotice(out.ok ? { ok: true, text: out.message } : { ok: false, text: out.message, labelUrl: out.labelUrl });
      setAsk(null);
      router.refresh();
    } catch {
      setNotice({ ok: false, text: "Couldn't reach the server. Check the connection, then try again." });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  // The ticked bags went in one package with a label made somewhere else: the tracking, from the first ticked bag
  async function enterTogether(entry: ManualEntry, split: boolean): Promise<ManualOutcome | null> {
    if (busyRef.current || chosen.length < 2) return null;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const [first, ...rest] = chosen;
      const out = await postManualTracking(first.bagId, { ...entry, together: rest.map((r) => r.bagId), ...(split || leftOut.length ? { split: true } : {}) });
      setNotice({ ok: out.ok, text: out.message });
      if (out.ok) setAsk(null);
      router.refresh();
      return out;
    } catch {
      setNotice({ ok: false, text: "Couldn't reach the server. Check the connection, then try again." });
      return null;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  // The order's other bags not shipped yet stay so
  const staying = rows.filter((r) => !bagRowSent(r) && !ticked.includes(r.bagId)).map((r) => r.bagCode);

  return (
    <fieldset data-ship-together className="mb-3 flex flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50/60 p-3">
      <legend className="px-1 text-xs font-bold uppercase tracking-widest text-blue-900">Ship together (one label)</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {buyable.map((r) => {
          const on = ticked.includes(r.bagId);
          return (
            <label key={r.bagId} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-semibold text-foreground">
              <input
                type="checkbox"
                checked={on}
                disabled={busy}
                onChange={() => setTicked(on ? ticked.filter((x) => x !== r.bagId) : [...ticked, r.bagId])}
                className="size-4 accent-primary"
              />
              <span className="font-mono text-xs font-black">{r.bagCode}</span>
              <span>{r.tierName}</span>
            </label>
          );
        })}
      </div>
      {ask === "buy" ? (
        <div role="group" aria-label="Buy one label for the ticked bags" className="flex flex-col gap-2 rounded-lg border border-blue-200 bg-white p-3">
          <p className="text-sm text-blue-900">{leftOut.length ? partialQuestion(codes, leftOut) : togetherQuestion(codes, packagesPaid)} {oneTapText(paidService)}</p>
          {last && <p className="text-sm font-bold text-blue-900" data-last-package>{lastPackageNote(customerEmail)}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={buyTogether} disabled={busy} className={primary}>
              {busy && <Spinner />}
              {busy ? "Buying the label…" : "Yes, buy one label"}
            </button>
            <button type="button" onClick={() => setAsk(null)} disabled={busy} className={outline}>Cancel</button>
          </div>
        </div>
      ) : ask === "manual" && chosen.length >= 2 ? (
        <ManualTrackingForm
          idPrefix="manual-together"
          codes={codes}
          customerEmail={customerEmail}
          splitNote={leftOut.length ? manualSplitNote(leftOut) : null}
          staysNote={manualStaysText(staying)}
          busy={busy}
          onSubmit={enterTogether}
          onCancel={() => setAsk(null)}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setAsk("buy")} disabled={busy || chosen.length < 2} className={primary}>
            <PackageCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {chosen.length >= 2 ? `Buy one label for ${chosen.length} bags` : "Tick 2 or more bags"}
          </button>
          {chosen.length >= 2 && (
            <button type="button" onClick={() => setAsk("manual")} disabled={busy} className={quiet}>
              <Keyboard className="size-4" strokeWidth={1.75} aria-hidden="true" />
              Enter tracking for ticked bags
            </button>
          )}
          <p className="text-xs text-blue-900">{togetherMoneyLine(packagesPaid)}</p>
        </div>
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
    </fieldset>
  );
}

export function OrderBagLabels({ rows, customerEmail, paidService, packagesPaid, together, orderStatus = null }: {
  rows: OrderBagLabel[];
  customerEmail: string | null;
  paidService: string | null;
  /** The order's status (orders.status): Shipped Back or Delivered with a bag still here is called out above the rows. */
  orderStatus?: string | null;
  /** Packages back the customer paid for (packagesPaidFor: one per tier bag), null when no return shipping was paid. */
  packagesPaid: number | null;
  /**
   * Ship together or separately (OrderReturnShipping): the customer's
   * choice, whether bags can be combined (the migration), and the bags to
   * tick at first. Absent: as before (each bag its own label).
   */
  together?: { mode: ReturnShipMode; ready: boolean; suggested: readonly string[] };
}) {
  if (rows.length === 0) return null;
  // Bags shipped together count as one package; so do the bags that went in the whole-order label's package
  const { sent: sentPackages, total: packageCount, combined } = bagRowPackages(rows);
  // More bags than packages paid for (an order from before per-tier shipping, a tier change): staff see it before buying
  const short = packagesPaid !== null && packageCount > packagesPaid;
  const ready = !!together?.ready && rows.length > 1;
  // Which tiers went and which didn't (one shipped, the other still here)
  const summary = tierShipSummary(rows, orderStatus);
  const inOrderLabel = rows.filter((r) => r.orderLabel).map((r) => r.bagCode);
  return (
    <section aria-labelledby="bag-labels-title" className="mt-1">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 id="bag-labels-title" className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
          {rows.length === 1 ? "Its bag" : combined ? `Bags (${rows.length})` : `Bags (${rows.length}, one label each)`}
        </h3>
        <p className="text-xs font-semibold text-muted-foreground">
          <span className={short ? "text-amber-800" : undefined}>{packagesPaidText(packagesPaid)}</span>
          {rows.length > 1 && (combined
            ? <> · {sentPackages} of {packageCount} {packageCount === 1 ? "package" : "packages"} shipped</>
            : <> · {sentPackages} of {rows.length} shipped</>)}
        </p>
      </div>
      {summary && (
        <div
          data-tier-summary
          className={`mb-2 flex flex-col gap-1 rounded-lg border px-3 py-2 text-xs break-words ${summary.warning ? "border-red-300 bg-red-50 text-red-900" : "border-border bg-secondary/40 text-foreground"}`}
        >
          {summary.warning && (
            <p className="flex items-start gap-1.5 text-sm font-bold" data-tier-summary-warning>
              <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>{summary.warning}</span>
            </p>
          )}
          {summary.shipped.length > 0 && (
            <p><span className={`font-bold ${summary.warning ? "" : "text-green-800"}`}>Shipped:</span> {summary.shipped.join("; ")}.</p>
          )}
          <p><span className={`font-bold ${summary.warning ? "" : "text-amber-800"}`}>Not shipped yet:</span> {summary.notShipped.join("; ")}.</p>
        </div>
      )}
      {ready && together && (
        <div className="mb-2 flex flex-col gap-0.5 text-xs" data-ship-mode>
          <p className="font-bold text-foreground">{shipModeLine(together.mode)}</p>
          <p className="text-muted-foreground"><span data-packages-paid>{paidPackagesText(packagesPaid)}</span>. {TOGETHER_MONEY_NOTE}</p>
        </div>
      )}
      {ready && together && <ShipTogetherBox rows={rows} suggested={together.suggested} packagesPaid={packagesPaid} paidService={paidService} mode={together.mode} customerEmail={customerEmail} />}
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {rows.map((r) => (
          <BagRow
            key={r.bagId}
            row={r}
            customerEmail={customerEmail}
            paidService={paidService}
            splitting={ready && together?.mode === "together" && rows.some((o) => o.bagId !== r.bagId && !o.shipment && !o.orderLabel)}
            alone={ready && (together?.suggested.length ?? 0) > 1 && !!together?.suggested.includes(r.bagId)}
            orderLabelMates={r.orderLabel ? inOrderLabel.filter((c) => c !== r.bagCode) : undefined}
            leftOut={ready && together?.mode === "together" ? rows.filter((o) => o.bagId !== r.bagId && !o.shipment && !o.orderLabel).map((o) => o.bagCode) : []}
            othersLeft={rows.filter((o) => o.bagId !== r.bagId && !bagRowSent(o)).map((o) => o.bagCode)}
          />
        ))}
      </ul>
    </section>
  );
}
