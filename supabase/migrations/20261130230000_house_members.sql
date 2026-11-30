-- House mode (vault: q3-estimates-house-mode-brief): Q3 staff send estimates as Q3 Interiors.
-- Who is staff is asked of the booking system (the estimates-bridge function, staff_check) by
-- the house-status function, with the email GoTrue verified. The answer is kept here:
--   staff      -> upsert, confirmed_at = now
--   not staff  -> delete
--   bridge down-> checked_at = now, confirmed_at unchanged
-- A member is active while confirmed_at is within 24 hours; after that they are treated as not
-- staff until the bridge confirms them again.
--
-- House members: no businesses row needed, estimates branded from the house details, no charge
-- (no free-allowance counting, no reservation, no settlement, no ledger rows; ai_usage still
-- recorded, free with reason 'house'). Daily operation caps still apply.

create table public.house_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  house_name text not null check (char_length(house_name) between 1 and 120),
  house_phone text null check (house_phone is null or char_length(house_phone) <= 40),
  house_email text null check (house_email is null or char_length(house_email) <= 254),
  checked_at timestamptz not null default now(),
  confirmed_at timestamptz not null default now()
);

revoke all on table public.house_members from public, anon, authenticated;
grant select on table public.house_members to authenticated;
alter table public.house_members enable row level security;
create policy "member reads their own membership" on public.house_members
  for select to authenticated using (user_id = (select auth.uid()));

-- The active membership row, or no row.
create function private.active_house(p_user uuid)
returns setof public.house_members
language sql
stable
set search_path = ''
as $$
  select * from public.house_members
  where user_id = p_user and confirmed_at > now() - interval '24 hours'
$$;

-- For RLS checks and the app: is the signed-in user an active house member?
create function public.is_house_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.active_house((select auth.uid())))
$$;

