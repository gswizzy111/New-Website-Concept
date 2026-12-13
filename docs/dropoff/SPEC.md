# Drop-off checkout option: shared spec

The owner asked for a third way to get cards to us, next to "Buy a label" (`buy_label`)
and "Ship them myself" (`self_ship`): **Drop off** (`dropoff`), in both the restoration
order builder (`components/order-builder/*`, `app/api/checkout/route.ts`) and the prep
order form (`app/(public)/prep/order/*`, `app/api/prep/checkout/route.ts`).
The owner explicitly asked for this feature, so the repo's "appearance only" rule does not
apply to it. Everything else in CLAUDE.md does (production is live, shared database with the
old site, Resend `{ error }` checks, preview mode, no keys in code, owner's wording).

## Rules from the owner

- Picking Drop off shows an interactive map of our **general** area: Ridgewood, NJ 07450.
  Never the exact address (no marker on it, no street name). Show a circle around the town.
- Customer chooses **Pay online now** (Stripe, the existing checkout) or **Pay cash at drop-off**.
  Make clear payment is **upfront**: online now, or cash when they hand the cards over,
  **before** work starts, not after.
- Customer requests a date and time: Monday to Saturday, 11:00 AM to 3:00 PM New York
  time, 15-minute slots (11:00, 11:15 ... 2:45 start times; 16 per day). See "Closed days".
- Appointments are **requests** until an admin approves them.
- Cash customers complete a simplified card identification form: the cards they will bring
  (card name, set/year, declared value, notes), prefilled from what they entered in the
  order builder and editable.
- Admin: view, approve, decline requests; see customer info, requested time, payment method,
  order details, submitted cards; a calendar of confirmed appointments; no double bookings.
- On approval: email and text the customer, including the exact address. 30 minutes before:
  email and text reminder (with the address).
- The exact address is shown ONLY after approval (approval email/SMS, reminder, and the
  customer's order page once approved). It never appears in client bundles, the map, page
  source of unapproved states, or in the repo (the repos are public).

## Decisions (made by the lead; follow them)

- **Exact address** comes from the server-only env var `DROPOFF_ADDRESS`
  ("589 Franklin Turnpike, Ridgewood, NJ 07450" is set in Netlify by the owner). Read it only
  in server code via `getDropoffAddress()` in `lib/dropoff/address.ts` (`import "server-only"`).
  If unset, messages say "We'll send the exact address separately" and the approve route
  logs a checkout-error-style alert; never hard-code the address anywhere in the repo.
- **Public area** constant (client-safe): `DROPOFF_AREA = { label: "Ridgewood, NJ 07450",
  lat: 40.9793, lng: -74.1165, radiusMeters: 1600 }` in `lib/dropoff/area.ts`.
- **Return of cards**: unchanged. Drop-off only replaces how cards reach us; the return
  shipping choice and its charge stay exactly as for `self_ship` (the order builder already
  prices return shipping for self_ship). Inbound label and inbound insurance options are
  treated like `self_ship` (no inbound label is bought).
- **inbound_method / shipping_method value**: `"dropoff"`. Orders store
  `inbound_method = 'dropoff'`. Anywhere code branches on `buy_label` vs `self_ship`,
  `dropoff` behaves like `self_ship` unless stated.
- **Slot holding** (no double booking): one active appointment per slot start, enforced in
  the database by a partial unique index. Active = `requested` (held) or `approved`.
  Online-pay requests whose order is still unpaid after `CHECKOUT_SESSION_MINUTES` (60) +
  5 minutes are expired (status `expired`) lazily whenever availability is read and by the
  reminder cron, which frees the slot. Cash requests hold the slot immediately.
- **Booking window**: from 2 hours after now (New York time) up to 30 days ahead.
  Past slots and slots already held are unavailable.
- **Cash orders**: the order is created exactly like an online order but no Stripe session;
  `orders.payment_status = 'pending'`, and a row in `unpaid_orders` (existing mechanism,
  `lib/unpaid-orders.ts`) with method note "Cash at drop-off" so the admin's existing
  "To be paid" flow marks it paid when cash is received. The Terms signing / master
  signature / consents in checkout stay required for cash orders too (same code path,
  just no Stripe redirect). After submitting, the customer lands on a "Request received"
  page (no address).
- **Online orders**: create the appointment row (status `requested`, `payment = 'online'`)
  together with the order before redirecting to Stripe. The Stripe webhook runs on the OLD
  site (repo `gswizzy111/card-restoration`) until the switch: do not depend on webhook code
  for drop-off; the admin list shows an online request as "Awaiting payment" until
  `orders.payment_status = 'paid'` and only then as "Ready to review".
- **Decline**: frees the slot; email (and text if consented) the customer with a link to pick
  a new time (`/dropoff/reschedule?token=...`, a one-time token, SHA-256 stored) and say
  that a paid order is not lost. Refunds stay a manual admin action on the order page.
- **Approve**: sets `approved`, stamps `approved_at`/`approved_by`, sends email + SMS with the
  exact address, date/time, what to bring and payment reminder (cash: bring exact total).
- **Reminder**: a Netlify scheduled function `netlify/functions/cron-dropoff-reminders.mjs`
  every 5 minutes calls `/api/cron/dropoff-reminders` with `CRON_SECRET`; it sends to approved
  appointments starting within the next 35 minutes whose `reminder_sent_at` is null, claiming
  the row first (update ... set reminder_sent_at = now() where reminder_sent_at is null
  returning) so it sends once.
- **SMS** goes through the existing outbox (`lib/sms/*`), only when the customer gave SMS
  consent in checkout (follow how order texts are gated), respecting quiet hours rules
  already there except reminders (if quiet hours would delay a reminder past the slot,
  skip the text and still email).
- **Email** through `lib/resend.ts`, check `{ error }`.

## Database (`supabase/migrations/20261212_dropoff_appointments.sql`, additive, rerunnable)

```sql
create table if not exists public.dropoff_appointments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  prep_order_id uuid,                -- if prep orders live in another table, reference it
  kind text not null check (kind in ('restoration','prep')),
  slot_start timestamptz not null,   -- exact 15-minute boundary, 11:00-14:45 New York
  status text not null default 'requested'
    check (status in ('requested','approved','declined','cancelled','expired')),
  payment text not null check (payment in ('online','cash')),
  customer_name text not null,
  customer_email text not null,
  customer_phone text,
  sms_consent boolean not null default false,
  cards jsonb not null default '[]',  -- cash form: [{name,set,year,value_cents,notes}]
  customer_note text,
  admin_note text,
  decided_at timestamptz,
  decided_by text,
  reminder_sent_at timestamptz,
  approval_sent_at timestamptz,
  reschedule_token_hash text,
  created_at timestamptz not null default now()
);
create unique index if not exists dropoff_one_active_per_slot
  on public.dropoff_appointments (slot_start)
  where status in ('requested','approved');
```
Plus: allow `'dropoff'` wherever `orders.inbound_method` (and any prep table's equivalent) is
constrained; RLS enabled with no public policies (server uses the admin client).
Apply to production with the Supabase MCP before the code ships (lead does this).

## Shared library `lib/dropoff/` (owned by the foundation agent)

- `area.ts` (client-safe): `DROPOFF_AREA`, `DROPOFF_OPEN = "11:00"`, `DROPOFF_CLOSE = "15:00"`,
  `SLOT_MINUTES = 15`, `BOOKING_LEAD_MINUTES = 120`, `BOOKING_DAYS_AHEAD = 30`,
  `slotsForDay(dateYmd: string): string[]` (ISO instants for the day's 16 slots, New York),
  `formatSlot(iso: string): string` ("Sat, Dec 13 at 11:15 AM").
- `availability.ts` (server): `getAvailability(fromYmd, days): Promise<Record<ymd, {iso, available}[]>>`
  (expires stale online holds first), `isSlotBookable(iso): Promise<boolean>`.
- `booking.ts` (server): `createDropoffRequest(input): Promise<{ ok: true, id } | { ok: false, reason: 'slot_taken'|'invalid_slot' }>`
  (insert; unique-violation 23505 => slot_taken), `approveAppointment(id, adminName)`,
  `declineAppointment(id, adminName, note?)`, `rescheduleWithToken(token, iso)`.
- `address.ts` (server-only): `getDropoffAddress(): string | null`.
- `notify.ts` (server): `sendDropoffApproved(appt)`, `sendDropoffDeclined(appt, rescheduleUrl)`,
  `sendDropoffReminder(appt)`, `sendDropoffRequestReceived(appt)` (no address).
- API: `GET /api/dropoff/availability?from=YYYY-MM-DD&days=14` (public, no address).

## Customer UI

- `components/dropoff/dropoff-map.tsx`: Google Maps JS (same loader pattern as
  `components/ui/address-autocomplete.tsx`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`) showing a
  translucent circle over `DROPOFF_AREA`, no marker, zoom ~13, gestures cooperative.
  Fallback with no key or load failure: a static styled card "Ridgewood, NJ 07450" (no map).
- `components/dropoff/slot-picker.tsx`: day chips (next 14 days, scrollable) and a 4-column
  grid of times, unavailable ones disabled; mobile-first; 44px targets.
- `components/dropoff/payment-choice.tsx`: Pay online now / Pay cash at drop-off, with the
  upfront line: "Payment is due up front: online now, or in cash when you drop off your cards,
  before any work starts."
- `components/dropoff/cash-card-form.tsx`: rows prefilled from the cart's cards.
- Order builder and prep form: a third method tile "Drop off in Ridgewood, NJ" with the
  above inside it when selected. Visual style: match the existing method tiles exactly.

## Admin

- `/admin/dropoffs`: tabs Requests (requested, newest first; online unpaid shown as
  "Awaiting payment", approve disabled until paid), Calendar (approved, week view with
  day columns 11-3 and month list on phones), Past. Each request: customer name/email/phone,
  requested time, payment method and paid state, order link + summary (cards, tier/services,
  total), cash card list, Approve / Decline (with optional note). Add to admin nav.
- API under `/api/admin/dropoffs/*` using `requireAdmin()`.

## Files and owners (parallel agents; stay inside your files)

1. Foundation: migration, `lib/dropoff/area.ts`, `availability.ts`, `booking.ts`, `address.ts`,
   `app/api/dropoff/availability/route.ts`.
2. Customer components: `components/dropoff/*`.
3. Restoration checkout: `components/order-builder/*`, `app/api/checkout/route.ts`, success page.
4. Prep checkout: `app/(public)/prep/order/*`, `app/api/prep/checkout/route.ts`.
5. Admin: `app/admin/dropoffs/*`, `app/api/admin/dropoffs/*`, admin nav entry.
6. Notifications: `lib/dropoff/notify.ts`, SMS templates, `/api/cron/dropoff-reminders`,
   `netlify/functions/cron-dropoff-reminders.mjs`, `/dropoff/reschedule` page + API.
7. Customer order views: show the appointment on `/orders/[orderNumber]` and
   `/account/orders/[id]` (address only when approved), request-received confirmation.
8. Old-site compatibility (read-only review of `gswizzy111/card-restoration`): what its
   Stripe webhook and admin do with `inbound_method = 'dropoff'`; report needed fixes.
9. Everywhere else in this repo that branches on `buy_label`/`self_ship`
   (admin order pages, receiving, support, labels, refund facts, claim docs, sms existing-orders,
   payment breakdown): make `dropoff` behave like `self_ship` and label it "Drop-off".

## CHANGE (lead, after the old-site review): stored value is `dropoff_appt`

`orders.inbound_method = 'dropoff'` ALREADY exists and means "cards already in hand"
(admin manual / card-show orders: status `received`, intake counts them received on creation).
So appointment orders store **`inbound_method = 'dropoff_appt'`**. The checkout request field and
Stripe metadata can still say `shipping_method: "dropoff"`, but anything written to
`orders.inbound_method` (and prep equivalents) is `dropoff_appt`. Never change how the existing
`'dropoff'` value behaves. `dropoff_appt` behaves like `self_ship` (cards not here yet, status
`awaiting_cards`), with no "ship your cards to <address>" instructions and no inbound label
(`shipping_rate_object_id` must be absent from Stripe metadata). Display it as "Drop-off appointment".
No migration constraint exists on inbound_method.

## CHANGE (owner, Dec 12 2026): closed days

- **Sundays** (New York day) are always closed.
- **Owner-blocked days** live in `store_config` under `dropoff_closed_days`, a JSON array of
  `YYYY-MM-DD` strings, seeded by `supabase/migrations/20261213_dropoff_closed_days.sql`
  (Dec 13 and Dec 23-27, 2026; insert only if missing). The admin edits them in the
  "Closed days" box on `/admin/dropoffs` (`GET`/`PUT /api/admin/dropoffs/closed-days`,
  `requireAdmin()`, validated, sorted, deduped).
- `isClosedDay(ymd, closedList)` (pure, client-safe, `lib/dropoff/area.ts`) covers both;
  `getClosedDays()` / `saveClosedDays()` (server-only, `lib/dropoff/closed-days.ts`) read and
  write the key. `isSlotInWindow` stays pure and does not know about closed days.
- Enforced on the server: `getAvailability` returns a closed day's slots as
  `{ available: false, closed: true }`; `isSlotBookable`, `createDropoffRequest` and
  `rescheduleWithToken` refuse them (`invalid_slot`) through `isSlotOnClosedDay()`. If the
  key can't be read, every slot is treated as unbookable.
- Slot picker: closed days are disabled chips labeled "Closed" and are skipped when it
  opens the first open day.

## Pickup as a return option (owner, Dec 13 2026)

The customer can have their cards **picked up in Ridgewood, NJ** instead of shipped back, at
the same location and with the same slots as drop-offs. The exact address stays server-only
(`getDropoffAddress()`), sent only on approval and in the reminder.

- **Checkout** (restoration `components/order-builder/*` + `app/api/checkout/route.ts`, prep
  `app/(public)/prep/order/prep-order-form.tsx` + `app/api/prep/checkout/route.ts`): next to the
  "Return shipping back to you" rates (self-ship, drop-off, international) a $0 option
  "Pick up in Ridgewood, NJ" with the line "We'll email you when your cards are ready so you can
  request a pickup time. The exact address comes once your time is approved." With a prepaid
  label it is its own choice under the rates ("Getting your cards back": Ship them back to me /
  Pick up in Ridgewood, NJ); the label's rate is then charged once (the trip to us). Constants
  and the stand-in rate (`PICKUP_RATE`, id `pickup`) are in `lib/pickup.ts`.
- **Request**: `return_method: "pickup"` (missing or `"ship"`: shipped back, as before). Self-ship
  and drop-off pickups send no `shipping_rate` (prep: no `shipping_rate_object_id`); the server
  prices shipping with `shippingCharge(method, trip, returns, pickup = true)` (no trip back).
  Pickup can't take return or round-trip insurance (only a prepaid label's trip to us).
  Cards on 2+ tiers get no together-or-separate question (nothing ships back).
- **Stored**: `orders.return_method = 'pickup'` (`supabase/migrations/20261213_pickup_return.sql`,
  additive, rerunnable). No `return_carrier` is saved for a self-ship/drop-off pickup. The signed
  text has "- Return: Pick up in Ridgewood, NJ: $0.00"; Stripe gets no $0 line item, the
  payment page says it in `custom_text.submit` and the metadata has `return_method: pickup`.
  `shipping_rate_object_id` stays set for a prepaid label (the inbound label is still bought).
- **Never a return label**: `buyBagLabel` (`lib/intake/shipping/bag-shipments.ts`) and
  `buyOrderReturnLabel` (`order-label.ts`) refuse pickup orders (409, `PICKUP_NO_LABEL`); the
  ship queue leaves them out (`pickupOrderIdsAmong`, `lib/pickup-server.ts`); the admin order
  page shows "Return: Pickup in Ridgewood, NJ" instead of the label buttons. Added cards on a
  new tier pay nothing for return shipping (`lib/add-cards-shipping.ts`).
- **Ready for pickup**: when the order becomes Completed (`setOrderStatus` in `lib/order-status.ts`,
  so the status button and the automatic completion alike), `sendPickupReadyOnce` claims
  `orders.pickup_ready_sent_at`, stores the SHA-256 of a one-time token in
  `orders.pickup_token_hash` and emails (+ texts with consent) "Your cards are ready for pickup"
  with `/pickup/request?token=...`. The admin order page can send a fresh link
  (`POST /api/admin/orders/[id]/pickup-link`; the old one stops working).
- **Requesting a time**: `/pickup/request` (private path in `lib/tracking-guard.ts`) shows the
  `SlotPicker` (`purpose="pickup"`); `POST /api/pickup/request` spends the token
  (`requestPickupWithToken`) and books a `dropoff_appointments` row with **kind `'pickup'`,
  payment `'none'`**, status `requested` (one active pickup per order). Pickups and drop-offs
  share the slots (the unique active-slot index). Payment `'none'` is never expired as an unpaid
  online hold and is never counted as a cash drop-off.
- **Admin**: `/admin/dropoffs` lists pickups with a "Pickup" badge; Approve / Decline as for
  drop-offs (they count in the nav badge). `lib/dropoff/notify.ts` words every message for a
  pickup when `kind = 'pickup'` (approved and reminder carry the address; declined links to
  `/dropoff/reschedule?token=...&for=pickup`). The 30-minute reminder cron is unchanged.
- **After the pickup** the admin sets the order to **Delivered** (existing status; no new statuses).
- **Old site**: it doesn't know `return_method`. Its webhook still buys only the inbound label
  (correct for pickup). Its admin and ship queue would still offer a return label for pickup
  orders: buy return labels on this site only.

## CHANGE (owner, Dec 12 2026): approval texts and the calendar

- **Texting hours** for every drop-off and pickup text: 9:00 AM to 8:00 PM New York time,
  whatever the order's address (`DROPOFF_TEXT_WINDOW`, `lib/sms/dropoff-queue.ts`). Outside
  them the text is **held**, not skipped: saved in `sms_messages` with kind `'dropoff'`, its
  exact body, `dropoff_appointment_id` and `send_after` = the next 9:00 AM. The send job
  (`/api/cron/sms-send`, `netlify/functions/cron-sms-send.mjs`, every 5 minutes) claims them
  with `claim_dropoff_sms()` (its own claim function: `claim_sms_messages()`, shared with the
  old site, never takes them) and sends each after checking again: not opted out, under 24
  hours old, and for an approval the appointment still approved and still ahead. Reminders
  are never held (the text is skipped, the email still goes).
  Migration: `supabase/migrations/20261214_dropoff_sms_queue.sql` (additive, rerunnable).
  Until it is applied, a text outside texting hours fails with a message naming it.
- **What the admin sees**: every notify function answers `{ email, sms, emailTo, emailError,
  smsTo, smsNote, smsSendAt }`; `deliveryReport()` (`app/api/admin/dropoffs/shared.ts`) turns
  it into lines like "Email sent to x@y.com." / "Text sent to (201) 555-1234." / "Text to ...
  is queued for Sat, Dec 13, 9:00 AM Eastern" / the exact failure. Approve and
  **Resend confirmation** (`POST /api/admin/dropoffs/[id]/resend`, approved and upcoming only)
  answer `{ ok, sent, warnings }`.
- **Calendar tab**: every upcoming obligation (approved drop-offs and pickups, plus requests
  still waiting, faded, "Awaiting your approval"): a 14-day agenda by default (Today, Tomorrow,
  then each day with something), or a month grid (`view=month`, dots per day, a day opens its
  list). "Add to my calendar" downloads `GET /api/admin/dropoffs/calendar.ics` (admins only:
  approved appointments for the next 60 days, 15-minute events, location = `getDropoffAddress()`).
