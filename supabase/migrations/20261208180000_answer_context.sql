-- Round 13d (UX review 7, section 4 and mock 9): two read-only lookups for the customer page.
-- Neither writes, holds, settles or releases anything.

-- The most recent answer given on an earlier version of the same estimate, for a live link: the
-- revised page says "You asked for a quote on the earlier version on 8 Dec." Answer and time only.
create function private.earlier_response(p_link_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('answer', r.answer, 'answered_at', r.answered_at)
  from public.share_links l
  join public.estimate_responses r on r.estimate_id = l.estimate_id and r.version_id <> l.version_id
  where l.id = p_link_id
  order by r.answered_at desc
  limit 1
$$;

-- A dead link (withdrawn, expired or no longer the estimate's version) that holds an answer: the
-- answer, when, and the sender's name and contact from the sent snapshot (the house identity for
-- a house estimate). Null for a live link, an unanswered dead link and an unknown token, so those
-- read exactly as before. No price, scope, message or logo.
create function private.answered_dead_link(p_token_hash text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'answer', r.answer,
    'answered_at', r.answered_at,
    'business', jsonb_build_object(
      'name', v.snapshot -> 'business' ->> 'name',
      'phone', v.snapshot -> 'business' ->> 'phone',
      'email', v.snapshot -> 'business' ->> 'email'
    )
  )
  from public.share_links l
  join public.estimate_responses r on r.link_id = l.id
  join public.estimate_versions v on v.id = l.version_id
  join public.estimates e on e.id = l.estimate_id
  where l.token_hash = p_token_hash
    and (l.revoked_at is not null or l.expires_at <= now() or e.current_version_id is distinct from l.version_id)
$$;

revoke all on function private.earlier_response(uuid), private.answered_dead_link(text)
  from public, anon, authenticated;
