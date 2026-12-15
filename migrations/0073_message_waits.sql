-- A message waits a day, and ends sooner when its owner answered (spec §6).
--
-- Every proposal waits 7 days. A send whose kind goes stale sooner, such as
-- a message, gets an earlier expiry as it's made: only a send, only later
-- than now, and never later than the 7 days every proposal has. Left out,
-- it's those 7 days, as before.
--
-- Any send that waits may end taken over, not only an email: for a message,
-- its owner wrote where it goes themselves, or the message it answers was
-- changed or deleted. Each kind says what taken over means, by what became
-- of it, sent, kept or gone. Still only Homing ends one, for the person it's
-- for, never through an assistant, and only while it waits. What a message
-- was checked against, such as the newest message where it goes when it was
-- proposed, is held with it, as an email's draft is, and never changes.

alter table proposals alter column expires_at drop default;

create function check_expiry() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if new.expires_at is null then
    new.expires_at := clock_timestamp() + interval '7 days';
  elsif new.action <> 'send' or new.expires_at <= clock_timestamp() or new.expires_at > clock_timestamp() + interval '7 days' then
    raise exception 'only a send waits less, and never more than 7 days' using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger check_expiry
before insert on proposals
for each row execute function check_expiry();

grant insert (expires_at) on proposals to homing_app;

-- As before, and taken over is for any send that waits.
create or replace function check_decision() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if pg_trigger_depth() > 1 and new.space_created is null and old.space_created is not null
     and new.state = old.state and new.decided_in is not distinct from old.decided_in
     and not exists (select from spaces x where x.id = old.space_created) then
    return new;
  end if;
  -- Taken over: only Homing, for the person it's for, never through an assistant, and only a send that waits, with what became of it.
  if new.state = 'taken over' then
    if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send' then
      raise exception 'only Homing, for the person it''s for, ends a send they took over' using errcode = 'insufficient_privilege';
    end if;
    if old.state <> 'open' or old.expires_at <= clock_timestamp() or old.outcome is not null or new.draft is null or new.draft not in ('sent', 'kept', 'gone') then
      raise exception 'only a send that waits is taken over, with what became of it' using errcode = 'check_violation';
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

-- What became of an email's draft is recorded once its send ended without
-- going, as before; what became of any send is recorded as the person takes
-- it over.
create or replace function check_send_draft() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send'
     or not (old.change ? 'mail' or new.state = 'taken over') then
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
