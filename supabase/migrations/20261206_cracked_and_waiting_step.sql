-- "Cracked and Waiting" is a restoration step (owner, Dec 6 2026: "I want this
-- pile to be added into the steps that the customers can view"). It sits after
-- 'Ready for Slab Crack' in lib/restoration-stages.ts STAGES; a card put in the
-- CRACKED AND WAITING TO BE WORKED ON pile (LOC-CRACKED-AND-WAITING-TO-BE-WORKED-ON)
-- is at it. Additive and rerunnable: the step text trigger (20261128_sms_texts.sql)
-- now queues a text for it like every other step; nothing else changes.
create or replace function public.queue_progress_sms()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_stage text;
  v_round int;
  v_round_text text;
  v_status text;
  v_payment text;
  v_phone text;
begin
  begin
    if new.order_id is null then
      return null;
    end if;
    v_stage := nullif(btrim(coalesce(new.metadata ->> 'stage', '')), '');
    v_round_text := new.metadata ->> 'round';
    if v_stage is null then
      v_stage := (regexp_match(coalesce(new.description, ''), '^Stage: (.+?) \[card:(.+)\]$'))[1];
      v_round_text := null;
    end if;
    if v_stage is null or v_stage not in ('Ready for Slab Crack', 'Cracked and Waiting', 'Humidor', 'Humidity Press', 'Book',
                                          'Heat Press', 'Clamp Work', 'Book with Weights', 'Final Dry') then
      return null;
    end if;
    v_round := case when v_round_text ~ '^[0-9]{1,4}$' then greatest(v_round_text::int, 1) else 1 end;

    select o.status, o.payment_status into v_status, v_payment
      from orders o
     where o.id = new.order_id;
    if v_status is null or v_status not in ('received', 'in_progress') or coalesce(v_payment, '') = 'refunded' then
      return null;
    end if;

    select c.phone_e164 into v_phone
      from sms_consents c
     where c.order_id = new.order_id
     order by c.created_at desc, c.id desc
     limit 1;
    if v_phone is null then
      return null;
    end if;

    insert into sms_messages (order_id, kind, to_phone, step, round, event_id, created_by)
    values (new.order_id, 'progress', v_phone, v_stage, v_round, new.id, 'stage_update')
    on conflict do nothing;
  exception when others then
    raise warning 'queue_progress_sms: order % step text not queued: %', new.order_id, sqlerrm;
  end;
  return null;
end $function$;
revoke execute on function public.queue_progress_sms() from public, anon, authenticated;
