import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Session } from './db.ts';
import { applying, applyingAlready, inclusionColumns, inclusionJoin, withInclusion, type Inclusion } from './guidance.ts';
import { checkSpace, current, insertItem, itemColumns, sideOf, termsOf, visible, visibleContent, wordsIn, type Item } from './knowledge.ts';
import { placesFor } from './places.ts';
import { accessibleSpaces, listSpaces } from './spaces.ts';

/** A file in a skill's folder, such as SKILL.md or references/tone.md. */
export interface SkillFile {
  path: string;
  body: string;
}

export interface Skill {
  pageId: string;
  name: string;
  description: string;
  spaceId: string;
  /** The name of the skill's space, or null when the viewer can't open it. */
  spaceName: string | null;
  privateTo: string | null;
  /** For a skill another space's guidance includes, the include that brings it. Null for one set where it applies. */
  includedIn: Inclusion | null;
}

/** The largest file Homing keeps in a skill for now, so it can still be searched. */
const largest = 512 * 1024;

/**
 * Reads a skill folder in the Agent Skills format: a SKILL.md with a name
 * and a description, and any other files. Hidden files, such as .DS_Store,
 * are skipped and listed. Homing keeps only text files up to 512 KB for
 * now, and doesn't follow links, so a folder with anything else is refused
 * as a whole, naming what it can't keep.
 */
export async function readSkillFolder(folder: string): Promise<{ files: SkillFile[]; skipped: string[] }> {
  const files: SkillFile[] = [];
  const skipped: string[] = [];
  const refused = { links: [] as string[], binary: [] as string[], large: [] as string[] };
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (path.split('/').some((part) => part.startsWith('.'))) skipped.push(path);
    else if (!entry.isFile()) refused.links.push(path);
    else {
      const bytes = await readFile(join(folder, path));
      const body = asText(bytes);
      if (body === undefined) refused.binary.push(path);
      else if (bytes.length > largest) refused.large.push(path);
      else files.push({ path, body });
    }
  }
  const problems = [
    refused.binary.length && `These aren't text: ${refused.binary.sort().join(', ')}.`,
    refused.large.length && `These are larger than 512 KB: ${refused.large.sort().join(', ')}.`,
    refused.links.length && `These are links, which Homing doesn't follow: ${refused.links.sort().join(', ')}.`,
  ].filter(Boolean);
  if (problems.length) {
    throw new Error(`Homing keeps only text files up to 512 KB in skills for now. ${problems.join(' ')}`);
  }
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), skipped: skipped.sort() };
}

/** A skill's folder as an assistant gets it: its page reference, its name and its files. */
export interface SkillFolder {
  pageId: string;
  name: string;
  files: SkillFile[];
}

/**
 * Homing's own skills, each a SKILL.md folder in its skills folder, read once as Homing starts,
 * with a page reference made from its name. Nothing of them is kept in the database, so a new
 * version of one applies with the next start.
 */
