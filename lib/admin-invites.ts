import "server-only";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { endSessionsFor, sha256, type AdminSession } from "@/lib/admin-session";
import { passwordProblem, sendAdminEmail, sendRecoveryEmailSaved } from "@/lib/admin-password";
import { clearAttempts, takeAttempt, waitMessage, type AttemptRule } from "@/lib/attempt-limit";
import { businessName, fromEmail, resend } from "@/lib/resend";
import { escapeHtml } from "@/lib/card-inquiries";
import { siteUrl } from "@/lib/site-url";
import { INVITE_DAYS, INVITE_INVALID, inviteState, normalizeUsername, usernameProblem, type InviteState } from "@/lib/admin-invite-rules";

/**
 * Admin invites (the Admin logins page, /admin/admins): a full admin makes a
 * one-time link, /admin/invite/<token>, that lets someone set up their own
 * admin login. The token is 32 random bytes (base64url); admin_invites keeps
 * only its SHA-256. A link lasts INVITE_DAYS, works once, and only while the
 * admin who made it is still active. Redeeming one claims it and creates the
 * admin_users row in one database transaction (redeem_admin_invite in
 * supabase/migrations/20261202_admin_invites.sql), so two tabs can't both use
 * it. The token is never logged or put in a notice, and the invite page is
 * private to analytics (KEY_PATH in lib/tracking-guard.ts covers /admin).
 *
 * Making or revoking an invite and switching a login off or on ask for the
 * admin's current password (attempt-limited per admin), and only owners
 * (admin_users.is_owner) can switch logins: never their own, never an owner's,
 * never the last active admin (set_admin_user_active in the same migration).
 * Accountants, support staff and an admin viewing as support get 403. Making
 * an invite, a new login from one and every switch send a security notice to
 * the admin alert inbox. The routes refuse cross-site requests and anything
 * but JSON (refuseCrossSite). Preview mode refuses every write (lib/preview.ts).
 */

export const INVITE_TOKEN_BYTES = 32;
/** 32 bytes in base64url, no padding. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Submits of the invite form, per invite (counted by the token's SHA-256). */
export const INVITE_ATTEMPT_RULE: AttemptRule = { max: 10, windowMinutes: 15 };
/** Wrong current passwords on the Admin logins page, per admin (like sign-in). */
export const REAUTH_RULE: AttemptRule = { max: 10, windowMinutes: 15 };

export type Outcome<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; error: string };

const fail = (status: number, error: string) => ({ ok: false as const, status, error });

/** A route's answer for an outcome. */
export function outcomeResponse(outcome: Outcome) {
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
  return Response.json(outcome);
}

// ── Requests from this site only ────────────────────────────────────────────

export const CROSS_SITE_REFUSED = "This request came from another site, so it was refused.";
export const NOT_JSON_REFUSED = "This request wasn't sent by the site's own page, so it was refused.";

/**
 * Login CSRF and cross-site posts: refuses a request a browser marks as
 * cross-site, one whose Origin isn't this site (siteUrl() or the host it was
 * sent to), and anything that isn't JSON (a plain cross-site form can't send
 * JSON). Null when the request may go ahead.
 */
export function refuseCrossSite(request: Request): Response | null {
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
    return Response.json({ error: CROSS_SITE_REFUSED }, { status: 403 });
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    let ours = false;
    try {
      const from = new URL(origin);
      const host = request.headers.get("host") ?? new URL(request.url).host;
      ours = from.origin === new URL(siteUrl()).origin || from.host === host;
    } catch {
      ours = false; // "null" and anything else that isn't an address
    }
    if (!ours) return Response.json({ error: CROSS_SITE_REFUSED }, { status: 403 });
  }
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    return Response.json({ error: NOT_JSON_REFUSED }, { status: 403 });
  }
  return null;
}

// ── Who may act ─────────────────────────────────────────────────────────────

/** Full admins only: accountants, support staff and "View as Support" get 403. */
function fullAdmin(session: AdminSession | null): { adminUserId: string; username: string } | null {
  if (session?.role !== "admin" || session.preview || !session.adminUserId) return null;
  return { adminUserId: session.adminUserId, username: session.username };
}
const NOT_ALLOWED = fail(403, "Only full admins can manage admin logins.");
const OWNERS_ONLY = fail(403, "Only an owner can switch admin logins off or on.");

type Actor = { adminUserId: string; username: string; isOwner: boolean };

