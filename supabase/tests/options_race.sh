#!/usr/bin/env bash
# Concurrent choices on one options link (round 15): three sessions choose at once (two the
# middle, one the top). Exactly one choice is stored and exactly one quote is created. Commits a
# fixture (one @example.com trader) and deletes all of it on exit.
set -euo pipefail
cd "$(dirname "$0")/../.."

DB_URL="${DATABASE_URL:-$(pass show env/q3-estimates/DATABASE_URL)}"
PSQL=(psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1)
OWNER="$(cat /proc/sys/kernel/random/uuid)"
JOB="$(cat /proc/sys/kernel/random/uuid)"
fail=0

cleanup() {
  "${PSQL[@]}" >/dev/null <<SQL || echo "cleanup failed for $OWNER"
begin;
set local q3e.allow_version_delete = 'on';
delete from public.estimate_responses where owner_id = '$OWNER';
delete from public.quote_versions where owner_id = '$OWNER';
delete from private.quote_counters where owner_id = '$OWNER';
delete from public.share_links where owner_id = '$OWNER';
delete from public.estimate_version_options where owner_id = '$OWNER';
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
values ('$OWNER', 'options-race-$OWNER@example.com', 'authenticated', 'authenticated');
insert into public.estimates (id, owner_id) values ('$JOB', '$OWNER');
select private.publish_estimate_with_options('$OWNER', '$JOB', gen_random_uuid(),
  encode(sha256('options-race-$JOB'::bytea), 'hex'), 'margin-v1', '{}', '{}', 420000, 421369, 465000,
  '{"jobTitle": "Race", "taxLabel": "No VAT"}', null, 'share',
  '{"items": [{"key": "basic", "name": "A", "summary": "a", "points": [], "priceCents": 420000},
              {"key": "middle", "name": "B", "summary": "b", "points": [], "priceCents": 440000},
              {"key": "top", "name": "C", "summary": "c", "points": [], "priceCents": 465000}]}');
select private.record_view(encode(sha256('options-race-$JOB'::bytea), 'hex'));
SQL

choose() {
  "${PSQL[@]}" -c "begin" -c "select private.choose_option(encode(sha256('options-race-$JOB'::bytea), 'hex'), '$1', null,
    encode(sha256('options-race-q-$2'::bytea), 'hex'), jsonb_build_object('priceCents', $3),
    (now() at time zone 'Europe/Dublin')::date + 30) ->> 'outcome'" \
    -c "select pg_sleep(0.5)" -c "commit" | grep -v '^$' | head -1
}

out="$(mktemp -d)"
choose middle 1 440000 >"$out/1" &
choose middle 2 440000 >"$out/2" &
choose top 3 465000 >"$out/3" &
wait
outcomes="$(sort "$out/1" "$out/2" "$out/3" | tr '\n' ' ')"
rm -rf "$out"
case "$outcomes" in
  "chose chose conflict " | "chose conflict conflict ") check "three concurrent choices: one wins" "ok" "ok" ;;
  *) check "three concurrent choices: one wins" "$outcomes" "chose chose conflict | chose conflict conflict" ;;
esac
check "one answer stored" \
  "$("${PSQL[@]}" -c "select count(*) from public.estimate_responses where owner_id = '$OWNER'")" "1"
check "one quote created" \
  "$("${PSQL[@]}" -c "select count(*) from public.quote_versions where owner_id = '$OWNER'")" "1"
check "numbered once" \
  "$("${PSQL[@]}" -c "select last_number from private.quote_counters where owner_id = '$OWNER'")" "1"

exit "$fail"
