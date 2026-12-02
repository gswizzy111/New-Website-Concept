import { getRealAdminSession } from "@/lib/admin-auth";
import { findOpenInvite } from "@/lib/admin-invites";
import { INVITE_INVALID } from "@/lib/admin-invite-rules";
import { AdminAuthCard } from "../../auth-shell";
import { InviteForm } from "./invite-form";

export const dynamic = "force-dynamic";

// An admin invite link (lib/admin-invites.ts). Works signed out (middleware.ts
// lets /admin/invite through). An invite that can't be used gets one message,
// whatever the reason.
export default async function AdminInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invite = await findOpenInvite(token);
  const signedIn = invite ? await getRealAdminSession() : null;

  return (
    <AdminAuthCard>
      {invite ? (
        <>
          <h1 className="text-sm font-bold text-foreground mt-4 mb-1">Set up your admin login</h1>
          <p className="text-sm text-muted-foreground leading-relaxed">You&apos;ve been invited to The Card Doc admin. Choose a username and password.</p>
          {signedIn && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3 leading-relaxed">
              You&apos;re signed in as <strong>{signedIn.username}</strong>. Setting up this login signs this browser in as the new admin instead.
            </p>
          )}
          <InviteForm token={token} email={invite.email} />
        </>
      ) : (
        <p role="status" className="text-sm text-foreground leading-relaxed mt-4">{INVITE_INVALID}</p>
      )}
    </AdminAuthCard>
  );
}
