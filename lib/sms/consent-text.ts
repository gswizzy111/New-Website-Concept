/**
 * The exact text-message wording customers see, stored word for word with
 * each consent record (sms_consents.consent_text), so a record always says
 * what the customer was told. Carriers review this wording when the 10DLC
 * campaign is vetted: changing it is a new SMS_CONSENT_VERSION (and the
 * campaign's opt-in description may need the same change in Telnyx).
 *
 * Order updates are automatic (the owner, Nov 28 2026: "Automatic, include
 * current orders"): a notice under the checkout's Phone field
 * (SMS_ORDER_NOTICE_TEXT) and texts to every order with a US phone unless the
 * customer replies STOP. Orders already in the shop when texts started get
 * them too (SMS_EXISTING_ORDER_TEXT), with a first text saying how to stop.
 * The waitlist "we're open" text is promotional, so it stays opt-in
 * (an unchecked box, SMS_WAITLIST_CONSENT_TEXT).
 *
 * "SMS Terms" links to /sms-terms and "Privacy Policy" to /privacy where it
 * is shown; the stored text keeps the plain words.
 */
export const SMS_CONSENT_VERSION = "2026-11-28";

/** Shown under the checkout's Phone field (restoration and PSA prep): order updates are automatic. */
export const SMS_ORDER_NOTICE_TEXT =
  "The Card Doc will text you updates about this order (order confirmed, cards received, each restoration step, finished and shipped). Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help. See our SMS Terms and Privacy Policy.";

/** Orders already in the shop when order texts started (Nov 2026): the record's basis. */
export const SMS_EXISTING_ORDER_TEXT =
  "Phone number given with this order. Order-update texts started in November 2026; the first text says how to opt out (reply STOP).";

/** The old opt-in checkbox wording (never shown now; kept so older records and tests can refer to it). */
export const SMS_ORDER_CONSENT_TEXT =
  "Text me updates from The Card Doc about this order (order confirmed, cards received, each restoration step, finished and shipped). Msg frequency varies. Msg & data rates may apply. Reply STOP to cancel, HELP for help. Consent is not a condition of purchase. See our SMS Terms and Privacy Policy.";

/** Restoration waitlist: one alert when restoration spots open. */
export const SMS_WAITLIST_CONSENT_TEXT =
  "Text me when The Card Doc opens restoration spots. Msg frequency varies. Msg & data rates may apply. Reply STOP to cancel, HELP for help. Consent is not a condition of purchase. See our SMS Terms and Privacy Policy.";

/** Admin-entered orders (walk-ins, card shows): the customer said yes in person. */
export const SMS_MANUAL_CONSENT_TEXT =
  "The customer agreed in person to receive text updates from The Card Doc about this order (order confirmed, cards received, each restoration step, finished and shipped). Msg frequency varies. Msg & data rates may apply. Reply STOP to cancel, HELP for help.";

export type SmsConsentSource =
  | "restoration_checkout"
  | "prep_checkout"
  | "show_dropoff"
  | "manual_order"
  | "waitlist"
  | "existing_order";
