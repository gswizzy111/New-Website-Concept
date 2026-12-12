"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { CHOICE, CHOICE_FOCUS, CHOICE_OFF, CHOICE_ON, MINI_LABEL, NOTE_ERROR, TEXT_ACTION } from "@/components/checkout/form-styles";
import { cn } from "@/lib/utils";

/*
 * Pick a drop-off time: day chips for the next 14 days (scroll sideways on a
 * phone) and a 4-column grid of 15-minute start times, New York time. Taken and
 * past slots come back unavailable from GET /api/dropoff/availability and are
 * disabled; closed days (Sundays, owner-blocked days) come back `closed` and
 * show as disabled "Closed" chips. A request is held only once the order is
 * placed; the server checks the slot again then.
 */

const TZ = "America/New_York";
const DAYS = 14;

type Slot = { iso: string; available: boolean; closed?: boolean };
type Days = Record<string, Slot[]>;

/** Today's date in New York, YYYY-MM-DD. */
function todayNy(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** A YYYY-MM-DD day at New York noon, safe to format with the NY time zone. */
const dayDate = (ymd: string) => new Date(`${ymd}T17:00:00Z`);
const weekday = (ymd: string) => dayDate(ymd).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" });
const dayNum = (ymd: string) => dayDate(ymd).toLocaleDateString("en-US", { timeZone: TZ, day: "numeric" });
const hourNy = (iso: string) => Number(new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
const monthYear = (ymd: string) => dayDate(ymd).toLocaleDateString("en-US", { timeZone: TZ, month: "long", year: "numeric" });
const monthDay = (ymd: string) => dayDate(ymd).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const longDay = (ymd: string) => dayDate(ymd).toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric" });
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const dayOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

interface SlotPickerProps {
  /** The chosen slot start (ISO), or null */
  value: string | null;
  onChange: (iso: string | null) => void;
  className?: string;
  /** "pickup": the pickup request page (lib/pickup.ts) words its notes for a pickup; same slots */
  purpose?: "dropoff" | "pickup";
}

export function SlotPicker({ value, onChange, className, purpose = "dropoff" }: SlotPickerProps) {
  const [days, setDays] = useState<Days | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [day, setDay] = useState<string | null>(value ? dayOf(value) : null);
  const chipRow = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stale = false;
    setError(false);
    setDays(null);
    fetch(`/api/dropoff/availability?from=${todayNy()}&days=${DAYS}`, { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error(`availability ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (stale) return;
        // The API answers { from, days: <count>, availability: { day: slots } }
        const found: Days | undefined = data?.availability;
        if (!found || typeof found !== "object" || Array.isArray(found)) throw new Error("bad availability");
        setDays(found);
      })
      .catch((err) => {
        console.error("Drop-off times failed:", err instanceof Error ? err.message : err);
        if (!stale) setError(true);
      });
    return () => { stale = true; };
  }, [attempt]);

  const dayKeys = useMemo(() => (days ? Object.keys(days).sort().slice(0, DAYS) : []), [days]);
  const openCount = (ymd: string) => days?.[ymd]?.filter((s) => s.available).length ?? 0;
  const isClosed = (ymd: string) => !!days?.[ymd]?.some((s) => s.closed);
  // Arrow keys and the first-day pick skip closed days
  const openKeys = useMemo(() => dayKeys.filter((k) => !days?.[k]?.some((s) => s.closed)), [dayKeys, days]);

  // Once loaded: keep the chosen slot if it is still free, else clear it, and
  // open the first day that has a free time.
  useEffect(() => {
    if (!days) return;
    if (value) {
      const slot = days[dayOf(value)]?.find((s) => s.iso === value);
      if (slot && !slot.available) onChange(null);
    }
    setDay((d) => (d && days[d] && !isClosed(d) ? d : dayKeys.find((k) => !isClosed(k) && openCount(k) > 0) ?? openKeys[0] ?? null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  // Arrow keys move between day chips (one tab stop for the row)
  function onChipKey(e: React.KeyboardEvent<HTMLButtonElement>, k: string) {
    const i = openKeys.indexOf(k);
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? openKeys.length - 1 : i + step;
    if ((step === 0 && e.key !== "Home" && e.key !== "End") || i < 0 || to < 0 || to >= openKeys.length) return;
    e.preventDefault();
    setDay(openKeys[to]);
    chipRow.current?.querySelectorAll<HTMLButtonElement>("button")[dayKeys.indexOf(openKeys[to])]?.focus();
  }

  if (error) {
    return (
      <div className={cn(NOTE_ERROR, className)} role="alert">
        {purpose === "pickup" ? "We couldn't load pickup times right now." : <>We couldn&apos;t load drop-off times right now.</>}{" "}
        <button type="button" onClick={() => setAttempt((n) => n + 1)} className={cn(TEXT_ACTION, "text-destructive")}>
          Try again
        </button>
      </div>
    );
  }

  if (!days) {
    return (
      <div className={cn("flex flex-col gap-3", className)} aria-busy="true" aria-label={purpose === "pickup" ? "Loading pickup times" : "Loading drop-off times"}>
        <div className="flex gap-2 overflow-hidden">
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[4.25rem] w-14 shrink-0 rounded-2xl" />)}
        </div>
        <div className="grid grid-cols-4 gap-2">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-9 rounded-full" />)}
        </div>
      </div>
    );
  }

  if (dayKeys.length === 0 || dayKeys.every((k) => openCount(k) === 0)) {
    return (
      <p className={cn("rounded-[14px] bg-chalk px-4 py-3 text-sm text-ink", className)}>
        {purpose === "pickup"
          ? "No pickup times are open in the next two weeks. Please check back soon, or reply to our email."
          : "No drop-off times are open in the next two weeks. Please choose another way to send your cards, or check back soon."}
      </p>
    );
  }

  const slots = day ? days[day] ?? [] : [];

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <p className="text-sm font-semibold text-ink" id="dropoff-day-label">{monthYear(day ?? dayKeys[0])}</p>
      <div
        ref={chipRow}
        role="radiogroup"
        aria-labelledby="dropoff-day-label"
        className="-mx-1 flex snap-x gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:none]"
      >
        {dayKeys.map((k) => {
          const on = k === day;
          const open = openCount(k);
          const closed = isClosed(k);
          const off = closed || open === 0;
          return (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={closed}
              tabIndex={on || (!day && k === openKeys[0]) ? 0 : -1}
              onClick={() => setDay(k)}
              onKeyDown={(e) => onChipKey(e, k)}
              aria-label={`${longDay(k)}, ${closed ? "closed" : open === 0 ? "full" : `${open} ${open === 1 ? "time" : "times"} open`}`}
              className={cn(
                "flex h-[4.25rem] w-14 shrink-0 snap-start flex-col items-center justify-center gap-1 rounded-2xl text-center transition-[background-color,box-shadow,color] duration-150",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt focus-visible:ring-offset-2",
                on
                  ? "bg-cobalt text-white shadow-[0_6px_16px_-6px_rgb(33_65_216/0.55)]"
                  : off
                    ? "cursor-not-allowed text-ink-soft/50"
                    : "bg-white text-ink shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--cobalt)]",
              )}
            >
              <span className={cn("text-[11px] font-semibold uppercase tracking-wide leading-none", on ? "text-white/80" : off ? "" : "text-ink-soft")}>{weekday(k)}</span>
              <span className={cn("text-[19px] font-bold leading-none tabular-nums", off && !on && "line-through decoration-1")}>{dayNum(k)}</span>
            </button>
          );
        })}
      </div>

      {day && (
        <div className="flex flex-col gap-3">
          {openCount(day) === 0 ? (
            <p className="text-sm text-ink-soft">No open times on {longDay(day)}. Pick another day.</p>
          ) : (
            [
              { label: "Morning", list: slots.filter((s) => s.available && hourNy(s.iso) < 12) },
              { label: "Afternoon", list: slots.filter((s) => s.available && hourNy(s.iso) >= 12) },
            ].filter((g) => g.list.length > 0).map((g) => (
              <fieldset key={g.label} className="flex flex-col gap-2">
                <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">{g.label}{g.label === "Morning" ? " (AM)" : " (PM)"}</legend>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                  {g.list.map((s) => {
                    const on = s.iso === value;
                    return (
                      <button
                        key={s.iso}
                        type="button"
                        aria-pressed={on}
                        aria-label={timeLabel(s.iso)}
                        onClick={() => onChange(on ? null : s.iso)}
                        className={cn(
                          "h-9 rounded-full px-2 text-sm font-semibold tabular-nums whitespace-nowrap transition-[background-color,box-shadow,color] duration-150 sm:px-3.5",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt focus-visible:ring-offset-2",
                          on
                            ? "bg-cobalt text-white"
                            : "bg-white text-ink shadow-[inset_0_0_0_1.5px_var(--line)] hover:shadow-[inset_0_0_0_1.5px_var(--cobalt)] hover:text-cobalt",
                        )}
                      >
                        {timeLabel(s.iso).replace(/\s?[AP]M$/, "")}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))
          )}
          {value && dayOf(value) === day && (
            <p className="text-sm text-ink" aria-live="polite">
              Requested: <span className="font-semibold">{longDay(day)}, {timeLabel(value)}</span> (New York time)
            </p>
          )}
        </div>
      )}
    </div>
  );
}
