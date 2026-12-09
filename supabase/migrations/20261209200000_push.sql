-- Push notifications for the installed app (round 17; vault q3-estimates-push-brief). A sender
-- turns them on per phone or browser; a customer's first view, answer, choice or quote answer then
-- sends a standard web push (VAPID) to each of his subscriptions. Email is unchanged.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- One row per browser push endpoint (unique: a phone that changes hands moves to its new user).
  -- Only the push services' own hosts are accepted, so the server never posts anywhere else.
  endpoint text not null unique check (
    char_length(endpoint) <= 1000
    and endpoint ~ '^https://(fcm\.googleapis\.com|[a-z0-9.-]*push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]*notify\.windows\.com)/'
  ),
  -- The browser's keys (base64url): the P-256 public key (65 bytes) and the auth secret (16).
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{86,88}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{21,24}$'),
  user_agent text null check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_sent_at timestamptz null,
  last_status integer null
);
create index push_subscriptions_owner on public.push_subscriptions (owner_id);

revoke all on table public.push_subscriptions from public, anon, authenticated;
grant select (id, owner_id, endpoint, user_agent, created_at, last_sent_at, last_status)
  on table public.push_subscriptions to authenticated;
alter table public.push_subscriptions enable row level security;
create policy push_subscriptions_owner_select on public.push_subscriptions
  for select to authenticated using (owner_id = (select auth.uid()));

-- Save this browser's subscription for the signed-in user (upsert by endpoint). Returns its id.
create function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update set
    owner_id = excluded.owner_id, p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent, created_at = now(), last_status = null
  returning id into v_id;
  return v_id;
end;
$$;

-- Remove a subscription of the signed-in user (by endpoint). Returns how many were removed.
create function public.remove_push_subscription(p_endpoint text)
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
  delete from public.push_subscriptions where endpoint = p_endpoint and owner_id = auth.uid();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.save_push_subscription(text, text, text, text),
  public.remove_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text),
  public.remove_push_subscription(text) to authenticated;

-- Each event pushes at most once.
create table private.push_events (
  kind text not null check (kind in ('viewed', 'answer', 'quote_answer')),
  ref_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (kind, ref_id)
);
revoke all on table private.push_events from public, anon, authenticated;
alter table private.push_events enable row level security;

-- Claim an event for pushing and return what the notification needs, or null (already pushed,
-- nothing found, or a first view more than ten minutes old). `ref` is the share link for
-- `viewed`, the estimate_responses row for `answer`, the quote_responses row for `quote_answer`.
-- The result carries the customer's name (the app shows the first name), the job title, the
-- answer and, where there is one, the option name and price; and the owner's subscriptions.
create function private.push_claim(p_kind text, p_ref uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_info jsonb;
  v_owner uuid;
begin
  if p_kind = 'viewed' then
    select jsonb_build_object('estimate_id', e.id, 'customer_name', e.customer_name,
      'job_title', v.snapshot ->> 'jobTitle'), e.owner_id
      into v_info, v_owner
    from public.share_links l
    join public.estimates e on e.id = l.estimate_id
    join public.estimate_versions v on v.id = l.version_id
    where l.id = p_ref and l.first_viewed_at > now() - interval '10 minutes';
  elsif p_kind = 'answer' then
    select jsonb_build_object('estimate_id', e.id, 'customer_name', e.customer_name,
      'job_title', v.snapshot ->> 'jobTitle', 'answer', r.answer,
      'option_name', q.option ->> 'name', 'price_cents', q.price_cents), e.owner_id
      into v_info, v_owner
    from public.estimate_responses r
    join public.estimates e on e.id = r.estimate_id
    join public.estimate_versions v on v.id = r.version_id
    left join public.quote_versions q on q.id = r.quote_version_id
    where r.id = p_ref;
  elsif p_kind = 'quote_answer' then
    select jsonb_build_object('estimate_id', e.id, 'customer_name', e.customer_name,
      'job_title', q.snapshot ->> 'jobTitle', 'answer', r.answer, 'price_cents', q.price_cents), e.owner_id
      into v_info, v_owner
    from public.quote_responses r
    join public.estimates e on e.id = r.estimate_id
    join public.quote_versions q on q.id = r.quote_version_id
    where r.id = p_ref;
  else
    raise exception 'unknown push kind' using errcode = '22023';
  end if;
  if v_info is null then
    return null;
  end if;
  insert into private.push_events (kind, ref_id) values (p_kind, p_ref) on conflict do nothing;
  if not found then
    return null;
  end if;
  return v_info || jsonb_build_object('subscriptions', coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
    from public.push_subscriptions s where s.owner_id = v_owner), '[]'::jsonb));
end;
$$;

-- What the push service answered: success stamps it; 404 or 410 (gone) removes it.
create function private.push_result(p_subscription_id uuid, p_status integer)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_status in (404, 410) then
    delete from public.push_subscriptions where id = p_subscription_id;
  else
    update public.push_subscriptions
      set last_status = p_status, last_sent_at = case when p_status between 200 and 299 then now() else last_sent_at end
      where id = p_subscription_id;
  end if;
end;
$$;

revoke all on function private.push_claim(text, uuid), private.push_result(uuid, integer)
  from public, anon, authenticated;
