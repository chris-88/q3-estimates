-- Estimates, their immutable published versions, share links, AI usage and the free allowance.
--
-- Access model:
--   anon           nothing. Customers reach a published estimate only through the
--                  public-estimate and public-estimate-view functions.
--   authenticated  estimates: select, insert, update the editable columns of their own rows,
--                  delete their own unpublished drafts. State, owner and publish fields change
--                  only through functions. estimate_versions, share_links (without the token
--                  hash), ai_usage (without the private result) and usage_accounts: select own
--                  rows only. One RPC: public.mark_estimate_shared.
--   functions      the edge functions connect as postgres (SUPABASE_DB_URL) and call the
--                  private.* functions in 20261130140100_estimate_functions.sql.
-- Published versions cannot be updated or deleted (trigger). Money is integer cents; AI cost
-- and billable amounts are integer micro-euro (1/1,000,000 EUR) so sub-cent usage aggregates
-- before rounding. The credit ledger (round 2) attaches to usage_accounts and ai_usage.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Estimates: the private working draft
-- ---------------------------------------------------------------------------------------------

create table public.estimates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- See src/lib/estimate/state.ts. READY is derived (a draft that passes canPublish).
  state text not null default 'draft' check (
    state in ('draft', 'published', 'reserved', 'shared', 'evidenced', 'settled', 'expired', 'revoked')
  ),
  customer_name text null check (customer_name is null or char_length(customer_name) <= 120),
  customer_email text null check (customer_email is null or char_length(customer_email) <= 254),
  customer_phone text null check (customer_phone is null or char_length(customer_phone) <= 40),
  channel text null check (channel is null or channel in ('whatsapp', 'email', 'share')),
  -- The scope (ScopeDraft in src/lib/estimate/draft.ts): title, address, lists, review flags.
  draft jsonb not null default '{}'::jsonb
    check (jsonb_typeof(draft) = 'object' and pg_column_size(draft) <= 65536),
  -- Pricing inputs for both modes, kept side by side; price_mode picks the active one.
  price_mode text not null default 'detailed' check (price_mode in ('detailed', 'single')),
  detailed_inputs jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detailed_inputs) = 'object' and pg_column_size(detailed_inputs) <= 8192),
  single_inputs jsonb not null default '{}'::jsonb
    check (jsonb_typeof(single_inputs) = 'object' and pg_column_size(single_inputs) <= 1024),
  range_pct numeric(5,2) null check (range_pct is null or range_pct between 0 and 100),
  -- The estimate's own tax choice; null falls back to the business default.
  tax_mode text null check (tax_mode is null or tax_mode in ('unset', 'none', 'included', 'plus')),
  tax_rate_pct numeric(5,2) null check (tax_rate_pct is null or (tax_rate_pct > 0 and tax_rate_pct <= 100)),
  -- Set by functions only.
  current_version_id uuid null,
  published_at timestamptz null,
  shared_at timestamptz null,
  evidenced_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index estimates_owner_recent on public.estimates (owner_id, updated_at desc);

comment on table public.estimates is
  'A trader''s estimate: private draft, pricing inputs for both modes, delivery state. Owner-scoped.';

-- ---------------------------------------------------------------------------------------------
-- Published versions: immutable
-- ---------------------------------------------------------------------------------------------

create table public.estimate_versions (
  id uuid primary key default gen_random_uuid(),
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  -- The client's idempotency key for the publish tap.
  publish_key uuid not null unique,
  formula_version text not null check (char_length(formula_version) between 1 and 40),
  -- The exact pricing inputs and the full private quote (breakdown included) of record.
  price_input jsonb not null,
  quote jsonb not null,
  lower_cents bigint not null check (lower_cents >= 0),
  central_cents bigint not null check (central_cents > 0),
  upper_cents bigint not null check (upper_cents >= central_cents and central_cents >= lower_cents),
  -- The customer-facing allowlist (PublicSnapshot in src/lib/estimate/snapshot.ts).
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and pg_column_size(snapshot) <= 65536),
  -- The logo at publish time, signed per request; never part of the stored snapshot.
  logo_path text null,
  channel text null,
  created_at timestamptz not null default now(),
  unique (estimate_id, version_number)
);

alter table public.estimates
  add constraint estimates_current_version_fk
  foreign key (current_version_id) references public.estimate_versions (id);

create function private.estimate_versions_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Account deletion (a privileged procedure, later) sets this for its own transaction only.
  if tg_op = 'DELETE' and current_setting('q3e.allow_version_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'published estimate versions are immutable' using errcode = '42501';
end;
$$;

create trigger estimate_versions_immutable
  before update or delete on public.estimate_versions
  for each row execute function private.estimate_versions_immutable();

-- ---------------------------------------------------------------------------------------------
-- Share links: the token's SHA-256 only, never the token
-- ---------------------------------------------------------------------------------------------

create table public.share_links (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references public.estimate_versions (id) on delete cascade,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  channel text null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  revoked_at timestamptz null,
  -- Delivery evidence: the customer's explicit "View estimate" tap. Set once.
  first_viewed_at timestamptz null,
  last_viewed_at timestamptz null,
  view_count integer not null default 0,
  evidence_type text null check (evidence_type is null or evidence_type in ('customer_view', 'email_delivered')),
  evidence_at timestamptz null,
  -- A delivery provider's message id, when an email service confirms delivery (later).
  provider_id text null
);

create index share_links_estimate on public.share_links (estimate_id, created_at desc);

-- ---------------------------------------------------------------------------------------------
-- AI usage: one row per processing operation, idempotent on operation_id
-- ---------------------------------------------------------------------------------------------

create table public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null unique,
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- Kept when an estimate is deleted, so the usage record and allowance count survive.
  estimate_id uuid null references public.estimates (id) on delete set null,
  input_kind text not null check (input_kind in ('text', 'audio')),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  transcribe_provider text null,
  transcribe_model text null,
  audio_seconds numeric(8,2) null check (audio_seconds is null or audio_seconds >= 0),
  extract_provider text null,
  extract_model text null,
  input_tokens integer null check (input_tokens is null or input_tokens >= 0),
  output_tokens integer null check (output_tokens is null or output_tokens >= 0),
  -- Micro-euro. Null until the provider unit costs and the usage tariff are set (round 2).
  actual_cost_micros bigint null,
  tariff_version text null,
  billable_micros bigint null,
  error_code text null,
  -- The suggestions returned, so a retry of the same operation returns them without a new call.
  result jsonb null,
  -- Audio lifecycle: deleted on success; on failure kept for a retry until audio_delete_after.
  audio_path text null,
  audio_delete_after timestamptz null,
  audio_deleted_at timestamptz null,
  created_at timestamptz not null default now(),
  completed_at timestamptz null
);

