-- Documents (#177, spec §3 and §5): a whole file a person keeps as evidence,
-- such as a meeting's transcript, to search, read a stretch at a time and cite.
-- A document is a source whose excerpt is the whole file, marked by its name.
-- It's only ever its owner's, on their private side of a space, and never
-- shared: the existing policy on sources already keeps it theirs alone, and
-- the constraint below makes a shared one impossible. Nothing is deleted:
-- only the person removes one, in Homing, and only they put it back.

alter table sources
  -- The file's name, set only for a document.
  add column name text,
  -- The fingerprint of the file's bytes, its text in UTF-8.
  add column sha256 bytea,
  -- The document this one is a newer version of.
  add column replaces uuid references sources (id),
  -- When the person removed it, if they did.
  add column removed_at timestamptz,
  -- For a passage, what knowledge cites of a document: the document Homing found its words in. Only
  -- that path sets it, and it never changes, so whether a source is a passage, and of which document,
  -- is this and nothing else.
  add column passage_of uuid references sources (id),
  add constraint document check (
    (name is null and sha256 is null and replaces is null and removed_at is null)
    or (name is not null and sha256 is not null and private_to is not null and passage_of is null
        and length(name) between 1 and 200 and name !~ '[[:cntrl:]]'
        and octet_length(excerpt) between 1 and 1048576)
  ),
  -- A passage is its owner's alone, as the document it's from is.
  add constraint passage check (passage_of is null or private_to is not null),
  -- So "long means a document" is a fact every reader of excerpt can rely on.
  add constraint excerpt_short check (name is not null or length(excerpt) <= 20000) not valid;

-- PostgreSQL's parser skips whatever reads as a tag, such as a speaker in a subtitle file,
-- <v Gunnar Lie>, so angle brackets are spaces to it. One character for one, so a place in the text
-- it marks is the same place in the text as written.
alter table sources alter column search set expression as (to_tsvector('simple', translate(excerpt, '<>', '  ')));

-- The same file once for each person in a space, however it was removed or
-- replaced since, so sending it again never brings one back. Per person, so
-- someone else's copy of it never collides with theirs, which would show it.
create unique index sources_document_content on sources (space_id, private_to, sha256) where name is not null;
create index sources_documents on sources (space_id, private_to, created_at desc) where name is not null;
create index sources_replaces on sources (replaces) where replaces is not null;
create index sources_passage_of on sources (passage_of) where passage_of is not null;

-- Written once, as everything on sources is: homing_app updates none of it.
grant insert (name, sha256, replaces, passage_of) on sources to homing_app;

-- An item cites what was kept from a document, never the document itself.
alter policy visible on citations
using (exists (select from content where content.id = citations.content_id))
with check (
  exists (
    select from content
    where content.id = citations.content_id and content.kind = 'text' and content.written_by is not distinct from current_person_id()
      and (content.private_to is not null or current_agent() is null or current_person_id() is null)
  )
  and exists (select from sources where sources.id = citations.source_id and sources.name is null)
);

-- The one definition of a current document: not removed, and no newer version
-- of it, however many versions on, that isn't removed. Removing the newest
-- version makes the newest one before it that isn't removed current again, and
-- removing an earlier one changes nothing. It runs as its caller, who sees only
-- their own.
create function document_current(document uuid) returns boolean
language sql stable
as $$
  select exists (select from sources d where d.id = document and d.name is not null and d.removed_at is null)
     and not exists (
       with recursive later (id, removed) as (
         select n.id, n.removed_at is not null from sources n where n.replaces = document
         union all
         select n.id, n.removed_at is not null from sources n join later on n.replaces = later.id
       )
       select from later where not removed
     )
$$;

-- A new document is the person's own, never a routine's, and its fingerprint
-- is of its text. What it replaces is a current document of theirs in the
-- same space, and no other current one of theirs there has its name, in any
-- case, except the one it replaces. An import's comes as it was: what it
-- replaces came before it, in the same space. Theirs in a space stay under
-- 100 MB, removed and replaced ones included, since they're kept. Under a lock
-- for the person and the space, so two at once can't both pass.
create function check_document() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
begin
  if me is null or new.private_to is distinct from me then
    raise exception 'a document is only ever its owner''s' using errcode = 'insufficient_privilege';
  end if;
  if new.sha256 <> sha256(convert_to(new.excerpt, 'UTF8')) then
    raise exception 'a document''s fingerprint is of its text' using errcode = 'check_violation';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('homing.documents ' || new.space_id || ' ' || me, 0));
  if new.imported is null then
    if new.replaces is not null and not exists (
      select from sources d where d.id = new.replaces and d.space_id = new.space_id and d.private_to = me and document_current(d.id)
    ) then
      raise exception 'a newer version replaces a current document of the person''s own in its space' using errcode = 'insufficient_privilege';
    end if;
    if exists (
      select from sources d
      where d.space_id = new.space_id and d.private_to = me and d.name is not null and lower(d.name) = lower(new.name)
        and d.id is distinct from new.replaces and document_current(d.id)
    ) then
      raise exception 'the person has a document with that name there' using errcode = 'unique_violation';
    end if;
  elsif new.replaces is not null and not exists (
    select from sources d where d.id = new.replaces and d.space_id = new.space_id and d.private_to = me and d.name is not null
  ) then
    raise exception 'an import replaces only a document it brought before' using errcode = 'insufficient_privilege';
  end if;
  if octet_length(new.excerpt) + (
    select coalesce(sum(octet_length(d.excerpt)), 0) from sources d where d.space_id = new.space_id and d.private_to = me and d.name is not null
  ) > 100 * 1024 * 1024 then
    -- Apart from the search index's own limit, 54000, which a text with too many different words reaches.
    raise exception 'the person''s documents in a space stay under 100 MB' using errcode = 'configuration_limit_exceeded';
  end if;
  return new;
