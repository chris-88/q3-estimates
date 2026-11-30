-- What we learn about each tradesman (vault: q3-estimates-trader-profile-brief), and the list Q3
-- admins read. Three layers: asked at setup (trades, counties), asked later and optional ("About
-- your business"), and worked out, never asked (attribution and activity).
--
-- Lines held: Q3 never sees a trader's costs, daily pay, margin, prices, pricing inputs, estimate
-- text, or his customers' names or contacts. The admin list shows counts, kinds and bands only,
-- and a contact only where the trader ticked a box. Self-declared answers are returned as given.
--
-- Keys: short lowercase text (src/lib/profile holds the lists and labels). The database checks
-- the key shape, not membership, so a list can grow without a migration; readers show an unknown
-- key as itself.

-- ---------------------------------------------------------------------------------------------
-- Profiles: one row per non-house account; the owner reads and writes their own
-- ---------------------------------------------------------------------------------------------

create table public.trader_profiles (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  trades text[] null check (
    trades is null or (cardinality(trades) between 1 and 40
      and array_to_string(trades, ',') ~ '^[a-z0-9_]{1,40}(,[a-z0-9_]{1,40})*$')),
  trade_other text null check (trade_other is null or char_length(trade_other) <= 80),
  counties text[] null check (
    counties is null or (cardinality(counties) between 1 and 40
      and array_to_string(counties, ',') ~ '^[a-z0-9_]{1,40}(,[a-z0-9_]{1,40})*$')),
  years_trading_band text null check (years_trading_band is null or years_trading_band ~ '^[a-z0-9_]{1,40}$'),
  team_size_band text null check (team_size_band is null or team_size_band ~ '^[a-z0-9_]{1,40}$'),
  business_type text null check (business_type is null or business_type ~ '^[a-z0-9_]{1,40}$'),
  vat_registered boolean null,
  insured boolean null,
  registrations text null check (registrations is null or char_length(registrations) <= 200),
  job_size_band text null check (job_size_band is null or job_size_band ~ '^[a-z0-9_]{1,40}$'),
  website text null check (website is null or website ~ '^https://[^[:space:]<>"'']{1,192}$'),
  heard_from text null check (heard_from is null or heard_from ~ '^[a-z0-9_]{1,40}$'),
  heard_from_other text null check (heard_from_other is null or char_length(heard_from_other) <= 80),
  -- "Tell me about work through Q3 Interiors." Off by default; the time it was turned on.
  q3_work_interest boolean not null default false,
  q3_work_interest_at timestamptz null,
  -- "Email me about new features." Off by default.
  product_emails boolean not null default false,
  product_emails_at timestamptz null,
  -- Setup is complete with at least one trade and one county (the app requires both).
  profile_complete boolean generated always as (
    coalesce(cardinality(trades), 0) > 0 and coalesce(cardinality(counties), 0) > 0
  ) stored,
  completed_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The database owns the timestamps: a tick turned on records when; turned off clears it.
create function private.trader_profiles_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.q3_work_interest_at := case when new.q3_work_interest then now() end;
    new.product_emails_at := case when new.product_emails then now() end;
    new.completed_at := null;
    new.created_at := now();
  else
    new.q3_work_interest_at := case
      when not new.q3_work_interest then null
      when old.q3_work_interest then old.q3_work_interest_at
      else now() end;
    new.product_emails_at := case
      when not new.product_emails then null
      when old.product_emails then old.product_emails_at
      else now() end;
    new.completed_at := old.completed_at;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  -- The first time trades and counties are both there.
  if new.completed_at is null and coalesce(cardinality(new.trades), 0) > 0
     and coalesce(cardinality(new.counties), 0) > 0 then
    new.completed_at := now();
  end if;
  return new;
end;
$$;

create trigger trader_profiles_stamp
  before insert or update on public.trader_profiles
  for each row execute function private.trader_profiles_stamp();

revoke all on table public.trader_profiles from public, anon, authenticated;
grant select on table public.trader_profiles to authenticated;
grant insert (owner_id, trades, trade_other, counties, years_trading_band, team_size_band,
  business_type, vat_registered, insured, registrations, job_size_band, website, heard_from,
  heard_from_other, q3_work_interest, product_emails),
  update (trades, trade_other, counties, years_trading_band, team_size_band, business_type,
  vat_registered, insured, registrations, job_size_band, website, heard_from, heard_from_other,
  q3_work_interest, product_emails)
  on table public.trader_profiles to authenticated;

alter table public.trader_profiles enable row level security;
create policy "owner reads their profile" on public.trader_profiles
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "owner creates their profile" on public.trader_profiles
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "owner updates their profile" on public.trader_profiles
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
-- House members send as Q3 Interiors and have no trader profile.
create policy "house members have no trader profile" on public.trader_profiles
  as restrictive for insert to authenticated with check (not public.is_house_member());

-- ---------------------------------------------------------------------------------------------
-- Sign-up attribution: written once per account, later writes ignored
-- ---------------------------------------------------------------------------------------------

create table public.signup_attribution (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  utm_source text null check (utm_source is null or utm_source ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  utm_medium text null check (utm_medium is null or utm_medium ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  utm_campaign text null check (utm_campaign is null or utm_campaign ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  utm_content text null check (utm_content is null or utm_content ~ '^[A-Za-z0-9 ._~+-]{1,100}$'),
  -- The referrer's host only, never the full referrer.
  referrer_host text null check (referrer_host is null or referrer_host ~ '^[a-z0-9.-]{1,253}$'),
  landing_path text null check (landing_path is null or landing_path ~ '^/[A-Za-z0-9/_.~#-]{0,199}$'),
  first_seen timestamptz not null,
  created_at timestamptz not null default now()
);

revoke all on table public.signup_attribution from public, anon, authenticated;
grant select on table public.signup_attribution to authenticated;
alter table public.signup_attribution enable row level security;
create policy "owner reads their attribution" on public.signup_attribution
  for select to authenticated using (owner_id = (select auth.uid()));

-- The one way in: the first call wins, every later one is ignored. Values that fail the checks
-- raise (23514) and nothing is stored.
create function public.record_signup_attribution(
  p_utm_source text default null,
  p_utm_medium text default null,
  p_utm_campaign text default null,
  p_utm_content text default null,
  p_referrer_host text default null,
  p_landing_path text default null,
  p_first_seen timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := (select auth.uid());
  v_id uuid;
begin
  if v_owner is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  insert into public.signup_attribution (owner_id, utm_source, utm_medium, utm_campaign, utm_content,
    referrer_host, landing_path, first_seen)
  values (v_owner, nullif(p_utm_source, ''), nullif(p_utm_medium, ''), nullif(p_utm_campaign, ''),
    nullif(p_utm_content, ''), nullif(lower(p_referrer_host), ''), nullif(p_landing_path, ''),
    -- The landing time as the app saw it, kept within the last 90 days and never in the future.
    least(greatest(coalesce(p_first_seen, now()), now() - interval '90 days'), now()))
  on conflict (owner_id) do nothing
  returning owner_id into v_id;
  return v_id is not null;
end;
$$;

revoke all on function public.record_signup_attribution(text, text, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.record_signup_attribution(text, text, text, text, text, text, timestamptz)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admins: a house member the booking system marks as admin
-- ---------------------------------------------------------------------------------------------

alter table public.house_members add column is_admin boolean not null default false;

create function private.record_house_check(
  p_user uuid, p_staff boolean, p_name text, p_phone text, p_email text, p_admin boolean
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform private.record_house_check(p_user, p_staff, p_name, p_phone, p_email);
  if p_staff then
    update public.house_members set is_admin = coalesce(p_admin, false) where user_id = p_user;
  end if;
end;
$$;

create function private.is_house_admin(p_user uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select is_admin from private.active_house(p_user)), false)
$$;

-- ---------------------------------------------------------------------------------------------
-- Worked out, never asked
-- ---------------------------------------------------------------------------------------------

-- A job kind from an estimate title: a small fixed keyword map, first match wins. No AI, and the
-- title itself never leaves this function.
create function private.job_kind(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when t ~ '(bathroom|en-?suite|shower|toilet|\mwc\M|wet ?room)' then 'bathroom'
    when t ~ 'kitchen' then 'kitchen'
    when t ~ '(extension|extend)' then 'extension'
    when t ~ '(attic|loft)' then 'attic'
    when t ~ '(roof|gutter|fascia|soffit|slate|chimney)' then 'roofing'
    when t ~ '(window|door|glazing)' then 'windows_doors'
    when t ~ '(electric|rewire|socket|lighting|fuse|consumer unit)' then 'electrical'
    when t ~ '(plumb|boiler|radiator|heating|pipe|heat pump)' then 'plumbing'
    when t ~ '(tile|tiling)' then 'tiling'
    when t ~ '(floor|laminate|carpet|vinyl)' then 'flooring'
    when t ~ '(paint|decorat|wallpaper)' then 'painting'
    when t ~ '(garden|patio|deck|fence|paving|driveway|landscap)' then 'garden'
    else 'other'
  end
  from (select lower(coalesce(p_title, '')) as t) x
$$;

-- A size band from a central price in cents.
create function private.size_band(p_cents bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_cents is null then null
    when p_cents < 100000 then 'under_1k'
    when p_cents < 500000 then '1k_to_5k'
    when p_cents < 2000000 then '5k_to_20k'
    else 'over_20k'
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- The Q3-admin-only list
-- ---------------------------------------------------------------------------------------------
--
-- Returns, per non-house account: the profile answers as given, the attribution, counts, kinds
-- and bands. Never: costs, daily pay, margin, pricing inputs, exact prices, customer details,
-- estimate text, or the sign-in email. Contact (from the trader's businesses row, which is what
-- they gave as their business contact):
--   contact_email  when q3_work_interest or product_emails is ticked
--   contact_phone  only when q3_work_interest is ticked (feature news is email only)
-- Anyone but an active house admin gets 42501.

create function public.admin_traders(
  p_trade text default null,
  p_county text default null,
  p_interest boolean default null,
  p_paying boolean default null,
  p_sort text default 'last_active',
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  trader_id uuid,
  business_name text,
  trades text[],
  trade_other text,
  counties text[],
  years_trading_band text,
  team_size_band text,
  business_type text,
  vat_registered boolean,
  insured boolean,
  registrations text,
  job_size_band text,
  website text,
  heard_from text,
  heard_from_other text,
  q3_work_interest boolean,
  q3_work_interest_at timestamptz,
  product_emails boolean,
  product_emails_at timestamptz,
  profile_complete boolean,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  referrer_host text,
  landing_path text,
  signed_up_at timestamptz,
  last_active_at timestamptz,
  estimates_sent integer,
  opened_pct integer,
  paying boolean,
  topups integer,
  job_kinds text[],
  usual_size_band text,
  contact_email text,
  contact_phone text,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.is_house_admin((select auth.uid())) then
    raise exception 'admins only' using errcode = '42501';
  end if;
  return query
  with traders as (
    select u.id, u.created_at, u.last_sign_in_at
    from auth.users u
    where not exists (select 1 from public.house_members h where h.user_id = u.id)
      and (exists (select 1 from public.businesses b where b.owner_id = u.id)
        or exists (select 1 from public.trader_profiles p where p.owner_id = u.id))
  ), activity as (
    select t.id,
      (select count(*) from public.estimates e where e.owner_id = t.id and e.current_version_id is not null)::integer as sent,
      (select count(*) from public.estimates e where e.owner_id = t.id and e.current_version_id is not null
         and exists (select 1 from public.share_links l where l.estimate_id = e.id and l.first_viewed_at is not null))::integer as opened,
      (select count(*) from public.credit_ledger c where c.owner_id = t.id and c.event_type = 'purchase')::integer as topups,
      greatest(t.last_sign_in_at,
        (select max(e.updated_at) from public.estimates e where e.owner_id = t.id),
        (select max(a.created_at) from public.ai_usage a where a.owner_id = t.id)) as last_active,
      coalesce((select array_agg(k.kind order by k.n desc, k.kind) from (
          select private.job_kind(e.draft ->> 'title') as kind, count(*) as n
          from public.estimates e where e.owner_id = t.id and e.current_version_id is not null
          group by 1 order by 2 desc, 1 limit 3) k), '{}') as kinds,
      private.size_band((select percentile_disc(0.5) within group (order by v.central_cents)
          from public.estimates e join public.estimate_versions v on v.id = e.current_version_id
          where e.owner_id = t.id)) as size
    from traders t
  ), rows as (
    select t.id, t.created_at, a.sent, a.opened, a.topups, a.last_active, a.kinds, a.size,
      p.trades, p.trade_other, p.counties, p.years_trading_band, p.team_size_band, p.business_type,
      p.vat_registered, p.insured, p.registrations, p.job_size_band, p.website, p.heard_from,
      p.heard_from_other, p.q3_work_interest, p.q3_work_interest_at, p.product_emails,
      p.product_emails_at, p.profile_complete,
      s.utm_source as s_utm_source, s.utm_medium as s_utm_medium,
      s.utm_campaign as s_utm_campaign, s.utm_content as s_utm_content,
      s.referrer_host as s_referrer_host, s.landing_path as s_landing_path,
      b.name as b_name, b.email as b_email, b.phone as b_phone
    from traders t
    join activity a on a.id = t.id
    left join public.trader_profiles p on p.owner_id = t.id
    left join public.signup_attribution s on s.owner_id = t.id
    left join public.businesses b on b.owner_id = t.id
    where (p_trade is null or p_trade = any (p.trades))
      and (p_county is null or p_county = any (p.counties))
      and (p_interest is null or coalesce(p.q3_work_interest, false) = p_interest)
      and (p_paying is null or (a.topups > 0) = p_paying)
  )
  select
    r.id, r.b_name, r.trades, r.trade_other, r.counties, r.years_trading_band, r.team_size_band,
    r.business_type, r.vat_registered, r.insured, r.registrations, r.job_size_band, r.website,
    r.heard_from, r.heard_from_other, coalesce(r.q3_work_interest, false), r.q3_work_interest_at,
    coalesce(r.product_emails, false), r.product_emails_at, coalesce(r.profile_complete, false),
    r.s_utm_source, r.s_utm_medium, r.s_utm_campaign, r.s_utm_content, r.s_referrer_host,
    r.s_landing_path, r.created_at, r.last_active, r.sent,
    case when r.sent > 0 then (100 * r.opened / r.sent) end,
    r.topups > 0, r.topups, r.kinds, r.size,
    case when coalesce(r.q3_work_interest, false) or coalesce(r.product_emails, false) then r.b_email end,
    case when coalesce(r.q3_work_interest, false) then r.b_phone end,
    count(*) over ()
  from rows r
  order by
    case when p_sort = 'estimates_sent' then r.sent end desc nulls last,
    r.last_active desc nulls last,
    r.id
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function private.trader_profiles_stamp(),
  private.record_house_check(uuid, boolean, text, text, text, boolean), private.is_house_admin(uuid),
  private.job_kind(text), private.size_band(bigint)
  from public, anon, authenticated;
revoke all on function public.admin_traders(text, text, boolean, boolean, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.admin_traders(text, text, boolean, boolean, text, integer, integer)
  to authenticated;
