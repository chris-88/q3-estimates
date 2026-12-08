-- Trader profiles, sign-up attribution and the Q3-admin-only list. Rolled back; every user is
-- @example.com.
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
create function pg_temp.rows(p_sql text) returns bigint language plpgsql as $$
declare v bigint;
begin
  execute format('select count(*) from (%s) q', p_sql) into v;
  return v;
end;
$$;
create function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end;
$$;
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text),
  pg_temp.rows(text), pg_temp.as_user(uuid) to anon, authenticated;
create temp table got (who text primary key, rows jsonb);
grant select, insert on got to authenticated;

-- adm: Q3 admin. stf: Q3 staff, not admin. t1: ticked work interest. t2: ticked feature emails
-- only. t3: no ticks.
insert into auth.users (id, email, aud, role, last_sign_in_at) values
  ('a7000000-0000-4000-8000-0000000000ad', 'adm@example.com', 'authenticated', 'authenticated', now()),
  ('a7000000-0000-4000-8000-0000000000ff', 'stf@example.com', 'authenticated', 'authenticated', now()),
  ('a7000000-0000-4000-8000-000000000001', 't1-signin@example.com', 'authenticated', 'authenticated', now()),
  ('a7000000-0000-4000-8000-000000000002', 't2-signin@example.com', 'authenticated', 'authenticated', now() - interval '2 days'),
  ('a7000000-0000-4000-8000-000000000003', 't3-signin@example.com', 'authenticated', 'authenticated', now() - interval '5 days');
select private.record_house_check('a7000000-0000-4000-8000-0000000000ad', true, 'Q3 Interiors', null, null, true);
select private.record_house_check('a7000000-0000-4000-8000-0000000000ff', true, 'Q3 Interiors', null, null, false);
insert into public.businesses (owner_id, name, email, phone, daily_rate_cents, profit_pct, company_cost_pct, tax_mode) values
  ('a7000000-0000-4000-8000-000000000001', 'One Joinery', 'one-biz@example.com', '087 111 1111', 31313, 23.45, 12.34, 'none'),
  ('a7000000-0000-4000-8000-000000000002', 'Two Electrical', 'two-biz@example.com', '087 222 2222', 32323, 20, 10, 'none'),
  ('a7000000-0000-4000-8000-000000000003', 'Three Plumbing', 'three-biz@example.com', '087 333 3333', 33333, 20, 10, 'none');

-- -------------------------------------------------------------------------------------------
-- Profiles: owner only; the database owns the timestamps
-- -------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
insert into public.trader_profiles (owner_id, trades, counties, team_size_band, website, q3_work_interest)
values ('a7000000-0000-4000-8000-000000000001', '{carpenter,other}', '{dublin,meath}', 'just_me', 'https://one.example.com', true);
select pg_temp.expect((select q3_work_interest_at is not null and profile_complete and completed_at is not null
  and product_emails_at is null from public.trader_profiles), 'stamps set by the database');
select pg_temp.expect_error($$update public.trader_profiles set q3_work_interest_at = now() - interval '1 year'$$, '42501');
select pg_temp.expect_error($$update public.trader_profiles set completed_at = null$$, '42501');
select pg_temp.expect_error($$update public.trader_profiles set website = 'http://insecure.example.com'$$, '23514');
select pg_temp.expect_error($$update public.trader_profiles set website = 'https://x.example.com/"><script>'$$, '23514');
select pg_temp.expect_error($$update public.trader_profiles set trades = '{"Bad Key"}'$$, '23514');
select pg_temp.expect_error($$update public.trader_profiles set registrations = repeat('x', 201)$$, '23514');
-- A new key from a newer release is accepted (the shape is checked, not the list).
update public.trader_profiles set trades = '{carpenter,stair_fitter}';

select pg_temp.as_user('a7000000-0000-4000-8000-000000000002');
insert into public.trader_profiles (owner_id, trades, counties, product_emails)
values ('a7000000-0000-4000-8000-000000000002', '{electrician}', '{cork}', true);
select pg_temp.expect(pg_temp.rows('select * from public.trader_profiles') = 1, 't2 sees only her own profile');
select pg_temp.expect_error($$insert into public.trader_profiles (owner_id, trades, counties)
  values ('a7000000-0000-4000-8000-000000000003', '{plumber}', '{kerry}')$$, '42501');
select pg_temp.as_user('a7000000-0000-4000-8000-000000000003');
insert into public.trader_profiles (owner_id) values ('a7000000-0000-4000-8000-000000000003');
select pg_temp.expect((select not profile_complete from public.trader_profiles), 'no trades or counties: not complete');
select pg_temp.as_user('a7000000-0000-4000-8000-0000000000ff');
select pg_temp.expect_error($$insert into public.trader_profiles (owner_id, trades, counties)
  values ('a7000000-0000-4000-8000-0000000000ff', '{plumber}', '{kerry}')$$, '42501');
reset role;

