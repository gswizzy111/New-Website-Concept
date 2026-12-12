-- Add a past order to an account (lib/order-account-links.ts). A signed-in
-- customer can see an order placed under another email (or before they had
-- an account) once they prove they control that email: we send a 6-digit
-- code to the order's email and they type it back.
--
-- order_account_links: one row per (account, order) the customer added.
-- order_link_requests: one row per code sent. Only the code's SHA-256 is
-- stored (salted with the request id); a request dies after 5 wrong tries,
-- 15 minutes, or its first successful use.
--
-- Access rule everywhere in the account area: the order's email equals the
-- account's confirmed email, OR a row here links the order to the account.
--
-- Additive and rerunnable. RLS on with no policies and no grants to anon or
-- authenticated: only the service role (the site's server) can use them. The
-- old site never reads them.

create table if not exists public.order_account_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  linked_at timestamptz not null default now(),
  linked_via text not null default 'email_code' check (linked_via in ('email_code')),
  unique (user_id, order_id)
);

create index if not exists order_account_links_order_idx
  on public.order_account_links (order_id);

create table if not exists public.order_link_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  code_hash text not null,
  sent_to_email text not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists order_link_requests_user_idx
  on public.order_link_requests (user_id, created_at desc);

alter table public.order_account_links enable row level security;
revoke all on table public.order_account_links from anon, authenticated;
alter table public.order_link_requests enable row level security;
revoke all on table public.order_link_requests from anon, authenticated;

-- Counts one try at a code, atomically: only an open request (unused,
-- unexpired, under 5 tries) of this user gets a try, so requests sent at the
-- same moment can never get more than 5 between them. Returns the request
-- after the try, or nothing when it is dead or not theirs.
create or replace function public.order_link_try(p_request uuid, p_user uuid)
returns table (order_id uuid, code_hash text, sent_to_email text, attempts int)
language sql
security invoker
set search_path = public, pg_temp
as $$
  update public.order_link_requests r
     set attempts = r.attempts + 1
   where r.id = p_request
     and r.user_id = p_user
     and r.used_at is null
     and r.expires_at > now()
     and r.attempts < 5
  returning r.order_id, r.code_hash, r.sent_to_email, r.attempts;
$$;

revoke all on function public.order_link_try(uuid, uuid) from public, anon, authenticated;
grant execute on function public.order_link_try(uuid, uuid) to service_role;