/**
 * The admin's current password, checked like the profile page does
 * (verifyPassword against admin_users.password_hash), with an attempt limit
 * per admin. `ownerOnly` refuses non-owners first, before any password check.
 */
async function confirmPassword(
  by: { adminUserId: string },
  password: string,
  { ownerOnly = false } = {},
): Promise<Outcome<{ actor: Actor }>> {
  const { data: user, error } = await createAdminClient()
    .from("admin_users")
    .select("username, password_hash, active, is_owner")
    .eq("id", by.adminUserId)
    .maybeSingle();
  if (error) {
    console.error("Could not check an admin's password:", error.message);
    return fail(500, "Could not check your password. Please try again.");
  }
  if (!user?.active) return NOT_ALLOWED;
  if (ownerOnly && user.is_owner !== true) return OWNERS_ONLY;
  if (!password) return fail(400, "Enter your current password.");
  const { wait } = await takeAttempt("admin-reauth", by.adminUserId, REAUTH_RULE);
  if (wait > 0) return fail(429, waitMessage(wait));
  if (!(await verifyPassword(password, String(user.password_hash ?? "")))) {
    return fail(400, "Your current password is incorrect.");
  }
  await clearAttempts("admin-reauth", by.adminUserId);
  return { ok: true, actor: { adminUserId: by.adminUserId, username: String(user.username), isOwner: user.is_owner === true } };
}

// ── Emails ──────────────────────────────────────────────────────────────────

/**
 * The admin alert inbox: ADMIN_NOTIFICATION_EMAIL, else ADMIN_NOTIFY_EMAIL,
 * else BUSINESS_SHIPPING_EMAIL (lib/checkout-error-log.ts's order). Null when
 * none is set: the notice is skipped and logged.
 */
export function adminNoticeEmail(): string | null {
  return process.env.ADMIN_NOTIFICATION_EMAIL || process.env.ADMIN_NOTIFY_EMAIL || process.env.BUSINESS_SHIPPING_EMAIL || null;
}

/** A security notice to the admin alert inbox. Never holds a link or token; a failure is logged and never blocks. */
async function securityNotice(subject: string, text: string): Promise<boolean> {
  const to = adminNoticeEmail();
  if (!to) {
    console.error("Admin security notice not sent: no ADMIN_NOTIFICATION_EMAIL is set.");
    return false;
  }
  return sendAdminEmail(to, `${businessName}: ${subject}`, "Admin security notice", escapeHtml(text));
}

const nyTime = (iso: string) => new Date(iso).toLocaleString("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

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
const currentPassword = z.string().max(200).nullish().transform((v) => v ?? "");

// ── Making, revoking and listing invites (full admins) ─────────────────────

const CreateBody = z.object({ note: optionalText(200), email: optionalText(320), current_password: currentPassword });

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
  const confirmed = await confirmPassword(by, parsed.data.current_password);
  if (!confirmed.ok) return confirmed;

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
  await securityNotice(
    "admin invite created",
    `${confirmed.actor.username} created an admin invite (note: ${note ?? "none"})${email ? ` and emailed it to ${email}` : ""}. It works once and expires ${nyTime(expiresAt)}. Not expected? Revoke it on the Admin logins page.`,
  );
  return { ok: true, id: data.id as string, link, expiresAt, email, emailed };
}

const IdBody = z.object({ id: z.string().uuid(), current_password: currentPassword });

