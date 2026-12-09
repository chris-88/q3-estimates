-- Deposit taken and start date (round 21; vault q3-estimates-three-options-brief v1.7.0, slice 3).
-- Job progress the tradesman records on an agreed quote: kept per quote version, beside the
-- immutable version. An updated quote is a new version and starts with neither (it is agreed
-- again, and its deposit may differ). Written only by the owner's RPCs; read by quote_summaries
-- and the customer's quote read. Nothing is sent to anyone when it changes.

create table private.quote_progress (
  quote_version_id uuid primary key references public.quote_versions (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  deposit_taken_on date null,
  start_date date null,
  updated_at timestamptz not null default now()
);
revoke all on table private.quote_progress from public, anon, authenticated;
alter table private.quote_progress enable row level security;

-- The job's latest quote version for the signed-in owner, whether it is agreed, and its progress.
create function private.job_progress_target(p_estimate_id uuid)
returns table (version_id uuid, agreed boolean, deposit_cents bigint)
language sql
stable
set search_path = ''
as $$
  select v.id,
    exists (select 1 from public.quote_links l
            join public.quote_responses r on r.link_id = l.id
            where l.quote_version_id = v.id and r.answer = 'accepted'),
    v.deposit_cents
  from public.quote_versions v
  where v.estimate_id = p_estimate_id and v.owner_id = auth.uid()
  order by v.version_number desc
  limit 1
$$;

create function private.job_progress_answer(p_result text, p_version_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('result', p_result,
    'deposit_taken_on', (select deposit_taken_on from private.quote_progress where quote_version_id = p_version_id),
    'start_date', (select start_date from private.quote_progress where quote_version_id = p_version_id))
$$;

create function public.mark_deposit_taken(p_estimate_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select * into t from private.job_progress_target(p_estimate_id);
  if t.version_id is null then
    return private.job_progress_answer('no_quote', null);
  end if;
  if not t.agreed then
    return private.job_progress_answer('not_agreed', t.version_id);
  end if;
  if coalesce(t.deposit_cents, 0) <= 0 then
    return private.job_progress_answer('no_deposit', t.version_id);
  end if;
  insert into private.quote_progress (quote_version_id, owner_id, deposit_taken_on)
    values (t.version_id, auth.uid(), private.dublin_today())
  on conflict (quote_version_id) do update set
    deposit_taken_on = coalesce(private.quote_progress.deposit_taken_on, excluded.deposit_taken_on),
    updated_at = now();
  return private.job_progress_answer('ok', t.version_id);
end;
$$;

create function public.unmark_deposit_taken(p_estimate_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select * into t from private.job_progress_target(p_estimate_id);
  if t.version_id is null then
    return private.job_progress_answer('no_quote', null);
  end if;
  update private.quote_progress set deposit_taken_on = null, updated_at = now()
    where quote_version_id = t.version_id;
  return private.job_progress_answer('ok', t.version_id);
end;
$$;

create function public.set_start_date(p_estimate_id uuid, p_start_date date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select * into t from private.job_progress_target(p_estimate_id);
  if t.version_id is null then
    return private.job_progress_answer('no_quote', null);
  end if;
  if p_start_date is null then
    update private.quote_progress set start_date = null, updated_at = now()
      where quote_version_id = t.version_id;
    return private.job_progress_answer('ok', t.version_id);
  end if;
  if not t.agreed then
    return private.job_progress_answer('not_agreed', t.version_id);
  end if;
  if p_start_date < private.dublin_today() then
    return private.job_progress_answer('past_date', t.version_id);
  end if;
  insert into private.quote_progress (quote_version_id, owner_id, start_date)
    values (t.version_id, auth.uid(), p_start_date)
  on conflict (quote_version_id) do update set start_date = excluded.start_date, updated_at = now();
  return private.job_progress_answer('ok', t.version_id);
end;
$$;

revoke all on function private.job_progress_target(uuid) from public, anon, authenticated;
revoke all on function private.job_progress_answer(text, uuid) from public, anon, authenticated;
revoke all on function public.mark_deposit_taken(uuid) from public, anon;
revoke all on function public.unmark_deposit_taken(uuid) from public, anon;
revoke all on function public.set_start_date(uuid, date) from public, anon;
grant execute on function public.mark_deposit_taken(uuid) to authenticated;
grant execute on function public.unmark_deposit_taken(uuid) to authenticated;
grant execute on function public.set_start_date(uuid, date) to authenticated;

-- The tradesman's summaries, as round 16, plus the two dates.
drop function public.quote_summaries(uuid);
create function public.quote_summaries(p_estimate_id uuid default null)
returns table (
  estimate_id uuid,
  quote_number text,
  version_number integer,
  price_cents bigint,
  tax_label text,
  valid_until date,
  sent_at timestamptz,
  viewed_at timestamptz,
  state text,
  response_id uuid,
  answer text,
  message text,
  answered_at timestamptz,
  seen_at timestamptz,
  origin text,
  option_key text,
  option_name text,
  deposit_cents bigint,
  deposit_pct integer,
  deposit_mode text,
  deposit_taken_on date,
  start_date date
)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (v.estimate_id)
    v.estimate_id,
    'Q-' || lpad(v.quote_number::text, 4, '0'),
    v.version_number,
    v.price_cents,
    v.tax_label,
    v.valid_until,
    v.created_at,
    l.first_viewed_at,
    case
      when l.revoked_at is not null and r.id is null then 'withdrawn'
      when r.answer is not null then r.answer
      when v.valid_until < private.dublin_today() then 'expired'
      when l.first_viewed_at is not null then 'viewed'
      else 'sent'
    end,
    r.id, r.answer, r.message, r.answered_at, r.seen_at,
    v.origin, v.option ->> 'key', v.option ->> 'name', v.deposit_cents,
    v.deposit_pct, v.deposit_mode,
    p.deposit_taken_on, p.start_date
  from public.quote_versions v
  left join lateral (
    select * from public.quote_links ql where ql.quote_version_id = v.id
    order by (ql.revoked_at is null) desc, (ql.first_viewed_at is not null) desc, ql.created_at desc
    limit 1
  ) l on true
  left join public.quote_responses r on r.link_id = l.id
  left join private.quote_progress p on p.quote_version_id = v.id
  where v.owner_id = auth.uid()
    and (p_estimate_id is null or v.estimate_id = p_estimate_id)
  order by v.estimate_id, v.version_number desc
$$;
revoke all on function public.quote_summaries(uuid) from public, anon;
grant execute on function public.quote_summaries(uuid) to authenticated;

-- The customer's read, as round 17, plus the two dates.
create or replace function private.read_quote_link(p_link_id uuid, p_count_view boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.quote_links;
  v_version public.quote_versions;
  v_response public.quote_responses;
  v_progress private.quote_progress;
  v_expired boolean;
begin
  select * into v_link from public.quote_links where id = p_link_id;
  if not found then
    return null;
  end if;
  select * into v_version from public.quote_versions where id = v_link.quote_version_id;
  select * into v_response from public.quote_responses where link_id = v_link.id;
  select * into v_progress from private.quote_progress where quote_version_id = v_version.id;
  -- A quote the customer chose (round 16c ruling): read-only and readable, price and all, until
  -- 30 days after its good-until date; any other quote expires on its good-until date as before.
  v_expired := v_version.valid_until < private.dublin_today()
    and not (v_version.origin = 'customer_choice' and v_response.answer = 'accepted'
             and private.dublin_today() <= private.chosen_quote_read_until(v_version.valid_until));
  if v_link.revoked_at is null and not v_expired and p_count_view then
    update public.quote_links set
      first_viewed_at = coalesce(first_viewed_at, now()),
      last_viewed_at = now(),
      view_count = view_count + 1
    where id = v_link.id;
  end if;
  return jsonb_build_object(
    'state', case when v_link.revoked_at is not null then 'dead'
                  when v_expired then 'expired' else 'live' end,
    'link_id', v_link.id,
    'snapshot', v_version.snapshot,
    'logo_path', v_version.logo_path,
    'quote_number', v_version.quote_number,
    'version_number', v_version.version_number,
    'valid_until', v_version.valid_until,
    'sent_at', v_version.created_at,
    'origin', v_version.origin,
    'option', v_version.option,
    'deposit_pct', v_version.deposit_pct,
    'deposit_cents', v_version.deposit_cents,
    'deposit_mode', v_version.deposit_mode,
    'payment_plan', v_version.payment_plan,
    'deposit_taken_on', v_progress.deposit_taken_on,
    'start_date', v_progress.start_date,
    'response', case when v_response.id is null then null else jsonb_build_object(
      'answer', v_response.answer, 'message', v_response.message,
      'answered_at', v_response.answered_at) end
  );
end;
$$;
