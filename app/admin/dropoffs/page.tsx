import { AdminLink } from "@/components/admin-ui/admin-link";
import { requireAdmin } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/lib/fetch-all";
import { tierLabel } from "@/lib/support-view";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { getClosedDays } from "@/lib/dropoff/closed-days";
import { DropoffActions } from "./dropoff-actions";
import { ClosedDaysEditor } from "./closed-days-editor";
import { SLOT_TIMES, addDays, dayLabel, hmLabel, isYmd, nyParts, slotText, todayNy, weekStart, whenText } from "./time";

export const dynamic = "force-dynamic";

const COLUMNS =
  "id, order_id, kind, slot_start, status, payment, customer_name, customer_email, customer_phone, cards, customer_note, admin_note, decided_at, decided_by, approval_sent_at, switched_from, created_at, orders:orders!dropoff_appointments_order_id_fkey(order_number, payment_status, total_cents, restoration_tier, status)";

type CashCard = { name?: string | null; set?: string | null; year?: string | number | null; value_cents?: number | null; notes?: string | null };

type Appt = {
  id: string;
  order_id: string | null;
  kind: string;
  slot_start: string;
  status: "requested" | "approved" | "declined" | "cancelled" | "expired";
  /** "none": a pickup of finished cards (kind 'pickup', lib/pickup.ts) */
  payment: "online" | "cash" | "none";
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  cards: unknown;
  customer_note: string | null;
  admin_note: string | null;
  decided_at: string | null;
  decided_by: string | null;
  approval_sent_at: string | null;
  /** Set when the customer switched a shipped order to a drop-off (lib/dropoff/switch.ts) */
  switched_from: string | null;
  created_at: string;
  orders: { order_number: string | null; payment_status: string | null; total_cents: number | null; restoration_tier: string | null; status: string | null } | null;
};

type Summary = { cardCount: number; tiers: string[] };

type Tab = "requests" | "calendar" | "past";
const TABS: { key: Tab; label: string }[] = [
  { key: "requests", label: "Requests" },
  { key: "calendar", label: "Calendar" },
  { key: "past", label: "Past" },
];

// Online holds lapse when unpaid this long after the request (spec: 60 + 5 minutes)
const ONLINE_HOLD_MS = 65 * 60 * 1000;

const usd = (cents: number | null | undefined) =>
  cents == null ? "—" : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

const isPaid = (a: Appt) => a.orders?.payment_status === "paid";
/** A pickup of finished cards in Ridgewood (lib/pickup.ts), not a drop-off */
const isPickup = (a: Appt) => a.kind === "pickup";

function cashCards(a: Appt): CashCard[] {
  return Array.isArray(a.cards) ? (a.cards as CashCard[]).filter((c) => c && typeof c === "object") : [];
}

/** Each order's card count and tiers (refunded cards left out). */
async function summaries(admin: ReturnType<typeof createAdminClient>, appts: Appt[]): Promise<Map<string, Summary>> {
  const ids = [...new Set(appts.map((a) => a.order_id).filter((id): id is string => !!id))];
  const out = new Map<string, Summary>();
  const tierOf = new Map(appts.filter((a) => a.order_id).map((a) => [a.order_id as string, a.orders?.restoration_tier ?? null]));
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const cards = await fetchAll<{ id: string; order_id: string; tier: string | null; status: string | null }>((from, to) =>
      admin.from("cards").select("id, order_id, tier, status").in("order_id", chunk).order("id").range(from, to),
    ).catch(() => []);
    for (const id of chunk) {
      const own = cards.filter((c) => c.order_id === id && c.status !== "refunded");
      const tiers = new Set(own.map((c) => tierLabel(c.tier ?? tierOf.get(id))).filter((t) => t !== "—"));
      if (tiers.size === 0 && tierOf.get(id)) tiers.add(tierLabel(tierOf.get(id)));
      out.set(id, { cardCount: own.length, tiers: [...tiers] });
    }
  }
  return out;
}

