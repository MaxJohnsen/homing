-- Homing's registrations with an authorization server that takes only
-- clients registered with it (RFC 7591), where it lets Homing register
-- itself (spec §7). For the whole instance, by the issuer as its metadata
-- names it and the client the server registered: the newest is the one
-- everyone who signs in there uses, and connections made with an older
-- one keep it until the server refuses it. A client secret, where the
-- server insists on one, is sealed by Homing before it gets here, bound to
-- the issuer and the client. Nobody reads the table: only the functions
-- below, from Homing itself, never while an assistant acts.

create table service_registrations (
  issuer text not null check (length(issuer) between 1 and 2000),
  client_id text not null check (length(client_id) between 1 and 1000),
  -- How Homing proves it's the client at the token endpoint, as the server registered it.
  auth_method text not null check (auth_method in ('none', 'client_secret_post', 'client_secret_basic')),
  client_secret bytea,
  secret_expires_at timestamptz,
  registered_at timestamptz not null default clock_timestamp(),
  -- When the server refused the client at its token endpoint as one it doesn't know, so no new sign-in uses it.
  forgotten_at timestamptz,
  primary key (issuer, client_id),
  check ((auth_method = 'none') = (client_secret is null))
);

alter table service_registrations enable row level security;

-- Homing's registration with an issuer as the client, or without one, its
-- newest there, or none.
create function service_registration(issuer text, client text)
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
  from service_registrations r
  where r.issuer = service_registration.issuer and (service_registration.client is null or r.client_id = service_registration.client)
  order by r.registered_at desc
  limit 1;
end
$$;

-- Keeps a registration Homing just made, as the newest with the issuer,
-- unless the newest there is no longer the one it replaces, or none, and
-- gives the client of the newest: someone else's made meanwhile wins, so
-- everyone signing in uses one.
create function keep_service_registration(issuer text, client_id text, auth_method text, client_secret bytea, secret_expires_at timestamptz, replacing text)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  newest text;
begin
  if current_agent() is not null then
    raise exception 'only Homing itself keeps its registrations' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time for each issuer, so the second of two at once sees the first.
  perform pg_advisory_xact_lock(hashtextextended('homing.service_registrations ' || keep_service_registration.issuer, 0));
  select r.client_id into newest from service_registrations r
  where r.issuer = keep_service_registration.issuer order by r.registered_at desc limit 1;
  if newest is distinct from keep_service_registration.replacing then
    return newest;
  end if;
  insert into service_registrations (issuer, client_id, auth_method, client_secret, secret_expires_at)
  values (keep_service_registration.issuer, keep_service_registration.client_id, keep_service_registration.auth_method,
          keep_service_registration.client_secret, keep_service_registration.secret_expires_at)
  -- A server that registers Homing again as the same client.
  on conflict on constraint service_registrations_pkey do update
  set auth_method = excluded.auth_method, client_secret = excluded.client_secret, secret_expires_at = excluded.secret_expires_at,
      registered_at = clock_timestamp(), forgotten_at = null;
  return keep_service_registration.client_id;
end
$$;

-- The server refused the client as one it doesn't know: no new sign-in
-- uses it, so the next one there registers again, while connections made
-- with it keep it until the server refuses them too. Whether it wasn't
-- forgotten yet.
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
