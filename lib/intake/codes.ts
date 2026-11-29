import { siteUrl } from "@/lib/site-url";

/**
 * Order codes, Card IDs, Bag IDs and the QR links that point at them. Pure
 * (safe in client components and tests).
 *
 *   Order    <order_number>                   CD-2549 (orders.order_number: 'CD-' || a sequence)
 *   Card ID  <order_number>-<seq>             CD-2549-03 (2 digits, 3+ from 100)
 *   Bag ID   <order_number>-<letter><batch>   CD-2549-P, second Platinum batch CD-2549-P2
 *   Place    LOC-<SLUG>                       LOC-HUMIDOR, LOC-SHELF-20261207, LOC-DONE, LOC-SHIP
 *   QR       HTTPS://<SITE>/Q/<CODE>          all upper case (QR alphanumeric mode keeps it small)
 *
 * They never overlap: a place code starts with "LOC-" (order numbers are
 * always "CD-" and a number), an order code has two parts, Card and Bag IDs
 * three (the last part all digits for a card, a letter for a bag).
 */

/** One letter per tier for Bag IDs; anything else is "U". */
export const TIER_LETTERS: Readonly<Record<string, string>> = {
  regular: "B",        // Bronze
  expedited: "S",      // Silver
  premium: "G",        // Gold
  ultra_premium: "P",  // Platinum
  elite: "D",          // Diamond
  fast_pass: "F",      // Fast Pass
  prep: "R",           // PSA Prep
  dng: "X",            // DO NOT WORK / DNG (staff only, $0)
};

/** Built-in tier names; the pages prefer restoration_settings.display_name when it exists. */
export const TIER_NAMES: Readonly<Record<string, string>> = {
  regular: "Bronze",
  expedited: "Silver",
  premium: "Gold",
  ultra_premium: "Platinum",
  elite: "Diamond",
  fast_pass: "Fast Pass",
  prep: "Prep",
  dng: "DO NOT WORK / DNG",
};

/**
 * Bag and label order: fastest tier first, prep, then DO NOT WORK / DNG (its
 * own bag, listed apart), unknown tiers after.
 */
export const TIER_ORDER: readonly string[] = ["fast_pass", "elite", "ultra_premium", "premium", "expedited", "regular", "prep", "dng"];

/**
 * DO NOT WORK / DNG (owner, Nov 29 2026: "on some dropoff orders, there are
 * cards we simply dont work on ... can we have one that says "DO NOT
 * WORK/DNG" and costs $0"): a card-level tier staff pick for a card that
 * isn't worked on. It is tracked like any card (Card ID, photos, place) in
 * its own bag (letter X), costs $0, gets no step, no Done and no due date,
 * and goes back to the customer as is, in another bag's package. Staff only:
 * it is never in restoration_settings, the public tier lists or a checkout,
 * and never an order's restoration_tier. The work rule is in
 * lib/intake/no-work.ts.
 */
export const DNG_TIER = "dng";
/** "DO NOT WORK / DNG", exactly as staff see it in every tier list. */
export const DNG_TIER_NAME = TIER_NAMES[DNG_TIER];

/** The DO NOT WORK / DNG tier (cards.tier 'dng', any case or spacing)? */
export function isDngTier(tier: string | null | undefined): boolean {
  return (tier ?? "").trim().toLowerCase() === DNG_TIER;
}

/** A stored tier as lib/intake uses it: trimmed, 'prep_standard' -> 'prep', blank -> null. */
export function normalizeTier(tier: string | null | undefined): string | null {
  const t = (tier ?? "").trim();
  if (!t) return null;
  if (t.toLowerCase() === "dng") return "dng";
  return t === "prep_standard" ? "prep" : t;
}

/**
 * The card tiers (cards.tier) that follow the order's tier when it changes
 * from `from`: the old order tier, and for a prep order both names of prep
 * ('prep', 'prep_standard'). A prep card on a restoration order (or on an
 * order with no tier) keeps its tier: it is PSA prep only, in its own Prep bag
 * (owner, Nov 28 2026: "make it so when orders have preps and restorations it
 * prints two labels for the baggys"; before, every prep card took the order's
 * new tier and landed in the restoration bag). Used by PATCH
 * /api/admin/orders/[id]/tier (lib/intake/retier.ts) and the pages that ask first.
 */
