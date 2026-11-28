/**
 * The words and rules of "Cards arrived: receive and print bag label" (pure:
 * components/intake/receive-and-print.tsx draws them; tests read them). A
 * customer's packing slip QR (or any order QR) scanned at the shop opens the
 * order's scan landing, whose one big button does this:
 *
 * - Awaiting Cards (`receive`): POST prepare-labels { confirmReceive: true }
 *   (exactly the Receive button: Card IDs, tier bags, Cards Received, the
 *   customer's cards-received email), then the bag labels print.
 * - Cards already here (`print`): "Print baggy label" (no status change, no
 *   email): the bags' labels print; unbagged cards are bagged first when
 *   nothing needs asking.
 *
 * A scan alone never changes anything: only the tap does.
 */

export type ReceivePrintMode = "receive" | "print" | "none";

export const RECEIVE_AND_PRINT_TEXT = "Cards arrived: receive and print bag label";
export const PRINT_BAGGY_TEXT = "Print baggy label";
/** Under the receive button: what the tap does to the order. */
export const RECEIVE_NOTE = "The order moves to Cards Received and the customer gets the usual cards-received email.";
export const UNPAID_TICK_TEXT = "Yes, receive it anyway";
export const UNPAID_MISSING_TEXT = "Tick the box to receive an order that hasn't been paid.";
/** A question only the full Print labels dialog can ask (a card with no tier, cards added later). */
export const NEEDS_DIALOG_TEXT = "This order needs a question answered first. Tap Print labels to answer it and print.";

/** Statuses whose cards are (or were) in the shop: "Print baggy label". */
const IN_SHOP = new Set(["received", "in_progress", "completed", "shipped_back", "delivered"]);

/** What the button does for an order with this status and payment ("none": no button). */
export function receivePrintMode(status: string | null | undefined, paymentStatus?: string | null): ReceivePrintMode {
  if (status === "awaiting_cards") return paymentStatus === "refunded" ? "none" : "receive";
  return status && IN_SHOP.has(status) ? "print" : "none";
}

/** An order that isn't paid needs the Receive button's confirm before it is received. */
export function needsUnpaidConfirm(mode: ReceivePrintMode, paymentStatus: string | null | undefined): boolean {
  return mode === "receive" && paymentStatus !== "paid";
}

/**
 * How the labels print right after the tap, on this device:
 * - `tab`: a computer without QZ Tray: the PDF opens in the tab opened by the tap itself (browsers allow it then).
 * - `qz`: a computer with QZ Tray connected: straight to the label printer.
 * - `share`: a phone: the share sheet (Labelife), if the phone still counts the tap; else `tap`.
 * - `tap`: the Katasymbol (pictures), or anything that needs a fresh tap: a Print button.
 */
export type PrintRoute = "tab" | "qz" | "share" | "tap";

export function printRoute(o: { printer: "katasymbol" | "pdf"; share: boolean; qz: boolean }): PrintRoute {
  if (o.printer === "katasymbol") return "tap";
  if (o.share) return "share";
  return o.qz ? "qz" : "tab";
}

/** "bag label", "2 bag labels". */
export function bagLabelsText(n: number): string {
  return n === 1 ? "bag label" : `${n} bag labels`;
}

/** What the panel says once the labels went out (or need the Print tap). */
export function printedText(route: PrintRoute, n: number): string {
  const what = bagLabelsText(n);
  if (route === "tab") return `The ${what} opened in a new tab: print ${n === 1 ? "it" : "them"} from there.`;
  if (route === "qz" || route === "share") return `Sent the ${what} to the printer.`;
  return `Tap Print to print the ${what}.`;
}

/** The result's heading. */
export function doneTitle(mode: ReceivePrintMode, orderStatusChanged: boolean, labels: number): string {
  if (mode === "receive") return orderStatusChanged ? "Cards received" : "Already received";
  return labels === 1 ? "Bag label ready" : "Bag labels ready";
}
