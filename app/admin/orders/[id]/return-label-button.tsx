"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { connectQZ, findPrinter, printLabel, isQZActive, listPrinters } from "@/lib/qz-print";
import { LabelifePrintButton } from "@/components/admin/labelife-print-button";
import { ReplaceReasonForm } from "@/components/intake/order-bag-labels";
import { replaceReasonText, type ReplaceReason } from "@/lib/intake/shipping/types";

type Rate = {
  objectId: string;
  provider: string;
  service: string;
  amount: string;
  currency: string;
  days: number | null;
  /** The service the customer paid for at checkout */
  paid?: boolean;
};

export function ReturnLabelButton({ orderId, existingLabelUrl, insuranceType, insuranceDeclaredValueCents, allowAnother = false }: {
  orderId: string;
  existingLabelUrl?: string | null;
  insuranceType?: string | null;
  insuranceDeclaredValueCents?: number | null;
  /** The label is the whole order's: offer "Buy another return label" (the package came back, was lost). */
  allowAnother?: boolean;
}) {
  const [state, setState] = useState<"idle" | "fetching" | "confirm" | "purchasing" | "printing" | "error">("idle");
  const [rates, setRates] = useState<Rate[]>([]);
  const [selectedRate, setSelectedRate] = useState<Rate | null>(null);
  const [labelUrl, setLabelUrl] = useState<string | null>(existingLabelUrl ?? null);
  const [errorMsg, setErrorMsg] = useState("");
  const [notice, setNotice] = useState("");
  const [printing, setPrinting] = useState(false);
  const [needsRepurchase, setNeedsRepurchase] = useState(false);
  // Set once a label is bought, so it goes straight to Labelife when QZ Tray isn't running
  const [justPurchased, setJustPurchased] = useState(false);
  const [qzConnected, setQzConnected] = useState(false);
  const [printerName, setPrinterName] = useState<string>(() =>
    typeof window !== "undefined" ? (localStorage.getItem("qz_printer") ?? "D520") : "D520"
  );
  // A purchase that never finished (409 staleClaim): the same purchase again, sent only after the warning
  const [staleRetry, setStaleRetry] = useState<{ rate: Rate; insuranceCents: number } | null>(null);
  const [addInsurance, setAddInsurance] = useState(false);
  const [insuranceValue, setInsuranceValue] = useState("");
  // "Buy another return label": why (asked first), and the label it replaces (the one shown)
  const [anotherAsk, setAnotherAsk] = useState(false);
  const [another, setAnother] = useState<{ reason: ReplaceReason; note: string; labelUrl: string } | null>(null);
  const router = useRouter();

  useEffect(() => {
    connectQZ()
      .then(() => setQzConnected(true))
      .catch(() => setQzConnected(false));
  }, []);

  async function handlePrint(url: string) {
    if (!qzConnected && !isQZActive()) {
      window.open(url, "_blank");
      return;
    }
    setPrinting(true);
    try {
      await connectQZ();
      const printer = await findPrinter(printerName);
      const printed = await printLabel(url, printer);
      if (!printed) setNeedsRepurchase(true);
    } catch (err) {
      console.error("Print failed:", err);
      window.open(url, "_blank");
    } finally {
      setPrinting(false);
    }
  }

  async function changePrinter() {
    try {
      await connectQZ();
      const all = await listPrinters();
      const picked = window.prompt(`Available printers:\n${all.join("\n")}\n\nType the printer name exactly:`);
      if (picked?.trim()) { localStorage.setItem("qz_printer", picked.trim()); setPrinterName(picked.trim()); }
    } catch {
      const picked = window.prompt("Enter printer name:");
      if (picked?.trim()) { localStorage.setItem("qz_printer", picked.trim()); setPrinterName(picked.trim()); }
    }
  }

  async function fetchRates(forAnother: boolean = false) {
    setState("fetching");
    setErrorMsg("");
    setNeedsRepurchase(false);
    // Pre-fill insurance from round-trip if applicable
    if ((insuranceType === "round_trip" || insuranceType === "return") && insuranceDeclaredValueCents && insuranceDeclaredValueCents > 0) {
      setAddInsurance(true);
      setInsuranceValue((insuranceDeclaredValueCents / 100).toFixed(0));
    }
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/return-label${forAnother ? "?another=1" : ""}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to get rates");
      if (data.labelUrl && !forAnother) {
        setLabelUrl(data.labelUrl);
        setState("idle");
        return;
      }
      setRates(data.rates);
      setSelectedRate(data.rates.find((r: Rate) => r.paid) ?? data.rates[0]);
      setState("confirm");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Unknown error");
      setState("error");
    }
  }

  /** One tap: buy the service the customer paid for (else the cheapest), with the customer's insurance, if any, and print it. */
  async function quickPrint() {
    setState("fetching");
    setErrorMsg("");
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/return-label`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to get rates");
      if (data.labelUrl) {
        setLabelUrl(data.labelUrl);
        setJustPurchased(true);
        setState("idle");
        return;
      }
      const rates: Rate[] = data.rates ?? [];
      const pick: Rate | undefined = rates.find((r) => r.paid) ?? rates[0];
      if (!pick) throw new Error("No rates available");
      if (!confirm(`Buy a ${pick.provider} ${pick.service} label${pick.paid ? " (what the customer paid for)" : ""} for $${parseFloat(pick.amount).toFixed(2)}${hasRoundTripInsurance ? " (+ insurance)" : ""} and print it?`)) {
        setState("idle");
        return;
      }
      await purchaseLabel(pick);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Unknown error");
      setState("error");
    }
  }

  async function purchaseLabel(rate: Rate | null = selectedRate, retry?: { insuranceCents: number }) {
    const selectedRate = rate;
    if (!selectedRate) return;
    setState("purchasing");
    setStaleRetry(null);
    // When customer paid for round-trip insurance, always apply their declared value — not overridable
    const insuranceCents = retry ? retry.insuranceCents : hasRoundTripInsurance && insuranceDeclaredValueCents
      ? insuranceDeclaredValueCents
      : addInsurance && insuranceValue
        ? Math.round(parseFloat(insuranceValue) * 100)
        : 0;
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/return-label`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rateObjectId: selectedRate.objectId,
          ...(insuranceCents > 0 ? { insuranceDeclaredValueCents: insuranceCents } : {}),
          ...(retry ? { retryStaleClaim: true } : {}),
          ...(another ? { replace: { labelUrl: another.labelUrl, reason: another.reason, ...(another.note ? { note: another.note } : {}) } } : {}),
        }),
      });
      const data = await res.json();
      // A purchase that started earlier never finished: offer the same purchase again, after the warning below
      if (!res.ok && data.staleClaim) setStaleRetry({ rate: selectedRate, insuranceCents });
      if (!res.ok) throw new Error(data.error ?? "Purchase failed");
      if (another) setNotice(data.existing ? "Another tap already bought the new label: this is it." : "Another label bought. The earlier one is kept in the history below.");
      setAnother(null);
      setLabelUrl(data.labelUrl);
      if (data.notesEmailed === "failed") setNotice("The notes email to the customer failed. Click Save Notes on the order page to send it again.");
      setState("idle");
      router.refresh();
      // Auto-print after purchase: QZ Tray if it's running, otherwise Labelife
      if (qzConnected || isQZActive()) await handlePrint(data.labelUrl);
      else setJustPurchased(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Unknown error");
      setState("error");
    }
  }

  // The customer paid to insure the trip back (round trip, or return only)
  const hasRoundTripInsurance = (insuranceType === "round_trip" || insuranceType === "return") && insuranceDeclaredValueCents && insuranceDeclaredValueCents > 0;

  return (
    <div className="flex flex-col gap-3">
      {/* QZ status bar */}
      <div className="flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full shrink-0 ${qzConnected ? "bg-green-500" : "bg-gray-300"}`} />
        <span className="text-[10px] text-muted-foreground flex-1">
          {qzConnected ? `QZ Tray · ${printerName}` : "QZ Tray not detected — labels will open in browser"}
        </span>
        <button onClick={changePrinter} className="text-[10px] text-primary hover:underline shrink-0">
          {qzConnected ? "change" : "setup"}
        </button>
      </div>

      {/* Existing label */}
      {labelUrl && (
        <div className="flex flex-col gap-2 p-3 bg-cyan-50 border border-cyan-200 rounded-lg">
          <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-700">Return Label</span>

          {needsRepurchase ? (
            <div className="flex flex-col gap-1.5">
              <p className="text-xs text-amber-700 font-medium">
                This label is in an older format — purchase a new PDF label to print directly.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => { setNeedsRepurchase(false); setLabelUrl(null); fetchRates(); }}
                  className="text-xs font-bold px-3 py-1.5 bg-primary text-primary-foreground rounded-lg hover:opacity-90"
                >
                  Purchase New Label
                </button>
                <a href={labelUrl} target="_blank" rel="noopener noreferrer"
                  className="text-xs px-3 py-1.5 border border-border rounded-lg text-muted-foreground hover:text-foreground">
                  Open File
                </a>
              </div>
            </div>
          ) : (
            <div className="flex gap-2 flex-wrap">
              <button
                onClick={() => handlePrint(labelUrl)}
                disabled={printing}
                className="flex items-center gap-1.5 text-sm font-bold px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                {printing
                  ? <><span className="animate-pulse">🖨</span> Sending…</>
                  : <><span>🖨</span> {qzConnected ? "Print Label" : "Open Label"}</>
                }
              </button>
              <a
                href={labelUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm px-3 py-2 border border-border rounded-lg text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors"
              >
                Open PDF
              </a>
              <LabelifePrintButton labelUrl={labelUrl} autoPrint={justPurchased} />
            </div>
          )}
        </div>
      )}

      {/* Another label for the whole order (the package came back, was lost): why first, then rates as usual */}
      {labelUrl && allowAnother && state === "idle" && !anotherAsk && !another && (
        <button
          onClick={() => setAnotherAsk(true)}
          className="w-fit text-xs font-bold px-3 py-1.5 border border-border rounded-lg text-foreground hover:border-primary/40"
        >
          Buy another return label
        </button>
      )}
      {labelUrl && anotherAsk && state === "idle" && (
        <ReplaceReasonForm
          idPrefix={`order-${orderId}-another`}
          busy={false}
          submitLabel="Get rates"
          onCancel={() => setAnotherAsk(false)}
          onSubmit={(reason, note) => {
            setAnother({ reason, note, labelUrl });
            setAnotherAsk(false);
            fetchRates(true);
          }}
        />
      )}

      {notice && <p role="status" className="text-xs font-medium text-amber-700">{notice}</p>}

      {/* Rate confirmation */}
      {state === "confirm" && selectedRate && (
        <div className="flex flex-col gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <p className="text-xs font-bold text-blue-900">
            {another ? `Another label (${replaceReasonText(another.reason, another.note)}): choose rate` : "Choose Rate"}
          </p>
          <div className="flex flex-col gap-1">
            {rates.map((r) => (
              <label key={r.objectId} className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="radio"
                  name={`rate-${orderId}`}
                  checked={selectedRate.objectId === r.objectId}
                  onChange={() => setSelectedRate(r)}
                  className="accent-primary"
                />
                <span className="text-blue-800">
                  <span className="font-bold">{r.provider}</span> {r.service}
                  {r.days ? ` · ${r.days}d` : ""} —{" "}
                  <span className="font-bold">${parseFloat(r.amount).toFixed(2)}</span>
                  {r.paid && <span className="ml-1.5 rounded bg-green-100 px-1.5 py-0.5 font-bold text-green-800">Customer paid</span>}
                </span>
              </label>
            ))}
          </div>

          {/* Insurance */}
          <div className="border-t border-blue-200 pt-2 mt-1 flex flex-col gap-1.5">
            {hasRoundTripInsurance ? (
              <div className="flex items-center gap-2 bg-green-50 border border-green-300 rounded px-2 py-1.5">
                <span className="text-green-800 font-bold text-xs">🛡 Insurance locked</span>
                <span className="text-xs text-green-800">
                  Customer paid {insuranceType === "return" ? "return" : "round-trip"} insurance — ${(insuranceDeclaredValueCents! / 100).toLocaleString()} declared value
                </span>
              </div>
            ) : (
              <>
                <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={addInsurance}
                    onChange={(e) => setAddInsurance(e.target.checked)}
                    className="accent-primary"
                  />
                  <span className="font-semibold text-blue-900">Add Shippo insurance</span>
                </label>
                {addInsurance && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-blue-800">Declared value $</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={insuranceValue}
                      onChange={(e) => setInsuranceValue(e.target.value)}
                      placeholder="e.g. 500"
                      className="w-24 text-xs px-2 py-1 border border-blue-300 rounded bg-white text-blue-900"
                    />
                    {insuranceValue && parseFloat(insuranceValue) > 0 && (
                      <span className="text-xs text-blue-600">
                        ≈ ${(parseFloat(insuranceValue) * 0.015).toFixed(2)} fee
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex gap-2 mt-1">
            <button
              onClick={() => purchaseLabel()}
              className="text-sm font-bold px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90 flex items-center gap-1.5"
            >
              🖨 Purchase & Print (${parseFloat(selectedRate.amount).toFixed(2)}{hasRoundTripInsurance ? ` + ins. 🛡` : addInsurance && insuranceValue && parseFloat(insuranceValue) > 0 ? ` + ~$${(parseFloat(insuranceValue) * 0.015).toFixed(2)} ins.` : ""})
            </button>
            <button onClick={() => { setState("idle"); setAnother(null); }} className="text-sm px-3 py-2 text-muted-foreground hover:text-foreground">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Create label button (when no label yet) */}
      {!labelUrl && state === "idle" && (
        <div className="flex flex-col gap-2">
          {hasRoundTripInsurance && (
            <p className="text-xs font-semibold text-green-700 bg-green-50 border border-green-200 rounded px-2 py-1">
              🛡 {insuranceType === "return" ? "Return" : "Round-trip"} insurance will auto-apply (${(insuranceDeclaredValueCents! / 100).toLocaleString()} declared)
            </p>
          )}
          <div className="flex gap-2 flex-wrap">
            <button
              onClick={() => fetchRates()}
              className="text-sm font-bold px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity w-fit"
            >
              Create Return Label
            </button>
            <button
              onClick={quickPrint}
              title="Buy the label the customer paid for (or the cheapest) and print it"
              className="flex items-center gap-1.5 text-sm font-bold px-4 py-2 bg-foreground text-background rounded-lg hover:opacity-90 transition-opacity"
            >
              <span>🖨</span> Print
            </button>
          </div>
        </div>
      )}

      {state === "fetching" && <p className="text-sm text-muted-foreground">Getting rates…</p>}
      {state === "purchasing" && <p className="text-sm text-muted-foreground">Purchasing label…</p>}
      {state === "error" && (
        <div className="flex items-center gap-2">
          <p className="text-xs text-red-600">{errorMsg}</p>
          <button onClick={() => { setState("idle"); setStaleRetry(null); setAnother(null); }} className="text-xs text-muted-foreground hover:text-foreground">Dismiss</button>
        </div>
      )}
      {state === "error" && staleRetry && (
        <div role="alert" className="flex flex-col gap-2 p-3 bg-amber-50 border border-amber-300 rounded-lg">
          <p className="text-xs font-semibold text-amber-900">
            Only buy again if Shippo&apos;s label history has no label for this order. If the first purchase did go through, buying again buys a second label and you pay for both.
          </p>
          <button
            onClick={() => purchaseLabel(staleRetry.rate, { insuranceCents: staleRetry.insuranceCents })}
            className="w-fit text-xs font-bold px-3 py-1.5 bg-red-700 text-white rounded-lg hover:bg-red-800"
          >
            Buy again
          </button>
        </div>
      )}
    </div>
  );
}
