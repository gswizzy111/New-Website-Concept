import { getAdminSession } from "@/lib/admin-auth";
import { outcomeResponse, setAdminActive } from "@/lib/admin-invites";

// Admin logins (full admins only, lib/admin-invites.ts): switch another
// admin's login off or back on. Never your own, never the last active admin.
export async function PATCH(request: Request) {
  const session = await getAdminSession();
  return outcomeResponse(await setAdminActive(session, await request.json().catch(() => null)));
}
