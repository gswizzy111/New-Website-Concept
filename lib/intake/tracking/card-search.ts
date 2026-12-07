import { codeKind, normalizeCode } from "@/lib/intake/codes";

/**
 * Narrowing the cards of one place (the Cracked pile, Book Drying, a desk) as
 * staff type in its search box: on the Scan page (components/intake/scan/
 * flow-views.tsx CardListView) and the Desk page (desk-board.tsx). Pure, so
 * client components and tests share it.
 *
 * Every word typed must appear in the card's text (its Card ID, name, set,
 * year, number, tier, customer, order and bag), ignoring case, accents,
 * spaces and dashes: "char 2549" finds Charizard of CD-2549, "254903" finds
 * CD-2549-03. A scanned label (its QR link, ".../q/CD-2549-03") searches for
 * its code.
 */

/** Show the box when a place holds at least this many cards. */
export const PLACE_SEARCH_MIN_CARDS = 2;

function fold(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function squash(text: string): string {
  return fold(text).replace(/[^a-z0-9]/g, "");
}

/** The words to look for ([] when the box is empty: every card shows). */
export function placeSearchTerms(query: string | null | undefined): string[] {
  const text = String(query ?? "").trim();
  if (!text) return [];
  if (/\/q\//i.test(text)) {
    const code = normalizeCode(text);
    if (code && codeKind(code)) return [squash(code)];
  }
  return fold(text).split(/\s+/).map(squash).filter(Boolean);
}

/** True when every word is in one of the card's fields (no words: true). */
export function matchesPlaceSearch(fields: ReadonlyArray<string | number | null | undefined>, terms: readonly string[]): boolean {
  if (!terms.length) return true;
  const hay = fields.filter((f) => f !== null && f !== undefined && f !== "").map((f) => squash(String(f))).join(" ");
  return terms.every((t) => hay.includes(t));
}

/** The cards that match, in their order. */
export function filterPlaceCards<T>(cards: readonly T[], query: string | null | undefined, fieldsOf: (card: T) => ReadonlyArray<string | number | null | undefined>): T[] {
  const terms = placeSearchTerms(query);
  if (!terms.length) return [...cards];
  return cards.filter((card) => matchesPlaceSearch(fieldsOf(card), terms));
}

/** A scanned label's link (".../q/CD-2549-03", a scanner's prefix allowed), not typed words. */
export function looksLikeScannedLink(query: string | null | undefined): boolean {
  const text = String(query ?? "").trim();
  return /\/q\//i.test(text) && !!normalizeCode(text);
}

/** "3 of 40 cards match.", "1 of 40 cards matches." */
export function placeSearchCountText(shown: number, total: number): string {
  return `${shown} of ${total} card${total === 1 ? "" : "s"} ${shown === 1 ? "matches" : "match"}.`;
}

/** "No cards here match “zard”." */
export function placeSearchEmptyText(query: string): string {
  return `No cards here match “${query.trim()}”.`;
}
