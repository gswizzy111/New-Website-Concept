"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, LoaderCircle, PackageCheck, Printer } from "lucide-react";
import type { PrepareConflict, PreparePlan, PrepareResponse, PreparedBag } from "@/lib/intake/prepare-labels";
import { DEFAULT_STOCK, LABEL_STOCKS, isStockId } from "@/lib/intake/labels/stock";
import { UNPAID_CONFIRM } from "@/app/admin/receiving/_components/payment";
import { findPrinter, isQZActive, printPdfBase64 } from "@/lib/qz-print";
import {
  NEEDS_DIALOG_TEXT, PRINT_BAGGY_TEXT, RECEIVE_AND_PRINT_TEXT, RECEIVE_NOTE, UNPAID_MISSING_TEXT, UNPAID_TICK_TEXT,
  doneTitle, needsUnpaidConfirm, printRoute, printedText, receivePrintMode, type PrintRoute,
} from "@/lib/packing-slip/receive-print";
import { DEFAULT_PRINTER, LabelPrintButton, paperGroup, recordBagPrint, toBase64, useLabelPrinter, useShareDevice } from "./label-print-button";
import { PrintOrderLabels } from "./print-order-labels";

/**
 * One tap after a scan (owner, Nov 28 2026: the customer's packing slip QR
 * "brings up our page which marks it as [received] and also gives us the
 * button to print out the label"). For an order that is:
 *
 * - Awaiting Cards: "Cards arrived: receive and print bag label". The tap
 *   POSTs prepare-labels { confirmReceive: true } (exactly the Receive
 *   button: Card IDs, tier bags with due dates, Cards Received, the
 *   customer's cards-received email and texts), then prints every bag's
 *   label. An order that isn't paid asks the Receive button's confirm first
 *   (a tick, sent as allowUnpaid).
 * - Already received (in the shop): "Print baggy label": the bags' labels
 *   print (unbagged cards are bagged first when nothing needs asking; no
 *   status change, no email).
 *
 * Printing happens in the same tap wherever the device allows it: a computer
 * opens the PDF in the tab the tap opened (or prints through QZ Tray when it
 * is connected); a phone tries the share sheet (Labelife) and, if it wants a
 * fresh tap, shows a Print button; the Katasymbol (pictures) always prints
 * from its own Print button. Anything only the full "Print labels" dialog
 * can ask (a card with no tier, cards added later) hands over to it.
 * Nothing happens without the tap: a scan alone changes nothing.
 *
 * Used by the scan landing (/admin/receiving/open/<code>) and the Scan page.
 */

type Paper = { widthIn: number; heightIn: number };

export type ReceiveAndPrintProps = {
  orderId: string;
  orderNumber: string;
  /** orders.status: awaiting_cards receives; received, in_progress, completed, shipped_back, delivered print; anything else shows nothing. */
  status: string | null | undefined;
  /** orders.payment_status: anything but "paid" asks the unpaid confirm before receiving. */
  paymentStatus: string | null | undefined;
  /** The label stock when the page knows it (getLabelSettings); else read from the Receiving settings. */
  paper?: Paper;
  /** After the order was received or its labels printed. Default: router.refresh() (the page shows the bags). */
  onDone?: (result: PrepareResponse) => void;
  /** "lg": the page's one big button (default); "md": a normal button, for a list or a panel. */
  size?: "lg" | "md";
  /** "primary" (default) or "secondary" (outlined, when another button is the page's main step). */
  tone?: "primary" | "secondary";
  className?: string;
};

type Result = {
  res: PrepareResponse;
  bags: PreparedBag[];
  pdfUrl: string;
  fileName: string;
  route: PrintRoute;
  /** The labels went to a printer or a tab (else the Print button below does it). */
  printed: boolean;
  problem: string | null;
};

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const TIMEOUT_MS = 60_000;

type Reply<T> = { ok: true; body: T } | { ok: false; status: number; body: unknown; error: string };

async function call<T>(url: string, init: RequestInit = {}): Promise<Reply<T>> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", ...init, signal: abort.signal });
    const body = (await res.json().catch(() => null)) as unknown;
    if (res.ok) return { ok: true, body: body as T };
    const said = (body as { error?: unknown } | null)?.error;
    const error = res.status === 401 ? "You're signed out. Sign in again, then try again." : typeof said === "string" && said ? said : `Something went wrong (${res.status}). Try again.`;
    return { ok: false, status: res.status, body, error };
  } catch {
    return {
      ok: false,
      status: 0,
      body: null,
      error: abort.signal.aborted
        ? "No answer from the server. Check the connection, then tap again: it never receives or bags a card twice."
        : "No connection. Check it, then try again.",
    };
  } finally {
    clearTimeout(timer);
  }
}

