import { codeKind, normalizeCode } from "@/lib/intake/codes";

/**
 * Handheld scanners, each one given to a login (owner, Dec 1 2026: "I want
 * to basicly assign each scanner to a user ... and then not be able to
 * switch around"; then: "okay each scanner now has a prefix to it. can I
 * assign them to users on the website").
 *
 * The scanners are Eyoyo units paired to phones as Bluetooth keyboards. Each
 * types its own prefix before every scan, so "S2HTTPS://THECARDDOC1.COM/Q/
 * CD-2549-P" is Scanner 2 reading the bag CD-2549-P. The Scanners page
 * (/admin/receiving/scanners) registers each prefix and who may use it.
 * Pure: safe in client components, server code and tests. The database side
 * is lib/intake/scanners-server.ts (supabase/migrations/20261201_scanners.sql).
 *
 *   matchScanner(raw, scanners)   the longest registered prefix at the start (any case), and the rest
 *   stripScannerPrefix(raw, ps)   the text without it (search boxes, the Desk's holder picker)
 *   scannerRefusal(scanner, me)   "Scanner 2 belongs to ofitch. Sign in as ofitch to use it." / "… is switched off."
 *   readScan(raw, scanners, me)   all three for one scan (the Scan page)
 *   detectPrefix(raw)             "Scan any label with this scanner": the text before "http" (or the code)
 *   prefixProblem(prefix)         a prefix that can't be told apart from our own codes and links
 *
 * A prefix is only taken off when what follows looks scanned (a link, or one
 * of our codes: CD-… or LOC-…), so a name typed into a search box ("Snorlax"
 * with a prefix "S") is never cut, and text with no registered prefix
 * (typed by hand, a pasted link, an unknown prefix) is read as before.
 */

/** A scanner as the pages and the Scan page see it. */
export type ScannerRef = {
  id: string;
  /** "Scanner 2" */
  name: string;
  /** What the scanner types before every scan, as registered (trimmed; matched in any case). */
  prefix: string;
  /** The admin_users username it belongs to; null: anyone may use it. */
  assignedUsername: string | null;
  /** Switched off: every scan with it is refused. */
  active: boolean;
};

export const SCANNER_NAME_MAX = 40;
export const SCANNER_PREFIX_MAX = 30;

/** The prefix as stored and compared: trimmed (the Scan page trims every scan), at most SCANNER_PREFIX_MAX. */
export function cleanPrefix(raw: unknown): string {
  return String(raw ?? "").replace(/[\r\n\t]+/g, "").trim();
}

/** A scanner's name: trimmed, inner spaces collapsed. */
export function cleanScannerName(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim();
}

/** One of our codes (an order, Card ID, Bag ID or place, CD-… or LOC-…), or its QR link. */
function isOurCode(text: string): boolean {
  const code = normalizeCode(text);
  return !!code && !!codeKind(code) && (code.startsWith("CD-") || code.startsWith("LOC-"));
}

/** What follows a prefix in a scan: a link, or one of our codes. */
export function looksScanned(rest: string): boolean {
  const t = rest.trim();
  return !!t && (/^https?:/i.test(t) || /\/q\/[a-z0-9]/i.test(t) || isOurCode(t));
}

/**
 * The scanner whose prefix starts `raw` (any case; the longest prefix wins,
 * so "S2" and "S" never clash), and the text after it, trimmed. Null when no
 * registered prefix starts it, or what follows doesn't look scanned (a link
 * or one of our codes): the text is then read as it is.
 */
export function matchScanner<T extends { prefix: string }>(raw: string | null | undefined, scanners: readonly T[]): { scanner: T; rest: string } | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  const byLength = scanners
    .map((s) => ({ s, p: cleanPrefix(s.prefix).toLowerCase() }))
    .filter((x) => x.p && x.p.length < text.length)
    .sort((a, b) => b.p.length - a.p.length);
  for (const { s, p } of byLength) {
    if (!lower.startsWith(p)) continue;
    const rest = text.slice(p.length).trim();
    if (looksScanned(rest)) return { scanner: s, rest };
  }
  return null;
}

