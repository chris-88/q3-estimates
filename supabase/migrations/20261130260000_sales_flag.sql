-- Whether top-ups are open, for the app (credit_summary.salesEnabled), so "Add €10" can be hidden
-- before the first tap. Sales are open only when the functions have the Stripe secret key, the
-- webhook secret and Q3E_SALES_ENABLED=true. The database cannot read the functions' environment,
-- so the functions report it: the cleanup tick (pg_cron, every 5 minutes), and every checkout and
-- stripe-webhook call, write `sales_enabled` here. An answer older than 15 minutes reads as false,
-- so a stopped functions container never leaves top-up showing.

create table private.service_flags (
  key text primary key check (key in ('sales_enabled')),
  value boolean not null,
  updated_at timestamptz not null default now()
);
revoke all on table private.service_flags from public, anon, authenticated;
alter table private.service_flags enable row level security;

create function private.set_flag(p_key text, p_value boolean)
returns void
language sql
set search_path = ''
as $$
  insert into private.service_flags (key, value, updated_at) values (p_key, p_value, now())
  on conflict (key) do update set value = excluded.value, updated_at = now()
$$;

create function private.sales_enabled()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select value from private.service_flags
    where key = 'sales_enabled' and updated_at > now() - interval '15 minutes'
  ), false)
$$;

-- Replaces the round-2 version: the same, plus salesEnabled.
create or replace function public.credit_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner uuid := (select auth.uid());
  v_balance record;
  v_remaining integer;
  v_limit integer;
begin
  if v_owner is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select * into v_balance from private.account_balance(v_owner);
  v_remaining := private.free_drafts_remaining(v_owner);
  select coalesce((select free_draft_limit from public.usage_accounts where owner_id = v_owner), 3)
    into v_limit;
  return jsonb_build_object(
    'balanceMicros', v_balance.balance_micros,
    'reservedMicros', v_balance.reserved_micros,
    'availableMicros', v_balance.available_micros,
    'freeDraftLimit', v_limit,
    'freeDraftsRemaining', v_remaining,
    'freeAllowanceApplies', v_remaining > 0,
    'tariffVersion', (select version from private.active_tariff()),
    'tariffApproved', (select approved from private.active_tariff()),
    'salesEnabled', private.sales_enabled(),
    'estimates', coalesce((
      select jsonb_agg(t.item order by t.last_at desc)
      from (
        select max(completed_at) as last_at, jsonb_build_object(
          'estimateId', estimate_id,
          'free', bool_or(free),
          'usageMicros', coalesce(sum(billable_micros), 0),
          'unbilledMicros', coalesce(sum(billable_micros) filter (where charge_state = 'unbilled'), 0),
          'reservedMicros', coalesce(sum(billable_micros) filter (where charge_state = 'reserved'), 0),
          'settledMicros', coalesce(sum(billable_micros) filter (where charge_state = 'settled'), 0),
          'operations', count(*)
        ) as item
        from public.ai_usage
        where owner_id = v_owner and status = 'succeeded' and estimate_id is not null
        group by estimate_id
      ) t
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function private.set_flag(text, boolean), private.sales_enabled() from public, anon, authenticated;
revoke all on function public.credit_summary() from public, anon, authenticated;
grant execute on function public.credit_summary() to authenticated;
