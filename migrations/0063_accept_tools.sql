-- Accepting all of a service's tools that only read at once (spec §7), as
-- the person was shown them, or taking several back: the same rules as for
-- one tool, which accept_tool is now, so there is one way to write it.

create function accept_tools(place uuid, tools text[], fingerprints text[], runs text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  named places;
begin
  if not direct_edit() then
    raise exception 'only a person accepts a tool, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(cardinality(tools), 0) not between 1 and 1000 or cardinality(fingerprints) is distinct from cardinality(tools)
    or exists (select 1 from unnest(tools) tool where tool is null or tool !~ '^[A-Za-z0-9_.-]{1,128}$')
    or exists (select 1 from unnest(fingerprints) fingerprint where fingerprint is null or fingerprint !~ '^[0-9a-f]{64}$')
    or (select count(distinct tool) from unnest(tools) tool) <> cardinality(tools)
    or (runs is not null and runs not in ('reads', 'changes')) then
    raise exception 'that is no tool' using errcode = 'check_violation';
  end if;
  select p.* into named from places p join connections c on c.id = p.connection_id
  where p.id = accept_tools.place and p.private_to = current_person_id() and c.person_id = current_person_id()
    and p.removed_at is null and c.revoked_at is null and p.space_id in (select accessible_spaces()) and p.kind = 'service';
  if named.id is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update connections c set accepted = (
    select coalesce(jsonb_agg(entry), '[]') from jsonb_array_elements(c.accepted) entry where entry->>'name' <> all (accept_tools.tools)
  ) || case when runs is null then '[]'::jsonb else (
    select jsonb_agg(jsonb_build_object('name', tool, 'fingerprint', fingerprint, 'runs', runs) order by at)
    from unnest(accept_tools.tools, accept_tools.fingerprints) with ordinality as listed(tool, fingerprint, at)
  ) end
  where c.id = named.connection_id and c.person_id = current_person_id();
end
$$;

revoke execute on function accept_tools from public;
grant execute on function accept_tools to homing_app;

create or replace function accept_tool(place uuid, tool text, fingerprint text, runs text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform accept_tools(place, array[tool], array[fingerprint], runs);
end
$$;
