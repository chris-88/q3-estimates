-- Reserve at publish, settle once on the first view, release on revoke, expiry or a revision.
-- Single-session behaviour; concurrency is in race.sh. Rolled back; the test trader is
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

-- The owner, three free drafts already used, €10 bought and €10 bonus.
insert into auth.users (id, email, aud, role)
values ('f0000000-0000-4000-8000-00000000000a', 'reserve@example.com', 'authenticated', 'authenticated');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('f1000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);
select private.ledger_append('f0000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:r',
  'f1000000-0000-4000-8000-000000000001');
select private.ledger_append('f0000000-0000-4000-8000-00000000000a', 'bonus', 10000000, 'bonus:r');

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('free'), ('paid'), ('big'), ('revoked'), ('expired'), ('revised');
insert into public.estimates (id, owner_id) select id, 'f0000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;

-- Usage: a free operation on 'free', paid ones elsewhere (as complete_ai_operation leaves them).
create function pg_temp.usage(p_est text, p_micros bigint, p_free boolean) returns void language sql as $$
  insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free,
    billable_micros, charge_state, tariff_version, completed_at)
  values (gen_random_uuid(), 'f0000000-0000-4000-8000-00000000000a', pg_temp.e(p_est), 'text',
    'succeeded', p_free, p_micros, case when p_free then 'free' else 'unbilled' end,
    'v0-placeholder', now() - interval '2 days')
$$;
select pg_temp.usage('free', 10000, true);
select pg_temp.usage('paid', 44600, false);
select pg_temp.usage('big', 25000000, false);
select pg_temp.usage('revoked', 20000, false);
select pg_temp.usage('expired', 30000, false);
select pg_temp.usage('revised', 15000, false);

