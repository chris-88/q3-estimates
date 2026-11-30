-- Ledger invariants: balances equal the ledger sums, available never goes negative, keys make
-- every event once-only, rows are immutable, and traders see only their own. Rolled back; the
-- test traders are @example.com.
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

create function pg_temp.rows(p_sql text) returns bigint
language plpgsql as $$
declare v bigint;
begin
  execute format('select count(*) from (%s) q', p_sql) into v;
  return v;
end;
$$;
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text),
  pg_temp.rows(text) to anon, authenticated;

-- Balance from the view equals the balance from the function equals a direct sum.
create function pg_temp.consistent(p_owner uuid) returns boolean language sql as $$
  select b.balance_micros = v.balance_micros and b.reserved_micros = v.reserved_micros
     and b.available_micros = v.balance_micros - v.reserved_micros
     and b.balance_micros = (
       select coalesce(sum(case when event_type in ('purchase', 'bonus', 'adjustment') then amount_micros
                                when event_type = 'settle' then -amount_micros else 0 end), 0)
       from public.credit_ledger where owner_id = p_owner)
  from private.account_balance(p_owner) b, public.credit_balances v
  where v.owner_id = p_owner
$$;

insert into auth.users (id, email, aud, role)
values ('d0000000-0000-4000-8000-00000000000a', 'ledger-a@example.com', 'authenticated', 'authenticated'),
       ('d0000000-0000-4000-8000-00000000000b', 'ledger-b@example.com', 'authenticated', 'authenticated');

insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('d1000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-00000000000a', 'founding_pack', 1000, 10000000);

-- Purchase and bonus; a replay of either is not recorded twice.
select pg_temp.expect(private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'purchase', 10000000,
  'purchase:test', 'd1000000-0000-4000-8000-000000000001'), 'purchase recorded');
select pg_temp.expect(not private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'purchase', 10000000,
  'purchase:test', 'd1000000-0000-4000-8000-000000000001'), 'a replayed purchase is not recorded');
select pg_temp.expect(private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'bonus', 10000000,
  'bonus:d0000000-0000-4000-8000-00000000000a'), 'bonus recorded');
select pg_temp.expect(not private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'bonus', 10000000,
  'bonus:d0000000-0000-4000-8000-00000000000a'), 'the bonus is once per account');
select pg_temp.expect((select balance_micros from private.account_balance('d0000000-0000-4000-8000-00000000000a')) = 20000000,
  'balance is €20');
select pg_temp.expect(pg_temp.consistent('d0000000-0000-4000-8000-00000000000a'), 'view, function and sum agree');

-- Reserve, release and settle move the reserved and available figures.
insert into public.estimates (id, owner_id) values ('d2000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-00000000000a');
select private.publish_estimate('d0000000-0000-4000-8000-00000000000a', 'd2000000-0000-4000-8000-000000000001',
  gen_random_uuid(), encode(sha256('ledger-token'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share');
insert into public.reservations (id, owner_id, estimate_id, version_id, amount_micros)
select 'd3000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-00000000000a',
  'd2000000-0000-4000-8000-000000000001', current_version_id, 150000
from public.estimates where id = 'd2000000-0000-4000-8000-000000000001';

select private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'reserve', 150000,
  'reserve:d3', null, 'd3000000-0000-4000-8000-000000000001');
select pg_temp.expect((select row(balance_micros, reserved_micros, available_micros)::text
  from private.account_balance('d0000000-0000-4000-8000-00000000000a')) = '(20000000,150000,19850000)',
  'a reservation holds without debiting');
select private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'settle', 150000,
  'settle:d3', null, 'd3000000-0000-4000-8000-000000000001');
select pg_temp.expect(not private.ledger_append('d0000000-0000-4000-8000-00000000000a', 'settle', 150000,
  'settle:d3', null, 'd3000000-0000-4000-8000-000000000001'), 'settle is once per key');
select pg_temp.expect((select row(balance_micros, reserved_micros, available_micros)::text
  from private.account_balance('d0000000-0000-4000-8000-00000000000a')) = '(19850000,0,19850000)',
  'settlement debits and clears the hold');
select pg_temp.expect(pg_temp.consistent('d0000000-0000-4000-8000-00000000000a'), 'still consistent');

-- No negative available or reserved balance.
select pg_temp.expect_error($$select private.ledger_append('d0000000-0000-4000-8000-00000000000a',
  'reserve', 99000000, 'reserve:too-much', null, 'd3000000-0000-4000-8000-000000000001')$$, '23514');
select pg_temp.expect_error($$select private.ledger_append('d0000000-0000-4000-8000-00000000000a',
  'release', 1, 'release:nothing-held', null, 'd3000000-0000-4000-8000-000000000001')$$, '23514');
select pg_temp.expect_error($$select private.ledger_append('d0000000-0000-4000-8000-00000000000a',
  'adjustment', -20000000, 'adjust:too-much')$$, '23514');
select pg_temp.expect_error($$select private.ledger_append('d0000000-0000-4000-8000-00000000000b',
  'settle', 1, 'settle:b', null, 'd3000000-0000-4000-8000-000000000001')$$, '23514');
-- Shapes: amounts positive, references present.
select pg_temp.expect_error($$select private.ledger_append('d0000000-0000-4000-8000-00000000000a',
  'bonus', -5, 'bonus:negative')$$, '23514');
select pg_temp.expect_error($$select private.ledger_append('d0000000-0000-4000-8000-00000000000a',
  'purchase', 5, 'purchase:no-order')$$, '23514');

-- Immutable for every role, including the functions' own.
select pg_temp.expect_error('update public.credit_ledger set amount_micros = 1', '42501');
select pg_temp.expect_error('delete from public.credit_ledger', '42501');
select pg_temp.expect_error('truncate public.credit_ledger', '42501');

-- Trader A sees her rows; trader B sees none of them; neither can write.
set local role authenticated;
set local request.jwt.claims = '{"sub": "d0000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect(pg_temp.rows('select id from public.credit_ledger') = 4, 'A sees her ledger');
select pg_temp.expect(pg_temp.rows('select owner_id from public.credit_balances') = 1, 'A sees her balance');
select pg_temp.expect(pg_temp.rows('select id from public.orders') = 1, 'A sees her order');
select pg_temp.expect_error($$insert into public.credit_ledger (owner_id, event_type, amount_micros, idempotency_key)
  values ('d0000000-0000-4000-8000-00000000000a', 'bonus', 1000000000, 'self-credit')$$, '42501');
select pg_temp.expect_error('update public.orders set status = ''paid''', '42501');
select pg_temp.expect_error('select private.ledger_append(''d0000000-0000-4000-8000-00000000000a'', ''bonus'', 1, ''x'')', '42501');

set local request.jwt.claims = '{"sub": "d0000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect(pg_temp.rows('select id from public.credit_ledger') = 0, 'B sees none of A''s ledger');
select pg_temp.expect(pg_temp.rows('select owner_id from public.credit_balances') = 0, 'B sees no balance of A');
select pg_temp.expect(pg_temp.rows('select id from public.orders') = 0, 'B sees no order of A');
select pg_temp.expect(pg_temp.rows('select id from public.reservations') = 0, 'B sees no reservation of A');

set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error('select * from public.credit_ledger', '42501');
select pg_temp.expect_error('select * from public.credit_balances', '42501');
select pg_temp.expect_error('select * from public.orders', '42501');
select pg_temp.expect_error('select * from public.reservations', '42501');
reset role;

rollback;