-- A tick turned off clears its time; on again stamps anew.
update public.trader_profiles set q3_work_interest = false where owner_id = 'a7000000-0000-4000-8000-000000000001';
select pg_temp.expect((select q3_work_interest_at is null from public.trader_profiles where owner_id = 'a7000000-0000-4000-8000-000000000001'), 'off clears');
update public.trader_profiles set q3_work_interest = true where owner_id = 'a7000000-0000-4000-8000-000000000001';

-- -------------------------------------------------------------------------------------------
-- Attribution: once, clean values only
-- -------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select pg_temp.expect(public.record_signup_attribution('facebook', 'paid_social', 'launch nov', null,
  'L.Facebook.com', '/#/', now() - interval '1 hour'), 'first write stored');
select pg_temp.expect(not public.record_signup_attribution('google', null, null, null, null, '/', now()), 'later writes ignored');
select pg_temp.expect((select row(utm_source, referrer_host)::text from public.signup_attribution) = '(facebook,l.facebook.com)', 'kept the first; host lowercased');
select pg_temp.as_user('a7000000-0000-4000-8000-000000000002');
select pg_temp.expect_error($$select public.record_signup_attribution('<script>', null, null, null, null, null, null)$$, '23514');
select pg_temp.expect_error($$select public.record_signup_attribution(null, null, null, null, 'https://evil.example/path?x=1', null, null)$$, '23514');
select pg_temp.expect_error($$select public.record_signup_attribution(null, null, null, null, null, 'javascript:alert(1)', null)$$, '23514');
select pg_temp.expect(public.record_signup_attribution(null, null, null, null, null, null, now() + interval '1 year'), 'a clean empty write');
select pg_temp.expect((select first_seen <= now() from public.signup_attribution), 'first seen never in the future');
set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error($$select public.record_signup_attribution('x', null, null, null, null, null, null)$$, '42501');
reset role;

-- -------------------------------------------------------------------------------------------
-- Activity: estimates sent, opened, kinds and size bands (titles never returned)
-- -------------------------------------------------------------------------------------------
insert into public.estimates (id, owner_id, draft) values
  ('a8000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000001', '{"title": "Bathroom for Mrs Secretcustomer"}'),
  ('a8000000-0000-4000-8000-000000000002', 'a7000000-0000-4000-8000-000000000001', '{"title": "New en-suite"}'),
  ('a8000000-0000-4000-8000-000000000003', 'a7000000-0000-4000-8000-000000000001', '{"title": "Kitchen units"}'),
  ('a8000000-0000-4000-8000-000000000004', 'a7000000-0000-4000-8000-000000000001', '{"title": "Draft, never sent"}');
select private.publish_estimate('a7000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000001',
  gen_random_uuid(), encode(sha256('tr-1'), 'hex'), 'margin-v1', '{}', '{}', 300000, 345678, 400000, '{}', null, 'share');
select private.publish_estimate('a7000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000002',
  gen_random_uuid(), encode(sha256('tr-2'), 'hex'), 'margin-v1', '{}', '{}', 300000, 350000, 400000, '{}', null, 'share');
select private.publish_estimate('a7000000-0000-4000-8000-000000000001', 'a8000000-0000-4000-8000-000000000003',
  gen_random_uuid(), encode(sha256('tr-3'), 'hex'), 'margin-v1', '{}', '{}', 900000, 1000000, 1100000, '{}', null, 'share');
select private.record_view(encode(sha256('tr-1'), 'hex'));
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('a9000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002', 'founding_pack', 1000, 10000000);
select private.ledger_append('a7000000-0000-4000-8000-000000000002', 'purchase', 10000000, 'purchase:traders-test',
  'a9000000-0000-4000-8000-000000000001');

select pg_temp.expect(private.job_kind('Rewire the house') = 'electrical', 'electrical');
select pg_temp.expect(private.job_kind('Paint hall') = 'painting', 'painting');
select pg_temp.expect(private.job_kind('Patio and fence') = 'garden', 'garden');
select pg_temp.expect(private.job_kind(null) = 'other', 'no title');
select pg_temp.expect(private.size_band(99999) = 'under_1k' and private.size_band(2000000) = 'over_20k', 'bands');

-- -------------------------------------------------------------------------------------------
-- The list: admins only
-- -------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a7000000-0000-4000-8000-0000000000ff');
select pg_temp.expect_error('select * from public.admin_traders()', '42501');
select pg_temp.as_user('a7000000-0000-4000-8000-000000000001');
select pg_temp.expect_error('select * from public.admin_traders()', '42501');
select pg_temp.as_user('a7000000-0000-4000-8000-0000000000ad');
insert into got select 'all', jsonb_agg(to_jsonb(r)) from public.admin_traders(p_limit => 100) r;
insert into got select 'interest', jsonb_agg(to_jsonb(r)) from public.admin_traders(p_interest => true, p_limit => 100) r;
insert into got select 'carpenter_dublin', jsonb_agg(to_jsonb(r)) from public.admin_traders(p_trade => 'carpenter', p_county => 'dublin') r;
insert into got select 'paying', jsonb_agg(to_jsonb(r)) from public.admin_traders(p_paying => true, p_limit => 100) r;
insert into got select 'by_sent', jsonb_agg(to_jsonb(r)) from public.admin_traders(p_sort => 'estimates_sent', p_limit => 1) r;
set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error('select * from public.admin_traders()', '42501');
reset role;

