-- Push subscriptions (round 17): save and remove per user (RLS: each sees only his own), only the
-- push services' hosts, the claim (once per event, first views only while fresh) and the result
-- (404/410 remove). Rolled back; the test traders are @example.com.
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
  ('f7000000-0000-4000-8000-00000000000a', 'push-a@example.com', 'authenticated', 'authenticated'),
  ('f7000000-0000-4000-8000-00000000000b', 'push-b@example.com', 'authenticated', 'authenticated');
create temp table k as select repeat('B', 87) as p256dh, repeat('a', 22) as auth;
grant select on k to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub": "f7000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/phone-a', (select p256dh from k), (select auth from k), 'Pixel');
select public.save_push_subscription('https://web.push.apple.com/QKiphone', (select p256dh from k), (select auth from k), null);
-- Saving the same endpoint again updates it, not a second row.
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/phone-a', (select p256dh from k), (select auth from k), 'Pixel 9');
select pg_temp.expect((select count(*) from public.push_subscriptions) = 2, 'A sees his two');
select pg_temp.expect_error($$select p256dh from public.push_subscriptions$$, '42501');
select pg_temp.expect_error($$select public.save_push_subscription('https://evil.example.com/x', (select p256dh from k), (select auth from k), null)$$, '23514');
select pg_temp.expect_error($$select public.save_push_subscription('http://fcm.googleapis.com/fcm/send/x', (select p256dh from k), (select auth from k), null)$$, '23514');
select pg_temp.expect_error($$select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/x', 'short', (select auth from k), null)$$, '23514');
select pg_temp.expect_error($$insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth)
  values ('f7000000-0000-4000-8000-00000000000a', 'https://fcm.googleapis.com/x', 'x', 'y')$$, '42501');
set local request.jwt.claims = '{"sub": "f7000000-0000-4000-8000-00000000000b", "role": "authenticated"}';
select pg_temp.expect((select count(*) from public.push_subscriptions) = 0, 'B sees none of A''s');
select pg_temp.expect(public.remove_push_subscription('https://web.push.apple.com/QKiphone') = 0, 'B cannot remove A''s');
set local request.jwt.claims = '{"sub": "f7000000-0000-4000-8000-00000000000a", "role": "authenticated"}';
select pg_temp.expect(public.remove_push_subscription('https://web.push.apple.com/QKiphone') = 1, 'A removes his');
reset role;
set local role anon;
select pg_temp.expect_error($$select public.save_push_subscription('https://fcm.googleapis.com/x', 'a', 'b', null)$$, '42501');
select pg_temp.expect_error($$select count(*) from public.push_subscriptions$$, '42501');
reset role;

-- The claim: a first view, once; an answer, once; the subscriptions come with it.
create temp table est (id uuid default gen_random_uuid());
insert into est default values;
insert into public.estimates (id, owner_id, customer_name) select id, 'f7000000-0000-4000-8000-00000000000a', 'Aoife Byrne' from est;
select private.publish_estimate('f7000000-0000-4000-8000-00000000000a', (select id from est), gen_random_uuid(),
  encode(sha256('t-push'::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{"jobTitle": "Bathroom refit"}', null, 'share');
create temp table link as select id from public.share_links where token_hash = encode(sha256('t-push'::bytea), 'hex');
select pg_temp.expect(private.push_claim('viewed', (select id from link)) is null, 'not viewed yet: nothing');
select private.record_view(encode(sha256('t-push'::bytea), 'hex'));
create temp table c1 as select private.push_claim('viewed', (select id from link)) as v;
select pg_temp.expect((select v ->> 'customer_name' = 'Aoife Byrne' and v ->> 'job_title' = 'Bathroom refit'
  and jsonb_array_length(v -> 'subscriptions') = 1 from c1), 'first view claimed with one phone');
select pg_temp.expect(private.push_claim('viewed', (select id from link)) is null, 'once');
update public.share_links set first_viewed_at = now() - interval '1 hour' where id = (select id from link);
delete from private.push_events where kind = 'viewed';
select pg_temp.expect(private.push_claim('viewed', (select id from link)) is null, 'an old first view is not pushed');
select private.respond_to_link(encode(sha256('t-push'::bytea), 'hex'), 'wants_quote', 'Evenings');
create temp table r as select id from public.estimate_responses where estimate_id = (select id from est);
select pg_temp.expect(private.push_claim('answer', (select id from r)) ->> 'answer' = 'wants_quote', 'answer claimed');
select pg_temp.expect(private.push_claim('answer', (select id from r)) is null, 'answer once');

-- Results: success stamps; 410 removes.
create temp table sub as select id from public.push_subscriptions where owner_id = 'f7000000-0000-4000-8000-00000000000a';
select private.push_result((select id from sub), 201);
select pg_temp.expect((select last_status = 201 and last_sent_at is not null from public.push_subscriptions where id = (select id from sub)), 'stamped');
select private.push_result((select id from sub), 410);
select pg_temp.expect(not exists (select 1 from public.push_subscriptions where id = (select id from sub)), 'gone is removed');

rollback;
