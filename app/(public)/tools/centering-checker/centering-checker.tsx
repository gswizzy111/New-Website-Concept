"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ImageUp, RotateCcw, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Card centering checker. The photo is opened with URL.createObjectURL and
 * shown in an <img>: it never leaves the browser (no fetch, no upload, no
 * storage). Eight guide lines sit over it as fractions (0..1) of the photo's
 * width or height, so the ratios don't depend on the photo's size on screen.
 */

type GuideKey = "outerLeft" | "innerLeft" | "innerRight" | "outerRight" | "outerTop" | "innerTop" | "innerBottom" | "outerBottom";
type Guides = Record<GuideKey, number>;

const DEFAULT_GUIDES: Guides = {
  outerLeft: 0.08,
  innerLeft: 0.14,
  innerRight: 0.86,
  outerRight: 0.92,
  outerTop: 0.06,
  innerTop: 0.11,
  innerBottom: 0.89,
  outerBottom: 0.94,
};

/** Left-to-right (x) and top-to-bottom (y) order; lines never cross. */
const X_ORDER: GuideKey[] = ["outerLeft", "innerLeft", "innerRight", "outerRight"];
const Y_ORDER: GuideKey[] = ["outerTop", "innerTop", "innerBottom", "outerBottom"];

const GUIDE_META: Record<GuideKey, { label: string; axis: "x" | "y"; kind: "outer" | "inner"; at: number }> = {
  // `at` is where the handle sits along its line (fraction of the other axis),
  // staggered so neighbouring handles never overlap.
  outerLeft: { label: "Card edge, left", axis: "x", kind: "outer", at: 0.3 },
  innerLeft: { label: "Inside of border, left", axis: "x", kind: "inner", at: 0.62 },
  innerRight: { label: "Inside of border, right", axis: "x", kind: "inner", at: 0.62 },
  outerRight: { label: "Card edge, right", axis: "x", kind: "outer", at: 0.3 },
  outerTop: { label: "Card edge, top", axis: "y", kind: "outer", at: 0.38 },
  innerTop: { label: "Inside of border, top", axis: "y", kind: "inner", at: 0.7 },
  innerBottom: { label: "Inside of border, bottom", axis: "y", kind: "inner", at: 0.7 },
  outerBottom: { label: "Card edge, bottom", axis: "y", kind: "outer", at: 0.38 },
};

const ALL_KEYS = [...X_ORDER, ...Y_ORDER];
const STEP = 0.002; // one arrow press: 0.2% of the photo
const BIG_STEP = 0.02; // Shift + arrow, Page Up / Page Down
const GAP = 0.001; // smallest space kept between neighbouring lines
const LOUPE = 132; // magnifier diameter, px
const ZOOM = 3;

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/** Keep a line between its neighbours (and inside the photo). */
function place(guides: Guides, key: GuideKey, value: number): Guides {
  const order = GUIDE_META[key].axis === "x" ? X_ORDER : Y_ORDER;
  const i = order.indexOf(key);
  const lo = i > 0 ? guides[order[i - 1]] + GAP : 0;
  const hi = i < order.length - 1 ? guides[order[i + 1]] - GAP : 1;
  return { ...guides, [key]: clamp(value, lo, hi) };
}

type Split = { a: number; b: number; big: number; small: number; aWider: boolean; even: boolean } | null;

/** Two border widths as a whole-percent split, e.g. 55/45. */
function split(a: number, b: number): Split {
  if (!(a >= 0) || !(b >= 0) || a + b <= 0) return null;
  const pa = Math.round((a / (a + b)) * 100);
  const pb = 100 - pa;
  return { a: pa, b: pb, big: Math.max(pa, pb), small: Math.min(pa, pb), aWider: pa > pb, even: pa === pb };
}

type Side = "front" | "back";

/** What PSA's published wording says about a split, for the side checked. */
function psaNote(worst: number, side: Side) {
  if (side === "front") {
    if (worst <= 60) return { tone: "good" as const, text: "Within the front centering PSA describes for a GEM-MT 10 (approximately 55/45 to 60/40)." };
    if (worst <= 65) return { tone: "mid" as const, text: "Outside PSA's GEM-MT 10 front wording, within what it describes for a MINT 9 (approximately 60/40 to 65/35)." };
    return { tone: "low" as const, text: "Outside the front centering PSA describes for a GEM-MT 10 or a MINT 9." };
  }
  if (worst <= 75) return { tone: "good" as const, text: "Within the reverse centering PSA describes for a GEM-MT 10 (75/25)." };
  if (worst <= 90) return { tone: "mid" as const, text: "Outside PSA's GEM-MT 10 reverse wording, within what it describes for a MINT 9 (90/10)." };
  return { tone: "low" as const, text: "Outside the reverse centering PSA describes for a GEM-MT 10 or a MINT 9." };
}

