/**
 * "Close matches" for the admin searches (pure: safe in client code and
 * tests). A card or customer is a close match when every word searched is in
 * it, give or take a typo: "vaporeon" finds "Vaperon Gold Star", "zekrom"
 * finds "zecrom EX", "gold star vaporeon" finds "Vaperon Gold Star".
 *
 * Candidates come from the database (admin_search_close_matches(), pg_trgm
 * word similarity; before that migration, looseWordPattern()), and every
 * candidate is checked here, so both ways give the same answer.
 */

/** A word of the search against a word of the text: */
export type WordHitKind =
  | "exact"   // the same word
  | "prefix"  // the start of the word ("lalchan" in "lalchand")
  | "inside"  // inside the word, 4+ characters ("rizard" in "charizard")
  | "typo"    // a few letters off (optimal string alignment distance, allowedEdits)
  | "sound";  // the same consonants (skeleton): "vaperon" and "vaporeon"

const HIT_SCORE: Record<WordHitKind, number> = { exact: 1, prefix: 0.9, inside: 0.8, typo: 0.75, sound: 0.6 };

/** Lower case, accents and marks dropped, anything but letters and digits as a space. */
export function matchText(text: string | null | undefined): string {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The words of matchText(text). */
export function matchTokens(text: string | null | undefined): string[] {
  const t = matchText(text);
  return t ? t.split(" ") : [];
}

/**
 * Optimal string alignment distance (Levenshtein plus swapping two letters
 * next to each other, each costing 1). Stops early: anything over `max` is
 * returned as max + 1.
 */
export function osaDistance(a: string, b: string, max = Number.POSITIVE_INFINITY): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (!a.length) return Math.min(b.length, max + 1);
  if (!b.length) return Math.min(a.length, max + 1);
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return Math.min(prev[b.length], max + 1);
}

/** Typos allowed in a word this long: none up to 3 letters, 1 for 4 to 7, 2 from 8 ("vaporeon"). */
export function allowedEdits(length: number): number {
  return length < 4 ? 0 : length < 8 ? 1 : 2;
}

/**
 * The word's consonants, roughly as it sounds: doubled letters made one,
 * then ph -> f, k and q -> c, z -> s, its first letter kept and every other
 * vowel (and y) dropped. "vaporeon" and "vaperon" are both "vprn"; "zekrom"
 * and "zecrom" "scrm"; "pikachu" is "pcch", not "pichu"'s "pch".
 */
export function skeleton(word: string): string {
  const w = matchText(word).replace(/\s+/g, "").replace(/(.)\1+/g, "$1")
    .replace(/ph/g, "f").replace(/[kq]/g, "c").replace(/z/g, "s");
  if (!w) return "";
  return w[0] + w.slice(1).replace(/[aeiouy]/g, "");
}

const isDigits = (w: string) => /^\p{N}+$/u.test(w);

/** How a search word is found among the text's words (and pairs of words run together), best first; null when it isn't. */
export function wordHit(word: string, tokens: readonly string[]): WordHitKind | null {
  if (!word) return null;
  const candidates = [...tokens];
  for (let i = 0; i + 1 < tokens.length; i++) candidates.push(tokens[i] + tokens[i + 1]);
  let best: WordHitKind | null = null;
  const better = (k: WordHitKind) => { if (!best || HIT_SCORE[k] > HIT_SCORE[best]) best = k; };
  const edits = allowedEdits(word.length);
  const sk = word.length >= 5 && !isDigits(word) ? skeleton(word) : "";
  for (const t of candidates) {
    if (t === word) return "exact";
    if (word.length >= 3 && t.startsWith(word)) { better("prefix"); continue; }
    if (word.length >= 4 && t.includes(word)) { better("inside"); continue; }
    // Numbers are never "close": 12 isn't 13
    if (isDigits(word) || isDigits(t)) continue;
    if (edits && osaDistance(word, t, edits) <= edits) { better("typo"); continue; }
    if (sk.length >= 3 && Math.abs(t.length - word.length) <= 2 && skeleton(t) === sk) better("sound");
  }
  return best;
}

