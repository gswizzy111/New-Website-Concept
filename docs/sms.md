# Text messages (Telnyx)

The site texts customers through Telnyx's Messaging API on a 10DLC number:

1. **Order updates**, automatic (the owner, Nov 28 2026: "Automatic,
   include current orders"): every restoration and PSA prep order with a
   US/Canada phone, told by a notice under the checkout's Phone field, until
   the customer replies STOP; manual orders when the admin's box (ticked by
   default) says the customer agreed; orders already in the shop when texts
   started, from Admin > Texts, with an intro text first. The texts: order
   confirmed (the program confirmation carriers expect), cards received,
   each restoration step the cards go into, cards finished, shipped back
   (with the tracking link).
2. **The restoration waitlist texts** (promotional, so opt-in: only people
   who ticked the unchecked text box when they joined the waitlist): a signup confirmation right away, and
   the "we're open" text when spots open.
3. **STOP / START / HELP**, delivery status, and customer replies (saved,
   emailed to the shop, shown on Admin > Texts).

Everything is off until Telnyx is set up and the migration is applied. Until
then checkout, waitlist signup and the order pages work exactly as before;
the waitlist notifier keeps using Textbelt (`TEXTBELT_API_KEY`). Preview mode
never sends and never writes.

## Code

| Where | What |
|---|---|
| `lib/sms/consent-text.ts` | The wording stored with each record: `SMS_ORDER_NOTICE_TEXT` (the checkout notice), `SMS_MANUAL_CONSENT_TEXT` (the admin's box), `SMS_EXISTING_ORDER_TEXT` (orders already in the shop), `SMS_WAITLIST_CONSENT_TEXT` (the waitlist box), and `SMS_CONSENT_VERSION`. Carriers vet this wording: changing it is a new version (and maybe a campaign update in Telnyx). |
| `lib/sms-checkout.ts`, `lib/sms-checkout-server.ts` | `orderSmsConsent()` (which record an order gets) and `recordOrderSmsConsentLater()` (saved in `after()`, never holding up or failing an order). |
| `lib/sms/existing-orders.ts` | Orders already in the shop: `countExistingOrdersForTexts()`, `startTextsForExistingOrders()` (Admin > Texts, `app/api/admin/texts/existing-orders`). |
| `lib/sms/phone.ts` | `toE164()` (US and Canada only), `formatPhone()`, `maskPhone()` for logs. |
| `lib/sms/config.ts` | `smsConfigured()` (key + from number, not preview), `smsSetupStatus()` (which settings are present, never their values). |
| `lib/sms/templates.ts` | The exact texts (`orderSmsText()`, `SMS_WAITLIST_CONFIRM_TEXT`, `SMS_HELP_TEXT`, `SMS_STOP_TEXT`), `withStopLine()`, `gsm()`, `smsSegments()`. GSM-7 characters only, each one segment (160 characters) with a real order number and a USPS link (tested). |
| `lib/sms/telnyx.ts` | `sendSms()`: one POST to `https://api.telnyx.com/v2/messages`. Never throws, never logs the key. |
| `lib/sms/quiet-hours.ts` | State -> time zone(s) and the 9:00-20:00 window. |
| `lib/sms/consents.ts` | `recordSmsConsent()`: called after the order / waitlist row exists; never throws or blocks. |
| `lib/sms/opt-outs.ts` | `isOptedOut()`, `recordOptEvent()`, `parseKeyword()`. |
| `lib/sms/outbox.ts` | `processSmsOutbox()` (the send job) and `sendOneOffSms()` (replies, waitlist, the admin test text). Pure decision functions (`decideOrderText`, `decideWaitlistText`, `outcomeForSend`) with the database behind small store interfaces. |
| `lib/sms/messages.ts` | `markDelivery()` (webhook), `smsForOrder()` (order page panel), `recentSms()` (Admin > Texts). `setUp` there means the migration is applied. |
| `lib/sms/webhook.ts`, `lib/sms/inbound.ts`, `app/api/webhooks/telnyx/route.ts` | The Telnyx webhook: signature check, inbound texts, keywords, delivery status. |
| `app/api/cron/sms-send/route.ts`, `netlify/functions/cron-sms-send.mjs` | The send job, every 5 minutes, with `CRON_SECRET`. |
| `supabase/migrations/20261128_sms_texts.sql` | Tables, triggers, functions. |
| Tests | `node scripts/test-intake.mjs sms` (`tests/intake/sms-*.test.ts`). |

## How a text goes out

### Order texts

1. Every restoration and PSA prep checkout with a phone `toE164()` accepts
   records one `sms_consents` row after the order row exists (source
   `restoration_checkout` / `prep_checkout`, the notice shown under the
   Phone field `SMS_ORDER_NOTICE_TEXT`, its version), in `after()`, so it
   never holds up or fails checkout. A `smsOptIn` the form still sends is
   ignored. Manual admin orders record `SMS_MANUAL_CONSENT_TEXT` only when
   the admin's box is ticked (`smsOptIn: true`).
2. When the order changes (`orders` trigger `orders_queue_sms`, any path:
   the Stripe webhook, status buttons, receiving, return labels, the old
   site):
   - turns paid while its cards haven't arrived (awaiting payment or cards)
     -> a `confirmed` text,
   - status into `received` -> a `received` text,
   - into `completed` -> a `completed` text,
   - into `shipped_back` -> a `shipped` text (queued 2 minutes later, so a
     tracking number saved just after the status is in it),

   is queued in `sms_messages` with the latest consent's phone, but only
   when the order has a consent and isn't cancelled or refunded. There is at
   most one of each per order, ever (unique index), so a status that goes
   back and forth never texts twice. A consent saved after that moment
   queues the same text (`sms_consents` insert trigger
   `sms_consents_queue_text`): an order already exactly `received` (admin
   manual / drop-off orders are created that way, the consent just after)
   gets its `received` text only, so a walk-in never gets two texts at once;
   an order already paid and still awaiting cards gets `confirmed`. The
   triggers only warn on any error: an order update or a consent insert
   never fails because of texts.
3. Every 5 minutes the send job claims due texts (`claim_sms_messages`, FOR
   UPDATE SKIP LOCKED, so two runs never take the same one) and, for each,
   checks at that moment:
   - the order still exists, isn't cancelled or refunded (a `confirmed`
     text also needs it paid: `not_paid`), and its status still fits the
     text (`confirmed` while awaiting payment or cards, `received` and
     step texts while received or in progress, `completed` while completed, `shipped` while
     shipped back; further along the text is out of date: `superseded`; if
     it went back: `status_changed`),
   - the order has a consent, the phone is a US/Canada number and hasn't
     opted out,
   - no later text for the order is waiting or sent (`superseded`),
   - it's under 24 hours old (else `expired`, so adding keys late never
     sends stale texts),
   - it's 9:00-20:00 in the customer's time zone, from the state on the
     order's address; a state with two zones must be inside both. No state
     (drop-off orders, waitlist texts): 12:00-20:00 Eastern, which is
     9:00-17:00 Pacific. Outside the window it goes back in the queue until
     the next opening ("held").
