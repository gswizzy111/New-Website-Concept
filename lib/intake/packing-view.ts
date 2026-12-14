import {
  bagCodesText, CLAIM_STALE_MS, orderStatusBlock, paidPackagesText, shipModeText, TOGETHER_MONEY_NOTE,
  type BagShipment, type BagShipmentStatus, type OrderBagLabel, type PackageSummary, type PackingResponse, type ReturnShipMode, type ShipRate, type ShipTogether,
} from "@/lib/intake/shipping/types";
import type { ShipCheckCard, ShipCheckResponse } from "@/lib/intake/tracking/types";
import { packCodePath } from "@/lib/intake/codes";
import { cardOutPhrase, isBackInBag } from "@/lib/intake/tracking/bag-home";
import { trackingLink } from "@/lib/tracking-carrier";
import { HIDDEN_CHECKOUT_CARRIERS } from "@/lib/checkout-carriers";

/**
 * The packing page (app/admin/receiving/pack/[code], one bag: "ship each bag
 * when done", owner, Nov 25 2026) in plain words, without the database: the
 * ship check by eye, the one thing to press next, what the API's answers
 * mean, and each package of the order. Pure: safe in client components and
 * tests (tests/intake/packing-view.test.ts). The ship queue and the admin
 * order page use the package words too.
 */

/** What the page shows beyond the packing API, read on the server (pack/[code]/_lib/load.ts). */
export type PackCardExtra = {
  /** A small photo (receiving photo, else the customer's, else the catalog picture), or null. */
  photo: string | null;
  /** "1999 · Base Set · #4/102" */
  details: string;
  /** The card page: /admin/receiving/card/<id>. */
  cardUrl: string;
};

export type PackLinks = {
  /** The admin order page. */
  order: string;
  /** The order page's Shipping card (#shipping). */
  shipping: string;
  /** The ship check page for this bag (Mark done, Taken out). */
  shipCheck: string;
  /** The scan landing of this bag (/admin/receiving/open/<Bag ID>). */
  open: string;
};

export type PackExtras = {
  customerEmail: string | null;
  /** "Philadelphia, PA, US" (city, state, country of the return address), or null. */
  shipTo: string | null;
  /** "USPS Priority Mail": the service the customer paid for, or null. */
  paidService: string | null;
  cards: Record<string, PackCardExtra>;
  links: PackLinks;
};

export const cardsText = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;

/** "Philadelphia, PA, US" from the order's return address (city, state, country), or null. */
export function shipToText(addr: Record<string, string | null | undefined> | null | undefined): string | null {
  if (!addr || typeof addr !== "object") return null;
  const country = addr.country || (addr.street1 ? "US" : "");
  const text = [addr.city, addr.state, country].map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean).join(", ");
  return text || null;
}

// ─── The check ──────────────────────────────────────────────────────────

export type CheckTone = "ok" | "bad" | "warn" | "refunded" | "dng";

/** The card was refunded (ShipCheckCard.refunded; older answers: its status). */
export const isRefundedCheckCard = (c: Pick<ShipCheckCard, "status" | "refunded">): boolean => c.refunded ?? c.status === "refunded";

/** The card is DO NOT WORK / DNG (ShipCheckCard.dng, else its status): it goes back as it is. */
export const isDngCheckCard = (c: Pick<ShipCheckCard, "status" | "dng" | "refunded">): boolean =>
  !isRefundedCheckCard(c) && (c.dng ?? c.status === "dng");

/**
 * A card's big ✓ / ✗ in words: "Done", "Still in CLAMP 07" (a done card out
 * of its bag: "Still on DESK", "Still on the Done shelf"), "Not done",
 * "Refunded" ("Refunded · in the bag" when it is in this bag: it goes back as
 * it is; "Refunded · still in CLAMP 07" while it is out, so the bag waits).
 */
export function checkMark(card: Pick<ShipCheckCard, "status" | "location" | "refunded" | "bagId" | "bagCode"> & { dng?: boolean }): { tone: CheckTone; text: string } {
  const where = card.location ? cardOutPhrase(card.location) : "in a holder";
  // DO NOT WORK / DNG: "DO NOT WORK · in bag CD-2549-X", "DO NOT WORK · still in CLAMP 07"
  if (isDngCheckCard(card)) {
    if (card.status === "in_slot") return { tone: "warn", text: `DO NOT WORK · still ${where}` };
    return { tone: "dng", text: card.bagCode ? `DO NOT WORK · in bag ${card.bagCode}` : "DO NOT WORK" };
  }
  if (isRefundedCheckCard(card)) {
    if (card.status === "in_slot") return { tone: "warn", text: `Refunded · still ${where}` };
    return { tone: "refunded", text: card.bagId ? "Refunded · in the bag" : "Refunded" };
  }
  if (card.status === "ok") return { tone: "ok", text: "Done" };
  if (card.status === "in_slot") return { tone: "warn", text: `Still ${where}` };
  if (card.status === "not_done") return { tone: "bad", text: "Not done" };
  return { tone: "refunded", text: "Refunded" };
}

