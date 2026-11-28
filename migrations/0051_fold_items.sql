-- Several items replaced with one (spec §3 and §10). A person's assistant
-- replaces items of its own on their private side, on one page, that tell one
-- story, with one new item. The new item replaces the first of them, as any
-- replacement does. Each of the others gets a removal that replaces it and
-- names the item it was folded into, so it stops being current by the one
-- rule there is for that: something the reader sees replaces it. It leaves
-- the page, and stays in the new item's history. Nothing is deleted.

-- The item a removal folded the one it replaces into, on the same page, as
-- what a replacement replaces is. Only on someone's own side.
alter table content
  add column folded_into uuid,
  add constraint content_folded_into foreign key (folded_into, page_id) references content (id, page_id),
  add constraint content_folded check (folded_into is null or (kind = 'removed' and private_to is not null));

create index content_folded_into on content (folded_into) where folded_into is not null;

grant insert (folded_into) on content to homing_app;

-- On a knowledge page, a removal is only of an item folded into another, and
-- only there is one folded.
create or replace function check_guidance() returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  page_type text := (select type from pages where id = new.page_id);
begin
  if not new.kind = any (case page_type
    when 'guidance' then array['requirement', 'preference', 'removed']
    when 'skill' then array['title', 'file', 'removed']
    when 'overview' then array['text']
    else array['title', 'text', 'removed']
  end) or (new.folded_into is not null) <> (new.kind = 'removed' and page_type is distinct from 'guidance' and page_type is distinct from 'skill') then
    raise exception 'that kind of item doesn''t belong on this page' using errcode = 'check_violation';
  end if;
  if page_type = 'skill' and not new.reaches_down then
    raise exception 'a skill applies in the spaces below its own' using errcode = 'check_violation';
  end if;
  if page_type in ('guidance', 'skill') then
    if not direct_edit() then
      raise exception 'only people change guidance' using errcode = 'insufficient_privilege';
    end if;
    if new.private_to is null and not exists (
      select from space_access a
      where a.space_id = new.space_id and a.person_id = current_person_id() and a.admin
    ) then
      raise exception 'only admins change shared guidance' using errcode = 'insufficient_privilege';
    end if;
  elsif new.reaches_down then
    raise exception 'knowledge never reaches down' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

-- Folding an item into another is replacing it on the writer's own side: the
-- same rule as for text, of text they see that's theirs back to its first
-- version, into another current text item of theirs on the page that itself
-- replaced one of theirs, so it's never on the shared side.
create or replace function check_replacement() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if not exists (
    select from content replaced
    where replaced.id = new.supersedes
      and case new.kind
        when 'text' then
          replaced.kind = 'text'
          and (new.private_to is not null or replaced.private_to is null)
          and (
            (current_agent() is null and current_space_id() is null)
            or not by_person(replaced.written_by, replaced.agent, replaced.imported)
            or (current_agent() is not null and new.private_to = current_person_id() and replaced.private_to is null
                and own_text(replaced.written_by, replaced.agent, replaced.imported))
          )
        when 'removed' then
          replaced.private_to is not distinct from new.private_to
          and replaced.reaches_down = new.reaches_down
          and (new.folded_into is null or (
            replaced.kind = 'text'
            and ((current_agent() is null and current_space_id() is null) or not by_person(replaced.written_by, replaced.agent, replaced.imported))
            and exists (select from content f where f.id = first_of(replaced.id) and f.private_to = new.private_to)
            and new.folded_into <> new.supersedes
            and exists (
              select from content joined
              join content earlier on earlier.id = joined.supersedes and earlier.private_to = new.private_to
              where joined.id = new.folded_into and joined.kind = 'text' and joined.private_to = new.private_to and joined.page_id = new.page_id
                and not exists (select from content later where later.supersedes = joined.id)
            )
          ))
        else false
      end
  ) then
    raise exception 'that item can''t be replaced' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;

-- What the item that replaced several with one rests on outside the exports
-- they were imported from: what each of them did, added up, since carrying
-- each one's citations keeps only one count. An earlier version counts what
-- its item does, so only the items themselves are counted. Only for the
-- person's own item, and theirs on its page, as carry_citations.
create function carry_sources_elsewhere(fold uuid) returns void
language sql security definer set search_path = public, pg_temp
as $$
  with folded as (
    select (f.imported ->> 'sourcesElsewhere')::integer as n
    from content t
    join content f on f.id = t.supersedes or f.id in (select m.supersedes from content m where m.folded_into = t.id)
    where t.id = fold and t.private_to = current_person_id() and t.written_by is not distinct from current_person_id()
      and t.space_id in (select accessible_spaces())
      and exists (select from content m where m.folded_into = t.id)
      and f.page_id = t.page_id and f.private_to = current_person_id() and f.imported ? 'sourcesElsewhere'
  )
  update content t set imported = coalesce(t.imported, '{}') || jsonb_build_object('sourcesElsewhere', (select sum(n) from folded))
  where t.id = fold and exists (select from folded)
$$;

revoke execute on function carry_sources_elsewhere from public;
grant execute on function carry_sources_elsewhere to homing_app;

-- Writes a batch of an import as 0038 has it, with what each removal folded
-- the item it replaces into.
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

  insert into sources (id, space_id, private_to, reference, excerpt, written_by, agent, created_at, imported)
  select (s ->> 'id')::uuid, (s ->> 'space')::uuid, case when (s ->> 'private')::boolean then me end, s ->> 'reference', s ->> 'excerpt',
         null, null, not_later((s ->> 'createdAt')::timestamptz), coalesce(s -> 'imported', '{}') || jsonb_build_object('import', import)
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

  -- Citations of what this import brought.
  insert into citations (content_id, source_id)
  select (x ->> 'item')::uuid, (x ->> 'source')::uuid from jsonb_array_elements(coalesce(batch -> 'citations', '[]')) x;
  if exists (
    select from jsonb_array_elements(coalesce(batch -> 'citations', '[]')) x
    where not exists (select from content c where c.id = (x ->> 'item')::uuid and c.space_id = any (made))
       or not exists (select from sources s where s.id = (x ->> 'source')::uuid and s.space_id = any (made))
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
