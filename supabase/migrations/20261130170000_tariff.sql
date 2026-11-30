-- The usage tariff, billing of AI operations, and the per-account abuse limits.
--
-- Charge per successful operation (micro-euro, 1 EUR = 1,000,000):
--   raw    = audio_seconds x audio_micros_per_second
--          + input_tokens  x input_micros_per_million_tokens  / 1,000,000
--          + output_tokens x output_micros_per_million_tokens / 1,000,000      (exact numeric)
--   charge = max(ceil(raw), minimum_micros)
-- Rounding: up to the whole micro-euro, once per operation (at most €0.000001). Charges then add
-- up exactly in the ledger; nothing is rounded to cents until it is shown (half-up) or, for a
-- card payment, never (purchases are whole euro). Failed operations, operations within the free
-- allowance and manual edits are never charged. One row per operation id, so a retry cannot
-- charge twice. Each ai_usage row keeps the tariff version and amount it was charged under.
--
-- Limits (disclosed in docs/backend.md):
--   free allowance   the first 3 estimates processed (usage_accounts.free_draft_limit)
--   per estimate     3 live operations
--   per hour         10 operations
--   per day          30 operations, and €2.00 of charged usage (rolling 24 hours)
--   paid processing  needs available balance >= the usage already accrued but not yet held
--                    + the tariff's max_operation_micros (the pre-processing cap)

create table public.tariffs (
  version text primary key check (char_length(version) between 1 and 40),
  approved boolean not null default false,
  active boolean not null default false,
  audio_micros_per_second numeric(12, 4) not null check (audio_micros_per_second >= 0),
  input_micros_per_million_tokens numeric(14, 4) not null check (input_micros_per_million_tokens >= 0),
  output_micros_per_million_tokens numeric(14, 4) not null check (output_micros_per_million_tokens >= 0),
  minimum_micros bigint not null check (minimum_micros >= 0),
  max_operation_micros bigint not null check (max_operation_micros > 0),
  -- Provider unit costs behind the tariff, for actual_cost_micros (reconciliation only).
  cost_audio_micros_per_second numeric(12, 4) not null,
  cost_input_micros_per_million_tokens numeric(14, 4) not null,
  cost_output_micros_per_million_tokens numeric(14, 4) not null,
  basis text not null,
  created_at timestamptz not null default now()
);

create unique index tariffs_one_active on public.tariffs (active) where active;

-- Rates never change once written; a new tariff is a new version. Only `active` and `approved`
-- may be switched.
create function private.tariffs_frozen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
    or (to_jsonb(new) - 'active' - 'approved') <> (to_jsonb(old) - 'active' - 'approved') then
    raise exception 'tariff rates are immutable; add a new version' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger tariffs_frozen
  before update or delete on public.tariffs
  for each row execute function private.tariffs_frozen();

insert into public.tariffs (
  version, approved, active,
  audio_micros_per_second, input_micros_per_million_tokens, output_micros_per_million_tokens,
  minimum_micros, max_operation_micros,
  cost_audio_micros_per_second, cost_input_micros_per_million_tokens,
  cost_output_micros_per_million_tokens, basis
) values (
  'v0-placeholder', false, true,
  350, 400000, 2000000,
  10000, 100000,
  86.8, 93000, 465000,
  'PLACEHOLDER, NOT APPROVED. Provider list prices on 2026-11-30 converted at 1 USD = 0.93 EUR: '
  'Deepgram Nova-3 batch $0.0043/min + keyterm $0.0013/min = about EUR 0.0052/min; Claude Haiku 5.5 '
  '$0.10 per million input tokens and $0.50 per million output tokens. Charge = about 4x cost '
  '(audio EUR 0.021/min, EUR 0.40 and EUR 2.00 per million tokens), minimum EUR 0.01 per operation, '
  'to cover card fees, hosting, failed operations and unset VAT. Replace after a unit-cost test.'
);

-- ---------------------------------------------------------------------------------------------
-- Charging
-- ---------------------------------------------------------------------------------------------

create function private.active_tariff()
returns public.tariffs
language sql
stable
set search_path = ''
as $$
  select * from public.tariffs where active
$$;

