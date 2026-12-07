"use client";

import { forwardRef, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, ArrowRight, Check, ChevronRight, CircleAlert, CircleCheck, Clock, ImageOff, Info, LayoutGrid, Layers, ListChecks, LoaderCircle, LogOut,
  MapPin, PackageCheck, ScanLine, StickyNote, TriangleAlert, X,
} from "lucide-react";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { PregradeBadge, PregradeSummary } from "@/components/intake/pregrade-bits";
import { ReceiveAndPrint } from "@/components/intake/receive-and-print";
import { DONE_TARGET, pickerChips } from "@/lib/intake/step-picker";
import { DNG_BADGE_CLASSES } from "@/lib/intake/no-work";
import { deskPagePath } from "@/lib/intake/tracking/desk-codes";
import { PLACE_SEARCH_MIN_CARDS, filterPlaceCards, looksLikeScannedLink } from "@/lib/intake/tracking/card-search";
import { PlaceCardSearch } from "@/components/intake/place-card-search";
import { cardsPregradeView, pregradeBannerTitle, unmarkedPregrades } from "@/lib/intake/tracking/pregrade";
import type { TrackCardSummary, TrackSlotSummary } from "@/lib/intake/tracking/types";
import { CardPhotos, cardPhotoLabel } from "./card-photos";
import { PregradeEntry } from "./pregrade-entry";
import { placeSubtitle } from "./format";
import {
  ADD_ANYWAY_LABEL, BAGS_HERE_LABEL, CANCEL_LABEL, CARD_PAGE_LABEL, CHANGE_STEP_LABEL, CRACKED_BUTTON_LABEL, CLOSE_MATCHES_TITLE, CLOSE_STEPS_LABEL, DONE_LABEL, DONE_QUESTION,
  DONE_YES_LABEL, HAS_NOTES_LABEL, HIDE_MESSAGE_LABEL, HINTS_TITLE, NOT_CHECKED_IN_TEXT, NO_BAGS_TEXT, OPEN_DESK_LABEL, OPEN_ORDER_LABEL, PACK_AND_SHIP_LABEL,
  REFUNDED_TEXT, DNG_TEXT, DNG_PILL, dngCount, SEARCH_TRUNCATED_TEXT, SHOW_LESS_LABEL, SHOW_MORE_LABEL, TAKE_OUT_LABEL, TAP_TO_PICK, backLabel, barCardLine,
  cardDetails, cardNoteList, customerTierLine, dueLine, closeMatchesText, emptyListText, emptySpotText, emptySpotTitle, hasCardNotes, listCountText,
  listKicker, moveHints, noExactMatchText, orderLine, placeLine, rowStepLine, searchHeading, seeAllLabel, stepGroupLabel, whereText, type CardNote,
} from "./flow-text";
import { cardActions, spotRole, type CardList, type Message, type Panel } from "./scan-flow";

/**
 * What the plain Scan page draws (scan-app.tsx runs the flow, scan-flow.ts
 * decides it): the top panel (the one message), the picked card with its
 * photos, notes and buttons, a list to tap a card in, and a place with no
 * card to show. Phone first (390 px), big text, every target at least 44 px.
 */

const focusRing = "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/30";

// ─── The top panel ──────────────────────────────────────────────────────

/** A card's first photo, small, in the panel (not a button: the card view has the photos to open). */
function Thumb({ card, size = "md" }: { card: TrackCardSummary; size?: "sm" | "md" }) {
  const photo = card.photos?.[0];
  const box = size === "sm" ? "h-14 w-[42px]" : "h-24 w-[72px] sm:h-28 sm:w-[84px]";
  if (!photo) {
    return (
      <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-lg border border-dashed border-current/30 bg-white/60 ${box}`}>
        <ImageOff className="size-5 opacity-60" strokeWidth={1.75} />
      </span>
    );
  }
  return (
    <span className={`block shrink-0 overflow-hidden rounded-lg bg-white p-0.5 shadow-sm ${box}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photo.tile.src} srcSet={photo.tile.srcSet} sizes="84px" alt="" decoding="async" className="h-full w-full rounded-[6px] object-contain" />
    </span>
  );
}

const TONE: Record<Message["tone"], { box: string; Icon: typeof Info }> = {
  ok: { box: "border-green-300 bg-green-50 text-green-950", Icon: CircleCheck },
  info: { box: "border-border bg-white text-foreground", Icon: Info },
  warn: { box: "border-amber-300 bg-amber-50 text-amber-950", Icon: TriangleAlert },
  error: { box: "border-red-300 bg-red-50 text-red-950", Icon: CircleAlert },
};

/**
 * The top panel: "Ready to scan" (big on the plain page), the waiting move
 * ("Scan CLAMP 07 again to move CD-2549-03 here", big, with the card's
 * thumbnail and Cancel), a save running, the last result or problem (with
 * "Add anyway" for a full desk), or the picked card. `ship`: ship check is on
 * (it shows instead of "Ready to scan"). `read`: "Got it: …"
 * over it while a scan is looked up. Takes focus after a save (tabIndex -1),
 * so no button keeps it.
 */
