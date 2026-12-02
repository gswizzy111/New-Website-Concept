import { createAdminClient } from "@/lib/supabase/admin";
import { shippo } from "@/lib/shippo";
import { isAdmin } from "@/lib/admin-auth";
import { adminActor } from "@/lib/admin-actor";
import { fetchAll } from "@/lib/fetch-all";
import { latestShippedBags, shipmentsMissingTracking } from "@/lib/intake/shipping/bag-shipments";
import { isPackageLead } from "@/lib/intake/shipping/types";

type LabelOrder = { id: string; order_number: string; return_label_url: string | null };

export async function POST() {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  // The admin who pressed Sync: the history lines' created_by (their text is shown to the customer, so it doesn't name them)
  const by = await adminActor();

  const admin = createAdminClient();

  // Find all shipped_back orders with no tracking number but with a return label URL
  // (paged: a select returns at most 1,000 rows), and bag labels with no tracking yet
  const [ordersToFix, bagsToFix] = await Promise.all([
    fetchAll<LabelOrder>((from, to) => admin
      .from("orders")
      .select("id, order_number, return_label_url")
      .eq("status", "shipped_back")
      .is("tracking_number", null)
      .not("return_label_url", "is", null)
      .order("id")
      .range(from, to)).catch((err) => { console.error("[sync-return-tracking] orders not read:", err instanceof Error ? err.message : err); return [] as LabelOrder[]; }),
    shipmentsMissingTracking(admin),
  ]);

  if (ordersToFix.length === 0 && bagsToFix.length === 0) {
    return Response.json({ updated: 0, noLabel: 0, message: "Nothing to sync." });
  }

  // Orders shipped bag by bag: return_label_url is their FIRST package's
  // label, so their tracking comes from the LAST package to leave (both
  // sites mark an order delivered from orders.tracking_number alone)
  const bagOrders = await latestShippedBags(admin, ordersToFix.map((o) => o.id));

  // Also count orders with no label at all (can't auto-fix these)
  const { count: noLabelCount } = await admin
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("status", "shipped_back")
    .is("tracking_number", null)
    .is("return_label_url", null);

  // Build a map of labelUrl → trackingNumber by paginating through Shippo transactions
  const labelToTracking = new Map<string, string>();
  for (let page = 1; page <= 15; page++) {
    try {
      const txList = await shippo.transactions.list({ page, results: 100 });
      for (const tx of txList.results ?? []) {
        if (tx.labelUrl && tx.trackingNumber) {
          labelToTracking.set(tx.labelUrl, tx.trackingNumber);
        }
      }
      if (!txList.next) break;
    } catch {
      break;
    }
  }

  const results: { order_number: string; tracking: string | null; status: "updated" | "no_match" }[] = [];

  // Bag labels first (orders shipped bag by bag): the same match, on the bag's
  // shipment; the order below then takes its last package's number
  const filledBags = new Map<string, string>();
  if (bagsToFix.length > 0) {
    const numbers = new Map<string, string>();
    const orderIds = [...new Set(bagsToFix.map((s) => s.order_id))];
    for (let i = 0; i < orderIds.length; i += 100) {
      const { data } = await admin.from("orders").select("id, order_number").in("id", orderIds.slice(i, i + 100));
      for (const o of data ?? []) numbers.set(o.id as string, String(o.order_number));
    }
    for (const s of bagsToFix) {
      const orderNumber = numbers.get(s.order_id) ?? "";
      const tracking = s.label_url ? labelToTracking.get(s.label_url) ?? null : null;
      if (!tracking) {
        results.push({ order_number: orderNumber, tracking: null, status: "no_match" });
        continue;
      }
      const { data: filled, error } = await admin.from("bag_shipments")
        .update({ tracking_number: tracking }).eq("id", s.id).is("tracking_number", null).select("id");
      if (error || !filled?.length) continue;
      filledBags.set(s.id, tracking);
      // Bags shipped together share one label: the customer's timeline gets one line, from the row that bought it
      if (!isPackageLead(s)) {
        results.push({ order_number: orderNumber, tracking, status: "updated" });
        continue;
      }
      await admin.from("order_events").insert({
        order_id: s.order_id,
        event_type: "tracking_synced",
        description: `Return tracking number synced from Shippo: ${tracking}`,
        is_customer_visible: s.status === "shipped",
        created_by: by,
      });
      results.push({ order_number: orderNumber, tracking, status: "updated" });
    }
  }

  // Match and update each order
  if (bagOrders.failed) console.error("[sync-return-tracking] bag shipments unreadable: orders not filled this run");
  for (const order of bagOrders.failed ? [] : ordersToFix) {
    let tracking: string | null;
    if (bagOrders.byOrder.has(order.id)) {
      const last = bagOrders.byOrder.get(order.id) ?? null;
      tracking = last
        ? last.tracking_number ?? filledBags.get(last.id) ?? (last.label_url ? labelToTracking.get(last.label_url) ?? null : null)
        : null;
    } else {
      tracking = order.return_label_url ? labelToTracking.get(order.return_label_url) ?? null : null;
    }

    if (tracking) {
      const { data: filled, error } = await admin.from("orders").update({ tracking_number: tracking })
        .eq("id", order.id).is("tracking_number", null).select("id");
      if (error || !filled?.length) {
        results.push({ order_number: order.order_number, tracking: null, status: "no_match" });
        continue;
      }
      await admin.from("order_events").insert({
        order_id: order.id,
        event_type: "tracking_synced",
        description: `Return tracking number synced from Shippo: ${tracking}`,
        is_customer_visible: true,
        created_by: by,
      });
      results.push({ order_number: order.order_number, tracking, status: "updated" });
    } else {
      results.push({ order_number: order.order_number, tracking: null, status: "no_match" });
    }
  }

  const updated = results.filter((r) => r.status === "updated").length;
  const noMatch = results.filter((r) => r.status === "no_match").length;

  return Response.json({
    updated,
    noMatch,
    noLabel: noLabelCount ?? 0,
    results,
  });
}