/**
 * The cards worked on, the refunded ones and the DO NOT WORK / DNG ones
 * (both listed apart: they go back in the package as they are, owner Nov 29
 * 2026, once they are back in the bag).
 */
export function splitCheck<C extends Pick<ShipCheckCard, "status" | "refunded"> & { dng?: boolean }>(cards: readonly C[]): { live: C[]; refunded: C[]; dng: C[] } {
  return {
    live: cards.filter((c) => !isRefundedCheckCard(c) && !isDngCheckCard(c)),
    refunded: cards.filter(isRefundedCheckCard),
    dng: cards.filter(isDngCheckCard),
  };
}

/** Refunded or DO NOT WORK cards still out of the bag (in a holder, on a desk): the bag waits for them. */
export function refundedOut<C extends Pick<ShipCheckCard, "status" | "refunded"> & { dng?: boolean }>(cards: readonly C[]): C[] {
  const { refunded, dng } = splitCheck(cards);
  return [...refunded, ...dng].filter((c) => c.status === "in_slot");
}

/**
 * "All 3 done", "The card is done", "2 of 3 ready", "Every card was
 * refunded"; with a refunded card still out of the bag, "… · 1 refunded card
 * still out" (the bag can't ship without it).
 */
export function checkSummary(check: Pick<ShipCheckResponse, "cards">): string {
  const { live, dng } = splitCheck(check.cards);
  const out = refundedOut(check.cards).length;
  const word = dng.length && !splitCheck(check.cards).refunded.length ? "DO NOT WORK" : "refunded";
  const outText = out ? ` · ${out} ${word} ${out === 1 ? "card" : "cards"} still out` : "";
  // A DO NOT WORK bag: its cards aren't worked on ("2 DO NOT WORK cards")
  if (live.length === 0 && dng.length) return `${dng.length} DO NOT WORK ${dng.length === 1 ? "card" : "cards"}${outText}`;
  if (live.length === 0) return `Every card was refunded${outText}`;
  const ok = live.filter((c) => c.status === "ok").length;
  if (ok === live.length) return `${live.length === 1 ? "The card is done" : `All ${live.length} done`}${outText}`;
  return `${ok} of ${live.length} ready${outText}`;
}

/**
 * The packing page's check is passing: every card worked on is done and in
 * the bag, and every refunded card is in it too. A bag of DO NOT WORK cards
 * alone passes when the server says it is ready (`ready`: the order's every
 * card is DNG, so this bag is its package) and every card is in it.
 */
export function checkPasses(check: Pick<ShipCheckResponse, "cards"> & { ready?: boolean }): boolean {
  const { live, dng } = splitCheck(check.cards);
  if (live.length === 0 && dng.length) return !!check.ready && refundedOut(check.cards).length === 0;
  return live.length > 0 && live.every((c) => c.status === "ok") && refundedOut(check.cards).length === 0;
}

/**
 * The DO NOT WORK cards this package takes (PackingResponse.dngCards):
 * "2 to add · all in their bag", "1 to add · 1 still out".
 */
export function dngAddSummary(cards: readonly Pick<ShipCheckCard, "status">[]): { ok: boolean; text: string } {
  const out = cards.filter((c) => c.status === "in_slot").length;
  const n = cards.length;
  const head = `${n} to add`;
  if (!out) return { ok: true, text: `${head} · ${n === 1 ? "in its bag" : "all in their bag"}` };
  return { ok: false, text: `${head} · ${out} still out` };
}

/**
 * A refunded order's bag (PackingResponse.refundedOrder): every card goes
 * back as it is, refunded ones too, once it is back in the bag. `ok`: all
 * of them are; "All 3 in the bag", "2 of 3 in the bag", "No card in this bag".
 */
