-- Email me a copy (round 20; vault q3-estimates-three-options-brief v1.6.0). The customer may have
-- a quote emailed to an address he types, a few times per link. The address is used for the one
-- send and never stored: this table holds the link and the time only.

create table private.quote_email_sends (
  id bigint generated always as identity primary key,
  link_id uuid not null references public.quote_links (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index quote_email_sends_link on private.quote_email_sends (link_id);
revoke all on table private.quote_email_sends from public, anon, authenticated;
alter table private.quote_email_sends enable row level security;

-- Count one send for a link, under the link's lock: true while under p_limit, else false.
create function private.claim_quote_email(p_link_id uuid, p_limit integer)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.quote_links where id = p_link_id for update;
  if not found then
    return false;
  end if;
  if (select count(*) from private.quote_email_sends where link_id = p_link_id) >= p_limit then
    return false;
  end if;
  insert into private.quote_email_sends (link_id) values (p_link_id);
  return true;
end;
$$;

revoke all on function private.claim_quote_email(uuid, integer) from public, anon, authenticated;
