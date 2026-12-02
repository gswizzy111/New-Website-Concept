import "server-only";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashPassword } from "@/lib/crypto";
import { endSessionsFor, sha256, type AdminSession } from "@/lib/admin-session";
import { passwordProblem } from "@/lib/admin-password";
import { takeAttempt, waitMessage, type AttemptRule } from "@/lib/attempt-limit";
import { fromEmail, resend } from "@/lib/resend";
import { escapeHtml } from "@/lib/card-inquiries";
import { siteUrl } from "@/lib/site-url";
import { INVITE_DAYS, INVITE_INVALID, inviteState, normalizeUsername, usernameProblem, type InviteState } from "@/lib/admin-invite-rules";

/**
 * Admin invites (the Admin logins page, /admin/admins): a full admin makes a
 * one-time link, /admin/invite/<token>, that lets someone set up their own
 * admin login. The token is 32 random bytes (base64url); admin_invites keeps
 * only its SHA-256. A link lasts INVITE_DAYS and works once. Redeeming one
 * claims it and creates the admin_users row in one database transaction
 * (redeem_admin_invite in supabase/migrations/20261202_admin_invites.sql), so
 * two tabs can't both use it. The token is never logged, and the invite page
 * is private to analytics (KEY_PATH in lib/tracking-guard.ts covers /admin).
 *
 * The same page lists the admin logins and switches one off (never your own,
 * never the last active one: set_admin_user_active in the same migration).
 * Only full admins (not accountants, support staff, or an admin viewing as
 * support) can make or revoke invites or switch admins off: everyone else gets
 * 403. Preview mode refuses every write (lib/preview.ts).
 */

export const INVITE_TOKEN_BYTES = 32;
/** 32 bytes in base64url, no padding. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Submits of the invite form, per invite (counted by the token's SHA-256). */
export const INVITE_ATTEMPT_RULE: AttemptRule = { max: 10, windowMinutes: 15 };

export type Outcome<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; error: string };

const fail = (status: number, error: string) => ({ ok: false as const, status, error });

/** A route's answer for an outcome. */
export function outcomeResponse(outcome: Outcome) {
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
  const { ok: _ok, ...rest } = outcome;
  return Response.json({ ok: true, ...rest });
}

/** Full admins only: accountants, support staff and "View as Support" get 403. */
function fullAdmin(session: AdminSession | null): { adminUserId: string; username: string } | null {
  if (session?.role !== "admin" || session.preview || !session.adminUserId) return null;
  return { adminUserId: session.adminUserId, username: session.username };
}
const NOT_ALLOWED = fail(403, "Only full admins can manage admin logins.");

export function newInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(INVITE_TOKEN_BYTES));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function inviteLink(token: string) {
  return `${siteUrl()}/admin/invite/${token}`;
}

export function inviteEmailText(link: string) {
  return `You've been invited to The Card Doc admin. Set up your login here: ${link} (expires in ${INVITE_DAYS} days).`;
}