export function refundedCheckSummary(check: Pick<ShipCheckResponse, "cards">): { ok: boolean; text: string } {
  const n = check.cards.length;
  if (n === 0) return { ok: false, text: "No card in this bag" };
  const inBag = check.cards.filter((c) => isBackInBag(c.location)).length;
  if (inBag === n) return { ok: true, text: n === 1 ? "The card is in the bag" : `All ${n} in the bag` };
  return { ok: false, text: `${inBag} of ${n} in the bag` };
}

/**
 * The packages back the customer paid for (orders.return_shipments_charged,
 * one per tier bag at checkout and add-cards: lib/return-shipping.ts):
 * "1 package paid for", "3 packages paid for", or null (no return shipping
 * paid: a drop-off, an order entered by hand, an older self-ship order).
 */
export function packagesPaidFor(order: { return_shipments_charged?: number | null; shipping_cents?: number | null }): number | null {
  const n = order.return_shipments_charged;
  if (typeof n === "number" && Number.isFinite(n) && n >= 1) return Math.floor(n);
  return (order.shipping_cents ?? 0) > 0 ? 1 : null;
}

export function packagesPaidText(paid: number | null): string {
  if (paid === null) return "No return shipping paid";
  return paid === 1 ? "1 package paid for" : `${paid} packages paid for`;
}

// ─── Money, rates, services ─────────────────────────────────────────────

/** "$9.85", or null when unknown. */
export function money(cents: number | null | undefined): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return null;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** "USPS Priority Mail" (carrier and service), or null. */
export function serviceName(s: { carrier?: string | null; service?: string | null } | null | undefined): string | null {
  const text = [s?.carrier, s?.service].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  return text || null;
}

/** A Shippo rate's price: "$9.85" (US dollars), "12.40 CAD" otherwise. */
export function ratePrice(r: Pick<ShipRate, "amount" | "currency">): string {
  const n = Number.parseFloat(r.amount);
  if (!Number.isFinite(n)) return r.amount;
  return !r.currency || r.currency === "USD" ? `$${n.toFixed(2)}` : `${n.toFixed(2)} ${r.currency}`;
}

/** "USPS Priority Mail · 2 days · $9.85" */
export function rateText(r: ShipRate): string {
  const days = typeof r.days === "number" && r.days > 0 ? `${r.days} ${r.days === 1 ? "day" : "days"}` : null;
  return [serviceName({ carrier: r.provider, service: r.service }), days, ratePrice(r)].filter(Boolean).join(" · ");
}

/** The rate one tap buys: the one the customer paid for, else the cheapest (rates come cheapest first). */
export function defaultRate(rates: readonly ShipRate[]): ShipRate | null {
  return rates.find((r) => r.paid) ?? rates[0] ?? null;
}

/** Under "Buy return label": what one tap buys, before the rates are asked for. */
export function oneTapText(paidService: string | null): string {
  // A carrier hidden at checkout can't buy labels (lib/checkout-carriers.ts), so the cheapest other rate is bought
  const hidden = paidService ? HIDDEN_CHECKOUT_CARRIERS.find((c) => paidService.toUpperCase().startsWith(`${c.toUpperCase()} `)) : undefined;
  if (paidService && hidden) return `Buys the cheapest USPS rate. The customer paid for ${paidService}, but ${hidden} labels can't be bought right now.`;
  return paidService
    ? `Buys ${paidService}, what the customer paid for.`
    : "Buys the cheapest rate (the order has no shipping service saved).";
}

// ─── What to press next ─────────────────────────────────────────────────

/** A purchase that started more than 2 minutes ago and never finished. */
export function isStaleClaim(s: Pick<BagShipment, "status" | "claimedAt"> | null | undefined, now: number): boolean {
  if (!s || s.status !== "claimed") return false;
  const t = Date.parse(s.claimedAt);
  return Number.isFinite(t) && now - t >= CLAIM_STALE_MS;
}

export type PackFix = { href: string; text: string; external?: boolean };

export type PackState =
  | { kind: "buy" }
  | { kind: "print_and_ship"; shipment: BagShipment }
  | { kind: "shipped"; shipment: BagShipment; delivered: boolean }
  | {
      kind: "wait";
      reason: string;
      stale: boolean;
      /** A label Shippo sold that the bag didn't keep: show it and offer "Save this label" (POST {}: buys nothing). */
      unsavedLabel: string | null;
    }
  | { kind: "blocked"; reason: string; fixes: PackFix[] };

