-- House mode: membership (staff, not staff, bridge down, lapsed), no charge for members, the
-- enquiry link only for members, the bridge outbox and the customer's next step. Rolled back;
-- the test users are @example.com.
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

-- H is staff, T is a trader.
insert into auth.users (id, email, aud, role)
values ('d4000000-0000-4000-8000-0000000000aa', 'house-staff@example.com', 'authenticated', 'authenticated'),
       ('d4000000-0000-4000-8000-0000000000bb', 'house-trader@example.com', 'authenticated', 'authenticated');

create function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end;
$$;
grant execute on function pg_temp.as_user(uuid) to authenticated;
create temp table ids (name text primary key, id uuid);
grant select, insert on ids to authenticated;
create function pg_temp.e(p text) returns uuid language sql as $$ select id from ids where name = p $$;
grant execute on function pg_temp.e(text) to authenticated;

-- -------------------------------------------------------------------------------------------
-- Membership
-- -------------------------------------------------------------------------------------------
select private.record_house_check('d4000000-0000-4000-8000-0000000000aa', true, 'Q3 Interiors', '01 555 0100', 'office@example.com');
select private.record_house_check('d4000000-0000-4000-8000-0000000000bb', false, null, null, null);

set local role authenticated;
select pg_temp.as_user('d4000000-0000-4000-8000-0000000000aa');
select pg_temp.expect(public.is_house_member(), 'staff is a member');
select pg_temp.expect(pg_temp.rows('select * from public.house_members') = 1, 'staff reads her membership');
select pg_temp.expect_error('update public.house_members set house_name = ''Mine''', '42501');
select pg_temp.as_user('d4000000-0000-4000-8000-0000000000bb');
select pg_temp.expect(not public.is_house_member(), 'a trader is not');
select pg_temp.expect(pg_temp.rows('select * from public.house_members') = 0, 'a trader sees no membership');
reset role;

-- Bridge down: the last answer stands for 24 hours, then lapses.
update public.house_members set confirmed_at = now() - interval '23 hours' where user_id = 'd4000000-0000-4000-8000-0000000000aa';
select private.touch_house_check('d4000000-0000-4000-8000-0000000000aa');
select pg_temp.expect(exists (select 1 from private.active_house('d4000000-0000-4000-8000-0000000000aa')), 'kept within 24 hours');
update public.house_members set confirmed_at = now() - interval '25 hours' where user_id = 'd4000000-0000-4000-8000-0000000000aa';
select pg_temp.expect(not exists (select 1 from private.active_house('d4000000-0000-4000-8000-0000000000aa')), 'lapsed after 24 hours');
-- Confirmed again; then the bridge says no longer staff: removed.
select private.record_house_check('d4000000-0000-4000-8000-0000000000aa', true, 'Q3 Interiors', '01 555 0100', 'office@example.com');
select pg_temp.expect(exists (select 1 from private.active_house('d4000000-0000-4000-8000-0000000000aa')), 'confirmed again');

-- -------------------------------------------------------------------------------------------
-- The enquiry link: members only, at creation only
-- -------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('d4000000-0000-4000-8000-0000000000bb');
select pg_temp.expect_error($$insert into public.estimates (enquiry_ref) values ('e5000000-0000-4000-8000-000000000001')$$, '42501');
with e as (insert into public.estimates (notes) values ('trader job') returning id)
insert into ids select 'b1', id from e;
select pg_temp.as_user('d4000000-0000-4000-8000-0000000000aa');
with e as (insert into public.estimates (enquiry_ref) values ('e5000000-0000-4000-8000-000000000001') returning id)
insert into ids select 'a1', id from e;
with e as (insert into public.estimates (notes) values ('walk-in') returning id)
insert into ids select 'a2', id from e;
select pg_temp.expect_error($$update public.estimates set enquiry_ref = 'e5000000-0000-4000-8000-000000000002'$$, '42501');
reset role;

-- -------------------------------------------------------------------------------------------
-- No charge for members; caps still apply
-- -------------------------------------------------------------------------------------------
select pg_temp.expect((private.claim_ai_operation('d4000000-0000-4000-8000-0000000000aa',
  pg_temp.e('a1'), 'd6000000-0000-4000-8000-000000000001', 'text', null) ->> 'free_reason') = 'house', 'house usage is free');
select private.complete_ai_operation('d6000000-0000-4000-8000-000000000001', '{"input_tokens": 50000, "output_tokens": 20000}', '{}');
select pg_temp.expect((select row(free, free_reason, charge_state)::text from public.ai_usage
  where operation_id = 'd6000000-0000-4000-8000-000000000001') = '(t,house,free)', 'recorded, free, reason house');
select pg_temp.expect((select actual_cost_micros > 0 from public.ai_usage where operation_id = 'd6000000-0000-4000-8000-000000000001'),
  'its cost is still visible');
select pg_temp.expect(private.free_drafts_remaining('d4000000-0000-4000-8000-0000000000aa') = 3, 'no free-allowance counting');

