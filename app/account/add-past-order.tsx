"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, X } from "lucide-react";
import { cta } from "@/components/brand";
import { PANEL, PANEL_TITLE, PORTAL_LINK } from "@/components/account/portal";
import { FIELD_CN, LABEL_CN } from "./auth-card";

/**
 * "Add a past order" on the account orders page (lib/order-account-links.ts):
 * one button, an inline panel, two steps. Step 1 sends a 6-digit code to the
 * email used on the order; step 2 checks it.
 */
export function AddPastOrder() {
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"find" | "code">("find");
  const [orderNumber, setOrderNumber] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [all, setAll] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const openButton = useRef<HTMLButtonElement>(null);

  function reset() {
    setStep("find");
    setCode("");
    setAll(false);
    setRequestId("");
    setNote("");
    setError("");
  }

  function close() {
    setOpen(false);
    reset();
    // The button comes back on the next render
    setTimeout(() => openButton.current?.focus(), 0);
  }

  async function post(url: string, body: unknown) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, data };
    } catch {
      return { ok: false, data: { error: "Couldn't reach the server. Check your connection and try again." } };
    }
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNote("");
    setDone("");
    setBusy(true);
    const { ok, data } = await post("/api/account/orders/link/start", { orderNumber, email });
    setBusy(false);
    if (!ok) return setError(data.error ?? "Something went wrong. Please try again.");
    if (data.already) return setNote(data.message);
    setRequestId(data.requestId);
    setNote(data.message);
    setCode("");
    setStep("code");
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const { ok, data } = await post("/api/account/orders/link/verify", { requestId, code, all });
    setBusy(false);
    if (!ok) {
      setError(data.error ?? "Something went wrong. Please try again.");
      if (data.dead) setCode("");
      return;
    }
    setDone(data.message ?? "Order added to your account.");
    setOpen(false);
    reset();
    setOrderNumber("");
    setEmail("");
    router.refresh();
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button
          ref={openButton}
          type="button"
          onClick={() => { setDone(""); setOpen(true); }}
          className={cta({ tone: "outline", size: "sm" })}
        >
          <Plus aria-hidden className="size-4" strokeWidth={2.25} />
          Add a past order
        </button>
        {done && <p role="status" className="text-sm font-semibold text-success">{done}</p>}
      </div>
    );
  }

  return (
    <div className={`${PANEL} flex max-w-xl flex-col gap-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className={PANEL_TITLE}>Add a past order</h3>
          <p className="mt-2 text-sm text-ink-soft">
            {step === "find"
              ? "Placed with a different email or before you had an account? We'll email a code to the address used on that order."
              : note}
          </p>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label="Close"
          className="-mt-1 -mr-1 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-chalk hover:text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
        >
          <X aria-hidden className="size-5" strokeWidth={1.75} />
        </button>
      </div>

      {step === "find" ? (
        <form onSubmit={sendCode} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <div>
              <label htmlFor={`${ids}-order`} className={LABEL_CN}>Order number</label>
              <input
                id={`${ids}-order`}
                required
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="R1042"
                value={orderNumber}
                onChange={(e) => setOrderNumber(e.target.value)}
                className={FIELD_CN}
                autoFocus
              />
            </div>
            <div>
              <label htmlFor={`${ids}-email`} className={LABEL_CN}>Email used on that order</label>
              <input
                id={`${ids}-email`}
                type="email"
                required
                autoComplete="email"
                spellCheck={false}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={FIELD_CN}
              />
            </div>
          </div>
          {note && <p role="status" className="text-sm font-semibold text-ink">{note}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <button type="submit" disabled={busy} className={cta({ tone: "sun", size: "md", className: "self-start" })}>
            {busy ? "Sending…" : "Send code"}
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="flex flex-col gap-4">
          <div className="max-w-[14rem]">
            <label htmlFor={`${ids}-code`} className={LABEL_CN}>6-digit code</label>
            <input
              id={`${ids}-code`}
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className={`${FIELD_CN} font-heading text-2xl tracking-[0.3em] tabular-nums`}
              autoFocus
            />
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink">
            <input
              type="checkbox"
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
              className="size-5 shrink-0 accent-cobalt"
            />
            Add all orders from that email
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <button type="submit" disabled={busy || code.length !== 6} className={cta({ tone: "sun", size: "md" })}>
              {busy ? "Checking…" : "Add order"}
            </button>
            <button type="button" onClick={reset} className={`${PORTAL_LINK} min-h-11 text-sm`}>
              Use a different order or email
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** "Remove" next to an order the customer added. */
export function RemoveAddedOrder({ orderId, label }: { orderId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!window.confirm(`Remove order ${label} from your account? You can add it again later with a new code.`)) return;
    setBusy(true);
    const res = await fetch(`/api/account/orders/link/${orderId}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return window.alert(data.error ?? "Something went wrong. Please try again.");
    router.refresh();
  }

  return (
    <button
      type="button"
      onClick={remove}
      disabled={busy}
      aria-label={`Remove order ${label} from your account`}
      className={cta({ tone: "ghost", size: "sm", className: "shrink-0 self-center" })}
    >
      {busy ? "Removing…" : "Remove"}
    </button>
  );
}
