-- Three options on an estimate, and the quote sent by itself (round 15; proof of concept, vault
-- q3-estimates-three-options-brief). A trader's new estimate version may carry three options
-- (basic, +5%, +10%), each with a name, a summary, points and a price; the customer picks one or
-- says no; picking one creates and sends quote version 1 at that price, already accepted, with a
-- 10% deposit stated (never taken). No money effect anywhere in this file.

-- ---------------------------------------------------------------------------------------------
-- The options of a version: one row per version that has them. No row means the version is a
-- range estimate (everything sent before, Q3's own, and any older app's send). Immutable.
-- ---------------------------------------------------------------------------------------------
create table public.estimate_version_options (
  version_id uuid primary key references public.estimate_versions (id) on delete cascade,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  presentation text not null default 'options' check (presentation = 'options'),
  -- { ruleVersion, copyVersion, trade, items: [{ key, name, summary, points[], exactCents,
  --   priceCents }] } exactly as sent (EstimateOptionsSchema, src/lib/estimate/options.ts).
  options jsonb not null check (
    jsonb_typeof(options) = 'object'
    and jsonb_typeof(options -> 'items') = 'array'
    and jsonb_array_length(options -> 'items') = 3
    and pg_column_size(options) <= 32768
  ),
  created_at timestamptz not null default now()
);

