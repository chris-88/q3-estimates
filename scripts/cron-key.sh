#!/usr/bin/env bash
# Stores the stack's anon key in Vault as `q3e_functions_key`, so the pg_cron job q3e-cleanup can
# call the cleanup edge function (the functions router needs a JWT on every call). Run once per
# database, and again if the anon key changes. The key goes from pass to psql on stdin (never on
# a command line, never printed). Idempotent.
#
#   scripts/cron-key.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DB_URL="${DATABASE_URL:-$(pass show env/q3-estimates/DATABASE_URL)}"
ANON="$(pass show infra/q3-estimates/ANON_KEY)"

{
  printf '\\set key %s\n' "$ANON"
  cat <<'SQL'
select vault.update_secret(id, :'key') from vault.secrets where name = 'q3e_functions_key';
select vault.create_secret(:'key', 'q3e_functions_key',
  'Anon key: lets pg_cron call the q3-estimates functions')
where not exists (select 1 from vault.secrets where name = 'q3e_functions_key');
SQL
} | psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -o /dev/null
echo "q3e_functions_key stored in Vault"
