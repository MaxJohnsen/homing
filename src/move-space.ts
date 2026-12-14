// Moving a space (spec §1): within the person's personal tree, or from a shared space they're an
// admin of into another they're an admin of. Where a space is decides who has it, who looks after it
// through a space above, which rules and skills reach it, and whether it's archived, so all of that
// is worked out first, as the person can see it, and said before anything moves. Everything in it,
// and in the spaces in it, goes with it.

import { personOf, type Session } from './db.ts';
import { rulesFor, type Rule, type RuleKind } from './guidance.ts';
import { modelProcessingOf } from './model.ts';
import { skillsFor, skillsHere, type Skill } from './skills.ts';
import { listSpaces, sameName, SpaceRefused, spaceView, type Space } from './spaces.ts';

/** Someone a move changes something for. */
export interface Someone {
  id: string;
  name: string;
}

/** A rule that starts or stops applying, with where it's set: a space, by name when the person can open it, and the space that includes it, if one does. */
export interface MovedRule {
  id: string;
  kind: RuleKind;
  text: string;
  from: string | null;
  personal: boolean;
  included: string | null;
  shared: boolean;
}

/** A skill that starts or stops applying, with where it's set, as for a rule. */
export interface MovedSkill {
  pageId: string;
  name: string;
  from: string | null;
  included: string | null;
  shared: boolean;
}

/** What moving a space would do, as the person moving it can see it. */
export interface MoveEffects {
  /** How many of the spaces in it go to whoever it goes to, as the person can see them: those with no closed space on the way. */
  inside: number;
  /** Who gains access to it, and to those spaces in it, and who loses it. Never the person moving it, who keeps it. */
  gain: Someone[];
  lose: Someone[];
  /** Whether people in a space above, which the person can't open, gain it where it goes, or lose it where it was. */
  gainAbove: boolean;
  loseAbove: boolean;
  /** Who becomes an admin of it through the space it goes in, and who stops being one but keeps it. */
  admins: Someone[];
  notAdmins: Someone[];
  rulesStart: MovedRule[];
  rulesStop: MovedRule[];
  skillsStart: MovedSkill[];
  skillsStop: MovedSkill[];
  /** Whether it's archived, itself or with a space above it, now and once moved, and the space it's archived with now. */
  archived: { now: boolean; after: boolean; with: string | null };
  /** Whether model processing is off in it now, itself or above it, which it stays, and whether it's off once moved. */
  modelOff: { now: boolean; after: boolean };
}

/** A move as the person can see it: the space, where it is and where it goes, and what moving it would do. */
export interface Move {
  space: Space;
  /** The space it's in now, if the person can open it. */
  from: Space | null;
  into: Space;
  effects: MoveEffects;
}

/**
 * What moving a space into another would do, or why it can't move there, with nothing changed. The
 * person must be an admin of both. A space stays in the personal tree it's in, or out of one:
 * sharing one is a decision of its own, and one others have never goes into a personal tree. It
 * never goes inside itself, into an archived space, or where a space has its name.
 */
export async function moveOf(s: Session, spaceId: string, intoId: string): Promise<Move> {
  const me = personOf(s.principal);
  const spaces = await listSpaces(s);
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const space = byId.get(spaceId);
  const into = byId.get(intoId);
  if (!space || !into) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
  const name = (place: Space) => (place.privateTo && !place.parentId ? 'your personal space' : place.name);
  if (space.privateTo && !space.parentId) throw new SpaceRefused('where', 'Your personal space stays where it is.');
  for (const [place, verb] of [[space, 'move it'], [into, 'put spaces in it']] as const) {
    if (place.admin) continue;
    const admins = ((await spaceView(s, place.id))?.members ?? []).filter((member) => member.admin).map((member) => member.name);
    throw new SpaceRefused('admin', `Only ${place.name}’s admins ${verb}${admins.length ? `: ${listed(admins)}` : ''}.`);
  }
  if (into.id === space.id || inside(into, space.id, byId)) throw new SpaceRefused('where', `${space.name} can’t go inside itself or a space in it.`);
  if (into.id === space.parentId) throw new SpaceRefused('where', `${space.name} is in ${name(into)} already.`);
  if (space.privateTo && !into.privateTo) {
    throw new SpaceRefused('where', `${space.name} is in your personal space, so only you have it. Sharing it with others is a decision of its own, which asks where it goes and who has it.`);
  }
  const view = (await spaceView(s, space.id))!;
  if (!space.privateTo && into.privateTo && (view.reachedFromAbove || view.members.some((member) => member.id !== me))) {
    throw new SpaceRefused('where', `Others have ${space.name}, so it can’t go in your personal space: they would lose it, and what’s theirs in it with it.`);
  }
  if (into.archived) throw new SpaceRefused('where', `${into.name} is archived. Reopen it before moving anything into it.`);
  const there = spaces.find((other) => other.id !== space.id && other.parentId === into.id && sameName(other.name, space.name));
  if (there) throw new SpaceRefused('name', `There’s already a space called ${there.name} in ${name(into)}. Rename one of them first.`, there);
  return { space, from: space.parentId ? (byId.get(space.parentId) ?? null) : null, into, effects: await effectsOf(s, space, into, byId) };
}

