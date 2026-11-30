-- Businesses: one row per trader, created on first setup and edited under Settings. Holds the
-- identity shown on an estimate (name, logo or initials, contact) and the trader's saved pricing
-- defaults. Money is in cents; percentages are numeric(5,2).
--
-- Access model:
--   anon           nothing.
--   authenticated  select, insert and update on their own row only (owner_id = auth.uid()).
--                  No delete: the row goes with the account (on delete cascade).
-- Logos live in the private `logos` bucket under `<owner_id>/...`; only the owner can read or
-- write their folder. A public estimate page reaches a logo through a server function, never a
-- policy.

create table public.businesses (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  logo_path text null check (
    logo_path is null
    or (char_length(logo_path) <= 300 and logo_path like owner_id::text || '/%')
  ),
  initials text null check (initials is null or char_length(initials) between 1 and 3),
  phone text null check (phone is null or char_length(phone) between 1 and 40),
  email text null check (email is null or (char_length(email) <= 254 and email like '%_@_%')),
  -- The trader's own pay for a day's work, before company costs and profit.
  daily_rate_cents integer null check (daily_rate_cents is null or daily_rate_cents between 0 and 10000000),
  -- Company running costs as a percentage of direct cost (materials + labour + other).
  company_cost_pct numeric(5,2) null check (company_cost_pct is null or company_cost_pct between 0 and 100),
  -- Profit as a share of the price (gross margin), so it must stay below 100.
  profit_pct numeric(5,2) null check (profit_pct is null or (profit_pct >= 0 and profit_pct < 100)),
  -- How far either side of the central price the range runs.
  range_pct numeric(5,2) null check (range_pct is null or range_pct between 0 and 100),
  -- A label only: the app does no VAT arithmetic and never guesses a rate.
  tax_mode text not null default 'unset' check (tax_mode in ('unset', 'none', 'included', 'plus')),
  -- Typed by the trader; required for 'plus', and only meaningful there.
  tax_rate_pct numeric(5,2) null check (tax_rate_pct is null or (tax_rate_pct > 0 and tax_rate_pct <= 100)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint businesses_plus_needs_rate check (tax_mode <> 'plus' or tax_rate_pct is not null)
);

comment on table public.businesses is
  'One row per trader: estimate identity and saved pricing defaults. Owner-scoped by RLS.';

create function public.businesses_touch_updated_at()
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

create trigger businesses_touch_updated_at
  before update on public.businesses
  for each row execute function public.businesses_touch_updated_at();

-- ---------------------------------------------------------------------------------------------
-- Privileges. Supabase's default privileges grant everything in public to anon and
-- authenticated, and functions are executable by PUBLIC, so take it all back explicitly.
-- ---------------------------------------------------------------------------------------------

revoke all on table public.businesses from public, anon, authenticated;
grant select, insert, update on table public.businesses to authenticated;

revoke all on function public.businesses_touch_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Row level security: a trader reads and writes only their own row.
-- ---------------------------------------------------------------------------------------------

alter table public.businesses enable row level security;

create policy "owner reads their business" on public.businesses
  for select to authenticated using (owner_id = (select auth.uid()));

create policy "owner creates their business" on public.businesses
  for insert to authenticated with check (owner_id = (select auth.uid()));

create policy "owner updates their business" on public.businesses
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Logos: private bucket, images only, 1 MB. Paths are `<owner_id>/<file>`.
-- ---------------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('logos', 'logos', false, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = 1048576,
      allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp'];

create policy "owner reads their logos" on storage.objects
  for select to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owner uploads their logos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'logos' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owner replaces their logos" on storage.objects
  for update to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'logos' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "owner deletes their logos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'logos' and (storage.foldername(name))[1] = (select auth.uid())::text);
