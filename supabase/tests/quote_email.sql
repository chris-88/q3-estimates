-- Email me a copy (round 20): the per-link count. 3 per link, per link (not per job), no column
-- for an address, closed to the API roles. Rolled back; the test trader is @example.com.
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
grant execute on function pg_temp.expect(boolean, text), pg_temp.expect_error(text, text) to anon, authenticated;

insert into auth.users (id, email, aud, role) values
  ('f8000000-0000-4000-8000-00000000000a', 'copy-a@example.com', 'authenticated', 'authenticated');
insert into public.businesses (owner_id, name, email) values
  ('f8000000-0000-4000-8000-00000000000a', 'Copy Joinery', 'office@example.com');
create temp table est (id uuid default gen_random_uuid());
insert into est default values;
insert into public.estimates (id, owner_id, customer_name)
  select id, 'f8000000-0000-4000-8000-00000000000a', 'Aoife Test' from est;
select private.publish_estimate('f8000000-0000-4000-8000-00000000000a', (select id from est), gen_random_uuid(),
  encode(sha256('e-copy'::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1,
  '{"jobTitle": "Hall", "taxLabel": "VAT included"}', null, 'share');
create function pg_temp.quote(p_token text) returns uuid language sql as $$
  select private.publish_quote('f8000000-0000-4000-8000-00000000000a', (select id from est),
    (select current_version_id from public.estimates where id = (select id from est)), gen_random_uuid(),
    encode(sha256(p_token::bytea), 'hex'), 980000, 'included', 'VAT included',
    (now() at time zone 'Europe/Dublin')::date + 30, null, '{"jobTitle": "Hall"}', null, 'whatsapp');
  select id from public.quote_links where token_hash = encode(sha256(p_token::bytea), 'hex')
$$;
create temp table l1 as select pg_temp.quote('q-copy-1') as id;

select pg_temp.expect(private.claim_quote_email((select id from l1), 3), 'first');
select pg_temp.expect(private.claim_quote_email((select id from l1), 3), 'second');
select pg_temp.expect(private.claim_quote_email((select id from l1), 3), 'third');
select pg_temp.expect(not private.claim_quote_email((select id from l1), 3), 'a fourth is refused');
select pg_temp.expect(not private.claim_quote_email(gen_random_uuid(), 3), 'an unknown link is refused');
-- An updated quote is a new link with its own three.
create temp table l2 as select pg_temp.quote('q-copy-2') as id;
select pg_temp.expect(private.claim_quote_email((select id from l2), 3), 'the new link starts again');
select pg_temp.expect((select count(*) = 4 from private.quote_email_sends
  where link_id in ((select id from l1), (select id from l2))), 'four counted');

-- No address anywhere: the table has the link and the time only.
select pg_temp.expect((select array_agg(column_name::text order by column_name) = array['created_at', 'id', 'link_id']
  from information_schema.columns where table_schema = 'private' and table_name = 'quote_email_sends'),
  'no column for an address');

set local role anon;
select pg_temp.expect_error($$select private.claim_quote_email(gen_random_uuid(), 3)$$, '42501');
reset role;
set local role authenticated;
select pg_temp.expect_error($$select private.claim_quote_email(gen_random_uuid(), 3)$$, '42501');
select pg_temp.expect_error($$select count(*) from private.quote_email_sends$$, '42501');
reset role;

rollback;
