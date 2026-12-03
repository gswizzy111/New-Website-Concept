/**
 * Unpaid Orders / To Be Paid (/admin/unpaid; owner, Dec 3 2026): orders placed
 * off the site, or on the site, that haven't been paid yet. Table:
 * supabase/migrations/20261203_unpaid_orders.sql. Pure helpers, safe for client
 * code and tests; the routes are /api/admin/unpaid-orders.
 */

export const UNPAID_STATUSES = ["unpaid", "paid"] as const;
export type UnpaidStatus = (typeof UNPAID_STATUSES)[number];

/** How it was paid (the "Mark paid" choices; stored as text, so "Other" can be anything). */
export const PAID_METHODS = ["Cash", "Venmo", "Zelle", "PayPal", "Cash App", "Card", "Check", "Other"] as const;

export const UNPAID_LIMITS = { name: 200, email: 320, phone: 40, description: 500, notes: 2000, method: 60, maxCents: 100_000_000 } as const;

const DAY = 24 * 60 * 60 * 1000;

/** "12.34", "$1,342.92" or "50" to cents; null if it isn't an amount. */
export function dollarsToCents(text: string): number | null {
  const t = String(text ?? "").trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return cents <= UNPAID_LIMITS.maxCents ? cents : null;
}

/** "$1,342.92" */
export function usd(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Today in New York as YYYY-MM-DD. */
export function todayNewYork(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

/** Days past the due date (New York days): > 0 overdue, 0 due today, < 0 not yet; null without a due date. */
export function daysPastDue(dueDate: string | null | undefined, now: Date = new Date()): number | null {
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const today = Date.parse(`${todayNewYork(now)}T00:00:00Z`);
  const due = Date.parse(`${dueDate}T00:00:00Z`);
  return Math.round((today - due) / DAY);
}

/** "Overdue 3 days", "Due today", "Due in 2 days", "Due Dec 5" (more than a week away); "" without a due date. */
export function dueText(dueDate: string | null | undefined, now: Date = new Date()): string {
  const d = daysPastDue(dueDate, now);
  if (d === null) return "";
  if (d > 0) return `Overdue ${d} day${d === 1 ? "" : "s"}`;
  if (d === 0) return "Due today";
  if (d >= -7) return `Due in ${-d} day${d === -1 ? "" : "s"}`;
  const [y, m, day] = (dueDate as string).split("-").map(Number);
  return `Due ${new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: y === Number(todayNewYork(now).slice(0, 4)) ? undefined : "numeric", timeZone: "UTC" })}`;
}

/** A row's details as typed (trimmed; blanks become null). */
export type UnpaidInput = {
  order_id?: string | null;
  customer_name?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  description?: string | null;
  amount?: string | null;
  due_date?: string | null;
  notes?: string | null;
};

export type UnpaidFields = {
  order_id: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  description: string | null;
  amount_cents: number;
  due_date: string | null;
  notes: string | null;
};

const clean = (v: string | null | undefined, max: number): string | null => {
  const t = String(v ?? "").trim().replace(/\s+/g, " ");
  return t ? t.slice(0, max) : null;
};

/** The fields to save, or the problem to show. A new row needs an order on the site or a customer. */
export function unpaidFields(input: UnpaidInput): { ok: true; fields: UnpaidFields } | { ok: false; error: string } {
  const amount_cents = dollarsToCents(String(input.amount ?? ""));
  if (amount_cents === null) return { ok: false, error: "Enter the amount owed in dollars, like 125 or 125.50." };
  const due = String(input.due_date ?? "").trim();
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return { ok: false, error: "Pick a due date, or leave it blank." };
  const orderId = String(input.order_id ?? "").trim() || null;
  if (orderId && !/^[0-9a-f-]{36}$/i.test(orderId)) return { ok: false, error: "That order can't be found." };
  const email = clean(input.customer_email, UNPAID_LIMITS.email)?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "That email doesn't look right." };
  const fields: UnpaidFields = {
    order_id: orderId,
    customer_name: clean(input.customer_name, UNPAID_LIMITS.name),
    customer_email: email,
    customer_phone: clean(input.customer_phone, UNPAID_LIMITS.phone),
    description: clean(input.description, UNPAID_LIMITS.description),
    amount_cents,
    due_date: due || null,
    notes: String(input.notes ?? "").trim().slice(0, UNPAID_LIMITS.notes) || null,
  };
  if (!fields.order_id && !fields.customer_name && !fields.customer_email && !fields.customer_phone) {
    return { ok: false, error: "Pick an order on the site, or enter the customer's name, email or phone." };
  }
  return { ok: true, fields };
}

/** The paid method as saved ("Other: Apple Pay" stays as typed), or null when it's missing. */
export function paidMethod(method: string | null | undefined, other?: string | null): string | null {
  const m = String(method ?? "").trim();
  if (!m) return null;
  if (m === "Other") return clean(other, UNPAID_LIMITS.method) ?? "Other";
  return m.slice(0, UNPAID_LIMITS.method);
}
