-- The credit ledger: append-only, one row per money event, in micro-euro (1 EUR = 1,000,000;
-- sub-cent usage aggregates exactly before anything is shown in cents). Balances are derived
-- from it, never stored.
--
--   balance   = purchase + bonus + adjustment - settle      (credit the trader owns)
--   reserved  = reserve - release - settle                  (held for sent, unviewed estimates)
--   available = balance - reserved                          (what new reservations may use)
--
-- Invariants, enforced on every insert: reserved >= 0 and available >= 0. Rows are never
-- updated or deleted (trigger, every role). Every row has a unique idempotency key, so a
-- retried purchase, bonus, reservation, release or settlement is recorded at most once.
--
-- Access model:
--   anon           nothing.
--   authenticated  select own rows of credit_ledger, orders, reservations and the
--                  credit_balances view. No writes.
--   functions      private.* (connected as postgres): ledger_append and the money operations
--                  in later migrations. Not executable by anon or authenticated.

-- ---------------------------------------------------------------------------------------------
-- Orders: one per checkout attempt. The price and credit are fixed server-side.
-- ---------------------------------------------------------------------------------------------

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  product text not null check (product in ('founding_pack')),
  price_cents integer not null check (price_cents > 0),
  currency text not null default 'eur' check (currency = 'eur'),
  credit_micros bigint not null check (credit_micros > 0),
  status text not null default 'created'
    check (status in ('created', 'open', 'paid', 'expired', 'failed')),
  stripe_session_id text null unique,
  stripe_payment_intent text null,
  livemode boolean null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz null
);

create index orders_owner_recent on public.orders (owner_id, created_at desc);

-- ---------------------------------------------------------------------------------------------
-- Reservations: usage held against the balance for one published version, until the
-- customer's view settles it or revocation/expiry releases it. One per version.
-- ---------------------------------------------------------------------------------------------

create table public.reservations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  version_id uuid not null unique references public.estimate_versions (id) on delete cascade,
  amount_micros bigint not null check (amount_micros > 0),
  status text not null default 'reserved' check (status in ('reserved', 'released', 'settled')),
  release_reason text null check (release_reason is null or release_reason in ('revoked', 'expired', 'superseded')),
  created_at timestamptz not null default now(),
  released_at timestamptz null,
  settled_at timestamptz null
);

create index reservations_estimate on public.reservations (estimate_id, created_at desc);

-- Which usage a reservation holds. A usage row is in at most one live (reserved or settled)
-- reservation at a time: ai_usage.charge_state and reservation_id (below) say which.
alter table public.ai_usage
  add column free boolean not null default false,
  add column charge_state text not null default 'none'
    check (charge_state in ('none', 'free', 'unbilled', 'reserved', 'settled')),
  add column reservation_id uuid null references public.reservations (id);

comment on column public.ai_usage.charge_state is
  'none: not billable (pending, failed, zero); free: within the free allowance; unbilled: billable, not yet held; reserved: held by reservation_id; settled: charged.';

-- ---------------------------------------------------------------------------------------------
-- The ledger
-- ---------------------------------------------------------------------------------------------

