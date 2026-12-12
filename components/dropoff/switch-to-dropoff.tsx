"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "lucide-react";
import { PANEL, PANEL_TITLE } from "@/components/account/portal";
import { cta } from "@/components/brand/button-class";
import { MINI_LABEL, NOTE_ERROR } from "@/components/checkout/form-styles";
import { cn } from "@/lib/utils";
import { SlotPicker } from "./slot-picker";

/*
 * "Prefer to drop them off?" on an order in the customer's account: a compact
 * card whose button opens the time picker inline, then requests the time
 * (POST /api/account/orders/[id]/dropoff, lib/dropoff/switch.ts). Render it
 * only for an eligible order; after a request the page refreshes and shows
 * the appointment card instead.
 */

export function SwitchToDropoff({ orderId, prepaidLabel }: { orderId: string; prepaidLabel: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [slotIso, setSlotIso] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // Bumped after a taken slot so the picker reloads the times
  const [pickerKey, setPickerKey] = useState(0);

  async function request() {
    if (!slotIso || sending) return;
    setError("");
    setSending(true);
    try {
      const res = await fetch(`/api/account/orders/${orderId}/dropoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot_iso: slotIso }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data?.error === "string" ? data.error : "We couldn't save your request. Please try again.");
        if (data?.code === "SLOT_TAKEN" || data?.code === "INVALID_SLOT") {
          setSlotIso(null);
          setPickerKey((k) => k + 1);
        }
        return;
      }
      router.refresh();
    } catch {
      setError("We couldn't save your request. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="switch-dropoff-h" id="switch-dropoff" className={PANEL} data-switch-dropoff>
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-cobalt-wash text-cobalt">
          <MapPin className="size-[18px]" strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <h2 id="switch-dropoff-h" className={PANEL_TITLE}>Prefer to drop them off?</h2>
          <p className="mt-2 text-sm text-ink-soft">Hand your cards over in Ridgewood, NJ instead of shipping them.</p>
        </div>
      </div>

      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={false}
          aria-controls="switch-dropoff-panel"
          className={cta({ tone: "outline", size: "sm", className: "mt-4 w-full" })}
        >
          Switch to drop-off
        </button>
      ) : (
        <div id="switch-dropoff-panel" className="mt-5 flex flex-col gap-5">
          <p className="flex items-center gap-2 rounded-[14px] bg-cobalt-wash px-4 py-3 font-heading text-[1.5rem] leading-none font-extrabold text-ink">
            <MapPin aria-hidden className="size-5 shrink-0 text-cobalt" strokeWidth={1.75} />
            Ridgewood, NJ
          </p>

          <div className="flex flex-col gap-2">
            <h3 className={cn(MINI_LABEL, "text-ink")}>Request a drop-off time</h3>
            <p className="text-xs text-muted-foreground">Monday to Saturday, 11 AM to 3 PM. Each time is a 15-minute window.</p>
            <SlotPicker key={pickerKey} value={slotIso} onChange={setSlotIso} />
          </div>

          <div className="flex flex-col gap-1.5 text-sm text-ink-soft">
            <p>Your time is a request until we approve it. We&apos;ll email you the exact address once it&apos;s approved.</p>
            {prepaidLabel && <p>Your prepaid label won&apos;t be needed.</p>}
          </div>

          {error && <p role="alert" className={NOTE_ERROR}>{error}</p>}

          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <button
              type="button"
              onClick={request}
              disabled={!slotIso || sending}
              className={cta({ tone: "sun", size: "sm", className: "w-full disabled:cursor-not-allowed disabled:opacity-60 sm:flex-1" })}
            >
              {sending ? "Requesting…" : "Request"}
            </button>
            <button
              type="button"
              onClick={() => { setOpen(false); setError(""); }}
              disabled={sending}
              className={cta({ tone: "ghost", size: "sm", className: "w-full sm:w-auto" })}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
