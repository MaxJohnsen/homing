-- The person's own time zone (#180, spec §4 and §10): a search by days takes
-- days as theirs, and shows every time in it, when their assistant doesn't
-- name one. Homing learns it from the app, where the person's own browser says
-- which it is, and keeps the last one it saw. Only the person sets it, in the
-- app, and only they and their assistant read it: others who share a space see
-- a person's name, never their time zone.

alter table people
  add column time_zone text
    check (time_zone is null or (length(time_zone) between 1 and 64 and time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$'));

-- Homing reads people by column, so a time zone isn't among what it can read of anyone.
revoke select on people from homing_app;
grant select (id, name, created_at, instance_admin) on people to homing_app;

-- The person's own time zone, as the app last saw it, or null.
create function own_time_zone() returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select time_zone from people where id = current_person_id()
$$;

-- Keeps the time zone the app saw, only from the person themselves, and only when it changed.
create function set_time_zone(zone text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not direct_edit() then
    raise exception 'only the person sets their time zone, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  update people set time_zone = zone where id = current_person_id() and time_zone is distinct from zone;
end;
$$;

revoke execute on function own_time_zone, set_time_zone from public;
grant execute on function own_time_zone, set_time_zone to homing_app;
