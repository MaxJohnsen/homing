-- Connecting once (spec §7): a person connects an account from Connections,
-- their own list, and chooses the spaces their assistant uses it in. A
-- connection is its owner's alone, so connecting it takes no space, and
-- add_place, which already checks the space under the shared lock, is all
-- that decides where it's used. A connection may have no place, and is then
-- used nowhere. Nothing stored changes: connections and places are already
-- this shape.

drop function connect_account(uuid, text, text, text, text, text, text[]);

-- Connects an account, for the person signed in to the app: the account's
-- connection, made, or brought up to date when they sign in with it again.
-- Where it's used is up to add_place.
create function connect_account(provider text, tenant text, account text, address text, name text, scopes text[])
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
-- In the conflict target below, the account's fields name columns.
#variable_conflict use_column
declare
  me uuid := current_person_id();
  connection uuid;
begin
  if not direct_edit() then
    raise exception 'only a person connects an account, in Homing itself' using errcode = 'insufficient_privilege';
  end if;

  -- Two sign-ins with the same account at once make one connection: the second waits for the
  -- first, inserts nothing, and finds what the first made.
  insert into connections (person_id, provider, tenant, account, address, name, scopes)
  values (me, connect_account.provider, connect_account.tenant, connect_account.account, connect_account.address, connect_account.name, connect_account.scopes)
  on conflict (person_id, provider, tenant, account) where revoked_at is null do nothing
  returning id into connection;
  if connection is null then
    select c.id into connection from connections c
    where c.person_id = me and c.provider = connect_account.provider and c.tenant = connect_account.tenant
      and c.account = connect_account.account and c.revoked_at is null
    for update;
    update connections c
    set address = connect_account.address, name = connect_account.name, scopes = connect_account.scopes,
        status = 'connected', refreshed_at = now()
    where c.id = connection;
  end if;
  return connection;
end
$$;

-- Renames one of the person's own connections, such as a service they name
-- themselves, and its places in every space, for the person editing in
-- Homing itself. A name is 1 to 80 characters on one line, and differs from
-- those of their other connections to the same account's system and
-- directory, such as two accounts at one MCP server, which only their names
-- tell apart. The same refusal whether the connection doesn't exist or isn't
-- theirs.
create function rename_connection(connection uuid, name text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  found connections;
begin
  if not direct_edit() then
    raise exception 'only a person renames a connection, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  found := own_connection(connection);
  if name is null or char_length(name) not between 1 and 80 or name ~ '[[:cntrl:]]' then
    raise exception 'a connection''s name is 1 to 80 characters on one line' using errcode = 'check_violation';
  end if;
  if exists (
    select from connections c
    where c.person_id = found.person_id and c.provider = found.provider and c.tenant = found.tenant
      and c.id <> found.id and c.revoked_at is null and c.name = rename_connection.name
  ) then
    raise exception 'another connection of yours there has that name' using errcode = 'unique_violation';
  end if;
  update connections c set name = rename_connection.name where c.id = found.id;
  update places p set name = rename_connection.name where p.connection_id = found.id and p.removed_at is null;
end
$$;

revoke execute on function connect_account, rename_connection from public;
grant execute on function connect_account, rename_connection to homing_app;
