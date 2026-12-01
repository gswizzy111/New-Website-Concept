/**
 * Scan-anywhere card tracking with serial-numbered SLOTS (owner's model, Nov
 * 24 2026): cards carry no sticker and are never scanned. Every physical
 * holder (each clamp, each heat press spot, each humidor spot ...) is a slot
 * with a QR label: CLAMP 07 = LOC-CLAMP-07. Staff scan a slot, then pick the
 * card(s) (from a bag QR or a search) to put in it; scanning a full slot
 * shows its card(s) to move on, finish (Done) or take out. Bags wait on
 * due-date shelf slots (LOC-SHELF-YYYYMMDD) until a card comes out, then in
 * the Open bags box (LOC-OPEN-BAGS, A-Z by last name); a finished bag goes in
 * the Ready to ship bin (LOC-SHIP). A done card goes back in its bag (no
 * place). LOC-DONE is still a place for anyone scanning cards to it.
 *
 * Pure types (safe in client components and tests). Server code:
 * lib/intake/tracking/*.ts; routes: app/api/admin/track/**.
 *
 * Stage values: `stage` fields hold the STORED stage name
 * (lib/restoration-stages.ts STAGES, e.g. "Book"); `stageLabel` is what staff
 * read ("Drying", "Not started", "Done"). In card_moves, stage_before /
 * stage_after hold a stored stage name, "done" for a finished card, or null
 * for a card not started.
 */
import type { CodeKind } from "@/lib/intake/codes";
import type { OrderAutoComplete } from "@/lib/intake/order-autocomplete";
import type { OrderStart } from "@/lib/intake/order-start";

/** What a place is: a slot of a work station, a due-date shelf slot, the Done place, Shipping, anything else. */
export type LocationKind = "station" | "shelf" | "done" | "shipping" | "other";
export const LOCATION_KINDS: readonly LocationKind[] = ["station", "shelf", "done", "shipping", "other"];

/** Why a card_moves row was written. */
export type MoveAction = "assign" | "move" | "release" | "done" | "receive" | "ship_check";

/**
 * A kind of work station whose slots are numbered: "clamp" -> CLAMP 01..N.
 * The list is STATION_TYPES in lib/intake/tracking/stations.ts.
 */
export type StationType = {
  key: string;                    // "clamp", "heat-press" (slot codes LOC-CLAMP-07, LOC-HEAT-PRESS-03)
  name: string;                   // "Clamp", "Heat Press" (slot names "CLAMP 07")
  stage: string;                  // the STAGES step a card gets in one of its slots
  defaultCapacity: number | null; // cards per slot: 1 for every type (owner, Nov 26 2026: one card per holder)
};

/** A `locations` row as stored. */
export type LocationRow = {
  id: string;
  code: string;               // LOC-CLAMP-07, LOC-SHELF-20261207, LOC-DONE (unique, never changes: labels are printed)
  name: string;               // "CLAMP 07", "DUE MON DEC 7", "Done"
  kind: LocationKind;
  station: string | null;     // station type key for a slot ("clamp")
  serial: number | null;      // the slot's number (7)
  capacity: number | null;    // cards it holds, as stored (null = no limit); a one-card holder holds 1 whatever this says (places.ts placeCapacity)
  stage: string | null;       // a STAGES name for a slot, else null
  due_date: string | null;    // "YYYY-MM-DD" for a shelf slot
  sort: number;
  active: boolean;
  created_at: string;
  created_by: string | null;
};

/** A `card_moves` row as stored (insert-only). */
export type CardMoveRow = {
  id: string;
  card_id: string;
  order_id: string | null;
  bag_id: string | null;
  from_location_id: string | null;
  to_location_id: string | null;
  stage_before: string | null;
  stage_after: string | null;
  action: MoveAction;
  by: string | null;
  session_id: string | null;
  /** The scanner that made the move (20261201_scanners.sql); missing before that update. */
  scanner_id?: string | null;
  created_at: string;
};

/** A place in short (where a card or bag is). */
export type LocationRef = {
  id: string;
  code: string;
  name: string;                // "CLAMP 07"
  kind: LocationKind;
  station: string | null;
  serial: number | null;
  stage: string | null;
};