async function sendInviteEmail(to: string, link: string): Promise<boolean> {
  try {
    const { error } = await resend.emails.send({
      from: fromEmail,
      to,
      subject: "You've been invited to The Card Doc admin",
      text: inviteEmailText(link),
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#111"><p style="font-size:15px;line-height:1.6">You've been invited to The Card Doc admin. Set up your login here: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a> (expires in ${INVITE_DAYS} days).</p></div>`,
    });
    if (error) {
      // Only Resend's message: never the link
      console.error("Admin invite email failed:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Admin invite email failed:", err instanceof Error ? err.name : "unknown error");
    return false;
  }
}

const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const validEmail = (email: string) => z.string().email().safeParse(email).success;

// ── Making, revoking and listing invites (full admins) ─────────────────────

const CreateBody = z.object({ note: optionalText(200), email: optionalText(320) });

/** Makes an invite and, when an email is given, emails the link. Returns the link once. */
export async function createInvite(
  session: AdminSession | null,
  body: unknown,
): Promise<Outcome<{ id: string; link: string; expiresAt: string; email: string | null; emailed: boolean | null }>> {
  const by = fullAdmin(session);
  if (!by) return NOT_ALLOWED;
  const parsed = CreateBody.safeParse(body ?? {});
  if (!parsed.success) return fail(400, "Keep the note under 200 characters and enter a valid email, or leave them blank.");
  const note = parsed.data.note;
  const email = parsed.data.email?.toLowerCase() ?? null;
  if (email && !validEmail(email)) return fail(400, "Enter a valid email, or leave it blank.");

  const token = newInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  const { data, error } = await createAdminClient()
    .from("admin_invites")
    .insert({ token_hash: await sha256(token), note, email, created_by: by.adminUserId, expires_at: expiresAt })
    .select("id")
    .single();
  if (error || !data) {
    console.error("Could not create admin invite:", error?.message);
    return fail(500, "Could not create the invite. Please try again.");
  }
  const link = inviteLink(token);
  const emailed = email ? await sendInviteEmail(email, link) : null;
  return { ok: true, id: data.id as string, link, expiresAt, email, emailed };
}

const IdBody = z.object({ id: z.string().uuid() });

/** Revokes an open invite. */
export async function revokeInvite(session: AdminSession | null, body: unknown): Promise<Outcome> {
  const by = fullAdmin(session);
  if (!by) return NOT_ALLOWED;
  const parsed = IdBody.safeParse(body);
  if (!parsed.success) return fail(400, "Missing invite.");
  const { data, error } = await createAdminClient()
    .from("admin_invites")
    .update({ revoked_at: new Date().toISOString(), revoked_by: by.adminUserId })
    .eq("id", parsed.data.id)
    .is("used_at", null)
    .is("revoked_at", null)
    .select("id");
  if (error) {
    console.error("Could not revoke admin invite:", error.message);
    return fail(500, "Could not revoke the invite. Please try again.");
  }
  if (!data?.length) return fail(409, "That invite was already used or revoked.");
  return { ok: true };
}

const ActiveBody = z.object({ id: z.string().uuid(), active: z.boolean() });

/** Switches another admin's login off (or back on). Never your own, never the last active admin. */
export async function setAdminActive(session: AdminSession | null, body: unknown): Promise<Outcome> {
  const by = fullAdmin(session);
  if (!by) return NOT_ALLOWED;
  const parsed = ActiveBody.safeParse(body);
  if (!parsed.success) return fail(400, "Missing admin.");
  const { id, active } = parsed.data;
  const { data, error } = await createAdminClient().rpc("set_admin_user_active", {
    p_admin_user_id: id,
    p_active: active,
    p_by: by.adminUserId,
  });
  if (error) {
    console.error("Could not switch admin login:", error.message);
    return fail(500, "Could not save. Please try again.");
  }
  switch (data) {
    case "ok":
      // Their sessions already stop working (sessions need an active login); clear them out
      if (!active) await endSessionsFor({ adminUserId: id });
      return { ok: true };
    case "self":
      return fail(400, "You can't switch off your own login.");
    case "last_admin":
      return fail(409, "You can't switch off the last active admin.");
    case "not_found":
      return fail(404, "That admin login doesn't exist.");
    default:
      return NOT_ALLOWED;
  }
}

export type AdminLogin = {
  id: string;
  username: string;
  email: string | null;
  active: boolean;
  created_at: string;
  last_login_at: string | null;
};

export type AdminInvite = {
  id: string;
  note: string | null;
  email: string | null;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_username: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  state: InviteState;
};

/** The Admin logins page: every admin login and the latest invites (never a password or token hash). */
export async function loadAdminLogins(): Promise<{ admins: AdminLogin[]; invites: AdminInvite[]; error: string | null }> {
  const admin = createAdminClient();
  const [users, invites] = await Promise.all([
    admin
      .from("admin_users")
      .select("id, username, email, active, created_at, last_login_at")
      .order("created_at", { ascending: true })
      .limit(500),
    admin
      .from("admin_invites")
      .select("id, note, email, created_by, created_at, expires_at, used_at, used_username, revoked_at, revoked_by")
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  const admins = (users.data ?? []) as AdminLogin[];
  const names = new Map(admins.map((a) => [a.id, a.username]));
  const now = Date.now();
  return {
    admins,
    invites: ((invites.data ?? []) as Omit<AdminInvite, "state">[]).map((i) => ({
      ...i,
      created_by: i.created_by ? names.get(i.created_by) ?? null : null,
      revoked_by: i.revoked_by ? names.get(i.revoked_by) ?? null : null,
      state: inviteState(i, now),
    })),
    error: users.error || invites.error ? "Could not load everything. Refresh to try again." : null,
  };
}

// ── The invite link (signed out) ───────────────────────────────────────────

/** The open invite behind a link (unused, unrevoked, unexpired), or null. */
export async function findOpenInvite(token: string): Promise<{ email: string | null } | null> {
  if (!INVITE_TOKEN_PATTERN.test(token)) return null;
  const now = new Date().toISOString();
  const { data, error } = await createAdminClient()
    .from("admin_invites")
    .select("email")
    .eq("token_hash", await sha256(token))
    .is("used_at", null)
    .is("revoked_at", null)
    .gt("expires_at", now)
    .maybeSingle();
  if (error) {
    console.error("Admin invite lookup failed:", error.message);
    return null;
  }
  return data ? { email: (data.email as string | null) ?? null } : null;
}

const AcceptBody = z.object({
  token: z.string().max(100),
  username: z.string().max(100),
  password: z.string().max(200),
  confirm: z.string().max(200),
  email: optionalText(320),
});

/**
 * The invite form: checks the details, then claims the invite and creates the
 * admin login in one step (redeem_admin_invite). Every invite that can't be
 * used gets INVITE_INVALID, whatever the reason. Signing in is the route's job.
 */
export async function acceptInvite(body: unknown): Promise<Outcome<{ adminUserId: string; username: string }>> {
  const parsed = AcceptBody.safeParse(body);
  if (!parsed.success) return fail(400, "Fill in every field.");
  const { token, password, confirm } = parsed.data;
  if (!INVITE_TOKEN_PATTERN.test(token)) return fail(400, INVITE_INVALID);

  const tokenHash = await sha256(token);
  const { wait } = await takeAttempt("admin-invite", tokenHash, INVITE_ATTEMPT_RULE);
  if (wait > 0) return fail(429, waitMessage(wait));

  const username = normalizeUsername(parsed.data.username);
  const nameProblem = usernameProblem(username);
  if (nameProblem) return fail(400, nameProblem);
  const pwProblem = passwordProblem(password);
  if (pwProblem) return fail(400, pwProblem);
  if (password !== confirm) return fail(400, "The two passwords don't match.");
  const email = parsed.data.email?.toLowerCase() ?? null;
  if (email && !validEmail(email)) return fail(400, "Enter a valid recovery email, or leave it blank.");

  const { data, error } = await createAdminClient().rpc("redeem_admin_invite", {
    p_token_hash: tokenHash,
    p_username: username,
    p_password_hash: await hashPassword(password),
    p_email: email,
  });
  if (error) {
    console.error("Redeeming an admin invite failed:", error.message);
    return fail(500, "Something went wrong. Please try again.");
  }
  const result = (data ?? {}) as { status?: string; admin_user_id?: string; username?: string };
  switch (result.status) {
    case "ok":
      return { ok: true, adminUserId: result.admin_user_id!, username: result.username ?? username };
    case "username_taken":
      return fail(409, "That username is taken. Pick another one.");
    case "email_taken":
      return fail(409, "Another admin already uses that recovery email. Use a different one or leave it blank.");
    case "bad_input":
      return fail(400, "Check your username, password and email.");
    default:
      return fail(400, INVITE_INVALID);
  }
}