/** Revokes an open invite. */
export async function revokeInvite(session: AdminSession | null, body: unknown): Promise<Outcome> {
  const by = fullAdmin(session);
  if (!by) return NOT_ALLOWED;
  const parsed = IdBody.safeParse(body);
  if (!parsed.success) return fail(400, "Missing invite.");
  const confirmed = await confirmPassword(by, parsed.data.current_password);
  if (!confirmed.ok) return confirmed;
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

const ActiveBody = z.object({ id: z.string().uuid(), active: z.boolean(), current_password: currentPassword });

/**
 * Switches another admin's login off (or back on). Owners only; never your
 * own login, never an owner's, never the last active admin.
 */
export async function setAdminActive(session: AdminSession | null, body: unknown): Promise<Outcome> {
  const by = fullAdmin(session);
  if (!by) return NOT_ALLOWED;
  const parsed = ActiveBody.safeParse(body);
  if (!parsed.success) return fail(400, "Missing admin.");
  const { id, active } = parsed.data;
  const confirmed = await confirmPassword(by, parsed.data.current_password, { ownerOnly: true });
  if (!confirmed.ok) return confirmed;
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("set_admin_user_active", {
    p_admin_user_id: id,
    p_active: active,
    p_by: by.adminUserId,
  });
  if (error) {
    console.error("Could not switch admin login:", error.message);
    return fail(500, "Could not save. Please try again.");
  }
  switch (data) {
    case "ok": {
      // Their sessions already stop working (sessions need an active login); clear them out
      if (!active) await endSessionsFor({ adminUserId: id });
      const { data: target } = await admin.from("admin_users").select("username").eq("id", id).maybeSingle();
      await securityNotice(
        `admin login switched ${active ? "on" : "off"}`,
        `${confirmed.actor.username} switched ${active ? "on" : "off"} the admin login ${target?.username ?? id}.`,
      );
      return { ok: true };
    }
    case "self":
      return fail(400, "You can't switch off your own login.");
    case "owner":
      return fail(403, "An owner's login can't be switched off.");
    case "last_admin":
      return fail(409, "You can't switch off the last active admin.");
    case "not_found":
      return fail(404, "That admin login doesn't exist.");
    case "not_owner":
      return OWNERS_ONLY;
    default:
      return NOT_ALLOWED;
  }
}

export type AdminLogin = {
  id: string;
  username: string;
  email: string | null;
  active: boolean;
  is_owner: boolean;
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
      .select("id, username, email, active, is_owner, created_at, last_login_at")
      .order("created_at", { ascending: true })
      .limit(500),
    admin
      .from("admin_invites")
      .select("id, note, email, created_by, created_at, expires_at, used_at, used_username, revoked_at, revoked_by")
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  const admins = ((users.data ?? []) as AdminLogin[]).map((a) => ({ ...a, is_owner: a.is_owner === true }));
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

/**
 * The open invite stored under a token's SHA-256 (unused, unrevoked,
 * unexpired, its creator still an active admin), or null. One indexed
 * SELECT on the hash.
 */
async function openInviteByHash(tokenHash: string): Promise<{ email: string | null } | null> {
  const { data, error } = await createAdminClient()
    .from("admin_invites")
    .select("email, creator:admin_users!admin_invites_created_by_fkey(active)")
    .eq("token_hash", tokenHash)
    .is("used_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) {
    console.error("Admin invite lookup failed:", error.message);
    return null;
  }
  if (!data) return null;
  const raw = data.creator as unknown;
  const creator = (Array.isArray(raw) ? raw[0] : raw) as { active?: boolean } | null;
  if (creator?.active !== true) return null;
  return { email: (data.email as string | null) ?? null };
}

/** The open invite behind a link, or null. */
export async function findOpenInvite(token: string): Promise<{ email: string | null } | null> {
  if (!INVITE_TOKEN_PATTERN.test(token)) return null;
  return openInviteByHash(await sha256(token));
}

const AcceptBody = z.object({
  token: z.string().max(100),
  username: z.string().max(100),
  password: z.string().max(200),
  confirm: z.string().max(200),
  email: optionalText(320),
});

/**
 * The invite form: looks the invite up first (a dead link costs no attempt
 * and no password hashing), checks the details, then claims the invite and
 * creates the admin login in one step (redeem_admin_invite). Every invite that
 * can't be used gets INVITE_INVALID, whatever the reason. Signing in is the
 * route's job.
 */
export async function acceptInvite(body: unknown): Promise<Outcome<{ adminUserId: string; username: string }>> {
  const parsed = AcceptBody.safeParse(body);
  if (!parsed.success) return fail(400, "Fill in every field.");
  const { token, password, confirm } = parsed.data;
  if (!INVITE_TOKEN_PATTERN.test(token)) return fail(400, INVITE_INVALID);
  const tokenHash = await sha256(token);
  if (!(await openInviteByHash(tokenHash))) return fail(400, INVITE_INVALID);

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
  const result = (data ?? {}) as { status?: string; admin_user_id?: string; username?: string; invited_by?: string | null };
  switch (result.status) {
    case "ok": {
      const created = result.username ?? username;
      await securityNotice("new admin login", `New admin login ${created} created from ${result.invited_by ?? "an admin"}'s invite.`);
      if (email) await sendRecoveryEmailSaved(email, created);
      return { ok: true, adminUserId: result.admin_user_id!, username: created };
    }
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
