-- Sending mail the person approves (#173, spec §6 and §8). An assistant
-- writes an email as a draft in the person's own mailbox, at once, and
-- sending it is a proposal of its own kind, send, which only the person
-- approves. Approving sends exactly that draft, once, outside any
-- transaction, and the proposal records how it ended. What Homing did in a
-- place for the person is recorded with the item it acted on.

-- A send is about a draft in one of the person's own places, which it names,
-- and nothing else: never a request, never in a plan. How it ended: sending
-- from when it's approved, then sent, refused or unknown, when, and what
-- came of it, such as the sent email's reference or why it was refused.
-- While it waits, result says why the draft can't be sent any more, such as
-- that it was changed in Outlook, so it can only be declined.
alter table proposals
  add column place_id uuid references places (id) on delete cascade,
  add column outcome text check (outcome in ('sending', 'sent', 'refused', 'unknown')),
  add column outcome_at timestamptz,
  add column result text check (length(result) between 1 and 2000),
  drop constraint proposals_action_check,
  add constraint proposals_action_check check (action in (
    'add rule', 'change rule', 'remove rule', 'add space', 'change members', 'publish', 'share task', 'archive space', 'share space',
    'archive page', 'reopen page', 'add include', 'remove include', 'plan', 'send'
  )),
  add constraint proposals_send check ((action = 'send') = (place_id is not null) and (action <> 'send' or coalesce(
    not request and item_id is null and task_id is null and page_id is null and include_id is null,
    false
  ))),
  add constraint proposals_outcome check (
    (outcome is null or (action = 'send' and state = 'approved'))
    and (action <> 'send' or state <> 'approved' or outcome is not null)
    and (outcome is null) = (outcome_at is null)
  );

create index proposals_place on proposals (place_id) where place_id is not null;

-- A send names a place of the person's own, in its space, while it's there.
create function check_proposal_place() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not exists (
    select from places p
    where p.id = new.place_id and p.space_id = new.space_id and p.private_to = new.private_to and p.removed_at is null
  ) then
    raise exception 'that place isn''t yours in this space' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

create trigger check_proposal_place
before insert on proposals
for each row when (new.place_id is not null) execute function check_proposal_place();

-- How a send ends moves one way, for its own person only, as Homing acts for
-- them, never through an assistant: sending as they approve it, then sent,
-- refused or unknown, once. Before that, why the draft can't be sent may be
-- said once, which leaves it only to be declined.
create function check_send_outcome() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send' then
    raise exception 'only Homing, for the person it''s for, records how a send ends' using errcode = 'insufficient_privilege';
  end if;
  if new.outcome is not distinct from old.outcome then
    -- Why it can't be sent, while it waits.
    if not (old.state = 'open' and new.state = 'open' and old.outcome is null and old.result is null and new.result is not null) then
      raise exception 'that send can''t change so' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.outcome is null then
    -- Approving it, which the decision itself checks.
    if not (new.outcome = 'sending' and old.state = 'open' and new.state = 'approved' and old.result is null and new.result is null) then
      raise exception 'a send starts sending only as it''s approved' using errcode = 'check_violation';
    end if;
  elsif not (old.outcome = 'sending' and old.state = 'approved' and new.state = 'approved' and new.outcome in ('sent', 'refused', 'unknown')) then
    raise exception 'that send has ended already' using errcode = 'check_violation';
  end if;
  new.outcome_at := clock_timestamp();
  return new;
end
$$;

create trigger check_send_outcome
before update of outcome, result on proposals
for each row execute function check_send_outcome();

grant insert (place_id) on proposals to homing_app;
grant update (outcome, result) on proposals to homing_app;

-- What Homing did in a place, beside searching and reading it: the item it
-- acted on there, by the system's id, such as the email it moved or the
-- draft it wrote, and a link to it in the system's own app where there is
-- one. A use is recorded before the system is asked, so the item is added
-- once the system has done it, once, as the person, never through an
-- assistant. Sending a draft the person approved is a use of its own.
alter table connection_uses
  add column item text check (length(item) between 1 and 1024),
  add column link text check (link ~ '^https://' and length(link) <= 2048),
  drop constraint connection_uses_operation_check,
  add constraint connection_uses_operation_check
    check (operation in ('search', 'read', 'list', 'follow', 'send') or operation ~ '^[a-z][a-z0-9]*\.[A-Za-z][A-Za-z0-9]*$'),
  add constraint connection_uses_link check (link is null or item is not null);

create index connection_uses_done on connection_uses (place_id, used_at) where item is not null;

create policy done on connection_uses for update
using (private_to = current_person_id())
with check (private_to = current_person_id());

create function check_use_done() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.item is not null or new.item is null then
    raise exception 'what a use acted on is recorded once, by Homing for its owner' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

create trigger check_use_done
before update on connection_uses
for each row execute function check_use_done();

grant insert (id) on connection_uses to homing_app;
grant update (item, link) on connection_uses to homing_app;
