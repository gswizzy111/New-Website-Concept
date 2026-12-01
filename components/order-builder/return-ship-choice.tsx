"use client";

import { useId } from "react";
import { Boxes, Package } from "lucide-react";
import { CHOICE, CHOICE_FOCUS, CHOICE_ON } from "@/components/checkout/form-styles";
import { cn, formatCurrency } from "@/lib/utils";
import {
  RETURN_SHIP_OPTION_TITLE, RETURN_SHIP_QUESTION, returnShipOptionDetail, type ReturnShipMode,
} from "@/lib/return-shipping";

/**
 * "How should we send your cards back?" (the owner, Dec 1 2026): for cards on
 * 2+ tiers, each tier as soon as it's done (one package per tier, the default,
 * priced as before) or everything together once all of it is done (one
 * package, return shipping charged once). Native radios, so arrow keys move
 * between the two; stacked on every width so the wording stays readable on a
 * phone. Each answer shows its return shipping once a rate is picked.
 */
export function ReturnShipChoice({
  mode,
  onChange,
  tiers,
  bags,
  tripCents,
}: {
  mode: ReturnShipMode;
  onChange: (mode: ReturnShipMode) => void;
  /** The tiers on the order: packages back when each ships on its own */
  tiers: number;
  /** "Gold bag, Silver bag" */
  bags: string;
  /** One trip back's price, once a rate is picked (null before) */
  tripCents: number | null;
}) {
  const id = useId();
  const option = (value: ReturnShipMode, Icon: typeof Package) => {
    const on = mode === value;
    const packages = value === "together" ? 1 : tiers;
    return (
      <label className={cn("flex cursor-pointer items-start gap-3.5 p-4 sm:p-5", CHOICE, CHOICE_FOCUS, on && CHOICE_ON)}>
        <input
          type="radio"
          name={`${id}-return-ship-mode`}
          value={value}
          className="mt-0.5 shrink-0"
          checked={on}
          onChange={() => onChange(value)}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-start gap-2">
            <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-cobalt" strokeWidth={1.75} />
            <span className="text-[15px] leading-snug font-bold text-ink">{RETURN_SHIP_OPTION_TITLE[value]}</span>
          </span>
          <span className="mt-1 block text-sm leading-relaxed text-ink-soft">{returnShipOptionDetail(value, packages, bags)}</span>
          {tripCents != null && (
            <span className="mt-2 block text-sm font-semibold text-ink">
              Return shipping: {formatCurrency(tripCents * packages)}
            </span>
          )}
        </span>
      </label>
    );
  };

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4" data-return-ship-choice>
      <div>
        <h3 id={`${id}-title`} className="font-heading text-[1.75rem] leading-[0.95] font-extrabold text-ink md:text-[2rem]">
          {RETURN_SHIP_QUESTION}
        </h3>
        <p className="mt-1.5 text-sm text-ink-soft">Your cards are on {tiers} tiers.</p>
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
        {option("separate", Boxes)}
        {option("together", Package)}
      </div>
    </section>
  );
}
