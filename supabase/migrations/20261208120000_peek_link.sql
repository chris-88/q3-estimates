-- Link previews (round 12): the `link` function shows the sender's name and picture for a shared
-- link. It must never write: resolve_link marks an expired link expired (and so releases its
-- hold), and record_view records delivery. peek_link answers the same as resolve_link without
-- either: a revoked or expired link (or an unknown token) is null, and nothing is changed.
create function private.peek_link(p_token_hash text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'link_id', l.id,
    'snapshot', v.snapshot,
    'logo_path', v.logo_path
  )
  from public.share_links l
  join public.estimate_versions v on v.id = l.version_id
  where l.token_hash = p_token_hash
    and l.revoked_at is null
    and l.expires_at > now();
$$;

revoke all on function private.peek_link(text) from public, anon, authenticated;
