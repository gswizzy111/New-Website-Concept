# Order updates by Instagram DM

Customers can get their order updates (cards received, each restoration step,
done, shipped with tracking) as Instagram DMs from @the_card_doc, sent through
ManyChat.

## Instagram's rules (why it works this way)

- A business can only DM someone who messaged it first. Instagram identifies
  people by an ID it gives the business, not by their username, so a username
  typed at checkout can't be messaged on its own.
- Automated messages only go through within **24 hours of the customer's last
  message**. After that Instagram (and ManyChat) refuse them. The "human
  agent" exception is for replies typed by a person, not automation.

So: the customer types their username at checkout, then DMs **UPDATES** to
@the_card_doc. That one DM links their Instagram to the order. Every update
DM ends with "Message UPDATES anytime for the latest", because each message
they send opens the 24-hour window again. An update Instagram refuses is kept
as "not delivered"; their next UPDATES gets where every order is right then.

## How it fits together

| Piece | Where |
| --- | --- |
| Optional "Instagram" field (Recommended) at checkout | `components/checkout/instagram-field.tsx`, restoration step 2 and PSA prep |
| Saved as `orders.instagram_handle` (lowercase, no @) | `app/api/checkout/route.ts`, `app/api/prep/checkout/route.ts` |
| "Turn on Instagram updates" box after paying | `components/checkout/instagram-updates-box.tsx` on `/checkout/success` |
| ManyChat calls us on UPDATES / STOP | `app/api/webhooks/manychat/route.ts` |
| Contacts, links, DM queue, triggers | `supabase/migrations/20261218_instagram_updates.sql` |
| Sender, every 5 minutes | `netlify/functions/cron-instagram-send.mjs` -> `/api/cron/instagram-send` -> `lib/instagram/outbox.ts` |
| Wording | `lib/instagram/templates.ts` (step DMs use the step explanations from `lib/restoration-stages.ts` word for word) |
| Admin | order page, under the customer: the username, whether DM updates are on, the last DM |

Rules the sender follows (`lib/instagram/decide.ts`): nothing for cancelled or
refunded orders or after STOP; nothing more than a day late; only while the
order's status still fits; only the newest of an order's waiting DMs; a DM is
claimed before it's sent, so it never goes twice.

A repeat customer whose username is already linked is linked to a new order
at checkout automatically (no new UPDATES needed, though the 24-hour rule
still applies).

## Turning it on (owner, about 15 minutes)

Nothing shows on the site and nothing is sent until both settings below are
in Netlify.

1. **ManyChat API key.** ManyChat > Settings > API > Generate API Key (needs
   ManyChat Pro). In Netlify (Site configuration > Environment variables) add
   `MANYCHAT_API_KEY` with that key, marked as secret.
2. **Webhook secret.** Make a long random string (at least 24 characters, for
   example from a password manager). Add it in Netlify as
   `MANYCHAT_WEBHOOK_SECRET`, marked as secret. You'll paste the same string
   into ManyChat in step 4.
3. **Redeploy** production in Netlify (Deploys > Trigger deploy) so the site
   picks up both settings.
4. **ManyChat automation.** Automation > New Automation, Instagram, trigger
   "User sends a message" with keywords `UPDATES`, `UPDATE`, `STOP`. Add an
   **External Request** action:
   - Method `POST`, URL `https://thecarddoc1.com/api/webhooks/manychat`
   - Headers: `x-webhook-secret` = the secret from step 2
   - Body: tick **Add Full Contact Data** (it sends the contact's ID,
     Instagram username and what they typed). Or a JSON body with
     `subscriber_id` = Contact Id, `ig_username` = Instagram Username,
     `text` = Last Text Input.
   - Response mapping: `$.reply` into a new text custom field, for example
     `card_doc_reply`.
   Then a **Send Message** step with `{{card_doc_reply}}`. (A Dynamic Block
   pointed at the same URL works too: the answer is also ManyChat v2
   content.)
5. **Test.** Place or pick an order with your own Instagram username on it
   (`orders.instagram_handle`), DM UPDATES from that account: the reply lists
   the order. The admin order page then says "DM updates on".

If the secret is wrong ManyChat gets 401 and the customer gets no reply.
