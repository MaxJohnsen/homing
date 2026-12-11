-- A send the person took over in Outlook ends (spec §6). Once an email that
-- waits for the person is no longer exactly as Homing wrote it, sent from
-- Outlook, changed there, or deleted or moved out of Drafts, it's theirs:
-- Homing ends its proposal, taken over, and records what it found of the
-- draft, sent, kept or gone. Homing never moves, deletes or sends that draft.

alter table proposals
  drop constraint proposals_state_check,
  add constraint proposals_state_check check (state in ('open', 'requested', 'approved', 'rejected', 'withdrawn', 'taken over'));

create or replace function check_decision() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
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

-- What became of a draft is recorded once its send ended without going,
-- or as the person takes it over.
create or replace function check_send_draft() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send' or not (old.change ? 'mail') then
    raise exception 'only Homing, for the person it''s for, records what became of a draft' using errcode = 'insufficient_privilege';
  end if;
  if old.draft is not null or new.draft is null or not (
    old.state in ('rejected', 'withdrawn') or (old.state = 'open' and old.expires_at <= now()) or (old.state = 'open' and new.state = 'taken over')
  ) then
    raise exception 'what became of a draft is recorded once its send ended without going' using errcode = 'check_violation';
  end if;
  return new;
end
$$;

-- When Homing first found an email's draft missing while it waits, as Graph
-- says of one being sent, before its copy is in Sent Items. Homing ends it as
-- deleted or moved only once a look at least ten minutes later still doesn't
-- find it, and forgets this once it does. Only Homing, for the person, never
-- through an assistant, and only while it waits; the time is the database's.
alter table proposals add column missing_since timestamptz;

create function check_draft_missing() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send' or not (old.change ? 'mail') then
    raise exception 'only Homing, for the person it''s for, records that a draft is missing' using errcode = 'insufficient_privilege';
  end if;
  if old.state <> 'open' or old.outcome is not null then
    raise exception 'a draft is missing only while its email waits' using errcode = 'check_violation';
  end if;
  if new.missing_since is not null then
    new.missing_since := coalesce(old.missing_since, clock_timestamp());
  end if;
  return new;
end
$$;

create trigger check_draft_missing
before update of missing_since on proposals
for each row when (old.missing_since is distinct from new.missing_since)
execute function check_draft_missing();

grant update (missing_since) on proposals to homing_app;
