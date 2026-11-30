-- The tariff and billing of AI operations: the charge rule, frozen rates, free and paid
-- operations, failures never billed, retries never charged twice, and the daily caps. Rolled
-- back; the test trader is @example.com.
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

-- The active tariff is the placeholder, not approved.
select pg_temp.expect((select version from private.active_tariff()) = 'v0-placeholder', 'placeholder is active');
select pg_temp.expect(not (select approved from private.active_tariff()), 'placeholder is not approved');
select pg_temp.expect((select audio_micros_per_second = 0 from private.active_tariff()), 'audio is not priced');

-- The audio bucket takes no uploads while audio is off.
select pg_temp.expect(not exists (select 1 from pg_policies where schemaname = 'storage'
  and tablename = 'objects' and policyname = 'owner uploads their audio'), 'no audio upload policy');

-- The charge rule.
select pg_temp.expect(private.operation_charge(private.active_tariff(),
  '{"audio_seconds": 120, "input_tokens": 10000, "output_tokens": 5000}') = 14000,
  '15,000 tokens cost 14,000 micro-euro; audio seconds are not priced (audio is off)');
select pg_temp.expect(private.operation_charge(private.active_tariff(),
  '{"input_tokens": 1000, "output_tokens": 300}') = 10000, 'a short text pass costs the minimum');
insert into public.tariffs (version, audio_micros_per_second, input_micros_per_million_tokens,
  output_micros_per_million_tokens, minimum_micros, max_operation_micros,
  cost_audio_micros_per_second, cost_input_micros_per_million_tokens,
  cost_output_micros_per_million_tokens, basis)
values ('v-test', 0.5, 400000, 0, 0, 1, 0, 0, 0, 'test');
select pg_temp.expect(private.operation_charge((select t from public.tariffs t where version = 'v-test'),
  '{"input_tokens": 1}') = 1, 'a fraction of a micro-euro rounds up');
select pg_temp.expect(private.operation_charge((select t from public.tariffs t where version = 'v-test'),
  '{"audio_seconds": 3}') = 2, '1.5 micro-euro rounds up to 2');

-- Rates are frozen; only the switches move.
select pg_temp.expect_error('update public.tariffs set audio_micros_per_second = 1 where version = ''v0-placeholder''', '42501');
select pg_temp.expect_error('delete from public.tariffs where version = ''v-test''', '42501');
update public.tariffs set approved = true where version = 'v-test';
select pg_temp.expect_error('update public.tariffs set active = true where version = ''v-test''', '23505');

-- A trader with three free drafts used, then a paid one.
insert into auth.users (id, email, aud, role)
values ('e0000000-0000-4000-8000-00000000000a', 'tariff@example.com', 'authenticated', 'authenticated');
create temp table est as select gen_random_uuid() as id, n from generate_series(1, 5) n;
insert into public.estimates (id, owner_id) select id, 'e0000000-0000-4000-8000-00000000000a' from est;
create temp table ops as select gen_random_uuid() as id, n from generate_series(1, 8) n;

create function pg_temp.claim(p_est integer, p_op integer) returns jsonb language sql as $$
  select private.claim_ai_operation('e0000000-0000-4000-8000-00000000000a',
    (select id from est where n = p_est), (select id from ops where n = p_op), 'text', null)
$$;
create function pg_temp.usage(p_op integer) returns public.ai_usage language sql as $$
  select * from public.ai_usage where operation_id = (select id from ops where n = p_op)
$$;

select pg_temp.expect((pg_temp.claim(1, 1) ->> 'free')::boolean, 'first draft is free');
select private.complete_ai_operation((select id from ops where n = 1),
  '{"extract_provider": "anthropic", "input_tokens": 1500, "output_tokens": 1000}', '{}');
select pg_temp.expect((select row(charge_state, billable_micros, tariff_version)::text from pg_temp.usage(1))
  = '(free,10000,v0-placeholder)', 'a free operation is priced but never charged');
select pg_temp.expect((pg_temp.usage(1)).actual_cost_micros = 605, 'provider cost is recorded (rounded)');

