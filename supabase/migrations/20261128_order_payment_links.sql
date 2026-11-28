-- Payment links for orders (Nov 28, 2026). The owner: "make it so I can send
-- the customer another payment link if canceled by mistake".
--
-- The admin sends a new Stripe Checkout link from the order page (Send payment
-- link, lib/payment-links.ts) for:
--   * an order refunded in full and cancelled (by mistake), or cancelled
--     before it was ever paid;
--   * an order still Awaiting Payment whose 60-minute Stripe checkout expired.
-- Each link is saved here before it is emailed. The Stripe webhook
-- (app/api/webhooks/stripe/route.ts, handleRepay) only acts on a paid session
-- whose row here names the same session, order and amount, once per session
-- (stripe_webhook_claims, 20261027_webhook.sql).
--
-- What a paid link does to the order:
--   * refunded order: payment_status 'paid', the status it had before it was
--     cancelled, and the payment added to orders.total_cents with a
--     customer-visible "payment_link_paid" order event ("Payment received —
--     $12.34 through a new payment link"), the way added cards and tier
--     upgrades are recorded, so later refunds split across it
--     (lib/order-payments.ts);
--   * unpaid order: the normal paid-checkout steps (payment_received event,
--     Awaiting Cards, gift card, prepaid label, confirmation email); its
--     payment is the order's own, so nothing below changes for it.
--
-- So the dashboard counts a refunded order's link payment as revenue on the
-- day it was paid, the two dashboard functions read "payment_link_paid" events
-- the way they read "cards_added" / "tier_upgraded" ones (the amount is the
-- first "$" in the description). Each is copied from its live text
-- (pg_get_functiondef on production, Nov 28 2026, identical to
-- 20261123_dropoff_revenue.sql) with only that event type added to the
-- addon list. No other change: replacing a function keeps its grants
-- (service_role) and the revoke below is the one already in force. Needs
-- 20261123_dropoff_revenue.sql (show_dropoffs) applied first.
--
-- The Tax, Sales Statement and P&L tables count the same way in
-- lib/sales-report.ts.
--
-- Additive and rerunnable: a new table (RLS on, no policies: only the service
-- role reads or writes it) and two "create or replace function". No existing
-- table, column, grant or data changes. Both sites share the database; the old
-- site never reads this table or these events.

-- ── One row per payment link ─────────────────────────────────────────────────
create table if not exists public.order_payment_links (
  id uuid primary key default gen_random_uuid(),
  -- Deleting an order takes its links (as its history), though an order that
  -- took a payment keeps signatures or refunds and can't be deleted
  order_id uuid not null references public.orders(id) on delete cascade,
  stripe_session_id text not null unique,
  amount_cents integer not null check (amount_cents > 50),
  -- refunded: paid, refunded in full and cancelled; unpaid: never paid
  kind text not null check (kind in ('refunded', 'unpaid')),
  -- The status a paid link gives the order
  restore_status text not null,
  -- created: open; paid; expired: its 24 hours ran out (set when a newer link
  -- is sent; the page also shows a link past expires_at as expired); void:
  -- replaced by a newer link (its Stripe session was expired first)
  status text not null default 'created' check (status in ('created', 'paid', 'expired', 'void')),
  checkout_url text,
  expires_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  emailed_to text,
  emailed_at timestamptz,
  email_error text,
  voided_at timestamptz,
  paid_at timestamptz,
  stripe_payment_intent_id text
);

-- An earlier copy of this table (rerun): the same columns
alter table public.order_payment_links add column if not exists checkout_url text;
alter table public.order_payment_links add column if not exists expires_at timestamptz;
alter table public.order_payment_links add column if not exists created_by text;
alter table public.order_payment_links add column if not exists emailed_to text;
alter table public.order_payment_links add column if not exists emailed_at timestamptz;
alter table public.order_payment_links add column if not exists email_error text;
alter table public.order_payment_links add column if not exists voided_at timestamptz;
alter table public.order_payment_links add column if not exists paid_at timestamptz;
alter table public.order_payment_links add column if not exists stripe_payment_intent_id text;

create index if not exists order_payment_links_order_id_idx
  on public.order_payment_links (order_id, created_at desc);

alter table public.order_payment_links enable row level security;
revoke all on table public.order_payment_links from anon, authenticated;

-- ── PSA Prep vs Full Restoration, per day ────────────────────────────────────
-- Paid orders on the day payment arrived. Cards added to an order later, tier
-- upgrades, and a payment link's payment on a refunded order, are counted on the
-- day they were paid, under the order's service, and taken out of the order's own
-- day so no dollar is counted twice. An order made from a show drop-off is left
-- out; money paid on it later still counts.
create or replace function service_report(p_from date, p_to date) returns jsonb language sql stable
set search_path = public
as $$
with
o as (
  select o.id, o.total_cents, order_service(o.id, o.restoration_tier) svc,
    coalesce((select min(e.created_at) from order_events e where e.order_id = o.id and e.event_type = 'payment_received'), o.created_at) paid_at,
    order_card_count(o.id) ncards,
    -- Made from a show drop-off (/admin/show-dropoffs): its own row is left out (migration 20261123_dropoff_revenue.sql)
    o.id in (select sd.order_id from show_dropoffs sd where sd.order_id is not null) show_dropoff
  from orders o
  where o.payment_status in ('paid', 'refunded') and o.status <> 'awaiting_payment'
),
addon as (
  select e.order_id, e.created_at t,
    coalesce(round(replace(substring(e.description from '\$([0-9,]+\.[0-9]{2})'), ',', '')::numeric * 100)::int, 0) cents,
    coalesce(substring(e.description from 'added ([0-9]+) card')::int, 0) ncards
  from order_events e
  -- payment_link_paid: migration 20261128_order_payment_links.sql
  where e.event_type in ('cards_added', 'tier_upgraded', 'payment_link_paid')
),
rows as (
  select (o.paid_at at time zone 'America/New_York')::date d, o.svc, 1 orders,
    case when o.ncards is null then null else o.ncards - coalesce((select sum(a.ncards) from addon a where a.order_id = o.id), 0) end cards,
    o.total_cents - coalesce((select sum(a.cents) from addon a where a.order_id = o.id), 0) cents
  from o
  where not o.show_dropoff
  union all
  select (a.t at time zone 'America/New_York')::date, o.svc, 0, a.ncards, a.cents
  from addon a join o on o.id = a.order_id
),
days as (
  select g::date d from generate_series(p_from, least(p_to, (now() at time zone 'America/New_York')::date), interval '1 day') g
),
per_day as (
  select dd.d,
    coalesce(sum(r.orders) filter (where r.svc = 'prep'), 0) prep_orders,
    coalesce(sum(r.cards) filter (where r.svc = 'prep'), 0) prep_cards,
    coalesce(sum(r.cents) filter (where r.svc = 'prep'), 0) prep_cents,
    coalesce(sum(r.orders) filter (where r.svc = 'restoration'), 0) restoration_orders,
    coalesce(sum(r.cards) filter (where r.svc = 'restoration'), 0) restoration_cards,
    coalesce(sum(r.cents) filter (where r.svc = 'restoration'), 0) restoration_cents,
    count(*) filter (where r.orders = 1 and r.cards is null) unknown_card_orders
  from days dd
  left join rows r on r.d = dd.d
  group by dd.d
)
select coalesce(jsonb_agg(jsonb_build_object(
    'day', d,
    'prep_orders', prep_orders, 'prep_cards', prep_cards, 'prep_cents', prep_cents,
    'restoration_orders', restoration_orders, 'restoration_cards', restoration_cards, 'restoration_cents', restoration_cents,
    'unknown_card_orders', unknown_card_orders
  ) order by d), '[]'::jsonb)
from per_day
$$;

-- ── Revenue and refunds for the dashboard charts ─────────────────────────────
-- Sales: paid service orders on the day paid (add-on payments, and a payment
-- link's payment on a refunded order, on their own day) and kit orders on the day
-- placed. An order made from a show drop-off is left out (no order, $0); money
-- paid on it later through Stripe still counts. Refunds: the refund ledger, on the
-- day refunded (pending refunds included, failed and canceled ones not).
create or replace function revenue_series() returns jsonb language sql stable
set search_path = public
as $$
with
o as (
  select o.id, o.total_cents,
    coalesce((select min(e.created_at) from order_events e where e.order_id = o.id and e.event_type = 'payment_received'), o.created_at) paid_at,
    -- Made from a show drop-off (/admin/show-dropoffs): its own row is left out (migration 20261123_dropoff_revenue.sql)
    o.id in (select sd.order_id from show_dropoffs sd where sd.order_id is not null) show_dropoff
  from orders o
  where o.payment_status in ('paid', 'refunded') and o.status <> 'awaiting_payment'
),
addon as (
  select e.order_id, e.created_at t,
    coalesce(round(replace(substring(e.description from '\$([0-9,]+\.[0-9]{2})'), ',', '')::numeric * 100)::int, 0) cents
  from order_events e
  -- payment_link_paid: migration 20261128_order_payment_links.sql
  where e.event_type in ('cards_added', 'tier_upgraded', 'payment_link_paid')
),
sales as (
  select o.paid_at t, 'service' kind, 1 orders,
    o.total_cents - coalesce((select sum(a.cents) from addon a where a.order_id = o.id), 0) cents
  from o
  where not o.show_dropoff
  union all
  select a.t, 'service', 0, a.cents from addon a join o on o.id = a.order_id
  union all
  select s.created_at, 'kit', 1, s.total_cents from shop_orders s
),
refs as (
  select r.refunded_at t, case when r.kind in ('kit', 'kit_club') then 'kit' else 'service' end kind,
    r.amount_cents cents, r.status = 'pending' pending
  from refunds r where r.status in ('succeeded', 'pending', 'requires_action')
),
daily as (
  select d,
    sum(sales_cents) sales_cents, sum(orders) orders, sum(refund_cents) refund_cents, sum(pending_cents) pending_cents,
    sum(kit_sales_cents) kit_sales_cents, sum(kit_orders) kit_orders, sum(kit_refund_cents) kit_refund_cents
  from (
    select (t at time zone 'America/New_York')::date d, cents sales_cents, orders, 0 refund_cents, 0 pending_cents,
      case when kind = 'kit' then cents else 0 end kit_sales_cents, case when kind = 'kit' then orders else 0 end kit_orders, 0 kit_refund_cents
    from sales
    union all
    select (t at time zone 'America/New_York')::date, 0, 0, cents, case when pending then cents else 0 end,
      0, 0, case when kind = 'kit' then cents else 0 end
    from refs
  ) x
  group by d
),
hourly as (
  select h,
    sum(sales_cents) sales_cents, sum(orders) orders, sum(refund_cents) refund_cents,
    sum(kit_sales_cents) kit_sales_cents, sum(kit_orders) kit_orders, sum(kit_refund_cents) kit_refund_cents
  from (
    select date_trunc('hour', t at time zone 'America/New_York') h, cents sales_cents, orders, 0 refund_cents,
      case when kind = 'kit' then cents else 0 end kit_sales_cents, case when kind = 'kit' then orders else 0 end kit_orders, 0 kit_refund_cents
    from sales where t >= now() - interval '25 hours'
    union all
    select date_trunc('hour', t at time zone 'America/New_York'), 0, 0, cents, 0, 0, case when kind = 'kit' then cents else 0 end
    from refs where t >= now() - interval '25 hours'
  ) x
  group by h
)
select jsonb_build_object(
  'today', (now() at time zone 'America/New_York')::date,
  'now_hour', date_trunc('hour', now() at time zone 'America/New_York'),
  'daily', coalesce((select jsonb_agg(jsonb_build_object(
      'day', d, 'sales_cents', sales_cents, 'orders', orders, 'refund_cents', refund_cents, 'pending_refund_cents', pending_cents,
      'kit_sales_cents', kit_sales_cents, 'kit_orders', kit_orders, 'kit_refund_cents', kit_refund_cents) order by d) from daily), '[]'::jsonb),
  'hourly', coalesce((select jsonb_agg(jsonb_build_object(
      'hour', h, 'sales_cents', sales_cents, 'orders', orders, 'refund_cents', refund_cents,
      'kit_sales_cents', kit_sales_cents, 'kit_orders', kit_orders, 'kit_refund_cents', kit_refund_cents) order by h) from hourly), '[]'::jsonb),
  'refunds_this_month', (
    select jsonb_build_object('count', count(*), 'cents', coalesce(sum(cents), 0), 'pending_cents', coalesce(sum(cents) filter (where pending), 0))
    from refs where t >= date_trunc('month', now() at time zone 'America/New_York') at time zone 'America/New_York'
  )
)
$$;

-- Only the server (service role) calls these (as before).
revoke execute on function service_report(date, date), revenue_series() from public, anon, authenticated;