/** Where to fix what stops the label, in the order the API checks it (lib/intake/shipping/bag-shipments.ts loadPacking). */
export function blockFixes(p: Pick<PackingResponse, "shipmentsReady" | "orderLabel" | "order" | "check">, links: PackLinks): PackFix[] {
  if (!p.shipmentsReady) return [];
  if (p.orderLabel) {
    return [
      { href: p.orderLabel.labelUrl, text: "Open the order's label", external: true },
      { href: links.shipping, text: "Open the order's shipping" },
    ];
  }
  if (orderStatusBlock(p.order.status)) return [{ href: links.order, text: "Open the order" }];
  if (!p.check.ready) {
    // Every card refunded (and in the bag): nothing to fix here
    if (splitCheck(p.check.cards).live.length === 0 && refundedOut(p.check.cards).length === 0) return [{ href: links.order, text: "Open the order" }];
    return [
      { href: links.shipCheck, text: "Fix it on the ship check" },
      { href: links.open, text: "Open the bag" },
    ];
  }
  if (!p.order.hasAddress) return [{ href: links.order, text: "Add the address on the order page" }];
  return [{ href: links.order, text: "Open the order" }];
}

/** The page's one step, from the API's `next`. */
export function packState(p: PackingResponse, links: PackLinks, now: number): PackState {
  const s = p.shipment;
  if (p.next === "buy") return { kind: "buy" };
  if (p.next === "print_and_ship" && s) return { kind: "print_and_ship", shipment: s };
  if ((p.next === "shipped" || p.next === "delivered") && s) return { kind: "shipped", shipment: s, delivered: p.next === "delivered" };
  if (p.next === "wait") {
    const unsaved = p.unsavedLabel?.labelUrl;
    return {
      kind: "wait",
      reason: p.blocked ?? "This bag's label is being bought right now. Wait a few seconds, then try again.",
      stale: isStaleClaim(s, now),
      unsavedLabel: typeof unsaved === "string" && /^https?:\/\//i.test(unsaved) ? unsaved : null,
    };
  }
  return { kind: "blocked", reason: p.blocked ?? "This bag can't ship yet.", fixes: blockFixes(p, links) };
}

// ─── The API's answers ──────────────────────────────────────────────────

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export type BuyOutcome =
  | { ok: true; message: string; shipment: BagShipment }
  | {
      ok: false;
      message: string;
      /** 409 staleClaim: offer "Try again" with retryStaleClaim (after the warning). */
      stale: boolean;
      /** 500 unsaved: the label Shippo sold but the bag didn't keep: show it, never buy another. */
      labelUrl: string | null;
    };

/** POST /api/admin/intake/bags/<id>/ship-label's answer for the page (errors shown as the API words them). */
export function buyOutcome(status: number, body: unknown): BuyOutcome {
  const b = obj(body);
  if (status === 200 && b.shipment && typeof b.shipment === "object") {
    return { ok: true, message: typeof b.message === "string" && b.message ? b.message : "Label bought.", shipment: b.shipment as BagShipment };
  }
  return {
    ok: false,
    message: typeof b.error === "string" && b.error ? b.error : `Couldn't buy the label (HTTP ${status}). Nothing was changed on this page: reload to check.`,
    stale: b.staleClaim === true,
    labelUrl: typeof b.labelUrl === "string" && /^https?:\/\//i.test(b.labelUrl) ? b.labelUrl : null,
  };
}

/** POST /api/admin/intake/bags/<id>/shipped's answer: the ready-to-show sentence, or the error as is. */
export function shipOutcome(status: number, body: unknown): { ok: boolean; message: string } {
  const b = obj(body);
  if (status === 200 && b.shipment) {
    return { ok: true, message: typeof b.message === "string" && b.message ? b.message : "Marked shipped." };
  }
  return { ok: false, message: typeof b.error === "string" && b.error ? b.error : `Couldn't mark it shipped (HTTP ${status}). Reload to check.` };
}

/** GET's error (the page then keeps what it showed). */
export function readError(status: number, body: unknown): string {
  const b = obj(body);
  return typeof b.error === "string" && b.error ? b.error : `Couldn't check this bag again (HTTP ${status}).`;
}

/**
 * Mark shipped's question: says the customer will be emailed the tracking.
 * `packageBags`: the Bag IDs in one package (shipped together): every one of
 * them is marked shipped, with ONE email.
 */
