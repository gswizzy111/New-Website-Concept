import { AdminLink } from "@/components/admin-ui/admin-link";
import { requireAdmin } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAll } from "@/lib/fetch-all";
import { tierLabel } from "@/lib/support-view";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { getClosedDays } from "@/lib/dropoff/closed-days";
import { isClosedDay } from "@/lib/dropoff/area";
import { DropoffActions, ResendConfirmation } from "./dropoff-actions";
import { ClosedDaysEditor } from "./closed-days-editor";
import { addDays, addMonths, dayLabel, hmLabel, isYm, isYmd, monthDays, monthLabel, nyParts, shortDay, slotText, todayNy, weekStart, whenText } from "./time";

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
 * approve or decline, a calendar of every upcoming obligation (approved
 * drop-offs and pickups, plus requests still waiting, faded) as a 14-day
 * agenda or a month grid, and past ones.
 * The exact address is read on the server and shown only on the Calendar tab.
 */
export default async function DropoffsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; view?: string; from?: string; month?: string; day?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const tab: Tab = params.tab === "calendar" || params.tab === "past" ? params.tab : "requests";
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  const today = todayNy();
  // Calendar: a 14-day agenda from `from` (default today), or a month grid
  const view: CalView = params.view === "month" ? "month" : "agenda";
  const agendaFrom = isYmd(params.from) ? params.from : today;
  const month = isYm(params.month) ? params.month : (isYmd(params.day) ? params.day.slice(0, 7) : today.slice(0, 7));
  const calDays = view === "agenda"
    ? Array.from({ length: AGENDA_DAYS }, (_, i) => addDays(agendaFrom, i))
    : monthDays(month);

  let appts: Appt[] = [];
  let loadError: string | null = null;
  try {
    if (tab === "requests") {
      appts = await fetchAll<Appt>((from, to) =>
        admin.from("dropoff_appointments").select(COLUMNS).eq("status", "requested").order("created_at", { ascending: false }).order("id").range(from, to) as unknown as PromiseLike<{ data: Appt[] | null; error: { message: string } | null }>,
      );
    } else if (tab === "calendar") {
      // Every obligation: approved, plus requests still waiting (shown faded).
      // A day either side in UTC, then kept to the shown New York days
      const first = calDays[0];
      const last = calDays[calDays.length - 1];
      appts = await fetchAll<Appt>((from, to) =>
        admin
          .from("dropoff_appointments")
          .select(COLUMNS)
          .in("status", ["approved", "requested"])
          .gte("slot_start", `${addDays(first, -1)}T00:00:00Z`)
          .lt("slot_start", `${addDays(last, 2)}T00:00:00Z`)
          .order("slot_start")
          .order("id")
          .range(from, to) as unknown as PromiseLike<{ data: Appt[] | null; error: { message: string } | null }>,
      );
      const shown = new Set(calDays);
      appts = appts.filter((a) => shown.has(nyParts(a.slot_start).ymd));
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
          <CalendarTab
            appts={appts}
            sums={sums}
            view={view}
            agendaFrom={agendaFrom}
            month={month}
            selectedDay={isYmd(params.day) && params.day.startsWith(month) ? params.day : null}
            days={calDays}
            today={today}
            address={address}
            closedDays={closedDays ?? []}
          />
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

type CalView = "agenda" | "month";
const AGENDA_DAYS = 14;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "(201) 555-1234" for a US number, else as typed. */
function phoneLabel(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : raw;
}

/** tel: link target, digits and a leading + only. */
function telHref(raw: string): string {
  return `tel:${raw.replace(/[^\d+]/g, "")}`;
}

/** Cash / Online and whether it's paid, in a few words. */
function paymentText(a: Appt): { text: string; tone: ChipTone } {
  if (isPickup(a)) return { text: "Nothing to pay", tone: "gray" };
  const paid = isPaid(a);
  if (a.payment === "cash") return paid ? { text: "Cash · paid", tone: "green" } : { text: `Cash · due ${usd(a.orders?.total_cents)}`, tone: "amber" };
  return paid ? { text: "Online · paid", tone: "green" } : { text: "Online · awaiting payment", tone: "amber" };
}

function CalendarTab({ appts, sums, view, agendaFrom, month, selectedDay, days, today, address, closedDays }: {
  appts: Appt[];
  sums: Map<string, Summary>;
  view: CalView;
  agendaFrom: string;
  month: string;
  selectedDay: string | null;
  days: string[];
  today: string;
  address: string | null;
  closedDays: string[];
}) {
  const byDay = new Map<string, Appt[]>();
  for (const a of appts) {
    const { ymd } = nyParts(a.slot_start);
    const list = byDay.get(ymd) ?? [];
    list.push(a);
    byDay.set(ymd, list);
  }
  const approvedCount = appts.filter((a) => a.status === "approved").length;
  const waitingCount = appts.length - approvedCount;

  const href = (q: Record<string, string>) => `/admin/dropoffs?${new URLSearchParams({ tab: "calendar", ...q }).toString()}`;
  const navBtn = "h-9 px-3 rounded-lg border border-border bg-white text-sm font-semibold text-foreground hover:bg-secondary inline-flex items-center";
  const seg = (on: boolean) => `px-3 py-1.5 rounded-md text-sm font-semibold transition-colors ${on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`;

  const title = view === "agenda"
    ? `${shortDay(days[0])} to ${shortDay(days[days.length - 1])}`
    : monthLabel(month);
  const prev = view === "agenda" ? href({ from: addDays(agendaFrom, -AGENDA_DAYS) }) : href({ view: "month", month: addMonths(month, -1) });
  const next = view === "agenda" ? href({ from: addDays(agendaFrom, AGENDA_DAYS) }) : href({ view: "month", month: addMonths(month, 1) });
  const atToday = view === "agenda" ? agendaFrom === today : month === today.slice(0, 7);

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
        <div className="flex flex-col">
          <h2 className="font-heading font-black text-lg text-foreground">{title}</h2>
          <p className="text-xs text-muted-foreground">
            {approvedCount} approved{waitingCount ? `, ${waitingCount} awaiting your approval` : ""} · New York time
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-lg border border-border bg-white p-1" role="group" aria-label="Calendar layout">
            <AdminLink href={href({})} aria-current={view === "agenda" ? "page" : undefined} className={seg(view === "agenda")}>Agenda</AdminLink>
            <AdminLink href={href({ view: "month" })} aria-current={view === "month" ? "page" : undefined} className={seg(view === "month")}>Month</AdminLink>
          </div>
          <AdminLink href={prev} className={navBtn} aria-label={view === "agenda" ? "Previous 14 days" : "Previous month"}>← Prev</AdminLink>
          {!atToday && <AdminLink href={view === "agenda" ? href({}) : href({ view: "month" })} className={navBtn}>Today</AdminLink>}
          <AdminLink href={next} className={navBtn} aria-label={view === "agenda" ? "Next 14 days" : "Next month"}>Next →</AdminLink>
          <a href="/api/admin/dropoffs/calendar.ics" download className={navBtn} title="Approved drop-offs and pickups for the next 60 days, as a calendar file">
            Add to my calendar
          </a>
        </div>
      </div>

      {view === "agenda" ? (
        <Agenda days={days} byDay={byDay} sums={sums} today={today} closedDays={closedDays} />
      ) : (
        <MonthGrid
          month={month}
          days={days}
          byDay={byDay}
          sums={sums}
          today={today}
          selectedDay={selectedDay ?? (today.startsWith(month) ? today : days.find((d) => byDay.has(d)) ?? days[0])}
          closedDays={closedDays}
          dayHref={(d) => href({ view: "month", month, day: d })}
        />
      )}
    </section>
  );
}

function dayHeading(d: string, today: string): string {
  if (d === today) return `Today · ${dayLabel(d)}`;
  if (d === addDays(today, 1)) return `Tomorrow · ${dayLabel(d)}`;
  return dayLabel(d);
}

/** The agenda: Today and Tomorrow always, then each day that has something. */
function Agenda({ days, byDay, sums, today, closedDays }: {
  days: string[]; byDay: Map<string, Appt[]>; sums: Map<string, Summary>; today: string; closedDays: string[];
}) {
  const shown = days.filter((d) => byDay.has(d) || d === today || d === addDays(today, 1));
  if (shown.length === 0) {
    return <p className="bg-white rounded-xl border border-border p-6 text-sm text-muted-foreground">Nothing scheduled in these 14 days.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {shown.map((d) => (
        <DayList key={d} day={d} heading={dayHeading(d, today)} appts={byDay.get(d) ?? []} sums={sums} closed={isClosedDay(d, closedDays)} highlight={d === today} />
      ))}
    </div>
  );
}

function DayList({ day, heading, appts, sums, closed, highlight }: {
  day: string; heading: string; appts: Appt[]; sums: Map<string, Summary>; closed: boolean; highlight?: boolean;
}) {
  return (
    <section aria-labelledby={`day-${day}`} className={`bg-white rounded-xl border p-4 sm:p-5 flex flex-col gap-3 ${highlight ? "border-primary/50" : "border-border"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`day-${day}`} className="font-heading font-black text-base text-foreground">{heading}</h3>
        {closed && <Chip tone="gray">Closed</Chip>}
        {appts.length > 0 && <span className="text-xs text-muted-foreground">{appts.length} {appts.length === 1 ? "appointment" : "appointments"}</span>}
      </div>
      {appts.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing scheduled.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {appts.map((a) => <AgendaItem key={a.id} a={a} sum={a.order_id ? sums.get(a.order_id) : undefined} />)}
        </ul>
      )}
    </section>
  );
}

function AgendaItem({ a, sum }: { a: Appt; sum?: Summary }) {
  const waiting = a.status === "requested";
  const pay = paymentText(a);
  const cards = sum ? sum.cardCount : cashCards(a).length;
  return (
    <li className={`py-3 first:pt-0 last:pb-0 grid grid-cols-[4.5rem_1fr] sm:grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2 ${waiting ? "opacity-60" : ""}`}>
      <p className="text-sm sm:text-base font-bold tabular-nums text-foreground pt-0.5">{hmLabel(nyParts(a.slot_start).hm)}</p>
      <div className="flex flex-col gap-1.5 min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold text-foreground">{a.customer_name}</span>
          {a.order_id ? (
            <AdminLink href={`/admin/orders/${a.order_id}`} className="text-sm font-semibold text-primary hover:underline">
              {a.orders?.order_number ? `#${a.orders.order_number}` : "Open order"}
            </AdminLink>
          ) : null}
          <Chip tone={isPickup(a) ? "blue" : "primary"}>{isPickup(a) ? "Pickup" : "Drop-off"}</Chip>
          <Chip tone={pay.tone}>{pay.text}</Chip>
          {waiting && <Chip tone="amber">Awaiting your approval</Chip>}
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>{cards} card{cards === 1 ? "" : "s"}{sum && sum.tiers.length ? ` · ${sum.tiers.join(", ")}` : ""}</span>
          {a.customer_phone ? (
            <a href={telHref(a.customer_phone)} className="font-semibold text-foreground hover:underline">{phoneLabel(a.customer_phone)}</a>
          ) : (
            <span>No phone</span>
          )}
        </p>
        {waiting ? (
          <AdminLink href="/admin/dropoffs" className="w-fit text-xs font-semibold text-primary hover:underline">Review in Requests</AdminLink>
        ) : (
          <div className="flex flex-col gap-1">
            {!a.approval_sent_at && <p className="text-xs font-semibold text-red-700">Confirmation not sent yet.</p>}
            <ResendConfirmation id={a.id} />
          </div>
        )}
        <details className="group">
          <summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">Details</summary>
          <div className="mt-2 flex flex-col gap-3">
            <Details a={a} sum={sum} />
            <Decision a={a} />
          </div>
        </details>
      </div>
    </li>
  );
}

