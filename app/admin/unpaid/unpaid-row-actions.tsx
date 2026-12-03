"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PAID_METHODS } from "@/lib/unpaid-orders";

export type UnpaidRowData = {
  id: string;
  order_id: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  description: string | null;
  amount_cents: number;
  due_date: string | null;
  notes: string | null;
  status: string;
};

const input = "h-9 w-full rounded-md border border-border bg-white px-2 text-sm";
const label = "flex flex-col gap-1 text-xs font-semibold text-foreground";
const btn = "h-8 px-3 rounded-md text-xs font-bold disabled:opacity-40";

/** Mark paid, edit, move back to unpaid, remove. */
export function UnpaidRowActions({ row }: { row: UnpaidRowData }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState("");
  const [other, setOther] = useState("");
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({
    customer_name: row.customer_name ?? "",
    customer_email: row.customer_email ?? "",
    customer_phone: row.customer_phone ?? "",
    description: row.description ?? "",
    amount: (row.amount_cents / 100).toFixed(2),
    due_date: row.due_date ?? "",
    notes: row.notes ?? "",
  });

  async function call(init: RequestInit, done: string) {
    setBusy(true);
    const res = await fetch(`/api/admin/unpaid-orders/${row.id}`, { headers: { "Content-Type": "application/json" }, ...init }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) { toast.error(data.error ?? "Failed"); return false; }
    toast.success(done);
    router.refresh();
    return true;
  }

  if (row.status === "paid") {
    return (
      <button
        type="button"
        disabled={busy}
        onClick={() => confirm("Move this back to unpaid?") && call({ method: "PATCH", body: JSON.stringify({ action: "unpaid" }) }, "Moved back to unpaid")}
        className={`${btn} border border-border`}
      >
        Move back to unpaid
      </button>
    );
  }

  if (editing) {
    const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
    return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (await call({ method: "PATCH", body: JSON.stringify({ action: "edit", ...f }) }, "Saved")) setEditing(false);
        }}
        className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/30 p-3"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className={label}>Customer name<input value={f.customer_name} onChange={set("customer_name")} className={input} /></label>
          <label className={label}>Email<input type="email" value={f.customer_email} onChange={set("customer_email")} className={input} /></label>
          <label className={label}>Phone<input type="tel" value={f.customer_phone} onChange={set("customer_phone")} className={input} /></label>
          <label className={label}>Amount owed<input inputMode="decimal" required value={f.amount} onChange={set("amount")} className={input} /></label>
          <label className={label}>Due date<input type="date" value={f.due_date} onChange={set("due_date")} className={input} /></label>
          <label className={label}>What it&apos;s for<input value={f.description} onChange={set("description")} className={input} /></label>
        </div>
        <label className={label}>Notes<textarea value={f.notes} onChange={set("notes")} rows={2} className="w-full rounded-md border border-border bg-white px-2 py-1 text-sm" /></label>
        <div className="flex gap-2">
          <button type="submit" disabled={busy} className={`${btn} bg-foreground text-background`}>Save</button>
          <button type="button" onClick={() => setEditing(false)} className={`${btn} border border-border`}>Cancel</button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <select value={method} onChange={(e) => setMethod(e.target.value)} className="h-8 rounded-md border border-border bg-white px-2" aria-label="How it was paid">
        <option value="">How was it paid?</option>
        {PAID_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      {method === "Other" ? (
        <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="How?" className="h-8 w-32 rounded-md border border-border bg-white px-2" />
      ) : null}
      <button
        type="button"
        disabled={busy || !method}
        onClick={() => call({ method: "PATCH", body: JSON.stringify({ action: "paid", method, other }) }, "Marked paid")}
        className={`${btn} bg-emerald-700 text-white`}
      >
        Mark paid
      </button>
      <button type="button" disabled={busy} onClick={() => setEditing(true)} className={`${btn} border border-border`}>Edit</button>
      <button
        type="button"
        disabled={busy}
        onClick={() => confirm("Remove this from the list? Use this only if it was added by mistake.") && call({ method: "DELETE" }, "Removed")}
        className={`${btn} text-red-700 hover:bg-red-50`}
      >
        Remove
      </button>
    </div>
  );
}
