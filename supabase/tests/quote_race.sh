#!/usr/bin/env bash
# Quote numbers under real concurrency (round 14): three sessions send the first quote on three
# jobs of one business at once; the numbers are 1, 2 and 3, each once. Commits a fixture (one
# @example.com trader with three free estimates) and deletes all of it on exit.
set -euo pipefail
cd "$(dirname "$0")/../.."

DB_URL="${DATABASE_URL:-$(pass show env/q3-estimates/DATABASE_URL)}"
PSQL=(psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1)
OWNER="$(cat /proc/sys/kernel/random/uuid)"
JOBS=("$(cat /proc/sys/kernel/random/uuid)" "$(cat /proc/sys/kernel/random/uuid)" "$(cat /proc/sys/kernel/random/uuid)")
fail=0

cleanup() {
  "${PSQL[@]}" >/dev/null <<SQL || echo "cleanup failed for $OWNER"
begin;
set local q3e.allow_version_delete = 'on';
delete from public.quote_versions where owner_id = '$OWNER';
delete from private.quote_counters where owner_id = '$OWNER';
delete from public.share_links where owner_id = '$OWNER';
update public.estimates set current_version_id = null where owner_id = '$OWNER';
delete from public.estimate_versions where owner_id = '$OWNER';
delete from public.estimates where owner_id = '$OWNER';
delete from public.usage_accounts where owner_id = '$OWNER';
delete from auth.users where id = '$OWNER';
commit;
SQL
}
trap cleanup EXIT

check() {
  if [[ "$2" == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', want '$3'"; fail=1; fi
}

"${PSQL[@]}" >/dev/null <<SQL
insert into auth.users (id, email, aud, role)
values ('$OWNER', 'quote-race-$OWNER@example.com', 'authenticated', 'authenticated');
insert into public.estimates (id, owner_id) values ('${JOBS[0]}', '$OWNER'), ('${JOBS[1]}', '$OWNER'), ('${JOBS[2]}', '$OWNER');
SQL
for job in "${JOBS[@]}"; do
  "${PSQL[@]}" -c "select private.publish_estimate('$OWNER', '$job', gen_random_uuid(),
    encode(sha256('quote-race-e-$job'::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1,
    '{\"jobTitle\": \"Race\", \"taxLabel\": \"No VAT\"}', null, 'share') ->> 'outcome'" >/dev/null
done

quote() {
  "${PSQL[@]}" -c "begin" -c "select private.publish_quote('$OWNER', '$1',
    (select current_version_id from public.estimates where id = '$1'), gen_random_uuid(),
    encode(sha256('quote-race-q-$1'::bytea), 'hex'), 100000, null, 'No VAT',
    (now() at time zone 'Europe/Dublin')::date + 30, null, '{}', null, 'share') ->> 'quote_number'" \
    -c "select pg_sleep(0.5)" -c "commit" | grep -v '^$' | head -1
}

out="$(mktemp -d)"
quote "${JOBS[0]}" >"$out/0" &
quote "${JOBS[1]}" >"$out/1" &
quote "${JOBS[2]}" >"$out/2" &
wait
numbers="$(sort -n "$out/0" "$out/1" "$out/2" | tr '\n' ' ')"
rm -rf "$out"
check "three concurrent first quotes get 1, 2 and 3" "$numbers" "1 2 3 "
check "the counter stands at 3" \
  "$("${PSQL[@]}" -c "select last_number from private.quote_counters where owner_id = '$OWNER'")" "3"

exit "$fail"
