-- Access and behaviour checks for estimates, versions, links, AI usage and the allowance. Runs
-- against a real database inside one transaction that is always rolled back: the two test
-- traders (@example.com) and everything they create are gone afterwards. Run with
-- `npm run test:db`. Any failed expectation raises and psql exits non-zero (ON_ERROR_STOP).
begin;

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

create function pg_temp.expect(p_ok boolean, p_what text) returns void
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then
    raise exception 'expectation failed: %', p_what;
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

-- Affected-row count of a write, without raising.
create function pg_temp.affected(p_sql text) returns bigint
language plpgsql as $$
declare v bigint;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end;
$$;

grant execute on function pg_temp.expect_error(text, text), pg_temp.expect(boolean, text),
  pg_temp.rows(text), pg_temp.affected(text) to anon, authenticated;

create temp table ids (name text primary key, id uuid);
grant select, insert on ids to anon, authenticated;

-- Two traders.
insert into auth.users (id, email, aud, role)
values ('a0000000-0000-4000-8000-00000000000a', 'trader-a@example.com', 'authenticated', 'authenticated'),
       ('b0000000-0000-4000-8000-00000000000b', 'trader-b@example.com', 'authenticated', 'authenticated');
insert into public.businesses (owner_id, name, email, tax_mode)
values ('a0000000-0000-4000-8000-00000000000a', 'Trader A', 'a@example.com', 'none'),
       ('b0000000-0000-4000-8000-00000000000b', 'Trader B', 'b@example.com', 'none');

-- -------------------------------------------------------------------------------------------
-- Trader A creates an estimate through the app's grants.
-- -------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub": "a0000000-0000-4000-8000-00000000000a", "role": "authenticated"}';

with e as (
  insert into public.estimates (customer_name, draft, price_mode, single_inputs, range_pct)
  values ('Customer One', '{"title": "Bathroom"}', 'single', '{"centralCents": 400000}', 15)
  returning id
)
insert into ids select 'a_estimate', id from e;
with e as (insert into public.estimates (draft) values ('{}') returning id)
insert into ids select 'a_draft', id from e;

select pg_temp.expect(
  (select owner_id from public.estimates where id = (select id from ids where name = 'a_estimate'))
    = 'a0000000-0000-4000-8000-00000000000a',
  'owner_id defaults to the signed-in trader');
select pg_temp.expect(
  (select state from public.estimates where id = (select id from ids where name = 'a_estimate')) = 'draft',
  'a new estimate is a draft');

-- Editable columns only.
select pg_temp.expect(pg_temp.affected(
  'update public.estimates set draft = ''{"title": "Bathroom refit"}'' where id = (select id from ids where name = ''a_estimate'')') = 1,
  'A edits her draft');
select pg_temp.expect_error(
  'update public.estimates set state = ''settled'' where id = (select id from ids where name = ''a_estimate'')', '42501');
select pg_temp.expect_error(
  'update public.estimates set owner_id = ''b0000000-0000-4000-8000-00000000000b''', '42501');
select pg_temp.expect_error(
  'insert into public.estimates (owner_id) values (''b0000000-0000-4000-8000-00000000000b'')', '42501');
select pg_temp.expect_error(
  'insert into public.estimate_versions (estimate_id, owner_id, version_number, publish_key, formula_version, price_input, quote, lower_cents, central_cents, upper_cents, snapshot) select id, ''a0000000-0000-4000-8000-00000000000a'', 1, gen_random_uuid(), ''x'', ''{}'', ''{}'', 1, 1, 1, ''{}'' from ids where name = ''a_estimate''', '42501');
select pg_temp.expect_error(
  'insert into public.share_links (version_id, estimate_id, owner_id, token_hash) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), repeat(''a'', 64))', '42501');
select pg_temp.expect_error('insert into public.ai_usage (operation_id, owner_id, input_kind) values (gen_random_uuid(), gen_random_uuid(), ''text'')', '42501');
select pg_temp.expect_error('update public.usage_accounts set free_draft_limit = 1000', '42501');
select pg_temp.expect_error('select private.next_state(''draft'', ''publish'')', '42501');
select pg_temp.expect_error('select * from private.rate_limit_hits', '42501');

reset role;

-- -------------------------------------------------------------------------------------------
-- The functions publish A's estimate (as the edge function would, connected as postgres).
-- -------------------------------------------------------------------------------------------
insert into ids values ('publish_key', gen_random_uuid());
select pg_temp.expect(
  (private.publish_estimate(
    'a0000000-0000-4000-8000-00000000000a', (select id from ids where name = 'a_estimate'),
    (select id from ids where name = 'publish_key'), encode(sha256('token-one'), 'hex'),
    'margin-v1', '{"mode": "single"}', '{"centralCents": 400000}', 340000, 400000, 460000,
    '{"jobTitle": "Bathroom refit"}', null, 'whatsapp') ->> 'outcome') = 'published',
  'publish creates a version and a link');

