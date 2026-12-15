# lib/intake: interfaces for the Receiving section

Foundation of the receiving / tier bag / QR / 8-step tracking system. Read this
before building on it. Code is the source of truth; every export has a short
doc comment.

## Ground rules

- **Server vs client.** Pure modules (safe in client components and tests):
  `types.ts`, `codes.ts`, `business-days.ts`, `stage-plan.ts`, `step-picker.ts`,
  `receiving-plan.ts`, `views.ts`, and `computeDueDate` in `due-dates.ts`
  (`due-dates.ts` has no server-only import; its loaders take a client).
  Server only (`import "server-only"`): `receiving.ts`, `stages.ts`, `data.ts`,
  and `lib/order-status.ts`.
- **Client argument.** Every database function takes the server admin client
  first: `const admin = createAdminClient()` (`lib/supabase/admin.ts`).
  Exception: `setOrderStatus(input, admin?)` and
  `refreshBagCompletionForCard(cardId, admin?)` default it.
- **Auth is the caller's job.** Pages: `await requireAdmin()`; routes:
  `if (!(await isAdmin())) 401`. Audit name: `(await getAdminSession())?.username ?? null`
  passed as `by`.
- **Results never throw for expected problems.** Services return
  `{ ok: true, ... }` or `{ ok: false, status, error }` (`IntakeResult<T>`);
  use `status` as the HTTP status and show `error` as is (plain sentences).
- **Before the migration is applied** (`supabase/migrations/20261123_intake_tracking.sql`)
  loaders return `{ ok: false, status: 500, error }` whose message names the
  missing column/table (see `app/admin/receiving/_components/schema.ts`
  `isMissingSchema`). The two hooks in existing routes do nothing then.
- **Days** are `"YYYY-MM-DD"` New York calendar days. Timestamps are ISO strings.
- **Tiers** are stored keys: `regular` Bronze B, `expedited` Silver S,
  `premium` Gold G, `ultra_premium` Platinum P, `elite` Diamond D,
  `fast_pass` Fast Pass F, `prep` Prep R (`prep_standard` is read as `prep`),
  anything else U. Effective tier = `cards.tier ?? orders.restoration_tier`.

## Schema (20261123_intake_tracking.sql; not applied by agents)

- `tier_bags` (`TierBagRow`): id, order_id, tier, batch (1+), bag_code (unique),
  received_on, due_date, due_status (`calculated | manual | needs_review |
  missing_received_date | pending`), turnaround_days, due_note, completed_at,
  completion_seen_at, label_printed_at, source (`receiving | migration`),
  created_at, created_by. Unique (order_id, tier, batch). Cascades with the order.
- `tier_bag_due_changes` (`TierBagDueChange`): insert-only (updates refused),
  reason required (non-blank).
- `business_holidays`: day (pk), name, created_at. Seeded 2026-2028 (observed days).
- `cards` new columns: card_seq, card_code (unique), bag_id (references
  tier_bags, NO ACTION: **a bag can't be deleted while it has cards**; deleting
  the order still takes its cards and bags together), received_at, received_by,
  awaiting_arrival (default false), receiving_photo_urls (default `{}`).
  Unique (order_id, card_seq).
- Backlog: `backlog_now()` skips `awaiting_arrival` cards; the card trigger logs
  awaiting flips as `card_removed` / `card_added`, so `backlog_compute()`
  (unchanged) replays them exactly. Verified against the live functions.
  **Never insert a card with awaiting_arrival = true** (insert, then update).
- RLS on, no policies: only the service role reads these tables.

## types.ts

`DueStatus`, `BagSource`, `ReceivingStatus` (`"not received" | "partially received" | "received"`),
`CompletionStatus` (`"in progress" | "partially completed" | "all cards done"`),
row types `TierBagRow`, `TierBagDueChange`, `IntakeCardRow`, `IntakeOrderRow`, `StageEventRow`,
and the view models:

- `IntakeCard`: id, orderId, seq, code (Card ID or null), qrUrl, name, set, year,
  number, variation, notes, tier (effective), tierName, tierSource
  (`card | order | null`), status, refunded, customerPhotos (`cards.photo_urls`,
  never modified here), catalogImageUrl, receivingPhotos
  (`cards.receiving_photo_urls`), receivedAt, receivedBy, receivedOn (bag's
  received_on, else NY day of receivedAt), awaitingArrival, bagId, bagCode,
  completed, completedAt, `stage: CardStageState`, `flags: CardFlags`
  (`missingImage` = no customer and no receiving photo; `missingTier`;
  `missingReceivedDate` = in a bag with no received_on, or an arrived order
  with no receipt record and no historical received day).