/**
 * A card taken out of a work-station slot because its step was changed by
 * hand to another step (lib/intake/tracking/step-slot.ts): it is out, in
 * hand (no place). `from`: the slot it left; `stage`: its step now (stored name).
 */
export type StepRelease = { cardId: string; code: string | null; from: LocationRef; stage: string };

/** A place as the pages show it. */
export type TrackLocation = {
  id: string;
  code: string;
  name: string;
  kind: LocationKind;
  station: string | null;
  /** "Clamp" (the station type's name); null when not a slot. */
  stationName: string | null;
  serial: number | null;
  /**
   * Cards it holds (null = no limit), the owner's rule applied (places.ts
   * placeCapacity): 1 for every station slot and every other place but a
   * desk or the Open bags box, whatever is stored; else as stored.
   */
  capacity: number | null;
  stage: string | null;
  /** "Drying" for the stored "Book"; null when not a slot. */
  stageLabel: string | null;
  dueDate: string | null;
  sort: number;
  active: boolean;
  createdAt: string;
  createdBy: string | null;
  /** What the place's QR label encodes: qrUrl(code), "HTTPS://THECARDDOC1.COM/Q/LOC-CLAMP-07". */
  qrUrl: string;
};

/** A place with what's in it now (GET /api/admin/track/locations). */
export type TrackLocationWithCount = TrackLocation & {
  cardCount: number;
  /** Bags whose location is this place (shelf slots). */
  bagCount: number;
  /** Room for another card (capacity null = always). */
  free: boolean;
  /**
   * Card IDs of the cards in it (at most 5), for a one-card holder with a
   * card in it (places.ts holdsOneCard): the holder picker shows it as full,
   * "Has CD-2549-03". Left out for other places.
   */
  cardCodes?: string[];
};

/** One card as the Scan page shows it. */
export type TrackCardSummary = {
  id: string;
  code: string | null;             // Card ID, CD-2549-03
  name: string | null;
  set: string | null;
  year: string | null;
  number: string | null;
  tier: string | null;             // effective tier key
  tierName: string;
  customer: string | null;
  orderNumber: string;
  orderId: string;
  bagId: string | null;
  bagCode: string | null;
  dueDate: string | null;          // the bag's due date
  stage: string | null;            // stored stage name this round (null = not started or done)
  stageLabel: string;              // "Not started", "Humidor", "Drying", "Done"
  round: number;
  done: boolean;
  refunded: boolean;
  /**
   * DO NOT WORK / DNG (its tier is 'dng', lib/intake/no-work.ts): not worked
   * on, like a refunded card (no step, no Done, no holder or desk; stageLabel
   * "DO NOT WORK"), and it goes back to the customer as is. Optional: older
   * answers have none (read it as false).
   */
  dng?: boolean;
  awaiting: boolean;               // flagged awaiting arrival
  received: boolean;               // arrived through Receiving (received_at or a bag) and not awaiting
  /** The slot or place the card is in now (null = not in a slot: in its bag). */
  location: LocationRef | null;
  locatedAt: string | null;
  /** Where the card's bag is (Open bags box, its due-date shelf, Ready to ship); null when not recorded. */
  bagLocation?: LocationRef | null;
  photoUrl: string | null;         // first receiving photo, else customer photo, else catalog image
  /**
   * The card's photos as the Scan page shows them under each card: its
   * receiving photos, then the customer's (web addresses only, at most
   * MAX_CARD_PHOTOS); the card catalog's picture ("reference") only when it
   * has neither. Empty: no photo yet. Optional: answers from before it was
   * added have none (lib/intake/tracking/summaries.ts cardPhotos).
   */
  photos?: TrackCardPhoto[];
  photosUrl: string;               // /admin/receiving/<orderId>/photos[?bag=<bagId>]
  cardUrl: string;                 // /admin/receiving/card/<cardId>
  /*
   * The card's notes, as the Scan page shows them next to its photos (owner,
   * Nov 26 2026). Optional: only the Scan page's reads (GET resolve, GET
   * search) add them, and older answers have none; null = read, nothing
   * written (lib/intake/tracking/summaries.ts cardNotes).
   */
  /** "1st Edition" (cards.variation). */
  variation?: string | null;
  /** The customer's note on this card (cards.notes). */
  notes?: string | null;
  /** The card's known defects (cards.known_defects). */
  knownDefects?: string | null;
  /** The order's notes from the customer (orders.customer_notes). */
  customerNotes?: string | null;
  /** The staff's own notes on the order (orders.internal_notes; never orders.admin_notes, the completion notes the customer gets). */
  staffNotes?: string | null;
  /*
   * Pre-grades (owner, Dec 1 2026: "when I pull up the scan page and scan on
   * an order I need to be able to see if it needs a pregrade"). Optional:
   * only the Scan page's reads (GET resolve, GET search) add them, older
   * answers have none (lib/intake/tracking/pregrade.ts).
   */
  /** This card's pre-grade: needed (paid for, not done) or done (with its result); null: none. */
  pregrade?: TrackCardPregrade | null;
  /** The card's order's pre-grades (the same on every card of the order); null: the order has none. */
  orderPregrade?: TrackOrderPregrade | null;
};

