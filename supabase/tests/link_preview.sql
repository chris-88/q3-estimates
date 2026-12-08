-- Link previews (round 12): peek_link reads a link for the `link` function and never writes. Ten
-- previews of a paid estimate leave its €1 held, the link unviewed and the estimate as it was; an
-- expired link reads as nothing and is not marked expired (its hold is left to the maintenance
-- job). Rolled back; the test trader is @example.com.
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
values ('c1000000-0000-4000-8000-00000000000a', 'peek@example.com', 'authenticated', 'authenticated');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('c1100000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('c1000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:peek',
  'c1100000-0000-4000-8000-000000000001');

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('f1'), ('f2'), ('f3'), ('paid'), ('old');
insert into public.estimates (id, owner_id) select id, 'c1000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;
create function pg_temp.h(p text) returns text language sql as $$ select encode(sha256(p::bytea), 'hex') $$;
create function pg_temp.publish(p_est text, p_token text) returns jsonb language sql as $$
  select private.publish_estimate('c1000000-0000-4000-8000-00000000000a', pg_temp.e(p_est),
    gen_random_uuid(), pg_temp.h(p_token), 'margin-v1', '{}', '{}', 1, 1, 1,
    '{"business": {"name": "Peek Joinery"}}', 'c1000000-0000-4000-8000-00000000000a/logo-1.png', 'share')
$$;
-- Everything a view, an expiry or a settlement would change.
create function pg_temp.state() returns text language sql as $$
  select (select string_agg(row(l.token_hash, l.first_viewed_at, l.view_count, l.evidence_type,
            l.revoked_at, l.expires_at)::text, ',' order by l.token_hash)
          from public.share_links l where l.owner_id = 'c1000000-0000-4000-8000-00000000000a')
      || (select string_agg(row(e.id, e.state, e.billing)::text, ',' order by e.id)
          from public.estimates e where e.owner_id = 'c1000000-0000-4000-8000-00000000000a')
      || (select string_agg(row(r.id, r.status)::text, ',' order by r.id)
          from public.reservations r where r.owner_id = 'c1000000-0000-4000-8000-00000000000a')
      || (select count(*)::text from public.credit_ledger where owner_id = 'c1000000-0000-4000-8000-00000000000a')
$$;

select pg_temp.publish('f1', 't-f1'), pg_temp.publish('f2', 't-f2'), pg_temp.publish('f3', 't-f3');
select pg_temp.expect((pg_temp.publish('paid', 't-paid') ->> 'reserved_micros')::bigint = 1000000, 'the fourth holds €1');
select pg_temp.expect((pg_temp.publish('old', 't-old') ->> 'reserved_micros')::bigint = 1000000, 'the fifth holds €1');
update public.share_links set expires_at = now() - interval '1 second' where token_hash = pg_temp.h('t-old');

create temp table before as select pg_temp.state() as s;

-- Ten previews of each.
select private.peek_link(pg_temp.h('t-paid')) from generate_series(1, 10);
select private.peek_link(pg_temp.h('t-old')) from generate_series(1, 10);

select pg_temp.expect(private.peek_link(pg_temp.h('t-paid')) ->> 'logo_path' = 'c1000000-0000-4000-8000-00000000000a/logo-1.png',
  'a live link reads its version''s logo');
select pg_temp.expect(private.peek_link(pg_temp.h('t-paid')) -> 'snapshot' -> 'business' ->> 'name' = 'Peek Joinery',
  'and its snapshot');
select pg_temp.expect(private.peek_link(pg_temp.h('t-old')) is null, 'an expired link reads as nothing');
select pg_temp.expect(private.peek_link(pg_temp.h('no-such-token')) is null, 'an unknown token reads as nothing');
select pg_temp.expect(pg_temp.state() = (select s from before), 'ten previews changed nothing');
select pg_temp.expect(
  (select status from public.reservations r join public.estimates e on e.id = r.estimate_id
   where e.id = pg_temp.e('paid')) = 'reserved', 'the hold is still held');
select pg_temp.expect(
  (select view_count = 0 and first_viewed_at is null from public.share_links where token_hash = pg_temp.h('t-paid')),
  'the link is unviewed');

-- Withdrawn: nothing either.
update public.share_links set revoked_at = now() where token_hash = pg_temp.h('t-paid');
select pg_temp.expect(private.peek_link(pg_temp.h('t-paid')) is null, 'a withdrawn link reads as nothing');

-- Only the functions' role may call it.
set local role anon;
do $$ begin
  perform private.peek_link('x');
  raise exception 'anon could call peek_link';
exception when insufficient_privilege then null;
end $$;
reset role;

rollback;
