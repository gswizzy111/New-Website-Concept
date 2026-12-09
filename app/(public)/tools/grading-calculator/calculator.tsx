"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * "Is it worth grading my card?" Every number is the visitor's own; nothing
 * here looks up prices or grades. Prep is prefilled with The Card Doc's PSA
 * Prep price for one card (the /prep rule: the flat per-card price under
 * $1,500, 2% of declared value at $1,500 and over) until the visitor types
 * their own.
 */

// Grader price pages (checked Dec 8, 2026)
const GRADERS = [
  { name: "PSA", href: "https://www.psacard.com/pricing" },
  { name: "CGC", href: "https://www.cgccards.com/submit/services-fees/cgc-grading/" },
  { name: "BGS (Beckett)", href: "https://www.beckett.com/grading-pricing-turnaroundtimes" },
] as const;

const GRADES = ["10", "9", "8"] as const;
type Grade = (typeof GRADES)[number];
const LOWEST = GRADES[GRADES.length - 1];

const HIGH_VALUE = 1500;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdSigned = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", signDisplay: "exceptZero" });

/** "" -> null (blank), a plain non-negative number -> it, anything else -> NaN. */
function parse(text: string): number | null {
  const t = text.replace(/[$,%\s]/g, "");
  if (t === "") return null;
  if (!/^\d*\.?\d*$/.test(t) || t === ".") return NaN;
  return Number(t);
}

