/** A place's search box (the Cracked pile, a desk): lib/intake/tracking/card-search.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterPlaceCards, looksLikeScannedLink, matchesPlaceSearch, placeSearchCountText, placeSearchEmptyText, placeSearchTerms,
} from "@/lib/intake/tracking/card-search";

type Card = { code: string | null; name: string | null; set: string | null; year: string | null; customer: string | null; orderNumber: string; bagCode: string | null; tierName: string };

const cards: Card[] = [
  { code: "CD-2549-03", name: "Charizard Holo", set: "Base Set", year: "1999", customer: "Jason Guerrero", orderNumber: "CD-2549", bagCode: "CD-2549-P", tierName: "Platinum" },
  { code: "CD-2621-01", name: "Pikachu Illustrator", set: null, year: "1998", customer: "Ana Peña", orderNumber: "CD-2621", bagCode: "CD-2621-G", tierName: "Gold" },
  { code: null, name: "Blastoise", set: "Base Set", year: "1999", customer: "Sam Lee", orderNumber: "CD-2614", bagCode: null, tierName: "Silver" },
];
const fields = (c: Card) => [c.code, c.name, c.set, c.year, c.customer, c.orderNumber, c.bagCode, c.tierName];
const names = (list: Card[]) => list.map((c) => c.name);

test("an empty box shows every card", () => {
  assert.deepEqual(placeSearchTerms(""), []);
  assert.deepEqual(placeSearchTerms("   "), []);
  assert.deepEqual(placeSearchTerms(null), []);
  assert.deepEqual(names(filterPlaceCards(cards, "  ", fields)), ["Charizard Holo", "Pikachu Illustrator", "Blastoise"]);
});

test("a name, part of a name, or a customer finds the card, any case", () => {
  assert.deepEqual(names(filterPlaceCards(cards, "zard", fields)), ["Charizard Holo"]);
  assert.deepEqual(names(filterPlaceCards(cards, "PIKACHU", fields)), ["Pikachu Illustrator"]);
  assert.deepEqual(names(filterPlaceCards(cards, "guerrero", fields)), ["Charizard Holo"]);
  assert.deepEqual(names(filterPlaceCards(cards, "base set", fields)), ["Charizard Holo", "Blastoise"]);
  assert.deepEqual(names(filterPlaceCards(cards, "gold", fields)), ["Pikachu Illustrator"]);
});

test("every word must match, each in any field", () => {
  assert.deepEqual(names(filterPlaceCards(cards, "base 1999 sam", fields)), ["Blastoise"]);
  assert.deepEqual(names(filterPlaceCards(cards, "charizard sam", fields)), []);
});

test("codes match without dashes or spaces, and an order number finds its cards", () => {
  assert.deepEqual(names(filterPlaceCards(cards, "254903", fields)), ["Charizard Holo"]);
  assert.deepEqual(names(filterPlaceCards(cards, "cd 2621", fields)), ["Pikachu Illustrator"]);
  assert.deepEqual(names(filterPlaceCards(cards, "CD-2614", fields)), ["Blastoise"]);
  assert.deepEqual(names(filterPlaceCards(cards, "2549-p", fields)), ["Charizard Holo"]);
});

test("accents don't matter", () => {
  assert.deepEqual(names(filterPlaceCards(cards, "pena", fields)), ["Pikachu Illustrator"]);
  assert.deepEqual(names(filterPlaceCards(cards, "Peña", fields)), ["Pikachu Illustrator"]);
});

test("a scanned label's link searches for its code", () => {
  assert.deepEqual(placeSearchTerms("HTTPS://THECARDDOC1.COM/Q/CD-2549-03"), ["cd254903"]);
  assert.deepEqual(names(filterPlaceCards(cards, "https://thecarddoc1.com/q/cd-2621-01", fields)), ["Pikachu Illustrator"]);
  assert.equal(looksLikeScannedLink("https://thecarddoc1.com/q/LOC-CLAMP-07"), true);
  assert.equal(looksLikeScannedLink("charizard"), false);
  assert.equal(looksLikeScannedLink("CD-2549-03"), false);
});

test("missing fields are skipped", () => {
  assert.equal(matchesPlaceSearch([null, undefined, "", "Blastoise"], ["blast"]), true);
  assert.equal(matchesPlaceSearch([null, undefined], ["blast"]), false);
  assert.equal(matchesPlaceSearch([null], []), true);
});

test("the line under the box", () => {
  assert.equal(placeSearchCountText(3, 40), "3 of 40 cards match.");
  assert.equal(placeSearchCountText(1, 40), "1 of 40 cards matches.");
  assert.equal(placeSearchCountText(1, 1), "1 of 1 card matches.");
  assert.equal(placeSearchEmptyText("  zard "), "No cards here match “zard”.");
});
