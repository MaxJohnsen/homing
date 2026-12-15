-- One choice for what runs without asking in a service (spec §7): nothing,
-- what only reads, or everything, kept with the connection beside the tools
-- the person allowed, so every place of the service, in every space, has it.
-- Null until the person first chooses or changes anything there, so a
-- service connected before keeps exactly what ran. Whether the choice also
-- covers tools the server adds or changes later is off at first, and never
-- on with nothing to cover. The names of tools the person took back, which
-- never run without asking. And what Homing saw the server add or change
-- while later tools were let in, for the page to say: names, digests,
-- whether added or changed, and when, never a description or an input.

alter table connections
  add column unasked text check (unasked in ('nothing', 'reads', 'everything')),
  add column later boolean not null default false,
  add column asks_first text[] not null default '{}' check (cardinality(asks_first) <= 1000),
  add column noticed jsonb not null default '[]' check (jsonb_typeof(noticed) = 'array' and jsonb_array_length(noticed) <= 200),
  add constraint connections_later check (not later or unasked in ('reads', 'everything'));

-- The connection of one of the person's own services, by a place of theirs
-- in use, in a space they can open, of a live connection of theirs, or null
-- whether the place doesn't exist or isn't theirs. For the functions below.
create function own_service(place uuid) returns uuid
language sql stable set search_path = public, pg_temp
as $$
  select c.id from places p join connections c on c.id = p.connection_id
  where p.id = own_service.place and p.private_to = current_person_id() and c.person_id = current_person_id()
    and p.removed_at is null and c.revoked_at is null and p.space_id in (select accessible_spaces()) and p.kind = 'service'
$$;

-- Whether these are tools' names as Homing takes them, at most 1,000, each
-- once, and with fingerprints, as many, each a digest. For the functions below.
create function tool_names(tools text[]) returns boolean
language sql immutable set search_path = public, pg_temp
as $$
  select coalesce(cardinality(tools), 0) <= 1000
    and not exists (select 1 from unnest(tools) tool where tool is null or tool !~ '^[A-Za-z0-9_.-]{1,128}$')
    and (select count(distinct tool) from unnest(tools) tool) = coalesce(cardinality(tools), 0)
$$;

create function tool_prints(tools text[], fingerprints text[]) returns boolean
language sql immutable set search_path = public, pg_temp
as $$
  select tool_names(tools) and coalesce(cardinality(fingerprints), 0) = coalesce(cardinality(tools), 0)
    and not exists (select 1 from unnest(fingerprints) fingerprint where fingerprint is null or fingerprint !~ '^[0-9a-f]{64}$')
$$;

revoke execute on function own_service, tool_names, tool_prints from public;

-- Choosing what runs without asking in one of the person's own services:
-- the tools the choice covers as the person was shown them, each by
-- whether the server marks it as only reading, become exactly the tools
-- that run, and none is taken back any more. Nothing takes no tool and
-- turns later tools off; what only reads takes only tools so marked. Only
-- the person, in Homing itself, never an assistant.
create function choose_tools(place uuid, choice text, tools text[], fingerprints text[], reads boolean[]) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  connection uuid;
begin
  if not direct_edit() then
    raise exception 'only a person chooses what runs without asking, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  if choice is null or choice not in ('nothing', 'reads', 'everything') or not tool_prints(tools, fingerprints)
    or coalesce(cardinality(reads), 0) <> coalesce(cardinality(tools), 0) or exists (select 1 from unnest(reads) marked where marked is null) then
    raise exception 'that is no choice' using errcode = 'check_violation';
  end if;
  if choice = 'nothing' and coalesce(cardinality(tools), 0) > 0 then
    raise exception 'nothing runs no tool' using errcode = 'check_violation';
  end if;
  if choice = 'reads' and false = any (reads) then
    raise exception 'what only reads takes only tools marked so' using errcode = 'check_violation';
  end if;
  connection := own_service(choose_tools.place);
  if connection is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update connections c set
    unasked = choose_tools.choice,
    accepted = coalesce((
      select jsonb_agg(jsonb_build_object('name', tool, 'fingerprint', fingerprint, 'runs', case when marked then 'reads' else 'changes' end) order by at)
      from unnest(choose_tools.tools, choose_tools.fingerprints, choose_tools.reads) with ordinality as listed(tool, fingerprint, marked, at)
    ), '[]'),
    asks_first = '{}',
    later = c.later and choose_tools.choice <> 'nothing',
    noticed = case when choose_tools.choice = 'nothing' then '[]' else c.noticed end
  where c.id = connection;
end
$$;

