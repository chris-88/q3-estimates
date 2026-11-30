-- State changes for estimates, through functions only. The private.* functions are called by
-- the edge functions (connected as postgres via SUPABASE_DB_URL); they take the owner id the
-- function verified with GoTrue and check it on every row. Only public.mark_estimate_shared is
-- callable from the app. Nothing here is executable by anon.

-- ---------------------------------------------------------------------------------------------
-- The lifecycle table, mirrored from src/lib/estimate/state.ts (keep the two in step).
-- Returns null when the event is not allowed in the state.
-- ---------------------------------------------------------------------------------------------

create function private.next_state(p_state text, p_event text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_event = 'publish' then 'published'
    when p_state = 'published' and p_event in ('reserve', 'share', 'view', 'expire', 'revoke') then
      case p_event when 'reserve' then 'reserved' when 'share' then 'shared' when 'view' then 'evidenced'
        when 'expire' then 'expired' else 'revoked' end
    when p_state = 'reserved' and p_event in ('share', 'view', 'expire', 'revoke') then
      case p_event when 'share' then 'shared' when 'view' then 'evidenced'
        when 'expire' then 'expired' else 'revoked' end
    when p_state = 'shared' and p_event in ('share', 'view', 'expire', 'revoke') then
      case p_event when 'share' then 'shared' when 'view' then 'evidenced'
        when 'expire' then 'expired' else 'revoked' end
    when p_state = 'evidenced' and p_event in ('settle', 'view', 'revoke') then
      case p_event when 'settle' then 'settled' else 'evidenced' end
    when p_state = 'settled' and p_event in ('view', 'revoke') then 'settled'
    when p_state in ('expired', 'revoked') and p_event = 'revoke' then 'revoked'
    else null
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- AI operations: claim (idempotent, allowance and rate limits), complete, fail
-- ---------------------------------------------------------------------------------------------

-- Limits per trader. The free allowance is per account (usage_accounts.free_draft_limit).
--   10 operations an hour; 3 live operations (pending or succeeded) per estimate.
create function private.claim_ai_operation(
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

  if not exists (
    select 1 from public.estimates where id = p_estimate and owner_id = p_owner
  ) then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if p_kind = 'audio' and (
    p_audio_path is null
    or p_audio_path not like p_owner::text || '/' || p_estimate::text || '/%'
    or p_audio_path like '%..%'
  ) then
    return jsonb_build_object('outcome', 'bad_path');
  end if;

  -- Distinct estimates processed (or being processed); a deleted estimate still counts.
  select count(distinct coalesce(estimate_id::text, id::text)) into v_used
  from public.ai_usage
  where owner_id = p_owner and status in ('pending', 'succeeded')
    and operation_id <> p_operation;
  select exists (
    select 1 from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation
  ) into v_counted;

  if not v_counted and v_used >= v_limit then
    return jsonb_build_object('outcome', 'allowance_exhausted', 'free_drafts_remaining', 0);
  end if;

  if (
    select count(*) from public.ai_usage
    where owner_id = p_owner and estimate_id = p_estimate and status in ('pending', 'succeeded')
      and operation_id <> p_operation
  ) >= 3 or (
    select count(*) from public.ai_usage
    where owner_id = p_owner and created_at > now() - interval '1 hour'
      and operation_id <> p_operation
  ) >= 10 then
    return jsonb_build_object('outcome', 'rate_limited');
  end if;

  if v_existing.id is not null then
    -- A retry of a failed (or abandoned) operation: the same row, not a second charge.
    update public.ai_usage
      set status = 'pending', error_code = null, input_kind = p_kind, audio_path = p_audio_path,
          audio_delete_after = null, created_at = now(), completed_at = null
      where id = v_existing.id;
  else
    insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, audio_path)
    values (p_operation, p_owner, p_estimate, p_kind, p_audio_path);
  end if;

  return jsonb_build_object(
    'outcome', 'claimed',
    'free_drafts_remaining', greatest(v_limit - v_used - (case when v_counted then 0 else 1 end), 0)
  );
end;
$$;

-- p_usage keys: transcribe_provider, transcribe_model, audio_seconds, extract_provider,
-- extract_model, input_tokens, output_tokens (any may be absent).
create function private.complete_ai_operation(p_operation uuid, p_usage jsonb, p_result jsonb)
returns void
language sql
set search_path = ''
as $$
  update public.ai_usage set
    status = 'succeeded',
    transcribe_provider = p_usage ->> 'transcribe_provider',
    transcribe_model = p_usage ->> 'transcribe_model',
    audio_seconds = (p_usage ->> 'audio_seconds')::numeric,
    extract_provider = p_usage ->> 'extract_provider',
    extract_model = p_usage ->> 'extract_model',
    input_tokens = (p_usage ->> 'input_tokens')::integer,
    output_tokens = (p_usage ->> 'output_tokens')::integer,
    result = p_result,
    completed_at = now()
  where operation_id = p_operation and status = 'pending'
$$;

-- A failure records what was used (not billable) and keeps any audio for 24 hours for a retry.
create function private.fail_ai_operation(p_operation uuid, p_error text, p_usage jsonb)
returns void
language sql
set search_path = ''
as $$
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
    audio_delete_after = case when audio_path is not null then now() + interval '24 hours' end,
    completed_at = now()
  where operation_id = p_operation and status = 'pending'
$$;

-- Audio objects to delete now: failed operations past their 24 hours, and any upload older than
-- 24 hours that no live operation is using (an upload that was never processed).
create function private.audio_due_for_deletion(p_limit integer)
returns table (path text)
language sql
stable
set search_path = ''
as $$
  select o.name
  from storage.objects o
  where o.bucket_id = 'audio'
    and o.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.ai_usage u
      where u.audio_path = o.name and u.status = 'pending'
        and u.created_at > now() - interval '5 minutes'
    )
  union
  select u.audio_path
  from public.ai_usage u
  where u.audio_path is not null and u.audio_deleted_at is null
    and u.audio_delete_after is not null and u.audio_delete_after < now()
  limit p_limit
