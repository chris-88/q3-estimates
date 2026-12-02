-- Onboarding columns on businesses: a row is insertable with only a name and completed step by
-- step; setup_done_at and default_price_mode are owner-only and never public. Rolled back; the
-- test traders are @example.com.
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

-- Existing businesses were backfilled: none is left in setup.
select pg_temp.expect(not exists (select 1 from public.businesses where setup_done_at is null), 'existing rows backfilled');

insert into auth.users (id, email, aud, role) values
  ('b8000000-0000-4000-8000-00000000000a', 'onb-a@example.com', 'authenticated', 'authenticated'),
  ('b8000000-0000-4000-8000-00000000000b', 'onb-b@example.com', 'authenticated', 'authenticated');

set local role authenticated;
set local request.jwt.claims = '{"sub": "b8000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
-- Step 1: only a name.
insert into public.businesses (owner_id, name) values ('b8000000-0000-4000-8000-00000000000a', 'Onboarding Roofing');
select pg_temp.expect((select row(setup_done_at is null, default_price_mode)::text from public.businesses) = '(t,detailed)', 'starts in setup, detailed');
-- Then one answer per step.
select pg_temp.expect(pg_temp.affected('update public.businesses set phone = ''087 000 0002''') = 1, 'step: phone');
select pg_temp.expect(pg_temp.affected('update public.businesses set daily_rate_cents = 30000') = 1, 'step: daily pay');
select pg_temp.expect(pg_temp.affected('update public.businesses set default_price_mode = ''single''') = 1, 'step: price mode');
select pg_temp.expect(pg_temp.affected('update public.businesses set tax_mode = ''none''') = 1, 'step: VAT');
select pg_temp.expect(pg_temp.affected('update public.businesses set setup_done_at = now()') = 1, 'done');
select pg_temp.expect_error('update public.businesses set default_price_mode = ''markup''', '23514');
select pg_temp.expect_error('update public.businesses set default_price_mode = null', '23502');
-- VAT "plus" needs its rate in the same write (businesses_plus_needs_rate).
select pg_temp.expect_error('update public.businesses set tax_mode = ''plus''', '23514');
select pg_temp.expect(pg_temp.affected('update public.businesses set tax_mode = ''plus'', tax_rate_pct = 23') = 1, 'plus with its rate');

set local request.jwt.claims = '{"sub": "b8000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect(pg_temp.affected('update public.businesses set setup_done_at = null, default_price_mode = ''detailed''') = 0, 'B cannot change A''s');
set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error('select setup_done_at, default_price_mode from public.businesses', '42501');
reset role;

select pg_temp.expect(not exists (
  select 1 from unnest((select proargnames from pg_proc where proname = 'admin_traders'
    and pronamespace = 'public'::regnamespace)) n where n in ('setup_done_at', 'default_price_mode')), 'not in admin_traders');

insert into public.estimates (id, owner_id) values ('b9000000-0000-4000-8000-000000000001', 'b8000000-0000-4000-8000-00000000000a');
select private.publish_estimate('b8000000-0000-4000-8000-00000000000a', 'b9000000-0000-4000-8000-000000000001',
  gen_random_uuid(), encode(sha256('onb-1'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1,
  '{"business": {"name": "Onboarding Roofing"}}', null, 'share');
select pg_temp.expect(private.resolve_link(encode(sha256('onb-1'), 'hex'))::text !~ '(setup_done|default_price_mode)', 'not on the public path');

rollback;
