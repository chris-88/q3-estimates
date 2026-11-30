#!/usr/bin/env bash
# Runs every supabase/tests/*.sql (and *.sh) against the self-hosted q3-estimates database. Each file works
# inside a transaction it rolls back, so nothing survives. Fails on the first broken expectation.
#
#   scripts/db-test.sh            # uses pass env/q3-estimates/DATABASE_URL
#   DATABASE_URL=... scripts/db-test.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DB_URL="${DATABASE_URL:-$(pass show env/q3-estimates/DATABASE_URL)}"

shopt -s nullglob
for file in supabase/tests/*.sql; do
  echo "test   $(basename "$file")"
  psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -o /dev/null -f "$file"
done
# Concurrency checks: two real sessions racing (they commit a fixture and delete it on exit).
for file in supabase/tests/*.sh; do
  echo "test   $(basename "$file")"
  DATABASE_URL="$DB_URL" "$file"
done
echo "database checks passed"
