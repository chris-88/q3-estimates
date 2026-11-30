-- The tariff: v1-flat-eur1 is active and approved (€1 per delivered estimate), v0-placeholder is
-- retired with its rates untouched, rates are frozen, readings cost the trader nothing and need no
-- balance, failures and retries are never charged, and the reading caps hold (no spend cap).
-- The €1 hold, settle and release are in reserve.sql. Rolled back; the trader is @example.com.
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
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text) to anon, authenticated;

-- The active tariff.
select pg_temp.expect((select row(version, approved, per_delivered_estimate_micros)::text from private.active_tariff())
  = '(v1-flat-eur1,t,1000000)', 'v1-flat-eur1 is active and approved, €1 per estimate');
select pg_temp.expect(private.price_per_estimate() = 1000000, 'the price');
select pg_temp.expect((select row(active, approved, audio_micros_per_second, input_micros_per_million_tokens)::text
  from public.tariffs where version = 'v0-placeholder') = '(f,f,0.0000,400000.0000)', 'v0 retired, rates untouched');
select pg_temp.expect((select count(*) from public.tariffs where active) = 1, 'one active tariff');

-- Readings are priced at nothing for the trader.
select pg_temp.expect(private.operation_charge(private.active_tariff(),
  '{"input_tokens": 100000, "output_tokens": 50000}') = 0, 'a reading costs the trader nothing');
select pg_temp.expect(round(private.usage_amount(private.active_tariff(),
  '{"input_tokens": 1000000, "output_tokens": 0}', 'cost')) = 93000, 'our cost per million input tokens');

-- Rates are frozen; only the switches move; one active at a time.
select pg_temp.expect_error('update public.tariffs set per_delivered_estimate_micros = 1 where version = ''v1-flat-eur1''', '42501');
select pg_temp.expect_error('delete from public.tariffs where version = ''v0-placeholder''', '42501');
select pg_temp.expect_error('update public.tariffs set active = true where version = ''v0-placeholder''', '23505');

-- A trader with no balance reads freely; failures and retries never charge.
insert into auth.users (id, email, aud, role)
values ('e0000000-0000-4000-8000-00000000000a', 'tariff@example.com', 'authenticated', 'authenticated');
create temp table est as select gen_random_uuid() as id, n from generate_series(1, 6) n;
insert into public.estimates (id, owner_id) select id, 'e0000000-0000-4000-8000-00000000000a' from est;
create temp table ops as select gen_random_uuid() as id, n from generate_series(1, 8) n;
create function pg_temp.claim(p_est integer, p_op integer) returns jsonb language sql as $$
  select private.claim_ai_operation('e0000000-0000-4000-8000-00000000000a',
    (select id from est where n = p_est), (select id from ops where n = p_op), 'text', null)
$$;
create function pg_temp.usage(p_op integer) returns public.ai_usage language sql as $$
  select * from public.ai_usage where operation_id = (select id from ops where n = p_op)
$$;

select pg_temp.claim(n, n) from generate_series(1, 4) n;
select pg_temp.expect((select count(*) from public.ai_usage where owner_id = 'e0000000-0000-4000-8000-00000000000a') = 4,
  'four readings with no balance at all');
select private.complete_ai_operation((select id from ops where n = 1),
  '{"extract_provider": "anthropic", "input_tokens": 1500, "output_tokens": 1000}', '{}');
select pg_temp.expect((select row(free, charge_state, billable_micros, tariff_version)::text from pg_temp.usage(1))
  = '(f,none,0,v1-flat-eur1)', 'recorded, not charged');
select pg_temp.expect((pg_temp.usage(1)).actual_cost_micros = 605, 'our cost recorded (rounded)');
select private.fail_ai_operation((select id from ops where n = 2), 'provider_500', '{"input_tokens": 900}');
select pg_temp.expect((select row(status, charge_state, billable_micros)::text from pg_temp.usage(2)) = '(failed,none,0)', 'a failure is not charged');
select pg_temp.expect((pg_temp.claim(2, 2) ->> 'outcome') = 'claimed', 'a failed operation can be retried');
select pg_temp.expect((select count(*) from public.ai_usage where operation_id = (select id from ops where n = 2)) = 1, 'same row');
select pg_temp.expect((pg_temp.claim(1, 1) ->> 'outcome') = 'replay', 'a finished operation replays');
select private.complete_ai_operation((select id from ops where n = 1), '{"input_tokens": 999999}', '{}');
select pg_temp.expect((pg_temp.usage(1)).input_tokens = 1500, 'a finished operation is never re-priced');

-- No spend cap any more: €5 of old charged usage today does not block a reading.
insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free, billable_micros,
  charge_state, completed_at, created_at)
values (gen_random_uuid(), 'e0000000-0000-4000-8000-00000000000a', null, 'text', 'succeeded', false, 5000000,
  'settled', now() - interval '3 hours', now() - interval '3 hours');
select pg_temp.expect((pg_temp.claim(5, 5) ->> 'outcome') = 'claimed', 'no daily spend cap');

-- The operation caps stay: 30 a day.
insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free, charge_state,
  error_code, completed_at, created_at)
select gen_random_uuid(), 'e0000000-0000-4000-8000-00000000000a', null, 'text', 'failed', false, 'none',
  'test-fill', now() - interval '2 hours', now() - interval '2 hours'
from generate_series(1, 25);
select pg_temp.expect((pg_temp.claim(6, 6) ->> 'reason') = 'daily', 'thirty readings a day');

-- Who may read tariffs.
set local role authenticated;
select pg_temp.expect((select count(*) from public.tariffs) >= 2, 'traders read the tariffs');
select pg_temp.expect_error('update public.tariffs set approved = true', '42501');
set local role anon;
select pg_temp.expect_error('select * from public.tariffs', '42501');
reset role;

rollback;
