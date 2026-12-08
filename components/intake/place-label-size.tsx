"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown } from "lucide-react";
import { LABEL_STOCKS, PLACE_LABEL_STOCK, PLACE_LABEL_STOCKS, isPlaceStockId, type PlaceLabelStockId } from "@/lib/intake/labels/stock";

// ---------------------------------------------------------------------------
// The size this device prints slot labels and place signs at (kept in this
// browser, like the printer): 50 x 80 mm as before, or 1.25 x 2.25 in (owner,
// Dec 7 2026). Every place label print button follows it at once.

/** localStorage key of this device's size for slot labels and place signs. */
export const PLACE_LABEL_SIZE_KEY = "intake_place_label_size";

const SIZE_HINTS: Record<PlaceLabelStockId, string> = {
  "50x80mm": "The usual slot labels and signs.",
  "1.25x2.25in": "Small labels: the name, the QR and its code.",
};

const listeners = new Set<() => void>();
// When the browser won't store it (private mode), the choice lasts for this page
let memorySize: PlaceLabelStockId | null = null;

function readSize(): PlaceLabelStockId {
  try {
    const v = localStorage.getItem(PLACE_LABEL_SIZE_KEY);
    if (isPlaceStockId(v)) return v;
  } catch {
    // Private mode: the in-memory choice
  }
  return memorySize ?? PLACE_LABEL_STOCK;
}

/** Saves this device's size for slot labels and place signs. */
export function setPlaceLabelStock(stock: PlaceLabelStockId): void {
  memorySize = stock;
  try {
    localStorage.setItem(PLACE_LABEL_SIZE_KEY, stock);
  } catch {
    // Private mode: kept in memory for this page only
  }
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

/** The size this device prints slot labels and place signs at (50 x 80 mm until it picks). */
export function usePlaceLabelStock(): PlaceLabelStockId {
  return useSyncExternalStore(subscribe, readSize, () => PLACE_LABEL_STOCK);
}

/**
 * Picks the size of slot labels and place signs. `compact`: one small line
 * under a print button ("Size: 50 × 80 mm") that opens the two choices;
 * otherwise both choices with their hints (the printing guide).
 */
export function PlaceLabelSizeChoice({ compact = false }: { compact?: boolean }) {
  const current = usePlaceLabelStock();
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const options = (
    <div role="radiogroup" aria-label="Size of slot labels and signs" className={compact ? "flex flex-wrap gap-1.5" : "grid gap-2 sm:grid-cols-2"}>
      {PLACE_LABEL_STOCKS.map((id) => {
        const on = id === current;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => {
              setPlaceLabelStock(id);
              if (!compact) return;
              // The choices close: keep the keyboard on the "Size: …" line
              setOpen(false);
              toggleRef.current?.focus();
            }}
            className={`min-h-11 rounded-lg border px-3 text-left text-sm transition-colors ${
              on ? "border-foreground bg-foreground text-background" : "border-border bg-white text-foreground hover:bg-muted"
            } ${compact ? "font-semibold" : "py-2"}`}
          >
            <span className="block font-bold">{LABEL_STOCKS[id].name}</span>
            {!compact && <span className={`mt-0.5 block text-xs ${on ? "text-background/80" : "text-muted-foreground"}`}>{SIZE_HINTS[id]}</span>}
          </button>
        );
      })}
    </div>
  );

  if (!compact) return options;
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        ref={toggleRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex min-h-11 items-center gap-1 self-start px-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
      >
        Size: <span className="text-foreground">{LABEL_STOCKS[current].name}</span>
        <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} strokeWidth={1.75} aria-hidden />
      </button>
      {open && options}
    </span>
  );
}