function isConflict(body: unknown): body is PrepareConflict {
  const b = body as Partial<PrepareConflict> | null;
  return !!b && typeof b.mode === "string" && Array.isArray(b.tierQuestions) && Array.isArray(b.bags);
}

function stockPaper(stock: unknown): Paper {
  const s = LABEL_STOCKS[isStockId(stock) ? stock : DEFAULT_STOCK];
  return { widthIn: s.widthIn, heightIn: s.heightIn };
}

/** The tab opened by the tap, while the labels are got ready (a browser only allows a new tab straight from a tap). */
function openWaitingTab(): Window | null {
  const win = window.open("", "_blank");
  if (!win) return null;
  try {
    win.document.title = "Bag label";
    win.document.body.innerHTML = '<p style="font:600 18px system-ui,sans-serif;margin:2rem">Getting the bag label ready…</p>';
  } catch {
    // Nothing to show meanwhile
  }
  return win;
}

export function ReceiveAndPrint({ orderId, orderNumber, status, paymentStatus, paper, onDone, size = "lg", tone = "primary", className = "" }: ReceiveAndPrintProps) {
  const router = useRouter();
  const uid = useId();
  const share = useShareDevice();
  const [savedPaper, setSavedPaper] = useState<Paper | null>(null);
  const paperNow = paper ?? savedPaper ?? stockPaper(DEFAULT_STOCK);
  const group = paperGroup(paperNow);
  const savedPrinter = useLabelPrinter(group);
  const printer = savedPrinter ?? DEFAULT_PRINTER[group];

  // The mode the order was in when the button showed (kept while a tap runs and after it, so the page's
  // reload with the new status doesn't swap the button under the staff member's finger)
  const liveMode = receivePrintMode(status, paymentStatus);
  const [tapped, setTapped] = useState<ReturnType<typeof receivePrintMode> | null>(null);
  const mode = tapped ?? liveMode;
  const [unpaidAsk, setUnpaidAsk] = useState(false);
  const unpaid = needsUnpaidConfirm(mode, paymentStatus) || (mode === "receive" && unpaidAsk);
  const [unpaidOk, setUnpaidOk] = useState(false);
  const [unpaidMissing, setUnpaidMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [handOver, setHandOver] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const running = useRef(false);
  const resultRef = useRef<HTMLDivElement>(null);

  // The label stock from the Receiving settings, when the page didn't give it
  useEffect(() => {
    if (paper) return;
    let cancelled = false;
    void call<{ labels?: { stock?: unknown } }>("/api/admin/intake/settings").then((r) => {
      if (!cancelled && r.ok && isStockId(r.body?.labels?.stock)) setSavedPaper(stockPaper(r.body.labels.stock));
    });
    return () => {
      cancelled = true;
    };
  }, [paper]);

  useEffect(() => {
    if (result) resultRef.current?.focus({ preventScroll: false });
  }, [result]);

  if (mode === "none" && !result) return null;

  function finish(res: PrepareResponse) {
    if (onDone) onDone(res);
    else router.refresh();
  }

  /** Prints the bags' labels the way `route` says; returns the result to show. */
  async function printBags(res: PrepareResponse, route: PrintRoute, win: Window | null): Promise<Result> {
    const bags = res.bags.filter((b) => b.cardCount > 0);
    const ids = bags.map((b) => b.id);
    // A fresh address each time: the label is drawn again, never an older file
    const pdfUrl = `/api/admin/intake/labels/order/${encodeURIComponent(orderId)}?bags=${ids.join(",")}&v=${Date.now().toString(36)}`;
    const fileName = bags.length === 1 ? `${bags[0].code}-label.pdf` : `${orderNumber || "order"}-labels.pdf`;
    const base = { res, bags, pdfUrl, fileName };
    if (route === "tab" && win && !win.closed) {
      win.location.replace(new URL(pdfUrl, window.location.href).href);
      void recordBagPrint(ids, true);
      return { ...base, route, printed: true, problem: null };
    }
    if (route === "qz") {
      try {
        const got = await fetch(pdfUrl, { cache: "no-store" });
        if (!got.ok) throw new Error(`HTTP ${got.status}`);
        const base64 = toBase64(await got.arrayBuffer());
        const name = await findPrinter(localStorage.getItem("qz_printer") ?? "D520");
        await printPdfBase64(base64, name, paperNow);
        await recordBagPrint(ids, true);
        return { ...base, route, printed: true, problem: null };
      } catch (err) {
        console.error("QZ Tray print failed:", err);
        return { ...base, route: "tap", printed: false, problem: "QZ Tray couldn't print." };
      }
    }
    if (route === "share") {
      try {
        const got = await fetch(pdfUrl, { cache: "no-store" });
        if (!got.ok) throw new Error(`HTTP ${got.status}`);
        const file = new File([await got.blob()], fileName, { type: "application/pdf" });
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file], title: fileName });
          await recordBagPrint(ids, true);
          return { ...base, route, printed: true, problem: null };
        }
      } catch {
        // The phone wants a fresh tap for the share sheet (or it was closed): the Print button below
      }
    }
    return { ...base, route: "tap", printed: false, problem: null };
  }

  async function go() {
    if (running.current || busy) return;
    if (unpaid && !unpaidOk) {
      setUnpaidMissing(true);
      document.getElementById(`${uid}-unpaid`)?.focus();
      return;
    }
    running.current = true;
    const startMode = mode;
    setTapped(startMode);
    setBusy(true);
    setError(null);
    setHandOver(null);
    setResult(null);
    const route = printRoute({ printer, share, qz: isQZActive() });
    // Opened now, from the tap: filled with the PDF once the labels are ready
    let win = route === "tab" ? openWaitingTab() : null;
    const closeWin = () => {
      if (win && !win.closed) win.close();
      win = null;
    };
    let printed = false;
    try {
      let answer: PrepareResponse | null = null;
      const url = `/api/admin/intake/orders/${encodeURIComponent(orderId)}/prepare-labels`;
      const post = (body: Record<string, unknown>) =>
        call<PrepareResponse>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

      if (startMode === "receive") {
        const r = await post({ confirmReceive: true, ...(unpaid ? { allowUnpaid: true } : {}) });
        if (r.ok) answer = r.body;
        else if (r.status === 409 && isConflict(r.body)) {
          closeWin();
          if (r.body.needsAllowUnpaid) {
            setUnpaidAsk(true);
            setError(r.body.error);
          } else setHandOver(r.body.error || NEEDS_DIALOG_TEXT);
          return;
        } else {
          closeWin();
          setError(r.error);
          return;
        }
      } else {
        // Already in the shop: print the bags as they are, bagging first only when nothing needs asking
        const plan = await call<PreparePlan>(url);
        if (!plan.ok) {
          closeWin();
          setError(plan.error);
          return;
        }
        const p = plan.body;
        const asks = p.needsAnswers || (p.addedLater?.length ?? 0) > 0 || p.mode === "receive_first";
        if (p.mode === "not_allowed") {
          closeWin();
          setError(p.reason || "Labels can't be printed for this order.");
          return;
        }
        if (asks) {
          closeWin();
          setHandOver(NEEDS_DIALOG_TEXT);
          return;
        }
        if (p.toBag > 0 || (p.dueDatesToFill ?? 0) > 0) {
          const r = await post({});
          if (!r.ok) {
            closeWin();
            if (r.status === 409 && isConflict(r.body)) setHandOver(r.body.error || NEEDS_DIALOG_TEXT);
            else setError(r.error);
            return;
          }
          answer = r.body;
        } else {
          answer = {
            ok: true,
            bags: p.bags.map((b) => ({ id: b.id, code: b.code, tier: b.tier, tierName: b.tierName, cardCount: b.cardCount })),
            newlyBagged: 0, addedLaterReceived: 0, addedLaterLeft: 0, emailed: false, orderStatusChanged: false,
            shelves: [], dueDatesFilled: [], message: "",
          };
        }
      }

      if (!answer.bags.some((b) => b.cardCount > 0)) {
        closeWin();
        setError(answer.message || "This order has no cards in bags to label yet.");
        finish(answer);
        return;
      }
      setResult(await printBags(answer, route, win));
      printed = true;
      finish(answer);
    } finally {
      running.current = false;
      setBusy(false);
      // Nothing printed: the button follows the order again (its status may have changed meanwhile)
      if (!printed) setTapped(null);
    }
  }

  const big = size === "lg";
  const buttonCls = big
    ? `inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl px-5 text-lg font-black transition-colors ${focusRing}`
    : `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition-colors ${focusRing}`;
  const toneCls = tone === "primary" ? "bg-primary text-primary-foreground hover:bg-primary/90" : "border-2 border-primary bg-white text-primary hover:bg-primary/5";
  const Icon = mode === "receive" ? PackageCheck : Printer;
  const label = mode === "receive" ? RECEIVE_AND_PRINT_TEXT : PRINT_BAGGY_TEXT;
  const working = mode === "receive" ? "Receiving…" : "Getting the label ready…";

  return (
    <div className={`flex flex-col gap-3 ${className}`} data-receive-print={mode}>
      {result ? (
        <div ref={resultRef} tabIndex={-1} role="status" className="rounded-2xl border-2 border-green-300 bg-green-50 p-4 text-green-950 outline-none">
          <p className="flex items-start gap-2 font-heading text-2xl font-black leading-tight">
            <CircleCheck className="mt-0.5 size-6 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0 break-words">{doneTitle(mode, result.res.orderStatusChanged, result.bags.length)}</span>
          </p>
          {result.res.message && <p className="mt-1 text-sm font-semibold break-words">{result.res.message}</p>}
          {result.res.emailed && !/email/i.test(result.res.message) && <p className="mt-1 text-sm">The customer got the cards-received email.</p>}
          <p className="mt-2 text-base font-bold break-words">{printedText(result.route, result.bags.length)}</p>
          {result.problem && <p className="mt-1 text-sm font-semibold text-red-800">{result.problem}</p>}
          <div className="mt-3">
            <LabelPrintButton
              key={result.pdfUrl}
              pdfUrl={result.pdfUrl}
              fileName={result.fileName}
              bagIds={result.bags.map((b) => b.id)}
              paper={paperNow}
              variant={result.printed ? "secondary" : "primary"}
            >
              {result.printed ? "Print again" : result.bags.length === 1 ? "Print 1 label" : `Print ${result.bags.length} labels`}
            </LabelPrintButton>
          </div>
        </div>
      ) : (
        <>
          {unpaid && (
            <div className="rounded-xl border-2 border-red-600 bg-red-50 px-3 py-2">
              <p className="pt-1 text-sm font-bold text-red-800">{UNPAID_CONFIRM}</p>
              <label htmlFor={`${uid}-unpaid`} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-red-800">
                <input
                  id={`${uid}-unpaid`}
                  type="checkbox"
                  checked={unpaidOk}
                  disabled={busy}
                  aria-invalid={(unpaidMissing && !unpaidOk) || undefined}
                  aria-describedby={unpaidMissing && !unpaidOk ? `${uid}-unpaid-err` : undefined}
                  onChange={(e) => {
                    setUnpaidOk(e.target.checked);
                    if (e.target.checked) setUnpaidMissing(false);
                  }}
                  className={`size-5 shrink-0 accent-red-700 ${focusRing}`}
                />
                <span>{UNPAID_TICK_TEXT}</span>
              </label>
              {unpaidMissing && !unpaidOk && (
                <p id={`${uid}-unpaid-err`} role="alert" className="pb-1 text-xs font-semibold text-red-700">
                  {UNPAID_MISSING_TEXT}
                </p>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => void go()}
            aria-disabled={busy || undefined}
            aria-describedby={mode === "receive" ? `${uid}-note` : undefined}
            className={`${buttonCls} ${toneCls} ${busy ? "cursor-wait opacity-70" : ""}`}
          >
            {busy ? (
              <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Icon className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span className="min-w-0">{busy ? working : label}</span>
          </button>
          {mode === "receive" && (
            <p id={`${uid}-note`} className="text-center text-sm text-muted-foreground">
              {RECEIVE_NOTE}
            </p>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800 break-words">
          <CircleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span className="min-w-0">{error}</span>
        </p>
      )}
      {handOver && (
        <div role="status" className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <p className="font-semibold break-words">{handOver}</p>
          <PrintOrderLabels orderId={orderId} orderNumber={orderNumber} status={status} paymentStatus={paymentStatus} variant="primary" refreshAfterBagging />
        </div>
      )}
      <span aria-live="polite" className="sr-only">
        {busy ? working : ""}
      </span>
    </div>
  );
}