export function followingTiers(from: string | null): string[] {
  if (!from) return [];
  return normalizeTier(from) === "prep" ? [...new Set([from, "prep", "prep_standard"])] : [from];
}

/** The tier a card is worked under: its own, else the order's. */
export function effectiveTier(cardTier: string | null | undefined, orderTier: string | null | undefined): string | null {
  return normalizeTier(cardTier) ?? normalizeTier(orderTier);
}

export function tierLetter(tier: string | null | undefined): string {
  const t = normalizeTier(tier);
  return (t && TIER_LETTERS[t]) || "U";
}

/** "Gold", "Prep"; `names` (tier -> display name) overrides the built-in names. */
export function tierDisplayName(tier: string | null | undefined, names?: Readonly<Record<string, string>>): string {
  const t = normalizeTier(tier);
  if (!t) return "No tier";
  return names?.[t] || TIER_NAMES[t] || t;
}

/** Sort key for tiers (TIER_ORDER, then by name). */
export function tierRank(tier: string | null | undefined): number {
  const i = TIER_ORDER.indexOf(normalizeTier(tier) ?? "");
  return i === -1 ? TIER_ORDER.length : i;
}

function orderPrefix(orderNumber: string): string {
  const n = orderNumber.trim().toUpperCase();
  if (!n) throw new Error("An order number is required for a Card or Bag ID");
  return n;
}

/** Card ID: "CD-2549-03" (seq 3), "CD-2549-104" (seq 104). */
export function cardCode(orderNumber: string, seq: number): string {
  if (!Number.isInteger(seq) || seq < 1) throw new Error(`Invalid card number ${seq}`);
  return `${orderPrefix(orderNumber)}-${String(seq).padStart(2, "0")}`;
}

/** Bag ID: "CD-2549-P" (batch 1), "CD-2549-P2" (batch 2). */
export function bagCode(orderNumber: string, tier: string | null | undefined, batch = 1): string {
  if (!Number.isInteger(batch) || batch < 1) throw new Error(`Invalid bag batch ${batch}`);
  return `${orderPrefix(orderNumber)}-${tierLetter(tier)}${batch > 1 ? batch : ""}`;
}

/**
 * A scanned, typed or pasted code as stored: upper case, no "#", the code part
 * of a pasted QR link (".../q/cd-2549-03"), spaces read as the dashes
 * ("CD 2549 03" -> "CD-2549-03", "cd 2549" -> "CD-2549") and an order number
 * typed without its dash ("cd2549" -> "CD-2549"). Returns "" when what is left
 * isn't a plausible code (letters, digits and dashes, at least one dash): a
 * bare number ("2549", "#2549") is never a code, since it could as well be a
 * kit order (K2549) or anything else.
 */
