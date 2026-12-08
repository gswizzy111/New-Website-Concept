/**
 * What the kit orders waiting to ship add up to (owner, Dec 8 2026: "a tab
 * for the kits where it just does a breakdown of what needs to be shipped
 * out? like if there is 7x full kits, 2x crease kit"): the Kit Orders page's
 * To Ship tab. Pure (no database): the page loads the orders and products.
 *
 * "Waiting to ship" is the Ship Queue's Kits tab (app/admin/ship-queue/
 * page.tsx): kits being packed ('processing', which includes those whose
 * label was bought at checkout) and paid kits without a label. Cancelled,
 * shipped and delivered kits never count.
 */

/** The Ship Queue's Kits tab as a PostgREST filter: `.or(KITS_TO_SHIP_FILTER)`. Keep isKitToShip the same. */
export const KITS_TO_SHIP_FILTER = "status.eq.processing,and(status.eq.paid,return_label_url.is.null)";

/** KITS_TO_SHIP_FILTER for an order already loaded. */
export function isKitToShip(order: { status?: string | null; return_label_url?: string | null }): boolean {
  return order.status === "processing" || (order.status === "paid" && !order.return_label_url);
}

/** A line of shop_orders.items as checkout saves it. */
export type KitOrderItem = {
  product_id?: string | null;
  product_name?: string | null;
  quantity?: number | string | null;
  size?: string | null;
};

export type KitShipOrder = {
  id: string;
  order_number?: number | string | null;
  created_at?: string | null;
  items?: unknown;
};

export type KitProduct = { id: string; name: string | null; category: string | null; display_order: number | null };

export type KitShipRow = {
  /** product id, plus the size when the product comes in sizes */
  key: string;
  /** The product's name now (the products table), else as the order saved it. */
  name: string;
  size: string | null;
  quantity: number;
  /** How many of the orders have it. */
  orders: number;
  /** Those orders, oldest first: "K1201". */
  orderNumbers: string[];
};

export type KitShipBreakdown = {
  /** Kits (the "Kits" category) and Kit Club boxes. */
  kits: KitShipRow[];
  /** Tools, supplies and the rest. */
  other: KitShipRow[];
  orderCount: number;
  itemCount: number;
};

/** The Kit Club's monthly box (the Stripe webhook and the subscription jobs save it with this product id). */
export const KIT_CLUB_PRODUCT_ID = "subscription";

function quantityOf(item: KitOrderItem): number {
  const n = typeof item.quantity === "string" ? Number(item.quantity) : item.quantity;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

/** The name as an order saved it, without the " — Medium" checkout adds for a size. */
function savedName(item: KitOrderItem, size: string | null): string {
  const name = (item.product_name ?? "").trim();
  if (size && name.endsWith(` — ${size}`)) return name.slice(0, -` — ${size}`.length).trim();
  return name;
}

function orderLabel(order: KitShipOrder): string {
  return order.order_number != null && order.order_number !== "" ? `K${order.order_number}` : `#${order.id.slice(0, 8)}`;
}

/**
 * Adds up the items of the orders waiting to ship, by product (and size):
 * kits first, then everything else, each most-needed first.
 */
export function kitShipBreakdown(orders: KitShipOrder[], products: KitProduct[]): KitShipBreakdown {
  const byId = new Map(products.map((p) => [p.id, p]));
  const rows = new Map<string, KitShipRow & { kit: boolean; rank: number; seen: Set<string> }>();
  let itemCount = 0;
  // Oldest first, so the order numbers under each row read in packing order
  const sorted = [...orders].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));

  for (const order of sorted) {
    const items = Array.isArray(order.items) ? (order.items as KitOrderItem[]) : [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const id = (item.product_id ?? "").trim();
      const size = item.size?.trim() || null;
      const product = id ? byId.get(id) : undefined;
      const key = `${id || savedName(item, size).toLowerCase()}|${size ?? ""}`;
      const qty = quantityOf(item);
      itemCount += qty;
      let row = rows.get(key);
      if (!row) {
        const kitClub = id === KIT_CLUB_PRODUCT_ID;
        row = {
          key,
          name: product?.name?.trim() || savedName(item, size) || (kitClub ? "Monthly Kit Club" : "Unnamed item"),
          size,
          quantity: 0,
          orders: 0,
          orderNumbers: [],
          kit: kitClub || product?.category === "Kits",
          rank: product?.display_order ?? Number.MAX_SAFE_INTEGER,
          seen: new Set(),
        };
        rows.set(key, row);
      }
      row.quantity += qty;
      if (!row.seen.has(order.id)) {
        row.seen.add(order.id);
        row.orders += 1;
        row.orderNumbers.push(orderLabel(order));
      }
    }
  }

  const list = [...rows.values()].sort(
    (a, b) => b.quantity - a.quantity || a.rank - b.rank || a.name.localeCompare(b.name) || (a.size ?? "").localeCompare(b.size ?? ""),
  );
  const plain = (r: (typeof list)[number]): KitShipRow => ({
    key: r.key,
    name: r.name,
    size: r.size,
    quantity: r.quantity,
    orders: r.orders,
    orderNumbers: r.orderNumbers,
  });
  return {
    kits: list.filter((r) => r.kit).map(plain),
    other: list.filter((r) => !r.kit).map(plain),
    orderCount: orders.length,
    itemCount,
  };
}
