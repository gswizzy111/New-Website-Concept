/**
 * Admin invites (lib/admin-invites.ts, the Admin logins page and
 * /admin/invite/<token>): making an invite stores only the token's hash and
 * lasts 7 days, an invite that can't be used always gets the same message, two
 * submits at once make one account, usernames are lowercased and unique, the
 * password is a PBKDF2 hash lib/crypto.ts verifies, non-admins get 403 and the
 * last active admin can't be switched off. Then the hardening: the current
 * password (attempt-limited) for every change, security notices, owners only
 * for switching (never an owner), an invite dies with its creator's login, a
 * dead link costs no attempt or hashing, cross-site and non-JSON requests are
 * refused, and the "Recovery email saved" notice. Against the in-memory
 * Supabase stand-in (tests/intake/harness/mock-supabase.mjs), with the two
 * database functions mirrored below, and the migration itself (with those
 * functions) in a real PostgreSQL (PGlite). No real database or email.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import type { AdminSession } from "@/lib/admin-session";
import { sha256 } from "@/lib/admin-session";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import {
  CROSS_SITE_REFUSED, INVITE_ATTEMPT_RULE, INVITE_TOKEN_PATTERN, NOT_JSON_REFUSED, REAUTH_RULE, acceptInvite, adminNoticeEmail,
  createInvite, findOpenInvite, inviteEmailText, loadAdminLogins, newInviteToken, refuseCrossSite, revokeInvite, setAdminActive,
} from "@/lib/admin-invites";
import { INVITE_DAYS, INVITE_INVALID, inviteState, normalizeUsername, usernameProblem } from "@/lib/admin-invite-rules";
import { trackingGuardScript } from "@/lib/tracking-guard";

type Row = Record<string, unknown>;
type Mock = {
  url: string;
  store: {
    table(name: string): Row[];
    load(seed: { tables: Record<string, Row[]> }): void;
    rpcHandlers: Record<string, (args: Row) => unknown>;
    rpcCalls: { fn: string; args: Row }[];
  };
  close(): Promise<void>;
};

const APP_URL = "https://shop.example.test";
const ALERTS = "alerts@example.test";
const GAVIN = "00000000-0000-4000-8000-00000000a001"; // owner
const ROBIN = "00000000-0000-4000-8000-00000000a002";
const OLD = "00000000-0000-4000-8000-00000000a003"; // switched off
const PW: Record<string, string> = { [GAVIN]: "gavin's own password", [ROBIN]: "robin's own password", [OLD]: "old timer password" };
const HASHES: Record<string, string> = {};

const asAdmin = (id = GAVIN, username = "gavin"): AdminSession => ({ role: "admin", username, adminUserId: id });
const ROBIN_SESSION = asAdmin(ROBIN, "robin");
const NON_ADMINS: [string, AdminSession | null][] = [
  ["signed out", null],
  ["accountant", { role: "accountant", username: "books@example.test" }],
  ["support", { role: "support", username: "help@example.test", supportId: "00000000-0000-4000-8000-0000000000s1", name: "Help" }],
  ["admin viewing as support", { role: "support", username: "gavin", adminUserId: GAVIN, name: "gavin", preview: true }],
];

let mock: Mock;
type Email = { to: unknown; subject: string; text: string; html: string };
let emails: Email[] = [];
let emailFails = false;
const realFetch = globalThis.fetch;

const table = (name: string) => mock.store.table(name);
const admins = () => table("admin_users");
const invites = () => table("admin_invites");
const notices = () => emails.filter((e) => e.to === ALERTS);
const inviteEmails = () => emails.filter((e) => e.subject === "You've been invited to The Card Doc admin");
const quietly = async <T,>(fn: () => Promise<T>) => {
  const saved = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  try { return { result: await fn(), logged }; } finally { console.error = saved; }
};

/** The token in a link the page showed. */
const tokenOf = (link: string) => link.slice(`${APP_URL}/admin/invite/`.length);

