import { isCardRefunded } from "@/lib/card-refund-badge";
import { DNG_TIER_NAME, isDngTier } from "@/lib/intake/codes";

/**
 * Cards that aren't worked on, one rule for every page and route (pure: safe
 * in client components and tests). Two kinds:
 *
 * - refunded (cards.status 'refunded', lib/card-refund-badge.ts): its whole
 *   price went back. It still goes back to the customer in its bag.
 * - DO NOT WORK / DNG (cards.tier 'dng', lib/intake/codes.ts; owner, Nov 29
 *   2026: "there are cards we simply dont work on. For those I want a way to
 *   track them in our system and keep it organized while also letting the
 *   restorer know they arent being worked on"): received, photographed and
 *   kept in its own bag (letter X) like any card, $0, and it goes back to the
 *   customer as is, in the package of another bag of the order.
 *
 * Neither gets a step, a Done or a new round (the step / done / round routes
 * answer 409 with `noWorkText`), counts in a bag's or the order's "N of M
 * done", the backlog or the tier slots, or sends a step email or text (no
 * stage event is ever written for it).
 */

export type NoWorkCard = { status?: string | null; tier?: string | null };

/** The card is DO NOT WORK / DNG (its own tier, cards.tier 'dng'). */
export function isDngCard(card: Pick<NoWorkCard, "tier"> | null | undefined): boolean {
  return isDngTier(card?.tier);
}

/** The card isn't worked on: refunded, or DO NOT WORK / DNG. */
export function isNotWorkedOn(card: NoWorkCard | null | undefined): boolean {
  return isCardRefunded(card) || isDngCard(card);
}

/** A card's step label when it is DO NOT WORK / DNG (as a refunded card's is "Refunded"). */
export const DNG_LABEL = "DO NOT WORK";

/** The staff line on every page that shows a DO NOT WORK / DNG card (desk, scan, card, bag, packing). */
export const DNG_NOTE = "DO NOT WORK: this card isn't being worked on. It goes back to the customer as is.";

/** Why a DO NOT WORK / DNG card can't be put at a step, marked done or start another round (409). */
export const DNG_NO_STEP_TEXT = `This card is ${DNG_TIER_NAME}, so it isn't worked on: no step, no Done, no new round. It goes back to the customer as is.`;

/** Why a DO NOT WORK / DNG card can't go in a holder or on a desk (the tracking routes, the Scan page). */
export function dngPlaceText(label: string): string {
  return `${label} is ${DNG_TIER_NAME}: it isn't worked on, so it stays in its bag and goes back to the customer as is.`;
}

/** The option every staff tier picker adds (cards only; never a checkout or public list). */
export const DNG_TIER_OPTION = { value: "dng", label: DNG_TIER_NAME } as const;

/** The confirm before a card is switched to DO NOT WORK / DNG (no bag move to show). */
export const DNG_SWITCH_CONFIRM = `Switch this card to ${DNG_TIER_NAME}? It won't be worked on and goes back to the customer as is. No money moves and the customer isn't emailed: to refund a card that was paid for, use the Refund panel.`;

/** The pill on the customer's order pages for a DO NOT WORK / DNG card (no price). */
export const CUSTOMER_DNG_PILL = "Not being worked on";

/**
 * The unmissable staff badge's colours for DO NOT WORK / DNG: white on red
 * with a black ring (the tier badge, the card rows, the bag headings).
 */
export const DNG_BADGE_CLASSES = "bg-red-700 text-white border-black ring-1 ring-black uppercase tracking-wide";