export const ScanPanel = forwardRef<HTMLDivElement, {
  panel: Panel;
  big: boolean;
  listening: boolean;
  ship: boolean;
  read: ReactNode;
  onCancel: () => void;
  onHide: () => void;
  onRetry: () => void;
  onStopShip: () => void;
  shipTitle: string;
  shipSub: string;
}>(function ScanPanel({ panel, big, listening, ship, read, onCancel, onHide, onRetry, onStopShip, shipTitle, shipSub }, ref) {
  const showShip = ship && panel.kind === "ready";
  const common = "relative overflow-hidden rounded-2xl shadow-sm outline-none";
  let body: ReactNode;
  let cls: string;
  let kind: string = panel.kind;
  let tone: string | undefined;
  if (showShip) {
    kind = "ship";
    cls = "bg-cyan-700 text-white px-4 py-3";
    body = (
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xl font-black leading-tight sm:text-2xl">{shipTitle}</p>
          <p className="mt-0.5 text-sm font-semibold opacity-90">{shipSub}</p>
        </div>
        <PanelButton onClick={onStopShip} icon>Stop</PanelButton>
      </div>
    );
  } else if (panel.kind === "ready") {
    cls = `border border-border bg-white text-foreground ${big ? "px-5 py-6 sm:px-7 sm:py-8" : "px-4 py-3"}`;
    body = (
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-primary/10 text-primary ${big ? "h-14 w-14 sm:h-16 sm:w-16" : "h-9 w-9"}`}>
          <ScanLine className={big ? "h-7 w-7 sm:h-8 sm:w-8" : "h-5 w-5"} strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`font-black leading-tight ${big ? "text-3xl sm:text-4xl" : "text-xl sm:text-2xl"}`}>{panel.title}</p>
          <p className={`font-semibold text-muted-foreground ${big ? "mt-2 text-base sm:text-lg" : "mt-0.5 text-sm"}`}>{panel.sub}</p>
        </div>
      </div>
    );
  } else if (panel.kind === "pending") {
    cls = "bg-primary text-primary-foreground px-4 py-5 sm:px-6 sm:py-7";
    body = (
      <div className="flex items-start gap-4">
        <Thumb card={panel.card} />
        <div className="min-w-0 flex-1">
          <p className="text-2xl font-black leading-tight break-words sm:text-4xl">{panel.title}</p>
          <p className="mt-2 text-base font-semibold opacity-90 sm:text-lg">{panel.sub}</p>
          <div className="mt-3">
            <PanelButton onClick={onCancel} icon>{CANCEL_LABEL}</PanelButton>
          </div>
        </div>
      </div>
    );
  } else if (panel.kind === "saving") {
    cls = "border border-border bg-white text-foreground px-4 py-5 sm:px-6";
    body = (
      <div className="flex items-center gap-4">
        <Thumb card={panel.card} />
        <p className="flex min-w-0 flex-1 items-center gap-2 text-2xl font-black leading-tight break-words">
          <LoaderCircle className="size-6 shrink-0 animate-spin motion-reduce:animate-none" strokeWidth={1.75} aria-hidden="true" />
          {panel.title}
        </p>
      </div>
    );
  } else if (panel.kind === "message") {
    const m = panel.message;
    const t = TONE[m.tone];
    tone = m.tone;
    cls = `border-2 px-4 ${big ? "py-5 sm:px-6" : "py-3"} ${t.box}`;
    body = (
      <div className="flex items-start gap-3">
        {m.card ? <Thumb card={m.card} size={big ? "md" : "sm"} /> : <t.Icon className="mt-1 size-6 shrink-0" strokeWidth={1.75} aria-hidden="true" />}
        <div className="min-w-0 flex-1">
          <p className={`font-black leading-tight break-words ${big ? "text-2xl sm:text-3xl" : "text-xl"}`}>{m.title}</p>
          {m.sub && <p className="mt-1 text-base font-semibold break-words">{m.sub}</p>}
          {m.lines?.map((l) => (
            <p key={l.text} className={`mt-2 rounded-lg border px-3 py-1.5 text-base font-bold ${l.tone === "ok" ? "border-green-300 bg-white text-green-900" : "border-amber-300 bg-amber-50 text-amber-950"}`}>{l.text}</p>
          ))}
          {(m.links?.length || m.retry) ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {m.retry && (
                <button type="button" onClick={onRetry} className={`inline-flex min-h-12 items-center justify-center rounded-xl bg-amber-500 px-4 text-base font-black text-gray-950 hover:bg-amber-400 ${focusRing}`}>
                  {ADD_ANYWAY_LABEL}
                </button>
              )}
              {m.links?.map((l) => (
                <AdminLink key={l.href} href={l.href} className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-current/30 bg-white px-3 text-sm font-bold hover:bg-white/70 ${focusRing}`}>
                  {l.label}
                  <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </AdminLink>
              ))}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onHide}
          className={`-m-1.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg hover:bg-black/5 ${focusRing}`}
        >
          <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">{HIDE_MESSAGE_LABEL}</span>
        </button>
      </div>
    );
  } else {
    cls = "border border-border bg-white text-foreground px-4 py-3";
    body = (
      <div className="flex items-center gap-3">
        {/* On a phone the card's photo is right under the panel: no second copy here (room for its notes) */}
        <span className="hidden sm:contents">
          <Thumb card={panel.card} size="sm" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xl font-black leading-tight break-words sm:text-2xl">{panel.title}</p>
          <p className="mt-0.5 text-sm font-semibold text-muted-foreground">{panel.sub}</p>
        </div>
      </div>
    );
  }
  return (
    <div ref={ref} tabIndex={-1} data-scan-panel="" data-panel={kind} data-tone={tone} data-scanner={listening ? "ready" : "starting"} className={`${common} ${cls}`}>
      {body}
      {read}
    </div>
  );
});

