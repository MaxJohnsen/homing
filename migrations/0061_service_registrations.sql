-- Homing's registration with an authorization server that takes only
-- clients registered with it (RFC 7591), where it lets Homing register
-- itself (spec §7). One for each issuer, for the whole instance, reused
-- for everyone who connects a service there. A client secret, where the
-- server insists on one, is sealed by Homing before it gets here, bound to
-- the issuer and the client. Nobody reads the table: only the functions
-- below, from Homing itself, never while an assistant acts.

create table service_registrations (
  issuer text primary key check (length(issuer) between 1 and 2000),
  client_id text not null check (length(client_id) between 1 and 1000),
  -- How Homing proves it's the client at the token endpoint, as the server registered it.
  auth_method text not null check (auth_method in ('none', 'client_secret_post', 'client_secret_basic')),
  client_secret bytea,
  secret_expires_at timestamptz,
  registered_at timestamptz not null default now(),
  -- When the server answered that it didn't know the client any more, so the next sign-in registers again.
  forgotten_at timestamptz,
  check ((auth_method = 'none') = (client_secret is null))
);

alter table service_registrations enable row level security;

-- Homing's registration with an issuer, or none.
create function service_registration(issuer text)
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
  from service_registrations r where r.issuer = service_registration.issuer;
end
$$;

-- Keeps a registration Homing just made, in place of the one it replaces,
-- or none, and gives the client of the one kept: someone else's made
-- meanwhile wins, so everyone uses one.
create function keep_service_registration(issuer text, client_id text, auth_method text, client_secret bytea, secret_expires_at timestamptz, replacing text)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  kept text;
begin
  if current_agent() is not null then
    raise exception 'only Homing itself keeps its registrations' using errcode = 'insufficient_privilege';
  end if;
  insert into service_registrations as r (issuer, client_id, auth_method, client_secret, secret_expires_at)
  values (keep_service_registration.issuer, keep_service_registration.client_id, keep_service_registration.auth_method,
          keep_service_registration.client_secret, keep_service_registration.secret_expires_at)
  on conflict on constraint service_registrations_pkey do update
  set client_id = excluded.client_id, auth_method = excluded.auth_method, client_secret = excluded.client_secret,
      secret_expires_at = excluded.secret_expires_at, registered_at = now(), forgotten_at = null
  where r.client_id = keep_service_registration.replacing;
  select r.client_id into kept from service_registrations r where r.issuer = keep_service_registration.issuer;
  return kept;
end
$$;

-- The server answered that it doesn't know the client: the next sign-in
-- there registers again. Whether it was the client kept, not yet forgotten.
create function forget_service_registration(issuer text, client_id text) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if current_agent() is not null then
    raise exception 'only Homing itself forgets its registrations' using errcode = 'insufficient_privilege';
  end if;
  update service_registrations r set forgotten_at = now()
  where r.issuer = forget_service_registration.issuer and r.client_id = forget_service_registration.client_id and r.forgotten_at is null;
  return found;
end
$$;

revoke execute on function service_registration, keep_service_registration, forget_service_registration from public;
grant execute on function service_registration, keep_service_registration, forget_service_registration to homing_app;