4. Telnyx's answer:
   - taken -> `sent` (the delivery webhook later sets `delivered` or `failed`),
   - a clear refusal (4xx) -> `failed` with Telnyx's words; "Blocked (STOP)"
     (40300) also records an opt-out (source `carrier`),
   - busy (429, 40318 queue full) -> back in the queue for 2 minutes,
   - an account problem (bad key, spend limit, number not on the profile,
     messaging disabled ...) -> back in the queue for 30 minutes, so the
     texts go once it's fixed (or expire after 24 hours),
   - no answer, a 5xx or a timeout -> `unknown`, **never retried** (it may
     have gone out). A text cut off mid-send (`sending` for over 10 minutes)
     becomes `unknown` too.

   No Idempotency-Key is sent: nothing is ever resent after an unclear
   answer, and a reused key could replay an old refusal.

### Orders already in the shop (`intro`)

Admin > Texts, "Orders already in the shop", shows how many orders qualify:
paid (not refunded), status awaiting cards, received, in progress or
completed, a phone `toE164()` accepts (`orders.customer_phone`), and no
order consent yet. "Start text updates for orders already in the shop"
(with the warning "Do this after Telnyx approves your campaign, or these
texts fail.", only once Telnyx is set up, admins only) asks once more, then
saves one `sms_consents` row per order (source `existing_order`,
`SMS_EXISTING_ORDER_TEXT`). The consent trigger queues ONE `intro` text per
order (unique per order) and none of the usual catch-up texts:

> The Card Doc: We now send updates by text. You'll get one as order {order} moves along. Msg & data rates may apply. Reply STOP to opt out.

The intro goes before any other text for that order: while it's queued or
sending, the order's other texts wait (held until 5 minutes after the
intro is due). It's skipped like any order text (opted out, cancelled,
refunded, delivered). Running it again finds 0 orders.