/**
 * A card's pre-grade (lib/intake/tracking/pregrade.ts cardPregrade): "needed"
 * = paid for (cards.pregrade_selected) and not submitted yet; "done" =
 * submitted (cards.pregrade_submitted_at), `result` the estimated grade given.
 */
export type TrackCardPregrade = { status: "needed" | "done"; result: string | null };

/**
 * An order's pre-grades (lib/intake/tracking/pregrade.ts orderPregrade, as
 * lib/pregrade.ts pregradeCount counts them): `owed` paid for (or flagged,
 * whichever is more), `marked` cards flagged, `done` of those submitted.
 * `owed` above `marked`: an older order with only the count ("This order
 * paid for N pre-grades: check which cards.").
 */
export type TrackOrderPregrade = { owed: number; marked: number; done: number };

/** An image address, with resized copies when there are some (lib/thumbnail.ts productImage). */
export type TrackImage = { src: string; srcSet?: string };

/** One of a card's photos, image addresses made on the server (lib/thumbnail.ts reads a server-only setting). */
export type TrackCardPhoto = {
  /** The photo as stored (the viewer's "Original" link). */
  url: string;
  /** receiving: taken at Receiving; customer: the customer's own; reference: the catalog's picture, not the customer's card. */
  kind: "receiving" | "customer" | "reference";
  /** The thumbnail under the card (a small resized copy on Netlify, the original elsewhere). */
  tile: TrackImage;
  /** The full-screen viewer's image. */
  full: TrackImage;
};

/** One tier bag with its cards and their slots. */
export type TrackBagSummary = {
  id: string;
  code: string;                    // Bag ID, CD-2549-P
  tier: string;
  tierName: string;
  orderId: string;
  orderNumber: string;
  customer: string | null;
  dueDate: string | null;
  cardCount: number;               // cards worked on (a DO NOT WORK bag: its DNG cards)
  doneCount: number;
  complete: boolean;
  /** A DO NOT WORK / DNG bag (tier 'dng'): no work, no due date, never complete. Optional (older answers). */
  dng?: boolean;
  /** Where the bag itself is (a due-date shelf slot), if recorded. */
  location: LocationRef | null;
  locatedAt: string | null;
  photosUrl: string;
  cards: TrackCardSummary[];       // every card in the bag (refunded last), by card number
};

/** One order with its bags and cards. */
export type TrackOrderSummary = {
  id: string;
  orderNumber: string;
  customer: string | null;
  status: string;
  /** orders.payment_status (pending, paid, refunded, failed); optional: older answers have none. */
  paymentStatus?: string | null;
  bags: TrackBagSummary[];         // fastest tier first, then batch
  /** Cards in no bag (not received yet, or awaiting arrival). */
  looseCards: TrackCardSummary[];
  photosUrl: string;
};

/** A scanned slot or place with what's in it. */
export type TrackSlotSummary = TrackLocation & {
  cardCount: number;
  free: boolean;
  overCapacity: boolean;
  /** The cards in it (at most 200, most recently placed first). */
  cards: TrackCardSummary[];
  /** Bags placed here (shelf slots), without their cards. */
  bags: Omit<TrackBagSummary, "cards">[];
  /**
   * The switched-on desks (LOC-DESK first, then by sort and name), for the
   * Scan page's "Move to my desk" (holder view). Empty: there is no desk
   * yet. Optional: answers from before it was added, and a failed desk read
   * (the place still shows), have none (lib/intake/tracking/desk.ts
   * loadDeskRefs).
   */
  desks?: TrackDeskRef[];
};

