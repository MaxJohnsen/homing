-- A never-read list for a chat (spec §7, §8): a conversation the person
-- never wants read, a channel, a group conversation or a direct message, goes
-- on the list of their chat as a mailbox's senders and folders go on its
-- list, kept on the same row, for the account and the place, whether or not
-- the place is read in order. An entry names the conversation by the system's
-- id and shows by its name as Homing read it when it was added.

-- What's never read, as it's kept: as before, and a conversation by the
-- system's id, without spaces, with its name on one line.
create or replace function never_read_fits(entries jsonb) returns boolean
language sql immutable
as $$
  select jsonb_typeof(entries) = 'array' and jsonb_array_length(entries) <= 500 and not exists (
    select from jsonb_array_elements(entries) e
    where not coalesce(case
      when e ? 'sender' then length(e ->> 'sender') <= 254
        and e ->> 'sender' ~ '^([a-z0-9._%+''-]+@)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$'
      when e ? 'folder' then length(e ->> 'folder') between 1 and 200 and e ->> 'folder' !~ '[[:cntrl:]]' and e ->> 'folder' = btrim(e ->> 'folder')
      when e ? 'standard' then e ->> 'standard' ~ '^[a-z]{1,40}$'
      when e ? 'conversation' then length(e ->> 'conversation') between 1 and 200 and e ->> 'conversation' !~ '[[:cntrl:][:space:]]'
        and length(e ->> 'name') between 1 and 200 and e ->> 'name' !~ '[[:cntrl:]]' and e ->> 'name' = btrim(e ->> 'name')
    end, false)
  )
$$;

-- As before, and a conversation is the same by its id, whatever its name.
create or replace function change_never_read(place uuid, adding boolean, entry jsonb, start jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  was readings := reading_of(place);
  listed jsonb := coalesce(was.never_read, start);
  others jsonb;
  changed jsonb;
begin
  if not adding and not direct_edit() then
    raise exception 'only the person takes something off what is never read, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  others := (
    select coalesce(jsonb_agg(e order by n), '[]') from jsonb_array_elements(listed) with ordinality as x(e, n)
    where not coalesce(
      e ->> 'sender' = entry ->> 'sender' or lower(e ->> 'folder') = lower(entry ->> 'folder') or e ->> 'standard' = entry ->> 'standard'
        or e ->> 'conversation' = entry ->> 'conversation',
      false
    )
  );
  changed := case
    when not adding then others
    when others = listed then listed || (entry || jsonb_build_object('by', current_agent(), 'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
    else listed
  end;
  if changed = listed then
    return false;
  end if;
  update readings r set never_read = changed
  where (r.private_to, r.provider, r.tenant, r.account, r.kind, r.resource) = (was.private_to, was.provider, was.tenant, was.account, was.kind, was.resource);
  return true;
end
$$;

revoke execute on function change_never_read from public;
grant execute on function change_never_read to homing_app;
