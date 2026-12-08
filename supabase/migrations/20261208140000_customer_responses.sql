-- The customer answers the estimate (round 13; vault q3-estimates-customer-response-brief).
-- After viewing, the customer may say they would like a quote ('wants_quote': a request for a
-- firm quote, not an acceptance of the price) or do not want to go
-- ahead ('declined'), with an optional short message. One answer per link, final.
--
-- The answer sits beside the estimate's state, not in it: the state machine drives the money
-- (holds, settlement), and an answer has no money effect. Older bundles keep reading the states
-- they know ("Viewed by customer"); the answer is a separate row they never ask for.

create table public.estimate_responses (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null unique references public.share_links (id) on delete cascade,
  version_id uuid not null references public.estimate_versions (id) on delete cascade,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  answer text not null check (answer in ('wants_quote', 'declined')),
  -- Plain text, trimmed, at most 500 characters, no control characters but the line break.
  message text null check (
    message is null or (
      char_length(message) between 1 and 500
      and message = btrim(message)
      and message !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'
    )
  ),
  answered_at timestamptz not null default now(),
  -- Set by the owner (mark_responses_seen) once the app has shown the answer: drives the Home card.
  seen_at timestamptz null,
  -- The notification email was claimed for sending (at most once per answer).
  email_claimed_at timestamptz null
);

create index estimate_responses_owner on public.estimate_responses (owner_id, answered_at desc);
create index estimate_responses_estimate on public.estimate_responses (estimate_id);

revoke all on table public.estimate_responses from public, anon, authenticated;
grant select on table public.estimate_responses to authenticated;
alter table public.estimate_responses enable row level security;
create policy estimate_responses_owner_select on public.estimate_responses
  for select to authenticated using (owner_id = (select auth.uid()));

-- The answer itself never changes once given, for any role.
create function private.estimate_responses_final()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.link_id is distinct from old.link_id or new.version_id is distinct from old.version_id
     or new.estimate_id is distinct from old.estimate_id or new.owner_id is distinct from old.owner_id
     or new.answer is distinct from old.answer or new.message is distinct from old.message
     or new.answered_at is distinct from old.answered_at then
    raise exception 'an answer is final' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger estimate_responses_final
  before update on public.estimate_responses
  for each row execute function private.estimate_responses_final();

-- The house bridge may carry the answer too.
alter table private.bridge_outbox drop constraint bridge_outbox_kind_check;
alter table private.bridge_outbox add constraint bridge_outbox_kind_check
  check (kind in ('sent', 'viewed', 'withdrawn', 'next_step', 'answered'));

-- The public answer, called by public-estimate-respond with the token's hash. Outcomes:
--   answered      the stored answer (created true when this call stored it)
--   conflict      a different answer was already given: the stored one
--   not_viewed    the link has not been viewed yet
--   not_available unknown, withdrawn, expired or superseded (no longer the estimate's version)
-- It never touches the ledger, a hold or the estimate's state.
create function private.respond_to_link(p_token_hash text, p_answer text, p_message text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.share_links;
  v_current uuid;
  v_row public.estimate_responses;
  v_created boolean := false;
begin
  if p_answer not in ('wants_quote', 'declined') then
    raise exception 'unknown answer' using errcode = '22023';
  end if;
  select * into v_link from public.share_links where token_hash = p_token_hash for update;
  if not found or v_link.revoked_at is not null or v_link.expires_at <= now() then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  select current_version_id into v_current from public.estimates where id = v_link.estimate_id;
  if v_current is distinct from v_link.version_id then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  if v_link.first_viewed_at is null then
    return jsonb_build_object('outcome', 'not_viewed');
  end if;

  select * into v_row from public.estimate_responses where link_id = v_link.id;
  if not found then
    insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message)
    values (v_link.id, v_link.version_id, v_link.estimate_id, v_link.owner_id, p_answer, p_message)
    returning * into v_row;
    v_created := true;
    -- Q3's own estimates: tell the booking system (a no-op for any other estimate).
    perform private.enqueue_bridge(v_link.estimate_id, v_link.version_id, 'answered');
    update private.bridge_outbox
      set payload = payload || jsonb_build_object(
        'answer', v_row.answer, 'message', v_row.message, 'answeredAt', v_row.answered_at)
      where estimate_id = v_link.estimate_id and version_id = v_link.version_id and kind = 'answered';
  end if;

  return jsonb_build_object(
    'outcome', case when v_row.answer = p_answer then 'answered' else 'conflict' end,
    'created', v_created,
    'response_id', v_row.id,
    'estimate_id', v_row.estimate_id,
    'answer', v_row.answer,
    'message', v_row.message,
    'answered_at', v_row.answered_at
  );
end;
$$;

-- The stored answer for a link (the customer page shows the answered state), or null.
create function private.link_response(p_link_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('answer', answer, 'message', message, 'answered_at', answered_at)
  from public.estimate_responses where link_id = p_link_id
$$;

-- Claim the notification email for an answer (at most once) and return what it needs: the
-- business email and name, the customer's name, the job title, the answer and the message.
-- Null when already claimed, when the business has no email, or for a house estimate (staff see
-- the answer on the enquiry instead).
create function private.claim_response_email(p_response_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v jsonb;
begin
  select jsonb_build_object(
    'to', b.email,
    'business_name', b.name,
    'customer_name', e.customer_name,
    'job_title', ver.snapshot ->> 'jobTitle',
    'estimate_id', r.estimate_id,
    'answer', r.answer,
    'message', r.message,
    'answered_at', r.answered_at
  ) into v
  from public.estimate_responses r
  join public.estimates e on e.id = r.estimate_id
  join public.estimate_versions ver on ver.id = r.version_id
  join public.businesses b on b.owner_id = r.owner_id
  where r.id = p_response_id
    and r.email_claimed_at is null
    and b.email is not null
    and coalesce((ver.snapshot ->> 'house')::boolean, false) = false;
  if v is null then
    return null;
  end if;
  update public.estimate_responses set email_claimed_at = now()
    where id = p_response_id and email_claimed_at is null;
  if not found then
    return null;
  end if;
  return v;
end;
$$;

revoke all on function private.respond_to_link(text, text, text), private.link_response(uuid),
  private.claim_response_email(uuid), private.estimate_responses_final()
  from public, anon, authenticated;

-- The owner marks answers as seen (one estimate's, or all when null). Returns how many changed.
create function public.mark_responses_seen(p_estimate_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  update public.estimate_responses set seen_at = now()
    where owner_id = auth.uid() and seen_at is null
      and (p_estimate_id is null or estimate_id = p_estimate_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.mark_responses_seen(uuid) from public, anon;
grant execute on function public.mark_responses_seen(uuid) to authenticated;
