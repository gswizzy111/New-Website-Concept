import { createAdminClient } from "@/lib/supabase/admin";
import { PREVIEW_MODE } from "@/lib/preview";
import { fetchAll } from "@/lib/fetch-all";
import { isMissingTable } from "@/lib/sms/db";
import { toE164 } from "@/lib/sms/phone";
import { SMS_CONSENT_VERSION, SMS_EXISTING_ORDER_TEXT } from "@/lib/sms/consent-text";

/**
 * Text updates for orders already in the shop when order texts started (the
 * owner, Nov 28 2026: "Automatic, include current orders"). Admin > Texts
 * shows how many orders qualify and, on the admin's confirm, gives each one a
 * consent record (source 'existing_order', SMS_EXISTING_ORDER_TEXT, the phone
 * given with the order). The sms_consents trigger then queues ONE intro text
 * per order (kind 'intro', "We now send updates by text ...") and none of the
 * usual catch-up texts; the send job sends the intro before any other text
 * for that order. Running it again finds 0 orders: every order it covered
 * has a consent now.
 *
 * Qualifies: paid (not refunded), status awaiting cards, received, in
 * progress or completed (not cancelled, not shipped yet), a phone we can
 * text (US/Canada, lib/sms/phone.ts) and no order consent yet.
 */

export const EXISTING_ORDER_STATUSES = ["awaiting_cards", "received", "in_progress", "completed"] as const;

export type ExistingOrderRow = {
  id: string;
  order_number: string | null;
  status: string | null;
  payment_status: string | null;
  customer_phone: string | null;
  customer_email: string | null;
};

export type ExistingOrderPlanItem = { orderId: string; orderNumber: string | null; phone: string; phoneRaw: string; email: string | null };

/** The orders to start texts for. Pure. */
export function planExistingOrders(orders: ExistingOrderRow[], consentedOrderIds: Set<string>): ExistingOrderPlanItem[] {
  const out: ExistingOrderPlanItem[] = [];
  const seen = new Set<string>();
  for (const o of orders) {
    if (!o.id || seen.has(o.id) || consentedOrderIds.has(o.id)) continue;
    if (o.payment_status !== "paid") continue;
    if (!(EXISTING_ORDER_STATUSES as readonly string[]).includes(o.status ?? "")) continue;
    const phone = toE164(o.customer_phone);
    if (!phone) continue;
    seen.add(o.id);
    out.push({
      orderId: o.id,
      orderNumber: o.order_number,
      phone,
      phoneRaw: String(o.customer_phone).trim().slice(0, 40),
      email: o.customer_email?.trim().toLowerCase() || null,
    });
  }
  return out;
}

/** The sms_consents rows for a plan. Pure. */
export function existingOrderConsentRows(plan: ExistingOrderPlanItem[]): Record<string, unknown>[] {
  return plan.map((p) => ({
    phone_e164: p.phone,
    phone_raw: p.phoneRaw,
    email: p.email,
    order_id: p.orderId,
    source: "existing_order",
    consent_text: SMS_EXISTING_ORDER_TEXT,
    consent_version: SMS_CONSENT_VERSION,
  }));
}

type Db = ReturnType<typeof createAdminClient>;

const CHUNK = 200;

function chunks<T>(list: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Reads the qualifying orders now. Throws on a read error; "not_set_up" before the migration. */
async function readPlan(db: Db): Promise<ExistingOrderPlanItem[] | "not_set_up"> {
  const orders = await fetchAll<ExistingOrderRow>((from, to) =>
    db.from("orders")
      .select("id, order_number, status, payment_status, customer_phone, customer_email")
      .eq("payment_status", "paid")
      .in("status", [...EXISTING_ORDER_STATUSES])
      .not("customer_phone", "is", null)
      .order("id")
      .range(from, to),
  );
  const candidates = planExistingOrders(orders, new Set());
  const consented = new Set<string>();
  for (const part of chunks(candidates.map((c) => c.orderId))) {
    const { data, error } = await db.from("sms_consents").select("order_id").in("order_id", part);
    if (error) {
      if (isMissingTable(error)) return "not_set_up";
      throw new Error(`text consents: ${error.message}`);
    }
    for (const r of (data ?? []) as { order_id: string | null }[]) if (r.order_id) consented.add(r.order_id);
  }
  return planExistingOrders(orders, consented);
}

/** How many orders "Start text updates for orders already in the shop" would cover right now. */
export async function countExistingOrdersForTexts(): Promise<{ count: number; notSetUp: boolean; error: string | null }> {
  try {
    const plan = await readPlan(createAdminClient());
    if (plan === "not_set_up") return { count: 0, notSetUp: true, error: null };
    return { count: plan.length, notSetUp: false, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sms] existing orders count failed:", message);
    return { count: 0, notSetUp: false, error: message };
  }
}

/**
 * Gives every qualifying order its 'existing_order' consent (the trigger
 * queues each one intro text). Never throws. `started` counts the orders
 * whose record was saved; a part that failed is reported in `error` and can
 * simply be run again (saved orders are left out next time).
 */
export async function startTextsForExistingOrders(): Promise<{ started: number; notSetUp: boolean; error: string | null }> {
  if (PREVIEW_MODE) return { started: 0, notSetUp: false, error: "Preview mode: nothing is saved." };
  let started = 0;
  try {
    const db = createAdminClient();
    const plan = await readPlan(db);
    if (plan === "not_set_up") return { started: 0, notSetUp: true, error: null };
    for (const part of chunks(plan, 100)) {
      const { error } = await db.from("sms_consents").insert(existingOrderConsentRows(part));
      if (error) {
        if (isMissingTable(error)) return { started, notSetUp: true, error: null };
        console.error("[sms] existing orders: consents not saved:", error.message);
        return { started, notSetUp: false, error: `${started} order${started === 1 ? "" : "s"} started, then saving stopped: ${error.message}. Run it again for the rest.` };
      }
      started += part.length;
    }
    return { started, notSetUp: false, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[sms] existing orders failed:", message);
    return { started, notSetUp: false, error: message };
  }
}
