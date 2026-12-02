import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { actorText, adminActor, logStaffEvent, photoChange } from "@/lib/admin-actor";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const { photos } = await request.json().catch(() => ({}));
  if (!Array.isArray(photos) || !photos.every((p) => typeof p === "string")) {
    return Response.json({ error: "Invalid photo list" }, { status: 400 });
  }

  const admin = createAdminClient();
  // The photos before, for the history line
  const { data: before } = await admin.from("orders").select("restoration_photos").eq("id", id).maybeSingle();
  const { error } = await admin.from("orders").update({ restoration_photos: photos }).eq("id", id);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const was = Array.isArray(before?.restoration_photos) ? (before.restoration_photos as string[]) : [];
  const delta = photoChange(was, photos);
  if (before && (delta || JSON.stringify(was) !== JSON.stringify(photos))) {
    const by = await adminActor();
    await logStaffEvent(admin, {
      orderId: id,
      eventType: "restoration_photos_updated",
      description: `Restoration photos ${delta ? `updated (${delta})` : "reordered"} by ${actorText(by)}`,
      by,
      metadata: { count: { from: was.length, to: photos.length } },
    });
  }

  return Response.json({ ok: true });
}
