"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil, Plus, Power, ScanLine, Trash2, X } from "lucide-react";
import { SCANNER_NAME_MAX, SCANNER_PREFIX_MAX, cleanPrefix, detectPrefix, prefixProblem } from "@/lib/intake/scanners";

/**
 * The Scanners page's client parts: "Add a scanner" (name, "Scan any label
 * with this scanner" reads its prefix, or type it; who it belongs to) and one
 * row per scanner (who it belongs to, rename, new prefix, switch off or on,
 * remove; its last scan). Writes go through /api/admin/scanners; the page
 * re-renders after each.
 */

export type Login = { username: string; active: boolean };

export type ScannerItemData = {
  id: string;
  name: string;
  prefix: string;
  assignedUsername: string | null;
  active: boolean;
  /** "Dec 1, 2026, 3:04 PM by swizz"; null: no scan yet. */
  lastScan: string | null;
  /** "Added Dec 1, 2026, 2:58 PM by swizz". */
  added: string | null;
};

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const quiet = `min-h-11 px-3 rounded-lg border border-border bg-white text-sm font-bold text-foreground hover:border-primary/40 inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${focusRing}`;
const primary = `min-h-11 px-5 rounded-lg bg-primary text-primary-foreground text-sm font-bold inline-flex items-center justify-center gap-1.5 hover:bg-primary/90 disabled:opacity-50 ${focusRing}`;
const field = "h-11 px-3 rounded-lg border border-border bg-white text-base sm:text-sm font-semibold text-foreground w-full min-w-0 normal-case tracking-normal";
const caption = "flex flex-col gap-1 text-xs font-bold uppercase tracking-widest text-muted-foreground";
const NOBODY = "No one: anyone can use it";

async function send(method: "POST" | "PATCH" | "DELETE", body: Record<string, unknown>): Promise<{ error: string } | { data: unknown }> {
  const res = await fetch("/api/admin/scanners", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!res) return { error: "Network error. Check the connection and try again." };
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { data };
  if (res.status === 401) return { error: "You're signed out, or this login can't change scanners. Sign in as an admin." };
  return { error: typeof data?.error === "string" ? data.error : `Couldn't save (${res.status}).` };
}

/** The login list for a scanner, with its current owner kept even if the list didn't load. */
function loginOptions(logins: readonly Login[], current: string | null): Login[] {
  if (!current || logins.some((l) => l.username.toLowerCase() === current.toLowerCase())) return [...logins];
  return [...logins, { username: current, active: true }];
}

function LoginSelect({ id, value, logins, onChange, disabled }: { id: string; value: string; logins: readonly Login[]; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className={`${field} disabled:opacity-50`}>
      <option value="">{NOBODY}</option>
      {loginOptions(logins, value || null).map((l) => (
        <option key={l.username} value={l.username}>{l.username}{l.active ? "" : " (login turned off)"}</option>
      ))}
    </select>
  );
}

/** A prefix shown as it is matched (any case), in a box so it reads clearly. */
function PrefixChip({ prefix, big }: { prefix: string; big?: boolean }) {
  return (
    <span data-prefix={prefix} className={`inline-flex items-center rounded-md border-2 border-foreground bg-secondary/60 font-mono font-black text-foreground [overflow-wrap:anywhere] ${big ? "px-3 py-1 text-2xl" : "px-2 py-0.5 text-sm"}`}>
      {prefix}
    </span>
  );
}

/**
 * "Scan any label with this scanner": a box the scanner types into (it ends
 * with Enter or Tab; a scanner set to send neither is read once it stops
 * typing). The prefix is the text before "http" (or before the code).
 */
function PrefixCapture({ onPrefix, autoFocus }: { onPrefix: (prefix: string) => void; autoFocus?: boolean }) {
  const id = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [value, setValue] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function read(text: string) {
    if (timer.current) clearTimeout(timer.current);
    if (!text.trim()) return;
    const found = detectPrefix(text);
    setValue("");
    if (!found) return setNote({ ok: false, text: "That isn't one of our labels. Scan a bag, order or place label with this scanner." });
    if (!found.prefix) return setNote({ ok: false, text: "No prefix came before the label. Set this scanner's prefix first, then scan again." });
    const bad = prefixProblem(found.prefix);
    if (bad) return setNote({ ok: false, text: bad });
    onPrefix(found.prefix);
    setNote({ ok: true, text: found.code ? `Read ${found.code}. Prefix found.` : "Prefix found." });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={caption}>
        <span className="inline-flex items-center gap-1.5"><ScanLine aria-hidden className="size-4" strokeWidth={1.75} />Scan any label with this scanner</span>
      </label>
      <input
        id={id}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          setNote(null);
          if (timer.current) clearTimeout(timer.current);
          // A scanner set to send no Enter: read it once it stops typing (only a full label counts)
          timer.current = setTimeout(() => {
            if (detectPrefix(v)?.code) read(v);
          }, 400);
        }}
        onKeyDown={(e) => {
          // Enter never sends the form from here (the scanner presses it after every scan)
          if (e.key === "Enter") e.preventDefault();
          if ((e.key === "Enter" || e.key === "Tab") && value.trim()) {
            e.preventDefault();
            read(value);
          }
        }}
        placeholder="Tap here, then scan"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        data-prefix-capture
        className={`${field} font-mono`}
      />
      {note && (
        <p role={note.ok ? "status" : "alert"} className={`text-sm font-semibold ${note.ok ? "text-green-700" : "text-red-600"}`}>{note.text}</p>
      )}
    </div>
  );
}

