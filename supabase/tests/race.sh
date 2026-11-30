#!/usr/bin/env bash
# Concurrency checks for the money paths, with two real database sessions racing. Unlike the
# .sql tests this commits a fixture (one @example.com trader) so both sessions can see it, and
# deletes all of it on exit.
#
#   1. Two publishes race for a balance that covers only one: exactly one holds, the other gets
#      insufficient_balance, and available never goes below zero.
#   2. Two "View estimate" taps race on one link: the hold settles exactly once.
#   3. The same Stripe event is credited by two sessions at once: purchase and bonus once.
set -euo pipefail
cd "$(dirname "$0")/../.."

DB_URL="${DATABASE_URL:-$(pass show env/q3-estimates/DATABASE_URL)}"
PSQL=(psql "$DB_URL" -X -q -At -v ON_ERROR_STOP=1)
OWNER="$(cat /proc/sys/kernel/random/uuid)"
A="$(cat /proc/sys/kernel/random/uuid)"
B="$(cat /proc/sys/kernel/random/uuid)"
fail=0

cleanup() {
  "${PSQL[@]}" >/dev/null <<SQL || echo "cleanup failed for $OWNER"
begin;
set local q3e.allow_version_delete = 'on';
set local q3e.allow_ledger_delete = 'on';
delete from public.share_links where owner_id = '$OWNER';
delete from public.credit_ledger where owner_id = '$OWNER';
update public.ai_usage set reservation_id = null where owner_id = '$OWNER';
delete from public.reservations where owner_id = '$OWNER';
delete from public.ai_usage where owner_id = '$OWNER';
update public.estimates set current_version_id = null where owner_id = '$OWNER';
delete from public.estimate_versions where owner_id = '$OWNER';
delete from public.estimates where owner_id = '$OWNER';
do \$do\$ begin
  if to_regclass('public.stripe_events') is not null then
    delete from public.stripe_events where owner_id = '$OWNER';
  end if;
end \$do\$;
delete from public.orders where owner_id = '$OWNER';
delete from public.usage_accounts where owner_id = '$OWNER';
delete from auth.users where id = '$OWNER';
commit;
SQL
}
trap cleanup EXIT

check() {
  if [[ "$2" == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', want '$3'"; fail=1; fi
}

# Fixture: €10 of credit, two estimates each with €6 of unbilled usage.
"${PSQL[@]}" >/dev/null <<SQL
insert into auth.users (id, email, aud, role)
values ('$OWNER', 'race-$OWNER@example.com', 'authenticated', 'authenticated');
insert into public.orders (id, owner_id, product, price_cents, credit_micros)
values ('$OWNER', '$OWNER', 'founding_pack', 1000, 10000000);
select private.ledger_append('$OWNER', 'purchase', 10000000, 'purchase:race:$OWNER', '$OWNER');
insert into public.estimates (id, owner_id) values ('$A', '$OWNER'), ('$B', '$OWNER');
insert into public.ai_usage (operation_id, owner_id, estimate_id, input_kind, status, free,
  billable_micros, charge_state, completed_at)
values (gen_random_uuid(), '$OWNER', '$A', 'text', 'succeeded', false, 6000000, 'unbilled', now() - interval '2 days'),
       (gen_random_uuid(), '$OWNER', '$B', 'text', 'succeeded', false, 6000000, 'unbilled', now() - interval '2 days');
SQL

publish() {
  "${PSQL[@]}" -c "begin" -c "select private.publish_estimate('$OWNER', '$1', gen_random_uuid(),
    encode(sha256('race-$1'::bytea), 'hex'), 'margin-v1', '{}', '{}', 1, 1, 1, '{}', null, 'share') ->> 'outcome'" \
    -c "select pg_sleep(0.5)" -c "commit" | grep -v '^$' | head -1
}

# 1. Publishes race.
out="$(mktemp -d)"
publish "$A" >"$out/a" &
publish "$B" >"$out/b" &
wait
outcomes="$(sort "$out/a" "$out/b" | tr '\n' ' ')"
rm -rf "$out"
check "two publishes, one balance" "$outcomes" "insufficient_balance published "
check "available stays non-negative" \
  "$("${PSQL[@]}" -c "select available_micros >= 0 and reserved_micros = 6000000 from private.account_balance('$OWNER')")" "t"

# 2. Views race on the published estimate's link.
WINNER="$("${PSQL[@]}" -c "select estimate_id from public.reservations where owner_id = '$OWNER' and status = 'reserved'")"
view() {
  "${PSQL[@]}" -c "begin" -c "select private.record_view(encode(sha256('race-$WINNER'::bytea), 'hex')) is not null" \
    -c "select pg_sleep(0.5)" -c "commit" >/dev/null
}
view &
view &
view &
wait
check "three concurrent views settle once" \
  "$("${PSQL[@]}" -c "select count(*) from public.credit_ledger where owner_id = '$OWNER' and event_type = 'settle'")" "1"
check "the view count saw all three" \
  "$("${PSQL[@]}" -c "select view_count from public.share_links where estimate_id = '$WINNER'")" "3"
check "balance after settlement" \
  "$("${PSQL[@]}" -c "select row(balance_micros, reserved_micros)::text from private.account_balance('$OWNER')")" "(4000000,0)"

# 3. One paid checkout session credited by two sessions at once (a webhook retry racing).
if "${PSQL[@]}" -c "select to_regprocedure('private.credit_checkout(text,text,text,text,bigint,text,boolean)') is not null" | grep -q t; then
  "${PSQL[@]}" -c "insert into public.orders (id, owner_id, product, price_cents, credit_micros, status, stripe_session_id)
    values (gen_random_uuid(), '$OWNER', 'founding_pack', 1000, 10000000, 'open', 'cs_race_$OWNER')" >/dev/null
  credit() {
    "${PSQL[@]}" -c "begin" -c "select private.credit_checkout('evt_race_$OWNER', 'checkout.session.completed',
      'cs_race_$OWNER', 'paid', 1000, 'eur', false)" -c "select pg_sleep(0.5)" -c "commit" >/dev/null
  }
  credit &
  credit &
  wait
  check "a raced webhook credits the purchase once" \
    "$("${PSQL[@]}" -c "select count(*) from public.credit_ledger where owner_id = '$OWNER' and event_type = 'purchase' and order_id is not null and idempotency_key like 'purchase:cs_race%'")" "1"
  check "and the bonus once" \
    "$("${PSQL[@]}" -c "select count(*) from public.credit_ledger where owner_id = '$OWNER' and event_type = 'bonus'")" "1"
fi

exit "$fail"