-- B cannot publish A's estimate.
select pg_temp.expect(
  (private.publish_estimate(
    'b0000000-0000-4000-8000-00000000000b', (select id from ids where name = 'a_estimate'),
    gen_random_uuid(), encode(sha256('token-b'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}',
    null, null) ->> 'outcome') = 'not_found',
  'another trader cannot publish an estimate');

select pg_temp.expect(
  (select state from public.estimates where id = (select id from ids where name = 'a_estimate')) = 'published',
  'the estimate is published');

-- Published versions are immutable, even for the functions' own role.
select pg_temp.expect_error('update public.estimate_versions set lower_cents = 1', '42501');
select pg_temp.expect_error('delete from public.estimate_versions', '42501');

-- A retry with the same publish key re-issues the link: the first one stops working.
select private.publish_estimate(
  'a0000000-0000-4000-8000-00000000000a', (select id from ids where name = 'a_estimate'),
  (select id from ids where name = 'publish_key'), encode(sha256('token-two'), 'hex'),
  'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'whatsapp');
select pg_temp.expect(
  (select count(*) from public.estimate_versions where estimate_id = (select id from ids where name = 'a_estimate')) = 1,
  'a retried publish does not add a version');
select pg_temp.expect(private.resolve_link(encode(sha256('token-one'), 'hex')) is null,
  'the replaced link no longer resolves');
select pg_temp.expect(private.resolve_link(encode(sha256('token-two'), 'hex')) ->> 'snapshot' is not null,
  'the re-issued link resolves');
select pg_temp.expect(private.resolve_link(encode(sha256('no-such-token'), 'hex')) is null,
  'an unknown token resolves to nothing');

-- -------------------------------------------------------------------------------------------
-- Trader A: shares, sees her rows; the token hash stays out of reach.
-- -------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub": "a0000000-0000-4000-8000-00000000000a", "role": "authenticated"}';

select pg_temp.expect(
  public.mark_estimate_shared((select id from ids where name = 'a_estimate')) = 'shared',
  'A marks her estimate as sent');
select pg_temp.expect(pg_temp.rows('select id from public.estimate_versions') = 1, 'A sees her version');
select pg_temp.expect(pg_temp.rows('select id, expires_at, revoked_at from public.share_links') = 2,
  'A sees her links');
select pg_temp.expect_error('select token_hash from public.share_links', '42501');
select pg_temp.expect_error('select result from public.ai_usage', '42501');
select pg_temp.expect_error('update public.estimate_versions set lower_cents = 1', '42501');
select pg_temp.expect(pg_temp.affected(
  'delete from public.estimates where id = (select id from ids where name = ''a_estimate'')') = 0,
  'a published estimate cannot be deleted');

-- -------------------------------------------------------------------------------------------
-- Trader B: sees and changes nothing of A's.
-- -------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub": "b0000000-0000-4000-8000-00000000000b", "role": "authenticated"}';

select pg_temp.expect(pg_temp.rows('select id from public.estimates') = 0, 'B sees no estimates of A');
select pg_temp.expect(pg_temp.rows('select id from public.estimate_versions') = 0, 'B sees no versions of A');
select pg_temp.expect(pg_temp.rows('select id from public.share_links') = 0, 'B sees no links of A');
select pg_temp.expect(pg_temp.rows('select id from public.ai_usage') = 0, 'B sees no usage of A');
select pg_temp.expect(pg_temp.rows('select owner_id from public.usage_accounts') = 0, 'B sees no account of A');
select pg_temp.expect(pg_temp.rows('select owner_id from public.businesses') = 1, 'B sees only her business');
select pg_temp.expect(pg_temp.affected(
  'update public.estimates set customer_name = ''x'' where id = (select id from ids where name = ''a_estimate'')') = 0,
  'B cannot edit A''s estimate');
select pg_temp.expect(pg_temp.affected(
  'delete from public.estimates where id = (select id from ids where name = ''a_draft'')') = 0,
  'B cannot delete A''s draft');
select pg_temp.expect_error(
  'select public.mark_estimate_shared((select id from ids where name = ''a_estimate''))', 'P0002');

-- A can delete her own unpublished draft.
set local request.jwt.claims = '{"sub": "a0000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect(pg_temp.affected(
  'delete from public.estimates where id = (select id from ids where name = ''a_draft'')') = 1,
  'A deletes her unpublished draft');

-- -------------------------------------------------------------------------------------------
-- anon: no table, no function.
-- -------------------------------------------------------------------------------------------
set local role anon;
reset request.jwt.claims;

