-- Checkout for the founding pack and crediting from verified Stripe webhooks.
--
-- The product is fixed here, never taken from a client: €10.00 paid buys €10 of credit, and the
-- first paid order on an account adds a €10 bonus, once per account ever (ledger key
-- `bonus:<owner>`). A paid Checkout Session credits its purchase once (key
-- `purchase:<session>`), however many events or retries arrive for it; each Stripe event id is
-- processed once (stripe_events). Unpaid, expired or failed sessions credit nothing. The amount
-- and currency Stripe reports must equal the order's, or nothing is credited.

create table public.stripe_events (
  event_id text primary key check (char_length(event_id) between 1 and 255),
  event_type text not null,
  owner_id uuid null references auth.users (id) on delete set null,
  order_id uuid null references public.orders (id),
  outcome text not null,
  received_at timestamptz not null default now()
);

revoke all on table public.stripe_events from public, anon, authenticated;
alter table public.stripe_events enable row level security;
-- No policies: only the functions (as postgres) read or write it.

create function private.founding_pack()
returns table (price_cents integer, credit_micros bigint, bonus_micros bigint)
language sql
immutable
set search_path = ''
as $$
  select 1000, 10000000::bigint, 10000000::bigint
$$;

-- A new order for the founding pack, or rate_limited (10 checkout attempts an hour).
create function private.create_order(p_owner uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('orders:' || p_owner::text, 0));
  if (select count(*) from public.orders
      where owner_id = p_owner and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('outcome', 'rate_limited');
  end if;
  insert into public.orders (owner_id, product, price_cents, credit_micros)
  select p_owner, 'founding_pack', p.price_cents, p.credit_micros from private.founding_pack() p
  returning id into v_id;
  return jsonb_build_object('outcome', 'created', 'order_id', v_id,
    'price_cents', (select price_cents from private.founding_pack()));
end;
$$;

create function private.attach_checkout_session(p_order uuid, p_session text, p_livemode boolean)
returns void
language sql
set search_path = ''
as $$
  update public.orders
    set stripe_session_id = p_session, livemode = p_livemode, status = 'open', updated_at = now()
    where id = p_order and stripe_session_id is null
$$;

-- One verified Stripe event. Returns { outcome } where outcome is one of: duplicate,
-- unknown_session, credited, already_credited, not_paid, amount_mismatch, expired, failed,
-- ignored.
create function private.credit_checkout(
  p_event_id text,
  p_event_type text,
  p_session_id text,
  p_payment_status text,
  p_amount_total bigint,
  p_currency text,
  p_livemode boolean
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_order public.orders;
  v_owner uuid;
  v_outcome text;
  v_bonus boolean := false;
begin
  -- Each event once. A concurrent delivery of the same event waits here, then sees it.
  insert into public.stripe_events (event_id, event_type, outcome)
  values (p_event_id, p_event_type, 'processing')
  on conflict (event_id) do nothing;
  if not found then
    return jsonb_build_object('outcome', 'duplicate');
  end if;

  select owner_id into v_owner from public.orders where stripe_session_id = p_session_id;
  if v_owner is null then
    v_outcome := 'unknown_session';
  else
    perform private.lock_ledger(v_owner);
    select * into v_order from public.orders where stripe_session_id = p_session_id for update;

    if p_event_type in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') then
      if p_payment_status not in ('paid', 'no_payment_required')
        and p_event_type = 'checkout.session.completed' then
        v_outcome := 'not_paid';  -- an async method: wait for async_payment_succeeded
      elsif p_amount_total is distinct from v_order.price_cents or lower(p_currency) <> v_order.currency then
        v_outcome := 'amount_mismatch';
      elsif private.ledger_append(v_order.owner_id, 'purchase', v_order.credit_micros,
          'purchase:' || p_session_id, v_order.id, null, null, 'founding pack') then
        v_bonus := private.ledger_append(v_order.owner_id, 'bonus',
          (select bonus_micros from private.founding_pack()), 'bonus:' || v_order.owner_id,
          null, null, null, 'founding bonus, once per account');
        update public.orders set status = 'paid', paid_at = now(), livemode = p_livemode, updated_at = now()
          where id = v_order.id;
        v_outcome := 'credited';
      else
        v_outcome := 'already_credited';
      end if;
    elsif p_event_type = 'checkout.session.expired' then
      update public.orders set status = 'expired', updated_at = now()
        where id = v_order.id and status <> 'paid';
      v_outcome := 'expired';
    elsif p_event_type = 'checkout.session.async_payment_failed' then
      update public.orders set status = 'failed', updated_at = now()
        where id = v_order.id and status <> 'paid';
      v_outcome := 'failed';
    else
      v_outcome := 'ignored';
    end if;
  end if;

  update public.stripe_events
    set outcome = v_outcome, owner_id = v_order.owner_id, order_id = v_order.id
    where event_id = p_event_id;
  return jsonb_build_object('outcome', v_outcome, 'bonus', v_bonus);
end;
$$;

revoke all on function private.founding_pack(), private.create_order(uuid),
  private.attach_checkout_session(uuid, text, boolean),
  private.credit_checkout(text, text, text, text, bigint, text, boolean)
  from public, anon, authenticated;