end
$$;

create trigger check_document
before insert on sources
for each row when (new.name is not null)
execute function check_document();

-- A passage is kept from a document of the writer's own, in the same space,
-- and is theirs alone, as the document is. An import's points to a document it
-- brought, which is in a space it made.
create function check_passage() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
begin
  if me is null or new.private_to is distinct from me or not exists (
    select from sources d where d.id = new.passage_of and d.name is not null and d.space_id = new.space_id and d.private_to = me
  ) then
    raise exception 'a passage is kept from a document of the person''s own, in its space, and is theirs' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

create trigger check_passage
before insert on sources
for each row when (new.passage_of is not null)
execute function check_passage();

-- Removes one of the person's own documents, whichever version, or puts back
-- one they removed, for the person in Homing only, never an assistant. Nothing
-- is deleted. A line of versions keeps at most one current, and current ones
-- keep their names apart. Removing the current version brings back the newest
-- one before it that isn't removed, unless another current document of theirs
-- there has that one's name. Putting one back keeps every version that isn't
-- removed in one line, newer or older than it, and then, if it's current, no
-- other current one there may have its name. Says what happened: done,
-- unchanged, none (nothing of theirs, as for one that doesn't exist),
-- replaced (another version took its place since), or name, with the name
-- that's taken.
create function set_document_removed(document uuid, removed boolean, out outcome text, out taken text)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  me uuid := current_person_id();
  doc sources;
  back uuid;
  older uuid[];
  newer uuid[];
  line uuid[];
begin
  if not direct_edit() then
    raise exception 'only the person removes or puts back a document, in Homing itself' using errcode = 'insufficient_privilege';
  end if;
  select * into doc from sources s
  where s.id = document and s.name is not null and s.private_to = me and s.space_id in (select accessible_spaces());
  if not found then
    outcome := 'none';
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('homing.documents ' || doc.space_id || ' ' || me, 0));
  if removed then
    if doc.removed_at is not null then
      outcome := 'unchanged';
      return;
    end if;
    if document_current(doc.id) then
      with recursive earlier (id, depth) as (
        select doc.replaces, 1 where doc.replaces is not null
        union all
        select d.replaces, earlier.depth + 1 from sources d join earlier on d.id = earlier.id where d.replaces is not null
      )
      select d.id, d.name into back, taken from earlier join sources d on d.id = earlier.id
      where d.removed_at is null order by earlier.depth limit 1;
      if back is not null and exists (
        select from sources d
        where d.space_id = doc.space_id and d.private_to = me and d.name is not null and lower(d.name) = lower(taken)
          and d.id <> doc.id and d.id <> back and document_current(d.id)
      ) then
        outcome := 'name';
        return;
      end if;
      taken := null;
    end if;
    update sources set removed_at = clock_timestamp() where id = doc.id;
  else
    if doc.removed_at is null then
      outcome := 'unchanged';
      return;
    end if;
    -- Its line of versions: it and those before it, oldest last, it and those after it, and all of them.
    with recursive up (id, depth) as (
      select doc.id, 0
      union all
      select d.replaces, up.depth + 1 from sources d join up on d.id = up.id where d.replaces is not null
    )
    select array_agg(up.id order by up.depth) into older from up;
    with recursive down (id) as (
      select doc.id
      union all
      select n.id from sources n join down on n.replaces = down.id
    )
    select array_agg(down.id) into newer from down;
    with recursive whole (id) as (
      select older[cardinality(older)]
      union all
      select n.id from sources n join whole on n.replaces = whole.id
    )
    select array_agg(whole.id) into line from whole;
    if exists (select from sources d where d.id = any (line) and d.removed_at is null and d.id <> all (older) and d.id <> all (newer)) then
      outcome := 'replaced';
      return;
    end if;
    -- Current once it's back, a current one of theirs there may not have its name.
    if not exists (select from sources d where d.id = any (newer) and d.id <> doc.id and d.removed_at is null)
       and exists (
         select from sources d
         where d.space_id = doc.space_id and d.private_to = me and d.name is not null and lower(d.name) = lower(doc.name)
           and d.id <> all (older) and document_current(d.id)
       ) then
      outcome := 'name';
      taken := doc.name;
      return;
    end if;
    update sources set removed_at = null where id = doc.id;
  end if;
  outcome := 'done';
