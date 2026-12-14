// Making a space in your personal tree collaborative (spec §1): a deliberate conversion. It leaves
// the personal tree as a space of its own, or goes in a shared space you're an admin of, and
// exposes nothing by itself: everything in it stays yours until you share it. The guidance it had
// from the spaces above it in your personal tree stops applying, including what those spaces
// include from elsewhere, and you choose what becomes of its rules: included there only for you,
// added for everyone, or let go. Its skills are named, to add again where you need them.

import { personOf, type Session } from './db.ts';
import { addInclude, addRule, rulesFor, type Rule } from './guidance.ts';
import { modelProcessingOf } from './model.ts';
import { skillsFor } from './skills.ts';
import { accessibleSpaces, listSpaces, SpaceRefused, type Space } from './spaces.ts';

/** A rule that stops applying, and whether it's set outside your personal tree, in a space it includes. */
export type LeavingRule = Rule & { elsewhere: boolean };

/** What sharing the space would do, for its owner to decide. */
export interface Conversion {
  space: Space;
  /** The rules from the spaces above it in your personal tree, set there or included there, which stop applying once it leaves. */
  rulesLeaving: LeavingRule[];
  /** The skills from those spaces, which stop applying too. */
  skillsLeaving: { name: string; from: string | null }[];
  /** The shared spaces it can go in: those you're an admin of, with who has them now. */
  places: { id: string; name: string; label: string; people: number; above: boolean }[];
  /** Whether model processing is off in it, there or above it, which it stays once it's shared. */
  modelOff: boolean;
}

/** What becomes of the rules that stop applying: included there for you, added there for everyone, or let go. */
export type RulesLeaving = 'keep' | 'share' | 'drop';

/** What sharing a space in your personal tree would do, or undefined when it isn't one. */
export async function conversionOf(s: Session, spaceId: string): Promise<Conversion | undefined> {
  const spaces = await listSpaces(s);
  const space = spaces.find((candidate) => candidate.id === spaceId);
  if (!space?.privateTo || space.parentId === null) return undefined;
  const byId = new Map(spaces.map((candidate) => [candidate.id, candidate]));
  // The spaces above it in the personal tree, below the personal space, whose guidance stays there.
  const above = new Set<string>();
  for (let at = byId.get(space.parentId); at?.parentId; at = byId.get(at.parentId)) above.add(at.id);
  // Set there, or included there, from your personal tree or from elsewhere.
  const rulesLeaving = (await rulesFor(s, spaceId))
    .filter((rule) => above.has(rule.includedIn?.spaceId ?? rule.spaceId))
    .map((rule) => ({ ...rule, elsewhere: !byId.get(rule.spaceId)?.privateTo }));
  const skillsLeaving = (await skillsFor(s, spaceId))
    .filter((skill) => above.has(skill.includedIn?.spaceId ?? skill.spaceId))
    .map((skill) => ({ name: skill.name, from: skill.spaceName }));

  // Who has each shared space, as its Members shows them: its members and those of the spaces
  // above it until one is closed, and whether people above that you can't open have it too.
  const memberships = await s.tx<{ spaceId: string; personId: string }[]>`
    select space_id, person_id from memberships where space_id in (${accessibleSpaces(s)})
  `;
  const audience = (place: Space) => {
    const people = new Set<string>();
    let hidden = false;
    for (let at: Space | undefined = place; at; ) {
      for (const row of memberships) if (row.spaceId === at.id) people.add(row.personId);
      if (at.closed || !at.parentId) break;
      const next = byId.get(at.parentId);
      if (!next) hidden = true;
      at = next;
    }
    return { people: people.size, above: hidden };
  };
  const label = (place: Space) => {
    const names: string[] = [];
    for (let at = place.parentId ? byId.get(place.parentId) : undefined; at; at = at.parentId ? byId.get(at.parentId) : undefined) names.unshift(at.name);
    return names.length ? `${place.name}, in ${names.join(' › ')}` : place.name;
  };
  const places = spaces
    // An archived space takes no new ones.
    .filter((candidate) => !candidate.privateTo && candidate.admin && !candidate.archived)
    .map((place) => ({ id: place.id, name: place.name, label: label(place), ...audience(place) }));
  return { space, rulesLeaving, skillsLeaving, places, modelOff: (await modelProcessingOf(s, spaceId))?.on === false };
}

