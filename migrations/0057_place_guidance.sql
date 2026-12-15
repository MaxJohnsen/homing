-- A place's own guidance for assistants (#188, spec §7): for a repository,
-- which of AGENTS.md and CLAUDE.md it has at its root, as Homing last read
-- it, so context names them and how to read them without asking the code
-- host. Only their names, from a fixed list, in its order, each once, never a
-- path or their text, so nothing the repository holds reaches context this
-- way. Array equality compares bounds and dimensions too, so no other array
-- passes.

alter table places
  add column guidance text[] not null default '{}'
  check (guidance in ('{}', '{AGENTS.md}', '{CLAUDE.md}', '{AGENTS.md,CLAUDE.md}'));

-- Keeps which guidance one of the person's own places has now, as Homing
-- read it, which the person or their assistant does: on each of their places
-- that reaches the same thing through the same connection, in every space,
-- since it's the same repository. In use, in a space they can open, through
-- a live connection of theirs. The same refusal whether the place doesn't
-- exist or isn't theirs. Whether it changed.
create function set_guidance(place uuid, names text[]) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  named places;
begin
  select p.* into named from places p join connections c on c.id = p.connection_id
  where p.id = set_guidance.place and p.private_to = current_person_id() and c.person_id = current_person_id()
    and p.removed_at is null and c.revoked_at is null and p.space_id in (select accessible_spaces());
  if named.id is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update places p set guidance = names
  where p.connection_id = named.connection_id and p.kind = named.kind and p.resource = named.resource
    and p.private_to = named.private_to and p.removed_at is null and p.guidance is distinct from names;
  return found;
end
$$;

revoke execute on function set_guidance from public;
grant execute on function set_guidance to homing_app;
