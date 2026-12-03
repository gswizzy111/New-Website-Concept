-- Unpaid Orders / To Be Paid (owner, Dec 3 2026): "Make me a section called
-- "unpaid orders/To be paid" to track orders that were placed out of the site
-- that havent been paid. I should be able to add orders already in the site to
-- this section with a search system or add new ones".
--
-- One row per amount owed. order_id links an order on the site (found with the
-- admin search); without it the row is an order placed off the site, kept by
-- the customer's name, email or phone and what it's for. The customer details
-- are copied from the order when one is linked, so the row still reads right
-- if the order is ever deleted. An order has at most one open (unpaid) row.
-- 'paid' rows keep when, how and who; "Move back to unpaid" clears them.
-- lib/unpaid-orders.ts holds the rules; /admin/unpaid and
-- /api/admin/unpaid-orders are the screens.
--
-- Additive and rerunnable. RLS on with no policies and no grants to anon or
-- authenticated: only the service role (the site's server) can use it. The old
-- site never reads it.

create table if not exists public.unpaid_orders (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.orders(id) on delete set null,
  customer_name text check (customer_name is null or char_length(customer_name) <= 200),
  customer_email text check (customer_email is null or char_length(customer_email) <= 320),
  customer_phone text check (customer_phone is null or char_length(customer_phone) <= 40),
  -- What it's for ("3 cards, Gold, dropped off at the Edison show")
  description text check (description is null or char_length(description) <= 500),
  amount_cents integer not null check (amount_cents >= 0 and amount_cents <= 100000000),
  due_date date,
  notes text check (notes is null or char_length(notes) <= 2000),
  status text not null default 'unpaid' check (status in ('unpaid', 'paid')),
  paid_at timestamptz,
  -- How it was paid ("Venmo", "Cash", ...)
  paid_method text check (paid_method is null or char_length(paid_method) <= 60),
  paid_by text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_by text,
  updated_at timestamptz not null default now(),
  constraint unpaid_orders_paid_together check ((status = 'paid') = (paid_at is not null))
);

create unique index if not exists unpaid_orders_one_open_per_order
  on public.unpaid_orders (order_id)
  where order_id is not null and status = 'unpaid';
create index if not exists unpaid_orders_status_idx on public.unpaid_orders (status, created_at desc);

alter table public.unpaid_orders enable row level security;
revoke all on table public.unpaid_orders from anon, authenticated;
