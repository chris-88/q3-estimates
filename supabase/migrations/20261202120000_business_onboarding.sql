-- One-question-per-screen onboarding (vault: q3-ux-review-6-estimates-tool, "Data change"):
--   setup_done_at       when the trader finished onboarding; null while still in it. Existing
--                       businesses are backfilled to their created time so nobody is sent back.
--   default_price_mode  which pricing method new estimates start in; the same two values as
--                       estimates.price_mode ('detailed', 'single').
-- Both owner-writable like the other business columns (table-level grants and owner RLS). Not
-- public: the snapshot is an allowlist, and admin_traders lists its own columns.

alter table public.businesses
  add column setup_done_at timestamptz null,
  add column default_price_mode text not null default 'detailed'
    check (default_price_mode in ('detailed', 'single'));

update public.businesses set setup_done_at = coalesce(created_at, now()) where setup_done_at is null;
