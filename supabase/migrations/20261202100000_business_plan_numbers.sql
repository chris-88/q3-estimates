-- Two planning numbers on a trader's business, for the pricing screen's "Your year" (vault:
-- q3-estimates-setup-and-settings-brief, "Third attempt"): days worked a month and weeks off a
-- year. Planning only: never used in a price, never on a public or customer path (the snapshot
-- is an allowlist), not in the admin tradesmen list. Owner-writable like the other pricing
-- defaults (the table-level grants and RLS on businesses already cover new columns).

alter table public.businesses
  add column plan_days_per_month smallint not null default 20
    check (plan_days_per_month between 1 and 31),
  add column plan_weeks_off smallint not null default 0
    check (plan_weeks_off between 0 and 51);