/** A desk cards can go to ("Move to my desk"): LOC-DESK, LOC-DESK-GAVIN. */
export type TrackDeskRef = { id: string; code: string; name: string };

/**
 * GET /api/admin/track/resolve?code= (200): a slot/place -> the slot and its
 * cards; a bag or order -> every card of it with its slot (in the bag or
 * not, done, refunded and not arrived included); a Card ID (typed) -> the
 * card, and its order (every bag and card, as an order code answers: the
 * Scan page lists the card's bag with it). 400 { error } not a code, 404
 * { error } nothing has it.
 */
export type ResolveResponse =
  | { kind: "location"; code: string; location: TrackSlotSummary }
  | { kind: "bag"; code: string; bag: TrackBagSummary }
  | { kind: "order"; code: string; order: TrackOrderSummary }
  /** `order`: optional, older answers have none. */
  | { kind: "card"; code: string; card: TrackCardSummary; order?: TrackOrderSummary };

/**
 * GET /api/admin/track/search?q= (2+ characters): cards by Card ID, Bag ID,
 * card name (any word order), set or number, customer name, order number,
 * show drop-off number or phone. `close`: when fewer than 5 cards are found,
 * cards spelled a little differently ("vaporeon" finds "Vaperon Gold Star");
 * older answers have none.
 */
export type SearchResponse = { query: string; cards: TrackCardSummary[]; truncated: boolean; close?: TrackCardSummary[] };

/** POST /api/admin/track/assign: put cards in a slot (or any place). */
export type AssignRequest = {
  locationCode: string;            // LOC-CLAMP-07 or its scanned QR link
  cardIds: string[];               // 1 to 200 card ids
  /**
   * Add even when the place is full ("Add anyway"): only a desk with a limit
   * set. Never a one-card holder (every slot, every other place but a desk):
   * it answers 409 HolderFull whatever force says.
   */
  force?: boolean;
  /**
   * Only cards still with their bag go in (the Scan page, a card picked while
   * in its bag): one someone put in a holder or on a desk meanwhile is
   * refused, "Not in its bag any more (now in CLAMP 03)." (none left: 409).
   */
  fromBag?: boolean;
  sessionId?: string;
  /**
   * The handheld scanner whose prefix the Scan page took off the scan
   * (lib/intake/scanners.ts). The server checks it again: one that belongs to
   * another login or is switched off is 409 { error }; else it is stored on
   * the card_moves rows (scanner_id). Same on move, release and done.
   */
  scannerId?: string | null;
};

/** POST /api/admin/track/move: move the cards in one slot to another. */
export type MoveRequest = {
  fromCode: string;                // the full slot that was scanned
  toCode: string;                  // the slot they go to
  /** Only these cards (they must be in the from-slot); default every card in it. */
  cardIds?: string[];
  /** As AssignRequest.force: a desk with a limit set only; a one-card holder never takes a second card. */
  force?: boolean;
  sessionId?: string;
  scannerId?: string | null;
};

/** POST /api/admin/track/release: take cards out of their slot (no place). */
export type ReleaseRequest = {
  cardIds: string[];
  /**
   * The holder the cards were shown in (the Scan page's holder view): only
   * cards still in it are taken out; the others come back refused, "Not in
   * CLAMP 07 any more (now in HEAT PRESS 01)." (none in it: 409). Left out:
   * wherever they are. May be a switched-off place.
   */
  fromCode?: string;
  sessionId?: string;
  scannerId?: string | null;
};

/** POST /api/admin/track/done: mark cards done; they leave their slot and go back in their bag (no place). */
export type DoneRequest = {
  cardIds: string[];
  /** As ReleaseRequest.fromCode: only cards still in this holder are marked done. */
  fromCode?: string;
  /** As AssignRequest.fromBag: only cards still with their bag are marked done (not with fromCode). */
  fromBag?: boolean;
  sessionId?: string;
  scannerId?: string | null;
};