function pct(v: number) {
  return `${(v * 100).toFixed(1)}%`;
}

export function CenteringChecker() {
  const [mode, setMode] = useState<"photo" | "manual">("photo");
  const [side, setSide] = useState<Side>("front");
  const [src, setSrc] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [guides, setGuides] = useState<Guides>(DEFAULT_GUIDES);
  const [selected, setSelected] = useState<GuideKey>("outerLeft");
  const [dragging, setDragging] = useState<GuideKey | null>(null);
  const [focusIn, setFocusIn] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [mm, setMm] = useState({ left: "", right: "", top: "", bottom: "" });

  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragOffset = useRef(0);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const ids = useId();

  // Free the photo's memory when it's replaced or the page closes.
  useEffect(() => {
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [src]);

  // The magnifier needs the photo's size on screen.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !src) return;
    const ro = new ResizeObserver(([entry]) => {
      const r = entry.contentRect;
      setStageSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [src]);

  const openFile = useCallback((file: File | undefined | null) => {
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      setLoadError(true);
      return;
    }
    setLoadError(false);
    setGuides(DEFAULT_GUIDES);
    setSelected("outerLeft");
    setFileName(file.name);
    setSrc(URL.createObjectURL(file));
  }, []);

  const move = useCallback((key: GuideKey, value: number) => {
    setGuides((g) => place(g, key, value));
  }, []);

  // ── Pointer (mouse, pen, touch) ────────────────────────────────────────
  function fraction(key: GuideKey, e: React.PointerEvent) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return GUIDE_META[key].axis === "x" ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height;
  }

  function onPointerDown(key: GuideKey, e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const f = fraction(key, e);
    if (f === null) return;
    dragOffset.current = guides[key] - f;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    setSelected(key);
    setDragging(key);
  }

  function onPointerMove(key: GuideKey, e: React.PointerEvent<HTMLDivElement>) {
    if (dragging !== key) return;
    const f = fraction(key, e);
    if (f === null) return;
    move(key, f + dragOffset.current);
  }

  function endDrag(e: React.PointerEvent<HTMLDivElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(null);
  }

  // ── Keyboard ───────────────────────────────────────────────────────────
  function onKeyDown(key: GuideKey, e: React.KeyboardEvent<HTMLDivElement>) {
    const axis = GUIDE_META[key].axis;
    const step = e.shiftKey ? BIG_STEP : STEP;
    let delta = 0;
    switch (e.key) {
      case "ArrowLeft":
        delta = axis === "x" ? -step : 0;
        break;
      case "ArrowRight":
        delta = axis === "x" ? step : 0;
        break;
      case "ArrowUp":
        delta = axis === "y" ? -step : step;
        break;
      case "ArrowDown":
        delta = axis === "y" ? step : -step;
        break;
      case "PageUp":
        delta = axis === "y" ? -BIG_STEP : BIG_STEP;
        break;
      case "PageDown":
        delta = axis === "y" ? BIG_STEP : -BIG_STEP;
        break;
      case "Home":
        move(key, 0);
        e.preventDefault();
        return;
      case "End":
        move(key, 1);
        e.preventDefault();
        return;
      default:
        return;
    }
    e.preventDefault();
    if (delta) move(key, guides[key] + delta);
  }

  // ── Results ────────────────────────────────────────────────────────────
  const photoLR = split(guides.innerLeft - guides.outerLeft, guides.outerRight - guides.innerRight);
  const photoTB = split(guides.innerTop - guides.outerTop, guides.outerBottom - guides.innerBottom);
  const num = (s: string) => (s.trim() === "" ? NaN : Number(s.replace(",", ".")));
  const manualLR = split(num(mm.left), num(mm.right));
  const manualTB = split(num(mm.top), num(mm.bottom));
  const lr = mode === "photo" ? (src ? photoLR : null) : manualLR;
  const tb = mode === "photo" ? (src ? photoTB : null) : manualTB;

  function valueText(key: GuideKey) {
    const m = GUIDE_META[key];
    const where = m.axis === "x" ? "from the left of the photo" : "from the top of the photo";
    const s = m.axis === "x" ? photoLR : photoTB;
    const ratio = s ? (m.axis === "x" ? `Left/right ${s.a}/${s.b}` : `Top/bottom ${s.a}/${s.b}`) : "";
    return `${pct(guides[key])} ${where}. ${ratio}`;
  }

  const showLoupe = !!src && (dragging !== null || focusIn) && stageSize.w > 0;
  const loupeKey = dragging ?? selected;
  const sel = GUIDE_META[selected];

  return (
    <div className="flex flex-col gap-8">
      {/* Mode switch */}
      <div role="group" aria-label="How to measure" className="inline-flex w-fit flex-wrap gap-1 rounded-full bg-[#E4E8F1] p-1">
        {(
          [
            ["photo", "Use a photo"],
            ["manual", "Enter borders in mm"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => setMode(value)}
            className={cn(
              "min-h-11 rounded-full px-5 text-[15px] font-bold transition-colors",
              mode === value ? "bg-white text-ink shadow-[0_1px_2px_rgb(13_18_51/0.12)]" : "text-ink-soft hover:text-ink"
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "photo" ? (
        <div className="flex flex-col gap-5">
          <p className="flex items-start gap-2.5 rounded-[14px] bg-cobalt-wash px-4 py-3 text-[15px] leading-snug text-cobalt-deep">
            <ShieldCheck aria-hidden className="mt-0.5 size-5 shrink-0" strokeWidth={1.75} />
            <span>
              <strong>Your photo stays on your device.</strong> It opens in your browser only and is never uploaded or saved. Closing or refreshing the page clears it.
            </span>
          </p>

          <input
            ref={fileRef}
            id={`${ids}-file`}
            type="file"
            accept="image/*"
            className="peer sr-only"
            onChange={(e) => {
              openFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />

          {!src ? (
            <label
              htmlFor={`${ids}-file`}
              onDragOver={(e) => {
                e.preventDefault();
                setDropping(true);
              }}
              onDragLeave={() => setDropping(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDropping(false);
                openFile(e.dataTransfer.files?.[0]);
              }}
              className={cn(
                "flex min-h-[240px] cursor-pointer flex-col items-center justify-center gap-4 rounded-[22px] border-2 border-dashed px-6 py-10 text-center transition-colors",
                "peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-cobalt",
                dropping ? "border-cobalt bg-cobalt-wash" : "border-ink/25 bg-chalk hover:border-cobalt"
              )}
            >
              <ImageUp aria-hidden className="size-10 text-cobalt" strokeWidth={1.75} />
              <span className="font-display text-[1.9rem] leading-none font-extrabold text-ink">Choose a photo of your card</span>
              <span className="max-w-[40ch] text-[15px] leading-relaxed text-ink-soft">
                Tap to pick a photo or take one, or drop an image here. Shoot straight on, with the whole card in the frame.
              </span>
              <span className="btn btn-ink pointer-events-none">Choose photo</span>
            </label>
          ) : null}

          {loadError && (
            <p role="alert" className="rounded-[14px] bg-sun-tint px-4 py-3 text-[15px] text-ink">
              That file couldn&apos;t be opened as a photo in this browser. Try a JPG or PNG.
            </p>
          )}

          {src && (
            <div
              className="flex flex-col gap-4"
              onFocus={() => setFocusIn(true)}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusIn(false);
              }}
            >
              {/* Padding leaves room for handles on lines at the photo's edge */}
              <div className="rounded-[22px] bg-ink p-6 sm:p-8">
                <div className="flex justify-center">
                  <div ref={stageRef} className="relative inline-block max-w-full select-none">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={src}
                      alt={`Your card photo${fileName ? ` (${fileName})` : ""}, with guide lines to set on its edges and borders`}
                      draggable={false}
                      onError={() => {
                        setLoadError(true);
                        setSrc(null);
                      }}
                      className="block h-auto max-h-[72vh] w-auto max-w-full rounded-[3px]"
                    />

                    {/* Lines */}
                    <div aria-hidden className="pointer-events-none absolute inset-0">
                      {ALL_KEYS.map((key) => {
                        const m = GUIDE_META[key];
                        const v = guides[key];
                        const active = key === selected;
                        return (
                          <span
                            key={key}
                            className={cn(
                              "absolute",
                              m.axis === "x" ? "inset-y-0 w-[2px] -translate-x-1/2" : "inset-x-0 h-[2px] -translate-y-1/2",
                              m.kind === "outer" ? "bg-cobalt" : "bg-sun",
                              active && (m.axis === "x" ? "w-[3px]" : "h-[3px]")
                            )}
                            style={{
                              left: m.axis === "x" ? `${v * 100}%` : undefined,
                              top: m.axis === "y" ? `${v * 100}%` : undefined,
                              boxShadow: m.kind === "outer" ? "0 0 0 1px rgb(255 255 255 / 0.85)" : "0 0 0 1px rgb(13 18 51 / 0.85)",
                            }}
                          />
                        );
                      })}
                    </div>

                    {/* Handles: 44px targets, drag or arrow keys */}
                    {ALL_KEYS.map((key) => {
                      const m = GUIDE_META[key];
                      const v = guides[key];
                      const isX = m.axis === "x";
                      return (
                        <div
                          key={key}
                          role="slider"
                          tabIndex={0}
                          aria-label={m.label}
                          aria-orientation={isX ? "horizontal" : "vertical"}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(v * 1000) / 10}
                          aria-valuetext={valueText(key)}
                          onPointerDown={(e) => onPointerDown(key, e)}
                          onPointerMove={(e) => onPointerMove(key, e)}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                          onLostPointerCapture={() => setDragging((d) => (d === key ? null : d))}
                          onKeyDown={(e) => onKeyDown(key, e)}
                          onFocus={() => setSelected(key)}
                          className={cn(
                            "group absolute z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center rounded-full outline-hidden",
                            isX ? "cursor-ew-resize" : "cursor-ns-resize",
                            // Ink ring inside a sun outline: visible on light and dark photos
                            "focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-offset-[3px] focus-visible:outline-sun focus-visible:ring-[3px] focus-visible:ring-ink"
                          )}
                          style={{
                            left: `${(isX ? v : m.at) * 100}%`,
                            top: `${(isX ? m.at : v) * 100}%`,
                          }}
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "grid place-items-center rounded-full shadow-[0_2px_6px_rgb(13_18_51/0.45)] transition-transform duration-150 group-active:scale-110 motion-reduce:transition-none",
                              isX ? "h-8 w-5" : "h-5 w-8",
                              m.kind === "outer" ? "bg-cobalt ring-2 ring-white" : "bg-sun ring-2 ring-ink",
                              key === selected && "scale-110"
                            )}
                          >
                            <span className={cn("rounded-full", isX ? "h-3.5 w-[2px]" : "h-[2px] w-3.5", m.kind === "outer" ? "bg-white" : "bg-ink")} />
                          </span>
                        </div>
                      );
                    })}

                    {/* Magnifier, in the corner away from the active line */}
                    {showLoupe && (
                      <Loupe
                        src={src}
                        stage={stageSize}
                        guideKey={loupeKey}
                        value={guides[loupeKey]}
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Legend + nudge controls for the selected line (handy on touch screens) */}
              <div className="flex flex-col gap-4 rounded-[22px] bg-white p-4 shadow-[0_0_0_1px_var(--line)] sm:flex-row sm:items-center sm:justify-between sm:p-5">
                <div className="min-w-0">
                  <p className="text-[13px] font-bold tracking-wide text-ink-soft uppercase">Selected line</p>
                  <p className="mt-1 flex items-center gap-2 text-[17px] font-bold text-ink" aria-live="polite">
                    <span aria-hidden className={cn("inline-block size-3 shrink-0 rounded-full", sel.kind === "outer" ? "bg-cobalt" : "bg-sun ring-1 ring-ink")} />
                    {sel.label}
                  </p>
                </div>
                <div className="flex gap-2">
                  {sel.axis === "x" ? (
                    <>
                      <NudgeButton label={`Move ${sel.label.toLowerCase()} left`} onClick={() => move(selected, guides[selected] - STEP)}>
                        <ArrowLeft aria-hidden className="size-5" strokeWidth={1.75} />
                      </NudgeButton>
                      <NudgeButton label={`Move ${sel.label.toLowerCase()} right`} onClick={() => move(selected, guides[selected] + STEP)}>
                        <ArrowRight aria-hidden className="size-5" strokeWidth={1.75} />
                      </NudgeButton>
                    </>
                  ) : (
                    <>
                      <NudgeButton label={`Move ${sel.label.toLowerCase()} up`} onClick={() => move(selected, guides[selected] - STEP)}>
                        <ArrowUp aria-hidden className="size-5" strokeWidth={1.75} />
                      </NudgeButton>
                      <NudgeButton label={`Move ${sel.label.toLowerCase()} down`} onClick={() => move(selected, guides[selected] + STEP)}>
                        <ArrowDown aria-hidden className="size-5" strokeWidth={1.75} />
                      </NudgeButton>
                    </>
                  )}
                </div>
              </div>

              <ul className="grid gap-2 text-[15px] leading-snug text-ink-soft sm:grid-cols-2">
                <li className="flex items-start gap-2.5">
                  <span aria-hidden className="mt-1.5 h-[3px] w-6 shrink-0 rounded-full bg-cobalt" />
                  <span><strong className="text-ink">Blue lines:</strong> drag to the outer edges of the card.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span aria-hidden className="mt-1.5 h-[3px] w-6 shrink-0 rounded-full bg-sun ring-1 ring-ink" />
                  <span><strong className="text-ink">Yellow lines:</strong> drag to the inside edge of the border, where the printed frame or artwork starts.</span>
                </li>
              </ul>
              <p className="text-[14px] leading-relaxed text-ink-soft">
                Keyboard: Tab to a handle, then use the arrow keys to nudge it. Hold Shift for bigger steps.
              </p>

              <div className="flex flex-wrap gap-3">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => fileRef.current?.click()}>
                  <ImageUp aria-hidden className="size-4" strokeWidth={1.75} />
                  Choose a different photo
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setGuides(DEFAULT_GUIDES);
                    setSelected("outerLeft");
                  }}
                >
                  <RotateCcw aria-hidden className="size-4" strokeWidth={1.75} />
                  Reset lines
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <fieldset className="flex flex-col gap-5">
          <legend className="mb-4 max-w-[60ch] text-[16px] leading-relaxed text-ink-soft">
            Measure each border from the card&apos;s outer edge to the inside edge of the border, with a ruler or calipers. Millimetres work best, but any unit is fine as long as you use the same one for all four.
          </legend>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {(
              [
                ["left", "Left border"],
                ["right", "Right border"],
                ["top", "Top border"],
                ["bottom", "Bottom border"],
              ] as const
            ).map(([k, label]) => (
              <div key={k} className="flex flex-col gap-1.5">
                <label htmlFor={`${ids}-${k}`} className="text-[15px] font-bold text-ink">
                  {label} <span className="font-normal text-ink-soft">(mm)</span>
                </label>
                <Input
                  id={`${ids}-${k}`}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={0.05}
                  placeholder="e.g. 3.2"
                  value={mm[k]}
                  onChange={(e) => setMm((s) => ({ ...s, [k]: e.target.value }))}
                />
              </div>
            ))}
          </div>
        </fieldset>
      )}

      <Results lr={lr} tb={tb} side={side} onSide={setSide} empty={mode === "photo" ? !src : false} />
    </div>
  );
}

function NudgeButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="btn btn-outline size-11 min-h-11 px-0">
      {children}
    </button>
  );
}