const isBad = (n: number | null) => n !== null && !Number.isFinite(n);
const val = (n: number | null) => (n !== null && Number.isFinite(n) ? n : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

function NumberField({
  label,
  hint,
  value,
  onChange,
  unit = "$",
  max,
  className,
  placeholder,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  unit?: "$" | "%";
  max?: number;
  className?: string;
  placeholder?: string;
}) {
  const id = useId();
  const n = parse(value);
  const error = isBad(n) ? "Enter a number" : max !== undefined && n !== null && n > max ? `Enter ${max} or less` : null;
  const describedBy = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const money = unit === "$";
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={id} className="block text-base font-bold leading-snug text-ink">
        {label}
        <span className="sr-only">{money ? " (US dollars)" : " (percent)"}</span>
      </label>
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-[15px] leading-snug text-ink-soft">
          {hint}
        </p>
      )}
      <div className="relative mt-2">
        {money && (
          <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-base font-semibold text-ink-soft">
            $
          </span>
        )}
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={placeholder ?? (money ? "0.00" : "0")}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn("h-12 text-base tabular-nums md:text-base", money ? "pl-8" : "pr-9")}
        />
        {!money && (
          <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-base font-semibold text-ink-soft">
            %
          </span>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-[15px] font-semibold text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function Panel({ title, step, children }: { title: string; step: number; children: React.ReactNode }) {
  return (
    <fieldset className="min-w-0 rounded-2xl bg-white p-5 shadow-[0_0_0_1px_var(--line)] sm:p-7">
      <legend className="float-left mb-5 flex w-full items-center gap-3 font-display text-[26px] font-extrabold leading-none text-ink md:text-[30px]">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-sun font-display text-lg font-black text-ink">
          {step}
        </span>
        {title}
      </legend>
      <div className="clear-left grid gap-6">{children}</div>
    </fieldset>
  );
}

export function GradingCalculator({ prepStandardCents }: { prepStandardCents: number }) {
  const [raw, setRaw] = useState("");
  const [fee, setFee] = useState("");
  const [ship, setShip] = useState("");
  // null: follow The Card Doc's prep price for the card's value
  const [prepTyped, setPrepTyped] = useState<string | null>(null);
  const [values, setValues] = useState<Record<Grade, string>>({ "10": "", "9": "", "8": "" });
  const [chances, setChances] = useState<Record<Grade, string>>({ "10": "", "9": "", "8": "" });
  const [lowValue, setLowValue] = useState("");

  const rawN = parse(raw);
  const prepStandard = prepStandardCents / 100;
  const prepAuto = val(rawN) >= HIGH_VALUE ? round2(val(rawN) * 0.02) : prepStandard;
  const prep = prepTyped ?? prepAuto.toFixed(2);

  const costParts = [parse(fee), parse(ship), parse(prep)];
  const totalCost = costParts.reduce<number>((s, n) => s + val(n), 0);

  const chanceN = GRADES.map((g) => parse(chances[g]));
  const chanceSum = chanceN.reduce<number>((s, n) => s + val(n), 0);
  const restChance = Math.max(0, round2(100 - chanceSum));
  const overHundred = chanceSum > 100.0001;

  const rows = [
    ...GRADES.map((g, i) => ({ key: g, label: `Grade ${g}`, value: parse(values[g]), chance: val(chanceN[i]) })),
    { key: "low", label: `Below ${LOWEST}`, value: parse(lowValue), chance: restChance },
  ];
  const expected = rows.reduce((s, r) => s + (val(r.value) * r.chance) / 100, 0);
  const breakEven = val(rawN) + totalCost;
  const profit = expected - breakEven;

  const anyBad =
    [rawN, ...costParts, parse(lowValue), ...chanceN, ...GRADES.map((g) => parse(values[g]))].some(isBad) ||
    chanceN.some((n) => val(n) > 100);
  const hasGradedValue = rows.some((r) => r.value !== null && r.chance > 0);
  const ready = rawN !== null && hasGradedValue && !overHundred && !anyBad;

  let missing: string | null = null;
  if (anyBad) missing = "Fix the fields marked in red to see your results.";
  else if (overHundred) missing = `Your chances add up to ${round2(chanceSum)}%. Bring them down to 100% or less.`;
  else if (rawN === null) missing = "Enter your card's raw value to start.";
  else if (!hasGradedValue) missing = "Enter a graded value and your chance for at least one grade.";

  const verdict = !ready
    ? null
    : Math.abs(profit) < 0.005
      ? "On your numbers, grading and selling raw come out even."
      : profit > 0
        ? `On your numbers, grading comes out ahead of selling raw by ${usd.format(profit)} on average.`
        : `On your numbers, selling raw comes out ahead of grading by ${usd.format(-profit)} on average.`;

  const show = (n: number) => (ready ? usd.format(n) : "$0.00");

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:items-start lg:gap-10">
      <form className="grid min-w-0 gap-6" onSubmit={(e) => e.preventDefault()} noValidate>
        <Panel step={1} title="Your card">
          <NumberField
            label="Raw card value"
            hint="What the card would sell for today, ungraded."
            value={raw}
            onChange={setRaw}
          />
        </Panel>

        <Panel step={2} title="Your costs">
          <NumberField
            label="Grading fee"
            hint={
              <>
                Grading prices change and depend on the service level and the card&apos;s value. Check the
                grader&apos;s current prices:{" "}
                {GRADERS.map((g, i) => (
                  <span key={g.name}>
                    <a
                      href={g.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-cobalt underline underline-offset-4"
                    >
                      {g.name}
                      <ExternalLink aria-hidden className="size-3.5" strokeWidth={1.75} />
                      <span className="sr-only"> pricing (opens in a new tab)</span>
                    </a>
                    {i < GRADERS.length - 2 ? ", " : i === GRADERS.length - 2 ? " or " : "."}
                  </span>
                ))}
              </>
            }
            value={fee}
            onChange={setFee}
          />
          <NumberField
            label="Shipping and insurance"
            hint="Your share for this card, both ways."
            value={ship}
            onChange={setShip}
          />
          <div>
            <NumberField
              label="Prep cost (optional)"
              hint={
                <>
                  Filled in with The Card Doc&apos;s prep price for one card: {usd.format(prepStandard)} under $1,500, 2% of
                  declared value at $1,500 and over. Enter 0 if you&apos;re not prepping it.
                </>
              }
              value={prep}
              onChange={(v) => setPrepTyped(v)}
            />
            <p className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px]">
              <Link href="/prep" className="font-semibold text-cobalt underline underline-offset-4">
                See PSA prep pricing
              </Link>
              {prepTyped !== null && (
                <button
                  type="button"
                  onClick={() => setPrepTyped(null)}
                  className="relative min-h-11 font-semibold text-ink underline underline-offset-4 hover:text-cobalt"
                >
                  Use The Card Doc&apos;s price
                </button>
              )}
            </p>
          </div>
        </Panel>

        <Panel step={3} title="Your guesses">
          <p className="-mt-1 text-[15px] leading-relaxed text-ink-soft">
            For each grade, enter what you think the graded card would sell for and how likely you think that grade is.
            Whatever chance is left goes to &ldquo;Below {LOWEST}&rdquo;.
          </p>
          {GRADES.map((g) => (
            <fieldset key={g} className="min-w-0 border-t border-line pt-5">
              <legend className="float-left mb-3 w-full label-caps text-lg text-cobalt">Grade {g}</legend>
              <div className="clear-left grid grid-cols-2 gap-3 sm:gap-5">
                <NumberField
                  label="Graded value"
                  value={values[g]}
                  onChange={(v) => setValues((s) => ({ ...s, [g]: v }))}
                />
                <NumberField
                  label="Your chance"
                  unit="%"
                  max={100}
                  value={chances[g]}
                  onChange={(v) => setChances((s) => ({ ...s, [g]: v }))}
                />
              </div>
            </fieldset>
          ))}
          <fieldset className="min-w-0 border-t border-line pt-5">
            <legend className="float-left mb-3 w-full label-caps text-lg text-cobalt">Below {LOWEST}</legend>
            <div className="clear-left grid grid-cols-2 gap-3 sm:gap-5">
              <NumberField
                label="Graded value"
                hint="Blank counts as $0."
                value={lowValue}
                onChange={setLowValue}
              />
              <div className="min-w-0">
                <p className="text-base font-bold leading-snug text-ink">Your chance</p>
                <p className="mt-1 text-[15px] leading-snug text-ink-soft">The rest.</p>
                <p
                  className={cn(
                    "mt-2 flex h-12 items-center rounded-[12px] bg-chalk px-3.5 text-base font-semibold tabular-nums",
                    overHundred ? "text-destructive" : "text-ink"
                  )}
                >
                  {overHundred ? "Over 100%" : `${restChance}%`}
                </p>
              </div>
            </div>
          </fieldset>
        </Panel>
      </form>

      <aside aria-labelledby="results-heading" className="min-w-0 lg:sticky lg:top-28">
        <div className="surface-ink rounded-2xl p-6 shadow-[var(--panel-shadow)] sm:p-8">
          <h2 id="results-heading" className="font-display text-[30px] font-extrabold leading-none text-white md:text-[34px]">
            Your results
          </h2>

          <div aria-live="polite" aria-atomic="true" className="mt-4 min-h-[3.25rem] text-base leading-snug">
            {ready ? (
              <p className="font-semibold text-white">{verdict}</p>
            ) : (
              <p className="text-on-dark-muted">{missing}</p>
            )}
          </div>

          <dl className={cn("mt-6 divide-y divide-line-dark border-y border-line-dark", !ready && "opacity-60")}>
            <div className="py-4">
              <dt className="label-caps text-[15px] text-on-dark-muted">Expected profit vs selling raw</dt>
              <dd className={cn("mt-2 font-display text-[44px] font-black leading-none tabular-nums md:text-[52px]", ready ? "text-sun" : "text-white")}>
                {ready ? usdSigned.format(round2(profit)) : "$0.00"}
              </dd>
            </div>
            {[
              { label: "Total cost", value: totalCost },
              { label: "Expected graded value", value: expected },
              { label: "Break-even graded value", value: breakEven },
            ].map((r) => (
              <div key={r.label} className="flex items-baseline justify-between gap-4 py-4">
                <dt className="text-base font-semibold text-on-dark-muted">{r.label}</dt>
                <dd className="font-display text-[28px] font-extrabold leading-none tabular-nums text-white">{show(r.value)}</dd>
              </div>
            ))}
          </dl>

          {ready && (
            <div className="mt-6">
              <h3 className="label-caps text-[15px] text-on-dark-muted">Profit vs selling raw, by grade</h3>
              <ul className="mt-3 grid gap-2">
                {rows
                  .filter((r) => r.value !== null && r.chance > 0)
                  .map((r) => {
                    const p = val(r.value) - breakEven;
                    return (
                      <li key={r.key} className="flex items-baseline justify-between gap-4 text-base">
                        <span className="text-white">
                          {r.label} <span className="text-on-dark-muted">({round2(r.chance)}%)</span>
                        </span>
                        <span className={cn("font-bold tabular-nums", p >= 0 ? "text-sun" : "text-white")}>
                          {usdSigned.format(round2(p))}
                        </span>
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}

          <p className="mt-6 text-[15px] leading-relaxed text-on-dark-muted">
            These are your own numbers, averaged. Graders make their own call, so no grade is ever guaranteed.
          </p>
        </div>
      </aside>
    </div>
  );
}