/**
 * Drop-offs (owner, Dec 12 2026; docs/dropoff/SPEC.md): drop-off requests to
 * approve or decline, a week calendar of approved appointments, and past ones.
 * The exact address is read on the server and shown only on the Calendar tab.
 */
export default async function DropoffsPage({ searchParams }: { searchParams: Promise<{ tab?: string; week?: string }> }) {
  await requireAdmin();
  const params = await searchParams;
  const tab: Tab = params.tab === "calendar" || params.tab === "past" ? params.tab : "requests";
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  const today = todayNy();
  const monday = weekStart(isYmd(params.week) ? params.week : today);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(monday, i));

  let appts: Appt[] = [];
  let loadError: string | null = null;
  try {
    if (tab === "requests") {
      appts = await fetchAll<Appt>((from, to) =>
        admin.from("dropoff_appointments").select(COLUMNS).eq("status", "requested").order("created_at", { ascending: false }).order("id").range(from, to) as unknown as PromiseLike<{ data: Appt[] | null; error: { message: string } | null }>,
      );
    } else if (tab === "calendar") {
      // A day either side of the week in UTC, then kept to the week's New York days
      appts = await fetchAll<Appt>((from, to) =>
        admin
          .from("dropoff_appointments")
          .select(COLUMNS)
          .eq("status", "approved")
          .gte("slot_start", `${addDays(monday, -1)}T00:00:00Z`)
          .lt("slot_start", `${addDays(monday, 8)}T00:00:00Z`)
          .order("slot_start")
          .order("id")
          .range(from, to) as unknown as PromiseLike<{ data: Appt[] | null; error: { message: string } | null }>,
      );
      appts = appts.filter((a) => weekDays.includes(nyParts(a.slot_start).ymd));
    } else {
      const { data, error } = await admin
        .from("dropoff_appointments")
        .select(COLUMNS)
        .or(`status.in.(declined,cancelled,expired),and(status.eq.approved,slot_start.lt."${nowIso}")`)
        .order("slot_start", { ascending: false })
        .limit(200);
      if (error) throw new Error(error.message);
      appts = (data ?? []) as unknown as Appt[];
    }
  } catch (e) {
    loadError = e instanceof Error ? e.message : String(e);
  }
  const missingTable = !!loadError && /dropoff_appointments|42P01|does not exist/.test(loadError);
  const sums = await summaries(admin, appts);

  const address = tab === "calendar" ? getDropoffAddress() : null;
  const closedDays = await getClosedDays(admin);

  return (
    <div className="min-h-screen bg-secondary/30">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 flex flex-col gap-6">
        <div>
          <h1 className="font-heading font-black text-3xl text-foreground">Drop-offs</h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
            Customers request a time to drop cards off in Ridgewood (Monday to Saturday, 11:00 AM to 3:00 PM, New York time). Approving emails them the exact address.
            Online requests can be approved once the order is paid; cash is paid at drop-off, before work starts.
            Pickups (marked Pickup) are customers collecting finished cards: approve them the same way, and set the order to Delivered once they have their cards.
          </p>
        </div>

        <ClosedDaysEditor initialDays={closedDays ?? []} today={today} loadFailed={closedDays === null} />

        <nav className="flex gap-1 rounded-xl border border-border bg-white p-1 w-fit" aria-label="Drop-off views">
          {TABS.map((t) => (
            <AdminLink
              key={t.key}
              href={t.key === "requests" ? "/admin/dropoffs" : `/admin/dropoffs?tab=${t.key}`}
              aria-current={tab === t.key ? "page" : undefined}
              className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${tab === t.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
            >
              {t.label}
            </AdminLink>
          ))}
        </nav>

        {missingTable ? (
          <p className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">Drop-offs aren&apos;t set up in the database yet.</p>
        ) : loadError ? (
          <p className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">Couldn&apos;t load drop-offs: {loadError}</p>
        ) : tab === "requests" ? (
          <RequestsTab appts={appts} sums={sums} />
        ) : tab === "calendar" ? (
          <CalendarTab appts={appts} sums={sums} monday={monday} weekDays={weekDays} today={today} address={address} />
        ) : (
          <PastTab appts={appts} sums={sums} nowIso={nowIso} />
        )}
      </div>
    </div>
  );
}