end
$$;

revoke execute on function set_document_removed from public;
grant execute on function set_document_removed to homing_app;

-- Writes a batch of an import as 0051 has it, with a document's name,
-- fingerprint, the earlier one it replaces, and whether it was removed, and
-- the document a passage is kept from.
create or replace function import_load(import uuid, batch jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp set plan_cache_mode = auto set enable_seqscan = off
as $$
declare
  me uuid := current_person_id();
  made uuid[] := import_under_way(import);
  load integer;
  n integer;
begin
  update imports set loaded = loaded + 1 where id = import returning loaded into load;

  insert into pages (id, space_id, type, created_at, archived_at, imported)
  select (p ->> 'id')::uuid, (p ->> 'space')::uuid, p ->> 'type', not_later((p ->> 'createdAt')::timestamptz),
         not_later((p ->> 'archivedAt')::timestamptz), coalesce(p -> 'imported', '{}') || jsonb_build_object('import', import)
  from jsonb_array_elements(coalesce(batch -> 'pages', '[]')) with ordinality as e(p, ord)
  where (p ->> 'space')::uuid = any (made)
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'pages', '[]')) then
    raise exception 'an import writes only into its own spaces' using errcode = 'insufficient_privilege';
  end if;

  -- One at a time, in order, so a newer version of a document, or a passage of one, comes after it.
  insert into sources (id, space_id, private_to, reference, excerpt, written_by, agent, created_at, imported, name, sha256, replaces, removed_at, passage_of)
  select (s ->> 'id')::uuid, (s ->> 'space')::uuid, case when (s ->> 'private')::boolean then me end, s ->> 'reference', s ->> 'excerpt',
         null, null, not_later((s ->> 'createdAt')::timestamptz), coalesce(s -> 'imported', '{}') || jsonb_build_object('import', import),
         s -> 'document' ->> 'name', decode(s -> 'document' ->> 'sha256', 'hex'), (s -> 'document' ->> 'replaces')::uuid,
         not_later((s -> 'document' ->> 'removedAt')::timestamptz), (s ->> 'passageOf')::uuid
  from jsonb_array_elements(coalesce(batch -> 'sources', '[]')) with ordinality as e(s, ord)
  where (s ->> 'space')::uuid = any (made)
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'sources', '[]')) then
    raise exception 'an import writes only into its own spaces' using errcode = 'insufficient_privilege';
  end if;

  -- In the order they were written, so what replaced something comes after it.
  insert into content (id, page_id, space_id, private_to, kind, path, body, supersedes, folded_into, reaches_down, published_from, published_at,
                       written_by, agent, created_at, updated_at, imported, import_load)
  select (i ->> 'id')::uuid, (i ->> 'page')::uuid, (i ->> 'space')::uuid, case when (i ->> 'private')::boolean then me end, i ->> 'kind', i ->> 'path', i ->> 'body',
         (i ->> 'supersedes')::uuid, (i ->> 'foldedInto')::uuid, coalesce((i ->> 'reachesDown')::boolean, false), (i ->> 'publishedFrom')::uuid, not_later((i ->> 'publishedAt')::timestamptz),
         null, null, not_later((i ->> 'createdAt')::timestamptz), not_later((i ->> 'writtenAt')::timestamptz),
         coalesce(i -> 'imported', '{}') || jsonb_build_object('import', import), load
  from jsonb_array_elements(coalesce(batch -> 'items', '[]')) with ordinality as e(i, ord)
  where (i ->> 'space')::uuid = any (made)
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'items', '[]')) then
    raise exception 'an import writes only into its own spaces' using errcode = 'insufficient_privilege';
  end if;
  -- What an item was shared from is one of the person's own on its page, from this import.
  if exists (
    select from jsonb_array_elements(coalesce(batch -> 'items', '[]')) i
    where i ->> 'publishedFrom' is not null
      and not exists (
        select from content c
        where c.id = (i ->> 'publishedFrom')::uuid and c.page_id = (i ->> 'page')::uuid and c.private_to = me and c.space_id = any (made)
      )
  ) then
    raise exception 'an import shares only what it brings' using errcode = 'insufficient_privilege';
  end if;

  -- Citations of what this import brought, never of a document itself.
  insert into citations (content_id, source_id)
  select (x ->> 'item')::uuid, (x ->> 'source')::uuid from jsonb_array_elements(coalesce(batch -> 'citations', '[]')) x;
  if exists (
    select from jsonb_array_elements(coalesce(batch -> 'citations', '[]')) x
    where not exists (select from content c where c.id = (x ->> 'item')::uuid and c.space_id = any (made))
       or not exists (select from sources s where s.id = (x ->> 'source')::uuid and s.space_id = any (made) and s.name is null)
  ) then
    raise exception 'an import cites only what it brings' using errcode = 'insufficient_privilege';
  end if;

  -- Earlier versions of what this import brought, of the kind it is, in its space, and private
  -- whenever their item is.
  insert into revisions (content_id, space_id, private_to, body, written_by, agent, written_at, replaced_at, imported)
  select c.id, c.space_id, case when (r ->> 'private')::boolean or c.private_to is not null then me end, r ->> 'body', null, null,
         not_later((r ->> 'writtenAt')::timestamptz), not_later((r ->> 'replacedAt')::timestamptz),
         coalesce(r -> 'imported', '{}') || jsonb_build_object('import', import)
  from jsonb_array_elements(coalesce(batch -> 'revisions', '[]')) with ordinality as e(r, ord)
  join content c on c.id = (r ->> 'item')::uuid and c.space_id = any (made) and c.kind = r ->> 'kind'
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'revisions', '[]')) then
    raise exception 'an import keeps the history only of what it brings' using errcode = 'insufficient_privilege';
  end if;

  -- The collection and the page are in the row's space, by their keys.
  insert into gathered (collection_id, page_id, space_id, private_to, added_by, agent, created_at, imported)
  select (g ->> 'collection')::uuid, (g ->> 'page')::uuid, (g ->> 'space')::uuid, case when (g ->> 'private')::boolean then me end, null, null,
         not_later((g ->> 'createdAt')::timestamptz), coalesce(g -> 'imported', '{}') || jsonb_build_object('import', import)
  from jsonb_array_elements(coalesce(batch -> 'gathered', '[]')) with ordinality as e(g, ord)
  where (g ->> 'space')::uuid = any (made)
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'gathered', '[]')) then
    raise exception 'an import gathers only what it brings' using errcode = 'insufficient_privilege';
  end if;

  insert into page_archives (page_id, archived, person_id, agent, at, imported)
  select p.id, (a ->> 'archived')::boolean, null, null, not_later((a ->> 'at')::timestamptz), coalesce(a -> 'imported', '{}') || jsonb_build_object('import', import)
  from jsonb_array_elements(coalesce(batch -> 'pageArchives', '[]')) with ordinality as e(a, ord)
  join pages p on p.id = (a ->> 'page')::uuid and p.space_id = any (made)
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'pageArchives', '[]')) then
    raise exception 'an import archives only what it brings' using errcode = 'insufficient_privilege';
  end if;

  insert into tasks (id, space_id, private_to, title, description, due, done_at, written_by, agent, created_at, updated_at, imported)
  select (t ->> 'id')::uuid, (t ->> 'space')::uuid, case when (t ->> 'private')::boolean then me end, t ->> 'title', t ->> 'description',
         (t ->> 'due')::date, not_later((t ->> 'doneAt')::timestamptz), null, null,
         not_later((t ->> 'createdAt')::timestamptz), not_later((t ->> 'updatedAt')::timestamptz),
         coalesce(t -> 'imported', '{}') || jsonb_build_object('import', import)
  from jsonb_array_elements(coalesce(batch -> 'tasks', '[]')) with ordinality as e(t, ord)
  where (t ->> 'space')::uuid = any (made)
  order by ord;
  get diagnostics n = row_count;
  if n <> jsonb_array_length(coalesce(batch -> 'tasks', '[]')) then
    raise exception 'an import writes only into its own spaces' using errcode = 'insufficient_privilege';
  end if;
