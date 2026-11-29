import { createAdminClient } from "@/lib/supabase/admin";
import { SignedAgreements, type SignedAgreement } from "@/components/admin-ui/signed-agreements";
import { thumbnail } from "@/lib/thumbnail";
import { cachedTrackingStatus, type TrackingSnapshot } from "@/lib/tracking-cache";
import { ORDER_STATUSES, STATUS_TIMELINE, type OrderStatus } from "@/lib/constants";
import { formatCurrency } from "@/lib/utils";
import { INSTAGRAM_FEATURE_CENTS } from "@/lib/order-totals";
import Link from "next/link";
import { notFound } from "next/navigation";
import { StatusUpdater } from "./status-updater";
import { PhotoUploader } from "./photo-uploader";
import { CompletionNotesEditor } from "./completion-notes-editor";
import { ReturnLabelButton } from "./return-label-button";
import { CheckpointAdder } from "./checkpoint-adder";
import { InboundTrackingEditor } from "./inbound-tracking-editor";
import { OrderEditor } from "./order-editor";
import { CustomerEditor } from "./customer-editor";
import { SmsPanel } from "./sms-panel";
import { DeleteOrderButton } from "./delete-order-button";
import { CardCompletionToggle } from "./card-completion-toggle";
import { AdminCardEditor } from "./admin-card-editor";
import { AddCardButton } from "./add-card-button";
import { ReferencePhoto } from "./reference-photo";
import { RefundPanel } from "@/components/admin-ui/refund-panel";
import { CardRefundBadge } from "@/components/admin-ui/refund-badge";
import { REFUNDED_CARD_NOTE, cardDoneCount, cardRefundBadge, isCardRefunded } from "@/lib/card-refund-badge";
import { DNG_BADGE_CLASSES, DNG_NOTE, isDngCard } from "@/lib/intake/no-work";
import { DNG_TIER, DNG_TIER_NAME } from "@/lib/intake/codes";
import { DngBadge } from "@/components/intake/dng-badge";
import { loadRefundPanel } from "@/lib/refund-facts";
import { RestorationStageUpdater } from "./restoration-stage-updater";
import { PregradePanel } from "./pregrade-panel";
import { currentStepsOf } from "@/lib/intake/stage-plan";
import { PREGRADE_SERVICE_IDS, pregradeCount } from "@/lib/pregrade";
import { trackingCarrier } from "@/lib/tracking-carrier";
import { ResendConfirmationButton } from "./resend-confirmation-button";
import { AccountInviteButton } from "./account-invite-button";
import { PaymentMethodEditor } from "./payment-method-editor";
import { TierSwitcher } from "./tier-switcher";
import { RESTORATION_TIERS } from "@/lib/restoration-tiers";
import { RegenerateLabelButton } from "./regenerate-label-button";
import { requireAdmin } from "@/lib/admin-auth";
import { openProblemsFor } from "@/lib/email-problems";
import { PROBLEM_LABELS, problemAdvice } from "@/lib/email-problem-labels";
import { AgreementsPanel, type PanelCard } from "./agreements-panel";
import { cardGate, gateFacts, type GateCard } from "@/lib/work-gates";
import { labelHref } from "@/lib/label-link";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { OrderBagsPanel } from "@/components/intake/order-bags-panel";
import { PrintOrderLabels } from "@/components/intake/print-order-labels";
import { OrderBagLabels } from "@/components/intake/order-bag-labels";
import { packagesPaidFor } from "@/lib/intake/packing-view";
import { LabelHistory } from "@/components/intake/label-history";
import { isRefundedOrder } from "@/lib/intake/refunded-order";
import { paidOnlineLater } from "@/lib/show-dropoff-pricing";
import { InboundLabelsPanel, type PanelEntry } from "./inbound-labels-panel";
import { loadInboundLabels } from "@/lib/inbound-labels/data";
import { extraLabelTracking } from "@/lib/inbound-labels/tracking";
import { siteUrl } from "@/lib/site-url";
import {
  NOT_SET_UP_TEXT, anotherPackageLines, dollars, extraLabelPath, inboundInsuranceCents, inboundLabelEntries, labelRefusal, paidInboundService,
} from "@/lib/inbound-labels/rules";
import { loadPaymentLinkPanel } from "@/lib/payment-links";
import { PaymentLinkPanel } from "./payment-link-panel";

export const dynamic = "force-dynamic";

function shippoCarrierToken(provider: string): string {
  const map: Record<string, string> = {
    USPS: "usps", FedEx: "fedex", UPS: "ups",
    DHLExpress: "dhl_express", "DHL Express": "dhl_express", DHL: "dhl",
  };
  return map[provider] ?? provider.toLowerCase().replace(/\s+/g, "_");
}

const TRACKING_BADGE: Record<string, { label: string; cls: string }> = {
  UNKNOWN:     { label: "Label Created",   cls: "bg-gray-100 text-gray-600" },
  PRE_TRANSIT: { label: "Label Created",   cls: "bg-gray-100 text-gray-600" },
  TRANSIT:     { label: "In Transit",      cls: "bg-blue-100 text-blue-700" },
  DELIVERED:   { label: "Delivered",       cls: "bg-green-100 text-green-700" },
  RETURNED:    { label: "Returned",        cls: "bg-orange-100 text-orange-700" },
  FAILURE:     { label: "Issue",           cls: "bg-red-100 text-red-700" },
};