select pg_temp.expect_error('select * from public.estimates', '42501');
select pg_temp.expect_error('select * from public.estimate_versions', '42501');
select pg_temp.expect_error('select * from public.share_links', '42501');
select pg_temp.expect_error('select * from public.ai_usage', '42501');
select pg_temp.expect_error('select * from public.usage_accounts', '42501');
select pg_temp.expect_error('insert into public.estimates (draft) values (''{}'')', '42501');
select pg_temp.expect_error('update public.share_links set revoked_at = null', '42501');
select pg_temp.expect_error('delete from public.estimate_versions', '42501');
select pg_temp.expect_error('select public.mark_estimate_shared(gen_random_uuid())', '42501');
select pg_temp.expect_error('select private.resolve_link(''x'')', '42501');
select pg_temp.expect_error('select private.record_view(''x'')', '42501');

reset role;

-- -------------------------------------------------------------------------------------------
-- The customer's view: evidence once, state evidenced; revoke and expiry.
-- -------------------------------------------------------------------------------------------
select pg_temp.expect(private.record_view(encode(sha256('token-two'), 'hex')) is not null, 'first view');
create temp table first_view as
  select first_viewed_at, evidence_at from public.share_links
  where token_hash = encode(sha256('token-two'), 'hex');
select pg_sleep(0.01);
select private.record_view(encode(sha256('token-two'), 'hex'));
select pg_temp.expect(
  (select l.first_viewed_at = f.first_viewed_at and l.evidence_at = f.evidence_at
     and l.view_count = 2 and l.evidence_type = 'customer_view'
   from public.share_links l, first_view f
   where l.token_hash = encode(sha256('token-two'), 'hex')),
  'evidence is recorded once; a second tap only counts');
select pg_temp.expect(
  (select state from public.estimates where id = (select id from ids where name = 'a_estimate')) = 'evidenced',
  'the estimate is evidenced');
select pg_temp.expect(private.record_view(encode(sha256('token-one'), 'hex')) is null,
  'a replaced link records nothing');

select pg_temp.expect(private.revoke_estimate(
  'b0000000-0000-4000-8000-00000000000b', (select id from ids where name = 'a_estimate')) is null,
  'B cannot revoke A''s estimate');
select pg_temp.expect(private.revoke_estimate(
  'a0000000-0000-4000-8000-00000000000a', (select id from ids where name = 'a_estimate')) = 1,
  'A revokes her link');
select pg_temp.expect(private.resolve_link(encode(sha256('token-two'), 'hex')) is null,
  'a revoked link resolves to nothing');
select pg_temp.expect(private.record_view(encode(sha256('token-two'), 'hex')) is null,
  'a revoked link records nothing');
select pg_temp.expect(
  (select state from public.estimates where id = (select id from ids where name = 'a_estimate')) = 'evidenced',
  'revoking after a view keeps the evidence');

