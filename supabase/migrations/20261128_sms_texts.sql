-- Text messages through Telnyx (lib/sms/*, docs/sms.md): automatic order
-- update texts for every order with a US phone (order confirmed, cards
-- received, each restoration step, finished, shipped back; orders already in
-- the shop get a first "we now text" intro), the restoration waitlist texts
-- (opt-in: signup confirmation, "we're open"), STOP / START / HELP, delivery
-- status and customer replies.
--
-- 1. sms_consents     append-only: who agreed to texts, the exact wording
--                     they saw (consent_text + consent_version), for which
--                     order or waitlist signup. A trigger refuses UPDATE and
--                     DELETE (one exception: deleting an order nulls its
--                     order_id through the foreign key).
-- 2. sms_opt_events   append-only: STOP / START per phone. The latest event
--                     is the current state; sms_opted_out(phone) reads it.
-- 3. sms_messages     outbox and log of every text: queued by the orders
--                     trigger below (order texts) or written by the site
--                     (replies, waitlist). Unique (order_id, kind) for the
--                     four order texts, and (order_id, step, round) for step
--                     texts, so an order text is never queued or sent twice.
-- 4. sms_inbound      texts customers send us (Telnyx webhook).
-- 5. orders trigger   the order turning paid queues the 'confirmed' text;
--                     status changes into received / completed /
--                     shipped_back queue that order's text; only when the
--                     order has a consent. Never for cancelled or refunded
--                     orders. It can never make an order update fail (the
--                     old site, thecarddoc1.com, shares this table): any
--                     error only raises a warning.
--    sms_consents trigger: a consent saved after that moment queues the
--                     same text (an order already 'received', as admin
--                     drop-off orders are created, gets its received text;
--                     one already paid gets 'confirmed'); an existing order's
--                     record ('existing_order') queues only the intro text;
--                     a waitlist consent queues the waitlist confirmation
--                     (one per phone per 24 hours).
--    order_events trigger: the first time any card of an in-shop order
--                     enters a restoration step in a round (a 'stage_update'
--                     event, from either site) queues that step's text, in
--                     whatever order the steps happen.
-- 6. claim_sms_messages(p_limit): the send job (/api/cron/sms-send) takes
--    due texts atomically (FOR UPDATE SKIP LOCKED): order texts, waitlist
--    confirmations, and waitlist texts that were held for texting hours.
--
-- Additive and rerunnable: "if not exists", "create or replace" and
-- "drop trigger if exists" throughout. RLS on with no policies: server-side
-- only (service role). Every function sets its own search_path. The site
-- works without this migration (texts just stay off); run it on production
-- before turning texts on.

-- ── 1. Consents (append-only) ───────────────────────────────────────────────
create table if not exists sms_consents (
  id uuid primary key default gen_random_uuid(),
  phone_e164 text not null check (phone_e164 ~ '^\+1[2-9][0-9]{9}$'),
  phone_raw text,
  email text,
  order_id uuid references orders(id) on delete set null,
  -- The restoration_waitlist row (uuid). No foreign key, so the waitlist can
  -- still be cleaned up; the consent stays.
  waitlist_id uuid,
  source text not null,          -- check below: sms_consents_source_check
  consent_text text not null check (btrim(consent_text) <> ''),
  consent_version text not null,
  created_at timestamptz not null default now()
);
-- (Re)made on every run, so a rerun after a new source updates it.
-- 'existing_order': an order already in the shop when texts started (its
-- phone given with the order; the intro text says how to stop)
alter table sms_consents drop constraint if exists sms_consents_source_check;
alter table sms_consents add constraint sms_consents_source_check check (source in
  ('restoration_checkout', 'prep_checkout', 'show_dropoff', 'manual_order', 'existing_order', 'waitlist'));
create index if not exists sms_consents_order_idx on sms_consents (order_id, created_at desc) where order_id is not null;
create index if not exists sms_consents_phone_idx on sms_consents (phone_e164, created_at desc);
alter table sms_consents enable row level security;
revoke all on table sms_consents from anon, authenticated;

-- ── 2. Opt-out / opt-in events (append-only) ────────────────────────────────
create table if not exists sms_opt_events (
  id uuid primary key default gen_random_uuid(),
  phone_e164 text not null,
  event text not null check (event in ('opt_out', 'opt_in')),
  keyword text,
  source text not null check (source in ('keyword', 'carrier', 'admin')),
  created_at timestamptz not null default now()
);
create index if not exists sms_opt_events_phone_idx on sms_opt_events (phone_e164, created_at desc);
create index if not exists sms_opt_events_created_idx on sms_opt_events (created_at desc);
alter table sms_opt_events enable row level security;
revoke all on table sms_opt_events from anon, authenticated;

-- Refuses every UPDATE and DELETE on the two append-only tables, except the
-- foreign key's own "set null" when an order is deleted (only order_id
-- changes, from a value to null), so deleting an order keeps working.
create or replace function public.sms_append_only()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  -- Nested: PL/pgSQL doesn't short-circuit, and sms_opt_events has no order_id.
  -- pg_trigger_depth() > 1: inside the foreign key's own action, not a direct update
  if tg_op = 'UPDATE' and tg_table_name = 'sms_consents' and pg_trigger_depth() > 1 then
    if (to_jsonb(old) ->> 'order_id') is not null
       and (to_jsonb(new) ->> 'order_id') is null
       and (to_jsonb(new) - 'order_id') = (to_jsonb(old) - 'order_id') then
      return new;
    end if;
  end if;
  raise exception '% rows are permanent and cannot be %d', tg_table_name, lower(tg_op)
    using errcode = 'check_violation';
end $function$;

drop trigger if exists sms_consents_append_only on sms_consents;
create trigger sms_consents_append_only before update or delete on sms_consents
  for each row execute function public.sms_append_only();
drop trigger if exists sms_opt_events_append_only on sms_opt_events;
create trigger sms_opt_events_append_only before update or delete on sms_opt_events
  for each row execute function public.sms_append_only();

-- True when the phone's latest event is an opt-out (no events: false).
create or replace function public.sms_opted_out(p_phone text)
returns boolean
language sql
stable
set search_path to 'public'
as $function$
  select coalesce((
    select e.event = 'opt_out'
      from sms_opt_events e
     where e.phone_e164 = p_phone
     order by e.created_at desc, e.id desc
     limit 1
  ), false);
$function$;
revoke execute on function public.sms_opted_out(text) from public, anon, authenticated;
grant execute on function public.sms_opted_out(text) to service_role;

-- ── 3. Outbox and log ───────────────────────────────────────────────────────
create table if not exists sms_messages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references orders(id) on delete set null,
  kind text not null,            -- check below: sms_messages_kind_check
  to_phone text not null,
  body text,                     -- the exact text, filled when it is sent
  status text not null default 'queued' check (status in
    ('queued', 'sending', 'sent', 'delivered', 'failed', 'unknown', 'skipped', 'expired')),
  skip_reason text,
  send_after timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  attempts int not null default 0,
  telnyx_message_id text unique,
  error text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Step texts ('progress'): the restoration step (lib/restoration-stages.ts
-- STAGES), the card's round, and the order_events row that started it
alter table sms_messages add column if not exists step text;
alter table sms_messages add column if not exists round int;
alter table sms_messages add column if not exists event_id uuid;
-- Kinds and the one-per-order rules are (re)made on every run, so a rerun
-- after a new kind updates them
alter table sms_messages drop constraint if exists sms_messages_kind_check;
alter table sms_messages add constraint sms_messages_kind_check check (kind in
  ('intro', 'confirmed', 'received', 'progress', 'completed', 'shipped', 'waitlist_confirm', 'waitlist_open', 'reply', 'dropoff'));
-- One of each order text per order, ever
drop index if exists sms_messages_order_kind_key;
create unique index if not exists sms_messages_order_kind_key on sms_messages (order_id, kind)
  where order_id is not null and kind in ('intro', 'confirmed', 'received', 'completed', 'shipped');
-- One text per step per round per order, whichever card got there first
drop index if exists sms_messages_progress_key;
create unique index if not exists sms_messages_progress_key on sms_messages (order_id, step, round)
  where order_id is not null and kind = 'progress';
create index if not exists sms_messages_due_idx on sms_messages (send_after) where status = 'queued';
create index if not exists sms_messages_sending_idx on sms_messages (claimed_at) where status = 'sending';
create index if not exists sms_messages_created_idx on sms_messages (created_at desc);
create index if not exists sms_messages_order_idx on sms_messages (order_id, created_at desc) where order_id is not null;
create index if not exists sms_messages_phone_idx on sms_messages (to_phone, created_at desc);
alter table sms_messages enable row level security;
revoke all on table sms_messages from anon, authenticated;

create or replace function public.sms_messages_touch()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  new.updated_at := now();
  return new;
end $function$;
drop trigger if exists sms_messages_updated_at on sms_messages;
create trigger sms_messages_updated_at before update on sms_messages
  for each row execute function public.sms_messages_touch();

-- ── 4. Texts customers send us ──────────────────────────────────────────────
create table if not exists sms_inbound (
  id uuid primary key default gen_random_uuid(),
  from_phone text not null,
  to_phone text,
  body text,
  telnyx_message_id text unique,
  keyword text,                  -- 'opt_out' | 'opt_in' | 'help' when the text was one
  order_id uuid references orders(id) on delete set null,   -- best match: latest consenting order
  forwarded_at timestamptz,      -- emailed to the shop
  handled_at timestamptz,        -- answered or dismissed in admin
  created_at timestamptz not null default now()
);
create index if not exists sms_inbound_created_idx on sms_inbound (created_at desc);
create index if not exists sms_inbound_from_idx on sms_inbound (from_phone, created_at desc);
alter table sms_inbound enable row level security;
revoke all on table sms_inbound from anon, authenticated;

-- ── 5. Queue texts when an order or a consent changes ──────────────────────
-- The order turning paid -> 'confirmed' (only while its cards haven't
-- arrived: awaiting payment / cards); status into received -> 'received',
-- completed -> 'completed', shipped_back -> 'shipped' (lib/order-status.ts,
-- orders_status_check). Only for orders with a consent; the phone is the
-- latest consent's. The shipped text waits two minutes so a tracking number
-- saved just after the status is in it. The send job re-checks consent,
-- opt-out, cancellation, refunds, the status and quiet hours before anything
-- goes out. Security definer so the insert works whoever updates the order
-- (the old site too); any error only warns.
create or replace function public.queue_order_sms()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_kinds text[] := '{}';
  v_kind text;
  v_phone text;
begin
  begin
    if coalesce(new.payment_status, '') = 'refunded' or new.status = 'cancelled' then
      return null;
    end if;
    if new.payment_status = 'paid' and old.payment_status is distinct from 'paid'
       and new.status in ('awaiting_payment', 'awaiting_cards') then
      v_kinds := v_kinds || 'confirmed'::text;
    end if;
    if new.status is distinct from old.status then
      v_kind := case new.status
        when 'received' then 'received'
        when 'completed' then 'completed'
        when 'shipped_back' then 'shipped'
        else null
      end;
      if v_kind is not null then
        v_kinds := v_kinds || v_kind;
      end if;
    end if;
    if cardinality(v_kinds) = 0 then
      return null;
    end if;

    select c.phone_e164 into v_phone
      from sms_consents c
     where c.order_id = new.id
     order by c.created_at desc, c.id desc
     limit 1;
    if v_phone is null then
      return null;
    end if;

    foreach v_kind in array v_kinds loop
      insert into sms_messages (order_id, kind, to_phone, send_after, created_by)
      values (new.id, v_kind, v_phone,
              now() + case when v_kind = 'shipped' then interval '2 minutes' else interval '0' end,
              'status_change')
      on conflict do nothing;
    end loop;
  exception when others then
    raise warning 'queue_order_sms: order % text not queued: %', new.id, sqlerrm;
  end;
  return null;
end $function$;
revoke execute on function public.queue_order_sms() from public, anon, authenticated;

drop trigger if exists orders_queue_sms on public.orders;
create trigger orders_queue_sms
  after update of status, payment_status on public.orders
  for each row
  when ((new.status in ('received', 'completed', 'shipped_back') and new.status is distinct from old.status)
     or (new.payment_status = 'paid' and new.payment_status is distinct from old.payment_status))
  execute function public.queue_order_sms();

-- A consent saved after the order's moment (checkout routes save it right
-- after the order row; admin manual / drop-off orders are created already
-- 'received') queues the text that moment would have:
--   order exactly 'received'                        -> 'received' only (a
--     walk-in never gets two texts at once)
--   order paid, cards not here yet                  -> 'confirmed'
--   an existing order ('existing_order', Admin > Texts) -> 'intro' only,
--     never the catch-up texts above (it was in the shop before texts)
--   a waitlist consent                              -> 'waitlist_confirm'
--     to that phone, unless one was queued for it in the last 24 hours.
-- Never for cancelled or refunded orders. The send job's own checks (and
-- its 24-hour expiry) still apply. Any error only warns: a consent is always
-- saved.
create or replace function public.queue_order_sms_on_consent()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_payment text;
begin
  begin
    if new.order_id is not null then
      select o.status, o.payment_status into v_status, v_payment
        from orders o
       where o.id = new.order_id;
      if v_status is null or v_status = 'cancelled' or coalesce(v_payment, '') = 'refunded' then
        return null;
      end if;
      if new.source = 'existing_order' then
        insert into sms_messages (order_id, kind, to_phone, created_by)
        values (new.order_id, 'intro', new.phone_e164, 'existing_order')
        on conflict do nothing;
      elsif v_status = 'received' then
        insert into sms_messages (order_id, kind, to_phone, created_by)
        values (new.order_id, 'received', new.phone_e164, 'consent')
        on conflict do nothing;
      elsif v_payment = 'paid' and v_status in ('awaiting_payment', 'awaiting_cards') then
        insert into sms_messages (order_id, kind, to_phone, created_by)
        values (new.order_id, 'confirmed', new.phone_e164, 'consent')
        on conflict do nothing;
      end if;
    elsif new.source = 'waitlist' then
      -- One at a time per phone, so two signups at once queue one text
      perform pg_advisory_xact_lock(hashtext('sms_waitlist_confirm:' || new.phone_e164));
      if not exists (
        select 1 from sms_messages m
         where m.kind = 'waitlist_confirm'
           and m.to_phone = new.phone_e164
           and m.created_at > now() - interval '24 hours'
      ) then
        insert into sms_messages (kind, to_phone, created_by)
        values ('waitlist_confirm', new.phone_e164, 'consent');
      end if;
    end if;
  exception when others then
    raise warning 'queue_order_sms_on_consent: consent % text not queued: %', new.id, sqlerrm;
  end;
  return null;
end $function$;
revoke execute on function public.queue_order_sms_on_consent() from public, anon, authenticated;

drop trigger if exists sms_consents_queue_received on sms_consents;
drop trigger if exists sms_consents_queue_text on sms_consents;
create trigger sms_consents_queue_text
  after insert on sms_consents
  for each row
  when (new.order_id is not null or new.source = 'waitlist')
  execute function public.queue_order_sms_on_consent();

-- Step texts. Staff put cards at any step in any order (lib/intake/stages.ts,
-- lib/intake/tracking/moves.ts and the old site's stage buttons all write
-- 'stage_update' order_events: metadata { card_id, stage, round }, or only
-- the old description "Stage: <stage> [card:<id>]", round 1). The first time
-- any card of the order enters a step in a round queues that step's text:
-- heat press then humidor is a heat press text then a humidor text; going
-- back to heat press in the same round is no new text; skipped steps are
-- never filled in. Only for one of the 8 steps, an order in the shop
-- (received / in progress, not refunded) and with a text consent. The send
-- job sends only the newest of an order's waiting step texts (no bursts)
-- and re-checks everything. Any error only warns: a stage is always saved.
create or replace function public.queue_progress_sms()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_stage text;
  v_round int;
  v_round_text text;
  v_status text;
  v_payment text;
  v_phone text;
begin
  begin
    if new.order_id is null then
      return null;
    end if;
    v_stage := nullif(btrim(coalesce(new.metadata ->> 'stage', '')), '');
    v_round_text := new.metadata ->> 'round';
    if v_stage is null then
      v_stage := (regexp_match(coalesce(new.description, ''), '^Stage: (.+?) \[card:(.+)\]$'))[1];
      v_round_text := null;
    end if;
    if v_stage is null or v_stage not in ('Ready for Slab Crack', 'Humidor', 'Humidity Press', 'Book',
                                          'Heat Press', 'Clamp Work', 'Book with Weights', 'Final Dry') then
      return null;
    end if;
    v_round := case when v_round_text ~ '^[0-9]{1,4}$' then greatest(v_round_text::int, 1) else 1 end;

    select o.status, o.payment_status into v_status, v_payment
      from orders o
     where o.id = new.order_id;
    if v_status is null or v_status not in ('received', 'in_progress') or coalesce(v_payment, '') = 'refunded' then
      return null;
    end if;

    select c.phone_e164 into v_phone
      from sms_consents c
     where c.order_id = new.order_id
     order by c.created_at desc, c.id desc
     limit 1;
    if v_phone is null then
      return null;
    end if;

    insert into sms_messages (order_id, kind, to_phone, step, round, event_id, created_by)
    values (new.order_id, 'progress', v_phone, v_stage, v_round, new.id, 'stage_update')
    on conflict do nothing;
  exception when others then
    raise warning 'queue_progress_sms: order % step text not queued: %', new.order_id, sqlerrm;
  end;
  return null;
end $function$;
revoke execute on function public.queue_progress_sms() from public, anon, authenticated;

drop trigger if exists order_events_queue_progress_sms on public.order_events;
create trigger order_events_queue_progress_sms
  after insert on public.order_events
  for each row
  when (new.event_type = 'stage_update')
  execute function public.queue_progress_sms();

-- ── 6. The send job's claim ─────────────────────────────────────────────────
-- Takes up to p_limit due texts (queued, send_after passed), oldest first,
-- marks them 'sending' (claimed_at now, attempts + 1) and returns them. Two
-- jobs at once never take the same row. Order texts, waitlist
-- confirmations, and waitlist texts sent outside texting hours (queued with
-- their text for the next opening). Replies are sent at once by the site and
-- never queued.
create or replace function public.claim_sms_messages(p_limit int)
returns setof sms_messages
language plpgsql
set search_path to 'public'
as $function$
begin
  return query
  update sms_messages m
     set status = 'sending',
         claimed_at = now(),
         attempts = m.attempts + 1
   where m.id in (
     select q.id
       from sms_messages q
      where q.status = 'queued'
        and q.send_after <= now()
        and q.kind in ('intro', 'confirmed', 'received', 'progress', 'completed', 'shipped', 'waitlist_confirm', 'waitlist_open')
      order by q.send_after, q.created_at
      limit greatest(1, least(coalesce(p_limit, 20), 100))
      for update skip locked
   )
  returning m.*;
end $function$;
revoke execute on function public.claim_sms_messages(int) from public, anon, authenticated;
grant execute on function public.claim_sms_messages(int) to service_role;
