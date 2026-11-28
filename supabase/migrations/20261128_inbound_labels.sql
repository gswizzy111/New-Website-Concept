-- Extra inbound labels: more than one prepaid label for the same order, so a
-- customer can send cards IN another time (a second batch, a forgotten card).
-- The owner, Nov 28 2026: "make it so i can purchase multiple labels for the
-- same customer if they send it in another time".
--
-- The order's FIRST inbound label stays where it is (orders.shipping_label_url,
-- inbound_tracking_number, inbound_shippo_transaction_id, ...): the old site
-- (thecarddoc1.com, same database) and the sync jobs read those columns. Every
-- label bought with "Buy another label to send cards in" on the admin order
-- page (POST /api/admin/orders/[id]/inbound-labels, lib/inbound-labels/) is one
-- row here. An extra label never changes the order's status: the cards that
-- arrive in it are handled by Receiving.
--
-- Claim before buying: the route inserts the row as 'claimed' BEFORE it asks
-- Shippo for anything, so
--   * the same tap sent twice (same request_id) finds its row and buys nothing
--     (unique order_id + request_id), and
--   * two taps at once (two phones, two request ids) can't both buy: only one
--     row per order may be 'claimed' at a time (partial unique index).
-- The row then becomes 'purchased' (label bought and saved) or 'failed'
-- (Shippo refused, nothing bought). A claim whose outcome is unknown (Shippo
-- didn't answer, the function was cut off) stays 'claimed' with `error` set
-- until staff check Shippo and clear it ("It wasn't bought": 'failed').
-- 'voided' is for a label refunded at Shippo (not offered by the site yet).
--
-- Additive and rerunnable ("if not exists" throughout). RLS on with no
-- policies: only the service role (the site's server) reads or writes it. The
-- site works before this runs: the button explains the labels history isn't set
-- up yet and buys nothing.

create table if not exists public.inbound_labels (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  -- One per tap of the button (made in the browser): a repeat of the same tap buys nothing
  request_id text not null check (char_length(request_id) between 8 and 100),
  status text not null default 'claimed'
    check (status in ('claimed', 'purchased', 'failed', 'voided')),
  carrier text,                 -- Shippo provider, e.g. USPS
  service text,                 -- service level name, e.g. Ground Advantage
  tracking_number text,
  tracking_url text,            -- the carrier's tracking page from Shippo
  label_url text,               -- Shippo's signed label link (re-signed by /api/shipping/inbound-label/[id])
  shippo_shipment_id text,
  shippo_rate_id text,
  shippo_transaction_id text,
  cost_cents integer check (cost_cents is null or cost_cents >= 0),
  insurance_cents integer check (insurance_cents is null or insurance_cents >= 0),
  signature boolean,
  note text check (note is null or char_length(note) <= 120),   -- staff only: "second batch", "forgot a card"
  created_by text,
  created_at timestamptz not null default now(),
  purchased_at timestamptz,
  delivered_at timestamptz,     -- when Shippo tracking first said DELIVERED (never changes the order)
  tracking_status text,         -- last Shippo tracking status seen (PRE_TRANSIT, TRANSIT, DELIVERED, ...)
  emailed_at timestamptz,
  email_error text,
  error text
);

-- Columns added after the first version (none yet): add them here with
-- "add column if not exists" so a rerun brings an older table up to date.

create unique index if not exists inbound_labels_order_request_key
  on public.inbound_labels (order_id, request_id);

-- At most one purchase in flight per order
create unique index if not exists inbound_labels_one_claim_per_order
  on public.inbound_labels (order_id)
  where status = 'claimed';

create index if not exists inbound_labels_order_id_idx
  on public.inbound_labels (order_id, created_at);

-- Receiving's "Extra packages on the way" (purchased, not delivered yet)
create index if not exists inbound_labels_open_idx
  on public.inbound_labels (created_at)
  where status = 'purchased' and delivered_at is null;

alter table public.inbound_labels enable row level security;
revoke all on table public.inbound_labels from anon, authenticated;