export function markShippedQuestion(email: string | null, packageBags?: readonly string[] | null): string {
  const what = packageBags && packageBags.length > 1 ? `this package (bags ${bagCodesText(packageBags)})` : "this bag";
  return email
    ? `Mark ${what} shipped? The customer will be emailed the tracking number (${email}).`
    : `Mark ${what} shipped? This order has no email address, so the customer won't be emailed the tracking.`;
}

/** Before buying again after a purchase that never finished. */
export const STALE_RETRY_QUESTION =
  "Only try again if Shippo's label history has no label for this bag. If the first purchase did go through, trying again buys a second label and you pay for both.";

/** "Nov 25, 3:10 PM" (New York), or null. */
export function whenText(iso: string | null | undefined): string | null {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
}

/** "Sat, Nov 28" (the New York day), or null. */
export function dayText(iso: string | null | undefined): string | null {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/New_York" });
}

/** The carrier's tracking page for a package (the one Shippo gave, else one built from the number), or null. */
export function trackingHref(s: { trackingNumber: string | null; carrier?: string | null; trackingUrl?: string | null }): string | null {
  return s.trackingNumber ? trackingLink(s.trackingNumber, s.carrier ?? null, s.trackingUrl ?? null) : null;
}

// ─── The order's packages ───────────────────────────────────────────────

export type PackageTone = "done" | "label" | "ready" | "work";

/** A package's state in words: "Shipped", "Label bought, not shipped", "Ready to pack", "2 of 3 done". */
export function packageStatus(p: { status: BagShipmentStatus | "none"; cardCount: number; doneCount: number }): { text: string; tone: PackageTone } {
  if (p.status === "delivered") return { text: "Delivered", tone: "done" };
  if (p.status === "shipped") return { text: "Shipped", tone: "done" };
  if (p.status === "purchased") return { text: "Label bought, not shipped", tone: "label" };
  if (p.status === "claimed") return { text: "Label being bought", tone: "label" };
  if (p.cardCount > 0 && p.doneCount >= p.cardCount) return { text: "Ready to pack", tone: "ready" };
  return { text: `${p.doneCount} of ${p.cardCount} done`, tone: "work" };
}

export type PackageRow = {
  bagId: string;
  bagCode: string;
  tierName: string;
  status: { text: string; tone: PackageTone };
  trackingNumber: string | null;
  /** Its packing page. */
  href: string;
  /** The bag this page is about. */
  here: boolean;
  /** "In one package with CD-2549-S" when it shares its label with other bags, else null. */
  together: string | null;
};

export function packageRows(packages: readonly PackageSummary[], currentBagId: string | null = null): PackageRow[] {
  return packages.map((p) => ({
    bagId: p.bagId, bagCode: p.bagCode, tierName: p.tierName, status: packageStatus(p),
    trackingNumber: p.trackingNumber, href: packCodePath(p.bagCode), here: p.bagId === currentBagId,
    together: p.packageId ? packageWithText(packages.filter((x) => x.bagId !== p.bagId && x.packageId === p.packageId).map((x) => x.bagCode)) : null,
  }));
}

/** "1 of 2 packages shipped" (shipped or delivered); bags shipped together (one label) count as one package. */
export function packagesHeadline(packages: readonly (Pick<PackageSummary, "status"> & Partial<Pick<PackageSummary, "bagId" | "packageId">>)[]): string {
  const byPackage = new Map<string, Pick<PackageSummary, "status">>();
  packages.forEach((p, i) => byPackage.set(p.packageId ?? p.bagId ?? `#${i}`, p));
  const all = [...byPackage.values()];
  const sent = all.filter((p) => p.status === "shipped" || p.status === "delivered").length;
  return `${sent} of ${all.length} ${all.length === 1 ? "package" : "packages"} shipped`;
}

// ─── Ship together or separately (owner, Dec 1 2026) ────────────────────

/** "Customer chose: Everything together in one package" */
export function shipModeLine(mode: ReturnShipMode): string {
  return `Customer chose: ${shipModeText(mode)}`;
}

/** "Customer paid for 2 return packages. Combining or splitting bags doesn't refund or charge the customer anything." */
export function togetherMoneyLine(paid: number | null): string {
  return `${paidPackagesText(paid)}. ${TOGETHER_MONEY_NOTE}`;
}

/** The buy button with bags ticked to go in the same package: "Buy one label for 3 bags" (none ticked: "Buy return label"). */
export function togetherBuyText(ticked: number): string {
  return ticked > 0 ? `Buy one label for ${ticked + 1} bags` : "Buy return label";
}