const sameName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'accent' }) === 0;

/**
 * Shares a space from your personal tree: it becomes a space of its own, or goes in a shared space
 * you're an admin of, open to everyone there or closed. Everything in it, and in the spaces under
 * it, stays only yours. The rules that stop applying are kept for you there, by including the
 * spaces they're set in only for you, so they stay live; or added there for everyone; or let go.
 * Added for everyone, the rules set in your personal tree are copied there, and a space elsewhere
 * that it included is included there for everyone, so each person gets its rules only if they can
 * open it, and never your own. A space with the same name where it would go is refused, as when
 * creating.
 */
export async function makeCollaborative(
  s: Session,
  spaceId: string,
  input: { in?: string; closed?: boolean; rules: RulesLeaving },
): Promise<Space> {
  // Held to the end, so what's checked here still holds when it moves.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.space_access'))`;
  const conversion = await conversionOf(s, spaceId);
  if (!conversion) throw new SpaceRefused('missing', 'There’s no space in your personal space to share there.');
  if (conversion.space.archived) throw new SpaceRefused('where', `${conversion.space.name} is archived. Reopen it before sharing it.`);
  const parent = input.in ? conversion.places.find((place) => place.id === input.in) : undefined;
  if (input.in && !parent) throw new SpaceRefused('where', 'It can go only in a shared space you’re an admin of.');
  const spaces = await listSpaces(s);
  const there = spaces.find((other) => other.id !== spaceId && !other.privateTo && other.parentId === (parent?.id ?? null) && sameName(other.name, conversion.space.name));
  if (there) {
    throw new SpaceRefused('name', `There’s already a space called ${there.name} ${parent ? `in ${parent.name}` : 'on its own'}. Rename this one first, or put it somewhere else.`, there);
  }
  await s.tx`select make_collaborative(${spaceId}::uuid, ${parent?.id ?? null}::uuid, ${input.closed === true})`;
  // Included where they're set, except a space it's in now, whose rules apply in it anyway.
  const above = new Set((await s.tx<{ id: string }[]>`select id from spaces_above(${spaceId}::uuid)`).map((row) => row.id));
  const include = async (from: string, shared: boolean) => {
    if (!above.has(from)) await addInclude(s, { spaceId, included: { space: from }, shared });
  };
  if (input.rules === 'keep') {
    for (const from of new Set(conversion.rulesLeaving.map((rule) => rule.spaceId))) await include(from, false);
  } else if (input.rules === 'share') {
    for (const rule of conversion.rulesLeaving.filter((leaving) => !leaving.elsewhere)) {
      await addRule(s, { spaceId, kind: rule.kind, body: rule.body, shared: true, onlyHere: rule.onlyHere });
    }
    for (const from of new Set(conversion.rulesLeaving.filter((leaving) => leaving.elsewhere).map((rule) => rule.spaceId))) await include(from, true);
  }
  const [space] = (await listSpaces(s)).filter((candidate) => candidate.id === spaceId);
  return space;
}

/**
 * Where a shared space came from in your personal tree, which only you can see, while sharing it is
 * the last time it moved. Sharing it is the one move that names no space it went to.
 */
export async function movedFrom(s: Session, spaceId: string): Promise<{ id: string; name: string } | null> {
  const [row] = await s.tx<{ movedFrom: string | null; movedTo: string | null }[]>`
    select moved_from, moved_to from space_moves where space_id = ${spaceId}::uuid order by moved_at desc limit 1
  `;
  if (row?.movedTo) return null;
  if (!row?.movedFrom) return null;
  const from = (await listSpaces(s)).find((space) => space.id === row.movedFrom && space.privateTo === personOf(s.principal));
  return from ? { id: from.id, name: from.parentId ? from.name : 'your personal space' } : null;
}
