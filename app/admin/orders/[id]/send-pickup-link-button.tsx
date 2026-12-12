"use client";

import { useState } from "react";

/** Sends the customer a fresh link to request a pickup time (POST /api/admin/orders/[id]/pickup-link). */
export function SendPickupLinkButton({ orderId, again }: { orderId: string; again: boolean }) {
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [msg, setMsg] = useState("");

  async function send() {
    if (again && !confirm("Send the customer a new pickup link? The earlier link stops working.")) return;
    setState("loading");
    const res = await fetch(`/api/admin/orders/${orderId}/pickup-link`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setState("error");
      setMsg(data.error ?? "Couldn't send the link.");
      return;
    }
    setState("done");
    const warnings: string[] = Array.isArray(data.warnings) ? data.warnings : [];
    setMsg(warnings.length ? `Sent, with problems: ${warnings.join(" ")}` : `Pickup link sent${data.texted ? " (email and text)" : " by email"}.`);
  }

  return (
    <div className="mt-1.5">
      <button
        type="button"
        onClick={send}
        disabled={state === "loading"}
        className="text-xs font-bold text-blue-800 underline underline-offset-2 hover:text-blue-950 disabled:opacity-50"
      >
        {state === "loading" ? "Sending…" : again ? "Send a new pickup link" : "Send pickup link now"}
      </button>
      {msg && <p className={`mt-1 text-xs ${state === "error" ? "text-red-700" : "text-green-800"} font-semibold`}>{msg}</p>}
    </div>
  );
}