/** The question before one label for several bags. */
export function togetherQuestion(codes: readonly string[], paid: number | null): string {
  return `Buy ONE return label for bags ${bagCodesText(codes)}? They go back in one package. ${togetherMoneyLine(paid)}`;
}

/** The question before shipping a bag on its own when the customer asked for one package. */
export function splitQuestion(code: string): string {
  return `The customer asked for everything in one package. Ship bag ${code} on its own now? Its label is bought now; the other bags get theirs later. ${TOGETHER_MONEY_NOTE}`;
}

/**
 * The question before a label that leaves out bags of a 'together' order
 * (`codes`: the bags in this package, `leftOut`: the ones still to ship).
 * One bag alone reads as splitQuestion.
 */
export function partialQuestion(codes: readonly string[], leftOut: readonly string[]): string {
  if (codes.length <= 1) return splitQuestion(codes[0] ?? "this bag");
  return `The customer asked for everything in one package. Ship bags ${bagCodesText(codes)} without ${bagCodesText(leftOut)}? ${leftOut.length === 1 ? "It gets its" : "They get their"} own label later. ${TOGETHER_MONEY_NOTE}`;
}

/**
 * A 'together' order's bags still to ship that a label for `inPackage` (this
 * bag and the ticked ones) would leave out: buying it splits the customer's
 * one package, so it asks first and sends `split: true`. [] otherwise.
 */
export function leftOutOf(together: Pick<ShipTogether, "mode" | "ready" | "others"> | null | undefined, ticked: readonly string[]): ShipTogether["others"] {
  if (!together?.ready || together.mode !== "together") return [];
  return together.others.filter((o) => !o.hasLabel && !ticked.includes(o.bagId));
}

/** "In one package with CD-2549-S" (the other Bag IDs of a bag's package), or null for a bag alone. */
export function packageWithText(codes: readonly string[]): string | null {
  return codes.length ? `In one package with ${bagCodesText(codes)}` : null;
}

// ─── A bag's label elsewhere (the scan landing, the Bags board) ─────────

/**
 * A bag's live label (bag_shipments claimed / purchased / shipped /
 * delivered) as the scan landing and the Bags board's Ready to ship section
 * show it. Read on the server by loadBagShipStates
 * (lib/intake/shipping/bag-states.ts); none before the migration.
 */
export type BagShipState = {
  status: "claimed" | "purchased" | "shipped" | "delivered";
  trackingNumber: string | null;
  /** The carrier's tracking page, when there is a tracking number. */
  trackingHref: string | null;
};

/** The bag has left the shop (shipped or delivered). */
export function bagSent(s: Pick<BagShipState, "status"> | null | undefined): boolean {
  return s?.status === "shipped" || s?.status === "delivered";
}

/** "Shipped · 9400111202600000000001" ("Shipped" with no tracking number), for a shipped or delivered bag. */
export function shippedText(s: Pick<BagShipState, "trackingNumber">): string {
  return s.trackingNumber ? `Shipped · ${s.trackingNumber}` : "Shipped";
}

/** A label not shipped yet, in words: "Label bought, not shipped" (purchased), "Label being bought" (claimed); null otherwise. */
export function labelStateText(s: Pick<BagShipState, "status"> | null | undefined): string | null {
  if (s?.status === "purchased" || s?.status === "claimed") return packageStatus({ status: s.status, cardCount: 0, doneCount: 0 }).text;
  return null;
}

// ─── The order page's bag rows: which tiers went, which didn't ──────────
// (owner, Dec 7 2026: "If one tier has been shipped and the other hasnt, it
// also has to be able to be seen that one order was already shipped")

type BagRowLike = Pick<OrderBagLabel, "bagId" | "bagCode" | "tierName" | "shipment" | "orderLabel">;

/**
 * The bag has left the shop: its own label shipped or delivered, or it went
 * in the package of the order's whole-order label (OrderBagLabel.orderLabel).
 */
export function bagRowSent(r: Pick<OrderBagLabel, "shipment" | "orderLabel">): boolean {
  return !!r.orderLabel || r.shipment?.status === "shipped" || r.shipment?.status === "delivered";
}

/**
 * The order page's bag rows as packages, for "1 of 2 packages shipped":
 * bags shipped together (one label) count once, and the bags that went in
 * the whole-order label's package count as that one package. `combined`:
 * some package holds more than one bag.
 */
