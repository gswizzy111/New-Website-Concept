import { photoChange } from "@/lib/admin-actor";

/**
 * The wording of the staff-only history lines the admin routes write when an
 * admin changes an order or a card (order_events, with created_by; the owner,
 * Dec 2 2026: "like any touchable information it says which admin did this").
 * Pure: each returns what changed, in the order the fields are listed, and
 * nothing when nothing did.
 */

type Row = Record<string, unknown>;
export type Change = { field: string; text: string; from?: unknown; to?: unknown };

const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Empty text and null are the same; strings compare trimmed. */
function norm(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  return v;
}
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}
const quote = (v: unknown) => (norm(v) === null ? "none" : `'${String(v).trim().slice(0, 80)}'`);
const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? usd(v) : "none");
const short = (v: unknown) => (typeof v === "string" ? v.slice(0, 500) : v ?? null);

/** cards/[id] PATCH: the fields an admin changed on one card. */
export function cardEditChanges(current: Row, update: Row): Change[] {
  const out: Change[] = [];
  const has = (k: string) => k in update;
  if (has("card_name") && !same(current.card_name, update.card_name)) {
    out.push({ field: "card_name", text: `name (now ${quote(update.card_name)})`, from: current.card_name ?? null, to: update.card_name ?? null });
  }
  for (const [key, label] of [["card_set", "set"], ["card_year", "year"], ["card_number", "number"]] as const) {
    if (has(key) && !same(current[key], update[key])) {
      out.push({ field: key, text: `${label} (${quote(current[key])} → ${quote(update[key])})`, from: current[key] ?? null, to: update[key] ?? null });
    }
  }
  if (has("estimated_value_cents") && !same(current.estimated_value_cents, update.estimated_value_cents)) {
    out.push({
      field: "estimated_value_cents",
      text: `value (${money(current.estimated_value_cents)} → ${money(update.estimated_value_cents)})`,
      from: current.estimated_value_cents ?? null,
      to: update.estimated_value_cents ?? null,
    });
  }
  if (has("notes") && !same(current.notes, update.notes)) {
    out.push({ field: "notes", text: norm(update.notes) === null ? "notes (cleared)" : "notes", from: short(current.notes), to: short(update.notes) });
  }
  if (has("photo_urls")) {
    const before = Array.isArray(current.photo_urls) ? (current.photo_urls as string[]) : [];
    const after = Array.isArray(update.photo_urls) ? (update.photo_urls as string[]) : [];
    const delta = photoChange(before, after);
    if (delta) out.push({ field: "photo_urls", text: `photos (${delta})`, from: before.length, to: after.length });
    else if (JSON.stringify(before) !== JSON.stringify(after)) out.push({ field: "photo_urls", text: "photos (reordered)" });
  }
  if (("catalog_card_id" in update && !same(current.catalog_card_id, update.catalog_card_id))) {
    out.push({
      field: "catalog_card_id",
      text: norm(update.catalog_card_id) === null ? "catalog card (unlinked)" : "catalog card",
      from: current.catalog_card_id ?? null,
      to: update.catalog_card_id ?? null,
    });
  }
  return out;
}

/** The history line for a card edit: "Card 'Charizard' edited by gswizz: name (now 'X'), value ($50.00 → $80.00), photos (+1)". */
export function cardEditLine(cardName: unknown, by: string, changes: Change[]): string {
  return `Card ${quote(cardName)} edited by ${by}: ${changes.map((c) => c.text).join(", ")}`;
}

/** What the history line's metadata keeps of the changes: { field: { from, to } }. */
export function changeMetadata(changes: Change[]): Record<string, { from: unknown; to: unknown }> {
  return Object.fromEntries(changes.map((c) => [c.field, { from: c.from ?? null, to: c.to ?? null }]));
}

type Address = Record<string, unknown> | null | undefined;
const ADDRESS_FIELDS = ["street1", "street2", "city", "state", "zip", "country"] as const;
function addressText(a: Address): string {
  if (!a || typeof a !== "object") return "";
  return ADDRESS_FIELDS.map((k) => norm(a[k])).filter((v) => v !== null).join(", ");
}

/** orders/[id]/customer PATCH: name, email, phone and the return address. */
export function customerChanges(current: Row, next: Row & { ship_from_address?: Address }): Change[] {
  const out: Change[] = [];
  for (const [key, label] of [["customer_name", "name"], ["customer_email", "email"], ["customer_phone", "phone"]] as const) {
    if (key in next && !same(current[key], next[key])) {
      out.push({ field: key, text: `${label} (${quote(current[key])} → ${quote(next[key])})`, from: current[key] ?? null, to: next[key] ?? null });
    }
  }
  if (next.ship_from_address !== undefined) {
    const before = addressText(current.ship_from_address as Address);
    const after = addressText(next.ship_from_address);
    if (before !== after) out.push({ field: "ship_from_address", text: "address", from: before || null, to: after || null });
  }
  return out;
}

/** orders/[id]/edit PATCH: the cards added, removed and renamed, and the notes, due date and price. */
export function orderEditDetails(input: {
  before: { id: string; card_name?: unknown }[];
  cards: { id: string | null; name: string }[];
  notesBefore?: unknown;
  notesAfter?: unknown;
  dueBefore?: unknown;
  dueAfter?: unknown;
}): string[] {
  const parts: string[] = [];
  const byId = new Map(input.before.map((c) => [c.id, c]));
  const kept = new Set(input.cards.map((c) => c.id).filter(Boolean));
  const added = input.cards.filter((c) => !c.id).map((c) => quote(c.name));
  const removed = input.before.filter((c) => !kept.has(c.id)).map((c) => quote(c.card_name));
  const renamed = input.cards
    .filter((c) => c.id && byId.has(c.id) && !same(byId.get(c.id)!.card_name, c.name))
    .map((c) => `${quote(byId.get(c.id!)!.card_name)} → ${quote(c.name)}`);
  if (added.length) parts.push(`added ${added.join(", ")}`);
  if (removed.length) parts.push(`removed ${removed.join(", ")}`);
  if (renamed.length) parts.push(`renamed ${renamed.join(", ")}`);
  if (!same(input.notesBefore, input.notesAfter)) parts.push(norm(input.notesAfter) === null ? "notes cleared" : "notes changed");
  if (input.dueAfter !== undefined && !same(input.dueBefore, input.dueAfter)) {
    parts.push(`due date ${norm(input.dueBefore) ?? "none"} → ${norm(input.dueAfter) ?? "none"}`);
  }
  return parts;
}

const PAYMENT_METHODS: Record<string, string> = {
  card: "Card", gift_card: "Gift Card", cash: "Cash", venmo: "Venmo", zelle: "Zelle", check: "Check", other: "Other",
};
/** "Cash", "Venmo", ... or "not set" (the order page's "Paid via"). */
export function paymentMethodLabel(method: unknown): string {
  return typeof method === "string" && method ? PAYMENT_METHODS[method] ?? method : "not set";
}
