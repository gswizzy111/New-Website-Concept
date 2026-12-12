"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { formatSlot } from "@/lib/dropoff/area";
import { cn } from "@/lib/utils";

// The one-time link from the "Please pick a new drop-off time" email
// (/dropoff/reschedule?token=...). The token stays in this page only: the
// tracking guard treats /dropoff/reschedule as a private path. Never shows the
// drop-off address (the new time is a request until it's approved).

type Slot = { iso: string; available: boolean };
type Days = Record<string, Slot[]>;

const NY = "America/New_York";

function todayYmd(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function dayLabel(ymd: string): { weekday: string; date: string } {
  const at = new Date(`${ymd}T12:00:00Z`);
  return {
    weekday: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(at),
    date: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(at),
  };
}

function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

function pickDays(json: unknown): Days {
  if (!json || typeof json !== "object") return {};
  const o = json as Record<string, unknown>;
  const inner = (o.days ?? o.availability ?? o.data ?? o) as Record<string, unknown>;
  const out: Days = {};
  for (const [k, v] of Object.entries(inner)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(k) && Array.isArray(v)) {
      out[k] = v.filter((s): s is Slot => !!s && typeof (s as Slot).iso === "string").map((s) => ({ iso: s.iso, available: !!s.available }));
    }
  }
  return out;
}

export default function ReschedulePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = use(searchParams);
  const token = typeof params.token === "string" ? params.token : "";
  // A declined pickup (lib/pickup.ts): the same slots, worded for a pickup
  const pickup = params.for === "pickup";

  const [days, setDays] = useState<Days | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function load() {
    setLoadError(null);
    try {
      const res = await fetch(`/api/dropoff/availability?from=${todayYmd()}&days=14`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const d = pickDays(await res.json());
      setDays(d);
      setDay((cur) => cur ?? Object.keys(d).sort().find((k) => d[k].some((s) => s.available)) ?? Object.keys(d).sort()[0] ?? null);
    } catch {
      setLoadError("We couldn't load the open times. Please try again.");
    }
  }

  useEffect(() => {
    if (token) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const dayKeys = useMemo(() => (days ? Object.keys(days).sort() : []), [days]);
  const slots = day && days ? days[day] ?? [] : [];

  async function submit() {
    if (!slot || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/dropoff/reschedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, slot }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setDone(slot);
        return;
      }
      setError(typeof json.error === "string" ? json.error : pickup ? "We couldn't change your pickup time. Please try again." : "We couldn't change your drop-off time. Please try again.");
      if (json.reason === "slot_taken") {
        setSlot(null);
        load();
      }
    } catch {
      setError(pickup ? "We couldn't change your pickup time. Please try again." : "We couldn't change your drop-off time. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="surface-chalk min-h-screen">
      <div className="wrap max-w-[44rem] py-14 md:py-24">
        <Link href="/" className="mb-8 inline-flex min-h-11 items-center gap-2 text-[15px] font-bold text-cobalt underline-offset-4 hover:underline">
          <ArrowLeft aria-hidden className="size-4" strokeWidth={1.75} />
          Home
        </Link>
        <h1 className="font-display text-[clamp(2.75rem,11vw,4rem)] leading-[0.9] font-black text-ink md:text-[clamp(4rem,6vw,5.25rem)]">
          {pickup ? "Pick a new pickup time" : "Pick a new drop-off time"}
        </h1>
        <p className="lead mt-5 text-ink-soft">
          {pickup
            ? "Pickups are in Ridgewood, NJ, Monday to Saturday from 11:00 AM to 3:00 PM. Your new time is a request until we approve it. We'll send the exact address once it's confirmed."
            : <>Drop-offs are in Ridgewood, NJ, Monday to Saturday from 11:00 AM to 3:00 PM. Your new time is a request until we approve it. We&apos;ll send the exact address once it&apos;s confirmed.</>}
        </p>

        <div className="panel mt-10 p-6 md:p-8">
          {!token ? (
            <p role="alert" className="rounded-[12px] bg-[#fdecea] px-4 py-3 text-sm font-bold text-destructive">
              This link is missing its code. Please open the link from our email again.
            </p>
          ) : done ? (
            <div role="status" className="rounded-[14px] bg-success-tint px-4 py-3.5 text-[15px] leading-relaxed text-ink">
              Request received for <span className="font-bold">{formatSlot(done)}</span>. We&apos;ll email you once it&apos;s approved, with the exact address.
            </div>
          ) : loadError ? (
            <div className="space-y-4">
              <p role="alert" className="rounded-[12px] bg-[#fdecea] px-4 py-3 text-sm font-bold text-destructive">{loadError}</p>
              <button type="button" onClick={load} className="btn btn-ink">Try again</button>
            </div>
          ) : !days ? (
            <p className="label-caps text-[15px] text-ink-soft">Loading open times…</p>
          ) : (
            <div className="space-y-6">
              <div>
                <p className="label-caps mb-3 text-[13px] text-ink-soft">Day</p>
                <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-2" role="listbox" aria-label="Day">
                  {dayKeys.map((k) => {
                    const { weekday, date } = dayLabel(k);
                    const open = days[k].some((s) => s.available);
                    const selected = k === day;
                    return (
                      <button
                        key={k}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={!open}
                        onClick={() => { setDay(k); setSlot(null); setError(null); }}
                        className={cn(
                          "flex min-h-14 min-w-[4.5rem] shrink-0 flex-col items-center justify-center rounded-[14px] px-3 py-2 text-ink shadow-[inset_0_0_0_1px_var(--line)] transition-colors",
                          selected && "bg-ink text-white shadow-none",
                          !open && "opacity-40",
                        )}
                      >
                        <span className="text-[12px] font-bold uppercase tracking-wide">{weekday}</span>
                        <span className="text-[15px] font-bold">{date}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="label-caps mb-3 text-[13px] text-ink-soft">Time</p>
                {slots.length ? (
                  <div className="grid grid-cols-4 gap-2" role="listbox" aria-label="Time">
                    {slots.map((s) => {
                      const selected = s.iso === slot;
                      return (
                        <button
                          key={s.iso}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          disabled={!s.available}
                          onClick={() => { setSlot(s.iso); setError(null); }}
                          className={cn(
                            "min-h-11 rounded-full px-2 text-[14px] font-bold text-ink shadow-[inset_0_0_0_1px_var(--line)] transition-colors",
                            selected && "bg-cobalt text-white shadow-none",
                            !s.available && "line-through opacity-40",
                          )}
                        >
                          {timeLabel(s.iso)}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[15px] text-ink-soft">No open times this day.</p>
                )}
              </div>

              {error && <p role="alert" className="rounded-[12px] bg-[#fdecea] px-4 py-3 text-sm font-bold text-destructive">{error}</p>}

              <button type="button" onClick={submit} disabled={!slot || submitting} className="btn btn-ink w-full disabled:opacity-60 sm:w-auto">
                {submitting ? "Sending…" : slot ? `Request ${formatSlot(slot)}` : "Pick a time"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
