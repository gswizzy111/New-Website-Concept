-- Return shipping per tier bag (the owner, Nov 28 2026: "make it so it charges
-- customers for multiple shipping labels if they mix tiers and for preps and
-- retorations seperately").
--
-- Each tier is worked and shipped back in its own bag (tier_bags), so an order
-- whose cards span N tiers pays for N packages back (lib/return-shipping.ts):
-- the restoration checkout (app/api/checkout/route.ts) charges the trip back
-- once per tier, and cards added on a tier the order has no cards on yet pay
-- for one more (app/api/orders/[orderNumber]/add-cards, lib/add-cards-shipping.ts).
--
-- return_shipments_charged: how many packages back the customer has paid for,
-- so the per-bag return labels can show it. NULL means one, as every order
-- before this rule and every order on one tier: checkout only writes it past
-- one, and this site's Stripe webhook adds one for each paid add-cards that
-- opened a new tier bag (the old site's webhook leaves it alone, so until the
-- switch an add-cards package is recorded in its add_cards_pending event and
-- signed text only). Orders that paid no shipping (drop-offs, orders entered
-- by hand, older self-ship orders) keep NULL; read shipping_cents as well.
--
-- Additive and rerunnable: one nullable column, no default, no backfill, no
-- change for the old site (it never names the column). The code works before
-- this is applied: checkout retries the order insert without the column and
-- the count stays in the order's checkout_initiated event metadata
-- (return_shipments, return_trip_cents, return_tiers) and the Stripe metadata.

set lock_timeout = '5s';

alter table public.orders add column if not exists return_shipments_charged integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_return_shipments_charged_check') then
    alter table public.orders
      add constraint orders_return_shipments_charged_check check (return_shipments_charged is null or return_shipments_charged >= 1);
  end if;
end $$;

comment on column public.orders.return_shipments_charged is
  'Packages back the customer paid for (one per tier bag). NULL: one, as before per-tier return shipping.';
