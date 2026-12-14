-- Running a service's tool the person decides (spec §7). A tool that
-- doesn't run at once, asked with arguments, waits for the person as a
-- proposal of its own kind, run tool, on their private side of the
-- service's space: it names the place, and holds the tool's name, its
-- fingerprint as the server listed it then, whether the server marks it as
-- only reading, the start of its description, and the arguments as the
-- assistant gave them. Only the person decides it, as they send an email:
-- running it, once or always, marks it approved and sending, then records
-- how it ended, once: sent for ran, refused, or unknown. While it waits,
-- result may say once why it can't run any more, such as that the tool
-- changed since it was shown, which leaves it only to be declined.
--
-- What the server answered is kept for the assistant to read, and only
-- Homing keeps it, for the person, as the call ends. Housekeeping clears it
-- a day after the call, leaving how it ended.

alter table proposals
  add column answer jsonb check (jsonb_typeof(answer) = 'object' and octet_length(answer::text) <= 200000),
  drop constraint proposals_action_check,
  add constraint proposals_action_check check (action in (
    'add rule', 'change rule', 'remove rule', 'add space', 'change members', 'publish', 'share task', 'archive space', 'share space',
    'archive page', 'reopen page', 'add include', 'remove include', 'plan', 'send', 'run tool'
  )),
  drop constraint proposals_send,
  add constraint proposals_send check ((action in ('send', 'run tool')) = (place_id is not null) and (action not in ('send', 'run tool') or coalesce(
    not request and item_id is null and task_id is null and page_id is null and include_id is null,
    false
  ))),
  drop constraint proposals_outcome,
  add constraint proposals_outcome check (
    (outcome is null or (action in ('send', 'run tool') and state = 'approved'))
    and (action not in ('send', 'run tool') or state <> 'approved' or outcome is not null)
    and (outcome is null) = (outcome_at is null)
  ),
  -- A tool by a name Homing takes, as it was listed, with its arguments.
  add constraint proposals_run check (action <> 'run tool' or coalesce(
    change->'tool'->>'name' ~ '^[A-Za-z0-9_.-]{1,128}$' and change->'tool'->>'fingerprint' ~ '^[0-9a-f]{64}$'
      and jsonb_typeof(change->'tool'->'onlyReads') = 'boolean' and jsonb_typeof(change->'tool'->'arguments') = 'object',
    false
  )),
  add constraint proposals_answer check (answer is null or (action = 'run tool' and outcome in ('sent', 'refused')));

create index proposals_answers on proposals (outcome_at) where answer is not null;

-- A send, or a tool to run, names a place of the person's own, in its
-- space, while it's there: for a tool, one of their services.
create or replace function check_proposal_place() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not exists (
    select from places p
    where p.id = new.place_id and p.space_id = new.space_id and p.private_to = new.private_to and p.removed_at is null
      and (new.action <> 'run tool' or p.kind = 'service')
  ) then
    raise exception 'that place isn''t yours in this space' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

-- How a send, or a run, ends moves one way, for its own person only, as
-- Homing acts for them, never through an assistant: sending as they
-- approve it, then sent, refused or unknown, once. Before that, why it
-- can't go or run any more may be said once, which leaves it only to be
-- declined.
create or replace function check_send_outcome() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action not in ('send', 'run tool') then
    raise exception 'only Homing, for the person it''s for, records how a send or a run ends' using errcode = 'insufficient_privilege';
  end if;
  if new.outcome is not distinct from old.outcome then
    -- Why it can't go or run, while it waits.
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

-- Keeps what a service answered a run, or said as it refused it, for the
-- assistant to read: only Homing, for the person it's for, never through
-- an assistant, once, in the transaction that records how the run ended.
-- Homing's role can't write it otherwise. Whether it was kept.
create function keep_answer(proposal uuid, said jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null then
    raise exception 'only Homing, for the person it''s for, keeps what a service answered' using errcode = 'insufficient_privilege';
  end if;
  update proposals p set answer = keep_answer.said
  where p.id = keep_answer.proposal and p.private_to = current_person_id() and p.space_id in (select accessible_spaces())
    and p.action = 'run tool' and p.state = 'approved' and p.outcome in ('sent', 'refused') and p.answer is null
    and p.outcome_at >= now();
  return found;
end
$$;

revoke execute on function keep_answer from public;
grant execute on function keep_answer to homing_app;

-- Housekeeping also clears what services answered once the call is a day
-- old, leaving how it ended, in the same sweep: sets that never meet, so
-- one statement does all of it.
create or replace function forget_old_uses() returns integer
language sql security definer set search_path = public, pg_temp
as $$
  with forgotten as (delete from connection_uses where used_at < now() - interval '90 days' returning 1),
       calls as (delete from assistant_calls where at < now() - interval '90 days' returning 1),
       words as (
         update assistant_calls set request = null, answer = null, cut_from = null
         where at >= now() - interval '90 days' and at < now() - interval '30 days' and (request is not null or answer is not null)
         returning 1
       ),
       answers as (update proposals set answer = null where answer is not null and outcome_at < now() - interval '24 hours' returning 1)
  select ((select count(*) from forgotten) + (select count(*) from calls) + (select count(*) from words) + (select count(*) from answers))::integer
$$;
