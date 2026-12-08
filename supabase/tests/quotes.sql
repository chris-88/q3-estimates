-- Quotes (round 14): numbering, immutability, supersede, withdraw, expiry, answers, the estimate
-- link once a quote exists, house refused, no money effect, RLS. Numbering under real
-- concurrency is in quote_race.sh. Rolled back; the test traders are @example.com.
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
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text)
  to anon, authenticated;

insert into auth.users (id, email, aud, role) values
  ('e1000000-0000-4000-8000-00000000000a', 'quote-a@example.com', 'authenticated', 'authenticated'),
  ('e1000000-0000-4000-8000-00000000000b', 'quote-b@example.com', 'authenticated', 'authenticated'),
  ('e1000000-0000-4000-8000-00000000000c', 'quote-house@example.com', 'authenticated', 'authenticated');
insert into public.businesses (owner_id, name, email) values
  ('e1000000-0000-4000-8000-00000000000a', 'Quote Joinery', 'office@example.com'),
  ('e1000000-0000-4000-8000-00000000000b', 'Other Joinery', 'other@example.com');

create temp table est (name text primary key, owner uuid, id uuid default gen_random_uuid());
insert into est (name, owner) values
  ('a1', 'e1000000-0000-4000-8000-00000000000a'), ('a2', 'e1000000-0000-4000-8000-00000000000a'),
  ('a3', 'e1000000-0000-4000-8000-00000000000a'), ('draft', 'e1000000-0000-4000-8000-00000000000a'),
  ('b1', 'e1000000-0000-4000-8000-00000000000b'), ('house', 'e1000000-0000-4000-8000-00000000000c');
insert into public.estimates (id, owner_id, customer_name) select id, owner, 'Aoife Test' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.o(p text) returns uuid language sql as $$ select owner from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.send_estimate(p_est text, p_token text, p_snapshot jsonb default '{"jobTitle": "Hall", "taxLabel": "VAT included"}')
returns jsonb language sql as $$
  select private.publish_estimate(pg_temp.o(p_est), pg_temp.e(p_est), gen_random_uuid(), pg_temp.h(p_token),
    'margin-v1', '{}', '{}', 1, 1, 1, p_snapshot, null, 'share')
$$;
create function pg_temp.ev(p_est text) returns uuid language sql as $$
  select current_version_id from public.estimates where id = pg_temp.e(p_est) $$;
create function pg_temp.quote(p_est text, p_token text, p_key uuid default gen_random_uuid(),
  p_valid date default (now() at time zone 'Europe/Dublin')::date + 30, p_version uuid default null)
returns jsonb language sql as $$
  select private.publish_quote(pg_temp.o(p_est), pg_temp.e(p_est), coalesce(p_version, pg_temp.ev(p_est)), p_key,
    pg_temp.h(p_token), 980000, 'included', 'VAT included', p_valid, 'Price holds for materials in stock',
    '{"jobTitle": "Hall"}', null, 'whatsapp')
$$;
create function pg_temp.link(p_token text) returns uuid language sql as $$
  select id from public.quote_links where token_hash = pg_temp.h(p_token) $$;
create function pg_temp.money() returns text language sql as $$
  select (select count(*)::text from public.credit_ledger where owner_id = 'e1000000-0000-4000-8000-00000000000a')
      || '|' || (select count(*)::text from public.reservations where owner_id = 'e1000000-0000-4000-8000-00000000000a')
      || '|' || (select string_agg(row(id, state, billing)::text, ',' order by id) from public.estimates
                 where owner_id = 'e1000000-0000-4000-8000-00000000000a')
$$;

-- Three free estimates, no credit at all.
select pg_temp.send_estimate('a1', 'e-a1'), pg_temp.send_estimate('a2', 'e-a2'), pg_temp.send_estimate('a3', 'e-a3');
select pg_temp.send_estimate('b1', 'e-b1');
create temp table before as select pg_temp.money() as m;

-- Not before the estimate is sent; not for a house member.
select pg_temp.expect(pg_temp.quote('draft', 'q-draft', gen_random_uuid(), (now() at time zone 'Europe/Dublin')::date + 30,
  gen_random_uuid()) ->> 'outcome' = 'not_sent', 'no sent estimate');
select private.record_house_check('e1000000-0000-4000-8000-00000000000c', true, 'Q3 Interiors', null, null);
select pg_temp.send_estimate('house', 'e-house', '{"jobTitle": "Hall", "taxLabel": "VAT included", "house": true}');
select pg_temp.expect(pg_temp.quote('house', 'q-house') ->> 'outcome' = 'house', 'house refused');
-- Good-until must be after today (Dublin) and within a year; the estimate version must be current.
select pg_temp.expect(pg_temp.quote('a1', 'q-x', gen_random_uuid(), (now() at time zone 'Europe/Dublin')::date) ->> 'outcome'
  = 'bad_valid_until', 'today is not in the future');
