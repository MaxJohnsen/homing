-- Changing a message on its card, and replacing one that waits (spec §6).
--
-- A chat has no drafts Homing can write, so the person changes the text of
-- a message on Homing's own card before Send. What they set is kept on the
-- proposal, in revised, only by the person directly, never through an
-- assistant, and only in the change that marks it approved and sending, so
-- a lost answer is looked for by the text that went. What was proposed
-- stays as it was.
--
-- An assistant changes a message that waits by proposing it again for the
-- same place: the new one withdraws the one that waits there, which says
-- what replaced it. Only a send that waits is replaced, only by a newer send
-- of the same person's from the same place, as part of withdrawing it.

alter table proposals
  add column revised text check (length(revised) between 1 and 4000),
  add column replaced_by uuid references proposals (id);

create function check_revised() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if not direct_edit() or old.private_to is distinct from current_person_id() or old.action <> 'send' then
    raise exception 'only the person it''s for changes what a send says, never an assistant' using errcode = 'insufficient_privilege';
  end if;
  if old.revised is not null or new.revised is null
     or not (old.state = 'open' and old.outcome is null and old.result is null and new.state = 'approved' and new.outcome = 'sending') then
    raise exception 'what a send says changes only as it''s sent' using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger check_revised
before update of revised on proposals
for each row when (old.revised is distinct from new.revised)
execute function check_revised();

create function check_replaced() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or old.private_to is distinct from current_person_id() or old.action <> 'send' then
    raise exception 'only the person it''s for, or their assistant, replaces what they send' using errcode = 'insufficient_privilege';
  end if;
  if old.replaced_by is not null or new.replaced_by is null or old.state <> 'open' or new.state <> 'withdrawn' or not exists (
    select from proposals x
    where x.id = new.replaced_by and x.id <> old.id and x.private_to = old.private_to and x.place_id = old.place_id
      and x.action = 'send' and x.state = 'open' and x.created_at >= old.created_at
  ) then
    raise exception 'a send is replaced only by a newer one for the same place, as it''s withdrawn' using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger check_replaced
before update of replaced_by on proposals
for each row when (old.replaced_by is distinct from new.replaced_by)
execute function check_replaced();

grant update (revised, replaced_by) on proposals to homing_app;
