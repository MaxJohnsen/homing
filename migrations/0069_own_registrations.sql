-- A person's own app registrations (spec §7). Where a system lets an app
-- reach only the workspace or organization it was made in, such as Slack,
-- each person makes one there from what Homing fills in, and pastes back its
-- client id and secret, which Homing seals for them before it gets here. Its
-- first sign-in shows the workspace it's for, and how that shows, such as
-- acme.slack.com; until then it waits, and only its owner may use it.
-- Nothing links a connection to the registration it signed in with, so
-- forgetting one leaves connections made with it as they are. Nobody reads
-- the table: only the functions below, as its owner, never while an
-- assistant acts.

alter table registrations drop constraint registrations_homing_only;

-- How a person's registration shows, the host of its workspace, such as acme.slack.com, from its first sign-in.
alter table registrations add column address text check (address ~ '^[a-z0-9.-]{1,253}$');

alter table registrations
  add check (origin = 'person' or address is null),
  add check (origin = 'homing' or (tenant is null) = (address is null)),
  -- A person's proves itself with the secret they pasted, which nothing runs out or forgets.
  add check (origin = 'homing' or (auth_method = 'client_secret_basic' and client_secret is not null and secret_expires_at is null and forgotten_at is null));

-- A person's: one for each app they set up, and, once a sign-in showed its workspace, one for each workspace.
create unique index registrations_of_people on registrations (person_id, provider, client_id) where origin = 'person';
create unique index registrations_by_workspace on registrations (person_id, provider, tenant) where origin = 'person' and tenant is not null;

-- Keeps an app a person set up, as they edit directly, with the secret
-- they pasted, sealed for them, that system and that client. The same app
-- again keeps its workspace and takes the new secret, as after they
-- regenerated it there. Gives its id.
create function keep_registration(provider text, client_id text, client_secret bytea)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  kept uuid;
begin
  if not direct_edit() then
    raise exception 'only a person sets up an app, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  insert into registrations (provider, origin, person_id, client_id, auth_method, client_secret)
  values (keep_registration.provider, 'person', current_person_id(), keep_registration.client_id, 'client_secret_basic', keep_registration.client_secret)
  on conflict (person_id, provider, client_id) where origin = 'person' do update
  set client_secret = excluded.client_secret
  returning id into kept;
  return kept;
end
$$;

-- The apps a person may sign in with at a system: their own, each with the
-- workspace a sign-in showed and how it shows, or waiting for its first.
-- Never the client or its secret.
create function registrations_usable(provider text)
returns table (id uuid, tenant text, address text, waiting boolean)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if current_agent() is not null then
    raise exception 'only a person chooses an app to sign in with' using errcode = 'insufficient_privilege';
  end if;
  return query
  select r.id, r.tenant, r.address, r.tenant is null
  from registrations r
  where r.origin = 'person' and r.person_id = current_person_id() and r.provider = registrations_usable.provider
  order by r.registered_at, r.id;
end
$$;

-- What signing in with a registration needs: its system, its client, the
-- sealed secret, the workspace once a sign-in showed it, and whose it is,
-- which the secret is sealed for. Only for someone who may use it, its
-- owner; for anyone else nothing, as for one that doesn't exist.
create function registration_for_sign_in(id uuid)
returns table (provider text, client_id text, client_secret bytea, tenant text, owner uuid)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if current_agent() is not null then
    raise exception 'only a person signs in with an app' using errcode = 'insufficient_privilege';
  end if;
  return query
  select r.provider, r.client_id, r.client_secret, r.tenant, r.person_id
  from registrations r
  where r.id = registration_for_sign_in.id and r.origin = 'person' and r.person_id = current_person_id();
end
$$;

-- A sign-in with a registration, in the transaction that connects. The
-- first takes the workspace the account is in, and how it shows, and
-- replaces its owner's other registration for that workspace, so each
-- person has one app for each. A later one keeps the workspace, with how it
-- shows now. False for another workspace than the registration's, which
-- connects nothing.
create function registration_signed_in(id uuid, tenant text, address text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
  held registrations;
begin
  if not direct_edit() then
    raise exception 'only a person signs in with an app, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time for each person, so two first sign-ins in one workspace keep one registration.
  perform pg_advisory_xact_lock(hashtextextended('homing.registrations ' || me, 0));
  select * into held from registrations r
  where r.id = registration_signed_in.id and r.origin = 'person' and r.person_id = me
  for update;
  if not found then
    raise exception 'no such registration' using errcode = 'insufficient_privilege';
  end if;
  if held.tenant is not null and held.tenant <> registration_signed_in.tenant then
    return false;
  end if;
  if held.tenant is null then
    delete from registrations r
    where r.origin = 'person' and r.person_id = me and r.provider = held.provider and r.tenant = registration_signed_in.tenant;
  end if;
  update registrations r set tenant = registration_signed_in.tenant, address = registration_signed_in.address where r.id = held.id;
  return true;
end
$$;

-- Forgets a registration its owner set up, as they edit directly, so no
-- new sign-in uses it. Whether there was one of theirs.
create function forget_registration(id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not direct_edit() then
    raise exception 'only a person forgets an app, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  delete from registrations r where r.id = forget_registration.id and r.origin = 'person' and r.person_id = current_person_id();
  return found;
end
$$;

revoke execute on function keep_registration, registrations_usable, registration_for_sign_in, registration_signed_in, forget_registration from public;
grant execute on function keep_registration, registrations_usable, registration_for_sign_in, registration_signed_in, forget_registration to homing_app;