-- A failure is never billable, and its retry reuses the row.
select pg_temp.claim(2, 2);
select private.fail_ai_operation((select id from ops where n = 2), 'provider_500', '{"input_tokens": 900}');
select pg_temp.expect((select row(status, charge_state, billable_micros)::text from pg_temp.usage(2))
  = '(failed,none,0)', 'a failed operation is not billable');
select pg_temp.expect((pg_temp.claim(2, 2) ->> 'outcome') = 'claimed', 'retry of the failed operation');
select private.complete_ai_operation((select id from ops where n = 2), '{"input_tokens": 100}', '{}');
select pg_temp.claim(3, 3);
select private.complete_ai_operation((select id from ops where n = 3), '{"input_tokens": 100}', '{}');
select pg_temp.expect(private.free_drafts_remaining('e0000000-0000-4000-8000-00000000000a') = 0, 'three free drafts used');

-- The fourth estimate needs balance: none yet.
select pg_temp.expect((pg_temp.claim(4, 4) ->> 'outcome') = 'allowance_exhausted', 'no balance, no paid processing');
-- With €0.05 available it is still short of the €0.10 pre-processing cap.
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('e1000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('e0000000-0000-4000-8000-00000000000a', 'adjustment', 50000, 'adjust:tariff-test');
select pg_temp.expect((pg_temp.claim(4, 4) ->> 'outcome') = 'allowance_exhausted', 'short of the cap');
select private.ledger_append('e0000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:tariff-test',
  'e1000000-0000-4000-8000-000000000001');
select pg_temp.expect(not (pg_temp.claim(4, 4) ->> 'free')::boolean, 'a paid operation with balance');
select private.complete_ai_operation((select id from ops where n = 4),
  '{"input_tokens": 10000, "output_tokens": 5000}', '{"title": "t"}');
select pg_temp.expect((select row(charge_state, billable_micros)::text from pg_temp.usage(4)) = '(unbilled,14000)',
  'a paid operation accrues as unbilled');
-- A retry of the finished operation replays; nothing is charged again.
select pg_temp.expect((pg_temp.claim(4, 4) ->> 'outcome') = 'replay', 'replay');
select private.complete_ai_operation((select id from ops where n = 4), '{"audio_seconds": 999}', '{}');
select pg_temp.expect((pg_temp.usage(4)).billable_micros = 14000, 'a completed operation is not re-priced');
select pg_temp.expect(private.unbilled_micros('e0000000-0000-4000-8000-00000000000a') = 14000, 'unbilled total');
-- An estimate keeps its footing: more work on a free estimate stays free.
select pg_temp.expect((pg_temp.claim(1, 5) ->> 'free')::boolean, 'a free estimate stays free');

-- Daily caps: 30 operations, or €2 of charged usage, in 24 hours.
insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free,
  billable_micros, charge_state, error_code, completed_at, created_at)
select gen_random_uuid(), 'e0000000-0000-4000-8000-00000000000a', null,
  'text', 'failed', false, 0, 'none', 'test-fill', now() - interval '2 hours', now() - interval '2 hours'
from generate_series(1, 25);
select pg_temp.expect((pg_temp.claim(5, 6) ->> 'reason') = 'daily', 'thirty operations a day');
delete from public.ai_usage where error_code = 'test-fill';
insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free,
  billable_micros, charge_state, completed_at, created_at)
values (gen_random_uuid(), 'e0000000-0000-4000-8000-00000000000a', null, 'audio', 'succeeded', false,
  1990000, 'settled', now() - interval '3 hours', now() - interval '3 hours');
select pg_temp.expect((pg_temp.claim(5, 7) ->> 'reason') = 'daily', 'two euro a day');

-- Who may read tariffs.
set local role authenticated;
select pg_temp.expect((select count(*) from public.tariffs) >= 1, 'traders read the tariff');
select pg_temp.expect_error('update public.tariffs set approved = true', '42501');
set local role anon;
select pg_temp.expect_error('select * from public.tariffs', '42501');
reset role;

rollback;