select pg_temp.expect(pg_temp.quote('a1', 'q-x', gen_random_uuid(), (now() at time zone 'Europe/Dublin')::date + 400) ->> 'outcome'
  = 'bad_valid_until', 'more than a year');
select pg_temp.expect(pg_temp.quote('a1', 'q-x', gen_random_uuid(), (now() at time zone 'Europe/Dublin')::date + 30,
  gen_random_uuid()) ->> 'outcome' = 'version_changed', 'a stale estimate version');

-- Numbering: per business, from 1, kept across versions of one job, never reused.
create temp table k as select gen_random_uuid() as key;
create temp table q1 as select pg_temp.quote('a1', 'q-a1', (select key from k)) as r;
select pg_temp.expect((select r ->> 'outcome' = 'published' and (r ->> 'quote_number')::int = 1
  and (r ->> 'version_number')::int = 1 from q1), 'Q-0001');
select pg_temp.expect((pg_temp.quote('a2', 'q-a2') ->> 'quote_number')::int = 2, 'Q-0002');
select pg_temp.expect((pg_temp.quote('b1', 'q-b1') ->> 'quote_number')::int = 1, 'another business starts at 1');
-- A retry of the same send: same version and number, the unseen link replaced.
select pg_temp.expect((pg_temp.quote('a1', 'q-a1-retry', (select key from k)) ->> 'quote_number')::int = 1, 'retry keeps the number');
select pg_temp.expect((select count(*) from public.quote_versions where estimate_id = pg_temp.e('a1')) = 1, 'retry adds no version');
select pg_temp.expect((select revoked_at is not null from public.quote_links where id = pg_temp.link('q-a1')), 'unseen link replaced');

-- No money effect: nothing held, nothing debited, no estimate state changed.
select pg_temp.expect(pg_temp.money() = (select m from before), 'quotes cost nothing');

-- Immutable.
select pg_temp.expect_error($$update public.quote_versions set price_cents = 1$$, '42501');
select pg_temp.expect_error($$delete from public.quote_versions where estimate_id = (select id from est where name = 'a1')$$, '42501');

-- The preview read never counts as a view; the page's read does.
select private.peek_quote_link(pg_temp.h('q-a1-retry')) from generate_series(1, 5);
select pg_temp.expect((select view_count = 0 from public.quote_links where id = pg_temp.link('q-a1-retry')), 'preview is no view');
select pg_temp.expect(private.read_quote_link(pg_temp.link('q-a1-retry'), true) ->> 'state' = 'live', 'live');
select pg_temp.expect((select view_count = 1 and first_viewed_at is not null from public.quote_links
  where id = pg_temp.link('q-a1-retry')), 'the read counted');

-- The estimate's own link now points at the quote, by its own token.
select private.record_view(pg_temp.h('e-a1'));
select pg_temp.expect(private.quote_for_estimate_link((select id from public.share_links where token_hash = pg_temp.h('e-a1')))
  ->> 'quote_number' = '1', 'estimate link knows the quote');
select pg_temp.expect(private.resolve_quote_link(pg_temp.h('e-a1'), true) = pg_temp.link('q-a1-retry'), 'reached by the estimate token');
select pg_temp.expect(private.resolve_quote_link(pg_temp.h('e-a1'), false) is null, 'an estimate token is not a quote token');
-- And the estimate's own answers stop.
select pg_temp.expect(private.respond_to_link(pg_temp.h('e-a1'), 'wants_quote', null) ->> 'outcome' = 'quote_sent', 'estimate answers stop');

-- Answers: one per link, final, conflict carries the stored one.
create temp table before_answers as select pg_temp.money() as m;
select pg_temp.expect(private.respond_to_quote(pg_temp.link('q-a2'), 'accepted', null) ->> 'outcome' = 'not_viewed', 'after the read');
select private.read_quote_link(pg_temp.link('q-a2'), true);
create temp table ans as select private.respond_to_quote(pg_temp.link('q-a1-retry'), 'accepted', 'Start in January') as r;
select pg_temp.expect((select r ->> 'outcome' = 'answered' and (r ->> 'created')::boolean from ans), 'accepted');
select pg_temp.expect(private.respond_to_quote(pg_temp.link('q-a1-retry'), 'accepted', 'x') ->> 'message' = 'Start in January', 'same again');
select pg_temp.expect(private.respond_to_quote(pg_temp.link('q-a1-retry'), 'declined', null) ->> 'outcome' = 'conflict', 'conflict');
select pg_temp.expect_error($$update public.quote_responses set answer = 'declined'
  where owner_id = 'e1000000-0000-4000-8000-00000000000a'$$, '42501');
