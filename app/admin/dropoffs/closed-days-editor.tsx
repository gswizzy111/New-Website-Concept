"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { dayLabel } from "./time";

const btn = "h-9 px-4 rounded-lg text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed transition-colors";

/** Lists the owner's blocked drop-off days with Remove buttons, plus a date input and Add. */
export function ClosedDaysEditor({ initialDays, today, loadFailed }: { initialDays: string[]; today: string; loadFailed?: boolean }) {
  const router = useRouter();
  const [days, setDays] = useState<string[]>(initialDays);
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save(next: string[]) {
    setBusy(true);
    setProblem(null);
    const res = await fetch("/api/admin/dropoffs/closed-days", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ days: next }),
    }).catch(() => null);
    const data: { days?: string[]; error?: string } = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok || !Array.isArray(data.days)) {
      const message = data.error ?? (res ? "Something went wrong" : "Couldn't reach the server");
      setProblem(message);
      toast.error(message);
      return false;
    }
    setDays(data.days);
    toast.success("Closed days saved.");
    router.refresh();
    return true;
  }

  async function add() {
    if (!date || days.includes(date)) {
      setDate("");
      return;
    }
    if (await save([...days, date].sort())) setDate("");
  }

  const upcoming = days.filter((d) => d >= today);
  const past = days.length - upcoming.length;

  return (
    <section className="bg-white rounded-xl border border-border p-4 sm:p-5 flex flex-col gap-3">
      <div>
        <h2 className="font-heading font-black text-lg text-foreground">Closed days</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          No drop-off times are offered on these days. Sundays are always closed.
        </p>
      </div>

      {loadFailed ? (
        <p className="rounded-lg border border-red-300 bg-red-50 p-2 text-xs text-red-900">
          Couldn&apos;t read the closed days, so no drop-off times are offered until this loads. Refresh to try again.
        </p>
      ) : upcoming.length === 0 ? (
        <p className="text-sm text-muted-foreground">No upcoming closed days.</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {upcoming.map((d) => (
            <li key={d} className="flex items-center gap-1 rounded-lg border border-border bg-secondary/40 pl-3 pr-1 py-1 text-sm font-semibold text-foreground">
              {dayLabel(d)}
              <button
                type="button"
                disabled={busy}
                onClick={() => save(days.filter((x) => x !== d))}
                aria-label={`Remove ${dayLabel(d)}`}
                className="h-7 px-2 rounded-md text-xs font-bold text-muted-foreground hover:bg-white hover:text-foreground disabled:opacity-40"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {past > 0 && !loadFailed && (
        <p className="text-xs text-muted-foreground">
          {past} past day{past === 1 ? "" : "s"} kept on the list.{" "}
          <button type="button" disabled={busy} onClick={() => save(upcoming)} className="font-semibold underline underline-offset-2 hover:text-foreground disabled:opacity-40">
            Clear past days
          </button>
        </p>
      )}

      {!loadFailed && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <label className="sr-only" htmlFor="closed-day-input">Day to close</label>
          <input
            id="closed-day-input"
            type="date"
            min={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-9 rounded-lg border border-border bg-white px-2 text-sm"
          />
          <button type="submit" disabled={!date || busy} className={`${btn} bg-primary text-primary-foreground hover:bg-primary/90`}>
            {busy ? "Saving…" : "Add"}
          </button>
        </form>
      )}

      {problem && <p className="rounded-lg border border-red-300 bg-red-50 p-2 text-xs text-red-900">{problem}</p>}
    </section>
  );
}