/** Moves a space into another, as the person, and says where it was. The database checks it all again, under the lock on who can open what. */
export async function moveSpace(s: Session, spaceId: string, intoId: string): Promise<string | null> {
  const [{ from }] = await s.tx<{ from: string | null }[]>`select move_space(${spaceId}::uuid, ${intoId}::uuid) as "from"`;
  return from;
}

/**
 * When a space last moved, from where, or from a space since deleted, and who moved it, through which
 * assistant, as the reader may see it: a move shows to whoever could open the space then, before or
 * after it, while they still can.
 */
export async function spaceMoved(s: Session, spaceId: string): Promise<{ from: string | null; fromDeleted: boolean; by: string; agent: string | null; at: Date } | undefined> {
  const [moved] = await s.tx<{ from: string | null; fromDeleted: boolean; by: string; agent: string | null; at: Date }[]>`
    select moved_from as "from", from_deleted, moved_by as by, agent, moved_at as at from space_moves where space_id = ${spaceId}::uuid order by moved_at desc limit 1
  `;
  return moved;
}

/**
 * Who gains or loses the space, its admins, its rules and skills, its archiving and its model
 * processing, before and after, as the person sees them. Inside it nothing changes, so the space
 * stands for the spaces in it: those that aren't closed get who it has, and all of them its rules.
 */
async function effectsOf(s: Session, space: Space, into: Space, byId: Map<string, Space>): Promise<MoveEffects> {
  const me = personOf(s.principal);
  // Who has it now, and who will: its own members, and unless it's closed, everyone who has where it goes.
  const view = (await spaceView(s, space.id))!;
  const intoView = (await spaceView(s, into.id))!;
  const roles = new Map((await s.tx<{ personId: string; role: string }[]>`select person_id, role from memberships where space_id = ${space.id}::uuid`).map((row) => [row.personId, row.role]));
  const before = new Map(view.members.map((member) => [member.id, member]));
  const after = new Map<string, { id: string; name: string; admin: boolean }>();
  for (const member of view.members.filter((one) => one.member)) after.set(member.id, { id: member.id, name: member.name, admin: roles.get(member.id) === 'admin' });
  if (!space.closed) {
    for (const member of intoView.members) {
      const known = after.get(member.id);
      after.set(member.id, { id: member.id, name: member.name, admin: member.admin || (known?.admin ?? false) });
    }
  }
  const someone = ({ id, name }: Someone) => ({ id, name });
  const others = (people: Iterable<{ id: string; name: string; admin: boolean }>) => [...people].filter((one) => one.id !== me);
  // The first space above that the person can't open, whose people have it through a space that isn't closed.
  const hidden = (start: Space) => {
    for (let at = start; !at.closed && at.parentId; ) {
      const next = byId.get(at.parentId);
      if (!next) return at.parentId;
      at = next;
    }
    return null;
  };
  const hiddenBefore = view.reachedFromAbove ? hidden(space) : null;
  const hiddenAfter = space.closed || into.privateTo ? null : hidden(into);

  // Its own rules and skills, and those it includes itself, stay. What reaches it from above is what reaches the space it goes in.
  const origin = (rule: { spaceId: string; includedIn: { spaceId: string } | null }) => rule.includedIn?.spaceId ?? rule.spaceId;
  const rulesNow = await rulesFor(s, space.id);
  const ownRules = rulesNow.filter((rule) => origin(rule) === space.id);
  const fromAbove = (await rulesFor(s, into.id)).filter((rule) => !(rule.spaceId === into.id && !rule.includedIn && rule.onlyHere) && !ownRules.some((own) => own.id === rule.id));
  const rulesAfter = [...ownRules, ...fromAbove];
  const skillsNow = await skillsFor(s, space.id);
  // A skill with a name used closer replaces one further up, so its own come first, then the closest of the rest.
  const skillsAfter: Skill[] = [];
  for (const skill of [...(await skillsHere(s, space.id)).filter((skill) => origin(skill) === space.id), ...(await skillsHere(s, into.id))]) {
    if (!skillsAfter.some((used) => used.name === skill.name)) skillsAfter.push(skill);
  }

  // The spaces in it that get who it has: those with no closed space between them and it.
  const comes = (start: Space) => {
    for (let at: Space | undefined = start; at; at = at.parentId ? byId.get(at.parentId) : undefined) {
      if (at.parentId === space.id) return !at.closed;
      if (at.closed) return false;
    }
    return false;
  };
  const modelNow = (await modelProcessingOf(s, space.id))?.on === false;
  const archivedWith = space.archived && !space.archivedAt ? byId.get(space.archivedIn ?? '') : undefined;
  return {
    inside: [...byId.values()].filter(comes).length,
    gain: others(after.values()).filter((one) => !before.has(one.id)).map(someone),
    lose: others(before.values()).filter((one) => !after.has(one.id)).map(someone),
    gainAbove: hiddenAfter !== null && hiddenAfter !== hiddenBefore,
    loseAbove: hiddenBefore !== null && hiddenBefore !== hiddenAfter,
    admins: others(after.values()).filter((one) => one.admin && !before.get(one.id)?.admin).map(someone),
    notAdmins: others(before.values()).filter((one) => one.admin && after.has(one.id) && !after.get(one.id)!.admin).map(someone),
    rulesStart: rulesAfter.filter((rule) => !rulesNow.some((now) => now.id === rule.id)).map(movedRule),
    rulesStop: rulesNow.filter((rule) => !rulesAfter.some((then) => then.id === rule.id)).map(movedRule),
    skillsStart: skillsAfter.filter((skill) => !skillsNow.some((now) => now.pageId === skill.pageId)).map(movedSkill),
    skillsStop: skillsNow.filter((skill) => !skillsAfter.some((then) => then.pageId === skill.pageId)).map(movedSkill),
    archived: { now: space.archived, after: space.archivedAt !== null, with: archivedWith ? archivedWith.name : null },
    modelOff: { now: modelNow, after: modelNow || (await modelProcessingOf(s, into.id))?.on === false },
  };
}