export function normalizeCode(raw: string | null | undefined): string {
  let s = String(raw ?? "").trim();
  try {
    s = decodeURIComponent(s);
  } catch {
    // keep it as typed
  }
  const link = /\/q\/([^/?#]+)/i.exec(s);
  if (link) s = link[1];
  s = s.trim().replace(/^#+\s*/, "").toUpperCase()
    .replace(/\s*-\s*/g, "-")
    .replace(/\s+/g, "-")
    // Order numbers are always 'CD-' || a number (generate_order_number())
    .replace(/^CD(?=\d)/, "CD-");
  return /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(s) && s.length <= 40 ? s : "";
}

export type CodeKind = "order" | "card" | "bag" | "location";

/** Place codes: "LOC-" and an upper-case slug, at most 40 characters in all (LOC-HUMIDOR). */
export const LOCATION_CODE_PREFIX = "LOC-";
const LOCATION_CODE = /^LOC-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

/** A normalized place code (LOC-HUMIDOR, LOC-SHELF-20261207)? */
export function isLocationCode(code: string): boolean {
  return LOCATION_CODE.test(code) && code.length <= 40;
}

/**
 * What a normalized code looks like: a place (LOC-HUMIDOR), an order code
 * (the order number, CD-2549), a Card ID (CD-2549-03), a Bag ID (CD-2549-P,
 * CD-2549-P2), or none of them (null). A place is checked first: "LOC-2026-12"
 * would otherwise read as a Card ID.
 */
export function codeKind(code: string): CodeKind | null {
  if (isLocationCode(code)) return "location";
  if (/^[A-Z]+-\d+$/.test(code)) return "order";
  if (/^[A-Z]+-\d+-\d{2,}$/.test(code)) return "card";
  if (/^[A-Z]+-\d+-[A-Z]\d*$/.test(code)) return "bag";
  return null;
}

/**
 * The photos page (app/admin/receiving/[orderId]/photos): every card of the
 * order, or with `bagId` only that bag's cards (?bag=<bagId>).
 */
export function orderPhotosPath(orderId: string, bagId?: string | null): string {
  const base = `/admin/receiving/${encodeURIComponent(orderId)}/photos`;
  return bagId ? `${base}?bag=${encodeURIComponent(bagId)}` : base;
}

/**
 * The page a bag or order QR opens (owner, Nov 25 2026: "a page that is very
 * simple"): the customer, their order and its cards, with "Move all N cards
 * to my desk" (app/admin/receiving/open/[code]). `code` is the Bag ID or the
 * order number: /admin/receiving/open/CD-2549-P, /admin/receiving/open/CD-2549.
 */
export function openCodePath(code: string): string {
  return `/admin/receiving/open/${encodeURIComponent(normalizeCode(code) || code.trim().toUpperCase())}`;
}

/**
 * The packing page of one bag (app/admin/receiving/pack/[code]): the ship
 * check by eye, then "Buy return label", print, "Mark shipped" ("ship each
 * bag when done", owner, Nov 25 2026). `code` is the Bag ID, any case:
 * /admin/receiving/pack/CD-2549-P.
 */
export function packCodePath(code: string): string {
  return `/admin/receiving/pack/${encodeURIComponent(normalizeCode(code) || code.trim().toUpperCase())}`;
}

/**
 * The admin page a scanned code opens (app/q/[code]/route.ts), from what
 * resolveCode found: `id` is the order's, card's or bag's id, `orderId` its
 * order's, `code` the normalized code.
 *   Order code  CD-2549     -> the scan landing        /admin/receiving/open/CD-2549
 *   Bag ID      CD-2549-P   -> the scan landing        /admin/receiving/open/CD-2549-P
 *                              (without `code`: the photos pages as before, /admin/receiving/<orderId>/photos[?bag=<bagId>],
 *                              or the bag page, /admin/receiving/bag/<bagId>, if its order is unknown too)
 *   Card ID     CD-2549-03  -> the card page           /admin/receiving/card/<cardId>
 *   Place       LOC-HUMIDOR -> the Scan page, at that place  /admin/scan?loc=LOC-HUMIDOR
 *                              (`code` is the place code; `id` is used when it's missing)
 * Labels already printed open the scan landing with no reprint: their QR is /q/<Bag ID>.
 */
export function codeTargetPath(kind: CodeKind, id: string, orderId?: string | null, code?: string | null): string {
  if (kind === "location") return scanPathForLocation(code || id);
  if (kind === "order" || kind === "bag") {
    const c = normalizeCode(code);
    if (c && codeKind(c) === kind) return openCodePath(c);
  }
  if (kind === "order") return orderPhotosPath(orderId || id);
  if (kind === "bag") return orderId ? orderPhotosPath(orderId, id) : `/admin/receiving/bag/${encodeURIComponent(id)}`;
  return `/admin/receiving/card/${encodeURIComponent(id)}`;
}

/**
 * The order code inside a Bag ID: "CD-2549-P" -> "CD-2549", "CD-2549-G2" ->
 * "CD-2549" (null for any other code). A Bag ID is its order number, a dash,
 * the tier letter and the batch.
 */
export function bagOrderCode(code: string): string | null {
  const c = normalizeCode(code);
  if (!c || codeKind(c) !== "bag") return null;
  return c.slice(0, c.lastIndexOf("-"));
}

/**
 * Where a scanned Bag ID goes once that bag no longer exists (its cards moved
 * to another tier's bag, lib/intake/retier.ts) but its order does: the
 * order's scan landing with a note, /admin/receiving/open/CD-2549?gone=CD-2549-P.
 */
export function removedBagPath(orderCode: string, bagCode: string): string {
  return `${openCodePath(orderCode)}?gone=${encodeURIComponent(normalizeCode(bagCode) || bagCode.trim().toUpperCase())}`;
}

/**
 * The note on an order's scan landing opened from a removed bag's QR
 * (`?gone=`): "Bag CD-2549-P no longer exists: its cards moved." when the
 * order's history says a tier change emptied and removed it (`movedCodes`),
 * else "There's no bag CD-2549-P on this order now." Only for a Bag ID of
 * that order that the order doesn't have; null otherwise.
 */
export function removedBagNote(
  gone: string | null | undefined,
  orderNumber: string,
  bagCodes: readonly string[],
  movedCodes: readonly string[] = [],
): string | null {
  const code = normalizeCode(gone);
  if (!code || bagOrderCode(code) !== normalizeCode(orderNumber)) return null;
  if (bagCodes.some((b) => normalizeCode(b) === code)) return null;
  return movedCodes.some((b) => normalizeCode(b) === code)
    ? `Bag ${code} no longer exists: its cards moved.`
    : `There's no bag ${code} on this order now.`;
}

/** The Scan page ready to move things to a place: /admin/scan?loc=LOC-HUMIDOR. */
export function scanPathForLocation(code: string): string {
  return `/admin/scan?loc=${encodeURIComponent(normalizeCode(code) || code.trim().toUpperCase())}`;
}

/** The path a QR opens on this site (lower-case /q; the /Q mirror also works). */
export function qrPath(code: string): string {
  return `/q/${encodeURIComponent(normalizeCode(code) || code.trim().toUpperCase())}`;
}

/**
 * What an order, card, bag or place QR encodes: the site's /q/<CODE> link, all upper
 * case, so the QR uses alphanumeric mode. qrUrl(order.order_number) is the
 * order label's QR ("HTTPS://THECARDDOC1.COM/Q/CD-2549"); qrUrl(card_code)
 * ".../Q/CD-2549-03". Stable: it never contains an image or other temporary URL.
 */
export function qrUrl(code: string): string {
  return `${siteUrl()}${qrPath(code)}`.toUpperCase();
}

type SeqCard = { id: string; created_at: string | null; card_seq: number | null };

/** A timestamptz as a sortable string with microseconds (Date.parse keeps only milliseconds). */
function timeKey(ts: string | null): string {
  if (!ts) return "";
  const frac = (/\.(\d+)/.exec(ts)?.[1] ?? "").padEnd(6, "0").slice(0, 6);
  const ms = Date.parse(ts.replace(/\.\d+/, ""));
  if (Number.isNaN(ms)) return ts;
  return `${String(ms).padStart(16, "0")}${frac}`;
}

/** Cards in the order they get numbers: (created_at, id), as in the database. */
export function compareCardsForSeq(a: SeqCard, b: SeqCard): number {
  const ta = timeKey(a.created_at);
  const tb = timeKey(b.created_at);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Numbers for an order's cards that don't have one yet, after the highest
 * number already used, in (created_at, id) order. Existing numbers are never
 * changed or reused.
 */
export function nextCardSeqs(cards: readonly SeqCard[]): { id: string; seq: number }[] {
  let max = 0;
  for (const c of cards) if (c.card_seq != null && c.card_seq > max) max = c.card_seq;
  return cards
    .filter((c) => c.card_seq == null)
    .sort(compareCardsForSeq)
    .map((c) => ({ id: c.id, seq: ++max }));
}
