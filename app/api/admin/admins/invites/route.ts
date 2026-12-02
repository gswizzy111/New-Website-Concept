import { getAdminSession } from "@/lib/admin-auth";
import { createInvite, outcomeResponse, revokeInvite } from "@/lib/admin-invites";

// Admin invites (full admins only, lib/admin-invites.ts). POST makes a
// one-time link (and emails it when an email is given); the link is in this
// answer once and never stored. DELETE revokes an open invite.
export async function POST(request: Request) {
  const session = await getAdminSession();
  return outcomeResponse(await createInvite(session, await request.json().catch(() => null)));
}

export async function DELETE(request: Request) {
  const session = await getAdminSession();
  return outcomeResponse(await revokeInvite(session, await request.json().catch(() => null)));
}
