import { AdminLink } from "@/components/admin-ui/admin-link";
import { requireAdmin } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { orderLabel } from "@/lib/card-inquiries";
import { daysPastDue, dueText, usd } from "@/lib/unpaid-orders";
import { AddUnpaid } from "./add-unpaid";
import { UnpaidRowActions, type UnpaidRowData } from "./unpaid-row-actions";

export const dynamic = "force-dynamic";

const COLUMNS =
  "id, order_id, customer_name, customer_email, customer_phone, description, amount_cents, due_date, notes, status, paid_at, paid_method, paid_by, created_by, created_at, updated_by, updated_at, orders(order_number, payment_status, status)";

type Row = UnpaidRowData & {
  paid_at: string | null; paid_method: string | null; paid_by: string | null;
  created_by: string | null; created_at: string; updated_by: string | null; updated_at: string;
  orders: { order_number: string | null; payment_status: string | null; status: string | null } | null;
};

const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });

/**
 * Unpaid Orders / To Be Paid (owner, Dec 3 2026): orders placed off the site
 * (or on it) that haven't been paid. Add one by searching the site's orders or
 * typing a new one; mark it paid when the money comes in (lib/unpaid-orders.ts).
 */
export default async function UnpaidOrdersPage() {
  await requireAdmin();
  const admin = createAdminClient();
  const [unpaidRes, paidRes] = await Promise.all([
    admin.from("unpaid_orders").select(COLUMNS).eq("status", "unpaid").order("due_date", { ascending: true, nullsFirst: false }).order("created_at", { ascending: true }),
    admin.from("unpaid_orders").select(COLUMNS).eq("status", "paid").order("paid_at", { ascending: false }).limit(100),
  ]);
  const missingTable = unpaidRes.error?.code === "42P01" || /unpaid_orders/.test(unpaidRes.error?.message ?? "");
  const unpaid = (unpaidRes.data ?? []) as unknown as Row[];
  const paid = (paidRes.data ?? []) as unknown as Row[];
  const owed = unpaid.reduce((s, r) => s + r.amount_cents, 0);
  const overdue = unpaid.filter((r) => (daysPastDue(r.due_date) ?? 0) > 0);

  return (
    <div className="min-h-screen bg-secondary/30">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 flex flex-col gap-6">
        <div>
          <h1 className="font-heading font-black text-3xl text-foreground">Unpaid Orders / To Be Paid</h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
            Orders placed outside the site that haven&apos;t been paid yet. Add an order that&apos;s already on the site with the search, or add a new one.
            Mark it paid when the money comes in.
          </p>
        </div>

        {missingTable ? (
          <p className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">Unpaid orders aren&apos;t set up in the database yet.</p>
        ) : unpaidRes.error ? (
          <p className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">Couldn&apos;t load the list: {unpaidRes.error.message}</p>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Stat label="Unpaid" value={String(unpaid.length)} />
          <Stat label="Total owed" value={usd(owed)} />
          <Stat label="Overdue" value={String(overdue.length)} tone={overdue.length ? "bad" : undefined} />
        </div>

        <AddUnpaid />

        <section className="bg-white rounded-xl border border-border p-4 sm:p-6">
          <h2 className="font-heading font-black text-lg text-foreground mb-4">To be paid ({unpaid.length})</h2>
          {unpaid.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing unpaid.</p>
          ) : (
            <div className="flex flex-col divide-y divide-border">
              {unpaid.map((r) => {
                const late = daysPastDue(r.due_date);
                return (
                  <div key={r.id} className="py-4 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-heading font-black text-xl text-foreground tabular-nums">{usd(r.amount_cents)}</span>
                      <Who r={r} />
                      {r.due_date ? (
                        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${late !== null && late > 0 ? "bg-red-100 text-red-800" : late === 0 ? "bg-amber-100 text-amber-900" : "bg-secondary text-foreground"}`}>
                          {dueText(r.due_date)}
                        </span>
                      ) : null}
                      {r.orders?.payment_status === "paid" ? (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">Order shows paid on the site</span>
                      ) : null}
                    </div>
                    {r.description ? <p className="text-sm text-foreground">{r.description}</p> : null}
                    {r.notes ? <p className="text-xs text-muted-foreground whitespace-pre-wrap">{r.notes}</p> : null}
                    <p className="text-xs text-muted-foreground">
                      Added {date(r.created_at)}{r.created_by ? ` by ${r.created_by}` : ""}
                      {r.updated_by && r.updated_at !== r.created_at ? ` · edited ${date(r.updated_at)} by ${r.updated_by}` : ""}
                    </p>
                    <UnpaidRowActions row={r} />
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="bg-white rounded-xl border border-border p-4 sm:p-6">
          <h2 className="font-heading font-black text-lg text-foreground mb-4">Paid (latest {paid.length})</h2>
          {paid.length === 0 ? (
            <p className="text-sm text-muted-foreground">None yet.</p>
          ) : (
            <div className="flex flex-col divide-y divide-border">
              {paid.map((r) => (
                <div key={r.id} className="py-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-bold tabular-nums text-foreground">{usd(r.amount_cents)}</span>
                  <Who r={r} />
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                    Paid{r.paid_method ? ` · ${r.paid_method}` : ""}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {r.paid_at ? date(r.paid_at) : ""}{r.paid_by ? ` by ${r.paid_by}` : ""}
                    {r.description ? ` · ${r.description}` : ""}
                  </span>
                  <span className="ml-auto"><UnpaidRowActions row={r} /></span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "bad" }) {
  return (
    <div className="bg-white rounded-xl border border-border px-4 py-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={`font-heading font-black text-2xl tabular-nums ${tone === "bad" ? "text-red-700" : "text-foreground"}`}>{value}</div>
    </div>
  );
}

function Who({ r }: { r: Row }) {
  const contact = [r.customer_email, r.customer_phone].filter(Boolean).join(" · ");
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-sm">
      {r.order_id ? (
        <AdminLink href={`/admin/orders/${r.order_id}`} className="font-bold text-foreground hover:text-primary underline underline-offset-2">
          {orderLabel(r.orders?.order_number) || "Order"}
        </AdminLink>
      ) : (
        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-secondary text-foreground">Off the site</span>
      )}
      <span className="font-semibold text-foreground">{r.customer_name ?? "No name"}</span>
      {contact ? <span className="text-muted-foreground">{contact}</span> : null}
    </span>
  );
}
