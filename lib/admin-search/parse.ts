import { codeKind, normalizeCode } from "@/lib/intake/codes";
import { orderNumberFrom } from "@/lib/support-view";

/**
 * What an admin search box's text can stand for (pure: safe in client code
 * and tests). Every database filter built from it is a plain per-column
 * filter (never an .or() string), and text is matched literally (Postgres
 * ***= regex) unless this module built the pattern from digits only.
 *
 * - order number: "CD-2580", "cd2580", "cd 2580", "2580", "#2580" -> CD-2580
 * - show drop-off number: "1005", "#1005", "drop-off 1005", "dropoff #1005"
 *   -> 1005 (found through show_dropoffs.order_id)
 * - phone: only phone characters and 7 to 15 digits, formatting ignored
 *   ("(732) 470-2546", "+1 732 470 2546" -> 7324702546)
 * - Card ID / Bag ID: "CD-2580-01", "cd 2580 01", "CD-2580-S" (jump to the order)
 * - card number: one word with a digit ("4/102", "XY24", "145/147")
 * - words: everything else is matched word by word, in any order
 *   ("gold star vaporeon" finds "Vaporeon Gold Star")
 */

/** Longest search text read (longer text is cut). */
export const MAX_SEARCH_LENGTH = 100;
/** At most this many words are matched one by one. */
export const MAX_SEARCH_WORDS = 8;
const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;

export type AdminSearchPlan = {
  /** The search, trimmed, inner spaces collapsed, at most MAX_SEARCH_LENGTH characters. */
  text: string;
  /** searchWords(): its distinct lower-case words (or the whole text when a word is one character), each matched literally, in any order. */
  words: string[];
  /** "CD-2580" for "CD-2580", "cd2580", "2580" or "#2580". */
  orderNumber: string | null;
  /** 1005 for "1005", "#1005" or "drop-off 1005". */
  dropoffNumber: number | null;
  /** The digits of a phone number (a US 11-digit number without its leading 1). */
  phoneDigits: string | null;
  /** A Card ID or Bag ID ("CD-2580-01", "CD-2580-S"): the search opens its order. */
  code: { kind: "card" | "bag"; code: string } | null;
  /** One word with a digit, to match a card's number ("4/102", "XY24"). */
  cardNumber: string | null;
};

/** The search text, trimmed and cut to MAX_SEARCH_LENGTH (inner whitespace collapsed). */
export function searchText(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_SEARCH_LENGTH).trim();
}

/**
 * What must each be in a name, in any order: the search's distinct
 * lower-case words (at most MAX_SEARCH_WORDS), so "gold star vaporeon" finds
 * "Vaporeon Gold Star"; or the whole text when one of its words is a single
 * character ("charizard v", "chris g"), which would match almost anything
 * on its own.
 */
export function searchWords(text: string): string[] {
  const t = searchText(text).toLowerCase();
  const words = [...new Set(t.split(" ").filter(Boolean))];
  if (!words.length) return [];
  if (words.some((w) => [...w].length < 2)) return [t];
  return words.slice(0, MAX_SEARCH_WORDS);
}

/**
 * A case-insensitive regex (PostgREST imatch, Postgres ~*) that finds `text`
 * anywhere, every character taken literally: the ***= prefix makes Postgres
 * read the rest as plain text. Not ilike: PostgREST turns every * in a like
 * pattern into %, and that can't be escaped.
 */
export function literalPattern(text: string): string {
  return `***=${text}`;
}

/** A show drop-off number typed into the search ("1005", "#1005", "drop-off 1005"), else null. */
export function dropoffNumberFrom(text: string): number | null {
  const m = /^(?:(?:show\s*)?drop[\s-]?off\s*)?#?\s*(\d{1,7})$/i.exec(searchText(text));
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/**
 * The digits of a phone number typed into the search: only digits, spaces and
 * ( ) + - . allowed, 7 to 15 digits; an 11-digit number starting with 1 (US)
 * loses the 1 so "+1 732 470 2546" finds a phone saved as "7324702546".
 */
export function phoneDigitsFrom(text: string): string | null {
  const t = searchText(text);
  if (!/^[\d\s().+-]+$/.test(t)) return null;
  let digits = t.replace(/\D/g, "");
  if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) return null;
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits;
}

/**
 * A Postgres regex that finds these digits in a phone saved in any format
 * ("732-470-2546", "(732) 470 2546", "+17324702546"): anything but a digit
 * may sit between them. Built from digits only, so it is safe as a filter.
 */
export function phonePattern(digits: string): string {
  const d = digits.replace(/\D/g, "");
  return d.split("").join("[^0-9]*");
}

/** A Card ID or Bag ID ("CD-2580-01", "cd 2580 01", "CD-2580-S"), else null. */
export function cardOrBagCode(text: string): { kind: "card" | "bag"; code: string } | null {
  const code = normalizeCode(searchText(text));
  if (!code.startsWith("CD-")) return null;
  const kind = codeKind(code);
  return kind === "card" || kind === "bag" ? { kind, code } : null;
}

/** One word (2 to 20 characters) with a digit: a card number to look for ("4/102", "XY24", "145"). */
export function cardNumberFrom(text: string): string | null {
  const t = searchText(text);
  return /^[\p{L}\p{N}/.-]{2,20}$/u.test(t) && /\d/.test(t) ? t : null;
}

/** Everything a search can stand for. */
export function parseAdminSearch(raw: string | null | undefined): AdminSearchPlan {
  const text = searchText(raw);
  if (!text) return { text, words: [], orderNumber: null, dropoffNumber: null, phoneDigits: null, code: null, cardNumber: null };
  return {
    text,
    words: searchWords(text),
    orderNumber: orderNumberFrom(text).restoration ?? null,
    dropoffNumber: dropoffNumberFrom(text),
    phoneDigits: phoneDigitsFrom(text),
    code: cardOrBagCode(text),
    cardNumber: cardNumberFrom(text),
  };
}
