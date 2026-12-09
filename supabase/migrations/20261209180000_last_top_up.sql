-- The level at the last top-up (round 17): credit_summary.lastTopUp, so the app can show
-- estimates left against what the tradesman had straight after his last top-up.
--
-- The top-up is the latest purchase in the ledger; its credit is that purchase and the bonus
-- written in the same transaction (the founding bonus, once per account). The figure is what the
-- ledger held straight after those rows: the available credit then (every earlier row, holds
-- included, plus the top-up) divided by today's price per estimate, as estimatesCovered is, plus
-- the free estimates still left at that moment (the allowance less the estimates sent free before
-- it). It is a record of that moment: later rows (holds, charges, adjustments) do not change it.
-- There is no refund event in the ledger; a manual adjustment after the top-up is not taken back
-- into this figure, so the app should cap the ring at full.

create function private.last_top_up(p_owner uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with p as (
    select id, created_at from public.credit_ledger
    where owner_id = p_owner and event_type = 'purchase'
    order by id desc limit 1
  ),
  upto as (
    select max(l.id) as id from public.credit_ledger l, p
    where l.owner_id = p_owner and l.id >= p.id and l.created_at = p.created_at
      and l.event_type in ('purchase', 'bonus')
  ),
  bal as (
    select
      coalesce(sum(case event_type
        when 'purchase' then amount_micros when 'bonus' then amount_micros
        when 'adjustment' then amount_micros when 'settle' then -amount_micros
        else 0 end), 0)
      - coalesce(sum(case event_type
        when 'reserve' then amount_micros when 'release' then -amount_micros
        when 'settle' then -amount_micros
        else 0 end), 0) as available
    from public.credit_ledger l, upto
    where l.owner_id = p_owner and l.id <= upto.id
  ),
  free as (
    select greatest(
      coalesce((select free_draft_limit from public.usage_accounts where owner_id = p_owner), 3)
      - (select count(*) from public.estimates e
         join public.estimate_versions v on v.estimate_id = e.id and v.version_number = 1
         where e.owner_id = p_owner and e.billing = 'free' and v.created_at <= (select created_at from p)),
      0)::integer as left_then
  )
  select case when exists (select 1 from p) then jsonb_build_object(
    'at', (select created_at from p),
    'availableMicrosAfter', (select available from bal),
    'freeLeftAfter', (select left_then from free),
    'estimatesCoveredAfter', (select left_then from free)
      + case when private.price_per_estimate() > 0
          then ((select available from bal) / private.price_per_estimate())::integer else 0 end
  ) end
$$;

revoke all on function private.last_top_up(uuid) from public, anon, authenticated;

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
  v_price bigint := private.price_per_estimate();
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
    'pricePerEstimateMicros', v_price,
    'estimatesCovered', case when v_price > 0 then (v_balance.available_micros / v_price) end,
    'lastTopUp', private.last_top_up(v_owner),
    'estimates', coalesce((
      select jsonb_agg(t.item order by t.at desc)
      from (
        select e.updated_at as at, jsonb_build_object(
          'estimateId', e.id,
          'free', coalesce(e.billing in ('free', 'house'), false),
          'usageMicros', coalesce((select sum(billable_micros) from public.ai_usage u
                                   where u.estimate_id = e.id and u.status = 'succeeded'), 0),
          'unbilledMicros', 0,
          'reservedMicros', coalesce((select sum(amount_micros) from public.reservations r
                                      where r.estimate_id = e.id and r.status = 'reserved'), 0),
          'settledMicros', coalesce((select sum(amount_micros) from public.reservations r
                                     where r.estimate_id = e.id and r.status = 'settled'), 0),
          'operations', (select count(*) from public.ai_usage u
                         where u.estimate_id = e.id and u.status = 'succeeded'),
          'billing', e.billing,
          'charge', case
            when e.current_version_id is null then 'not_sent'
            when e.billing in ('free', 'house') then e.billing
            when exists (select 1 from public.reservations r where r.estimate_id = e.id and r.status = 'settled') then 'charged'
            when exists (select 1 from public.reservations r where r.estimate_id = e.id and r.status = 'reserved') then 'held'
            else 'not_held'
          end
        ) as item
        from public.estimates e
        where e.owner_id = v_owner
        order by e.updated_at desc
        limit 200
      ) t
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.credit_summary() from public, anon, authenticated;
grant execute on function public.credit_summary() to authenticated;