/** "Add a scanner": its name, its prefix (scanned or typed), who it belongs to. */
export function AddScannerForm({ logins, me, count }: { logins: Login[]; me: string | null; count: number }) {
  const router = useRouter();
  const nameId = useId();
  const prefixId = useId();
  const whoId = useId();
  const [name, setName] = useState(`Scanner ${count + 1}`);
  const [prefix, setPrefix] = useState("");
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** A fresh capture box (its "Prefix found." note goes) after each scanner is added. */
  const [round, setRound] = useState(0);
  const clean = cleanPrefix(prefix);
  const problem = clean ? prefixProblem(clean) : null;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const bad = prefixProblem(clean);
    if (bad) return setMessage({ ok: false, text: bad });
    setBusy(true);
    setMessage(null);
    const r = await send("POST", { name, prefix: clean, assignedUsername: who || null });
    setBusy(false);
    if ("error" in r) return setMessage({ ok: false, text: r.error });
    setMessage({ ok: true, text: `${name.trim()} added${who ? `. Only ${who} can scan with it.` : ". Anyone can scan with it."}` });
    setName(`Scanner ${count + 2}`);
    setPrefix("");
    setWho("");
    setRound((r) => r + 1);
    router.refresh();
  }

  return (
    <form onSubmit={add} className="flex flex-col gap-4">
      <label htmlFor={nameId} className={caption}>
        Name
        <input id={nameId} value={name} onChange={(e) => { setName(e.target.value); setMessage(null); }} maxLength={SCANNER_NAME_MAX} placeholder="Scanner 2" className={field} required />
      </label>

      <PrefixCapture key={round} onPrefix={(p) => { setPrefix(p); setMessage(null); }} />

      <div className="flex flex-col gap-2">
        <label htmlFor={prefixId} className={caption}>
          Prefix (read from the scan, or type it)
          <input
            id={prefixId}
            value={prefix}
            onChange={(e) => { setPrefix(e.target.value); setMessage(null); }}
            maxLength={SCANNER_PREFIX_MAX}
            placeholder="S2"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className={`${field} font-mono`}
            aria-describedby={`${prefixId}-note`}
          />
        </label>
        <p id={`${prefixId}-note`} className="text-sm text-muted-foreground" data-detected-prefix={clean || undefined}>
          {clean ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="font-bold text-foreground">This scanner&apos;s prefix:</span>
              <PrefixChip prefix={clean} big />
            </span>
          ) : (
            "No prefix yet. Scan a label above."
          )}
        </p>
        {problem && <p role="alert" className="text-sm font-semibold text-red-600">{problem}</p>}
      </div>

      <label htmlFor={whoId} className={caption}>
        Belongs to
        <LoginSelect id={whoId} value={who} logins={logins} onChange={(v) => { setWho(v); setMessage(null); }} />
      </label>
      {me && !who && logins.some((l) => l.username === me) && (
        <button type="button" onClick={() => setWho(me)} className={`self-start text-sm font-bold text-primary underline-offset-4 hover:underline min-h-11 inline-flex items-center ${focusRing}`}>
          Give it to me ({me})
        </button>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy || !clean || !!problem || !name.trim()} className={primary}>
          <Plus aria-hidden className="size-4" strokeWidth={1.75} />
          {busy ? "Adding…" : "Add scanner"}
        </button>
        {message && (
          <p role={message.ok ? "status" : "alert"} className={`text-sm font-semibold ${message.ok ? "text-green-700" : "text-red-600"}`}>{message.text}</p>
        )}
      </div>
    </form>
  );
}

