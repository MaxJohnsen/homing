-- Deleting a space for good (spec §1): an archived space that nobody else can
-- open, with everything in it and in the spaces in it, in one transaction.
-- Only its admin deletes it, directly, never through an assistant. What
-- points to it from elsewhere never keeps it: an include of its rules or of
-- one of its skills ends, a page or space moved out of it says it came from
-- a space since deleted, and a proposal that created it, or would include
-- from it, names nothing.

-- A page moved out of a space since deleted keeps its move, from no space.
alter table page_moves
  alter column moved_from drop not null,
  drop constraint page_moves_moved_from_fkey,
  add constraint page_moves_moved_from_fkey foreign key (moved_from) references spaces (id) on delete set null;

-- A space too, where a move from no space otherwise means it was a space of its own.
alter table space_moves add column from_deleted boolean not null default false;

grant select (from_deleted) on space_moves to homing_app;

-- An include ends once what it includes is deleted, pointing to nothing, and
-- a proposal to include it names nothing.
alter table includes
  drop constraint includes_one_thing,
  add constraint includes_one_thing check (
    num_nonnulls(space_included, skill_included) = 1 or (removed_at is not null and num_nonnulls(space_included, skill_included) = 0)
  ),
  drop constraint includes_space_included_fkey,
  add constraint includes_space_included_fkey foreign key (space_included) references spaces (id) on delete set null,
  drop constraint includes_skill_included_fkey,
  add constraint includes_skill_included_fkey foreign key (skill_included) references pages (id) on delete set null;

alter table proposal_includes
  drop constraint proposal_includes_one_thing,
  add constraint proposal_includes_one_thing check (num_nonnulls(space_included, skill_included) <= 1),
  drop constraint proposal_includes_space_included_fkey,
  add constraint proposal_includes_space_included_fkey foreign key (space_included) references spaces (id) on delete set null,
  drop constraint proposal_includes_skill_included_fkey,
  add constraint proposal_includes_skill_included_fkey foreign key (skill_included) references pages (id) on delete set null;

alter table proposals
  drop constraint proposals_space_created_fkey,
  add constraint proposals_space_created_fkey foreign key (space_created) references spaces (id) on delete set null;

-- As before, and an include whose space or skill was deleted ends then, as
-- a removed one does, by nobody. Only the database's own setting to nothing
-- does that: it runs inside the delete, a trigger deep, once the row it
-- pointed to is gone, and Homing's role can't change what an include points to.
create or replace function check_include() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and num_nonnulls(new.space_included, new.skill_included) = 0 then
    if pg_trigger_depth() > 1 and num_nonnulls(old.space_included, old.skill_included) = 1
       and not exists (select from spaces x where x.id = old.space_included)
       and not exists (select from pages p where p.id = old.skill_included) then
      new.removed_at := coalesce(old.removed_at, clock_timestamp());
      new.removed_by := old.removed_by;
      return new;
    end if;
    raise exception 'an include points to what it includes' using errcode = 'check_violation';
  end if;
  if not direct_edit() then
    raise exception 'only people change guidance' using errcode = 'insufficient_privilege';
  end if;
  if new.private_to is null and not admin_of(new.space_id) then
    raise exception 'only admins change shared guidance' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'UPDATE' then
    if old.removed_at is not null or new.removed_at is null then
      raise exception 'an include is removed once, and stays in the history' using errcode = 'check_violation';
    end if;
    new.removed_by := current_person_id();
    new.removed_at := clock_timestamp();
    return new;
  end if;
  if not include_open(new.space_included, new.skill_included) then
    raise exception 'that can''t be included' using errcode = 'insufficient_privilege';
  end if;
  if new.skill_included is not null and not exists (select from pages p where p.id = new.skill_included and p.type = 'skill') then
    raise exception 'only a skill is included on its own' using errcode = 'check_violation';
  end if;
  if new.private_to is null and not (
    exists (select from spaces x where x.id = new.space_included and x.private_to is null)
    or exists (select from content t where t.page_id = new.skill_included and t.kind = 'title' and t.private_to is null)
  ) then
    raise exception 'only shared guidance is included for everyone' using errcode = 'check_violation';
  end if;
  if new.imported is null then
    new.added_by := current_person_id();
    new.added_at := clock_timestamp();
  else
    new.added_by := null;
  end if;
  return new;
