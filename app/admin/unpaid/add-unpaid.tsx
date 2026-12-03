"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Search, X } from "lucide-react";
import { orderLabel } from "@/lib/card-inquiries";
import { todayNewYork, usd } from "@/lib/unpaid-orders";

type Found = {
  id: string; order_number: string | null; customer_name: string | null; customer_email: string | null; customer_phone: string | null;
  total_cents: number | null; payment_status: string | null; status: string | null; created_at: string; cards: string[]; on_list: boolean;
};

const input = "h-10 w-full rounded-md border border-border bg-white px-3 text-sm";
const label = "flex flex-col gap-1 text-xs font-semibold text-foreground";

/** "Add an order": find one on the site, or type a new one placed off the site. */
export function AddUnpaid() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"site" | "new">("site");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Found[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<Found | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [due, setDue] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  // Search as you type (after a short pause)
  useEffect(() => {
    if (mode !== "site" || picked) return;
    const text = q.trim();
    if (text.length < 2) { setResults(null); return; }
    const n = ++seq.current;
    const t = setTimeout(async () => {
      setSearching(true);
      const res = await fetch(`/api/admin/unpaid-orders/search?q=${encodeURIComponent(text)}`).catch(() => null);
      const data = res ? await res.json().catch(() => ({})) : {};
      if (n !== seq.current) return;
      setSearching(false);
      if (!res?.ok) { toast.error(data.error ?? "Search failed"); return; }
      setResults(data.orders ?? []);
    }, 300);
    return () => clearTimeout(t);
  }, [q, mode, picked]);

  function pick(o: Found) {
    setPicked(o);
    setResults(null);
    if (o.total_cents != null && !amount) setAmount((o.total_cents / 100).toFixed(2));
  }

  function reset() {
    setQ(""); setResults(null); setPicked(null); setName(""); setEmail(""); setPhone("");
    setDescription(""); setAmount(""); setDue(""); setNotes("");
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "site" && !picked) { toast.error("Search for the order and pick it first."); return; }
    setBusy(true);
    const res = await fetch("/api/admin/unpaid-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        mode === "site"
          ? { order_id: picked!.id, description, amount, due_date: due, notes }
          : { customer_name: name, customer_email: email, customer_phone: phone, description, amount, due_date: due, notes },
      ),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) { toast.error(data.error ?? "Couldn't add it"); return; }
    toast.success("Added to To Be Paid");
    reset();
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="self-start h-11 px-5 rounded-full bg-foreground text-background font-bold text-sm">
        + Add an unpaid order
      </button>
    );
  }

  return (
    <form onSubmit={save} className="bg-white rounded-xl border border-border p-4 sm:p-6 flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-heading font-black text-lg text-foreground">Add an unpaid order</h2>
        <button type="button" onClick={() => { reset(); setOpen(false); }} className="text-muted-foreground hover:text-foreground" aria-label="Close">
          <X className="size-5" strokeWidth={1.75} />
        </button>
      </div>

      <div role="tablist" className="inline-flex self-start rounded-full border border-border p-1 text-sm font-bold">
        {([["site", "Order on the site"], ["new", "New order (not on the site)"]] as const).map(([m, text]) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => { setMode(m); setPicked(null); setResults(null); }}
            className={`px-4 h-9 rounded-full ${mode === m ? "bg-foreground text-background" : "text-foreground"}`}
          >
            {text}
          </button>
        ))}
      </div>

      {mode === "site" ? (
        picked ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-sm">
            <span className="font-bold">{orderLabel(picked.order_number)}</span>
            <span>{picked.customer_name ?? picked.customer_email ?? ""}</span>
            {picked.total_cents != null ? <span className="text-muted-foreground">Order total {usd(picked.total_cents)}</span> : null}
            <button type="button" onClick={() => setPicked(null)} className="ml-auto text-xs font-bold underline">Change</button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <label className={label}>
              Find the order
              <span className="relative">
                <Search className="size-4 absolute left-3 top-3 text-muted-foreground" strokeWidth={1.75} />
                <input
                  autoFocus
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Order number, name, email, phone or card"
                  className={`${input} pl-9`}
                />
              </span>
            </label>
            {searching ? <p className="text-xs text-muted-foreground">Searching…</p> : null}
            {results && !searching ? (
              results.length === 0 ? (
                <p className="text-xs text-muted-foreground">No orders found. Try another search, or add it as a new order.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border max-h-80 overflow-y-auto">
                  {results.map((o) => (
                    <li key={o.id}>
                      <button
                        type="button"
                        disabled={o.on_list}
                        onClick={() => pick(o)}
                        className="w-full text-left px-3 py-2 text-sm flex flex-wrap items-center gap-x-2 gap-y-0.5 hover:bg-secondary/50 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="font-bold">{orderLabel(o.order_number)}</span>
                        <span>{o.customer_name ?? ""}</span>
                        <span className="text-muted-foreground">{o.customer_email ?? ""}</span>
                        {o.total_cents != null ? <span className="tabular-nums">{usd(o.total_cents)}</span> : null}
                        {o.payment_status ? <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-secondary">{o.payment_status}</span> : null}
                        {o.on_list ? <span className="text-[11px] font-bold text-amber-800">Already on the list</span> : null}
                        {o.cards.length ? <span className="basis-full text-xs text-muted-foreground">{o.cards.slice(0, 3).join(", ")}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className={label}>Customer name<input value={name} onChange={(e) => setName(e.target.value)} className={input} autoComplete="off" /></label>
          <label className={label}>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} autoComplete="off" /></label>
          <label className={label}>Phone<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={input} autoComplete="off" /></label>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className={label}>
          Amount owed
          <input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="$0.00" className={input} />
        </label>
        <label className={label}>
          Due date (optional)
          <input type="date" min={todayNewYork()} value={due} onChange={(e) => setDue(e.target.value)} className={input} />
        </label>
        <label className={label}>
          What it&apos;s for (optional)
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. 3 cards, Gold, show drop-off" className={input} />
        </label>
      </div>
      <label className={label}>
        Notes (optional)
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="w-full rounded-md border border-border bg-white px-3 py-2 text-sm" />
      </label>
      <button type="submit" disabled={busy} className="self-start h-11 px-6 rounded-full bg-foreground text-background font-bold text-sm disabled:opacity-40">
        {busy ? "Adding…" : "Add to To Be Paid"}
      </button>
    </form>
  );
}
