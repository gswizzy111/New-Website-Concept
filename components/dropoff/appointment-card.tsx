import "server-only";
import Link from "next/link";
import { MapPin } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { PANEL, PANEL_TITLE, PORTAL_LINK, StatusPill } from "@/components/account/portal";
import { cta } from "@/components/brand";
import { PICKUP_OPTION_LINE } from "@/lib/pickup";

/**
 * The drop-off appointment on a customer's order page (docs/dropoff/SPEC.md).
 * Render it only AFTER the page's own access check has passed: it loads the
 * appointment with the admin client by order id. The exact address (server-only
 * env, lib/dropoff/address.ts) is read and rendered only once the appointment
 * is approved, so it never reaches the page source of any other state.
 */

type Appointment = {
  id: string;
  kind?: string | null;
  slot_start: string;
  status: "requested" | "approved" | "declined" | "cancelled" | "expired";
  payment: "online" | "cash" | "none";
};

const STATUS: Record<Appointment["status"], { label: string; tone: "sun" | "success" | "danger" | "muted" }> = {
  requested: { label: "Requested, awaiting approval", tone: "sun" },
  approved:  { label: "Confirmed", tone: "success" },
  declined:  { label: "Declined", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "muted" },
  expired:   { label: "Expired", tone: "muted" },
};

/** "Sat, Dec 13 at 11:15 AM" in New York time. */
export function formatDropoffTime(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  return `${day} at ${time}`;
}

/**
 * The order's newest drop-off appointment, or with `which` "pickup" its newest
 * pickup (lib/pickup.ts), or null (none, or the read failed).
 */
export async function loadDropoffAppointment(orderId: string, which: "dropoff" | "pickup" = "dropoff"): Promise<Appointment | null> {
  try {
    const q = createAdminClient()
      .from("dropoff_appointments")
      .select("id, kind, slot_start, status, payment")
      .eq("order_id", orderId);
    const { data } = await (which === "pickup" ? q.eq("kind", "pickup") : q.neq("kind", "pickup"))
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return (data as Appointment | null) ?? null;
  } catch {
    return null;
  }
}

function paymentLine(appt: Appointment, paid: boolean): { method: string; due: string | null } {
  if (appt.payment === "cash") {
    return paid
      ? { method: "Cash at drop-off", due: null }
      : { method: "Cash at drop-off", due: "Pay in cash when you drop off, before work starts" };
  }
  return paid
    ? { method: "Paid online", due: null }
    : { method: "Online", due: "Payment is still due online, before work starts" };
}

