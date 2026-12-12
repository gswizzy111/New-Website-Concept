import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createDropoffRequest } from "@/lib/dropoff/booking";
import { sendDropoffRequestReceived } from "@/lib/dropoff/notify";
import { dropoffSwitchEligibility } from "@/lib/dropoff/switch";
import { z } from "zod";

// "Switch to drop-off" on an order in the customer's account: request a time to
// hand the cards over instead of shipping them (lib/dropoff/switch.ts). The
// order keeps its inbound_method until an admin approves the request.

const Body = z.object({ slot_iso: z.string().min(10).max(40) });

const NOT_ELIGIBLE: Record<string, string> = {
  not_awaiting: "This order can't be switched to a drop-off anymore.",
  method: "This order can't be switched to a drop-off.",
  received: "We've already received cards for this order.",
  scanned: "Your package is already on its way to us, so it can't be switched to a drop-off.",
  active: "This order already has a drop-off request.",
  error: "We couldn't check this order. Please try again in a moment.",
};

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });

  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Choose a drop-off time." }, { status: 400 });

  const { id } = await params;
  const admin = createAdminClient();

  const { data: order } = await admin
    .from("orders")
    .select("id, order_number, status, payment_status, inbound_method, inbound_tracking_number, inbound_carrier, restoration_tier, customer_name, customer_email, customer_phone")
    .eq("id", id)
    .single();

  if (!order) return Response.json({ error: "Order not found" }, { status: 404 });
  // Only the owner: a confirmed account email equal to the order's email (both must exist)
  const accountEmail = user.email_confirmed_at ? user.email?.trim().toLowerCase() : undefined;
  if (!accountEmail || order.customer_email?.trim().toLowerCase() !== accountEmail) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const eligibility = await dropoffSwitchEligibility(admin, order);
  if (!eligibility.eligible) {
    return Response.json({ error: NOT_ELIGIBLE[eligibility.reason] ?? NOT_ELIGIBLE.method, code: "NOT_ELIGIBLE" }, { status: eligibility.reason === "error" ? 503 : 409 });
  }

  // The cards they'll bring: the order's own cards
  const { data: cards, error: cardsErr } = await admin
    .from("cards")
    .select("card_name, card_set, card_year, estimated_value_cents, notes, status")
    .eq("order_id", id)
    .order("created_at");
  if (cardsErr) return Response.json({ error: NOT_ELIGIBLE.error }, { status: 503 });

  const paid = order.payment_status === "paid";
  const booked = await createDropoffRequest({
    kind: order.restoration_tier === "prep" ? "prep" : "restoration",
    orderId: order.id,
    payment: paid ? "online" : "cash",
    slotIso: parsed.data.slot_iso,
    customerName: order.customer_name ?? "",
    customerEmail: order.customer_email ?? "",
    customerPhone: order.customer_phone ?? null,
    // Texts follow the consent saved with the order (lib/dropoff/notify.ts)
    smsConsent: false,
    cards: (cards ?? [])
      .filter((c) => c.status !== "refunded")
      .map((c) => ({
        name: c.card_name ?? "",
        set: c.card_set ?? undefined,
        year: c.card_year ?? undefined,
        value_cents: c.estimated_value_cents ?? undefined,
        notes: c.notes ?? undefined,
      })),
  });

  if (!booked.ok) {
    if (booked.reason === "slot_taken") {
      return Response.json({ error: "That time was just taken. Please pick another time.", code: "SLOT_TAKEN" }, { status: 409 });
    }
    if (booked.reason === "invalid_slot") {
      return Response.json({ error: "That time isn't available. Please pick another time.", code: "INVALID_SLOT" }, { status: 400 });
    }
    if (booked.reason === "preview") {
      return Response.json({ error: "Drop-off requests aren't available in preview." }, { status: 503 });
    }
    return Response.json({ error: "We couldn't save your request. Please try again." }, { status: 500 });
  }

  // Mark it a switch; the one-active-switch-per-order index refuses a second
  // concurrent request here, which is then cancelled
  const { error: markErr } = await admin
    .from("dropoff_appointments")
    .update({ switched_from: order.inbound_method })
    .eq("id", booked.id);
  if (markErr) {
    await admin.from("dropoff_appointments").update({ status: "cancelled" }).eq("id", booked.id).eq("status", "requested");
    if (markErr.code === "23505") return Response.json({ error: NOT_ELIGIBLE.active, code: "NOT_ELIGIBLE" }, { status: 409 });
    console.error("dropoff switch: could not mark the request", markErr.message);
    return Response.json({ error: "We couldn't save your request. Please try again." }, { status: 500 });
  }

  await admin.from("order_events").insert({
    created_by: "customer",
    order_id: order.id,
    event_type: "dropoff_switch_requested",
    description: `Customer asked to drop off instead of ${order.inbound_method === "buy_label" ? "using the prepaid label" : "shipping"}`,
  }).then(({ error }) => {
    if (error) console.error("dropoff switch: event not logged", error.message);
  });

  const { data: appt } = await admin.from("dropoff_appointments").select("*").eq("id", booked.id).maybeSingle();
  if (appt) {
    try {
      const sent = await sendDropoffRequestReceived(appt as Parameters<typeof sendDropoffRequestReceived>[0]);
      if (sent.email === "error") console.error("dropoff switch: request-received email failed for", booked.id);
    } catch (e) {
      console.error("dropoff switch: request-received message failed", e);
    }
  }

  return Response.json({ ok: true, id: booked.id });
}
