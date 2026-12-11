-- A signature for each mailbox, kept in Homing (spec §6). Microsoft gives
-- no way to Outlook's own, so the person sets one in Homing, and Homing adds
-- it below the text it writes in that mailbox. It's the person's own, on
-- their private side: only they read it, as Homing does for them, never
-- through an assistant, and only they set it, in Homing itself. It's kept
-- by the account and the mailbox, as what's never read there is, so it
-- outlasts the mailbox being removed from a space or connected again.

create table signatures (
  private_to uuid not null references people (id) on delete cascade,
  provider text not null,
  tenant text not null,
  account text not null,
  kind text not null,
  resource text not null,
  text text not null check (length(text) between 1 and 1000),
  changed_at timestamptz not null default now(),
  primary key (private_to, provider, tenant, account, kind, resource)
);

alter table signatures enable row level security;

create policy own on signatures for select
using (private_to = current_person_id() and current_agent() is null);

grant select on signatures to homing_app;

-- Sets the signature of one of the person's own places, in a space they can
-- open, through a live connection of theirs, or takes it away with none, as
-- the person does only in Homing itself. The same refusal whether the place
-- doesn't exist or isn't theirs.
create function set_signature(place uuid, signature text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  owner uuid;
  of_provider text;
  of_tenant text;
  of_account text;
  of_kind text;
  of_resource text;
begin
  if not direct_edit() or current_agent() is not null then
    raise exception 'only the person sets a signature, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  select p.private_to, c.provider, c.tenant, c.account, p.kind, p.resource
  into owner, of_provider, of_tenant, of_account, of_kind, of_resource
  from places p join connections c on c.id = p.connection_id
  where p.id = set_signature.place and p.private_to = current_person_id() and c.person_id = current_person_id()
    and p.removed_at is null and c.revoked_at is null and p.space_id in (select accessible_spaces());
  if owner is null then
    raise exception 'there is no such place' using errcode = 'insufficient_privilege';
  end if;
  if signature is null then
    delete from signatures g
    where (g.private_to, g.provider, g.tenant, g.account, g.kind, g.resource) = (owner, of_provider, of_tenant, of_account, of_kind, of_resource);
  else
    insert into signatures (private_to, provider, tenant, account, kind, resource, text)
    values (owner, of_provider, of_tenant, of_account, of_kind, of_resource, signature)
    on conflict (private_to, provider, tenant, account, kind, resource) do update set text = excluded.text, changed_at = now();
  end if;
  return;
end
$$;

revoke execute on function set_signature from public;
grant execute on function set_signature to homing_app;
