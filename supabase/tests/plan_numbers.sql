-- The planning numbers on businesses: defaults, bounds, owner-only, never public, never in a
-- published estimate or the admin list. Rolled back; the test traders are @example.com.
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
create function pg_temp.affected(p_sql text) returns bigint language plpgsql as $$
declare v bigint;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end;
$$;
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text),
  pg_temp.affected(text) to anon, authenticated;

insert into auth.users (id, email, aud, role) values
  ('b6000000-0000-4000-8000-00000000000a', 'plan-a@example.com', 'authenticated', 'authenticated'),
  ('b6000000-0000-4000-8000-00000000000b', 'plan-b@example.com', 'authenticated', 'authenticated');

set local role authenticated;
set local request.jwt.claims = '{"sub": "b6000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
insert into public.businesses (owner_id, name, email, tax_mode)
values ('b6000000-0000-4000-8000-00000000000a', 'Plan A Joinery', 'a@example.com', 'none');
select pg_temp.expect((select row(plan_days_per_month, plan_weeks_off)::text from public.businesses) = '(20,0)', 'defaults 20 and 0');
select pg_temp.expect(pg_temp.affected('update public.businesses set plan_days_per_month = 16, plan_weeks_off = 4') = 1, 'owner writes them');
select pg_temp.expect_error('update public.businesses set plan_days_per_month = 0', '23514');
select pg_temp.expect_error('update public.businesses set plan_days_per_month = 32', '23514');
select pg_temp.expect_error('update public.businesses set plan_weeks_off = -1', '23514');
select pg_temp.expect_error('update public.businesses set plan_weeks_off = 52', '23514');
select pg_temp.expect_error('update public.businesses set plan_weeks_off = null', '23502');

set local request.jwt.claims = '{"sub": "b6000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect(pg_temp.affected('update public.businesses set plan_days_per_month = 31') = 0, 'B cannot change A''s');
set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error('select plan_days_per_month from public.businesses', '42501');
reset role;

-- Not in the admin list's columns.
select pg_temp.expect(not exists (
  select 1 from unnest((select proargnames from pg_proc where proname = 'admin_traders'
    and pronamespace = 'public'::regnamespace)) n where n like 'plan%'), 'not in admin_traders');

-- A published estimate's snapshot carries none of it (the snapshot is built from named fields).
insert into public.estimates (id, owner_id) values ('b7000000-0000-4000-8000-000000000001', 'b6000000-0000-4000-8000-00000000000a');
select private.publish_estimate('b6000000-0000-4000-8000-00000000000a', 'b7000000-0000-4000-8000-000000000001',
  gen_random_uuid(), encode(sha256('plan-1'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1,
  '{"business": {"name": "Plan A Joinery"}}', null, 'share');
select pg_temp.expect(private.resolve_link(encode(sha256('plan-1'), 'hex'))::text !~ '(plan_|days_per|weeks_off)', 'not on the public path');

rollback;