// ── Requests ─────────────────────────────────────────────────────────────

function RequestsTab({ appts, sums }: { appts: Appt[]; sums: Map<string, Summary> }) {
  if (appts.length === 0) {
    return <section className="bg-white rounded-xl border border-border p-6 text-sm text-muted-foreground">No drop-off requests waiting.</section>;
  }
  const ready = appts.filter((a) => a.payment === "cash" || isPickup(a) || isPaid(a)).length;
  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {appts.length} request{appts.length === 1 ? "" : "s"}, {ready} ready to review. Newest first.
      </p>
      {appts.map((a) => {
        const awaiting = a.payment === "online" && !isPaid(a);
        const lapsed = awaiting && Date.now() - Date.parse(a.created_at) > ONLINE_HOLD_MS;
        const slotPast = Date.parse(a.slot_start) < Date.now();
        return (
          <article key={a.id} className="bg-white rounded-xl border border-border p-4 sm:p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <p className="font-heading font-black text-xl text-foreground">{slotText(a.slot_start)}</p>
                <p className="text-xs text-muted-foreground">Requested {whenText(a.created_at)} · New York time</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {isPickup(a) && <Chip tone="blue">Pickup</Chip>}
                {awaiting ? (
                  <Chip tone="amber">{lapsed ? "Awaiting payment (hold lapsed)" : "Awaiting payment"}</Chip>
                ) : (
                  <Chip tone="green">Ready to review</Chip>
                )}
                {a.switched_from && <Chip tone="gray">{a.switched_from === "buy_label" ? "Switched from shipping (prepaid label)" : "Switched from shipping"}</Chip>}
                {slotPast && <Chip tone="red">Time has passed</Chip>}
              </div>
            </div>
            <Details a={a} sum={a.order_id ? sums.get(a.order_id) : undefined} />
            <DropoffActions
              id={a.id}
              canApprove={!awaiting && !slotPast}
              approveBlockedReason={awaiting ? "Approve unlocks once the order is paid online." : slotPast ? "This time has already passed." : undefined}
            />
          </article>
        );
      })}
    </section>
  );
}

// ── Calendar ─────────────────────────────────────────────────────────────

