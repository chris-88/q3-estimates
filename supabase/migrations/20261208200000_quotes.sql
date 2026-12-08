-- Quotes (round 14; vault q3-estimates-quote-brief v1.1.0 and q3-ux-review-8-quote). After an
-- estimate, the tradesman sends one exact price; the customer accepts it or says no.
--
-- A quote belongs to an estimate (one job). Each send is an immutable quote version with its own
-- link; a later version supersedes the earlier link. Quotes cost nothing: no hold, no ledger row.
-- Not for Q3's own (house) estimates, which are quoted in the staff console.

-- Per-business running number (Q-0001), allocated at an estimate's first quote send. The counter
-- row is locked by the upsert, so two sends never share a number; a rolled-back send never
-- issued its number.
create table private.quote_counters (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  last_number integer not null check (last_number >= 1)
);
revoke all on table private.quote_counters from public, anon, authenticated;
alter table private.quote_counters enable row level security;

create table public.quote_versions (
  id uuid primary key default gen_random_uuid(),
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- The estimate version the quote follows (its scope seeded the quote's, its VAT line is used).
  estimate_version_id uuid not null references public.estimate_versions (id) on delete cascade,
  quote_number integer not null check (quote_number >= 1),
  version_number integer not null check (version_number >= 1),
  publish_key uuid not null unique,
  -- One typed price in cents. With "VAT included" it is the price including VAT; no VAT arithmetic.
  price_cents bigint not null check (price_cents > 0 and price_cents <= 1000000000),
  tax_mode text null check (tax_mode is null or char_length(tax_mode) <= 20),
  tax_label text not null check (char_length(tax_label) between 1 and 60),
  valid_until date not null,
  note text null check (
    note is null or (
      char_length(note) between 1 and 600
      and note = btrim(note)
      and note !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'
    )
  ),
  -- The customer-facing allowlist (QuoteSnapshotSchema in src/lib/estimate/quote.ts).
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and pg_column_size(snapshot) <= 65536),
  logo_path text null,
  channel text null,
  created_at timestamptz not null default now(),
  unique (estimate_id, version_number)
);
create index quote_versions_owner on public.quote_versions (owner_id, created_at desc);