before(async () => {
  const harness = pathToFileURL(path.resolve("tests/intake/harness/mock-supabase.mjs")).href;
  const { startMock, SCHEMA } = (await import(harness)) as {
    startMock: (o: { port: number; quiet: boolean }) => Promise<Mock>;
    SCHEMA: Record<string, Record<string, unknown>>;
  };
  // This process only: the constraints the migration and production have
  SCHEMA.admin_invites = {
    pk: ["id"],
    unique: [{ name: "admin_invites_token_hash_key", cols: ["token_hash"] }],
    notNull: ["token_hash", "expires_at"],
    checks: {
      admin_invites_token_hash_check: (r: Row) => /^[a-f0-9]{64}$/.test(String(r.token_hash)),
      admin_invites_used_together: (r: Row) => (r.used_at == null) === (r.used_username == null),
      admin_invites_used_or_revoked: (r: Row) => r.used_at == null || r.revoked_at == null,
    },
    fks: { created_by: { table: "admin_users", onDelete: "set null" }, revoked_by: { table: "admin_users", onDelete: "set null" } },
  };
  const users = SCHEMA.admin_users as { unique: { name: string; cols: string[]; where?: (r: Row) => boolean }[] };
  users.unique = [...users.unique, { name: "admin_users_email_key", cols: ["email"], where: (r: Row) => r.email != null }];

  mock = await startMock({ port: 0, quiet: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  process.env.NEXT_PUBLIC_APP_URL = APP_URL;
  process.env.ADMIN_NOTIFICATION_EMAIL = ALERTS;
  delete process.env.ADMIN_NOTIFY_EMAIL;
  delete process.env.BUSINESS_SHIPPING_EMAIL;
  for (const [id, pw] of Object.entries(PW)) HASHES[id] = await hashPassword(pw);

  // The two database functions (supabase/migrations/20261202_admin_invites.sql),
  // the same rules; the SQL itself runs in PGlite at the end of this file.
  // One request at a time here, as the row lock makes it in PostgreSQL.
  const user = (id: unknown) => admins().find((u) => u.id === id);
  mock.store.rpcHandlers.redeem_admin_invite = ({ p_token_hash, p_username, p_password_hash, p_email }) => {
    const invite = invites().find((i) => i.token_hash === p_token_hash && i.used_at == null && i.revoked_at == null
      && Date.parse(String(i.expires_at)) > Date.now() && user(i.created_by)?.active === true);
    if (!invite) return { status: "invalid" };
    const email = (p_email as string | null) ?? null;
    if (!/^[a-z0-9_.-]{3,32}$/.test(String(p_username ?? "")) || !/^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(String(p_password_hash ?? ""))
      || (email != null && (email !== email.toLowerCase() || email.length > 320 || !email.includes("@")))) return { status: "bad_input" };
    if (admins().some((u) => u.username === p_username)) return { status: "username_taken" };
    if (email && admins().some((u) => u.email === email)) return { status: "email_taken" };
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    admins().push({ id, username: p_username, password_hash: p_password_hash, email, active: true, is_owner: false, created_at: at, last_login_at: null });
    invite.used_at = at;
    invite.used_username = p_username;
    return { status: "ok", admin_user_id: id, username: p_username, invited_by: user(invite.created_by)?.username };
  };
  mock.store.rpcHandlers.set_admin_user_active = ({ p_admin_user_id, p_active, p_by }) => {
    if (!p_by || user(p_by)?.active !== true) return "not_allowed";
    if (user(p_by)?.is_owner !== true) return "not_owner";
    if (p_admin_user_id === p_by) return "self";
    const target = user(p_admin_user_id);
    if (!target) return "not_found";
    if (p_active) { target.active = true; return "ok"; }
    if (target.is_owner) return "owner";
    if (!admins().some((u) => u.active && u.id !== p_admin_user_id)) return "last_admin";
    target.active = false;
    for (const i of invites()) {
      if (i.created_by === p_admin_user_id && i.used_at == null && i.revoked_at == null) { i.revoked_at = new Date().toISOString(); i.revoked_by = p_by; }
    }
    return "ok";
  };

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(mock.url)) return realFetch(input, init);
    // Resend: kept here, never sent
    if (/\/emails$/.test(url)) {
      if (emailFails) return new Response(JSON.stringify({ name: "validation_error", message: "Resend said no", statusCode: 422 }), { status: 422, headers: { "content-type": "application/json" } });
      const sent = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
      emails.push({ to: Array.isArray(sent.to) ? sent.to[0] : sent.to, subject: String(sent.subject ?? ""), text: String(sent.text ?? ""), html: String(sent.html ?? "") });
      return new Response(JSON.stringify({ id: `email_${emails.length}` }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`No network in tests: ${url}`);
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await mock?.close();
});

beforeEach(() => {
  const at = "2026-11-01T12:00:00.000Z";
  mock.store.load({
    tables: {
      admin_users: [
        { id: GAVIN, username: "gavin", password_hash: HASHES[GAVIN], email: "gavin@example.test", active: true, is_owner: true, created_at: at, last_login_at: null },
        { id: ROBIN, username: "robin", password_hash: HASHES[ROBIN], email: null, active: true, is_owner: false, created_at: at, last_login_at: null },
        { id: OLD, username: "old.timer", password_hash: HASHES[OLD], email: null, active: false, is_owner: false, created_at: at, last_login_at: null },
      ],
      admin_invites: [],
      admin_sessions: [],
      auth_attempts: [],
    },
  });
  mock.store.rpcCalls.length = 0;
  emails = [];
  emailFails = false;
});

const pw = (session: AdminSession) => PW[session.adminUserId ?? ""] ?? "";

async function makeInvite(over: { note?: string; email?: string } = {}, session = asAdmin()) {
  const made = await createInvite(session, { ...over, current_password: pw(session) });
  assert.ok(made.ok, made.ok ? "" : made.error);
  return { ...made, token: tokenOf(made.link) };
}
const revoke = (id: string, session = asAdmin(), current_password = pw(session)) => revokeInvite(session, { id, current_password });
const switchLogin = (id: string, active: boolean, session = asAdmin(), current_password = pw(session)) =>
  setAdminActive(session, { id, active, current_password });

const accept = (token: string, over: Partial<{ username: string; password: string; confirm: string; email: string | null }> = {}) => {
  const password = over.password ?? "correct horse battery";
  return acceptInvite({ token, username: "sam", password, confirm: over.confirm ?? password, email: null, ...over });
};

// ─── Making an invite ───────────────────────────────────────────────────────

test("creating an invite stores only the token's SHA-256, never the token", async () => {
  const made = await makeInvite({ note: "  Sam, weekend help  " });
  assert.match(made.link, /^https:\/\/shop\.example\.test\/admin\/invite\/[A-Za-z0-9_-]{43}$/);
  assert.match(made.token, INVITE_TOKEN_PATTERN);
  assert.ok(Buffer.from(made.token, "base64url").length >= 32, "32+ random bytes");

  assert.equal(invites().length, 1);
  const row = invites()[0];
  assert.equal(row.token_hash, await sha256(made.token));
  assert.equal(row.note, "Sam, weekend help");
  assert.equal(row.email, null);
  assert.equal(row.created_by, GAVIN);
  assert.equal(row.used_at ?? null, null);
  // The token is nowhere in the database, nor in any email but the invite's own
  const everything = JSON.stringify(table("admin_invites")) + JSON.stringify(table("auth_attempts"));
  assert.ok(!everything.includes(made.token));
  assert.equal(made.emailed, null, "no email given: no invite email");
  assert.equal(inviteEmails().length, 0);
  assert.ok(emails.every((e) => !e.html.includes(made.token) && !e.text.includes(made.token)));

  // Every token is new
  const tokens = new Set(Array.from({ length: 50 }, () => newInviteToken()));
  assert.equal(tokens.size, 50);
  for (const t of tokens) assert.match(t, INVITE_TOKEN_PATTERN);
});

test("an invite lasts 7 days", async () => {
  const before = Date.now();
  const made = await makeInvite();
  const after = Date.now();
  const expires = Date.parse(String(invites()[0].expires_at));
  assert.equal(INVITE_DAYS, 7);
  assert.ok(expires >= before + 7 * 86_400_000 && expires <= after + 7 * 86_400_000);
  assert.equal(made.expiresAt, invites()[0].expires_at);
  assert.equal(inviteState({ used_at: null, revoked_at: null, expires_at: new Date(expires).toISOString() }, expires - 1), "open");
  assert.equal(inviteState({ used_at: null, revoked_at: null, expires_at: new Date(expires).toISOString() }, expires), "expired");
});

test("with an email, the link is emailed in plain words (and still shown if the email fails)", async () => {
  const made = await makeInvite({ email: " Sam@Example.TEST " });
  assert.equal(made.emailed, true);
  assert.equal(made.email, "sam@example.test");
  assert.equal(invites()[0].email, "sam@example.test");
  assert.equal(inviteEmails().length, 1);
  const sent = inviteEmails()[0];
  assert.equal(sent.to, "sam@example.test");
  assert.equal(sent.text, `You've been invited to The Card Doc admin. Set up your login here: ${made.link} (expires in 7 days).`);
  assert.equal(sent.text, inviteEmailText(made.link));
  assert.ok(sent.html.includes(made.link));

  emailFails = true;
  const { result: second, logged } = await quietly(() => makeInvite({ email: "pat@example.test" }));
  assert.equal(second.emailed, false, "Resend's { error } is checked");
  assert.match(second.link, /\/admin\/invite\//, "the link is still there to copy");
  assert.ok(logged.length > 0 && logged.every((l) => !l.includes(second.token)), "the token is never logged");

  const bad = await createInvite(asAdmin(), { email: "not an email", current_password: pw(asAdmin()) });
  assert.ok(!bad.ok && bad.status === 400);
});

// ─── Who can manage ─────────────────────────────────────────────────────────

test("non-admins get 403 and change nothing", async () => {
  const made = await makeInvite();
  for (const [who, session] of NON_ADMINS) {
    const create = await createInvite(session, { note: "x", current_password: PW[GAVIN] });
    assert.ok(!create.ok && create.status === 403, `${who}: create`);
    const r = await revokeInvite(session, { id: made.id, current_password: PW[GAVIN] });
    assert.ok(!r.ok && r.status === 403, `${who}: revoke`);
    const off = await setAdminActive(session, { id: ROBIN, active: false, current_password: PW[GAVIN] });
    assert.ok(!off.ok && off.status === 403, `${who}: switch off`);
  }
  assert.equal(invites().length, 1);
  assert.equal(invites()[0].revoked_at ?? null, null);
  assert.equal(admins().find((a) => a.id === ROBIN)?.active, true);
});

// ─── The invite link ────────────────────────────────────────────────────────

test("a used, revoked, expired or unknown invite is refused with the same message", async () => {
  const used = await makeInvite();
  assert.ok((await accept(used.token, { username: "first" })).ok);

  const revoked = await makeInvite();
  assert.ok((await revoke(revoked.id)).ok);
  const again = await revoke(revoked.id);
  assert.ok(!again.ok && again.status === 409);

  const expired = await makeInvite();
  invites().find((i) => i.id === expired.id)!.expires_at = new Date(Date.now() - 1000).toISOString();

  const unknown = newInviteToken();
  const cases = { used: used.token, revoked: revoked.token, expired: expired.token, unknown, malformed: "not-a-token", empty: "" };
  for (const [why, token] of Object.entries(cases)) {
    assert.equal(await findOpenInvite(token), null, `${why}: the page shows the message`);
    const r = await accept(token, { username: `try.${why}` });
    assert.ok(!r.ok, why);
    assert.equal(r.error, INVITE_INVALID, `${why}: same message`);
    assert.equal(r.status, 400, `${why}: same status`);
  }
  assert.equal(INVITE_INVALID, "This invite link isn't valid anymore. Ask an admin for a new one.");
  assert.equal(admins().length, 4, "only the first one made an account");

  // An open invite shows the form, with its email
  const open = await makeInvite({ email: "kim@example.test" });
  assert.deepEqual(await findOpenInvite(open.token), { email: "kim@example.test" });
});

test("two submits at once make one account", async () => {
  const made = await makeInvite();
  const results = await Promise.all([
    accept(made.token, { username: "tab.one" }),
    accept(made.token, { username: "tab.two" }),
    accept(made.token, { username: "tab.three" }),
  ]);
  const ok = results.filter((r) => r.ok);
  assert.equal(ok.length, 1);
  for (const r of results.filter((x) => !x.ok)) assert.equal(r.ok ? "" : r.error, INVITE_INVALID);
  const created = admins().filter((a) => String(a.username).startsWith("tab."));
  assert.equal(created.length, 1);
  const invite = invites()[0];
  assert.equal(invite.used_username, created[0].username);
  assert.ok(invite.used_at);
  assert.equal(ok[0].ok && ok[0].adminUserId, created[0].id);
});

test("usernames are lowercased, checked and unique", async () => {
  assert.equal(normalizeUsername("  Sam.Doe_1-x "), "sam.doe_1-x");
  assert.equal(usernameProblem("ab"), "Use 3 to 32 characters for your username.");
  assert.equal(usernameProblem("a".repeat(33)), "Use 3 to 32 characters for your username.");
  assert.equal(usernameProblem("sam doe"), "Use only letters, numbers, _ - and . in your username.");
  assert.equal(usernameProblem("sam@doe"), "Use only letters, numbers, _ - and . in your username.");
  assert.equal(usernameProblem("sam.doe_1-x"), null);

  const first = await makeInvite();
  const r = await accept(first.token, { username: "  Sam.Doe " });
  assert.ok(r.ok && r.username === "sam.doe");
  assert.equal(admins().find((a) => a.username === "sam.doe")?.active, true);
  assert.equal(admins().find((a) => a.username === "sam.doe")?.is_owner, false, "never an owner");

  // The same name in other letters is taken; the invite stays open for another try
  const second = await makeInvite();
  const taken = await accept(second.token, { username: "SAM.DOE" });
  assert.ok(!taken.ok && taken.status === 409 && /taken/.test(taken.error));
  const existing = await accept(second.token, { username: "Gavin" });
  assert.ok(!existing.ok && existing.status === 409);
  const badName = await accept(second.token, { username: "no spaces" });
  assert.ok(!badName.ok && badName.status === 400);
  assert.deepEqual(await findOpenInvite(second.token), { email: null }, "still open");
  const ok = await accept(second.token, { username: "sam.doe2" });
  assert.ok(ok.ok);

  // A recovery email another admin already has is refused too
  const third = await makeInvite();
  const dupEmail = await accept(third.token, { username: "kim", email: "GAVIN@example.test" });
  assert.ok(!dupEmail.ok && dupEmail.status === 409 && /recovery email/.test(dupEmail.error));
  const withEmail = await accept(third.token, { username: "kim", email: " Kim@Example.test " });
  assert.ok(withEmail.ok);
  assert.equal(admins().find((a) => a.username === "kim")?.email, "kim@example.test");
});

test("the password is a PBKDF2 hash lib/crypto.ts verifies, entered twice, 10+ characters", async () => {
  const made = await makeInvite();
  const short = await accept(made.token, { password: "short", confirm: "short" });
  assert.ok(!short.ok && short.status === 400 && /10 characters/.test(short.error));
  const mismatch = await accept(made.token, { password: "correct horse battery", confirm: "correct horse batterY" });
  assert.ok(!mismatch.ok && mismatch.status === 400 && /match/.test(mismatch.error));
  assert.equal(admins().length, 3, "nothing made yet");

  const r = await accept(made.token, { username: "pat", password: "correct horse battery" });
  assert.ok(r.ok);
  const row = admins().find((a) => a.username === "pat")!;
  assert.match(String(row.password_hash), /^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!String(row.password_hash).includes("correct horse battery"));
  assert.equal(await verifyPassword("correct horse battery", String(row.password_hash)), true);
  assert.equal(await verifyPassword("correct horse batterY", String(row.password_hash)), false);
  assert.equal(row.email, null);
});

test("invite submits are limited per invite (10 per 15 minutes), counted by the token's hash", async () => {
  assert.deepEqual(INVITE_ATTEMPT_RULE, { max: 10, windowMinutes: 15 });
  const made = await makeInvite();
  for (let i = 0; i < 10; i++) {
    const r = await accept(made.token, { password: "short", confirm: "short" });
    assert.ok(!r.ok && r.status === 400, `try ${i + 1}`);
  }
  const blocked = await accept(made.token, { username: "late" });
  assert.ok(!blocked.ok && blocked.status === 429 && /Too many attempts/.test(blocked.error));
  assert.deepEqual(await findOpenInvite(made.token), { email: null }, "not used up");
  // Another invite has its own count
  const other = await makeInvite();
  assert.ok((await accept(other.token, { username: "fresh" })).ok);
  // Neither the token nor its plain hash is stored as the key
  const keys = JSON.stringify(table("auth_attempts"));
  assert.ok(!keys.includes(made.token) && !keys.includes(await sha256(made.token)));
});

// ─── Admin logins ───────────────────────────────────────────────────────────

test("switching admins off: never yourself, never the last active admin", async () => {
  const self = await switchLogin(GAVIN, false);
  assert.ok(!self.ok && self.status === 400 && /your own/.test(self.error));

  // Robin's open invite is revoked with Robin; their sessions end
  const robinInvite = await makeInvite({}, ROBIN_SESSION);
  table("admin_sessions").push({ token_hash: "f".repeat(64), role: "admin", admin_user_id: ROBIN, expires_at: new Date(Date.now() + 3600_000).toISOString() });
  const off = await switchLogin(ROBIN, false);
  assert.ok(off.ok);
  assert.equal(admins().find((a) => a.id === ROBIN)?.active, false);
  assert.equal(table("admin_sessions").filter((s) => s.admin_user_id === ROBIN).length, 0);
  assert.equal(await findOpenInvite(robinInvite.token), null);
  assert.equal(invites().find((i) => i.id === robinInvite.id)?.revoked_by, GAVIN);

  // Gavin is now the only active admin: Robin (switched off) can't do anything
  const back = await switchLogin(GAVIN, false, ROBIN_SESSION);
  assert.ok(!back.ok && back.status === 403);
  assert.equal(admins().filter((a) => a.active).length, 1);
  assert.equal(admins().find((a) => a.id === GAVIN)?.active, true);

  // The database function's last-admin answer
  const saved = mock.store.rpcHandlers.set_admin_user_active;
  mock.store.rpcHandlers.set_admin_user_active = () => "last_admin";
  try {
    const last = await switchLogin(ROBIN, false);
    assert.ok(!last.ok && last.status === 409 && /last active admin/.test(last.error));
  } finally {
    mock.store.rpcHandlers.set_admin_user_active = saved;
  }

  // Switched back on
  const on = await switchLogin(OLD, true);
  assert.ok(on.ok);
  assert.equal(admins().find((a) => a.id === OLD)?.active, true);
  const missing = await switchLogin("00000000-0000-4000-8000-00000000ffff", false);
  assert.ok(!missing.ok && missing.status === 404);
});

test("the Admin logins page lists logins and invites without hashes", async () => {
  await makeInvite({ note: "Open one" });
  const used = await makeInvite({ note: "Used one" });
  await accept(used.token, { username: "newbie" });
  const data = await loadAdminLogins();
  assert.equal(data.error, null);
  assert.deepEqual(data.admins.map((a) => [a.username, a.is_owner]), [["gavin", true], ["robin", false], ["old.timer", false], ["newbie", false]]);
  assert.ok(data.admins.every((a) => !("password_hash" in a)));
  assert.ok(data.invites.every((i) => !("token_hash" in i)));
  const byNote = Object.fromEntries(data.invites.map((i) => [i.note, i]));
  assert.equal(byNote["Open one"].state, "open");
  assert.equal(byNote["Open one"].created_by, "gavin");
  assert.equal(byNote["Used one"].state, "used");
  assert.equal(byNote["Used one"].used_username, "newbie");
});

// ─── 1. The current password, attempt limits and security notices ──────────

test("1: making or revoking an invite and switching a login need the current password", async () => {
  const made = await makeInvite();
  emails = [];
  for (const wrong of ["", "not my password", undefined]) {
    const c = await createInvite(asAdmin(), { note: "x", current_password: wrong });
    assert.ok(!c.ok && c.status === 400 && /current password/.test(c.error), `create: ${wrong}`);
    const r = await revokeInvite(asAdmin(), { id: made.id, current_password: wrong });
    assert.ok(!r.ok && r.status === 400, `revoke: ${wrong}`);
    const s = await setAdminActive(asAdmin(), { id: ROBIN, active: false, current_password: wrong });
    assert.ok(!s.ok && s.status === 400, `switch: ${wrong}`);
  }
  // Another admin's password doesn't count either
  const others = await createInvite(asAdmin(), { current_password: PW[ROBIN] });
  assert.ok(!others.ok && others.status === 400);
  assert.equal(invites().length, 1);
  assert.equal(invites()[0].revoked_at ?? null, null);
  assert.equal(admins().find((a) => a.id === ROBIN)?.active, true);
  assert.equal(emails.length, 0, "no notices for refused changes");
  // Any full admin may invite and revoke with their own password
  const robins = await makeInvite({ note: "from robin" }, ROBIN_SESSION);
  assert.ok((await revoke(robins.id, ROBIN_SESSION)).ok);
});

test("1: wrong current passwords are limited per admin (10 per 15 minutes); a right one clears the count", async () => {
  assert.deepEqual(REAUTH_RULE, { max: 10, windowMinutes: 15 });
  for (let i = 0; i < 3; i++) await createInvite(asAdmin(), { current_password: "wrong" });
  await makeInvite(); // right: the count starts again
  for (let i = 0; i < 10; i++) {
    const r = await createInvite(asAdmin(), { current_password: "wrong" });
    assert.ok(!r.ok && r.status === 400, `try ${i + 1}`);
  }
  const blocked = await createInvite(asAdmin(), { current_password: PW[GAVIN] });
  assert.ok(!blocked.ok && blocked.status === 429 && /Too many attempts/.test(blocked.error), "even the right password waits");
  const blockedSwitch = await switchLogin(ROBIN, false);
  assert.ok(!blockedSwitch.ok && blockedSwitch.status === 429, "one count for every change");
  // Robin's count is separate
  assert.ok((await createInvite(ROBIN_SESSION, { current_password: PW[ROBIN] })).ok);
  // Only a hash of the admin's id is stored
  assert.ok(!JSON.stringify(table("auth_attempts")).includes(GAVIN));
});

test("1: security notices go to the admin alert inbox, never hold the link, and never block", async () => {
  assert.equal(adminNoticeEmail(), ALERTS);
  const made = await makeInvite({ note: "Sam, weekend help", email: "sam@example.test" });
  assert.equal(notices().length, 1);
  assert.match(notices()[0].subject, /admin invite created/);
  assert.match(notices()[0].html, /gavin created an admin invite \(note: Sam, weekend help\) and emailed it to sam@example\.test\./);
  const plain = await makeInvite();
  assert.match(notices()[1].html, /gavin created an admin invite \(note: none\)\./);

  assert.ok((await accept(made.token, { username: "sam" })).ok);
  assert.equal(notices()[2].html.includes("New admin login sam created from gavin&#39;s invite."), true);

  assert.ok((await switchLogin(ROBIN, false)).ok);
  assert.match(notices()[3].html, /gavin switched off the admin login robin\./);
  assert.ok((await switchLogin(ROBIN, true)).ok);
  assert.match(notices()[4].html, /gavin switched on the admin login robin\./);
  for (const n of notices()) {
    assert.ok(!n.html.includes(made.token) && !n.html.includes(plain.token) && !n.html.includes("/admin/invite/"), "no link in a notice");
  }

  // The fallbacks, in lib/checkout-error-log.ts's order
  process.env.ADMIN_NOTIFICATION_EMAIL = "";
  process.env.ADMIN_NOTIFY_EMAIL = "notify@example.test";
  process.env.BUSINESS_SHIPPING_EMAIL = "shop@example.test";
  try {
    assert.equal(adminNoticeEmail(), "notify@example.test");
    process.env.ADMIN_NOTIFY_EMAIL = "";
    assert.equal(adminNoticeEmail(), "shop@example.test");
  } finally {
    process.env.ADMIN_NOTIFICATION_EMAIL = ALERTS;
    delete process.env.ADMIN_NOTIFY_EMAIL;
    delete process.env.BUSINESS_SHIPPING_EMAIL;
  }

  // Resend refuses every email: each action still goes through, and it's logged
  emailFails = true;
  const { result, logged } = await quietly(async () => {
    const m = await makeInvite();
    const a = await accept(m.token, { username: "quiet.one", email: "quiet@example.test" });
    const s = await switchLogin(ROBIN, false);
    return { m, a, s };
  });
  assert.ok(result.a.ok && result.s.ok);
  assert.ok(logged.some((l) => /Admin email failed/.test(l)));
  assert.ok(logged.every((l) => !l.includes(result.m.token)));
});

// ─── 2. Owners ──────────────────────────────────────────────────────────────

test("2: only owners switch logins; an owner can never be switched off", async () => {
  // Robin (not an owner) gets 403, before any password check or database change
  const notOwner = await switchLogin(OLD, true, ROBIN_SESSION);
  assert.ok(!notOwner.ok && notOwner.status === 403 && /owner/.test(notOwner.error));
  const notOwnerOff = await switchLogin(GAVIN, false, ROBIN_SESSION, "anything");
  assert.ok(!notOwnerOff.ok && notOwnerOff.status === 403);
  assert.equal(mock.store.rpcCalls.filter((c) => c.fn === "set_admin_user_active").length, 0);
  assert.equal(admins().find((a) => a.id === OLD)?.active, false);

  // A second owner can't be switched off, even by an owner
  admins().find((a) => a.id === ROBIN)!.is_owner = true;
  const ownerOff = await switchLogin(ROBIN, false);
  assert.ok(!ownerOff.ok && ownerOff.status === 403 && /owner's login/.test(ownerOff.error));
  assert.equal(admins().find((a) => a.id === ROBIN)?.active, true);
  // Robin is an owner now, so Robin can switch Old back on
  assert.ok((await switchLogin(OLD, true, ROBIN_SESSION)).ok);
  // Non-owners still make invites
  admins().find((a) => a.id === ROBIN)!.is_owner = false;
  assert.ok((await makeInvite({}, ROBIN_SESSION)).ok);
});

// ─── 3. An invite dies with its creator's login ─────────────────────────────

test("3: an invite whose creator is switched off or gone is invalid", async () => {
  const fromRobin = await makeInvite({}, ROBIN_SESSION);
  admins().find((a) => a.id === ROBIN)!.active = false; // switched off outside the app (no revoke)
  assert.equal(await findOpenInvite(fromRobin.token), null);
  const r = await accept(fromRobin.token, { username: "late.one" });
  assert.ok(!r.ok && r.error === INVITE_INVALID);

  const orphan = await makeInvite();
  invites().find((i) => i.id === orphan.id)!.created_by = null; // creator deleted (on delete set null)
  assert.equal(await findOpenInvite(orphan.token), null);
  const o = await accept(orphan.token, { username: "orphan" });
  assert.ok(!o.ok && o.error === INVITE_INVALID);
  assert.equal(admins().length, 3);
});

// ─── 4. A dead link costs nothing ───────────────────────────────────────────

test("4: an unknown or dead token is refused before any attempt is taken or password hashed", async () => {
  const used = await makeInvite();
  assert.ok((await accept(used.token, { username: "first" })).ok);
  table("auth_attempts").length = 0;
  mock.store.rpcCalls.length = 0;
  for (const token of [newInviteToken(), used.token]) {
    const started = Date.now();
    const r = await accept(token, { username: "nobody" });
    assert.ok(!r.ok && r.error === INVITE_INVALID);
    assert.ok(Date.now() - started < 1000);
  }
  assert.equal(table("auth_attempts").length, 0, "no attempt taken");
  assert.equal(mock.store.rpcCalls.length, 0, "never reached the redeem step");
});

// ─── 5. Cross-site requests ─────────────────────────────────────────────────

test("5: cross-site and non-JSON requests get 403 in plain words", async () => {
  const req = (headers: Record<string, string>, url = `${APP_URL}/api/admin/invite/accept`) =>
    new Request(url, { method: "POST", headers: { host: "shop.example.test", ...headers }, body: "{}" });
  const json = { "content-type": "application/json" };
  const refused = async (r: Request) => {
    const res = refuseCrossSite(r);
    assert.ok(res, "refused");
    assert.equal(res!.status, 403);
    return (await res!.json()).error as string;
  };
  assert.equal(await refused(req({ ...json, "sec-fetch-site": "cross-site" })), CROSS_SITE_REFUSED);
  assert.equal(await refused(req({ ...json, origin: "https://evil.example" })), CROSS_SITE_REFUSED);
  assert.equal(await refused(req({ ...json, origin: "null" })), CROSS_SITE_REFUSED);
  assert.equal(await refused(req({ ...json, origin: "https://shop.example.test.evil.example" })), CROSS_SITE_REFUSED);
  assert.equal(await refused(req({ "content-type": "text/plain" })), NOT_JSON_REFUSED);
  assert.equal(await refused(req({ "content-type": "application/x-www-form-urlencoded", origin: APP_URL })), NOT_JSON_REFUSED);
  assert.equal(await refused(req({})), NOT_JSON_REFUSED);
  assert.ok(!/[{}<>]/.test(CROSS_SITE_REFUSED + NOT_JSON_REFUSED));

  // This site: siteUrl()'s origin, or the host the request was sent to (a deploy preview)
  assert.equal(refuseCrossSite(req({ ...json, origin: APP_URL, "sec-fetch-site": "same-origin" })), null);
  assert.equal(refuseCrossSite(req({ "content-type": "application/json; charset=utf-8", origin: "https://preview--shop.example.test", host: "preview--shop.example.test" })), null);
  assert.equal(refuseCrossSite(req({ ...json })), null, "no Origin (older browsers, same-origin GET-less tools)");

  // Every new route refuses them before anything else
  const { POST: acceptRoute } = await import("@/app/api/admin/invite/accept/route");
  const { POST: createRoute, DELETE: revokeRoute } = await import("@/app/api/admin/admins/invites/route");
  const { PATCH: switchRoute } = await import("@/app/api/admin/admins/route");
  const made = await makeInvite();
  const evil = (method: string, body: unknown) => new Request(`${APP_URL}/api/x`, {
    method, headers: { "content-type": "application/json", origin: "https://evil.example", "sec-fetch-site": "cross-site" }, body: JSON.stringify(body),
  });
  const res = await acceptRoute(evil("POST", { token: made.token, username: "csrf", password: "0123456789", confirm: "0123456789" }));
  assert.equal(res.status, 403);
  assert.equal((await createRoute(evil("POST", { current_password: PW[GAVIN] }))).status, 403);
  assert.equal((await revokeRoute(evil("DELETE", { id: made.id, current_password: PW[GAVIN] }))).status, 403);
  assert.equal((await switchRoute(evil("PATCH", { id: ROBIN, active: false, current_password: PW[GAVIN] }))).status, 403);
  const form = new Request(`${APP_URL}/api/admin/invite/accept`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "token=x" });
  assert.equal((await acceptRoute(form)).status, 403);
  assert.deepEqual(await findOpenInvite(made.token), { email: null }, "the invite is untouched");
  assert.equal(admins().length, 3);
  // A same-site JSON post with a dead token gets the invalid message
  const dead = await acceptRoute(new Request(`${APP_URL}/api/admin/invite/accept`, {
    method: "POST", headers: { "content-type": "application/json", origin: APP_URL, host: "shop.example.test" },
    body: JSON.stringify({ token: newInviteToken(), username: "x.y.z", password: "0123456789", confirm: "0123456789" }),
  }));
  assert.equal(dead.status, 400);
  assert.equal((await dead.json()).error, INVITE_INVALID);
});

// ─── 6. The recovery email notice ───────────────────────────────────────────

test("6: a recovery email set from the invite gets the profile page's \"Recovery email saved\" notice", async () => {
  const made = await makeInvite();
  emails = [];
  assert.ok((await accept(made.token, { username: "kim", email: "Kim@Example.test" })).ok);
  const saved = emails.filter((e) => e.to === "kim@example.test");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].subject, "The Card Doc: recovery email for your admin login");
  assert.ok(saved[0].html.includes("Recovery email saved"));
  assert.ok(saved[0].html.includes("This is now the recovery email for the admin login <strong>kim</strong>."));
  // No recovery email: no notice to anyone but the admin inbox
  const second = await makeInvite();
  emails = [];
  assert.ok((await accept(second.token, { username: "lee" })).ok);
  assert.deepEqual(emails.map((e) => e.to), [ALERTS]);
  // The profile page sends it with the same function
  const profileRoute = readFileSync(path.join(process.cwd(), "app/api/admin/profile/email/route.ts"), "utf8");
  assert.match(profileRoute, /sendRecoveryEmailSaved\(email, session\.username\)/);
});

// ─── The invite page is reachable signed out, and private ───────────────────

test("middleware lets the invite page and its form through signed out; the rest stays closed", async () => {
  const { middleware } = await import("@/middleware");
  const go = (p: string, method = "GET") => middleware(new NextRequest(`${APP_URL}${p}`, { method }));
  const page = await go(`/admin/invite/${newInviteToken()}`);
  assert.equal(page.headers.get("x-middleware-next"), "1");
  const submit = await go("/api/admin/invite/accept", "POST");
  assert.equal(submit.headers.get("x-middleware-next"), "1");
  const list = await go("/admin/admins");
  assert.equal(list.status, 307);
  assert.match(String(list.headers.get("location")), /\/admin\/login/);
  const api = await go("/api/admin/admins/invites", "POST");
  assert.equal(api.status, 401);
});

test("analytics never load on the invite page (tracking guard's private pages)", () => {
  const script = trackingGuardScript();
  const source = script.match(/var KEY_PATH = new RegExp\('([^']+)'\)/)?.[1];
  assert.ok(source, "KEY_PATH found");
  const keyPath = new RegExp(source!);
  assert.ok(keyPath.test(`/admin/invite/${newInviteToken()}`));
  assert.ok(keyPath.test("/admin/admins"));
});

// ─── The migration, in a real PostgreSQL (PGlite) ───────────────────────────

type PgLite = { exec(sql: string): Promise<unknown>; query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> };
const pglite = await import("@electric-sql/pglite" as string).catch(() => null) as { PGlite: new () => PgLite } | null;

const HASH = "c2FsdHNhbHQ=:aGFzaGhhc2g=";
const h = (c: string) => c.repeat(64);

/** admin_users as production has it (Dec 2 2026), with 'gswizz' and others already in it, then the migration twice. */
async function migratedDb() {
  const db = new pglite!.PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.admin_users (
      id uuid primary key default gen_random_uuid(),
      username text not null unique check (username = lower(username) and length(username) between 2 and 50),
      password_hash text not null,
      active boolean not null default true,
      created_at timestamptz not null default now(),
      last_login_at timestamptz,
      email text constraint admin_users_email_lowercase check (email is null or email = lower(email))
    );
    create unique index admin_users_email_key on public.admin_users (email) where email is not null;
    insert into public.admin_users (username, password_hash) values ('gswizz', '${HASH}'), ('helper', '${HASH}');
  `);
  const sql = readFileSync(path.join(process.cwd(), "supabase/migrations/20261202_admin_invites.sql"), "utf8");
  await db.exec(sql);
  await db.exec(sql); // rerun
  return db;
}
const idOf = async (db: PgLite, username: string) => (await db.query<{ id: string }>("select id from admin_users where username = $1", [username])).rows[0].id;

const skip = { skip: pglite ? false : "PGlite isn't installed" };

test("migration: additive and rerunnable, RLS on with no policies, service role only, gswizz is the owner", skip, async () => {
  const db = await migratedDb();
  const owners = await db.query<{ username: string; is_owner: boolean }>("select username, is_owner from admin_users order by username");
  assert.deepEqual(owners.rows, [{ username: "gswizz", is_owner: true }, { username: "helper", is_owner: false }]);
  const added = await db.query<{ id: string; is_owner: boolean }>(`insert into admin_users (username, password_hash) values ('newer', '${HASH}') returning id, is_owner`);
  assert.equal(added.rows[0].is_owner, false, "default false");
  await assert.rejects(db.query("update admin_users set is_owner = null where username = 'newer'"), /null/);

  const rls = await db.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where relname = 'admin_invites'");
  assert.equal(rls.rows[0].relrowsecurity, true);
  const policies = await db.query<{ n: number }>("select count(*)::int n from pg_policies where tablename = 'admin_invites'");
  assert.equal(policies.rows[0].n, 0);
  for (const role of ["anon", "authenticated"]) {
    const t = await db.query<{ ok: boolean }>(`select has_table_privilege('${role}', 'public.admin_invites', 'select') or has_table_privilege('${role}', 'public.admin_invites', 'insert') ok`);
    assert.equal(t.rows[0].ok, false, `${role}: no table access`);
    for (const fn of ["public.redeem_admin_invite(text, text, text, text)", "public.set_admin_user_active(uuid, boolean, uuid)"]) {
      const f = await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', '${fn}', 'execute') ok`);
      assert.equal(f.rows[0].ok, false, `${role}: can't run ${fn}`);
    }
  }
  for (const fn of ["public.redeem_admin_invite(text, text, text, text)", "public.set_admin_user_active(uuid, boolean, uuid)"]) {
    const f = await db.query<{ ok: boolean }>(`select has_function_privilege('service_role', '${fn}', 'execute') ok`);
    assert.equal(f.rows[0].ok, true);
  }
  const paths = await db.query<{ proname: string; proconfig: string[] | null }>("select proname, proconfig from pg_proc where proname in ('redeem_admin_invite', 'set_admin_user_active') order by proname");
  assert.equal(paths.rows.length, 2);
  for (const p of paths.rows) assert.ok(p.proconfig?.some((c) => c.startsWith("search_path=")), `${p.proname} sets its own search_path`);
  // Only hashes fit, and an invite is used or revoked, not both
  await assert.rejects(db.query("insert into admin_invites (token_hash) values ('plain-token')"), /check/);
  const def = await db.query<{ days: number }>(`insert into admin_invites (token_hash) values ('${h("a")}') returning extract(epoch from expires_at - created_at)::int / 86400 as days`);
  assert.equal(def.rows[0].days, 7);
  await assert.rejects(db.query(`insert into admin_invites (token_hash) values ('${h("a")}')`), /admin_invites_token_hash_key/);
  await assert.rejects(db.query(`update admin_invites set used_at = now(), used_username = 'x', revoked_at = now()`), /admin_invites_used_or_revoked/);
});

