-- The deposit rule (round 16): the automatic quote takes the deposit stored with the chosen option
-- (25%, materials, 0%), a version sent before carries 10%, the rule cannot change after sending,
-- and the summaries return it. Rolled back; the test trader is @example.com.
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
grant execute on function pg_temp.expect(boolean, text) to authenticated;

insert into auth.users (id, email, aud, role)
values ('f3000000-0000-4000-8000-00000000000a', 'deposit@example.com', 'authenticated', 'authenticated');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('f3100000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('f3000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:deposit',
  'f3100000-0000-4000-8000-000000000001');

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('pct25'), ('materials'), ('zero'), ('older');
insert into public.estimates (id, owner_id) select id, 'f3000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
-- Options as the publish stores them: €9,500 / €10,000 / €10,450 with each option's deposit.
create function pg_temp.opts(p_rule jsonb, d1 jsonb, d2 jsonb, d3 jsonb) returns jsonb language sql as $$
  select jsonb_build_object('ruleVersion', 'v2', 'copyVersion', 'test', 'trade', 'general',
    'depositRule', p_rule, 'items', jsonb_build_array(
      jsonb_build_object('key', 'basic', 'name', 'Standard', 'summary', 's', 'points', '[]'::jsonb, 'priceCents', 950000, 'deposit', d1),
      jsonb_build_object('key', 'middle', 'name', 'Upgraded', 'summary', 's', 'points', '[]'::jsonb, 'priceCents', 1000000, 'deposit', d2),
      jsonb_build_object('key', 'top', 'name', 'Premium', 'summary', 's', 'points', '[]'::jsonb, 'priceCents', 1045000, 'deposit', d3)))
$$;
create function pg_temp.publish(p_est text, p_token text, p_options jsonb) returns jsonb language sql as $$
  select private.publish_estimate_with_options('f3000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 950000, 950000, 1045000,
    '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share', p_options)
$$;
create function pg_temp.choose(p_token text, p_choice text, p_price bigint) returns jsonb language sql as $$
  select private.choose_option(pg_temp.h(p_token), p_choice, null, pg_temp.h('q-' || p_token),
    jsonb_build_object('priceCents', p_price), (now() at time zone 'Europe/Dublin')::date + 30)
$$;

select pg_temp.publish('pct25', 't-25', pg_temp.opts('{"mode": "percent", "pct": 25}',
  '{"pct": 25, "cents": 237500}', '{"pct": 25, "cents": 250000}', '{"pct": 25, "cents": 261250}'));
select pg_temp.publish('materials', 't-m', pg_temp.opts('{"mode": "materials"}',
  '{"pct": null, "cents": 120000}', '{"pct": null, "cents": 120000}', '{"pct": null, "cents": 120000}'));
select pg_temp.publish('zero', 't-0', pg_temp.opts('{"mode": "percent", "pct": 0}',
  '{"pct": 0, "cents": 0}', '{"pct": 0, "cents": 0}', '{"pct": 0, "cents": 0}'));
select private.publish_estimate_with_options('f3000000-0000-4000-8000-00000000000a', pg_temp.e('older'),
  gen_random_uuid(), pg_temp.h('t-old'), 'margin-v1', '{}', '{}', 950000, 950000, 1045000,
  '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share',
  '{"ruleVersion": "v1", "copyVersion": "test", "trade": "general", "items": [
    {"key": "basic", "name": "Standard", "summary": "s", "points": [], "priceCents": 950000},
    {"key": "middle", "name": "Upgraded", "summary": "s", "points": [], "priceCents": 1000000},
    {"key": "top", "name": "Premium", "summary": "s", "points": [], "priceCents": 1045000}]}');
select private.record_view(pg_temp.h(t)) from unnest(array['t-25', 't-m', 't-0', 't-old']) t;

-- 25%: €9,500 basic carries €2,375.
create temp table c25 as select pg_temp.choose('t-25', 'basic', 950000) as r;
select pg_temp.expect((select r -> 'quote' ->> 'deposit_mode' = 'percent' and (r -> 'quote' ->> 'deposit_pct')::int = 25
  and (r -> 'quote' ->> 'deposit_cents')::bigint = 237500 from c25), '25% of €9,500 is €2,375');
-- Materials: the same €1,200 on any option, no percentage.
create temp table cm as select pg_temp.choose('t-m', 'top', 1045000) as r;
select pg_temp.expect((select r -> 'quote' ->> 'deposit_mode' = 'materials' and r -> 'quote' ->> 'deposit_pct' is null
  and (r -> 'quote' ->> 'deposit_cents')::bigint = 120000 from cm), 'materials €1,200, no percentage');
-- 0%: a zero deposit, stated as zero.
create temp table c0 as select pg_temp.choose('t-0', 'middle', 1000000) as r;
select pg_temp.expect((select (r -> 'quote' ->> 'deposit_pct')::int = 0 and (r -> 'quote' ->> 'deposit_cents')::bigint = 0 from c0), '0%');
-- A version sent before round 16: 10%.
create temp table co as select pg_temp.choose('t-old', 'middle', 1000000) as r;
select pg_temp.expect((select (r -> 'quote' ->> 'deposit_pct')::int = 10 and (r -> 'quote' ->> 'deposit_cents')::bigint = 100000
  and r -> 'quote' ->> 'deposit_mode' = 'percent' from co), 'older versions keep 10%');

-- The rule is stored with the version and cannot change.
select pg_temp.expect_error($$update public.estimate_version_options set options = options || '{"depositRule": {"mode": "percent", "pct": 50}}'$$, '42501');

-- The quote read, the email and the summaries carry it.
select pg_temp.expect((select private.read_quote_link(l.id, false) ->> 'deposit_mode' from public.quote_links l
  where l.estimate_id = pg_temp.e('materials')) = 'materials', 'quote read');
select pg_temp.expect(private.claim_response_email((select (r ->> 'response_id')::uuid from c25)) ->> 'deposit_pct' = '25'
  or private.claim_response_email((select (r ->> 'response_id')::uuid from c25)) is null, 'email claim has the rule (null: no business email)');
set local role authenticated;
set local request.jwt.claims = '{"sub": "f3000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect((select string_agg(coalesce(deposit_mode, '-') || ':' || coalesce(deposit_pct::text, '-') || ':' || deposit_cents,
  ',' order by deposit_cents) from public.quote_summaries()) = 'percent:0:0,percent:10:100000,materials:-:120000,percent:25:237500',
  'summaries');
reset role;

rollback;