end
$$;

-- As before, and a proposal that created a space since deleted names no
-- space, set the same way: a trigger deep, once the space is gone, which the
-- delete runs as the table's owner, so nothing hides whether it's gone.
create or replace function check_decision() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if pg_trigger_depth() > 1 and new.space_created is null and old.space_created is not null
     and new.state = old.state and new.decided_in is not distinct from old.decided_in
     and not exists (select from spaces x where x.id = old.space_created) then
    return new;
  end if;
  -- Taken over: only Homing, for the person it's for, never through an assistant, and only an email that waits, with what became of its draft.
  if new.state = 'taken over' then
    if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send' or not (old.change ? 'mail') then
      raise exception 'only Homing, for the person it''s for, ends a send they took over' using errcode = 'insufficient_privilege';
    end if;
    if old.state <> 'open' or old.expires_at <= clock_timestamp() or old.outcome is not null or new.draft is null or new.draft not in ('sent', 'kept', 'gone') then
      raise exception 'only an email that waits is taken over, with what became of its draft' using errcode = 'check_violation';
    end if;
    if new.decided_in is distinct from old.decided_in or new.space_created is distinct from old.space_created then
      raise exception 'taking over changes nothing else' using errcode = 'check_violation';
    end if;
    new.decided_by := current_person_id();
    new.decided_at := clock_timestamp();
    return new;
  end if;
  -- Withdrawing: only the person it's for, directly or through their assistant, and only while it waits.
  if new.state = 'withdrawn' then
    if current_person_id() is null or old.private_to is distinct from current_person_id() or not (direct_edit() or current_agent() is not null) then
      raise exception 'only the person it''s for withdraws it' using errcode = 'insufficient_privilege';
    end if;
    if old.state not in ('open', 'requested') or old.expires_at <= clock_timestamp() then
      raise exception 'that proposal no longer waits' using errcode = 'check_violation';
    end if;
    if new.decided_in is distinct from old.decided_in or new.space_created is distinct from old.space_created then
      raise exception 'withdrawing changes nothing else' using errcode = 'check_violation';
    end if;
    -- Who withdrew it: the person, and the assistant if one did it for them.
    new.decided_in := current_agent();
    new.decided_by := current_person_id();
    new.decided_at := clock_timestamp();
    return new;
  end if;
  if not direct_edit() then
    raise exception 'only a person decides, never an assistant' using errcode = 'insufficient_privilege';
  end if;
  if old.state = 'requested' then
    if not admin_of(old.space_id) then
      raise exception 'only an admin of the space decides a request' using errcode = 'insufficient_privilege';
    end if;
  elsif old.private_to is distinct from current_person_id() then
    raise exception 'only the person it was proposed to decides it' using errcode = 'insufficient_privilege';
  elsif old.state <> 'open' then
    raise exception 'that proposal was already decided' using errcode = 'check_violation';
  end if;
  if new.state not in ('approved', 'rejected') and not (new.state = 'requested' and old.state = 'open' and old.request) then
    raise exception 'that proposal was already decided' using errcode = 'check_violation';
  end if;
  if old.expires_at <= clock_timestamp() then
    raise exception 'that proposal has expired' using errcode = 'check_violation';
  end if;
  if new.state = 'requested' then
    new.requested_at := clock_timestamp();
    new.expires_at := clock_timestamp() + interval '7 days';
  else
    new.decided_by := current_person_id();
    new.decided_at := clock_timestamp();
  end if;
  return new;
end
$$;

-- Whether anyone but the person can open the space or a space in it, or is a
-- member of one: they have their own private side there, so it isn't
-- deleted. For the functions below, which see every space.
create function others_in(space uuid) returns boolean
language sql stable set search_path = public, pg_temp
as $$
  with below as (select space_subtree(space) as id)
  select exists (select from space_access a where a.space_id in (select id from below) and a.person_id is distinct from current_person_id())
      or exists (select from memberships m where m.space_id in (select id from below) and m.person_id is distinct from current_person_id())
$$;

revoke execute on function others_in from public;

