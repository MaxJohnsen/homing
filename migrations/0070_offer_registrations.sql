-- Offering an app a person set up to a space (spec §7). Its owner offers it
-- to one space at a time, one others can open with them, never in their
-- personal tree. Once its first sign-in showed its workspace, everyone who
-- can open that space may sign in with it while its owner still can and the
-- space isn't archived, and again once both are true again; someone's own
-- app for that workspace comes first, and the offered one after it. "Can
-- open" is the access table, so an offer follows the access rule, spaces
-- above included. Using an app only ever means signing in with it. Nothing
-- links a connection to the app it signed in with, so an offer that ends
-- leaves connections made with it as they are, and no function says who
-- signed in with an app.

-- The space a person's app is offered to. A space deleted ends the offer.
alter table registrations
  add column offered_in uuid references spaces (id) on delete set null,
  add check (origin = 'person' or offered_in is null);

create index registrations_offered on registrations (offered_in) where offered_in is not null;

-- Whether a person may offer an app to a space, and while they may, whether
-- the offer holds: they can open it, someone else can open it too, which no
-- space in a personal tree lets anyone, and neither it nor a space above it
-- that they can open is archived, as they see it: a space above that only
-- others can open never shows through to those it's offered to. For the
-- functions below only.
create function offer_holds(space uuid, person uuid)
returns boolean
language sql stable set search_path = public, pg_temp
as $$
  select exists (select from space_access a where a.space_id = offer_holds.space and a.person_id = offer_holds.person)
    and exists (select from space_access a where a.space_id = offer_holds.space and a.person_id <> offer_holds.person)
    and not exists (
      with recursive up (id, parent_id, archived_at, depth) as (
        select s.id, s.parent_id, s.archived_at, 0 from spaces s where s.id = offer_holds.space
        union all
        select s.id, s.parent_id, s.archived_at, up.depth + 1 from spaces s join up on s.id = up.parent_id
        where up.archived_at is null and up.depth < 100
          and exists (select from space_access a where a.space_id = s.id and a.person_id = offer_holds.person)
      )
      select from up where up.archived_at is not null
    )
$$;

-- Whether a person may sign in with a registration: their own, or one
-- offered to a space they can open while the offer holds, once it has a
-- workspace, whether or not they have their own for it. For the functions
-- below only.
create function registration_usable_by(r registrations, person uuid)
returns boolean
language sql stable set search_path = public, pg_temp
as $$
  select r.origin = 'person' and (
    r.person_id = registration_usable_by.person
    or (
      r.tenant is not null and r.offered_in is not null
      and exists (select from space_access a where a.space_id = r.offered_in and a.person_id = registration_usable_by.person)
      and offer_holds(r.offered_in, r.person_id)
    )
  )
$$;

revoke execute on function offer_holds, registration_usable_by from public;

-- The apps a person may sign in with at a system: their own first, each
-- with the workspace a sign-in showed and how it shows, or waiting for its
-- first, and the space it's offered to while the offer holds, or while it
-- doesn't, only that it's offered, without the space; then those offered to
-- them, each with who offered it, and the space. Never the client or its
-- secret, and never who signed in with one.
drop function registrations_usable(text);
create function registrations_usable(provider text)
returns table (id uuid, tenant text, address text, waiting boolean, mine boolean, offered_by text, offered_in uuid, space_name text, dormant boolean)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
begin
  if current_agent() is not null then
    raise exception 'only a person chooses an app to sign in with' using errcode = 'insufficient_privilege';
  end if;
  return query
  select r.id, r.tenant, r.address, r.tenant is null, r.person_id = me,
    case when r.person_id = me then null else o.name end,
    s.id, s.name, r.offered_in is not null and s.id is null
  from registrations r
  join people o on o.id = r.person_id
  left join spaces s on s.id = r.offered_in and offer_holds(r.offered_in, r.person_id)
  where r.provider = registrations_usable.provider and registration_usable_by(r, me)
  order by r.person_id = me desc, r.registered_at, r.id;
end
$$;

-- What signing in with a registration needs: its system, its client, the
-- sealed secret, the workspace once a sign-in showed it, and whose it is,
-- which the secret is sealed for. Only for someone who may use it, its
-- owner or someone it's offered to; for anyone else nothing, as for one
-- that doesn't exist.
create or replace function registration_for_sign_in(id uuid)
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
  where r.id = registration_for_sign_in.id and registration_usable_by(r, current_person_id());
end
$$;

-- A sign-in with a registration, in the transaction that connects. Its
-- owner's first takes the workspace the account is in, and how it shows,
-- and replaces their other registration for that workspace, taking over
-- its offer, so each person has one app for each. A later one keeps the
-- workspace, with how it shows now. Someone it's offered to changes
-- nothing of it. False for another workspace than the registration's,
-- which connects nothing.
create or replace function registration_signed_in(id uuid, tenant text, address text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
  held registrations;
  replaced uuid;
begin
  if not direct_edit() then
    raise exception 'only a person signs in with an app, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time for each person, so two first sign-ins in one workspace keep one registration.
  perform pg_advisory_xact_lock(hashtextextended('homing.registrations ' || me, 0));
  select * into held from registrations r where r.id = registration_signed_in.id for update;
  if not found or not registration_usable_by(held, me) then
    raise exception 'no such registration' using errcode = 'insufficient_privilege';
  end if;
  if held.tenant is not null and held.tenant <> registration_signed_in.tenant then
    return false;
  end if;
  if held.person_id <> me then
    return true;
  end if;
  if held.tenant is null then
    delete from registrations r
    where r.origin = 'person' and r.person_id = me and r.provider = held.provider and r.tenant = registration_signed_in.tenant
    returning r.offered_in into replaced;
  end if;
  update registrations r
  set tenant = registration_signed_in.tenant, address = registration_signed_in.address, offered_in = coalesce(r.offered_in, replaced)
  where r.id = held.id;
  return true;
end
$$;

-- Offers an app its owner set up to a space, as they edit directly, or
-- with no space, stops offering it. Only to a space the offer would hold
-- in, and only once a sign-in showed the app's workspace. Whether there
-- was one of theirs.
create function offer_registration(id uuid, space uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
  held registrations;
begin
  if not direct_edit() then
    raise exception 'only a person offers an app, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  perform pg_advisory_xact_lock_shared(hashtext('homing.space_access'));
  select * into held from registrations r where r.id = offer_registration.id and r.origin = 'person' and r.person_id = me for update;
  if not found then
    return false;
  end if;
  if offer_registration.space is not null then
    if not offer_holds(offer_registration.space, me) then
      raise exception 'an app is offered only to a space others can open with you' using errcode = 'insufficient_privilege';
    end if;
    if held.tenant is null then
      raise exception 'an app is offered once its first sign-in showed its workspace' using errcode = 'check_violation';
    end if;
  end if;
  update registrations r set offered_in = offer_registration.space where r.id = held.id;
  return true;
end
$$;

-- The spaces a person may offer an app to, by name.
create function spaces_to_offer_in()
returns table (id uuid, name text)
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if current_agent() is not null then
    raise exception 'only a person offers an app' using errcode = 'insufficient_privilege';
  end if;
  return query
  select s.id, s.name from spaces s
  where s.id in (select a.space_id from space_access a where a.person_id = current_person_id()) and offer_holds(s.id, current_person_id())
  order by s.name, s.id;
end
$$;

revoke execute on function registrations_usable, offer_registration, spaces_to_offer_in from public;
grant execute on function registrations_usable, offer_registration, spaces_to_offer_in to homing_app;
