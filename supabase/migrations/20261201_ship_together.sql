-- Ship tier bags together OR separately (the owner, Dec 1 2026: "I want there
-- to be an option to ship gold and silver orders or bronze and silver, etc...
-- together instead of only seperate. should be options for both").
--
-- 1. The customer's choice, at checkout (mixed-tier restoration orders, and
--    restoration + prep orders: anything that would pay for 2+ return
--    packages): orders.return_ship_mode
--      'separate'  each tier as soon as it's done: one package per tier bag,
--                  return shipping charged per tier (as before; the default)
--      'together'  everything in one package when all of it is done: return
--                  shipping charged once (orders.return_shipments_charged = 1)
--    Written by checkout (app/api/checkout/route.ts), read by the shipping
--    engine (lib/intake/shipping/*: a 'together' order's finished bags wait
--    for the others, then ship as one package). Every other order, and every
--    order the old site (thecarddoc1.com, repo card-restoration) writes, is
--    'separate' by the default: the old site never names the column.
--
-- 2. Several bags in one package (staff, whatever the customer chose: "Ship
--    together with: [x] CD-2549-S [x] CD-2549-B"): ONE Shippo label covers
--    the bags, and each bag still has its own bag_shipments row (so the
--    one-live-per-bag index, the ship checks, Mark shipped, the delivered
--    sync and every page that asks "has this bag shipped?" work as before).
--    The rows of one package share package_id, which is the id of the row
--    that bought the label (the "lead": it holds cost_cents and
--    insurance_cents; the others carry the same label, tracking and status
--    with no cost, so a label is never counted twice). A bag shipped alone
--    keeps package_id null, exactly as before.
--
--    Claim before buying, as 20261125_bag_shipments.sql: every row of the
--    package is inserted 'claimed' in ONE statement before Shippo is called,
--    so a bag that already has a live label (or another tap's claim) fails
--    the whole insert on bag_shipments_one_live_per_bag and nothing is
--    bought; two taps buy one label. The order page's whole-order label and
--    the bag labels still check each other after their own claim.
--
--    Compatibility with the old site: unchanged. The order's FIRST label
--    (a package's lead row when it is first) is still written to
--    orders.return_label_url / outbound_*, and orders.tracking_number and
--    the status follow when every bag has shipped.
--
-- Additive and rerunnable ("if not exists", "drop ... if exists", "create or
-- replace"). RLS on bag_shipments is unchanged (service role only). The new
-- trigger function sets its own search_path. The code works before this is
-- applied: every order reads as 'separate' (checkout retries without the
-- column) and combining bags is refused with a plain message; nothing else
-- changes. NOT applied by agents: apply it before deploying the code.

set lock_timeout = '5s';

-- 1. The customer's choice
alter table public.orders add column if not exists return_ship_mode text not null default 'separate';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_return_ship_mode_check') then
    alter table public.orders
      add constraint orders_return_ship_mode_check check (return_ship_mode in ('separate', 'together'));
  end if;
end $$;

comment on column public.orders.return_ship_mode is
  'How the cards go back (customer''s choice at checkout): separate = each tier bag as soon as it''s done (one package per tier), together = everything in one package when all of it is done (return shipping charged once). Staff may still combine or split bags.';

-- 2. Several bags in one package
alter table public.bag_shipments add column if not exists package_id uuid;

-- A package is bags' rows (the whole order's label rows never have one)
alter table public.bag_shipments drop constraint if exists bag_shipments_package_shape;
alter table public.bag_shipments add constraint bag_shipments_package_shape
  check (package_id is null or bag_id is not null);

create index if not exists bag_shipments_package_idx
  on public.bag_shipments (package_id) where package_id is not null;

-- Every row of one package belongs to one order (its own trigger, so rerunning
-- 20261125_bag_shipments.sql never drops this check)
create or replace function public.bag_shipments_package_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.package_id is not null
     and (tg_op = 'INSERT' or new.package_id is distinct from old.package_id or new.order_id is distinct from old.order_id) then
    if exists (
      select 1 from public.bag_shipments s
      where s.package_id = new.package_id and s.id <> new.id and s.order_id <> new.order_id
    ) then
      raise exception 'package % has bags of another order than %', new.package_id, new.order_id using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists bag_shipments_package_guard on public.bag_shipments;
create trigger bag_shipments_package_guard before insert or update on public.bag_shipments
  for each row execute function public.bag_shipments_package_guard();

comment on column public.bag_shipments.package_id is
  'Bags shipped together in one package (one label): every row of the package has the id of the row that bought the label (it holds the cost). Null: the bag shipped in its own package.';

-- ── Rollback (run by hand only if this has to be undone) ─────────────────────
--   drop trigger if exists bag_shipments_package_guard on public.bag_shipments;
--   drop function if exists public.bag_shipments_package_guard();
--   drop index if exists public.bag_shipments_package_idx;
--   alter table public.bag_shipments drop constraint if exists bag_shipments_package_shape;
--   alter table public.bag_shipments drop column if exists package_id;
--   alter table public.orders drop constraint if exists orders_return_ship_mode_check;
--   alter table public.orders drop column if exists return_ship_mode;