### Restoration step texts (`progress`)

The owner's rule: one text per step as it happens, in whatever order staff
work ("if I go to heat press then humidor, just go one at a time"), never a
list of steps.

- Steps are the 8 `STAGES` in `lib/restoration-stages.ts`, saved as
  `order_events` rows with `event_type` 'stage_update' (metadata
  `{ card_id, stage, round }`, or only the old description
  "Stage: <stage> [card:<id>]", round 1). Both sites write them.
- The `order_events` insert trigger `order_events_queue_progress_sms`
  queues a `progress` text (`step`, `round`, `event_id` = the stage event)
  the **first** time any card of the order enters a step in a round:
  heat press, then humidor, then heat press again (another card, same
  round) is two texts, heat press then humidor. A new round texts its steps
  again. Skipped steps are never filled in. One per (order, step, round)
  (unique index). Only for an order in the shop (`received` /
  `in_progress`, not refunded) with an order consent. Any error only warns:
  a stage is always saved.
- Unlike the step emails (`stepEmailsCustomer`, forward only), texts follow
  the real order of moves.
- Text: "The Card Doc: Update on order {order}: {STAGE_INFO[stage].explanation}
  Reply STOP to opt out." The explanation is the owner's wording, word for
  word, and the text is the same in every round. Each one is one segment.
- At send time, besides the usual checks (consent, opt-out, 24-hour expiry,
  quiet hours): only the **newest** of an order's waiting step texts goes
  out, and the older ones are skipped as `superseded`, so a step text held
  overnight never arrives in a burst. It's also skipped when the order has
  left the shop (finished, shipped: `superseded`; gone back: `status_changed`),
  is cancelled or refunded, or its stage event was removed (`step_removed`).

### Waitlist texts

**Signup confirmation.** A waitlist consent (the box ticked on the waitlist
form) queues a `waitlist_confirm` text to that phone, unless one was queued
for it in the last 24 hours. The send job sends `SMS_WAITLIST_CONFIRM_TEXT`
after checking the waitlist consent, the opt-out and that none went to the
phone in the last 24 hours; with no state to go by it goes 12:00-20:00
Eastern, and expires after 24 hours.

**"We're open".** Admin > Store Settings > waitlist notifier. With Telnyx set up, texts go only
to people with a waitlist consent who haven't opted out, each ending with
"Reply STOP to opt out." (`sendOneOffSms({ kind: "waitlist_open" })`). A
phone gets at most one waitlist text per 24 hours, whatever its wording
(the text has each person's first name, and one phone can be on several
parts of a blast under different names): a second one is skipped
(`already_sent`), also when the first is still waiting in the queue. A
person who signed up again with another number is texted at the number on
their waitlist row when a consent has it, else at the newest consent's.
Texting hours for these are 12:00-20:00 Eastern (9:00-17:00 Pacific). Sent outside them, the text is saved as `queued` for noon
Eastern and the answer is `{ ok: true, queued: true }`; the notifier says "N
texts will go out at noon Eastern (texting hours)". The send job then
re-checks the opt-out, the consent and the 24-hour duplicate rule, and
expires it after 24 hours. Without Telnyx: Textbelt, as before.

### Replies and the admin test text

`sendOneOffSms({ kind: "reply" })` sends at once and logs the text. It needs
a text from that number in the last 60 days or any consent for it.
`allowWithoutConsent: true` (only the Setup box's "Send a test text",
`app/api/admin/texts/test/route.ts`) skips that consent check, nothing else:
opted-out numbers are still refused, the text is still logged, and `error`
carries Telnyx's exact words (campaign not approved, number not assigned ...).
A busy answer is tried once more after 1.5 seconds; one-offs are never
queued for later (except waitlist texts outside texting hours).

### STOP, START, HELP

Telnyx's messaging profile answers STOP / START / HELP itself and blocks
texts to a number that texted STOP (error 40300). The webhook records each
STOP / START in `sms_opt_events` (append-only; the latest event per phone is
the current state, `sms_opted_out(phone)` in SQL) and answers HELP only when
Telnyx didn't (its `autoresponse_type` mark), so nobody gets two replies. A
new checkbox consent does not undo a STOP: the customer texts START.