const homingSkills: SkillFolder[] = await Promise.all(
  (await readdir(fileURLToPath(new URL('../skills/', import.meta.url)), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(async (entry) => {
      const { files } = await readSkillFolder(join(entry.parentPath, entry.name));
      const { name } = describe(files);
      const hash = createHash('sha256').update(`homing skill ${name}`).digest('hex');
      const pageId = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
      return { pageId, name, files };
    }),
);

/** One of Homing's own skills, by its reference. */
export function homingSkill(pageId: string): SkillFolder | undefined {
  return homingSkills.find((skill) => skill.pageId === pageId);
}

/** The skill that says how to learn from a kind of place, by the kind: one of Homing's own. */
const learningSkills = new Map([['mailbox', 'learn-from-a-mailbox']]);

/** Homing's own skills offered to everyone, wherever they are, as a skill in their personal space is. */
const everywhere = ['onboard-a-project', 'organize-a-space'];

/**
 * One of Homing's own skills, by its name, as it applies in a space: one the person has with its
 * name, which replaces Homing's as it would any skill, or else Homing's.
 */
async function homingSkillIn(s: Session, name: string, spaceId: string): Promise<{ name: string; pageId: string } | undefined> {
  return (await skillsFor(s, spaceId)).find((skill) => skill.name === name) ?? homingSkills.find((skill) => skill.name === name);
}

/** The skill that says how to learn from a kind of place, as it applies in the place's space. */
export async function learningSkill(s: Session, kind: string, spaceId: string): Promise<{ name: string; pageId: string } | undefined> {
  const name = learningSkills.get(kind);
  return name ? homingSkillIn(s, name, spaceId) : undefined;
}

/** The skill that says how to organize a space's pages into collections, as it applies in the space. */
export function organizingSkill(s: Session, spaceId: string): Promise<{ name: string; pageId: string } | undefined> {
  return homingSkillIn(s, 'organize-a-space', spaceId);
}

/**
 * The skills offered to the person's assistant, each once, as readSkill reads it: those it can get
 * by reference, but not one in a space they see archived, as far as they can see, nor one that
 * skillsFor doesn't give in its own space, since another with its name is used there instead.
 * Then Homing's own that are offered to them.
 */
export async function offeredSkills(s: Session): Promise<SkillFolder[]> {
  const archived = new Set((await listSpaces(s)).filter((space) => space.archived).map((space) => space.id));
  const skills = (await skillFolders(s)).filter((skill) => !archived.has(skill.spaceId));
  const used = new Map<string, Set<string>>();
  for (const spaceId of new Set(skills.map((skill) => skill.spaceId))) {
    used.set(spaceId, new Set((await skillsFor(s, spaceId)).map((skill) => skill.pageId)));
  }
  return [...skills.filter((skill) => used.get(skill.spaceId)!.has(skill.pageId)), ...(await offeredHomingSkills(s))];
}

/** A skill the person's assistant can get by its reference, offered or not: any readSkill reads, and Homing's own that are offered. */
export async function offeredSkill(s: Session, pageId: string): Promise<SkillFolder | undefined> {
  if (homingSkill(pageId)) return (await offeredHomingSkills(s)).find((skill) => skill.pageId === pageId);
  return (await skillFolders(s, pageId))[0];
}

/**
 * Homing's own skills that are offered to the person, each in the spaces it's offered in, unless a
 * skill of theirs with its name applies there instead: the one that says how to learn from a kind of
 * place, as context offers it, where one of its kind is connected and working, and the ones offered
 * everywhere, in their personal space, since what applies there applies everywhere.
 */
async function offeredHomingSkills(s: Session): Promise<SkillFolder[]> {
  const personal = (await listSpaces(s)).find((space) => space.privateTo !== null && space.parentId === null);
  const where = [
    ...(await placesFor(s))
      .filter((place) => place.status === 'connected' && learningSkills.has(place.kind))
      .map((place) => ({ name: learningSkills.get(place.kind)!, spaceId: place.space })),
    ...(personal ? everywhere.map((name) => ({ name, spaceId: personal.id })) : []),
  ];
  const offered = new Set<string>();
  for (const { name, spaceId } of where) {
    const skill = await homingSkillIn(s, name, spaceId);
    if (skill && homingSkill(skill.pageId)) offered.add(skill.pageId);
  }
  return homingSkills.filter((skill) => offered.has(skill.pageId));
}

/**
 * Saves a skill in a space, or updates the one with the same name on the
 * same side: changed files keep what they said before, and files no longer
 * in the folder are removed. Only a person editing directly can, and a
 * shared skill needs an admin. A skill reaches the spaces below its own.
 */
export async function saveSkill(s: Session, input: { spaceId: string; files: SkillFile[]; shared?: boolean }) {
  const { name } = describe(input.files);
  const privateTo = sideOf(s, input.shared);
  await checkSpace(s, input.spaceId, input.shared);

  const [existing] = await s.tx<{ pageId: string }[]>`
    select t.page_id from content t
    join pages p on p.id = t.page_id and p.type = 'skill'
    where t.space_id = ${input.spaceId}::uuid and t.kind = 'title' and t.body = ${name}
      and t.private_to is not distinct from ${privateTo}::uuid and ${visible(s, 't')} and ${current(s, 't')}
  `;
  const pageId = existing?.pageId ?? randomUUID();
  const item = { pageId, spaceId: input.spaceId, privateTo, reachesDown: true };
  if (!existing) {
    await s.tx`insert into pages (id, space_id, type) values (${pageId}::uuid, ${input.spaceId}::uuid, 'skill')`;
    await insertItem(s, { ...item, kind: 'title', body: name });
  }

  const stored = await s.tx<Item[]>`
    select ${itemColumns(s)} from content
    where page_id = ${pageId}::uuid and kind = 'file' and private_to is not distinct from ${privateTo}::uuid
      and ${visible(s, 'content')} and ${current(s, 'content')}
  `;
  const changed: string[] = [];
  const added: string[] = [];
  for (const file of input.files) {
    const before = stored.find((candidate) => candidate.path === file.path);
    if (!before) {
      await insertItem(s, { ...item, kind: 'file', path: file.path, body: file.body });
      added.push(file.path);
    } else if (before.body !== file.body) {
      await s.tx`update content set body = ${file.body} where id = ${before.id}::uuid`;
      changed.push(file.path);
    }
  }
  const removed = stored.filter((file) => !input.files.some((candidate) => candidate.path === file.path));
  for (const file of removed) {
    await insertItem(s, { ...item, kind: 'removed', body: '', supersedes: file.id });
  }
  return { pageId, name, created: !existing, added, changed, removed: removed.map((file) => file.path!) };
}

/**
 * Removes a skill, with all its files, for everyone it reaches. It stays in
 * the history, and an inherited skill with the same name applies again.
 */
export async function removeSkill(s: Session, pageId: string): Promise<boolean> {
  const items = await s.tx<Item[]>`
    select ${itemColumns(s)} from content
    where page_id = ${pageId}::uuid and page_id in (select id from pages where type = 'skill')
      and kind in ('title', 'file') and ${visible(s, 'content')} and ${current(s, 'content')}
  `;
  for (const item of items) {
    await insertItem(s, { ...item, kind: 'removed', body: '', supersedes: item.id, path: null });
  }
  return items.some((item) => item.kind === 'title');
}

/**
 * The skills that apply in a space, by name. A skill in a more specific
 * space replaces an inherited one with the same name, personal skills are
 * the least specific, and between equally specific ones the private one
 * wins. One a space's guidance includes counts as set in that space, after
 * the skills set there. The agent picks the ones a task needs by their
 * descriptions.
 */
export async function skillsFor(s: Session, spaceId: string): Promise<Skill[]> {
  const used = new Set<string>();
  return (await applyingSkills(s, spaceId)).filter((skill) => !used.has(skill.name) && used.add(skill.name));
}

/** A skill that applies in a space, and whether another with its name is used there instead. */
export interface SkillHere extends Skill {
  /** Whether the person's assistant gets this one here. */
  used: boolean;
  /** For one that's used, the ones with its name it replaces; for one that isn't, the one used instead. */
  others: { pageId: string; spaceName: string | null }[];
}

/**
 * Every skill that applies in a space, including the ones a closer skill with the same name
 * replaces, in the order skillsFor picks them: by name, the closest first, and between equally
 * close ones the one set there before an included one, and the private one.
 */
export async function skillsHere(s: Session, spaceId: string): Promise<SkillHere[]> {
  const skills = await applyingSkills(s, spaceId);
  return skills.map((skill) => {
    const named = skills.filter((other) => other.name === skill.name);
    const used = named[0] === skill;
    const others = used ? named.slice(1) : [named[0]];
    return { ...skill, used, others: others.map(({ pageId, spaceName }) => ({ pageId, spaceName })) };
  });
}

/** Every skill that applies in a space, each once, where it is closest, in the order skillsFor picks them. */
async function applyingSkills(s: Session, spaceId: string): Promise<Skill[]> {
  const rows = await s.tx<(Omit<Skill, 'description' | 'includedIn'> & { skillMd: string | null; includeId: string | null; includeSpace: string | null; includeSpaceName: string | null; includePersonal: boolean; includeShared: boolean })[]>`
    ${applying(s, spaceId)}
    select r.page_id, r.name, r.space_id, sp.name as space_name, r.private_to, f.body as skill_md, ${inclusionColumns(s)}
    from (
      select t.page_id, t.body as name, t.space_id, t.private_to, a.distance,
             null::uuid as include_id, null::uuid as include_space, null::uuid as include_private
      from applies a
      join content t on t.space_id = a.space_id and t.kind = 'title'
      join pages p on p.id = t.page_id and p.type = 'skill'
      where ${visibleContent(s, 't')} and ${current(s, 't')}
      union all
      -- What an include brings is read as the viewer, from a space they can open.
      select t.page_id, t.body, t.space_id, t.private_to, i.distance, i.include_id, i.include_space, i.include_private
      from included i
      join content t on t.page_id = i.skill_id and t.kind = 'title'
      join pages p on p.id = t.page_id and p.type = 'skill'
      where ${visible(s, 't')} and ${current(s, 't')}
    ) r
    join lateral (
      select f.body from content f
      where f.page_id = r.page_id and f.kind = 'file' and f.path = 'SKILL.md'
        and f.private_to is not distinct from r.private_to
        and ${visibleContent(s, 'f')} and ${current(s, 'f')}
      order by f.created_at
      limit 1
    ) f on true
    left join spaces sp on sp.id = r.space_id and sp.id in (${accessibleSpaces(s)})
    ${inclusionJoin(s, 'r')}
    order by r.name, r.distance, r.include_id is not null, r.include_private is null, r.private_to is null
  `;
  const seen = new Set<string>();
  return rows
    .filter((row) => !seen.has(row.pageId) && seen.add(row.pageId))
    .map(({ skillMd, ...skill }) => ({ ...withInclusion(skill), description: frontmatter(skillMd ?? '').description ?? '' }));
}

/**
 * The skills the person can see whose name or description has one of the words, matched the way
 * search matches them: longer words by how they start. A skill's other text holds many common
 * words, so a match there alone doesn't count. In the order search ranks them.
 */
export async function skillsMatching(s: Session, words: string, limit = 3): Promise<{ pageId: string; spaceId: string; name: string; description: string }[]> {
  const terms = await termsOf(s, words);
  if (!terms) return [];
  const rows = await s.tx<{ pageId: string; spaceId: string; name: string; skillMd: string }[]>`
    select t.page_id, t.space_id, t.body as name, f.body as skill_md
    from content f
    join pages p on p.id = f.page_id and p.type = 'skill' and not p.archived
    join content t on t.page_id = f.page_id and t.kind = 'title' and t.private_to is not distinct from f.private_to
    where f.kind = 'file' and f.path = 'SKILL.md' and f.search @@ to_tsquery('simple', ${terms})
      and ${visibleContent(s, 'f')} and ${current(s, 'f')} and ${visibleContent(s, 't')} and ${current(s, 't')}
    order by ts_rank(f.search, to_tsquery('simple', ${terms}), 1) desc
    limit 20
  `;
  return rows
    .map(({ skillMd, ...skill }) => ({ ...skill, description: frontmatter(skillMd).description ?? '' }))
    .filter((skill) => wordsIn(`${skill.name} ${skill.description}`, words) > 0)
    .slice(0, limit);
}

/**
 * What the person could include in a space: the other spaces they can open whose rules don't
 * apply there already, and the skills set in those spaces. Each says where it is, and whether
 * it's only theirs, which can be included only for them.
 */
export async function includable(s: Session, spaceId: string) {
  const spaces = await listSpaces(s);
  const space = spaces.find((candidate) => candidate.id === spaceId);
  if (!space) return undefined;
  const byId = new Map(spaces.map((candidate) => [candidate.id, candidate]));
  const personal = (candidate: (typeof spaces)[number]) => candidate.privateTo !== null && candidate.parentId === null;
  // "Website, in Acme", or "Writing, in your personal space", as New space says where a space is.
  const label = (candidate: (typeof spaces)[number]) => {
    const above: string[] = [];
    for (let at = candidate.parentId ? byId.get(candidate.parentId) : undefined; at; at = at.parentId ? byId.get(at.parentId) : undefined) {
      above.unshift(personal(at) ? 'your personal space' : at.name);
    }
    return above.length ? `${candidate.name}, in ${above.join(' › ')}` : candidate.name;
  };
  const applies = await applyingAlready(s, spaces, space);
  const others = spaces.filter((candidate) => !applies.has(candidate.id));
  const skills = others.length
    ? await s.tx<{ id: string; name: string; spaceId: string; privateTo: string | null; skillMd: string | null }[]>`
        select t.page_id as id, t.body as name, t.space_id, t.private_to, f.body as skill_md
        from content t
        join pages p on p.id = t.page_id and p.type = 'skill'
        left join lateral (
          select f.body from content f
          where f.page_id = t.page_id and f.kind = 'file' and f.path = 'SKILL.md' and f.private_to is not distinct from t.private_to
            and ${visible(s, 'f')} and ${current(s, 'f')}
          limit 1
        ) f on true
        where t.kind = 'title' and t.space_id in ${s.tx(others.map((candidate) => candidate.id))} and ${visible(s, 't')} and ${current(s, 't')}
        order by t.body, t.created_at
      `
    : [];
  return {
    spaces: others
      .map((candidate) => ({ id: candidate.id, name: candidate.name, label: label(candidate), onlyYours: candidate.privateTo !== null }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    skills: skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: frontmatter(skill.skillMd ?? '').description ?? '',
      from: label(byId.get(skill.spaceId)!),
      onlyYours: skill.privateTo !== null,
    })),
  };
}

/** A skill as its own page shows it: what it does, its instructions and its other files. */
export interface SkillView extends Skill {
  /** SKILL.md without its frontmatter. */
  instructions: string;
  files: SkillFile[];
  /** Skills with its name from the spaces above its own, which it replaces there. */
  replaces: { pageId: string; spaceName: string | null }[];
}

/** A skill the person's assistant can get, whether its space is one they can open or one above. */
export async function readSkill(s: Session, pageId: string): Promise<SkillView | undefined> {
  const [title] = await skillFolders(s, pageId);
  if (!title) return undefined;
  const { files } = title;
  const skillMd = files.find((file) => file.path === 'SKILL.md')?.body ?? '';
  const [space] = await s.tx<{ name: string }[]>`
    select name from spaces where id = ${title.spaceId}::uuid and id in (${accessibleSpaces(s)})
  `;
  // In its own space it replaces the ones with its name that come after it.
  const named = (await skillsHere(s, title.spaceId)).filter((other) => other.name === title.name);
  const above = named.slice(named.findIndex((other) => other.pageId === pageId) + 1);
  return {
    pageId,
    name: title.name,
    description: frontmatter(skillMd).description ?? '',
    spaceId: title.spaceId,
    spaceName: space?.name ?? null,
    privateTo: title.privateTo,
    includedIn: null,
    instructions: skillMd.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '').trim(),
    files: files.filter((file) => file.path !== 'SKILL.md'),
    replaces: above.map(({ pageId: other, spaceName }) => ({ pageId: other, spaceName })),
  };
}