/** One card's outcome. */
export type TrackCardResult = {
  cardId: string;
  code: string | null;
  name: string | null;
  ok: boolean;
  /** Its place or step changed (false: already there, or refused). */
  changed: boolean;
  /** Its step now, when it is at the slot's step (stored name). */
  stage?: string;
  stageLabel?: string;
  /** A short sentence for staff ("In CLAMP 07. Step: Clamp Work."). */
  message: string;
};

/** assign / move / release / done (200). */
export type TrackActionResponse = {
  /** Where the cards went (null for release). */
  location: LocationRef | null;
  results: TrackCardResult[];
  /** One line for the whole request ("2 cards in CLAMP 07. Step: Clamp Work."). */
  message: string;
  /** Cards whose place or step changed. */
  changed: number;
  /** Orders whose customer got the (one) step email. */
  emailedOrders: string[];
  /** Bags that became complete (done). */
  bagsCompleted: string[];
  /** Slots that are empty now because of this request. */
  freed: LocationRef[];
  /**
   * Cards were marked done: the order auto-complete check for each of their
   * orders (lib/intake/order-autocomplete.ts). `completed` = this request
   * made the order Completed and `emailed` = the customer got the usual
   * email; show `message` when set.
   */
  orderCompletions?: OrderAutoComplete[];
  /**
   * Cards went into a desk, holder or other card place: their orders that
   * were still Cards Received (lib/intake/order-start.ts). `started` = this
   * request made the order In Progress (the status button's event and email);
   * show `message` when set ("CD-2549 is now In Progress.", or why it
   * couldn't be: the move is saved either way).
   */
  orderStarts?: OrderStart[];
  /**
   * The bags of the cards this request changed, and where each is now
   * (lib/intake/tracking/bag-home.ts words them; `message` already ends
   * with those words: "Put it back in REYES's bag: Open bags box, under R.").
   */
  bags?: TrackBagPlace[];
};

/** A bag a request touched, and where it is now. */
export type TrackBagPlace = {
  id: string;
  /** Bag ID, CD-2549-P. */
  code: string;
  customer: string | null;
  /** The Open bags box divider: the customer's last name's first letter ("R"), "#" without one (lib/intake/filing-letter.ts). */
  letter: string;
  /** Where the bag is now (null: not recorded). */
  location: LocationRef | null;
  /** This request filed the bag in the Open bags box: a card of it came out to a desk or holder. */
  opened: boolean;
  /** Cards of this bag that this request marked done or put back in it. */
  returned: number;
  /** Every non-refunded card of the bag is done and back in it (none left in a holder, on a desk or the Done shelf). */
  finished: boolean;
  doneCount: number;
  /** Non-refunded cards. */
  cardCount: number;
  /** The bag's tier as staff call it ("Platinum"): one customer's bags are told apart by it and the Bag ID. */
  tierName?: string;
  /** Card IDs of the cards this request put back in it ("CD-2549-07"), when known. */
  returnedCodes?: string[];
  /**
   * How many tier bags the bag's order has, when known: 2 or more (one
   * customer's Platinum and Gold bags) and the put-back sentence names this
   * bag by tier and Bag ID ("Put it back in REYES's Platinum bag CD-2549-P:
   * Open bags box, under R.").
   */
  orderBagCount?: number;
};

/** POST /api/admin/track/bag-ready { bagId }: the finished bag is in the Ready to ship bin (LOC-SHIP). */
export type BagReadyResponse = { bag: TrackBagPlace; changed: boolean; message: string };

/**
 * assign / move 409 when a DESK with a limit set (Places) would hold more
 * than it (send again with force: true to add anyway: "Add anyway?"). A
 * one-card holder answers HolderFull instead, never this.
 */
export type CapacityConflict = {
  error: string;
  overCapacity: true;
  capacity: number;
  /** What's in the slot now. */
  occupants: TrackCardSummary[];
};

/**
 * assign / move 409 when a one-card holder (every station slot, and every
 * other place but a desk or the Open bags box: places.ts holdsOneCard; owner,
 * Nov 26 2026) can't take the cards. A hard limit: `force` never bypasses it
 * and there is no "Add anyway". `error` says what to do:
 *   - it has a card: "CLAMP 07 already has a card (CD-2549-03 · Charizard).
 *     Take it out first, or pick another holder."
 *   - several cards at once: "CLAMP 07 holds one card. Pick one card to put here."
 */