function CalendarTab({ appts, sums, monday, weekDays, today, address }: {
  appts: Appt[]; sums: Map<string, Summary>; monday: string; weekDays: string[]; today: string; address: string | null;
}) {
  const at = new Map<string, Appt>();
  for (const a of appts) {
    const { ymd, hm } = nyParts(a.slot_start);
    at.set(`${ymd} ${hm}`, a);
  }
  const weekHref = (ymd: string) => `/admin/dropoffs?tab=calendar&week=${ymd}`;
  const navBtn = "h-9 px-3 rounded-lg border border-border bg-white text-sm font-semibold text-foreground hover:bg-secondary flex items-center";
  const offGrid = appts.filter((a) => !SLOT_TIMES.includes(nyParts(a.slot_start).hm));

  return (
    <section className="flex flex-col gap-4">
      {address ? (
        <p className="text-sm text-muted-foreground">
          Drop-off address (sent only on approval): <span className="font-semibold text-foreground">{address}</span>
        </p>
      ) : (
        <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          DROPOFF_ADDRESS isn&apos;t set in Netlify, so approval messages say the exact address will be sent separately.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading font-black text-lg text-foreground">
          Week of {dayLabel(monday)} · {appts.length} approved
        </h2>
        <div className="flex gap-2">
          <AdminLink href={weekHref(addDays(monday, -7))} className={navBtn} aria-label="Previous week">← Prev</AdminLink>
          <AdminLink href={weekHref(weekStart(today))} className={navBtn}>This week</AdminLink>
          <AdminLink href={weekHref(addDays(monday, 7))} className={navBtn} aria-label="Next week">Next →</AdminLink>
        </div>
      </div>

      {/* Desktop: day columns, 15-minute rows from 11:00 to 2:45 */}
      <div className="hidden md:block bg-white rounded-xl border border-border overflow-x-auto">
        <table className="w-full min-w-[820px] table-fixed border-collapse text-xs">
          <thead>
            <tr>
              <th className="w-20 border-b border-border p-2 text-left font-semibold text-muted-foreground">Time</th>
              {weekDays.map((d) => (
                <th key={d} className={`border-b border-l border-border p-2 text-left font-bold ${d === today ? "bg-primary/10 text-foreground" : "text-foreground"}`}>
                  {dayLabel(d)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {SLOT_TIMES.map((hm) => (
              <tr key={hm} className={hm.endsWith(":00") ? "border-t-2 border-border" : ""}>
                <td className="border-b border-border px-2 py-1 align-top tabular-nums text-muted-foreground whitespace-nowrap">{hmLabel(hm)}</td>
                {weekDays.map((d) => {
                  const a = at.get(`${d} ${hm}`);
                  return (
                    <td key={d} className={`border-b border-l border-border p-1 align-top h-10 ${d === today ? "bg-primary/5" : ""}`}>
                      {a && <SlotBlock a={a} sum={a.order_id ? sums.get(a.order_id) : undefined} />}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phones: the week as a list grouped by day */}
      <div className="md:hidden flex flex-col gap-3">
        {appts.length === 0 ? (
          <p className="bg-white rounded-xl border border-border p-4 text-sm text-muted-foreground">No approved drop-offs this week.</p>
        ) : (
          weekDays.map((d) => {
            const day = appts.filter((a) => nyParts(a.slot_start).ymd === d);
            if (day.length === 0) return null;
            return (
              <div key={d} className="bg-white rounded-xl border border-border p-4 flex flex-col gap-2">
                <h3 className="font-heading font-black text-base text-foreground">{dayLabel(d)}{d === today ? " · Today" : ""}</h3>
                {day.map((a) => (
                  <div key={a.id} className="flex items-start gap-3 border-t border-border pt-2 first-of-type:border-t-0 first-of-type:pt-0">
                    <span className="w-16 shrink-0 text-sm font-bold tabular-nums text-foreground">{hmLabel(nyParts(a.slot_start).hm)}</span>
                    <SlotBlock a={a} sum={a.order_id ? sums.get(a.order_id) : undefined} wide />
                  </div>
                ))}
              </div>
            );
          })
        )}
      </div>

      {offGrid.length > 0 && (
        <p className="text-xs text-amber-900">
          {offGrid.length} approved drop-off{offGrid.length === 1 ? " is" : "s are"} outside 11:00 to 3:00 and only {offGrid.length === 1 ? "shows" : "show"} in the phone list.
        </p>
      )}

      {appts.length > 0 && (
        <details className="bg-white rounded-xl border border-border p-4">
          <summary className="cursor-pointer text-sm font-semibold text-foreground">Full details for this week</summary>
          <div className="mt-4 flex flex-col divide-y divide-border">
            {appts.map((a) => (
              <div key={a.id} className="py-4 flex flex-col gap-3">
                <p className="font-heading font-black text-base text-foreground">{slotText(a.slot_start)}</p>
                <Details a={a} sum={a.order_id ? sums.get(a.order_id) : undefined} />
                <Decision a={a} />
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function SlotBlock({ a, sum, wide }: { a: Appt; sum?: Summary; wide?: boolean }) {
  const cashDue = a.payment === "cash" && !isPaid(a);
  const inner = (
    <>
      <span className="block font-semibold text-foreground truncate">{isPickup(a) ? "Pickup: " : ""}{a.customer_name}</span>
      <span className="block text-[11px] text-muted-foreground truncate">
        {a.orders?.order_number ? `#${a.orders.order_number} · ` : ""}
        {sum ? `${sum.cardCount} card${sum.cardCount === 1 ? "" : "s"} · ` : ""}
        {isPickup(a) ? "Picking up finished cards" : cashDue ? `Cash due ${usd(a.orders?.total_cents)}` : a.payment === "cash" ? "Cash, paid" : "Paid online"}
      </span>
      {!a.approval_sent_at && <span className="block text-[11px] font-semibold text-red-700">Approval not sent</span>}
    </>
  );
  const cls = `block rounded-md px-2 py-1 ${isPickup(a) ? "bg-blue-50 border border-blue-300" : cashDue ? "bg-amber-50 border border-amber-300" : "bg-green-50 border border-green-300"} ${wide ? "flex-1 min-w-0" : ""}`;
  return a.order_id ? (
    <AdminLink href={`/admin/orders/${a.order_id}`} className={`${cls} hover:brightness-95`}>{inner}</AdminLink>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

// ── Past ─────────────────────────────────────────────────────────────────

const STATUS_CHIP: Record<string, { label: string; tone: ChipTone }> = {
  approved: { label: "Approved", tone: "green" },
  declined: { label: "Declined", tone: "red" },
  cancelled: { label: "Cancelled", tone: "gray" },
  expired: { label: "Expired", tone: "gray" },
};

function PastTab({ appts, sums, nowIso }: { appts: Appt[]; sums: Map<string, Summary>; nowIso: string }) {
  if (appts.length === 0) {
    return <section className="bg-white rounded-xl border border-border p-6 text-sm text-muted-foreground">Nothing here yet.</section>;
  }
  return (
    <section className="bg-white rounded-xl border border-border p-4 sm:p-6 flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">Declined, cancelled and expired requests, and approved drop-offs whose time has passed (latest 200).</p>
      <div className="flex flex-col divide-y divide-border">
        {appts.map((a) => {
          const chip = STATUS_CHIP[a.status] ?? { label: a.status, tone: "gray" as ChipTone };
          return (
            <details key={a.id} className="py-3 group">
              <summary className="cursor-pointer list-none flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-sm font-bold text-foreground">{slotText(a.slot_start)}</span>
                <Chip tone={chip.tone}>{a.status === "approved" && a.slot_start < nowIso ? "Approved, time passed" : chip.label}</Chip>
                {isPickup(a) && <Chip tone="blue">Pickup</Chip>}
                <span className="text-sm text-foreground">{a.customer_name}</span>
                {a.orders?.order_number && <span className="text-xs text-muted-foreground">#{a.orders.order_number}</span>}
                <span className="text-xs text-muted-foreground">{isPickup(a) ? "Pickup" : a.payment === "cash" ? "Cash" : "Online"}</span>
                {a.switched_from && <Chip tone="gray">Switched from shipping</Chip>}
                <span className="ml-auto text-xs text-primary group-open:hidden">Details</span>
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <Details a={a} sum={a.order_id ? sums.get(a.order_id) : undefined} />
                <Decision a={a} />
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}

// ── Shared pieces ────────────────────────────────────────────────────────

function Details({ a, sum }: { a: Appt; sum?: Summary }) {
  const cards = cashCards(a);
  const paid = isPaid(a);
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
      <div className="flex flex-col gap-0.5 min-w-0">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Customer</p>
        <p className="font-semibold text-foreground">{a.customer_name}</p>
        <a href={`mailto:${a.customer_email}`} className="text-primary hover:underline break-all">{a.customer_email}</a>
        {a.customer_phone ? <a href={`tel:${a.customer_phone}`} className="text-foreground hover:underline">{a.customer_phone}</a> : <span className="text-muted-foreground">No phone</span>}
      </div>

      <div className="flex flex-col gap-0.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Payment</p>
        {isPickup(a) && <p className="font-semibold text-blue-800">Pickup of finished cards (nothing to pay at pickup). Set the order to Delivered once they have them.</p>}
        <p className="text-foreground">{isPickup(a) ? `Order status: ${a.orders?.status ?? "unknown"}` : a.payment === "cash" ? "Cash at drop-off" : "Online (Stripe)"}</p>
        <p className={paid ? "font-semibold text-green-700" : a.payment === "cash" ? "font-semibold text-amber-800" : "font-semibold text-amber-800"}>
          {paid ? "Paid" : a.payment === "cash" ? `Cash due at drop-off: ${usd(a.orders?.total_cents)}` : "Awaiting payment"}
        </p>
      </div>

      <div className="flex flex-col gap-0.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Order</p>
        {a.order_id ? (
          <AdminLink href={`/admin/orders/${a.order_id}`} className="font-semibold text-primary hover:underline">
            {a.orders?.order_number ? `#${a.orders.order_number}` : "Open order"}
          </AdminLink>
        ) : (
          <p className="text-muted-foreground">No order linked</p>
        )}
        <p className="text-foreground">
          {sum ? `${sum.cardCount} card${sum.cardCount === 1 ? "" : "s"}` : null}
          {sum && sum.tiers.length ? ` · ${sum.tiers.join(", ")}` : null}
          {a.kind === "prep" && !(sum?.tiers.includes("Prep")) ? " · Prep" : null}
        </p>
        <p className="text-foreground">Total {usd(a.orders?.total_cents)}</p>
      </div>

      {cards.length > 0 && (
        <div className="md:col-span-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">Cards they&apos;ll bring ({cards.length})</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1 pr-3 font-semibold">Card</th>
                  <th className="py-1 pr-3 font-semibold">Set / year</th>
                  <th className="py-1 pr-3 font-semibold text-right">Declared value</th>
                  <th className="py-1 font-semibold">Notes</th>
                </tr>
              </thead>
              <tbody>
                {cards.map((c, i) => (
                  <tr key={i} className="border-t border-border align-top">
                    <td className="py-1 pr-3 text-foreground">{c.name || "—"}</td>
                    <td className="py-1 pr-3 text-foreground">{[c.set, c.year].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="py-1 pr-3 text-right tabular-nums text-foreground">{typeof c.value_cents === "number" ? usd(c.value_cents) : "—"}</td>
                    <td className="py-1 text-foreground whitespace-pre-wrap">{c.notes || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {a.customer_note && (
        <div className="md:col-span-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mb-1">Customer note</p>
          <p className="text-foreground whitespace-pre-wrap rounded-lg bg-secondary/50 p-2">{a.customer_note}</p>
        </div>
      )}
    </div>
  );
}

function Decision({ a }: { a: Appt }) {
  if (!a.decided_at && !a.admin_note) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {a.decided_at ? `${a.status === "approved" ? "Approved" : a.status === "declined" ? "Declined" : "Decided"} ${whenText(a.decided_at)}${a.decided_by ? ` by ${a.decided_by}` : ""}.` : ""}
      {a.admin_note ? ` Note: ${a.admin_note}` : ""}
    </p>
  );
}

type ChipTone = "green" | "amber" | "red" | "gray" | "blue";
function Chip({ tone, children }: { tone: ChipTone; children: React.ReactNode }) {
  const cls = {
    green: "bg-green-100 text-green-800",
    amber: "bg-amber-100 text-amber-900",
    red: "bg-red-100 text-red-800",
    gray: "bg-secondary text-foreground",
    blue: "bg-blue-100 text-blue-800",
  }[tone];
  return <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${cls}`}>{children}</span>;
}
