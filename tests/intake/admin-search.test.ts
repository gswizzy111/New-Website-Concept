/** The admin searches: what a search stands for (lib/admin-search/parse.ts) and close matches (fuzzy.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cardNumberFrom, cardOrBagCode, dropoffNumberFrom, literalPattern, parseAdminSearch, phoneDigitsFrom, phonePattern,
  searchText, searchWords,
} from "@/lib/admin-search/parse";
import {
  allowedEdits, anyWordHits, closeMatchScore, closeQueryWords, looseWordPattern, matchText, matchTokens, osaDistance,
  rankCloseMatches, skeleton, wordHit, type CloseCandidate,
} from "@/lib/admin-search/fuzzy";

// ─── parse.ts ────────────────────────────────────────────────────────────

test("search text: trimmed, spaces collapsed, cut at 100", () => {
  assert.equal(searchText("  Gold   Star\tVaporeon  "), "Gold Star Vaporeon");
  assert.equal(searchText(null), "");
  assert.equal(searchText("x".repeat(150)).length, 100);
});

test("words: lower case, distinct, any order matched one by one", () => {
  assert.deepEqual(searchWords("Gold Star gold VAPOREON"), ["gold", "star", "vaporeon"]);
  assert.equal(searchWords("ab cd ef gh ij kl mn op qr st").length, 8);
  assert.deepEqual(searchWords("Charizard V"), ["charizard v"], "a one-character word: the whole text, as before");
  assert.deepEqual(searchWords("chris g"), ["chris g"]);
  assert.deepEqual(searchWords(""), []);
  assert.equal(literalPattern("50% off (PSA)*"), "***=50% off (PSA)*");
});

test("order numbers: with or without CD-, #", () => {
  for (const q of ["CD-2580", "cd2580", "cd 2580", "2580", "#2580", " # 2580 "]) {
    assert.equal(parseAdminSearch(q).orderNumber, "CD-2580", q);
  }
  assert.equal(parseAdminSearch("Vaporeon").orderNumber, null);
  assert.equal(parseAdminSearch("CD-2580-01").orderNumber, null);
});

test("show drop-off numbers: 1005, #1005, drop-off 1005", () => {
  for (const q of ["1005", "#1005", "# 1005", "drop-off 1005", "Dropoff #1005", "drop off 1005", "show drop-off #1005"]) {
    assert.equal(dropoffNumberFrom(q), 1005, q);
  }
  assert.equal(dropoffNumberFrom("CD-1005"), null);
  assert.equal(dropoffNumberFrom("7324702546"), null, "a phone number is too long to be a drop-off number");
  assert.equal(dropoffNumberFrom("0"), null);
  assert.equal(dropoffNumberFrom("1005a"), null);
  // A bare number is both an order number and a drop-off number
  const p = parseAdminSearch("#1005");
  assert.equal(p.orderNumber, "CD-1005");
  assert.equal(p.dropoffNumber, 1005);
});

test("phones: digits only, any format, US leading 1 dropped", () => {
  assert.equal(phoneDigitsFrom("(732) 470-2546"), "7324702546");
  assert.equal(phoneDigitsFrom("732.470.2546"), "7324702546");
  assert.equal(phoneDigitsFrom("+1 732 470 2546"), "7324702546");
  assert.equal(phoneDigitsFrom("17324702546"), "7324702546");
  assert.equal(phoneDigitsFrom("+573115842121"), "573115842121");
  assert.equal(phoneDigitsFrom("470-2546"), "4702546");
  assert.equal(phoneDigitsFrom("2580"), null, "too short: an order or drop-off number");
  assert.equal(phoneDigitsFrom("Steven 7324702546"), null);
  assert.equal(phoneDigitsFrom("1".repeat(16)), null);
});

test("phone pattern: digits with anything but digits between, built from digits only", () => {
  const p = phonePattern("7324702546");
  assert.equal(p, "7[^0-9]*3[^0-9]*2[^0-9]*4[^0-9]*7[^0-9]*0[^0-9]*2[^0-9]*5[^0-9]*4[^0-9]*6");
  const re = new RegExp(p, "i");
  for (const saved of ["7324702546", "(732) 470-2546", "+1 732-470-2546", "732 470 2546"]) assert.ok(re.test(saved), saved);
  assert.ok(!re.test("7324702547"));
  assert.equal(phonePattern("12a3"), "1[^0-9]*2[^0-9]*3");
});

test("Card ID and Bag ID open the order; other codes don't", () => {
  assert.deepEqual(cardOrBagCode("CD-2580-01"), { kind: "card", code: "CD-2580-01" });
  assert.deepEqual(cardOrBagCode("cd 2580 01"), { kind: "card", code: "CD-2580-01" });
  assert.deepEqual(cardOrBagCode("cd-2580-s"), { kind: "bag", code: "CD-2580-S" });
  assert.deepEqual(cardOrBagCode("https://thecarddoc1.com/q/CD-2580-S2"), { kind: "bag", code: "CD-2580-S2" });
  assert.equal(cardOrBagCode("CD-2580"), null, "an order number is searched, not jumped to");
  assert.equal(cardOrBagCode("Pikachu 25 A"), null, "only CD- codes");
  assert.equal(cardOrBagCode("LOC-CLAMP-07"), null);
  assert.equal(cardOrBagCode("gold star"), null);
});

test("card numbers: one word with a digit", () => {
  assert.equal(cardNumberFrom("4/102"), "4/102");
  assert.equal(cardNumberFrom("XY24"), "XY24");
  assert.equal(cardNumberFrom("145/147"), "145/147");
  assert.equal(cardNumberFrom("Charizard"), null);
  assert.equal(cardNumberFrom("Charizard 4/102"), null);
  assert.equal(cardNumberFrom("4"), null);
  assert.equal(cardNumberFrom("50%"), null, "no LIKE wildcard ever");
  assert.equal(cardNumberFrom("4_102"), null);
});

test("parse: a plain search", () => {
  assert.deepEqual(parseAdminSearch("Gold Star Vaporeon"), {
    text: "Gold Star Vaporeon", words: ["gold", "star", "vaporeon"], orderNumber: null, dropoffNumber: null,
    phoneDigits: null, code: null, cardNumber: null,
  });
  assert.deepEqual(parseAdminSearch("   ").words, []);
});

// ─── fuzzy.ts ────────────────────────────────────────────────────────────

test("match text: accents, marks and punctuation", () => {
  assert.equal(matchText("Pokémon  Rayquaza&Deoxys"), "pokemon rayquaza deoxys");
  assert.deepEqual(matchTokens("Garchomp 145/147"), ["garchomp", "145", "147"]);
  assert.deepEqual(matchTokens(null), []);
});

test("optimal string alignment distance", () => {
  assert.equal(osaDistance("vaporeon", "vaperon"), 2);
  assert.equal(osaDistance("zekrom", "zecrom"), 1);
  assert.equal(osaDistance("pikachu", "pikahcu"), 1, "two letters swapped is one edit");
  assert.equal(osaDistance("charizard", "charizard"), 0);
  assert.equal(osaDistance("", "mew"), 3);
  assert.equal(osaDistance("charizard", "mew", 2), 3, "stops past the limit");
  assert.equal(osaDistance("abcdef", "ghijkl", 1), 2);
});

test("allowed edits grow with the word", () => {
  assert.deepEqual([3, 4, 7, 8, 12].map(allowedEdits), [0, 1, 1, 2, 2]);
});

test("skeleton: the same consonants", () => {
  assert.equal(skeleton("vaporeon"), "vprn");
  assert.equal(skeleton("Vaperon"), "vprn");
  assert.equal(skeleton("zekrom"), skeleton("zecrom"));
  assert.equal(skeleton("Umbreon"), "umbrn");
  assert.equal(skeleton("jigglypuff"), "jglpf");
  assert.equal(skeleton(""), "");
});

test("word hits", () => {
  const t = matchTokens("Vaperon Gold Star");
  assert.equal(wordHit("gold", t), "exact");
  assert.equal(wordHit("vaporeon", t), "typo");
  assert.equal(wordHit("go", t), null, "under 3 letters: only the word itself");
  assert.equal(wordHit("lalchan", matchTokens("Steven Lalchand")), "prefix");
  assert.equal(wordHit("rizard", matchTokens("Charizard EX")), "inside");
  assert.equal(wordHit("goldstar", matchTokens("Charizard gold star")), "exact", "two words run together");
  assert.equal(wordHit("vaperonn", matchTokens("Vaporeon 12/64")), "sound", "3 edits off, the same consonants");
  assert.equal(wordHit("vaporean", matchTokens("Vaporeon 12/64")), "typo");
  assert.equal(wordHit("12", matchTokens("Vaporeon 13/64")), null, "numbers are never close");
  assert.equal(wordHit("charizard", matchTokens("Charmeleon Delta")), null);
  assert.equal(wordHit("pikachu", matchTokens("Pichu")), null);
});

test("close match score: every word, give or take a typo", () => {
  assert.ok(closeMatchScore("vaporeon", "Vaperon Gold Star")! > 0.5);
  assert.ok(closeMatchScore("gold star vaporeon", "Vaperon Gold Star")! > closeMatchScore("vaporeon", "Vaperon Gold Star")!);
  assert.ok(closeMatchScore("zekrom", "zecrom EX") !== null);
  assert.equal(closeMatchScore("gold star vaporeon", "Charizard Gold Star"), null, "vaporeon isn't in it");
  assert.equal(closeMatchScore("charizard", "Charmeleon Delta"), null);
  assert.equal(closeMatchScore("stevan lalchan", "Stephen Smith"), null);
  assert.ok(closeMatchScore("stevan lalchand", "Steven Lalchand") !== null);
  assert.equal(closeMatchScore("charizard v", "Charizard VMAX"), null, "a one-letter word must be there as it is");
  assert.ok(closeMatchScore("charizard v", "Charizard V") !== null);
  assert.equal(closeMatchScore("", "Charizard"), null);
  assert.equal(closeMatchScore("charizard", ""), null);
  assert.equal(closeMatchScore("vaporeon", "Vaporeon 12/64"), 1);
});

test("close query words and any word hits", () => {
  assert.deepEqual(closeQueryWords("Gold-Star  gold Vaporeon!"), ["gold", "star", "vaporeon"]);
  assert.ok(anyWordHits("steven vaporeon", "Vaperon Gold Star"));
  assert.ok(!anyWordHits("steven", "Vaperon Gold Star"));
});

test("loose pattern (before the migration): vowels optional, letters repeated, safe characters only", () => {
  const p = looseWordPattern("vaporeon")!;
  assert.equal(p, "v+[aeiouy]*p+[aeiouy]*r+[aeiouy]*n+");
  const re = new RegExp(p, "i");
  assert.ok(re.test("Vaperon Gold Star"));
  assert.ok(re.test("Vaporeon 12/64"));
  assert.ok(!re.test("Vileplume"));
  const z = new RegExp(looseWordPattern("zekrom")!, "i");
  assert.ok(z.test("zecrom EX"));
  assert.ok(/^[a-z0-9+*[\]]+$/.test(looseWordPattern("charizard")!), "only letters, digits, + * [ ]");
  assert.equal(looseWordPattern("mew"), null);
  assert.equal(looseWordPattern("2580"), null);
  assert.equal(looseWordPattern("ポケモン"), null);
  assert.equal(looseWordPattern("aeiou"), null, "too few consonants");
});

test("ranking close matches: checked, grouped per order, exact matches left out", () => {
  const rows: CloseCandidate[] = [
    { orderId: "o-2580", cardId: "c-1", cardName: "Vaperon Gold Star", customerName: "Steven Lalchand" },
    { orderId: "o-2603", cardId: "c-2", cardName: "Vaporeon 12/64", customerName: "Pat Collector" },
    { orderId: "o-2600", cardId: "c-3", cardName: "Charmeleon Delta", customerName: "Stephen Smith" },
    { orderId: "o-2577", cardId: "c-4", cardName: "gold star charizard", customerName: "chris g" },
    { orderId: "o-2580", cardId: null, cardName: null, customerName: "Steven Lalchand" },
  ];
  const m = rankCloseMatches("vaporeon", rows, new Set(["o-2603"]));
  assert.deepEqual(m.map((x) => x.orderId), ["o-2580"]);
  assert.deepEqual(m[0].cards, [{ id: "c-1", name: "Vaperon Gold Star" }]);
  assert.equal(m[0].byName, false);

  const mixed = rankCloseMatches("steven vaporeon", rows);
  assert.deepEqual(mixed.map((x) => x.orderId), ["o-2580"]);
  assert.deepEqual(mixed[0].cards.map((c) => c.id), ["c-1"]);

  const name = rankCloseMatches("stevan lalchand", rows);
  assert.deepEqual(name.map((x) => x.orderId), ["o-2580"]);
  assert.equal(name[0].byName, true);
  assert.deepEqual(name[0].cards, [], "a card isn't listed when only the name matches");

  const all = rankCloseMatches("vaporeon", rows, new Set(), 1);
  assert.equal(all.length, 1, "limit");
  assert.equal(all[0].orderId, "o-2603", "best first: the exact spelling scores 1");
  assert.deepEqual(rankCloseMatches("vaporeon", []), []);
});