-- Expiry: a second version whose link is past its 30 days.
select private.publish_estimate(
  'a0000000-0000-4000-8000-00000000000a', (select id from ids where name = 'a_estimate'),
  gen_random_uuid(), encode(sha256('token-three'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}',
  null, 'email');
select pg_temp.expect(
  (select version_number from public.estimate_versions
   where id = (select current_version_id from public.estimates where id = (select id from ids where name = 'a_estimate'))) = 2,
  'a revision is version 2');
update public.share_links set expires_at = now() - interval '1 second'
  where token_hash = encode(sha256('token-three'), 'hex');
select pg_temp.expect(private.resolve_link(encode(sha256('token-three'), 'hex')) is null,
  'an expired link resolves to nothing');
select pg_temp.expect(private.record_view(encode(sha256('token-three'), 'hex')) is null,
  'an expired link records nothing');
select pg_temp.expect(
  (select state from public.estimates where id = (select id from ids where name = 'a_estimate')) = 'expired',
  'the estimate shows as expired');

-- A rounded range may sit past its central price (0% at 4,540.00 reads 4,550 - 4,550, VAT
-- included): stored as given (20261208100000). The high end is still never below the low end.
select private.publish_estimate(
  'a0000000-0000-4000-8000-00000000000a', (select id from ids where name = 'a_estimate'),
  gen_random_uuid(), encode(sha256('token-four'), 'hex'), 'margin-v1', '{}', '{}', 455000, 454000,
  455000, '{}', null, 'email');
select pg_temp.expect(
  (select lower_cents = 455000 and central_cents = 454000 from public.estimate_versions
   where id = (select current_version_id from public.estimates where id = (select id from ids where name = 'a_estimate'))),
  'a 0% range rounded past its central price is stored');
select pg_temp.expect_error($$select private.publish_estimate(
  'a0000000-0000-4000-8000-00000000000a', (select id from ids where name = 'a_estimate'),
  gen_random_uuid(), encode(sha256('token-five'), 'hex'), 'margin-v1', '{}', '{}', 2000, 1500,
  1000, '{}', null, 'email')$$, '23514');

-- -------------------------------------------------------------------------------------------
-- AI operations: idempotency and rate limits. Since the flat price (20261130270000) readings
-- need no balance and use no allowance; the allowance counts estimates sent (reserve.sql).
-- -------------------------------------------------------------------------------------------
create temp table b_estimates as
  select gen_random_uuid() as id, n from generate_series(1, 5) n;
insert into public.estimates (id, owner_id) select id, 'b0000000-0000-4000-8000-00000000000b' from b_estimates;

create function pg_temp.claim(p_n integer, p_op uuid) returns jsonb language sql as $$
  select private.claim_ai_operation('b0000000-0000-4000-8000-00000000000b',
    (select id from b_estimates where n = p_n), p_op, 'text', null)
$$;

insert into ids values ('op1', gen_random_uuid());
select pg_temp.expect((pg_temp.claim(1, (select id from ids where name = 'op1')) ->> 'outcome') = 'claimed',
  'a reading is claimed');
select pg_temp.expect((pg_temp.claim(1, (select id from ids where name = 'op1')) ->> 'outcome') = 'in_progress',
  'a concurrent retry of a pending operation waits');
select private.complete_ai_operation((select id from ids where name = 'op1'),
  '{"extract_provider": "anthropic", "input_tokens": 900, "output_tokens": 300}', '{"title": "x"}');
select pg_temp.expect((pg_temp.claim(1, (select id from ids where name = 'op1')) -> 'result' ->> 'title') = 'x',
  'a retry of a finished operation replays its result');
select pg_temp.expect((select count(*) from public.ai_usage where operation_id = (select id from ids where name = 'op1')) = 1,
  'one usage row per operation');

-- Readings use none of the free allowance (it counts estimates sent).
select pg_temp.expect((pg_temp.claim(1, gen_random_uuid()) ->> 'free_drafts_remaining') = '3',
  'reading does not touch the allowance');

-- A failed operation does not count, and its retry reuses the row.
insert into ids values ('op_fail', gen_random_uuid());
select pg_temp.claim(2, (select id from ids where name = 'op_fail'));
select private.fail_ai_operation((select id from ids where name = 'op_fail'), 'ai_failed', '{}');
select pg_temp.claim(3, gen_random_uuid());
select pg_temp.expect((pg_temp.claim(2, (select id from ids where name = 'op_fail')) ->> 'outcome') = 'claimed',
  'a failed operation can be retried');
select pg_temp.expect((select count(*) from public.ai_usage where operation_id = (select id from ids where name = 'op_fail')) = 1,
  'the retry reuses the usage row');
select pg_temp.expect((pg_temp.claim(4, gen_random_uuid()) ->> 'outcome') = 'claimed',
  'a fourth estimate is read without any balance');

-- Per-estimate cap: 3 live operations.
select pg_temp.claim(1, gen_random_uuid());
select pg_temp.expect((pg_temp.claim(1, gen_random_uuid()) ->> 'outcome') = 'rate_limited',
  'at most 3 operations per estimate');

-- Another trader's estimate or operation is not found.
select pg_temp.expect((private.claim_ai_operation('a0000000-0000-4000-8000-00000000000a',
  (select id from b_estimates where n = 5), gen_random_uuid(), 'text', null) ->> 'outcome') = 'not_found',
  'A cannot process B''s estimate');
select pg_temp.expect((private.claim_ai_operation('a0000000-0000-4000-8000-00000000000a',
  (select id from b_estimates where n = 1), (select id from ids where name = 'op1'), 'text', null) ->> 'outcome') = 'not_found',
  'A cannot replay B''s operation');

-- Audio paths must sit in the trader's own estimate folder.
select pg_temp.expect((private.claim_ai_operation('b0000000-0000-4000-8000-00000000000b',
  (select id from b_estimates where n = 1), gen_random_uuid(), 'audio',
  'a0000000-0000-4000-8000-00000000000a/x/y.webm') ->> 'outcome') = 'bad_path',
  'an audio path outside the trader''s folder is refused');

-- The state table matches src/lib/estimate/state.ts on a few edges.
select pg_temp.expect(private.next_state('draft', 'view') is null, 'draft cannot be viewed');
select pg_temp.expect(private.next_state('shared', 'settle') is null, 'shared cannot settle');
select pg_temp.expect(private.next_state('evidenced', 'revoke') = 'evidenced', 'evidence survives revoke');
select pg_temp.expect(private.next_state('revoked', 'publish') = 'published', 'republish after revoke');

-- Rate limiter.
select pg_temp.expect(private.rate_limit_take('test', 'h', 2), 'first hit');
select pg_temp.expect(private.rate_limit_take('test', 'h', 2), 'second hit');
select pg_temp.expect(not private.rate_limit_take('test', 'h', 2), 'third hit is limited');

rollback;
