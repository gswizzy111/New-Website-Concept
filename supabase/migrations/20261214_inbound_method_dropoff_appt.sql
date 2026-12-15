-- Drop-off appointment checkouts failed with ORDER_SAVE_FAILED (Dec 14 2026):
-- 20261212_dropoff_appointments.sql assumed orders.inbound_method had no CHECK
-- constraint, but orders_inbound_method_check (added Oct 21 2026 with
-- 'dropoff') only allowed buy_label, self_ship and dropoff, so every order
-- saved with 'dropoff_appt' was rejected. This widens it to 'dropoff_appt'.
-- Additive and rerunnable.

alter table public.orders drop constraint if exists orders_inbound_method_check;
alter table public.orders add constraint orders_inbound_method_check
  check (inbound_method = any (array['buy_label'::text, 'self_ship'::text, 'dropoff'::text, 'dropoff_appt'::text]));