export type HolderFull = {
  error: string;
  holderFull: true;
  /** The holder ("CLAMP 07"). */
  holder: { code: string; name: string };
  /** What's in it now (empty when it is empty and the request brought several cards). */
  occupants: TrackCardSummary[];
};

/** One move as history shows it (newest first). */
export type TrackMove = {
  id: string;
  at: string;
  by: string | null;
  action: MoveAction;
  cardId: string;
  cardCode: string | null;
  cardName: string | null;
  bagId: string | null;
  from: LocationRef | null;
  to: LocationRef | null;
  stageBefore: string | null;
  stageAfter: string | null;
  stageBeforeLabel: string | null;  // "Not started" for null, "Done" for "done"
  stageAfterLabel: string | null;
};

/** GET /api/admin/track/history?code= (bag, order, slot or Card ID; last 50 moves). */
export type HistoryResponse = { kind: CodeKind; code: string; moves: TrackMove[] };

/**
 * refunded > not_done > in_slot (done but still out of its bag: in a holder,
 * on a desk, on the old Done shelf, any other place; isBackInBag) > ok. A
 * refunded card is "refunded" once it is back in its bag (it goes back as it
 * is) and "in_slot" while it is still out of it (shipCheckStatus in
 * lib/intake/tracking/summaries.ts); ShipCheckCard.refunded marks it either way.
 */
export type ShipCheckStatus = "ok" | "not_done" | "in_slot" | "refunded" | "dng";

export type ShipCheckCard = {
  id: string;
  code: string | null;
  name: string | null;
  bagId: string | null;
  bagCode: string | null;
  done: boolean;
  /** Where it is (a slot, a desk or LOC-DONE: "still in CLAMP 07"; nowhere (in its bag), a shelf, the Open bags box or Shipping are fine). */
  location: LocationRef | null;
  /** When it was last placed anywhere (located_at). */
  lastSeen: string | null;
  status: ShipCheckStatus;
  /**
   * The card was refunded (its whole price went back): not worked on, but it
   * still goes back in its bag. Its status is "refunded" in the bag and
   * "in_slot" while it is still out. Absent: read `status === "refunded"`.
   */
  refunded?: boolean;
  /**
   * DO NOT WORK / DNG: not worked on, it goes back to the customer as is.
   * Its status is "dng" in its bag and "in_slot" while it is still out (a
   * card switched to DNG while it sat in a holder). Absent: false.
   */
  dng?: boolean;
};

/** GET /api/admin/track/ship-check?code=<bag|order code> (a Card ID checks its bag). */
export type ShipCheckResponse = {
  scope: "order" | "bag";
  order: { id: string; orderNumber: string; customer: string | null; status: string };
  bags: { id: string; code: string; tier: string; tierName: string; cardCount: number; doneCount: number; location: LocationRef | null; ok: boolean }[];
  cards: ShipCheckCard[];
  counts: { ok: number; notDone: number; inSlot: number; refunded: number; dng?: number };
  /** Every non-refunded card is done and back in its bag (and there is at least one), and every refunded card is back in its bag too. */
  ready: boolean;
};

/** GET /api/admin/track/locations (?all=1 includes switched-off places; ?station=clamp only that type's slots). */
export type LocationsResponse = { locations: TrackLocationWithCount[]; stations: StationType[] };

/**
 * POST /api/admin/track/locations, either:
 *   { station, count, startAt? }  numbered slots: CLAMP 01..N (startAt default: after the highest number in use)
 *   { name, kind, dueDate? }      one other place (kind 'shelf' needs dueDate: that day's slot)
 */
export type CreateSlotsRequest = { station: string; count: number; startAt?: number };
export type CreateLocationRequest = { name: string; kind: Exclude<LocationKind, "station">; dueDate?: string | null };
/** 201 for slots: the slots made, and the codes that already existed (left as they are). */
export type CreateSlotsResponse = { created: TrackLocation[]; skipped: string[] };

/** PATCH /api/admin/track/locations. The code and number never change. */
export type UpdateLocationRequest = { id: string; name?: string; active?: boolean; capacity?: number | null; sort?: number };

/** POST (one place) / PATCH /api/admin/track/locations (200/201). */
export type LocationResponse = { location: TrackLocation };
