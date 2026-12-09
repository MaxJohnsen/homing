-- A record of each call an assistant makes (#183, spec §10), so how assistants
-- use Homing can be studied. Like the record of each use of a connection, it's
-- its person's own: only they read it, and it's kept for 90 days. By default
-- it holds the call's shape, never its words: which tool and action, the space
-- it resolved to, how long it took and how large its answer was, which inputs
-- were given and how long each was, how it ended, with a fixed name for a
-- refusal, and how much the answer held of each kind. Only when whoever runs
-- Homing asks for it does a record keep the inputs as given and the answer.

create table assistant_calls (
  id uuid primary key default gen_random_uuid(),
  private_to uuid not null references people (id) on delete cascade,
  -- When the call came: the record is written once its answer is sent.
  at timestamptz not null,
  -- Which of the assistant's sessions, by an id of its own that holds nothing else, and the call's number in it.
  session text not null check (length(session) between 1 and 100),
  nth integer not null check (nth >= 1),
  -- The assistant, as its client names itself in MCP, or as it connected when it didn't.
  client text check (length(client) between 1 and 100),
  client_version text check (length(client_version) between 1 and 100),
  tool text not null check (tool ~ '^[a-z][a-z_]{0,39}$'),
  -- For act, the action, such as mail.send.
  action text check (action ~ '^[a-z][a-z_]{0,39}(\.[a-z][a-z_]{0,39})?$'),
  -- The space it resolved to, when there was one, which may since be gone.
  space_id uuid,
  ms integer not null check (ms >= 0),
  bytes integer not null check (bytes >= 0),
  -- Unanswered when the assistant went away before the answer reached it.
  outcome text not null check (outcome in ('answered', 'refused', 'failed', 'unanswered')),
  -- Which refusal, by its short fixed name, as Homing names them in calls.ts.
  refusal text check (refusal ~ '^[a-z]+( [a-z]+)*$' and length(refusal) <= 40),
  -- The shape of what was asked, and the counts of what the answer held.
  asked jsonb not null,
  held jsonb not null,
  -- Only when ASSISTANT_CALLS is full: the inputs as given, and the answer's text,
  -- each cut to 200 KB, with the full size in bytes of each that was cut.
  request jsonb,
  answer text,
  cut_from jsonb,
  constraint assistant_calls_refusal check ((refusal is null) = (outcome <> 'refused'))
);

-- Each person's in order, and the oldest of anyone's, which the clean-up finds by when.
create index assistant_calls_private_to on assistant_calls (private_to, at);
create index assistant_calls_at on assistant_calls (at);

alter table assistant_calls enable row level security;

create policy own on assistant_calls for select
using (private_to = current_person_id());

-- Written by Homing for the person, never while an assistant acts.
create policy record on assistant_calls for insert
with check (private_to = current_person_id() and current_agent() is null);

-- Kept as written: Homing's role can't change or delete one.
grant select, insert (private_to, at, session, nth, client, client_version, tool, action, space_id, ms, bytes, outcome, refusal, asked, held, request, answer, cut_from)
  on assistant_calls to homing_app;

-- Uses are kept for 90 days, a connection's and an assistant's calls alike.
-- Housekeeping forgets older ones, anyone's, which is all this does.
create or replace function forget_old_uses() returns integer
language sql security definer set search_path = public, pg_temp
as $$
  with forgotten as (delete from connection_uses where used_at < now() - interval '90 days' returning 1),
       calls as (delete from assistant_calls where at < now() - interval '90 days' returning 1)
  select ((select count(*) from forgotten) + (select count(*) from calls))::integer
$$;
