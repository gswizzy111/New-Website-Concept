-- Pickup in Ridgewood, NJ as a return option (owner, Dec 13 2026).
-- Spec: docs/dropoff/SPEC.md ("Pickup as a return option").
--
-- At checkout (restoration and prep) the customer can pick "Pick up in
-- Ridgewood, NJ" ($0) instead of a return shipping rate, whatever the inbound
-- method. Such orders store orders.return_method = 'pickup' (null = shipped
-- back, as every order before). No return label is ever bought for them.
--
-- When the order becomes Completed the customer gets a one-time link
-- (/pickup/request?token=...; only its SHA-256 is stored in
-- orders.pickup_token_hash, cleared when used) to request a pickup time.
-- orders.pickup_ready_sent_at records that the "ready for pickup" message
-- went (claimed before sending, so it goes once).
--
-- Pickup times are rows in public.dropoff_appointments with kind 'pickup' and
-- payment 'none' (nothing to pay at a pickup; never expired as an unpaid
-- online hold). They share the drop-off slots: the partial unique index
-- dropoff_one_active_per_slot already allows one active appointment per slot.
--
-- Additive and rerunnable. The old site never reads these columns.

alter table public.orders add column if not exists return_method text;
alter table public.orders add column if not exists pickup_token_hash text;
alter table public.orders add column if not exists pickup_ready_sent_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.orders'::regclass
       and conname = 'orders_return_method_check'
  ) then
    alter table public.orders
      add constraint orders_return_method_check
      check (return_method is null or return_method in ('ship', 'pickup'));
  end if;
end $$;

create unique index if not exists orders_pickup_token_hash_idx
  on public.orders (pickup_token_hash)
  where pickup_token_hash is not null;

create index if not exists orders_return_method_pickup_idx
  on public.orders (status)
  where return_method = 'pickup';

-- dropoff_appointments: kind 'pickup' and payment 'none'. The inline checks
-- of 20261212_dropoff_appointments.sql are dropped whatever Postgres named
-- them, then added again (rerunnable).
do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.dropoff_appointments'::regclass
       and contype = 'c'
       and (pg_get_constraintdef(oid) ilike '%kind%' or pg_get_constraintdef(oid) ilike '%payment%')
       and conname not in ('dropoff_appointments_kind_allowed', 'dropoff_appointments_payment_allowed')
  loop
    execute format('alter table public.dropoff_appointments drop constraint %I', c.conname);
  end loop;

  if not exists (select 1 from pg_constraint where conrelid = 'public.dropoff_appointments'::regclass and conname = 'dropoff_appointments_kind_allowed') then
    alter table public.dropoff_appointments
      add constraint dropoff_appointments_kind_allowed check (kind in ('restoration', 'prep', 'pickup'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.dropoff_appointments'::regclass and conname = 'dropoff_appointments_payment_allowed') then
    alter table public.dropoff_appointments
      add constraint dropoff_appointments_payment_allowed check (payment in ('online', 'cash', 'none'));
  end if;
end $$;
