import { createAdminClient } from "@/lib/supabase/admin";
import { isAdmin } from "@/lib/admin-auth";
import { setKitOrderStatus } from "@/lib/kit-order-status";

export const KIT_STATUSES = {
  paid:        { label: "Payment Received" },
  processing:  { label: "Processing" },
  shipped:     { label: "Shipped" },
  delivered:   { label: "Delivered" },
} as const;

export type KitStatus = keyof typeof KIT_STATUSES;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const { status } = await request.json().catch(() => ({}));

  if (typeof status !== "string" || !Object.hasOwn(KIT_STATUSES, status)) {
    return Response.json({ error: "Invalid status" }, { status: 400 });
  }

  // The Ship Queue's tracking sync marks scanned kits shipped through the same code (lib/kit-order-status.ts)
  const res = await setKitOrderStatus(createAdminClient(), { id, status });
  if (!res.ok) return Response.json({ error: res.error }, { status: res.httpStatus });

  return Response.json({ ok: true });
}
