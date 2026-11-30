-- The booking system's bridge refuses some events for good (404: no longer staff, unknown
-- enquiry, `viewed` before any `sent` after 50 tries; 400: a range it rejects). Such a row keeps
-- its error and is never retried. Everything else is still retried with back-off.

create function private.outbox_give_up(p_id bigint, p_error text)
returns void
language sql
set search_path = ''
as $$
  update private.bridge_outbox
    set attempts = 50, last_error = left('gave up: ' || p_error, 200)
    where id = p_id
$$;

revoke all on function private.outbox_give_up(bigint, text) from public, anon, authenticated;
