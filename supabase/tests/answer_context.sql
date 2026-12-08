-- Round 13d: the earlier version's answer for a revised link, and a dead link's answer with the
-- sender's contact. Read-only: nothing about money or state changes. Rolled back; the test trader
-- is @example.com.
begin;

create function pg_temp.expect(p_ok boolean, p_what text) returns void
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'expectation failed: %', p_what;
  end if;
end;
$$;

insert into auth.users (id, email, aud, role)
values ('d2000000-0000-4000-8000-00000000000a', 'context@example.com', 'authenticated', 'authenticated');

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('revised'), ('gone'), ('old'), ('quiet');
insert into public.estimates (id, owner_id) select id, 'd2000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.link(p text) returns uuid language sql as $$
  select id from public.share_links where token_hash = pg_temp.h(p) $$;
create function pg_temp.publish(p_est text, p_token text) returns jsonb language sql as $$
  select private.publish_estimate('d2000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 1, 1, 1,
    '{"jobTitle": "Hall", "business": {"name": "Context Joinery", "phone": "01 555 0199", "email": "office@example.com", "initials": "CJ", "logoUrl": null}}',
    null, 'share')
$$;
create function pg_temp.answer(p_token text, p_answer text) returns jsonb language sql as $$
  select private.respond_to_link(pg_temp.h(p_token), p_answer, 'not shown on a dead link')
$$;
create function pg_temp.state() returns text language sql as $$
  select (select string_agg(row(id, state, billing)::text, ',' order by id) from public.estimates
          where owner_id = 'd2000000-0000-4000-8000-00000000000a')
      || (select string_agg(row(token_hash, revoked_at, expires_at, view_count)::text, ',' order by token_hash)
          from public.share_links where owner_id = 'd2000000-0000-4000-8000-00000000000a')
      || (select count(*)::text from public.credit_ledger where owner_id = 'd2000000-0000-4000-8000-00000000000a')
$$;

-- Revised after a yes: the new link's view notes the earlier answer (answer and time only).
select pg_temp.publish('revised', 't-r1');
select private.record_view(pg_temp.h('t-r1'));
select pg_temp.answer('t-r1', 'wants_quote');
select pg_temp.publish('revised', 't-r2');
select pg_temp.expect(private.earlier_response(pg_temp.link('t-r2')) ->> 'answer' = 'wants_quote', 'earlier answer on the revision');
select pg_temp.expect(not (private.earlier_response(pg_temp.link('t-r2')) ? 'message'), 'no message');
select pg_temp.expect(private.earlier_response(pg_temp.link('t-quiet')) is null, 'no link, nothing');
-- The first link's own answer is not "earlier" for itself.
select pg_temp.expect(private.earlier_response(pg_temp.link('t-r1')) is null, 'not its own answer');

-- Dead links. The replaced first link holds an answer: it shows, with the sender's contact.
create temp table dead as select private.answered_dead_link(pg_temp.h('t-r1')) as d;
select pg_temp.expect((select d ->> 'answer' = 'wants_quote'
  and d -> 'business' ->> 'name' = 'Context Joinery' and d -> 'business' ->> 'phone' = '01 555 0199'
  and d -> 'business' ->> 'email' = 'office@example.com' from dead), 'replaced and answered');
select pg_temp.expect((select not (d ? 'message') and not (d -> 'business' ? 'initials')
  and not (d ? 'range') from dead), 'nothing more than the answer, when, and the contact');
-- The live revision: not a dead link.
select pg_temp.expect(private.answered_dead_link(pg_temp.h('t-r2')) is null, 'a live link is not dead');

-- Withdrawn after an answer.
select pg_temp.publish('gone', 't-g');
select private.record_view(pg_temp.h('t-g'));
select pg_temp.answer('t-g', 'declined');
select private.revoke_estimate('d2000000-0000-4000-8000-00000000000a', pg_temp.e('gone'));
select pg_temp.expect(private.answered_dead_link(pg_temp.h('t-g')) ->> 'answer' = 'declined', 'withdrawn and answered');

-- Expired after an answer.
select pg_temp.publish('old', 't-o');
select private.record_view(pg_temp.h('t-o'));
select pg_temp.answer('t-o', 'wants_quote');
update public.share_links set expires_at = now() - interval '1 second' where token_hash = pg_temp.h('t-o');
select pg_temp.expect(private.answered_dead_link(pg_temp.h('t-o')) ->> 'answer' = 'wants_quote', 'expired and answered');

-- A dead link with no answer, and an unknown token: nothing.
select pg_temp.publish('quiet', 't-q');
select private.revoke_estimate('d2000000-0000-4000-8000-00000000000a', pg_temp.e('quiet'));
select pg_temp.expect(private.answered_dead_link(pg_temp.h('t-q')) is null, 'unanswered dead link');
select pg_temp.expect(private.answered_dead_link(pg_temp.h('no-such')) is null, 'unknown token');

-- Read-only.
create temp table before as select pg_temp.state() as s;
select private.answered_dead_link(pg_temp.h('t-o')) from generate_series(1, 5);
select private.earlier_response(pg_temp.link('t-r2')) from generate_series(1, 5);
select pg_temp.expect(pg_temp.state() = (select s from before), 'nothing changed');

-- Only the functions may call them.
set local role anon;
do $$ begin
  perform private.answered_dead_link('x');
  raise exception 'anon could call answered_dead_link';
exception when insufficient_privilege then null;
end $$;
reset role;

rollback;
