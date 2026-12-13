-- Drop-off and pickup texts held for texting hours (owner, Dec 12 2026).
-- Spec: docs/dropoff/SPEC.md ("CHANGE: approval texts and the calendar").
--
-- Drop-off / pickup texts (approved, declined, request received, pickup
-- ready) go out 9:00 AM to 8:00 PM New York time. Outside those hours
-- lib/dropoff/notify.ts saves the text in sms_messages with kind 'dropoff',
-- its exact body and send_after = the next 9:00 AM; the send job
-- (/api/cron/sms-send, run every 5 minutes by
-- netlify/functions/cron-sms-send.mjs) claims them with claim_dropoff_sms()
-- and sends them (lib/sms/dropoff-queue.ts) after checking again: not opted
-- out, under 24 hours old, and for an approval: the appointment is still
-- approved and its time hasn't passed.
--
-- A separate claim function on purpose: claim_sms_messages() (shared with
-- the old site) never takes 'dropoff' rows, so code that doesn't know them
-- never sees them.
--
-- Additive and rerunnable. If 20261128_sms_texts.sql is ever rerun, it
-- remakes sms_messages_kind_check with 'dropoff' too (its list has it).

alter table public.sms_messages add column if not exists dropoff_appointment_id uuid;

alter table public.sms_messages drop constraint if exists sms_messages_kind_check;
alter table public.sms_messages add constraint sms_messages_kind_check check (kind in
  ('intro', 'confirmed', 'received', 'progress', 'completed', 'shipped', 'waitlist_confirm', 'waitlist_open', 'reply', 'dropoff'));

create or replace function public.claim_dropoff_sms(p_limit int)
returns setof public.sms_messages
language plpgsql
set search_path to 'public'
as $function$
begin
  return query
  update sms_messages m
     set status = 'sending',
         claimed_at = now(),
         attempts = m.attempts + 1
   where m.id in (
     select q.id
       from sms_messages q
      where q.status = 'queued'
        and q.kind = 'dropoff'
        and q.send_after <= now()
      order by q.send_after, q.created_at
      limit greatest(1, least(coalesce(p_limit, 20), 100))
      for update skip locked
   )
  returning m.*;
end $function$;
revoke execute on function public.claim_dropoff_sms(int) from public, anon, authenticated;
grant execute on function public.claim_dropoff_sms(int) to service_role;