When an opt-out or opt-in can't be saved (a database blip), the webhook
answers 500 so Telnyx sends it again (so does a carrier opt-out found on a
delivery report). The retry is a duplicate text (never saved, emailed or
answered twice), but its opt event is recorded then, only when it's missing:
the phone's latest event is a different one and nothing newer than that
text happened since, so a late retry of an old STOP never undoes a later
START (`needsOptEventOnRetry` in `lib/sms/inbound.ts`). A START whose text
couldn't be saved also answers 500 and is recorded on the retry.

## Environment variables (Netlify)

| Name | Secret | What |
|---|---|---|
| `TELNYX_API_KEY` | yes | Telnyx API v2 key (Mission Control > Account Settings > Keys & Credentials > API Keys). Never logged. |
| `TELNYX_FROM_NUMBER` | no | The 10DLC number, `+1XXXXXXXXXX`. Anything else counts as not set. |
| `TELNYX_MESSAGING_PROFILE_ID` | no | The messaging profile the number is on (optional; sent with each text). |
| `TELNYX_PUBLIC_KEY` | no | Keys & Credentials > Public Key (base64 Ed25519) for webhook signatures. |
| `CRON_SECRET` | yes | Already set: the send job uses it like the other cron jobs. |
| `CONTACT_EMAIL` | no | Optional: the address in the HELP text (else thecarddoc1@gmail.com). |

Texts send only when `TELNYX_API_KEY` and a valid `TELNYX_FROM_NUMBER` are
set and preview mode is off. Admin > Texts > Setup shows which are present.

## Tables

All server-side only: RLS on, no policies. Rerunnable migration.

- **`sms_consents`** (append-only: UPDATE and DELETE are refused, except the
  foreign key nulling `order_id` when an order is deleted): `phone_e164`,
  `phone_raw`, `email`, `order_id`, `waitlist_id` (the `restoration_waitlist`
  row, no foreign key), `source` (`restoration_checkout`, `prep_checkout`,
  `show_dropoff`, `manual_order`, `existing_order`, `waitlist`), `consent_text`,
  `consent_version`, `created_at`.
- **`sms_opt_events`** (append-only): `phone_e164`, `event` (`opt_out` /
  `opt_in`), `keyword`, `source` (`keyword`, `carrier`, `admin`), `created_at`.
