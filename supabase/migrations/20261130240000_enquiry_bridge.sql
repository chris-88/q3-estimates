-- House estimates tied to an enquiry in the staff console, and the events that go back to it.
--
--   estimates.enquiry_ref   set only by an active house member, only at creation (no update
--                           grant). A staff estimate without one is allowed (walk-in, phone).
--   bridge_outbox           estimate_event rows for the booking system (`sent` on a new version,
--                           `viewed` on the first recorded view, `withdrawn` on revoke) and a
--                           `next_step` row (fetch the "Get my quote" link). Written in the same
--                           transaction as the action, by triggers or the revoke function, so the
--                           action never waits for or fails on the bridge. Delivered by the
--                           cleanup function (pg_cron every 5 minutes) and right after the action,
--                           with exponential back-off; idempotent on (estimate, version, kind).
--   version_next_steps      the customer's next step for a version, stored beside the immutable
--                           snapshot (the link comes from the bridge, possibly after publish) and
--                           returned by public-estimate-view. Only https://book.q3interiors.ie/.

alter table public.estimates add column enquiry_ref uuid null;
grant insert (enquiry_ref) on table public.estimates to authenticated;

create policy "only house members link an enquiry" on public.estimates
  as restrictive for insert to authenticated
  with check (enquiry_ref is null or public.is_house_member());

-- ---------------------------------------------------------------------------------------------
-- The outbox
-- ---------------------------------------------------------------------------------------------

create table private.bridge_outbox (
  id bigint generated always as identity primary key,
  estimate_id uuid not null references public.estimates (id) on delete cascade,
  version_id uuid not null references public.estimate_versions (id) on delete cascade,
  kind text not null check (kind in ('sent', 'viewed', 'withdrawn', 'next_step')),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  delivered_at timestamptz null,
  last_error text null,
  unique (estimate_id, version_id, kind)
);

create index bridge_outbox_due on private.bridge_outbox (next_attempt_at) where delivered_at is null;
revoke all on table private.bridge_outbox from public, anon, authenticated;
alter table private.bridge_outbox enable row level security;

create table private.version_next_steps (
  version_id uuid primary key references public.estimate_versions (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 60),
  url text not null check (url like 'https://book.q3interiors.ie/%' and char_length(url) <= 500),
  created_at timestamptz not null default now()
);
revoke all on table private.version_next_steps from public, anon, authenticated;
alter table private.version_next_steps enable row level security;