/** A month at a glance: a dot per appointment (hollow while it waits for approval); a day opens its list below. */
function MonthGrid({ month, days, byDay, sums, today, selectedDay, closedDays, dayHref }: {
  month: string;
  days: string[];
  byDay: Map<string, Appt[]>;
  sums: Map<string, Summary>;
  today: string;
  selectedDay: string;
  closedDays: string[];
  dayHref: (ymd: string) => string;
}) {
  const lead = Math.round((Date.parse(`${days[0]}T12:00:00Z`) - Date.parse(`${weekStart(days[0])}T12:00:00Z`)) / 86_400_000);
  const cells: (string | null)[] = [...Array.from({ length: lead }, () => null), ...days];
  while (cells.length % 7) cells.push(null);
  const selected = byDay.get(selectedDay) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-white rounded-xl border border-border p-2 sm:p-3">
        <div className="grid grid-cols-7 gap-1">
          {WEEKDAYS.map((w) => (
            <div key={w} aria-hidden className="px-1 pb-1 text-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{w}</div>
          ))}
          {cells.map((d, i) => {
            if (!d) return <div key={`pad-${i}`} aria-hidden className="min-h-14 sm:min-h-20" />;
            const list = byDay.get(d) ?? [];
            const approved = list.filter((a) => a.status === "approved");
            const waiting = list.filter((a) => a.status !== "approved");
            const isSel = d === selectedDay;
            const closed = isClosedDay(d, closedDays);
            const label = `${dayLabel(d)}: ${approved.length} approved${waiting.length ? `, ${waiting.length} awaiting approval` : ""}${closed ? ", closed" : ""}`;
            return (
              <AdminLink
                key={d}
                href={dayHref(d)}
                aria-label={label}
                aria-current={isSel ? "date" : undefined}
                className={`min-h-14 sm:min-h-20 rounded-lg border p-1.5 flex flex-col gap-1 transition-colors ${
                  isSel ? "border-primary bg-primary/10" : "border-border hover:bg-secondary"
                } ${closed && !list.length ? "bg-secondary/40" : ""}`}
              >
                <span className={`text-xs font-bold tabular-nums ${d === today ? "inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground" : closed ? "text-muted-foreground" : "text-foreground"}`}>
                  {Number(d.slice(8))}
                </span>
                {list.length > 0 && (
                  <span className="flex flex-wrap items-center gap-1" aria-hidden>
                    {approved.slice(0, 6).map((a) => (
                      <span key={a.id} className={`h-2 w-2 rounded-full ${isPickup(a) ? "bg-blue-600" : "bg-primary"}`} />
                    ))}
                    {waiting.slice(0, 6).map((a) => (
                      <span key={a.id} className="h-2 w-2 rounded-full border-2 border-amber-500" />
                    ))}
                    {list.length > 12 && <span className="text-[10px] font-semibold text-muted-foreground">+{list.length - 12}</span>}
                  </span>
                )}
                {list.length > 0 && <span className="hidden sm:block text-[11px] text-muted-foreground">{list.length} appt{list.length === 1 ? "" : "s"}</span>}
              </AdminLink>
            );
          })}
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" aria-hidden /> Drop-off</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-600" aria-hidden /> Pickup</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full border-2 border-amber-500" aria-hidden /> Awaiting your approval</span>
        </p>
      </div>

      <DayList
        day={selectedDay}
        heading={dayHeading(selectedDay, today)}
        appts={selected}
        sums={sums}
        closed={isClosedDay(selectedDay, closedDays)}
      />
    </div>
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

type ChipTone = "green" | "amber" | "red" | "gray" | "blue" | "primary";
function Chip({ tone, children }: { tone: ChipTone; children: React.ReactNode }) {
  const cls = {
    green: "bg-green-100 text-green-800",
    amber: "bg-amber-100 text-amber-900",
    red: "bg-red-100 text-red-800",
    gray: "bg-secondary text-foreground",
    blue: "bg-blue-100 text-blue-800",
    primary: "bg-primary/10 text-primary",
  }[tone];
  return <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${cls}`}>{children}</span>;
}
