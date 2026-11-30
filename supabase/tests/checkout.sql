-- Checkout and webhook crediting with recorded-shape Stripe events: a paid session credits €10
-- plus the €10 bonus once; a replayed or second event for it credits nothing more; a second
-- purchase gets no bonus; unpaid, expired, failed, mismatched or unknown sessions credit nothing.
-- Rolled back; the test trader is @example.com.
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
grant execute on function pg_temp.expect_error(text, text) to anon, authenticated;

insert into auth.users (id, email, aud, role)
values ('a1000000-0000-4000-8000-00000000000a', 'checkout@example.com', 'authenticated', 'authenticated');

create temp table o (n integer primary key, id uuid);
create function pg_temp.order_for(p_n integer, p_session text) returns void language plpgsql as $$
declare r jsonb;
begin
  r := private.create_order('a1000000-0000-4000-8000-00000000000a');
  insert into o values (p_n, (r ->> 'order_id')::uuid);
  perform private.attach_checkout_session((r ->> 'order_id')::uuid, p_session, false);
end;
$$;
create function pg_temp.credit(p_event text, p_type text, p_session text, p_status text,
  p_amount bigint default 1000, p_currency text default 'eur') returns text language sql as $$
  select private.credit_checkout(p_event, p_type, p_session, p_status, p_amount, p_currency, false) ->> 'outcome'
$$;
create function pg_temp.bal() returns bigint language sql as $$
  select balance_micros from private.account_balance('a1000000-0000-4000-8000-00000000000a')
$$;

-- The order's price and credit are fixed server-side.
select pg_temp.order_for(1, 'cs_test_1');
select pg_temp.expect((select row(product, price_cents, credit_micros, status)::text from public.orders
  where id = (select id from o where n = 1)) = '(founding_pack,1000,10000000,open)', 'fixed product');

-- Completed but not yet paid (an async method): nothing.
select pg_temp.expect(pg_temp.credit('evt_1', 'checkout.session.completed', 'cs_test_1', 'unpaid') = 'not_paid', 'unpaid');
select pg_temp.expect(pg_temp.bal() = 0, 'unpaid credits nothing');
-- Paid later: €10 + €10 bonus.
select pg_temp.expect(pg_temp.credit('evt_2', 'checkout.session.async_payment_succeeded', 'cs_test_1', 'paid') = 'credited', 'paid');
select pg_temp.expect(pg_temp.bal() = 20000000, '€10 plus the €10 bonus');
-- The same event replayed, and another event for the same session: no more credit.
select pg_temp.expect(pg_temp.credit('evt_2', 'checkout.session.async_payment_succeeded', 'cs_test_1', 'paid') = 'duplicate', 'replay');
select pg_temp.expect(pg_temp.credit('evt_3', 'checkout.session.completed', 'cs_test_1', 'paid') = 'already_credited', 'second event');
select pg_temp.expect(pg_temp.bal() = 20000000, 'still €20');
select pg_temp.expect((select status from public.orders where id = (select id from o where n = 1)) = 'paid', 'order paid');

-- A second purchase: €10, no second bonus.
select pg_temp.order_for(2, 'cs_test_2');
select pg_temp.expect(pg_temp.credit('evt_4', 'checkout.session.completed', 'cs_test_2', 'paid') = 'credited', 'second purchase');
select pg_temp.expect(pg_temp.bal() = 30000000, 'no second bonus');
select pg_temp.expect((select count(*) from public.credit_ledger where owner_id = 'a1000000-0000-4000-8000-00000000000a'
  and event_type = 'bonus') = 1, 'one bonus ever');

-- Expired and failed sessions credit nothing; a late paid event for an expired order is honoured
-- only if Stripe says it was paid (it cannot be, so this stays theoretical).
select pg_temp.order_for(3, 'cs_test_3');
select pg_temp.expect(pg_temp.credit('evt_5', 'checkout.session.expired', 'cs_test_3', 'unpaid') = 'expired', 'expired');
select pg_temp.order_for(4, 'cs_test_4');
select pg_temp.expect(pg_temp.credit('evt_6', 'checkout.session.async_payment_failed', 'cs_test_4', 'unpaid') = 'failed', 'failed');
select pg_temp.expect(pg_temp.bal() = 30000000, 'expired and failed credit nothing');

-- A paid event whose amount or currency differs from the order: nothing.
select pg_temp.order_for(5, 'cs_test_5');
select pg_temp.expect(pg_temp.credit('evt_7', 'checkout.session.completed', 'cs_test_5', 'paid', 1) = 'amount_mismatch', 'amount');
select pg_temp.expect(pg_temp.credit('evt_8', 'checkout.session.completed', 'cs_test_5', 'paid', 1000, 'usd') = 'amount_mismatch', 'currency');
select pg_temp.expect(pg_temp.bal() = 30000000, 'mismatches credit nothing');

-- Unknown session and other event types: recorded, nothing credited.
select pg_temp.expect(pg_temp.credit('evt_9', 'checkout.session.completed', 'cs_nobody', 'paid') = 'unknown_session', 'unknown');
select pg_temp.expect(pg_temp.credit('evt_10', 'charge.refunded', 'cs_test_1', 'paid') = 'ignored', 'ignored');
select pg_temp.expect((select count(*) from public.stripe_events where event_id ~ '^evt_[0-9]+$') = 10, 'every event recorded once');

-- Checkout attempts are rate limited: 10 an hour (5 made above).
select private.create_order('a1000000-0000-4000-8000-00000000000a') from generate_series(1, 5);
select pg_temp.expect((private.create_order('a1000000-0000-4000-8000-00000000000a') ->> 'outcome') = 'rate_limited', 'checkout rate limit');

set local role authenticated;
select pg_temp.expect_error('select * from public.stripe_events', '42501');
select pg_temp.expect_error('select private.credit_checkout(''e'', ''t'', ''s'', ''paid'', 1000, ''eur'', false)', '42501');
set local role anon;
select pg_temp.expect_error('select * from public.stripe_events', '42501');
reset role;

rollback;
