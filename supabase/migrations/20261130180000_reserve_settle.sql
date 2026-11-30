-- Reservation at publish, settlement on the first customer view, release on revoke, expiry or a
-- revised version. The ledger is the record; reservations and ai_usage.charge_state say which
-- usage is held or charged.
--
--   publish      holds the estimate's unbilled usage (paid operations only; free ones are never
--                charged) if the available balance covers it, else returns
--                insufficient_balance with the shortfall and changes nothing. A revised version
--                first releases the earlier unviewed version's hold, so the same usage is never
--                held or charged twice. A retried publish (same key) keeps its hold.
--   first view   settles the version's hold in the same transaction that records the evidence.
--                Settlement key `settle:<reservation>` is unique: duplicate, concurrent or
--                replayed views settle once.
--   revoke       releases an unsettled hold.
--   expiry       releases an unsettled hold (maintenance, or the first touch after expiry).
--                Re-sharing after expiry is a new publish, so a new hold.
--
-- Lock order, in every path: the owner's ledger lock first, then rows (estimate, link,
-- reservation). Balance checks never interleave and publish, view, revoke and expiry cannot
-- deadlock one another.

create function private.lock_ledger(p_owner uuid)
returns void
language sql
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('ledger:' || p_owner::text, 0))
$$;

create function private.release_reservation(p_reservation uuid, p_reason text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v public.reservations;
begin
  -- The ledger lock before the row lock, in every path, so publish and a view never deadlock.
  perform private.lock_ledger(owner_id) from public.reservations where id = p_reservation;
  select * into v from public.reservations where id = p_reservation for update;
  if not found or v.status <> 'reserved' then
    return false;
  end if;
  perform private.ledger_append(v.owner_id, 'release', v.amount_micros, 'release:' || v.id,
    null, v.id, v.version_id, p_reason);
  update public.reservations set status = 'released', release_reason = p_reason, released_at = now()
    where id = v.id;
  update public.ai_usage set charge_state = 'unbilled', reservation_id = null
    where reservation_id = v.id and charge_state = 'reserved';
  return true;
end;
$$;

create function private.settle_reservation(p_reservation uuid)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v public.reservations;
begin
  -- The ledger lock before the row lock, in every path, so publish and a view never deadlock.
  perform private.lock_ledger(owner_id) from public.reservations where id = p_reservation;
  select * into v from public.reservations where id = p_reservation for update;
  if not found or v.status <> 'reserved' then
    return false;
  end if;
  if not private.ledger_append(v.owner_id, 'settle', v.amount_micros, 'settle:' || v.id,
    null, v.id, v.version_id, 'customer view') then
    return false;
  end if;
  update public.reservations set status = 'settled', settled_at = now() where id = v.id;
  update public.ai_usage set charge_state = 'settled'
    where reservation_id = v.id and charge_state = 'reserved';
  return true;
end;
$$;

-- An expired, unviewed link: the estimate shows as expired and its hold is released.
create function private.expire_link(p_link public.share_links)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_link.revoked_at is not null or p_link.first_viewed_at is not null or p_link.expires_at > now() then
    return;
  end if;
  perform private.lock_ledger(p_link.owner_id);
  update public.estimates
    set state = private.next_state(state, 'expire')
    where id = p_link.estimate_id and current_version_id = p_link.version_id
      and state in ('published', 'reserved', 'shared');
  perform private.release_reservation(r.id, 'expired')
    from public.reservations r
    where r.version_id = p_link.version_id and r.status = 'reserved';
end;
$$;

create or replace function private.expire_links()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_link public.share_links;
  v_count integer := 0;
begin
  for v_link in
    select l.* from public.share_links l
    join public.estimates e on e.id = l.estimate_id and e.current_version_id = l.version_id
    where l.revoked_at is null and l.first_viewed_at is null and l.expires_at <= now()
      and (e.state in ('published', 'reserved', 'shared')
        or exists (select 1 from public.reservations r
                   where r.version_id = l.version_id and r.status = 'reserved'))
  loop
    perform private.expire_link(v_link);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Same signature as round 1; new outcome insufficient_balance, and reserved_micros on success.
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
  v_held bigint;
  v_unbilled bigint;
  v_available bigint;
  v_reservation uuid;
  v_reserved bigint := 0;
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
    -- A retry of the same publish: the client never saw the first link, so replace it. A link a
    -- customer has already opened is left alone. The version keeps its hold.
    update public.share_links set revoked_at = now()
    where version_id = v_version.id and revoked_at is null and first_viewed_at is null;
    select coalesce(sum(amount_micros), 0) into v_reserved from public.reservations
    where version_id = v_version.id and status = 'reserved';
  else
    -- What this version must hold: usage not yet charged, including any held by an earlier,
    -- unviewed version (released below, so it is held once, not twice).
    select coalesce(sum(amount_micros), 0) into v_held from public.reservations
    where estimate_id = p_estimate and status = 'reserved';
    select coalesce(sum(billable_micros), 0) into v_unbilled from public.ai_usage
    where estimate_id = p_estimate and charge_state = 'unbilled';
    select available_micros into v_available from private.account_balance(p_owner);
    if v_held + v_unbilled > v_available + v_held then
      return jsonb_build_object(
        'outcome', 'insufficient_balance',
        'required_micros', v_held + v_unbilled,
        'available_micros', v_available + v_held,
        'shortfall_micros', v_unbilled - v_available
      );
    end if;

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
    -- One live link per estimate: a new version withdraws the links to earlier ones.
    update public.share_links set revoked_at = now()
    where estimate_id = p_estimate and revoked_at is null;
    update public.estimates set
      state = private.next_state(state, 'publish'),
      current_version_id = v_version.id,
      published_at = now(),
      shared_at = null,
      evidenced_at = null,
      channel = coalesce(p_channel, channel)
    where id = p_estimate;

    select coalesce(sum(billable_micros), 0) into v_reserved from public.ai_usage
    where estimate_id = p_estimate and charge_state = 'unbilled';
    if v_reserved > 0 then
      insert into public.reservations (owner_id, estimate_id, version_id, amount_micros)
      values (p_owner, p_estimate, v_version.id, v_reserved)
      returning id into v_reservation;
      perform private.ledger_append(p_owner, 'reserve', v_reserved, 'reserve:' || v_reservation,
        null, v_reservation, v_version.id, null);
      update public.ai_usage set charge_state = 'reserved', reservation_id = v_reservation
        where estimate_id = p_estimate and charge_state = 'unbilled';
      update public.estimates set state = private.next_state(state, 'reserve') where id = p_estimate;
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

create or replace function private.revoke_estimate(p_owner uuid, p_estimate uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_state text;
  v_count integer;
begin
  perform private.lock_ledger(p_owner);
  select state into v_state from public.estimates
  where id = p_estimate and owner_id = p_owner
  for update;
  if not found then
    return null;
  end if;
  update public.share_links set revoked_at = now()
  where estimate_id = p_estimate and revoked_at is null;
  get diagnostics v_count = row_count;
  perform private.release_reservation(r.id, 'revoked')
    from public.reservations r where r.estimate_id = p_estimate and r.status = 'reserved';
  update public.estimates
    set state = coalesce(private.next_state(v_state, 'revoke'), v_state)
    where id = p_estimate and v_state <> 'draft';
  return v_count;
end;
$$;

create or replace function private.resolve_link(p_token_hash text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.share_links;
  v_version public.estimate_versions;
begin
  select * into v_link from public.share_links where token_hash = p_token_hash;
  if not found or v_link.revoked_at is not null then
    return null;
  end if;
  if v_link.expires_at <= now() then
    perform private.expire_link(v_link);
    return null;
  end if;
  select * into v_version from public.estimate_versions where id = v_link.version_id;
  return jsonb_build_object(
    'link_id', v_link.id,
    'snapshot', v_version.snapshot,
    'logo_path', v_version.logo_path
  );
end;
$$;

-- The customer's tap. The link row is locked first, so of two concurrent taps exactly one sees
-- no evidence yet; that one settles, in this transaction.
create or replace function private.record_view(p_token_hash text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.share_links;
  v_version public.estimate_versions;
  v_first boolean;
  v_settled boolean := false;
begin
  perform private.lock_ledger(owner_id) from public.share_links where token_hash = p_token_hash;
  select * into v_link from public.share_links where token_hash = p_token_hash for update;
  if not found or v_link.revoked_at is not null then
    return null;
  end if;
  if v_link.expires_at <= now() then
    perform private.expire_link(v_link);
    return null;
  end if;
  v_first := v_link.evidence_at is null;

  update public.share_links set
    first_viewed_at = coalesce(first_viewed_at, now()),
    last_viewed_at = now(),
    view_count = view_count + 1,
    evidence_type = coalesce(evidence_type, 'customer_view'),
    evidence_at = coalesce(evidence_at, now())
  where id = v_link.id;

  if v_first then
    select coalesce(bool_or(private.settle_reservation(r.id)), false) into v_settled
      from public.reservations r where r.version_id = v_link.version_id and r.status = 'reserved';
  end if;

  update public.estimates set
    state = private.next_state(state, 'view'),
    evidenced_at = coalesce(evidenced_at, now())
  where id = v_link.estimate_id and current_version_id = v_link.version_id
    and private.next_state(state, 'view') is not null;
  if v_settled then
    update public.estimates set state = private.next_state(state, 'settle')
    where id = v_link.estimate_id and current_version_id = v_link.version_id and state = 'evidenced';
  end if;

  select * into v_version from public.estimate_versions where id = v_link.version_id;
  return jsonb_build_object(
    'link_id', v_link.id,
    'snapshot', v_version.snapshot,
    'logo_path', v_version.logo_path
  );
end;
$$;

revoke all on function private.lock_ledger(uuid), private.release_reservation(uuid, text),
  private.settle_reservation(uuid), private.expire_link(public.share_links), private.expire_links(),
  private.publish_estimate(uuid, uuid, uuid, text, text, jsonb, jsonb, bigint, bigint, bigint, jsonb, text, text),
  private.revoke_estimate(uuid, uuid), private.resolve_link(text), private.record_view(text)
  from public, anon, authenticated;