select pg_temp.expect((private.publish_estimate('d4000000-0000-4000-8000-0000000000aa', pg_temp.e('a1'),
  gen_random_uuid(), encode(sha256('house-1'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1,
  '{"taxLabel": "VAT included", "house": true}', null, 'whatsapp') ->> 'reserved_micros')::bigint = 0, 'no reservation');
select private.record_view(encode(sha256('house-1'), 'hex'));
select pg_temp.expect((select count(*) from public.credit_ledger where owner_id = 'd4000000-0000-4000-8000-0000000000aa') = 0, 'no ledger rows');
select pg_temp.expect((select count(*) from public.reservations where owner_id = 'd4000000-0000-4000-8000-0000000000aa') = 0, 'no reservations');

insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free, free_reason, created_at)
select gen_random_uuid(), 'd4000000-0000-4000-8000-0000000000aa', null, 'text', 'failed', true, 'house', now() - interval '2 hours'
from generate_series(1, 30);
select pg_temp.expect((private.claim_ai_operation('d4000000-0000-4000-8000-0000000000aa',
  pg_temp.e('a2'), gen_random_uuid(), 'text', null) ->> 'reason') = 'daily', 'daily caps apply to members');

-- -------------------------------------------------------------------------------------------
-- The outbox
-- -------------------------------------------------------------------------------------------
create function pg_temp.kinds(p_estimate uuid) returns text language sql as $$
  select string_agg(kind, ',' order by id) from private.bridge_outbox where estimate_id = p_estimate
$$;
select pg_temp.expect(pg_temp.kinds(pg_temp.e('a1')) = 'sent,next_step,viewed', 'sent, next step, viewed');
select pg_temp.expect((select payload ->> 'staffEmail' from private.bridge_outbox
  where estimate_id = pg_temp.e('a1') and kind = 'sent') = 'house-staff@example.com', 'staff email from sign-in');
select pg_temp.expect((select payload ->> 'vatLabel' from private.bridge_outbox
  where estimate_id = pg_temp.e('a1') and kind = 'sent') = 'VAT included', 'VAT label');
select private.record_view(encode(sha256('house-1'), 'hex'));
select pg_temp.expect((select count(*) from private.bridge_outbox where estimate_id = pg_temp.e('a1') and kind = 'viewed') = 1, 'viewed once');
select private.revoke_estimate('d4000000-0000-4000-8000-0000000000aa', pg_temp.e('a1'));
select pg_temp.expect(pg_temp.kinds(pg_temp.e('a1')) = 'sent,next_step,viewed,withdrawn', 'withdrawn');
-- A revision is a new version: a new `sent`.
select private.publish_estimate('d4000000-0000-4000-8000-0000000000aa', pg_temp.e('a1'),
  gen_random_uuid(), encode(sha256('house-2'), 'hex'), 'margin-v1', '{}', '{}', 2, 2, 2, '{"taxLabel": "VAT included"}', null, 'email');
select pg_temp.expect((select count(*) from private.bridge_outbox where estimate_id = pg_temp.e('a1') and kind = 'sent') = 2, 'one sent per version');
-- An estimate without an enquiry sends nothing.
select private.publish_estimate('d4000000-0000-4000-8000-0000000000aa', pg_temp.e('a2'),
  gen_random_uuid(), encode(sha256('house-3'), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share');
select pg_temp.expect(pg_temp.kinds(pg_temp.e('a2')) is null, 'no enquiry, no events');

-- Delivery leases: claimed rows are not handed out twice; failures keep them for a retry.
create temp table claimed as select * from private.outbox_claim(100, pg_temp.e('a1'));
select pg_temp.expect((select count(*) from claimed) = 6, 'six due rows claimed');
select pg_temp.expect((select count(*) from private.outbox_claim(100, pg_temp.e('a1'))) = 0, 'not handed out twice');
select private.outbox_failed(id, 'bridge 503') from claimed where kind = 'sent';
select private.outbox_delivered(id) from claimed where kind in ('viewed', 'withdrawn');
update private.bridge_outbox set next_attempt_at = now() - interval '1 second' where estimate_id = pg_temp.e('a1');
select pg_temp.expect((select count(*) from private.outbox_claim(100, pg_temp.e('a1'))) = 4,
  'undelivered rows come back after their back-off');
select pg_temp.expect((select attempts from private.bridge_outbox where estimate_id = pg_temp.e('a1')
  and kind = 'sent' order by id limit 1) = 2, 'attempts counted');

-- The next step: book.q3interiors.ie only, stored once, served with the link.
select pg_temp.expect_error($$select private.set_next_step((select current_version_id from public.estimates
  where id = pg_temp.e('a1')), 'Get my quote', 'https://evil.example/q')$$, '23514');
select private.set_next_step((select current_version_id from public.estimates where id = pg_temp.e('a1')),
  'Get my quote', 'https://book.q3interiors.ie/#/enquiry/abc?step=quote');
select pg_temp.expect((select delivered_at is not null from private.bridge_outbox where estimate_id = pg_temp.e('a1')
  and kind = 'next_step' and version_id = (select current_version_id from public.estimates where id = pg_temp.e('a1'))),
  'next step closes its outbox row');
select pg_temp.expect((private.next_step_for_link((select id from public.share_links where token_hash = encode(sha256('house-2'), 'hex'))) ->> 'url')
  = 'https://book.q3interiors.ie/#/enquiry/abc?step=quote', 'served with the link');

-- A permanent refusal is never claimed again.
select private.outbox_give_up(id, 'status_404') from private.bridge_outbox
  where estimate_id = pg_temp.e('a1') and kind = 'sent' order by id limit 1;
update private.bridge_outbox set next_attempt_at = now() - interval '1 second' where estimate_id = pg_temp.e('a1');
select pg_temp.expect(not exists (select 1 from private.outbox_claim(100, pg_temp.e('a1')) c
  where c.last_error like 'gave up%'), 'a given-up row is not claimed');

-- Nobody outside the functions reaches the outbox or next steps.
set local role authenticated;
select pg_temp.expect_error('select * from private.bridge_outbox', '42501');
select pg_temp.expect_error('select private.next_step_for_link(gen_random_uuid())', '42501');
set local role anon;
select pg_temp.expect_error('select public.is_house_member()', '42501');
select pg_temp.expect_error('select * from public.house_members', '42501');
reset role;

rollback;