export function bagRowPackages(rows: readonly (BagRowLike & Pick<OrderBagLabel, "packageBags">)[]): { sent: number; total: number; combined: boolean } {
  const packages = new Map<string, BagRowLike>();
  for (const r of rows) packages.set(r.orderLabel ? "order-label" : r.shipment?.packageId ?? r.bagId, r);
  const all = [...packages.values()];
  return {
    sent: all.filter(bagRowSent).length,
    total: all.length,
    combined: rows.some((r) => r.packageBags.length > 0) || rows.filter((r) => r.orderLabel).length > 1,
  };
}

/** A bag row that went in the whole-order label's package: "In the package of the order's return label, with bag CD-2383-R". */
export function orderLabelPackageText(otherCodes: readonly string[]): string {
  const head = "In the package of the order's return label";
  if (!otherCodes.length) return head;
  return `${head}, with ${otherCodes.length === 1 ? "bag" : "bags"} ${bagCodesText(otherCodes)}`;
}

/**
 * Under the order's whole-order label when it took only some bags
 * (OrderReturnShipping.orderLabelBagIds): "Covers bag CD-2383-S only. Bag
 * CD-2383-B ships with its own label below."
 */
export function orderLabelCoverText(covered: readonly string[], others: readonly string[]): string {
  const rest = others.length
    ? ` ${others.length === 1 ? "Bag" : "Bags"} ${bagCodesText(others)} ${others.length === 1 ? "ships with its own label" : "ship with their own labels"} below.`
    : "";
  if (!covered.length) return `None of the bags below went in this label's package.${rest}`;
  return `Covers ${covered.length === 1 ? "bag" : "bags"} ${bagCodesText(covered)} only.${rest}`;
}

const SENT_BACK_WORDS: Record<string, string> = { shipped_back: "Shipped Back", delivered: "Delivered" };

export type TierShipSummary = {
  /** "Silver CD-2383-S (Sat, Nov 28, delivered Sun, Dec 6)" for each bag that went. */
  shipped: string[];
  /** "Bronze CD-2383-B" ("… (label bought, not shipped)") for each bag still here. */
  notShipped: string[];
  /** The order reads Shipped Back or Delivered, but a bag hasn't shipped: the sentence that says so. */
  warning: string | null;
  /** All of it in one line. */
  text: string;
};

/**
 * The top of the order page's bag list when the order has 2+ bags and not
 * all of them went: which tiers shipped (and when), which didn't, and a
 * warning when the order's status (Shipped Back, Delivered) says it went
 * back but a bag hasn't (CD-2383: a whole-order label took Silver only, the
 * order shows Delivered, Bronze is still here). Null when every bag went,
 * or none did and the order doesn't claim otherwise.
 */
export function tierShipSummary(rows: readonly BagRowLike[], orderStatus: string | null | undefined): TierShipSummary | null {
  if (rows.length < 2) return null;
  const sent = rows.filter(bagRowSent);
  const left = rows.filter((r) => !bagRowSent(r));
  const sentBack = orderStatus ? SENT_BACK_WORDS[orderStatus] ?? null : null;
  if (!left.length || (!sent.length && !sentBack)) return null;
  const name = (r: BagRowLike) => `${r.tierName} ${r.bagCode}`;
  const shipped = sent.map((r) => {
    const on = dayText(r.orderLabel ? r.orderLabel.boughtAt : r.shipment?.shippedAt);
    const deliveredAt = r.orderLabel ? r.orderLabel.deliveredAt : r.shipment?.deliveredAt;
    const delivered = (r.orderLabel?.status ?? r.shipment?.status) === "delivered";
    const when = [on, deliveredAt && dayText(deliveredAt) ? `delivered ${dayText(deliveredAt)}` : delivered ? "delivered" : null].filter(Boolean).join(", ");
    return when ? `${name(r)} (${when})` : name(r);
  });
  const notShipped = left.map((r) => (r.shipment?.status === "purchased" ? `${name(r)} (label bought, not shipped)` : name(r)));
  const codes = left.map((r) => r.bagCode);
  const warning = sentBack
    ? `This order shows ${sentBack}, but ${codes.length === 1 ? `bag ${codes[0]} hasn't` : `bags ${bagCodesText(codes)} haven't`} shipped yet.`
    : null;
  const text = [
    warning,
    shipped.length ? `Shipped: ${shipped.join("; ")}.` : null,
    `Not shipped yet: ${notShipped.join("; ")}.`,
  ].filter(Boolean).join(" ");
  return { shipped, notShipped, warning, text };
}

