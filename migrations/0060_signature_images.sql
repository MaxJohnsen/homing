-- A signature as the person writes it in their email, formatting and
-- images included (spec §6). Homing finds the signature their sent emails
-- share and keeps it as they save it: its text, as before, and its HTML,
-- or none for one they wrote as plain text, with the images it shows, each
-- by the content id its HTML names it by. The images are as private as the
-- signature: only the person reads them, never through an assistant, and
-- only they set them, with the signature, in Homing itself.

alter table signatures add column html text check (length(html) between 1 and 50000);

create table signature_images (
  private_to uuid not null,
  provider text not null,
  tenant text not null,
  account text not null,
  kind text not null,
  resource text not null,
  position smallint not null check (position between 1 and 5),
  content_id text not null check (content_id ~ '^[A-Za-z0-9._-]{1,64}@homing$'),
  content_type text not null check (content_type in ('image/png', 'image/jpeg', 'image/gif')),
  bytes bytea not null check (octet_length(bytes) between 1 and 204800),
  primary key (private_to, provider, tenant, account, kind, resource, position),
  unique (private_to, provider, tenant, account, kind, resource, content_id),
  foreign key (private_to, provider, tenant, account, kind, resource)
    references signatures (private_to, provider, tenant, account, kind, resource) on delete cascade
);

alter table signature_images enable row level security;

create policy own on signature_images for select
using (private_to = current_person_id() and current_agent() is null);

grant select on signature_images to homing_app;

-- Sets the signature of one of the person's own places, as before, now
-- with its HTML and images, each {id, type, bytes} with its bytes in
-- base64, in the order it shows them. A plain-text signature has neither.
drop function set_signature(uuid, text);

create function set_signature(place uuid, signature text, html text default null, images jsonb default '[]')
returns void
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
  if jsonb_typeof(images) <> 'array' or ((signature is null or html is null) and jsonb_array_length(images) > 0) then
    raise exception 'only a signature with HTML shows images' using errcode = 'check_violation';
  end if;
  if signature is null then
    delete from signatures g
    where (g.private_to, g.provider, g.tenant, g.account, g.kind, g.resource) = (owner, of_provider, of_tenant, of_account, of_kind, of_resource);
    return;
  end if;
  insert into signatures (private_to, provider, tenant, account, kind, resource, text, html)
  values (owner, of_provider, of_tenant, of_account, of_kind, of_resource, signature, set_signature.html)
  on conflict (private_to, provider, tenant, account, kind, resource) do update set text = excluded.text, html = excluded.html, changed_at = now();
  delete from signature_images i
  where (i.private_to, i.provider, i.tenant, i.account, i.kind, i.resource) = (owner, of_provider, of_tenant, of_account, of_kind, of_resource);
  insert into signature_images (private_to, provider, tenant, account, kind, resource, position, content_id, content_type, bytes)
  select owner, of_provider, of_tenant, of_account, of_kind, of_resource, image.position, image.value ->> 'id', image.value ->> 'type', decode(image.value ->> 'bytes', 'base64')
  from jsonb_array_elements(images) with ordinality as image (value, position);
end
$$;

revoke execute on function set_signature from public;
grant execute on function set_signature to homing_app;