create table public.credit_ledger (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  event_type text not null
    check (event_type in ('purchase', 'bonus', 'reserve', 'release', 'settle', 'adjustment')),
  -- Positive for every event; an adjustment may be negative. The event type gives the effect.
  amount_micros bigint not null check (
    (event_type = 'adjustment' and amount_micros <> 0)
    or (event_type <> 'adjustment' and amount_micros > 0)
  ),
  order_id uuid null references public.orders (id),
  reservation_id uuid null references public.reservations (id),
  version_id uuid null references public.estimate_versions (id),
  note text null check (note is null or char_length(note) <= 200),
  idempotency_key text not null unique check (char_length(idempotency_key) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint ledger_reference check (
    (event_type in ('purchase') and order_id is not null)
    or (event_type in ('reserve', 'release', 'settle') and reservation_id is not null)
    or event_type in ('bonus', 'adjustment')
  )
);

create index credit_ledger_owner on public.credit_ledger (owner_id, id);

create function private.credit_ledger_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Account deletion (a privileged procedure, later) sets this for its own transaction only.
  if tg_op = 'DELETE' and current_setting('q3e.allow_ledger_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'the credit ledger is append-only' using errcode = '42501';
end;
$$;

create trigger credit_ledger_immutable
  before update or delete on public.credit_ledger
  for each row execute function private.credit_ledger_immutable();

create trigger credit_ledger_no_truncate
  before truncate on public.credit_ledger
  for each statement execute function private.credit_ledger_immutable();

-- ---------------------------------------------------------------------------------------------
-- Balances, derived
-- ---------------------------------------------------------------------------------------------

create function private.account_balance(p_owner uuid)
returns table (balance_micros bigint, reserved_micros bigint, available_micros bigint)
language sql
stable
set search_path = ''
as $$
  with t as (
    select
      coalesce(sum(case event_type
        when 'purchase' then amount_micros when 'bonus' then amount_micros
        when 'adjustment' then amount_micros when 'settle' then -amount_micros
        else 0 end), 0)::bigint as balance,
      coalesce(sum(case event_type
        when 'reserve' then amount_micros when 'release' then -amount_micros
        when 'settle' then -amount_micros
        else 0 end), 0)::bigint as reserved
    from public.credit_ledger where owner_id = p_owner
  )
  select balance, reserved, balance - reserved from t
$$;

-- What the app reads (RLS on the ledger limits it to the trader's own row).
create view public.credit_balances with (security_invoker = true) as
  select
    owner_id,
    sum(case event_type
      when 'purchase' then amount_micros when 'bonus' then amount_micros
      when 'adjustment' then amount_micros when 'settle' then -amount_micros
      else 0 end)::bigint as balance_micros,
    sum(case event_type
      when 'reserve' then amount_micros when 'release' then -amount_micros
      when 'settle' then -amount_micros
      else 0 end)::bigint as reserved_micros
  from public.credit_ledger
  group by owner_id;

-- No negative reserved or available balance, ever. Checked after each row, inside the writer's
-- transaction (writers hold the owner's advisory lock, so checks do not interleave).
create function private.credit_ledger_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v record;
begin
  select * into v from private.account_balance(new.owner_id);
  if v.reserved_micros < 0 or v.available_micros < 0 then
    raise exception 'ledger invariant: reserved % available %', v.reserved_micros, v.available_micros
      using errcode = '23514';
  end if;
  return null;
end;
$$;

create trigger credit_ledger_check
  after insert on public.credit_ledger
  for each row execute function private.credit_ledger_check();

-- The one writer. Takes the owner's lock, inserts unless the idempotency key exists, and says
-- whether it inserted. Every money operation goes through here.
create function private.ledger_append(
  p_owner uuid,
  p_event text,
  p_amount bigint,
  p_key text,
  p_order uuid default null,
  p_reservation uuid default null,
  p_version uuid default null,
  p_note text default null
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ledger:' || p_owner::text, 0));
  insert into public.credit_ledger
    (owner_id, event_type, amount_micros, idempotency_key, order_id, reservation_id, version_id, note)
  values (p_owner, p_event, p_amount, p_key, p_order, p_reservation, p_version, p_note)
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  return v_id is not null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges and RLS
-- ---------------------------------------------------------------------------------------------

revoke all on table public.orders, public.reservations, public.credit_ledger, public.credit_balances
  from public, anon, authenticated;
grant select on table public.orders, public.reservations, public.credit_ledger, public.credit_balances
  to authenticated;
grant select (free, charge_state, reservation_id) on table public.ai_usage to authenticated;

revoke all on function private.credit_ledger_immutable(), private.account_balance(uuid),
  private.credit_ledger_check(), private.ledger_append(uuid, text, bigint, text, uuid, uuid, uuid, text)
  from public, anon, authenticated;

alter table public.orders enable row level security;
alter table public.reservations enable row level security;
alter table public.credit_ledger enable row level security;

create policy "owner reads their orders" on public.orders
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "owner reads their reservations" on public.reservations
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "owner reads their ledger" on public.credit_ledger
  for select to authenticated using (owner_id = (select auth.uid()));
