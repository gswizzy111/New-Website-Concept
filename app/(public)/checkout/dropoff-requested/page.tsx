import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, CalendarClock } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatSlot } from "@/lib/dropoff/area";
import { cta } from "@/components/brand";
import { ClearSavedOrder } from "@/components/order-builder/saved-order";
import { formatCurrency } from "@/lib/utils";

/**
 * "Request received": where a restoration order paying cash at a drop-off
 * lands (app/api/checkout/route.ts; docs/dropoff/SPEC.md). Never the exact
 * address: it goes out only once the time is approved. `token` is the
 * appointment's id (unguessable; the parameter name keeps analytics off this
 * tab, lib/tracking-guard.ts).
 */
export const metadata: Metadata = { title: "Drop-off request received", robots: { index: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Appointment = {
  slot_start: string;
  status: string;
  payment: string;
  kind: string;
  orders: { order_number: string | number | null; total_cents: number | null } | null;
};

export default async function DropoffRequestedPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const token = (await searchParams).token;
  let appt: Appointment | null = null;
  if (token && UUID.test(token)) {
    const { data } = await createAdminClient()
      .from("dropoff_appointments")
      .select("slot_start, status, payment, kind, orders:orders!dropoff_appointments_order_id_fkey(order_number, total_cents)")
      .eq("id", token)
      .maybeSingle();
    appt = (data as unknown as Appointment | null) ?? null;
  }
  const order = appt?.orders ?? null;
  const cash = appt?.payment === "cash";

  return (
    <section className="surface-cobalt relative isolate flex min-h-[70vh] flex-1 items-center overflow-hidden">
      {/* The order is placed: the order builder's kept answers go (saved-order.ts) */}
      {appt?.kind === "restoration" && <ClearSavedOrder />}
      <span aria-hidden className="halftone-dots -right-[10%] -top-[20%] h-[130%] w-[64%]" />
      <div className={appt ? "wrap grid items-center gap-x-16 gap-y-12 py-16 md:py-24 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]" : "wrap py-20 md:py-28"}>
        <div className={appt ? "min-w-0 text-center lg:text-left" : "min-w-0 text-center"}>
          <span
            aria-hidden
            className={`sticker-pop mx-auto grid size-20 place-items-center rounded-full bg-sun text-ink shadow-[0_0_0_4px_var(--white),var(--pop-shadow)] md:size-24 ${appt ? "lg:mx-0" : ""}`}
            style={{ ["--d" as string]: 120 }}
          >
            <CalendarClock className="size-10 md:size-12" strokeWidth={2.25} />
          </span>
          <h1 className="hero-in display-lg mt-9 text-white" style={{ ["--d" as string]: 200 }}>
            Request received
          </h1>
          {order?.order_number != null && (
            <p className="hero-in mt-6 inline-flex items-center gap-3 rounded-full bg-ink/35 py-2 pr-5 pl-2 text-[15px] font-bold text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.22)]" style={{ ["--d" as string]: 280 }}>
              <span className="rounded-full bg-sun px-3 py-1 text-ink">Order</span>
              <span className="font-display text-[22px] font-black tracking-[0.02em] tabular-nums">#{order.order_number}</span>
            </p>
          )}
          <p className={`hero-in lead mx-auto mt-5 text-[#e6ebff] ${appt ? "lg:mx-0" : ""}`} style={{ ["--d" as string]: 340 }}>
            {appt
              ? "Your drop-off time is a request until we approve it. We'll email you once it's approved, with the exact address in Ridgewood, NJ."
              : "We couldn't find this drop-off request. Check your email for its details."}
          </p>
          {!appt && (
            <div className="hero-in mt-10 flex justify-center" style={{ ["--d" as string]: 400 }}>
              <Link href="/" className={cta({ size: "lg" })}>
                Back to Home
                <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
              </Link>
            </div>
          )}
        </div>

        {appt && (
          <div className="hero-in panel min-w-0 p-6 md:p-8" style={{ ["--d" as string]: 380 }}>
            <dl className="mb-7 flex flex-col gap-4 rounded-[18px] bg-cobalt-wash p-5 md:p-6">
              <div>
                <dt className="text-sm font-semibold text-ink-soft">Requested time</dt>
                <dd className="text-[17px] font-bold text-ink">{formatSlot(appt.slot_start)}</dd>
              </div>
              <div>
                <dt className="text-sm font-semibold text-ink-soft">Payment</dt>
                <dd className="text-[15px] leading-relaxed text-ink">
                  {cash
                    ? `Cash at drop-off${order?.total_cents != null ? `: ${formatCurrency(order.total_cents)}` : ""}. Payment is due up front, when you hand over your cards, before any work starts.`
                    : "Online"}
                </dd>
              </div>
            </dl>
            <div className="flex w-full flex-col gap-3.5">
              {order?.order_number != null && (
                <Link href={`/orders/${order.order_number}`} className={cta({ size: "lg", className: "w-full" })}>
                  Track Your Order
                  <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
                </Link>
              )}
              <Link href="/" className={cta({ tone: "outline", size: "lg", className: "w-full" })}>
                Back to Home
              </Link>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
