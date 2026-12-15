import { AdminLink } from "@/components/admin-ui/admin-link";
import type { KitShipBreakdown, KitShipRow } from "@/lib/kit-ship-breakdown";

/**
 * The Kit Orders page's To Ship tab: how many of each kit and item the
 * orders waiting to ship need ("11× The Official Card Doc Restoration Kit"),
 * kits first, with the orders each is in. lib/kit-ship-breakdown.ts adds it up.
 */
/** The anchor of a kit order's row on Kits That Have to Go Out: "K1201" -> "order-K1201". */
export function kitOrderAnchor(label: string): string {
  return `order-${label.replace(/^#/, "")}`;
}

export function KitsToShip({ breakdown, linkOrders = false }: { breakdown: KitShipBreakdown; linkOrders?: boolean }) {
  const { kits, other, orderCount, itemCount } = breakdown;

  if (orderCount === 0) {
    return (
      <div data-kits-to-ship="empty" className="bg-white rounded-xl border border-border p-12 text-center">
        <p className="font-heading font-black text-lg text-foreground">Nothing to ship</p>
        <p className="text-sm text-muted-foreground mt-1">No kit orders are waiting to ship.</p>
      </div>
    );
  }

  return (
    <div data-kits-to-ship className="flex flex-col gap-6">
      <div className="bg-white rounded-xl border border-border p-5 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Waiting to ship</p>
          <p data-kits-to-ship-total className="font-heading font-black text-2xl text-foreground mt-1">
            {orderCount} {orderCount === 1 ? "order" : "orders"} · {itemCount} {itemCount === 1 ? "item" : "items"}
          </p>
          <p className="text-sm text-muted-foreground mt-1">Kits being packed and paid kits without a label: the same orders as the Ship Queue.</p>
        </div>
        <AdminLink href="/admin/ship-queue" className="text-sm font-bold text-primary hover:underline min-h-11 inline-flex items-center shrink-0">
          Open the Ship Queue →
        </AdminLink>
      </div>

      {kits.length > 0 && <BreakdownList id="kits" title="Kits" rows={kits} linkOrders={linkOrders} />}
      {other.length > 0 && <BreakdownList id="other" title="Tools and supplies" rows={other} linkOrders={linkOrders} />}
    </div>
  );
}

function BreakdownList({ id, title, rows, linkOrders }: { id: string; title: string; rows: KitShipRow[]; linkOrders: boolean }) {
  const total = rows.reduce((n, r) => n + r.quantity, 0);
  return (
    <section aria-labelledby={`to-ship-${id}`} className="bg-white rounded-xl border border-border overflow-hidden">
      <div className="flex items-baseline justify-between gap-3 px-5 py-3 border-b border-border bg-secondary/40">
        <h2 id={`to-ship-${id}`} className="font-heading font-black text-lg text-foreground">{title}</h2>
        <span className="text-sm font-semibold text-muted-foreground tabular-nums">{total} total</span>
      </div>
      <ul className="divide-y divide-border">
        {rows.map((r) => (
          <li key={r.key} data-to-ship-row className="flex items-start gap-4 px-5 py-4">
            <span data-to-ship-qty className="font-heading font-black text-3xl leading-none tabular-nums text-foreground w-14 shrink-0">
              {r.quantity}×
            </span>
            <div className="min-w-0">
              <p className="font-bold text-foreground break-words">
                <span data-to-ship-name>{r.name}</span>
                {r.size && <span className="ml-2 inline-block text-xs font-bold px-2 py-0.5 rounded-full bg-secondary text-foreground align-middle">{r.size}</span>}
              </p>
              <p className="text-xs text-muted-foreground mt-1 break-words">
                {r.orders === 1 ? "1 order" : `${r.orders} orders`}:{" "}
                {linkOrders
                  ? r.orderNumbers.map((label, i) => (
                      <span key={label}>
                        {i > 0 && ", "}
                        <a href={`#${kitOrderAnchor(label)}`} className="font-semibold text-primary hover:underline">{label}</a>
                      </span>
                    ))
                  : r.orderNumbers.join(", ")}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
