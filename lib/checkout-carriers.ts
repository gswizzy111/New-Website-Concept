/**
 * Carriers customers can't pick at checkout for now (restoration, prep and
 * kit shipping). UPS: no UPS label has ever been bought through the site:
 * every try fails with UPS error 120121, "The Shipper's shipper number cannot
 * be used for the shipment", so a customer who picked UPS got no prepaid
 * label and a return label nobody could buy (owner, Dec 14 2026: "Hide UPS at
 * checkout"). Once the UPS account in Shippo can buy labels, empty this list
 * to offer UPS again. Admin label pages still list every carrier.
 */
export const HIDDEN_CHECKOUT_CARRIERS: readonly string[] = ["UPS"];

/** Whether customers may pick this Shippo carrier ("USPS", "UPS", ...) at checkout. */
export function offeredAtCheckout(provider: string | null | undefined): boolean {
  const p = (provider ?? "").trim().toUpperCase();
  return !HIDDEN_CHECKOUT_CARRIERS.some((c) => c.toUpperCase() === p);
}
