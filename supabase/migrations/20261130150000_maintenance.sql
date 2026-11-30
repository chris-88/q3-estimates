-- Scheduled maintenance with pg_cron (preloaded on the stack's database).
--
--   q3e-maintenance  every 10 minutes, SQL only: marks estimates whose live link passed its 30
--                    days as expired (and, from the ledger migration on, releases their
--                    reservations), and clears rate-limit rows older than a day.
--   q3e-cleanup      every 30 minutes: asks the `cleanup` edge function (over pg_net, inside the
--                    stack) to delete audio that is due. Storage files can only be deleted
--                    through the Storage API, so this cannot be pure SQL. The call needs a JWT
--                    for the functions router: the anon key, stored once in Vault as
--                    `q3e_functions_key` by scripts/cron-key.sh. Until then the job does nothing.
--                    The function also checks `q3e_cron_secret`, generated here and never leaving
--                    the database, and refuses anything that came through the public gateway.

create extension if not exists pg_cron;

select vault.create_secret(
  encode(extensions.gen_random_bytes(32), 'hex'),
  'q3e_cron_secret',
  'Authenticates pg_cron calls to the q3-estimates cleanup function'
)
where not exists (select 1 from vault.secrets where name = 'q3e_cron_secret');

-- Live links past their expiry, never viewed: the estimate shows as expired. Returns how many.
create function private.expire_links()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  with due as (
    select l.estimate_id, l.version_id
    from public.share_links l
    where l.revoked_at is null and l.first_viewed_at is null and l.expires_at <= now()
  )
  update public.estimates e
    set state = private.next_state(e.state, 'expire')
    from due
    where e.id = due.estimate_id and e.current_version_id = due.version_id
      and e.state in ('published', 'reserved', 'shared');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function private.run_maintenance()
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_expired integer;
  v_hits integer;
begin
  v_expired := private.expire_links();
  delete from private.rate_limit_hits where created_at < now() - interval '1 day';
  get diagnostics v_hits = row_count;
  return jsonb_build_object('expired', v_expired, 'rate_limit_rows_cleared', v_hits);
end;
$$;

-- The cron secret, for the cleanup function to compare against (it connects as postgres).
create function private.cron_secret()
returns text
language sql
stable
set search_path = ''
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'q3e_cron_secret'
$$;

create function private.request_cleanup()
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_key text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'q3e_functions_key';
  if v_key is null then
    return null;
  end if;
  return net.http_post(
    url := 'http://functions:9000/cleanup',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_key,
      'Content-Type', 'application/json',
      'x-q3e-cron', private.cron_secret()
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function private.expire_links(), private.run_maintenance(), private.cron_secret(),
  private.request_cleanup() from public, anon, authenticated;

select cron.schedule('q3e-maintenance', '*/10 * * * *', 'select private.run_maintenance()');
select cron.schedule('q3e-cleanup', '*/30 * * * *', 'select private.request_cleanup()');