create function private.estimate_version_options_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('q3e.allow_version_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'sent options are immutable' using errcode = '42501';
end;
$$;
create trigger estimate_version_options_immutable
  before update or delete on public.estimate_version_options
  for each row execute function private.estimate_version_options_immutable();

revoke all on table public.estimate_version_options from public, anon, authenticated;
grant select on table public.estimate_version_options to authenticated;
alter table public.estimate_version_options enable row level security;
create policy estimate_version_options_owner_select on public.estimate_version_options
  for select to authenticated using (owner_id = (select auth.uid()));

-- The option a price belongs to, from a stored options object.
create function private.option_item(p_options jsonb, p_key text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select item from jsonb_array_elements(p_options -> 'items') item where item ->> 'key' = p_key limit 1
$$;

-- Publish with options: the estimate publish as before (holds and all, unchanged), then the
-- options stored with the new version, in the same transaction. A retry of the same publish keeps
-- the options the version already has.
create function private.publish_estimate_with_options(
  p_owner uuid, p_estimate uuid, p_publish_key uuid, p_token_hash text, p_formula_version text,
  p_price_input jsonb, p_quote jsonb, p_lower bigint, p_central bigint, p_upper bigint,
  p_snapshot jsonb, p_logo_path text, p_channel text, p_options jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  v_result := private.publish_estimate(p_owner, p_estimate, p_publish_key, p_token_hash,
    p_formula_version, p_price_input, p_quote, p_lower, p_central, p_upper, p_snapshot,
    p_logo_path, p_channel);
  if v_result ->> 'outcome' = 'published' then
    insert into public.estimate_version_options (version_id, estimate_id, owner_id, options)
    values ((v_result ->> 'version_id')::uuid, p_estimate, p_owner, p_options)
    on conflict (version_id) do nothing;
  end if;
  return v_result;
end;
$$;

-- What a live link's version offers, for the customer page and the choice. Null for dead links.
create function private.link_options(p_token_hash text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'link_id', l.id,
    'presentation', case when o.version_id is null then 'range' else 'options' end,
    'options', o.options,
    'snapshot', v.snapshot,
    'price_input', v.price_input,
    'logo_path', v.logo_path
  )
  from public.share_links l
  join public.estimates e on e.id = l.estimate_id and e.current_version_id = l.version_id
  join public.estimate_versions v on v.id = l.version_id
  left join public.estimate_version_options o on o.version_id = l.version_id
  where l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now()
$$;

-- ---------------------------------------------------------------------------------------------
-- The choice is an answer like round 13's: answer 'chose' with the option key and the quote it
-- created; 'declined' as before. One per link, final.
-- ---------------------------------------------------------------------------------------------
alter table public.estimate_responses drop constraint estimate_responses_answer_check;
alter table public.estimate_responses
  add constraint estimate_responses_answer_check check (answer in ('wants_quote', 'declined', 'chose')),
  add column option_key text null check (option_key is null or option_key in ('basic', 'middle', 'top')),
  add column quote_version_id uuid null references public.quote_versions (id) on delete set null,
  add constraint estimate_responses_choice check ((answer = 'chose') = (option_key is not null));

create or replace function private.estimate_responses_final()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.link_id is distinct from old.link_id or new.version_id is distinct from old.version_id
     or new.estimate_id is distinct from old.estimate_id or new.owner_id is distinct from old.owner_id
     or new.answer is distinct from old.answer or new.message is distinct from old.message
     or new.answered_at is distinct from old.answered_at or new.option_key is distinct from old.option_key
     or (old.quote_version_id is not null and new.quote_version_id is distinct from old.quote_version_id
         and new.quote_version_id is not null) then
    raise exception 'an answer is final' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- The automatic quote: where it came from, the option it carries, and the deposit it states.
alter table public.quote_versions
  add column origin text not null default 'trader' check (origin in ('trader', 'customer_choice')),
  add column option jsonb null check (option is null or jsonb_typeof(option) = 'object'),
  add column deposit_pct integer null check (deposit_pct is null or deposit_pct between 1 and 100),
  add column deposit_cents bigint null check (deposit_cents is null or deposit_cents >= 0),
  add constraint quote_versions_origin check (
    (origin = 'trader' and option is null and deposit_pct is null and deposit_cents is null)
    or (origin = 'customer_choice' and option is not null and deposit_pct is not null and deposit_cents is not null)
  );

-- The customer's choice. In one transaction, under the link's lock: the answer, and for an option
-- the quote (number from the business counter, version after any earlier, 30 days, price from the
-- stored option, deposit 10% of it, half-up), its link (a token nobody is given: the page reads it
-- through the estimate's own token) and its accepted answer. Outcomes: chose | answered
-- (declined) | conflict | not_viewed | not_options | quote_sent | not_available | mismatch.
create function private.choose_option(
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

      insert into private.quote_counters (owner_id, last_number) values (v_link.owner_id, 1)
      on conflict (owner_id) do update set last_number = private.quote_counters.last_number + 1
      returning last_number into v_number;

      insert into public.quote_versions (
        estimate_id, owner_id, estimate_version_id, quote_number, version_number, publish_key,
        price_cents, tax_mode, tax_label, valid_until, note, snapshot, logo_path, channel,
        origin, option, deposit_pct, deposit_cents
      ) values (
        v_link.estimate_id, v_link.owner_id, v_version.id, v_number,
        (select coalesce(max(version_number), 0) + 1 from public.quote_versions where estimate_id = v_link.estimate_id),
        gen_random_uuid(), v_price, v_version.price_input -> 'tax' ->> 'mode',
        coalesce(v_version.snapshot ->> 'taxLabel', 'No VAT'), p_valid_until, null, p_quote_snapshot,
        v_version.logo_path, null, 'customer_choice',
        jsonb_build_object('key', p_choice, 'name', v_item ->> 'name', 'summary', v_item ->> 'summary',
          'points', coalesce(v_item -> 'points', '[]'::jsonb)),
        10, (v_price + 5) / 10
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
      'deposit_cents', v_qv.deposit_cents
    ) end
  );
end;
$$;

-- The estimate's yes for a quote does not apply to an options estimate (the customer picks an
-- option instead); its no still does. As 20261208200000 otherwise.
create or replace function private.respond_to_link(p_token_hash text, p_answer text, p_message text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.share_links;
  v_current uuid;
  v_row public.estimate_responses;
  v_created boolean := false;
begin
  if p_answer not in ('wants_quote', 'declined') then
    raise exception 'unknown answer' using errcode = '22023';
  end if;
  select * into v_link from public.share_links where token_hash = p_token_hash for update;
  if not found or v_link.revoked_at is not null or v_link.expires_at <= now() then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  select current_version_id into v_current from public.estimates where id = v_link.estimate_id;
  if v_current is distinct from v_link.version_id then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  if v_link.first_viewed_at is null then
    return jsonb_build_object('outcome', 'not_viewed');
  end if;

  select * into v_row from public.estimate_responses where link_id = v_link.id;
  if not found then
    if p_answer = 'wants_quote'
       and exists (select 1 from public.estimate_version_options where version_id = v_link.version_id) then
      return jsonb_build_object('outcome', 'options_estimate');
    end if;
    if exists (select 1 from public.quote_links where estimate_id = v_link.estimate_id and revoked_at is null) then
      return jsonb_build_object('outcome', 'quote_sent');
    end if;
    insert into public.estimate_responses (link_id, version_id, estimate_id, owner_id, answer, message)
    values (v_link.id, v_link.version_id, v_link.estimate_id, v_link.owner_id, p_answer, p_message)
    returning * into v_row;
    v_created := true;
    perform private.enqueue_bridge(v_link.estimate_id, v_link.version_id, 'answered');
    update private.bridge_outbox
      set payload = payload || jsonb_build_object(
        'answer', v_row.answer, 'message', v_row.message, 'answeredAt', v_row.answered_at)
      where estimate_id = v_link.estimate_id and version_id = v_link.version_id and kind = 'answered';
  end if;

  return jsonb_build_object(
    'outcome', case when v_row.answer = p_answer then 'answered' else 'conflict' end,
    'created', v_created,
    'response_id', v_row.id,
    'estimate_id', v_row.estimate_id,
    'answer', v_row.answer,
    'message', v_row.message,
    'answered_at', v_row.answered_at
  );
end;
$$;

-- The stored answer for the customer page, now with the option chosen.
create or replace function private.link_response(p_link_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('answer', answer, 'message', message, 'answered_at', answered_at,
    'option_key', option_key)
  from public.estimate_responses where link_id = p_link_id
$$;

-- The answer email, now with the chosen option and the quote it sent.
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
    'deposit_cents', q.deposit_cents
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

-- The automatic quote, as the customer page shows it (by the estimate's token).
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
    'response', case when v_response.id is null then null else jsonb_build_object(
      'answer', v_response.answer, 'message', v_response.message,
      'answered_at', v_response.answered_at) end
  );
end;
$$;

revoke all on function private.estimate_version_options_immutable(), private.option_item(jsonb, text),
  private.publish_estimate_with_options(uuid, uuid, uuid, text, text, jsonb, jsonb, bigint, bigint, bigint, jsonb, text, text, jsonb),
  private.link_options(text), private.choose_option(text, text, text, text, jsonb, date)
  from public, anon, authenticated;

-- The tradesman's summaries, now with where the quote came from, the option and the deposit.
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
  deposit_cents bigint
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
    v.origin, v.option ->> 'key', v.option ->> 'name', v.deposit_cents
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
