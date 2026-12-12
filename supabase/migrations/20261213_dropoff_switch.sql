-- Drop-off "switch": a customer turns an existing shipped order (self_ship or
-- buy_label) into a drop-off appointment from their account
-- (POST /api/account/orders/[id]/dropoff, lib/dropoff/switch.ts).
-- switched_from keeps the order's inbound_method at the time of the request;
-- the order changes to 'dropoff_appt' only when an admin approves
-- (app/api/admin/dropoffs/[id]/approve). Additive and rerunnable.

alter table public.dropoff_appointments
  add column if not exists switched_from text;

-- One active switch request per order: a second, concurrent request is refused
-- when it marks itself as a switch (the route cancels it).
create unique index if not exists dropoff_one_active_switch_per_order
  on public.dropoff_appointments (order_id)
  where switched_from is not null
    and order_id is not null
    and status in ('requested', 'approved');
