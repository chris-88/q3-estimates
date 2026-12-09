-- A chosen quote's link lifetime (round 17; Chris, 2026-12-09, vault
-- q3-estimates-three-options-brief v1.4.0, "Ruled by Chris"): once a customer has chosen an
-- option, the quote stays readable, read-only, until 30 days after the quote's good-until date,
-- including through the estimate link it was chosen on.
--
-- Before this, an estimate link expired 30 days after sending (share_links.expires_at default)
-- while the chosen quote was good for 30 days from the choice, and the customer can only reach
-- that quote through the estimate link (its own token is given to nobody): a choice on day 25 left
-- the quote unreachable from day 30.
--
-- The rule lives in one function, chosen_quote_read_until. When a choice creates the quote, the
-- estimate link's expires_at moves out to the end of that day (Dublin), so every read of the link
-- (the landing, the view, the quote by estimate token, the preview) works as for a live link. The
-- link already holds its final answer, so no new answer can be given on it. Nothing else about
-- expiry changes: an unanswered link still expires 30 days after sending.

create function private.chosen_quote_read_until(p_valid_until date)
returns date
language sql
immutable
set search_path = ''
as $$ select p_valid_until + 30 $$;

-- The end of that day in Dublin, as a timestamp.
create function private.chosen_link_expires_at(p_valid_until date)
returns timestamptz
language sql
stable
set search_path = ''
as $$ select ((private.chosen_quote_read_until(p_valid_until) + 1)::timestamp at time zone 'Europe/Dublin') $$;

create function private.on_option_chosen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.answer = 'chose' and new.quote_version_id is not null then
    update public.share_links l
      set expires_at = greatest(l.expires_at, private.chosen_link_expires_at(q.valid_until))
      from public.quote_versions q
      where l.id = new.link_id and q.id = new.quote_version_id;
  end if;
  return null;
end;
$$;

create trigger estimate_responses_chosen_link
  after insert on public.estimate_responses
  for each row execute function private.on_option_chosen();

-- Links chosen on before this: the same, once.
update public.share_links l
  set expires_at = greatest(l.expires_at, private.chosen_link_expires_at(q.valid_until))
  from public.estimate_responses r
  join public.quote_versions q on q.id = r.quote_version_id
  where r.link_id = l.id and r.answer = 'chose' and l.revoked_at is null;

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
    'response', case when v_response.id is null then null else jsonb_build_object(
      'answer', v_response.answer, 'message', v_response.message,
      'answered_at', v_response.answered_at) end
  );
end;
$$;

revoke all on function private.chosen_quote_read_until(date), private.chosen_link_expires_at(date),
  private.on_option_chosen() from public, anon, authenticated;