create function private.record_house_check(
  p_user uuid, p_staff boolean, p_name text, p_phone text, p_email text
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_staff then
    insert into public.house_members (user_id, house_name, house_phone, house_email, checked_at, confirmed_at)
    values (p_user, p_name, p_phone, p_email, now(), now())
    on conflict (user_id) do update set
      house_name = excluded.house_name, house_phone = excluded.house_phone,
      house_email = excluded.house_email, checked_at = now(), confirmed_at = now();
  else
    delete from public.house_members where user_id = p_user;
  end if;
end;
$$;

-- The bridge could not answer: note the attempt, keep the last confirmed answer.
create function private.touch_house_check(p_user uuid)
returns void
language sql
set search_path = ''
as $$
  update public.house_members set checked_at = now() where user_id = p_user
$$;

-- ---------------------------------------------------------------------------------------------
-- No charge for house members
-- ---------------------------------------------------------------------------------------------

alter table public.ai_usage
  add column free_reason text null check (free_reason is null or free_reason in ('allowance', 'house'));
update public.ai_usage set free_reason = 'allowance' where free;
grant select (free_reason) on table public.ai_usage to authenticated;

create or replace function private.free_drafts_remaining(p_owner uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select greatest(coalesce((select free_draft_limit from public.usage_accounts where owner_id = p_owner), 3)
    - (select count(distinct coalesce(estimate_id::text, id::text)) from public.ai_usage
       where owner_id = p_owner and free and coalesce(free_reason, 'allowance') = 'allowance'
         and status in ('pending', 'succeeded')), 0)::integer
$$;

-- Replaces the tariff version: the same, plus house members are free (reason 'house') without
-- counting against the allowance or needing balance. Rate limits apply to everyone.
create or replace function private.claim_ai_operation(
  p_owner uuid,
  p_estimate uuid,
  p_operation uuid,
  p_kind text,
  p_audio_path text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_existing public.ai_usage;
  v_limit integer;
  v_used integer;
  v_counted boolean;
  v_free boolean;
  v_reason text;
  v_house boolean;
  v_tariff public.tariffs := private.active_tariff();
  v_available bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai:' || p_owner::text, 0));

  insert into public.usage_accounts (owner_id) values (p_owner) on conflict do nothing;
  select free_draft_limit into v_limit from public.usage_accounts where owner_id = p_owner;
  v_house := exists (select 1 from private.active_house(p_owner));

  select * into v_existing from public.ai_usage where operation_id = p_operation;
  if found then
    if v_existing.owner_id <> p_owner or v_existing.estimate_id is distinct from p_estimate then
      return jsonb_build_object('outcome', 'not_found');
    end if;
    if v_existing.status = 'succeeded' then
      return jsonb_build_object('outcome', 'replay', 'result', v_existing.result);
    end if;
    if v_existing.status = 'pending' and v_existing.created_at > now() - interval '5 minutes' then
      return jsonb_build_object('outcome', 'in_progress');
    end if;
  end if;

  if not exists (select 1 from public.estimates where id = p_estimate and owner_id = p_owner) then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if p_kind = 'audio' and (
    p_audio_path is null
    or p_audio_path not like p_owner::text || '/' || p_estimate::text || '/%'
    or p_audio_path like '%..%'
  ) then
    return jsonb_build_object('outcome', 'bad_path');
  end if;

  if (
    select count(*) from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation
  ) >= 3 or (
    select count(*) from public.ai_usage
    where owner_id = p_owner and created_at > now() - interval '1 hour' and operation_id <> p_operation
  ) >= 10 then
    return jsonb_build_object('outcome', 'rate_limited', 'reason', 'hourly');
  end if;
  if (
    select count(*) from public.ai_usage
    where owner_id = p_owner and created_at > now() - interval '24 hours' and operation_id <> p_operation
  ) >= 30 or (
    select coalesce(sum(billable_micros), 0) from public.ai_usage
    where owner_id = p_owner and not free and status = 'succeeded'
      and completed_at > now() - interval '24 hours'
  ) >= 2000000 then
    return jsonb_build_object('outcome', 'rate_limited', 'reason', 'daily');
  end if;

  select count(distinct coalesce(estimate_id::text, id::text)) into v_used
  from public.ai_usage
  where owner_id = p_owner and free and coalesce(free_reason, 'allowance') = 'allowance'
    and status in ('pending', 'succeeded') and operation_id <> p_operation;
  select exists (
    select 1 from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation
  ) into v_counted;

  if v_house then
    v_free := true;
    v_reason := 'house';
  elsif v_counted then
    -- An estimate keeps the footing it started on.
    select bool_or(free), (array_agg(free_reason order by created_at) filter (where free))[1]
      into v_free, v_reason
    from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation;
  else
    v_free := v_used < v_limit;
    v_reason := case when v_free then 'allowance' end;
  end if;

  if not v_free then
    v_reason := null;
    select available_micros into v_available from private.account_balance(p_owner);
    if v_available - private.unbilled_micros(p_owner) < v_tariff.max_operation_micros then
      return jsonb_build_object('outcome', 'allowance_exhausted', 'free_drafts_remaining', 0);
    end if;
  end if;

  if v_existing.id is not null then
    update public.ai_usage
      set status = 'pending', error_code = null, input_kind = p_kind, audio_path = p_audio_path,
          audio_delete_after = null, created_at = now(), completed_at = null, free = v_free,
          free_reason = v_reason, charge_state = 'none', billable_micros = null, tariff_version = null
      where id = v_existing.id;
  else
    insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, audio_path, free, free_reason)
    values (p_operation, p_owner, p_estimate, p_kind, p_audio_path, v_free, v_reason);
  end if;

  return jsonb_build_object(
    'outcome', 'claimed',
    'free', v_free,
    'free_reason', v_reason,
    'free_drafts_remaining',
      greatest(v_limit - v_used - (case when v_reason = 'allowance' and not v_counted then 1 else 0 end), 0)
  );
end;
$$;

revoke all on function private.active_house(uuid), private.record_house_check(uuid, boolean, text, text, text),
  private.touch_house_check(uuid), private.free_drafts_remaining(uuid),
  private.claim_ai_operation(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.is_house_member() from public, anon, authenticated;
grant execute on function public.is_house_member() to authenticated;
