"use client";

import { useEffect, useRef, useState } from "react";
import { Need, Req } from "@/components/checkout/required";
import { MINI_LABEL } from "@/components/checkout/form-styles";
import { cn } from "@/lib/utils";
import { MapPin } from "lucide-react";
import { SlotPicker } from "./slot-picker";
import { PaymentChoice, type DropoffPayment } from "./payment-choice";
import { CashCardForm, cashCardsValid, type DropoffCard } from "./cash-card-form";

/*
 * Everything inside the "Drop off in Ridgewood, NJ" method tile: the area map,
 * the time request, how they'll pay and, for cash, the cards they'll bring.
 * One onChange with the whole choice; `valid` is true when it is complete.
 */

export interface DropoffSelection {
  slotIso: string | null;
  payment: DropoffPayment;
  /** The cash card list (kept while online is picked, in case they switch back) */
  cards: DropoffCard[];
}

interface DropoffPanelProps {
  /** Prefill for the cash card form (the order's cards) */
  initialCards: DropoffCard[];
  initialSlotIso?: string | null;
  initialPayment?: DropoffPayment;
  onChange: (selection: DropoffSelection, valid: boolean) => void;
  /** The customer pressed Continue with something missing: outline it in red */
  showMissing?: boolean;
  className?: string;
}

export function DropoffPanel({
  initialCards,
  initialSlotIso = null,
  initialPayment = "online",
  onChange,
  showMissing = false,
  className,
}: DropoffPanelProps) {
  const [slotIso, setSlotIso] = useState<string | null>(initialSlotIso);
  const [payment, setPayment] = useState<DropoffPayment>(initialPayment);
  const [cards, setCards] = useState<DropoffCard[]>(initialCards);
  const report = useRef(onChange);
  report.current = onChange;

  useEffect(() => {
    const valid = !!slotIso && (payment === "online" || cashCardsValid(cards));
    report.current({ slotIso, payment, cards }, valid);
  }, [slotIso, payment, cards]);

  return (
    <div className={cn("flex flex-col gap-6", className)}>
      <section className="flex flex-col gap-2">
        <p className="text-sm text-ink-soft">
          Bring your cards to us in Ridgewood. Pick a time below; it&apos;s a request until we approve it, and we&apos;ll email you the exact address then.
        </p>
        <p className="flex items-center gap-2 rounded-[14px] bg-cobalt-wash px-4 py-3 font-heading text-[1.5rem] leading-none font-extrabold text-ink">
          <MapPin aria-hidden className="size-5 shrink-0 text-cobalt" strokeWidth={1.75} />
          Ridgewood, NJ
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className={cn(MINI_LABEL, "text-ink")}>Request a drop-off time<Req /></h3>
        <p className="text-xs text-muted-foreground">Monday to Saturday, 11 AM to 3 PM. Each time is a 15-minute window.</p>
        <Need missing={showMissing && !slotIso} note="Choose a drop-off time.">
          <SlotPicker value={slotIso} onChange={setSlotIso} />
        </Need>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className={cn(MINI_LABEL, "text-ink")}>How you&apos;ll pay<Req /></h3>
        <PaymentChoice value={payment} onChange={setPayment} />
      </section>

      {payment === "cash" && (
        <section className="flex flex-col gap-2">
          <h3 className={cn(MINI_LABEL, "text-ink")}>Cards you&apos;ll bring<Req /></h3>
          <Need missing={showMissing && !cashCardsValid(cards)} note="Finish the card list.">
            <CashCardForm initial={cards} onChange={setCards} showErrors={showMissing} />
          </Need>
        </section>
      )}
    </div>
  );
}