/**
 * `raw` without the registered scanner prefix it starts with (the longest
 * that matches, any case), so a scan into a search box searches for the
 * label's code. Unchanged when none matches (typed text, a pasted link, an
 * unknown prefix). `prefixes`: the prefixes, or the scanners.
 */
export function stripScannerPrefix(raw: string, prefixes: readonly (string | { prefix: string })[]): string {
  const list = prefixes.map((p) => (typeof p === "string" ? { prefix: p } : p));
  return matchScanner(raw, list)?.rest ?? raw;
}

const sameUser = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Why this login can't use the scanner, in plain words; null when it can (a
 * switched-on scanner given to this login, or to nobody: anyone may use it).
 */
export function scannerRefusal(scanner: Pick<ScannerRef, "name" | "assignedUsername" | "active">, username: string | null | undefined): string | null {
  if (!scanner.active) return `${scanner.name} is switched off. Switch it on in Scanners first.`;
  const owner = scanner.assignedUsername?.trim();
  if (owner && !sameUser(owner, username)) return `${scanner.name} belongs to ${owner}. Sign in as ${owner} to use it.`;
  return null;
}

/**
 * One scan on the Scan page: the scanner that typed it (its prefix, taken
 * off: `text` is what to read), and why it is refused when it belongs to
 * someone else or is switched off (then nothing is looked up or moved). No
 * registered prefix: `scanner` null and the text as it came.
 */
export function readScan<T extends ScannerRef>(
  raw: string,
  scanners: readonly T[],
  username: string | null | undefined,
): { text: string; scanner: T | null; refusal: string | null } {
  const m = matchScanner(raw, scanners);
  if (!m) return { text: raw.trim(), scanner: null, refusal: null };
  return { text: m.rest, scanner: m.scanner, refusal: scannerRefusal(m.scanner, username) };
}

/**
 * "Scan any label with this scanner": what the scanner typed before the
 * label's text. The prefix is the text before "http" (our labels are links);
 * with no link, the text before the code (CD-… or LOC-…). `code`: the label
 * read (null when it isn't one of ours). Null: neither a link nor one of our
 * codes was found.
 */
export function detectPrefix(raw: string): { prefix: string; code: string | null } | null {
  const text = String(raw ?? "").replace(/[\r\n\t]+/g, "").trim();
  if (!text) return null;
  const http = text.search(/http/i);
  if (http >= 0) {
    const code = normalizeCode(text.slice(http));
    return { prefix: text.slice(0, http).trim(), code: code && isOurCode(code) ? code : null };
  }
  for (let i = 0; i < text.length; i += 1) {
    const rest = text.slice(i);
    if (/^(CD-?\s?\d|LOC-)/i.test(rest) && isOurCode(rest)) return { prefix: text.slice(0, i).trim(), code: normalizeCode(rest) };
  }
  return null;
}

/**
 * Why `prefix` can't be registered (null: it can): blank, too long, or
 * something our own codes and links start with ("C", "CD", "LOC", "http"),
 * which would cut a typed code ("CD-2549") or a scan with no prefix.
 */
export function prefixProblem(prefix: string): string | null {
  const p = cleanPrefix(prefix);
  if (!p) return "Scan a label with this scanner, or type its prefix.";
  if (p.length > SCANNER_PREFIX_MAX) return `A prefix is at most ${SCANNER_PREFIX_MAX} characters.`;
  const up = p.toUpperCase();
  const ours = ["CD", "LOC", "HTTP"];
  if (ours.some((o) => up.startsWith(o) || o.startsWith(up)) || /\/Q\//.test(up)) {
    return "Our codes and links start like that, so it can't be a prefix. Set the scanner to type something else first, like S2.";
  }
  return null;
}

/** Two prefixes that would read the same (prefixes are unique in any case). */
export function samePrefix(a: string, b: string): boolean {
  return cleanPrefix(a).toLowerCase() === cleanPrefix(b).toLowerCase();
}
