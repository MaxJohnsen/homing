-- A send that won't go leaves no draft behind (#184, spec §6). When an
-- email that waits for the person ends without being sent, withdrawn,
-- declined or expired, Homing moves its draft to Deleted Items, where the
-- person can get it back, if it's still as Homing wrote it, and records
-- what became of it: discarded; kept, since it was changed or moved in
-- Outlook; sent from Outlook; or gone, as when it was deleted there. A draft
-- left for the person to finish has no proposal, so this never touches one.

alter table proposals
  add column draft text check (draft in ('discarded', 'kept', 'sent', 'gone'));

-- Recorded once, for an email whose send ended without going, by Homing for
-- its own person, never through an assistant.
create function check_send_draft() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if current_person_id() is null or current_agent() is not null or old.private_to is distinct from current_person_id() or old.action <> 'send' or not (old.change ? 'mail') then
    raise exception 'only Homing, for the person it''s for, records what became of a draft' using errcode = 'insufficient_privilege';
  end if;
  if old.draft is not null or new.draft is null or not (old.state in ('rejected', 'withdrawn') or (old.state = 'open' and old.expires_at <= now())) then
    raise exception 'what became of a draft is recorded once its send ended without going' using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger check_send_draft
before update of draft on proposals
for each row execute function check_send_draft();

grant update (draft) on proposals to homing_app;

-- Moving such a draft to Deleted Items is a use of its own.
alter table connection_uses
  drop constraint connection_uses_operation_check,
  add constraint connection_uses_operation_check
    check (operation in ('search', 'read', 'list', 'follow', 'send', 'discard') or operation ~ '^[a-z][a-z0-9]*\.[A-Za-z][A-Za-z0-9]*$');
