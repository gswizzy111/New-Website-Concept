"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatCurrency } from "@/lib/utils";
import {
  PAYMENT_LINK_HOURS, RESTORABLE_STATUSES, dollarsToCents, repayAmountProblem, statusLabelOf,
  type PaymentLinkStatus, type RepayKind, type RestorableStatus,
} from "@/lib/order-repay";

export type PanelLink = {
  id: string;
  amountCents: number;
  status: PaymentLinkStatus;
  url: string | null;
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  emailedTo: string | null;
  emailError: string | null;
  paidAt: string | null;
};

export type PanelOffer = {
  kind: RepayKind;
  defaultCents: number;
  maxCents: number;
  restoreStatus: RestorableStatus;
  situation: string;
  notes: string[];
  customerEmail: string | null;
};

type Sent = { url: string; amountCents: number; expiresAt: string | null; emailedTo: string | null; emailError: string | null };

const STATUS_BADGE: Record<PaymentLinkStatus, { label: string; cls: string }> = {
  created: { label: "Open", cls: "bg-blue-100 text-blue-700" },
  paid: { label: "Paid", cls: "bg-green-100 text-green-700" },
  expired: { label: "Expired", cls: "bg-gray-100 text-gray-600" },
  void: { label: "Replaced", cls: "bg-gray-100 text-gray-600" },
};

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the payment link:", url);
    }
  }
  return (
    <div className="flex gap-2">
      <input
        readOnly
        value={url}
        aria-label="Payment link"
        onFocus={(e) => e.currentTarget.select()}
        className="min-w-0 flex-1 h-9 border border-border rounded-lg px-2 text-xs font-mono bg-white"
      />
      <button
        type="button"
        onClick={copy}
        className="shrink-0 px-3 h-9 text-xs font-bold rounded-lg bg-white border border-border text-foreground hover:bg-secondary transition-colors"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function PaymentLinkPanel({ orderId, offer, links, tableMissing, unavailable = null }: { orderId: string; offer: PanelOffer | null; links: PanelLink[]; tableMissing: boolean; unavailable?: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dollars, setDollars] = useState(offer ? (offer.defaultCents / 100).toFixed(2) : "");
  const [restoreStatus, setRestoreStatus] = useState<RestorableStatus>(offer?.restoreStatus ?? "awaiting_cards");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<Sent | null>(null);
  // One ID per send: a retry after a dropped connection or a server error
  // reuses it, so the server finishes the same link instead of making another
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  if (!offer && !unavailable && links.length === 0 && !sent) return null;

  async function send() {
    if (!offer) return;
    const cents = dollarsToCents(dollars);
    const problem = cents === null ? "Enter the amount in dollars and cents." : repayAmountProblem(cents, offer.maxCents);
    if (problem || cents === null) {
      setError(problem ?? "Enter the amount in dollars and cents.");
      return;
    }
    const to = offer.customerEmail ? ` and email it to ${offer.customerEmail}` : "";
    const after = offer.kind === "refunded" ? ` Once paid, the order goes back to ${statusLabelOf(restoreStatus)}.` : "";
    if (!confirm(`Make a ${formatCurrency(cents)} payment link for this order${to}? It works for ${PAYMENT_LINK_HOURS} hours.${after}`)) return;

    setBusy(true);
    setError("");
    let res: Response;
    try {
      res = await fetch(`/api/admin/orders/${orderId}/payment-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents: cents, restoreStatus: offer.kind === "refunded" ? restoreStatus : null, requestId }),
      });
    } catch {
      // It may or may not have been made: the same request ID makes trying again safe
      setBusy(false);
      setError("Network error. Check your connection and try again.");
      return;
    }
    const json = await res.json().catch(() => null);
    // A success, or a refusal made before anything was sent, ends this attempt;
    // a server error may have made the link, so trying again reuses the ID
    if (res.ok || (res.status < 500 && json)) setRequestId(crypto.randomUUID());
    setBusy(false);
    if (!res.ok || !json?.ok) {
      setError(json?.error ?? "The payment link couldn't be made. Try again.");
      return;
    }
    setSent({ url: json.url, amountCents: json.amountCents, expiresAt: json.expiresAt ?? null, emailedTo: json.emailedTo ?? null, emailError: json.emailError ?? null });
    setOpen(false);
    router.refresh();
  }

  return (
    <div className="bg-white rounded-xl border border-border p-6">
      <h2 className="font-heading font-black text-lg text-foreground mb-2">Payment Link</h2>

      {offer && (
        <p className="text-sm text-muted-foreground mb-3">
          {offer.situation} Send the customer a new Stripe payment link. It works for {PAYMENT_LINK_HOURS} hours.
        </p>
      )}
      {unavailable && <p className="text-sm text-muted-foreground mb-3">{unavailable}</p>}
      {tableMissing && (
        <p className="text-xs text-amber-700 font-semibold mb-3">Payment links aren&apos;t set up yet: the database needs migration 20261128_order_payment_links.sql.</p>
      )}

      <div aria-live="polite">
        {sent && (
          <div className="mb-3 rounded-lg border border-green-200 bg-green-50 p-3 flex flex-col gap-2">
            <p className="text-sm font-semibold text-green-800">
              {formatCurrency(sent.amountCents)} link made{sent.emailedTo ? `, emailed to ${sent.emailedTo}` : ""}.
              {sent.expiresAt ? ` Works until ${when(sent.expiresAt)} ET.` : ""}
            </p>
            {sent.emailError && (
              <p className="text-xs font-semibold text-red-700">The email wasn&apos;t sent ({sent.emailError}). Copy the link and send it yourself.</p>
            )}
            {sent.url && <CopyLink url={sent.url} />}
          </div>
        )}
      </div>

      {offer && !open && (
        <button
          type="button"
          onClick={() => { setOpen(true); setError(""); }}
          className="text-sm font-semibold px-4 py-2 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 transition-colors"
        >
          Send payment link
        </button>
      )}

      {offer && open && (
        <div className="border-2 border-blue-200 rounded-xl p-4 bg-blue-50 flex flex-col gap-3">
          <div>
            <label htmlFor="payment-link-amount" className="text-xs text-muted-foreground block mb-1">
              Amount (up to {formatCurrency(offer.maxCents)})
            </label>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">$</span>
              <input
                id="payment-link-amount"
                inputMode="decimal"
                value={dollars}
                onChange={(e) => setDollars(e.target.value)}
                className="w-36 h-9 border border-blue-300 rounded-lg px-3 text-sm focus:outline-none focus:border-blue-500 bg-white"
              />
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {offer.kind === "refunded" ? `Refunded and not paid since: ${formatCurrency(offer.defaultCents)}.` : `The order's total: ${formatCurrency(offer.defaultCents)}.`}
            </p>
          </div>

          {offer.kind === "refunded" && (
            <div>
              <label htmlFor="payment-link-status" className="text-xs text-muted-foreground block mb-1">Once paid, the order goes back to</label>
              <select
                id="payment-link-status"
                value={restoreStatus}
                onChange={(e) => setRestoreStatus(e.target.value as RestorableStatus)}
                className="h-9 border border-blue-300 rounded-lg px-2 text-sm bg-white"
              >
                {RESTORABLE_STATUSES.map((s) => (
                  <option key={s} value={s}>{statusLabelOf(s)}{s === offer.restoreStatus ? " (before it was cancelled)" : ""}</option>
                ))}
              </select>
            </div>
          )}

          {offer.notes.length > 0 && (
            <ul className="text-xs text-blue-900 list-disc pl-4 flex flex-col gap-1">
              {offer.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}

          <p className="text-xs text-muted-foreground">
            {offer.customerEmail ? <>Emailed to <span className="font-semibold">{offer.customerEmail}</span>; you can also copy the link.</> : "Not emailed (no address): copy the link."}
          </p>

          {error && <p role="alert" className="text-sm text-red-700 font-semibold">{error}</p>}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={send}
              disabled={busy}
              className="px-4 py-2 text-sm font-bold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {busy ? "Sending…" : "Send link"}
            </button>
            <button
              type="button"
              onClick={() => { setOpen(false); setError(""); }}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-white border border-border text-foreground hover:bg-secondary transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {links.length > 0 && (
        <div className="mt-4 border-t border-border pt-3 flex flex-col gap-3">
          <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Links sent</p>
          {links.map((l) => (
            <div key={l.id} className="text-sm flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground">{formatCurrency(l.amountCents)}</span>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${STATUS_BADGE[l.status].cls}`}>{STATUS_BADGE[l.status].label}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {when(l.createdAt)} ET{l.createdBy ? ` by ${l.createdBy}` : ""}
                {l.status === "paid" && l.paidAt ? ` · paid ${when(l.paidAt)} ET` : ""}
                {l.status === "created" && l.expiresAt ? ` · works until ${when(l.expiresAt)} ET` : ""}
              </p>
              {l.emailError && l.status === "created" && <p className="text-xs text-red-700">Email not sent: {l.emailError}</p>}
              {l.status === "created" && l.url && <CopyLink url={l.url} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
