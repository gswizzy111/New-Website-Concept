"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { getCardPriceCents } from "@/lib/restoration-tiers";
import type { RestorationTier, RestorationTierId } from "@/lib/restoration-tiers";
import { CardPicker, pickCaption } from "@/components/admin/card-picker";
import { catalogFormFields, type CatalogCard } from "@/lib/card-catalog";
import { MAX_CARD_PHOTOS } from "@/lib/site-config";
import { uploadPhotos } from "../[id]/upload-photos";
import type { DropoffPrefill } from "@/lib/show-dropoff-prefill";
import { ShowDropoffStarter } from "./show-dropoff-starter";
import { SMS_MANUAL_CONSENT_TEXT } from "@/lib/sms/consent-text";
import { DNG_TIER, DNG_TIER_NAME, isDngTier } from "@/lib/intake/codes";
import { DNG_OPTION_CLASSES, dngSelectClasses } from "@/lib/staff-tiers";
import { dollarsToCents, manualFormCardCents, manualFormPriceCents } from "@/lib/manual-order-pricing";

/** The most a card's typed price can be ($100,000), as /api/admin/orders takes it */
const MAX_CARD_PRICE_CENTS = 10_000_000;

/** Today's date in New York (the business's day), as YYYY-MM-DD for the date picker. */
function newYorkToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/**
 * A card's service: a restoration tier, "custom" (the custom price), "prep"
 * (PSA Prep at PSA Prep's price, saved as tier 'prep': its own Prep bag and
 * label, never the order's restoration tier), "dng" (DO NOT WORK / DNG: a
 * card that isn't worked on, $0, its own bag; set card by card, never the
 * order's tier) or "" (the order's).
 */
type TierOrCustom = RestorationTierId | "custom" | "prep" | typeof DNG_TIER | "";
type CardRow = {
  id: string;
  name: string;
  tier: TierOrCustom;
  // Filled in when the card is picked from the card catalog
  card_set?: string;
  card_year?: string;
  card_number?: string;
  catalog?: { id: string; imageUrl: string | null; caption: string };
  // Photos of the customer's card, uploaded as soon as they are picked
  photos?: string[];
  // The price the admin typed for this card, over its service's (absent: its service's price)
  price?: string;
};

function emptyCard(defaultTier: TierOrCustom): CardRow {
  return { id: crypto.randomUUID(), name: "", tier: defaultTier };
}

/** A tier option's own colours (the select turns white on red when a card is DO NOT WORK / DNG) */
const PLAIN_OPTION = "bg-white text-foreground font-normal normal-case tracking-normal";

function fmt(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

const US_STATES = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA",
  "KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ",
  "NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT",
  "VA","WA","WV","WI","WY","DC",
];

// ─── CSV helpers ──────────────────────────────────────────────────────────────

function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') { inQuotes = !inQuotes; }
    else if (ch === "," && !inQuotes) { result.push(current.trim()); current = ""; }
    else { current += ch; }
  }
  result.push(current.trim());
  return result;
}

const TIER_NAME_MAP: Record<string, TierOrCustom> = {
  prep: "prep",
  "psa prep": "prep",
  regular: "regular",
  expedited: "expedited",
  premium: "premium",
  "ultra premium": "ultra_premium",
  ultra_premium: "ultra_premium",
  ultrapremium: "ultra_premium",
  elite: "elite",
  diamond: "elite",
  "fast pass": "fast_pass",
  fast_pass: "fast_pass",
  fastpass: "fast_pass",
  dng: DNG_TIER,
  "do not work": DNG_TIER,
  "do not work/dng": DNG_TIER,
  "do not work / dng": DNG_TIER,
};

function mapTierString(raw: string): TierOrCustom {
  return TIER_NAME_MAP[raw.toLowerCase().trim()] ?? "";
}

function parseCSV(text: string, defaultTier: TierOrCustom): CardRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];

  const headers = parseCSVLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z ]/g, "").trim());
  const nameIdx = headers.findIndex((h) => h === "card name" || h === "name" || h === "card");
  if (nameIdx === -1) return [];

  const tierIdx = headers.findIndex((h) => h === "tier" || h === "service" || h === "service level" || h === "level");

  const rows: CardRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVLine(lines[i]);
    const rawName = cols[nameIdx] ?? "";
    const name = rawName.replace(/^["']|["']$/g, "").trim();
    if (!name) continue;

    let tier: TierOrCustom = defaultTier;
    if (tierIdx >= 0 && cols[tierIdx]) {
      const parsed = mapTierString(cols[tierIdx]);
      if (parsed) tier = parsed;
    }

    rows.push({ id: crypto.randomUUID(), name, tier });
  }
  return rows;
}

