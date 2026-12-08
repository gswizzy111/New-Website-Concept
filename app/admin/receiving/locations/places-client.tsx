"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LayoutGrid, Pencil, Plus, Power, ScanLine } from "lucide-react";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { deskPagePath } from "@/lib/intake/tracking/desk-codes";
import { locationCodeCandidates } from "@/lib/intake/tracking/places";
import { CLAMP_SET_KEY, CLAMP_SET_STATIONS, capacityText, isClampSetStation } from "@/lib/intake/tracking/stations";
import { LazyPrintButton } from "../shelf/_components/print-buttons";
import { KIND_NAMES, placeLabelsUrl, scanHref, serialText, stepText, type PlaceKind, type StationType } from "../shelf/_lib/places";
import { prepareShelfSlots } from "./actions";

/**
 * The Places page's client parts: slot tiles (who's in the slot, its label,
 * rename, turn off), place rows (desks, shelf slots, Done, Shipping, other),
 * the "Add slots", "Add a desk" and "Add a place" forms, and the label prints
 * (a station's serial range, the next 10 business days' shelf signs). Writes
 * go through /api/admin/track/locations (POST, PATCH); the page re-renders
 * after each. No capacity setting: every slot, and every other place but a
 * desk, holds one card (owner, Nov 26 2026).
 */

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const quiet = `min-h-11 px-3 rounded-lg border border-border bg-white text-sm font-bold text-foreground hover:border-primary/40 inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${focusRing}`;
/** A desk's "Open desk" link: the quiet button in the brand colour. */
const deskLink = quiet.replace("border-border", "border-primary/40").replace("text-foreground", "text-primary");
const field = "h-11 px-3 rounded-lg border border-border bg-white text-base sm:text-sm font-semibold text-foreground w-full normal-case tracking-normal";
const caption = "flex flex-col gap-1 text-xs font-bold uppercase tracking-widest text-muted-foreground";

async function send(method: "POST" | "PATCH", body: Record<string, unknown>): Promise<{ error: string } | { data: unknown }> {
  const res = await fetch("/api/admin/track/locations", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res) return { error: "Network error. Check the connection and try again." };
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { data };
  return { error: typeof data?.error === "string" ? data.error : `Couldn't save (${res.status}).` };
}

/** Rename and turn off/on, shared by slot tiles and place rows. */
function usePlaceEdits(place: { id: string; name: string; cardCount: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function rename(next: string): Promise<boolean> {
    const name = next.trim();
    if (!name) {
      setError("A place needs a name.");
      return false;
    }
    if (name === place.name) return true;
    setBusy(true);
    setError("");
    const r = await send("PATCH", { id: place.id, name });
    setBusy(false);
    if ("error" in r) {
      setError(r.error);
      return false;
    }
    router.refresh();
    return true;
  }

  async function setActive(active: boolean) {
    if (!active) {
      const here = place.cardCount
        ? ` ${place.cardCount} card${place.cardCount === 1 ? " is" : "s are"} in it now and stay${place.cardCount === 1 ? "s" : ""} listed there until moved.`
        : "";
      if (!confirm(`Turn off ${place.name}? It leaves the lists and its QR can't be used for moves. You can turn it back on.${here}`)) return;
    }
    setBusy(true);
    setError("");
    const r = await send("PATCH", { id: place.id, active });
    setBusy(false);
    if ("error" in r) setError(r.error);
    else router.refresh();
  }

  return { busy, error, rename, setActive };
}

function RenameForm({ id, name, busy, onSave, onCancel }: { id: string; name: string; busy: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(name);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(value); }} className="flex flex-wrap items-center gap-2">
      <label htmlFor={`name-${id}`} className="sr-only">New name for {name}</label>
      <input
        id={`name-${id}`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={60}
        autoFocus
        className="h-11 min-w-0 flex-1 basis-40 px-3 rounded-lg border border-border bg-white text-base sm:text-sm font-semibold"
      />
      <button type="submit" disabled={busy} className={`min-h-11 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-bold disabled:opacity-50 ${focusRing}`}>
        {busy ? "Saving…" : "Save"}
      </button>
      <button type="button" onClick={onCancel} className={quiet}>Cancel</button>
    </form>
  );
}