function Loupe({ src, stage, guideKey, value }: { src: string; stage: { w: number; h: number }; guideKey: GuideKey; value: number }) {
  const m = GUIDE_META[guideKey];
  const isX = m.axis === "x";
  const fx = isX ? value : m.at;
  const fy = isX ? m.at : value;
  const r = LOUPE / 2;
  const cx = fx * stage.w * ZOOM;
  const cy = fy * stage.h * ZOOM;
  // Opposite corner from the handle so the finger and the loupe never meet
  const right = fx < 0.5;
  const bottom = fy < 0.5;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-20 overflow-hidden rounded-full bg-ink shadow-[0_0_0_3px_#fff,0_12px_28px_-8px_rgb(13_18_51/0.6)]"
      style={{
        width: LOUPE,
        height: LOUPE,
        left: right ? undefined : 10,
        right: right ? 10 : undefined,
        top: bottom ? undefined : 10,
        bottom: bottom ? 10 : undefined,
        backgroundImage: `url("${src}")`,
        backgroundRepeat: "no-repeat",
        backgroundSize: `${stage.w * ZOOM}px ${stage.h * ZOOM}px`,
        backgroundPosition: `${r - cx}px ${r - cy}px`,
      }}
    >
      <span
        className={cn("absolute", isX ? "inset-y-0 left-1/2 w-[2px] -translate-x-1/2" : "inset-x-0 top-1/2 h-[2px] -translate-y-1/2", m.kind === "outer" ? "bg-cobalt" : "bg-sun")}
        style={{ boxShadow: m.kind === "outer" ? "0 0 0 1px rgb(255 255 255 / 0.85)" : "0 0 0 1px rgb(13 18 51 / 0.85)" }}
      />
    </div>
  );
}