- `CardStageState`: round, completed, currentIndex (-1 not started, 0-7, 8 done),
  current (stored name or null), currentLabel ("Not started", "Drying", "Done"),
  doneStages (steps reached this round, not the current one; any order, so
  a skipped step isn't done), remainingStages (not reached this round),
  furthestIndex (furthest step reached this round, -1 none: the email rule's
  mark), `next: NextStep | null` (the following step in STAGES order), updatedAt,
  `history: StageHistoryEntry[]` (oldest first; kinds `received | stage |
  round_started | completed`, with at, by, round, stage, label, bulk).
- `NextStep`: `{ kind: "stage", stage, label } | { kind: "complete", label: "Done" }`.
- `BagSummary` (also what the label panel uses): id, orderId, orderNumber,
  customerName, tier, tierName, tierLetter, batch, code (Bag ID), qrUrl,
  receivedOn, dueDate, dueStatus, turnaroundDays, dueNote, completedAt,
  completionSeenAt, labelPrintedAt, source, createdAt, createdBy, cardCount
  (non-refunded), completedCount, complete (computed now), stagesDiffer (more
  than one group in stageGroups, "done" counts as a group), `stageGroups:
  BagStageGroup[]` (key `not_started | <stage> | done`, stage, completed, label,
  cardIds; ordered not started, steps 1-8, done), `cards: BagLabelCard[]`
  (id, seq, code, qrUrl, name, set, number; non-refunded, by card number).
- `IntakeOrder`: id, orderNumber, customerName, customerEmail, customerPhone,
  status, statusLabel, paymentStatus, restorationTier, tierName, inboundMethod,
  isDropoff, customerNotes, createdAt, historicalReceivedOn (first
  'Status updated to: Cards Received' event day, else drop-off creation day,
  else null).
- `OrderIntake`: order, cards (by card number; refunded included), bags
  (fastest tier first, then batch), receiving, completion, `counts`
  (total, received, awaiting, notReceived, completed, refunded, missingImage,
  missingTier, missingReceivedDate; all over non-refunded cards except refunded).
- `IntakeResult<T>` = `({ ok: true } & T) | { ok: false; status: number; error: string }`.

## codes.ts (pure)

| export | |
|---|---|
| `TIER_LETTERS`, `TIER_NAMES`, `TIER_ORDER` | maps above; order fast_pass, elite, ultra_premium, premium, expedited, regular, prep |
| `normalizeTier(t): string \| null` | trim, `prep_standard` -> `prep`, blank -> null |
| `effectiveTier(cardTier, orderTier): string \| null` | |
| `tierLetter(tier): string` | `U` for unknown/none |
| `tierDisplayName(tier, names?): string` | `names` = restoration_settings display names; "No tier" when none |
| `tierRank(tier): number` | sort key |
| `cardCode(orderNumber, seq): string` | `CD-2549-03`, `CD-2549-104` |
| `bagCode(orderNumber, tier, batch = 1): string` | `CD-2549-P`, `CD-2549-P2` |
| `normalizeCode(raw): string` | upper case, URL-decoded, leading `#` dropped, the code from a pasted `/q/...` link (any host, any case, `?`/`#`/trailing `/` ignored), spaces read as dashes (`cd 2549 03` -> `CD-2549-03`), `CD2549` -> `CD-2549`; `""` unless letters/digits with at least one dash, max 40 (so never `%`, `_`, `*`, `/`, `:` or a line break). A bare number (`2549`, `#2549`) is never a code |
| `type CodeKind = "order" \| "card" \| "bag"` | |
| `codeKind(code): CodeKind \| null` | shape only, on a normalized code: order `^[A-Z]+-\d+$` (CD-2549, CD-12345), card `^[A-Z]+-\d+-\d{2,}$` (CD-2549-03, -104), bag `^[A-Z]+-\d+-[A-Z]\d*$` (CD-2549-P, -P2..-P99); never overlap |
| `orderPhotosPath(orderId, bagId?): string` | `/admin/receiving/<orderId>/photos`, with `bagId` `...?bag=<bagId>` (ids URL-encoded) |
| `openCodePath(code): string` | the scan landing: `/admin/receiving/open/CD-2549-P` (normalized code) |
| `codeTargetPath(kind, id, orderId?, code?): string` | where `/q` sends a resolved code: order and bag -> `openCodePath(code)` (the scan landing); without `code` (or a code of another kind) as before: order -> `orderPhotosPath(orderId \|\| id)`, bag -> `orderPhotosPath(orderId, id)` (`/admin/receiving/bag/<id>` without an orderId); card -> `/admin/receiving/card/<id>`; location -> `scanPathForLocation(code \|\| id)` |
| `bagOrderCode(code): string \| null` | the order code in a Bag ID: `CD-2549-G2` -> `CD-2549` (null for any other kind) |
| `removedBagPath(orderCode, bagCode)` | where `/q` sends a Bag ID whose bag is gone but whose order exists: `/admin/receiving/open/CD-2549?gone=CD-2549-P` |
| `removedBagNote(gone, orderNumber, bagCodes, movedCodes?)` | the landing's note: "Bag CD-2549-P no longer exists: its cards moved." (in `movedCodes`, a tier change removed it), else "There's no bag CD-2549-Z on this order now."; null for another order's code or a bag it has |
| `qrPath(code): string` | `/q/CD-2549-03` |
| `qrUrl(code): string` | QR content, ALL upper case: `HTTPS://THECARDDOC1.COM/Q/CD-2549-P` (uses `siteUrl()`); the tier bag label's one QR is `qrUrl(bagCode)` |
| `compareCardsForSeq(a, b)` | (created_at, id) order with microseconds |
| `nextCardSeqs(cards): { id, seq }[]` | numbers for cards without one, after the max; never renumbers |

## business-days.ts (pure)

`NY_TIME_ZONE`, `DEFAULT_HOLIDAYS` (same 18 rows as the seed), `isDay(v)`,
`nyToday(now?)`, `toNyDate(ts)` (null if invalid), `addCalendarDays(day, n)`,
`weekday(day)` (0 Sun), `isWeekend(day)`, `isBusinessDay(day, holidays?)`,
`addBusinessDays(fromDay, n, holidays?)` (counting starts the business day
after fromDay; 2026-11-15 + 15 with 2026-11-26 off = 2026-12-07),
`businessDaysBetween(from, to, holidays?)` (signed: due in N / overdue by -N),
`holidaySet(rows)`, `DEFAULT_HOLIDAY_SET`, `businessDaysOverdue(dueDay, today,
holidays?)` (0 until past, then at least 1: due Fri is 1 late on Sat and Mon),
`businessDaysToDue(dueDay, today, holidays?)` (left, 0, or -overdue). Every
"overdue" and "days left" shown in admin counts business days (owner, Dec 15
2026), never calendar days.

## due-dates.ts

- `PREP_TURNAROUND_KEY = "prep_turnaround_max_days"` (store_config; not set today, so prep bags get `needs_review` and no date until a settings page writes it).
- `computeDueDate({ receivedOn, turnaroundDays, holidays, historical? }): { due_date, due_status, turnaround_days }` (pure): no day -> `missing_received_date`; no turnaround -> `needs_review`; historical -> date + `needs_review`; else `calculated`.
- `loadTurnarounds(admin): Record<tier, number | null>` (restoration_settings.turnaround_max_days + prep), `turnaroundFor(admin, tier)`.
- `loadHolidayRows(admin): { day, name }[]`, `loadHolidays(admin): Set<string>` (fall back to `DEFAULT_HOLIDAYS` if the table can't be read).
- `BAG_COLUMNS` (select list for `TierBagRow`).
- `changeBagDueDate(admin, { bagId, newDue, reason, by }): IntakeResult<{ bag: TierBagRow }>`: reason required (<= 500 chars); sets `due_status 'manual'`, `due_note = reason`, logs `tier_bag_due_changes` (reverts if the log fails). Same date + reason = "reviewed".
- `setBagReceivedOn(admin, { bagId, receivedOn, by, holidays? }): IntakeResult<{ bag }>`: not in the future; recomputes the due date (bag's turnaround snapshot, else today's tier setting; `migration` bags stay `needs_review`) unless the due date is `manual`; logs a due change when the date changes.
- `lacksDueDate(bag)` (pure) and `fillMissingDueDates(admin, { orderId, by, holidays?, turnarounds? }): { filled: { bagId, bagCode, dueDate, dueStatus }[] }`: bags saved with no due date because their tier had no turnaround then (Prep before `PREP_TURNAROUND_KEY` is set), not `manual`, with a received day, get the date their tier's turnaround gives now (same rule as `setBagReceivedOn`); the update is guarded (`due_date is null`, not manual), each fill logged in `tier_bag_due_changes`; never throws. Saving the setting itself never dates old bags: "Print labels" does, per order.

## receiving-plan.ts (pure) and receiving.ts (server)

- `planReceiving({ order, cards, bags, cardIds, receivedOn, markOthersAwaiting?, tierNames? }): PlanResult` with `ReceivingPlan` { seqs, bags: `PlannedBag[]` (tier, tierName, batch, code, existingId, cardIds), alreadyReceived, markAwaiting, totalCards, receivedBefore, receivedAfter, eventText }. `NeedsTier` = { cardId, seq, name }. `MAX_CARDS_PER_RECEIPT = 500`.
- `receiveCards(admin, { orderId, cardIds, receivedOn?, by, markOthersAwaiting? = true }): ReceiveResult`
  - ok: `{ receivedCardIds, alreadyReceived, bags: ReceivedBag[] (id, code, tier, tierName, batch, created, cardIds, receivedOn, dueDate, dueStatus), markedAwaiting, orderStatusChanged, emailFailed, eventText }`
  - refused: `{ ok: false, status, error, needsTier? }` (400 not on order / refunded / no tier / bad date; 404; 409 cancelled order or a concurrent receipt twice; 500).
  - Order of writes: Card IDs, bags, awaiting flags, received cards, then `awaiting_cards -> received` via `setOrderStatus(..., onlyIfCurrent)` (same event text and emails as the status button; no other status ever changes), then a staff-only `order_events` row `event_type 'cards_received'`: "Received 3 of 5 cards: Platinum bag CD-2549-P (2), Gold bag CD-2549-G (1)" (later receipts: "Received 2 more cards (5 of 5 in): ...").
  - Same tier + same received day + bag not completed -> the bag is reused; otherwise the next batch. Pass `markOthersAwaiting: false` for the Historical Order Setup (cards there all arrived long ago).
- `unreceiveCard(admin, { cardId, by }): { ok: true, bagDeleted } | refusal`: only while the card has no stage event and isn't done (409). Flags it awaiting if other cards of the order are received, else clears every awaiting flag of the order. Deletes the bag if empty, else refreshes its completion. Logs `card_unreceived` (staff only).
- `ensureCardCodes(admin, orderId): Map<cardId, { seq, code }>`: assigns missing Card IDs (throws on database errors).

## stage-plan.ts (pure) and stages.ts (server)

**Steps in any order** (the owner, Nov 25 2026): staff put a card at any of the
8 steps, skipping ahead or going back; a card's step is its newest stage event
of the round. **Customer email rule** (`stepEmailsCustomer(target, furthest)`,
pure): only a step PAST the furthest step the card reached this round emails
the customer (one email per order per request, as before) and its event is
customer visible; going back (even to a skipped step) or re-entering a step
already reached sends no email and writes a staff-only event
(`is_customer_visible: false`, so the customer's order page timeline only
shows progress). A new round starts from nothing. Done never sends a step
email; but the order's last card done completes the order, and that sends
the customer's usual completed email (`order-autocomplete.ts`, below).

- **Done is at no step** (owner, Nov 28 2026: "when I mark a card as done it
  ends up sitting in the in clamps but its done. When a card is marked as
  done, mark it as done and remove it from any of the steps"):
  `currentStepOf(card, events)` (card = { id, completed, current_round? };
  events newest first) is a card's step as EVERY view shows it: null for a
  done card whatever its newest stage event says, else its newest stage event
  of its round (`currentStages()`). `currentStepsOf(cards, events)`: card id
  -> step, done cards left out (the order page's Restoration Stages and the
  support order page read it; before, the order page read `currentStages()`
  and showed a done card's last step, e.g. Clamp Work, highlighted).
  `cardStageState` uses it (so the card, bag, photos, receiving, scan landing,
  Scan page, Desk, Bags board and Shelf views all agree). Stage events are
  never deleted: un-doing a card shows its last step again. A done card gets
  no step (`setCardStage` 409 `DONE_NO_STEP_TEXT`, `planAdvance` skips it as
  `done`) and goes in no holder or desk (`planCards`, `doneCardPlaceText`);
  only "Start Round N" (`POST /api/admin/cards/[id]/round`) or un-marking
  Done puts it back to work. Tests: `tests/intake/done-clears-step.test.ts`;
  e2e `done-clears-step`.
- `NOT_STARTED_LABEL`, `DONE_LABEL`, `stageIndex(stage)`, `nextStepAfter(stage | null): NextStep`.
- `currentStepOf`, `currentStepsOf`, `DONE_NO_STEP_TEXT` ("This card is done, so it isn't at any step. Un-mark Done (or start the next round) to put it at a step again."), `doneCardPlaceText(label)` ("CD-2549-03 is done: it goes back in its bag, not in a holder or on a desk. To work on it again, un-mark Done on its order page or start the next round.").
- `furthestStageIndex(cardId, round, events): number` (-1 none), `stepEmailsCustomer(target, furthest): boolean`.
- `cardStageState(card, events): CardStageState`: `card` = { id, completed, completed_at?, current_round?, received_at?, received_by? }; `events` = the order's order_events NEWEST FIRST (stage_update and round_started rows are used). Current stage is `currentStepOf()` (null when done).
- `planAdvance({ cards: AdvanceCard[], cardIds, fromStage?, fromStages?, toStage? }): { ok, plan: AdvancePlan } | refusal`; `AdvanceCard` = { id, current, completed, refunded, awaiting, round, furthest? }; `AdvancePlan.moves` = { cardId, stage, round, email }[]; `SkipReason` = `different_stage | already_there | done | refunded | awaiting_arrival | not_on_order`. Guard: a card moves only while its step is still `fromStages[id]` (else `fromStage`; one of them is required); a card at the target already is `already_there` (checked first, so a repeat is a no-op).
- `isBagComplete(cards)`, `bagCompletionPatch(bag, cards, now, orderStatus?)`, `stageGroups(cards)`.
- `keepsHistoricalCompletion(bag, orderStatus)`: a `migration` bag of a finished order (completed / shipped_back / delivered) stays complete even though its old cards were never ticked done (finished historical orders are never reopened). `refreshBagCompletion`, the loaders' healing and `bagView().complete` all follow it.
- `advanceCards(admin, { orderId, cardIds, fromStage?, fromStages?, toStage?, by }): AdvanceResult`
  - Puts the chosen cards at `toStage`: any stage name, earlier or later than now, or `"complete"` (done, like the Done toggle, from any step). Without `toStage`: the step after `fromStage` (the old one-tap advance; from Final Dry it marks the card done). Only cards still at the step the page showed move (`fromStages[id]`, else `fromStage`; null = not started).
  - Writes exactly what the stage buttons write: `order_events` `stage_update`, description `Stage: <stage> [card:<id>]`, metadata `{ card_id, stage, round, by, bulk }`; customer visible only when the step is new for the customer (`moved[].email`).
  - ok: `{ target, moved: { cardId, stage, round, email }[], completed: cardId[], skipped: { cardId, reason, current }[], emailed, bagsCompleted: bagId[], orderCompletion?, bagPlaces? }` (done cards go back in their bag, out of any holder: `returnCardsToBags`; `bagPlaces` says where each bag is). One customer email per call listing the moved cards with `email` (none for going back, re-entering or "done"). Show `skipped` to staff.
  - Reads the order's cards and stage events in pages (`fetchAll`, events newest first by `created_at`, then `id`), so a big order's furthest step and the `fromStages` guard see every event.
- `POST /api/admin/intake/stages` `{ orderId, cardIds, toStage?: <stage> | "done", fromStage?, fromStages?: { [cardId]: stage | null }, scannerId? }` -> `{ moved, completed, newStep (cardIds in the email), skipped, target, emailed, bagsCompleted, orderCompletion?, bagPlaces?, released?, freed? }`; the old `{ orderId, cardIds, fromStage }` still advances one step.
- **Step change leaves its slot** (owner, Dec 1 2026: "if It is in slab crack #1 and then i manually move it to humidity press, it moves away from slab crack #1"; `lib/intake/tracking/step-slot.ts`, server): `advanceCards` (every caller of the stages route: the Scan page's "Change step", the step picker on the card, bag and Completed pages and the Bags board) and `setCardStage` (the order page's step buttons) read where each card is before the step is written (`readCardSpots`), then `leaveOtherStations`: a card in a work-station slot (kind 'station') whose stage isn't its new step comes out of it (location null, out in hand, as Take out leaves it; only while it is still in that slot), with a card_moves `release` row (step before and after, `by`, `scanner_id` from the stages route's checked `scannerId`). A desk, CRACKED AND WAITING, BOOK DRYING, any other place, a slot at that step, or no place (its bag): only the step changes (`leavesSlotOnStep`, pure, `places.ts`). A card at that step already but still in a slot of another step (a retry, or left there before this rule) comes out too, with no step event or email; twice changes nothing. Answers `released: StepRelease[]` and `freed` (the slots now empty), left out when none; a failed move or log answers 500 "Step saved. Couldn't …". Words: `stepLeftSlotText` ("Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the HUMIDITY PRESS slot to put it in."), on the Scan page (until the next scan) and in the step picker's line; the order page refreshes. The step email and text rules are unchanged. Tests: `tests/intake/step-leaves-slot.test.ts`.
- `setCardStage(admin, { orderId, cardId, stage, by }): { ok: true, changed, email, emailed, released?, freed? } | refusal`: one card to one of the 8 steps (the order page's Restoration Stages buttons, `POST /api/admin/orders/[id]/stage`), same email rule: customer visible and emailed only past the furthest step this round; going back or re-entering is staff only; a card already at that step writes nothing (`changed: false`). A done card gets no step: 409 `DONE_NO_STEP_TEXT`, nothing written, no email (the order page shows a done card's row as Done with that line instead of the 8 buttons; "Start Round N" stays). 400 unknown stage, 404 card not on the order.

## step-picker.ts (pure)

The step picker (`StepPicker` in `components/intake/tracking-actions.tsx`): the
8 steps (admin names, "Drying" for Book) and Done as 9 buttons in order in a
`role="group"` named "Step for …", the current one `aria-pressed`, a check on
steps reached this round; one tap sends `toStage` + `fromStages`. Card page:
open; bag page: open for the whole bag, behind "Move these N cards" (a group,
when the bag's cards differ) and "Change step" (a card row); Bags board: "Set
the step". Done for several cards asks "Yes, mark done". `pickerChips(cards,
reached?)` (a step chip is current when every card NOT done is at it, so a bag
of 2 done + 3 at Humidor shows Humidor pressed; Done when every card is done),
`pickerRequest(orderId, cards, target)` (null: nothing to move; the picker then
says `pickerNothingToMove(target)`: "Already at Humidor." / "Already done."),
`pickerNeedsConfirm`, `pickerOutcome(target, requested, response)` (the line
after a tap; after Done it adds where the cards go back, from the route's
`bagPlaces`: "Marked done. Put it back in REYES's bag: Open bags box, under
R.", and `notes`: the order's auto-complete line, green when it completed the
order, amber otherwise), `groupPickerCards(stageGroups)`, `DONE_TARGET = "done"`.
- `refreshBagCompletion(admin, bagIds): { completed: bagId[], reopened: bagId[] }`: never throws. Sets `completed_at` once every non-refunded card is done (keeps the earliest), clears it and `completion_seen_at` when a card reopens. Call it after anything that changes `cards.completed` or `bag_id`.
- `refreshBagCompletionForCard(cardId, admin?)`: hook used by the existing `cards/[id]/complete` and `cards/[id]/round` routes.

## views.ts (pure) and data.ts (server)

- `loadOrderIntake(admin, orderId, { heal? = true }): IntakeResult<{ intake: OrderIntake }>`
- `loadBag(admin, bagId): IntakeResult<{ bag: BagSummary; order: IntakeOrder; cards: IntakeCard[]; dueChanges: TierBagDueChange[] }>` (cards: non-refunded first, by card number; dueChanges newest first)
- `loadCard(admin, cardId): IntakeResult<{ card: IntakeCard; order: IntakeOrder; bag: BagSummary | null }>`
- `resolveCode(admin, raw): { kind: CodeKind; id; code; orderId? } | null`: no read unless `codeKind` matches; each kind looked up only in its own table (order: `order_number` ILIKE, safe because the shape has no wildcards, exact spelling preferred, a number on two orders -> null; card: `card_code`; bag: `bag_code`). `orderId` is set for an order (= id) and a bag, not for a card. Throws on a failed read.
- `loadTierNames(admin)`, `CARD_COLUMNS`, `ORDER_COLUMNS`, `INTAKE_EVENT_TYPES`.
- Loaders also heal bag completion (cards ticked done on the old site or by the ship trigger). Card IDs are NOT assigned on load: cards without one show `code: null` until `receiveCards` / `ensureCardCodes`.
- Pure builders: `buildOrderIntake({ order, cards, bags, events, tierNames })`, `orderView(row, events, tierNames?)`, `cardView(row, order, bag, events, tierNames?)`, `bagView(bag, order /* id, orderNumber, customerName, status */, cards, tierNames?)`, `receivingStatus`, `completionStatus`, `historicalReceivedOn`, `byCardNumber`, `byBagOrder`, `RECEIVED_EVENT_TEXT`.
- `historicalReceivedOn` is the day of the first 'Cards Received' status event, so for an order received through this system it is the day the status changed, not a back-dated received day; use the bag's `receivedOn` for due dates and labels.

## lib/order-status.ts (server)

`setOrderStatus({ orderId, status, trackingNumber?, onlyIfCurrent? }, admin?): SetOrderStatusResult`
= `{ ok: true, emailFailed?, notesEmailed?, skipped? } | { ok: false, httpStatus, error }`.
The former body of `POST /api/admin/orders/[id]/status`, unchanged: order row,
`Status updated to: <label>` event (customer visible), customer email, admin
"Cards Arrived" email, completion notes email. `onlyIfCurrent` changes the
status only while it still has that value (`skipped: true` otherwise).
`customerEmail: false` skips only the customer status email (a bag's "Mark
shipped" has just sent the shipped email with the tracking).

## order-autocomplete.ts (server): the last card done completes the order

Owner, Nov 25 2026 ("Do it automatically"). `completeOrderIfAllDone(admin,
orderId, by): OrderAutoComplete` (never throws; `completeOrdersIfAllDone` for
several orders, each once). Called once per order by every request that
newly marked a card done: `advanceCards` (stages route, step picker),
`markCardsDone` / assigning to the Done place (tracking `writePlan` step 7),
and the order page's Done toggle (`toggleCardCompletion` in
`card-completion.ts`, the former body of `POST /api/admin/cards/[id]/complete`).

- Completes only when every non-refunded card is `completed` (at least one;
  a card still on its way counts as not done), the order is `received` or
  `in_progress` (`AUTO_COMPLETE_FROM`) and `payment_status` is `paid`.
  Never from Awaiting Payment / Awaiting Cards / Cancelled, never again once
  Completed / Shipped Back / Delivered; un-doing a card never un-completes.
- Through `setOrderStatus({ status: "completed", onlyIfCurrent: <status read> })`:
  the status button's event, customer email and held completion-notes
  email; the conditional update means two requests finishing the last cards
  at once send ONE email (the other gets `reason: "taken"`). Then a
  staff-only `order_auto_completed` line: "Order completed automatically:
  last card done by gavin." (metadata `{ auto, by, cards }`).
- `OrderAutoComplete` = { orderId, orderNumber, customerName, completed,
  emailed, reason? (`not_all_done | no_cards | already_done | wrong_status |
  not_paid | taken | failed`), status, notesEmailed?, message?, error? }.
  `message` is the staff line: "Order completed. Pat Collector emailed.",
  "Order completed. No email sent: the order has no email address.", or
  for `wrong_status` / `not_paid` / `failed` why it wasn't completed.
- Responses (optional fields, present only when a card was newly marked
  done): `POST /api/admin/intake/stages` and `POST /api/admin/cards/[id]/complete`
  → `orderCompletion`; tracking `TrackActionResponse` (`done`, `assign` to
  the Done place) → `orderCompletions` (one per order of the cards marked done).

## order-start.ts (server): a card out of its bag makes the order In Progress

Owner, Dec 1 2026 ("when I take a card out of the bag and move it to
somewhere, it gets marked as in progress"). Tracking `planAndRun` (moves.ts,
after the moves and bags are saved: the Scan page's move, the bag page's move
to the desk, the Desk page's Put in holder, `POST /api/admin/track/assign` and
`/move`) calls `startOrders(admin, ordersToStart(target, savedMoves,
ctx.orders), placeName, by)`.

- `ordersToStart` (pure): a card whose place changed INTO a desk, holder or
  work-station slot, CRACKED AND WAITING, BOOK DRYING or any other card place
  (`takesCardOut`, not a shelf, the Open bags box, the Ready to ship bin or
  Done; not Take out) starts its order when the order is `received` (Cards
  Received, `START_FROM`; the database has no `awaiting_restoration`) and its
  payment isn't `refunded`. Each order once. The first such move is the card
  out of its bag; a card already out (before this rule, or after a failed
  change) starts it on its next move.
- Through `setOrderStatus({ status: "in_progress", onlyIfCurrent: "received" })`:
  exactly the status button (the customer-visible `Status updated to: In
  Progress` event, the backlog trigger, the customer's "Your cards are now
  being worked on by our team." email; no text: the texts trigger is
  received / completed / shipped_back only), then a staff-only
  `order_auto_started` line: "Order In Progress automatically: CD-2549-03
  moved to DESK by gavin." (metadata `{ auto, by, card_id }`). Never
  backwards, never cancelled / refunded; twice (or two phones at once)
  changes and emails once (`reason: "taken"`, no message).
- Never throws and never fails the move: a failed status change is logged
  and answered `reason: "failed"` with the line "CD-2549 couldn't be marked
  In Progress (…). Change its status on the order page." (amber).
- `OrderStart` = { orderId, orderNumber, started, emailed, reason?
  (`taken | failed`), message?, error? }; `TrackActionResponse.orderStarts`
  (present only when an order was a candidate). Pages show
  `orderStartNotes()` (bag-home.ts): "CD-2549 is now In Progress." (green) on
  the Scan page (the move's `lines`), the Desk page (`outcomeOf` →
  `orderNotes`) and the bag page (`startNotes`). Card steps are unchanged.
  Tests: `tests/intake/bag-out-in-progress.test.ts`.

## Existing routes (contracts unchanged)

| route | body | response |
|---|---|---|
| `POST /api/admin/orders/[id]/status` | `{ status, tracking_number? }` | `{ ok: true, emailFailed?, notesEmailed? }`; 400 `Invalid status`, 404, 500 |
| `POST /api/admin/orders/[id]/stage` | `{ stage, card_id }` | `{ ok, emailed }` (`setCardStage`: emails only a step past the furthest this round; for bulk use `advanceCards`); 409 `{ error: DONE_NO_STEP_TEXT }` for a done card |
| `POST /api/admin/cards/[id]/complete` | none | `{ completed, orderCompletion?, bagPlaces?, unbinned? }` (toggles; refreshes the bag; a card marked done goes back in its bag like every Done (`bagPlaces`, "Put it back in REYES's bag: …"); the last card done completes the order, above; un-doing a card of a bag in the Ready to ship bin files the bag back in the Open bags box (`unbinned`); 500 "Marked done, but not put back in the bag: …" when the move or its history row can't be saved) |
| `POST /api/admin/cards/[id]/round` | none | `{ ok, round }` (now also reopens the bag) |
| `PATCH /api/admin/cards/[id]/tier` | `{ tier, confirmMove? }` | set a card's tier (use for `needsTier`); a card in a bag of another tier answers 409 `{ moveNeeded: true, plan, error }` until `confirmMove: true` moves it into the order's bag for the new tier (below, "Changing a tier after receiving") |
| `PATCH /api/admin/orders/[id]/tier` | `{ tier, confirmMove? }` | set the order's tier; likewise for the bagged cards that follow it |
| `POST /api/admin/orders/[id]/cards` | see route | add a card to an order (inserted with awaiting_arrival false) |

The new `/api/admin/intake/*` routes, `/q/[code]` and the label routes are
owned by the UI agents and documented in their own files.

**QR links** (`app/q/[code]/route.ts`; `/Q/<CODE>` is rewritten to it in
`middleware.ts`): first the shape check, for everyone: `normalizeCode` then
`codeKind` (order, card, bag or location); anything else, a bare number included, is 404
without any lookup. Without a full admin session a well-formed code is never
looked up: it redirects to `/admin/login?next=/q/<CODE>` (the normalized code;
the login page accepts `/q/[A-Za-z0-9-]{1,40}` and same-site `/admin/...`
paths), so a signed-out visitor can't tell a real code from a made-up one.
Signed in, `resolveCode` then `codeTargetPath`: an order code or a Bag ID to
the scan landing (`/admin/receiving/open/<CODE>`, below), a Card ID to its card
page, a place code (`LOC-…`) to the Scan page at that place
(`/admin/scan?loc=LOC-CLAMP-07`); an unknown code (or a failed read, which is
logged) is 404, except a Bag ID whose bag no longer exists while its order
does (a tier change emptied and removed it): that order's scan landing with
`?gone=<Bag ID>`, which shows a note (`removedBagNote`), so an old label never
dead-ends. Every
response is `no-store`. A signed-out GET of any other `/admin/...` page redirects to
`/admin/login?next=<path+query>`.

## Scan landing (bag/order QR)

What a bag QR (`/q/CD-2549-P`) or an order QR (`/q/CD-2549`) opens (owner, Nov
25 2026: "a page that is very simple ... move the card to my desk"); labels
already printed land here with no reprint. Page
`app/admin/receiving/open/[code]/page.tsx`, full admins only (`requireAdmin`);
`[code]` is a Bag ID or order number in any case (normalized). Any other code,
or one nothing has, is `notFound()` (the segment's `not-found.tsx`: "Code not
found", the /q wording).

- **Shows**: the customer's name big; order number; a bag's tier, Bag ID and
  "Due Mon Dec 7" (an order code lists its bags); the card count (refunded not
  counted: "4 cards", then "3 of 4 done"); where the bag is ("Bag: Open bags
  box · R", "Bag: Shelf DUE MON DEC 7", "Bag: Ready to ship"); the order's customer notes; links "Open full order" and "All
  photos" (the photos page, `?bag=` for a bag code). Then one big "Move all N
  cards to my desk", and each card (photos with the photos page's viewer, name,
  year / set / #, Card ID, declared value, notes, known defects, "Where it is
  now", the step read only, "Move to my desk" and "Done"), grouped per bag for an order
  code. Done, refunded and not-arrived cards are greyed, no button.
- **Done** (done flow, Nov 25 2026): a card's "Done" (one tap) and, per bag
  with 2+ cards to do, "Mark all N done" (asks "Mark all N cards done?":
  "Yes, mark N done" / "Cancel"): `POST /api/admin/track/done` (200 cards per
  request). The card goes back in its bag; its panel says the server's line
  ("Done. Put it back in REYES's bag: Open bags box, under R.") and the
  order's line when the order completed. A bag whose every card is done
  shows ONE big step "Bag finished: put it in the Ready to ship bin" with
  "It's in the Ready to ship bin" (`POST /api/admin/track/bag-ready`), then
  "In the Ready to ship bin"; under either, a secondary "Pack and ship this
  bag" (`packCodePath(code)`, the packing page; with "Label bought, not
  shipped" / "Label being bought" beside the count while a bag label is
  live). Once the bag's return label went out (`bag_shipments` shipped or
  delivered) the step reads "Shipped · <tracking>" ("Bag CD-2549-P shipped ·
  …" with several bags; "Track package", "Packing page", " · Delivered"),
  whatever the order's status, and the header's "Bag:" says "Shipped" /
  "Delivered" (the bag's place stays LOC-SHIP). Labels are read by
  `loadBagShipStates` (`lib/intake/shipping/bag-states.ts`; none before the
  bag_shipments migration: the page is as before). `_lib/view.ts`:
  `canFinish`, `doneAllIds`, `doneAllLabel`, `doneAllQuestion`,
  `doneOutcome`, `openBagsLine`, `bagSteps`, `bagStepTitle`,
  `stepWaitsForBin`, `stepLabelNote`, `PACK_LINK_TEXT`.
- **Moves**: `POST /api/admin/track/assign { locationCode: <desk code>, cardIds }`
  (no new route): the place only, never the step, no email. N = cards received,
  not done, not refunded and not on that desk; then "N cards are on your desk" +
  "Open my desk" (`deskPagePath(code)`), or "All on your desk". Each refused
  card or a failed request shows the server's message. At most 200 cards per
  request (`MOVE_CHUNK` = the route's `MAX_CARDS`; `moveChunks`,
  `chunkedMoveOutcome` merge the answers). The page shows the moved cards on
  the desk at once and keeps them there until every `router.refresh()` started
  so far has landed (the transition's pending flag); it refreshes after a
  failed move too, so a desk switched off meanwhile drops out of the picker.
- **Layout**: on a phone the customer's name, order, bag, due date and card
  count, then the big button (on the first screen, 390 x 664), then the order's
  bags, the customer's notes and the links; on a computer those two parts read
  as one card with the button panel beside it.
- **Desk**: `LOC-DESK` by default (`ensureDesk` makes it on the first visit when
  there is no desk, as the Desk page does); with 2+ switched-on desks a
  "Desk" select, remembered per phone (localStorage `intake.openPage.desk`).
- **Code**: `_lib/load.ts` (server: `loadOpen` = `resolveCode` +
  `loadOrdersContext` + the Desk's extra columns through `deskCardView`;
  `loadDeskChoice`), `_lib/view.ts` (pure: `buildOpenView`, `whereText`,
  `moveAllState`, `moveOutcome`, `dueText`, `chooseDesk`),
  `_components/open-board.tsx`, `open-card.tsx`, `desk-choice.ts`. Tests:
  `tests/intake/bag-open.test.ts`.
- The bag label's QR caption is `BAG_QR_CAPTION` = "SCAN TO OPEN THE ORDER"
  (`lib/intake/labels/layout.ts`).
- A refunded order's bag label (`LabelBag.refunded`, Nov 28 2026) says
  REFUNDED by the tier and lists every card in the bag, refunded ones too
  ("Refunded orders" under Prepare labels, below).
- Each card row on the bag label (owner, Nov 26 2026) starts with an empty
  check box to tick by pen (4 mm; 3 mm on 50 x 80 mm), centered on the row's
  first line. Only a card whose pre-grade was paid for or submitted has "PG"
  and a write-in line at a line's right end (owner, Nov 26 2026: "the people
  that pay for the pregrade have the sticker with teh spot for the pregrade
  and the people that dont dont"): `loadLabelBags` sets `LabelCard.pregrade`
  from `pregradeOnLabel` (`lib/pregrade.ts`, pure: `cards.pregrade_selected`
  or `pregrade_submitted_at`; when the order's pre-grade service lines,
  `PREGRADE_SERVICE_IDS` quantities, are more than its flagged cards, any
  status, as the order page counts them, every card of the order, since the
  label can't tell which). A submitted pre-grade (`cards.pregrade_result`
  once `pregrade_submitted_at` is set, loaded as `LabelCard.pregradeResult`)
  is printed on the line, never cut up to 10 characters ("PSA 9", "BGS
  9.5"); a draft or a paid one not yet done leaves it blank. On 50 x 80 mm
  the PG field is always on the line under the name (beside the set, cut with
  its number kept, or on a line of its own), so the name has the whole line;
  on the inch stocks it ends the name's line when the whole name fits before
  it. A row without the field gives its name and set the whole row (on 50 x
  80 mm one line when they fit on it, else the set under the name), and the
  rows are fitted by each one's own height (`ROW_MARKS`, `hasPgField`,
  `LabelFit.checkBox`, `LabelFit.namesCut`).

## Tracking (slots)

Owner's model (Nov 24 2026): cards carry no sticker and are never scanned.
Every physical holder is a numbered **slot** with a QR label: each clamp, heat
press spot, humidor spot and so on. On the Scan page (`/admin/scan`, with a
handheld scanner: the page has no camera) staff pick a card (scan its bag,
order or the slot it is in), then scan an empty slot twice; the card is now
in that slot and at its step (the plain flow, below). Bags wait
on due-date shelf slots until a card comes out, then in the Open bags box
(`LOC-OPEN-BAGS`); a finished bag goes in the Ready to ship bin (`LOC-SHIP`).
A done card goes back in its bag (no place). `LOC-DONE` stays a place for
anyone still scanning cards to it, but no card ends up there: assign / move
to it is a Done (see "Finished cards and bags" below).

**Codes** (`codes.ts`: `codeKind()` → `"location"`, checked first;
`isLocationCode`, `scanPathForLocation`): `LOC-` + an upper-case slug, at most
40 characters. Slots `LOC-<STATION>-<NN>` (`LOC-CLAMP-07`, name "CLAMP 07";
`stations.ts` `slotCode`/`slotName`), shelf slots `LOC-SHELF-YYYYMMDD` ("DUE MON
DEC 7"), `LOC-DONE`, `LOC-SHIP`, other places from their name (`LOC-BENCH-2`).
QR content is `qrUrl(code)`. Codes never change once printed: places are
renamed or switched off, never deleted.

**Station types** (`tracking/stations.ts` `STATION_TYPES`, editable list): key,
name, stage, default capacity: slab-crack, humidor, humidity-press, drying
(stage `Book`), heat-press, clamp, book-weights, final-dry. A new slot copies
its type's stage and stores capacity 1.

**One card per holder** (owner, Nov 26 2026: "okay so I want every single
sticker station thingy to only be able to hold one card other than my
desk"; `tracking/places.ts` `holdsOneCard`, `placeCapacity`, `ONE_CARD`,
pure): every holder with a QR sticker holds at most ONE card: every station
slot (kind `station`) and every `other` place that is not a desk
(`isDeskCode`) and not the Open bags box (it holds bags). Desks have no
limit. Shelves, Done, Shipping and the Open bags box are unchanged (they
hold bags, or are legacy). Before (Nov 24 2026) humidor, humidity-press,
drying, heat-press, book-weights and final-dry slots took a stack (no
limit); slots made then still store null (production, Nov 26: all 30 drying,
10 of 30 humidity press, 6 humidor) and hold one card all the same.

- **A hard limit, on the server** (`moves.ts` `capacityCheck`, rules in
  `move-plan.ts` `oneCardRefusal`, words `holderTakenText`,
  `oneCardOnlyText`), whatever the stored capacity column says. There is no
  "Add anyway" and `force` can't bypass it. `assign` / `move` answer 409
  `HolderFull { error, holderFull: true, holder: { code, name }, occupants }`
  (not a `CapacityConflict`): a holder that has a card, "CLAMP 07 already has
  a card (CD-2549-03 · Charizard). Take it out first, or pick another
  holder." (2+ from before the rule: "already has 2 cards (…, …). Take them
  out first, …"); several cards at once, "CLAMP 07 holds one card. Pick one
  card to put here." A card put in the holder it is already in is no change
  (200, "Already in CLAMP 07."). Two phones putting a card in the same empty
  holder at the same moment: the holder is read again right after the write
  (before any history, step event or email), and if it holds another card
  this request's card goes back where it was (place and time) and the answer
  is the same 409 (`undoIfShared`; both may be refused, never both in).
- **Everything reads the rule**: `locationView` gives `capacity` =
  `placeCapacity` (1 for a one-card holder whatever is stored), so `free`,
  `overCapacity` (resolve) and the list (`listLocations`) follow it; the
  list adds `cardCodes` (Card IDs, at most 5) for a one-card holder with a
  card in it. `createSlots` stores 1; `createLocation` stores 1 for an
  `other` place that isn't a desk; `updateLocation` refuses another
  capacity on a one-card holder (400 "CLAMP 07 holds one card (the owner's
  rule), so its limit can't change."; 1 is accepted). No production data is
  written for the rule.
- **A desk with a limit** (the capacity column, set through PATCH; Places
  shows no control) still answers 409 `CapacityConflict` `overCapacity`
  when full, and `force: true` adds anyway ("Add anyway?" on the Scan
  page's Move to my desk and in the holder picker). No desk has one today.
- **Places** (`/admin/receiving/locations`): each station type says "Holds 1
  card"; slots whose stored capacity isn't 1 are named there ("All 30 slots
  were set to no limit: now 1 card (owner's rule)."); no capacity controls
  ("No limit", "Set for all N … slots" are gone). Desks say "No limit"; other
  places "Holds 1 card" ("No limit before · now 1 card (owner's rule)" when
  stored otherwise); an `other` place named like a desk whose code isn't a
  desk code says "Not a desk: it holds one card. Add desks under Desks"
  (a code ending in `-DESK`, like "Gavins Desk" `LOC-GAVINS-DESK`, IS a
  desk). Slot tiles over one card: "Holds 1 card: take the
  others out".
- **Tests**: `tests/intake/one-card.test.ts` (which places, the words, a
  full slot, several cards, force, no-op, a desk, BENCH 2, two phones at
  once); e2e `track-assign`, `track-move`, `desk-capacity`,
  `scan-one-card` (the refusal on the Scan page and the picker, 390 px).

**Desks** (`tracking/desk-codes.ts`, pure: `DESK_CODE`, `isDeskCode`,
`deskPagePath`; `tracking/desk.ts`: `deskPlaces`, `ensureDesk`,
`loadDeskCards`, `pickDesk`, re-exports the codes): a desk is a place of kind
`other` whose code is `LOC-DESK`, `LOC-DESK-<NAME>` (`LOC-DESK-GAVIN`, made
from its name "DESK GAVIN") or ends in `-DESK` (`LOC-GAVINS-DESK`, "Gavins
Desk" made with "Add another kind of place"); `LOC-DESKTOP` is not one. Like any `other` place
it changes where cards are, never their step, and has no capacity: the only
place that holds a stack (every other holder holds one card). Cards go on it
with `POST move` (scan CLAMP 01, Move, scan the desk) or `assign`. The
Desk page `/admin/receiving/desk[?desk=<code>]` (menu "Desk", full admins)
shows each card on one desk (photos, card and order details, the order's
customer notes, the card's notes and known defects, time on the desk, the
holder it came from) with Put in holder (`assign`), Done (`done`), Take out
(`release`, Undo = `assign` back to the desk with `force`) and Open order.
The holder picker ("Put in holder", `desk/_components/holder-picker.tsx`)
lists switched-on work-station
slots and other places (a holder that has a card folds away under "Full",
greyed with its card's ID, "Has CD-2549-03": `isTakenHolder`, `takenText`,
never offered; for 2+ cards only desks are listed, under "Each holder takes
one card: put these 3 cards in one at a time, or on another desk.",
`oneEachText`; a holder the server refuses shows its sentence and the list
is read again), never the places that hold bags (`LOC-OPEN-BAGS`,
`LOC-SHIP`, `LOC-DONE`: `isCardDestination` in `desk/_lib/holders.ts`; typed
or scanned: "OPEN BAGS holds bags, not cards. Pick a holder, like clamp
7."; typed shelf codes too: "DUE MON DEC 7 holds bags, not cards. …"; the
DONE sign or "done": "To finish it, close this list, then scan DONE or tap
Done." (`DONE_IN_PICKER_TEXT`: a computer's scanner types into the focused
box; the picker never does the Done itself)); it opens with its box
focused on a computer and its heading on a phone (so the phone's keyboard
doesn't cover the list). When no desk exists at all, the page makes
`LOC-DESK` "DESK" (`ensureDesk`:
insert on conflict do nothing; a switched-off desk stays off) and shows the
place `ensureDesk` answers: a second `deskPlaces()` read in the same render
would get Next.js's memoized answer to the identical GET from before the
insert. Places lists
desks and adds them ("Add a desk"); the Scan page links a scanned desk to its
page (its list has "Open desk page").

**Rules** (`tracking/move-plan.ts`, pure): a card is in one place at a time
(putting it somewhere else frees the old slot); in a slot its step becomes the
slot's stage, **later or earlier** (steps in any order: a Clamp Work card put in
a heat press is at Heat Press); **a done card goes in no holder, desk or other
card place** (owner, Nov 28 2026: assign / move answer 200 with that card's
result `ok: false`, `doneCardPlaceText`, nothing written for it; before, it went
in and stayed done, "It's done, so the step wasn't changed."; its bag's places,
a shelf, the Open bags box or Shipping, still take it); at most one customer
email per order per request (`tracking/stage-email.ts`, same email as
`advanceCards`), listing only the cards at a step past the furthest they
reached this round (`stepEmailsCustomer`, `PlannedMove.email`; the other step
events are staff only); refunded and not-received cards are refused; repeating a
request changes nothing. Done marks the card done (as the Done toggle), frees
its slot, puts it back in its bag (location null) and refreshes bag
completion; no step email (the order's last card done completes the order,
with its completed email: `orderCompletions`). Assign / move to the Done place
(kind 'done', `LOC-DONE`) is that same Done (`planAndRun` and `planCards` turn
it into `done`: no place, a 'done' move row; before, the card stayed on the
Done shelf). A card that comes out of its bag files the bag in the Open bags
box (below).

**Schema** (`supabase/migrations/20261124_card_tracking.sql`, additive and
rerunnable; apply before deploying the code):

- `locations`: `code` unique, `name`, `kind` (station, shelf, done, shipping,
  other), `station` + `serial` (unique together) + `stage` + `capacity` for a
  slot (kind 'station' ⇔ a stage), `due_date` for a shelf slot, `sort`,
  `active`, `created_at`, `created_by`. RLS on. Seed: LOC-DONE, LOC-SHIP.
- `card_moves`: insert-only history (`forbid_change` on update): card, order,
  bag, from/to location, `stage_before`/`stage_after`, `action` (assign, move,
  release, done, receive, ship_check), `by`, `session_id`, `created_at`.
- `cards.location_id` / `located_at`, `tier_bags.location_id` / `located_at`
  (on delete set null).

**Server** (`lib/intake/tracking/*`, server only unless marked pure):
`moves.ts` (`assignCards`, `moveSlot`, `releaseCards`, `markCardsDone`,
`placeCards`), `locations.ts` (list with occupancy, `createSlots`,
`createLocation`, `updateLocation`), `shelf.ts` (`ensureShelfSlot`,
`shelvesFor` (each just-received bag's shelf slot, best effort: every
receipt calls it), `shelveBags`), `resolve.ts`, `ship-check.ts`, `history.ts`, `desk.ts` (loaders;
no server-only import); pure: `stations.ts`, `places.ts`, `move-plan.ts`,
`summaries.ts`, `desk-codes.ts`; response shapes in `types.ts`.

**Routes** (`app/api/admin/track/**`, full admin only):

| route | body / query | response |
|---|---|---|
| `POST assign` | `{ locationCode, cardIds, force?, fromBag?, sessionId? }` | `TrackActionResponse`; 409 `HolderFull { holderFull, holder, occupants }` (a one-card holder: force can't bypass it); 409 `{ overCapacity, capacity, occupants }` (a desk with a limit; force adds); 409 `{ error }` with `fromBag` and no card left in its bag |
| `POST move` | `{ fromCode, toCode, cardIds?, force?, sessionId? }` | `TrackActionResponse` (from-slot freed; it may be switched off, the to-slot must be on); 409 HolderFull / full desk / empty |
| `POST release` | `{ cardIds, fromCode?, sessionId? }` | "Take out": no place, step kept |
| `POST done` | `{ cardIds, fromCode?, fromBag?, sessionId? }` | done, back in its bag (no place), `bagsCompleted`, `bags`, `orderCompletions` |
| `POST bag-ready` | `{ bagId }` | `BagReadyResponse { bag, changed, message }`: the finished bag is at `LOC-SHIP`; 409 while a card is still to do |
| `GET resolve` | `?code=` slot, bag, order, Card ID or its QR link | `ResolveResponse` (a slot with its cards and `desks`, the switched-on desks; a bag or order with each card's slot; a Card ID with its `order`, every bag and card, for the Scan page's list; `order.paymentStatus`; every card with its notes: `variation`, `notes`, `knownDefects`, `customerNotes`, `staffNotes`) |
| `GET search` | `?q=` (2+ characters) | up to 30 cards by Card ID, Bag ID, card name (every word, any order), set or number, customer name, order number, show drop-off number (`1005`, `#1005`), phone (any format) (with their notes); cards with a Card ID plus cards not checked in yet (no Card ID, not on their way, not refunded) of a received / in-progress order that is a drop-off or from since Receiving started; `close`: cards spelled a little differently when fewer than 5 are found (`lib/admin-search`, below) |
| `GET history` | `?code=` | last 50 moves, newest first |
| `GET ship-check` | `?code=` bag, order or Card ID | each card `ok`, `not_done`, `in_slot`, `refunded`; `ready` |
| `GET/POST/PATCH locations` | `?all=1&station=`; `{ station, count, startAt? }` or `{ name, kind, dueDate? }`; `{ id, name?, active?, capacity?, sort? }` | list with occupancy (`cardCodes` for a one-card holder with a card); CLAMP 01..N; rename, switch off, capacity (a desk's only) |
| `GET locations/labels` | `?station=clamp&from=1&to=20` or `?ids=`; `&stock=`, `&format=json` | slot labels, one 50 x 80 mm page each |
| `GET locations/[id]/sign` | `&stock=`, `&format=json` | one slot label or shelf sign |

**`fromCode`** (optional on `release` and `done`; the Scan page sends it
whenever the picked card is in a place: the DONE sign scanned twice, Done
and Take out; `saveCall` in `components/intake/scan/scan-flow.ts`): only cards still in that place are
taken out or marked done; each other card comes back refused, "Not in
CLAMP 07 any more (now in HEAT PRESS 01)." ("now on DESK GAVIN", "now in
its bag"; `nowAtText`, `notInPlaceText` in `moves.ts`), and when none is
left in it the whole request is 409
("CD-2549-07 isn't in CLAMP 07 any more (now in HEAT PRESS 01)."; several:
"Those cards aren't in HEAT PRESS 02 any more: CD-2549-01 (now on DESK),
…"). A card moved after the read is left alone ("Someone moved it just
now…"). The place may be switched off (Done, Take out and a move out of it
still work there; only the place cards go to must be on); unknown: 404.
Left out (the Desk, the scan landing, older pages): the cards wherever they
are, as before.

**`fromBag`** (optional, `true`, on `assign` and `done`, never with
`fromCode`; the Scan page sends it for a card picked while in its bag: a
double scan's move from the bag, DONE twice): only cards still with their
bag (no place, a shelf, the Open bags box, the Ready to ship bin, the Done
shelf: `isWithBag`) go in or are marked done; each other card comes back
refused, "Not in its bag any more (now in CLAMP 03)." (`notInBagText`), and
when none is left the whole request is 409 ("CD-2549-07 isn't in its bag any
more (now in CLAMP 03)."; several: "Those cards aren't in their bags any
more: CD-2549-07 (now in CLAMP 03), …") with nothing written: no move, no
done, no order auto-complete, no email. Left out: as before.

`POST /api/admin/intake/orders/[orderId]/receive` also answers `shelves` (each
received bag's due-date shelf slot, made with `ensureShelfSlot` through
`shelvesFor`; "Receive all and print" does the same).

**Pages**: `/admin/scan` (menu "Scan"), `/admin/receiving/desk` (menu "Desk"),
`/admin/receiving/locations` (Places: add slots and desks, "Holds 1 card" per
type, print labels), `/admin/receiving/shelf` (by due date),
`/admin/receiving/ship/<orderId>[?bag=]` (ship check),
`/admin/receiving/forgotten` (menu "Check", with a badge),
`/admin/receiving/printing` (Katasymbol guide).

**Scan page** (`/admin/scan`, `components/intake/scan/`; owner, Nov 26 2026:
"remove the camera, make it so you can only use the scanner, and also add the
images under each card"; then, the plain flow: "I want the page to be pretty
plain and then when I scan on someones order or a spot that corresponds with
an order then there card comes up ... if I scan another spot that has nothing
in it twice, it auto moves that card to the empty spot that I scanned"; and
"when a card is attached to a spot, I want to be able to see the notes when I
scan on the spot along with the photo"):

- **Plain flow** (`scan-flow.ts`, pure: what each scan or tap does given the
  picked card and the move waiting for its second scan; words in
  `flow-text.ts`; drawn by `flow-views.tsx`, run by `scan-app.tsx`; tests
  `tests/intake/scan-flow.test.ts`, e2e `scan-plain-*` and
  `scan-order-all-*`; exact strings: the BUILDER's
  ui-text.md). "Ready to scan" and nothing else until a scan; every scan
  replaces what's on screen; nothing changes on a single scan (only the
  double scan or a tap saves).
  - A **bag, order or Card ID: EVERY card** (owner, Nov 28 2026: "make it
    so that when you scan someone on the scan page it doesnt just have to be
    in the bag right now. like now i have to transition from just pressing
    them on the website to the qrs so if something is in humidity press, I
    have to be able to do it"; `listOfBag`, `listOfOrder`, `listOfCard`):
    every card of it wherever it is, in card-number order (refunded last in
    a bag), each row saying where it is (`placeLine`: "In the bag", "No spot
    yet" for a card at a step on the website with no spot, "In HUMIDITY
    PRESS 03", "On DESK GAVIN", "At BENCH 2", "Done, back in the bag",
    "Done · still in CLAMP 07", "Refunded", "Not received yet") and its step
    (`rowStepLine`: "Step: Humidity Press"; none for a done, refunded or
    not-arrived card), with its photos. Refunded and not-arrived rows are
    greyed (still a tap: the card says why nothing moves). The heading says
    "1 of 4 done" (`listCountText`) and a bag's due date. An order's cards
    sit under one heading per bag, fastest tier first ("Gold bag
    CD-2549-G", `bagGroupTitle`, with its count and due date), then "Not
    received yet" (`looseCards`); an order still Awaiting Cards has "Cards
    arrived: receive and print bag label" (`ReceiveAndPrint` from
    `components/intake/receive-and-print.tsx`, size lg, primary, from
    `CardList.awaiting`: one tap receives the order and prints its bag
    labels; then the order is read again, `refreshList`, its cards in their
    bags, the button's panel kept with its Print button) and a small "Open
    the order" (`OPEN_ORDER_LABEL`, its scan landing). Exactly one card to work on (`toDo`: not done, not
    refunded, arrived, wherever it is; or a list of one card): it is picked
    at once (`autoPick`) with the bag over it and "See all 4 cards in bag
    CD-2549-G" (`seeAllLabel`, the `direct` card screen); else tap one. A
    Card ID: that card picked, its bag's list (its order's when it is in no
    bag) behind "See all N cards" (`GET resolve` answers a Card ID with its
    `order`). A tapped card is picked as a spot scan picks it, and every
    action works wherever it is: an empty spot twice (an assign with
    `fromBag` from its bag or with no spot, a move with `fromCode` out of
    its holder or desk), DONE twice or Done, Take out, and its step.
  - A **spot with a card** (`spotRole` "holder": a work-station slot or any
    other holder): that card, picked (photos, notes, name, Card ID, whose,
    order, tier, due, step, time there). 2+ cards (a holder from before the
    one-card rule): its list. A **desk** (never full): its cards, tap one (one
    card: picked; none: "DESK · empty"). Places that hold bags (a shelf, the
    Open bags box, the Ready to ship bin): their bags, each opens like a scan.
  - **Move by double scan**: with a card picked, an EMPTY spot (no card) or
    any desk: "Scan CLAMP 07 again to move CD-2549-03 here" (with its
    thumbnail, a "pending" sound, Cancel). The same spot again within 30 s
    (`PENDING_MS`) with no other scan in between saves: from its bag `POST
    assign` with `fromBag`, from a holder or desk `POST move` with `fromCode`
    = where it is (`saveCall`: a card another phone moved meanwhile is
    refused, never yanked from where it is now; a switched-off holder can
    be left); then "CD-2549-03 is in CLAMP 07 now" (desk: "is on DESK
    now"; with "Step: Clamp Work." (into a work-station slot the step
    becomes the slot's, nothing extra asked; with the step before when it
    changed: "Step: Humidity Press (was Humidor).", `stepLine`), "Put the
    bag in the Open bags box, under R.", the step email line) for 8 s, then
    plain. Any other scan cancels it
    and does its own thing; after 30 s it ends with a soft sound ("Nothing
    moved"). The same spot again within 750 ms (the scanner's repeat gate)
    isn't the second scan: the pending sound again and a flash "Scan CLAMP 09
    again" (`quickRepeat`). A spot with another card: that card is picked
    instead, with the scan's read beep only ("CLAMP 07 already has
    CD-2549-05", "CD-2549-03 didn't move. CD-2549-05 is picked now."); the
    spot the picked card is in (the spot's answer lists it; by its place only
    when the answer was cut short): it just shows. A holder filled meanwhile
    (the second scan's 409 with what's in it): "CLAMP 09 already has
    CD-2549-05 · Charizard", "CD-2549-03 didn't move.", no "Add anyway", the
    card stays picked. A card picked in a switched-off holder or desk says
    "This holder is switched off: use Take out or Done, or switch it on in
    Places.". Refunded, not-arrived and done cards (`doneRefusal`, the
    server's `doneCardPlaceText`) and switched-off spots (as where it goes)
    are refused before asking (the server's words); DONE twice still puts a
    done card that is out back in its bag.
  - **DONE twice** (the `LOC-DONE` sign): "Scan DONE again to mark CD-2549-03
    done", then `POST done` with `fromCode` when the card is in a holder or
    on a desk, `fromBag` when it is in its bag (a card someone moved
    meanwhile is refused, 409: nothing done, no order auto-complete, no
    email); the answer: "Done. Put it back in REYES's bag:
    Open bags box, under R." and the order's line, until the next scan.
  - **Taps** on the picked card (a bar stuck to the bottom): "Done" (asks
    "Mark it done? Then put it back in its bag.", the question takes focus,
    never "Mark done") and "Take out" (only when it is in a holder or on a
    desk; `POST release` with `fromCode`), and the step: "Step: Humidity
    Press" with "Change step" (a card to work on, wherever it is) opens the
    8 steps (`StepChips`, a group "Step for CD-2549-03", its step pressed;
    Done is the bar's button); a tap sends the step picker's request
    (`POST /api/admin/intake/stages` with `toStage` and `fromStages`: the
    step the page showed; `tapStep`, `saveCall` route "stages"): the card
    stays picked, at the new step ("CD-2549-03 is at Humidor now", the
    email line when the step was new for the customer), and is read again;
    it stays where it is, except in a work-station slot of another step,
    which it leaves (below, "Step change leaves its slot"): out in hand,
    "Took CD-2549-03 out of SLAB CRACK 01 (now Humidity Press). Scan the
    HUMIDITY PRESS slot to put it in." until the next scan; a card moved on another screen meanwhile is left
    alone (the picker's line, amber). Under the details, "What to do next"
    (`moveHints`, `[data-move-hints]`): "Move to a HUMIDITY PRESS spot (its
    step): scan an empty one twice." for a card at a step that isn't in
    that step's holder (`stationForStep`: the station types' stages, Book
    = Drying), "Move to a DRYING spot (next step): …" in its own step's
    holder, "Move to a spot or desk: …" otherwise, with "It comes out of
    HUMIDITY PRESS 03." / "It comes off DESK."; "Back to the bag: tap Take
    out." when it is out; "Finished: scan DONE twice, or tap Done."; a done
    card says it stays in its bag. A tap while a scan or save runs
    starts nothing and only flashes "Still saving the last change. Try again
    in a moment." (the panel keeps its message). A desk with a limit set in
    Places that is full asks "DESK already holds … Add anyway?"; "Add
    anyway" sends force to that same desk. Any server refusal keeps the card
    picked and reads it again (`refreshCard`).
  - One step at a time: scans and saves run in a queue; a scan during a save
    is read after it, against what it left (the third scan of the same spot
    shows the card in it, never a second move).
  - Removed: the holder view (`holder-view.tsx`, `holder-format.ts`, tests
    `scan-holder.test.ts`), "Move to my desk", "Move to another holder" and
    the holder picker on this page, stacks with tick boxes, "Put a card in
    CLAMP 07", the old place view's action bar and the session list on
    screen ("Recent scans (N)" stays, collapsed).
- **Pre-grades** (owner, Dec 1 2026: "when I pull up the scan page and scan
  on an order I need to be able to see if it needs a pregrade";
  `tracking/pregrade.ts`, pure; drawn by `components/intake/pregrade-bits.tsx`;
  tests `tests/intake/scan-pregrade.test.ts`, e2e `scan-pregrade`). Each card
  the page lists or picks (and each card on the scan landing) has
  "PREGRADE" (strong amber: `cards.pregrade_selected`, not submitted, not
  refunded) or "Pregrade done" / "Pregrade done · 9" (`pregrade_submitted_at`,
  `pregrade_result`), else nothing. A bag's or order's list (and the
  landing's top, and the picked card's bag line when it was picked at once)
  says "2 cards need a pregrade" (" · 1 done"; "Pregrade done on 2 cards"),
  and when the order paid for more than its marked cards (an older order:
  only the `order_services` 'pregrade' / 'pre_grade_assessment' quantity)
  "This order paid for 3 pre-grades: check which cards." with "1 of 3 done.
  Marked on 2 cards so far." and a link to the order page (where they are
  marked); a picked card with none of its own in such an order says the
  same line. Counted as the order page counts them (lib/pregrade.ts
  `pregradeCount`). Data: `TrackCardSummary.pregrade` and `orderPregrade`
  (optional), read only by the Scan page's reads and the landing
  (`loadOrdersContext(admin, ids, { pregrade: true })`:
  `TRACK_CARD_PREGRADE_COLUMNS` plus the order's pre-grade service lines).
  Read only: nothing here flags or submits a pre-grade.
- **Notes with the photos.** The picked card shows its notes next to its
  photos without a tap, each in a labelled box as the scan landing's:
  "Notes on this card" (`cards.notes`, the customer's note on it, grey),
  "Known defects" (`cards.known_defects`, red), "Customer's notes"
  (`orders.customer_notes`, amber), "Staff notes" (`orders.internal_notes`,
  the staff's own notes on the order, blue; `[data-note="staff"]`). On a
  phone they are on the first screen: the first photo in a 96 px column
  ("+N" on it opens the others) with the notes beside it and a note past it
  full width,
  then the name, details and Card ID, then the rest; a note longer than 3
  lines folds with "Show more" in its label row (6 lines on a computer, where
  the photos are on the left and the name over the notes on the right); the
  Done / Take out bar is slimmer on a phone (48 px buttons) and the panel's
  "Picked: …" has no thumbnail there (the photo is right under it), so the
  scenario's four notes all sit above the bar at 390 x 664. The details line
  adds the variation ("1999 · Base Set · #4/102 · 1st Edition"); list rows
  say "Has notes" (the card's own notes only). Data:
  `TrackCardSummary.variation`, `notes`, `knownDefects`, `customerNotes`,
  `staffNotes` (optional; null = read, nothing written), built by
  `cardNotes` in `tracking/summaries.ts` from rows read with
  `TRACK_CARD_NOTE_COLUMNS` / `TRACK_ORDER_NOTE_COLUMNS` (`customer_notes,
  internal_notes`; `loadOrdersContext(admin, ids, { notes: true })`); only
  the Scan page's reads add them (`GET resolve` for every kind, `GET
  search`: full admins only), other answers have no note fields.
  `orders.admin_notes` (the completion notes the customer gets) is never
  read for this page.
- **Top panel** (`panelOf`, one message at a time): a save running, else the
  waiting move, else the last result or problem (with a hide button), else
  "Picked: CD-2549-03" ("Scan an empty spot twice to move it there. Scan
  DONE twice when it's finished."), else "Ready to scan" ("Getting ready…"
  until the page is listening, `data-scanner="ready"` then) and "Point your
  scanner at a bag, order, holder or desk label and press the button."; ship
  check on: "Ship check: scan the bag or order". Each scan shows "Got it:
  CD-2549-P" over it while it is looked up (at least 0.5 s); a place says
  its name ("Got it: HEAT PRESS 02": `scanReadLabel`, then the place's own
  name once found). Sounds (`feedback.ts`): read, pending (two equal mid
  beeps), soft (one quiet low note: a wait ran out), moved (two rising
  notes), refused (two low buzzes); the big flash is green (saved), red
  (refused) or blue (what to do next: "Scan CLAMP 09 again"). Hooks for
  tests: `[data-scan-panel]` with `data-panel`, `data-tone`;
  `[data-screen]`, `[data-picked-card]`, `[data-pick-card]`, `[data-note]`.
- **Scanner only.** No camera, no camera button and no camera permission
  prompt (`camera.tsx` and its jsQR reader are gone; the `jsqr` package is
  unused now). The scanner (an Eyoyo EY-015P paired with the iPhone as a
  Bluetooth keyboard: it types the label's text, e.g.
  `HTTPS://THECARDDOC1.COM/Q/CD-2549-P`, and presses Enter; the phone's
  on-screen keyboard stays hidden while it's connected) is caught anywhere on
  the page with nothing focused (`scan-input.tsx` `useKeyboardWedge`, rules in
  `wedge.ts`, by the key events' `timeStamp`: characters at most 300 ms apart
  are one scan; Enter or Tab within 1 s of the last one sends it when it has
  4+ characters; a focused button, link or `<select>` never gets the scan's
  keys or its Enter, nor a second Enter or Tab right after it, nor the
  Enter or Tab of a broken read (any character within 1 s before it, a lone
  Space aside: a person's keyboard press)). It listens
  from the moment the page has loaded, after a result shows, and after a
  photo or any other overlay closes; a scan while a photo is open full screen
  closes it (`SCAN_READ_EVENT`) without handing focus back to the thumbnail,
  so the answer shows. The same code again within 750 ms of the last time it
  was taken is a double read and ignored (`parse.ts` `createScanGate`: an
  ignored read doesn't renew the time, and a code whose lookup failed is
  let straight back in); Esc that closes a photo, a sheet or the code box
  doesn't also drop a waiting move. A thumbnail that can't load
  says "Photo couldn't load" in its tile.
- **Typing.** "Type a code instead" (under the panel) opens the code box (a
  code, a slot name such as `clamp 7`, `desk`, or a search by Card ID, name,
  customer, order, drop-off number or phone), focused; Esc or its Close button
  shuts it. A search's list shows its close matches under "Close matches"
  (never picked on their own; a card not checked in yet says "Not checked in
  yet. Receive it first."). A slot
  typed twice ("clamp 7") counts as the double scan.
- **Photos under each card.** Every card the page lists (a bag's, order's,
  desk's or search's list, the picked card) shows up to 3 white-framed thumbnails under its name and details
  (`<CardPhotos photos label size>`: "list" 112 px tall; "large", the picked
  card, three across up to 160 px wide each; "side", the picked card with
  notes: on a phone its first photo in a 96 px column with "+N", else as "large"): its receiving photos, then the
  customer's; the catalog picture only when it has neither, dashed amber and
  labelled "Reference photo / Not the customer's card"; none: "No photo yet".
  More than 3: "+N" on the third. A tap opens the photos page's full-screen
  viewer (`PhotoViewer` in `photo-grid.tsx`, shared with `PhotoGrid`), which
  steps through all of them. Thumbnails are lazy and resized on the server:
  `TrackCardSummary.photos` (optional; `TrackCardPhoto { url, kind, tile,
  full }`, at most `MAX_CARD_PHOTOS` = 6, web addresses only) is built by
  `cardPhotos()` in `tracking/summaries.ts` with `productImage` (tile 240 /
  360 / 480 px wide, full 1280 / 2048) on Netlify; `photoUrl` stays as it was.
  Component: `components/intake/scan/card-photos.tsx`.
- **URL**: `?mode=ship` only; `?loc=<place code>` (a place's QR opened in a
  phone's camera app, through `/q/<CODE>`) is read once as a scan, then
  dropped.
- **One card per holder** (#83, server: 409 `HolderFull`, no Add anyway): the
  plain page's double scan into a holder filled meanwhile says "CLAMP 09
  already has CD-2549-05 · Charizard" / "CD-2549-03 didn't move." (the
  `HolderFull` answer and a 409 `overCapacity` from before the rule alike;
  `afterSave` in `scan-flow.ts`).

  **Enter pregrade on the Scan page** (owner, Dec 4 2026: "when I pull up a
  card that needs a pregrade I can enter the pregrade in the same scan
  page"): the picked card shows "Enter pregrade" when
  `canEnterPregrade` (its pre-grade is still to do, or an older order's
  unmarked ones; never refunded or DNG, never once done). The form
  (`components/intake/scan/pregrade-entry.tsx`: estimated grade, optional
  notes) posts `action: "submit"` to `/api/admin/cards/[id]/pregrade`, the
  order page's route (saved, customer history line, emailed). Enter in the
  box never sends it, and `pregradeResultProblem` refuses a scanned code
  typed into the box. The card reads "Pregrade done · <grade>" at once
  (`withPregradeDone`), then is read again. Corrections and resends stay on
  the order page. Tests: `tests/intake/scan-pregrade-entry.test.ts`.

## Scanners (one per login)

Owner, Dec 1 2026: "I want to basicly assign each scanner to a user ... and
then not be able to switch around"; then "okay each scanner now has a prefix
to it. can I assign them to users on the website". Each Eyoyo scanner types
its own prefix before every scan (`S2HTTPS://THECARDDOC1.COM/Q/CD-2549-P`).

- **Schema** (`supabase/migrations/20261201_scanners.sql`, additive and
  rerunnable, not applied by agents): `scanners` (name, `prefix` unique on
  `lower(prefix)`, `assigned_username` → `admin_users(username)` on delete
  set null, `active`, `created_at`, `created_by`, `last_scan_at`,
  `last_scan_by`; RLS on, no policies) and `card_moves.scanner_id` (plain
  uuid: card_moves is insert-only). Before it is applied every scanner
  feature is off and nothing errors (`isMissingScannerSchema`).
- **Pure** (`lib/intake/scanners.ts`): `matchScanner(raw, scanners)` (the
  longest registered prefix at the start, any case, taken off only when what
  follows is a link or one of our CD-/LOC- codes, so a typed name is never
  cut), `stripScannerPrefix(raw, prefixes)`, `scannerRefusal(scanner, me)`
  ("Scanner 2 belongs to ofitch. Sign in as ofitch to use it.", "Scanner 2 is
  switched off. Switch it on in Scanners first."; given to no one: anyone),
  `readScan`, `detectPrefix(raw)` (the text before "http", or before the
  code), `prefixProblem` (blank, over 30, or how our codes and links start:
  C, CD…, L, LO, LOC…, H…, HTTP…).
- **Server** (`lib/intake/scanners-server.ts`): `loadScanners`,
  `withoutScannerPrefix` (the Receiving, Bags and Orders search boxes),
  `checkScannerUse(admin, scannerId, by)` (409 another login's or switched
  off; a removed one or none: null, not stored; stamps `last_scan_*`),
  `createScanner`, `updateScanner`, `deleteScanner`, `loadAdminUsernames`.
- **Routes**: `GET/POST/PATCH/DELETE /api/admin/scanners` (full admins only;
  GET `{ available, scanners, me }`). `assign`, `move`, `release`, `done`
  take `scannerId?`, check it again (`moves.ts`, before anything is read or
  written) and store it as `card_moves.scanner_id`; `GET resolve&scanner=`
  checks it beside the lookup and stamps the last scan; `POST
  /api/admin/intake/stages` takes `scannerId?` and checks it.
- **Scan page**: the page passes the scanners and the username to `ScanApp`
  (read again when the page comes back into view). `scannerRead` (scan-flow)
  takes the prefix off each scan; a refused scanner shows its sentence
  (`afterScanProblem`: nothing looked up, nothing moved, a waiting move
  dropped). `saveCall(save, scannerId)` adds it to every save; a tap carries
  the scanner of the scan that picked the card.
- **Desk holder picker**: `holderBoxText` (desk `_lib/holders.ts`) takes the
  prefix off and refuses another login's scanner before "Put in".
- **Page**: `/admin/receiving/scanners` (menu "Scanners", Receiving's nav,
  Receiving Settings): add (name, "Scan any label with this scanner" fills
  in the prefix, or type it; Belongs to), Belongs to per scanner (saves on
  change), Rename, New prefix, Switch off / on, Remove (asks first), last
  scan and who. Tests: `tests/intake/scanners.test.ts`,
  `scanners-services.test.ts`; e2e `tests/intake/e2e/scanners-page.mjs`
  (1440 and 390 px).

## Finished cards and bags (done flow)

Owner, Nov 25 2026: a finished card goes back **in its own bag** (cards have
no sticker, so a loose card on a shared Done pile can't be matched); the
shared bin holds finished BAGS. Bags are found fast by one **Open bags box**
with A-Z dividers by the customer's last name.

- **Filing letter** (`lib/intake/filing-letter.ts`, pure): `filingLetter(name)`
  = first letter of the customer's LAST name (the last word; suffixes such as
  Jr., LLC, Inc., Co., Ltd skipped, Roman numerals II-IV only in capitals or
  in a 3+ word name, so "Lee Iv" is I; "Reyes, Maria" keeps Reyes; accents
  dropped and Ø Ł Æ Œ Đ ß Þ read as O L A O D S T), else the first letter of
  the name, else `"#"`. `customerLastName(name)`. The bag label prints it in
  a tab at the banner's top right; where even the smallest tab would make
  the name smaller or hide every card (4 x 3 in), no tab and the kicker reads
  "FILE UNDER R · THE CARD DOC" (`LabelFit.filing.inKicker`).
- **Done** (tracking `POST done`, the Desk, the scan landing, the ship check,
  and the step picker's Done through `advanceCards` → `returnCardsToBags`):
  the card is marked done, leaves its holder or desk (location null, "In the
  bag"; a `card_moves` 'done' row, written right after each holder's move:
  a failed write answers 500, never a silent unlogged move) and the answer
  says where the bag is:
  `message` "Done. Put it back in REYES's bag: Open bags box, under R."
  (TrackActionResponse `bags: TrackBagPlace[]`; the stages route
  `bagPlaces`). When the card's order has 2+ bags (one customer's Platinum
  and Gold bags: `TrackBagPlace.orderBagCount`), the one bag is named by tier
  and Bag ID: "Put it back in REYES's Platinum bag CD-2549-P: Open bags box,
  under R."; a one-bag order keeps "REYES's bag". The bag's last card adds "Bag finished: put it in the Ready
  to ship bin." The order page's Done toggle does the same
  (`toggleCardCompletion`). Bags of one customer (a mixed-tier order) in one
  answer are named apart, with the cards for each: "Put each back in its
  bag: CD-2549-07, CD-2549-08 in REYES's Platinum bag CD-2549-P (Open bags
  box, under R); CD-2549-01 in REYES's Gold bag CD-2549-G (on shelf …)."
  (`TrackBagPlace.tierName`, `returnedCodes`).
- **Back in the bag** (`isBackInBag`, pure): a done card is in its bag with no
  place or at a bag's place (a due-date shelf, the Open bags box, the Ready to
  ship bin). One in a holder, on a desk or on the old Done shelf (LOC-DONE, a
  loose pile) is still out: its bag isn't `finished`, the scan landing shows
  it "Done · in CLAMP 07" with a Done that puts it back, the Shelf page
  "Done · in CLAMP 07" (amber), and no bin step. Every Done in this app
  clears the place, and a done card can't be put in a holder (Nov 28), so
  this is only a card ticked done where the place isn't cleared: the old
  site's toggle, or the database's ship trigger (`complete_cards_on_ship`,
  status Shipped Back / Delivered; the ship check flags such a card first).
  The ship checks use the same rule (`shipCheckStatus` in
  `lib/intake/tracking/summaries.ts` and `components/intake/ship/rules.ts`):
  such a card is `in_slot` ("Still in CLAMP 07", "Still on DESK", "Still on
  the Done shelf"), so no bag label is bought for its bag ("1 card is still
  out of the bag (on DESK)."); the ship check page's button for one outside
  a holder is "Back in its bag" (release: no place).
- **Open bags box** (`LOC-OPEN-BAGS` "OPEN BAGS", kind 'other', made on first
  use by `ensureOpenBags`, switched back on if off): every assign / move
  (`settleBags` after `writePlan`) files in it the bag of any card that comes
  OUT of its bag (it was in no place, on a shelf, at Done / Shipping or in the
  box, and goes to a desk or work-station slot), unless the bag is there
  already (`bagsToOpen`, pure). The answer's `message` ends "Put the bag in
  the Open bags box, under R." (`bags[].opened`). A card moved holder to
  holder files nothing. Best effort: a failure leaves the bag where it was.
- **Ready to ship** (`POST /api/admin/track/bag-ready { bagId }`,
  `putBagReadyToShip`): the finished bag's place becomes `LOC-SHIP` (made if
  missing); refused (409) while a non-refunded card is still to do ("Not
  every card in CD-2549-P is done yet (3 of 4 done)."), while a done card is
  out of the bag ("CD-2549-03 is still in CLAMP 07: tap Done on it first."),
  and for an order shipped back, delivered or cancelled ("CD-2549-P isn't
  going in the Ready to ship bin: the order was shipped back already."; the
  scan landing shows no bin step then). Un-doing a card reopens its bag
  (`refreshBagCompletion`); a reopened bag in the bin goes back in the Open
  bags box (`unbinReopenedBags`; the toggle says "Take REYES's bag out of
  the Ready to ship bin: Open bags box, under R.").
- **Words** (`lib/intake/tracking/bag-home.ts`, pure): `bagPlaceText(loc,
  letter, compact?)` "Open bags box · R" (Bags board: "Open bags · R"),
  "Shelf DUE MON DEC 7", "Ready to ship"; `bagPlacePhrase` "Open bags box,
  under R" / "on shelf DUE MON DEC 7" / "in the Ready to ship bin";
  `putBackSentence`, `doneText`, `openBagsSentence`, `finishedSentence`,
  `bagSentences`, `doneCountText` ("4 cards", then "3 of 4 done"),
  `orderCompletionNotes` (the order auto-complete lines, green / amber).
  Exact strings: the done-flow ui-text (tests/intake/done-flow.test.ts).
- **Pages**: the scan landing ("Bag: Open bags box · R", "3 of 4 done", a
  card's Done, "Mark all N done", the one big "Bag finished" step with "It's
  in the Ready to ship bin"), the Desk (Done says the same), the Scan page
  (the picked card: "In its bag · Bag: Open bags box · R"; after a Done the
  order's line, green, or amber when it wasn't completed), the ship check
  (the order's line under a card's Mark done), the Bags board (the bag's
  place, "3 of 4 done"; below the open bags a "Ready to ship" section: the
  finished bags not shipped yet, a Completed order's included, the ones not
  in the bin first, each with "Pack and ship" (its packing page) and "Open
  bag" (its scan landing); a bag whose return label went out (bag_shipments
  shipped / delivered) is left out, one with a label bought and not shipped
  says "Label bought, not shipped" ("Label being bought" while claimed);
  before the bag_shipments migration the list is as before), the step
  picker (its Done line), the order page's Done toggle (the bag line and the
  order's line).
- `TrackCardSummary.bagLocation` (optional): where the card's bag is.

## Refunded cards (card status, Nov 29 2026)

Owner, Nov 29 2026: "also when refunding a single card mark that card as
refunded in bottom where we normally mark it as complete. Then on the
customer end mark it as refunded when they look at the card status on their
side of things". Only `cards.status` ('refunded': its whole price went back,
whatever more went back) and `cards.refunded_cents` are read; how a card's
price is worked out is the refund code's (lib/refunds.ts) business.

- **Words** (`lib/card-refund-badge.ts`, pure): `cardRefundBadge(card)` ->
  "Refunded" (tone `refunded`) / "Partly refunded $X" (`partial`) / null, in
  the order badge's colours (`REFUND_BADGE_CLASSES`; admin pill
  `CardRefundBadge` in `components/admin-ui/refund-badge.tsx`, customer pill
  `CardRefundPill` in `components/account/portal.tsx`); `cardDoneCount(cards)`
  -> the order page's pill "3/3 done · 1 refunded" (green once every card that
  isn't refunded is done; "Every card refunded"); `REFUNDED_CARD_NOTE`
  ("Refunded: it isn't worked on. It still goes back to the customer in its bag.").
- **No step** (`stage-plan.ts`): `StepCard.status` (optional; rows without it
  are read as before); `currentStepOf` / `currentStepsOf` give a refunded card
  no step, as a done card; `cardStageState` of a refunded row: current null,
  currentLabel `REFUNDED_LABEL` "Refunded" (over Done), currentIndex -1,
  next null, remainingStages [], doneStages the steps it reached (history).
  `setCardStage`, the Done toggle (`toggleCardCompletion`, marking done) and
  `POST /api/admin/cards/[id]/round` answer 409 `REFUNDED_NO_STEP_TEXT`,
  nothing written: no stage event, so no step email and no step text
  (`queue_progress_sms` fires on any stage_update insert and doesn't read the
  card). `planAdvance` and the tracking moves refused refunded cards already
  (Take out still works).
- **Its bag**: bag completion never counted refunded cards (`isBagComplete`,
  `backlog_now()` neither). A refunded card still goes back to the customer in
  its bag: the ship check (`shipCheckStatus` in tracking/summaries.ts) gives
  one still out of its bag (refunded while in a holder or on a desk) `in_slot`
  and one back in it `refunded`, with `ShipCheckCard.refunded` either way;
  `ready` / each bag's `ok` need every refunded card back in the bag
  (`shipCheckBlock`: "1 card is still in a holder (CLAMP 07)."); Ready to ship
  (`putBagReadyToShip`) refuses with `refundedOutText` ("CD-2549-03 was
  refunded and is still in CLAMP 07: take it out and put it back in the bag
  first."); `bagPlaceOf().finished` and the scan landing's `bagSteps` wait for
  it; the packing page lists it under "Refunded: goes back in this package as
  it is" (`checkMark`: "Refunded · in the bag", "Refunded · still in CLAMP
  07"; `checkPasses`, `refundedOut`); the ship check page
  (components/intake/ship) ticks a refunded card that is here into the box
  (`goesInBox`, `readyToShip`). A bag whose every card was refunded, on an
  order that goes on, gets no label of its own (`REFUNDED_BAG_TEXT`: its cards
  go back in another bag's package); a refunded order's bags ship as before.
- **Pages**: the order page's Cards list (greyed, "Refunded" where the Done
  toggle sits, no toggle; "Partly refunded $X" beside the tier, toggle kept)
  and Restoration Stages (no steps, Done or new round); the Desk ("Refunded"
  as its step; bulk Put / Done leave refunded cards out), the Scan page
  (`REFUNDED_TEXT`, `REFUNDED_IN_BAG_HINT`), the scan landing ("Refunded · in
  CLAMP 07", `refundedButOut`), the card, bag and photos pages, the support
  page (no amounts), Fast Pass and prep orders; the customer's order page and
  account order page (a pill on the card's row in "Your Cards").
- Tests: `tests/intake/refund-card-status.test.ts`; e2e
  `tests/intake/e2e/refund-card-status.mjs` (`refund-card-status-*`).

## Prepare labels (any order)

The owner's request of Nov 24 2026: "I want to easily be able to just print it
for any order", with tiers filled in automatically. One action, the same on the
order page (header), Receiving search rows, the receiving workspace (a box at
the top, shown while the order has cards to bag or receive, or bags to date)
and, for one bag, the Bags board and the "Bags missing labels" queue (those
print that bag only, no bagging, and only for a bag with live cards).

Code: `lib/intake/prepare-labels.ts` (types at the top; client components may
`import type` only, its functions reach server-only modules), the guesses in
`lib/intake/tier-guess.ts`, the button in `components/intake/print-order-labels.tsx`.

**API** (full admins only, the `adminName()` guard of the other receiving routes; 401 otherwise):

| route | body | response |
|---|---|---|
| `GET /api/admin/intake/orders/[orderId]/prepare-labels` | none | `PreparePlan` (read-only): `mode`, `refunded` (a refunded order: below), `reason?`, `payment`, `bags`, `toBag`, `tierQuestions`, `needsAnswers`, `dueDatesToFill`, `receivedOn` + `receivedOnSource` (`event`, `dropoff` or `today`; `bag` is no longer produced), `skipped` { refunded, awaitingArrival }, `addedLater` [{ id, name, code, tier, tierName, photo, addedAt }], `addedLaterQuestions`; 404 / 500 `{ error }` |
| `POST` same | `{ tiers?: { [cardId]: tierKey }, confirmReceive?, allowUnpaid?, includeAddedLater?: cardId[] }` (an empty body is `{}`; one that isn't JSON or is over 40 KB is 400, as on the receive route; there is no received-day override) | 200 `PrepareResponse` { bags (every bag with live cards, fastest tier first: the labels to print), newlyBagged, addedLaterReceived, addedLaterLeft, emailed, orderStatusChanged, shelves, dueDatesFilled, message }; 409 `PrepareConflict` (the plan + `error`, `needsConfirmReceive`, `needsAllowUnpaid`, `unpaid?`, `unanswered` card ids; nothing written); 409 `{ error }` not allowed; 400 bad body, unknown tier (`Unknown tier "gold".`); 400 / 409 when the receipt or bagging can't go ahead (checked with the answers in memory first: "… Nothing was changed."); 500 |

Then the labels print through the existing paths: `GET /api/admin/intake/labels/order/<orderId>?bags=<ids>`
(PDF, one page per bag, design B) or the Katasymbol path (`LabelPrintButton`).

**Modes** (`buildPreparePlan`, pure):

- `bag_in_shop`: received, in progress, completed, shipped back, delivered
  (`SETUP_STATUSES`) with live, arrived cards in no bag. Bagged with the
  Historical Order Setup's own plan (`planOrderSetup` / `applyOrderSetup`,
  source `migration`, due date from the received day + the tier's max
  turnaround marked `needs_review`, finished orders' bags created completed
  and seen). GET and POST share one rule (`inShopSetupPlan`). Received day:
  the order's first "Status updated to: Cards Received" day, else the
  drop-off day, else today, and then only for the cards bagged now (bags
  missing their date keep asking for it; a day an earlier tap put on a bag is
  never taken as the arrival day of later cards). On an open order, cards
  created after the cards were known to be here (`arrivedBy`: the event's
  time; a drop-off's hand-over, or the order's entry plus an hour when
  later; with neither, the order's first bag), to the second, not in a bag
  and not received, are left for Receiving (`reason` says so, `addedLater`
  lists them); a finished order's are bagged. Orders from before
  `INTAKE_START` are included.
- **Added later** (`addedLater`, owner Nov 26: "it wont let me print"): never
  a refusal and never in the way of the bags there are. An order whose only
  unbagged cards were added later is `ready` (even with no bag yet). The
  button asks once, in its dialog: "3 cards were added after the order
  arrived. Are they here with you?", each card (picture, name, Card ID, tier)
  ticked. "Yes, add them and print" POSTs `includeAddedLater` (the ticked
  ids; their tier questions, `addedLaterQuestions`, answered like the others);
  "Not yet, just print" POSTs without it and prints the bags as they are ("Not
  yet" alone when nothing would print). Included cards are received with
  `receiveCards` (Card IDs, received_at now, received_by the admin, the
  `cards_received` line; no status change or email on an order in the shop;
  `markOthersAwaiting: false`), filed per tier (`addedLaterDays`, pure): an
  open bag of the tier received on the order's arrival day on record
  (`recordedArrival`: the "Cards Received" event or the drop-off; batch 1 on
  most orders) is joined; otherwise Receiving's own day, the arrival day while
  none of the order's cards is received yet (the workspace's default), else
  today, and `planReceiving` reuses an open bag of the tier received that day
  or makes the next batch with a calculated due date (named shelf slot,
  `shelvesFor`). Ids that aren't added-later cards (refunded, awaiting
  arrival, already received) are ignored: a repeat adds nothing. The labels
  route reads live rows with `no-store`, and the button's PDF / picture
  address carries a fresh `v=`, so a bag that got cards prints with them.
- `receive_first`: Awaiting Cards. POST needs `confirmReceive: true` ("Cards
  arrived? Receive all and print"); an order that isn't paid also needs
  `allowUnpaid: true` after the dialog's tick on the Receive button's
  `UNPAID_CONFIRM` (without it: 409, `error` = `UNPAID_ERROR`, `unpaid: true`,
  as the receive route's `paymentBlock`). Then exactly the Receive button:
  `receiveCards` (Card IDs, bags source `receiving` with calculated due dates,
  status -> Cards Received through `setOrderStatus`, the usual customer and
  staff emails, the `cards_received` line), `shelvesFor` (shelf slots), and
  the `received_unpaid` line for an unpaid order.
- `ready`: every live, arrived card is in a bag: print. The button POSTs first
  only when `dueDatesToFill > 0` (a harmless no-op otherwise).
- `not_allowed`: cancelled without a refund, awaiting payment, no cards, a
  status outside the above. The button is disabled up front for an order
  cancelled without a refund and awaiting payment ("Cancelled order: no
  labels.", "Not paid yet: …"); any other refusal shows its `reason` under the
  button and the next tap asks again.
- `skipped`: refunded cards (except on a refunded order, below) and cards
  flagged `awaiting_arrival` are never bagged here (they are counted and named
  in `reason`).

**Refunded orders** (owner, Nov 28 2026: "can you make it so i can still print
baggy labels even if refunded"; `lib/intake/refunded-order.ts`, pure):
`isRefundedOrder(order, cards)` = `payment_status` 'refunded' (a full refund
also sets status 'cancelled', `lib/refunds.ts`) or every card refunded. Their
cards are often still here, to ship back, so "Print labels" / "Print baggy
label" works for them in any status but Awaiting Payment (`PreparePlan.refunded`
true, `reason` starts with `REFUNDED_LABELS_NOTE`):

- Mode `bag_in_shop` (or `ready`), never `receive_first`: every card that is
  here (not flagged `awaiting_arrival`), refunded ones included, is bagged
  through `planOrderSetup` / `applyOrderSetup` with `{ refundedOrder: true }`
  (`inShopSetupPlan(..., { refundedOrder })`): any status, nothing left for
  Receiving (it takes no cancelled order or refunded card), received day as
  for any in-shop order. Same guarded fills: no status change, no customer
  email, no stage events, no awaiting flags, no tier slot; the bagging
  columns (`card_seq`, `card_code`, `bag_id`, `received_at`, `tier`) fire no
  backlog event (`log_card_change` logs order, awaiting, completed and
  refund changes only; checked against the live functions Nov 28 2026), and
  `backlog_now()` never counts a cancelled order or a refunded card. The
  `intake_setup` line's metadata has `refunded_order: true`.
- `PreparePlan.bags[].cardCount` and `PrepareResponse.bags[].cardCount`
  count every card in the bag, refunded ones too (what the label lists).
- Labels (`loadLabelBags`): every card in the bag, refunded ones too, and
  `LabelBag.refunded` = true: the label says REFUNDED (`REFUNDED_MARK`) in
  white on a small black pill right after the tier (`refundedMarkBox`;
  `LabelFit.refundedMark` "beside"), or on its own line under the tier when
  the tier name wouldn't fit beside it ("below"), unless that line would cost
  the customer's name its size or hide a card: then beside, the tier name cut.
  The banner is laid out first and never changes; the pill is never taller
  than the tier's line.
- Work: the Bags board leaves refunded orders out (open and Ready to ship);
  the Receiving "Bags missing labels" queue counts a refunded order's bag as
  its label does (a cancelled one isn't listed, as before); the order page's
  Work orders panel shows its bags as "Refunded", every card counted, no due
  date or overdue. The receiving workspace shows the Print labels box and
  label previews for them too.
- Return labels (`lib/intake/shipping`, bag by bag): its cards still go
  back to the customer, so its bags may get their own return label.
  `BagContext.refundedOrder`; `bagLabelStatusBlock(status, { refundedOrder,
  replacing })` lets a refunded order's 'cancelled' and 'awaiting_cards'
  through (`REFUNDED_LABEL_STATUSES`; every other status as for any order); `shipCheckBlock(check, { refundedOrder })` asks
  only that every card in the bag, refunded ones too, is back in it (done
  or not); `returningBags` lists every bag with cards, so the order page's
  rows (`OrderBagLabel.refundedOrder`, "Refunded order" on the row, no
  "N of M done" before its label), the packing page (`PackingResponse.
  refundedOrder`: "Refunded order", every card under "Match the cards in
  the bag", `refundedCheckSummary`), the package list, customs, the
  insurance share and the shipped email count them. Mark shipped never ships
  a cancelled order back (`SHIP_BACK_FROM`). A bag whose every card was
  refunded on an order that isn't refunded still has nothing to ship.
- An order cancelled without a refund (still paid, or never paid) and one
  awaiting payment get no labels, as before.

**Prep and restoration on one order** (owner, Nov 28 2026: "make it so when
orders have preps and restorations it prints two labels for the baggys"):
bags are per effective tier (`cards.tier ?? orders.restoration_tier`), so a
PSA Prep card (tier 'prep', Bag ID letter R) and a restoration card always get
separate bags and labels once each card carries its own tier. A restoration
("<Tier> - Full Restoration & PSA Prep") includes the prep: that card goes in
its restoration tier's bag only (one card is never in two bags); the prep
checkout's cards are all 'prep' (add-ons: pre-grade, slab removal). Two ways
prep cards used to lose their tier, fixed: (1) the manual order form (and a
show drop-off entered with it) had no Prep choice, so Prep cards were saved
"Custom" with the ORDER's restoration tier: the form now has "PSA Prep" per
card (and "PSA Prep (custom price)" for all), the drop-off prefill starts Prep
cards as Prep, and `POST /api/admin/orders` saves `tier: 'prep'`, priced at
the card's custom price, else the order's, else the admin's Prep price, never
at the order's restoration tier; (2) changing the order's tier (below) moved
every prep card to the new tier: now only a prep order's prep cards follow
(`followingTiers`). Still possible by hand: a paid tier upgrade (the Stripe
webhook) moves every card of the order, prep ones included.

**Tier sources** (`guessTiers`, first that applies; only for cards among
`toBag` with neither a card nor an order tier):

1. `cards.tier`, then `orders.restoration_tier` (no question).
2. The signed checkout record (`signatures` master_terms `card_snapshot` /
   `document_text`, i.e. `authorizedOrderText`) or the signed show drop-off
   form: `confidence: "sure"`, filled in without asking (`needsAnswer: false`,
   listed in the dialog for information). Matched one-to-one: cards that
   already have a tier claim their signed entries first, and an untiered card
   is matched only when the entries left under its name are at least as many
   as the order's untiered cards with that name (two Charizards, one
   signature: neither is sure).
3. What was paid for the card itself (`cards.service_price_cents`): `"likely"`
   when it is exactly one tier's price (Diamond: its rate on the declared
   value). In production every recorded card price matches its tier; cards
   with no tier have none today.
4. What was paid for the order (service lines, checkout events, subtotal)
   against the tier prices (`restoration_settings`): `"likely"` when only one
   tier fits; a card name saying Prep: `"likely"` Prep. Diamond's $5,000 minimum always holds; a
   paid line naming no tier ("Full Card Restoration") is never read as the
   other lines' tiers (a PSA Prep line doesn't make that card Prep). The
   search is bounded (`GUESS_WORK_BUDGET` steps, a 20-card mixed checkout in
   well under 100 ms); past it the guess comes from the declared values only,
   and staff confirm it.
5. Otherwise `"unknown"` with a best guess (e.g. "Paid for 4 Gold and 2
   Silver, but not which card is which": the most valuable cards get the faster
   tier) or `guess: null`.

`likely` and `unknown` questions need one confirm tap (`needsAnswer: true`):
the dialog preselects `guess`, shows `why` under the select, and has "Set each
card" to pick a tier per card. Questions are grouped by guess (most orders: one).
Answers are written to `cards.tier` only after the receipt (`planReceiving`)
or the bagging (`inShopSetupPlan`) has been checked with them in memory, only
where it is still null and the card is in no bag (bagged cards' tiers are
locked, `tier-lock.ts`), with one staff-only `tier_changed` line ("Tiers
filled in for labels: …"). Cards bagged on the order's own tier get it
written onto `cards.tier` too (a filled tier is part of receiving; the
order's tier stays as it is; a tier upgrade still moves every card).

**Never** (in-shop orders): an order status change, a customer email, awaiting
flags, stage events or a value that is already set. The only rows written are
the tiers above, Card IDs, bags and card links (`applyOrderSetup`), the
`intake_setup` line worded "Bagged for labels: …" (staff only), and due
dates for dateless bags (`fillMissingDueDates`, logged). The Awaiting Cards
path writes what the Receive button writes, nothing more. Idempotent: a repeat
bags nothing new, sends nothing, and answers the same bags.

## Packing (per-bag return labels)

The owner's decision of Nov 25 2026: "Ship each bag when done". A mixed-tier
order ships back bag by bag, each with its own Shippo return label. Code:
`lib/intake/shipping/` (`types.ts` pure: shapes and rules, client components
may import it; `bag-label.ts` the Shippo purchase moved unchanged out of the
order page's return-label route, which now uses it too; `shipped-email.ts`
the customer's "Your cards have been shipped!" email, also moved unchanged;
`bag-shipments.ts` the services; `order-label.ts` the order page's
whole-order purchase (moved out of its route, now claiming the order first);
`ship-queue.ts` the bags waiting to ship; `return-packages.ts` the customer
pages).

**Schema** (`supabase/migrations/20261125_bag_shipments.sql`, additive,
rerunnable, RLS on, service role only; NOT applied to production yet: apply
it before deploying this code): `bag_shipments` (bag_id, order_id, status
`claimed | purchased | shipped | delivered | failed | voided | replaced`,
carrier, service, tracking_number, tracking_url, label_url, shippo
transaction / rate ids, cost_cents, insurance_cents, order_label,
claimed_at, purchased_at, shipped_at, delivered_at, email_sent_at,
created_by, shipped_by, error, replaced_at, replaced_by, replaced_reason
`came_back | lost | other`, replaced_note, replaces_id; `package_id` since 20261201_ship_together.sql:
"Ship together or separately" below). One live row
(claimed..delivered) per bag (partial unique index); one live `order_label`
row per order (a replaced row keeps its flag as history); a trigger checks
the bag belongs to the order. A row with `bag_id` null is the order page's
whole-order label: its claim (one `claimed` per order), which becomes that
label's record once saved on the order (`shipped`, with `created_by`; one
current record per order), or a `replaced` / `failed` one. Readers of
packages leave those rows out (`.not("bag_id", "is", null)`);
`readOrderClaim` reads only `claimed` ones. `error` only grows (`appendNote`).

**Rules**:

- Claim before buying (as the Stripe webhook claims a session): the
  `claimed` row is inserted before Shippo is called, so two taps buy one
  label. Shippo refusing marks it `failed` (retry works); no clear answer
  after the purchase was sent keeps the claim: 409 `inProgress` for 2
  minutes; then Shippo's history is read (`findLabelByMetadata`, the
  purchase's "Bag <code>" metadata, made after the claim): a label there is
  saved (200 `existing: true`, nothing bought), one still being made is 409
  `inProgress`, otherwise 409 `staleClaim` ("Shippo has no label for it, so
  buying again is safe" when the history says so) until a POST with
  `retryStaleClaim: true`. A label bought but not saved stays on its claim
  (label fields and a "Bought but not saved: <url>" note): any next POST
  saves it instead of buying (`PackingResponse.unsavedLabel`).
- The order page's whole-order label claims the ORDER the same way
  (`order-label.ts`); the bag route checks for that claim after writing its
  own (and re-reads `orders.return_label_url`), the order route checks for
  live bag labels after writing its own, so the two are never both bought;
  either side lets its claim go and answers 409 when it sees the other.
- Refused when the bag's ship check fails (a card not done, still in a
  holder, every card refunded), when the order has a whole-order label from
  the order page or the old site (`orderLabel`: it covers every bag), or in
  any order status but received, in progress, completed (not shipped back:
  the order only gets there when every bag has gone, or by hand).
- Rate: the one chosen (`rateObjectId`), else the service the customer paid
  for, else the cheapest (the order page's one tap). International: customs
  (one bag and no live card outside a bag: every card of the order, as the
  order page; otherwise the bag's cards), the fresh shipment's matching rate else its cheapest, no
  insurance, exactly as before. Insurance: the customer's paid return
  insurance is the floor, split across the bags by their cards' declared
  values (rounded up; the whole value per bag when a card has none).
- The order's FIRST label is written to `orders.return_label_url` and
  `outbound_*` when bought (conditional on return_label_url being empty), so
  neither site sells a second whole-order label; `orders.tracking_number` and
  the status change only when the order ships back, because both sites'
  admin order pages auto-ship an order that has a label and a tracking number.
  The order page's route refuses (409) while a bag label is live.
- Mark shipped: `purchased -> shipped` (conditional: one email per bag): the
  usual shipped email with this bag's tracking (a split order's email adds
  one line naming the cards in the package), a `bag_shipped` event (customer
  visible on a split order, staff only otherwise). When every bag with live
  cards has shipped and no live card is outside a bag: `setOrderStatus`
  shipped_back (`onlyIfCurrent`, tracking = the LAST package's, because both
  sites' order pages and the old site's Sync delivered mark an order
  delivered from `orders.tracking_number` alone), from received / in
  progress / completed only; `customerEmail: false` only when this bag's
  shipped email went out (else the status email carries the tracking). A
  status changed meanwhile is read again; a failure is in `message`, and the
  step runs again on the packing page's GET (`notice`) and on a repeated Mark
  shipped, a minute after the last bag shipped. A single-bag order ends
  exactly as the order page's label leaves it.
- Delivered (`syncBagDeliveries`, from `/api/cron/sync-delivered` and the
  admin Sync delivered button): each shipped package whose Shippo tracking is
  DELIVERED becomes delivered; an order counts as shipped bag by bag
  (`bagOrderIds`, left out of the old `orders.tracking_number` check) only
  when every bag with live cards has a shipped or delivered shipment (one
  shipped partly by hand goes by its tracking number), and becomes Delivered
  (same event as before, only from shipped_back) when every one is
  delivered. A read error is `failed: true`: both callers skip their
  tracking-number pass that run. The admin order page doesn't auto-deliver
  from the tracking number while a bag package is out
  (`bagShipmentsHoldDelivery`). `sync-return-tracking` fills a bag label's
  missing tracking number by its label URL, and a bag order's
  `orders.tracking_number` from its last package (`latestShippedBags`), never
  from `return_label_url` (the first).
- Customer pages (`/orders/<number>`, `/account/orders/<id>`): one "Return
  Tracking: Package 1 of 2" panel per shipped package when the order ships
  in several (`returnPackagesToShow`); single-bag orders keep the one panel.
- **Another label** (the owner, Nov 28 2026: "make it so i can purchase
  multiple labels for the same customer"; a package that came back to the
  shop, e.g. CD-2098's, or was lost). A bag: POST ship-label with
  `replace: { shipmentId, reason: came_back | lost | other, note? }` (note
  required for other, at most 200 characters; `parseReplace`). Checked
  first (order status in `REPLACE_ORDER_STATUSES`: the label statuses plus
  shipped_back / delivered; no whole-order label; the ship check; an
  address): a refusal sets nothing aside. Then the bag's current label
  (`shipmentId`, bought / shipped / delivered) becomes `replaced` (when,
  who, why; conditional, so two taps set it aside once and the second gets
  what is there now: the new label, or 409 "being bought"), and
  `reopenAfterReplace` updates the order without any customer email or
  customer-visible event: return_label_url / outbound_* leave the replaced
  label (moved to the newest other live bag label, which gets order_label,
  else cleared), tracking_number is cleared when it is that label's, and a
  Shipped Back / Delivered order is back to Completed (cards in the shop).
  A staff-only `return_label_replaced` line says so. The new label is then
  bought exactly as a first one (claim, paid service, insurance share,
  customs; `replaces_id`), mirrored to the order if its label fields are
  empty, and Mark shipped ships the order back with the new tracking and
  the usual email. A replacement whose purchase failed leaves the bag
  `buy` (any later tap buys it; the order is put back again if needed).
  The syncs never use a replaced row: only `shipped` rows are delivered,
  `everyBagShipped` / `everyBagDelivered` / `latestSentShipment` count
  shipped / delivered only, and the order's tracking number no longer
  carries the replaced one (so the daily tracking-number pass can't
  deliver the order from it). The whole order (the order page; a label
  bought on the old site too): POST return-label with `replace: {
  labelUrl, reason, note? }` (GET `?another=1` gives rates although the
  order has a label). `labelUrl` is the label the page showed: when it is
  no longer the order's, another tap bought the new one (200 { labelUrl,
  existing: true }, nothing bought); without `replace` the route answers the
  label it has, as always. After the order's claim: the record (or, for a
  label with no record, a `replaced` history row written from the order's
  return_* fields) is set aside, `reopenAfterReplace`, then the purchase
  and save as always (Shipped Back, the shipped email with the new
  tracking). A label that is one bag's (the mirror) is refused there (409:
  "buy another one from that bag's row").
- Preview mode: the services refuse writes (503) before any claim or Shippo
  call (and middleware answers every `/api/*` 503 anyway). Before the
  migration: only the bag flow says so (no bag label is bought: 500
  `shipmentsReady: false`, GET says why); everything else treats the missing
  table as "no bag shipments" and works exactly as before: the order page's
  label buys without its claim (with a console warning), the syncs go by
  `orders.tracking_number` / `return_label_url`, the order page auto-delivers,
  the ship queue lists whole orders.

**API** (full admins only, the `adminName()` guard; 401 otherwise; bag id in
the existing `bags/[id]` folder):

| route | body / query | response |
|---|---|---|
| `GET /api/admin/intake/bags/<id>/ship-label` | `?rates=1` adds Shippo rates | `PackingResponse`: bag, order, `check` (`ShipCheckResponse`, scope bag), `shipment`, `lastFailure`, `orderLabel`, `packages`, `shipmentsReady`, `canBuy`, `canReplace`, `history` (the bag's labels, newest first), `blocked`, `next` (`buy`, `print_and_ship`, `shipped`, `delivered`, `blocked`, `wait`), `rates?`, `ratesError?`, `unsavedLabel?`, `notice?`; 404, 500 |
| `POST /api/admin/intake/bags/<id>/ship-label` | `{ rateObjectId?, insuranceDeclaredValueCents?, retryStaleClaim?, replace? }` (`{}` = one tap; `replace`: "Buy another return label", above; 400 a bad reason) | 200 `{ shipment, existing, orderLabel, message }`; 409 `{ error, check }` / `{ error, orderLabel }` / `{ error, inProgress }` / `{ error, staleClaim, claimedAt }` / `{ error }` (order status); 400 no address or bad body; 422 no rates; 500 `Label purchase failed: …` (retry works), `{ error, uncertain }`, `{ error, labelUrl, unsaved }`, `{ error, shipmentsReady: false }`; 503 preview |
| `POST /api/admin/intake/bags/<id>/shipped` | none | 200 `MarkShippedResponse` { shipment, alreadyShipped, emailed, emailFailed?, orderShipped, orderStatus, notesEmailed?, packages, message }; 409 no label yet / still being bought; 404, 500, 503 |
| `POST /api/admin/orders/<id>/return-label` (order page, any admin) | `{ rateObjectId, insuranceDeclaredValueCents?, retryStaleClaim?, replace? }` (`replace: { labelUrl, reason, note? }`: another whole-order label, above) | as before: 200 `{ labelUrl, trackingNumber, notesEmailed? }` / `{ labelUrl }`, 400, 404, 500 `{ error }`; plus 409 `{ error, inProgress }` (another tap, or Shippo still making it), 409 `{ error }` (a bag label is live), 409 `{ error, staleClaim, claimedAt }` (unfinished and Shippo unreadable: retry after checking) |

## Packing page (one bag)

`/admin/receiving/pack/<Bag ID>` (any case; `packCodePath(code)` in
`codes.ts`), full admins only; any other code is `notFound()` ("Bag not
found"). Phone first, one step at a time from the packing API's `next`:

- **Top**: the customer's name big, order number, tier, Bag ID, "N cards",
  "Ships to" (city, state, country of the return address), "Customer paid
  for" (`paidServiceOf`, e.g. "USPS Priority Mail"); on a split order
  "Package 1 of 2 of this order · 1 of 2 packages shipped".
- **The check** ("Match the cards in the bag"): each card with a small photo
  (receiving photo, else the customer's, else the catalog picture), name,
  Card ID and a big mark: ✓ "Done", ✗ "Not done", ⚠ "Still in CLAMP 07"
  (any done card not back in its bag, `isBackInBag`: "Still on DESK", "Still
  on the Done shelf"; not done / out of the bag also get "Open card →");
  refunded cards listed apart ("Refunded: not in this package").
- **The step**: `buy` "Ready to ship" + "Buy return label" (POST `{}`; under
  it "Buys USPS Priority Mail, what the customer paid for.") and "Choose
  another rate" (GET `?rates=1`, radios with "Customer paid", "Buy this
  label" posts `rateObjectId`); `print_and_ship` "Label bought" (service ·
  price, tracking, insured value), 1 "Print label" (QZ Tray to the D520, else
  the share sheet for Labelife, else the PDF opens: `useLabelPrint` in
  `components/admin/labelife-print-button.tsx`, the order page's path), 2
  "Mark shipped" with the question "Mark this bag shipped? The customer will
  be emailed the tracking number (<email>)." and "Yes, mark shipped";
  `shipped` / `delivered` the tracking and its link, nothing to press;
  `blocked` the API's sentence and where to fix it (ship check, the bag,
  the order, the order's label); `wait` the API's sentence and "Try again"
  (GET again; once the claim is over 2 minutes old, or a POST answered
  `staleClaim`, a warning about a second label first, then POST
  `{ retryStaleClaim: true }`); with `unsavedLabel` (bought, not kept) "Label
  bought, not saved yet", its link and "Save this label" (POST `{}`, buys
  nothing). The GET's `notice` shows above the step. Every API error is shown
  as worded; a label bought but not saved (`unsaved`) shows its link. One request at a time: a
  tap while one runs does nothing (the buttons wait).
- **Code**: `app/admin/receiving/pack/[code]/` (`page.tsx`, `_lib/load.ts`
  server: `loadPacking` plus photos, ship-to, paid service;
  `_components/pack-board.tsx`), words in `lib/intake/packing-view.ts`
  (pure; tests `tests/intake/packing-view.test.ts`, e2e `pack-*`).
- **Elsewhere**: the ship queue's restoration tab lists each bag that is
  finished (or has a label bought and not shipped, or whose order is
  Completed) with "Pack and ship this bag →" (`loadShipQueueBags` in
  `lib/intake/shipping/ship-queue.ts`; orders without bags as before); the
  admin order page's Shipping card (Return to Customer,
  `loadOrderReturnShipping` -> `OrderReturnShipping`, read only): for an
  order with 2+ bags, or once a bag label was ever bought, "Bags (N, one
  label each)" with how many packages back the customer paid for beside it
  (`packagesPaidFor` / `packagesPaidText` in `lib/intake/packing-view.ts`:
  `orders.return_shipments_charged`, one per tier bag, NULL = one, or "No
  return shipping paid" when `shipping_cents` is 0; amber when the order
  has more bags than that) and one row per bag with live cards (a refunded
  order: every bag with cards, "Refunded order"), fastest tier first
  (a prep bag R last): tier name, Bag ID, card count, its state ("Ready to
  pack", "2 of 3 done", "Label bought, not shipped", "Shipped",
  "Delivered"), service, price, tracking and the one thing to do now, by
  the same API as its packing page: "Buy return label for this bag" (asks
  "Yes, buy label": the paid service; "Choose another rate" is the packing
  page), Print label, Mark shipped (the packing page's question), "Buy
  another return label" (asks why: Came back to us / Lost / Other and a
  note), the blocked or wait sentence, and "Packing page →"
  (`components/intake/order-bag-labels.tsx`). The whole-order "Create
  Return Label" stays as before for orders with 0-1 bag and no bag label
  (with "Buy another return label" once it has a label); for 2+ bags with
  no bag label it is folded under "Or one label for the whole order"; a
  whole-order label shows above the rows (which then say it covers them).
  Under it "Print baggy label", then "Return labels (N)": every label of
  the order newest first (date, bag or "Whole order", carrier and service,
  price, tracking, state, who bought it; a replaced one when, who and why;
  a label from before these records listed from the order's return_*
  fields) (`components/intake/label-history.tsx`). Nothing changes before
  the migration. The packing page offers "Buy another return label" too
  (label bought or shipped). The Scan page's bag view offers
  "Pack and ship" for a finished bag; the scan landing's finished-bag step
  has "Pack and ship this bag" (and "Shipped · <tracking>" once it went);
  the Bags board's Ready to ship section links "Pack and ship" per bag and
  leaves out shipped bags (`loadBagShipStates` in
  `lib/intake/shipping/bag-states.ts`, both).

## Ship together or separately (Dec 1 2026)

The owner: "I want there to be an option to ship gold and silver orders or
bronze and silver, etc... together instead of only seperate. should be
options for both". Both exist: the customer picks at checkout, and staff can
combine or split bags of any order whatever was picked.

**Schema** (`supabase/migrations/20261201_ship_together.sql`, additive,
rerunnable; NOT applied by agents: apply it before deploying this code):

- `orders.return_ship_mode` text not null default `'separate'`, check
  `('separate', 'together')`: the customer's choice at checkout (mixed-tier
  restoration, restoration + prep: anything charged 2+ return packages).
  `'separate'` = each tier as soon as it's done (one package per tier bag, as
  before); `'together'` = everything in one package when all of it is done
  (`return_shipments_charged` = 1). Written by checkout (part B), read here.
  `returnShipMode(order)` (`lib/intake/shipping/types.ts`, pure) is the one
  reader: `'together'` only when the column says so, else `'separate'`
  (missing column, null, anything else). `shipModeText(mode)`: "Everything
  together in one package" / "Each tier as soon as it's done".
- `bag_shipments.package_id` uuid: several bags in ONE package (one label).
  Every bag keeps its own row (so the one-live-per-bag index, the ship
  checks, Mark shipped, the delivered sync and every "has this bag shipped?"
  reader work unchanged); the rows of one package share `package_id`, which
  is the id of the row that bought the label (the **lead**: it holds
  `cost_cents` and `insurance_cents`; the others carry the same label,
  tracking, carrier and status with no cost, so a label is never counted
  twice). A bag shipped alone keeps it null, exactly as before. Check
  `package_id is null or bag_id is not null`; a trigger
  (`bag_shipments_package_guard`, own search_path) keeps a package in one
  order. Helpers (pure): `packageKey`, `isPackageLead`, `packageRowsOf`,
  `bagCodesText`, `PACKAGE_COLUMNS` (`SHIPMENT_COLUMNS` + `package_id`).

**Engine** (`lib/intake/shipping/bag-shipments.ts`):

- `buyBagLabel(admin, { bagId, together?: bagIds[] , ... })` (POST
  ship-label `{ together }`, parsed by `parseTogether`: uuids, no repeats, at
  most 12): ONE label for the bag and the ticked bags. Each must be a bag of
  the order that goes back (`returningBags`), done and in its bag (its ship
  check), with no live label of its own; the status / whole-order label /
  address checks are the bag's as before. A refusal names the bag ("Bag
  CD-2549-B: 1 card isn't marked done yet (Eevee).", "Bag CD-2549-S already
  has its own return label. Untick it. Nothing was bought.") and claims
  nothing.
- **Claim before buying**: every row of the package is inserted `claimed` in
  ONE insert (explicit ids, same columns on every row) before Shippo is
  called, so a bag that already has a live label or another tap's claim
  fails the whole insert (unique index) and nothing is bought; two taps, or
  two bags of the same package at once, buy one label (the loser gets 409
  `inProgress`, or 200 `existing` once bought). The order page's whole-order
  label still checks after its own claim (`bagLabelsLive`) and the bag side
  after its own (`readOrderClaim`). Shippo metadata `Bags CD-2549-G
  CD-2549-S` (lead first, then by Bag ID; a bag alone: `Bag CD-2549-G` as
  before), so a stale package claim is settled from Shippo's history on every
  bag; a release, a drop or a definite failure releases every claim of the
  package. Customs: the package's cards (every card of the order when the
  package is the whole order); insurance: the package's share of the paid
  insurance by declared value (the whole value for the whole order).
- A bag whose live row isn't its package's lead is handled through the lead:
  buying, saving an unsaved label, "Buy another return label" and Mark
  shipped on ANY bag of the package act on the package (the same package
  asked again is a repeat; a different `together` is refused). A bag a step
  behind its lead (its save didn't reach it) takes the lead's label and
  status (`settlePackage`, on the packing GET, a tap or Mark shipped); one
  whose lead was given up is released (it bought nothing).
- **Mark shipped** moves every row of the package `purchased -> shipped` in
  one statement (one tap wins: ONE email), `email_sent_at` on every row. The
  email lists every card of the package (the package isn't the whole order:
  "This package has 3 of your cards: … Your other cards will ship
  separately." / "It's the last package of your order."; the package is the
  whole order: "Everything comes back together in this one package: all 5
  of your cards (…)."); one `bag_shipped` event (customer visible only when
  the order goes in more than one package). Shipped back as before when
  every bag has shipped (the package's tracking).
- **Another label** for a package (from any of its bags' rows): every row
  of the package is set aside (`replaced`, one statement), the order is
  reopened as before (its label fields move to another package's lead, never
  a row of the replaced package), and ONE new label is bought for the same
  bags (each row's `replaces_id` points to its own earlier row).
- **A package given up or set aside is bought again whole**: when this bag
  has nothing live and its newest try was a package's (a claim released
  after it never finished, a purchase Shippo refused, or a label set aside
  for another one), a buy with no `together` seeds it from that package
  (`abandonedPackage`): the stale retry ("Yes, buy again" posts only
  `retryStaleClaim`) and a second tap or stale "Buy another return label"
  form buy ONE label for the same bags, and two such taps claim the same
  bags and collide on the one-live-per-bag index. A mate whose row of that
  package is still `claimed` (another tap releasing it) answers 409
  `inProgress`, never this bag alone; one that got its own label since, or no
  longer goes back, stays out. `split: true` buys this bag alone.
- **Splitting a 'together' order takes an explicit `split: true`** (POST
  ship-label `{ split }`): a label that leaves out a bag of the order still
  to ship (no label of its own) is refused 409 `{ error, splitNeeded: true,
  leftOut: [Bag IDs] }`: "The customer asked for everything in one package.
  Bag CD-2549-S is ready to go in it too: tick it to buy one label for every
  bag, or choose "Ship this bag on its own" to split it. Nothing was
  bought." (or "…and bag CD-2549-S isn't ready yet. To ship this bag on its
  own now, choose "Ship this bag now"."). Not asked for another label of a
  bag that already went alone, or the retry of its own (solo) purchase that
  never finished. `TogetherBag.hasLabel`; `leftOutOf(together, ticked)` and
  `partialQuestion(codes, leftOut)` in `packing-view.ts`.
- A **'together'** order: a bag that is ready and has no label waits while
  another bag with no label isn't ready (`PackingResponse.together.waiting`,
  `OrderBagLabel.waiting`: "The customer asked for everything in one
  package, so this bag waits for CD-2549-S (1 of 2 done). Keep it in the
  Ready to ship bin, or ship it now on its own."); `next` stays `buy`, so
  staff can still split ("Ship this bag now", asks first). Once every bag is
  ready, its packing page ticks the others (`together.suggested`) and the
  order page's `suggestedTogether` holds every bag. After "Buy another
  return label" on a package whose purchase failed, the set-aside package's
  bags are suggested together again.
- `PackingResponse.together` (`ShipTogether`): `mode`, `ready` (the
  migration), `packagesPaid` (`packagesPaidFor`), `others` (`TogetherBag`:
  each other returning bag, `canJoin`, `why`: "2 of 3 done", "Has its own
  label (not shipped)", "In this package", …), `suggested`, `waiting`,
  `packageBags` (the bags of this bag's package when it holds 2+).
  `PackingResponse.shipment` on any bag of a package shows the lead's cost
  and insured value; `history` lists the package once, naming every bag.
  `OrderReturnShipping` adds `shipMode`, `packagesReady`,
  `suggestedTogether`; each `OrderBagLabel` adds `packageBags` (the other
  bags of its package) and `waiting`. `BuyBagLabelResponse` /
  `MarkShippedResponse` add `packageBags` (Bag IDs) for a package.
- `labelHistory` collapses a package to its lead's entry with `packageBags`;
  `returnPackagesToShow` and `loadReturnPackages` (customer pages) count a
  package once and list the cards of every bag in it (a whole-order package
  is the order's single tracking, as before). `packageSummaries` carry
  `packageId`; `packagesHeadline` counts a package once.
- **No refund or charge** when staff combine or split: the screens say
  "Customer paid for N return packages" (`paidPackagesText`) and "Combining
  or splitting bags doesn't refund or charge the customer anything."
  (`TOGETHER_MONEY_NOTE`).
- **Before the migration**: every read falls back (`isMissingPackageColumn`
  checked BEFORE `isMissingShipmentsTable`, whose message test would also
  match a missing column); every order reads as 'separate', `together.ready`
  false (no ticks), and a `together` request is refused 409 `{ error:
  TOGETHER_MIGRATION_ERROR, packagesReady: false }` before any claim. One bag
  at a time works exactly as before.

**Screens**:

- Packing page: the buy step shows "Ship together with" (the order's other
  bags, ticked per `suggested`, disabled ones with their `why`, then what the
  customer paid for and the no-refund line); the button reads "Buy one label
  for 3 bags" ("Buy return label" with none ticked) and "Buy this label for 3
  bags" after Choose another rate; both post `together`. On a 'together'
  order a label that leaves a bag out asks first (`partialQuestion`; with
  none ticked the button is the secondary "Ship this bag on its own") and
  posts `split: true`; a suggested bag unticked on another order posts
  `split: true` too (only what is ticked is bought). A waiting 'together'
  bag: "Waits for the other bags" with the sentence and "Ship this bag now"
  (asks first, then buys it alone with `split: true`). A package's label: "One package: bags
  CD-2549-G + CD-2549-S. Put every bag's cards in it.", Mark shipped asks
  "Mark this package (bags …) shipped? …"; the packages list says "In one
  package with …"; "Customer chose: …" under the person.
- Order page (`components/intake/order-bag-labels.tsx`, the `together` prop
  from `loadOrderReturnShipping`): "Customer chose: …", "Customer paid for N
  return packages. Combining or splitting bags doesn't refund or charge the
  customer anything.", and with 2+ bags buyable "Ship together (one label)":
  a tick per buyable bag, "Buy one label for N bags", then "Buy ONE return
  label for bags … ? They go back in one package. Customer paid for …" and
  "Yes, buy one label" (POST on the first ticked bag with `together`: the
  rest; on a 'together' order a choice that leaves a bag out asks with
  `partialQuestion` and posts `split: true`). Each row of a package says "In
  one package with …". On a 'together' order with other bags still to ship,
  a row's own button is the secondary "Ship this bag on its own" ("Ship this
  bag now" while it waits), asks the split question ("Yes, ship it on its
  own") and posts `split: true`; a row of a set-aside package suggested
  again buys "on its own" with `split: true`. The header keeps "Bags (N,
  one label each)" and "N of M shipped" until bags are combined ("Bags (N)",
  "N of M packages shipped"). The label history names every bag of a package.
- Ship queue (`loadShipQueueBags`): a package (bought or being bought) is ONE
  entry (its lead; `packageBags` the others; every card, each with its
  `bagCode`); a 'together' order's bags with no label are one entry once
  every one is ready (or the order is Completed), and nothing while some
  aren't (the order stays out of the whole-order list). The page shows
  "One package: N bags, one label" and "Pack and ship these bags together →".
- Tests: `tests/intake/ship-together.test.ts`; e2e
  `node tests/intake/e2e/ship-together.mjs` (`ship-together-pack`,
  `ship-together-order-page`, `ship-together-phone`).
- Claim documents (`lib/claim-documents`): `collapsePackages` (pure, in
  `model.ts`) makes the bags of one package ONE block: the lead's carrier,
  service, tracking, cost and insurance, "Package: 1: bags CD-2549-G +
  CD-2549-S (one package)" (`ClaimBagShipment.bag_codes`); the loader reads
  `id, package_id` and falls back without them before the migration.
- `sync-return-tracking` fills every row of a package but writes the
  customer's "Return tracking number synced" line once, for the lead
  (`shipmentsMissingTracking` returns `package_id`; `isPackageLead`).
- Left as they were: the done flow's "Bag finished: put it in the Ready to
  ship bin" (the bin is where a waiting bag waits) and the Bags board's Ready
  to ship section (each bag, with its packing page, which says it waits).

## Shipped when the carrier scans it (Dec 1 2026)

The owner: "can you make it so the ship que pulls data from shippo so when
the labels show scanned at post office they leave the ship queue".
`lib/intake/shipping/ship-scan.ts` (server) and `ship-scan-rules.ts` (pure).

- **What is checked** (`loadScanCandidates`): bag labels `bag_shipments`
  'purchased' with a tracking number, a package once through its lead
  (`isPackageLead`); and whole-order labels (`orders.return_label_url`,
  tracking `outbound_tracking_number` else `tracking_number`) of orders in
  `SHIP_BACK_FROM` with no live bag label, whose label isn't a bag's, isn't a
  replaced / voided / failed / claimed record, and has no purchase in
  progress. Replaced and voided rows are never read. A label bought in the
  last 15 minutes waits (`tooNewToCheck`; a whole-order label with no record
  goes by the order's `updated_at`). Oldest purchase first; over the limit,
  each half hour starts further along the list.
- **Shippo**: `shippoTrack` = `shippo.trackingStatus.get(number, carrier)`
  (GET /tracks/{carrier}/{number}, lib/shippo.ts, 8 s timeout, never cached;
  carrier from `trackingCarrier`). "The carrier has it" (`firstScan`): any
  event (history or the current status) TRANSIT, DELIVERED or RETURNED;
  PRE_TRANSIT, UNKNOWN and FAILURE alone don't count.
- **Marked shipped through the same code as a person**: a bag `markBagShipped`
  (`by` "USPS scan": `shipped_by`, the packing page's "Shipped … by USPS
  scan."), a whole-order label `setOrderStatus` shipped_back with its
  tracking, `onlyIfCurrent` the status read. The candidate is read again
  first (`stillWaiting`: same row, still 'purchased', same tracking; the
  order: same status and tracking). Then one staff-only `shipped_by_tracking`
  event: "Marked shipped automatically: USPS scanned it (Accepted at USPS
  Origin Facility, Dec 1 3:12 PM)." (`autoShippedLine`, Shippo's first scan
  and its New York time; "The customer's shipped email didn't send." added
  when it didn't). Already shipped by someone else (`alreadyShipped`,
  `skipped`): nothing written. DELIVERED already: then `syncBagDeliveries` /
  `markRestorationsDelivered` (`onlyFrom` shipped_back) for just those.
- **Runs** (`syncShippedFromTracking(admin, { limit, concurrency, budgetMs,
  minIntervalMs?, source })`, never throws, preview mode does nothing): the
  cron `/api/cron/sync-shipped` (CRON_SECRET, as refund-sync; 100 labels, 4
  at a time, 20 s) from `netlify/functions/cron-sync-shipped.mjs` every 30
  minutes; `POST /api/admin/ship-queue/check-tracking` (full admins; 40
  labels, 20 s) answers `{ ok, checked, shipped (Bag IDs / order numbers),
  notScanned: { code, purchasedAt }[], checkedAt }`; `syncShippedQuietly`
  for the page's `after()` (25 labels, 10 s, skipped when checked in the
  last 10 minutes: the run's start is written first). One label's error is
  logged and the rest go on; a second run, or one at the same moment as a
  person's Mark shipped, sends no second email (the conditional writes).
- **Last check**: store_config `ship_tracking_checked_at` (ISO), written at
  the end of every run (and at the start of a throttled one);
  `readShipTrackingCheckedAt(admin)`.
- **Not scanned yet**: `isNotScannedYet(purchasedAt, now, holidays?)` (pure):
  more than 2 business days (New York, `business-days.ts`, the default
  holidays) since the label was bought.
- **Kits** (owner, Dec 1 2026: "the kits that have labels printed and have
  been scanned by in by usps should not be in ship queue anymore"): kit
  orders 'processing' (`KIT_SCAN_FROM`: the label bought at checkout, on the
  Kits tab) with a label and tracking (`kitLabel`, ship-scan-rules: the
  `tracking_number` column else the newest `labels` entry; carrier and
  bought time from that entry, else the order's `carrier` / `created_at`),
  not refunded in full, join the same list, limit and budgets. Scanned:
  `setKitOrderStatus` shipped (`lib/kit-order-status.ts`, the body of
  `POST /api/admin/shop-orders/[id]/status`, Mark as Shipped:
  status only, the trigger stamps `shipped_at`, no email, never a cancelled
  kit), `onlyIfCurrent` 'processing'. Kit orders have no history table, so
  the "Marked shipped automatically: …" line is logged only. DELIVERED
  already: `moveKitOrders(…, "delivered", ["shipped"])`. Codes "K640" (else
  the id's first 8 characters) in `shipped` / `notScanned`; the Kits tab
  shows the amber "Not scanned yet" pill from the label's `createdAt`.
  Check tracking now's answer: `checkTrackingAnswer`.
- Tests: `tests/intake/sync-shipped.test.ts`, `tests/intake/sync-shipped-kits.test.ts`.

## Changing a tier after receiving (lib/intake/retier.ts, retier-plan.ts)

Owner, Nov 28 2026: "I want to be able to change tiers after recieiving the
cards even if its already in the system." Until then a bagged card kept its
tier (`tier-lock.ts`, whose helpers stay). Now a tier change **moves the card
into the order's bag for its new tier**. Only its bag changes: Card ID,
place (holder, desk), steps, photos, notes, done state, price and payment
stay; no customer email, no order status change, no tier slot counting.

- **Routes** (full admins; the bodies of `changeCardTier` /
  `changeOrderTier`, answered by `tierChangeResponse`):
  `PATCH /api/admin/cards/[id]/tier` and `PATCH /api/admin/orders/[id]/tier`,
  body `{ tier, confirmMove?: boolean }` (`TIER_CHANGE_TIERS`: prep and the
  restoration tiers).
  - Nothing bagged changes tier: as before, `{ ok: true }` (the order route
    still writes `orders.restoration_tier` and the cards carrying the old
    tier, `followingTiers(from)`: a prep order's prep cards under either
    name; a restoration order's prep cards keep 'prep', their own Prep bag;
    one `tier_changed` line as before).
  - Bagged cards would change tier, no `confirmMove`: 409 `{ moveNeeded:
    true, plan: MovePlan, error }` and NOTHING is written. `error` is one
    sentence: "Charizard is in bag CD-2549-P: changing its tier to Gold moves
    it to bag CD-2549-G (new bag, due Mon Dec 7)." (`moveNeededText`; an
    order: "3 cards are in bag …: changing the order to Gold moves them …").
  - `confirmMove: true`: the move, then the tier: 200 `{ ok: true, moves:
    MoveResult[] }` (one entry: every moved card goes into one bag); a repeat
    (a double tap) finds nothing left to move: `{ ok: true, moves: [] }`,
    nothing written.
  - Refused, 409 `{ error }` (no `moveNeeded`), nothing written: the order
    is cancelled, shipped back, delivered (status) or refunded (payment)
    ("This order was shipped back already, so its cards can't move to
    another tier's bag."); one card: it is done ("Charizard is marked done,
    so its tier can't change.") or refunded; an order: a card that would
    move is done ("… is marked done, so the order's tier can't change: it
    would have to leave bag CD-2549-P. Change the other cards' tiers one at
    a time instead."). Unbagged cards are never refused (as before).
- **Types** (`retier-plan.ts`, pure; `retier.ts` re-exports them):
  `MovePlan { cards: { id, name, cardCode }[] (refunded ones left out),
  from: { bagId, bagCode, tier, willBeRemoved }[] (one per old bag, fastest
  tier first), to: { bagCode, tier, tierName, isNew, dueDate } }`;
  `MoveResult { to: { bagId, bagCode, isNew, dueDate, place? }, from: {
  bagId, bagCode, removed }[], reprint: bagId[] }`. `reprint` = the target
  bag, then the old bags that still exist (their labels list the wrong
  cards now). `to.place` (extra): where that bag is or goes, `bagPlacePhrase`
  words ("Open bags box, under R"; a new bag with every card in it "on shelf
  DUE MON DEC 7", its shelf slot made as a receipt does; null when unknown).
- **Which cards** (`orderScope`): the card itself; for an order, the cards
  whose tier is the new one after the change (no tier of their own; when it
  changes, the old order tier, a prep order's both prep names
  (`followingTiers`, `lib/intake/codes.ts`; owner, Nov 28 2026: a prep card
  of a restoration order keeps 'prep'); or their own tier is it;
  `cardsMovedByOrderTier` and `orderChangeAsksServer` read the same rule). Of
  those, a card moves when it is in a bag whose tier (normalized) is not the
  new tier: so a card left in a bag of another tier (a paid upgrade moves
  `cards.tier`, never the bags) is offered the move even when its tier is
  already right ("moved … to match its Gold tier"). For an order, refunded
  cards go along with the live cards of their bag (so no bag is left holding
  only them) and never move alone.
- **Target bag** (`planRetier`): the order's bags of the new tier that can
  take cards: not in the Ready to ship bin, not a historical bag kept
  complete for a finished order (`keepsHistoricalCompletion`); unfinished
  first, then one received the same day as the cards, then the lowest batch.
  A finished bag still takes them (the not-done card reopens it:
  `refreshBagCompletion`). None: a NEW bag, the next batch for the tier's
  letter (CD-2549-G, or CD-2549-G2 when a G exists that can't take cards;
  codes in use skipped), received on the earliest day the moving cards
  arrived (their bag's `received_on`, else the NY day of `received_at`), due
  date `computeDueDate` with today's turnaround for the tier and the
  holidays (no turnaround: no date, `needs_review`), `source` 'migration'
  (date for review) only when every old bag is a Historical Order Setup bag,
  else 'receiving'; `created_by` the admin.
- **Bag homes**: a moving card out of its bag (a holder, a desk, any place
  that isn't `isWithBag`) files the target bag in the Open bags box
  (`ensureOpenBags`; a new bag is made there). Otherwise a new bag has no
  place yet (as after a receipt) and a reused bag keeps its own.
- **Order of writes** (`executeMove`): (1) the target bag (made, or reused);
  (2) the cards, `bag_id` only where still the bag they were read in (a
  card another request moved is left alone); nothing moved: a bag made here
  is removed again; (3) each old bag: removed when no card is left in it
  (the database refuses deleting a bag with cards, so a card received into
  it meanwhile keeps it), else kept; (4) `refreshBagCompletion` on the
  target and the kept bags (an old bag may now be finished; a reopened bag
  leaves the Ready to ship bin); (5) `label_printed_at` cleared on the
  reused target and the kept old bags (the Receiving "needs labels" queue
  lists them); then the tier (`cards.tier`, or the order's tier and the
  cards that follow, each update guarded so a repeat changes nothing), then
  ONE staff-only `order_events` `tier_changed` line. A failure before (2)
  changes nothing; a failure saving the tier after the move says so ("…
  is in bag CD-2549-G now, but its new tier couldn't be saved …: change the
  tier again to finish"), and the repeat finishes it. Two confirms at once:
  the second bag insert hits the unique Bag ID and the change is planned
  again once (it then reuses that bag and finds the card moved).
- **History line** (`retierEventText`): "Charizard: tier changed from
  Platinum to Gold by gavin; moved from bag CD-2549-P to CD-2549-G (new, due
  Mon Dec 7)", "; bag CD-2549-P was left empty and removed" when it was;
  the order's: "Tier changed from Platinum to Gold by gavin; 3 cards moved
  from bag … to …". Metadata: `{ card_id?, from, to, by, moved_card_ids,
  to_bag: { id, code, created, due_date }, from_bags: [{ id, code, removed
  }], tier_after }`. `movedAwayBagCodes(admin, orderId)` reads the removed
  Bag IDs back for the scan landing's note.
- **Old labels**: a removed bag's QR (`/q/CD-2549-P`) opens its order's
  scan landing with "Bag CD-2549-P no longer exists: its cards moved."
  (above, QR links; the page reads `?gone=`).
- **Return labels** ("ship each bag when done", `bag_shipments`): a bag
  with a live label (claimed, purchased, shipped, delivered) keeps its
  cards and takes none. Moving a card out of it is refused, 409, nothing
  written (`labelLockText`: "Bag CD-2549-P already has its return label,
  so its cards can't move to another tier's bag." / "... return label is
  being bought right now, ..." / "Bag CD-2549-P has shipped already,
  ..."); it is never the target either: the cards go in another bag of
  the tier, else a new one, and the plan says why (`to.passedOver`;
  "Bag CD-2549-G has its return label already, so no card goes in it.",
  also in the dialog's confirm). `executeMove` reads the labels again
  before writing: one bought meanwhile stops the move (nothing written).
  A failed or replaced label doesn't hold a bag; removing an empty bag
  takes its failed / replaced rows with it (cascade). Before the
  migration there are no labels; a failed read is a 500 (never planned
  blind).
- **Tests**: `tests/intake/retier.test.ts` (the planner, the words, the
  `/q` helpers, the service against the mock: ask first, move, double tap,
  new bag, removed bag, Open bags box, refusals, an order, two at once, a
  card left in the wrong bag, return labels); e2e `retier-card`,
  `retier-new-bag`, `retier-order`.

## Packing slip (the customer's QR, lib/packing-slip)

Owner, Nov 28 2026: "when people order, they get an email telling them to
ship it out ... but also add that they should print out a QR code which when
we scan it on the scanning page, it brings up our page which marks it as
[received] and also gives us the button to print out the label".

- **The slip** (`layout.ts`, pure; drawn by `server.ts` `packingSlipPdf`
  through the bag labels' engine `renderLabelPdf(pages, { actualSize: false })`):
  one page, letter (612 x 792) or `4x6` (288 x 432): the shop's name, a black
  band "Put this slip inside your package", the order number huge, the
  customer's name and card count, the QR (3 in on letter, 2 in on 4x6) of
  `slipQrData(order)` = `qrUrl(order number)` (`HTTPS://<SITE>/Q/CD-2549`, what
  `/q` and the Scan page already read; none for an old numeric order number),
  "We scan this when your package arrives", then "Cards on this order (N)":
  `slipLines` (same name and tier once, "× 2", the card's tier else the
  order's, refunded cards left out), "+ N more cards on this order" when they
  don't fit (never a second page). `planPackingSlip` also answers the ink boxes
  (tests check nothing overlaps or leaves the page).
- **The link** (`token.ts`, server only): `GET /api/orders/<order number>/packing-slip?token=<t>[&size=4x6]`
  (`app/api/orders/[orderNumber]/packing-slip/route.ts`, public). `t` =
  HMAC-SHA256(`PACKING_SLIP_SECRET` else `SUPABASE_SERVICE_ROLE_KEY`,
  `packing-slip:v1:<ORDER NUMBER>`), 32 base64url characters, checked in
  constant time BEFORE any read: no token, a wrong one, another order's, or an
  unknown order are the same 404. `no-store`, `noindex`, `no-referrer`.
  `packingSlipPath` / `packingSlipUrl` (siteUrl) make it.
- **Emails** (`server.ts` `packingSlipForEmail(admin, { id?, orderNumber })`
  -> `{ html, htmlWithout, attachment }`, never throws; `email-html.ts`
  `slipEmailBlock`: "Print this and put it inside your package so we can check
  your cards in fast." and a "Print your packing slip" button):
  `sendWithSlip(send, payload, slip)` sends with `packing-slip-<order>.pdf`
  attached; when Resend refuses it, once more without the slip's PDF (the link
  stays), so the attachment never stops the email. Added (only added, every
  word kept) under the "send your cards" steps of: the webhook's restoration
  and prep confirmations (`fulfilPaidOrder`, self-ship and prepaid label;
  payment links that fulfil an unpaid order too), the admin's manual online
  order confirmation, `sendOrderConfirmationEmail` (Resend Confirmation,
  Regenerate label; not for a drop-off) and the extra inbound label email
  (`sendExtraLabelEmail`). Drop-offs never get one.
- **The customer's order page** (`/orders/[orderNumber]`, Awaiting Cards only):
  "Your Packing Slip" with the order's QR (inline SVG) and the signed link,
  letter and "Printing on a 4 × 6 label? Use this size".
- **Scanning it** (`components/intake/receive-and-print.tsx` `ReceiveAndPrint`,
  rules and words in `receive-print.ts`, pure): props `orderId`,
  `orderNumber`, `status`, `paymentStatus` (required), `paper?` (the label
  stock; else read from the settings), `onDone?(PrepareResponse)` (default
  `router.refresh()`), `size?` "lg" | "md", `tone?` "primary" | "secondary",
  `className?`. Awaiting Cards: "Cards arrived: receive and print bag label",
  ONE tap = `POST prepare-labels { confirmReceive: true }` (an unpaid order
  first ticks `UNPAID_CONFIRM`, then `allowUnpaid: true`), exactly the Receive
  button (status, bags, the customer's email), then the labels print in the
  same tap where the device allows it (`printRoute`: a computer opens the PDF
  in the tab the tap opened, or prints through QZ Tray; a phone tries the
  share sheet, else a Print button; the Katasymbol from its own button). In
  the shop (received ... delivered): "Print baggy label" (GET the plan; bag
  first with POST {} only when nothing needs asking; no status change, no
  email). A tier question or cards added later hand over to `PrintOrderLabels`.
  A scan alone never changes data. The scan landing shows it on top
  (`receiveActionMode`: any Awaiting Cards code; "Print baggy label" for an
  order code of a received / in progress order), "Move all" then outlined.
- **Tests**: `tests/intake/packing-slip.test.ts` (token, lines, layout on both
  sizes, PDF, email block, the send's fallback, the button's rules),
  `packing-slip-emails.test.ts` (the webhook's confirmations, Resend
  Confirmation, the extra label email, a refused attachment), e2e
  `node tests/intake/e2e/packing-slip.mjs` (`slip-*`: the customer page and
  PDF, the emails, the printed QR decoded and opened, one tap receives and
  prints, "Print baggy label", an unpaid order at 390 px).

## Tests

`node scripts/test-intake.mjs [filter]` bundles `tests/intake/*.test.ts` with
esbuild (the `@/` alias resolved, `server-only` stubbed) and runs them with
node:test; no Next.js and no database. `services.test.ts` runs the services
end to end against the in-memory Supabase + Resend stand-in
(`tests/intake/harness/mock-supabase.mjs`, loaded at run time); the runner
picks its port and sets `RESEND_BASE_URL` / `RESEND_API_KEY` for it.

## Admin search (lib/admin-search)

Owner, Nov 28 2026: "every show dropoff once inputted as an order should be
searchable just like any other order". Used by the dashboard search
(`/admin?q=`), the Scan page search (`searchCards`), and (drop-off number and
phone only) the Receiving and Support searches.

- `parse.ts` (pure): `parseAdminSearch(raw)` -> `{ text, words, orderNumber
  ("CD-2580" from CD-2580 / cd2580 / 2580 / #2580), dropoffNumber (1005 from
  1005 / #1005 / drop-off 1005), phoneDigits (7-15 digits, formatting
  ignored, a US leading 1 dropped), code (Card ID or Bag ID: the dashboard
  opens its order), cardNumber }`; `literalPattern` (`***=`), `phonePattern`
  (digits with `[^0-9]*` between).
- `fuzzy.ts` (pure): `closeMatchScore(query, text)` (every word, each
  exact / prefix / inside / a typo by `osaDistance` within `allowedEdits` /
  the same consonants by `skeleton`), `rankCloseMatches`, `looseWordPattern`.
- `search.ts` (server): `searchOrders(admin, plan, columns, { parts?, limit? })`
  (one plain filter per part, never `.or()`, pages with `fetchAll`; no
  status / payment / inbound method / source filter), `codeOrderId`,
  `dropoffNumbers`, `loadOrderRows`, `closeMatches(admin, query, exclude)`:
  candidates from `admin_search_close_matches()` (pg_trgm word similarity,
  `supabase/migrations/20261128_admin_search.sql`, not applied by agents),
  before that migration from `looseWordPattern`; each candidate checked by
  `rankCloseMatches`. The dashboard lists them under "Close matches" when the
  exact search finds 25 orders or fewer.
- Tests: `tests/intake/admin-search.test.ts`; the Scan search in
  `tracking-services.test.ts` and `scan-flow.test.ts`.

## Who did it (order_events.created_by, Dec 2 2026)

Owner, Dec 2 2026: "also make it so like for when people are updating cards
logging them etc.. like any touchable information it says which admin did
this". Column `order_events.created_by text` (nullable;
`supabase/migrations/20261202_order_events_created_by.sql`, already applied
to production).

- `lib/admin-actor.ts` (server): `adminActor(): Promise<string | null>` is the
  signed-in admin's username (support: their name, else email; accountant:
  email; an admin in "View as Support": still their username); null when no
  one is signed in. Uses the per-request cached `getAdminSession()`, so call
  it as often as needed. Constants `ACTOR_SYSTEM = "system"` (jobs, webhooks,
  carrier scans may use a more specific name such as "USPS scan" or the cron
  name) and `ACTOR_CUSTOMER = "customer"` (customer pages and APIs), the
  same values as `SYSTEM_ACTOR` / `CUSTOMER_ACTOR` in the pure
  `lib/event-by.ts` (with `withBy(text, by)`). Also:
  `actorText(by)` (the name for a line's text, "admin" when unknown),
  `logStaffEvent(admin, { orderId, eventType, description, by, metadata? })`
  (a staff-only line with `created_by`; logs and never throws), and
  `photoChange(before, after)` ("+2", "−1", "+1/−1", "" when the same set).
- Every `order_events` insert sets `created_by`. Admin routes
  (`app/api/admin/**`) pass `await adminActor()` (or the session's
  username); lib helpers that insert events for an admin route take the name
  as a parameter (`by`), and jobs/webhooks pass `ACTOR_SYSTEM`.
- Changes that wrote no history line before now write a staff-only line
  (`is_customer_visible: false`) whose description names the admin. The
  wording is in `app/api/admin/_lib/history.ts` (pure): `card_edited`
  ("Card 'Charizard' edited by gswizz: name (now 'X'), value ($50.00 →
  $80.00), photos (+1)", metadata `{ card_id, changes: { field: { from, to } } }`),
  `card_added` (order page Add card), `customer_info_edited`,
  `completion_notes_saved` (edits after the first save, which is the
  `completion_notes_held` line), `restoration_photos_updated`,
  `payment_method_changed` ("Paid via changed by gswizz: Cash → Venmo"),
  `inbound_tracking_set`, `pregrade_flagged`, `pregrade_edited`; the order
  edit's `order_edited` line names the admin and lists cards added, removed,
  renamed, notes and due date. A change that changes nothing writes nothing.
- Descriptions other code reads stay word for word, with only `created_by`
  added: the dashboard's `Status updated to: ...`, `Marked Delivered...`,
  `Drop-off order created...` (backlog) and `cards_added` / `tier_upgraded`
  amounts (`20261023_dashboard_metrics.sql`), `Stage: <stage> [card:<id>]`
  (SMS trigger), "Cards Received" (admin queues), and `label_regenerated`
  ("by admin": claim documents print it). Customer-visible lines never name
  the admin in their text.
- The admin order page and the support order page Activity lists show
  "· by <name>" when `created_by` is set. Customer pages (`app/orders/**`,
  `app/account/**`) select explicit columns and never show `created_by`.
- Tests: `tests/intake/admin-attribution-routes.test.ts` signs an admin in
  through the real session lookup (cookies() answered via Next.js's request
  storage) and runs the routes against the mock Supabase.
