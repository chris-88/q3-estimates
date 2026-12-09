-- A chosen quote's link lifetime (round 17): a choice moves the estimate link's expiry out to 30
-- days after the quote's good-until date; the quote reads, price and all, in that window, and no
-- new answer can be given; an unanswered link keeps its 30 days. Rolled back; @example.com.
begin;

create function pg_temp.expect(p_ok boolean, p_what text) returns void
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'expectation failed: %', p_what;
  end if;
end;
$$;

insert into auth.users (id, email, aud, role)
values ('f4000000-0000-4000-8000-00000000000a', 'lifetime@example.com', 'authenticated', 'authenticated');
create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('chosen'), ('quiet'), ('hand');
insert into public.estimates (id, owner_id) select id, 'f4000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Europe/Dublin')::date $$;
create function pg_temp.publish(p_est text, p_token text) returns jsonb language sql as $$
  select private.publish_estimate_with_options('f4000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 950000, 950000, 1045000,
    '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share',
    '{"ruleVersion": "v2", "copyVersion": "t", "trade": "general", "depositRule": {"mode": "percent", "pct": 10}, "items": [
      {"key": "basic", "name": "Standard", "summary": "s", "points": [], "priceCents": 950000, "deposit": {"pct": 10, "cents": 95000}},
      {"key": "middle", "name": "Upgraded", "summary": "s", "points": [], "priceCents": 1000000, "deposit": {"pct": 10, "cents": 100000}},
      {"key": "top", "name": "Premium", "summary": "s", "points": [], "priceCents": 1045000, "deposit": {"pct": 10, "cents": 104500}}]}')
$$;
create function pg_temp.expiry(p_token text) returns timestamptz language sql as $$
  select expires_at from public.share_links where token_hash = pg_temp.h(p_token) $$;

select pg_temp.publish('chosen', 't-c'), pg_temp.publish('quiet', 't-q');
select private.record_view(pg_temp.h('t-c')), private.record_view(pg_temp.h('t-q'));
create temp table sent as select pg_temp.expiry('t-c') as e;
select pg_temp.expect(pg_temp.expiry('t-c') <= now() + interval '30 days 1 minute', 'a link lives 30 days from sending');

-- Choose: the quote is good for 30 days; the link now reads until 30 days after that.
select private.choose_option(pg_temp.h('t-c'), 'middle', null, pg_temp.h('q-c'),
  '{"priceCents": 1000000}', pg_temp.today() + 30);
select pg_temp.expect(pg_temp.expiry('t-c') = ((pg_temp.today() + 61)::timestamp at time zone 'Europe/Dublin'),
  'the link reads to the end of good-until + 30 (Dublin)');
select pg_temp.expect(pg_temp.expiry('t-c') > (select e from sent) + interval '29 days', 'well past the normal 30 days');
select pg_temp.expect(pg_temp.expiry('t-q') <= now() + interval '30 days 1 minute', 'an unanswered link is unchanged');

-- In the window after good-until: the chosen quote still reads with its price; past it, expired.
alter table public.quote_versions disable trigger quote_versions_immutable;
update public.quote_versions set valid_until = pg_temp.today() - 5 where estimate_id = pg_temp.e('chosen');
select pg_temp.expect(private.read_quote_link(private.resolve_quote_link(pg_temp.h('t-c'), true), false) ->> 'state' = 'live',
  '5 days after good-until: readable by the estimate token');
update public.quote_versions set valid_until = pg_temp.today() - 31 where estimate_id = pg_temp.e('chosen');
select pg_temp.expect(private.read_quote_link(private.resolve_quote_link(pg_temp.h('t-c'), true), false) ->> 'state' = 'expired',
  '31 days after: expired');
alter table public.quote_versions enable trigger quote_versions_immutable;

-- A hand quote past its good-until still expires as before.
select pg_temp.publish('hand', 't-h');
select private.publish_quote('f4000000-0000-4000-8000-00000000000a', pg_temp.e('hand'),
  (select current_version_id from public.estimates where id = pg_temp.e('hand')), gen_random_uuid(),
  pg_temp.h('q-h'), 500000, null, 'VAT included', pg_temp.today() + 30, null, '{}', null, 'share');
select private.read_quote_link((select id from public.quote_links where token_hash = pg_temp.h('q-h')), true);
select private.respond_to_quote((select id from public.quote_links where token_hash = pg_temp.h('q-h')), 'accepted', null);
alter table public.quote_versions disable trigger quote_versions_immutable;
update public.quote_versions set valid_until = pg_temp.today() - 5 where estimate_id = pg_temp.e('hand');
alter table public.quote_versions enable trigger quote_versions_immutable;
select pg_temp.expect(private.read_quote_link((select id from public.quote_links where token_hash = pg_temp.h('q-h')), false) ->> 'state'
  = 'expired', 'a hand quote is unchanged');

-- No new answer on the chosen link: the choice stands.
select pg_temp.expect(private.choose_option(pg_temp.h('t-c'), 'top', null, pg_temp.h('q-c2'), '{"priceCents": 1045000}',
  pg_temp.today() + 30) ->> 'outcome' = 'conflict', 'the choice is final');
select pg_temp.expect(private.respond_to_link(pg_temp.h('t-c'), 'declined', null) ->> 'outcome' = 'conflict', 'no other answer');

rollback;