-- The same for the person, asked only of a space they can open and are an admin of.
create function space_others(space uuid) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or not exists (select from spaces s where s.id = space_others.space and s.id in (select accessible_spaces())) then
    raise exception 'there''s no space there that you can open' using errcode = 'insufficient_privilege';
  end if;
  if not admin_of(space_others.space) then
    raise exception 'only its admins delete a space' using errcode = 'insufficient_privilege';
  end if;
  return others_in(space_others.space);
end
$$;

-- Deletes a space for good, with everything in it and in the spaces in it,
-- and says which space it was in. Only a person, directly, an admin of it,
-- and only a space that is archived itself, that nobody else can open, and
-- never the personal space. Checked holding the lock on who can open what,
-- so nobody comes to have it while it goes. Like taking out an import, what
-- points to something goes before it does, but all at once.
create function delete_space(space uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  target spaces;
  gone uuid[];
  proposals_gone uuid[];
begin
  if not direct_edit() then
    raise exception 'only a person deletes a space, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  perform pg_advisory_xact_lock(hashtext('homing.space_access'));
  select s.* into target from spaces s where s.id = delete_space.space and s.id in (select accessible_spaces()) for update;
  if not found then
    raise exception 'there''s no space there that you can open' using errcode = 'insufficient_privilege';
  end if;
  if target.private_to is not null and target.parent_id is null then
    raise exception 'your personal space stays' using errcode = 'check_violation';
  end if;
  if not admin_of(target.id) then
    raise exception 'only its admins delete a space' using errcode = 'insufficient_privilege';
  end if;
  if target.archived_at is null then
    raise exception 'a space is archived itself before it''s deleted' using errcode = 'check_violation';
  end if;
  if others_in(target.id) then
    raise exception 'others can open that space or a space in it, and have their own private side there' using errcode = 'insufficient_privilege';
  end if;

  gone := array(select space_subtree(target.id));
  -- Proposals made there, and those elsewhere about something there, such as a page that moved in.
  proposals_gone := array(
    select p.id from proposals p
    where p.space_id = any (gone)
       or p.item_id in (select c.id from content c where c.space_id = any (gone))
       or p.page_id in (select g.id from pages g where g.space_id = any (gone))
       or p.task_id in (select t.id from tasks t where t.space_id = any (gone))
       or p.include_id in (select i.id from includes i where i.space_id = any (gone))
       or p.place_id in (select x.id from places x where x.space_id = any (gone))
  );
  delete from proposal_includes where proposal_id = any (proposals_gone);
  delete from proposals where id = any (proposals_gone);
  -- Its places, with what Homing recorded of their use. The accounts they use stay.
  delete from connection_uses where space_id = any (gone) or place_id in (select x.id from places x where x.space_id = any (gone));
  delete from places where space_id = any (gone);
  delete from includes where space_id = any (gone);
  delete from tasks where space_id = any (gone);
  delete from page_archives where page_id in (select g.id from pages g where g.space_id = any (gone));
  delete from page_moves where page_id in (select g.id from pages g where g.space_id = any (gone));
  delete from gathered where space_id = any (gone);
  delete from revisions where space_id = any (gone) or content_id in (select c.id from content c where c.space_id = any (gone));
  -- What cites its sources elsewhere, such as a page moved out of it, stays, without them.
  delete from citations
  where content_id in (select c.id from content c where c.space_id = any (gone))
     or source_id in (select x.id from sources x where x.space_id = any (gone));
  delete from content where space_id = any (gone);
  delete from sources where space_id = any (gone);
  delete from pages where space_id = any (gone);
  -- Its history, and who had it.
  delete from space_archives where space_id = any (gone);
  delete from space_names where space_id = any (gone);
  delete from space_moves where space_id = any (gone);
  update space_moves set from_deleted = true where moved_from = any (gone);
  delete from importing where space_id = any (gone);
  delete from imports where space_id = any (gone);
  delete from memberships where space_id = any (gone);
  delete from space_access where space_id = any (gone);
  delete from spaces where id = any (gone);
  return target.parent_id;
end
$$;

revoke execute on function space_others, delete_space from public;
grant execute on function space_others, delete_space to homing_app;