$$;

create function private.mark_audio_deleted(p_paths text[])
returns void
language sql
set search_path = ''
as $$
  update public.ai_usage set audio_deleted_at = now()
  where audio_path = any (p_paths) and audio_deleted_at is null
$$;

-- ---------------------------------------------------------------------------------------------
-- Publishing: an immutable version and one live link per estimate
-- ---------------------------------------------------------------------------------------------

create function private.publish_estimate(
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
begin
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
    -- customer has already opened is left alone.
    update public.share_links set revoked_at = now()
    where version_id = v_version.id and revoked_at is null and first_viewed_at is null;
  else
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
  end if;

  insert into public.share_links (version_id, estimate_id, owner_id, token_hash, channel)
  values (v_version.id, p_estimate, p_owner, p_token_hash, p_channel)
  returning * into v_link;

  return jsonb_build_object(
    'outcome', 'published',
    'version_id', v_version.id,
    'version_number', v_version.version_number,
    'expires_at', v_link.expires_at
  );
end;
$$;

-- The trader says the link went out (WhatsApp, email draft or share sheet opened). This is not
-- delivery evidence: the estimate shows as sent, not yet viewed.
create function public.mark_estimate_shared(p_estimate_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state text;
  v_next text;
begin
  select state into v_state from public.estimates
  where id = p_estimate_id and owner_id = (select auth.uid())
  for update;
  if not found then
    raise exception 'estimate not found' using errcode = 'P0002';
  end if;
  v_next := private.next_state(v_state, 'share');
  if v_next is null or v_next = v_state then
    return v_state;
  end if;
  update public.estimates set state = v_next, shared_at = now() where id = p_estimate_id;
  return v_next;
end;
$$;

create function private.revoke_estimate(p_owner uuid, p_estimate uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_state text;
  v_count integer;
begin
  select state into v_state from public.estimates
  where id = p_estimate and owner_id = p_owner
  for update;
  if not found then
    return null;
  end if;
  update public.share_links set revoked_at = now()
  where estimate_id = p_estimate and revoked_at is null;
  get diagnostics v_count = row_count;
  update public.estimates
    set state = coalesce(private.next_state(v_state, 'revoke'), v_state)
    where id = p_estimate and v_state <> 'draft';
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The public link: resolve (no side effects beyond marking expiry) and the customer's view
-- ---------------------------------------------------------------------------------------------

-- The live link for a token hash, or null for unknown, revoked and expired alike.
create function private.resolve_link(p_token_hash text)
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
    update public.estimates
      set state = private.next_state(state, 'expire')
      where id = v_link.estimate_id and current_version_id = v_link.version_id
        and state in ('published', 'reserved', 'shared');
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

-- The customer's explicit "View estimate" tap: delivery evidence, recorded once per link.
-- Repeat taps only count views. Returns what resolve_link returns.
create function private.record_view(p_token_hash text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_resolved jsonb;
  v_link public.share_links;
begin
  v_resolved := private.resolve_link(p_token_hash);
  if v_resolved is null then
    return null;
  end if;
  update public.share_links set
    first_viewed_at = coalesce(first_viewed_at, now()),
    last_viewed_at = now(),
    view_count = view_count + 1,
    evidence_type = coalesce(evidence_type, 'customer_view'),
    evidence_at = coalesce(evidence_at, now())
  where id = (v_resolved ->> 'link_id')::uuid
  returning * into v_link;
  update public.estimates set
    state = private.next_state(state, 'view'),
    evidenced_at = coalesce(evidenced_at, now())
  where id = v_link.estimate_id and current_version_id = v_link.version_id
    and private.next_state(state, 'view') is not null;
  return v_resolved;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Rate limits for the public functions (per keyed address hash, per hour)
-- ---------------------------------------------------------------------------------------------

create function private.rate_limit_take(p_bucket text, p_addr_hash text, p_limit integer)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket || ':' || p_addr_hash, 0));
  select count(*) into v_count from private.rate_limit_hits
  where bucket = p_bucket and addr_hash = p_addr_hash and created_at > now() - interval '1 hour';
  if v_count >= p_limit then
    return false;
  end if;
  insert into private.rate_limit_hits (bucket, addr_hash) values (p_bucket, p_addr_hash);
  -- Housekeeping: about one call in a hundred clears rows older than a day.
  if random() < 0.01 then
    delete from private.rate_limit_hits where created_at < now() - interval '1 day';
  end if;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: nothing for anon; one RPC for authenticated.
-- ---------------------------------------------------------------------------------------------

revoke all on function private.next_state(text, text),
  private.claim_ai_operation(uuid, uuid, uuid, text, text),
  private.complete_ai_operation(uuid, jsonb, jsonb),
  private.fail_ai_operation(uuid, text, jsonb),
  private.audio_due_for_deletion(integer),
  private.mark_audio_deleted(text[]),
  private.publish_estimate(uuid, uuid, uuid, text, text, jsonb, jsonb, bigint, bigint, bigint, jsonb, text, text),
  private.revoke_estimate(uuid, uuid),
  private.resolve_link(text),
  private.record_view(text),
  private.rate_limit_take(text, text, integer)
  from public, anon, authenticated;

revoke all on function public.mark_estimate_shared(uuid) from public, anon, authenticated;
grant execute on function public.mark_estimate_shared(uuid) to authenticated;
