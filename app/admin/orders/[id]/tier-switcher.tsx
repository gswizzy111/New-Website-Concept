"use client";

import { useRef } from "react";
import { useTierChange } from "@/components/intake/tier-move-dialog";
import { cardChangeAsksServer, orderChangeAsksServer } from "@/lib/intake/tier-move-ui";
import { DNG_SWITCH_CONFIRM, DNG_TIER_OPTION } from "@/lib/intake/no-work";
import { DNG_OPTION_CLASSES, dngSelectClasses } from "@/lib/staff-tiers";

const OPTIONS = [
  { value: "prep",          label: "Prep" },
  { value: "regular",       label: "Bronze" },
  { value: "expedited",     label: "Silver" },
  { value: "premium",       label: "Gold" },
  { value: "ultra_premium", label: "Platinum" },
  { value: "elite",         label: "Diamond" },
  { value: "fast_pass",     label: "Fast Pass" },
] as const;

/**
 * Switch the tier of the whole order, or of one card (pass cardId), e.g. prep
 * to a restoration. A card already in a tier bag moves into the order's bag
 * for the new tier: the server answers with the move and the dialog asks
 * first, then says which bag labels to print (components/intake/tier-move-dialog.tsx).
 * A card's switch also offers DO NOT WORK / DNG, last ($0, its own bag X: the
 * card isn't worked on), in the badge's white on red; the order's doesn't (DNG
 * is set card by card). Switching to or from it moves no money and emails no
 * one, like any tier switch; a bagged card moves bag after the same confirm.
 */
export function TierSwitcher({ orderId, orderNumber, cardId, current, bagged = false, baggedTiers = [], className, placeholder = "Restoration — no tier" }: {
  orderId: string;
  orderNumber: string;
  cardId?: string;
  current: string | null;
  /** The card is in a tier bag (cards.bag_id) */
  bagged?: boolean;
  /** For the order's switch: the own tier (cards.tier) of each card in a tier bag */
  baggedTiers?: (string | null)[];
  className?: string;
  placeholder?: string;
}) {
  const value = current === "prep_standard" ? "prep" : current ?? "";
  const selectRef = useRef<HTMLSelectElement>(null);
  const { change, busy, error, dialog } = useTierChange({
    url: cardId ? `/api/admin/cards/${cardId}/tier` : `/api/admin/orders/${orderId}/tier`,
    scope: cardId ? "card" : "order",
    orderId,
    orderNumber,
    returnFocusRef: selectRef,
  });

  const options = cardId ? [...OPTIONS, DNG_TIER_OPTION] : OPTIONS;
  function save(next: string) {
    const label = options.find((o) => o.value === next)?.label ?? next;
    // Bagged cards that move: the server sends the move to confirm (and writes nothing until then)
    const asksServer = cardId ? cardChangeAsksServer({ bagged, tier: current }, next) : orderChangeAsksServer(baggedTiers, current, next);
    void change(next, asksServer ? null : next === DNG_TIER_OPTION.value ? DNG_SWITCH_CONFIRM : `Switch ${cardId ? "this card" : "this order"} to ${label}? The price and payment stay the same, and the customer isn't emailed.`);
  }

  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${cardId ? "" : "mt-2"}`}>
      {!cardId && <span className="text-xs text-muted-foreground shrink-0">Tier</span>}
      <select
        ref={selectRef}
        value={value}
        onChange={(e) => save(e.target.value)}
        disabled={busy}
        aria-label={cardId ? "Card tier" : "Order tier"}
        className={`text-xs rounded-lg px-2 py-1.5 focus:outline-none focus:border-primary/60 disabled:opacity-50 ${className ?? (dngSelectClasses(value) ? `border ${dngSelectClasses(value)}` : "border border-border bg-white")}`}
      >
        {!value && <option value="">{placeholder}</option>}
        {options.map((o) => (
          o.value === DNG_TIER_OPTION.value
            ? <option key={o.value} value={o.value} className={DNG_OPTION_CLASSES}>{o.label}</option>
            : <option key={o.value} value={o.value} className="bg-white text-foreground font-normal normal-case tracking-normal">{o.value === "prep" ? o.label : `${o.label} restoration`}</option>
        ))}
      </select>
      {busy && <span className="text-xs text-muted-foreground">Saving…</span>}
      {error && <span role="alert" className="basis-full max-w-md text-xs font-semibold text-red-600">{error}</span>}
      {dialog}
    </div>
  );
}
