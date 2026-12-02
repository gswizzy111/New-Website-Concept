-- Which admin did it (the owner, Dec 2 2026: "for when people are updating
-- cards logging them etc.. like any touchable information it says which admin
-- did this"). Every order history line records who caused it: an admin
-- username, or "system" / "customer" / "USPS scan" / a job name. Additive and
-- rerunnable; applied to production Dec 2 2026 before the code that writes it.
alter table public.order_events add column if not exists created_by text;
comment on column public.order_events.created_by is 'The admin username (or "system", "customer", "USPS scan", a cron name) that caused this history line. Null: from before Dec 2 2026, or not recorded.';
create index if not exists order_events_created_by_idx on public.order_events (created_by) where created_by is not null;
notify pgrst, 'reload schema';
