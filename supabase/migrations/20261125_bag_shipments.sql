-- Per-bag return labels: "Ship each bag when done" (the owner, Nov 25 2026).
-- A mixed-tier order is in several tier bags, and each bag ships back on its
-- own as soon as its cards are done: one Shippo return label per bag
-- (lib/intake/shipping/*, the packing page, POST
-- /api/admin/intake/bags/<id>/ship-label and /shipped).
--
-- Claim before buying (like stripe_webhook_claims): a 'claimed' row is
-- inserted BEFORE Shippo is called, and only one live row (claimed,
-- purchased, shipped, delivered) may exist per bag, so two taps never buy two
-- labels. A purchase Shippo refuses marks the claim 'failed' (failed and
-- voided rows don't count), so tapping again retries.
--
-- The order page's whole-order label claims the ORDER the same way: a row
-- with no bag (bag_id null, one claim per order), inserted before Shippo is
-- called. Each side checks for the other's claim after writing its own, so a
-- bag label and a whole-order label are never both bought (and a double tap
-- on the order page buys one). Once the label is saved on the order the claim
-- becomes that label's record ('shipped': the order page's label ships the
-- order), so the order page lists every label ever bought.
--
-- Another label (the owner, Nov 28 2026: "make it so i can purchase multiple
-- labels for the same customer"): a package that came back to the shop or
-- was lost gets a new return label. The earlier shipment becomes 'replaced'
-- (with when, who and why: came_back | lost | other, plus a note), which is
-- out of the one-live-per-bag and one-label-per-order indexes, and the new
-- label is bought through the same claim (replaces_id points back). A label
-- bought on the old site before these records has no row: its replacement
-- writes one ('replaced', from the order's return_* fields), so the history
-- is complete from then on.
--
-- Compatibility: the old site (thecarddoc1.com, repo card-restoration) shares
-- this database and only knows the order's single return label. The FIRST
-- label of an order is also written to orders.return_label_url and the
-- outbound_* columns (order_label = true here); orders.tracking_number (the
-- LAST package's) and the status follow when the order is shipped back
-- (every bag with live cards shipped). A single-bag order ends exactly as it
-- does today.
--
-- Additive and rerunnable ("if not exists", "drop trigger if exists",
-- "create or replace"). RLS on with no policies: service role only. The
-- trigger function sets its own search_path. Apply before deploying the code
-- that writes this table (until then the bag label routes refuse to buy and
-- say so; nothing else changes).

create table if not exists bag_shipments (
  id uuid primary key default gen_random_uuid(),
  -- null: the order page's claim on the whole-order label (see above)
  bag_id uuid references tier_bags(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  status text not null default 'claimed',          -- bag_shipments_status_check (below)
  carrier text,                                   -- "USPS" (Shippo provider)
  service text,                                   -- "Priority Mail"
  tracking_number text,
  tracking_url text,                              -- the carrier's tracking page
  label_url text,                                 -- Shippo label PDF (4x6)
  shippo_transaction_id text,
  shippo_rate_id text,
  cost_cents int check (cost_cents is null or cost_cents >= 0),
  insurance_cents int check (insurance_cents is null or insurance_cents >= 0),
  -- This label is also the order's return label (orders.return_label_url): the order's first
  order_label boolean not null default false,
  claimed_at timestamptz not null default now(),
  purchased_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  email_sent_at timestamptz,                      -- the customer's shipped email went out
  created_by text,
  shipped_by text,
  error text,
  -- Another label was bought instead of this one ('replaced'): when, who, why
  replaced_at timestamptz,
  replaced_by text,
  replaced_reason text,                           -- came_back | lost | other
  replaced_note text,
  -- The label this one replaces (another label for the same bag, or the order)
  replaces_id uuid references bag_shipments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A bought label has its file
  constraint bag_shipments_label_shape check (status in ('claimed', 'failed', 'voided') or label_url is not null)
);

-- Rerunnable: the columns and checks added since the table was first written
alter table bag_shipments add column if not exists replaced_at timestamptz;
alter table bag_shipments add column if not exists replaced_by text;
alter table bag_shipments add column if not exists replaced_reason text;
alter table bag_shipments add column if not exists replaced_note text;
alter table bag_shipments add column if not exists replaces_id uuid references bag_shipments(id) on delete set null;

alter table bag_shipments drop constraint if exists bag_shipments_status_check;
alter table bag_shipments add constraint bag_shipments_status_check
  check (status in ('claimed', 'purchased', 'shipped', 'delivered', 'failed', 'voided', 'replaced'));
-- A replaced label says when and why
alter table bag_shipments drop constraint if exists bag_shipments_replaced_shape;
alter table bag_shipments add constraint bag_shipments_replaced_shape
  check (status <> 'replaced' or (replaced_at is not null and replaced_reason in ('came_back', 'lost', 'other')));
-- A row with no bag is the order page's (the whole order): a claim, its label
-- (shipped once bought; delivered), a failed try or a replaced label; never
-- the bag mirror's order_label
alter table bag_shipments drop constraint if exists bag_shipments_order_claim_shape;
alter table bag_shipments drop constraint if exists bag_shipments_order_row_shape;
alter table bag_shipments add constraint bag_shipments_order_row_shape
  check (bag_id is not null or (status in ('claimed', 'failed', 'shipped', 'delivered', 'replaced') and not order_label));

-- One live shipment per bag: the claim that stops a second purchase
create unique index if not exists bag_shipments_one_live_per_bag
  on bag_shipments (bag_id) where status in ('claimed', 'purchased', 'shipped', 'delivered');
-- One order-page claim per order: two taps on the order page buy one label
drop index if exists bag_shipments_one_order_claim;
create unique index bag_shipments_one_order_claim
  on bag_shipments (order_id) where bag_id is null and status = 'claimed';
-- One current whole-order label record per order (the replaced ones are history)
create unique index if not exists bag_shipments_one_order_label_row
  on bag_shipments (order_id) where bag_id is null and status in ('purchased', 'shipped', 'delivered');
-- One live shipment per order carries the order's return_* fields (a replaced one keeps the flag as history)
drop index if exists bag_shipments_one_order_label;
create unique index bag_shipments_one_order_label
  on bag_shipments (order_id) where order_label and status in ('claimed', 'purchased', 'shipped', 'delivered');
create index if not exists bag_shipments_order_idx on bag_shipments (order_id, claimed_at);
create index if not exists bag_shipments_open_idx on bag_shipments (status) where status in ('purchased', 'shipped');

alter table bag_shipments enable row level security;

-- The bag (when there is one) must belong to the order; updated_at on every change
create or replace function bag_shipments_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.bag_id is not null
     and (tg_op = 'INSERT' or new.bag_id is distinct from old.bag_id or new.order_id is distinct from old.order_id) then
    if not exists (select 1 from public.tier_bags b where b.id = new.bag_id and b.order_id = new.order_id) then
      raise exception 'bag % is not a bag of order %', new.bag_id, new.order_id using errcode = '23514';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists bag_shipments_guard on bag_shipments;
create trigger bag_shipments_guard before insert or update on bag_shipments
  for each row execute function bag_shipments_guard();

comment on table bag_shipments is
  'Return labels: one live per tier bag (ship each bag when done), or the whole order''s (bag_id null). Claimed before Shippo is called. The order''s first bag label is mirrored to orders.return_label_url / outbound_* (order_label). Another label for a package that came back or was lost: the earlier one becomes replaced (replaced_at/by/reason/note), the new one points back (replaces_id).';

-- ── Rollback (run by hand only if this has to be undone) ─────────────────────
--   drop table if exists bag_shipments;
--   drop function if exists bag_shipments_guard();