function PanelButton({ onClick, children, icon = false }: { onClick: () => void; children: ReactNode; icon?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border border-current/40 bg-current/10 px-4 text-base font-bold hover:bg-current/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
    >
      {icon && <X className="size-4" strokeWidth={1.75} aria-hidden="true" />}
      {children}
    </button>
  );
}

// ─── Notes ──────────────────────────────────────────────────────────────

const NOTE_LOOK: Record<CardNote["kind"], string> = {
  // As the scan landing's boxes: the card's own note grey, known defects red, the order's notes amber, the staff's blue
  card: "border-border bg-secondary/50 text-foreground",
  defects: "border-red-200 bg-red-50 text-red-950",
  order: "border-amber-300 bg-amber-50 text-amber-950",
  staff: "border-sky-300 bg-sky-50 text-sky-950",
};

/**
 * One note in its labelled box; a long one folds (3 lines on a phone, so the
 * notes fit the first screen with the photo; 6 on a computer) with "Show
 * more" in its label row. Its own block formatting context (flow-root): next
 * to the photos' column on a phone it narrows, past it it takes the width.
 */
export function NoteBox({ note }: { note: CardNote }) {
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = textRef.current;
    if (!el || open || typeof ResizeObserver === "undefined") return;
    // Measured while folded (and again when the width changes): taller than its fold?
    const observer = new ResizeObserver(() => setLong(el.scrollHeight > el.clientHeight + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, note.text]);
  return (
    <div data-note={note.kind} className={`flow-root rounded-xl border-2 px-2.5 py-1.5 sm:px-3 sm:py-2.5 ${NOTE_LOOK[note.kind]}`}>
      <div className="flex min-h-3.5 items-center justify-between gap-2 sm:min-h-4">
        <p className="text-[11px] font-black uppercase leading-[14px] tracking-wider opacity-90 sm:text-xs sm:leading-4 sm:tracking-widest">{note.title}</p>
        {(long || open) && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="relative z-10 -my-[15px] -mr-1.5 inline-flex min-h-11 shrink-0 items-center rounded-lg px-1.5 text-sm font-bold underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
          >
            {open ? SHOW_LESS_LABEL : SHOW_MORE_LABEL}
          </button>
        )}
      </div>
      <p ref={textRef} className={`whitespace-pre-wrap break-words text-[15px] leading-snug sm:mt-0.5 sm:text-base sm:leading-normal ${open ? "" : "line-clamp-3 sm:line-clamp-6"}`}>{note.text}</p>
    </div>
  );
}

// ─── The picked card ────────────────────────────────────────────────────

/**
 * The picked card. On a phone the first screen holds the photos with the
 * notes beside them (a narrow photo column; a note past it takes the width),
 * then the name, details and Card ID, then whose it is, due, step (with
 * "Change step": the 8 steps) and where, then "What to do next" (the "Move
 * to …" lines). On a computer the photos on the left, the name and then the
 * notes on the right. Done (asks first) and Take out in a bar stuck to the
 * bottom. Picked without its bag's list showing (a Card ID, the one card to
 * work on): the bag and "See all N cards".
 */