// ─── Muse prompt ──────────────────────────────────────────────────────────────

const MUSE_PROMPT = `I'm going to send you a photo of trading cards laid out on a flat surface. Please identify every card in the photo, reading them left to right, top to bottom — the same way you'd read a page.

For each card, record the full card name including the Pokémon or player name, set name, and card number if you can read it (for example: "Charizard Base Set Holo #4", "1986 Fleer Michael Jordan #57", "Pikachu 1st Edition Base Set #58").

Output the result as a CSV spreadsheet with this exact header line:
Card Name,Tier

Leave the Tier column blank for every card — I'll fill that in manually.

Output ONLY the CSV — no explanation, no commentary, just the data starting with the header row. Example:

Card Name,Tier
Charizard Base Set Holo #4,
1986 Fleer Michael Jordan #57,
Pikachu 1st Edition Base Set #58,`;

// ─── Card price ───────────────────────────────────────────────────────────────

/**
 * A card row's price: its service's price until the admin types its own
 * (owner, Dec 11 2026: "I should also have the option in the site to change
 * the price manually even if I choose a tier with a corresponding price").
 * A typed price is marked, and Reset gives the card its service's price back.
 */
function CardPrice({ cardNumber, typed, serviceCents, priceCents, onChange }: {
  cardNumber: number;
  /** What the admin typed (undefined: the service's price) */
  typed: string | undefined;
  serviceCents: number;
  priceCents: number;
  onChange: (value: string | undefined) => void;
}) {
  const edited = typed !== undefined;
  const invalid = edited && (dollarsToCents(typed) === null || dollarsToCents(typed)! > MAX_CARD_PRICE_CENTS);
  const changed = edited && !invalid && priceCents !== serviceCents;
  const value = edited ? typed : serviceCents > 0 ? (serviceCents / 100).toFixed(2) : "";
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <div className="relative w-24">
        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
        <input
          aria-label={`Card ${cardNumber} price`}
          aria-invalid={invalid || undefined}
          title={changed ? `Typed price (this service is ${fmt(serviceCents)})` : "Type a price for this card"}
          className={`w-full h-8 rounded-lg border pl-5 pr-2 text-right text-xs font-semibold tabular-nums focus:outline-none transition-colors ${
            invalid
              ? "border-red-400 bg-red-50 text-red-700 focus:border-red-500"
              : changed
              ? "border-amber-400 bg-amber-50 text-amber-900 focus:border-amber-500"
              : "border-border bg-white text-primary focus:border-primary"
          }`}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.,$]/g, ""))}
          onBlur={() => {
            // Tidy a typed price ("20" → "20.00"); typing the service's own price is no change
            const cents = edited ? dollarsToCents(typed) : null;
            if (cents === null) return;
            onChange(cents === serviceCents ? undefined : (cents / 100).toFixed(2));
          }}
        />
      </div>
      {edited ? (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          className="w-10 text-[11px] font-semibold text-muted-foreground hover:text-primary"
          aria-label={`Card ${cardNumber}: back to ${fmt(serviceCents)}`}
        >
          Reset
        </button>
      ) : (
        <span className="w-10" aria-hidden="true" />
      )}
    </div>
  );
}

// ─── Card photos ──────────────────────────────────────────────────────────────

