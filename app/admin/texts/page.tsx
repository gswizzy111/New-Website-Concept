import { CircleCheck, CircleMinus, CircleX } from "lucide-react";
import { requireAdmin } from "@/lib/admin-auth";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { createAdminClient } from "@/lib/supabase/admin";
import { siteUrl } from "@/lib/site-url";
import { smsSetupStatus } from "@/lib/sms/config";
import { isMissingTable } from "@/lib/sms/db";
import { recentSms, type SmsInboundRow, type SmsMessageRow } from "@/lib/sms/messages";
import { formatPhone } from "@/lib/sms/phone";
import { heldUntil, setupLines, setupReady, smsKindLabel, smsStatusBadge, smsWhen } from "./_components/text-helpers";
import { ReplyBox } from "./_components/reply-box";
import { TestTextForm } from "./_components/test-text-form";
import { ExistingOrdersButton } from "./_components/existing-orders-button";
import { countExistingOrdersForTexts } from "@/lib/sms/existing-orders";

export const dynamic = "force-dynamic";

const KEYWORD_BADGES = {
  opt_out: { label: "STOP", cls: "bg-red-100 text-red-700" },
  opt_in: { label: "START", cls: "bg-green-100 text-green-700" },
  help: { label: "HELP", cls: "bg-blue-100 text-blue-700" },
} as const;

/** The keyword the webhook stored for this text (Telnyx's own mark wins there), never a re-guess from the words. */
function inboundKeyword(r: SmsInboundRow): keyof typeof KEYWORD_BADGES | null {
  return r.keyword && r.keyword in KEYWORD_BADGES ? (r.keyword as keyof typeof KEYWORD_BADGES) : null;
}

/**
 * Texts (Telnyx, lib/sms): the Setup box (which settings are in place, never
 * their values, and a test text), customers' replies with a reply box, the
 * recent texts with their status, and the numbers that replied STOP.
 */