select pg_temp.expect(pg_temp.money() = (select m from before_answers), 'answers cost nothing');

-- The email: claimed once, with the price; the error kept.
create temp table rid as select (r ->> 'response_id')::uuid as id from ans;
select pg_temp.expect((private.claim_quote_response_email((select id from rid)) ->> 'price_cents')::bigint = 980000, 'email claimed with the price');
select pg_temp.expect(private.claim_quote_response_email((select id from rid)) is null, 'never twice');
select private.note_quote_response_email_error((select id from rid), 'smtp_data_550: refused');

-- Supersede: a revised quote replaces the link, keeps the number.
select private.read_quote_link(pg_temp.link('q-a2'), true);
select pg_temp.expect((pg_temp.quote('a2', 'q-a2-v2') ->> 'version_number')::int = 2, 'version 2');
select pg_temp.expect((select quote_number from public.quote_versions where estimate_id = pg_temp.e('a2') and version_number = 2) = 2,
  'same number');
select pg_temp.expect(private.read_quote_link(pg_temp.link('q-a2'), true) ->> 'state' = 'dead', 'old link dead');
select pg_temp.expect(private.respond_to_quote(pg_temp.link('q-a2'), 'declined', null) ->> 'outcome' = 'not_available', 'superseded');
select pg_temp.expect(private.peek_quote_link(pg_temp.h('q-a2')) is null, 'no preview for a dead link');

-- Expiry: backdated inside this rolled-back test (the trigger is paused for the one update).
select pg_temp.quote('a3', 'q-a3');
alter table public.quote_versions disable trigger quote_versions_immutable;
update public.quote_versions set valid_until = (now() at time zone 'Europe/Dublin')::date - 1 where estimate_id = pg_temp.e('a3');
alter table public.quote_versions enable trigger quote_versions_immutable;
select pg_temp.expect(private.read_quote_link(pg_temp.link('q-a3'), true) ->> 'state' = 'expired', 'expired');
select pg_temp.expect((select view_count = 0 from public.quote_links where id = pg_temp.link('q-a3')), 'an expired read is no view');
select pg_temp.expect(private.respond_to_quote(pg_temp.link('q-a3'), 'accepted', null) ->> 'outcome' = 'expired', 'expired cannot be accepted');

-- The tradesman's summaries, then withdraw and seen.
set local role authenticated;
set local request.jwt.claims = '{"sub": "e1000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect((select string_agg(quote_number || ':' || state, ',' order by quote_number) from public.quote_summaries())
  = 'Q-0001:accepted,Q-0002:sent,Q-0003:expired',
  'states: ' || (select string_agg(quote_number || ':' || state, ',' order by quote_number) from public.quote_summaries()));
select pg_temp.expect((select count(*) from public.quote_versions) = 4, 'owner reads versions');
select pg_temp.expect_error($$select token_hash from public.quote_links$$, '42501');
select pg_temp.expect_error($$insert into public.quote_responses (link_id, quote_version_id, estimate_id, owner_id, answer)
  values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'e1000000-0000-4000-8000-00000000000a', 'accepted')$$, '42501');
select pg_temp.expect(public.withdraw_quote(gen_random_uuid()) is null, 'nothing to withdraw');
reset role;
create temp table a2id as select pg_temp.e('a2') as id;
grant select on a2id to authenticated;
set local role authenticated;
set local request.jwt.claims = '{"sub": "e1000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect(public.withdraw_quote((select id from a2id)) = 1, 'withdrawn');
select pg_temp.expect((select state from public.quote_summaries((select id from a2id))) = 'withdrawn', 'reads withdrawn');
select pg_temp.expect(public.mark_quote_responses_seen() = 1, 'seen');
set local request.jwt.claims = '{"sub": "e1000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect((select count(*) from public.quote_summaries()) = 1, 'trader B sees only their own');
select pg_temp.expect(public.withdraw_quote((select id from a2id)) is null, 'B cannot withdraw A''s quote');
select pg_temp.expect((select count(*) from public.quote_responses) = 0, 'B reads no answers of A');
reset role;
set local role anon;
select pg_temp.expect_error($$select count(*) from public.quote_versions$$, '42501');
select pg_temp.expect_error($$select public.quote_summaries()$$, '42501');
select pg_temp.expect_error($$select private.peek_quote_link('x')$$, '42501');
reset role;

rollback;