/** One scanner: its prefix, who it belongs to (changes at once), last scan, rename, new prefix, switch off or on, remove. */
export function ScannerItem({ scanner, logins }: { scanner: ScannerItemData; logins: Login[] }) {
  const router = useRouter();
  const whoId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "rename" | "prefix" | "remove">("view");
  const [name, setName] = useState(scanner.name);
  const [prefix, setPrefix] = useState("");

  async function save(body: Record<string, unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setSaved(null);
    const r = await send("PATCH", { id: scanner.id, ...body });
    setBusy(false);
    if ("error" in r) {
      setError(r.error);
      return false;
    }
    setSaved(done);
    router.refresh();
    return true;
  }

  async function remove() {
    setBusy(true);
    setError(null);
    const r = await send("DELETE", { id: scanner.id });
    setBusy(false);
    if ("error" in r) return setError(r.error);
    router.refresh();
  }

  const newPrefix = cleanPrefix(prefix);
  const prefixBad = newPrefix ? prefixProblem(newPrefix) : null;

  return (
    <li className={`bg-white rounded-xl border border-border p-4 ${scanner.active ? "" : "opacity-80"}`} data-scanner-row={scanner.name}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          {mode === "rename" ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (await save({ name }, "Renamed.")) setMode("view");
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <label className="sr-only" htmlFor={`${whoId}-name`}>New name for {scanner.name}</label>
              <input id={`${whoId}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={SCANNER_NAME_MAX} className={`${field} w-48`} autoFocus />
              <button type="submit" disabled={busy || !name.trim()} className={quiet}><Check aria-hidden className="size-4" strokeWidth={1.75} />Save</button>
              <button type="button" onClick={() => { setName(scanner.name); setMode("view"); }} className={quiet}><X aria-hidden className="size-4" strokeWidth={1.75} />Cancel</button>
            </form>
          ) : (
            <p className="font-heading font-black text-xl leading-tight text-foreground [overflow-wrap:anywhere]">{scanner.name}</p>
          )}
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>Prefix</span>
            <PrefixChip prefix={scanner.prefix} />
            {!scanner.active && <span className="rounded-full bg-foreground px-2 py-0.5 text-xs font-black text-background" data-scanner-off>Switched off</span>}
          </p>
        </div>
        <p className="text-sm text-muted-foreground sm:text-right" data-last-scan>
          {scanner.lastScan ? <>Last scan<br className="hidden sm:block" /> <span className="font-semibold text-foreground">{scanner.lastScan}</span></> : "No scans yet"}
        </p>
      </div>

      <div className="mt-3 grid gap-1.5 sm:max-w-sm">
        <label htmlFor={whoId} className={caption}>Belongs to</label>
        <LoginSelect
          id={whoId}
          value={scanner.assignedUsername ?? ""}
          logins={logins}
          disabled={busy}
          onChange={(v) => void save({ assignedUsername: v || null }, v ? `Only ${v} can scan with it now.` : "Anyone can scan with it now.")}
        />
      </div>

      {mode === "prefix" && (
        <div className="mt-4 flex flex-col gap-3 rounded-lg border border-border p-3">
          <PrefixCapture onPrefix={setPrefix} autoFocus />
          <label className={caption}>
            New prefix
            <input value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={SCANNER_PREFIX_MAX} placeholder={scanner.prefix} autoComplete="off" autoCapitalize="off" spellCheck={false} className={`${field} font-mono`} />
          </label>
          {newPrefix && !prefixBad && <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-foreground">New prefix: <PrefixChip prefix={newPrefix} big /></p>}
          {prefixBad && <p role="alert" className="text-sm font-semibold text-red-600">{prefixBad}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !newPrefix || !!prefixBad} onClick={async () => { if (await save({ prefix: newPrefix }, "Prefix changed.")) { setPrefix(""); setMode("view"); } }} className={quiet}>
              <Check aria-hidden className="size-4" strokeWidth={1.75} />Save prefix
            </button>
            <button type="button" onClick={() => { setPrefix(""); setMode("view"); }} className={quiet}><X aria-hidden className="size-4" strokeWidth={1.75} />Cancel</button>
          </div>
        </div>
      )}

      {mode === "remove" ? (
        <div role="group" aria-label={`Remove ${scanner.name}?`} className="mt-4 flex flex-col gap-2 rounded-lg border border-red-300 bg-red-50 p-3">
          <p className="text-sm font-semibold text-red-800">
            Remove {scanner.name}? Its prefix won&apos;t be known any more, so it will work for every login. To stop it being used, switch it off instead.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void remove()} className={`${quiet} border-red-400 text-red-700`}>
              <Trash2 aria-hidden className="size-4" strokeWidth={1.75} />{busy ? "Removing…" : "Remove"}
            </button>
            <button type="button" onClick={() => setMode("view")} className={quiet}>Keep it</button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {mode !== "rename" && (
            <button type="button" onClick={() => { setMode("rename"); setError(null); }} disabled={busy} className={quiet} aria-label={`Rename ${scanner.name}`}>
              <Pencil aria-hidden className="size-4" strokeWidth={1.75} />Rename
            </button>
          )}
          {mode !== "prefix" && (
            <button type="button" onClick={() => { setMode("prefix"); setError(null); }} disabled={busy} className={quiet} aria-label={`New prefix for ${scanner.name}`}>
              <ScanLine aria-hidden className="size-4" strokeWidth={1.75} />New prefix
            </button>
          )}
          <button type="button" onClick={() => void save({ active: !scanner.active }, scanner.active ? "Switched off: every scan with it is refused." : "Switched on.")} disabled={busy} className={quiet}>
            <Power aria-hidden className="size-4" strokeWidth={1.75} />{scanner.active ? "Switch off" : "Switch on"}
          </button>
          <button type="button" onClick={() => { setMode("remove"); setError(null); }} disabled={busy} className={quiet} aria-label={`Remove ${scanner.name}`}>
            <Trash2 aria-hidden className="size-4" strokeWidth={1.75} />Remove
          </button>
        </div>
      )}

      {scanner.added && <p className="mt-3 text-xs text-muted-foreground">{scanner.added}</p>}
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
      {saved && !error && <p role="status" className="mt-2 text-sm font-semibold text-green-700">{saved}</p>}
    </li>
  );
}
