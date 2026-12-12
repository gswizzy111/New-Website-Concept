-- Drop-off appointments (owner, Dec 12 2026): a third way to get cards to us,
-- next to "Buy a label" and "Ship them myself". The customer requests a
-- 15-minute slot (every day, 11:00 AM to 2:45 PM start times, New York) in
-- Ridgewood, NJ; an admin approves or declines it. Spec: docs/dropoff/SPEC.md.
-- Rules: lib/dropoff/booking.ts and lib/dropoff/availability.ts.
--
-- One active appointment per slot (requested = held, or approved), enforced
-- by a partial unique index, so two customers can never book the same time.
-- Online-pay requests whose order is still unpaid after the checkout hour
-- (+5 minutes) are set to 'expired' by the site, which frees the slot.
--
-- Prep orders live in public.orders (service_type 'prep'), so prep_order_id
-- references public.orders too. The site sets order_id for every kind (and
-- prep_order_id as well for prep), so joins can always use order_id.
--
-- Orders booked this way store orders.inbound_method = 'dropoff_appt' (the
-- existing 'dropoff' value means cards already in hand and is unchanged).
-- inbound_method has no CHECK constraint, so nothing to widen here.
--
-- Additive and rerunnable. RLS on with no policies and no grants to anon or
-- authenticated: only the service role (the site's server) can use it. The
-- old site never reads it.

create table if not exists public.dropoff_appointments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  -- Prep orders are rows in public.orders as well
  prep_order_id uuid references public.orders(id) on delete set null,
  kind text not null check (kind in ('restoration', 'prep')),
  -- Exact 15-minute boundary, 11:00-14:45 New York (checked by the site)
  slot_start timestamptz not null,
  status text not null default 'requested'
    check (status in ('requested', 'approved', 'declined', 'cancelled', 'expired')),
  payment text not null check (payment in ('online', 'cash')),
  customer_name text not null,
  customer_email text not null,
  customer_phone text,
  sms_consent boolean not null default false,
  -- Cash form: [{name, set, year, value_cents, notes}]
  cards jsonb not null default '[]',
  customer_note text,
  admin_note text,
  decided_at timestamptz,
  decided_by text,
  reminder_sent_at timestamptz,
  approval_sent_at timestamptz,
  reschedule_token_hash text,
  created_at timestamptz not null default now()
);

-- A slot always starts on a whole 15 minutes (time zone independent)
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.dropoff_appointments'::regclass
       and conname = 'dropoff_appointments_slot_quarter_hour'
  ) then
    alter table public.dropoff_appointments
      add constraint dropoff_appointments_slot_quarter_hour
      check (mod(extract(epoch from slot_start)::bigint, 900) = 0);
  end if;
end $$;

-- No double bookings: one held or approved appointment per slot start
create unique index if not exists dropoff_one_active_per_slot
  on public.dropoff_appointments (slot_start)
  where status in ('requested', 'approved');

create index if not exists dropoff_appointments_status_slot_idx
  on public.dropoff_appointments (status, slot_start);
create index if not exists dropoff_appointments_order_idx
  on public.dropoff_appointments (order_id);
create index if not exists dropoff_appointments_prep_order_idx
  on public.dropoff_appointments (prep_order_id);
create unique index if not exists dropoff_appointments_reschedule_token_idx
  on public.dropoff_appointments (reschedule_token_hash)
  where reschedule_token_hash is not null;

alter table public.dropoff_appointments enable row level security;
revoke all on table public.dropoff_appointments from anon, authenticated;
