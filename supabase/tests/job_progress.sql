-- Deposit taken and start date (round 21): owner-only RPCs on the job's latest agreed quote, the
-- refusals, the reads, an updated quote starting fresh, and the table closed to the API roles.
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

insert into auth.users (id, email, aud, role) values
  ('f9000000-0000-4000-8000-00000000000a', 'progress-a@example.com', 'authenticated', 'authenticated'),
  ('f9000000-0000-4000-8000-00000000000b', 'progress-b@example.com', 'authenticated', 'authenticated');
insert into public.businesses (owner_id, name, email) values
  ('f9000000-0000-4000-8000-00000000000a', 'Progress Joinery', 'office@example.com');
create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('chosen'), ('zero'), ('hand'), ('none');
insert into public.estimates (id, owner_id, customer_name)
  select id, 'f9000000-0000-4000-8000-00000000000a', 'Aoife Test' from est;
grant select on est to authenticated;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Europe/Dublin')::date $$;
grant execute on function pg_temp.e(text), pg_temp.today() to authenticated;
create function pg_temp.item(p_key text, p_price bigint, p_pct integer) returns jsonb language sql as $$
  select jsonb_build_object('key', p_key, 'name', p_key, 'summary', 's', 'points', '[]'::jsonb, 'priceCents', p_price,
    'deposit', jsonb_build_object('pct', p_pct, 'cents', p_price * p_pct / 100))
$$;
create function pg_temp.publish_options(p_est text, p_token text, p_pct integer) returns jsonb language sql as $$
  select private.publish_estimate_with_options('f9000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 950000, 950000, 1045000,
    '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share',
    jsonb_build_object('ruleVersion', 'v2', 'copyVersion', 't', 'trade', 'general',
      'depositRule', jsonb_build_object('mode', 'percent', 'pct', p_pct), 'items', jsonb_build_array(
        pg_temp.item('basic', 950000, p_pct), pg_temp.item('middle', 1000000, p_pct), pg_temp.item('top', 1045000, p_pct))))
$$;
create function pg_temp.hand_quote(p_est text, p_token text) returns jsonb language sql as $$
  select private.publish_quote('f9000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    (select current_version_id from public.estimates where id = pg_temp.e(p_est)), gen_random_uuid(),
    pg_temp.h(p_token), 980000, 'included', 'VAT included', pg_temp.today() + 30, null,
    '{"jobTitle": "Hall"}', null, 'whatsapp')
$$;
create function pg_temp.link(p_token text) returns uuid language sql as $$
  select id from public.quote_links where token_hash = pg_temp.h(p_token) $$;

-- A chosen option at 10% (deposit €1,000), one at 0%, and a hand-sent quote not yet answered.
select pg_temp.publish_options('chosen', 't-c', 10), pg_temp.publish_options('zero', 't-z', 0);
select private.record_view(pg_temp.h('t-c')), private.record_view(pg_temp.h('t-z'));
select private.choose_option(pg_temp.h('t-c'), 'middle', null, pg_temp.h('q-c'), '{"priceCents": 1000000}', pg_temp.today() + 30);
select private.choose_option(pg_temp.h('t-z'), 'middle', null, pg_temp.h('q-z'), '{"priceCents": 1000000}', pg_temp.today() + 30);
select private.publish_estimate('f9000000-0000-4000-8000-00000000000a', pg_temp.e('hand'), gen_random_uuid(),
  pg_temp.h('t-h'), 'margin-v1', '{}', '{}', 1, 1, 1, '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share');
select pg_temp.hand_quote('hand', 'q-h');

set local role authenticated;
set local request.jwt.claims = '{"sub": "f9000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
create temp table r (step text, v jsonb);

-- Mark, mark again (keeps the first date), undo.
insert into r select 'mark', public.mark_deposit_taken(pg_temp.e('chosen'));
select pg_temp.expect((select v ->> 'result' = 'ok' and (v ->> 'deposit_taken_on')::date = pg_temp.today() from r where step = 'mark'), 'marked today');
select pg_temp.expect((select deposit_taken_on = pg_temp.today() from public.quote_summaries(pg_temp.e('chosen'))), 'on the summary');
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('chosen')) ->> 'result' = 'ok', 'again: ok');
select pg_temp.expect(public.unmark_deposit_taken(pg_temp.e('chosen')) ->> 'deposit_taken_on' is null, 'undone');
select pg_temp.expect((select deposit_taken_on is null from public.quote_summaries(pg_temp.e('chosen'))), 'gone from the summary');

