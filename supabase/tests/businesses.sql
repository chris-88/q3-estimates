-- Access checks for public.businesses and the `logos` bucket, run against the real database inside
-- one transaction that is always rolled back: nothing it creates survives. Run with
-- `npm run test:db`. Any failed expectation raises and psql exits non-zero (ON_ERROR_STOP).
begin;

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

create function pg_temp.expect(p_ok boolean, p_what text) returns void
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'expectation failed: %', p_what;
  end if;
end;
$$;

-- Two traders. A = ...b1, B = ...b2.
insert into auth.users (id, aud, role, email)
values
  ('00000000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'trader-a@example.com'),
  ('00000000-0000-4000-8000-0000000000b2', 'authenticated', 'authenticated', 'trader-b@example.com');

-- -------------------------------------------------------------------------------------------
-- Trader A sets up and uploads a logo.
-- -------------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub": "00000000-0000-4000-8000-0000000000b1", "role": "authenticated"}', true);

insert into public.businesses (owner_id, name, initials, tax_mode)
values ('00000000-0000-4000-8000-0000000000b1', 'A Plastering', 'AP', 'none');
insert into storage.objects (bucket_id, name, owner)
values ('logos', '00000000-0000-4000-8000-0000000000b1/logo-1.png', '00000000-0000-4000-8000-0000000000b1');

update public.businesses set logo_path = '00000000-0000-4000-8000-0000000000b1/logo-1.png';
select pg_temp.expect((select count(*) from public.businesses) = 1, 'A sees their own row');
select pg_temp.expect((select count(*) from storage.objects where bucket_id = 'logos') = 1, 'A sees their logo');

-- A cannot create a row for B, nor upload into B's folder.
select pg_temp.expect_error(
  'insert into public.businesses (owner_id, name) values (''00000000-0000-4000-8000-0000000000b2'', ''Fake'')',
  '42501');
select pg_temp.expect_error(
  'insert into storage.objects (bucket_id, name) values (''logos'', ''00000000-0000-4000-8000-0000000000b2/x.png'')',
  '42501');
-- A cannot hand the row to B, or point the logo outside their folder.
select pg_temp.expect_error(
  'update public.businesses set owner_id = ''00000000-0000-4000-8000-0000000000b2''', '42501');
select pg_temp.expect_error(
  'update public.businesses set logo_path = ''00000000-0000-4000-8000-0000000000b2/x.png''', '23514');
-- No deletes from the app.
select pg_temp.expect_error('delete from public.businesses', '42501');

-- Validation.
select pg_temp.expect_error('update public.businesses set tax_mode = ''plus''', '23514');
select pg_temp.expect_error('update public.businesses set tax_mode = ''sometimes''', '23514');
select pg_temp.expect_error('update public.businesses set profit_pct = 100', '23514');
select pg_temp.expect_error('update public.businesses set range_pct = -1', '23514');
select pg_temp.expect_error('update public.businesses set name = ''  ''', '23514');
update public.businesses set tax_mode = 'plus', tax_rate_pct = 13.5, profit_pct = 20, range_pct = 10;

-- -------------------------------------------------------------------------------------------
-- Trader B: sees and changes nothing of A's.
-- -------------------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub": "00000000-0000-4000-8000-0000000000b2", "role": "authenticated"}', true);

select pg_temp.expect((select count(*) from public.businesses) = 0, 'B cannot read A''s row');
select pg_temp.expect(
  (select count(*) from storage.objects where bucket_id = 'logos') = 0, 'B cannot read A''s logo');

create temp table changed (n integer);
grant all on changed to authenticated;
with u as (update public.businesses set name = 'Taken' returning 1)
insert into changed select count(*) from u;
select pg_temp.expect((select n from changed) = 0, 'B cannot change A''s row');
delete from changed;
with u as (update storage.objects set name = name returning 1)
insert into changed select count(*) from u;
select pg_temp.expect((select n from changed) = 0, 'B cannot replace A''s logo');
-- Deletes: storage refuses direct SQL deletes for everyone (storage.protect_delete), and the
-- delete policy is scoped to the owner's folder like the others.

-- -------------------------------------------------------------------------------------------
-- anon: nothing.
-- -------------------------------------------------------------------------------------------
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role": "anon"}', true);
select pg_temp.expect_error('select * from public.businesses', '42501');
select pg_temp.expect_error('insert into public.businesses (owner_id, name) values (gen_random_uuid(), ''x'')', '42501');
select pg_temp.expect(
  (select count(*) from storage.objects where bucket_id = 'logos') = 0, 'anon cannot read logos');

-- -------------------------------------------------------------------------------------------
-- As the database owner: A's row survived B's attempts; the bucket is private and capped.
-- -------------------------------------------------------------------------------------------
reset role;
select pg_temp.expect(
  (select name = 'A Plastering' and tax_rate_pct = 13.5 from public.businesses
   where owner_id = '00000000-0000-4000-8000-0000000000b1'), 'A''s row unchanged by B');
select pg_temp.expect(
  (select not public and file_size_limit = 1048576
     and allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp']
   from storage.buckets where id = 'logos'), 'logos bucket is private, 1 MB, images only');

rollback;
