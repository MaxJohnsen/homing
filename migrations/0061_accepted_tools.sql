-- What runs at once in a service (#190, spec §7): the tools of a service the
-- person accepted, because the server marks them as only reading, or allowed
-- though they change something, one at a time. Each by its name and the
-- fingerprint of the tool as the person saw it, so a tool the server changed
-- since doesn't run at once until they accept it again. Only names and
-- digests, never a description or an input, so nothing a server wrote is kept.

alter table places
  add column accepted jsonb not null default '[]'
  check (jsonb_typeof(accepted) = 'array' and jsonb_array_length(accepted) <= 1000);

-- Accepts or allows one tool of one of the person's own services, as it is
-- now, or takes it back with runs null. Only the person, in Homing itself,
-- never an assistant: on each of their places that reaches the same server
-- through the same connection, in every space, since it's the same service.
-- In use, in a space they can open, through a live connection of theirs. The
-- same refusal whether the place doesn't exist or isn't theirs.
create function accept_tool(place uuid, tool text, fingerprint text, runs text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  named places;
begin
  if not direct_edit() then
    raise exception 'only a person accepts a tool, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  if tool !~ '^[A-Za-z0-9_.-]{1,128}$' or fingerprint !~ '^[0-9a-f]{64}$' or (runs is not null and runs not in ('reads', 'changes')) then
    raise exception 'that is no tool' using errcode = 'check_violation';
  end if;
  select p.* into named from places p join connections c on c.id = p.connection_id
  where p.id = accept_tool.place and p.private_to = current_person_id() and c.person_id = current_person_id()
    and p.removed_at is null and c.revoked_at is null and p.space_id in (select accessible_spaces()) and p.kind = 'service';
  if named.id is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update places p set accepted = (
    select coalesce(jsonb_agg(entry), '[]') from jsonb_array_elements(p.accepted) entry where entry->>'name' <> accept_tool.tool
  ) || case when runs is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('name', tool, 'fingerprint', fingerprint, 'runs', runs)) end
  where p.connection_id = named.connection_id and p.kind = named.kind and p.resource = named.resource
    and p.private_to = named.private_to and p.removed_at is null;
end
$$;

revoke execute on function accept_tool from public;
grant execute on function accept_tool to homing_app;