/** A card row's photos: thumbnails with a remove button, and a picker (camera or library on a phone). */
function CardPhotos({ cardNumber, photos, uploading, error, onAdd, onRemove }: {
  cardNumber: number;
  photos: string[];
  uploading: boolean;
  error: string;
  onAdd: (files: File[]) => void;
  onRemove: (index: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const full = photos.length >= MAX_CARD_PHOTOS;
  return (
    <div className="pl-8 flex flex-col gap-2">
      {photos.length > 0 && (
        <div className="flex flex-wrap gap-3 pt-2">
          {photos.map((url, j) => (
            <div key={`${j}:${url}`} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={`Card ${cardNumber} photo ${j + 1}`} className="w-14 h-14 object-cover rounded-lg border border-border bg-white" />
              {/* 44px to tap on a phone; the red dot sits on the corner */}
              <button
                type="button"
                onClick={() => onRemove(j)}
                aria-label={`Remove photo ${j + 1} of card ${cardNumber}`}
                className="absolute -top-2 -right-2 w-11 h-11 sm:w-6 sm:h-6 flex items-start justify-end"
              >
                <span aria-hidden className="w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center leading-none">×</span>
              </button>
            </div>
          ))}
        </div>
      )}
      <div>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) onAdd(files);
          }}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading || full}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-11 sm:min-h-0 rounded-lg border-2 border-dashed border-border text-xs font-semibold text-muted-foreground hover:border-primary hover:text-primary transition-colors cursor-pointer disabled:cursor-default disabled:opacity-60 disabled:hover:border-border disabled:hover:text-muted-foreground"
        >
          {uploading ? "Uploading…" : full ? `Max ${MAX_CARD_PHOTOS} photos` : "+ Add Photos"}
        </button>
      </div>
      {error && <p role="alert" className="text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export function ManualOrderForm({ tiers, prepCents, prefill = null }: { tiers: RestorationTier[]; prepCents: number; prefill?: DropoffPrefill | null }) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Order type
  const [orderType, setOrderType] = useState<"online" | "dropoff">("dropoff");
  // "Show Drop-off": the customer fills in the /show-dropoffs form themselves
  const [showMode, setShowMode] = useState(false);
  const [inboundMethod, setInboundMethod] = useState<"buy_label" | "self_ship">("buy_label");

  // Customer
  const [name, setName] = useState(prefill?.name ?? "");
  const [email, setEmail] = useState(prefill?.email ?? "");
  const [phone, setPhone] = useState(prefill?.phone ?? "");
  // Drop-offs: email the customer their confirmation and account invite
  const [sendConfirmation, setSendConfirmation] = useState(true);
  // Order-update texts: ticked by default once there's a phone; untick if they don't want them
  const [smsOptIn, setSmsOptIn] = useState(true);

  // Shipping address (online + buy_label only)
  const [street1, setStreet1] = useState("");
  const [street2, setStreet2] = useState("");
  const [city, setCity] = useState("");
  const [stateCode, setStateCode] = useState("");
  const [zip, setZip] = useState("");

  // Order details
  const [orderDate, setOrderDate] = useState(newYorkToday);
  const [defaultTier, setDefaultTier] = useState<TierOrCustom>(prefill?.defaultTier ?? "");
  // From a show drop-off with PSA Prep: Prep's per-card price, for its "Custom" cards
  const [customPricePerCard, setCustomPricePerCard] = useState(prefill?.customPriceCents ? (prefill.customPriceCents / 100).toFixed(2) : "");
  const [dueDate, setDueDate] = useState("");
  const [notes, setNotes] = useState(prefill?.notes ?? "");
  const [cards, setCards] = useState<CardRow[]>(() =>
    prefill?.cards.length
      ? prefill.cards.map((c) => ({ ...emptyCard(c.tier), name: c.name }))
      : [emptyCard(prefill?.defaultTier ?? "")]);
  // Card photos still uploading, and the last photo problem, per card row
  const [photoUploads, setPhotoUploads] = useState<Record<string, number>>({});
  const [photoErrors, setPhotoErrors] = useState<Record<string, string>>({});
  const uploadingPhotos = Object.values(photoUploads).some((n) => n > 0);

  // Spreadsheet import
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showImport, setShowImport] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{ count: number } | null>(null);
  const [museCopied, setMuseCopied] = useState(false);

  function addCard() { setCards((p) => [...p, emptyCard(defaultTier)]); }
  function removeCard(id: string) { setCards((p) => p.filter((c) => c.id !== id)); }
  function updateCardName(id: string, value: string) {
    setCards((p) => p.map((c) => c.id === id ? { ...c, name: value } : c));
  }
  function pickCatalogCard(id: string, card: CatalogCard) {
    const f = catalogFormFields(card);
    setCards((p) => p.map((c) => c.id === id ? {
      ...c,
      name: f.card_name,
      card_set: f.card_set,
      card_year: f.card_year,
      card_number: f.card_number,
      catalog: { id: f.catalog_card_id, imageUrl: f.catalog_image_url, caption: pickCaption(card) },
    } : c));
  }
  function clearCatalogCard(id: string) {
    setCards((p) => p.map((c) => c.id === id ? { id: c.id, name: c.name, tier: c.tier, photos: c.photos, price: c.price } : c));
  }

  function setPhotoError(id: string, message: string) {
    setPhotoErrors((p) => ({ ...p, [id]: message }));
  }
  /** Upload photos picked for a card row and add them to it (up to MAX_CARD_PHOTOS per card). */
  async function addCardPhotos(id: string, files: File[]) {
    const room = MAX_CARD_PHOTOS - (cards.find((c) => c.id === id)?.photos?.length ?? 0);
    if (room <= 0) {
      setPhotoError(id, `Up to ${MAX_CARD_PHOTOS} photos per card. Remove one to add another.`);
      return;
    }
    const picked = files.slice(0, room);
    const skipped = files.length - picked.length;
    setPhotoError(id, "");
    setPhotoUploads((p) => ({ ...p, [id]: (p[id] ?? 0) + 1 }));
    try {
      const { urls, error: uploadError } = await uploadPhotos(picked);
      if (urls.length) {
        setCards((p) => p.map((c) => c.id === id ? { ...c, photos: [...(c.photos ?? []), ...urls].slice(0, MAX_CARD_PHOTOS) } : c));
      }
      const tooMany = skipped
        ? `Up to ${MAX_CARD_PHOTOS} photos per card, so ${skipped === 1 ? "1 photo wasn't" : `${skipped} photos weren't`} added.`
        : "";
      setPhotoError(id, [uploadError, tooMany].filter(Boolean).join(" "));
    } finally {
      setPhotoUploads((p) => ({ ...p, [id]: (p[id] ?? 1) - 1 }));
    }
  }
  function removeCardPhoto(id: string, index: number) {
    setPhotoError(id, "");
    setCards((p) => p.map((c) => c.id === id ? { ...c, photos: (c.photos ?? []).filter((_, j) => j !== index) } : c));
  }
  // A new service starts at its own price: a price typed for the old one is let go
  function updateCardTier(id: string, tier: TierOrCustom) {
    setCards((p) => p.map((c) => c.id === id ? { ...c, tier, price: undefined } : c));
  }
  /** The admin types the card's own price (owner, Dec 11 2026: "choose prep and then adjust it to $20 for a specific card or $100") */
  function updateCardPrice(id: string, price: string | undefined) {
    setCards((p) => p.map((c) => c.id === id ? { ...c, price } : c));
  }

  function applyTierToAll(tier: TierOrCustom) {
    setDefaultTier(tier);
    setCards((p) => p.map((c) => ({ ...c, tier, price: undefined })));
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const parsed = parseCSV(text, defaultTier);
      if (parsed.length === 0) {
        setError('Could not read the spreadsheet. Make sure the first row has a "Card Name" column.');
        return;
      }
      const hasExisting = cards.some((c) => c.name.trim());
      if (hasExisting && !window.confirm(`Replace the current ${cards.filter(c => c.name.trim()).length} card(s) with ${parsed.length} from the spreadsheet?`)) return;
      setCards(parsed);
      setImportFeedback({ count: parsed.length });
      setShowImport(false);
      setTimeout(() => setImportFeedback(null), 4000);
    };
    reader.readAsText(file);
  }

  function copyMusePrompt() {
    navigator.clipboard.writeText(MUSE_PROMPT).then(() => {
      setMuseCopied(true);
      setTimeout(() => setMuseCopied(false), 2500);
    });
  }

  const filledCards = cards.filter((c) => c.name.trim());
  const customPriceCents = Math.round((parseFloat(customPricePerCard.replace(/[^0-9.]/g, "")) || 0) * 100);

  // A card's service's price: a tier's, PSA Prep's, DO NOT WORK / DNG $0, else the custom price (lib/manual-order-pricing.ts)
  function servicePriceCents(card: CardRow): number {
    return manualFormCardCents(tiers, card.tier, customPriceCents, prepCents);
  }
  // The price the admin typed for a card, in cents (null: none, or not a price yet)
  function typedCents(card: CardRow): number | null {
    return card.price === undefined || isDngTier(card.tier) ? null : dollarsToCents(card.price);
  }
  // What the card costs: DNG $0, else the typed price, else its service's
  function cardPriceCents(card: CardRow): number {
    return manualFormPriceCents(tiers, { tier: card.tier, overrideCents: typedCents(card) }, customPriceCents, prepCents);
  }

  const totalCents = filledCards.reduce((sum, c) => sum + cardPriceCents(c), 0);
  const dngCount = filledCards.filter((c) => isDngTier(c.tier)).length;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    // Never create the order without a photo that is still on its way up,
    // or drop the photos of a card row left without a name
    if (uploadingPhotos) { setError("Wait for the photos to finish uploading."); return; }
    const unnamedWithPhotos = cards.findIndex((c) => !c.name.trim() && c.photos?.length);
    if (unnamedWithPhotos !== -1) { setError(`Card ${unnamedWithPhotos + 1} has photos but no name. Add its name or remove the photos.`); return; }
    if (filledCards.length === 0) { setError("Add at least one card."); return; }
    // Every typed price must be a price: never a card saved at a price the admin didn't mean
    const badPrice = cards.findIndex((c) => c.name.trim() && c.price !== undefined && !isDngTier(c.tier)
      && ((typedCents(c) ?? MAX_CARD_PRICE_CENTS + 1) > MAX_CARD_PRICE_CENTS));
    if (badPrice !== -1) { setError(`Card ${badPrice + 1}'s price isn't a dollar amount (up to $100,000). Fix it or reset it.`); return; }
    if (orderType === "online" && !email) { setError("Email is required for online orders — needed to send the confirmation email."); return; }
    if (orderType === "online" && inboundMethod === "buy_label" && (!street1 || !city || !stateCode || !zip)) {
      setError("Full shipping address is required to generate a prepaid label.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_type: orderType,
          customer_name: name || undefined,
          customer_email: email || undefined,
          customer_phone: phone || undefined,
          inbound_method: orderType === "dropoff" ? "dropoff" : inboundMethod,
          ...(orderType === "online" && inboundMethod === "buy_label" ? {
            street1,
            street2: street2 || undefined,
            city,
            state: stateCode,
            zip,
          } : {}),
          order_date: orderDate,
          // (PSA Prep is a card's service, not a restoration tier: the cards carry it)
          // (Nor is DO NOT WORK / DNG, set card by card)
          restoration_tier: (defaultTier && defaultTier !== "custom" && defaultTier !== "prep" && !isDngTier(defaultTier)) ? defaultTier : undefined,
          price_per_card_cents: customPriceCents > 0 ? customPriceCents : undefined,
          due_date: dueDate || undefined,
          notes: notes || undefined,
          ...(orderType === "dropoff" ? { send_confirmation: sendConfirmation } : {}),
          // Made from a show drop-off: links it and uses its return address
          ...(prefill ? { show_dropoff_id: prefill.dropoffId } : {}),
          // Recorded with SMS_MANUAL_CONSENT_TEXT once the order exists
          ...(smsOptIn && phone.trim() ? { smsOptIn: true } : {}),
          cards: filledCards.map((c) => ({
            card_name: c.name.trim(),
            tier: (c.tier && c.tier !== "custom") ? c.tier : undefined,
            // The custom price is for Custom cards and those left to the order's tier (PSA Prep has its own price)
            price_per_card_cents: ((c.tier === "custom" || c.tier === "") && customPriceCents > 0) ? customPriceCents : undefined,
            price_override_cents: typedCents(c) ?? undefined,
            ...(c.catalog ? {
              card_set: c.card_set || undefined,
              card_year: c.card_year || undefined,
              card_number: c.card_number || undefined,
              catalog_card_id: c.catalog.id,
              catalog_image_url: c.catalog.imageUrl ?? undefined,
            } : {}),
            ...(c.photos?.length ? { photo_urls: c.photos } : {}),
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? "Something went wrong."); setSubmitting(false); return; }
      const warning = [data.labelWarning, data.emailWarning, data.linkWarning].filter(Boolean).join(" ");
      if (warning) {
        setError(`Order created — but: ${warning}`);
        setTimeout(() => router.push(`/admin/orders/${data.orderId}`), 3000);
        return;
      }
      router.push(`/admin/orders/${data.orderId}`);
    } catch {
      setError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  const input = "w-full h-10 border border-border rounded-lg px-3 text-sm focus:outline-none focus:border-primary transition-colors bg-white";
  const label = "block text-xs font-semibold text-muted-foreground mb-1.5";
  const select = `${input} cursor-pointer`;

  const allSameTier = filledCards.length > 0 && filledCards.every((c) => c.tier === filledCards[0].tier);

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-6 max-w-xl">

      {/* Order Type */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-4">
        <h2 className="font-heading font-black text-base text-foreground">Order Type</h2>
        <div className={`grid gap-2 ${prefill ? "grid-cols-2" : "grid-cols-3"}`}>
          <button
            type="button"
            onClick={() => { setOrderType("online"); setShowMode(false); }}
            className={`h-14 rounded-xl border-2 flex flex-col items-center justify-center gap-0.5 text-sm font-semibold transition-colors ${!showMode && orderType === "online" ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/40"}`}
          >
            <span className="text-lg">🌐</span>
            Online Order
          </button>
          <button
            type="button"
            onClick={() => { setOrderType("dropoff"); setShowMode(false); }}
            className={`h-14 rounded-xl border-2 flex flex-col items-center justify-center gap-0.5 text-sm font-semibold transition-colors ${!showMode && orderType === "dropoff" ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/40"}`}
          >
            <span className="text-lg">🏪</span>
            Drop-off
          </button>
          {!prefill && (
            <button
              type="button"
              onClick={() => setShowMode(true)}
              className={`h-14 rounded-xl border-2 flex flex-col items-center justify-center gap-0.5 text-sm font-semibold transition-colors ${showMode ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/40"}`}
            >
              <span className="text-lg">🎪</span>
              Show Drop-off
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {showMode
            ? "At a card show: the customer fills in the Show Dropoffs form and signs. You enter it as an order later from Show Dropoffs."
            : orderType === "online"
            ? "Customer couldn't complete checkout online. A confirmation email will be sent with shipping instructions."
            : "Cards are dropped off in person — no shipping needed. Order goes straight to restoration."}
        </p>
      </div>

      {showMode ? <ShowDropoffStarter /> : (<>
      {/* Shipping — online only */}
      {orderType === "online" && (
        <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-4">
          <h2 className="font-heading font-black text-base text-foreground">Inbound Shipping</h2>
          <div>
            <label className={label}>How are cards arriving?</label>
            <div className="grid grid-cols-2 gap-2 mt-1.5">
              <button
                type="button"
                onClick={() => setInboundMethod("buy_label")}
                className={`h-12 rounded-xl border-2 flex flex-col items-center justify-center gap-0.5 text-xs font-semibold transition-colors ${inboundMethod === "buy_label" ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/40"}`}
              >
                <span className="text-base">📦</span>
                We Generate Label
              </button>
              <button
                type="button"
                onClick={() => setInboundMethod("self_ship")}
                className={`h-12 rounded-xl border-2 flex flex-col items-center justify-center gap-0.5 text-xs font-semibold transition-colors ${inboundMethod === "self_ship" ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/40"}`}
              >
                <span className="text-base">📬</span>
                They Ship Themselves
              </button>
            </div>
          </div>

          {inboundMethod === "buy_label" && (
            <>
              <div className="pt-1 border-t border-border">
                <p className="text-xs text-muted-foreground mb-3">Enter the customer&apos;s address — we&apos;ll generate a prepaid USPS label and email it to them.</p>
                <div className="flex flex-col gap-3">
                  <div>
                    <label className={label}>Street Address</label>
                    <input className={input} value={street1} onChange={(e) => setStreet1(e.target.value)} placeholder="123 Main St" />
                  </div>
                  <div>
                    <label className={label}>Apt / Suite <span className="text-muted-foreground font-normal">(optional)</span></label>
                    <input className={input} value={street2} onChange={(e) => setStreet2(e.target.value)} placeholder="Apt 4B" />
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    <div className="col-span-2">
                      <label className={label}>City</label>
                      <input className={input} value={city} onChange={(e) => setCity(e.target.value)} placeholder="New York" />
                    </div>
                    <div>
                      <label className={label}>State</label>
                      <select className={select} value={stateCode} onChange={(e) => setStateCode(e.target.value)}>
                        <option value="">—</option>
                        {US_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div className="col-span-2">
                      <label className={label}>ZIP Code</label>
                      <input className={input} value={zip} onChange={(e) => setZip(e.target.value)} placeholder="10001" maxLength={10} />
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {inboundMethod === "self_ship" && (
            <p className="text-xs text-muted-foreground">The confirmation email will include our mailing address. No label generated.</p>
          )}
        </div>
      )}

      {/* Customer */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="font-heading font-black text-base text-foreground">Customer</h2>
          <span className="text-xs text-muted-foreground">
            {orderType === "online" ? "Email required" : "All optional"}
          </span>
        </div>
        <div>
          <label className={label}>Name</label>
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="John Smith" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label}>
              Email {orderType === "online" && <span className="text-red-500">*</span>}
            </label>
            <input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="john@example.com" />
          </div>
          <div>
            <label className={label}>Phone</label>
            <input className={input} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(555) 555-5555" />
          </div>
        </div>
        {orderType === "dropoff" && (
          email.trim() ? (
            <label className="flex items-start gap-2.5 text-sm text-foreground cursor-pointer min-h-11 sm:min-h-0">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-primary shrink-0"
                checked={sendConfirmation}
                onChange={(e) => setSendConfirmation(e.target.checked)}
              />
              <span>
                Email them a confirmation
                <span className="block text-xs text-muted-foreground mt-0.5">
                  With their cards and a link to make an account, where they can follow each card and request updates.
                </span>
              </span>
            </label>
          ) : (
            <p className="text-xs text-muted-foreground">
              Add their email to send a confirmation. With an account under that email they can follow their cards and request updates.
            </p>
          )
        )}
        {phone.trim() && (
          <label className="flex items-start gap-2.5 text-sm text-foreground cursor-pointer min-h-11 sm:min-h-0">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-primary shrink-0"
              checked={smsOptIn}
              onChange={(e) => setSmsOptIn(e.target.checked)}
            />
            <span>
              Text this customer order updates
              <span className="block text-xs text-muted-foreground mt-0.5">{SMS_MANUAL_CONSENT_TEXT}</span>
              <span className="block text-xs text-muted-foreground mt-1">Untick if they don&apos;t want texts. Tell them they can reply STOP.</span>
            </span>
          </label>
        )}
      </div>

      {/* Order Date */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-4">
        <h2 className="font-heading font-black text-base text-foreground">Order Date</h2>
        <div>
          <label className={label}>Date Taken <span className="text-muted-foreground font-normal">(for backdating)</span></label>
          <input className={input} type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} max={newYorkToday()} />
        </div>
      </div>

      {/* Tier */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-4">
        <h2 className="font-heading font-black text-base text-foreground">Service Tier</h2>
        <div>
          <label className={label}>Apply to all cards</label>
          <select className={select} value={defaultTier} onChange={(e) => applyTierToAll(e.target.value as TierOrCustom)}>
            <option value="">— No Tier / Custom Price —</option>
            {tiers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} — {fmt(getCardPriceCents(t))}/card
              </option>
            ))}
            <option value="prep">PSA Prep — {fmt(prepCents)}/card</option>
            <option value="custom">Custom Price</option>
          </select>
        </div>
        {(defaultTier === "custom" || defaultTier === "" || cards.some((c) => c.tier === "custom")) && (
          <div>
            <label className={label}>
              Custom Price per Card{" "}
              <span className="text-muted-foreground font-normal">
                {prefill?.customPriceCents ? "(PSA Prep's price per card, from Show Dropoffs)" : "(optional)"}
              </span>
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
              <input
                className={`${input} pl-7`}
                type="number"
                min="0"
                step="0.01"
                value={customPricePerCard}
                onChange={(e) => setCustomPricePerCard(e.target.value)}
                placeholder="75.00"
              />
            </div>
          </div>
        )}
      </div>

      {/* Cards */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-heading font-black text-base text-foreground">Cards</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowImport((v) => !v)}
              className={`text-xs font-semibold px-3 h-8 rounded-lg border transition-colors flex items-center gap-1.5 ${showImport ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"}`}
            >
              📋 Spreadsheet Import
            </button>
            <button type="button" onClick={addCard} className="text-sm font-semibold text-primary hover:text-primary/80">
              + Add Card
            </button>
          </div>
        </div>

        {/* Spreadsheet import panel */}
        {showImport && (
          <div className="border-2 border-dashed border-blue-200 rounded-xl bg-blue-50 p-4 flex flex-col gap-4">

            {/* Step 1 — Copy Muse prompt */}
            <div>
              <p className="text-xs font-bold text-blue-800 uppercase tracking-wide mb-2">Step 1 — Copy this prompt into Meta Muse, then send your photo</p>
              <div className="bg-white border border-blue-200 rounded-lg p-3 relative">
                <pre className="text-xs text-gray-700 whitespace-pre-wrap leading-relaxed font-mono">{MUSE_PROMPT}</pre>
                <button
                  type="button"
                  onClick={copyMusePrompt}
                  className="mt-3 text-xs font-bold px-3 h-7 rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                >
                  {museCopied ? "✓ Copied!" : "Copy Prompt"}
                </button>
              </div>
            </div>

            {/* Step 2 — Upload CSV */}
            <div>
              <p className="text-xs font-bold text-blue-800 uppercase tracking-wide mb-2">Step 2 — Upload the CSV Muse gives you</p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full h-12 rounded-xl border-2 border-blue-300 bg-white text-sm font-semibold text-blue-700 hover:bg-blue-50 transition-colors flex items-center justify-center gap-2"
              >
                📂 Choose CSV File
              </button>
              <p className="text-xs text-blue-600 mt-1.5 text-center">
                Accepts .csv — first row must have a &ldquo;Card Name&rdquo; column
              </p>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleFileUpload}
            />
          </div>
        )}

        {/* Import success feedback */}
        {importFeedback && (
          <div className="bg-green-50 border border-green-200 rounded-lg px-3 py-2 text-xs font-semibold text-green-800">
            ✓ Imported {importFeedback.count} card{importFeedback.count !== 1 ? "s" : ""} from spreadsheet
          </div>
        )}

        {cards.map((card, i) => {
          const price = cardPriceCents(card);
          return (
            <div key={card.id} className="border border-border rounded-lg p-3 flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <span className="text-xs text-muted-foreground w-6 shrink-0 text-right leading-10">{i + 1}.</span>
                <div className="flex-1 min-w-0">
                  <CardPicker
                    inputClassName={input}
                    ariaLabel={`Card ${i + 1} name`}
                    value={card.name}
                    onChange={(text) => updateCardName(card.id, text)}
                    onPick={(picked) => pickCatalogCard(card.id, picked)}
                    picked={card.catalog ? { imageUrl: card.catalog.imageUrl, caption: card.catalog.caption } : null}
                    onClear={() => clearCatalogCard(card.id)}
                    placeholder="Card name (e.g. Charizard Base Set)"
                    size="sm"
                  />
                </div>
                {cards.length > 1 && (
                  <button type="button" onClick={() => removeCard(card.id)} className="text-red-400 hover:text-red-600 text-lg leading-10 shrink-0">×</button>
                )}
              </div>
              <div className="flex items-center gap-2 pl-8">
                <select
                  aria-label={`Card ${i + 1} tier`}
                  className={`flex-1 h-8 border rounded-lg px-2 text-xs focus:outline-none focus:border-primary transition-colors cursor-pointer ${dngSelectClasses(card.tier) || "border-border bg-white"}`}
                  value={card.tier}
                  onChange={(e) => updateCardTier(card.id, e.target.value as TierOrCustom)}
                >
                  {/* The others in plain colours, so the open list stays readable while the select shows DNG */}
                  <option value="" className={PLAIN_OPTION}>— Inherit from order —</option>
                  {tiers.map((t) => (
                    <option key={t.id} value={t.id} className={PLAIN_OPTION}>
                      {t.name} — {fmt(getCardPriceCents(t))}
                    </option>
                  ))}
                  <option value="prep" className={PLAIN_OPTION}>PSA Prep — {fmt(prepCents)}</option>
                  <option value="custom" className={PLAIN_OPTION}>Custom</option>
                  {/* Staff only, last: a card that isn't worked on ($0, its own bag) */}
                  <option value={DNG_TIER} className={DNG_OPTION_CLASSES}>{DNG_TIER_NAME} — {fmt(0)}</option>
                </select>
                {isDngTier(card.tier) ? (
                  <span className="w-24 text-right text-xs font-black text-red-700 shrink-0">{fmt(0)}</span>
                ) : (
                  <CardPrice
                    cardNumber={i + 1}
                    typed={card.price}
                    serviceCents={servicePriceCents(card)}
                    priceCents={price}
                    onChange={(value) => updateCardPrice(card.id, value)}
                  />
                )}
              </div>
              <CardPhotos
                cardNumber={i + 1}
                photos={card.photos ?? []}
                uploading={(photoUploads[card.id] ?? 0) > 0}
                error={photoErrors[card.id] ?? ""}
                onAdd={(files) => addCardPhotos(card.id, files)}
                onRemove={(index) => removeCardPhoto(card.id, index)}
              />
            </div>
          );
        })}

        {filledCards.length > 0 && (
          <div className="flex items-center justify-between pt-3 border-t border-border mt-1">
            <span className="text-sm text-muted-foreground">
              {filledCards.length} card{filledCards.length !== 1 ? "s" : ""}
              {allSameTier && filledCards[0].tier && filledCards[0].tier !== "custom" && (
                <span className="ml-1 text-xs">({filledCards[0].tier === "prep" ? "PSA Prep" : isDngTier(filledCards[0].tier) ? DNG_TIER_NAME : tiers.find((t) => t.id === filledCards[0].tier)?.name})</span>
              )}
              {dngCount > 0 && !allSameTier && (
                <span className="ml-1 text-xs font-bold text-red-700">({dngCount} {DNG_TIER_NAME}, {fmt(0)})</span>
              )}
            </span>
            <span className="text-xl font-black text-foreground">{totalCents > 0 || dngCount > 0 ? fmt(totalCents) : "—"}</span>
          </div>
        )}
      </div>

      {/* Timeline */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-4">
        <h2 className="font-heading font-black text-base text-foreground">Timeline</h2>
        <div>
          <label className={label}>Due Date <span className="text-muted-foreground font-normal">(optional)</span></label>
          <input className={input} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
      </div>

      {/* Notes */}
      <div className="bg-white rounded-xl border border-border p-6 flex flex-col gap-2">
        <label className="font-heading font-black text-base text-foreground">Notes <span className="text-muted-foreground font-normal text-sm">(optional)</span></label>
        <textarea
          className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary transition-colors bg-white resize-none"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Special instructions, context, etc."
        />
      </div>

      {error && (
        <div className={`text-sm font-medium px-4 py-3 rounded-lg border ${error.startsWith("Order created") ? "bg-amber-50 text-amber-800 border-amber-200" : "bg-red-50 text-red-600 border-red-200"}`}>
          {error}
        </div>
      )}

      <div className="flex justify-between">
        <a href="/admin" className="h-10 px-5 border border-border rounded-lg text-sm font-semibold text-foreground flex items-center hover:bg-secondary transition-colors">
          Cancel
        </a>
        <button
          type="submit"
          disabled={submitting || uploadingPhotos}
          className="h-10 px-8 bg-primary text-primary-foreground rounded-lg text-sm font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
        >
          {submitting
            ? orderType === "online" && inboundMethod === "buy_label"
              ? "Generating Label..."
              : "Creating..."
            : uploadingPhotos
            ? "Uploading Photos..."
            : `Create ${orderType === "online" ? "Online" : "Drop-off"} Order`}
        </button>
      </div>
      </>)}
    </form>
  );
}
