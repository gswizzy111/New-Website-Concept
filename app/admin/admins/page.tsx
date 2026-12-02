import { requireAdmin, getAdminSession } from "@/lib/admin-auth";
import { loadAdminLogins } from "@/lib/admin-invites";
import { AdminsManager } from "./admins-manager";

export const dynamic = "force-dynamic";

// Admin logins (full admins only): who has an admin login, invite links to
// set up new ones, and switching a login off (lib/admin-invites.ts).
export default async function AdminLoginsPage() {
  await requireAdmin();
  const session = (await getAdminSession())!;
  const { admins, invites, error } = await loadAdminLogins();

  return (
    <div className="min-h-screen bg-secondary/30">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <div className="mb-8">
          <h1 className="font-heading font-black text-3xl text-foreground">Admin logins</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Everyone here has full admin access. Invite someone with a one-time link: they choose their own username and password. Only an owner can switch a login off.
          </p>
        </div>
        {error && <p role="alert" className="text-sm text-red-600 mb-4">{error}</p>}
        <AdminsManager
          admins={admins}
          invites={invites}
          meId={session.adminUserId ?? ""}
          meIsOwner={admins.some((a) => a.id === session.adminUserId && a.is_owner)}
        />
      </div>
    </div>
  );
}
