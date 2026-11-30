-- Scheduled maintenance: the cron jobs exist, expiry marks unviewed links' estimates as expired,
-- and the cron secret stays out of reach. Rolled back; the test trader is @example.com.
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
grant execute on function pg_temp.expect_error(text, text) to anon, authenticated;

select pg_temp.expect(
  (select count(*) from cron.job where jobname in ('q3e-maintenance', 'q3e-cleanup')) = 2,
  'both cron jobs are scheduled');
select pg_temp.expect(private.cron_secret() ~ '^[0-9a-f]{64}$', 'the cron secret exists');

insert into auth.users (id, email, aud, role)
values ('c0000000-0000-4000-8000-00000000000c', 'maint@example.com', 'authenticated', 'authenticated');
insert into public.estimates (id, owner_id)
values ('c1000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-00000000000c'),
       ('c1000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-00000000000c');

select private.publish_estimate('c0000000-0000-4000-8000-00000000000c',
  'c1000000-0000-4000-8000-000000000001', gen_random_uuid(), encode(sha256('m-one'), 'hex'),
  'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share');
select private.publish_estimate('c0000000-0000-4000-8000-00000000000c',
  'c1000000-0000-4000-8000-000000000002', gen_random_uuid(), encode(sha256('m-two'), 'hex'),
  'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share');
-- Both links are past their 30 days; the second was viewed first.
select private.record_view(encode(sha256('m-two'), 'hex'));
update public.share_links set expires_at = now() - interval '1 minute'
  where owner_id = 'c0000000-0000-4000-8000-00000000000c';

select pg_temp.expect((private.run_maintenance() ->> 'expired')::int = 1, 'one estimate expires');
select pg_temp.expect(
  (select state from public.estimates where id = 'c1000000-0000-4000-8000-000000000001') = 'expired',
  'the unviewed estimate is expired');
select pg_temp.expect(
  (select state from public.estimates where id = 'c1000000-0000-4000-8000-000000000002') = 'evidenced',
  'a viewed estimate keeps its evidence');
select pg_temp.expect((private.run_maintenance() ->> 'expired')::int = 0, 'expiry runs once');

-- Without the functions key in Vault the cleanup request is a no-op, never an error.
select pg_temp.expect(
  private.request_cleanup() is null
    or exists (select 1 from vault.secrets where name = 'q3e_functions_key'),
  'cleanup waits for the key');

set local role authenticated;
select pg_temp.expect_error('select private.cron_secret()', '42501');
select pg_temp.expect_error('select private.run_maintenance()', '42501');
set local role anon;
select pg_temp.expect_error('select private.request_cleanup()', '42501');
reset role;

rollback;