test("migration: redeem_admin_invite claims once, refuses dead invites alike, keeps nothing on a clash", skip, async () => {
  const db = await migratedDb();
  const owner = await idOf(db, "gswizz");
  await db.exec(`update admin_users set email = 'owner@example.test' where id = '${owner}'`);
  const invite = async (c: string, cols = "", vals = "", by: string | null = owner) =>
    db.exec(`insert into admin_invites (token_hash, created_by${cols}) values ('${h(c)}', ${by ? `'${by}'` : "null"}${vals})`);
  type R = { r: { status: string; admin_user_id?: string; username?: string; invited_by?: string } };
  const redeem = async (c: string, username: string, email: string | null = null, hash = HASH) =>
    (await db.query<R>("select public.redeem_admin_invite($1, $2, $3, $4) r", [h(c), username, hash, email])).rows[0].r;
  const isOpen = async (c: string) => (await db.query<{ n: number }>(`select count(*)::int n from admin_invites where token_hash = '${h(c)}' and used_at is null`)).rows[0].n === 1;

  await invite("b");
  assert.equal((await redeem("b", "gswizz")).status, "username_taken");
  assert.equal((await redeem("b", "sam", "owner@example.test")).status, "email_taken");
  assert.equal((await redeem("b", "Sam")).status, "bad_input", "lowercase only");
  assert.equal((await redeem("b", "sa")).status, "bad_input");
  assert.equal((await redeem("b", "sam", null, "plaintext")).status, "bad_input", "a PBKDF2 salt:hash only");
  assert.ok(await isOpen("b"), "refusals keep the invite open");
  const ok = await redeem("b", "sam", "sam@example.test");
  assert.equal(ok.status, "ok");
  assert.equal(ok.username, "sam");
  assert.equal(ok.invited_by, "gswizz");
  const row = (await db.query<{ id: string; password_hash: string; email: string; active: boolean; is_owner: boolean }>("select id, password_hash, email, active, is_owner from admin_users where username = 'sam'")).rows[0];
  assert.deepEqual(row, { id: ok.admin_user_id, password_hash: HASH, email: "sam@example.test", active: true, is_owner: false });
  const used = (await db.query<{ used_username: string; used_at: Date | null }>(`select used_username, used_at from admin_invites where token_hash = '${h("b")}'`)).rows[0];
  assert.equal(used.used_username, "sam");
  assert.ok(used.used_at);
  // Used: the second submit gets the same answer as any dead invite, and no account
  assert.equal((await redeem("b", "sam2")).status, "invalid");

  await invite("c", ", revoked_at", ", now()");
  await invite("d", ", created_at, expires_at", ", now() - interval '8 days', now() - interval '1 second'");
  // 3: the creator switched off, or gone
  const helper = await idOf(db, "helper");
  await invite("7", "", "", helper);
  await db.exec(`update admin_users set active = false where id = '${helper}'`);
  await invite("8", "", "", null);
  for (const c of ["c", "d", "e", "7", "8"]) assert.equal((await redeem(c, `name${c}`)).status, "invalid", c);
  const count = (await db.query<{ n: number }>("select count(*)::int n from admin_users")).rows[0].n;
  assert.equal(count, 3, "gswizz, helper and sam only");

  // A name taken between the check and the insert: nothing is kept and the invite stays open
  await db.exec(`
    create function public.racer() returns trigger language plpgsql as $f$
    begin
      if new.username = 'racer' and pg_trigger_depth() = 1 then
        insert into public.admin_users (username, password_hash) values ('racer', '${HASH}');
      end if;
      return new;
    end $f$;
    create trigger racer before insert on public.admin_users for each row execute function public.racer();
  `);
  await invite("f");
  assert.equal((await redeem("f", "racer")).status, "username_taken");
  assert.ok(await isOpen("f"));
  assert.equal((await db.query<{ n: number }>("select count(*)::int n from admin_users where username = 'racer'")).rows[0].n, 0);
});

