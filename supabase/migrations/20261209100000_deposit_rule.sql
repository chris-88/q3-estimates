-- The deposit is the tradesman's choice (round 16; Chris, 2026-12-09, vault
-- q3-estimates-three-options-brief v1.2.0): a percentage of the option's price (0 to 100 in steps
-- of 5, default 10) or the cost of materials (his confirmed figure, the same on all three
-- options, capped at the option's price). The rule and each option's deposit are stored with the
-- version's options (estimate_version_options.options: depositRule, items[].deposit), which stay
-- immutable; versions sent before carry neither and read as 10%. The automatic quote now takes
-- its deposit from the stored option. Hand-sent quotes and Q3's own estimates are unchanged.

alter table public.quote_versions drop constraint quote_versions_origin;
alter table public.quote_versions drop constraint quote_versions_deposit_pct_check;
alter table public.quote_versions
  add column deposit_mode text null check (deposit_mode is null or deposit_mode in ('percent', 'materials')),
  add constraint quote_versions_deposit_pct_check check (deposit_pct is null or deposit_pct between 0 and 100),
  add constraint quote_versions_origin check (
    (origin = 'trader' and option is null and deposit_pct is null and deposit_cents is null and deposit_mode is null)
    or (origin = 'customer_choice' and option is not null and deposit_cents is not null
        and ((deposit_mode = 'percent' and deposit_pct is not null)
             or (deposit_mode = 'materials' and deposit_pct is null)
             or (deposit_mode is null and deposit_pct is not null)))
  );

create or replace function private.choose_option(
  p_token_hash text,
  p_choice text,
  p_message text,
  p_quote_token_hash text,
  p_quote_snapshot jsonb,
  p_valid_until date
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.share_links;
  v_current uuid;
  v_opts public.estimate_version_options;
  v_version public.estimate_versions;
  v_row public.estimate_responses;
  v_item jsonb;
  v_price bigint;
  v_number integer;
  v_qv public.quote_versions;
  v_ql public.quote_links;
  v_created boolean := false;
  v_rule jsonb;
  v_deposit_mode text;
  v_deposit_pct integer;
  v_deposit_cents bigint;
begin
  if p_choice not in ('basic', 'middle', 'top', 'declined') then
    raise exception 'unknown choice' using errcode = '22023';
  end if;
  select * into v_link from public.share_links where token_hash = p_token_hash for update;
  if not found or v_link.revoked_at is not null or v_link.expires_at <= now() then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  select current_version_id into v_current from public.estimates where id = v_link.estimate_id for update;
  if v_current is distinct from v_link.version_id then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  select * into v_opts from public.estimate_version_options where version_id = v_link.version_id;
  if not found then
    return jsonb_build_object('outcome', 'not_options');
  end if;
  if v_link.first_viewed_at is null then
    return jsonb_build_object('outcome', 'not_viewed');
  end if;

  select * into v_row from public.estimate_responses where link_id = v_link.id;
  if not found then
    if exists (select 1 from public.quote_links where estimate_id = v_link.estimate_id and revoked_at is null) then
      return jsonb_build_object('outcome', 'quote_sent');
    end if;
    if p_choice = 'declined' then
      insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message)
      values (v_link.id, v_link.version_id, v_link.estimate_id, v_link.owner_id, 'declined', p_message)
      returning * into v_row;
    else
      v_item := private.option_item(v_opts.options, p_choice);
      v_price := (v_item ->> 'priceCents')::bigint;
      if v_item is null or v_price is null or v_price < 1
         or (p_quote_snapshot ->> 'priceCents')::bigint is distinct from v_price then
        return jsonb_build_object('outcome', 'mismatch');
      end if;
      if p_valid_until <= private.dublin_today() then
        return jsonb_build_object('outcome', 'mismatch');
      end if;
      select * into v_version from public.estimate_versions where id = v_link.version_id;
      -- Round 16: the deposit as stored with the option (the rule chosen at send); versions sent
      -- before carry none and keep 10% of the price.
      v_rule := v_opts.options -> 'depositRule';
      if v_item -> 'deposit' ? 'cents' then
        v_deposit_cents := (v_item -> 'deposit' ->> 'cents')::bigint;
        v_deposit_mode := case when v_rule ->> 'mode' = 'materials' then 'materials' else 'percent' end;
        v_deposit_pct := case when v_deposit_mode = 'materials' then null
                              else coalesce((v_item -> 'deposit' ->> 'pct')::integer, (v_rule ->> 'pct')::integer, 10) end;
      else
        v_deposit_mode := 'percent';
        v_deposit_pct := 10;
        v_deposit_cents := (v_price + 5) / 10;
      end if;
      if v_deposit_cents < 0 or v_deposit_cents > v_price then
        return jsonb_build_object('outcome', 'mismatch');
      end if;

      insert into private.quote_counters (owner_id, last_number) values (v_link.owner_id, 1)
      on conflict (owner_id) do update set last_number = private.quote_counters.last_number + 1
      returning last_number into v_number;

      insert into public.quote_versions (
        estimate_id, owner_id, estimate_version_id, quote_number, version_number, publish_key,
        price_cents, tax_mode, tax_label, valid_until, note, snapshot, logo_path, channel,
        origin, option, deposit_pct, deposit_cents, deposit_mode
      ) values (
        v_link.estimate_id, v_link.owner_id, v_version.id, v_number,
        (select coalesce(max(version_number), 0) + 1 from public.quote_versions where estimate_id = v_link.estimate_id),
        gen_random_uuid(), v_price, v_version.price_input -> 'tax' ->> 'mode',
        coalesce(v_version.snapshot ->> 'taxLabel', 'No VAT'), p_valid_until, null, p_quote_snapshot,
        v_version.logo_path, null, 'customer_choice',
        jsonb_build_object('key', p_choice, 'name', v_item ->> 'name', 'summary', v_item ->> 'summary',
          'points', coalesce(v_item -> 'points', '[]'::jsonb)),
        v_deposit_pct, v_deposit_cents, v_deposit_mode
      ) returning * into v_qv;
      insert into public.quote_links (quote_version_id, estimate_id, owner_id, token_hash, first_viewed_at, last_viewed_at, view_count)
      values (v_qv.id, v_link.estimate_id, v_link.owner_id, p_quote_token_hash, now(), now(), 1)
      returning * into v_ql;
      insert into public.quote_responses (link_id, quote_version_id, estimate_id, owner_id, answer, message, seen_at)
      values (v_ql.id, v_qv.id, v_link.estimate_id, v_link.owner_id, 'accepted', null, now());

      insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message, option_key, quote_version_id)
      values (v_link.id, v_link.version_id, v_link.estimate_id, v_link.owner_id, 'chose', p_message, p_choice, v_qv.id)
      returning * into v_row;
    end if;
    v_created := true;
  end if;

  if v_row.quote_version_id is not null then
    select * into v_qv from public.quote_versions where id = v_row.quote_version_id;
  end if;
  return jsonb_build_object(
    'outcome', case
      when (v_row.answer = 'chose' and v_row.option_key = p_choice) then 'chose'
      when (v_row.answer = 'declined' and p_choice = 'declined') then 'answered'
      else 'conflict' end,
    'created', v_created,
    'response_id', v_row.id,
    'estimate_id', v_row.estimate_id,
    'answer', v_row.answer,
    'option_key', v_row.option_key,
    'message', v_row.message,
    'answered_at', v_row.answered_at,
    'quote', case when v_qv.id is null then null else jsonb_build_object(
      'quote_number', v_qv.quote_number,
      'price_cents', v_qv.price_cents,
      'tax_label', v_qv.tax_label,
      'valid_until', v_qv.valid_until,
      'option', v_qv.option,
      'deposit_pct', v_qv.deposit_pct,
      'deposit_cents', v_qv.deposit_cents,
      'deposit_mode', v_qv.deposit_mode
    ) end
  );