- **`sms_messages`** (outbox and log): `order_id`, `kind` (`intro`, `confirmed`,
  `received`, `progress`, `completed`, `shipped`, `waitlist_confirm`,
  `waitlist_open`, `reply`), `to_phone`, `body` (the exact text), `status`,
  `skip_reason`, `send_after`, `claimed_at`, `sent_at`, `delivered_at`,
  `attempts`, `telnyx_message_id` (unique), `error`, `created_by`
  (`status_change`, `consent`, `stage_update`, `existing_order`, or the admin's name), and for
  step texts `step`, `round` and `event_id` (the `order_events` row).
- **`sms_inbound`**: texts customers send us: `from_phone`, `to_phone`,
  `body`, `telnyx_message_id` (unique), `keyword`, `order_id` (best match),
  `forwarded_at`, `handled_at`.

Functions: `sms_opted_out(text)`, `claim_sms_messages(int)` (service role
only), the trigger functions `queue_order_sms()`,
`queue_order_sms_on_consent()`, `queue_progress_sms()`, `sms_append_only()`,
`sms_messages_touch()`. Triggers: `orders_queue_sms` (orders: status,
payment_status), `sms_consents_queue_text` (consent insert),
`order_events_queue_progress_sms` (stage events), `sms_consents_append_only`,
`sms_opt_events_append_only`, `sms_messages_updated_at`.

### Statuses (`sms_messages.status`)

| Status | Admin label | Meaning |
|---|---|---|
| `queued` | Waiting | Due at `send_after` (held for quiet hours, Telnyx busy, account problem). |
| `sending` | Sending | Claimed by a run right now. |
| `sent` | Sent | Telnyx took it. |
| `delivered` | Delivered | The carrier confirmed delivery. |
| `failed` | Failed | Telnyx refused it or the carrier couldn't deliver it (`error` says why). |
| `unknown` | Unconfirmed | No clear answer from Telnyx: may have gone out; never retried. |
| `skipped` | Not sent | `skip_reason`: `no_consent`, `opted_out`, `not_us_number`, `order_missing`, `order_cancelled`, `order_refunded`, `not_paid`, `status_changed`, `superseded`, `step_removed`, `already_sent`, `no_text`. |
| `expired` | Expired | Over 24 hours old when it would have gone out (`older_than_24h`). |

## The texts

With a real order number (CD-12345) and a 22-digit USPS number, each is one
segment (`lib/sms/templates.ts`):

- intro (orders already in the shop): "The Card Doc: We now send updates by text. You'll get one as order {order} moves along. Msg & data rates may apply. Reply STOP to opt out."
- confirmed: "The Card Doc: Thanks for order {order}! We'll text when your cards arrive, are done and ship. Msg & data rates may apply. Reply HELP for help, STOP to cancel."
- received: "The Card Doc: We received your cards for order {order}. We'll text you when they're done. Reply STOP to opt out."
- each step: "The Card Doc: Update on order {order}: {the step's explanation from STAGE_INFO} Reply STOP to opt out." (for example "The Card Doc: Update on order CD-12345: A careful heat press pass to finish flattening and surface work. Reply STOP to opt out.")
- completed: "The Card Doc: Your cards for order {order} are done! We'll text you tracking when they ship. Reply STOP to opt out."
- shipped: "The Card Doc: Order {order} shipped! Track it: {url} Reply STOP to opt out." (no tracking: "The Card Doc: Order {order} shipped and is on its way back to you. Reply STOP to opt out.")
- waitlist signup: "The Card Doc: You're on the restoration waitlist. We'll text you when spots open. Msg & data rates may apply. Reply HELP for help, STOP to cancel."
- HELP: "The Card Doc: order updates by text. Questions? Email {CONTACT_EMAIL or thecarddoc1@gmail.com}. Msg & data rates may apply. Reply STOP to opt out."
- STOP: "The Card Doc: You're unsubscribed and won't get more texts. Reply START to opt back in."

The tracking link is the one the order pages show (`trackingLink()` in
`lib/tracking-carrier.ts`: the bought label's carrier page, else built from
the number's format).

## Owner setup

1. **Supabase**: run `supabase/migrations/20261128_sms_texts.sql` on
   production (SQL editor). The site works with or without it.
2. **Telnyx** (Mission Control):
   - Buy a local number with SMS, create a **Messaging Profile**, put the
     number on it.
   - Profile > Inbound: webhook URL `https://<this site's domain>/api/webhooks/telnyx`
     (the site that runs this code and its send job), API version 2.
   - Profile: leave the standard opt-out (STOP) / help handling on; set the
     auto-reply texts to the ones in `lib/sms/templates.ts`
     (`SMS_STOP_TEXT`, `SMS_HELP_TEXT`).
   - **10DLC**: register the brand, then a campaign (order updates plus the
     waitlist alert: a mixed / low-volume mixed use case). Opt-in
     description: order updates go to the phone the customer gives with
     their order, with the notice under the checkout's Phone field
     (`SMS_ORDER_NOTICE_TEXT`) linking `/sms-terms` and `/privacy`, and the
     first text confirming the program and how to stop (the confirmed text,
     or the intro for orders already in the shop); the waitlist alert is an
     unchecked box on the waitlist form (`SMS_WAITLIST_CONSENT_TEXT`).
     Sample messages: the texts above.
     HELP and STOP replies: `SMS_HELP_TEXT`,
     `SMS_STOP_TEXT`. Assign the number to the campaign once approved.
     Texts to US numbers fail (`failed`, Telnyx's words in `error`) until the
     campaign is approved and the number assigned.
   - Optional: a spend limit on the profile. Hitting it holds texts for 30
     minutes at a time (they expire after 24 hours).
3. **Netlify** (this site): set the variables above, then redeploy (the
   scheduled function ships with the deploy). Check Admin > Texts > Setup
   and send a test text to your own phone.
4. Once the campaign is approved and the test text arrives: Admin > Texts,
   "Start text updates for orders already in the shop" (about 370 orders on
   Nov 28, 2026).
5. Waitlist texts switch from Textbelt to Telnyx automatically once Telnyx is
   set up; `TEXTBELT_API_KEY` can be removed after.