/** The search's words for close matching (matchTokens, distinct, at most 8). */
export function closeQueryWords(query: string): string[] {
  return [...new Set(matchTokens(query))].slice(0, 8);
}

/**
 * How close `text` is to the search (0 to 1, the mean of each word's best
 * hit), or null when a word of the search isn't in it, even give or take a
 * typo. One-letter words must be there as they are.
 */
export function closeMatchScore(query: string, text: string | null | undefined): number | null {
  const words = closeQueryWords(query);
  if (!words.length) return null;
  const tokens = matchTokens(text);
  if (!tokens.length) return null;
  let sum = 0;
  for (const w of words) {
    const hit = w.length === 1 ? (tokens.includes(w) ? "exact" : null) : wordHit(w, tokens);
    if (!hit) return null;
    sum += HIT_SCORE[hit];
  }
  return Math.round((sum / words.length) * 1000) / 1000;
}

/** Whether at least one word of the search (2+ characters) is in `text`, give or take a typo. */
export function anyWordHits(query: string, text: string | null | undefined): boolean {
  const tokens = matchTokens(text);
  return closeQueryWords(query).some((w) => w.length >= 2 && wordHit(w, tokens) !== null);
}

/**
 * Before the admin_search_close_matches() migration: a Postgres regex (for
 * imatch) that finds words with the same consonants as `word` (skeleton()),
 * vowels optional and letters repeated: "vaporeon" -> v+[aeiouy]*p+[aeiouy]*r+[aeiouy]*n+,
 * which finds "Vaperon". Built only from a-z and 0-9, so it is safe as a
 * filter. Null for words under 4 characters, numbers, or other alphabets.
 */
export function looseWordPattern(word: string): string | null {
  const w = matchText(word).replace(/\s+/g, "");
  if (w.length < 4 || w.length > 30 || isDigits(w) || !/^[a-z0-9]+$/.test(w)) return null;
  const sk = skeleton(w);
  if (sk.length < 3) return null;
  const cls = (c: string) => (c === "c" ? "[ckq]" : c === "s" ? "[sz]" : /[aeiouy]/.test(c) ? "[aeiouy]" : c);
  return sk.split("").map((c) => `${cls(c)}+`).join("[aeiouy]*");
}

/** A row the database found as a possible close match: a card (with its order's customer) or a customer. */
export type CloseCandidate = {
  orderId: string;
  cardId: string | null;
  cardName: string | null;
  customerName: string | null;
};

/** An order that is a close match: its best score, the cards that match (names), whether the customer's name does. */
export type CloseMatch = { orderId: string; score: number; cards: { id: string; name: string }[]; byName: boolean };

/**
 * The close matches among the candidates, best first (then by order id):
 * each candidate checked with closeMatchScore() (a card against its order's
 * customer and its name, so "steven vaporeon" works too; it is listed as a
 * matching card only when a searched word is in its name); orders in
 * `exclude` (the exact matches) left out; at most `limit` orders.
 */
export function rankCloseMatches(
  query: string,
  candidates: readonly CloseCandidate[],
  exclude: ReadonlySet<string> = new Set(),
  limit = 25,
): CloseMatch[] {
  const byOrder = new Map<string, CloseMatch>();
  for (const c of candidates) {
    if (!c.orderId || exclude.has(c.orderId)) continue;
    let score: number | null;
    let card = false;
    let byName = false;
    if (c.cardId) {
      score = closeMatchScore(query, `${c.customerName ?? ""} ${c.cardName ?? ""}`);
      card = score !== null && anyWordHits(query, c.cardName);
      if (score !== null && !card) byName = true;
    } else {
      score = closeMatchScore(query, c.customerName);
      byName = score !== null;
    }
    if (score === null) continue;
    const m = byOrder.get(c.orderId) ?? { orderId: c.orderId, score, cards: [], byName: false };
    m.score = Math.max(m.score, score);
    m.byName ||= byName;
    if (card && c.cardId && !m.cards.some((x) => x.id === c.cardId)) m.cards.push({ id: c.cardId, name: (c.cardName ?? "").trim() });
    byOrder.set(c.orderId, m);
  }
  return [...byOrder.values()]
    .sort((a, b) => b.score - a.score || (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0))
    .slice(0, limit);
}