end;
$$;

create or replace function private.read_quote_link(p_link_id uuid, p_count_view boolean)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.quote_links;
  v_version public.quote_versions;
  v_response public.quote_responses;
  v_expired boolean;
begin
  select * into v_link from public.quote_links where id = p_link_id;
  if not found then
    return null;
  end if;
  select * into v_version from public.quote_versions where id = v_link.quote_version_id;
  select * into v_response from public.quote_responses where link_id = v_link.id;
  v_expired := v_version.valid_until < private.dublin_today();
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
    'response', case when v_response.id is null then null else jsonb_build_object(
      'answer', v_response.answer, 'message', v_response.message,
      'answered_at', v_response.answered_at) end
  );
end;
$$;

create or replace function private.claim_response_email(p_response_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v jsonb;
begin
  select jsonb_build_object(
    'to', b.email,
    'business_name', b.name,
    'customer_name', e.customer_name,
    'job_title', ver.snapshot ->> 'jobTitle',
    'estimate_id', r.estimate_id,
    'answer', r.answer,
    'message', r.message,
    'option_name', q.option ->> 'name',
    'price_cents', q.price_cents,
    'tax_label', q.tax_label,
    'quote_number', q.quote_number,
    'deposit_cents', q.deposit_cents,
    'deposit_pct', q.deposit_pct,
    'deposit_mode', q.deposit_mode
  ) into v
  from public.estimate_responses r
  join public.estimates e on e.id = r.estimate_id
  join public.estimate_versions ver on ver.id = r.version_id
  join public.businesses b on b.owner_id = r.owner_id
  left join public.quote_versions q on q.id = r.quote_version_id
  where r.id = p_response_id
    and r.email_claimed_at is null
    and b.email is not null
    and coalesce((ver.snapshot ->> 'house')::boolean, false) = false;
  if v is null then
    return null;
  end if;
  update public.estimate_responses set email_claimed_at = now()
    where id = p_response_id and email_claimed_at is null;
  if not found then
    return null;
  end if;
  return v;
end;
$$;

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
  deposit_mode text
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
    v.deposit_pct, v.deposit_mode
  from public.quote_versions v
  left join lateral (
    select * from public.quote_links ql where ql.quote_version_id = v.id
    order by (ql.revoked_at is null) desc, (ql.first_viewed_at is not null) desc, ql.created_at desc
    limit 1
  ) l on true
  left join public.quote_responses r on r.link_id = l.id
  where v.owner_id = auth.uid()
    and (p_estimate_id is null or v.estimate_id = p_estimate_id)
  order by v.estimate_id, v.version_number desc
$$;
revoke all on function public.quote_summaries(uuid) from public, anon;
grant execute on function public.quote_summaries(uuid) to authenticated;
