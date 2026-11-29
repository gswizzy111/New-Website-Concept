-- DO NOT WORK / DNG tier (owner, Nov 29 2026: "on some dropoff orders, there
-- are cards we simply dont work on ... can we have one that says "DO NOT
-- WORK/DNG" and costs $0").
--
-- cards.tier = 'dng' marks a card staff don't work on. It is tracked like any
-- card (Card ID, photos, place, its own tier bag with letter X), but it is
-- never worked on, so it must not count as unfinished work:
--
--   1. backlog_now(): a DNG card isn't in the backlog (as a refunded card).
--   2. log_card_change(): a card turning DNG (or created DNG) leaves the
--      backlog history as 'card_removed', one leaving DNG comes back as
--      'card_added', exactly as awaiting_arrival flips are logged, so
--      backlog_compute() (unchanged) replays backlog_now() exactly.
--   3. complete_cards_on_ship(): shipping an order back no longer ticks its
--      DNG cards done (they were never worked on).
--   4. order_card_count(): the services report (PSA Prep vs Full Restoration)
--      and the unpaid-checkouts list count the cards worked on: DNG cards
--      are left out (an order with cards counts its non-DNG ones, 0 when
--      every card is DNG; orders without cards are counted as before).
--
-- No column, constraint or table changes: cards.tier and tier_bags.tier have
-- no check constraint (checked Nov 29 2026), and 'dng' is never written to
-- restoration_settings or orders.restoration_tier. Tier slots
-- (tier_slot_orders) need no change: an order counts once per tier its cards
-- are on, and no restoration tier is 'dng', so a DNG card never takes or
-- frees a slot of another tier.
--
-- Additive and rerunnable (create or replace, same signatures and return
-- types; every function sets its own search_path). No data is changed. Apply
-- before deploying the code that offers the DNG tier.

-- 1. The backlog now: unfinished cards that are worked on
create or replace function public.backlog_now()
 returns jsonb
 language sql
 stable
 set search_path to 'public'
as $function$
with open_orders as (
  select o.id, order_service(o.id, o.restoration_tier) svc
  from orders o
  where o.status in ('received', 'in_progress', 'awaiting_restoration') and o.payment_status in ('paid', 'refunded')
),
counts as (
  select oo.id, oo.svc,
    case
      when exists (select 1 from cards c where c.order_id = oo.id)
        then (select count(*) from cards c where c.order_id = oo.id and not c.completed and coalesce(c.status, '') <> 'refunded'
              and coalesce(c.tier, '') <> 'dng' and not c.awaiting_arrival)
      when exists (select 1 from backlog_events b where b.order_id = oo.id and b.event in ('card_added', 'card_removed')) then 0
      else order_card_count(oo.id)
    end n
  from open_orders oo
)
select jsonb_build_object(
  'total', coalesce(sum(n), 0),
  'prep', coalesce(sum(n) filter (where svc = 'prep'), 0),
  'orders', count(*) filter (where n > 0),
  'unknown_orders', count(*) filter (where n is null),
  'as_of', now(),
  'tracking_start', (select value_ts from metrics_settings where key = 'backlog_tracking_start')
) from counts
$function$;

-- 2. The backlog history: a card is "present" while it has arrived and isn't DNG
create or replace function public.log_card_change()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_was boolean;
  v_now boolean;
begin
  if tg_op = 'INSERT' then
    insert into backlog_events (order_id, card_id, event, card_created_at)
      values (new.order_id, new.id, 'card_added', new.created_at);
    if new.completed then
      insert into backlog_events (order_id, card_id, event, card_created_at)
        values (new.order_id, new.id, 'card_completed', new.created_at);
    end if;
    if coalesce(new.awaiting_arrival, false) or coalesce(new.tier, '') = 'dng' then
      insert into backlog_events (at, order_id, card_id, event, card_created_at)
        values (clock_timestamp(), new.order_id, new.id, 'card_removed', new.created_at);
    end if;
  elsif tg_op = 'DELETE' then
    insert into backlog_events (order_id, card_id, event, card_created_at)
      values (old.order_id, old.id, 'card_removed', old.created_at);
  else
    v_was := not coalesce(old.awaiting_arrival, false) and coalesce(old.tier, '') <> 'dng';
    v_now := not coalesce(new.awaiting_arrival, false) and coalesce(new.tier, '') <> 'dng';
    if new.order_id is distinct from old.order_id then
      insert into backlog_events (order_id, card_id, event, card_created_at)
        values (old.order_id, old.id, 'card_removed', old.created_at);
      if v_now then
        insert into backlog_events (order_id, card_id, event, card_created_at)
          values (new.order_id, new.id, 'card_added', new.created_at);
      end if;
    elsif v_now is distinct from v_was then
      insert into backlog_events (order_id, card_id, event, card_created_at)
        values (new.order_id, new.id, case when v_now then 'card_added' else 'card_removed' end, new.created_at);
    end if;
    if new.completed is distinct from old.completed then
      insert into backlog_events (order_id, card_id, event, card_created_at)
        values (new.order_id, new.id, case when new.completed then 'card_completed' else 'card_uncompleted' end, new.created_at);
    end if;
    if new.status = 'refunded' and old.status is distinct from 'refunded' then
      insert into backlog_events (order_id, card_id, event, card_created_at)
        values (new.order_id, new.id, 'card_refunded', new.created_at);
    end if;
  end if;
  return null;
exception when others then
  raise warning 'backlog_events: card % not logged: %', tg_op, sqlerrm;
  return null;
end $function$;

-- 3. Shipped back: only the cards worked on are ticked done
create or replace function public.complete_cards_on_ship()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  update cards
     set completed = true
   where order_id = new.id
     and not coalesce(completed, false)
     and coalesce(status, '') <> 'refunded'
     and coalesce(tier, '') <> 'dng';
  return null;
exception when others then
  raise warning 'complete_cards_on_ship: order % cards not marked done: %', new.id, sqlerrm;
  return null;
end $function$;

-- 4. An order's card count: the cards worked on (DNG left out)
create or replace function public.order_card_count(p_order_id uuid)
 returns integer
 language sql
 stable
 set search_path to 'public'
as $function$
  select case
    when exists (select 1 from cards c where c.order_id = p_order_id)
      then (select count(*)::int from cards c where c.order_id = p_order_id and coalesce(c.tier, '') <> 'dng')
    else nullif((select coalesce(sum(s.quantity), 0)::int from order_services s where s.order_id = p_order_id
      and coalesce(s.service_id, '') not in ('pregrade', 'pre_grade_assessment', 'slab_crack', 'instagram_feature')), 0)
  end
$function$;
