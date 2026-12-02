import { getAdminSession } from "@/lib/admin-auth";
import { outcomeResponse, refuseCrossSite, setAdminActive } from "@/lib/admin-invites";

// Admin logins (owners only, with their current password; lib/admin-invites.ts):
// switch another admin's login off or back on. Never your own, never an
// owner's, never the last active admin.
export async function PATCH(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const session = await getAdminSession();
  return outcomeResponse(await setAdminActive(session, await request.json().catch(() => null)));
}
