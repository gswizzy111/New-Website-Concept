import { getAvailability } from "@/lib/dropoff/availability";
import { BOOKING_DAYS_AHEAD } from "@/lib/dropoff/area";
import { isDay, nyToday } from "@/lib/intake/business-days";

/**
 * GET /api/dropoff/availability?from=YYYY-MM-DD&days=14
 * Public: each New York day's 16 drop-off slots and whether each is free;
 * closed days (Sundays, owner-blocked days) mark every slot `closed: true`.
 * No address, no customer details. `from` defaults to today (New York) and
 * can't be earlier; days is 1-31 (default 14).
 */
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const today = nyToday();
  const fromParam = searchParams.get("from");
  if (fromParam !== null && !isDay(fromParam)) {
    return Response.json({ error: "from must be a date written YYYY-MM-DD." }, { status: 400, headers: noStore });
  }
  const from = fromParam && fromParam > today ? fromParam : today;
  const daysParam = Number(searchParams.get("days") ?? 14);
  const days = Number.isFinite(daysParam) ? Math.min(Math.max(Math.floor(daysParam), 1), BOOKING_DAYS_AHEAD + 1) : 14;

  try {
    const availability = await getAvailability(from, days);
    return Response.json({ from, days, availability }, { headers: noStore });
  } catch (e) {
    console.error("dropoff availability failed", e);
    return Response.json({ error: "Couldn't load drop-off times. Please try again." }, { status: 503, headers: noStore });
  }
}