end
$$;

-- Takes out a step of an import as 0038 has it. A document that replaces
-- another, and a passage, let go of what they point to first, a step at a
-- time, so sources go out in any order.
create or replace function import_take_out(import uuid, step integer) returns boolean
language plpgsql security definer set search_path = public, pg_temp set plan_cache_mode = auto set enable_seqscan = off
as $$
declare
  made uuid[] := array(select space_id from importing where import_id = import);
  newest integer;
begin
  if not exists (select from imports i where i.id = import and not i.done) then
    return true;
  end if;
  update imports set touched_at = clock_timestamp() where id = import;
  step := greatest(step, 1);
  delete from includes where id = any (array(select id from includes where space_id = any (made) limit step));
  if found then return false; end if;
  delete from tasks where id = any (array(select id from tasks where space_id = any (made) limit step));
  if found then return false; end if;
  delete from page_archives where ctid = any (array(
    select a.ctid from page_archives a join pages p on p.id = a.page_id where p.space_id = any (made) limit step
  ));
  if found then return false; end if;
  delete from gathered where ctid = any (array(select ctid from gathered where space_id = any (made) limit step));
  if found then return false; end if;
  delete from revisions where ctid = any (array(select ctid from revisions where space_id = any (made) limit step));
  if found then return false; end if;
  -- An import cites only sources it brings.
  delete from citations where ctid = any (array(
    select ci.ctid from sources s join citations ci on ci.source_id = s.id where s.space_id = any (made) limit step
  ));
  if found then return false; end if;
  -- The last load whose items are still in, found by its number, then the one before it.
  loop
    select loaded into newest from imports where id = import;
    exit when newest = 0;
    delete from content where space_id = any (made) and import_load = newest;
    if found then return false; end if;
    update imports set loaded = newest - 1 where id = import;
  end loop;
  delete from content where space_id = any (made);
  if found then return false; end if;
  update sources set replaces = null, passage_of = null
  where id = any (array(select id from sources where space_id = any (made) and (replaces is not null or passage_of is not null) limit step));
  if found then return false; end if;
  delete from sources where id = any (array(select id from sources where space_id = any (made) limit step));
  if found then return false; end if;
  delete from pages where id = any (array(select id from pages where space_id = any (made) limit step));
  if found then return false; end if;

  delete from importing where import_id = import;
  delete from memberships where space_id = any (made);
  delete from space_access where space_id = any (made);
  delete from imports where id = import;
  delete from spaces where id = any (made);
  return true;
end
$$;
