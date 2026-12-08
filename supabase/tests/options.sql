-- Three options (round 15): stored with the version and immutable, one choice per link, the
-- automatic quote (numbered, accepted, deposit), declines, no money effect, the estimate's yes
-- refused, range estimates and house unchanged, RLS. Concurrent choices are in options_race.sh.
-- Rolled back; the test traders are @example.com.
begin;

create function pg_temp.expect(p_ok boolean, p_what text) returns void
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'expectation failed: %', p_what;
  end if;
end;
$$;
create function pg_temp.expect_error(p_sql text, p_code text) returns void
language plpgsql as $$
begin
  execute p_sql;
  raise exception 'expected error % from: %', p_code, p_sql;
exception when others then
  if sqlstate <> p_code then
    raise exception 'expected error % but got % (%) from: %', p_code, sqlstate, sqlerrm, p_sql;
  end if;
end;
$$;
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text)
  to anon, authenticated;

insert into auth.users (id, email, aud, role) values
  ('f2000000-0000-4000-8000-00000000000a', 'options-a@example.com', 'authenticated', 'authenticated'),
  ('f2000000-0000-4000-8000-00000000000b', 'options-b@example.com', 'authenticated', 'authenticated');
insert into public.businesses (owner_id, name, email)
values ('f2000000-0000-4000-8000-00000000000a', 'Options Joinery', 'office@example.com');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('f2100000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('f2000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:options',
  'f2100000-0000-4000-8000-000000000001');

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('opt1'), ('opt2'), ('opt3'), ('range'), ('handquote');
insert into public.estimates (id, owner_id, customer_name) select id, 'f2000000-0000-4000-8000-00000000000a', 'Aoife Test' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.opts() returns jsonb language sql as $$
  select '{"ruleVersion": "basic-plus5-plus10-rounded-rising-v1", "copyVersion": "test", "trade": "carpenter",
    "items": [
      {"key": "basic", "name": "Essential", "summary": "Sound work", "points": ["Standard fittings"], "exactCents": 421369, "priceCents": 420000},
      {"key": "middle", "name": "Standard", "summary": "Better finish", "points": ["Mid-range fittings"], "exactCents": 442437, "priceCents": 440000},
      {"key": "top", "name": "Premium", "summary": "Best finish", "points": ["Premium fittings"], "exactCents": 463506, "priceCents": 465000}
    ]}'::jsonb
$$;
create function pg_temp.publish(p_est text, p_token text, p_options jsonb default null) returns jsonb language sql as $$
  select case when p_options is null then
    private.publish_estimate('f2000000-0000-4000-8000-00000000000a', pg_temp.e(p_est), gen_random_uuid(),
      pg_temp.h(p_token), 'margin-v1', '{}', '{}', 1, 1, 1, '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share')
  else
    private.publish_estimate_with_options('f2000000-0000-4000-8000-00000000000a', pg_temp.e(p_est), gen_random_uuid(),
      pg_temp.h(p_token), 'margin-v1', '{"tax": {"mode": "included"}}', '{}', 420000, 421369, 465000,
      '{"jobTitle": "Hall", "taxLabel": "VAT included", "range": {"lowerCents": 420000, "upperCents": 465000}}', null, 'share', p_options)
  end
$$;
create function pg_temp.choose(p_token text, p_choice text, p_price bigint default 440000, p_message text default null) returns jsonb
language sql as $$
  select private.choose_option(pg_temp.h(p_token), p_choice, p_message, pg_temp.h('quote-' || p_token || '-' || p_choice),
    jsonb_build_object('priceCents', p_price, 'jobTitle', 'Hall'), (now() at time zone 'Europe/Dublin')::date + 30)
$$;
create function pg_temp.money() returns text language sql as $$
  select (select count(*)::text from public.credit_ledger where owner_id = 'f2000000-0000-4000-8000-00000000000a')
      || '|' || (select count(*)::text from public.reservations where owner_id = 'f2000000-0000-4000-8000-00000000000a')
$$;

select pg_temp.publish('opt1', 't-o1', pg_temp.opts()), pg_temp.publish('opt2', 't-o2', pg_temp.opts()),
  pg_temp.publish('opt3', 't-o3', pg_temp.opts());
select pg_temp.publish('range', 't-r');
select pg_temp.expect((select count(*) from public.estimate_version_options where owner_id = 'f2000000-0000-4000-8000-00000000000a') = 3,
  'options stored with three versions');
select pg_temp.expect(private.link_options(pg_temp.h('t-o1')) ->> 'presentation' = 'options', 'options');
select pg_temp.expect(private.link_options(pg_temp.h('t-r')) ->> 'presentation' = 'range', 'a range estimate stays range');
select pg_temp.expect_error($$update public.estimate_version_options set options = '{}'$$, '42501');
select pg_temp.expect_error($$delete from public.estimate_version_options$$, '42501');

-- Only after the view; not on a range estimate.
select pg_temp.expect(pg_temp.choose('t-o1', 'middle') ->> 'outcome' = 'not_viewed', 'after the view');
select private.record_view(pg_temp.h('t-r'));
select pg_temp.expect(pg_temp.choose('t-r', 'middle') ->> 'outcome' = 'not_options', 'not on a range estimate');
select private.record_view(pg_temp.h('t-o1'));
-- The price must be the stored option's.
select pg_temp.expect(pg_temp.choose('t-o1', 'middle', 1) ->> 'outcome' = 'mismatch', 'a forged price is refused');

