import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { ADMIN_SESSION_COOKIE, LEGACY_ADMIN_COOKIE, VIEW_AS_COOKIE, createAdminSession } from "@/lib/admin-session";
import { acceptInvite, refuseCrossSite } from "@/lib/admin-invites";

// The admin invite form (/admin/invite/<token>), signed out: claims the
// invite and creates the admin login in one step (lib/admin-invites.ts), then
// signs the new admin in the way /api/admin/login does. The token comes in
// the body, never the address. Cross-site requests are refused (login CSRF).
export async function POST(request: Request) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const result = await acceptInvite(await request.json().catch(() => null));
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });

  let token: string;
  try {
    token = await createAdminSession({ role: "admin", adminUserId: result.adminUserId }, request.headers.get("user-agent"));
  } catch (err) {
    console.error("Signing in a new admin failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "Your login is set up, but signing you in failed. Sign in with it on the admin login page.", created: true }, { status: 500 });
  }
  const jar = await cookies();
  // No max-age: the session ends when the browser closes (and after 12 hours at most)
  jar.set(ADMIN_SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: "lax", path: "/" });
  jar.delete(LEGACY_ADMIN_COOKIE);
  // A "View as Support" left over from someone else's session in this browser
  jar.delete(VIEW_AS_COOKIE);
  await createAdminClient().from("admin_users").update({ last_login_at: new Date().toISOString() }).eq("id", result.adminUserId);
  return Response.json({ ok: true, username: result.username });
}
