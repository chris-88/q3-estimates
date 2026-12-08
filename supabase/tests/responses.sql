-- The customer's answer (round 13): only after a view, one per link and final, never on a
-- withdrawn, expired or superseded link, no money effect, owner-only reads, the seen mark, the
-- email claimed once, and the bridge event for an enquiry-linked estimate. Rolled back; the test
-- traders are @example.com.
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
  ('d1000000-0000-4000-8000-00000000000a', 'answer-a@example.com', 'authenticated', 'authenticated'),
  ('d1000000-0000-4000-8000-00000000000b', 'answer-b@example.com', 'authenticated', 'authenticated');
insert into public.businesses (owner_id, name, email)
values ('d1000000-0000-4000-8000-00000000000a', 'Answer Joinery', 'office@example.com');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('d1100000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('d1000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:answer',
  'd1100000-0000-4000-8000-000000000001');

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('f1'), ('f2'), ('f3'), ('paid'), ('held'), ('gone'), ('old'), ('revised'), ('enquiry');
insert into public.estimates (id, owner_id, customer_name)
  select id, 'd1000000-0000-4000-8000-00000000000a', 'Aoife Test' from est;
update public.estimates set enquiry_ref = 'e1000000-0000-4000-8000-000000000001'
  where id = (select id from est where name = 'enquiry');
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.publish(p_est text, p_token text) returns jsonb language sql as $$
  select private.publish_estimate('d1000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 1, 1, 1,
    '{"jobTitle": "Hall skirting"}', null, 'share')
$$;
create function pg_temp.respond(p_token text, p_answer text, p_message text default null) returns jsonb
language sql as $$ select private.respond_to_link(pg_temp.h(p_token), p_answer, p_message) $$;
create function pg_temp.money() returns text language sql as $$
  select (select string_agg(row(id, status, amount_micros)::text, ',' order by id) from public.reservations
          where owner_id = 'd1000000-0000-4000-8000-00000000000a')
      || (select count(*)::text || ':' || sum(amount_micros)::text from public.credit_ledger
          where owner_id = 'd1000000-0000-4000-8000-00000000000a')
      || (select string_agg(row(id, state, billing)::text, ',' order by id) from public.estimates
          where owner_id = 'd1000000-0000-4000-8000-00000000000a')
$$;

select pg_temp.publish('f1', 't-f1'), pg_temp.publish('f2', 't-f2'), pg_temp.publish('f3', 't-f3');
select pg_temp.expect((pg_temp.publish('paid', 't-paid') ->> 'reserved_micros')::bigint = 1000000, 'paid holds');
select pg_temp.expect((pg_temp.publish('held', 't-held') ->> 'reserved_micros')::bigint = 1000000, 'held holds');
select pg_temp.publish('gone', 't-gone'), pg_temp.publish('old', 't-old'), pg_temp.publish('revised', 't-rev1'),
  pg_temp.publish('enquiry', 't-enq');

-- Only after a view.
select pg_temp.expect(pg_temp.respond('t-paid', 'wants_quote') ->> 'outcome' = 'not_viewed', 'not before the view');
select pg_temp.expect(not exists (select 1 from public.estimate_responses where owner_id = 'd1000000-0000-4000-8000-00000000000a'), 'nothing stored');
select private.record_view(pg_temp.h('t-paid'));

-- An answer never holds, settles or releases anything: the view settled the €1; answering
-- changes nothing more, and the other estimate's hold stays held.
create temp table before as select pg_temp.money() as m;
create temp table first as select pg_temp.respond('t-paid', 'wants_quote', 'Evenings are best') as r;
select pg_temp.expect((select r ->> 'outcome' = 'answered' and (r ->> 'created')::boolean from first), 'answered');
select pg_temp.expect((select r ->> 'message' from first) = 'Evenings are best', 'message kept');
select pg_temp.expect(pg_temp.money() = (select m from before), 'no money effect');
select pg_temp.expect((select status from public.reservations where estimate_id = pg_temp.e('held')) = 'reserved',
  'the other hold is still held');
select pg_temp.expect((select status from public.reservations where estimate_id = pg_temp.e('paid')) = 'settled',
  'the viewed one settled by the view, as before');

-- Idempotent: the same answer again is the stored answer (the stored message wins).
create temp table again as select pg_temp.respond('t-paid', 'wants_quote', 'Something else') as r;
select pg_temp.expect((select r ->> 'outcome' = 'answered' and not (r ->> 'created')::boolean
  and r ->> 'message' = 'Evenings are best' from again), 'the same answer twice');
-- A different answer after one is stored: conflict, with the stored answer.
create temp table other as select pg_temp.respond('t-paid', 'declined') as r;
select pg_temp.expect((select r ->> 'outcome' = 'conflict' and r ->> 'answer' = 'wants_quote' from other), 'conflict');
select pg_temp.expect((select count(*) from public.estimate_responses where owner_id = 'd1000000-0000-4000-8000-00000000000a') = 1, 'one answer per link');
select pg_temp.expect(pg_temp.money() = (select m from before), 'still no money effect');

-- Final, even for the functions' own role.
select pg_temp.expect_error($$update public.estimate_responses set answer = 'declined'
  where owner_id = 'd1000000-0000-4000-8000-00000000000a'$$, '42501');
select pg_temp.expect_error($$update public.estimate_responses set message = 'changed'
  where owner_id = 'd1000000-0000-4000-8000-00000000000a'$$, '42501');

