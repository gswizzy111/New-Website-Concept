/**
 * Admin invite rules the browser needs too (lib/admin-invites.ts is
 * server-only): the invite page's form and the Admin logins page use these.
 */

/** How long an invite link works. */
export const INVITE_DAYS = 7;

/** One answer for every invite that can't be used: unknown, used, revoked or expired. */
export const INVITE_INVALID = "This invite link isn't valid anymore. Ask an admin for a new one.";

/** Admin passwords: ADMIN_PASSWORD_MIN in lib/admin-password.ts. */
export const INVITE_PASSWORD_MIN = 10;

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
/** Letters, numbers, _ - and . (stored lowercased; the database checks the same). */
export const USERNAME_PATTERN = /^[a-z0-9_.-]{3,32}$/;

export function normalizeUsername(raw: string) {
  return raw.trim().toLowerCase();
}

/** What's wrong with a (normalized) username, or null. */
export function usernameProblem(username: string): string | null {
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    return `Use ${USERNAME_MIN} to ${USERNAME_MAX} characters for your username.`;
  }
  if (!USERNAME_PATTERN.test(username)) {
    return "Use only letters, numbers, _ - and . in your username.";
  }
  return null;
}

export type InviteState = "open" | "used" | "revoked" | "expired";

export function inviteState(
  invite: { used_at: string | null; revoked_at: string | null; expires_at: string },
  now = Date.now(),
): InviteState {
  if (invite.used_at) return "used";
  if (invite.revoked_at) return "revoked";
  return Date.parse(invite.expires_at) > now ? "open" : "expired";
}
