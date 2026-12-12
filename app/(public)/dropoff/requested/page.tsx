import Link from "next/link";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PANEL, PANEL_TITLE, Eyebrow, PAGE_TITLE } from "@/components/account/portal";
import { cta } from "@/components/brand";
import { formatDropoffTime, loadDropoffAppointment } from "@/components/dropoff/appointment-card";

export const metadata: Metadata = {
  title: "Request received | The Card Doc",
  robots: { index: false },
};

export const dynamic = "force-dynamic";

type OrderRow = { id: string; order_number: string | number; customer_email: string | null; payment_status: string | null };

/** The order by its number, in every stored format (as /orders/[orderNumber] looks it up). */
async function findOrder(raw: string): Promise<OrderRow | null> {
  let n = raw.trim();
  if (n.startsWith("R")) n = n.slice(1);
  if (n.startsWith("K")) return null; // kit orders have no drop-off
  if (n.startsWith("CD-")) n = n.slice(3);
  else if (n.startsWith("CD")) n = n.slice(2);
  if (!n) return null;
  const num = parseInt(n, 10);
  const admin = createAdminClient();
  for (const candidate of new Set<string | number>([`CD-${n}`, n, ...(isNaN(num) ? [] : [num])])) {
    const { data } = await admin.from("orders").select("id, order_number, customer_email, payment_status").eq("order_number", candidate).maybeSingle();
    if (data) return data as OrderRow;
  }
  return null;
}

/**
 * Who may see the order's details here, the same ways its order pages allow:
 * the order's email in the address (as /orders/[orderNumber]?email=), or the
 * signed-in owner with a confirmed account email (as /account/orders/[id]).
 * An order with no email recorded is shown to no one here.
 */
async function mayView(order: OrderRow, emailParam: string): Promise<boolean> {
  const owner = order.customer_email?.trim().toLowerCase();
  if (!owner) return false;
  if (emailParam && emailParam === owner) return true;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    return !!user?.email_confirmed_at && user.email?.trim().toLowerCase() === owner;
  } catch {
    return false;
  }
}

export default async function DropoffRequestedPage({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; email?: string }>;
}) {
  const { order: orderParam, email: rawEmail } = await searchParams;
  const email = (rawEmail ?? "").trim().toLowerCase();

  const order = orderParam ? await findOrder(orderParam) : null;
  const allowed = order ? await mayView(order, email) : false;
  const appt = allowed && order ? await loadDropoffAppointment(order.id) : null;

  const label = order && /^\d+$/.test(String(order.order_number)) ? `R${order.order_number}` : order ? String(order.order_number) : null;
  const cashDue = appt?.payment === "cash" && order?.payment_status !== "paid";
  const orderHref = allowed && order
    ? email ? `/orders/${encodeURIComponent(String(order.order_number))}?email=${encodeURIComponent(email)}` : `/account/orders/${order.id}`
    : "/track";

  return (
    <section className="surface-chalk min-h-[70vh]">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-14 sm:px-6 md:py-20">
        <div>
          <Eyebrow>Drop off</Eyebrow>
          <h1 className={PAGE_TITLE}>Request received</h1>
          {appt && label && <p className="mt-3 text-[15px] text-ink-soft">Order {label}</p>}
        </div>

        <div className={PANEL}>
          {appt ? (
            <>
              <p className="label-caps text-[13px] text-ink-soft">Requested time</p>
              <p className="mt-1 font-heading text-[1.75rem] leading-none font-black text-ink">{formatDropoffTime(appt.slot_start)}</p>
              <p className="mt-1 text-sm text-ink-soft">New York time</p>
            </>
          ) : (
            <p className="text-[15px] text-ink">
              Thanks, we got your drop-off request. Check your email for the details.
            </p>
          )}

          <h2 className={`${PANEL_TITLE} mt-6 mb-3`}>What happens next</h2>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-[15px] text-ink">
            <li>We review your requested time. It isn&apos;t confirmed until we approve it.</li>
            <li>Once approved, we email you the exact drop-off address in Ridgewood, NJ (and text you if you opted in).</li>
            <li>We send a reminder 30 minutes before your time.</li>
            <li>
              {appt
                ? cashDue
                  ? "Pay in cash when you drop off, before work starts."
                  : appt.payment === "online" && order?.payment_status !== "paid"
                    ? "Payment is due online, before work starts."
                    : "Bring your cards at your confirmed time."
                : "Payment is due up front: online now, or in cash when you drop off your cards, before any work starts."}
            </li>
          </ol>
        </div>

        <div>
          <Link href={orderHref} className={cta({ tone: "ink", size: "md" })}>
            {allowed ? "View your order" : "Track your order"}
          </Link>
        </div>
      </div>
    </section>
  );
}
