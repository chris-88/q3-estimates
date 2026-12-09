-- The payment plan (round 17): the chosen option's stored plan is copied to the automatic quote
-- and returned by the quote read; versions from before and hand quotes carry none; a trader quote
-- cannot carry one. Rolled back; @example.com.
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

insert into auth.users (id, email, aud, role)
values ('f5000000-0000-4000-8000-00000000000a', 'plan@example.com', 'authenticated', 'authenticated');
create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('planned'), ('older'), ('hand');
insert into public.estimates (id, owner_id) select id, 'f5000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Europe/Dublin')::date $$;
create function pg_temp.item(p_key text, p_price bigint, p_plan jsonb) returns jsonb language sql as $$
  select jsonb_build_object('key', p_key, 'name', p_key, 'summary', 's', 'points', '[]'::jsonb, 'priceCents', p_price,
    'deposit', jsonb_build_object('pct', 10, 'cents', p_price / 10)) || coalesce(jsonb_build_object('plan', p_plan), '{}'::jsonb)
$$;
create function pg_temp.publish(p_est text, p_token text, p_plans boolean) returns jsonb language sql as $$
  select private.publish_estimate_with_options('f5000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 950000, 950000, 1045000,
    '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share',
    jsonb_build_object('ruleVersion', 'v2', 'copyVersion', 't', 'trade', 'general', 'jobWeeks', 6,
      'depositRule', '{"mode": "percent", "pct": 10}'::jsonb, 'items', jsonb_build_array(
        pg_temp.item('basic', 950000, case when p_plans then '{"version": "deposit-halfway-hold5-over-4-weeks-v1", "lines": [
          {"key": "deposit", "cents": 95000}, {"key": "halfway", "cents": 403750}, {"key": "completion", "cents": 451250}]}'::jsonb end),
        pg_temp.item('middle', 1000000, case when p_plans then '{"version": "deposit-halfway-hold5-over-4-weeks-v1", "lines": [
          {"key": "deposit", "cents": 100000}, {"key": "halfway", "cents": 425000}, {"key": "completion", "cents": 475000}]}'::jsonb end),
        pg_temp.item('top', 1045000, case when p_plans then '{"version": "v1", "lines": []}'::jsonb end))))
$$;

select pg_temp.publish('planned', 't-p', true), pg_temp.publish('older', 't-o', false);
select private.record_view(pg_temp.h('t-p')), private.record_view(pg_temp.h('t-o'));
select private.choose_option(pg_temp.h('t-p'), 'middle', null, pg_temp.h('q-p'), '{"priceCents": 1000000}', pg_temp.today() + 30);
select private.choose_option(pg_temp.h('t-o'), 'middle', null, pg_temp.h('q-o'), '{"priceCents": 1000000}', pg_temp.today() + 30);

select pg_temp.expect((select payment_plan -> 'lines' = '[{"key": "deposit", "cents": 100000}, {"key": "halfway", "cents": 425000},
  {"key": "completion", "cents": 475000}]'::jsonb from public.quote_versions where estimate_id = pg_temp.e('planned')),
  'the chosen option''s plan is copied to the quote: 1,000 / 4,250 / 4,750');
select pg_temp.expect((select private.read_quote_link(l.id, false) -> 'payment_plan' ->> 'version' from public.quote_links l
  where l.estimate_id = pg_temp.e('planned')) = 'deposit-halfway-hold5-over-4-weeks-v1', 'the quote read returns it');
select pg_temp.expect((select payment_plan is null from public.quote_versions where estimate_id = pg_temp.e('older')),
  'a version from before carries no plan');

-- A hand quote has none, and cannot be given one.
select pg_temp.publish('hand', 't-h', true);
select private.publish_quote('f5000000-0000-4000-8000-00000000000a', pg_temp.e('hand'),
  (select current_version_id from public.estimates where id = pg_temp.e('hand')), gen_random_uuid(),
  pg_temp.h('q-h'), 500000, null, 'VAT included', pg_temp.today() + 30, null, '{}', null, 'share');
select pg_temp.expect((select payment_plan is null from public.quote_versions where estimate_id = pg_temp.e('hand')), 'hand quote: none');
select pg_temp.expect_error($$insert into public.quote_versions (estimate_id, owner_id, estimate_version_id, quote_number,
  version_number, publish_key, price_cents, tax_label, valid_until, snapshot, payment_plan)
  select estimate_id, owner_id, estimate_version_id, 99, 9, gen_random_uuid(), 1, 'x', current_date + 1, '{}', '{"lines": []}'
  from public.quote_versions where estimate_id = (select id from est where name = 'hand')$$, '23514');

rollback;
