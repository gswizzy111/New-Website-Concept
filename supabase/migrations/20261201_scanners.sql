-- Scanners: each handheld scanner given to a login (owner, Dec 1 2026: "I
-- want to basicly assign each scanner to a user ... and then not be able to
-- switch around"; "okay each scanner now has a prefix to it. can I assign
-- them to users on the website").
--
-- The scanners are Eyoyo units paired to phones as Bluetooth keyboards; each
-- types its own prefix before every scan ("S2HTTPS://THECARDDOC1.COM/Q/…").
-- The Scanners page (/admin/receiving/scanners) registers them; the Scan page
-- takes the prefix off each scan and refuses a scanner that belongs to
-- another login or is switched off, and the tracking routes check it again
-- on the server (lib/intake/scanners-server.ts, lib/intake/tracking/moves.ts).
--
-- 1. scanners: name, prefix (unique in any case), the admin_users username
--    it belongs to (null: anyone), on/off, who added it, and the last scan
--    made with it (stamped by the server: last_scan_at / last_scan_by).
-- 2. card_moves.scanner_id: which scanner made each move (null: typed, a
--    tap with no scan, another page, or before this update). A plain uuid
--    with no foreign key: card_moves is insert-only (its trigger refuses
--    updates), so ON DELETE SET NULL would make a scanner with history
--    impossible to remove; a removed scanner's moves keep its id.
--
-- Additive and rerunnable. RLS on with no policies: only the service role
-- (the server) reads or writes it. No function is added. Until this is
-- applied the app works as before with scanner features off.

-- ── 1. Scanners ─────────────────────────────────────────────────────────────
create table if not exists public.scanners (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 40),
  prefix text not null check (char_length(prefix) between 1 and 30 and prefix = btrim(prefix)),
  assigned_username text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by text,
  last_scan_at timestamptz,
  last_scan_by text
);

-- A login's scanner follows its username (usernames are unique and lower case
-- in admin_users); removing the login frees the scanner for anyone.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'scanners_assigned_username_fkey') then
    alter table public.scanners
      add constraint scanners_assigned_username_fkey
      foreign key (assigned_username) references public.admin_users(username)
      on update cascade on delete set null;
  end if;
end $$;

-- Prefixes are matched in any case, so "s2" and "S2" are the same prefix
create unique index if not exists scanners_prefix_lower_key on public.scanners (lower(prefix));
create index if not exists scanners_assigned_username_idx on public.scanners (assigned_username);

alter table public.scanners enable row level security;
revoke all on public.scanners from anon, authenticated;

-- ── 2. Which scanner made each move ─────────────────────────────────────────
alter table public.card_moves add column if not exists scanner_id uuid;
create index if not exists card_moves_scanner_idx on public.card_moves (scanner_id, created_at desc) where scanner_id is not null;

-- PostgREST picks up the new table and column without a restart
notify pgrst, 'reload schema';

-- Undo (only if needed):
--   drop index if exists card_moves_scanner_idx;
--   alter table public.card_moves drop column if exists scanner_id;
--   drop table if exists public.scanners;