test("migration: set_admin_user_active: owners only, never yourself, never an owner, never the last active admin", skip, async () => {
  const db = await migratedDb();
  const owner = await idOf(db, "gswizz");
  const helper = await idOf(db, "helper");
  const add = async (u: string) => (await db.query<{ id: string }>(`insert into admin_users (username, password_hash) values ('${u}', '${HASH}') returning id`)).rows[0].id;
  const bravo = await add("bravo");
  const set = async (target: string, active: boolean, by: string) =>
    (await db.query<{ r: string }>("select public.set_admin_user_active($1, $2, $3) r", [target, active, by])).rows[0].r;
  const activeCount = async () => (await db.query<{ n: number }>("select count(*)::int n from admin_users where active")).rows[0].n;
  await db.exec(`insert into admin_invites (token_hash, created_by) values ('${h("1")}', '${bravo}'), ('${h("2")}', '${helper}')`);

  // Not an owner: refused, whatever the target
  assert.equal(await set(bravo, false, helper), "not_owner");
  assert.equal(await set(owner, false, helper), "not_owner");
  assert.equal(await set(owner, false, owner), "self");
  assert.equal(await set("00000000-0000-4000-8000-00000000ffff", false, owner), "not_found");
  assert.equal(await set(bravo, false, owner), "ok");
  // Bravo's open invite went with them; helper's stays
  const inv = (await db.query<{ token_hash: string; revoked_by: string | null }>("select token_hash, revoked_by from admin_invites order by token_hash")).rows;
  assert.deepEqual(inv.map((i) => [i.token_hash[0], i.revoked_by]), [["1", owner], ["2", null]]);
  // A switched-off login can't do anything
  await db.exec(`update admin_users set is_owner = true where id = '${bravo}'`);
  assert.equal(await set(owner, false, bravo), "not_allowed");
  assert.equal(await set(bravo, true, owner), "ok", "back on");
  // An owner is never switched off, even by another owner
  assert.equal(await set(owner, false, bravo), "owner");
  assert.equal(await set(bravo, false, owner), "owner");
  // The last active admin: only an owner may switch, never themselves, never an owner, so
  // the last-admin guard holds when the rest are off
  await db.exec(`update admin_users set is_owner = false where id = '${bravo}'`);
  assert.equal(await set(bravo, false, owner), "ok");
  assert.equal(await set(helper, false, owner), "ok");
  assert.equal(await activeCount(), 1);
  assert.equal(await set(owner, false, owner), "self");
  assert.equal(await activeCount(), 1);
});
