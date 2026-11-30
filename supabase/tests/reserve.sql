-- €1 per delivered estimate: the first 3 estimates sent are free; after that each estimate holds
-- €1 at publish, settles once on the first view, releases on revoke or expiry unviewed, and is
-- never charged twice (revisions after the charge are free; a revision before any view carries
-- one hold forward). Readings cost nothing. Single-session behaviour; concurrency is in race.sh.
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

insert into auth.users (id, email, aud, role)
values ('f0000000-0000-4000-8000-00000000000a', 'flat@example.com', 'authenticated', 'authenticated'),
       ('f0000000-0000-4000-8000-00000000000b', 'flat-house@example.com', 'authenticated', 'authenticated');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('f1000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);

create temp table est (name text primary key, id uuid default gen_random_uuid());
insert into est (name) values ('f1'), ('f2'), ('f3'), ('read'), ('hand'), ('poor'), ('revoked'), ('expired'), ('revised');
insert into public.estimates (id, owner_id) select id, 'f0000000-0000-4000-8000-00000000000a' from est;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from est where name = p $$;

create function pg_temp.publish(p_est text, p_token text, p_key uuid default gen_random_uuid(),
  p_owner uuid default 'f0000000-0000-4000-8000-00000000000a')
returns jsonb language sql as $$
  select private.publish_estimate(p_owner, pg_temp.e(p_est), p_key,
    encode(sha256(p_token::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share')
$$;
create function pg_temp.held(p_est text, p_token text) returns bigint language sql as $$
  select (pg_temp.publish(p_est, p_token) ->> 'reserved_micros')::bigint
$$;
create function pg_temp.view(p_token text) returns void language plpgsql as $$
begin
  perform private.record_view(encode(sha256(p_token::bytea), 'hex'));
end;
$$;
create function pg_temp.bal() returns text language sql as $$
  select row(balance_micros, reserved_micros, available_micros)::text
  from private.account_balance('f0000000-0000-4000-8000-00000000000a')
$$;
create function pg_temp.billing(p_est text) returns text language sql as $$
  select billing from public.estimates where id = pg_temp.e(p_est)
$$;
create function pg_temp.consistent() returns boolean language sql as $$
  select (select reserved_micros from private.account_balance('f0000000-0000-4000-8000-00000000000a'))
    = (select coalesce(sum(amount_micros), 0) from public.reservations
       where owner_id = 'f0000000-0000-4000-8000-00000000000a' and status = 'reserved')
$$;

-- No balance yet: the first three estimates sent are free and need none.
select pg_temp.expect(pg_temp.held('f1', 't-f1') = 0 and pg_temp.held('f2', 't-f2') = 0 and pg_temp.held('f3', 't-f3') = 0, 'three free sends');
select pg_temp.expect(pg_temp.billing('f1') = 'free' and pg_temp.billing('f3') = 'free', 'marked free');
select pg_temp.expect(private.free_drafts_remaining('f0000000-0000-4000-8000-00000000000a') = 0, 'allowance used by sends');
select pg_temp.view('t-f1');
select pg_temp.expect(pg_temp.bal() = '(0,0,0)', 'a free estimate is never charged');

-- The fourth: €1 needed, none available. Nothing is written.
create temp table before as select (select count(*) from public.estimate_versions) as versions,
  (select count(*) from public.credit_ledger) as ledger;
create temp table poor as select pg_temp.publish('poor', 't-poor') as r;
select pg_temp.expect((select r ->> 'outcome' from poor) = 'insufficient_balance', 'insufficient');
select pg_temp.expect((select row(r ->> 'required_micros', r ->> 'shortfall_micros')::text from poor) = '(1000000,1000000)', 'shortfall €1');
select pg_temp.expect((select count(*) from public.estimate_versions) = (select versions from before)
  and (select count(*) from public.credit_ledger) = (select ledger from before), 'nothing written');
select pg_temp.expect(pg_temp.billing('poor') is null, 'footing not decided until it sends');

-- €10 bought.
select private.ledger_append('f0000000-0000-4000-8000-00000000000a', 'purchase', 10000000, 'purchase:flat',
  'f1000000-0000-4000-8000-000000000001');

-- A read estimate: readings are not charged; the send holds exactly €1.
select private.claim_ai_operation('f0000000-0000-4000-8000-00000000000a', pg_temp.e('read'),
  'f2000000-0000-4000-8000-000000000001', 'text', null);
select private.complete_ai_operation('f2000000-0000-4000-8000-000000000001',
  '{"input_tokens": 50000, "output_tokens": 20000}', '{}');
select pg_temp.expect((select row(billable_micros, charge_state, tariff_version)::text from public.ai_usage
  where operation_id = 'f2000000-0000-4000-8000-000000000001') = '(0,none,v1-flat-eur1)', 'a reading costs the trader nothing');
select pg_temp.expect((select actual_cost_micros > 0 from public.ai_usage
  where operation_id = 'f2000000-0000-4000-8000-000000000001'), 'our cost is still recorded');
select pg_temp.expect(pg_temp.held('read', 't-read') = 1000000, 'the fourth sent estimate holds exactly 1,000,000');
select pg_temp.expect(pg_temp.billing('read') = 'paid', 'marked paid');
select pg_temp.expect(pg_temp.bal() = '(10000000,1000000,9000000)', 'held, not debited');

-- A hand-written estimate with no reading is charged the same.
select pg_temp.expect(pg_temp.held('hand', 't-hand') = 1000000, 'hand-written: €1 too');

-- Settle once: two views, one settlement.
select pg_temp.view('t-read');
select pg_temp.view('t-read');
select pg_temp.expect((select count(*) from public.credit_ledger where owner_id = 'f0000000-0000-4000-8000-00000000000a'
  and event_type = 'settle') = 1, 'settled once');
select pg_temp.expect(pg_temp.bal() = '(9000000,1000000,8000000)', 'charged €1; the hand-written one still held');

-- A revision after the charge is free; so is a re-send.
select pg_temp.expect(pg_temp.held('read', 't-read-v2') = 0, 'revision after the charge: no hold');
select pg_temp.view('t-read-v2');
select pg_temp.expect((select count(*) from public.credit_ledger where owner_id = 'f0000000-0000-4000-8000-00000000000a'
  and event_type = 'settle') = 1, 'and no second charge on its view');

-- A revision before any view carries one hold forward.
select pg_temp.held('revised', 't-rev1');
select pg_temp.expect(pg_temp.held('revised', 't-rev2') = 1000000, 'the revision holds');
select pg_temp.expect((select count(*) from public.reservations where estimate_id = pg_temp.e('revised') and status = 'reserved') = 1, 'one live hold');
select pg_temp.view('t-rev2');
select pg_temp.expect((select sum(amount_micros) from public.reservations where estimate_id = pg_temp.e('revised') and status = 'settled') = 1000000, '€1 for the estimate, once');

-- Retry with the same key keeps one hold.
create temp table k as select gen_random_uuid() as key;
select pg_temp.publish('revoked', 't-rk', (select key from k));
select pg_temp.publish('revoked', 't-rk2', (select key from k));
select pg_temp.expect((select count(*) from public.reservations where estimate_id = pg_temp.e('revoked')) = 1, 'retry: one hold');
-- Revoke unviewed: released; re-share holds again.
select private.revoke_estimate('f0000000-0000-4000-8000-00000000000a', pg_temp.e('revoked'));
select pg_temp.expect((select status from public.reservations where estimate_id = pg_temp.e('revoked')) = 'released', 'revoke releases');
select pg_temp.expect(pg_temp.held('revoked', 't-rk3') = 1000000, 're-share holds again');

-- Expiry unviewed: released; re-share after expiry holds again.
select pg_temp.held('expired', 't-exp');
update public.share_links set expires_at = now() - interval '1 minute' where estimate_id = pg_temp.e('expired');
select private.run_maintenance();
select pg_temp.expect((select status from public.reservations where estimate_id = pg_temp.e('expired')) = 'released', 'expiry releases');
select pg_temp.expect(pg_temp.held('expired', 't-exp2') = 1000000, 're-share after expiry holds again');

select pg_temp.expect(pg_temp.consistent(), 'holds match the ledger');
-- Charged: read 1, revised 1. Held: hand, revoked, expired.
select pg_temp.expect(pg_temp.bal() = '(8000000,3000000,5000000)', 'final balance');

-- House members: no footing in the allowance, never held.
select private.record_house_check('f0000000-0000-4000-8000-00000000000b', true, 'Q3 Interiors', null, null);
insert into est (name) values ('house');
insert into public.estimates (id, owner_id) values (pg_temp.e('house'), 'f0000000-0000-4000-8000-00000000000b');
select pg_temp.expect((pg_temp.publish('house', 't-house', gen_random_uuid(), 'f0000000-0000-4000-8000-00000000000b') ->> 'reserved_micros')::bigint = 0, 'house: no hold');
select pg_temp.expect(pg_temp.billing('house') = 'house', 'house footing');
select pg_temp.expect(private.free_drafts_remaining('f0000000-0000-4000-8000-00000000000b') = 3, 'house sends use no allowance');

-- The daily send cap: 50 new estimates in 24 hours.
insert into public.estimates (id, owner_id, billing)
select gen_random_uuid(), 'f0000000-0000-4000-8000-00000000000a', 'paid' from generate_series(1, 47);
insert into public.estimate_versions (estimate_id, owner_id, version_number, publish_key, formula_version,
  price_input, quote, lower_cents, central_cents, upper_cents, snapshot)
select id, owner_id, 1, gen_random_uuid(), 'margin-v1', '{}', '{}', 1, 1, 1, '{}'
from public.estimates where owner_id = 'f0000000-0000-4000-8000-00000000000a' and current_version_id is null and billing = 'paid'
  and id not in (select id from est);
insert into est (name) values ('capped');
insert into public.estimates (id, owner_id) values (pg_temp.e('capped'), 'f0000000-0000-4000-8000-00000000000a');
select pg_temp.expect((pg_temp.publish('capped', 't-cap') ->> 'reason') = 'daily_sends', '50 new estimates a day');
select pg_temp.expect(pg_temp.held('read', 't-read-v3') = 0, 'revisions are not capped');

rollback;
