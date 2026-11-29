-- The shipping part of a refund (the owner, Nov 29 2026: "Make it so we can
-- refund minus shipping and handling").
--
-- refunds.shipping_cents: how much of the refund gave back shipping and
-- handling (postage, packages back, the signature confirmation fee, shipping
-- insurance). The order page's "Refund or cancel" panel stamps it on each
-- Stripe refund (metadata.shipping_cents, lib/refunds.ts) and the ledger saves
-- it from there (lib/refund-ledger.ts), so a refund recorded later by the sync
-- gets it too:
--   - "Refund minus shipping & handling": 0 (or the insurance, when it is
--     given back too);
--   - a card's refund: 0;
--   - a full refund: the shipping and handling not given back yet;
--   - a custom amount: its share of the shipping and handling left.
-- NULL: not known (a refund made in the Stripe Dashboard, kit orders, every
-- refund before this). The Tax and Sales Statement reports
-- (lib/sales-report.ts) then split the refund across the order's parts in
-- proportion, as they always have; with a known part they book that part as
-- shipping and split only the rest across the subtotal and the tax.
--
-- Additive and rerunnable: one nullable column, no default, no backfill. The
-- code works before this is applied: ledger writes retry without the column
-- and the reports read refunds without it (every part then NULL).

set lock_timeout = '5s';

alter table public.refunds add column if not exists shipping_cents integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'refunds_shipping_cents_check') then
    alter table public.refunds
      add constraint refunds_shipping_cents_check
      check (shipping_cents is null or (shipping_cents >= 0 and shipping_cents <= amount_cents));
  end if;
end $$;

comment on column public.refunds.shipping_cents is
  'Shipping and handling inside this refund (0: none, e.g. a refund minus shipping & handling or a card refund). NULL: not known; reports split it in proportion.';
