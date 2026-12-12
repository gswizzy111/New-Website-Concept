"use client";

import { useRef } from "react";
import { CHOICE, CHOICE_FOCUS, CHOICE_ON, NOTE_SUN, radioMark } from "@/components/checkout/form-styles";
import { cn } from "@/lib/utils";

export type DropoffPayment = "online" | "cash";

const OPTIONS: { value: DropoffPayment; title: string; body: string }[] = [
  { value: "online", title: "Pay online now", body: "Pay by card at checkout, like any order." },
  { value: "cash", title: "Pay cash at drop-off", body: "Bring the exact total when you hand over your cards." },
];

interface PaymentChoiceProps {
  value: DropoffPayment;
  onChange: (value: DropoffPayment) => void;
  className?: string;
}

/** Pay online now or cash at drop-off; either way, before any work starts. */
export function PaymentChoice({ value, onChange, className }: PaymentChoiceProps) {
  const group = useRef<HTMLDivElement>(null);

  // Arrow keys move the choice, like native radios
  function onKey(e: React.KeyboardEvent<HTMLButtonElement>, i: number) {
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const to = (i + step + OPTIONS.length) % OPTIONS.length;
    onChange(OPTIONS[to].value);
    group.current?.querySelectorAll<HTMLButtonElement>("button")[to]?.focus();
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div ref={group} role="radiogroup" aria-label="How you'll pay" className="grid gap-2 sm:grid-cols-2">
        {OPTIONS.map((o, i) => {
          const on = value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(o.value)}
              onKeyDown={(e) => onKey(e, i)}
              className={cn("flex min-h-16 w-full items-start gap-3 px-4 py-3 text-left", CHOICE, CHOICE_FOCUS, on && CHOICE_ON)}
            >
              <span aria-hidden className={cn(radioMark(on), "mt-0.5")} />
              <span>
                <span className="block text-[15px] font-bold text-ink">{o.title}</span>
                <span className="block text-xs text-muted-foreground">{o.body}</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className={NOTE_SUN}>
        Payment is due up front: online now, or in cash when you drop off your cards, before any work starts.
      </p>
    </div>
  );
}
