import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { parseAdminSearch } from "@/lib/admin-search/parse";
import { codeOrderId, loadOrderRows, searchOrders } from "@/lib/admin-search/search";

const COLUMNS = "id, order_number, customer_name, customer_email, customer_phone, total_cents, payment_status, status, created_at";
type OrderRow = {
  id: string; order_number: string | null; customer_name: string | null; customer_email: string | null; customer_phone: string | null;
  total_cents: number | null; payment_status: string | null; status: string | null; created_at: string;
};
const LIMIT = 15;

/** Orders on the site for the "Add to unpaid" search (the admin search: order number, name, email, phone, card, drop-off number). */
export async function GET(request: Request) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const plan = parseAdminSearch(q);
  if (!plan.text) return Response.json({ orders: [] });
  const admin = createAdminClient();

  let rows: OrderRow[] = [];
  const cardHits = new Map<string, string[]>();
  // A Card ID or Bag ID ("CD-2580-01") opens its order
  if (plan.code) {
    const id = await codeOrderId(admin, plan.code).catch(() => null);
    if (id) rows = await loadOrderRows<OrderRow>(admin, COLUMNS, [id]).catch(() => []);
  }
  if (!rows.length) {
    const found = await searchOrders<OrderRow>(admin, plan, COLUMNS, { limit: LIMIT });
    rows = found.rows;
    for (const [k, v] of found.cardHits) cardHits.set(k, v);
  }
  rows.sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  rows = rows.slice(0, 25);

  // Which of them are already on the unpaid list
  const ids = rows.map((r) => r.id);
  const open = new Set<string>();
  if (ids.length) {
    const { data } = await admin.from("unpaid_orders").select("order_id").in("order_id", ids).eq("status", "unpaid");
    for (const r of data ?? []) if (r.order_id) open.add(r.order_id as string);
  }
  return Response.json({
    orders: rows.map((r) => ({ ...r, cards: cardHits.get(r.id) ?? [], on_list: open.has(r.id) })),
  });
}