-- Whether the choice also covers tools the server adds or changes later,
-- in one of the person's own services, which it can't while nothing is
-- chosen. Turning it off forgets what Homing saw change meanwhile, and
-- changes nothing else. Only the person, in Homing itself.
create function follow_later(place uuid, later boolean) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  connection uuid;
begin
  if not direct_edit() then
    raise exception 'only a person lets later tools run, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  if later is null then
    raise exception 'say whether later tools follow' using errcode = 'check_violation';
  end if;
  connection := own_service(follow_later.place);
  if connection is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update connections c set later = follow_later.later, noticed = case when follow_later.later then c.noticed else '[]' end
  where c.id = connection;
end
$$;

-- The choice the page showed, kept the first time the person changes
-- anything in one of their own services, with the tools it showed set
-- apart to ask first. Only while nothing is chosen, when later tools are
-- off, so it lets nothing run that didn't: a choice covers nothing then, and
-- a name taken back only asks first. Whether it was kept. Only the person,
-- in Homing itself.
create function settle_choice(place uuid, choice text, asks text[]) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  connection uuid;
begin
  if not direct_edit() then
    raise exception 'only a person chooses what runs without asking, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  if choice is null or choice not in ('nothing', 'reads', 'everything') or not tool_names(asks) then
    raise exception 'that is no choice' using errcode = 'check_violation';
  end if;
  connection := own_service(settle_choice.place);
  if connection is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update connections c set
    unasked = settle_choice.choice,
    asks_first = c.asks_first || array(select name from unnest(settle_choice.asks) name where name <> all (c.asks_first))
  where c.id = connection and c.unasked is null and not c.later;
  return found;
end
$$;

-- What Homing saw the server add or change in one of the person's own
-- services while later tools are let in, for the page to say, each by its
-- name and fingerprint once, with when Homing first saw it: the newest 200,
-- of the last 30 days. Only Homing, for the person, as it lists or calls the
-- tools, never through an assistant. Nothing that decides what runs reads it.
create function notice_tools(place uuid, tools text[], fingerprints text[], whats text[]) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  connection uuid;
begin
  if current_person_id() is null or current_agent() is not null then
    raise exception 'only Homing, for the person it''s for, notes what a server changed' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(cardinality(tools), 0) = 0 or not tool_prints(tools, fingerprints) or coalesce(cardinality(whats), 0) <> cardinality(tools)
    or exists (select 1 from unnest(whats) what where what is null or what not in ('added', 'changed')) then
    raise exception 'that is nothing to note' using errcode = 'check_violation';
  end if;
  connection := own_service(notice_tools.place);
  if connection is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update connections c set noticed = (
    select coalesce(jsonb_agg(entry order by (entry->>'at')::timestamptz desc), '[]') from (
      select entry from (
        select entry from jsonb_array_elements(c.noticed) entry where (entry->>'at')::timestamptz > now() - interval '30 days'
        union all
        select jsonb_build_object('name', tool, 'fingerprint', fingerprint, 'what', what, 'at', now())
        from unnest(notice_tools.tools, notice_tools.fingerprints, notice_tools.whats) as listed(tool, fingerprint, what)
        where not exists (
          select from jsonb_array_elements(c.noticed) seen
          where seen->>'name' = tool and seen->>'fingerprint' = fingerprint and (seen->>'at')::timestamptz > now() - interval '30 days'
        )
      ) kept
      order by (entry->>'at')::timestamptz desc
      limit 200
    ) newest
  )
  where c.id = connection and c.later;
end
$$;

-- Allowing tools also takes them off the tools taken back, and taking them
-- back, with runs null, puts them on it: otherwise the rules as before.
create or replace function accept_tools(place uuid, tools text[], fingerprints text[], runs text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  connection uuid;
begin
  if not direct_edit() then
    raise exception 'only a person accepts a tool, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(cardinality(tools), 0) = 0 or not tool_prints(tools, fingerprints) or (runs is not null and runs not in ('reads', 'changes')) then
    raise exception 'that is no tool' using errcode = 'check_violation';
  end if;
  connection := own_service(accept_tools.place);
  if connection is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  update connections c set
    accepted = (
      select coalesce(jsonb_agg(entry), '[]') from jsonb_array_elements(c.accepted) entry where entry->>'name' <> all (accept_tools.tools)
    ) || case when runs is null then '[]'::jsonb else (
      select jsonb_agg(jsonb_build_object('name', tool, 'fingerprint', fingerprint, 'runs', runs) order by at)
      from unnest(accept_tools.tools, accept_tools.fingerprints) with ordinality as listed(tool, fingerprint, at)
    ) end,
    asks_first = case when runs is null
      then c.asks_first || array(select tool from unnest(accept_tools.tools) tool where tool <> all (c.asks_first))
      else array(select name from unnest(c.asks_first) name where name <> all (accept_tools.tools))
    end
  where c.id = connection;
end
$$;

revoke execute on function choose_tools, follow_later, settle_choice, notice_tools from public;
grant execute on function choose_tools, follow_later, settle_choice, notice_tools to homing_app;
