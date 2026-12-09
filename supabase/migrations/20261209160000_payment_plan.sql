-- The payment plan (round 17; Chris, 2026-12-09, vault q3-estimates-three-options-brief v1.5.0,
-- "Payment plan on the quote"). The tradesman may give the job's length in weeks; each option then
-- carries its plan (src/lib/pricing/options.ts paymentPlan, rule
-- deposit-halfway-hold5-over-4-weeks-v1): over 4 weeks the deposit, a halfway payment and the
-- completion payment (5% of the price held back to the end); otherwise the deposit and the balance.
-- The plan is stored with the version's options (items[].plan, beside the deposit rule, with
-- jobWeeks) and copied to the automatic quote. Versions and quotes from before have none.
-- Hand-sent quotes and Q3's own estimates are unchanged.

alter table public.quote_versions
  add column payment_plan jsonb null check (payment_plan is null or jsonb_typeof(payment_plan) = 'object'),
  add constraint quote_versions_plan_origin check (payment_plan is null or origin = 'customer_choice');

-- The automatic quote takes the chosen option's stored plan (choose_option inserts the row).
create function private.quote_plan_from_option()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.origin = 'customer_choice' and new.payment_plan is null then
    select private.option_item(o.options, new.option ->> 'key') -> 'plan'
      into new.payment_plan
    from public.estimate_version_options o
    where o.version_id = new.estimate_version_id;
    if jsonb_typeof(new.payment_plan) is distinct from 'object' then
      new.payment_plan := null;
    end if;
  end if;
  return new;
end;
$$;

create trigger quote_versions_plan
  before insert on public.quote_versions
  for each row execute function private.quote_plan_from_option();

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
  -- A quote the customer chose (round 16c ruling): read-only and readable, price and all, until
  -- 30 days after its good-until date; any other quote expires on its good-until date as before.
  v_expired := v_version.valid_until < private.dublin_today()
    and not (v_version.origin = 'customer_choice' and v_response.answer = 'accepted'
             and private.dublin_today() <= private.chosen_quote_read_until(v_version.valid_until));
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
    'payment_plan', v_version.payment_plan,
    'response', case when v_response.id is null then null else jsonb_build_object(
      'answer', v_response.answer, 'message', v_response.message,
      'answered_at', v_response.answered_at) end
  );
end;
$$;

revoke all on function private.quote_plan_from_option() from public, anon, authenticated;