/**
 * The skills the person's assistant can get by reference, or the one with this reference, by name,
 * each with its files on one side: the person's own where they have it, or else the shared one.
 */
async function skillFolders(s: Session, pageId?: string) {
  return s.tx<(SkillFolder & { spaceId: string; privateTo: string | null })[]>`
    select t.page_id, t.name, t.space_id, t.private_to, coalesce((
      select json_agg(json_build_object('path', f.path, 'body', f.body) order by f.path) from content f
      where f.page_id = t.page_id and f.kind = 'file' and f.private_to is not distinct from t.private_to
        and ${visibleContent(s, 'f')} and ${current(s, 'f')}
    ), '[]') as files
    from (
      select distinct on (title.page_id) title.page_id, title.body as name, title.space_id, title.private_to
      from content title
      join pages p on p.id = title.page_id and p.type = 'skill'
      where title.kind = 'title' and ${pageId === undefined ? s.tx`true` : s.tx`title.page_id = ${pageId}::uuid`}
        and ${visibleContent(s, 'title')} and ${current(s, 'title')}
      order by title.page_id, title.private_to is null
    ) t
    order by t.name, t.page_id
  `;
}

/** The name and description of a skill, from the frontmatter of its SKILL.md. */
function describe(files: SkillFile[]): { name: string; description: string } {
  const skillMd = files.find((file) => file.path === 'SKILL.md');
  if (!skillMd) throw new Error('A skill needs a SKILL.md file.');
  const { name, description } = frontmatter(skillMd.body);
  if (!name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) {
    throw new Error('SKILL.md needs a name in its frontmatter, in lowercase letters, numbers and hyphens, such as status-report.');
  }
  if (!description || description.length > 1024) {
    throw new Error('SKILL.md needs a description of up to 1024 characters in its frontmatter, saying what the skill does and when to use it.');
  }
  return { name, description };
}

/** A SKILL.md's name and description, from its frontmatter, where it has them. */
export function frontmatter(skillMd: string): { name?: string; description?: string } {
  const yaml = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(skillMd)?.[1];
  try {
    const fields = yaml ? parse(yaml) : undefined;
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
    return { name: text(fields?.name), description: text(fields?.description) };
  } catch {
    return {};
  }
}

/** The file's text, or undefined when it isn't text. */
function asText(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
