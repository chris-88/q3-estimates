-- credit_summary.lastTopUp (round 17): null before any top-up; straight after one, the free
-- estimates left then plus what the credit then covered; later holds do not change it. Rolled
-- back; the test trader is @example.com.
begin;

create function pg_temp.expect(p_ok boolean, p_what text) returns void
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'expectation failed: %', p_what;
  end if;
end;
$$;
grant execute on function pg_temp.expect(boolean, text) to authenticated;

insert into auth.users (id, email, aud, role)
values ('f6000000-0000-4000-8000-00000000000a', 'topup@example.com', 'authenticated', 'authenticated');
create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('f1'), ('f2'), ('paid');
insert into public.estimates (id, owner_id) select id, 'f6000000-0000-4000-8000-00000000000a' from est;
-- Two free estimates for this test, so the third send is a paid one.
insert into public.usage_accounts (owner_id, free_draft_limit) values ('f6000000-0000-4000-8000-00000000000a', 2);
create function pg_temp.publish(p_est text) returns jsonb language sql as $$
  select private.publish_estimate('f6000000-0000-4000-8000-00000000000a', (select id from est where name = p_est),
    gen_random_uuid(), encode(sha256(p_est::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share')
$$;
create function pg_temp.summary() returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claims', '{"sub": "f6000000-0000-4000-8000-00000000000a", "role": "authenticated"}', true);
  v := public.credit_summary();
  return v;
end;
$$;

-- Both free estimates sent; no top-up yet.
select pg_temp.publish('f1'), pg_temp.publish('f2');
select pg_temp.expect(pg_temp.summary() -> 'lastTopUp' = 'null'::jsonb, 'null before any top-up');

-- €10 bought, and the €10 founding bonus with it: 20 estimates of credit, no free one left.
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('f6100000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('f6000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:topup',
  'f6100000-0000-4000-8000-000000000001');
select private.ledger_append('f6000000-0000-4000-8000-00000000000a', 'bonus', 10000000, 'bonus:topup');
create temp table s as select pg_temp.summary() as v;
select pg_temp.expect((select (v -> 'lastTopUp' ->> 'estimatesCoveredAfter')::int = 20
  and (v -> 'lastTopUp' ->> 'freeLeftAfter')::int = 0
  and (v -> 'lastTopUp' ->> 'availableMicrosAfter')::bigint = 20000000
  and v -> 'lastTopUp' ->> 'at' is not null from s), '0 free + 20 covered = 20');

-- A paid send afterwards holds €1: the record of that moment does not change.
select pg_temp.publish('paid');
select pg_temp.expect((pg_temp.summary() -> 'lastTopUp' ->> 'estimatesCoveredAfter')::int = 20, 'later sends leave it');
select pg_temp.expect((pg_temp.summary() ->> 'estimatesCovered')::int = 19, 'while estimatesCovered moves as before');

rollback;
