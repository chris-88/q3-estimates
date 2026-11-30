-- €1 per delivered estimate (owner's decision, 2026-11-30), replacing per-reading usage pricing.
--
--   price        tariff v1-flat-eur1 (approved): per_delivered_estimate_micros = 1,000,000.
--                AI readings cost the trader nothing (billable 0); tokens and our actual cost
--                are still recorded in ai_usage.
--   footing      decided once, at an estimate's first publish, in estimates.billing:
--                  house  a house member's estimate: never charged;
--                  free   one of the account's first 3 estimates sent (free_draft_limit);
--                  paid   every other estimate, read by AI or written by hand alike.
--   one charge   per estimate, not per version. A paid estimate not yet charged holds €1 at
--                publish (insufficient_balance when available is under €1); a revision before
--                any view releases the earlier hold and holds again (one hold carried forward);
--                the first view settles it, once; revoke or expiry unviewed releases it; once
--                charged, revisions and re-sends are free.
--   limits       readings: 3 live per estimate, 10 an hour, 30 a day (no balance needed, no
--                spend cap). Sends: 50 new estimates a day (rolling 24 hours).
--   migration    the allowance now counts estimates sent. Estimates already sent keep their
--                footing: they are marked free (house for house members) in first-sent order,
--                so an account keeps exactly what it had left (sent ones used, the rest free).
--                v0-placeholder is retired (made inactive), not edited.

-- ---------------------------------------------------------------------------------------------
-- The tariff
-- ---------------------------------------------------------------------------------------------

alter table public.tariffs
  add column per_delivered_estimate_micros bigint not null default 0
    check (per_delivered_estimate_micros >= 0);

update public.tariffs set active = false where version = 'v0-placeholder';

insert into public.tariffs (
  version, approved, active,
  audio_micros_per_second, input_micros_per_million_tokens, output_micros_per_million_tokens,
  minimum_micros, max_operation_micros,
  cost_audio_micros_per_second, cost_input_micros_per_million_tokens,
  cost_output_micros_per_million_tokens, basis, per_delivered_estimate_micros
) values (
  'v1-flat-eur1', true, true,
  0, 0, 0,
  0, 1,
  0, 93000, 465000,
  'APPROVED by the owner 2026-11-30: EUR 1.00 per delivered estimate (charged when the customer '
  'first opens it; once per estimate, revisions free). AI readings are not charged to the trader. '
  'Cost rates (Claude Haiku 5.5 list price at 1 USD = 0.93 EUR) are kept for our margin view only.',
  1000000
);

create function private.price_per_estimate()
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce((select per_delivered_estimate_micros from public.tariffs where active), 0)
$$;

-- ---------------------------------------------------------------------------------------------
-- Each estimate's footing, fixed at its first publish
-- ---------------------------------------------------------------------------------------------

alter table public.estimates
  add column billing text null check (billing is null or billing in ('house', 'free', 'paid'));

-- Already-sent estimates keep the footing they had: house for house members, else free, in the
-- order they were first sent (no account has sent more than its allowance).
with first_sent as (
  select v.estimate_id, e.owner_id, min(v.created_at) as at
  from public.estimate_versions v join public.estimates e on e.id = v.estimate_id
  group by v.estimate_id, e.owner_id
), ranked as (
  select f.estimate_id, f.owner_id,
         row_number() over (partition by f.owner_id order by f.at) as n
  from first_sent f
)
update public.estimates e set billing = case
    when exists (select 1 from public.house_members h where h.user_id = r.owner_id) then 'house'
    when r.n <= coalesce((select free_draft_limit from public.usage_accounts a where a.owner_id = r.owner_id), 3) then 'free'
    else 'paid'
  end
from ranked r
where e.id = r.estimate_id and e.billing is null;

-- Free estimates left to send: the allowance less the estimates already sent as free.
create or replace function private.free_drafts_remaining(p_owner uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select greatest(
    coalesce((select free_draft_limit from public.usage_accounts where owner_id = p_owner), 3)
    - (select count(*) from public.estimates where owner_id = p_owner and billing = 'free'),
    0)::integer
$$;

-- Has this estimate been charged (a settled hold on any of its versions)?
create function private.estimate_charged(p_estimate uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.reservations where estimate_id = p_estimate and status = 'settled')
$$;

-- ---------------------------------------------------------------------------------------------
-- Readings: no balance needed, no spend cap; the operation caps stay
-- ---------------------------------------------------------------------------------------------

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
  v_house boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai:' || p_owner::text, 0));
  insert into public.usage_accounts (owner_id) values (p_owner) on conflict do nothing;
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
  ) >= 30 then
    return jsonb_build_object('outcome', 'rate_limited', 'reason', 'daily');
  end if;

  if v_existing.id is not null then
    update public.ai_usage
      set status = 'pending', error_code = null, input_kind = p_kind, audio_path = p_audio_path,
          audio_delete_after = null, created_at = now(), completed_at = null, free = v_house,
          free_reason = case when v_house then 'house' end, charge_state = 'none',
          billable_micros = null, tariff_version = null
      where id = v_existing.id;
  else
    insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, audio_path, free, free_reason)
    values (p_operation, p_owner, p_estimate, p_kind, p_audio_path, v_house,
      case when v_house then 'house' end);
  end if;

  return jsonb_build_object(
    'outcome', 'claimed',
    'free', v_house,
    'free_reason', case when v_house then 'house' end,
    'free_drafts_remaining', private.free_drafts_remaining(p_owner)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Publish: the footing, the €1 hold, the daily send cap
-- ---------------------------------------------------------------------------------------------

create or replace function private.publish_estimate(
  p_owner uuid,
  p_estimate uuid,
  p_publish_key uuid,
  p_token_hash text,
  p_formula_version text,
  p_price_input jsonb,
  p_quote jsonb,
  p_lower bigint,
  p_central bigint,
  p_upper bigint,
  p_snapshot jsonb,
  p_logo_path text,
  p_channel text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_estimate public.estimates;
  v_version public.estimate_versions;
  v_link public.share_links;
  v_number integer;
  v_billing text;
  v_price bigint := private.price_per_estimate();
  v_held bigint;
  v_available bigint;
  v_reservation uuid;
  v_reserved bigint := 0;
  v_needs_hold boolean;
begin
  perform private.lock_ledger(p_owner);
  select * into v_estimate from public.estimates
  where id = p_estimate and owner_id = p_owner
  for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  select * into v_version from public.estimate_versions where publish_key = p_publish_key;
  if found then
    if v_version.estimate_id <> p_estimate then
      return jsonb_build_object('outcome', 'not_found');
    end if;
    -- A retry of the same publish: replace the unseen link; the version keeps its hold.
    update public.share_links set revoked_at = now()
    where version_id = v_version.id and revoked_at is null and first_viewed_at is null;
    select coalesce(sum(amount_micros), 0) into v_reserved from public.reservations
    where version_id = v_version.id and status = 'reserved';
  else
    -- The footing, decided at the first publish and kept for good.
    v_billing := v_estimate.billing;
    if v_billing is null then
      -- New estimates sent in the last 24 hours (first versions only; revisions do not count).
      if (select count(*) from public.estimate_versions
          where owner_id = p_owner and version_number = 1
            and created_at > now() - interval '24 hours') >= 50 then
        return jsonb_build_object('outcome', 'rate_limited', 'reason', 'daily_sends');
      end if;
      v_billing := case
        when exists (select 1 from private.active_house(p_owner)) then 'house'
        when private.free_drafts_remaining(p_owner) > 0 then 'free'
        else 'paid'
      end;
    end if;

    -- One €1 per estimate: hold unless free, house, already charged, or nothing to charge.
    v_needs_hold := v_billing = 'paid' and v_price > 0 and not private.estimate_charged(p_estimate);
    if v_needs_hold then
      select coalesce(sum(amount_micros), 0) into v_held from public.reservations
      where estimate_id = p_estimate and status = 'reserved';
      select available_micros into v_available from private.account_balance(p_owner);
      if v_available + v_held < v_price then
        return jsonb_build_object(
          'outcome', 'insufficient_balance',
          'required_micros', v_price,
          'available_micros', v_available + v_held,
          'shortfall_micros', v_price - v_available - v_held
        );
      end if;
    end if;

    -- A revision before any view: the earlier hold is released and taken again below (one hold).
    perform private.release_reservation(r.id, 'superseded')
      from public.reservations r where r.estimate_id = p_estimate and r.status = 'reserved';

    select coalesce(max(version_number), 0) + 1 into v_number
    from public.estimate_versions where estimate_id = p_estimate;
    insert into public.estimate_versions (
      estimate_id, owner_id, version_number, publish_key, formula_version, price_input, quote,
      lower_cents, central_cents, upper_cents, snapshot, logo_path, channel
    ) values (
      p_estimate, p_owner, v_number, p_publish_key, p_formula_version, p_price_input, p_quote,
      p_lower, p_central, p_upper, p_snapshot, p_logo_path, p_channel
    ) returning * into v_version;
    update public.share_links set revoked_at = now()
    where estimate_id = p_estimate and revoked_at is null and version_id <> v_version.id;
    update public.estimates set
      billing = v_billing,
      state = private.next_state(state, 'publish'),
      current_version_id = v_version.id,
      published_at = now(),
      shared_at = null,
      evidenced_at = null,
      channel = coalesce(p_channel, channel)
    where id = p_estimate;

    if v_needs_hold then
      insert into public.reservations (owner_id, estimate_id, version_id, amount_micros)
      values (p_owner, p_estimate, v_version.id, v_price)
      returning id into v_reservation;
      perform private.ledger_append(p_owner, 'reserve', v_price, 'reserve:' || v_reservation,
        null, v_reservation, v_version.id, 'estimate');
      update public.estimates set state = private.next_state(state, 'reserve') where id = p_estimate;
      v_reserved := v_price;
    end if;
  end if;

  insert into public.share_links (version_id, estimate_id, owner_id, token_hash, channel)
  values (v_version.id, p_estimate, p_owner, p_token_hash, p_channel)
  returning * into v_link;

  return jsonb_build_object(
    'outcome', 'published',
    'version_id', v_version.id,
    'version_number', v_version.version_number,
    'expires_at', v_link.expires_at,
    'reserved_micros', v_reserved
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The read model
-- ---------------------------------------------------------------------------------------------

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

revoke all on function private.price_per_estimate(), private.estimate_charged(uuid),
  private.free_drafts_remaining(uuid),
  private.claim_ai_operation(uuid, uuid, uuid, text, text),
  private.publish_estimate(uuid, uuid, uuid, text, text, jsonb, jsonb, bigint, bigint, bigint, jsonb, text, text)
  from public, anon, authenticated;
revoke all on function public.credit_summary() from public, anon, authenticated;
grant execute on function public.credit_summary() to authenticated;
grant select (billing) on table public.estimates to authenticated;
