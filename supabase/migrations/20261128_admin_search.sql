-- Admin search: close matches (typos) and trigram indexes.
--
-- The owner (Nov 28 2026): "every show dropoff once inputted as an order
-- should be searchable just like any other order". A drop-off's cards are
-- typed by the customer at the show ("Vaperon Gold Star"), so a search for
-- "vaporeon" has to find spellings that are a little off.
-- admin_search_close_matches() gives the candidates (pg_trgm word similarity
-- on card names and customer names); the app checks every one
-- (lib/admin-search/fuzzy.ts rankCloseMatches) and lists them under "Close
-- matches" when the exact search finds few orders (the dashboard search
-- and the Scan page search). Until this is applied the app uses a looser
-- pattern instead (lib/admin-search/search.ts), so nothing breaks before it.
--
-- The GIN trigram indexes also serve the exact searches (ilike and the
-- literal ~* matches on customer_name, customer_email and card_name).
--
-- Additive and rerunnable: no table, column or data changes. pg_trgm is
-- already enabled on production (schema public); the create extension line
-- is a no-op there. Only the server (service role) calls the function.

set lock_timeout = '5s';

create extension if not exists pg_trgm;

create index if not exists cards_card_name_trgm_idx on public.cards using gin (card_name gin_trgm_ops);
create index if not exists orders_customer_name_trgm_idx on public.orders using gin (customer_name gin_trgm_ops);
create index if not exists orders_customer_email_trgm_idx on public.orders using gin (customer_email gin_trgm_ops);

-- Cards and customers whose words are close to the words searched.
--   search: what was typed (first 100 characters; words of 3+ letters or
--           digits, at most 6, are compared)
--   max_rows: at most this many rows (1 to 500, default 200), best first
-- Rows: a card (order_id, card_id, card_name, the order's customer_name) or a
-- customer (card_id and card_name null). score: mean word similarity of the
-- searched words against the customer's name and the card's name (0 to 1).
-- A row qualifies when one searched word has a word similarity of at least
-- 0.3 with the card's or the customer's name (the <% operator, which uses the
-- indexes above with the threshold set on the function).
create or replace function public.admin_search_close_matches(search text, max_rows integer default 200)
returns table (order_id uuid, card_id uuid, card_name text, customer_name text, score real)
language sql
stable
set search_path = public, extensions, pg_temp
set pg_trgm.word_similarity_threshold = 0.3
as $$
  with words as (
    select d.w
      from (select distinct w
              from regexp_split_to_table(lower(left(coalesce(search, ''), 100)), '[^[:alnum:]]+') as w
             where length(w) >= 3) d
     order by length(d.w) desc, d.w
     limit 6
  ),
  card_ids as (
    select distinct c.id
      from words w
      join cards c on w.w <% c.card_name
  ),
  name_ids as (
    select distinct o.id
      from words w
      join orders o on w.w <% o.customer_name
  ),
  hits as (
    select c.order_id, c.id as card_id, c.card_name, o.customer_name,
           (select avg(word_similarity(w.w, coalesce(o.customer_name, '') || ' ' || coalesce(c.card_name, ''))) from words w)::real as score
      from card_ids k
      join cards c on c.id = k.id
      join orders o on o.id = c.order_id
    union all
    select o.id, null::uuid, null::text, o.customer_name,
           (select avg(word_similarity(w.w, o.customer_name)) from words w)::real
      from name_ids n
      join orders o on o.id = n.id
  )
  select h.order_id, h.card_id, h.card_name, h.customer_name, h.score
    from hits h
   order by h.score desc, h.order_id, h.card_id nulls first
   limit greatest(1, least(coalesce(max_rows, 200), 500));
$$;

revoke execute on function public.admin_search_close_matches(text, integer) from public, anon, authenticated;
grant execute on function public.admin_search_close_matches(text, integer) to service_role;
