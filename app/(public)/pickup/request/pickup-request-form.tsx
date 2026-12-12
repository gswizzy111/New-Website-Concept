"use client";

import { useState } from "react";
import { SlotPicker } from "@/components/dropoff/slot-picker";
import { formatSlot } from "@/lib/dropoff/area";

/**
 * Picks a pickup time with the one-time token (POST /api/pickup/request).
 * The same slots as drop-offs; the time is a request until an admin approves it.
 */
export function PickupRequestForm({ token, orderNumber }: { token: string; orderNumber: string | null }) {
  const [slot, setSlot] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Bumped after "slot taken" so the picker loads the open times again
  const [pickerKey, setPickerKey] = useState(0);

  async function submit() {
    if (!slot || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/pickup/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, slot }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setDone(slot);
        return;
      }
      setError(typeof json.error === "string" ? json.error : "We couldn't save your pickup time. Please try again.");
      if (json.reason === "slot_taken") {
        setSlot(null);
        setPickerKey((n) => n + 1);
      }
    } catch {
      setError("We couldn't save your pickup time. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div role="status" className="rounded-[14px] bg-success-tint px-4 py-3.5 text-[15px] leading-relaxed text-ink">
        Request received for <span className="font-bold">{formatSlot(done)}</span>. We&apos;ll email you once it&apos;s approved, with the exact address.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {orderNumber && <p className="text-[15px] text-ink">Order <span className="font-bold">{orderNumber}</span></p>}
      <SlotPicker key={pickerKey} value={slot} onChange={(iso) => { setSlot(iso); setError(null); }} purpose="pickup" />
      {error && <p role="alert" className="rounded-[12px] bg-[#fdecea] px-4 py-3 text-sm font-bold text-destructive">{error}</p>}
      <button type="button" onClick={submit} disabled={!slot || submitting} className="btn btn-ink w-full disabled:opacity-60 sm:w-auto">
        {submitting ? "Sending…" : slot ? `Request ${formatSlot(slot)}` : "Pick a time"}
      </button>
    </div>
  );
}