create function private.quote_versions_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('q3e.allow_version_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'sent quote versions are immutable' using errcode = '42501';
end;
$$;
create trigger quote_versions_immutable
  before update or delete on public.quote_versions
  for each row execute function private.quote_versions_immutable();

create table public.quote_links (
  id uuid primary key default gen_random_uuid(),
  quote_version_id uuid not null references public.quote_versions (id) on delete cascade,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  channel text null,
  created_at timestamptz not null default now(),
  -- Withdrawn by the tradesman, superseded by a later version, or replaced by a retried send.
  revoked_at timestamptz null,
  first_viewed_at timestamptz null,
  last_viewed_at timestamptz null,
  view_count integer not null default 0
);
create index quote_links_estimate on public.quote_links (estimate_id, created_at desc);

create table public.quote_responses (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null unique references public.quote_links (id) on delete cascade,
  quote_version_id uuid not null references public.quote_versions (id) on delete cascade,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  answer text not null check (answer in ('accepted', 'declined')),
  message text null check (
    message is null or (
      char_length(message) between 1 and 500
      and message = btrim(message)
      and message !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'
    )
  ),
  answered_at timestamptz not null default now(),
  seen_at timestamptz null,
  email_claimed_at timestamptz null,
  email_error text null check (email_error is null or char_length(email_error) <= 300)
);
create index quote_responses_owner on public.quote_responses (owner_id, answered_at desc);

create function private.quote_responses_final()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.link_id is distinct from old.link_id or new.quote_version_id is distinct from old.quote_version_id
     or new.estimate_id is distinct from old.estimate_id or new.owner_id is distinct from old.owner_id
     or new.answer is distinct from old.answer or new.message is distinct from old.message
     or new.answered_at is distinct from old.answered_at then
    raise exception 'an answer is final' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger quote_responses_final
  before update on public.quote_responses
  for each row execute function private.quote_responses_final();

-- RLS: the owner reads; anon nothing; no client writes (functions and the RPCs below only).
revoke all on table public.quote_versions, public.quote_links, public.quote_responses
  from public, anon, authenticated;
grant select on table public.quote_versions, public.quote_responses to authenticated;
-- Links without the token hash.
grant select (id, quote_version_id, estimate_id, owner_id, channel, created_at, revoked_at,
  first_viewed_at, last_viewed_at, view_count) on table public.quote_links to authenticated;
alter table public.quote_versions enable row level security;
alter table public.quote_links enable row level security;
alter table public.quote_responses enable row level security;
create policy quote_versions_owner_select on public.quote_versions
  for select to authenticated using (owner_id = (select auth.uid()));
create policy quote_links_owner_select on public.quote_links
  for select to authenticated using (owner_id = (select auth.uid()));
create policy quote_responses_owner_select on public.quote_responses
  for select to authenticated using (owner_id = (select auth.uid()));

-- The calendar date in Dublin, which "good until" is counted in.
create function private.dublin_today()
returns date
language sql
stable
set search_path = ''
as $$ select (now() at time zone 'Europe/Dublin')::date $$;

-- Send a quote (the quote-publish function, after it priced nothing: the price is typed).
-- Outcomes: published | not_found | not_sent (no sent estimate version) | house |
-- version_changed (the estimate was revised since the page loaded) | bad_valid_until.
-- A retry with the same publish key re-issues that version's link (the unseen one is replaced).
-- Never touches the ledger or a hold.
create function private.publish_quote(
  p_owner uuid,
  p_estimate uuid,
  p_estimate_version uuid,
  p_publish_key uuid,
  p_token_hash text,
  p_price bigint,
  p_tax_mode text,
  p_tax_label text,
  p_valid_until date,
  p_note text,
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
  v_ev public.estimate_versions;
  v_version public.quote_versions;
  v_number integer;
  v_version_number integer;
begin
  select * into v_estimate from public.estimates
  where id = p_estimate and owner_id = p_owner
  for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if exists (select 1 from private.active_house(p_owner)) then
    return jsonb_build_object('outcome', 'house');
  end if;

  select * into v_version from public.quote_versions where publish_key = p_publish_key;
  if found then
    if v_version.estimate_id <> p_estimate then
      return jsonb_build_object('outcome', 'not_found');
    end if;
    update public.quote_links set revoked_at = now()
    where quote_version_id = v_version.id and revoked_at is null and first_viewed_at is null;
  else
    if v_estimate.current_version_id is null then
      return jsonb_build_object('outcome', 'not_sent');
    end if;
    select * into v_ev from public.estimate_versions where id = v_estimate.current_version_id;
    if coalesce((v_ev.snapshot ->> 'house')::boolean, false) then
      return jsonb_build_object('outcome', 'house');
    end if;
    if v_ev.id <> p_estimate_version then
      return jsonb_build_object('outcome', 'version_changed');
    end if;
    if p_valid_until <= private.dublin_today() or p_valid_until > private.dublin_today() + 365 then
      return jsonb_build_object('outcome', 'bad_valid_until');
    end if;

    select quote_number into v_number from public.quote_versions
    where estimate_id = p_estimate order by version_number limit 1;
    if v_number is null then
      insert into private.quote_counters (owner_id, last_number) values (p_owner, 1)
      on conflict (owner_id) do update set last_number = private.quote_counters.last_number + 1
      returning last_number into v_number;
    end if;
    select coalesce(max(version_number), 0) + 1 into v_version_number
    from public.quote_versions where estimate_id = p_estimate;

    insert into public.quote_versions (
      estimate_id, owner_id, estimate_version_id, quote_number, version_number, publish_key,
      price_cents, tax_mode, tax_label, valid_until, note, snapshot, logo_path, channel
    ) values (
      p_estimate, p_owner, v_ev.id, v_number, v_version_number, p_publish_key,
      p_price, p_tax_mode, p_tax_label, p_valid_until, p_note, p_snapshot, p_logo_path, p_channel
    ) returning * into v_version;
    -- Supersede: every earlier quote link of this job stops working.
    update public.quote_links set revoked_at = now()
    where estimate_id = p_estimate and revoked_at is null;
  end if;

  insert into public.quote_links (quote_version_id, estimate_id, owner_id, token_hash, channel)
  values (v_version.id, p_estimate, p_owner, p_token_hash, p_channel);

  return jsonb_build_object(
    'outcome', 'published',
    'quote_version_id', v_version.id,
    'quote_number', v_version.quote_number,
    'version_number', v_version.version_number,
    'valid_until', v_version.valid_until
  );
end;
$$;

-- The quote link a public request is about: by the quote token, or (p_via_estimate) by the
-- estimate's own live token, which reaches the job's latest quote link. Null when there is none.
create function private.resolve_quote_link(p_token_hash text, p_via_estimate boolean)
returns uuid
language sql
stable
set search_path = ''
as $$
  select case when p_via_estimate then (
    select ql.id
    from public.share_links sl
    join public.quote_links ql on ql.estimate_id = sl.estimate_id
    where sl.token_hash = p_token_hash and sl.revoked_at is null and sl.expires_at > now()
    order by (ql.revoked_at is null) desc, ql.created_at desc
    limit 1
  ) else (
    select id from public.quote_links where token_hash = p_token_hash
  ) end
$$;

-- What the customer's page shows for a quote link, and the view: the first read of a live,
-- unexpired quote counts as viewed (no tap: a quote is free). A withdrawn or superseded link is
-- `dead` (with the answer and contact if it was answered); past its good-until date it is
-- `expired` (contact, number and date, never the price).
create function private.read_quote_link(p_link_id uuid, p_count_view boolean)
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
    'response', case when v_response.id is null then null else jsonb_build_object(
      'answer', v_response.answer, 'message', v_response.message,
      'answered_at', v_response.answered_at) end
  );
end;
$$;

-- The customer's answer to a quote. Outcomes as respond_to_link, plus `expired`.
create function private.respond_to_quote(p_link_id uuid, p_answer text, p_message text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_link public.quote_links;
  v_version public.quote_versions;
  v_row public.quote_responses;
  v_created boolean := false;
begin
  if p_answer not in ('accepted', 'declined') then
    raise exception 'unknown answer' using errcode = '22023';
  end if;
  select * into v_link from public.quote_links where id = p_link_id for update;
  if not found or v_link.revoked_at is not null then
    return jsonb_build_object('outcome', 'not_available');
  end if;
  select * into v_version from public.quote_versions where id = v_link.quote_version_id;
  select * into v_row from public.quote_responses where link_id = v_link.id;
  if not found then
    if v_version.valid_until < private.dublin_today() then
      return jsonb_build_object('outcome', 'expired');
    end if;
    if v_link.first_viewed_at is null then
      return jsonb_build_object('outcome', 'not_viewed');
    end if;
    insert into public.quote_responses (link_id, quote_version_id, estimate_id, owner_id, answer, message)
    values (v_link.id, v_version.id, v_link.estimate_id, v_link.owner_id, p_answer, p_message)
    returning * into v_row;
    v_created := true;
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

-- The estimate's own link once a quote exists: the latest live quote's number and when it was
-- sent, so the page can say "There's a quote for this job now" and open it through the same
-- estimate token. Null when there is none.
create function private.quote_for_estimate_link(p_link_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('quote_number', v.quote_number, 'sent_at', v.created_at)
  from public.share_links sl
  join public.quote_links ql on ql.estimate_id = sl.estimate_id and ql.revoked_at is null
  join public.quote_versions v on v.id = ql.quote_version_id
  where sl.id = p_link_id
  order by ql.created_at desc
  limit 1
$$;

-- The link preview (`link`) for a quote token: read only, never a view. Live or expired links
-- only; a withdrawn or superseded link reads as unknown.
create function private.peek_quote_link(p_token_hash text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('link_id', l.id, 'snapshot', v.snapshot, 'logo_path', v.logo_path)
  from public.quote_links l
  join public.quote_versions v on v.id = l.quote_version_id
  where l.token_hash = p_token_hash and l.revoked_at is null
$$;

-- The estimate's own answers stop once a quote exists for the job: the customer answers the
-- price, not the range. Same as 20261208140000 otherwise, plus the `quote_sent` outcome.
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

-- The quote answer email (at most once), and why it failed.
create function private.claim_quote_response_email(p_response_id uuid)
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
    'job_title', v.snapshot ->> 'jobTitle',
    'estimate_id', r.estimate_id,
    'answer', r.answer,
    'message', r.message,
    'price_cents', v.price_cents,
    'tax_label', v.tax_label,
    'quote_number', v.quote_number
  ) into v
  from public.quote_responses r
  join public.estimates e on e.id = r.estimate_id
  join public.quote_versions v on v.id = r.quote_version_id
  join public.businesses b on b.owner_id = r.owner_id
  where r.id = p_response_id and r.email_claimed_at is null and b.email is not null;
  if v is null then
    return null;
  end if;
  update public.quote_responses set email_claimed_at = now()
    where id = p_response_id and email_claimed_at is null;
  if not found then
    return null;
  end if;
  return v;
end;
$$;

create function private.note_quote_response_email_error(p_response_id uuid, p_error text)
returns void
language sql
set search_path = ''
as $$
  update public.quote_responses set email_error = left(p_error, 300) where id = p_response_id
$$;

revoke all on function private.quote_versions_immutable(), private.quote_responses_final(),
  private.dublin_today(),
  private.publish_quote(uuid, uuid, uuid, uuid, text, bigint, text, text, date, text, jsonb, text, text),
  private.resolve_quote_link(text, boolean), private.read_quote_link(uuid, boolean),
  private.respond_to_quote(uuid, text, text), private.quote_for_estimate_link(uuid),
  private.peek_quote_link(text), private.claim_quote_response_email(uuid),
  private.note_quote_response_email_error(uuid, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The tradesman's side (signed in)
-- ---------------------------------------------------------------------------------------------

-- One row per job with a quote: the latest version, its link and answer, and its state:
-- withdrawn (its link revoked by the tradesman) > accepted / declined > expired > viewed > sent.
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
  seen_at timestamptz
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
    r.id, r.answer, r.message, r.answered_at, r.seen_at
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

-- Withdraw the job's live quote link. Returns how many links closed; null when not the owner's.
create function public.withdraw_quote(p_estimate_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not exists (select 1 from public.estimates where id = p_estimate_id and owner_id = auth.uid()) then
    return null;
  end if;
  update public.quote_links set revoked_at = now()
    where estimate_id = p_estimate_id and owner_id = auth.uid() and revoked_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.mark_quote_responses_seen(p_estimate_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  update public.quote_responses set seen_at = now()
    where owner_id = auth.uid() and seen_at is null
      and (p_estimate_id is null or estimate_id = p_estimate_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.quote_summaries(uuid), public.withdraw_quote(uuid),
  public.mark_quote_responses_seen(uuid) from public, anon;
grant execute on function public.quote_summaries(uuid), public.withdraw_quote(uuid),
  public.mark_quote_responses_seen(uuid) to authenticated;