-- The exact column set, so nothing forbidden can appear.
select pg_temp.expect((
  select string_agg(n, ',' order by o) from unnest(
    (select proargnames from pg_proc where proname = 'admin_traders' and pronamespace = 'public'::regnamespace)
  ) with ordinality as a(n, o) where n not like 'p\_%'
) = 'trader_id,business_name,trades,trade_other,counties,years_trading_band,team_size_band,business_type,'
  'vat_registered,insured,registrations,job_size_band,website,heard_from,heard_from_other,q3_work_interest,'
  'q3_work_interest_at,product_emails,product_emails_at,profile_complete,utm_source,utm_medium,utm_campaign,'
  'utm_content,referrer_host,landing_path,signed_up_at,last_active_at,estimates_sent,opened_pct,paying,topups,'
  'job_kinds,usual_size_band,contact_email,contact_phone,total_count', 'the column set');

-- Other accounts exist on the live database; count only this test's traders.
create function pg_temp.mine(p_who text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(r), '[]') from got, jsonb_array_elements(got.rows) r
  where got.who = p_who and r ->> 'trader_id' like 'a7000000-%'
$$;

create function pg_temp.row_for(p_who text, p_id text) returns jsonb language sql as $$
  select r from got, jsonb_array_elements(got.rows) r where got.who = p_who and r ->> 'trader_id' = p_id
$$;

-- Nothing forbidden in any value: no costs, rates, margin, prices, titles, customers, sign-in emails.
select pg_temp.expect(pg_temp.mine('all')::text !~ '(31313|32323|33333|23.45|12.34|345678|350000|Secretcustomer|Bathroom for|signin@example.com)',
  'no forbidden values anywhere in the list');
select pg_temp.expect(jsonb_array_length(pg_temp.mine('all')) = 3, 'three traders; house members excluded');

-- Contact only with a tick: work interest gives email and phone; feature emails give email only.
select pg_temp.expect((select row(r ->> 'contact_email', r ->> 'contact_phone')::text
  from pg_temp.row_for('all', 'a7000000-0000-4000-8000-000000000001') r) = '(one-biz@example.com,"087 111 1111")', 'work tick: email and phone');
select pg_temp.expect((select row(r ->> 'contact_email', r ->> 'contact_phone')::text
  from pg_temp.row_for('all', 'a7000000-0000-4000-8000-000000000002') r) = '(two-biz@example.com,)', 'feature tick: email only');
select pg_temp.expect((select row(r ->> 'contact_email', r ->> 'contact_phone')::text
  from pg_temp.row_for('all', 'a7000000-0000-4000-8000-000000000003') r) = '(,)', 'no tick: no contact');

-- Activity for t1: 3 sent, 1 opened (33%), kinds bathroom then kitchen, usual size 1k to 5k.
select pg_temp.expect((select row(r ->> 'estimates_sent', r ->> 'opened_pct', r -> 'job_kinds', r ->> 'usual_size_band', r ->> 'paying')::text
  from pg_temp.row_for('all', 'a7000000-0000-4000-8000-000000000001') r)
  = '(3,33,"[""bathroom"", ""kitchen""]",1k_to_5k,false)', 't1 activity');
select pg_temp.expect((select row(r ->> 'paying', r ->> 'topups', r ->> 'estimates_sent', r ->> 'opened_pct')::text
  from pg_temp.row_for('all', 'a7000000-0000-4000-8000-000000000002') r) = '(true,1,0,)', 't2 paying, nothing sent');
select pg_temp.expect((select r ->> 'utm_source' from pg_temp.row_for('all', 'a7000000-0000-4000-8000-000000000001') r) = 'facebook', 'attribution shown');

-- Filters and sort.
select pg_temp.expect(jsonb_array_length(pg_temp.mine('interest')) = 1, 'interest filter');
select pg_temp.expect(jsonb_array_length(pg_temp.mine('carpenter_dublin')) = 1, 'trade and county filter');
select pg_temp.expect(pg_temp.mine('paying') -> 0 ->> 'trader_id' = 'a7000000-0000-4000-8000-000000000002'
  and jsonb_array_length(pg_temp.mine('paying')) = 1, 'paying filter');
-- Live accounts may have sent more than t1's 3, so the first row is the top count, not t1 itself.
select pg_temp.expect((select (rows -> 0 ->> 'estimates_sent')::int from got where who = 'by_sent') >= 3
  and jsonb_array_length((select rows from got where who = 'by_sent')) = 1
  and (select (rows -> 0 ->> 'total_count')::int from got where who = 'by_sent') >= 3, 'sort by estimates sent; paged; total count');

rollback;