export function PickedCard({
  card, from, direct, now, asking, disabled, onBack, onAskDone, onCancelDone, onDone, onTakeOut, onStep, onPregradeSaved, onCracked,
}: {
  card: TrackCardSummary;
  from: CardList | null;
  /** The list wasn't shown: "See all N cards" instead of "Back to …". */
  direct: boolean;
  now: number;
  asking: boolean;
  disabled: boolean;
  onBack: () => void;
  onAskDone: () => void;
  onCancelDone: () => void;
  onDone: () => void;
  onTakeOut: () => void;
  /** A step tapped (a stored stage name). */
  onStep: (target: string) => void;
  /** Its pre-grade was entered here ("Enter pregrade") and sent. */
  onPregradeSaved: (result: string, emailed: boolean) => void;
  /** "Cracked & waiting": into the CRACKED AND WAITING TO BE WORKED ON pile, at that step, no scan. */
  onCracked: () => void;
}) {
  const questionRef = useRef<HTMLDivElement | null>(null);
  const [steps, setSteps] = useState(false);
  // The question takes focus, never "Mark done": a broken scan's Enter can't answer it
  useEffect(() => {
    if (asking) questionRef.current?.focus({ preventScroll: true });
  }, [asking]);
  const due = dueLine(card.dueDate);
  const details = cardDetails(card);
  const notes = cardNoteList(card);
  const actions = cardActions(card);
  const hints = moveHints(card);
  const bagSource = from?.source === "bag" || from?.source === "order" ? from.source : null;
  const several = !!from && from.cards.length > 1;
  const label = cardPhotoLabel(card);
  return (
    <section data-screen="card" data-picked-card={card.id} aria-label={label} className="flex flex-col gap-3">
      {several && from && !direct && (
        <button type="button" onClick={onBack} className={`inline-flex min-h-11 items-center gap-1.5 self-start rounded-full px-2 text-base font-bold text-primary hover:bg-primary/10 ${focusRing}`}>
          <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden="true" />
          {backLabel(from.source, from.title)}
        </button>
      )}
      {direct && bagSource && from && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
          <div className="min-w-0">
            <p className="text-sm font-bold text-muted-foreground">
              {listKicker(from.source)} <span className="font-mono">{from.title}</span>{from.customer ? ` · ${from.customer}` : ""}
            </p>
            <p className="text-sm text-muted-foreground">{listCountText(from.done, from.total, dngCount(from.cards))}</p>
          </div>
          {several && (
            <button type="button" onClick={onBack} className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-white px-3 text-sm font-bold text-primary hover:border-primary/40 ${focusRing}`}>
              <ListChecks className="size-4" strokeWidth={1.75} aria-hidden="true" />
              {seeAllLabel(bagSource, from.title, from.cards.length)}
            </button>
          )}
        </div>
      )}
      {/* The bag's or order's pre-grades, as its list says them (the list wasn't shown: the one card was picked at once) */}
      {direct && bagSource && from && <PregradeSummary view={cardsPregradeView(from.cards)} className="px-1" />}
      <article className="rounded-2xl border border-border bg-white p-3 sm:p-4">
        {/* Phone: a float, so the notes sit beside the photos and a note past them takes the width (flow-root
            holds the float); computer: a grid, the photos on the left, the name over the notes on the right */}
        <div className="flow-root sm:grid sm:grid-cols-2 sm:grid-rows-[auto_1fr] sm:gap-x-4 sm:gap-y-3">
          <div className={`sm:col-start-1 sm:row-span-2 sm:row-start-1 ${notes.length ? "float-left mr-3 mb-2 w-24 sm:float-none sm:m-0 sm:w-auto" : ""}`}>
            <CardPhotos photos={card.photos} label={label} size={notes.length ? "side" : "large"} />
          </div>
          {notes.length > 0 && (
            <div className="space-y-1 sm:col-start-2 sm:row-start-2 sm:space-y-2">
              {notes.map((n) => <NoteBox key={n.kind} note={n} />)}
            </div>
          )}
          <div className={`clear-both min-w-0 sm:col-start-2 sm:row-start-1 sm:pt-0 ${notes.length ? "pt-2" : "pt-4"}`}>
            <p className="text-2xl font-black leading-tight text-foreground break-words sm:text-3xl">{card.name?.trim() || "No card name"}</p>
            {details && <p className="mt-0.5 text-base text-muted-foreground break-words">{details}</p>}
            <p className="mt-1.5 flex flex-wrap items-center gap-2">
              <span className="rounded-lg bg-secondary px-2 py-0.5 font-mono text-lg font-black text-foreground">{card.code ?? "No Card ID"}</span>
              <Badges card={card} big />
            </p>
            {/* No pre-grade marked on this card, but its order paid for some not marked on any card (an older order) */}
            {!card.pregrade && card.orderPregrade && unmarkedPregrades(card.orderPregrade) > 0 && !(direct && bagSource && from) && (
              <p data-pregrade-order className="mt-2 rounded-lg border-2 border-amber-500 bg-amber-50 px-3 py-1.5 text-sm font-bold text-amber-950 break-words">
                {pregradeBannerTitle(card.orderPregrade.owed)}
              </p>
            )}
            {/* Its pre-grade, entered right here (owner, Dec 4 2026) */}
            <PregradeEntry card={card} onSaved={onPregradeSaved} />
          </div>
        </div>
        <ul className="mt-3 flex flex-col gap-1 border-t border-border pt-3 text-base text-foreground">
          <li className="font-semibold break-words">{orderLine(card)}</li>
          <li className={due.late ? "flex items-center gap-1.5 font-bold text-red-700" : undefined}>
            {due.late && <TriangleAlert className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />}
            {due.text}
          </li>
          <li className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
            <span>
              Step: <span data-card-step className={`font-bold ${card.done ? "text-green-700" : ""}`}>{card.stageLabel}</span>
            </span>
            {actions.step && (
              <button
                type="button"
                onClick={() => setSteps((o) => !o)}
                aria-expanded={steps}
                className={`inline-flex min-h-11 items-center rounded-full border border-border bg-white px-3 text-sm font-bold text-primary hover:border-primary/40 ${focusRing}`}
              >
                {steps ? CLOSE_STEPS_LABEL : CHANGE_STEP_LABEL}
              </button>
            )}
          </li>
          {actions.step && steps && (
            <li>
              <StepChips card={card} disabled={disabled} onStep={(target) => { setSteps(false); onStep(target); }} />
            </li>
          )}
          <li className="flex items-center gap-1.5 font-semibold">
            <Clock className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            {whereText(card, now)}
          </li>
        </ul>
        {hints.length > 0 && (
          <div data-move-hints className="mt-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2.5">
            <p className="text-xs font-black uppercase tracking-wider text-primary">{HINTS_TITLE}</p>
            <ul className="mt-1 flex flex-col gap-1 text-base text-foreground">
              {hints.map((h) => (
                <li key={h} className="flex items-start gap-2">
                  <ArrowRight className="mt-1 size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                  <span className="min-w-0 break-words">{h}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {card.refunded && <p className="mt-2 text-sm font-semibold text-muted-foreground">{REFUNDED_TEXT}</p>}
        {/* DO NOT WORK / DNG: the restorer is told, in red, that it isn't worked on (no step, no Done, no spot) */}
        {card.dng && !card.refunded && <p data-dng-note className="mt-2 rounded-xl border-2 border-red-700 bg-red-50 px-3 py-2 text-base font-bold text-red-800">{DNG_TEXT}</p>}
        <AdminLink href={card.cardUrl} className={`mt-2 inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-bold text-primary underline-offset-2 hover:underline ${focusRing}`}>
          {CARD_PAGE_LABEL}
          <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </AdminLink>
      </article>

      {(actions.done || actions.takeout || actions.cracked) && (
        <div
          role="group"
          aria-label={`What to do with ${label}`}
          className="sticky bottom-0 z-20 -mx-4 border-t border-border bg-white/95 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.25)] backdrop-blur sm:-mx-6 sm:px-6 sm:pt-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:bottom-4 lg:mx-0 lg:rounded-2xl lg:border lg:px-4 lg:pb-3"
        >
          {/* Slimmer on a phone (48 px buttons), so the photo and its notes fit the first screen above it */}
          <div className="flex flex-col gap-1.5 sm:gap-2">
            {/* On a phone the card can sit under this bar: say which card the buttons act on */}
            <p className="truncate text-sm text-foreground lg:hidden">{barCardLine(card)}</p>
            {asking ? (
              <div ref={questionRef} tabIndex={-1} role="group" aria-labelledby="scan-done-question" className="flex flex-col gap-2 outline-none">
                <p id="scan-done-question" className="text-lg font-bold text-foreground">{DONE_QUESTION}</p>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={onDone} disabled={disabled} className={`inline-flex min-h-12 sm:min-h-14 items-center justify-center gap-2 rounded-2xl bg-green-700 px-3 text-lg font-black text-white hover:bg-green-800 disabled:opacity-50 ${focusRing}`}>
                    <PackageCheck className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    {DONE_YES_LABEL}
                  </button>
                  <button type="button" onClick={onCancelDone} className={`inline-flex min-h-12 sm:min-h-14 items-center justify-center rounded-2xl border border-border bg-white px-3 text-lg font-bold text-foreground ${focusRing}`}>
                    {CANCEL_LABEL}
                  </button>
                </div>
              </div>
            ) : (
              <>
              {/* Owner, Dec 6 2026: put a cracked card in the CRACKED AND WAITING pile (and at that step) by hand */}
              {actions.cracked && (
                <button
                  type="button"
                  data-cracked-button
                  onClick={onCracked}
                  disabled={disabled}
                  className={`inline-flex min-h-12 sm:min-h-14 items-center justify-center gap-2 rounded-2xl bg-amber-400 px-3 text-lg font-black text-amber-950 hover:bg-amber-500 disabled:opacity-50 ${focusRing}`}
                >
                  <Layers className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  {CRACKED_BUTTON_LABEL}
                </button>
              )}
              {(actions.done || actions.takeout) && <div className={`grid gap-2 ${actions.done && actions.takeout ? "grid-cols-2" : "grid-cols-1"}`}>
                {actions.done && (
                  <button type="button" onClick={onAskDone} disabled={disabled} className={`inline-flex min-h-12 sm:min-h-14 items-center justify-center gap-2 rounded-2xl bg-green-700 px-3 text-lg font-black text-white hover:bg-green-800 disabled:opacity-50 ${focusRing}`}>
                    <PackageCheck className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    {DONE_LABEL}
                  </button>
                )}
                {actions.takeout && (
                  <button type="button" onClick={onTakeOut} disabled={disabled} className={`inline-flex min-h-12 sm:min-h-14 items-center justify-center gap-2 rounded-2xl border-2 border-border bg-white px-3 text-lg font-black text-foreground hover:border-primary/50 disabled:opacity-50 ${focusRing}`}>
                    <LogOut className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    {TAKE_OUT_LABEL}
                  </button>
                )}
              </div>}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The 8 steps for the picked card (the website's step buttons; Done is the
 * bar's button): its step pressed, one tap sets another (the card stays where
 * it is). Big targets, two across on a phone.
 */
function StepChips({ card, disabled, onStep }: { card: TrackCardSummary; disabled: boolean; onStep: (target: string) => void }) {
  const chips = pickerChips([{ id: card.id, current: card.stage, completed: card.done }]).filter((c) => c.target !== DONE_TARGET);
  return (
    <div role="group" aria-label={stepGroupLabel(card)} className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {chips.map((c) => (
        <button
          key={c.target}
          type="button"
          onClick={() => onStep(c.target)}
          aria-pressed={c.current}
          disabled={disabled || c.current}
          className={`flex min-h-12 items-center gap-2 rounded-xl border-2 px-3 text-left text-sm font-bold leading-tight transition-colors disabled:cursor-default ${
            c.current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white text-foreground hover:border-primary/50"
          } ${!c.current && disabled ? "opacity-50" : ""} ${focusRing}`}
        >
          <span aria-hidden="true" className={`w-4 shrink-0 text-center text-xs font-black tabular-nums ${c.current ? "text-primary-foreground/85" : "text-muted-foreground"}`}>{c.number}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{c.label}</span>
        </button>
      ))}
    </div>
  );
}

/** `big`: the picked card (its PREGRADE badge larger). */
function Badges({ card, big = false }: { card: TrackCardSummary; big?: boolean }) {
  return (
    <>
      {/* Pre-grade first: "PREGRADE" (still to do, strong amber) or "Pregrade done · 9" */}
      <PregradeBadge pregrade={card.pregrade} size={big ? "lg" : "md"} />
      {card.done && (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-800">
          <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          Done
        </span>
      )}
      {card.refunded && <span className="rounded-full bg-gray-900 px-2 py-0.5 text-xs font-bold text-white">Refunded</span>}
      {card.dng && !card.refunded && <span data-dng-badge className={`rounded-full border px-2 py-0.5 text-xs font-black ${DNG_BADGE_CLASSES}`}>{DNG_PILL}</span>}
      {card.awaiting && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">Not arrived</span>}
    </>
  );
}

// ─── A list to pick from ────────────────────────────────────────────────

/**
 * One card of a list: a big button that picks it, its photos under it. In a
 * bag's or order's list (`kind` "bag") it says where the card is and its
 * step ("In HUMIDITY PRESS 03 · Step: Humidity Press"); refunded, DO NOT
 * WORK / DNG and not-arrived cards are greyed (still a tap: the card says why nothing
 * moves); a search says whose it is and where; a desk's whose it is.
 */
function CardPickItem({ card, kind, now, onPick }: { card: TrackCardSummary; kind: "bag" | "search" | "place"; now: number; onPick: (card: TrackCardSummary) => void }) {
  const grey = kind === "bag" && (card.refunded || !!card.dng || !card.received || card.awaiting);
  const step = kind === "bag" ? rowStepLine(card) : null;
  return (
    <li data-card-row={card.code ?? card.id} className={`overflow-hidden rounded-2xl border ${grey ? "border-dashed border-border bg-secondary/40 opacity-70" : card.done && kind === "bag" ? "border-green-200 bg-white" : "border-border bg-white"}`}>
      <button
        type="button"
        data-pick-card={card.id}
        onClick={() => onPick(card)}
        className={`flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-primary/5 active:bg-primary/10 ${focusRing}`}
      >
        <span className="min-w-0 flex-1">
          <span className="sr-only">Pick </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-lg font-black text-foreground">{card.code ?? "No Card ID"}</span>
            {hasCardNotes(card) && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                <StickyNote className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {HAS_NOTES_LABEL}
              </span>
            )}
            <Badges card={card} />
          </span>
          <span className="block text-base font-bold text-foreground break-words">{card.name?.trim() || "No card name"}</span>
          {kind === "bag" ? (
            <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5">
              <MapPin className={`size-4 shrink-0 ${card.done && !grey ? "text-green-700" : "text-muted-foreground"}`} strokeWidth={1.75} aria-hidden="true" />
              <span data-card-place className={`text-base font-bold ${card.done && !grey ? "text-green-800" : "text-foreground"}`}>{placeLine(card)}</span>
              {step && <span className="text-sm text-muted-foreground">· {step}</span>}
            </span>
          ) : (
            <span className="block text-sm text-muted-foreground">{customerTierLine(card)} · {dueLine(card.dueDate).text}</span>
          )}
          {kind === "search" && <span className="block text-sm font-semibold text-foreground">{card.received || card.refunded ? whereText(card, now) : NOT_CHECKED_IN_TEXT}</span>}
        </span>
        <ChevronRight className="size-6 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <div className="px-4 pb-3">
        <CardPhotos photos={card.photos} label={cardPhotoLabel(card)} />
      </div>
    </li>
  );
}

/**
 * Every card of a bag or order (an order's by bag, its cards not received yet
 * last), a desk's cards, a holder's (2+), a search: one big button per card.
 * An order still Awaiting Cards: "Cards arrived: receive and print bag label"
 * (one tap receives the order and prints its bag labels; `onReceived` then
 * reads the order again) and a small "Open the order" (its scan landing).
 * A place with 2+ cards (the Cracked pile, a desk) has a search box over
 * its cards: the list narrows as staff type, Enter picks the only match,
 * and a label scanned into the box that isn't one of them goes to `onScan`
 * as any scan would.
 */
export function CardListView({ list, now, onPick, onReceived, onScan }: {
  list: CardList;
  now: number;
  onPick: (card: TrackCardSummary) => void;
  /** The order was received (or its labels printed) through the receive button. */
  onReceived?: (orderNumber: string) => void;
  /** A label scanned into the search box that matches none of the cards (a holder's sign, a card elsewhere). */
  onScan?: (text: string) => void;
}) {
  const role = list.source;
  const bagList = role === "bag" || role === "order";
  const kind = bagList ? "bag" : role === "search" ? "search" : "place";
  // The box's text belongs to the place it was typed for: another place's list starts empty
  const [search, setSearch] = useState({ code: list.code, text: "" });
  const searchable = kind === "place" && list.cards.length >= PLACE_SEARCH_MIN_CARDS;
  const query = searchable && search.code === list.code ? search.text : "";
  const cards = query ? filterPlaceCards(list.cards, query, cardSearchFields) : list.cards;
  const groups = list.groups && query
    ? list.groups.map((g) => ({ ...g, cards: filterPlaceCards(g.cards, query, cardSearchFields) })).filter((g) => g.cards.length > 0)
    : list.groups;
  function onSearchEnter() {
    if (query.trim() && cards.length === 1) onPick(cards[0]);
    else if (onScan && looksLikeScannedLink(query)) {
      setSearch({ code: list.code, text: "" });
      onScan(query.trim());
    }
  }
  const close = role === "search" ? list.close ?? [] : [];
  const bigTitle = role !== "search" ? list.title : list.cards.length ? searchHeading(list.title, list.cards.length, !!list.truncated) : `“${list.title}”`;
  const bagDue = role === "bag" && list.dueDate ? dueLine(list.dueDate) : null;
  return (
    <section data-screen="list" aria-labelledby="scan-list-title" className="flex flex-col gap-3">
      <div className="rounded-2xl border border-border bg-white px-4 py-3">
        <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{listKicker(role)}</p>
        <h2 id="scan-list-title" className={`font-black leading-tight text-foreground break-words ${role === "bag" || role === "order" ? "font-mono text-3xl" : role === "search" ? "text-2xl" : "text-3xl uppercase sm:text-4xl"}`}>
          {bigTitle}
        </h2>
        {list.customer && <p className="text-lg font-black text-foreground">{list.customer}</p>}
        {bagList && (
          <p className="text-sm font-semibold text-muted-foreground">
            {listCountText(list.done, list.total, dngCount(list.cards))}
            {bagDue && <span className={bagDue.late ? "text-red-700" : undefined}> · {bagDue.text}</span>}
          </p>
        )}
        {/* "2 cards need a pregrade", and an older order's "This order paid for 3 pre-grades: check which cards." */}
        {bagList && <PregradeSummary view={cardsPregradeView(list.cards)} className="mt-2" />}
        {list.awaiting && (
          <div data-receive-order className="mt-3 flex flex-col gap-1">
            {/* Kept while the list is read again after the tap: its panel says what happened and has the Print button */}
            <ReceiveAndPrint
              key={list.awaiting.orderId}
              orderId={list.awaiting.orderId}
              orderNumber={list.awaiting.orderNumber}
              status={list.awaiting.status}
              paymentStatus={list.awaiting.paymentStatus}
              size="lg"
              tone="primary"
              onDone={() => onReceived?.(list.awaiting!.orderNumber)}
            />
            <AdminLink href={list.awaiting.href} data-open-order className={`inline-flex min-h-11 items-center gap-1 self-start rounded-lg px-1 text-sm font-bold text-primary underline-offset-2 hover:underline ${focusRing}`}>
              {OPEN_ORDER_LABEL}
              <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </AdminLink>
          </div>
        )}
        {role === "desk" && (
          <AdminLink href={deskPagePath(list.code)} className={`mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-white px-4 text-sm font-bold hover:border-primary/40 ${focusRing}`}>
            <LayoutGrid className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {OPEN_DESK_LABEL}
          </AdminLink>
        )}
        {list.packHref && (
          <AdminLink href={list.packHref} className={`mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 ${focusRing}`}>
            <PackageCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {PACK_AND_SHIP_LABEL}
          </AdminLink>
        )}
      </div>
      {searchable && (
        <PlaceCardSearch
          value={query}
          onChange={(text) => setSearch({ code: list.code, text })}
          onEnter={onSearchEnter}
          label={`Search the cards in ${list.title}`}
          shown={cards.length}
          total={list.cards.length}
        />
      )}
      {list.cards.length > 0 ? (
        cards.length > 0 && <>
          <p className="px-1 text-base font-bold text-foreground">{TAP_TO_PICK}</p>
          {groups ? (
            groups.map((g) => {
              const due = g.dueDate ? dueLine(g.dueDate) : null;
              const live = g.cards.filter((c) => !c.refunded && !c.dng);
              return (
                <section key={g.key} data-card-group={g.key} aria-labelledby={`scan-group-${g.key}`} className="flex flex-col gap-2">
                  <div className="px-1 pt-1">
                    <h3 id={`scan-group-${g.key}`} className="text-lg font-black leading-tight text-foreground break-words">{g.title}</h3>
                    <p className="text-sm text-muted-foreground">
                      {listCountText(live.filter((c) => c.done).length, live.length, dngCount(g.cards))}
                      {due && <span className={due.late ? "text-red-700" : undefined}> · {due.text}</span>}
                    </p>
                  </div>
                  <ul className="flex flex-col gap-3">
                    {g.cards.map((card) => <CardPickItem key={card.id} card={card} kind={kind} now={now} onPick={onPick} />)}
                  </ul>
                </section>
              );
            })
          ) : (
            <ul className="flex flex-col gap-3">
              {cards.map((card) => <CardPickItem key={card.id} card={card} kind={kind} now={now} onPick={onPick} />)}
            </ul>
          )}
        </>
      ) : (
        <p className="rounded-2xl border-2 border-dashed border-border bg-white px-4 py-4 text-lg font-bold text-foreground">
          {close.length ? noExactMatchText(list.title) : emptyListText(role, list.title)}
        </p>
      )}
      {list.truncated && <p className="px-1 text-sm text-muted-foreground">{SEARCH_TRUNCATED_TEXT}</p>}
      {close.length > 0 && (
        <section aria-labelledby="scan-close-title" data-close-matches className="mt-2 flex flex-col gap-3">
          <div className="px-1">
            <h3 id="scan-close-title" className="text-xl font-black text-foreground">{CLOSE_MATCHES_TITLE}</h3>
            <p className="text-sm text-muted-foreground">{closeMatchesText(list.title)}</p>
          </div>
          <ul className="flex flex-col gap-3">
            {close.map((card) => <CardPickItem key={card.id} card={card} kind="search" now={now} onPick={onPick} />)}
          </ul>
        </section>
      )}
    </section>
  );
}

/** What a place's search box looks through (lib/intake/tracking/card-search.ts). */
function cardSearchFields(card: TrackCardSummary) {
  return [card.code, card.name, card.set, card.year, card.number, card.tierName, card.customer, card.orderNumber, card.bagCode];
}

// ─── A place with no card to show ───────────────────────────────────────

/** An empty holder or desk ("CLAMP 07 · empty"), or a place that holds bags (its bags, each opens like a scan). */
export function PlaceView({ place, onOpenBag }: { place: TrackSlotSummary; onOpenBag: (code: string) => void }) {
  const role = spotRole(place);
  if (role === "holder" || role === "desk") {
    return (
      <section data-screen="place" aria-labelledby="scan-place-title" className="rounded-2xl border-2 border-dashed border-border bg-white px-4 py-4">
        <h2 id="scan-place-title" className="text-4xl font-black uppercase leading-none tracking-tight text-foreground break-words sm:text-5xl">{emptySpotTitle(place.name)}</h2>
        <p className="mt-2 text-base font-semibold text-muted-foreground">{placeSubtitle(place)}</p>
        <p className="mt-3 text-lg font-bold text-foreground">{emptySpotText(place.name)}</p>
        {role === "desk" && (
          <AdminLink href={deskPagePath(place.code)} className={`mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-white px-4 text-sm font-bold hover:border-primary/40 ${focusRing}`}>
            <LayoutGrid className="size-4" strokeWidth={1.75} aria-hidden="true" />
            {OPEN_DESK_LABEL}
          </AdminLink>
        )}
      </section>
    );
  }
  return (
    <section data-screen="place" aria-labelledby="scan-place-title" className="rounded-2xl border border-border bg-white px-4 py-4">
      <h2 id="scan-place-title" className="text-4xl font-black uppercase leading-none tracking-tight text-foreground break-words sm:text-5xl">{place.name}</h2>
      <p className="mt-2 text-base font-semibold text-muted-foreground">{placeSubtitle(place)}</p>
      {place.bags.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-base">
          <span className="font-bold">{BAGS_HERE_LABEL}</span>
          {place.bags.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => onOpenBag(b.code)}
              className={`min-h-11 rounded-xl border border-border bg-white px-3 font-mono font-bold hover:border-primary/40 ${focusRing}`}
            >
              {b.code}
            </button>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-base text-muted-foreground">{NO_BAGS_TEXT}</p>
      )}
    </section>
  );
}
