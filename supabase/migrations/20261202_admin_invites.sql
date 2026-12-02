-- Admin invites: a full admin makes a one-time link (/admin/invite/<token>)
-- that lets someone set up their own admin login (admin_users). The owner,
-- Dec 2 2026: "make it so as an admin I can send a link for other admins to be
-- inivted to settup an account".
--
-- The link holds 32 random bytes (base64url); this table keeps only their
-- SHA-256 (token_hash), like admin_password_resets. A link lasts 7 days and
-- works once, and only while the admin who made it is still active.
-- lib/admin-invites.ts makes, lists and revokes invites; the invite page
-- (app/admin/invite/[token]) redeems one with redeem_admin_invite() below,
-- which claims the invite and creates the login in one transaction, so two
-- tabs (or two people) can't both use it.
--
-- Owners (admin_users.is_owner, set here for 'gswizz') are the only admins
-- who can switch logins off or on, and an owner's login can't be switched off
-- from the site. Switching goes through set_admin_user_active(): owners only,
-- never yourself, never an owner, never the last active admin, and the open
-- invites of a login switched off are revoked with it.
--
-- Additive and rerunnable. RLS on with no policies and no grants to anon or
-- authenticated: only the service role (the site's server) can use any of it.
-- Shared database: the old site never reads admin_invites, and is_owner has a
-- default, so its admin_users inserts and selects are unaffected.

-- ── Owners ──────────────────────────────────────────────────────────────────
alter table public.admin_users add column if not exists is_owner boolean not null default false;
update public.admin_users set is_owner = true where username = 'gswizz' and not is_owner;

-- ── Invites ─────────────────────────────────────────────────────────────────
create table if not exists public.admin_invites (
  id uuid primary key default gen_random_uuid(),
  -- SHA-256 (hex) of the link's token; never the token itself
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  -- Optional, for the admins' own reference ("Sam, weekend help")
  note text check (note is null or char_length(note) <= 200),
  -- Optional: where the link was emailed, and the recovery email it suggests
  email text check (email is null or (email = lower(email) and char_length(email) <= 320)),
  created_by uuid references public.admin_users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  used_at timestamptz,
  -- The admin_users username the invite became
  used_username text,
  revoked_at timestamptz,
  revoked_by uuid references public.admin_users(id) on delete set null,
  constraint admin_invites_expiry check (expires_at > created_at),
  constraint admin_invites_used_together check ((used_at is null) = (used_username is null)),
  constraint admin_invites_used_or_revoked check (used_at is null or revoked_at is null)
);

-- Columns added after the first version (none yet): add them here with
-- "add column if not exists" so a rerun brings an older table up to date.

create index if not exists admin_invites_created_at_idx on public.admin_invites (created_at desc);
create index if not exists admin_invites_open_by_creator_idx
  on public.admin_invites (created_by)
  where used_at is null and revoked_at is null;

alter table public.admin_invites enable row level security;
revoke all on table public.admin_invites from anon, authenticated;

-- ── Redeem an invite ────────────────────────────────────────────────────────
-- Claims the invite (unused, unrevoked, unexpired, made by an admin who is
-- still active: locked FOR UPDATE, so a second redeem of the same invite
-- waits, then finds it used) and creates the admin login in the same
-- transaction. Nothing is claimed unless the login is created. Answers
-- {status}: 'ok' (with admin_user_id, username and invited_by, the creator's
-- username), 'invalid' (no such invite, or used, revoked, expired or its
-- creator switched off: one answer for all), 'bad_input', 'username_taken' or
-- 'email_taken'.
create or replace function public.redeem_admin_invite(
  p_token_hash text,
  p_username text,
  p_password_hash text,
  p_email text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_invite_id uuid;
  v_creator text;
  v_user_id uuid;
  v_constraint text;
begin
  select i.id into v_invite_id
    from public.admin_invites i
   where i.token_hash = p_token_hash
     and i.used_at is null
     and i.revoked_at is null
     and i.expires_at > now()
     and exists (select 1 from public.admin_users c where c.id = i.created_by and c.active)
   for update;
  if v_invite_id is null then
    return jsonb_build_object('status', 'invalid');
  end if;
  select c.username into v_creator
    from public.admin_invites i join public.admin_users c on c.id = i.created_by
   where i.id = v_invite_id;

  -- The same rules as lib/admin-invite-rules.ts (usernameProblem) and a
  -- PBKDF2 "salt:hash" from lib/crypto.ts
  if p_username is null or p_username !~ '^[a-z0-9_.-]{3,32}$'
     or p_password_hash is null or p_password_hash !~ '^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'
     or (p_email is not null and (p_email <> lower(p_email) or char_length(p_email) > 320 or position('@' in p_email) = 0)) then
    return jsonb_build_object('status', 'bad_input');
  end if;

  if exists (select 1 from public.admin_users u where u.username = p_username) then
    return jsonb_build_object('status', 'username_taken');
  end if;
  if p_email is not null and exists (select 1 from public.admin_users u where u.email = p_email) then
    return jsonb_build_object('status', 'email_taken');
  end if;

  begin
    insert into public.admin_users (username, password_hash, email, active)
    values (p_username, p_password_hash, p_email, true)
    returning id into v_user_id;
    update public.admin_invites
       set used_at = now(), used_username = p_username
     where id = v_invite_id;
  exception when unique_violation then
    -- Someone took the name or email a moment ago: nothing is kept (the
    -- invite stays unused)
    get stacked diagnostics v_constraint = constraint_name;
    return jsonb_build_object('status', case when v_constraint = 'admin_users_email_key' then 'email_taken' else 'username_taken' end);
  end;

  return jsonb_build_object('status', 'ok', 'admin_user_id', v_user_id, 'username', p_username, 'invited_by', v_creator);
end;
$$;

revoke all on function public.redeem_admin_invite(text, text, text, text) from public, anon, authenticated;
grant execute on function public.redeem_admin_invite(text, text, text, text) to service_role;

-- ── Switch an admin login on or off ─────────────────────────────────────────
-- p_by is the admin asking (the site has already checked their password).
-- Every active admin row is locked first, so two switches at once can't
-- leave nobody. Answers 'ok', 'not_allowed' (the asker isn't an active admin),
-- 'not_owner' (the asker isn't an owner), 'self', 'not_found', 'owner' (an
-- owner's login can't be switched off) or 'last_admin'. Switching off also
-- revokes the open invites that login made.
create or replace function public.set_admin_user_active(
  p_admin_user_id uuid,
  p_active boolean,
  p_by uuid
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_others integer;
  v_target_owner boolean;
begin
  perform 1 from public.admin_users u where u.active for update;

  if p_by is null or not exists (select 1 from public.admin_users u where u.id = p_by and u.active) then
    return 'not_allowed';
  end if;
  if not exists (select 1 from public.admin_users u where u.id = p_by and u.active and u.is_owner) then
    return 'not_owner';
  end if;
  if p_admin_user_id = p_by then
    return 'self';
  end if;
  select u.is_owner into v_target_owner from public.admin_users u where u.id = p_admin_user_id;
  if not found then
    return 'not_found';
  end if;

  if p_active then
    update public.admin_users set active = true where id = p_admin_user_id;
    return 'ok';
  end if;

  if v_target_owner then
    return 'owner';
  end if;
  select count(*) into v_others from public.admin_users u where u.active and u.id <> p_admin_user_id;
  if v_others = 0 then
    return 'last_admin';
  end if;
  update public.admin_users set active = false where id = p_admin_user_id;
  update public.admin_invites
     set revoked_at = now(), revoked_by = p_by
   where created_by = p_admin_user_id and used_at is null and revoked_at is null;
  return 'ok';
end;
$$;

revoke all on function public.set_admin_user_active(uuid, boolean, uuid) from public, anon, authenticated;
grant execute on function public.set_admin_user_active(uuid, boolean, uuid) to service_role;