-- Withdrawn, expired, superseded and unknown links cannot be answered.
select private.record_view(pg_temp.h('t-gone'));
select private.revoke_estimate('d1000000-0000-4000-8000-00000000000a', pg_temp.e('gone'));
select pg_temp.expect(pg_temp.respond('t-gone', 'declined') ->> 'outcome' = 'not_available', 'withdrawn');
select private.record_view(pg_temp.h('t-old'));
update public.share_links set expires_at = now() - interval '1 second' where token_hash = pg_temp.h('t-old');
select pg_temp.expect(pg_temp.respond('t-old', 'declined') ->> 'outcome' = 'not_available', 'expired');
select private.record_view(pg_temp.h('t-rev1'));
select pg_temp.publish('revised', 't-rev2');
select pg_temp.expect(pg_temp.respond('t-rev1', 'declined') ->> 'outcome' = 'not_available', 'superseded');
select pg_temp.expect(pg_temp.respond('t-rev2', 'declined') ->> 'outcome' = 'not_viewed', 'the revision: after its view');
select private.record_view(pg_temp.h('t-rev2'));
select pg_temp.expect(pg_temp.respond('t-rev2', 'declined') ->> 'outcome' = 'answered', 'a revision answers afresh');
select pg_temp.expect(pg_temp.respond('no-such', 'declined') ->> 'outcome' = 'not_available', 'unknown');
select pg_temp.expect_error($$select private.respond_to_link('x', 'maybe', null)$$, '22023');

-- The message: trimmed, at most 500, no control characters (the function cleans; the table checks).
select pg_temp.expect_error($$insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message)
  select id, version_id, estimate_id, owner_id, 'wants_quote', E'bad\x07bell' from public.share_links
  where token_hash = encode(sha256('t-f1'::bytea), 'hex')$$, '23514');
select pg_temp.expect_error($$insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message)
  select id, version_id, estimate_id, owner_id, 'wants_quote', repeat('x', 501) from public.share_links
  where token_hash = encode(sha256('t-f1'::bytea), 'hex')$$, '23514');
select pg_temp.expect_error($$insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message)
  select id, version_id, estimate_id, owner_id, 'wants_quote', ' padded ' from public.share_links
  where token_hash = encode(sha256('t-f1'::bytea), 'hex')$$, '23514');

-- The stored answer for the customer page.
select pg_temp.expect(private.link_response((select id from public.share_links where token_hash = pg_temp.h('t-paid')))
  ->> 'answer' = 'wants_quote', 'link_response');

-- The email: claimed once.
create temp table rid as select (r ->> 'response_id')::uuid as id from first;
select pg_temp.expect(private.claim_response_email((select id from rid)) ->> 'to' = 'office@example.com', 'claimed');
select pg_temp.expect((private.claim_response_email((select id from rid)) ->> 'job_title') is null, 'never twice');
select private.note_response_email_error((select id from rid), 'smtp_data_550: 550 5.1.1 <…@example.com> rejected');
select pg_temp.expect((select email_error from public.estimate_responses where id = (select id from rid))
  = 'smtp_data_550: 550 5.1.1 <…@example.com> rejected', 'the refusal is kept beside the claim');

-- The bridge: an enquiry-linked estimate queues `answered` with the answer and message.
select private.record_view(pg_temp.h('t-enq'));
select pg_temp.respond('t-enq', 'declined', 'Gone with someone else');
select pg_temp.expect((select payload ->> 'answer' = 'declined' and payload ->> 'message' = 'Gone with someone else'
  and payload ->> 'enquiryId' = 'e1000000-0000-4000-8000-000000000001'
  from private.bridge_outbox where estimate_id = pg_temp.e('enquiry') and kind = 'answered'), 'bridge event queued');
select pg_temp.expect(not exists (select 1 from private.bridge_outbox where estimate_id = pg_temp.e('paid') and kind = 'answered'),
  'no bridge event without an enquiry');

-- Owner reads; another trader and anon do not; nobody writes but the functions.
set local role authenticated;
set local request.jwt.claims = '{"sub": "d1000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect((select count(*) from public.estimate_responses) = 3, 'owner reads their answers');
select pg_temp.expect_error($$insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer)
  values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'd1000000-0000-4000-8000-00000000000a', 'wants_quote')$$, '42501');
select pg_temp.expect_error($$update public.estimate_responses set seen_at = now()$$, '42501');
select pg_temp.expect_error($$delete from public.estimate_responses$$, '42501');
select pg_temp.expect(public.mark_responses_seen((select estimate_id from public.estimate_responses
  where message = 'Evenings are best')) = 1, 'marks one estimate seen');
select pg_temp.expect(public.mark_responses_seen() = 2, 'then the rest');
select pg_temp.expect(public.mark_responses_seen() = 0, 'nothing left unseen');
select pg_temp.expect_error($$select private.respond_to_link('x', 'wants_quote', null)$$, '42501');
set local request.jwt.claims = '{"sub": "d1000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect((select count(*) from public.estimate_responses) = 0, 'another trader reads none');
select pg_temp.expect(public.mark_responses_seen() = 0, 'and marks none');
reset role;
set local role anon;
select pg_temp.expect_error($$select count(*) from public.estimate_responses$$, '42501');
select pg_temp.expect_error($$select public.mark_responses_seen()$$, '42501');
reset role;

rollback;