create index ai_usage_owner_recent on public.ai_usage (owner_id, created_at desc);
create index ai_usage_audio_due on public.ai_usage (audio_delete_after)
  where audio_path is not null and audio_deleted_at is null;

-- ---------------------------------------------------------------------------------------------
-- Usage accounts: one per trader. The free allowance now; the credit ledger later.
-- ---------------------------------------------------------------------------------------------

create table public.usage_accounts (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  -- Processed drafts allowed before a top-up is required (vault decision: 3).
  free_draft_limit integer not null default 3 check (free_draft_limit >= 0),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------
-- Rate limits for the public functions: a keyed hash of the address, never the address.
-- ---------------------------------------------------------------------------------------------

create table private.rate_limit_hits (
  id bigint generated always as identity primary key,
  bucket text not null,
  addr_hash text not null,
  created_at timestamptz not null default now()
);

create index rate_limit_hits_window on private.rate_limit_hits (bucket, addr_hash, created_at);

-- ---------------------------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------------------------

create function private.estimates_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger estimates_touch
  before update on public.estimates
  for each row execute function private.estimates_touch();

-- ---------------------------------------------------------------------------------------------
-- Privileges. Supabase grants everything in public to anon and authenticated by default, and
-- functions are executable by PUBLIC, so take it all back and grant only what is listed above.
-- ---------------------------------------------------------------------------------------------

revoke all on table public.estimates, public.estimate_versions, public.share_links,
  public.ai_usage, public.usage_accounts from public, anon, authenticated;
revoke all on table private.rate_limit_hits from public, anon, authenticated;
revoke all on function private.estimate_versions_immutable(), private.estimates_touch()
  from public, anon, authenticated;

grant select, delete on table public.estimates to authenticated;
grant insert (customer_name, customer_email, customer_phone, channel, draft, price_mode,
  detailed_inputs, single_inputs, range_pct, tax_mode, tax_rate_pct)
  on table public.estimates to authenticated;
grant update (customer_name, customer_email, customer_phone, channel, draft, price_mode,
  detailed_inputs, single_inputs, range_pct, tax_mode, tax_rate_pct)
  on table public.estimates to authenticated;

grant select on table public.estimate_versions to authenticated;
grant select (id, version_id, estimate_id, owner_id, channel, created_at, expires_at, revoked_at,
  first_viewed_at, last_viewed_at, view_count, evidence_type, evidence_at)
  on table public.share_links to authenticated;
grant select (id, operation_id, owner_id, estimate_id, input_kind, status, transcribe_provider,
  transcribe_model, audio_seconds, extract_provider, extract_model, input_tokens, output_tokens,
  actual_cost_micros, tariff_version, billable_micros, error_code, created_at, completed_at)
  on table public.ai_usage to authenticated;
grant select on table public.usage_accounts to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------------------------

alter table public.estimates enable row level security;
alter table public.estimate_versions enable row level security;
alter table public.share_links enable row level security;
alter table public.ai_usage enable row level security;
alter table public.usage_accounts enable row level security;
alter table private.rate_limit_hits enable row level security;

create policy "owner reads their estimates" on public.estimates
  for select to authenticated using (owner_id = (select auth.uid()));

create policy "owner creates their estimates" on public.estimates
  for insert to authenticated with check (owner_id = (select auth.uid()));

create policy "owner edits their estimates" on public.estimates
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Only a draft that was never published; published history stays.
create policy "owner deletes their unpublished drafts" on public.estimates
  for delete to authenticated
  using (owner_id = (select auth.uid()) and state = 'draft' and current_version_id is null);

create policy "owner reads their versions" on public.estimate_versions
  for select to authenticated using (owner_id = (select auth.uid()));

create policy "owner reads their links" on public.share_links
  for select to authenticated using (owner_id = (select auth.uid()));

create policy "owner reads their usage" on public.ai_usage
  for select to authenticated using (owner_id = (select auth.uid()));

create policy "owner reads their usage account" on public.usage_accounts
  for select to authenticated using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Audio: private bucket, 8 MB, audio only. Paths are `<owner_id>/<estimate_id>/<file>`. The
-- owner uploads and may discard; only the process function (service key) reads it.
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('audio', 'audio', false, 8388608, array['audio/*'])
on conflict (id) do update
  set public = false, file_size_limit = 8388608, allowed_mime_types = array['audio/*'];

create policy "owner uploads their audio" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Storage reads an object before deleting it, so discarding needs select as well.
create policy "owner reads their audio" on storage.objects
  for select to authenticated
  using (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owner discards their audio" on storage.objects
  for delete to authenticated
  using (bucket_id = 'audio' and (storage.foldername(name))[1] = (select auth.uid())::text);
