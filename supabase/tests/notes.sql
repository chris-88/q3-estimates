-- Notes and suggested figures: owner-only, capped, kept from the AI pass, never published.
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
create function pg_temp.rows(p_sql text) returns bigint language plpgsql as $$
declare v bigint;
begin
  execute format('select count(*) from (%s) q', p_sql) into v;
  return v;
end;
$$;
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text),
  pg_temp.rows(text) to anon, authenticated;

insert into auth.users (id, email, aud, role)
values ('c2000000-0000-4000-8000-00000000000a', 'notes-a@example.com', 'authenticated', 'authenticated'),
       ('c2000000-0000-4000-8000-00000000000b', 'notes-b@example.com', 'authenticated', 'authenticated');
insert into public.estimates (id, owner_id, notes)
values ('c3000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-00000000000a', 'Bathroom, about 4,000');

-- process keeps the figures it read on the estimate.
select private.claim_ai_operation('c2000000-0000-4000-8000-00000000000a', 'c3000000-0000-4000-8000-000000000001',
  'c4000000-0000-4000-8000-000000000001', 'text', null);
select private.complete_ai_operation('c4000000-0000-4000-8000-000000000001', '{"input_tokens": 100}',
  '{"figures": {"materialsCents": null, "days": null, "labourCents": null, "statedTotalCents": 400000}}');
select pg_temp.expect((select suggested_figures ->> 'statedTotalCents' from public.estimates
  where id = 'c3000000-0000-4000-8000-000000000001') = '400000', 'figures kept on the estimate');

set local role authenticated;
set local request.jwt.claims = '{"sub": "c2000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect(pg_temp.rows('select notes, suggested_figures from public.estimates where notes is not null') = 1, 'A reads her notes');
update public.estimates set notes = 'Kitchen', suggested_figures = null where id = 'c3000000-0000-4000-8000-000000000001';
select pg_temp.expect_error($$update public.estimates set notes = repeat('x', 20001)$$, '23514');
select pg_temp.expect_error($$update public.estimates set suggested_figures = '[1]'$$, '23514');
set local request.jwt.claims = '{"sub": "c2000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect(pg_temp.rows('select notes from public.estimates') = 0, 'B sees none of A''s notes');
set local role anon;
reset request.jwt.claims;
select pg_temp.expect_error('select notes from public.estimates', '42501');
reset role;

select pg_temp.expect((select notes from public.estimates where id = 'c3000000-0000-4000-8000-000000000001') = 'Kitchen', 'A edited');

rollback;
