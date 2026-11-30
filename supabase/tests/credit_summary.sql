-- The credit_summary read model: the trader's own figures only, matching the ledger; anon none.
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
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text) to anon, authenticated;
create temp table s (who text primary key, summary jsonb);
grant select, insert on s to authenticated;

insert into auth.users (id, email, aud, role)
values ('b1000000-0000-4000-8000-00000000000a', 'summary-a@example.com', 'authenticated', 'authenticated'),
       ('b1000000-0000-4000-8000-00000000000b', 'summary-b@example.com', 'authenticated', 'authenticated');
insert into public.estimates (id, owner_id)
values ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-00000000000a');
select private.ledger_append('b1000000-0000-4000-8000-00000000000a', 'bonus', 10000000, 'bonus:summary-a');
insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free,
  billable_micros, charge_state, completed_at)
values (gen_random_uuid(), 'b1000000-0000-4000-8000-00000000000a', 'b2000000-0000-4000-8000-000000000001',
  'text', 'succeeded', true, 10000, 'free', now()),
  (gen_random_uuid(), 'b1000000-0000-4000-8000-00000000000a', 'b2000000-0000-4000-8000-000000000001',
  'text', 'failed', true, 0, 'none', now());

set local role authenticated;
set local request.jwt.claims = '{"sub": "b1000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
insert into s select 'a', public.credit_summary();
set local request.jwt.claims = '{"sub": "b1000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
insert into s select 'b', public.credit_summary();
set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error('select public.credit_summary()', '42501');
reset role;

select pg_temp.expect((select summary ->> 'balanceMicros' from s where who = 'a') = '10000000', 'A balance');
select pg_temp.expect((select summary ->> 'availableMicros' from s where who = 'a') = '10000000', 'A available');
select pg_temp.expect((select summary ->> 'freeDraftsRemaining' from s where who = 'a') = '3', 'A has sent nothing: 3 free estimates left');
select pg_temp.expect((select summary ->> 'pricePerEstimateMicros' from s where who = 'a') = '1000000', '€1 per estimate');
select pg_temp.expect((select summary ->> 'estimatesCovered' from s where who = 'a') = '10', '€10 covers 10 estimates');
select pg_temp.expect((select summary -> 'estimates' -> 0 ->> 'charge' from s where who = 'a') = 'not_sent', 'not sent yet');
select pg_temp.expect((select (summary ->> 'freeAllowanceApplies')::boolean from s where who = 'a'), 'A free allowance applies');
select pg_temp.expect((select summary -> 'estimates' -> 0 ->> 'usageMicros' from s where who = 'a') = '10000', 'A usage for the estimate');
select pg_temp.expect((select summary -> 'estimates' -> 0 ->> 'operations' from s where who = 'a') = '1', 'failed operations not counted');
select pg_temp.expect((select summary ->> 'balanceMicros' from s where who = 'b') = '0', 'B sees only her own (zero)');
select pg_temp.expect((select jsonb_array_length(summary -> 'estimates') from s where who = 'b') = 0, 'B sees no estimates of A');
select pg_temp.expect((select summary ->> 'tariffVersion' from s where who = 'b') = 'v1-flat-eur1', 'tariff version');
select pg_temp.expect((select summary ? 'salesEnabled' from s where who = 'a'), 'salesEnabled is reported');

-- salesEnabled follows what the functions last reported, and goes false when that is stale.
select private.set_flag('sales_enabled', true);
select pg_temp.expect(private.sales_enabled(), 'sales on');
update private.service_flags set updated_at = now() - interval '16 minutes' where key = 'sales_enabled';
select pg_temp.expect(not private.sales_enabled(), 'a stale report reads as off');
select private.set_flag('sales_enabled', false);
select pg_temp.expect(not private.sales_enabled(), 'sales off');
set local role authenticated;
select pg_temp.expect_error('select private.set_flag(''sales_enabled'', true)', '42501');
reset role;

rollback;