const movedRule = (rule: Rule): MovedRule => ({
  id: rule.id,
  kind: rule.kind,
  text: rule.body,
  from: rule.spaceName,
  personal: rule.personal,
  included: rule.includedIn ? (rule.includedIn.personal ? 'your personal space' : rule.includedIn.spaceName) : null,
  shared: rule.privateTo === null,
});

const movedSkill = (skill: Skill): MovedSkill => ({
  pageId: skill.pageId,
  name: skill.name,
  from: skill.spaceName,
  included: skill.includedIn ? (skill.includedIn.personal ? 'your personal space' : skill.includedIn.spaceName) : null,
  shared: skill.privateTo === null,
});

/** Whether a space is somewhere inside another, as far as the person can see. */
function inside(space: Space, ancestorId: string, byId: Map<string, Space>): boolean {
  for (let at = space.parentId, depth = 0; at && depth < 100; at = byId.get(at)?.parentId ?? null, depth++) if (at === ancestorId) return true;
  return false;
}

/** "Ana Berg", "Ana Berg and Jon Dahl", "Ana Berg, Jon Dahl and Cara Lund". */
const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

/**
 * What a move would do, as it's compared: where the space is, where it goes, and each effect by
 * who and what, never by names, which can change without changing the move. Approving runs only
 * the move whose effects are still these.
 */
export function shownOf(from: string | null, into: string, effects: MoveEffects): string {
  const ids = (people: Someone[]) => people.map((one) => one.id).sort();
  const rules = (list: MovedRule[]) => list.map((rule) => `${rule.id}:${rule.kind}:${rule.text}`).sort();
  const skills = (list: MovedSkill[]) => list.map((skill) => `${skill.pageId}:${skill.name}`).sort();
  return JSON.stringify({
    from,
    into,
    gain: ids(effects.gain),
    lose: ids(effects.lose),
    above: [effects.gainAbove, effects.loseAbove],
    admins: [ids(effects.admins), ids(effects.notAdmins)],
    rules: [rules(effects.rulesStart), rules(effects.rulesStop)],
    skills: [skills(effects.skillsStart), skills(effects.skillsStop)],
    archived: [effects.archived.now, effects.archived.after],
    modelOff: [effects.modelOff.now, effects.modelOff.after],
  });
}

/** What's different about a move now from when it was proposed, in words: "who loses access and the rules that start or stop applying". */
export function changedSince(before: { from: string | null; effects: MoveEffects }, now: { from: string | null; effects: MoveEffects }): string {
  const was = JSON.parse(shownOf(before.from, '', before.effects)) as Record<string, unknown>;
  const is = JSON.parse(shownOf(now.from, '', now.effects)) as Record<string, unknown>;
  const differs = (key: string) => JSON.stringify(was[key]) !== JSON.stringify(is[key]);
  const changes = [
    differs('from') && 'where it is',
    (differs('gain') || (was.above as boolean[])[0] !== (is.above as boolean[])[0]) && 'who gains access',
    (differs('lose') || (was.above as boolean[])[1] !== (is.above as boolean[])[1]) && 'who loses access',
    differs('admins') && 'who becomes or stops being an admin of it',
    differs('rules') && 'the rules that start or stop applying',
    differs('skills') && 'the skills that start or stop applying',
    differs('archived') && 'whether it’s archived',
    differs('modelOff') && 'whether model processing is off in it',
  ].filter((change): change is string => Boolean(change));
  return listed(changes.length ? changes : ['what moving it does']);
}
