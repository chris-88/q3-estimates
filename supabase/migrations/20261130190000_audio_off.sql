-- No audio in the first release (owner's decision, 2026-11-30): traders dictate with the phone
-- keyboard into a text box. The audio code stays but is unreachable by default:
--   * the `process` function refuses audio unless Q3E_AUDIO_ENABLED=true (audio_not_available);
--   * the `audio` bucket accepts no uploads: the owner's insert policy is dropped. Turning audio
--     on later takes a migration that recreates "owner uploads their audio" (see
--     20261130140000_estimates.sql) as well as the environment switch;
--   * the placeholder tariff prices extraction tokens only.

drop policy if exists "owner uploads their audio" on storage.objects;

-- v0-placeholder has priced nothing yet (no ai_usage row carries a tariff version), so its audio
-- rate is set to zero in place rather than adding a version. Guarded: if anything has been
-- priced under it, this migration fails instead of rewriting history.
do $$
begin
  if exists (select 1 from public.ai_usage where tariff_version = 'v0-placeholder') then
    raise exception 'v0-placeholder has priced usage; add a new tariff version instead';
  end if;
end;
$$;

alter table public.tariffs disable trigger tariffs_frozen;
update public.tariffs set
  audio_micros_per_second = 0,
  cost_audio_micros_per_second = 0,
  basis = 'PLACEHOLDER, NOT APPROVED. Text only in this release (audio off, so audio seconds are '
    'not priced). Claude Haiku 5.5 list price on 2026-11-30, $0.10 per million input tokens and '
    '$0.50 per million output tokens, at 1 USD = 0.93 EUR. Charge = about 4x cost (EUR 0.40 and '
    'EUR 2.00 per million tokens), minimum EUR 0.01 per operation, to cover card fees, hosting, '
    'failed operations and unset VAT. Replace after a unit-cost test.'
where version = 'v0-placeholder';
alter table public.tariffs enable trigger tariffs_frozen;
