-- Moving a space (spec §1): within the person's personal tree, or from a
-- shared space they're an admin of into another they're an admin of. Where a
-- space is decides who has it and whose shared rules reach it, so a move
-- that changes either for anyone else waits for the person, who decides it
-- in Homing. Everything in it and in the spaces in it moves with it. A space
-- from the personal tree is shared by sharing it (0021), never by moving it,
-- and one others have never goes into anyone's personal tree.

-- Where a space went too, and through which assistant. A move shows to whoever
-- could open the space when it moved, before or after, while they still can,
-- so someone who comes later doesn't learn where it was before them. Who that
-- was stays Homing's own: only the policy reads it.
alter table space_moves
  add column moved_to uuid references spaces (id) on delete set null,
  add column agent text default current_agent(),
  add column seen_by uuid[];

create index space_moves_to on space_moves (moved_to) where moved_to is not null;

drop policy own on space_moves;

create policy seen on space_moves for select
using (moved_by = current_person_id() or (current_person_id() = any (seen_by) and space_id in (select accessible_spaces())));

revoke select on space_moves from homing_app;
grant select (space_id, moved_from, moved_to, moved_by, moved_at, agent) on space_moves to homing_app;

-- Moves a space into another, with everything in it, and says where it was.
-- Only someone who is an admin of both, never the personal space itself, and
-- never into itself or a space in it. A space stays in the personal tree it's
-- in, or out of one: into one only when nobody else has it and everything in
-- it is the person's own, since a personal tree has no shared side. Model
-- processing off in it, there or above it, stays off, as sharing keeps it.
-- An assistant moves only what nobody else has, before or after, since the
-- rules and people it would change are the person's to decide.
create function move_space(space uuid, destination uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
  moving spaces;
  target spaces;
  below uuid[];
  before uuid[];
  others boolean;
  was_off boolean;
begin
  if me is null or not (direct_edit() or current_agent() is not null) then
    raise exception 'only people move spaces' using errcode = 'insufficient_privilege';
  end if;
  -- Held to the end, so who can open what holds while it moves.
  perform pg_advisory_xact_lock(hashtext('homing.space_access'));
  select s.* into moving from spaces s where s.id = move_space.space and s.id in (select accessible_spaces()) for update;
  if not found then
    raise exception 'there''s no space there that you can open' using errcode = 'insufficient_privilege';
  end if;
  select s.* into target from spaces s where s.id = move_space.destination and s.id in (select accessible_spaces());
  if not found then
    raise exception 'there''s no space there that you can open' using errcode = 'insufficient_privilege';
  end if;
  if moving.private_to is not null and moving.parent_id is null then
    raise exception 'your personal space stays where it is' using errcode = 'check_violation';
  end if;
  if not admin_of(moving.id) or not admin_of(target.id) then
    raise exception 'only someone who is an admin of both spaces moves one into the other' using errcode = 'insufficient_privilege';
  end if;
  below := array(select space_subtree(moving.id));
  if target.id = any (below) then
    raise exception 'a space can''t go inside itself or a space in it' using errcode = 'check_violation';
  end if;
  if target.id is not distinct from moving.parent_id then
    raise exception 'it''s in that space already' using errcode = 'check_violation';
  end if;
  if moving.private_to is not null and target.private_to is null then
    raise exception 'a space in your personal space is shared with others by sharing it' using errcode = 'check_violation';
  end if;
  others := exists (select from space_access a where a.space_id = any (below) and a.person_id <> me);
  if moving.private_to is null and target.private_to is not null then
    if others or exists (select from memberships m where m.space_id = any (below) and m.person_id <> me) then
      raise exception 'others have that space, so it can''t go in your personal space' using errcode = 'insufficient_privilege';
    end if;
    if exists (select from content c where c.space_id = any (below) and c.private_to is distinct from me)
       or exists (select from sources c where c.space_id = any (below) and c.private_to is distinct from me)
       or exists (select from tasks c where c.space_id = any (below) and c.private_to is distinct from me)
       or exists (select from includes c where c.space_id = any (below) and c.private_to is distinct from me)
       or exists (select from gathered c where c.space_id = any (below) and c.private_to is distinct from me)
       or exists (select from places c where c.space_id = any (below) and c.private_to is distinct from me) then
      raise exception 'something in it is shared or someone else''s, and a personal space holds only what''s yours' using errcode = 'check_violation';
    end if;
  end if;

  before := array(select a.person_id from space_access a where a.space_id = moving.id);
  was_off := exists (select from model_off(array[moving.id]));
  update spaces
  set parent_id = target.id,
      model_off_at = case when was_off then coalesce(moving.model_off_at, clock_timestamp()) end,
      model_off_by = case when was_off then coalesce(moving.model_off_by, me) end
  where id = moving.id;
  update spaces set private_to = target.private_to where id = any (below) and private_to is distinct from target.private_to;
  if current_agent() is not null and (others or exists (select from space_access a where a.space_id = any (below) and a.person_id <> me)) then
    raise exception 'others can open that space, or would, so a person moves it' using errcode = 'insufficient_privilege';
  end if;
  insert into space_moves (space_id, moved_from, moved_to, seen_by)
  values (moving.id, moving.parent_id, target.id, array(select unnest(before) union select a.person_id from space_access a where a.space_id = moving.id));
  return moving.parent_id;
end
$$;

revoke execute on function move_space from public;
grant execute on function move_space to homing_app;

-- Moving a space is a proposal of its own when it changes anything for
-- anyone else. It names where the space goes and what moving it would do,
-- as the person saw it, and never asks the admins.
alter table proposals
  drop constraint proposals_action_check,
  add constraint proposals_action_check check (action in (
    'add rule', 'change rule', 'remove rule', 'add space', 'change members', 'publish', 'share task', 'archive space', 'share space',
    'archive page', 'reopen page', 'add include', 'remove include', 'plan', 'send', 'run tool', 'move space'
  )),
  add constraint proposals_move_space check (action <> 'move space' or coalesce(
    not request and item_id is null and task_id is null and page_id is null and include_id is null and place_id is null
      and jsonb_typeof(change -> 'into') = 'string',
    false
  ));
