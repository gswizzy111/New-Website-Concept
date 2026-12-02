import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent } from "@/lib/admin-actor";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const { tracking_number } = await request.json().catch(() => ({}));
  if (typeof tracking_number !== "string" || !tracking_number.trim()) return Response.json({ error: "Missing tracking_number" }, { status: 400 });

  const admin = createAdminClient();
  const { data: before } = await admin.from("orders").select("inbound_tracking_number").eq("id", id).maybeSingle();
  const { error } = await admin
    .from("orders")
    .update({ inbound_tracking_number: tracking_number })
    .eq("id", id);

  if (error) return Response.json({ error: error.message }, { status: 500 });

  const previous = (before?.inbound_tracking_number as string | null) ?? null;
  if (before && previous !== tracking_number) {
    const by = await adminActor();
    await logStaffEvent(admin, {
      orderId: id,
      eventType: "inbound_tracking_set",
      description: `Inbound tracking number ${previous ? `changed from ${previous} to` : "set to"} ${tracking_number} by ${actorText(by)}`,
      by,
      metadata: { from: previous, to: tracking_number },
    });
  }
  return Response.json({ ok: true });
}
