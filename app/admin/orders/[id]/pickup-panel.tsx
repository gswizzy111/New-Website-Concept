import { createAdminClient } from "@/lib/supabase/admin";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { formatSlot } from "@/lib/dropoff/area";
import { PICKUP_ADMIN_LABEL } from "@/lib/pickup";
import { SendPickupLinkButton } from "./send-pickup-link-button";

/**
 * The return method of an order picked up in Ridgewood (orders.return_method
 * 'pickup', lib/pickup.ts): no return label is bought. Shows whether the
 * "ready for pickup" link went, the pickup appointment (approved on
 * /admin/dropoffs) and a button to send a fresh link. After the pickup the
 * admin sets the order to Delivered with the status buttons.
 */
export async function PickupPanel({ orderId, status, readySentAt }: { orderId: string; status: string | null; readySentAt: string | null }) {
  const { data } = await createAdminClient()
    .from("dropoff_appointments")
    .select("id, slot_start, status")
    .eq("order_id", orderId)
    .eq("kind", "pickup")
    .order("created_at", { ascending: false })
    .limit(1);
  const appt = (data?.[0] ?? null) as { id: string; slot_start: string; status: string } | null;
  const sent = readySentAt ? new Date(readySentAt).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;

  return (
    <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm" data-pickup-order>
      <p className="font-bold text-blue-900">Return: {PICKUP_ADMIN_LABEL}</p>
      <p className="mt-0.5 text-xs text-blue-900">No return label is bought for this order. Once the customer has their cards, set the order to Delivered.</p>
      <p className="mt-1.5 text-xs text-blue-900">
        {sent ? `Pickup link sent ${sent} (New York time).` : status === "completed" ? "Pickup link not sent yet." : "The pickup link goes to the customer when the order is Completed."}
        {appt ? (
          <>
            {" "}Pickup {appt.status === "approved" ? "confirmed" : appt.status}: {formatSlot(appt.slot_start)}.{" "}
            <AdminLink href="/admin/dropoffs" className="font-semibold underline underline-offset-2">Drop-offs</AdminLink>
          </>
        ) : sent ? " No pickup time requested yet." : ""}
      </p>
      <SendPickupLinkButton orderId={orderId} again={!!sent} />
    </div>
  );
}