export default async function AdminOrderPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const admin = createAdminClient();

  const [orderRes, { data: cards }, { data: services }, { data: events }, { data: agreements }] = await Promise.all([
    admin.from("orders").select("*").eq("id", id).single(),
    admin.from("cards").select("*").eq("order_id", id),
    admin.from("order_services").select("*").eq("order_id", id),
    admin.from("order_events").select("*").eq("order_id", id).order("created_at", { ascending: false }),
    admin.from("order_agreements").select("id, kind, version, signer_name, signed_at, card_name, declared_value_cents, cards, agreement_text, ip").eq("order_id", id).order("signed_at"),
  ]);

  let order = orderRes.data;
  if (!order) notFound();

  // Each card's step now in its current round (events are newest first); a done card is at no step
  // (currentStepsOf: it shows as Done, never as the step it was at when it was marked done)
  const stageByCard = currentStepsOf(cards ?? [], events ?? []);

  // Pre-grades paid for on this order, and how many have been sent (lib/pregrade.ts)
  const pregradesPaidFor = (services ?? []).filter((s) => PREGRADE_SERVICE_IDS.includes(s.service_id)).reduce((n, s) => n + (s.quantity ?? 1), 0);
  const pregrades = pregradeCount(pregradesPaidFor, cards ?? []);
  const pregradesOwed = pregrades.owed - pregrades.done;

  // Terms of Service v1.0 and later: signatures, consents and each card's work gates
  // ...and emails to this customer that didn't arrive (Resend's webhook, lib/email-problems.ts)
  const [{ data: sigRows }, { data: consentRows }, facts, emailProblems, { data: openRefundRequest }, { data: showDropoff }, extraLabels] = await Promise.all([
    admin.from("signatures").select("id, type, order_item_id, typed_full_name, signed_at, email_verified, terms_version_id").eq("order_id", id).order("signed_at"),
    admin.from("consents").select("type, granted, granted_at").eq("order_id", id).order("granted_at"),
    gateFacts(admin, id),
    openProblemsFor(order.customer_email),
    // A refund support asked for, waiting on an admin (Refund Requests tab)
    admin.from("refund_requests").select("requested_by, reason, created_at").eq("order_id", id).in("status", ["pending", "processing"]).maybeSingle(),
    // Made from a show drop-off: its total shows here but isn't counted in revenue reports
    admin.from("show_dropoffs").select("id, dropoff_number").eq("order_id", id).limit(1).maybeSingle(),
    // Extra labels to send cards in (lib/inbound-labels; the first label stays on the order)
    loadInboundLabels(admin, id),
  ]);
  // Send payment link: the links sent, and whether a new one can go (lib/payment-links.ts);
  // Refund or cancel: what each refund gives back and keeps (lib/refund-facts.ts)
  const [linkPanel, refundPanel] = await Promise.all([
    loadPaymentLinkPanel(admin, order, events ?? [], { showDropoff: !!showDropoff }),
    loadRefundPanel(admin, order, { events: events ?? [], cards: cards ?? [], services: services ?? [] }).catch((e: unknown) => {
      console.error("[order page] refund panel not read:", e instanceof Error ? e.message : e);
      return null;
    }),
  ]);
  const versionIds = [...new Set((sigRows ?? []).map((s) => s.terms_version_id))];
  const { data: versionRows } = versionIds.length ? await admin.from("terms_versions").select("id, version").in("id", versionIds) : { data: [] };
  const versionOf = new Map((versionRows ?? []).map((v) => [v.id, v.version as string]));
  // The latest choice of each consent type
  const latestConsents = [...new Map((consentRows ?? []).map((c) => [c.type, c])).values()];
  // What a card refund can still take from the order, as the card refund route
  // checks it: nothing unless the order is still paid through Stripe, and never
  // more than the order has left
  const orderStillPaid = (order.payment_status === "paid" || order.payment_status === "partially_refunded")
    && !!(order.stripe_payment_intent_id || order.stripe_session_id);
  const orderLeftCents = orderStillPaid
    ? Math.max(0, ((order.total_cents as number) ?? 0) - ((order.refunded_cents as number) ?? 0))
    : 0;
  const panelCards: PanelCard[] = (cards ?? []).map((c) => {
    const gate = cardGate(c as GateCard, facts);
    return {
      id: c.id,
      name: c.card_name,
      valueCents: c.estimated_value_cents ?? null,
      status: c.status ?? "active",
      slabSelected: !!c.slab_removal_selected,
      cleaningStartedAt: c.cleaning_started_at ?? null,
      cleaningBy: c.cleaning_started_by ?? null,
      slabOpenedAt: c.slab_opening_started_at ?? null,
      slabBy: c.slab_opening_started_by ?? null,
      slabSignatureId: (sigRows ?? []).find((s) => s.type === "slab_removal" && s.order_item_id === c.id)?.id ?? null,
      ...gate,
      refundableCents: Math.min(gate.refundableCents, orderLeftCents),
    };
  });
  // What the customer paid for add-ons, from the order's service lines (the
  // Instagram feature was $100 before Sept 29, 2026 and $250 after)
  const instagramPaidCents = services?.find((s) => s.service_id === "instagram_feature")?.price_cents ?? INSTAGRAM_FEATURE_CENTS;
  const pregradeService = services?.find((s) => s.service_id === "pregrade");

  // Auto-sync: if a return label was purchased but status wasn't updated to shipped_back,
  // fix it now (handles labels created before the auto-ship feature was added)
  if (
    order.return_label_url &&
    order.tracking_number &&
    !["shipped_back", "delivered", "cancelled"].includes(order.status)
  ) {
    await Promise.all([
      admin.from("orders").update({ status: "shipped_back" }).eq("id", id),
      admin.from("order_events").insert({
        order_id: id,
        event_type: "status_updated",
        description: `Marked Shipped Back — return label detected. Tracking: ${order.tracking_number}`,
        is_customer_visible: true,
      }),
    ]);
    order = { ...order, status: "shipped_back" };
  }

  // Extra inbound labels' live tracking (saves delivered_at; never changes the order), alongside the lookups below
  const extraTrackPromise = extraLabels.ok ? extraLabelTracking(admin, extraLabels.rows) : Promise.resolve(new Map<string, TrackingSnapshot>());

  // Live inbound tracking, and return tracking when shipped back (both at once),
  // the return with the bought label's carrier. The carrier saved with the
  // bought return label counts only while the order still has that label's number
  const savedReturnCarrier = order.outbound_tracking_number === order.tracking_number ? (order.outbound_carrier as string | null) : null;
  const returnCarrier = order.tracking_number ? trackingCarrier(order.tracking_number, savedReturnCarrier) : null;
  const [inboundTrack, returnTrack]: [TrackingSnapshot | null, TrackingSnapshot | null] = await Promise.all([
    order.inbound_tracking_number && order.inbound_carrier
      ? cachedTrackingStatus(order.inbound_tracking_number, shippoCarrierToken(order.inbound_carrier))
      : null,
    order.status === "shipped_back" && order.tracking_number && returnCarrier
      ? cachedTrackingStatus(order.tracking_number, returnCarrier.token)
      : null,
  ]);

  if (order.status === "shipped_back" && order.tracking_number) {
    // Auto-advance to delivered if Shippo confirms delivery. Not while an order
    // shipped bag by bag has a package still out: its tracking number is only
    // the last package's (lib/intake/shipping/bag-shipments.ts)
    const { bagShipmentsHoldDelivery } = await import("@/lib/intake/shipping/bag-shipments");
    if (returnTrack?.trackingStatus?.status === "DELIVERED" && !(await bagShipmentsHoldDelivery(admin, id))) {
      await Promise.all([
        admin.from("orders").update({ status: "delivered" }).eq("id", id),
        admin.from("order_events").insert({
          order_id: id,
          event_type: "status_updated",
          description: "Marked Delivered — USPS confirmed delivery of return package.",
          is_customer_visible: true,
        }),
      ]);
      order = { ...order, status: "delivered" };
    }
  }

  const address = order.ship_from_address as Record<string, string> | null;
  // Refunded (payment, or every card): its bag label still prints, marked REFUNDED (lib/intake/refunded-order.ts)
  const refundedForLabels = isRefundedOrder(order, cards ?? []);
  const orderDueDate = (order as Record<string, unknown>).due_date as string | null ?? null;

  // Return to Customer: each tier bag's own label (a prep bag too), the whole
  // order's label, and every label so far (lib/intake/shipping/bag-shipments.ts).
  // Bag rows show when the order has 2+ bags or a bag label was ever bought;
  // otherwise the whole-order label below is the only one, as before. Nothing
  // changes before the bag_shipments migration or on a failed read.
  const returnShipping = await (async () => {
    try {
      const { loadOrderReturnShipping } = await import("@/lib/intake/shipping/bag-shipments");
      return await loadOrderReturnShipping(admin, id);
    } catch (e) {
      console.error("[order page] return labels not read:", e instanceof Error ? e.message : e);
      return null;
    }
  })();
  const { paidServiceOf } = await import("@/lib/intake/shipping/bag-label");
  const returnPaid = paidServiceOf(order);
  const returnPaidService = returnPaid ? [returnPaid.carrier, returnPaid.service].filter(Boolean).join(" ") : null;
  const bagRows = returnShipping?.ready ? returnShipping.bags : [];
  const byBag = bagRows.length >= 2 || bagRows.some((b) => b.hadLabel);
  // The whole order's label (order page or old site), when it isn't one bag's
  const wholeOrderLabelUrl = byBag ? returnShipping?.orderLabel?.labelUrl ?? null : (order.return_label_url as string | null);

  // Every label to send cards in: the order's first, then each extra (lib/inbound-labels/rules.ts)
  const extraTrack = await extraTrackPromise;
  const labelEntries: PanelEntry[] = inboundLabelEntries(
    { ...order, firstLabelPath: labelHref(order.id) },
    extraLabels.ok ? extraLabels.rows : [],
  ).map((e) => {
    const track = e.first ? inboundTrack : extraTrack.get(e.id) ?? null;
    return {
      ...e,
      link: e.labelPath ? (e.first ? labelHref(order.id, true) : `${siteUrl()}${extraLabelPath(e.id)}`) : null,
      track: track ? { status: track.trackingStatus?.status ?? null, details: track.trackingStatus?.statusDetails ?? null, eta: track.eta } : null,
    };
  });
  const packageLines = anotherPackageLines(labelEntries);
  const paidService = paidInboundService(order);
  const insuranceCents = inboundInsuranceCents(order);
  const labelSummary = {
    from: address
      ? [order.customer_name, address.street1, address.street2, address.city, [address.state, address.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")
      : "No address on the order",
    to: [process.env.BUSINESS_SHIPPING_NAME || "The shop", process.env.BUSINESS_SHIPPING_CITY, process.env.BUSINESS_SHIPPING_STATE].filter(Boolean).join(", "),
    service: paidService
      ? `${[paidService.carrier, paidService.service].join(" ").trim()}, what the customer paid for (else the cheapest USPS rate)`
      : "The cheapest USPS rate (this order has no paid service for the trip in)",
    insurance: insuranceCents > 0 ? `${dollars(insuranceCents)} declared value, as on the first label` : null,
    signature: order.add_signature_confirmation === true,
    email: (order.customer_email as string | null) || null,
  };

  return (
    <div className="min-h-screen bg-secondary/30">
      <div className="max-w-5xl mx-auto px-6 py-10">
        <div className="flex flex-col items-start gap-3 mb-8 sm:flex-row sm:items-center sm:justify-between">
          <AdminLink href="/admin" className="text-sm text-muted-foreground hover:text-primary transition-colors">
            ← All Orders
          </AdminLink>
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {/* The order's Receiving workspace: tier bags, Card IDs, labels */}
            <AdminLink
              href={`/admin/receiving/${order.id}`}
              className="text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors bg-white text-foreground border-border hover:border-primary/40 hover:text-primary"
            >
              📥 Receiving &amp; labels
            </AdminLink>
            {/* One tap: fills missing tiers, bags the cards, prints every bag's label */}
            <PrintOrderLabels orderId={order.id} orderNumber={order.order_number} status={order.status} paymentStatus={order.payment_status} refunded={refundedForLabels} size="sm" refreshAfterBagging />
            <ResendConfirmationButton orderId={order.id} />
            <AccountInviteButton orderId={order.id} customerEmail={order.customer_email} />
            <DeleteOrderButton orderId={order.id} orderNumber={order.order_number} />
          </div>
        </div>

        {openRefundRequest && (
          <Link prefetch={false} href="/admin?tab=refunds" className="block rounded-xl border-2 border-amber-300 bg-amber-50 p-4 mb-3 hover:bg-amber-100 transition-colors">
            <p className="font-heading font-black text-amber-900">💸 Refund requested by {openRefundRequest.requested_by}</p>
            <p className="text-sm text-amber-800 mt-0.5 line-clamp-2">{openRefundRequest.reason}</p>
            <p className="text-xs font-semibold text-amber-900 mt-1 underline">Approve or deny in Refund Requests →</p>
          </Link>
        )}

        {/* Refund or cancel: near the top, with the order's refund state (lib/refund-options.ts) */}
        <div className="mb-3">
          {refundPanel ? (
            <RefundPanel
              target={{ kind: "order", orderId: order.id }}
              {...refundPanel}
              status={order.status}
              statusLabel={ORDER_STATUSES[order.status as OrderStatus]?.label ?? order.status}
            />
          ) : (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">
              Refund or cancel couldn&apos;t load (the order&apos;s refunds or charges didn&apos;t read). Reload the page to try again.
            </p>
          )}
          {linkPanel.repaidCents > 0 && ((order.refunded_cents as number) ?? 0) > 0 && (
            <p className="mt-1 text-xs font-semibold text-muted-foreground">Paid again by payment link: {formatCurrency(linkPanel.repaidCents)}</p>
          )}
        </div>

        <OrderBagsPanel orderId={order.id} />
        <div className="flex flex-col lg:flex-row gap-6">
          {/* Left column */}
          {/* min-w-0: wide content can't push the right column off the page */}
          <div className="flex-1 min-w-0 flex flex-col gap-5">

            {/* Header */}
            <div className="bg-white rounded-xl border border-border p-6">
              {/* Wraps on a phone: the total (and the drop-off note) go under the order instead of off the page */}
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-3 flex-wrap mb-1">
                    <h1 className="font-heading font-black text-2xl text-foreground">Order #{order.order_number}</h1>
                    {order.restoration_tier && (() => {
                      const TIER_BADGE: Record<string, { label: string; cls: string }> = {
                        elite:         { label: "Diamond",  cls: "bg-cyan-100 text-cyan-700 border border-cyan-300" },
                        ultra_premium: { label: "Platinum", cls: "bg-blue-100 text-blue-600 border border-blue-300" },
                        premium:       { label: "Gold",     cls: "bg-yellow-100 text-yellow-700 border border-yellow-300" },
                        expedited:     { label: "Silver",   cls: "bg-slate-100 text-slate-600 border border-slate-300" },
                        regular:       { label: "Bronze",   cls: "bg-amber-100 text-amber-700 border border-amber-300" },
                        fast_pass:     { label: "Fast Pass", cls: "bg-orange-100 text-orange-700 border border-orange-300" },
                        prep:          { label: "Prep",     cls: "bg-emerald-100 text-emerald-700 border border-emerald-300" },
                        prep_standard: { label: "Prep",     cls: "bg-emerald-100 text-emerald-700 border border-emerald-300" },
                      };
                      const badge = TIER_BADGE[order.restoration_tier] ?? { label: order.restoration_tier, cls: "bg-gray-100 text-gray-600 border border-gray-200" };
                      return (
                        <span className={`text-sm font-bold px-3 py-1 rounded-full ${badge.cls}`}>{badge.label}</span>
                      );
                    })()}
                  </div>
                  <p className="text-sm text-muted-foreground">{new Date(order.created_at).toLocaleString("en-US", { timeZone: "America/New_York" })}</p>
                  <TierSwitcher
                    orderId={order.id}
                    orderNumber={order.order_number}
                    current={(order.restoration_tier as string | null) ?? null}
                    baggedTiers={(cards ?? []).filter((c) => c.bag_id && c.status !== "refunded").map((c) => (c.tier as string | null) ?? null)}
                    placeholder={(cards ?? []).some((c) => c.tier) || (services ?? []).filter((s) => s.service_id && s.service_id in RESTORATION_TIERS).length > 1 ? "Restoration — mixed tiers" : "Restoration — no tier"}
                  />
                </div>
                <div className="ml-auto shrink-0 text-right">
                  <span className="font-heading font-black text-2xl text-primary">{formatCurrency(order.total_cents)}</span>
                  {showDropoff && (
                    <AdminLink
                      href={`/admin/show-dropoffs/${showDropoff.id}`}
                      className="mt-0.5 ml-auto block max-w-40 text-xs font-semibold text-muted-foreground hover:text-primary hover:underline"
                    >
                      Show drop-off #{showDropoff.dropoff_number}: not counted in revenue reports
                    </AdminLink>
                  )}
                </div>
              </div>
            </div>

            {/* Another package on its way: an extra label to send cards in (lib/inbound-labels) */}
            {packageLines.length > 0 && (
              <div role="status" className="rounded-xl border-2 border-blue-300 bg-blue-50 p-4 flex flex-col gap-1">
                {packageLines.map((l) => (
                  <p key={l.id} className={`text-sm font-bold ${l.tone === "arrived" ? "text-green-800" : "text-blue-900"}`}>
                    📦 {l.text}{l.tone === "arrived" ? " Receive its cards in Receiving." : ""}
                  </p>
                ))}
                <a href="#inbound-labels" className="text-xs font-semibold text-blue-800 underline underline-offset-2 self-start">See the labels</a>
              </div>
            )}

            {/* Pre-grade owed — same weight as the Instagram banner */}
            {pregradesOwed > 0 && !["delivered", "cancelled"].includes(order.status) && (
              <div className="rounded-xl border-4 border-indigo-600 bg-indigo-600 p-6 flex items-center gap-5 shadow-lg">
                <span className="text-5xl shrink-0">🔍</span>
                <div>
                  <p className="font-heading font-black text-2xl text-white leading-tight">PRE-GRADE OWED</p>
                  <p className="text-base font-bold text-indigo-100 mt-1">
                    {pregradesOwed} card{pregradesOwed !== 1 ? "s" : ""} on this order paid for a pre-grade assessment
                    {pregrades.done > 0 ? ` (${pregrades.done} of ${pregrades.owed} already sent)` : ""}.
                    {(cards ?? []).filter((c) => c.pregrade_selected).length < pregrades.owed && " Mark which cards below."}
                  </p>
                </div>
              </div>
            )}

            {/* Instagram Feature Alert — huge red banner */}
            {((order.instagram_feature as boolean) || services?.some((s) => s.service_id === "instagram_feature")) && (
              <div className="rounded-xl border-4 border-red-600 bg-red-600 p-6 flex items-center gap-5 shadow-lg">
                <span className="text-5xl shrink-0">📸</span>
                <div>
                  <p className="font-heading font-black text-2xl text-white leading-tight">📹 INSTAGRAM VIDEO PURCHASED</p>
                  <p className="text-base font-bold text-red-100 mt-1">This customer paid {formatCurrency(instagramPaidCents)} to have their card filmed and featured on @the_card_doc. Do NOT ship without filming!</p>
                </div>
              </div>
            )}

            <AgreementsPanel
              versioned={facts.versioned}
              master={(sigRows ?? []).filter((s) => s.type === "master_terms").map((s) => ({
                id: s.id, name: s.typed_full_name, at: s.signed_at, emailVerified: s.email_verified, version: versionOf.get(s.terms_version_id) ?? "",
              }))}
              insuranceElection={(order.insurance_election as string | null) ?? null}
              consents={latestConsents.map((c) => ({ type: c.type, granted: c.granted }))}
              cards={panelCards}
            />

            {/* Status updater */}
            <div className="bg-white rounded-xl border border-border p-6">
              <h2 className="font-heading font-black text-lg text-foreground mb-4">Order Status</h2>
              <StatusUpdater orderId={order.id} currentStatus={order.status} currentTrackingNumber={order.tracking_number as string | null} />
            </div>

            {/* Restoration stage tracker — while in progress, and once completed (to start another round) */}
            {(order.status === "in_progress" || order.status === "completed") && (
              <RestorationStageUpdater
                orderId={order.id}
                cards={(cards ?? []).map((c) => ({
                  id: c.id, card_name: c.card_name, completed: !!c.completed, round: c.current_round ?? 1,
                  // A refunded card isn't worked on: no steps, no Done, no new round; a partly refunded one is as any card
                  refunded: isCardRefunded(c), refundBadge: cardRefundBadge(c),
                  // DO NOT WORK / DNG (its own tier 'dng'): never worked on either, same treatment, its own words
                  dng: !isCardRefunded(c) && isDngCard(c),
                }))}
                stageByCard={stageByCard}
              />
            )}

            {/* Inbound tracking — only for buy_label orders */}
            {order.inbound_method === "buy_label" && (
              <div className="bg-white rounded-xl border border-border p-6">
                <h2 className="font-heading font-black text-lg text-foreground mb-1">Inbound Tracking</h2>
                <p className="text-xs text-muted-foreground mb-4">The tracking number on the label the customer uses to ship their cards to you.</p>
                <InboundTrackingEditor
                  orderId={order.id}
                  currentTracking={order.inbound_tracking_number as string | null}
                />
              </div>
            )}

            {/* Every label to send cards in, and "Buy another label to send cards in" (any paid order) */}
            <InboundLabelsPanel
              orderId={order.id}
              entries={labelEntries}
              setUp={extraLabels.ok}
              loadError={extraLabels.ok ? null : extraLabels.notSetUp ? NOT_SET_UP_TEXT : `The labels history couldn't load: ${extraLabels.error}`}
              refusal={labelRefusal(order)}
              firstMissing={order.inbound_method === "buy_label" && !order.shipping_label_url}
              summary={labelSummary}
            />

            {/* Completion notes + photos */}
            <div className="bg-white rounded-xl border border-border p-6">
              <h2 className="font-heading font-black text-lg text-foreground mb-1">Work Completion</h2>
              <p className="text-sm text-muted-foreground mb-5">Notes and photos from when the restoration is done. Photos are visible to the customer on their tracking page.</p>

              <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-2">Your Notes</p>
              <CompletionNotesEditor
                orderId={order.id}
                existingNotes={(order.admin_notes as string) ?? ""}
                cards={(cards ?? []).map((c) => ({
                  card_name: c.card_name,
                  card_set: c.card_set ?? null,
                  card_number: c.card_number ?? null,
                  estimated_value_cents: c.estimated_value_cents ?? null,
                  notes: c.notes ?? null,
                  tier: c.tier ?? null,
                }))}
                orderTier={(order.restoration_tier as string | null) ?? null}
                customerNotes={(order.customer_notes as string | null) ?? null}
              />

              <div className="border-t border-border mt-6 pt-5">
                <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-3">Finished Photos</p>
                <PhotoUploader
                  orderId={order.id}
                  existingPhotos={(order.restoration_photos as string[]) ?? []}
                />
              </div>
            </div>

            {/* Cards */}
            <div className="bg-white rounded-xl border border-border p-6">
              {(() => {
                const total = cards?.length ?? 0;
                // Fully refunded and DO NOT WORK / DNG cards are counted apart: "3/3 done · 1 refunded",
                // "3/3 done · 1 DNG", green once every card worked on is done
                const count = cardDoneCount(cards ?? []);
                const { done, allDone } = count;
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <h2 className="font-heading font-black text-lg text-foreground">
                      Cards ({total})
                    </h2>
                    {total > 0 && (
                      <div data-cards-done={allDone ? "all" : done > 0 ? "some" : "none"} className={`flex items-center gap-2 px-3 py-1 rounded-full text-sm font-bold ${
                        allDone ? "bg-green-100 text-green-700" : done > 0 ? "bg-yellow-100 text-yellow-700" : "bg-gray-100 text-gray-500"
                      }`}>
                        <span>{count.text}</span>
                        {allDone && (
                          <svg viewBox="0 0 10 8" fill="none" className="w-3 h-3">
                            <path d="M1 4l3 3 5-6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
              <div className="flex flex-col gap-4">
                {cards?.map((card, i) => {
                  const CARD_TIER_BADGE: Record<string, { label: string; cls: string }> = {
                    elite:         { label: "Diamond",   cls: "bg-cyan-100 text-cyan-700 border border-cyan-300" },
                    ultra_premium: { label: "Platinum",  cls: "bg-blue-100 text-blue-600 border border-blue-300" },
                    premium:       { label: "Gold",      cls: "bg-yellow-100 text-yellow-700 border border-yellow-300" },
                    expedited:     { label: "Silver",    cls: "bg-slate-100 text-slate-600 border border-slate-300" },
                    regular:       { label: "Bronze",    cls: "bg-amber-100 text-amber-700 border border-amber-300" },
                    fast_pass:     { label: "Fast Pass", cls: "bg-green-100 text-green-700 border border-green-300" },
                    prep:          { label: "Prep",      cls: "bg-emerald-100 text-emerald-700 border border-emerald-300" },
                    prep_standard: { label: "Prep",      cls: "bg-emerald-100 text-emerald-700 border border-emerald-300" },
                    [DNG_TIER]:    { label: DNG_TIER_NAME, cls: `border ${DNG_BADGE_CLASSES}` },
                  };
                  const cardTier = card.tier ?? order.restoration_tier;
                  const tierBadge = cardTier ? (CARD_TIER_BADGE[cardTier] ?? { label: cardTier, cls: "bg-gray-100 text-gray-600" }) : null;
                  const orig = (card as Record<string, unknown>).original_data as {
                    card_name?: string; card_set?: string | null; card_year?: string | null; card_number?: string | null;
                    estimated_value_cents?: number | null; notes?: string | null; photo_urls?: string[];
                  } | null ?? null;
                  // Copies saved before the card number could be edited don't hold it: the number is still the customer's
                  const origNumber = orig ? ("card_number" in orig ? orig.card_number ?? null : card.card_number ?? null) : null;

                  // Detect which fields changed vs. original
                  const changed = orig ? {
                    name: card.card_name !== orig.card_name,
                    set: (card.card_set ?? null) !== (orig.card_set ?? null),
                    year: ((card as Record<string,unknown>).card_year ?? null) !== (orig.card_year ?? null),
                    number: (card.card_number ?? null) !== origNumber,
                    value: (card.estimated_value_cents ?? null) !== (orig.estimated_value_cents ?? null),
                    notes: (card.notes ?? null) !== (orig.notes ?? null),
                    photos: JSON.stringify(card.photo_urls ?? []) !== JSON.stringify(orig.photo_urls ?? []),
                  } : null;
                  const anyChanged = changed && Object.values(changed).some(Boolean);
                  // Refunded in full: greyed, "Refunded" where the done toggle sits (no toggle, so it can't be
                  // marked done by mistake); partly refunded: its amount beside the tier, the toggle as usual
                  const refunded = isCardRefunded(card);
                  // DO NOT WORK / DNG (owner, Nov 29 2026): "DO NOT WORK" where the done toggle sits (no toggle),
                  // a red ring and its note, so the restorer can't miss that it isn't worked on
                  const dng = !refunded && isDngCard(card);
                  const done = !refunded && !dng && !!card.completed;
                  const tone = refunded ? "bg-gray-100" : dng ? "bg-red-50" : done ? "bg-green-50" : "bg-secondary/40";

                  return (
                  <div key={card.id} data-card-row={card.id} data-card-state={refunded ? "refunded" : dng ? "dng" : done ? "done" : "open"} className={`rounded-lg border transition-colors overflow-hidden ${
                    refunded ? "border-gray-300" : dng ? "border-2 border-red-700" : done ? "border-green-200" : "border-border"
                  }`}>
                    {/* Card header */}
                    <div className={`flex items-start justify-between gap-3 px-4 pt-4 pb-2 ${tone}`}>
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <p className={`font-bold break-words ${refunded ? "text-gray-500" : done ? "text-green-700 line-through decoration-green-400" : "text-foreground"}`}>
                          {i + 1}. {card.card_name}
                        </p>
                        <TierSwitcher orderId={order.id} orderNumber={order.order_number} cardId={card.id} current={cardTier ?? null} bagged={!!card.bag_id} placeholder="Restoration — choose tier" className={`font-bold ${tierBadge?.cls ?? "border border-border bg-white"}`} />
                        {anyChanged && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">Edited</span>
                        )}
                        {(card.current_round ?? 1) > 1 && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-600 text-white">Round {card.current_round}</span>
                        )}
                        {!refunded && <CardRefundBadge card={card} />}
                      </div>
                      {refunded ? (
                        <CardRefundBadge card={card} className="shrink-0 text-sm px-2.5" />
                      ) : dng ? (
                        <DngBadge size="lg" />
                      ) : (
                        <CardCompletionToggle key={`${card.id}:${card.current_round ?? 1}`} cardId={card.id} initialCompleted={!!card.completed} />
                      )}
                    </div>
                    {refunded && <p className={`px-4 pb-2 text-xs font-semibold text-gray-600 ${tone}`}>{REFUNDED_CARD_NOTE}</p>}
                    {dng && <p data-dng-note className={`px-4 pb-2 text-sm font-bold text-red-800 ${tone}`}>{DNG_NOTE}</p>}

                    {/* Side-by-side diff — only when admin has edited */}
                    {orig && anyChanged ? (
                      <div className="grid grid-cols-2 divide-x divide-border text-sm">
                        {/* Original column */}
                        <div className="p-3 bg-gray-50 flex flex-col gap-1.5">
                          <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-0.5">Customer</p>
                          <p className="font-medium text-foreground">{orig.card_name ?? "—"}</p>
                          {orig.card_set && <p className="text-muted-foreground">Set: {orig.card_set}</p>}
                          {orig.card_year && <p className="text-muted-foreground">Year: {orig.card_year}</p>}
                          {origNumber && <p className="text-muted-foreground">Card #: {origNumber}</p>}
                          {orig.estimated_value_cents && (
                            <p className="text-muted-foreground">Value: {formatCurrency(orig.estimated_value_cents)}</p>
                          )}
                          {orig.notes && <p className="text-muted-foreground">Notes: {orig.notes}</p>}
                          {(orig.photo_urls ?? []).length > 0 && (
                            <div className="flex gap-1.5 flex-wrap mt-1">
                              {(orig.photo_urls ?? []).map((url: string, j: number) => (
                                <a key={j} href={url} target="_blank" rel="noopener noreferrer">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={thumbnail(url, 48)} alt="" loading="lazy" className="w-12 h-12 object-cover rounded border border-border opacity-70" />
                                </a>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Edited column */}
                        <div className="p-3 bg-white flex flex-col gap-1.5">
                          <p className="text-[10px] font-bold uppercase tracking-widest text-red-600 mb-0.5">Admin Edited</p>
                          <p className={`font-medium ${changed.name ? "text-red-700 font-bold" : "text-foreground"}`}>
                            {card.card_name}
                          </p>
                          {(card.card_set || orig.card_set) && (
                            <p className={changed.set ? "text-red-700 font-semibold" : "text-muted-foreground"}>
                              Set: {card.card_set ?? <span className="italic text-muted-foreground">removed</span>}
                            </p>
                          )}
                          {((card as Record<string,unknown>).card_year || orig.card_year) && (
                            <p className={changed.year ? "text-red-700 font-semibold" : "text-muted-foreground"}>
                              Year: {(card as Record<string,unknown>).card_year as string ?? <span className="italic text-muted-foreground">removed</span>}
                            </p>
                          )}
                          {(card.card_number || origNumber) && (
                            <p className={changed.number ? "text-red-700 font-semibold" : "text-muted-foreground"}>
                              Card #: {card.card_number ?? <span className="italic text-muted-foreground">removed</span>}
                            </p>
                          )}
                          {(card.estimated_value_cents || orig.estimated_value_cents) && (
                            <p className={changed.value ? "text-red-700 font-semibold" : "text-muted-foreground"}>
                              Value: {card.estimated_value_cents ? formatCurrency(card.estimated_value_cents) : <span className="italic text-muted-foreground">removed</span>}
                            </p>
                          )}
                          {(card.notes || orig.notes) && (
                            <p className={changed.notes ? "text-red-700 font-semibold" : "text-muted-foreground"}>
                              Notes: {card.notes ?? <span className="italic text-muted-foreground">removed</span>}
                            </p>
                          )}
                          {(card.photo_urls?.length > 0 || (orig.photo_urls ?? []).length > 0 || card.catalog_image_url) && (
                            <div className="flex gap-1.5 flex-wrap mt-1 items-start">
                              {(card.photo_urls as string[] ?? []).map((url: string, j: number) => (
                                <a key={j} href={url} target="_blank" rel="noopener noreferrer">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={thumbnail(url, 48)} alt="" loading="lazy" className={`w-12 h-12 object-cover rounded border ${changed.photos ? "border-red-400 ring-1 ring-red-300" : "border-border"}`} />
                                </a>
                              ))}
                              <ReferencePhoto url={card.catalog_image_url as string | null} small />
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      /* No edits — single column display */
                      <div className={`px-4 pb-3 flex flex-col gap-1 text-sm ${tone}`}>
                        {card.card_set && <p className="text-muted-foreground">Set: {card.card_set}</p>}
                        {(card as Record<string,unknown>).card_year && <p className="text-muted-foreground">Year: {(card as Record<string,unknown>).card_year as string}</p>}
                        {card.card_number && <p className="text-muted-foreground">Card #: {card.card_number}</p>}
                        {card.estimated_value_cents && (
                          <p className="text-muted-foreground">Est. value: {formatCurrency(card.estimated_value_cents)}</p>
                        )}
                        {card.notes && <p className="text-muted-foreground mt-0.5">Notes: {card.notes}</p>}
                        {(card.photo_urls?.length > 0 || card.catalog_image_url) && (
                          <div className="flex gap-2 mt-2 flex-wrap items-start">
                            {((card.photo_urls as string[] | null) ?? []).map((url: string, j: number) => (
                              <a key={j} href={url} target="_blank" rel="noopener noreferrer">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={thumbnail(url, 64)} alt="Card photo" loading="lazy" className="w-16 h-16 object-cover rounded border border-border" />
                              </a>
                            ))}
                            <ReferencePhoto url={card.catalog_image_url as string | null} />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Pre-grade: on cards that have one, or offered while the order has unassigned pre-grades */}
                    {(card.pregrade_selected || (cards ?? []).filter((c) => c.pregrade_selected).length < pregrades.owed) && (
                      <div className={`px-4 py-2 border-t border-border ${tone}`}>
                        <PregradePanel
                          cardId={card.id}
                          pregrade={{
                            selected: !!card.pregrade_selected,
                            result: card.pregrade_result ?? null,
                            notes: card.pregrade_notes ?? null,
                            submittedAt: card.pregrade_submitted_at ?? null,
                            submittedBy: card.pregrade_submitted_by ?? null,
                          }}
                        />
                      </div>
                    )}

                    {/* Edit button row */}
                    <div className={`px-4 py-2 border-t border-border ${tone}`}>
                      <AdminCardEditor
                        card={{
                          id: card.id,
                          card_name: card.card_name,
                          card_set: card.card_set ?? null,
                          card_year: (card as Record<string, unknown>).card_year as string | null ?? null,
                          card_number: card.card_number ?? null,
                          estimated_value_cents: card.estimated_value_cents ?? null,
                          notes: card.notes ?? null,
                          photo_urls: (card.photo_urls as string[] | null) ?? null,
                          catalog_card_id: card.catalog_card_id ?? null,
                          catalog_image_url: card.catalog_image_url ?? null,
                        }}
                      />
                    </div>
                  </div>
                  );
                })}
              </div>
              <AddCardButton orderId={order.id} orderTier={order.restoration_tier as string | null} />
            </div>

            {/* Services + editor */}
            <div className="bg-white rounded-xl border border-border p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-heading font-black text-lg text-foreground">Services</h2>
                <OrderEditor
                  orderId={order.id}
                  paidThroughStripe={!!order.stripe_session_id}
                  totalCents={order.total_cents}
                  dueDate={orderDueDate}
                  customerNotes={order.customer_notes as string | null}
                  cards={(cards ?? []).map((c) => ({ id: c.id, card_name: c.card_name }))}
                  services={(services ?? []).map((s) => ({ id: s.id, service_name: s.service_name, price_cents: s.price_cents, quantity: s.quantity }))}
                />
              </div>
              <div className="flex flex-col gap-2">
                {services?.filter((s) => s.service_id !== "instagram_feature").map((s) => (
                  <div key={s.id} className="flex justify-between text-sm">
                    <span className="text-foreground">{s.service_name} × {s.quantity}</span>
                    <span className="font-bold text-foreground">{formatCurrency(s.price_cents * s.quantity)}</span>
                  </div>
                ))}
                {orderDueDate && (
                  <div className="flex justify-between text-sm text-muted-foreground pt-1">
                    <span>Due date</span>
                    <span>{new Date(orderDueDate + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
                  </div>
                )}
                <div className="border-t border-border mt-2 pt-2 flex justify-between font-bold">
                  <span>Total</span>
                  <span className="text-primary">{formatCurrency(order.total_cents)}</span>
                </div>
              </div>
            </div>

            {/* Payment Breakdown */}
            {(() => {
              const subtotalCents: number = (order.subtotal_cents as number) ?? 0;
              const discountCents: number = (order.discount_cents as number) ?? 0;
              const discountPct: number = (order.discount_percent as number) ?? 0;
              const shippingCents: number = (order.shipping_cents as number) ?? 0;
              const totalCents: number = order.total_cents ?? 0;

              // Re-compute tax using same rate as checkout (tax is on subtotal after best discount)
              const TAX_RATE = 0.06625;
              // Compute effective discount early for tax base (loyalty overrides affiliate if higher)
              const loyaltyPctEarly: number = (order.loyalty_discount_percent as number) ?? 0;
              const loyaltyCentsEarly = loyaltyPctEarly > 0 ? Math.round(subtotalCents * loyaltyPctEarly / 100) : 0;
              const effectiveDiscountForTax = Math.max(discountCents, loyaltyCentsEarly);
              const taxCents = Math.round((subtotalCents - effectiveDiscountForTax) * TAX_RATE);

              // Slab crack from DB column (saved by checkout + webhook)
              const slabCount = (order.slab_crack_count as number) ?? 0;
              const slabCents = slabCount * 700;

              // Instagram feature from DB column
              const instagramCents = (order.instagram_feature as boolean) ? instagramPaidCents : 0;

              // Pregrade from its service line (saved by checkout)
              const pregradeCount = pregradeService?.quantity ?? 0;
              const pregradeCents = pregradeService ? pregradeService.price_cents * pregradeService.quantity : 0;

              // Re-compute insurance using same formula as checkout (1.5% × 1.1 markup, min $2.50)
              const declaredValueCents: number = (order.insurance_declared_value_cents as number) ?? 0;
              const insuranceType: string | null = (order.insurance_type as string | null) ?? null;
              let insuranceCents = 0;
              if (declaredValueCents > 0 && insuranceType && insuranceType !== "none") {
                const shippoCost = Math.max(Math.round(declaredValueCents * 0.015), 250);
                const perDir = Math.round(shippoCost * 1.1);
                insuranceCents = insuranceType === "round_trip" ? perDir * 2 : perDir;
              }

              // Signature confirmation — read from saved DB field (saved by webhook for new orders)
              const signatureCents = (order.add_signature_confirmation as boolean) ? 500 : 0;

              const gcApplied: number = (order.gift_card_discount_cents as number) ?? 0;
              const loyaltyPct: number = (order.loyalty_discount_percent as number) ?? 0;
              const loyaltyCents = loyaltyPct > 0 ? Math.round(subtotalCents * loyaltyPct / 100) : 0;
              const effectiveDiscountCents = Math.max(discountCents, loyaltyCents);
              // Paid again by payment link after a refund: in the total, not in its parts
              const repaidCents = linkPanel.repaidCents;
              const knownSum = subtotalCents - effectiveDiscountCents + taxCents + shippingCents + instagramCents + insuranceCents + slabCents + pregradeCents + signatureCents - gcApplied + repaidCents;
              const residual = totalCents - knownSum;
              // Any unaccounted residual > $0.50 is shown as a catch-all for older orders missing data
              const unaccountedCents = residual > 50 ? residual : 0;

              const rows: { label: string; cents: number; style?: string }[] = [];

              // Restoration per card
              if ((cards ?? []).length > 0 && subtotalCents > 0) {
                const uniqueTiers = [...new Set((cards ?? []).map((c) => (c as Record<string,unknown>).tier ?? order.restoration_tier).filter(Boolean))];
                if (uniqueTiers.length <= 1) {
                  rows.push({ label: `Restoration — ${order.restoration_tier ?? "service"} (${cards?.length ?? 1} card${(cards?.length ?? 1) !== 1 ? "s" : ""})`, cents: subtotalCents });
                } else {
                  rows.push({ label: `Restoration (${cards?.length ?? 1} cards, mixed tiers)`, cents: subtotalCents });
                }
              } else if (subtotalCents > 0) {
                rows.push({ label: "Restoration", cents: subtotalCents });
              }

              if (slabCents > 0) rows.push({ label: `Slab crack × ${slabCount}`, cents: slabCents });
              if (pregradeCents > 0) rows.push({ label: `Pregrade × ${pregradeCount}`, cents: pregradeCents });
              if (instagramCents > 0) rows.push({ label: "Instagram Feature", cents: instagramCents });
              if (loyaltyCents > 0 && loyaltyCents >= discountCents) {
                rows.push({ label: `Loyalty Discount (${loyaltyPct}% off)`, cents: -loyaltyCents, style: "text-green-600" });
              } else if (effectiveDiscountCents > 0) {
                rows.push({ label: `Discount${discountPct > 0 ? ` (${discountPct}% off)` : ""}`, cents: -effectiveDiscountCents, style: "text-green-600" });
              }
              rows.push({ label: "Sales Tax (6.625%)", cents: taxCents, style: "text-muted-foreground" });
              if (shippingCents > 0) rows.push({ label: order.inbound_method === "self_ship" ? "Return shipping (customer ships in)" : "Shipping (prepaid label)", cents: shippingCents, style: "text-muted-foreground" });
              if (insuranceCents > 0) rows.push({ label: `Insured Shipping (${insuranceType === "round_trip" ? "round trip" : insuranceType === "return" ? "return" : "inbound"})`, cents: insuranceCents, style: "text-muted-foreground" });
              if (signatureCents > 0) rows.push({ label: "Signature Confirmation", cents: signatureCents, style: "text-muted-foreground" });
              if (unaccountedCents > 0) rows.push({ label: "Other charges (slab crack, add-ons — check Stripe)", cents: unaccountedCents, style: "text-amber-700" });
              if (gcApplied > 0) rows.push({ label: "Gift Card Applied", cents: -gcApplied, style: "text-green-600" });
              if (repaidCents > 0) rows.push({ label: "Paid again by payment link (after the refund)", cents: repaidCents });

              return (
                <div className="bg-white rounded-xl border border-border p-6">
                  <h2 className="font-heading font-black text-lg text-foreground mb-4">Payment Breakdown</h2>
                  <div className="flex flex-col gap-2">
                    {rows.map((row, i) => (
                      <div key={i} className={`flex justify-between text-sm ${row.style ?? "text-foreground"}`}>
                        <span>{row.label}</span>
                        <span className={row.cents < 0 ? "font-semibold" : "font-medium"}>
                          {row.cents < 0 ? `−${formatCurrency(-row.cents)}` : formatCurrency(row.cents)}
                        </span>
                      </div>
                    ))}
                    <div className="border-t border-border mt-1 pt-3 flex justify-between font-black text-foreground text-base">
                      <span>{showDropoff ? "Show Drop-off Total" : "Total Charged"}</span>
                      <span className="text-primary">{formatCurrency(totalCents)}</span>
                    </div>
                    {showDropoff && (
                      <p className="text-xs text-muted-foreground">
                        {paidOnlineLater(events)
                          ? "Taken at a card show. What the customer paid online later (added cards, an upgrade) is counted in the dashboard and revenue reports; the rest of this total isn't. Show Dropoffs counts the whole total."
                          : "Taken at a card show: no online payment. This total isn't counted in the dashboard or any revenue report; Show Dropoffs counts it."}
                      </p>
                    )}
                    {order.affiliate_code && (
                      <p className="text-xs text-muted-foreground pt-1">Affiliate/coupon: <span className="font-mono font-semibold">{order.affiliate_code as string}</span></p>
                    )}
                    {order.gift_card_code && (
                      <p className="text-xs text-muted-foreground">Gift card: <span className="font-mono font-semibold">{order.gift_card_code as string}</span></p>
                    )}
                    <PaymentMethodEditor orderId={order.id} current={(order as any).payment_method ?? null} />
                    {((order.refunded_cents as number) ?? 0) > 0 && (
                      <div className="border-t border-red-200 mt-2 pt-2 flex justify-between text-sm text-red-600 font-semibold">
                        <span>Refunded</span>
                        <span>−{formatCurrency((order.refunded_cents as number))}</span>
                      </div>
                    )}
                    {((order.refunded_cents as number) ?? 0) > 0 && (
                      <div className="flex justify-between text-sm font-black text-foreground">
                        <span>Net Collected</span>
                        <span>{formatCurrency(Math.max(0, totalCents - ((order.refunded_cents as number) ?? 0)))}</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Right column: always 18rem on a computer (never widened by a long email or code); long words wrap */}
          <div className="min-w-0 lg:w-72 lg:shrink-0 flex flex-col gap-5 break-words">

            {/* Customer info */}
            <div className="bg-white rounded-xl border border-border p-6">
              <h2 className="font-heading font-black text-lg text-foreground mb-4">Customer</h2>
              {emailProblems.length > 0 && (
                <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <p className="font-bold">Emails to this address aren&apos;t arriving</p>
                  <p className="mt-1">
                    {PROBLEM_LABELS[emailProblems[0].type]}{" "}
                    {new Date(emailProblems[0].received_at).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}.{" "}
                    {problemAdvice(emailProblems[0].type)}
                  </p>
                  <Link prefetch={false} href="/admin/email-problems" className="mt-1 inline-block font-semibold underline">See Email Problems</Link>
                </div>
              )}
              <CustomerEditor
                orderId={order.id}
                name={order.customer_name}
                email={order.customer_email}
                phone={order.customer_phone}
                street1={address?.street1}
                street2={address?.street2}
                city={address?.city}
                state={address?.state}
                zip={address?.zip}
              />
            </div>
            <SmsPanel orderId={order.id} />

            {/* Slab-Removal Authorizations signed at checkout */}
            {(agreements ?? []).length > 0 && (
              <div className="bg-white rounded-xl border border-border p-6">
                <h2 className="font-heading font-black text-lg text-foreground mb-3">Signed Agreements</h2>
                <SignedAgreements agreements={(agreements ?? []) as SignedAgreement[]} showIp />
              </div>
            )}

            {/* Send payment link: orders refunded or cancelled by mistake, and unpaid orders whose checkout expired */}
            <PaymentLinkPanel
              orderId={order.id}
              offer={linkPanel.offer}
              unavailable={linkPanel.unavailable}
              tableMissing={linkPanel.tableMissing}
              links={linkPanel.links.map((l) => ({
                id: l.id,
                amountCents: l.amount_cents,
                status: l.effective,
                url: l.effective === "created" ? l.checkout_url : null,
                createdBy: l.created_by,
                createdAt: l.created_at,
                expiresAt: l.expires_at,
                emailedTo: l.emailed_to,
                emailError: l.email_error,
                paidAt: l.paid_at,
              }))}
            />

            {/* Shipping (the ship check's "All good: ready to ship" links here) */}
            <div id="shipping" className="scroll-mt-20 bg-white rounded-xl border border-border p-6">
              <h2 className="font-heading font-black text-lg text-foreground mb-3">Shipping</h2>
              <div className="flex items-center justify-between gap-3 mb-3">
                <p className="text-sm text-foreground font-medium">
                  {order.inbound_method === "buy_label" ? "Prepaid inbound label purchased" : "Customer shipping own way"}
                </p>
                {order.inbound_method === "buy_label" && order.shipping_label_url && (
                  <a
                    href={labelHref(order.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold hover:bg-blue-100 transition-colors"
                  >
                    📄 Open Label
                  </a>
                )}
              </div>
              {order.inbound_method === "buy_label" && !order.shipping_label_url && (
                <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                  <p className="text-xs font-bold text-amber-800">⚠️ Label not generated</p>
                  <p className="text-xs text-amber-700 mt-0.5">The Shippo purchase failed at checkout time. Customer paid but has no label.</p>
                  <RegenerateLabelButton orderId={order.id} />
                </div>
              )}
              {order.shipping_cents > 0 && (
                <p className="text-sm text-muted-foreground mb-3">
                  {order.inbound_method === "self_ship"
                    ? `Return shipping paid: ${formatCurrency(order.shipping_cents)}${order.return_carrier ? ` (${order.return_carrier} ${order.return_service_level ?? ""})` : ""}`
                    : `Label cost: ${formatCurrency(order.shipping_cents)}${order.inbound_carrier ? ` (${order.inbound_carrier} ${order.inbound_service_level ?? ""}, to us and back)` : ""}`}
                  {/* One package back per tier (supabase/migrations/20261128_return_shipments.sql) */}
                  {(order.return_shipments_charged ?? 1) > 1 && ` · ${order.return_shipments_charged} packages back paid for (one per tier)`}
                </p>
              )}

              {/* Live inbound tracking status */}
              {inboundTrack && (
                <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                  <p className="text-xs font-bold uppercase tracking-widest text-blue-700 mb-1.5">Inbound Status</p>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                    TRACKING_BADGE[inboundTrack.trackingStatus?.status ?? "UNKNOWN"]?.cls ?? "bg-gray-100 text-gray-600"
                  }`}>
                    {TRACKING_BADGE[inboundTrack.trackingStatus?.status ?? "UNKNOWN"]?.label ?? "Unknown"}
                  </span>
                  {inboundTrack.trackingStatus?.statusDetails && (
                    <p className="text-xs text-blue-800 mt-1.5">{inboundTrack.trackingStatus.statusDetails}</p>
                  )}
                  {inboundTrack.eta && (
                    <p className="text-xs font-semibold text-blue-900 mt-1">
                      ETA: {new Date(inboundTrack.eta).toLocaleDateString("en-US", {
                        weekday: "short", month: "short", day: "numeric"
                      })}
                    </p>
                  )}
                </div>
              )}

              <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-2">Return to Customer</p>
              {(!byBag || wholeOrderLabelUrl) && (
                <ReturnLabelButton
                  orderId={order.id}
                  existingLabelUrl={wholeOrderLabelUrl}
                  insuranceType={order.insurance_type}
                  insuranceDeclaredValueCents={order.insurance_declared_value_cents}
                  allowAnother={!!wholeOrderLabelUrl && !!returnShipping?.ready}
                />
              )}
              {/* Each tier bag ships with its own label ("ship each bag when done"; owner, Nov 28: "labels for the seperate tiers") */}
              {byBag && <OrderBagLabels rows={bagRows} customerEmail={order.customer_email ?? null} paidService={returnPaidService} packagesPaid={packagesPaidFor(order)} />}
              {byBag && !wholeOrderLabelUrl && bagRows.length >= 2 && !bagRows.some((b) => b.hadLabel) && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs font-bold text-muted-foreground hover:text-foreground">Or one label for the whole order (every bag in one package)</summary>
                  <div className="mt-2">
                    <ReturnLabelButton
                      orderId={order.id}
                      existingLabelUrl={null}
                      insuranceType={order.insurance_type}
                      insuranceDeclaredValueCents={order.insurance_declared_value_cents}
                    />
                  </div>
                </details>
              )}

              {/* The bag label, right under the return label (owner, Nov 25 2026): the same one-tap print as the header's Print labels;
                  a refunded order's too (owner, Nov 28 2026), its label marked REFUNDED */}
              <div className="mt-3">
                <PrintOrderLabels orderId={order.id} orderNumber={order.order_number} status={order.status} paymentStatus={order.payment_status} refunded={refundedForLabels} variant="primary" refreshAfterBagging>
                  Print baggy label
                </PrintOrderLabels>
              </div>

              {/* Every return label so far (another one replaces a package that came back or was lost) */}
              {returnShipping?.ready && <LabelHistory entries={returnShipping.history} />}

              {/* Live return tracking — shown once the return label is purchased */}
              {order.tracking_number && (
                <div className="mt-4">
                  <p className="text-xs font-bold uppercase tracking-widest text-muted-foreground mb-1">Return Tracking #</p>
                  <p className="font-mono text-sm font-semibold text-foreground mb-2">{order.tracking_number}</p>
                  {returnTrack ? (
                    <div className="p-3 bg-cyan-50 border border-cyan-200 rounded-lg">
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                        TRACKING_BADGE[returnTrack.trackingStatus?.status ?? "UNKNOWN"]?.cls ?? "bg-gray-100 text-gray-600"
                      }`}>
                        {TRACKING_BADGE[returnTrack.trackingStatus?.status ?? "UNKNOWN"]?.label ?? "Unknown"}
                      </span>
                      {returnTrack.trackingStatus?.statusDetails && (
                        <p className="text-xs text-cyan-800 mt-1.5">{returnTrack.trackingStatus.statusDetails}</p>
                      )}
                      {returnTrack.eta && (
                        <p className="text-xs font-semibold text-cyan-900 mt-1">
                          ETA: {new Date(returnTrack.eta).toLocaleDateString("en-US", {
                            weekday: "short", month: "short", day: "numeric"
                          })}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">Tracking status unavailable</p>
                  )}
                </div>
              )}
            </div>

            {/* Notes */}
            {order.customer_notes && (
              <div className="bg-white rounded-xl border border-border p-6">
                <h2 className="font-heading font-black text-lg text-foreground mb-3">Customer Notes</h2>
                <p className="text-sm text-muted-foreground">{order.customer_notes}</p>
              </div>
            )}

            {/* Event log */}
            <div className="bg-white rounded-xl border border-border p-6">
              <h2 className="font-heading font-black text-lg text-foreground mb-4">Activity</h2>
              <div className="flex flex-col gap-3 mb-4">
                {events?.map((e) => (
                  <div key={e.id} className="text-sm border-l-2 border-border pl-3">
                    <p className="text-foreground break-words [overflow-wrap:anywhere]">{e.description}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <p className="text-xs text-muted-foreground">{new Date(e.created_at).toLocaleString("en-US", { timeZone: "America/New_York" })}</p>
                      {e.is_customer_visible && (
                        <span className="text-xs text-green-600 font-medium">visible to customer</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <CheckpointAdder orderId={order.id} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
