-- App registrations, how Homing is known to a system when it signs people
-- in, in one table. Homing's own registrations with servers that take only
-- clients registered with them (spec §7) move here from
-- service_registrations as rows of origin homing, as they were, their sealed
-- secrets byte for byte: the vault binds each to its issuer and client,
-- which don't change. A person's own, of origin person, come later, and
-- until then none can be kept. Nobody reads the table: only the functions
-- below, from Homing itself, never while an assistant acts.

create table registrations (
  id uuid primary key default gen_random_uuid(),
  -- The system, as connections name it, such as service for Homing's own with MCP servers.
  provider text not null check (provider ~ '^[a-z][a-z0-9]{1,30}$'),
  -- Homing's own, for the whole instance, or a person's.
  origin text not null check (origin in ('homing', 'person')),
  person_id uuid references people (id) on delete cascade,
  -- Where the system registered it: for Homing's own, the issuer as its metadata names it.
  tenant text check (length(tenant) between 1 and 2000),
  client_id text not null check (length(client_id) between 1 and 1000),
  -- How Homing proves it's the client at the token endpoint, as the system registered it.
  auth_method text not null check (auth_method in ('none', 'client_secret_post', 'client_secret_basic')),
  client_secret bytea,
  secret_expires_at timestamptz,
  registered_at timestamptz not null default clock_timestamp(),
  -- When the system refused the client at its token endpoint as one it doesn't know, so no new sign-in uses it.
  forgotten_at timestamptz,
  check ((auth_method = 'none') = (client_secret is null)),
  check ((origin = 'person') = (person_id is not null)),
  check (origin = 'person' or tenant is not null),
  constraint registrations_homing_only check (origin = 'homing')
);

-- Homing's own: one row for each issuer and client.
create unique index registrations_of_homing on registrations (provider, tenant, client_id) where origin = 'homing';

alter table registrations enable row level security;

insert into registrations (provider, origin, tenant, client_id, auth_method, client_secret, secret_expires_at, registered_at, forgotten_at)
select 'service', 'homing', issuer, client_id, auth_method, client_secret, secret_expires_at, registered_at, forgotten_at
from service_registrations;

drop table service_registrations;

-- Homing's registration with an issuer as the client, or without one, its
-- newest there, or none.
create or replace function service_registration(issuer text, client text)
returns table (client_id text, auth_method text, client_secret bytea, secret_expires_at timestamptz, forgotten boolean)
language plpgsql security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if current_agent() is not null then
    raise exception 'only Homing itself uses its registrations' using errcode = 'insufficient_privilege';
  end if;
  return query
  select r.client_id, r.auth_method, r.client_secret, r.secret_expires_at, r.forgotten_at is not null
  from registrations r
  where r.provider = 'service' and r.origin = 'homing' and r.tenant = service_registration.issuer
    and (service_registration.client is null or r.client_id = service_registration.client)
  order by r.registered_at desc
  limit 1;
end
$$;

-- Keeps a registration Homing just made, as the newest with the issuer,
-- unless the newest there is no longer the one it replaces, or none, and
-- gives the client of the newest: someone else's made meanwhile wins, so
-- everyone signing in uses one.
create or replace function keep_service_registration(issuer text, client_id text, auth_method text, client_secret bytea, secret_expires_at timestamptz, replacing text)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  newest text;
begin
  if current_agent() is not null then
    raise exception 'only Homing itself keeps its registrations' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time for each issuer, so the second of two at once sees the first.
  perform pg_advisory_xact_lock(hashtextextended('homing.service_registrations ' || keep_service_registration.issuer, 0));
  select r.client_id into newest from registrations r
  where r.provider = 'service' and r.origin = 'homing' and r.tenant = keep_service_registration.issuer
  order by r.registered_at desc limit 1;
  if newest is distinct from keep_service_registration.replacing then
    return newest;
  end if;
  insert into registrations (provider, origin, tenant, client_id, auth_method, client_secret, secret_expires_at)
  values ('service', 'homing', keep_service_registration.issuer, keep_service_registration.client_id, keep_service_registration.auth_method,
          keep_service_registration.client_secret, keep_service_registration.secret_expires_at)
  -- A server that registers Homing again as the same client.
  on conflict (provider, tenant, client_id) where origin = 'homing' do update
  set auth_method = excluded.auth_method, client_secret = excluded.client_secret, secret_expires_at = excluded.secret_expires_at,
      registered_at = clock_timestamp(), forgotten_at = null;
  return keep_service_registration.client_id;
end
$$;

-- The server refused the client as one it doesn't know: no new sign-in
-- uses it, so the next one there registers again, while connections made
-- with it keep it until the server refuses them too. Whether it wasn't
-- forgotten yet.
create or replace function forget_service_registration(issuer text, client_id text) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if current_agent() is not null then
    raise exception 'only Homing itself forgets its registrations' using errcode = 'insufficient_privilege';
  end if;
  update registrations r set forgotten_at = now()
  where r.provider = 'service' and r.origin = 'homing' and r.tenant = forget_service_registration.issuer
    and r.client_id = forget_service_registration.client_id and r.forgotten_at is null;
  return found;
end
$$;