-- Choose the middle: one answer, one quote, accepted, deposit 10%, no money.
create temp table before as select pg_temp.money() as m;
create temp table c1 as select pg_temp.choose('t-o1', 'middle', 440000, 'Next month') as r;
select pg_temp.expect((select r ->> 'outcome' = 'chose' and (r ->> 'created')::boolean and r ->> 'option_key' = 'middle' from c1), 'chose');
select pg_temp.expect((select (r -> 'quote' ->> 'quote_number')::int = 1 and (r -> 'quote' ->> 'price_cents')::bigint = 440000
  and (r -> 'quote' ->> 'deposit_cents')::bigint = 44000 and (r -> 'quote' ->> 'deposit_pct')::int = 10
  and r -> 'quote' -> 'option' ->> 'name' = 'Standard' from c1), 'Q-0001 at €4,400, deposit €440');
select pg_temp.expect((select origin = 'customer_choice' and valid_until = (now() at time zone 'Europe/Dublin')::date + 30
  from public.quote_versions where estimate_id = pg_temp.e('opt1')), 'automatic, 30 days');
select pg_temp.expect((select answer = 'accepted' and seen_at is not null from public.quote_responses where estimate_id = pg_temp.e('opt1')),
  'the quote reads accepted (no second step)');
select pg_temp.expect(pg_temp.money() = (select m from before), 'no money effect');
-- Idempotent; a different choice is a conflict with the stored one; still one quote.
select pg_temp.expect(pg_temp.choose('t-o1', 'middle') ->> 'outcome' = 'chose', 'same choice again');
select pg_temp.expect((pg_temp.choose('t-o1', 'top', 465000) ->> 'outcome') = 'conflict'
  and (pg_temp.choose('t-o1', 'top', 465000) ->> 'option_key') = 'middle', 'a different choice is a conflict');
select pg_temp.expect(pg_temp.choose('t-o1', 'declined') ->> 'outcome' = 'conflict', 'and so is a no');
select pg_temp.expect((select count(*) from public.quote_versions where estimate_id = pg_temp.e('opt1')) = 1, 'one quote');
-- The estimate's yes does not apply; the round 13 machinery is unchanged for range estimates.
select private.record_view(pg_temp.h('t-o2'));
select pg_temp.expect(private.respond_to_link(pg_temp.h('t-o2'), 'wants_quote', null) ->> 'outcome' = 'options_estimate', 'no yes on options');
select pg_temp.expect(private.respond_to_link(pg_temp.h('t-r'), 'wants_quote', null) ->> 'outcome' = 'answered', 'range yes still works');

-- Decline the second job; numbering continues on the third.
select pg_temp.expect(pg_temp.choose('t-o2', 'declined', 0, 'Too dear') ->> 'outcome' = 'answered', 'declined');
select pg_temp.expect(not exists (select 1 from public.quote_versions where estimate_id = pg_temp.e('opt2')), 'no quote on a no');
select private.record_view(pg_temp.h('t-o3'));
select pg_temp.expect((pg_temp.choose('t-o3', 'top', 465000) -> 'quote' ->> 'quote_number')::int = 2, 'Q-0002');

-- A quote sent by hand first: the choice is refused (the price is set).
select pg_temp.publish('handquote', 't-hq', pg_temp.opts());
select private.record_view(pg_temp.h('t-hq'));
select private.publish_quote('f2000000-0000-4000-8000-00000000000a', pg_temp.e('handquote'),
  (select current_version_id from public.estimates where id = pg_temp.e('handquote')), gen_random_uuid(),
  pg_temp.h('q-hand'), 500000, null, 'VAT included', (now() at time zone 'Europe/Dublin')::date + 30, null, '{}', null, 'share');
select pg_temp.expect(pg_temp.choose('t-hq', 'basic', 420000) ->> 'outcome' = 'quote_sent', 'a hand quote stops the choice');

-- An updated quote by hand replaces the automatic one.
select private.publish_quote('f2000000-0000-4000-8000-00000000000a', pg_temp.e('opt1'),
  (select current_version_id from public.estimates where id = pg_temp.e('opt1')), gen_random_uuid(),
  pg_temp.h('q-update'), 455000, null, 'VAT included', (now() at time zone 'Europe/Dublin')::date + 30, null, '{}', null, 'share');
select pg_temp.expect((select count(*) from public.quote_links where estimate_id = pg_temp.e('opt1') and revoked_at is null) = 1
  and (select (select version_number from public.quote_versions where id = ql.quote_version_id) from public.quote_links ql
       where estimate_id = pg_temp.e('opt1') and revoked_at is null) = 2, 'the hand update replaces the automatic quote');

-- The email: the choice with its quote.
select pg_temp.expect((select private.claim_response_email((select (r ->> 'response_id')::uuid from c1)) ->> 'deposit_cents')::bigint = 44000,
  'email carries the deposit');

-- RLS and the tradesman's reads.
set local role authenticated;
set local request.jwt.claims = '{"sub": "f2000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect((select count(*) from public.estimate_version_options) = 4, 'owner reads the options');
select pg_temp.expect((select string_agg(quote_number || ':' || state || ':' || origin || ':' || coalesce(option_name, '-'), ',' order by quote_number)
  from public.quote_summaries() where origin = 'customer_choice') = 'Q-0002:accepted:customer_choice:Premium',
  'the latest quote per job: Q-0002 automatic (opt1''s latest is the hand update)');
select pg_temp.expect((select string_agg(option_key, ',' order by option_key) from public.estimate_responses where answer = 'chose')
  = 'middle,top', 'the choices read with their options');
set local request.jwt.claims = '{"sub": "f2000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect((select count(*) from public.estimate_version_options) = 0, 'B reads none');
reset role;
set local role anon;
select pg_temp.expect_error($$select count(*) from public.estimate_version_options$$, '42501');
select pg_temp.expect_error($$select private.choose_option('x', 'basic', null, 'y', '{}', current_date)$$, '42501');
reset role;

rollback;
