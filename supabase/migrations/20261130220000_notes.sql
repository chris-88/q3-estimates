-- Gaps from the app builder: the trader's raw notes (dictated or typed) and the figures the AI
-- pass read, kept on the estimate so another device shows them. Both are owner-only (RLS as for
-- the rest of the row) and never part of the public snapshot, which is built from named fields.

alter table public.estimates
  add column notes text null check (notes is null or char_length(notes) <= 20000),
  -- SuggestedFigures (src/lib/estimate/extraction.ts): cents and days the notes stated, for the
  -- trader to confirm. Written by process; the app may clear or replace it.
  add column suggested_figures jsonb null check (
    suggested_figures is null
    or (jsonb_typeof(suggested_figures) = 'object' and pg_column_size(suggested_figures) <= 2048)
  );

grant insert (notes, suggested_figures), update (notes, suggested_figures)
  on table public.estimates to authenticated;

-- Replaces the tariff version: the same, plus copying the figures onto the estimate.
create or replace function private.complete_ai_operation(p_operation uuid, p_usage jsonb, p_result jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_tariff public.tariffs := private.active_tariff();
  v_charge bigint;
  v_estimate uuid;
begin
  v_charge := private.operation_charge(v_tariff, p_usage);
  update public.ai_usage set
    status = 'succeeded',
    transcribe_provider = p_usage ->> 'transcribe_provider',
    transcribe_model = p_usage ->> 'transcribe_model',
    audio_seconds = (p_usage ->> 'audio_seconds')::numeric,
    extract_provider = p_usage ->> 'extract_provider',
    extract_model = p_usage ->> 'extract_model',
    input_tokens = (p_usage ->> 'input_tokens')::integer,
    output_tokens = (p_usage ->> 'output_tokens')::integer,
    tariff_version = v_tariff.version,
    actual_cost_micros = round(private.usage_amount(v_tariff, p_usage, 'cost'))::bigint,
    billable_micros = v_charge,
    charge_state = case when free then 'free' when v_charge > 0 then 'unbilled' else 'none' end,
    result = p_result,
    completed_at = now()
  where operation_id = p_operation and status = 'pending'
  returning estimate_id into v_estimate;

  if v_estimate is not null and jsonb_typeof(p_result -> 'figures') = 'object' then
    update public.estimates set suggested_figures = p_result -> 'figures' where id = v_estimate;
  end if;
end;
$$;

revoke all on function private.complete_ai_operation(uuid, jsonb, jsonb) from public, anon, authenticated;
