"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { PIXEL_FIELD } from "@/components/ui/input";
import { Req } from "@/components/checkout/required";
import { INSET, MINI_LABEL, TEXT_ACTION } from "@/components/checkout/form-styles";
import { cn } from "@/lib/utils";

/*
 * Cash drop-offs: the cards the customer will bring (name, set, year,
 * declared value, notes), prefilled from the order and editable. At least one
 * card; each needs a name and a value above $0.
 */

export interface DropoffCard {
  name: string;
  set: string;
  year: string;
  valueCents: number;
  notes?: string;
}

type Row = { key: number; name: string; set: string; year: string; value: string; notes: string };

const MAX_CARDS = 100;
const toRow = (c: Partial<DropoffCard>, key: number): Row => ({
  key,
  name: c.name ?? "",
  set: c.set ?? "",
  year: c.year ?? "",
  value: c.valueCents && c.valueCents > 0 ? (c.valueCents / 100).toFixed(2).replace(/\.00$/, "") : "",
  notes: c.notes ?? "",
});
const toCents = (v: string) => {
  const n = Number(v.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
const toCard = (r: Row): DropoffCard => ({
  name: r.name.trim(),
  set: r.set.trim(),
  year: r.year.trim(),
  valueCents: toCents(r.value),
  ...(r.notes.trim() ? { notes: r.notes.trim() } : {}),
});

/** What's wrong with a card, or null. */
export function cardProblem(c: DropoffCard): string | null {
  if (!c.name) return "Add the card's name.";
  if (c.valueCents <= 0) return "Add a declared value above $0.";
  if (c.year && !/^\d{4}$/.test(c.year)) return "Year should be 4 digits, like 1999.";
  return null;
}

/** True when there is at least one card and every card is complete. */
export function cashCardsValid(cards: DropoffCard[]): boolean {
  return cards.length > 0 && cards.every((c) => !cardProblem(c));
}

interface CashCardFormProps {
  /** Prefill (from the order's cards); read once on mount */
  initial: DropoffCard[];
  onChange: (cards: DropoffCard[]) => void;
  /** Outline problems in red (after the customer tries to continue) */
  showErrors?: boolean;
  className?: string;
}

export function CashCardForm({ initial, onChange, showErrors = false, className }: CashCardFormProps) {
  const uid = useId();
  const nextKey = useRef(0);
  const [rows, setRows] = useState<Row[]>(() => {
    const start = initial.length > 0 ? initial : [{}];
    return start.map((c) => toRow(c, nextKey.current++));
  });
  const [touched, setTouched] = useState<Set<number>>(new Set());
  const focusKey = useRef<number | null>(null);

  // Report every change (and the prefill once)
  useEffect(() => {
    onChange(rows.map(toCard));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  // Put the cursor in a newly added row's name
  useEffect(() => {
    if (focusKey.current === null) return;
    document.getElementById(`${uid}-${focusKey.current}-name`)?.focus();
    focusKey.current = null;
  }, [rows, uid]);

  const update = (key: number, field: keyof Omit<Row, "key">, v: string) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [field]: v } : r)));
  const add = () => {
    const key = nextKey.current++;
    focusKey.current = key;
    setRows((rs) => (rs.length >= MAX_CARDS ? rs : [...rs, toRow({}, key)]));
  };
  const remove = (key: number) => setRows((rs) => (rs.length <= 1 ? rs : rs.filter((r) => r.key !== key)));
  const blur = (key: number) => setTouched((t) => (t.has(key) ? t : new Set(t).add(key)));

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <p className="text-sm text-ink-soft">
        List the cards you&apos;ll bring so we can check them in quickly. Edit anything that changed.
      </p>
      <ol className="flex flex-col gap-3">
        {rows.map((r, i) => {
          const card = toCard(r);
          const problem = (showErrors || touched.has(r.key)) ? cardProblem(card) : null;
          const id = (f: string) => `${uid}-${r.key}-${f}`;
          return (
            <li key={r.key} className={cn(INSET, "flex flex-col gap-3")} onBlur={() => blur(r.key)}>
              <div className="flex items-center justify-between gap-2">
                <p className={cn(MINI_LABEL, "text-ink")}>Card {i + 1}</p>
                {rows.length > 1 && (
                  <button type="button" onClick={() => remove(r.key)} className={cn(TEXT_ACTION, "gap-1.5")} aria-label={`Remove card ${i + 1}${card.name ? `, ${card.name}` : ""}`}>
                    <Trash2 aria-hidden className="size-4" strokeWidth={1.75} /> Remove
                  </button>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-6">
                <label className="flex flex-col gap-1 sm:col-span-6" htmlFor={id("name")}>
                  <span className="text-sm font-semibold text-ink">Card name<Req /></span>
                  <input id={id("name")} value={r.name} onChange={(e) => update(r.key, "name", e.target.value)} className={PIXEL_FIELD}
                    placeholder="Name as printed on the card" autoComplete="off" maxLength={120}
                    aria-invalid={(problem && !card.name) || undefined} aria-describedby={problem ? id("err") : undefined} />
                </label>
                <label className="flex flex-col gap-1 sm:col-span-3" htmlFor={id("set")}>
                  <span className="text-sm font-semibold text-ink">Set</span>
                  <input id={id("set")} value={r.set} onChange={(e) => update(r.key, "set", e.target.value)} className={PIXEL_FIELD}
                    placeholder="Base Set" autoComplete="off" maxLength={120} />
                </label>
                <label className="flex flex-col gap-1 sm:col-span-1" htmlFor={id("year")}>
                  <span className="text-sm font-semibold text-ink">Year</span>
                  <input id={id("year")} value={r.year} onChange={(e) => update(r.key, "year", e.target.value.replace(/\D/g, "").slice(0, 4))}
                    className={PIXEL_FIELD} placeholder="1999" inputMode="numeric" autoComplete="off"
                    aria-invalid={(problem && !!card.year && !/^\d{4}$/.test(card.year)) || undefined} />
                </label>
                <label className="flex flex-col gap-1 sm:col-span-2" htmlFor={id("value")}>
                  <span className="text-sm font-semibold text-ink">Declared value<Req /></span>
                  <span className="relative">
                    <span aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-soft">$</span>
                    <input id={id("value")} value={r.value} onChange={(e) => update(r.key, "value", e.target.value.replace(/[^\d.,]/g, ""))}
                      className={cn(PIXEL_FIELD, "pl-7 tabular-nums")} placeholder="0" inputMode="decimal" autoComplete="off"
                      aria-invalid={(problem && card.valueCents <= 0) || undefined} aria-describedby={problem ? id("err") : undefined} />
                  </span>
                </label>
                <label className="flex flex-col gap-1 sm:col-span-6" htmlFor={id("notes")}>
                  <span className="text-sm font-semibold text-ink">Notes</span>
                  <input id={id("notes")} value={r.notes} onChange={(e) => update(r.key, "notes", e.target.value)} className={PIXEL_FIELD}
                    placeholder="Optional" autoComplete="off" maxLength={500} />
                </label>
              </div>
              {problem && (
                <p id={id("err")} className="text-sm font-semibold text-destructive" role="alert">{problem}</p>
              )}
            </li>
          );
        })}
      </ol>
      <button type="button" onClick={add} disabled={rows.length >= MAX_CARDS} className={cn(TEXT_ACTION, "gap-1.5 self-start disabled:opacity-50")}>
        <Plus aria-hidden className="size-4" strokeWidth={1.75} /> Add another card
      </button>
    </div>
  );
}