-- Start date: set, change, past refused, clear.
select pg_temp.expect(public.set_start_date(pg_temp.e('chosen'), pg_temp.today() + 5) ->> 'start_date' = (pg_temp.today() + 5)::text, 'set');
select pg_temp.expect(public.set_start_date(pg_temp.e('chosen'), pg_temp.today()) ->> 'start_date' = pg_temp.today()::text, 'changed to today');
select pg_temp.expect((select v ->> 'result' = 'past_date' and v ->> 'start_date' = pg_temp.today()::text
  from (select public.set_start_date(pg_temp.e('chosen'), pg_temp.today() - 1) as v) x), 'yesterday refused, the date stands');
select pg_temp.expect(public.set_start_date(pg_temp.e('chosen'), null) ->> 'start_date' is null, 'cleared');

-- Refusals: no deposit at 0%; a hand quote not answered; no quote at all.
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('zero')) ->> 'result' = 'no_deposit', '0%: no deposit');
select pg_temp.expect(public.set_start_date(pg_temp.e('zero'), pg_temp.today() + 1) ->> 'result' = 'ok', '0%: a start date is fine');
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('hand')) ->> 'result' = 'not_agreed', 'hand, unanswered: not agreed');
select pg_temp.expect(public.set_start_date(pg_temp.e('hand'), pg_temp.today() + 1) ->> 'result' = 'not_agreed', 'hand, unanswered: no date');
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('none')) ->> 'result' = 'no_quote', 'no quote');
select pg_temp.expect(public.set_start_date(pg_temp.e('none'), null) ->> 'result' = 'no_quote', 'no quote to clear');
select pg_temp.expect_error($$select count(*) from private.quote_progress$$, '42501');

-- Another trader: no_quote for A's job, nothing changed.
set local request.jwt.claims = '{"sub": "f9000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect(public.set_start_date(pg_temp.e('zero'), null) ->> 'result' = 'no_quote', 'B cannot clear A''s date');
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('chosen')) ->> 'result' = 'no_quote', 'B cannot mark A''s');
reset role;
select pg_temp.expect((select start_date = pg_temp.today() + 1 from private.quote_progress p
  join public.quote_versions v on v.id = p.quote_version_id where v.estimate_id = pg_temp.e('zero')), 'A''s date stands');
set local role anon;
select pg_temp.expect_error($$select public.mark_deposit_taken(gen_random_uuid())$$, '42501');
select pg_temp.expect_error($$select public.set_start_date(gen_random_uuid(), null)$$, '42501');
reset role;

-- The hand quote accepted: a start date, but no deposit to mark.
select private.read_quote_link(pg_temp.link('q-h'), true);
select private.respond_to_quote(pg_temp.link('q-h'), 'accepted', null);
set local role authenticated;
set local request.jwt.claims = '{"sub": "f9000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('hand')) ->> 'result' = 'no_deposit', 'hand: no deposit');
select pg_temp.expect(public.set_start_date(pg_temp.e('hand'), pg_temp.today() + 7) ->> 'result' = 'ok', 'hand accepted: a date');
-- The customer's read carries both.
select public.mark_deposit_taken(pg_temp.e('chosen')), public.set_start_date(pg_temp.e('chosen'), pg_temp.today() + 3);
reset role;
select pg_temp.expect((select r ->> 'deposit_taken_on' = pg_temp.today()::text and r ->> 'start_date' = (pg_temp.today() + 3)::text
  from (select private.read_quote_link(pg_temp.link('q-c'), false) as r) x), 'the quote read carries both');
select pg_temp.expect((select r ->> 'deposit_taken_on' is null and r ->> 'start_date' = (pg_temp.today() + 1)::text
  from (select private.read_quote_link(pg_temp.link('q-z'), false) as r) x), '0%: the date, no deposit line');

-- An updated quote on the chosen job is a new version: it starts with neither, and is not agreed.
select pg_temp.hand_quote('chosen', 'q-c2');
select pg_temp.expect((select r ->> 'deposit_taken_on' is null and r ->> 'start_date' is null
  from (select private.read_quote_link(pg_temp.link('q-c2'), false) as r) x), 'the updated quote starts fresh');
set local role authenticated;
set local request.jwt.claims = '{"sub": "f9000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect((select deposit_taken_on is null and start_date is null and version_number = 2
  from public.quote_summaries(pg_temp.e('chosen'))), 'the summary shows the new version, fresh');
select pg_temp.expect(public.mark_deposit_taken(pg_temp.e('chosen')) ->> 'result' = 'not_agreed', 'not agreed until accepted');
reset role;
select pg_temp.expect((select count(*) = 1 from private.quote_progress p join public.quote_versions v on v.id = p.quote_version_id
  where v.estimate_id = pg_temp.e('chosen') and v.version_number = 1 and p.deposit_taken_on is not null), 'version 1 keeps its row');

rollback;