-- Queue one event for an enquiry-linked estimate (a no-op for any other). The payload is what
-- the bridge's estimate_event takes; staff email is the owner's verified sign-in email.
create function private.enqueue_bridge(p_estimate uuid, p_version uuid, p_kind text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v record;
begin
  select e.enquiry_ref, u.email, ver.version_number, ver.lower_cents, ver.upper_cents,
         ver.snapshot ->> 'taxLabel' as vat_label
    into v
  from public.estimates e
  join auth.users u on u.id = e.owner_id
  join public.estimate_versions ver on ver.id = p_version
  where e.id = p_estimate;
  if v.enquiry_ref is null then
    return;
  end if;
  insert into private.bridge_outbox (estimate_id, version_id, kind, payload)
  values (p_estimate, p_version, p_kind, jsonb_build_object(
    'enquiryId', v.enquiry_ref,
    'staffEmail', v.email,
    'kind', p_kind,
    'estimateId', p_estimate,
    'version', v.version_number,
    'rangeLowCents', v.lower_cents,
    'rangeHighCents', v.upper_cents,
    'vatLabel', v.vat_label,
    'statusUrl', 'https://est.q3interiors.ie/#/estimates/' || p_estimate,
    'at', now()
  ))
  on conflict (estimate_id, version_id, kind) do nothing;
end;
$$;

create function private.on_version_published()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform private.enqueue_bridge(new.estimate_id, new.id, 'sent');
  perform private.enqueue_bridge(new.estimate_id, new.id, 'next_step');
  return null;
end;
$$;

create trigger estimate_versions_bridge
  after insert on public.estimate_versions
  for each row execute function private.on_version_published();

create function private.on_link_viewed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.evidence_at is null and new.evidence_at is not null then
    perform private.enqueue_bridge(new.estimate_id, new.version_id, 'viewed');
  end if;
  return null;
end;
$$;

create trigger share_links_bridge
  after update of evidence_at on public.share_links
  for each row execute function private.on_link_viewed();

-- Replaces the reserve/settle version: the same, plus `withdrawn` for the current version when a
-- live link was revoked.
create or replace function private.revoke_estimate(p_owner uuid, p_estimate uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_state text;
  v_version uuid;
  v_count integer;
begin
  perform private.lock_ledger(p_owner);
  select state, current_version_id into v_state, v_version from public.estimates
  where id = p_estimate and owner_id = p_owner
  for update;
  if not found then
    return null;
  end if;
  update public.share_links set revoked_at = now()
  where estimate_id = p_estimate and revoked_at is null;
  get diagnostics v_count = row_count;
  perform private.release_reservation(r.id, 'revoked')
    from public.reservations r where r.estimate_id = p_estimate and r.status = 'reserved';
  update public.estimates
    set state = coalesce(private.next_state(v_state, 'revoke'), v_state)
    where id = p_estimate and v_state <> 'draft';
  if v_count > 0 and v_version is not null then
    perform private.enqueue_bridge(p_estimate, v_version, 'withdrawn');
  end if;
  return v_count;
end;
$$;

-- Lease due rows for delivery: each claimed row is pushed back before it is tried, so a crash
-- mid-delivery retries later and two deliverers never take the same row.
create function private.outbox_claim(p_limit integer, p_estimate uuid default null)
returns setof private.bridge_outbox
language sql
set search_path = ''
as $$
  update private.bridge_outbox o set
    attempts = o.attempts + 1,
    next_attempt_at = now() + make_interval(mins => least(power(2, o.attempts)::integer, 360))
  where o.id in (
    select id from private.bridge_outbox
    where delivered_at is null and next_attempt_at <= now() and attempts < 50
      and (p_estimate is null or estimate_id = p_estimate)
    order by id
    limit p_limit
    for update skip locked
  )
  returning o.*
$$;

create function private.outbox_delivered(p_id bigint)
returns void
language sql
set search_path = ''
as $$
  update private.bridge_outbox set delivered_at = now(), last_error = null where id = p_id
$$;

create function private.outbox_failed(p_id bigint, p_error text)
returns void
language sql
set search_path = ''
as $$
  update private.bridge_outbox set last_error = left(p_error, 200) where id = p_id
$$;

-- Store the customer's next step for a version (once) and close its outbox row.
create function private.set_next_step(p_version uuid, p_label text, p_url text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into private.version_next_steps (version_id, label, url)
  values (p_version, p_label, p_url)
  on conflict (version_id) do nothing;
  update private.bridge_outbox set delivered_at = now(), last_error = null
  where version_id = p_version and kind = 'next_step' and delivered_at is null;
end;
$$;

create function private.next_step_for_link(p_link uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('label', n.label, 'url', n.url)
  from public.share_links l
  join private.version_next_steps n on n.version_id = l.version_id
  where l.id = p_link
$$;

revoke all on function private.enqueue_bridge(uuid, uuid, text), private.on_version_published(),
  private.on_link_viewed(), private.revoke_estimate(uuid, uuid), private.outbox_claim(integer, uuid),
  private.outbox_delivered(bigint), private.outbox_failed(bigint, text),
  private.set_next_step(uuid, text, text), private.next_step_for_link(uuid)
  from public, anon, authenticated;

-- Deliver bridge events every 5 minutes (the cleanup tick also sweeps audio).
select cron.schedule('q3e-cleanup', '*/5 * * * *', 'select private.request_cleanup()');
