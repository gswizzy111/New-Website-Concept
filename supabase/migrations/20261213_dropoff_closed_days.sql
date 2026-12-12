-- Drop-off closed days (docs/dropoff/SPEC.md): the owner's blocked days, a JSON
-- array of New York days (YYYY-MM-DD), edited on /admin/dropoffs. Sundays are
-- always closed in code and are not stored here. Additive and rerunnable: the
-- key is only added when missing, so later admin edits are never overwritten.
insert into public.store_config (key, value, updated_at)
values ('dropoff_closed_days', '["2026-12-13","2026-12-23","2026-12-24","2026-12-25","2026-12-26","2026-12-27"]', now())
on conflict (key) do nothing;
