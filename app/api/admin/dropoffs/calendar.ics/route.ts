import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { fetchAll } from "@/lib/fetch-all";
import { getDropoffAddress } from "@/lib/dropoff/address";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

/**
 * "Add to my calendar": the approved drop-offs and pickups of the next 60
 * days as an iCalendar file (15-minute events, the exact address as the
 * location). Admins only (isAdmin(), read from the session cookie), so it is
 * opened from the signed-in browser and imported, not subscribed to by URL.
 */

const DAYS_AHEAD = 60;
const EVENT_MINUTES = 15;

type Row = {
  id: string;
  order_id: string | null;
  kind: string;
  slot_start: string;
  payment: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  orders: { order_number: string | null; payment_status: string | null; total_cents: number | null } | null;
};

/** 20261213T160000Z */
function icsTime(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** RFC 5545 text: backslash, semicolon, comma and newlines escaped. */
function esc(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Lines longer than 75 octets are folded (CRLF + space). */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join("\r\n ");
}

const usd = (cents: number | null | undefined) =>
  cents == null ? "" : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export async function GET() {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const admin = createAdminClient();
  const now = new Date();
  const until = new Date(now.getTime() + DAYS_AHEAD * 24 * 3_600_000);

  let rows: Row[];
  try {
    rows = await fetchAll<Row>((from, to) =>
      admin
        .from("dropoff_appointments")
        .select("id, order_id, kind, slot_start, payment, customer_name, customer_email, customer_phone, orders:orders!dropoff_appointments_order_id_fkey(order_number, payment_status, total_cents)")
        .eq("status", "approved")
        .gte("slot_start", new Date(now.getTime() - 24 * 3_600_000).toISOString())
        .lt("slot_start", until.toISOString())
        .order("slot_start")
        .order("id")
        .range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
    );
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const address = getDropoffAddress() ?? "Ridgewood, NJ 07450";
  const base = siteUrl();
  const stamp = icsTime(now);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//The Card Doc//Drop-offs//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Card Doc drop-offs and pickups",
    "X-WR-TIMEZONE:America/New_York",
  ];
  for (const r of rows) {
    const start = new Date(r.slot_start);
    if (!Number.isFinite(start.getTime())) continue;
    const end = new Date(start.getTime() + EVENT_MINUTES * 60_000);
    const pickup = r.kind === "pickup";
    const number = r.orders?.order_number ? ` #${r.orders.order_number}` : "";
    const paid = r.orders?.payment_status === "paid";
    const payment = pickup
      ? "Pickup of finished cards"
      : r.payment === "cash"
        ? paid ? "Cash, paid" : `Cash due at drop-off${r.orders?.total_cents != null ? `: ${usd(r.orders.total_cents)}` : ""}`
        : paid ? "Paid online" : "Online, awaiting payment";
    const description = [
      `${pickup ? "Pickup" : "Drop-off"}: ${r.customer_name}${number}`,
      payment,
      r.customer_phone ? `Phone: ${r.customer_phone}` : "",
      `Email: ${r.customer_email}`,
      r.order_id ? `Order: ${base}/admin/orders/${r.order_id}` : "",
    ].filter(Boolean).join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:dropoff-${r.id}@thecarddoc`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(start)}`,
      `DTEND:${icsTime(end)}`,
      `SUMMARY:${esc(`${pickup ? "Pickup" : "Drop-off"}: ${r.customer_name}${number}`)}`,
      `LOCATION:${esc(address)}`,
      `DESCRIPTION:${esc(description)}`,
      ...(r.order_id ? [`URL:${base}/admin/orders/${r.order_id}`] : []),
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${esc(`${pickup ? "Pickup" : "Drop-off"} in 30 minutes`)}`,
      "TRIGGER:-PT30M",
      "END:VALARM",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");

  return new Response(lines.map(fold).join("\r\n") + "\r\n", {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="card-doc-dropoffs.ics"',
      "Cache-Control": "private, no-store",
    },
  });
}