create function pg_temp.publish(p_est text, p_token text, p_key uuid default gen_random_uuid())
returns jsonb language sql as $$
  select private.publish_estimate('f0000000-0000-4000-8000-00000000000a', pg_temp.e(p_est), p_key,
    encode(sha256(p_token::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share')
$$;
create function pg_temp.bal() returns text language sql as $$
  select row(balance_micros, reserved_micros, available_micros)::text
  from private.account_balance('f0000000-0000-4000-8000-00000000000a')
$$;
create function pg_temp.state(p_est text) returns text language sql as $$
  select state from public.estimates where id = pg_temp.e(p_est)
$$;
create function pg_temp.consistent() returns boolean language sql as $$
  select (select reserved_micros from private.account_balance('f0000000-0000-4000-8000-00000000000a'))
    = (select coalesce(sum(amount_micros), 0) from public.reservations
       where owner_id = 'f0000000-0000-4000-8000-00000000000a' and status = 'reserved')
$$;

-- Free usage is never held or charged.
select pg_temp.expect((pg_temp.publish('free', 't-free') ->> 'reserved_micros')::bigint = 0, 'free: nothing held');
select pg_temp.expect(pg_temp.state('free') = 'published', 'free: published, not reserved');
select private.record_view(encode(sha256('t-free'::bytea), 'hex'));
select pg_temp.expect(pg_temp.bal() = '(20000000,0,20000000)', 'free: the view charges nothing');
select pg_temp.expect(pg_temp.state('free') = 'evidenced', 'free: evidenced');

-- Paid usage is held at publish (not debited), and a retry keeps one hold.
create temp table k as select gen_random_uuid() as key;
select pg_temp.expect((pg_temp.publish('paid', 't-paid', (select key from k)) ->> 'reserved_micros')::bigint = 44600, 'paid: held');
select pg_temp.expect((pg_temp.publish('paid', 't-paid-2', (select key from k)) ->> 'reserved_micros')::bigint = 44600, 'retry keeps the hold');
select pg_temp.expect((select count(*) from public.reservations where estimate_id = pg_temp.e('paid')) = 1, 'one hold');
select pg_temp.expect(pg_temp.bal() = '(20000000,44600,19955400)', 'held, not debited');
select pg_temp.expect(pg_temp.state('paid') = 'reserved', 'paid: reserved');
select pg_temp.expect(pg_temp.consistent(), 'holds match the ledger');

-- Insufficient balance: typed, with the shortfall, and nothing changes.
create temp table before as select (select count(*) from public.credit_ledger) as ledger,
  (select count(*) from public.estimate_versions) as versions;
create temp table big as select pg_temp.publish('big', 't-big') as r;
select pg_temp.expect((select r ->> 'outcome' from big) = 'insufficient_balance', 'big: refused');
select pg_temp.expect((select (r ->> 'shortfall_micros')::bigint from big) = 25000000 - 19955400, 'big: shortfall');
select pg_temp.expect((select count(*) from public.credit_ledger) = (select ledger from before)
  and (select count(*) from public.estimate_versions) = (select versions from before), 'big: nothing written');
select pg_temp.expect(pg_temp.state('big') = 'draft', 'big: still a draft');

-- Settle once: the first view settles; the replayed link and a second view do not.
select private.record_view(encode(sha256('t-paid-2'::bytea), 'hex'));
select private.record_view(encode(sha256('t-paid-2'::bytea), 'hex'));
select private.record_view(encode(sha256('t-paid'::bytea), 'hex'));
select pg_temp.expect((select count(*) from public.credit_ledger where event_type = 'settle'
  and owner_id = 'f0000000-0000-4000-8000-00000000000a') = 1, 'settled once');
select pg_temp.expect(pg_temp.bal() = '(19955400,0,19955400)', 'the view debits the held amount');
select pg_temp.expect(pg_temp.state('paid') = 'settled', 'paid: settled');
select pg_temp.expect((select bool_and(charge_state = 'settled') from public.ai_usage where estimate_id = pg_temp.e('paid')), 'usage settled');

-- A revision of a settled estimate does not charge the same usage again; new usage only.
select pg_temp.expect((pg_temp.publish('paid', 't-paid-v2') ->> 'reserved_micros')::bigint = 0, 'revision: nothing new');
select pg_temp.usage('paid', 10000, false);
select pg_temp.expect((pg_temp.publish('paid', 't-paid-v3') ->> 'reserved_micros')::bigint = 10000, 'revision: new usage only');
select private.record_view(encode(sha256('t-paid-v3'::bytea), 'hex'));
select pg_temp.expect(pg_temp.bal() = '(19945400,0,19945400)', 'paid twice in total, once per usage');

-- Revoke an unviewed link: released, and a re-share holds again.
select pg_temp.publish('revoked', 't-rev');
select private.revoke_estimate('f0000000-0000-4000-8000-00000000000a', pg_temp.e('revoked'));
select pg_temp.expect(pg_temp.bal() = '(19945400,0,19945400)', 'revoke releases');
select pg_temp.expect(pg_temp.state('revoked') = 'revoked', 'revoked');
select pg_temp.expect((select bool_and(charge_state = 'unbilled') from public.ai_usage where estimate_id = pg_temp.e('revoked')), 'usage unbilled again');
select pg_temp.expect((pg_temp.publish('revoked', 't-rev-2') ->> 'reserved_micros')::bigint = 20000, 're-share holds again');

-- Expiry of an unviewed link releases; re-sharing after expiry is a new hold.
select pg_temp.publish('expired', 't-exp');
update public.share_links set expires_at = now() - interval '1 minute' where estimate_id = pg_temp.e('expired');
select private.run_maintenance();
select pg_temp.expect(pg_temp.state('expired') = 'expired', 'expired');
select pg_temp.expect((select status from public.reservations where estimate_id = pg_temp.e('expired')) = 'released', 'expiry releases');
select pg_temp.expect(private.record_view(encode(sha256('t-exp'::bytea), 'hex')) is null, 'an expired link settles nothing');
select pg_temp.expect((pg_temp.publish('expired', 't-exp-2') ->> 'reserved_micros')::bigint = 30000, 're-share after expiry holds anew');

-- A revision before any view releases the earlier hold: the usage is held once.
select pg_temp.publish('revised', 't-v1');
select pg_temp.publish('revised', 't-v2');
select pg_temp.expect((select count(*) from public.reservations where estimate_id = pg_temp.e('revised') and status = 'reserved') = 1, 'one live hold');
select pg_temp.expect((select release_reason from public.reservations where estimate_id = pg_temp.e('revised') and status = 'released') = 'superseded', 'superseded');
select pg_temp.expect(private.record_view(encode(sha256('t-v1'::bytea), 'hex')) is null, 'the old link is withdrawn');

-- Revoke after a view keeps the charge.
select private.revoke_estimate('f0000000-0000-4000-8000-00000000000a', pg_temp.e('paid'));
select pg_temp.expect((select count(*) from public.credit_ledger where event_type = 'release'
  and reservation_id in (select id from public.reservations where estimate_id = pg_temp.e('paid'))) = 0,
  'a settled hold is never released');

select pg_temp.expect(pg_temp.consistent(), 'holds match the ledger at the end');
select pg_temp.expect(pg_temp.bal() = '(19945400,65000,19880400)', 'final balance: revoked 20,000 + expired 30,000 + revised 15,000 held');

rollback;