export default async function TextsPage() {
  await requireAdmin();

  const status = smsSetupStatus();
  let sms: Awaited<ReturnType<typeof recentSms>> = { setUp: false, messages: [], inbound: [], optOuts: [] };
  let loadError = "";
  try {
    sms = await recentSms({ limit: 100 });
  } catch (err) {
    console.error("[sms] texts page:", err instanceof Error ? err.message : err);
    loadError = "Couldn't load the texts. Reload the page to try again.";
  }

  // Order numbers for the links, and which numbers that texted us agreed to texts
  const admin = createAdminClient();
  const orderIds = [...new Set([...sms.messages, ...sms.inbound].map((r) => r.order_id).filter((id): id is string => !!id))];
  const fromPhones = [...new Set(sms.inbound.map((r) => r.from_phone))];
  const [ordersRes, consentsRes] = await Promise.all([
    orderIds.length ? admin.from("orders").select("id, order_number, customer_name").in("id", orderIds) : Promise.resolve({ data: [], error: null }),
    fromPhones.length ? admin.from("sms_consents").select("phone_e164").in("phone_e164", fromPhones) : Promise.resolve({ data: [], error: null }),
  ]);
  const orders = new Map<string, { order_number: string | null; customer_name: string | null }>(
    ((ordersRes.data ?? []) as { id: string; order_number: string | null; customer_name: string | null }[]).map((o) => [o.id, o]),
  );
  // Unknown (a read error): show the box and let the route check
  const consentKnown = !consentsRes.error || isMissingTable(consentsRes.error);
  const consented = new Set(((consentsRes.data ?? []) as { phone_e164: string }[]).map((c) => c.phone_e164));

  const lines = setupLines(status, sms.setUp, status.fromNumber ? formatPhone(status.fromNumber) : null);
  const ready = setupReady(lines);
  // Orders already in the shop that don't get texts yet
  const existing = sms.setUp ? await countExistingOrdersForTexts() : { count: 0, notSetUp: true, error: null };
  const webhookUrl = `${siteUrl()}/api/webhooks/telnyx`;
  const unhandled = sms.inbound.filter((r) => !r.handled_at && !inboundKeyword(r)).length;

  function orderLink(orderId: string | null) {
    if (!orderId) return null;
    const o = orders.get(orderId);
    return (
      <AdminLink href={`/admin/orders/${orderId}`} className="font-semibold text-primary hover:underline">
        {o?.order_number ? `#${o.order_number}` : "Order"}
      </AdminLink>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-6 py-10">
      <div className="mb-8">
        <h1 className="font-heading font-black text-3xl text-foreground">Texts</h1>
        <p className="text-muted-foreground text-sm mt-1">
          Order update texts (automatic for orders with a US phone, until the customer replies STOP) and the waitlist text (only for people who ticked its box), sent through Telnyx · replies, STOP and delivery reports come back here · newest first
        </p>
      </div>

      {loadError && <p role="alert" className="mb-6 text-sm text-red-600 font-medium">{loadError}</p>}

      {/* Setup */}
      <section className="bg-white rounded-xl border border-border p-6 mb-6" aria-labelledby="sms-setup">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 id="sms-setup" className="font-heading font-black text-lg text-foreground">Setup</h2>
          <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${ready ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-800"}`}>
            {ready ? "Texts are on" : "Texts are off"}
          </span>
        </div>
        <ul className="divide-y divide-border border border-border rounded-lg">
          {lines.map((l) => {
            const Icon = l.ok ? CircleCheck : l.required ? CircleX : CircleMinus;
            return (
              <li key={l.name} className="flex items-start gap-3 px-4 py-3">
                <Icon
                  aria-hidden
                  strokeWidth={1.75}
                  className={`size-4 mt-0.5 shrink-0 ${l.ok ? "text-green-600" : l.required ? "text-red-600" : "text-muted-foreground"}`}
                />
                <div className="min-w-0 text-sm">
                  <p className="font-mono text-xs font-semibold text-foreground">{l.name}</p>
                  <p className="text-xs text-muted-foreground mt-0.5 break-words">{l.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-4 text-xs text-muted-foreground space-y-1">
          <p>
            Webhook URL for Telnyx (Messaging, your messaging profile, inbound webhook URL), for replies, STOP and delivery reports:{" "}
            <span className="font-mono text-foreground break-all">{webhookUrl}</span>
          </p>
          <p>The texts themselves go out every 5 minutes, between 9am and 8pm in the customer&apos;s time zone.</p>
        </div>
        <div className="mt-5 pt-5 border-t border-border">
          <TestTextForm disabledReason={ready ? null : "Finish the setup above first (the lines marked with a red X)."} />
        </div>
      </section>

      {/* Orders already in the shop */}
      <section className="bg-white rounded-xl border border-border p-6 mb-6" aria-labelledby="sms-existing">
        <h2 id="sms-existing" className="font-heading font-black text-lg text-foreground mb-1">Orders already in the shop</h2>
        <p className="text-xs text-muted-foreground mb-4">
          New orders get text updates on their own. Orders placed before texts started (paid, awaiting cards, received, in progress or completed, with a US phone) can get them too: each gets one intro text that says how to stop, then the usual updates.
        </p>
        {existing.error ? (
          <p role="alert" className="text-sm text-red-600 font-medium">Couldn&apos;t count the orders: {existing.error}</p>
        ) : (
          <>
            <p className="text-sm text-foreground mb-3">
              {existing.notSetUp
                ? "Texts aren't set up yet."
                : existing.count === 0
                  ? "Every order that can get texts already does."
                  : `${existing.count} order${existing.count === 1 ? "" : "s"} would start getting text updates.`}
            </p>
            {!existing.notSetUp && existing.count > 0 && (
              <ExistingOrdersButton count={existing.count} disabledReason={ready ? null : "Finish the setup above first (the lines marked with a red X)."} />
            )}
          </>
        )}
      </section>

      {/* Replies */}
      <section className="bg-white rounded-xl border border-border p-6 mb-6" aria-labelledby="sms-replies">
        <h2 id="sms-replies" className="font-heading font-black text-lg text-foreground mb-1">Replies</h2>
        <p className="text-xs text-muted-foreground mb-4">
          Texts customers sent us{unhandled > 0 ? ` · ${unhandled} not answered` : ""} · each is also emailed to the shop
        </p>
        {sms.inbound.length === 0 ? (
          <p className="text-sm text-muted-foreground">{sms.setUp ? "No texts from customers yet." : "Texts aren't set up yet."}</p>
        ) : (
          <ul className="divide-y divide-border">
            {sms.inbound.map((r) => <InboundItem key={r.id} r={r} orderLink={orderLink(r.order_id)} customer={r.order_id ? orders.get(r.order_id)?.customer_name ?? null : null} canReply={!consentKnown || consented.has(r.from_phone)} ready={ready} />)}
          </ul>
        )}
      </section>

      {/* Recent texts */}
      <section className="bg-white rounded-xl border border-border p-6 mb-6" aria-labelledby="sms-recent">
        <h2 id="sms-recent" className="font-heading font-black text-lg text-foreground mb-1">Recent texts</h2>
        <p className="text-xs text-muted-foreground mb-4">What the shop sent, and what happened to each</p>
        {sms.messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">{sms.setUp ? "No texts yet." : "Texts aren't set up yet."}</p>
        ) : (
          <ul className="divide-y divide-border">
            {sms.messages.map((m) => <MessageItem key={m.id} m={m} orderLink={orderLink(m.order_id)} />)}
          </ul>
        )}
      </section>

      {/* Opt-outs */}
      <section className="bg-white rounded-xl border border-border p-6" aria-labelledby="sms-optouts">
        <h2 id="sms-optouts" className="font-heading font-black text-lg text-foreground mb-1">Opted out</h2>
        <p className="text-xs text-muted-foreground mb-4">Numbers that replied STOP (or that the carrier says can&apos;t be texted). They get no texts until they reply START.</p>
        {sms.optOuts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No one has opted out.</p>
        ) : (
          <ul className="divide-y divide-border">
            {sms.optOuts.map((o) => (
              <li key={`${o.phone}-${o.at}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <span className="font-medium text-foreground">{formatPhone(o.phone)}</span>
                <span className="text-xs text-muted-foreground">
                  {o.keyword ? `"${o.keyword}" · ` : ""}{smsWhen(o.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function InboundItem({ r, orderLink, customer, canReply, ready }: {
  r: SmsInboundRow;
  orderLink: React.ReactNode;
  customer: string | null;
  canReply: boolean;
  ready: boolean;
}) {
  const keyword = inboundKeyword(r);
  const badge = keyword ? KEYWORD_BADGES[keyword] : null;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-semibold text-foreground">{formatPhone(r.from_phone)}</span>
        {customer && <span className="text-muted-foreground">{customer}</span>}
        {orderLink}
        {badge && <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.label}</span>}
        {!keyword && r.handled_at && <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-700">Answered</span>}
        <span className="text-xs text-muted-foreground ml-auto">{smsWhen(r.created_at)}</span>
      </div>
      {r.body && <p className="mt-1 text-sm text-foreground whitespace-pre-wrap break-words">{r.body}</p>}
      {!keyword && (
        <div className="mt-1">
          {!ready ? null : canReply ? (
            <ReplyBox inboundId={r.id} />
          ) : (
            <p className="text-xs text-muted-foreground">This number never agreed to texts, so answer by email.</p>
          )}
        </div>
      )}
    </li>
  );
}

function MessageItem({ m, orderLink }: { m: SmsMessageRow; orderLink: React.ReactNode }) {
  const badge = smsStatusBadge(m.status);
  const when = m.delivered_at ?? m.sent_at ?? m.created_at;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-semibold text-foreground">{smsKindLabel(m.kind, m.step)}</span>
        <span className="text-muted-foreground">to {formatPhone(m.to_phone)}</span>
        {orderLink}
        <span title={badge.hint} className={`text-xs font-bold px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.label}</span>
        <span className="text-xs text-muted-foreground ml-auto">{smsWhen(when)}</span>
      </div>
      {heldUntil(m) && <p className="mt-0.5 text-xs text-muted-foreground">Goes out {smsWhen(heldUntil(m))}</p>}
      {m.skip_reason && <p className="mt-0.5 text-xs text-muted-foreground">{m.skip_reason}</p>}
      {m.error && <p className="mt-0.5 text-xs text-red-700 font-mono break-words">{m.error}</p>}
      {m.body && <p className="mt-1 text-xs text-muted-foreground whitespace-pre-wrap break-words">{m.body}</p>}
      {m.created_by && <p className="mt-0.5 text-[11px] text-muted-foreground">by {m.created_by}</p>}
    </li>
  );
}
