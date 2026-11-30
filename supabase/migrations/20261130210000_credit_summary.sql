-- The app's read model for credits: one RPC returning the signed-in trader's balance, held
-- amount, free allowance and per-estimate usage (for the small usage indicator). Amounts are
-- micro-euro (1 EUR = 1,000,000); the app rounds to cents for display.

create function public.credit_summary()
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

revoke all on function public.credit_summary() from public, anon, authenticated;
grant execute on function public.credit_summary() to authenticated;
