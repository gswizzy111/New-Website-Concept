import "server-only";

/**
 * The exact drop-off address, from the server-only env var DROPOFF_ADDRESS
 * (set in Netlify). Never hard-code it: the repos are public. Show it only
 * after an admin approves the appointment (approval email/SMS, reminder,
 * the customer's order page once approved). Null when unset: messages then
 * say "We'll send the exact address separately".
 */
export function getDropoffAddress(): string | null {
  const v = (process.env.DROPOFF_ADDRESS ?? "").trim();
  return v ? v : null;
}

/** What messages say when the address isn't configured. */
export const DROPOFF_ADDRESS_FALLBACK = "We'll send the exact address separately";