-- p_rates: 'charge' or 'cost'. Exact numeric, unrounded.
create function private.usage_amount(p_tariff public.tariffs, p_usage jsonb, p_rates text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select
    coalesce((p_usage ->> 'audio_seconds')::numeric, 0)
      * case p_rates when 'cost' then p_tariff.cost_audio_micros_per_second
                     else p_tariff.audio_micros_per_second end
    + coalesce((p_usage ->> 'input_tokens')::numeric, 0)
      * case p_rates when 'cost' then p_tariff.cost_input_micros_per_million_tokens
                     else p_tariff.input_micros_per_million_tokens end / 1000000
    + coalesce((p_usage ->> 'output_tokens')::numeric, 0)
      * case p_rates when 'cost' then p_tariff.cost_output_micros_per_million_tokens
                     else p_tariff.output_micros_per_million_tokens end / 1000000
$$;

-- The rule in the header, as a function (also used by the tests).
create function private.operation_charge(p_tariff public.tariffs, p_usage jsonb)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select greatest(ceil(private.usage_amount(p_tariff, p_usage, 'charge')), p_tariff.minimum_micros)::bigint
$$;

-- Replaces the round-1 version: also prices the operation under the active tariff.
create or replace function private.complete_ai_operation(p_operation uuid, p_usage jsonb, p_result jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_tariff public.tariffs := private.active_tariff();
  v_charge bigint;
begin
  v_charge := private.operation_charge(v_tariff, p_usage);
  update public.ai_usage set
    status = 'succeeded',
    transcribe_provider = p_usage ->> 'transcribe_provider',
    transcribe_model = p_usage ->> 'transcribe_model',
    audio_seconds = (p_usage ->> 'audio_seconds')::numeric,
    extract_provider = p_usage ->> 'extract_provider',
    extract_model = p_usage ->> 'extract_model',
    input_tokens = (p_usage ->> 'input_tokens')::integer,
    output_tokens = (p_usage ->> 'output_tokens')::integer,
    tariff_version = v_tariff.version,
    actual_cost_micros = round(private.usage_amount(v_tariff, p_usage, 'cost'))::bigint,
    billable_micros = v_charge,
    charge_state = case when free then 'free' when v_charge > 0 then 'unbilled' else 'none' end,
    result = p_result,
    completed_at = now()
  where operation_id = p_operation and status = 'pending';
end;
$$;

-- Replaces the round-1 version: a failure records its provider cost but is never billable.
create or replace function private.fail_ai_operation(p_operation uuid, p_error text, p_usage jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_tariff public.tariffs := private.active_tariff();
begin
  update public.ai_usage set
    status = 'failed',
    error_code = left(p_error, 60),
    transcribe_provider = p_usage ->> 'transcribe_provider',
    transcribe_model = p_usage ->> 'transcribe_model',
    audio_seconds = (p_usage ->> 'audio_seconds')::numeric,
    extract_provider = p_usage ->> 'extract_provider',
    extract_model = p_usage ->> 'extract_model',
    input_tokens = (p_usage ->> 'input_tokens')::integer,
    output_tokens = (p_usage ->> 'output_tokens')::integer,
    tariff_version = v_tariff.version,
    actual_cost_micros = round(private.usage_amount(v_tariff, p_usage, 'cost'))::bigint,
    billable_micros = 0,
    charge_state = 'none',
    audio_delete_after = case when audio_path is not null then now() + interval '24 hours' end,
    completed_at = now()
  where operation_id = p_operation and status = 'pending';
end;
$$;

-- Usage accrued but not yet held or charged, across the trader's estimates.
create function private.unbilled_micros(p_owner uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(billable_micros), 0)::bigint from public.ai_usage
  where owner_id = p_owner and charge_state = 'unbilled'
$$;

-- Replaces the round-1 version. Same signature and outcomes, plus: the free allowance counts
-- free estimates only; after it, processing needs balance (outcome allowance_exhausted when
-- short); daily operation and spend caps (outcome rate_limited, with a reason).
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
  v_tariff public.tariffs := private.active_tariff();
  v_available bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai:' || p_owner::text, 0));

  insert into public.usage_accounts (owner_id) values (p_owner) on conflict do nothing;
  select free_draft_limit into v_limit from public.usage_accounts where owner_id = p_owner;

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

  -- Rate limits first: they apply to free and paid operations alike.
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

  -- Free estimates processed (or being processed); a deleted estimate still counts.
  select count(distinct coalesce(estimate_id::text, id::text)) into v_used
  from public.ai_usage
  where owner_id = p_owner and free and status in ('pending', 'succeeded') and operation_id <> p_operation;
  select exists (
    select 1 from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation
  ) into v_counted;

  if v_counted then
    -- An estimate keeps the footing it started on.
    select bool_or(free) into v_free from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation;
  else
    v_free := v_used < v_limit;
  end if;

  if not v_free then
    select available_micros into v_available from private.account_balance(p_owner);
    if v_available - private.unbilled_micros(p_owner) < v_tariff.max_operation_micros then
      return jsonb_build_object('outcome', 'allowance_exhausted', 'free_drafts_remaining', 0);
    end if;
  end if;

  if v_existing.id is not null then
    -- A retry of a failed (or abandoned) operation: the same row, not a second charge.
    update public.ai_usage
      set status = 'pending', error_code = null, input_kind = p_kind, audio_path = p_audio_path,
          audio_delete_after = null, created_at = now(), completed_at = null, free = v_free,
          charge_state = 'none', billable_micros = null, tariff_version = null
      where id = v_existing.id;
  else
    insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, audio_path, free)
    values (p_operation, p_owner, p_estimate, p_kind, p_audio_path, v_free);
  end if;

  return jsonb_build_object(
    'outcome', 'claimed',
    'free', v_free,
    'free_drafts_remaining',
      greatest(v_limit - v_used - (case when v_free and not v_counted then 1 else 0 end), 0)
  );
end;
$$;

-- Free drafts left: the same count the claim uses.
create function private.free_drafts_remaining(p_owner uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select greatest(coalesce((select free_draft_limit from public.usage_accounts where owner_id = p_owner), 3)
    - (select count(distinct coalesce(estimate_id::text, id::text)) from public.ai_usage
       where owner_id = p_owner and free and status in ('pending', 'succeeded')), 0)::integer
$$;

revoke all on table public.tariffs from public, anon, authenticated;
grant select on table public.tariffs to authenticated;
alter table public.tariffs enable row level security;
-- The tariff is the same for everyone and holds no personal data.
create policy "signed-in traders read tariffs" on public.tariffs
  for select to authenticated using (true);

revoke all on function private.tariffs_frozen(), private.active_tariff(),
  private.usage_amount(public.tariffs, jsonb, text), private.operation_charge(public.tariffs, jsonb),
  private.unbilled_micros(uuid), private.free_drafts_remaining(uuid)
  from public, anon, authenticated;
revoke all on function private.complete_ai_operation(uuid, jsonb, jsonb),
  private.fail_ai_operation(uuid, text, jsonb),
  private.claim_ai_operation(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
