-- A version's stored ends are the customer's rounded range (round 10), and its central price is
-- the exact total (with VAT where "VAT included" adds it, round 11). A narrow or 0% range can
-- round both ends past the central price (0% at 4,540.00 reads 4,550 - 4,550), which the old
-- check refused. Keep what still holds: the high end is never below the low end.
alter table public.estimate_versions drop constraint estimate_versions_check;
alter table public.estimate_versions
  add constraint estimate_versions_range_check check (upper_cents >= lower_cents);