// ── Slots ──────────────────────────────────────────────────────────────────

export type SlotCard = { id: string; code: string | null; name: string; customer: string | null; dueText: string | null; note: string | null };

export type SlotTileData = {
  id: string;
  code: string;
  name: string;
  active: boolean;
  capacity: number | null;
  cards: SlotCard[];
};

/** One serial-numbered slot: who's in it (or Empty), its label, rename and turn off. */
export function SlotTile({ slot }: { slot: SlotTileData }) {
  const { busy, error, rename, setActive } = usePlaceEdits({ id: slot.id, name: slot.name, cardCount: slot.cards.length });
  const [managing, setManaging] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const n = slot.cards.length;
  const over = slot.capacity != null && n > slot.capacity;
  const tone = over ? "border-amber-400 bg-amber-50" : n ? "border-primary/40 bg-primary/5" : "border-dashed border-border bg-white";

  return (
    <li className={`min-w-0 rounded-xl border p-3 flex flex-col gap-2 ${tone} ${slot.active ? "" : "opacity-70"}`}>
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-heading font-black text-xl leading-none text-foreground [overflow-wrap:anywhere]">{slot.name}</p>
        {(slot.capacity == null ? n > 0 : slot.capacity > 1 || over) && (
          <span className={`shrink-0 text-xs font-black tabular-nums ${over ? "text-amber-800" : "text-muted-foreground"}`}>
            {slot.capacity == null ? n : `${n}/${slot.capacity}`}
          </span>
        )}
      </div>
      {n === 0 ? (
        <p className="text-sm text-muted-foreground">Empty</p>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={`In ${slot.name}`}>
          {slot.cards.slice(0, 3).map((c) => (
            <li key={c.id} className="min-w-0 text-sm leading-snug">
              <AdminLink href={`/admin/receiving/card/${c.id}`} className={`font-semibold text-foreground hover:text-primary hover:underline [overflow-wrap:anywhere] rounded ${focusRing}`}>
                {c.name}
              </AdminLink>
              {c.code && <span className="font-mono text-xs font-semibold text-muted-foreground whitespace-nowrap"> · {c.code}</span>}
              {(c.customer || c.dueText) && (
                <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{[c.customer, c.dueText].filter(Boolean).join(" · ")}</span>
              )}
              {c.note && <span className="block text-xs font-bold text-amber-800">{c.note}: take it out</span>}
            </li>
          ))}
          {n > 3 && <li className="text-xs font-bold text-muted-foreground">and {n - 3} more</li>}
        </ul>
      )}
      {over && (
        <p className="text-xs font-bold text-amber-800">
          {slot.capacity === 1 ? "Holds 1 card: take the others out" : `Over capacity (${slot.capacity})`}
        </p>
      )}

      {renaming ? (
        <RenameForm id={slot.id} name={slot.name} busy={busy} onSave={async (v) => { if (await rename(v)) setRenaming(false); }} onCancel={() => setRenaming(false)} />
      ) : (
        <div className="mt-auto flex flex-wrap gap-1.5">
          {slot.active && (
            <LazyPrintButton
              url={placeLabelsUrl({ ids: [slot.id] })}
              fileName={`${slot.code}-label.pdf`}
              prepareLabel="Label"
              printLabel={() => "Print"}
              compact
              ariaLabel={`Print the ${slot.name} label`}
            />
          )}
          <button type="button" onClick={() => setManaging((m) => !m)} aria-expanded={managing} className={`${quiet} px-2.5`} aria-label={`More for ${slot.name}`}>
            {managing ? "Close" : "More"}
          </button>
          {managing && (
            <>
              {slot.active && (
                <AdminLink href={scanHref(slot.code)} className={`${quiet} px-2.5`}>
                  <ScanLine aria-hidden className="size-4" strokeWidth={1.75} />
                  Scan
                </AdminLink>
              )}
              <button type="button" onClick={() => setRenaming(true)} disabled={busy} className={`${quiet} px-2.5`}>
                <Pencil aria-hidden className="size-4" strokeWidth={1.75} />
                Rename
              </button>
              <button type="button" onClick={() => setActive(!slot.active)} disabled={busy} className={`${quiet} px-2.5`}>
                <Power aria-hidden className="size-4" strokeWidth={1.75} />
                {slot.active ? "Turn off" : "Turn on"}
              </button>
            </>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-xs font-semibold text-red-600">{error}</p>}
    </li>
  );
}

/**
 * A station type's labels for a serial range ("Clamps 01-20"), one label per
 * slot; slots without serial numbers print all together by id.
 */
export function StationRangePrint({ station, name, min, max, ids, serials = [] }: { station: string; name: string; min: number | null; max: number | null; ids: string[]; serials?: number[] }) {
  if (min == null || max == null) {
    return (
      <LazyPrintButton
        url={placeLabelsUrl({ ids })}
        fileName={`${station}-labels.pdf`}
        prepareLabel={`Labels (${ids.length})`}
        printLabel={() => `Print ${ids.length} ${name} label${ids.length === 1 ? "" : "s"}`}
      />
    );
  }
  return <SerialRangePrint station={station} name={name} min={min} max={max} serials={serials} />;
}

function SerialRangePrint({ station, name, min, max, serials }: { station: string; name: string; min: number; max: number; serials: number[] }) {
  const [from, setFrom] = useState(min);
  const [to, setTo] = useState(max);
  const lo = Math.max(min, Math.min(from, to));
  const hi = Math.min(max, Math.max(from, to));
  const url = placeLabelsUrl({ station, from: lo, to: hi });
  // The route prints the slots that exist in the range (numbers can have gaps)
  const count = serials.length ? serials.filter((s) => s >= lo && s <= hi).length : hi - lo + 1;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className={`${caption} w-20`}>
        From
        <input type="number" inputMode="numeric" min={min} max={max} value={from} onChange={(e) => setFrom(Number(e.target.value) || min)} className={field} />
      </label>
      <label className={`${caption} w-20`}>
        To
        <input type="number" inputMode="numeric" min={min} max={max} value={to} onChange={(e) => setTo(Number(e.target.value) || max)} className={field} />
      </label>
      <LazyPrintButton
        key={url}
        url={url}
        fileName={`${station}-${serialText(lo)}-${serialText(hi)}-labels.pdf`}
        prepareLabel={count === 1 ? `Label ${serialText(lo)}` : `Labels ${serialText(lo)}–${serialText(hi)}`}
        printLabel={() => `Print ${count} ${name} label${count === 1 ? "" : "s"}`}
      />
    </div>
  );
}

/** At most this many sets' labels print as one batch in clamp order (a longer list of ids would make too long an address). */
const SET_LABELS_IN_ORDER = 30;

/**
 * "Add slots": a station type and how many; they get the next serial numbers
 * (CLAMP 13, 14...). The first choice, "Clamp set", adds a Clamp, a Humidity
 * Press and a Drying slot with each same new number (one physical clamp
 * carries all three labels), after the highest number any of the three has,
 * so the three stay matched (owner, Dec 8 2026).
 */
export function AddSlotsForm({ types, nextSerial }: { types: readonly StationType[]; nextSerial: Record<string, number> }) {
  const router = useRouter();
  const [station, setStation] = useState<string>(CLAMP_SET_KEY);
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string; labels?: { url: string; n: number; name: string }[] } | null>(null);
  const isSet = station === CLAMP_SET_KEY;
  const setTypes = CLAMP_SET_STATIONS.map((k) => types.find((t) => t.key === k)).filter((t): t is StationType => !!t);
  const type = types.find((t) => t.key === station);
  const first = isSet ? Math.max(1, ...CLAMP_SET_STATIONS.map((k) => nextSerial[k] ?? 1)) : nextSerial[station] ?? 1;
  const n = Math.min(99, Math.max(1, Math.floor(count) || 1));
  const upper = (type?.name ?? station).toUpperCase();
  const setNames = setTypes.map((t) => t.name.toUpperCase());
  const setList = `${setNames.slice(0, -1).join(", ")} and ${setNames[setNames.length - 1]}`;

  async function addSets() {
    setBusy(true);
    setMessage(null);
    const r = await send("POST", { set: CLAMP_SET_KEY, count: n });
    setBusy(false);
    if ("error" in r) return setMessage({ ok: false, text: r.error });
    const d = r.data as { created?: { id?: unknown; station?: unknown }[]; skipped?: unknown[]; from?: number; to?: number } | null;
    const created = Array.isArray(d?.created) ? d.created : [];
    const ids = created.map((x) => x?.id).filter((id): id is string => typeof id === "string");
    if (!ids.length) {
      setMessage({ ok: false, text: "Those numbers are taken already: no new clamp sets were made." });
      router.refresh();
      return;
    }
    const from = d?.from ?? first;
    const to = d?.to ?? first + n - 1;
    const range = from === to ? serialText(from) : `${serialText(from)} to ${serialText(to)}`;
    // Labels in clamp order (56: Clamp, Humidity Press, Drying; then 57...) when the batch is small enough,
    // else one batch per station type
    const labels = ids.length <= SET_LABELS_IN_ORDER * CLAMP_SET_STATIONS.length
      ? [{ url: placeLabelsUrl({ ids }), n: ids.length, name: "clamp-sets" }]
      : setTypes.map((t) => ({ url: placeLabelsUrl({ station: t.key, from, to }), n: to - from + 1, name: t.key }));
    const skipped = Array.isArray(d?.skipped) ? d.skipped.length : 0;
    const taken = skipped ? ` ${skipped} label${skipped === 1 ? " was" : "s were"} taken already.` : "";
    setMessage({ ok: true, text: `Added ${setList} ${range} (${ids.length} slots).${taken} Print the labels: each clamp gets its three.`, labels });
    router.refresh();
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (isSet) return addSets();
    if (!type) return;
    setBusy(true);
    setMessage(null);
    const r = await send("POST", { station, count: n });
    setBusy(false);
    if ("error" in r) return setMessage({ ok: false, text: r.error });
    // The new slots' ids, if the API lists them; else their serial range
    const d = r.data as Record<string, unknown> | unknown[] | null;
    const list = (Array.isArray(d) ? d : [d?.locations, d?.created, d?.slots].find(Array.isArray) ?? []) as { id?: unknown; serial?: unknown }[];
    const ids = list.map((x) => x?.id).filter((id): id is string => typeof id === "string");
    const serials = list.map((x) => x?.serial).filter((s): s is number => typeof s === "number");
    // { created, skipped }: numbers already in use are skipped, never changed
    const skippedList = Array.isArray(d) ? null : d?.skipped;
    const skipped = Array.isArray(skippedList) ? skippedList.length : 0;
    const made = Array.isArray(d) || Array.isArray(d?.created) ? ids.length : n;
    if (!made) {
      setMessage({ ok: false, text: `Those numbers are taken already: no new ${type.name.toLowerCase()} slots were made.` });
      router.refresh();
      return;
    }
    const labels = ids.length
      ? { url: placeLabelsUrl({ ids }), n: ids.length, name: station }
      : serials.length
        ? { url: placeLabelsUrl({ station, from: Math.min(...serials), to: Math.max(...serials) }), n: serials.length, name: station }
        : { url: placeLabelsUrl({ station, from: first, to: first + n - 1 }), n, name: station };
    const taken = skipped ? ` ${skipped} number${skipped === 1 ? " was" : "s were"} taken already.` : "";
    setMessage({ ok: true, text: `Added ${made} ${type.name.toLowerCase()} slot${made === 1 ? "" : "s"}.${taken} Print their labels and stick one on each.`, labels: [labels] });
    router.refresh();
  }

  return (
    <form onSubmit={add} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end">
      <label className={caption}>
        Station
        <select value={station} onChange={(e) => { setStation(e.target.value); setMessage(null); }} className={field}>
          <option value={CLAMP_SET_KEY}>Clamp set: Clamp + Humidity Press + Drying (same numbers)</option>
          {types.map((t) => <option key={t.key} value={t.key}>{t.name} ({stepText(t.stage)})</option>)}
        </select>
      </label>
      <label className={caption}>
        How many
        <input type="number" inputMode="numeric" min={1} max={99} value={count} onChange={(e) => setCount(Number(e.target.value))} className={field} />
      </label>
      <button type="submit" disabled={busy || (!isSet && !type)} className={`min-h-11 px-5 rounded-lg bg-primary text-primary-foreground text-sm font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${focusRing}`}>
        <Plus aria-hidden className="size-4" strokeWidth={1.75} />
        {busy ? "Adding…" : isSet ? `Add ${n} of each` : `Add ${n}`}
      </button>
      {isSet ? (
        <p data-clamp-set-preview className="sm:col-span-3 text-xs text-muted-foreground">
          Makes {setList} {n === 1 ? serialText(first) : `${serialText(first)} to ${serialText(first + n - 1)}`}: {n * setTypes.length} slots, the same
          numbers for all three, so each clamp gets a matching set of labels. One card each.
        </p>
      ) : (
        <p className="sm:col-span-3 text-xs text-muted-foreground">
          {n === 1 ? `Makes ${upper} ${serialText(first)}.` : `Makes ${upper} ${serialText(first)} to ${upper} ${serialText(first + n - 1)}.`} Each slot gets a QR label; a card scanned into it moves to that step.{" "}
          {type ? (type.defaultCapacity == null ? "Each holds a stack (no limit)." : `${capacityText(type.defaultCapacity)} each.`) : null}
        </p>
      )}
      {!isSet && isClampSetStation(station) && (
        <p role="note" data-clamp-set-warning className="sm:col-span-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
          Clamp, Humidity Press and Drying share numbers on each clamp. Adding {type?.name ?? "these"} alone puts its numbers out of step with the
          other two: pick &quot;Clamp set&quot; to add all three together.
        </p>
      )}
      {message && (
        <div role={message.ok ? "status" : "alert"} className={`sm:col-span-3 flex flex-wrap items-center gap-3 text-sm font-semibold ${message.ok ? "text-green-700" : "text-red-600"}`}>
          <span>{message.text}</span>
          {message.labels?.map((l) => (
            <LazyPrintButton
              key={l.url}
              url={l.url}
              fileName={`${l.name}-new-labels.pdf`}
              prepareLabel={message.labels!.length > 1 ? `${types.find((t) => t.key === l.name)?.name ?? l.name} labels (${l.n})` : `Labels for the new slots (${l.n})`}
              printLabel={() => `Print ${l.n} label${l.n === 1 ? "" : "s"}`}
            />
          ))}
        </div>
      )}
    </form>
  );
}

// ── Other places ───────────────────────────────────────────────────────────

export type PlaceItemData = {
  id: string;
  code: string;
  name: string;
  kind: PlaceKind;
  stage: string | null;
  active: boolean;
  cardCount: number;
  /** Open bags put on the place (shelf slots). */
  bagCount: number;
  /** "Past due date", "Due today" for a shelf slot. */
  note?: string | null;
  /** The Shelf view's section for this slot. */
  shelfHref?: string | null;
  /** A desk's page (/admin/receiving/desk?desk=<code>): its cards with their photos and notes. */
  deskHref?: string | null;
  /** What it holds: "No limit" (a desk), "Holds 1 card" (any other place but the Open bags box); null when it holds bags. */
  holds?: string | null;
};

/** A shelf slot, the Done shelf, Shipping or another place (or a turned-off one): its label, cards, rename, turn off. */
export function PlaceItem({ place }: { place: PlaceItemData }) {
  const { busy, error, rename, setActive } = usePlaceEdits(place);
  const [renaming, setRenaming] = useState(false);
  const detail = place.kind === "station" ? stepText(place.stage) : place.kind === "shelf" ? "" : KIND_NAMES[place.kind];
  const held = [
    place.cardCount ? `${place.cardCount} card${place.cardCount === 1 ? "" : "s"}` : "",
    place.bagCount ? `${place.bagCount} bag${place.bagCount === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(" · ");

  return (
    <li className={`bg-white rounded-xl border border-border p-4 ${place.active ? "" : "opacity-70"}`}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="min-w-0 flex-1">
          {renaming ? (
            <RenameForm id={place.id} name={place.name} busy={busy} onSave={async (v) => { if (await rename(v)) setRenaming(false); }} onCancel={() => setRenaming(false)} />
          ) : (
            <p className="font-heading font-black text-xl leading-tight text-foreground [overflow-wrap:anywhere]">{place.name}</p>
          )}
          <p className="mt-0.5 text-xs text-muted-foreground">
            <span className="font-mono font-semibold text-foreground">{place.code}</span>
            {detail ? ` · ${detail}` : ""}
            {place.holds ? ` · ${place.holds}` : ""}
            {place.note ? <span className="font-bold"> · {place.note}</span> : null}
            {!place.active && <span className="font-bold text-foreground"> · Turned off</span>}
          </p>
        </div>

        <p className="text-sm md:w-36 md:text-right">
          {(place.deskHref ?? place.shelfHref) && held ? (
            <AdminLink href={(place.deskHref ?? place.shelfHref)!} className={`font-bold text-primary hover:underline rounded ${focusRing}`}>
              {held}
            </AdminLink>
          ) : (
            <span className={held ? "font-bold text-foreground" : "text-muted-foreground"}>{held || "No cards"}</span>
          )}
        </p>

        <div className="flex flex-wrap items-start gap-2">
          {place.active && place.deskHref && (
            <AdminLink href={place.deskHref} className={deskLink}>
              <LayoutGrid aria-hidden className="size-4" strokeWidth={1.75} />
              Open desk
            </AdminLink>
          )}
          {place.active && (
            <>
              <LazyPrintButton
                url={placeLabelsUrl({ ids: [place.id] })}
                fileName={`${place.code}-sign.pdf`}
                prepareLabel="Sign"
                printLabel={() => "Print sign"}
                ariaLabel={`Print the ${place.name} sign`}
              />
              <AdminLink href={scanHref(place.code)} className={quiet} aria-label={`Scan ${place.name}`}>
                <ScanLine aria-hidden className="size-4" strokeWidth={1.75} />
                Scan
              </AdminLink>
            </>
          )}
          {!renaming && (
            <button type="button" onClick={() => setRenaming(true)} disabled={busy} className={quiet} aria-label={`Rename ${place.name}`}>
              <Pencil aria-hidden className="size-4" strokeWidth={1.75} />
              Rename
            </button>
          )}
          <button type="button" onClick={() => setActive(!place.active)} disabled={busy} className={quiet}>
            <Power aria-hidden className="size-4" strokeWidth={1.75} />
            {place.active ? "Turn off" : "Turn on"}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
    </li>
  );
}

const ADDABLE: { kind: PlaceKind; label: string }[] = [
  { kind: "other", label: "Other place" },
  { kind: "done", label: "Done shelf" },
  { kind: "shipping", label: "Shipping" },
];

/** A place that isn't a station slot or a shelf slot (another Done shelf, a photo desk...). */
export function AddPlaceForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PlaceKind>("other");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setMessage({ ok: false, text: "Give the place a name." });
    setBusy(true);
    setMessage(null);
    const r = await send("POST", { name: n, kind });
    setBusy(false);
    if ("error" in r) return setMessage({ ok: false, text: r.error });
    setName("");
    setMessage({ ok: true, text: `${n} added. Print its sign from the list.` });
    router.refresh();
  }

  return (
    <form onSubmit={add} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
      <label className={caption}>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Photo desk" className={field} />
      </label>
      <label className={caption}>
        Kind
        <select value={kind} onChange={(e) => setKind(e.target.value as PlaceKind)} className={field}>
          {ADDABLE.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
        </select>
      </label>
      <button type="submit" disabled={busy} className={`${quiet} px-5`}>
        <Plus aria-hidden className="size-4" strokeWidth={1.75} />
        {busy ? "Adding…" : "Add place"}
      </button>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`sm:col-span-3 text-sm font-semibold ${message.ok ? "text-green-700" : "text-red-600"}`}>{message.text}</p>
      )}
    </form>
  );
}

/** The next 10 business days' shelf slots (made where missing), their signs as one print. */
export function NextShelfSignsPrint() {
  const router = useRouter();
  return (
    <LazyPrintButton
      load={async () => {
        const r = await prepareShelfSlots(10).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "Couldn't make the shelf slots." }));
        if (!r.ok) return { error: r.error };
        router.refresh(); // new slots show in the list
        return { url: placeLabelsUrl({ ids: r.slots.map((s) => s.id) }), count: r.slots.length };
      }}
      fileName="shelf-signs-next-10-days.pdf"
      prepareLabel="Shelf signs for the next 10 business days"
      printLabel={(n) => `Print ${n ?? ""} shelf signs`.replace("  ", " ")}
    />
  );
}

// ── Desks ──────────────────────────────────────────────────────────────────

/**
 * "gavin", "Desk Gavin", "desk: gavin" -> "DESK GAVIN"; "" -> "DESK" (upper
 * case like the slots, CLAMP 07, and the first desk ensureDesk makes).
 */
function deskName(typed: string): string {
  const rest = typed.trim().replace(/\s+/g, " ").replace(/^desk\b[\s:-]*/i, "");
  return rest ? `DESK ${rest.toUpperCase()}` : "DESK";
}

/**
 * "Add a desk": a place (kind 'other') named "DESK" or "DESK <NAME>", so its
 * code is LOC-DESK or LOC-DESK-<NAME> (LOC-DESK-GAVIN), which makes it a desk:
 * cards moved there keep their step and show on the Desk page.
 */
export function AddDeskForm({ takenCodes }: { takenCodes: string[] }) {
  const router = useRouter();
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string; made?: { id: string; code: string } } | null>(null);
  const taken = new Set(takenCodes);
  const name = deskName(who);
  const code = locationCodeCandidates(name).find((c) => !taken.has(c)) ?? null;
  const needName = name === "DESK" && taken.has("LOC-DESK");

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (needName) return setMessage({ ok: false, text: "There's a desk called DESK already. Give this one a name, e.g. Gavin." });
    setBusy(true);
    setMessage(null);
    const r = await send("POST", { name, kind: "other" });
    setBusy(false);
    if ("error" in r) return setMessage({ ok: false, text: r.error });
    const loc = (r.data as { location?: { id?: unknown; code?: unknown } } | null)?.location;
    const made = loc && typeof loc.id === "string" && typeof loc.code === "string" ? { id: loc.id, code: loc.code } : undefined;
    setWho("");
    setMessage({ ok: true, text: `${name} added${made ? ` (${made.code})` : ""}. Print its sign and stick it on the desk.`, made });
    router.refresh();
  }

  return (
    <form onSubmit={add} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <label className={caption}>
        Whose desk (optional)
        <input value={who} onChange={(e) => { setWho(e.target.value); setMessage(null); }} maxLength={55} placeholder="e.g. Gavin" className={field} />
      </label>
      <button type="submit" disabled={busy} className={`min-h-11 px-5 rounded-lg bg-primary text-primary-foreground text-sm font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${focusRing}`}>
        <Plus aria-hidden className="size-4" strokeWidth={1.75} />
        {busy ? "Adding…" : "Add a desk"}
      </button>
      <p className="sm:col-span-2 text-xs text-muted-foreground">
        {needName
          ? "There's a desk called DESK already: name this one."
          : <>Makes <span className="font-bold text-foreground">{name}</span>{code ? <> (<span className="font-mono">{code}</span>)</> : null}. Cards moved to a desk keep their step.</>}
      </p>
      {message && (
        <div role={message.ok ? "status" : "alert"} className={`sm:col-span-2 flex flex-wrap items-center gap-3 text-sm font-semibold ${message.ok ? "text-green-700" : "text-red-600"}`}>
          <span>{message.text}</span>
          {message.made && (
            <>
              <LazyPrintButton
                url={placeLabelsUrl({ ids: [message.made.id] })}
                fileName={`${message.made.code}-sign.pdf`}
                prepareLabel="Sign"
                printLabel={() => "Print sign"}
              />
              <AdminLink href={deskPagePath(message.made.code)} className={quiet}>
                <LayoutGrid aria-hidden className="size-4" strokeWidth={1.75} />
                Open desk
              </AdminLink>
            </>
          )}
        </div>
      )}
    </form>
  );
}