/**
 * "Ship together" with the ticked bags being every bag still to ship (every
 * other bag already went): the server marks that package shipped as it is
 * bought and the order Shipped Back with its tracking (BuyBagLabelResponse
 * shippedNow).
 */
export function isLastPackage(rows: readonly (Pick<OrderBagLabel, "bagId"> & Parameters<typeof bagRowSent>[0])[], ticked: readonly string[]): boolean {
  return ticked.length >= 2 && rows.every((r) => ticked.includes(r.bagId) || bagRowSent(r));
}

/** Added to Ship together's question when the ticked bags are the order's last (isLastPackage). */
export function lastPackageNote(email: string | null): string {
  const head = "These are the order's last bags to ship: buying it marks them shipped and the order Shipped Back with this label's tracking number";
  return email
    ? `${head}, and emails the customer the tracking (${email}).`
    : `${head}. This order has no email address, so the customer won't be emailed.`;
}

// ─── Tracking entered by hand (owner, Dec 7 2026) ───────────────────────
// ("allow me to input shipping info for certain parts of an order and have
// that tier shipped back with the other still not": a bag shipped with a
// label made somewhere else, POST /api/admin/intake/bags/<id>/ship-manual)

/**
 * The shipment was typed in by hand (a label made somewhere else): it has a
 * tracking number but no label file here, so there is nothing to print.
 */
export function isManualShipment(s: Pick<BagShipment, "status" | "labelUrl" | "trackingNumber"> | null | undefined): boolean {
  return !!s && !s.labelUrl && !!s.trackingNumber && s.status !== "claimed" && s.status !== "failed";
}

/**
 * "Enter tracking by hand"'s confirm step: which bags it marks shipped, with
 * what, and that the customer is emailed that tracking number.
 */
export function manualQuestion(
  entry: { carrier: string; trackingNumber: string; service?: string | null },
  codes: readonly string[],
  email: string | null,
): string {
  const what = codes.length > 1 ? `bags ${bagCodesText(codes)} (one package)` : codes.length ? `bag ${codes[0]}` : "this bag";
  const via = [entry.carrier, entry.service].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  const head = `Mark ${what} shipped with ${via ? `${via} ` : ""}tracking ${entry.trackingNumber}?`;
  return email
    ? `${head} This emails the customer that tracking number (${email}). No label is bought.`
    : `${head} This order has no email address, so the customer won't be emailed the tracking. No label is bought.`;
}

/**
 * A 'together' order (the customer asked for one package) whose typed-in
 * package leaves bags out (`leftOut`: their Bag IDs): said before it is saved.
 */
export function manualSplitNote(leftOut: readonly string[]): string {
  const head = "The customer asked for everything in one package.";
  if (!leftOut.length) return `${head} ${TOGETHER_MONEY_NOTE}`;
  const them = leftOut.length === 1 ? `Bag ${leftOut[0]} isn't` : `Bags ${bagCodesText(leftOut)} aren't`;
  return `${head} ${them} in this one and ${leftOut.length === 1 ? "ships" : "ship"} later. ${TOGETHER_MONEY_NOTE}`;
}

/** The order's other bags still here (Bag IDs): only this package is marked shipped. Null when none. */
export function manualStaysText(codes: readonly string[]): string | null {
  if (!codes.length) return null;
  return `Only this package is marked shipped: ${codes.length === 1 ? `bag ${codes[0]} stays` : `bags ${bagCodesText(codes)} stay`} not shipped.`;
}

export type ManualOutcome =
  | { ok: true; message: string }
  | {
      ok: false;
      message: string;
      /** 409 for a 'together' order: posting again with split: true ships this package on its own. */
      splitNeeded: boolean;
      /** With splitNeeded: the Bag IDs this package leaves out. */
      leftOut: string[];
    };

/** POST /api/admin/intake/bags/<id>/ship-manual's answer: the ready-to-show sentence, or the error as the API words it. */
export function manualOutcome(status: number, body: unknown): ManualOutcome {
  const b = obj(body);
  if (status === 200 && b.shipment) {
    return { ok: true, message: typeof b.message === "string" && b.message ? b.message : "Tracking saved and marked shipped." };
  }
  return {
    ok: false,
    message: typeof b.error === "string" && b.error ? b.error : `Couldn't save the tracking (HTTP ${status}). Reload to check.`,
    splitNeeded: status === 409 && b.splitNeeded === true,
    leftOut: Array.isArray(b.leftOut) ? b.leftOut.filter((x): x is string => typeof x === "string") : [],
  };
}