function Results({ lr, tb, side, onSide, empty }: { lr: Split; tb: Split; side: Side; onSide: (s: Side) => void; empty: boolean }) {
  const worst = lr && tb ? Math.max(lr.big, tb.big) : lr ? lr.big : tb ? tb.big : null;
  const note = worst !== null ? psaNote(worst, side) : null;
  return (
    <section aria-labelledby="centering-results" className="rounded-[22px] bg-white p-5 shadow-[0_0_0_1px_var(--line),var(--panel-shadow)] sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 id="centering-results" className="font-display text-[2rem] leading-none font-extrabold text-ink">
          Your centering
        </h2>
        <div role="group" aria-label="Which side of the card" className="inline-flex gap-1 rounded-full bg-[#E4E8F1] p-1">
          {(["front", "back"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={side === s}
              onClick={() => onSide(s)}
              className={cn(
                "min-h-11 rounded-full px-5 text-[15px] font-bold capitalize transition-colors",
                side === s ? "bg-white text-ink shadow-[0_1px_2px_rgb(13_18_51/0.12)]" : "text-ink-soft hover:text-ink"
              )}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {empty ? (
        <p className="mt-5 text-[16px] text-ink-soft">Choose a photo to see your card&apos;s centering.</p>
      ) : (
        <>
          <div className="mt-6 grid gap-6 md:grid-cols-2">
            <RatioRow title="Left / Right" aLabel="Left" bLabel="Right" s={lr} />
            <RatioRow title="Top / Bottom" aLabel="Top" bLabel="Bottom" s={tb} />
          </div>
          {note && (
            <p
              className={cn(
                "mt-6 rounded-[14px] px-4 py-3 text-[15px] leading-relaxed",
                note.tone === "good" ? "bg-success-tint text-ink" : note.tone === "mid" ? "bg-sun-tint text-ink" : "bg-[#E4E8F1] text-ink"
              )}
            >
              <strong>Compared with PSA&apos;s published wording ({side}):</strong> {note.text}
            </p>
          )}
        </>
      )}

      <p className="mt-5 text-[14px] leading-relaxed text-ink-soft">
        This is an estimate from your photo or measurements, not a grade. Photo angle, lens distortion and where you place the lines all change the result. Centering is only one part of a grade, and the grading company makes the final call.
      </p>
    </section>
  );
}

function RatioRow({ title, aLabel, bLabel, s }: { title: string; aLabel: string; bLabel: string; s: Split }) {
  return (
    <div className="rounded-[14px] bg-chalk p-4 sm:p-5">
      <p className="text-[13px] font-bold tracking-wide text-ink-soft uppercase">{title}</p>
      {s ? (
        <>
          <p className="mt-2 font-display text-[3.25rem] leading-none font-black text-ink tabular-nums">
            {s.big}/{s.small}
          </p>
          <div aria-hidden className="mt-4 flex h-3 overflow-hidden rounded-full bg-white">
            <span className="h-full bg-cobalt" style={{ width: `${s.a}%` }} />
            <span className="h-full bg-sun" style={{ width: `${s.b}%` }} />
          </div>
          <p className="mt-3 text-[15px] text-ink-soft">
            {aLabel} {s.a}% · {bLabel} {s.b}%.{" "}
            {s.even ? "Even on both sides." : `The ${(s.aWider ? aLabel : bLabel).toLowerCase()} border is wider.`}
          </p>
        </>
      ) : (
        <p className="mt-2 text-[15px] text-ink-soft">Enter both borders to see this ratio.</p>
      )}
    </div>
  );
}
