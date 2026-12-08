-- Why an answer's email was not sent (round 13 follow-up): the SMTP code and the server's reply,
-- masked by the function (addresses cut to their domain, no SMTP setting, no body, no token), at
-- most 200 characters, kept beside email_claimed_at so one query shows it. Owner-readable like the
-- rest of the row; written only by the functions.
alter table public.estimate_responses
  add column email_error text null check (email_error is null or char_length(email_error) <= 300);

create function private.note_response_email_error(p_response_id uuid, p_error text)
returns void
language sql
set search_path = ''
as $$
  update public.estimate_responses set email_error = left(p_error, 300) where id = p_response_id
$$;

revoke all on function private.note_response_email_error(uuid, text) from public, anon, authenticated;