export async function DropoffAppointmentCard({
  orderId,
  paymentStatus,
  appointment,
  pickup = false,
}: {
  orderId: string;
  /** orders.payment_status */
  paymentStatus: string | null | undefined;
  /** Already loaded (skips the read) */
  appointment?: Appointment | null;
  /** The order's pickup in Ridgewood (orders.return_method 'pickup') instead of its drop-off */
  pickup?: boolean;
}) {
  const appt = appointment === undefined ? await loadDropoffAppointment(orderId, pickup ? "pickup" : "dropoff") : appointment;
  if (pickup) return <PickupCard appt={appt} />;
  if (!appt) return null;

  const status = STATUS[appt.status] ?? STATUS.expired;
  const pay = paymentLine(appt, paymentStatus === "paid");
  const approved = appt.status === "approved";
  // Only an approved appointment ever reads the exact address
  const address = approved ? getDropoffAddress() : null;
  const directions = address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}` : null;

  return (
    <section aria-labelledby="dropoff-appt-h" className={PANEL} data-dropoff-appointment>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="dropoff-appt-h" className={PANEL_TITLE}>Drop-off Appointment</h2>
        <StatusPill tone={status.tone}>{status.label}</StatusPill>
      </div>

      <dl className="flex flex-col gap-3 text-[15px]">
        <div>
          <dt className="label-caps text-[13px] text-ink-soft">Date and time</dt>
          <dd className="font-semibold text-ink">{formatDropoffTime(appt.slot_start)} (New York time)</dd>
        </div>
        <div>
          <dt className="label-caps text-[13px] text-ink-soft">Payment</dt>
          <dd className="font-semibold text-ink">{pay.method}</dd>
          {pay.due && <dd className="text-sm text-ink-soft">{pay.due}</dd>}
        </div>
      </dl>

      {appt.status === "requested" && (
        <p className="mt-4 text-sm text-ink-soft">
          We&apos;ll email you once your time is approved, with the exact drop-off address in Ridgewood, NJ.
        </p>
      )}

      {approved && (
        <div className="mt-5 rounded-[14px] bg-cobalt-wash px-4 py-3">
          <p className="label-caps text-[13px] text-cobalt-deep">Drop-off address</p>
          {address ? (
            <>
              <p className="mt-1 flex items-start gap-2 text-[15px] font-semibold text-ink">
                <MapPin aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
                {address}
              </p>
              <a href={directions!} target="_blank" rel="noopener noreferrer" className={cta({ tone: "ink", size: "sm", className: "mt-3" })}>
                Get directions
              </a>
            </>
          ) : (
            <p className="mt-1 text-[15px] text-ink">We&apos;ll send the exact address separately.</p>
          )}
        </div>
      )}

      {appt.status === "declined" && (
        <p className="mt-4 text-sm text-ink-soft">
          That time didn&apos;t work for us, and your order is not lost.{" "}
          <Link href="/dropoff/reschedule" className={PORTAL_LINK}>Use the link in your email to pick a new time.</Link>
        </p>
      )}

      {appt.status === "expired" && (
        <p className="mt-4 text-sm text-ink-soft">This request expired before payment went through, so the time was released.</p>
      )}
    </section>
  );
}

/**
 * The order's pickup in Ridgewood (lib/pickup.ts): before a time is requested,
 * how it works; then the requested or confirmed time, and the exact address
 * only once approved (read here, on the server, only then).
 */
function PickupCard({ appt }: { appt: Appointment | null }) {
  const status = appt ? STATUS[appt.status] ?? STATUS.expired : null;
  const approved = appt?.status === "approved";
  const address = approved ? getDropoffAddress() : null;
  const directions = address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}` : null;

  return (
    <section aria-labelledby="pickup-appt-h" className={PANEL} data-pickup-appointment>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="pickup-appt-h" className={PANEL_TITLE}>Pickup in Ridgewood, NJ</h2>
        {status && <StatusPill tone={status.tone}>{status.label}</StatusPill>}
      </div>

      {!appt || appt.status === "cancelled" || appt.status === "expired" ? (
        <p className="text-[15px] text-ink-soft">{PICKUP_OPTION_LINE}</p>
      ) : (
        <dl className="flex flex-col gap-3 text-[15px]">
          <div>
            <dt className="label-caps text-[13px] text-ink-soft">Date and time</dt>
            <dd className="font-semibold text-ink">{formatDropoffTime(appt.slot_start)} (New York time)</dd>
          </div>
        </dl>
      )}

      {appt?.status === "requested" && (
        <p className="mt-4 text-sm text-ink-soft">
          We&apos;ll email you once your time is approved, with the exact pickup address in Ridgewood, NJ.
        </p>
      )}

      {approved && (
        <div className="mt-5 rounded-[14px] bg-cobalt-wash px-4 py-3">
          <p className="label-caps text-[13px] text-cobalt-deep">Pickup address</p>
          {address ? (
            <>
              <p className="mt-1 flex items-start gap-2 text-[15px] font-semibold text-ink">
                <MapPin aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
                {address}
              </p>
              <a href={directions!} target="_blank" rel="noopener noreferrer" className={cta({ tone: "ink", size: "sm", className: "mt-3" })}>
                Get directions
              </a>
            </>
          ) : (
            <p className="mt-1 text-[15px] text-ink">We&apos;ll send the exact address separately.</p>
          )}
        </div>
      )}

      {appt?.status === "declined" && (
        <p className="mt-4 text-sm text-ink-soft">
          That time didn&apos;t work for us, and your cards are safe with us. Use the link in your email to pick a new time.
        </p>
      )}
    </section>
  );
}
