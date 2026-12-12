import { z } from "zod";
import { isAdmin } from "@/lib/admin-auth";
import { isDay } from "@/lib/intake/business-days";
import { getClosedDays, saveClosedDays } from "@/lib/dropoff/closed-days";

/**
 * The owner's blocked drop-off days (store_config dropoff_closed_days).
 * GET lists them; PUT replaces the list ({ days: ["YYYY-MM-DD", ...] }),
 * sorted and without repeats. Sundays are always closed and aren't stored.
 */
const noStore = { "Cache-Control": "no-store" };

export async function GET() {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const days = await getClosedDays();
  if (days === null) return Response.json({ error: "Couldn't read the closed days." }, { status: 500, headers: noStore });
  return Response.json({ days }, { headers: noStore });
}

const Body = z.object({ days: z.array(z.string().refine(isDay, "Dates must be written YYYY-MM-DD.")).max(1000) });

export async function PUT(request: Request) {
  if (!(await isAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400, headers: noStore });
  }
  const saved = await saveClosedDays(parsed.data.days);
  if (!saved.ok) return Response.json({ error: saved.error }, { status: 500, headers: noStore });
  return Response.json({ ok: true, days: saved.days }, { headers: noStore });
}
