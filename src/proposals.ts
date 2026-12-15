import { AsyncLocalStorage } from 'node:async_hooks';
import postgres from 'postgres';
import { AccessDenied, personOf, type Session } from './db.ts';
import { addInclude, addRule, checkInclude, editRule, includeOf, IncludeRefused, includesNotOpen, removeInclude, removeRule, rulesFor, rulesIncludedFrom, type Included, type Rule, type RuleKind } from './guidance.ts';
import { archivePage, archivesSeen, current, itemColumns, publicationOf, publishItem, readPage, termsOf, visible, type Publication } from './knowledge.ts';
import { readSkill } from './skills.ts';
import { emailAsked, emailSorts, emailWords, type EmailCard, type OutgoingMail } from './mail.ts';
import { eventAsked, eventSorts, eventWords, type EventCard, type OutgoingEvent } from './calendar.ts';
import { messageAsked, messageSorts, messageWords, placesOf, type Conversation, type MessageCard, type OutgoingMessage } from './chat.ts';
import type { SendAsked, SendWords, Since, Unsent } from './connectors.ts';
import type { FindAccount } from './people.ts';
import { placeById, runsAtOnce } from './places.ts';
import { changedSince as moveChanged, moveOf, moveSpace, shownOf as moveShown, type MoveEffects } from './move-space.ts';
import { conversionOf, makeCollaborative, type RulesLeaving } from './share-space.ts';
import { readTask, shareTask, TaskRefused, type Task } from './tasks.ts';
import { accessibleSpaces, archiveSpace, changeMember, listSpaces, memberChangeFits, newSpace, peopleNames, placeSpace, SpaceRefused, spaceView, type MemberChange, type Space, type SpaceView, type Who } from './spaces.ts';
import { when } from './times.ts';

/** The proposals a call to Homing makes, by their ids, so the call can ask the person about one where they work. */
export const madeHere = new AsyncLocalStorage<string[]>();

export type Action = 'add rule' | 'change rule' | 'remove rule' | 'add space' | 'change members' | 'publish' | 'share task' | 'archive space' | 'share space' | 'archive page' | 'reopen page' | 'add include' | 'remove include' | 'plan' | 'send' | 'run tool' | 'move space';

/**
 * A change of who is in a space: about someone the user shares a space with, by their id, or about
 * whoever has the email the user gave, which Homing looks up only when the user decides.
 */
export interface MembersChange {
  person?: string;
  /** The person's name as the user knew it when it was proposed. */
  personName?: string;
  email?: string;
  member: MemberChange;
}

/**
 * A call to one of a service's tools that waits for the person (spec §7): the tool's name, its
 * fingerprint as its server listed it then, whether the server marks it as only reading, the start
 * of what the server says it does, and the arguments as the assistant gave them. Running it runs
 * exactly this, only while the server lists the tool as it was.
 */
export interface ToolRun {
  name: string;
  fingerprint: string;
  onlyReads: boolean;
  said: string;
  arguments: Record<string, unknown>;
}

/** A space an assistant suggests: its name, who it's for, where it goes, and whether it's closed. */
export type SpaceChange = {
  name: string;
  who: Who;
  in: string | null;
  closed: boolean;
  /** The person asked for it, and approves it because others would see it. Otherwise it's the assistant's own suggestion. */
  asked?: boolean;
};

/**
 * A change waiting for a person to decide it (spec §6). Expired means nobody decided it in time.
 * A request is a change to shared rules that a member asks the space's admins for: the member
 * sends it, which leaves it requested, and then any admin of the space decides it.
 */
export interface Proposal {
  id: string;
  spaceId: string;
  /** The person it was proposed to: who decides it, or for a request, who sends it. */
  privateTo: string;
  action: Action;
  /** The rule it changes or removes. */
  itemId: string | null;
  /** The task it shares. */
  taskId: string | null;
  /** The page it archives or reopens. */
  pageId: string | null;
  /** The include it removes. */
  includeId: string | null;
  /** For an include, what it points to, as the reader can see it: null when they can't open it. */
  target: Included | null;
  /**
   * The exact change: a new rule's kind, text and reach, or for an include whether it's for
   * everyone and whether it's a space's rules or a skill, but never what it points to. A share
   * that ended when its page moved keeps the space the page moved to.
   */
  change: { kind?: RuleKind; text?: string; shared?: boolean; onlyHere?: boolean; what?: 'rules' | 'skill'; movedTo?: string; mail?: OutgoingMail; event?: OutgoingEvent; message?: OutgoingMessage; tool?: ToolRun } & Partial<SpaceChange> & Partial<MembersChange> & Partial<PlanChange> & Partial<MoveChange>;
  /** For something to send, the place it goes from, such as the mailbox an email's draft is in. For a tool to run, the service. */
  placeId: string | null;
  /**
   * For something to send, once it's approved: whether it's sending, sent, refused, or Homing can't
   * tell, and when that was known. Its result is the reference of what it sent or changed, or why it was refused,
   * or, while it waits, why it can't be sent any more, such as that what it changes was changed meanwhile.
   * A tool to run the same way: running, ran, refused, or Homing can't tell, its result what came of
   * it, such as that its server said the call failed, or while it waits, why it can't run any more.
   */
  outcome: 'sending' | 'sent' | 'refused' | 'unknown' | null;
  outcomeAt: Date | null;
  result: string | null;
  /**
   * For a tool that ran or was refused, what its server answered or said as it refused it, as much as
   * the assistant is shown, how long it was, and whether the server said the call failed. Kept for
   * the assistant to read until housekeeping clears it, a day after the call.
   */
  answer: { text: string; length: number; failed?: boolean } | null;
  /** For a tool to run, the service by the person's name for it, while they can see its place. */
  service: string | null;
  /**
   * For what waits as a draft and ended without going, what became of its draft, as Unsent says it,
   * or null while it's still where drafts wait as far as Homing knows. For one the person took over
   * in the system's own app, what Homing found, the same way.
   */
  draft: Unsent | null;
  /** For what waits as a draft, when Homing first found its draft missing, until it finds it again or ends it. */
  missingSince: Date | null;
  /** For a kind whose owner changes it on the card, such as a message: the text they set there as they sent it, when it's another than was proposed. */
  revised: string | null;
  /** For something to send that waited: the newer one for the same place that withdrew it. */
  replacedBy: string | null;
  /** That space, by name, for someone who can open it. */
  movedTo: { name: string; personal: boolean } | null;
  /** The assistant that proposed it. */
  agent: string | null;
  /** Whether it asks the space's admins. */
  request: boolean;
  /** Why the person wants it, in their words. */
  reason: string | null;
  /** Taken over: a draft the person sent, changed, deleted or moved in the system's own app while it waited, which ended it. */
  state: 'open' | 'requested' | 'approved' | 'rejected' | 'withdrawn' | 'taken over' | 'expired';
  createdAt: Date;
  expiresAt: Date;
  requestedAt: Date | null;
  /** For a sent request, whether Homing could email the space's admins. */
  adminsEmailed: boolean | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  /** The assistant whose card it was decided on, or that withdrew it. */
  decidedIn: string | null;
  /** For a suggested space, or a plan that creates one, the space approving it created. */
  spaceCreated: string | null;
}

/** Moving a space: the space it goes in, the one it was in when it was proposed, and what moving it would do then, as the person saw it. */
export interface MoveChange {
  into: string;
  from: string | null;
  effects: MoveEffects;
}

/**
 * Several related changes decided at once (spec §6): in one space, which it may also create when
 * everyone in the shared space it goes in would see it. Each change is held as a proposal of its own
 * would hold it, and they're made in order.
 */
export interface PlanChange {
  /** The space it creates, if it creates one. */
  space?: SpaceChange;
  steps: PlanStep[];
}

/** One change in a plan. */
export type PlanStep =
  | { action: 'publish'; item: string }
  | { action: 'share task'; task: string }
  | ({ action: 'change members'; member: MemberChange } & Pick<MembersChange, 'person' | 'personName' | 'email'>)
  | { action: 'add rule'; kind: RuleKind; text: string; shared: boolean; onlyHere: boolean }
  | { action: 'change rule'; rule: string; text: string }
  | { action: 'remove rule'; rule: string };

/** A proposal with what someone needs to decide it. */
export interface ProposalView extends Proposal {
  /** Its space, and the space above it if the person can open that, so two spaces with one name are told apart. */
  space: { name: string; personal: boolean; within: string | null };
  /** The rule a change or removal is about, as it is now, or null if it can't be seen. */
  rule: { kind: RuleKind; text: string; shared: boolean; onlyHere: boolean; current: boolean } | null;
  /** For a new rule, the rules that already apply in its space. */
  alreadyApplies: Rule[];
  /** Whether the person reading it is the one it was proposed to. */
  yours: boolean;
  /** Who it was proposed to, and who decided it unless that was the reader, by name. */
  names: { proposedTo: string | null; decidedBy: string | null };
  /** For a request, the space's admins as far as the reader can see them. */
  admins: string[];
  /** For sharing an item: what it says, and what sharing it would do, for the person it's proposed to. */
  publication: Publication | null;
  /** For sharing an item: how many people would see it, as Members shows them, and whether people above too. */
  audience: { people: number; above: boolean } | null;
  /**
   * For archiving a space: how many spaces in it would go with it, as the reader sees them, whether
   * only the reader has it, whether it's archived now, and whether it still stands: nothing archived
   * or reopened it, or a space above it, since it was proposed.
   */
  archive: { spaces: number; private: boolean; archived: boolean; stands: boolean } | null;
  /**
   * For sharing a space from the person's personal tree: what sharing it would do, while it's still
   * there, as Settings shows it. Null once it's shared, or for anyone else.
   */
  conversion: {
    rulesLeaving: { kind: RuleKind; text: string; from: string | null; elsewhere: boolean }[];
    skillsLeaving: { name: string; from: string | null }[];
    places: { id: string; name: string; label: string; people: number; above: boolean }[];
    /** Whether model processing is off in it, which it stays once it's shared. */
    modelOff: boolean;
    /** The rules leaving as shown, which approving sends back, so only those are kept or shared. */
    shown: string;
  } | null;
  /**
   * For archiving or reopening a page: its title as the reader sees it now, whether it's archived,
   * whether everyone in its space sees it, whether it still stands (nobody archived or reopened it
   * since it was proposed), and what approving checks it against. Null when the reader can't see it.
   */
  page: { title: string; archived: boolean; shared: boolean; stands: boolean; shown: string } | null;
  /** For sharing a task: the task as it is now, if the reader can see it, and whether it's still theirs alone. */
  task: { title: string; description: string | null; due: string | null; done: boolean; shared: boolean; shown: string } | null;
  /** For adding or removing an include: what it brings in, as the reader can see it now. */
  include: IncludeView | null;
  /** For a suggested space: where the person may put it, and the space it became, if they can open it. */
  places: Place[];
  /** The space approving it created, if the person can open it: its name now, and where it is and who has it. */
  created: { id: string; name: string; where: string } | null;
  /**
   * For a change of members: who it's about, by name when known, and for an email, whether someone
   * uses Homing with it. That's known only where the person decides, never to an assistant.
   */
  member: {
    change: MemberChange;
    name: string | null;
    email: string | null;
    found: boolean | null;
    /** Whether they're a member of the space now, and the space above it they have access through, if any. */
    inSpace: boolean;
    through: string | null;
    why: string | null;
  } | null;
  /** For a plan: each change as it is now, and what they add up to. */
  plan: PlanView | null;
  /** For a tool to run: whether its service is still connected there, and whether the tool runs at once now, as shown, as after Always allow. */
  run: { removed: boolean; allowed: boolean } | null;
  /**
   * For moving a space: from where to where, each by its name and where it sits from the top, as far
   * as the reader can open them, or null from where it was a space of its own; what moving it does,
   * and what approving checks it against. While it waits, what it does now, and why it can only be
   * declined, if it changed since it was proposed or can't move there any more; once decided, what
   * it did as it was shown.
   */
  move: { from: SpaceAt | null; into: SpaceAt; effects: MoveEffects; problem: string | null; shown: string } | null;
}

/** A space by its name, and where it sits from the top: "Acme › Website". */
export interface SpaceAt {
  name: string;
  path: string;
}

/** A plan as the person it's for sees it: each change, as it is now, and what they add up to. */
export interface PlanView {
  /**
   * The space it creates: its name, where it goes, and who will have it, everyone in that space,
   * as its Members shows them. While it waits, why it can't be created now, if it can't.
   */
  create: { name: string; in: string | null; people: number; above: boolean; problem: string | null; cant: string } | null;
  /** The space its changes are in, by name: the one it names, or the one it creates. */
  space: string;
  /** That space's id, once it exists and while the reader can open it. */
  spaceId: string | null;
  steps: PlanStepView[];
  /** Who will see what it shares: how many people have the space now, whether people above too, and who it adds. */
  audience: { people: number; above: boolean; adding: string[] };
  /**
   * While it waits and adds someone: what they'll see there once it's approved. Its rules are those
   * set there or above; included ones are counted by where they're set, as far as the person deciding
   * can open them, and whether it includes rules they can't open, which others may.
   */
  sees: { pages: number; archived: number; tasks: number; rules: number; included: { from: string; rules: number }[]; elsewhere: boolean; spaces: number } | null;
  /** What approving checks every change against, so it makes only what was shown. */
  shown: string;
}

/** One change in a plan as the person sees it now. While it waits, why it can't be made now, if it can't. */
export interface PlanStepView {
  action: PlanStep['action'];
  /** Sharing an item: what sharing it would do, while it can be shared. */
  publication: Publication | null;
  /** Sharing an item: what it says and the page it's on, shared or not. */
  item: { text: string; page: string; pageId: string } | null;
  task: { title: string; description: string | null; due: string | null; shown: string } | null;
  member: { change: MemberChange; name: string | null; email: string | null; found: boolean | null; inSpace: boolean; through: string | null } | null;
  /** A rule: its kind, the new rule or wording, and for a change or removal the rule as it is now. */
  rule: { kind: RuleKind; text: string | null; now: string | null; shared: boolean; onlyHere: boolean } | null;
  problem: string | null;
  /** What can't be made if it can't, such as "Jonas Berg can’t be added", to say why nothing changed. */
  cant: string;
}

/**
 * What an include brings in, for the person reading the proposal: the rules set in the space it
 * points to that reach beyond it, theirs among them, or the skill. Someone who can't open what it
 * points to sees none of it, not even its name.
 */
export interface IncludeView {
  /** Whether the reader can open what it points to. */
  open: boolean;
  /** For another space's rules: the space, and its rules the reader would get, as they are now. */
  space: { id: string; name: string } | null;
  rules: { kind: RuleKind; text: string; yours: boolean }[];
  /** For a skill: its name, what it does, and the space it's set in. */
  skill: { pageId: string; name: string; description: string; from: string | null } | null;
  /** For a removal, whether it's still included. */
  current: boolean;
  /** What approving sends back, so it runs only what was shown. */
  shown: string;
}

/** A space a new one can go in. */
export interface Place {
  id: string;
  /** Where it sits, from the top: "Your personal space › Reading", or "Acme › Website". */
  label: string;
  name: string;
  /** In the person's personal tree, so for a space just for them. Otherwise a shared space they're an admin of. */
  mine: boolean;
  /** Their personal space itself. */
  personal: boolean;
  /** For a shared space: how many people have it, as its Members shows them, and whether people above it they can't open have it too. */
  people?: number;
  above?: boolean;
}

/**
 * Proposes sending what others would get from one of the person's places, for them to approve (spec
 * §6): an email its draft holds, in the mailbox the draft is in, an invitation, a change or
 * cancellation, or an answer, from their calendar, or a message in their chat. Never a request: only
 * they send from their own places. Two messages never wait for one place: a new one for the same
 * thread, the same conversation outside threads, or the same someone, withdraws the one that waits
 * there, which then says what replaced it, so a card drawn before sends nothing. With the ids of
 * those it replaced.
 */
export async function proposeSend(
  s: Session,
  input: { spaceId: string; placeId: string; waits?: number } & ({ mail: OutgoingMail } | { event: OutgoingEvent } | { message: OutgoingMessage }),
): Promise<Proposal & { replaced: string[] }> {
  const change = 'mail' in input ? { mail: input.mail } : 'event' in input ? { event: input.event } : { message: input.message };
  // One proposal for the place at a time, so two made at once can't both wait for one place.
  if ('message' in input) await s.tx`select pg_advisory_xact_lock(hashtextextended(${`homing.replace ${input.placeId}`}, 0))`;
  const proposal = await insertProposal(s, { spaceId: input.spaceId, placeId: input.placeId, action: 'send', itemId: null, change, request: false, reason: null, waits: input.waits });
  return { ...proposal, replaced: 'message' in input ? await replaceWaiting(s, proposal, input.message) : [] };
}

/**
 * Withdraws the person's messages that wait for the same place as a new one, from the same chat, as
 * replaced by it, and gives their ids. One being sent, or decided, isn't waiting any more.
 */
async function replaceWaiting(s: Session, proposal: Proposal, message: OutgoingMessage): Promise<string[]> {
  const places = new Set(placesOf(message));
  const waiting = await s.tx<{ id: string; message: OutgoingMessage }[]>`
    select id, change -> 'message' as message from proposals
    where private_to = ${proposal.privateTo}::uuid and place_id = ${proposal.placeId}::uuid and action = 'send' and change ? 'message'
      and state = 'open' and expires_at > now() and id <> ${proposal.id}::uuid
    for update
  `;
  const replaced = waiting.filter((one) => placesOf(one.message).some((place) => places.has(place))).map((one) => one.id);
  if (replaced.length) await s.tx`update proposals set state = 'withdrawn', replaced_by = ${proposal.id}::uuid where id in ${s.tx(replaced)}`;
  return replaced;
}

/** What a send proposal holds, with what approving it is checked against: an email's draft, what goes from a calendar, or a message. */
export type Held = OutgoingMail | OutgoingEvent | OutgoingMessage;

/** What a send proposal holds, and how Homing words it, by what it holds, or undefined for any other proposal. */
export function outgoingOf(change: Proposal['change']): { held: Held; words: SendWords } | undefined {
  if (change.mail) return { held: change.mail, words: emailWords(change.mail) };
  if (change.event) return { held: change.event, words: eventWords(change.event) };
  if (change.message) return { held: change.message, words: messageWords(change.message) };
  return undefined;
}

/**
 * How Homing asks the person in the conversation to send what waits, in its kind's words, by what
 * its card shows, or undefined for a send of no kind Homing knows. Times are in their time zone.
 */
export function sendAskedOf(send: object, assistant: string, zone: string): SendAsked | undefined {
  const { what } = send as { what?: unknown };
  if (typeof what !== 'string') return undefined;
  if (Object.hasOwn(emailSorts, what)) return emailAsked(send as EmailCard, assistant);
  if (Object.hasOwn(eventSorts, what)) return eventAsked(send as EventCard, assistant, zone);
  if (Object.hasOwn(messageSorts, what)) return messageAsked(send as MessageCard, assistant, zone);
  return undefined;
}

/**
 * Proposes running one call to a tool of the person's service, exactly as their assistant asked it
 * and as the server lists the tool now, for them to decide (spec §7). Never a request: only they
 * decide what runs in their own places.
 */
export async function proposeRun(s: Session, input: { spaceId: string; placeId: string; tool: ToolRun }): Promise<Proposal> {
  return insertProposal(s, { spaceId: input.spaceId, placeId: input.placeId, action: 'run tool', itemId: null, change: { tool: input.tool }, request: false, reason: null });
}

/** Why a proposal can't be decided as asked. Nothing changed. */
export class Undecidable extends Error {
  readonly reason: 'decided' | 'expired' | 'changed';

  constructor(reason: Undecidable['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Proposes adding, changing or removing a rule, for the person to approve.
 * Nothing changes until they do. Their own private rules they decide
 * themselves, and so do admins their space's shared ones. For a member, a
 * change to shared rules becomes a request to the space's admins, which the
 * member sends first.
 */
export async function proposeRule(
  s: Session,
  input: (
    | { action: 'add rule'; spaceId: string; kind: RuleKind; text: string; shared?: boolean; onlyHere?: boolean }
    | { action: 'change rule'; spaceId: string; ruleId: string; text: string }
    | { action: 'remove rule'; spaceId: string; ruleId: string }
  ) & { why?: string },
): Promise<Proposal> {
  return insertProposal(s, { ...(await ruleChange(s, input)), reason: input.why?.trim() || null });
}

/**
 * A change to a rule as proposing it checks it, without proposing it: a new one's kind, text and
 * reach, or the rule a change or removal is about, and whether it's a request to the space's admins.
 */
async function ruleChange(
  s: Session,
  input:
    | { action: 'add rule'; spaceId: string; kind: RuleKind; text: string; shared?: boolean; onlyHere?: boolean }
    | { action: 'change rule'; spaceId: string; ruleId: string; text: string }
    | { action: 'remove rule'; spaceId: string; ruleId: string },
): Promise<Pick<Proposal, 'spaceId' | 'action' | 'itemId' | 'change' | 'request'>> {
  const person = personOf(s.principal);
  if (!person) throw new AccessDenied('Only a person can approve changes to rules.');
  const space = (await listSpaces(s)).find((candidate) => candidate.id === input.spaceId);
  if (!space) throw new AccessDenied('There is no space with that reference that you can see.', 'not found');

  if (input.action === 'add rule') {
    const shared = input.shared ?? false;
    if (shared && space.privateTo) throw new AccessDenied('Spaces in a personal tree have no shared side.');
    await notTwice(s, space, input.text, shared);
    return {
      spaceId: space.id,
      action: input.action,
      itemId: null,
      change: { kind: input.kind, text: input.text, shared, onlyHere: input.onlyHere ?? false },
      request: shared && !space.admin,
    };
  }

  // Only rules in the space itself, not ones reaching it from above, which are changed where they are.
  const rule = await ruleFor(s, input.ruleId);
  if (!rule?.current || rule.spaceId !== space.id) {
    throw new AccessDenied('There is no rule with that reference in this space that you can see.', 'not found');
  }
  return {
    spaceId: space.id,
    action: input.action,
    itemId: input.ruleId,
    change: input.action === 'change rule' ? { text: input.text } : {},
    request: rule.shared && !space.admin,
  };
}

/** A rule's text as rules are compared, so one isn't added twice: trimmed, with each run of spaces as one, in any case. */
function ruleText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Refuses adding a rule the space already has, or one already waiting to be added there for the
 * person, alone or as a step of a plan, so approving both can't give the rule twice. A rule in the
 * space counts unless it's only the person's own and the new one is shared.
 */
async function notTwice(s: Session, space: Space, text: string, shared: boolean): Promise<void> {
  // One person's proposals are made one at a time, so two at once can't both pass the check.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${personOf(s.principal)!}))`;
  const same = (other: string | undefined) => other !== undefined && ruleText(other) === ruleText(text);
  const rule = (await rulesFor(s, space.id)).find((candidate) => candidate.spaceId === space.id && !candidate.includedIn && same(candidate.body) && (candidate.privateTo === null || !shared));
  if (rule) throw new AccessDenied(`That rule is already in ${space.name} (item:${rule.id}); nothing changed.`, 'already');
  // A plan that creates a space adds its rules there, not here.
  const waiting = await s.tx<(Pick<Proposal, 'id' | 'change'> & { state: string })[]>`
    select id, change, state from proposals
    where ${yours(s)} and space_id = ${space.id}::uuid and state in ('open', 'requested') and expires_at > now()
      and (action = 'add rule' or (action = 'plan' and change->'space' is null))
    order by created_at
  `;
  const proposal = waiting.find(({ change }) => same(change.text) || (change.steps ?? []).some((step) => step.action === 'add rule' && same(step.text)));
  if (proposal) {
    const who = proposal.state === 'requested' ? "the space's admins" : "the user's approval";
    throw new AccessDenied(`That rule already waits for ${who} in proposal:${proposal.id}; nothing changed.`, 'waiting for the user');
  }
}

/**
 * Proposes including another space's rules, or a skill, in a space's guidance, or no longer
 * including it, like a change to a rule: the person approves it, and for a member a shared one
 * becomes a request to the space's admins. Only something the person can open is included, and
 * only an include in the space itself is removed there. What a new one would include is kept
 * beside the proposal, where only those who can open it see it.
 */
export async function proposeInclude(
  s: Session,
  input: ({ action: 'add include'; spaceId: string; included: Included; shared?: boolean } | { action: 'remove include'; spaceId: string; includeId: string }) & { why?: string },
): Promise<Proposal> {
  if (!personOf(s.principal)) throw new AccessDenied('Only a person can approve changes to rules.');
  const reason = input.why?.trim() || null;
  if (input.action === 'add include') {
    const shared = input.shared ?? false;
    const { space } = await checkInclude(s, { spaceId: input.spaceId, included: input.included, shared });
    const what = input.included.skill ? 'skill' : 'rules';
    const proposal = await insertProposal(s, { spaceId: space.id, action: input.action, itemId: null, change: { shared, what }, request: shared && !space.admin, reason });
    await s.tx`
      insert into proposal_includes (proposal_id, space_included, skill_included)
      values (${proposal.id}::uuid, ${input.included.space ?? null}::uuid, ${input.included.skill ?? null}::uuid)
    `;
    return { ...proposal, target: input.included };
  }
  const include = await includeOf(s, input.includeId);
  const space = (await listSpaces(s)).find((candidate) => candidate.id === input.spaceId);
  if (!include || !space || include.spaceId !== space.id) throw new IncludeRefused('missing', 'There is no include with that reference in this space that you can see.');
  // What it says about the include, the store takes from the include itself.
  return insertProposal(s, { spaceId: space.id, action: input.action, itemId: null, includeId: include.id, change: {}, request: include.privateTo === null && !space.admin, reason });
}

/** Why Homing won't make a suggestion: one is already waiting, or the person declined this one. */
export class NotSuggested extends Error {
  readonly proposalId: string;
  /** Whether the user said no to it before, rather than one waiting for them. */
  readonly declined: boolean;

  constructor(message: string, proposalId: string, { declined = false } = {}) {
    super(message);
    this.proposalId = proposalId;
    this.declined = declined;
  }
}

/**
 * Suggests a space for the person to create (spec §1), checked the way creating it is, so it can be
 * created as suggested. Suggestions are rare: while one waits, there's no other, and a space the
 * person declined, or let expire, isn't suggested again by name. A space the person asked for that
 * others would see waits for their approval the same way, since its name is shared, but it's theirs
 * to ask for as often as they like.
 */
export async function suggestSpace(s: Session, input: { name: string; who: Who; in?: string; closed?: boolean; why?: string; asked?: boolean }): Promise<Proposal> {
  // One person's suggestions are decided one at a time, so two at once can't both be the one waiting.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${personOf(s.principal)!}))`;
  const place = await placeSpace(s, input);
  const asked = input.asked === true;
  if (asked) await notTooMany(s);
  else await rare(s, place.name);
  return insertProposal(s, {
    spaceId: (place.parent ?? place.personal).id,
    action: 'add space',
    itemId: null,
    change: { name: place.name, who: input.who, in: place.parent?.id ?? null, closed: place.closed, ...(asked && { asked }) },
    request: false,
    reason: input.why?.trim() || null,
  });
}

/**
 * A few asked-for spaces wait at a time, plans that create one among them: the assistant's word
 * that the user asked isn't a licence for more.
 */
async function notTooMany(s: Session) {
  const [{ waiting }] = await s.tx<{ waiting: number }[]>`
    select count(*)::int as waiting from proposals
    where ${yours(s)} and state = 'open' and expires_at > now()
      and ((action = 'add space' and coalesce((change->>'asked')::boolean, false)) or (action = 'plan' and change ? 'space'))
  `;
  if (waiting >= 3) throw new SpaceRefused('where', 'Three spaces are already waiting for the user to approve them. Wait until they have decided.');
}

/** Whether a suggestion is rare enough: none waiting, and not one the person already turned down. */
async function rare(s: Session, name: string) {
  const [waiting] = await s.tx<{ id: string; name: string }[]>`
    select id, change->>'name' as name from proposals
    where ${yours(s)} and action = 'add space' and state = 'open' and expires_at > now() and not coalesce((change->>'asked')::boolean, false)
    limit 1
  `;
  if (waiting) throw new NotSuggested(`A suggested space, ${waiting.name}, is already waiting for the user. Don't suggest another space until they decide it.`, waiting.id);
  const [declined] = await s.tx<{ id: string; at: Date }[]>`
    select id, coalesce(decided_at, expires_at) as at from proposals
    where ${yours(s)} and action = 'add space' and lower(change->>'name') = lower(${name}) and not coalesce((change->>'asked')::boolean, false)
      and (state in ('rejected', 'withdrawn') or (state = 'open' and expires_at <= now()))
    limit 1
  `;
  if (declined) throw new NotSuggested(`The user didn’t create a space called ${name} when it was suggested on ${when(declined.at, 'day')}. Don't suggest it again.`, declined.id, { declined: true });
}

/**
 * Proposes a change of who is in a space, for an admin to approve (spec §1, §6): adding someone,
 * which shares the space's knowledge and guidance with them, making them an admin or a member, or
 * removing them. Someone the user shares a space with is named by id. Anyone else is named by
 * email, and the proposal is the same whether or not that email has an account.
 */
export async function proposeMemberChange(s: Session, input: { spaceId: string; person?: { id: string; name: string }; email?: string; change: MemberChange; why?: string }): Promise<Proposal> {
  const space = await spaceView(s, input.spaceId);
  if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
  await memberProposalFits(s, space, input);
  return insertProposal(s, {
    spaceId: space.id,
    action: 'change members',
    itemId: null,
    change: { ...(input.person ? { person: input.person.id, personName: input.person.name } : { email: input.email!.trim().toLowerCase() }), member: input.change },
    request: false,
    reason: input.why?.trim() || null,
  });
}

/** Whether a change of members can be proposed in a space, as proposing it on its own checks. */
async function memberProposalFits(s: Session, space: SpaceView, input: { person?: { id: string }; change: MemberChange }): Promise<void> {
  if (input.person) await memberChangeFits(s, space, input.person.id, input.change);
  else if (space.privateTo) throw new SpaceRefused('where', 'Spaces in your personal space are only yours. To add people, share the space first, from its Settings.');
  else if (!space.admin) throw new SpaceRefused('admin', `Only ${space.name}’s admins change who’s in it.`);
}

/**
 * Proposes sharing one of the person's private items with everyone in its space (spec §5), for
 * them to approve. Only their own items, never in their personal tree.
 */
export async function proposePublish(s: Session, input: { itemId: string; why?: string }): Promise<Proposal> {
  const { space } = await publishFits(s, input.itemId);
  return insertProposal(s, { spaceId: space.id, action: 'publish', itemId: input.itemId, change: {}, request: false, reason: input.why?.trim() || null });
}

/** Whether one of the person's items can be proposed for sharing with its space, and that space. */
async function publishFits(s: Session, itemId: string): Promise<{ publication: Publication; space: SpaceView }> {
  // Held until this is proposed, so a move of its page at the same moment waits and then ends the proposal, or comes first and is seen here.
  await s.tx`select id from content where id = ${itemId}::uuid and ${visible(s, 'content')} for update`;
  const publication = await publicationOf(s, itemId);
  if (!publication) throw new SpaceRefused('missing', 'There’s no item of yours with that reference to share.');
  const space = await spaceView(s, publication.item.spaceId);
  if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
  if (space.privateTo) throw new SpaceRefused('where', 'Your personal space has no shared side: what’s in it stays yours.');
  if (publication.sharedAs) {
    throw new SpaceRefused('person', `The user shared it already: everyone sees item:${publication.sharedAs} now. To share a change, save it with \`remember\` first and share what that returns.`);
  }
  if (!publication.current) throw new SpaceRefused('person', 'That item was replaced since. Share the one that replaced it.');
  const waiting = await waitingWith(s, { action: 'publish', item: itemId });
  if (waiting) throw new SpaceRefused('person', `Sharing it already waits for the user (proposal:${waiting}). Give them that link again if they need it.`);
  const [{ type }] = await s.tx<{ type: string | null }[]>`select type from pages where id = ${publication.item.pageId}::uuid`;
  if (['guidance', 'skill', 'overview'].includes(type ?? '')) throw new SpaceRefused('where', 'Rules, skills and the overview are shared another way.');
  return { publication, space };
}

/** A proposal of the person's waiting to share this item or task, on its own or in a plan. */
async function waitingWith(s: Session, step: { action: 'publish'; item: string } | { action: 'share task'; task: string }): Promise<string | undefined> {
  const [own, column] = step.action === 'publish' ? [step.item, s.tx`item_id`] : [step.task, s.tx`task_id`];
  const [waiting] = await s.tx<{ id: string }[]>`
    select id from proposals
    where ${yours(s)} and state = 'open' and expires_at > now()
      and ((action = ${step.action} and ${column} = ${own}::uuid) or (action = 'plan' and change->'steps' @> ${s.tx.json([step])}::jsonb))
    limit 1
  `;
  return waiting?.id;
}

/**
 * Suggests archiving a space whose work is done (spec §1), for the person to approve as one of its
 * admins. Rare by design, as suggested spaces are: one of the assistant's own waiting at a time, and
 * never again for a space the person kept open; a few at a time when the person asked.
 */
export async function suggestArchive(s: Session, input: { spaceId: string; why?: string; asked?: boolean }): Promise<Proposal> {
  // One person's suggestions are made one at a time, so two at once can't both pass the checks.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${personOf(s.principal)!}))`;
  const spaces = await listSpaces(s);
  const space = spaces.find((candidate) => candidate.id === input.spaceId);
  if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
  if (space.privateTo !== null && space.parentId === null) throw new SpaceRefused('where', 'The personal space stays open.');
  if (space.archived) throw new SpaceRefused('where', space.archivedAt ? `${space.name} is archived already.` : `${space.name} is archived already, with the space above it.`);
  if (!space.admin) throw new SpaceRefused('admin', `Only ${space.name}’s admins archive it. The user can ask one of them.`);
  const asked = input.asked === true;
  // What still waits: only suggestions whose space is open, since one archived another way has nothing left to decide.
  const waiting = await s.tx<{ id: string; asked: boolean; spaceId: string }[]>`
    select id, coalesce((change->>'asked')::boolean, false) as asked, space_id from proposals
    where ${yours(s)} and action = 'archive space' and state = 'open' and expires_at > now() and ${spaceOpen(s, 'proposals')}
  `;
  const same = waiting.find((proposal) => proposal.spaceId === space.id);
  if (same) throw new NotSuggested(`Archiving ${space.name} already waits for the user (proposal:${same.id}). Give them that link again if they need it.`, same.id);
  if (asked && waiting.filter((proposal) => proposal.asked).length >= 3) {
    throw new SpaceRefused('where', 'Three archives already wait for the user to approve them. Wait until they have decided.');
  }
  if (!asked) {
    const own = waiting.find((proposal) => !proposal.asked);
    if (own) throw new NotSuggested(`Archiving a space already waits for the user (proposal:${own.id}). Don't suggest another until they decide it.`, own.id);
    // Kept open: the person kept it open when it was proposed, asked for or not, the assistant
    // withdrew a suggestion of its own, or the person archived it and it was reopened since, as it's
    // open now.
    const [kept] = await s.tx<{ id: string; at: Date; approved: boolean }[]>`
      select id, decided_at as at, state = 'approved' as approved from proposals
      where ${yours(s)} and action = 'archive space' and space_id = ${space.id}::uuid
        and (state in ('approved', 'rejected') or (state = 'withdrawn' and not coalesce((change->>'asked')::boolean, false)))
      order by decided_at desc limit 1
    `;
    const on = kept && when(kept.at, 'day');
    if (kept?.approved) throw new NotSuggested(`${space.name} was reopened after the user archived it on ${on}. Don't suggest archiving it again unless they ask.`, kept.id, { declined: true });
    if (kept) throw new NotSuggested(`The user kept ${space.name} open when archiving it was proposed on ${on}. Don't suggest it again unless they ask.`, kept.id, { declined: true });
  }
  return insertProposal(s, { spaceId: space.id, action: 'archive space', itemId: null, change: asked ? { asked } : {}, request: false, reason: input.why?.trim() || null });
}

/**
 * Proposes archiving a page in a space others can open, or reopening one, for the person to approve
 * (spec §3). An assistant's own suggestion to archive one is rare, as suggesting to archive a space
 * is: one waiting at a time, never again for a page the person kept open, and only with a reason,
 * which is the evidence that it's no longer active. A few wait at a time when the person asked, and
 * reopening is always theirs to ask for.
 */
export async function proposePageArchive(s: Session, input: { pageId: string; reopen?: boolean; why?: string; asked?: boolean }): Promise<Proposal> {
  // One person's suggestions are made one at a time, so two at once can't both pass the checks.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${personOf(s.principal)!}))`;
  const page = await readPage(s, input.pageId);
  if (!page) throw new SpaceRefused('missing', 'There’s no page there that you can see.');
  if (page.type === 'guidance' || page.type === 'skill' || page.type === 'overview') throw new SpaceRefused('where', 'Rules, skills and the overview aren’t archived.');
  const reopen = input.reopen === true;
  if (!reopen && page.archived) throw new SpaceRefused('where', `“${page.title}” is archived already.`);
  if (reopen && !page.archived) throw new SpaceRefused('where', `“${page.title}” is open already.`);
  const asked = reopen || input.asked === true;
  const why = input.why?.trim() || null;
  // What still waits: only proposals whose page the person still sees as it was, since one archived or reopened another way has nothing left to decide.
  const waiting = await s.tx<{ id: string; asked: boolean; pageId: string }[]>`
    select id, coalesce((change->>'asked')::boolean, false) as asked, page_id from proposals
    where ${yours(s)} and action in ('archive page', 'reopen page') and state = 'open' and expires_at > now() and ${pageStands(s, 'proposals')}
  `;
  const same = waiting.find((proposal) => proposal.pageId === page.id);
  if (same) throw new NotSuggested(`${reopen ? 'Reopening' : 'Archiving'} “${page.title}” already waits for the user (proposal:${same.id}). Give them that link again if they need it.`, same.id);
  if (asked && waiting.filter((proposal) => proposal.asked).length >= 3) {
    throw new SpaceRefused('where', 'Three pages already wait for the user to approve archiving or reopening them. Wait until they have decided.');
  }
  if (!asked) {
    if (!why) throw new SpaceRefused('where', 'Say why the page is no longer active, such as a finished project or someone who has left. Age is not evidence.');
    const own = waiting.find((proposal) => !proposal.asked);
    if (own) throw new NotSuggested(`Archiving a page already waits for the user (proposal:${own.id}). Don't suggest another until they decide it.`, own.id);
    // Kept open: the person kept it open when it was proposed, asked for or not, the assistant
    // withdrew a suggestion of its own, or the person archived it and it was reopened since, as it's
    // open now.
    const [kept] = await s.tx<{ id: string; at: Date; approved: boolean }[]>`
      select id, decided_at as at, state = 'approved' as approved from proposals
      where ${yours(s)} and action = 'archive page' and page_id = ${page.id}::uuid
        and (state in ('approved', 'rejected') or (state = 'withdrawn' and not coalesce((change->>'asked')::boolean, false)))
      order by decided_at desc limit 1
    `;
    const on = kept && when(kept.at, 'day');
    if (kept?.approved) throw new NotSuggested(`“${page.title}” was reopened after the user archived it on ${on}. Don't suggest archiving it again unless they ask.`, kept.id, { declined: true });
    if (kept) throw new NotSuggested(`The user kept “${page.title}” open when archiving it was proposed on ${on}. Don't suggest it again unless they ask.`, kept.id, { declined: true });
  }
  return insertProposal(s, {
    spaceId: page.spaceId,
    action: reopen ? 'reopen page' : 'archive page',
    itemId: null,
    pageId: page.id,
    change: asked ? { asked } : {},
    request: false,
    reason: why,
  });
}

/** A page as deciding to archive or reopen it shows it, or null when the reader can't see it. */
async function pageNow(s: Session, proposal: Pick<Proposal, 'id' | 'pageId'>): Promise<ProposalView['page']> {
  const page = await readPage(s, proposal.pageId!);
  if (!page) return null;
  // When it was last archived or reopened, so approving runs on the page as it was shown, and a
  // proposal it changed under no longer stands.
  const [{ at, since }] = await s.tx<{ at: Date | null; since: boolean }[]>`
    select max(l.at) as at, coalesce(max(l.at) > (select created_at from proposals where id = ${proposal.id}::uuid), false) as since
    from page_archives l where l.page_id = ${proposal.pageId}::uuid and ${archivesSeen(s, 'l')}
  `;
  return {
    title: page.title,
    archived: page.archived !== null,
    // Anything shared on it, its title included, is seen by everyone in the space.
    shared: page.shared || page.items.some((item) => item.privateTo === null),
    stands: !since,
    shown: `${page.title}\n${at?.toISOString() ?? ''}`,
  };
}

/**
 * Proposes sharing a space from the person's personal tree (spec §1), for them to decide on the card
 * where it goes, who has it and what becomes of its rules. One waits at a time for each space.
 */
export async function proposeSpaceShare(s: Session, input: { spaceId: string; why?: string }): Promise<Proposal> {
  // One person's proposals are made one at a time, so two at once can't both pass the check for one waiting.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${personOf(s.principal)!}))`;
  const spaces = await listSpaces(s);
  const space = spaces.find((candidate) => candidate.id === input.spaceId);
  if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
  if (!space.privateTo) throw new SpaceRefused('where', `${space.name} is shared already: add people to it with members.change.`);
  if (!space.parentId) throw new SpaceRefused('where', 'The personal space itself stays the user’s own; share a space inside it.');
  if (space.archived) throw new SpaceRefused('where', `${space.name} is archived. Reopen it before sharing it.`);
  const [waiting] = await s.tx<{ id: string }[]>`
    select id from proposals where ${yours(s)} and action = 'share space' and space_id = ${space.id}::uuid and state = 'open' and expires_at > now()
  `;
  if (waiting) throw new SpaceRefused('person', `Sharing ${space.name} already waits for the user (proposal:${waiting.id}). Give them that link again if they need it.`);
  return insertProposal(s, { spaceId: space.id, action: 'share space', itemId: null, change: {}, request: false, reason: input.why?.trim() || null });
}

/**
 * Proposes moving a space that others have, or would have, into another, for the person to decide
 * (spec §1), with what moving it would do as they can see it now. One waits at a time for each space.
 */
export async function proposeMove(s: Session, input: { spaceId: string; intoId: string; why?: string }): Promise<Proposal> {
  // One person's proposals are made one at a time, so two at once can't both pass the check for one waiting.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${personOf(s.principal)!}))`;
  const move = await moveOf(s, input.spaceId, input.intoId);
  const [waiting] = await s.tx<{ id: string }[]>`
    select id from proposals where ${yours(s)} and action = 'move space' and space_id = ${move.space.id}::uuid and state = 'open' and expires_at > now()
  `;
  if (waiting) {
    throw new SpaceRefused('person', `Moving ${move.space.name} already waits for the user (proposal:${waiting.id}). Give them that link again, or withdraw it with proposal.withdraw to propose another move.`);
  }
  const change: MoveChange = { into: move.into.id, from: move.space.parentId, effects: move.effects };
  return insertProposal(s, { spaceId: move.space.id, action: 'move space', itemId: null, change, request: false, reason: input.why?.trim() || null });
}

/**
 * Moving a space as the person it's for sees it: from where to where, and what it does. While it
 * waits, what it does now, and why it can only be declined: it can't move there any more, or what
 * it does isn't what was proposed. Null for anyone else.
 */
async function moveFor(s: Session, proposal: Proposal, spaces: Space[]): Promise<ProposalView['move']> {
  if (proposal.action !== 'move space' || proposal.privateTo !== personOf(s.principal)) return null;
  const { into, from, effects } = proposal.change as MoveChange;
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const at = (id: string): SpaceAt => {
    const names: string[] = [];
    for (let place = byId.get(id); place; place = place.parentId ? byId.get(place.parentId) : undefined) names.unshift(place.privateTo && !place.parentId ? 'your personal space' : place.name);
    return names.length ? { name: names.at(-1)!, path: names.join(' › ') } : { name: 'a space you can’t open', path: 'a space you can’t open' };
  };
  const view = { from: from === null ? null : at(from), into: at(into), effects, problem: null, shown: moveShown(from, into, effects) };
  if (proposal.state !== 'open') return view;
  const now = await moveNow(s, proposal);
  return { ...view, effects: now.effects ?? effects, problem: now.problem };
}

/** A move as it would be made now, or why it can only be declined. */
async function moveNow(s: Session, proposal: Proposal): Promise<{ effects?: MoveEffects; problem: string | null }> {
  const { into, from, effects } = proposal.change as MoveChange;
  try {
    const move = await moveOf(s, proposal.spaceId, into);
    const same = moveShown(move.space.parentId, into, move.effects) === moveShown(from, into, effects);
    return { effects: move.effects, problem: same ? null : `Since this was proposed, ${moveChanged({ from, effects }, { from: move.space.parentId, effects: move.effects })} changed.` };
  } catch (error) {
    if (error instanceof SpaceRefused) return { problem: error.message };
    throw error;
  }
}

/** Whether a space is somewhere inside another, as far as the person can see. */
function isInside(space: Space, ancestorId: string, spaces: Space[]): boolean {
  const byId = new Map(spaces.map((candidate) => [candidate.id, candidate]));
  for (let at = space.parentId; at; at = byId.get(at)?.parentId ?? null) if (at === ancestorId) return true;
  return false;
}

/**
 * Proposes sharing one of the person's private tasks with everyone in its space (spec §7), for
 * them to approve. Only their own open tasks, never in their personal tree.
 */
export async function proposeTaskShare(s: Session, input: { taskId: string; why?: string }): Promise<Proposal> {
  const { space } = await taskShareFits(s, input.taskId);
  return insertProposal(s, { spaceId: space.id, action: 'share task', itemId: null, taskId: input.taskId, change: {}, request: false, reason: input.why?.trim() || null });
}

/** Whether one of the person's tasks can be proposed for sharing with its space, and that space. */
async function taskShareFits(s: Session, taskId: string): Promise<{ task: Task; space: SpaceView }> {
  // Held until the proposal is made, so two at once can't both pass the check for one already waiting.
  await s.tx`select id from tasks where id = ${taskId}::uuid for update`;
  const task = await readTask(s, taskId);
  if (task && task.privateTo === null) throw new SpaceRefused('person', 'That task is shared with the space already.');
  if (!task || task.privateTo !== personOf(s.principal)) throw new SpaceRefused('missing', 'There’s no task of the user’s own with that reference to share.');
  const space = await spaceView(s, task.spaceId);
  if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
  if (space.privateTo) throw new SpaceRefused('where', 'Their personal space has no shared side: its tasks stay theirs.');
  if (task.doneAt) throw new SpaceRefused('person', 'That task is done, so there’s nothing to share.');
  const waiting = await waitingWith(s, { action: 'share task', task: taskId });
  if (waiting) throw new SpaceRefused('person', `Sharing it already waits for the user (proposal:${waiting}). Give them that link again if they need it.`);
  return { task, space };
}

/** A task as a decision shows it, so approving shares only what was shown. */
function taskShown(task: Task): string {
  return [task.title, task.due ?? '', task.description ?? ''].join('\n');
}

/** Where a plan's changes go: a space the person can open, or one it creates. */
type PlanDestination = { name: string; space: SpaceView; create?: undefined } | { name: string; space?: undefined; create: SpaceChange & { in: string } };

/**
 * Proposes several related changes as one decision (spec §6): a plan, for the person to approve as
 * it is or decline. Its changes are in one space, which it may also create when everyone in the
 * shared space it goes in would see it. Each change is checked as it would be on its own, and only
 * what the person decides alone goes in: a change for a space's admins stays a request of its own,
 * and routine work, such as a space only they will have, is done at once instead. One plan waits for
 * a space at a time, so revising one means withdrawing it and proposing it again.
 */
export async function proposePlan(
  s: Session,
  input: { spaceId?: string; create?: { name: string; who: Who; in?: string; closed?: boolean }; steps: PlanStep[]; why?: string },
): Promise<Proposal> {
  const me = personOf(s.principal);
  if (!me) throw new AccessDenied('Only a person approves a plan.');
  // One person's proposals are made one at a time, so two at once can't both pass the check for one waiting.
  await s.tx`select pg_advisory_xact_lock(hashtext('homing.suggest:' || ${me}))`;
  if (input.steps.length + (input.create ? 1 : 0) < 2) {
    throw new SpaceRefused('where', 'A plan is for several changes that belong together. Propose a single change with its own action.');
  }
  let destination: PlanDestination;
  if (input.create) {
    const place = await placeSpace(s, input.create);
    if (!place.parent || place.parent.privateTo || place.closed) {
      throw new SpaceRefused(
        'where',
        `Only the user would have ${place.name} once it's created, so it isn't part of a plan: create it at once with space.create, keep what belongs in it there with remember, then propose the plan for it.`,
      );
    }
    await notTooMany(s);
    destination = { name: place.name, create: { name: place.name, who: 'with others', in: place.parent.id, closed: false } };
  } else {
    const space = input.spaceId ? await spaceView(s, input.spaceId) : undefined;
    if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
    destination = { name: space.name, space };
  }
  const spaceId = destination.space?.id ?? destination.create!.in;
  const [waiting] = await s.tx<{ id: string }[]>`
    select id from proposals
    where ${yours(s)} and action = 'plan' and state = 'open' and expires_at > now() and space_id = ${spaceId}::uuid
      and lower(coalesce(change->'space'->>'name', '')) = lower(${destination.create?.name ?? ''})
    limit 1
  `;
  if (waiting) {
    throw new SpaceRefused('person', `A plan for ${destination.name} already waits for the user (proposal:${waiting.id}). Nothing can be added to it: to revise it, withdraw it with proposal.withdraw and propose the whole plan again.`);
  }
  const seen = new Set<string>();
  for (const [index, step] of input.steps.entries()) {
    try {
      const key = stepKey(step);
      if (seen.has(key)) throw new SpaceRefused('person', 'It repeats an earlier change.');
      seen.add(key);
      await stepFits(s, destination, step);
    } catch (error) {
      if (error instanceof SpaceRefused) throw new SpaceRefused(error.reason, `Change ${index + 1}: ${error.message}`);
      if (error instanceof AccessDenied) throw new AccessDenied(`Change ${index + 1}: ${error.message}`, error.refusal);
      throw error;
    }
  }
  return insertProposal(s, {
    spaceId,
    action: 'plan',
    itemId: null,
    change: { ...(destination.create && { space: destination.create }), steps: input.steps },
    request: false,
    reason: input.why?.trim() || null,
  });
}

/** What a change is about, so a plan holds each one once. */
function stepKey(step: PlanStep): string {
  switch (step.action) {
    case 'publish':
      return `item:${step.item}`;
    case 'share task':
      return `task:${step.task}`;
    case 'change members':
      return `person:${step.person ?? step.email?.toLowerCase()}`;
    case 'add rule':
      return `new rule:${ruleText(step.text)}`;
    default:
      return `rule:${step.rule}`;
  }
}

const leaving = 'Leaving a space is a decision of its own, not part of a plan: propose it on its own with members.change.';

/** Whether a change fits a plan's space, checked as proposing it on its own checks it. */
async function stepFits(s: Session, destination: PlanDestination, step: PlanStep): Promise<void> {
  const { space } = destination;
  const elsewhere = new SpaceRefused('where', `It’s in another space. A plan’s changes are all in one space, ${destination.name}: propose changes elsewhere on their own.`);
  switch (step.action) {
    case 'publish':
    case 'share task': {
      // What a plan shares is in its space already, on the person's side, so a space it creates has nothing to share yet.
      if (!space) throw new SpaceRefused('where', `Nothing is in ${destination.name} until it’s created, so there’s nothing in it to share yet. Propose the plan without it, and sharing once ${destination.name} exists.`);
      const fits = step.action === 'publish' ? await publishFits(s, step.item) : await taskShareFits(s, step.task);
      if (fits.space.id !== space.id) throw elsewhere;
      return;
    }
    case 'change members':
      // Leaving ends the person's access to the plan's space, so it's a decision of its own.
      if (step.member === 'remove' && step.person === personOf(s.principal)) throw new SpaceRefused('person', leaving);
      if (space) return memberProposalFits(s, space, { person: step.person ? { id: step.person } : undefined, change: step.member });
      if (step.member === 'make member' || step.member === 'remove') throw new SpaceRefused('person', `Nobody is in ${destination.name} until it’s created.`);
      if (step.person === personOf(s.principal)) throw new SpaceRefused('person', `The user is ${destination.name}’s admin once it’s created.`);
      return;
    default: {
      if (!space) {
        if (step.action !== 'add rule') throw new SpaceRefused('missing', `${destination.name} has no rules until it’s created.`);
        return;
      }
      const change = await ruleChange(
        s,
        step.action === 'add rule'
          ? { action: step.action, spaceId: space.id, kind: step.kind, text: step.text, shared: step.shared, onlyHere: step.onlyHere }
          : step.action === 'change rule'
            ? { action: step.action, spaceId: space.id, ruleId: step.rule, text: step.text }
            : { action: step.action, spaceId: space.id, ruleId: step.rule },
      );
      if (change.request) {
        throw new SpaceRefused(
          'admin',
          `Only ${space.name}’s admins change its shared rules, so that’s a request to them, which one of them decides on its own: propose it with guidance.propose, not in a plan.`,
        );
      }
    }
  }
}

/**
 * A plan as the reader sees it now: each change, and what they add up to. While it waits for the
 * person it's for, it also says why a change can't be made now, if one can't. Whether an email has
 * an account is looked up only where they decide.
 */
async function planNow(s: Session, proposal: Proposal, spaces: Space[], deciding: boolean, findAccount?: FindAccount): Promise<PlanView | null> {
  if (proposal.action !== 'plan') return null;
  const me = personOf(s.principal);
  const { space: create, steps = [] } = proposal.change;
  const open = proposal.state === 'open' && proposal.privateTo === me;
  // Its changes are in the space it names, or once approved, the one it created.
  const view = create ? (proposal.spaceCreated ? await spaceView(s, proposal.spaceCreated) : undefined) : await spaceView(s, proposal.spaceId);
  const name = view?.name ?? create?.name ?? '';
  const where = view?.id ?? null;
  const parent = create ? spaces.find((space) => space.id === create.in) : undefined;
  // A space it creates is open to everyone in the one it goes in, so they're who has it.
  const parentView = parent && (await spaceView(s, parent.id));
  const reach = view ?? parentView;
  const names = await peopleNames(s, steps.map((step) => (step.action === 'change members' ? (step.person ?? null) : null)));

  let createView: PlanView['create'] = null;
  if (create) {
    let problem: string | null = null;
    if (open) {
      try {
        await placeSpace(s, { ...create, in: create.in ?? undefined });
      } catch (error) {
        if (!(error instanceof SpaceRefused)) throw error;
        problem = error.message;
      }
    }
    createView = {
      name: create.name,
      in: parent?.name ?? null,
      people: parentView?.members.length ?? 0,
      above: parentView?.reachedFromAbove ?? false,
      problem,
      cant: `${create.name} can’t be created${parent ? ` in ${parent.name}` : ''}`,
    };
  }

  const views: PlanStepView[] = [];
  for (const step of steps) {
    const base = { publication: null, item: null, task: null, member: null, rule: null, problem: null };
    if (step.action === 'publish') {
      const [item] = await s.tx<{ text: string; pageId: string; page: string | null; shared: boolean; spaceId: string }[]>`
        select c.body as text, c.page_id, c.private_to is null as shared, c.space_id,
               (select t.body from content t where t.page_id = c.page_id and t.kind = 'title' and ${visible(s, 't')} order by t.private_to is null limit 1) as page
        from content c where c.id = ${step.item}::uuid and ${visible(s, 'c')}
      `;
      const publication = open ? ((await publicationOf(s, step.item)) ?? null) : null;
      const page = publication?.pageTitle ?? item?.page ?? 'Untitled';
      // Where it is, if not where the plan shares it, such as a space its page moved to.
      const there = spaces.find((space) => space.id === item?.spaceId);
      let problem: string | null = null;
      if (open) {
        if (!item) problem = 'It’s gone, or you can no longer see it.';
        else if (item.shared) problem = 'It’s shared already.';
        else if (!publication) problem = 'It isn’t yours to share there.';
        else if (item.spaceId !== where) problem = `It’s in ${there?.privateTo && !there.parentId ? 'your personal space' : there?.name} now.`;
        else if (publication.sharedAs) problem = 'You shared it already.';
        else if (!publication.current) problem = 'It was changed or replaced since.';
      }
      views.push({ ...base, action: step.action, publication, item: item ? { text: item.text, page, pageId: item.pageId } : null, problem, cant: `what’s on “${page}” can’t be shared` });
    } else if (step.action === 'share task') {
      const task = await readTask(s, step.task);
      let problem: string | null = null;
      if (open) {
        if (!task) problem = 'It’s gone, or you can no longer see it.';
        else if (task.privateTo === null) problem = 'It’s shared already.';
        else if (task.doneAt) problem = 'It’s done.';
        else if (task.privateTo !== me || task.spaceId !== where) problem = 'It isn’t yours to share there.';
      }
      views.push({
        ...base,
        action: step.action,
        task: task ? { title: task.title, description: task.description, due: task.due, shown: taskShown(task) } : null,
        problem,
        cant: task ? `the task “${task.title}” can’t be shared` : 'the task can’t be shared',
      });
    } else if (step.action === 'change members') {
      const account = step.email && deciding && findAccount ? await findAccount(step.email) : undefined;
      const subject = step.person && names.has(step.person) ? step.person : account?.id;
      // Who has the space now: in one it creates, everyone in the space it goes in.
      const above = !view && subject ? parentView?.members.find((member) => member.id === subject) : undefined;
      const standing = view && subject ? view.members.find((member) => member.id === subject) : above && { ...above, member: false, through: above.member ? (parent?.name ?? null) : above.through };
      const who = (step.person ? (names.get(step.person) ?? step.personName) : account?.name) ?? step.email ?? 'They';
      let problem: string | null = null;
      if (open) {
        if (step.member === 'remove' && subject === me) problem = 'Leaving a space is a decision of its own, not part of a plan.';
        else if (step.person && !names.has(step.person)) problem = `You no longer share a space with ${step.personName ?? 'them'}, so they can’t be added this way. Ask for their email instead.`;
        else if (step.email && deciding && !account) problem = `No one uses Homing with ${step.email} yet. Once they’re invited to Homing, they can be added.`;
        else if (view) {
          try {
            await memberProposalFits(s, view, { person: subject ? { id: subject } : undefined, change: step.member });
          } catch (error) {
            if (!(error instanceof SpaceRefused)) throw error;
            problem = error.message;
          }
        }
      }
      views.push({
        ...base,
        action: step.action,
        member: {
          change: step.member,
          name: step.person ? (names.get(step.person) ?? step.personName ?? null) : (account?.name ?? null),
          email: step.email ?? null,
          found: step.person ? names.has(step.person) : deciding ? Boolean(account) : null,
          inSpace: standing?.member ?? false,
          through: standing?.through ?? null,
        },
        problem,
        cant: { add: `${who} can’t be added`, 'make admin': `${who} can’t be made an admin`, 'make member': `${who} can’t be made a member`, remove: `${who} can’t be removed` }[step.member],
      });
    } else if (step.action === 'add rule') {
      let problem: string | null = null;
      if (open && view && step.shared && !view.admin) problem = `Only ${view.name}’s admins change its shared rules.`;
      views.push({ ...base, action: step.action, rule: { kind: step.kind, text: step.text, now: null, shared: step.shared, onlyHere: step.onlyHere }, problem, cant: `the new ${step.kind} can’t be added` });
    } else if (step.action === 'change rule' || step.action === 'remove rule') {
      const rule = await ruleFor(s, step.rule);
      let problem: string | null = null;
      if (open) {
        if (!rule?.current || rule.spaceId !== where) problem = 'It was changed or removed since.';
        else if (rule.shared && !view?.admin) problem = `Only ${name}’s admins change its shared rules.`;
      }
      const kind = rule?.kind ?? 'preference';
      views.push({
        ...base,
        action: step.action,
        rule: { kind, text: step.action === 'change rule' ? step.text : null, now: rule?.text ?? null, shared: rule?.shared ?? false, onlyHere: rule?.onlyHere ?? false },
        problem,
        cant: `the ${kind} can’t be ${step.action === 'change rule' ? 'changed' : 'removed'}`,
      });
    } else {
      // Nothing else is ever stored in a plan, but if it were, it could still only be declined.
      views.push({ ...base, action: (step as { action: PlanStep['action'] }).action, problem: 'Homing can’t make this change.', cant: 'a change can’t be made' });
    }
  }

  // Whoever it adds who has no access yet sees what's shared there from then on.
  const adding = views.flatMap((step) => (step.member && (step.member.change === 'add' || step.member.change === 'make admin') && !step.member.inSpace && !step.member.through ? [step.member.name ?? step.member.email ?? 'someone'] : []));
  return {
    create: createView,
    space: name,
    spaceId: where,
    steps: views,
    audience: { people: reach?.members.length ?? 0, above: reach?.reachedFromAbove ?? false, adding },
    sees: open && adding.length ? await seenThere(s, { where, parent: create?.in ?? null }, steps, views, spaces) : null,
    shown: JSON.stringify([
      create?.name ?? '',
      ...views.map((step) => (step.item ? `${step.item.page}\n${step.item.text}` : step.task ? step.task.shown : step.rule?.now ?? '')),
    ]),
  };
}

/**
 * What someone a plan adds will see in its space once it's approved, as the person deciding can
 * tell: its shared pages, archived ones apart, its open shared tasks, the shared rules that apply
 * there, set in it or above it, and the spaces in it that aren't closed. Rules included for everyone
 * reach someone only if they can open where they're set, and what the new person can open elsewhere
 * is never looked up, since that would tell the person deciding. So the included rules the person
 * deciding sees are counted by where they're set, and of what's included that they can't open, only
 * that there is some, which their admin rights already show them.
 */
async function seenThere(s: Session, at: { where: string | null; parent: string | null }, steps: PlanStep[], views: PlanStepView[], spaces: Space[]): Promise<NonNullable<PlanView['sees']>> {
  const { where, parent } = at;
  let now = { pages: 0, archived: 0, tasks: 0 };
  let rules: Rule[] = [];
  let inside = 0;
  if (at.where) {
    [now] = await s.tx<{ pages: number; archived: number; tasks: number }[]>`
      with shared_pages as (
        select p.archived from pages p
        where p.space_id = ${at.where}::uuid and coalesce(p.type, '') not in ('guidance', 'skill', 'overview')
          and exists (
            select from content c
            where c.page_id = p.id and c.private_to is null and c.kind in ('title', 'text')
              and not exists (select from content r where r.supersedes = c.id and r.private_to is null)
          )
      )
      select (select count(*) from shared_pages where not archived)::int as pages,
             (select count(*) from shared_pages where archived)::int as archived,
             (select count(*) from tasks t where t.space_id = ${at.where}::uuid and t.private_to is null and t.done_at is null)::int as tasks
    `;
    rules = await rulesFor(s, at.where);
    // The spaces in it they'd have too: down through every one that isn't closed.
    const below = (id: string): number => spaces.filter((space) => space.parentId === id && !space.closed).reduce((sum, space) => sum + 1 + below(space.id), 0);
    inside = below(at.where);
  } else if (at.parent) {
    // A new space gets the rules that reach it from the space it goes in.
    rules = (await rulesFor(s, at.parent)).filter((rule) => !(rule.spaceId === at.parent && rule.onlyHere));
  }
  const shared = rules.filter((rule) => rule.privateTo === null && !rule.personal && rule.includedIn === null);
  // Included for everyone there, by the space or one above it, not by the person deciding for themselves.
  const included = new Map<string, number>();
  for (const rule of rules) {
    if (rule.privateTo !== null || !rule.includedIn?.shared || rule.includedIn.personal) continue;
    const from = rule.spaceName ?? 'another space';
    included.set(from, (included.get(from) ?? 0) + 1);
  }
  // What the space, or a space above it, includes for everyone that the person deciding can't open,
  // which they learn only where they're an admin.
  const byId = new Map(spaces.map((space) => [space.id, space]));
  let elsewhere = false;
  for (let at = (where ?? parent) ? byId.get((where ?? parent)!) : undefined; at && !elsewhere; at = at.parentId ? byId.get(at.parentId) : undefined) {
    elsewhere = (await includesNotOpen(s, at.id)).some((include) => include.kind === 'rules');
  }
  const titles = new Set(views.flatMap((step) => (step.publication?.sharesTitle && step.item ? [step.item.pageId] : [])));
  const removed = steps.filter((step, index) => step.action === 'remove rule' && views[index].rule?.shared).length;
  return {
    pages: now.pages + titles.size,
    archived: now.archived,
    tasks: now.tasks + steps.filter((step) => step.action === 'share task').length,
    rules: shared.length + steps.filter((step) => step.action === 'add rule' && step.shared).length - removed,
    included: [...included].map(([from, count]) => ({ from, rules: count })),
    elsewhere,
    spaces: inside,
  };
}

/**
 * Makes every change in a plan, as the person deciding it and in the transaction that decides it:
 * exactly what was shown, each checked again as it's made. If one can't be made, nothing is, and
 * the person is told which one and why. Returns the space it created, if it created one.
 */
async function approvePlan(s: Session, proposal: Proposal, decision: { shown?: string; findAccount?: FindAccount }): Promise<string | null> {
  const plan = (await planNow(s, proposal, await listSpaces(s), true, decision.findAccount))!;
  if (decision.shown !== plan.shown) throw new Undecidable('changed', 'Something in it changed after you opened this. Check it again before approving it.');
  const blocked = [plan.create, ...plan.steps].find((step) => step?.problem);
  if (blocked) throw new Undecidable('changed', `Nothing changed, because ${blocked.cant}. ${blocked.problem}`);
  const failed = (cant: string, error: unknown) => {
    const why = refusalOf(error);
    if (why === undefined) return error;
    return new Undecidable('changed', `Nothing changed, because ${cant}. ${why}`);
  };
  const { space: create, steps = [] } = proposal.change;
  let created: string | null = null;
  if (create) {
    try {
      created = (await newSpace(s, { name: create.name, who: create.who, in: create.in ?? undefined, closed: create.closed })).id;
    } catch (error) {
      throw failed(plan.create!.cant, error);
    }
  }
  const spaceId = created ?? proposal.spaceId;
  for (const [index, step] of steps.entries()) {
    try {
      await makeStep(s, spaceId, step, plan.steps[index], decision.findAccount);
    } catch (error) {
      throw failed(plan.steps[index].cant, error);
    }
  }
  return created;
}

/** Makes one change of a plan as it was shown, checked again as it's made. */
async function makeStep(s: Session, spaceId: string, step: PlanStep, shown: PlanStepView, findAccount?: FindAccount): Promise<void> {
  switch (step.action) {
    case 'publish': {
      const publication = await publicationOf(s, step.item);
      if (!publication?.current || !shown.item) throw new Undecidable('changed', 'It was changed, replaced or shared since.');
      if (!(await publishItem(s, step.item, spaceId, shown.item.text))) throw new Undecidable('changed', 'It changed after you opened this.');
      return;
    }
    case 'share task': {
      await s.tx`select id from tasks where id = ${step.task}::uuid for update`;
      const task = await readTask(s, step.task);
      if (!task || task.privateTo === null || task.doneAt || task.spaceId !== spaceId) throw new Undecidable('changed', 'It was shared, done or removed since.');
      if (taskShown(task) !== shown.task?.shown) throw new Undecidable('changed', 'It changed after you opened this.');
      if (!(await shareTask(s, step.task))) throw new Undecidable('changed', 'It can’t be shared from here anymore.');
      return;
    }
    case 'change members': {
      // Someone the person still shares a space with, or the email's owner, as when it's proposed alone.
      if (step.person && !(await peopleNames(s, [step.person])).has(step.person)) {
        throw new SpaceRefused('person', `You no longer share a space with ${step.personName ?? 'them'}, so they can’t be added this way. Ask for their email instead.`);
      }
      const person = step.person ?? (step.email && findAccount ? (await findAccount(step.email))?.id : undefined);
      if (!person) throw new SpaceRefused('person', `No one uses Homing with ${step.email} yet. Once they’re invited to Homing, they can be added.`);
      if (step.member === 'remove' && person === personOf(s.principal)) throw new SpaceRefused('person', 'Leaving a space is a decision of its own, not part of a plan.');
      await changeMember(s, spaceId, person, step.member);
      return;
    }
    case 'add rule':
      await addRule(s, { spaceId, kind: step.kind, body: step.text, shared: step.shared, onlyHere: step.onlyHere });
      return;
    case 'change rule':
    case 'remove rule': {
      // Held until the plan is made, so nobody changes the rule between the check and the change.
      await s.tx`select id from content where id = ${step.rule}::uuid and ${visible(s, 'content')} for update`;
      const rule = await ruleFor(s, step.rule);
      if (!rule?.current || rule.spaceId !== spaceId || rule.text !== shown.rule?.now) throw new Undecidable('changed', 'It was changed or removed since.');
      if (step.action === 'change rule') await editRule(s, rule.id, step.text);
      else await removeRule(s, rule.id);
      return;
    }
    default:
      throw new Undecidable('changed', 'Homing can’t make this change.');
  }
}

/** Why a change was refused, in words for the person, or undefined when it wasn't a refusal. */
function refusalOf(error: unknown): string | undefined {
  if (error instanceof Undecidable || error instanceof SpaceRefused || error instanceof AccessDenied || error instanceof TaskRefused || error instanceof IncludeRefused) return error.message;
  if (error instanceof postgres.PostgresError && ['42501', '23514', '40001'].includes(error.code)) return `${error.message[0].toUpperCase()}${error.message.slice(1)}.`;
}

/** A change the store refused as it was shown, such as an item that moved since, for the person to see why. */
function changedSince(error: unknown): never {
  const why = refusalOf(error);
  throw why === undefined ? error : new Undecidable('changed', why);
}

/** A proposal the person can see, with what they need to decide it. */
export async function readProposal(s: Session, proposalId: string, findAccount?: FindAccount): Promise<ProposalView | undefined> {
  const [proposal] = await s.tx<Proposal[]>`
    select ${columns(s)} from proposals where id = ${proposalId}::uuid and ${seen(s)}
  `;
  if (!proposal) return undefined;
  const spaces = await listSpaces(s);
  const space = spaces.find((candidate) => candidate.id === proposal.spaceId);
  if (!space) return undefined;
  const above = spaces.find((candidate) => candidate.id === space.parentId);
  const rule = proposal.itemId && proposal.action !== 'publish' ? await ruleFor(s, proposal.itemId) : undefined;
  let publication = proposal.action === 'publish' && proposal.itemId ? ((await publicationOf(s, proposal.itemId)) ?? null) : null;
  if (proposal.action === 'publish' && !publication && proposal.itemId) {
    // Once shared, the item may have moved to the shared side: it still shows what was shared.
    const [item] = await s.tx<Publication['item'][]>`select ${itemColumns(s)} from content where id = ${proposal.itemId}::uuid and ${visible(s, 'content')}`;
    const [title] = item ? await s.tx<{ body: string }[]>`select body from content where page_id = ${item.pageId}::uuid and kind = 'title' and ${visible(s, 'content')} order by private_to is null limit 1` : [];
    if (item) publication = { item, pageTitle: title?.body ?? 'Untitled', sharesTitle: false, hidden: [], hiddenUnseen: 0, hiddenElsewhere: 0, copy: false, sharedText: null, current: false, sharedAs: null, readFrom: null };
  }
  const task: Task | undefined = proposal.taskId ? await readTask(s, proposal.taskId) : undefined;
  const audienceOf = proposal.action === 'publish' || proposal.action === 'share task' ? await spaceView(s, proposal.spaceId) : undefined;
  const names = await peopleNames(s, [proposal.privateTo, proposal.decidedBy, proposal.change.person ?? null]);
  const admins = proposal.request ? ((await spaceView(s, proposal.spaceId))?.members ?? []).filter((member) => member.admin).map((member) => member.name) : [];
  const created = proposal.spaceCreated ? spaces.find((candidate) => candidate.id === proposal.spaceCreated) : undefined;
  // Whether an email has an account is looked up only where the person it was proposed to decides,
  // while they're an admin of the space.
  const deciding = proposal.privateTo === personOf(s.principal) && space.admin && findAccount !== undefined;
  const account = proposal.change.email && deciding ? await findAccount!(proposal.change.email) : undefined;
  // Who it's about, if the reader can see them, and whether they're in the space now or through a space above.
  const subject = proposal.change.person && names.has(proposal.change.person) ? proposal.change.person : account?.id;
  const standing = proposal.action === 'change members' && subject ? (await spaceView(s, proposal.spaceId))?.members.find((member) => member.id === subject) : undefined;
  return {
    ...proposal,
    space: {
      name: space.name,
      personal: space.privateTo !== null && space.parentId === null,
      within: above ? (above.privateTo !== null && above.parentId === null ? 'your personal space' : above.name) : null,
    },
    rule: rule ? { kind: rule.kind, text: rule.text, shared: rule.shared, onlyHere: rule.onlyHere, current: rule.current } : null,
    alreadyApplies: proposal.action === 'add rule' ? await rulesFor(s, proposal.spaceId) : await rulesBeforePlan(s, proposal),
    yours: proposal.privateTo === personOf(s.principal),
    names: {
      proposedTo: names.get(proposal.privateTo) ?? null,
      decidedBy: proposal.decidedBy && proposal.decidedBy !== personOf(s.principal) ? (names.get(proposal.decidedBy) ?? null) : null,
    },
    admins,
    publication,
    conversion: await conversionFor(s, proposal),
    archive: proposal.action === 'archive space' ? { spaces: spaces.filter((inside) => isInside(inside, proposal.spaceId, spaces)).length, private: space.privateTo !== null, archived: space.archived, stands: await spaceStands(s, proposal) } : null,
    task: task ? { title: task.title, description: task.description, due: task.due, done: task.doneAt !== null, shared: task.privateTo === null, shown: taskShown(task) } : null,
    page: proposal.pageId ? await pageNow(s, proposal) : null,
    include: await includeFor(s, proposal),
    audience: audienceOf ? { people: audienceOf.members.length, above: audienceOf.reachedFromAbove } : null,
    places: proposal.action === 'add space' && proposal.state === 'open' && proposal.privateTo === personOf(s.principal) ? await placesFor(s, spaces) : [],
    created: created ? { id: created.id, name: created.name, where: whereItIs(created, spaces) } : null,
    member:
      proposal.action === 'change members'
        ? {
            change: proposal.change.member!,
            // Someone the reader no longer shares a space with keeps the name they had, and can't be added this way.
            name: proposal.change.person ? (names.get(proposal.change.person) ?? proposal.change.personName ?? null) : (account?.name ?? null),
            email: proposal.change.email ?? null,
            found: proposal.change.person ? names.has(proposal.change.person) : deciding ? Boolean(account) : null,
            inSpace: standing?.member ?? false,
            through: standing?.through ?? null,
            why: proposal.reason,
          }
        : null,
    plan: await planNow(s, proposal, spaces, deciding, findAccount),
    run: proposal.action === 'run tool' ? await runNow(s, proposal) : null,
    move: await moveFor(s, proposal, spaces),
  };
}

/** For a tool to run: whether its service is still connected in the space, and whether the tool runs without asking now, exactly as shown. */
async function runNow(s: Session, proposal: Proposal): Promise<ProposalView['run']> {
  const tool = proposal.change.tool;
  const place = proposal.placeId ? await placeById(s, proposal.placeId) : undefined;
  if (!place || !tool) return { removed: true, allowed: false };
  return { removed: place.removed, allowed: runsAtOnce(place, tool) };
}

/**
 * For a plan with new rules, while it waits: the rules that already apply in its space, or in a
 * space it creates, those that reach it from the space it goes in.
 */
async function rulesBeforePlan(s: Session, proposal: Proposal): Promise<Rule[]> {
  if (proposal.action !== 'plan' || proposal.state !== 'open' || !proposal.change.steps?.some((step) => step.action === 'add rule')) return [];
  const rules = await rulesFor(s, proposal.spaceId);
  return proposal.change.space ? rules.filter((rule) => !(rule.spaceId === proposal.spaceId && rule.onlyHere)) : rules;
}

/** What sharing the space would do, for the person it's proposed to, while it's in their personal tree. */
async function conversionFor(s: Session, proposal: Proposal): Promise<ProposalView['conversion']> {
  if (proposal.action !== 'share space' || proposal.privateTo !== personOf(s.principal)) return null;
  const conversion = await conversionOf(s, proposal.spaceId);
  // Shared since, or archived, it can't be shared from here.
  if (!conversion || conversion.space.archived) return null;
  return {
    rulesLeaving: conversion.rulesLeaving.map((rule) => ({ kind: rule.kind, text: rule.body, from: rule.spaceName, elsewhere: rule.elsewhere })),
    skillsLeaving: conversion.skillsLeaving,
    places: conversion.places,
    modelOff: conversion.modelOff,
    shown: rulesShown(conversion.rulesLeaving),
  };
}

/**
 * What adding or removing an include brings in, for the reader, as it is now: the rules set in the
 * space it points to that would reach them, or the skill. Nothing at all for a reader who can't open
 * what it points to, though an admin of the space still learns whether an include for everyone that
 * they can't open is there, so they can stop it.
 */
async function includeFor(s: Session, proposal: Proposal): Promise<IncludeView | null> {
  if (proposal.action !== 'add include' && proposal.action !== 'remove include') return null;
  const target = proposal.target;
  const removal = proposal.action === 'remove include' ? `include:${proposal.includeId}` : undefined;
  let current = true;
  if (removal) {
    const [row] = target
      ? await s.tx<{ there: boolean }[]>`
          select removed_at is null as there from includes where id = ${proposal.includeId}::uuid and include_open(space_included, skill_included)
        `
      : await s.tx<{ there: boolean }[]>`select true as there from includes_not_open(${proposal.spaceId}::uuid) where id = ${proposal.includeId}::uuid`;
    current = row?.there === true;
  }
  const closed: IncludeView = { open: false, space: null, rules: [], skill: null, current, shown: removal && current ? removal : '' };
  if (!target) return closed;
  if (target.space !== undefined) {
    const space = (await listSpaces(s)).find((candidate) => candidate.id === target.space);
    if (!space) return closed;
    const rules = await rulesIncludedFrom(s, space.id);
    return {
      open: true,
      space: { id: space.id, name: space.name },
      rules: rules.map((rule) => ({ kind: rule.kind, text: rule.body, yours: rule.privateTo !== null })),
      skill: null,
      current,
      shown: removal ?? [`space:${space.id}`, ...rules.map((rule) => `${rule.id}:${rule.kind}:${rule.body}`)].join('\n'),
    };
  }
  const skill = await readSkill(s, target.skill);
  if (!skill) return closed;
  return {
    open: true,
    space: null,
    rules: [],
    skill: { pageId: skill.pageId, name: skill.name, description: skill.description, from: skill.spaceName },
    current,
    shown: removal ?? `skill:${skill.pageId}:${skill.name}:${skill.description}`,
  };
}

/** The rules leaving a space as they're shown, so approving keeps or shares only those. */
function rulesShown(rules: { id: string; kind: RuleKind; body: string }[]): string {
  return rules.map((rule) => `${rule.id}:${rule.kind}:${rule.body}`).join('\n');
}

/** "In Acme. Everyone in Acme has it.": where a space is and who has it, for its creator. */
function whereItIs(space: Space, spaces: Space[]): string {
  const parent = spaces.find((candidate) => candidate.id === space.parentId);
  if (space.privateTo) return parent && parent.parentId ? `In ${parent.name}, in your personal space. Only you have it.` : 'In your personal space. Only you have it.';
  if (!parent) return 'A space of its own. Only you have it until you add people.';
  return space.closed ? `In ${parent.name}. Only the people added to it have it.` : `In ${parent.name}. Everyone in ${parent.name} has it.`;
}

/** Where the person can put a new space: anywhere in their personal tree, and in the shared spaces they look after. */
async function placesFor(s: Session, spaces: Space[]): Promise<Place[]> {
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const personal = (space: Space) => space.privateTo !== null && space.parentId === null;
  // "Website, in Acme › Havbris": its own name first, as New space has it.
  const label = (space: Space) => {
    if (personal(space)) return 'Your personal space';
    const above: string[] = [];
    for (let at = space.parentId ? byId.get(space.parentId) : undefined; at; at = at.parentId ? byId.get(at.parentId) : undefined) {
      above.unshift(personal(at) ? 'your personal space' : at.name);
    }
    return above.length ? `${space.name}, in ${above.join(' › ')}` : space.name;
  };
  // Who has a shared space, as its Members shows them: the people in it and in the spaces above it
  // until one is closed, and whether people above that the person can't open have it too.
  const memberships = await s.tx<{ spaceId: string; personId: string }[]>`
    select space_id, person_id from memberships where space_id in (${accessibleSpaces(s)})
  `;
  const audience = (space: Space) => {
    const people = new Set<string>();
    let above = false;
    for (let at: Space | undefined = space; at; ) {
      for (const row of memberships) if (row.spaceId === at.id) people.add(row.personId);
      if (at.closed || !at.parentId) break;
      const next = byId.get(at.parentId);
      if (!next) above = true;
      at = next;
    }
    return { people: people.size, above };
  };
  // An archived space takes no new ones.
  const mine = spaces.filter((space) => space.privateTo && !space.archived).sort((a, b) => Number(personal(b)) - Number(personal(a)));
  const shared = spaces.filter((space) => !space.privateTo && space.admin && !space.archived);
  return [
    ...mine.map((space) => ({ id: space.id, label: label(space), name: space.name, mine: true, personal: personal(space) })),
    ...shared.map((space) => ({ id: space.id, label: label(space), name: space.name, mine: false, personal: false, ...audience(space) })),
  ];
}

/** The person's proposals waiting in a space for them to decide or send, oldest first. */
export async function openProposals(s: Session, spaceId: string): Promise<Proposal[]> {
  return s.tx<Proposal[]>`
    select ${columns(s)} from proposals
    where space_id = ${spaceId}::uuid and ${yours(s)} and state = 'open' and expires_at > now() and ${ruleStands(s, 'proposals')} and ${taskStands(s, 'proposals')} and ${includeStands(s, 'proposals')} and ${spaceOpen(s, 'proposals')}
      and ${pageStands(s, 'proposals')}
    order by created_at
  `;
}

/** Of these drafts, those an email of the person's that waits for them to send holds, each with that proposal's id. */
export async function sendsOfDrafts(s: Session, drafts: string[]): Promise<Map<string, string>> {
  if (drafts.length === 0) return new Map();
  const rows = await s.tx<{ id: string; draft: string }[]>`
    select id, change -> 'mail' ->> 'draft' as draft from proposals
    where ${yours(s)} and action = 'send' and state = 'open' and expires_at > now() and change -> 'mail' ->> 'draft' in ${s.tx(drafts)}
  `;
  return new Map(rows.map((row) => [row.draft, row.id]));
}

/**
 * The person's own proposals and requests still waiting whose words match: the rule, space, person,
 * item, task or page they're about, and why. Optionally within a space and the spaces below it.
 */
export async function searchProposals(s: Session, query: string, options: { spaceId?: string; limit?: number } = {}): Promise<Proposal[]> {
  const terms = await termsOf(s, query);
  if (!terms) return [];
  const within = options.spaceId ? s.tx`and space_id in (select space_subtree(${options.spaceId}::uuid))` : s.tx``;
  // Someone has only a few waiting, so their words are matched as they are, without an index.
  const words = s.tx`to_tsvector('simple', concat_ws(' ',
    change->>'text', change->>'name', change->>'personName', change->>'email', reason, change->'mail'->>'subject', change->'mail'->>'text',
    change->'event'->>'subject', change->'event'->>'text', change->'message'->>'text', change->'message'->'where'->>'name', change->'tool'->>'name',
    (select string_agg(concat_ws(' ', person->>'name', person->>'address'), ' ') from jsonb_array_elements(coalesce(change->'mail'->'to', change->'event'->'attendees', '[]')) person),
    (select c.body from content c where c.id = proposals.item_id and ${visible(s, 'c')}),
    (select t.title from tasks t where t.id = proposals.task_id and ${visible(s, 't')}),
    (select t.body from content t where t.page_id = proposals.page_id and t.kind = 'title' and ${visible(s, 't')} order by t.private_to is null limit 1),
    case when action in ('archive space', 'share space', 'move space') then (select x.name from spaces x where x.id = proposals.space_id) end,
    case when action = 'move space' then (select x.name from spaces x where x.id = (proposals.change->>'into')::uuid and x.id in (${accessibleSpaces(s)})) end,
    -- A plan: the space it creates, and what each change is about.
    change->'space'->>'name',
    (select string_agg(concat_ws(' ', step->>'text', step->>'personName', step->>'email',
              (select c.body from content c where c.id = (step->>'item')::uuid and ${visible(s, 'c')}),
              (select t.title from tasks t where t.id = (step->>'task')::uuid and ${visible(s, 't')}),
              (select r.body from content r where r.id = (step->>'rule')::uuid and ${visible(s, 'r')})), ' ')
     from jsonb_array_elements(case when action = 'plan' then change->'steps' else '[]' end) step)
  ))`;
  return s.tx<Proposal[]>`
    select ${columns(s)} from proposals
    where ${yours(s)} and state in ('open', 'requested') and expires_at > now() ${within}
      and ${ruleStands(s, 'proposals')} and ${taskStands(s, 'proposals')} and ${spaceOpen(s, 'proposals')} and ${pageStands(s, 'proposals')}
      and ${words} @@ to_tsquery('simple', ${terms})
    order by ts_rank(${words}, to_tsquery('simple', ${terms}), 1) desc, created_at desc
    limit ${options.limit ?? 5}
  `;
}

/**
 * Requests in a space the person can see: the ones they sent, still waiting or decided in the last
 * week, and as an admin, the ones waiting for them. Oldest first.
 */
export async function requestsIn(s: Session, spaceId: string): Promise<(Proposal & { yours: boolean })[]> {
  return s.tx<(Proposal & { yours: boolean })[]>`
    select ${columns(s)}, private_to = ${personOf(s.principal) ?? null}::uuid as yours from proposals
    where space_id = ${spaceId}::uuid and ${seen(s)} and requested_at is not null
      and (state = 'requested' or decided_at > now() - interval '7 days' or expires_at > now() - interval '7 days')
    order by requested_at
  `;
}

/** A request the person sent to a space's admins, with where it stands. */
export interface SentRequest extends Proposal {
  space: string;
  within: string | null;
  kind: RuleKind;
  /** The new rule or the rule's new wording, or for a removal the rule as it is now. For an include, what it includes. */
  text: string | null;
  /** For an include: whether it's a space's rules or a skill. */
  included: 'rules' | 'skill' | null;
  admins: string[];
  decider: string | null;
}

/** The requests the person sent: those still waiting, and those settled in the last two weeks, newest first. */
export async function requestsSent(s: Session): Promise<SentRequest[]> {
  const me = personOf(s.principal) ?? null;
  const sent = await s.tx<(Proposal & Pick<SentRequest, 'space' | 'within' | 'kind' | 'text' | 'included'>)[]>`
    with sent as (
      select ${columns(s)} from proposals
      where private_to = ${me}::uuid and space_id in (${accessibleSpaces(s)}) and requested_at is not null
        and (state = 'requested' or coalesce(decided_at, expires_at) > now() - interval '14 days')
    )
    select sent.*, s.name as space,
           case when above.private_to is not null and above.parent_id is null then 'your personal space' else above.name end as within,
           coalesce(sent.change->>'kind', rule.kind, 'preference') as kind, coalesce(sent.change->>'text', rule.body, included.name) as text,
           included.kind as included
    from sent
    join spaces s on s.id = sent.space_id
    left join spaces above on above.id = s.parent_id and above.id in (${accessibleSpaces(s)})
    left join content rule on rule.id = sent.item_id and ${visible(s, 'rule')}
    ${includedName(s, 'sent')}
    order by sent.requested_at desc
  `;
  const admins = new Map<string, string[]>();
  for (const spaceId of new Set(sent.map((request) => request.spaceId))) {
    admins.set(spaceId, ((await spaceView(s, spaceId))?.members ?? []).filter((member) => member.admin && member.id !== me).map((member) => member.name));
  }
  const names = await peopleNames(s, sent.map((request) => request.decidedBy));
  return sent.map((request) => ({ ...request, admins: admins.get(request.spaceId) ?? [], decider: request.decidedBy ? (names.get(request.decidedBy) ?? null) : null }));
}

/** A proposal waiting for the person, as a list shows it. */
export interface Waiting {
  id: string;
  spaceId: string;
  space: string;
  /** Whether the space is the person's personal space. */
  personal: boolean;
  /** The space above it, if the person can open that. */
  within: string | null;
  action: Action;
  kind: RuleKind;
  /** The new rule or the rule's new wording, or for a removal the rule as it is now. */
  text: string | null;
  agent: string | null;
  /** For a space: whether the person asked for it, rather than the assistant suggesting it. */
  asked: boolean;
  /** For a change of members: what changes. The text is who it's about, by name or the email given. */
  member: MemberChange | null;
  /** For an include: whether it's a space's rules or a skill. The text is its name, if the person can open it. */
  included: 'rules' | 'skill' | null;
  /** For a plan: how many changes it makes in its space. The text is the space it creates, if it creates one. */
  changes: number | null;
  /**
   * For something to send: what it is, an email, an invitation, a change, a cancellation or an answer
   * from a calendar, or a message. The text is its subject, or a message's text.
   */
  sends: 'email' | OutgoingEvent['what'] | 'message' | null;
  /** For a message: where it goes, as its chat words it, and what others wrote there since it was proposed, as the last look found it, if it found any. */
  where: Conversation | null;
  since?: Since;
  /** For a tool to run: the service, by the person's name for it. The text is the tool's name. */
  service: string | null;
  /** For a request: whether it's sent, whether the person asked themselves, and who asked when it's someone else they know. */
  request: boolean;
  sent: boolean;
  yours: boolean;
  askedBy: string | null;
  createdAt: Date;
}

/**
 * Everything waiting for the person to decide, in every space they can open, oldest first: their
 * own proposals and requests they haven't sent, and as an admin, requests members sent.
 */
export async function waitingFor(s: Session): Promise<Waiting[]> {
  const me = personOf(s.principal) ?? null;
  const waiting = await s.tx<(Omit<Waiting, 'askedBy' | 'yours'> & { privateTo: string })[]>`
    select p.id, p.space_id, s.name as space, s.private_to is not null and s.parent_id is null as personal,
           case when above.private_to is not null and above.parent_id is null then 'your personal space' else above.name end as within,
           p.action, coalesce(p.change->>'kind', rule.kind, 'preference') as kind,
           coalesce(p.change->'mail'->>'subject', p.change->'event'->>'subject', p.change->'message'->>'text', p.change->'tool'->>'name', p.change->>'text', p.change->>'name', p.change->'space'->>'name', who.name, p.change->>'email', rule.body, task.title,
                    (select t.body from content t where t.page_id = p.page_id and t.kind = 'title' and ${visible(s, 't')} order by t.private_to is null limit 1),
                    case when p.action in ('archive space', 'share space', 'move space') then s.name end, included.name) as text,
           included.kind as included, p.agent, case when p.action = 'plan' then jsonb_array_length(p.change->'steps') end as changes,
           case when p.action = 'send' then coalesce(p.change->'event'->>'what', case when p.change ? 'message' then 'message' end, 'email') end as sends,
           p.change->'message'->'where' as "where", service.name as service,
           coalesce((p.change->>'asked')::boolean, false) as asked, p.change->>'member' as member, p.request, p.state = 'requested' as sent, p.private_to,
           coalesce(p.requested_at, p.created_at) as created_at
    from proposals p
    join spaces s on s.id = p.space_id
    left join spaces above on above.id = s.parent_id and above.id in (${accessibleSpaces(s)})
    left join content rule on rule.id = p.item_id and ${visible(s, 'rule')}
    left join tasks task on task.id = p.task_id
    left join people who on who.id = (p.change->>'person')::uuid
    left join places service on service.id = p.place_id and p.action = 'run tool'
    ${includedName(s, 'p')}
    where p.space_id in (${accessibleSpaces(s)}) and p.expires_at > now() and ${ruleStands(s, 'p')} and ${taskStands(s, 'p')} and ${includeStands(s, 'p')} and ${spaceOpen(s, 'p')} and ${pageStands(s, 'p')}
      and ((p.private_to = ${me}::uuid and p.state = 'open')
           or (p.state = 'requested' and p.private_to <> ${me}::uuid and admin_of(p.space_id)))
    order by coalesce(p.requested_at, p.created_at)
  `;
  const names = await peopleNames(s, waiting.map((item) => item.privateTo));
  return waiting.map(({ privateTo, ...item }) => {
    const since = item.action === 'send' ? sinceOf({ id: item.id, action: 'send', state: 'open', outcome: null }) : undefined;
    return { ...item, ...(since && { since }), yours: privateTo === me, askedBy: privateTo === me ? null : (names.get(privateTo) ?? null) };
  });
}

/**
 * For an include, whether it's a space's rules or a skill, and what it points to by name as the
 * reader can see it, or null when they can't open it. Joined as included.
 */
function includedName(s: Session, table: string) {
  const p = s.tx(table);
  return s.tx`left join lateral (
    select coalesce(${p}.change->>'what', 'rules') as kind, (
      select coalesce(t.body, x.name) from (
        select pi.space_included, pi.skill_included from proposal_includes pi where ${p}.action = 'add include' and pi.proposal_id = ${p}.id
        union all
        select i.space_included, i.skill_included from includes i where ${p}.action = 'remove include' and i.id = ${p}.include_id
      ) target
      left join spaces x on x.id = target.space_included and x.id in (${accessibleSpaces(s)})
      left join lateral (
        select t.body from content t
        where t.page_id = target.skill_included and t.kind = 'title' and ${visible(s, 't')} and ${current(s, 't')}
        order by t.private_to is null limit 1
      ) t on true
      where include_open(target.space_included, target.skill_included)
      limit 1
    ) as name
    where ${p}.action in ('add include', 'remove include')
  ) included on true`;
}

/** Removing an include waits only while it's there, as far as the reader can see. */
function includeStands(s: Session, table: string) {
  const p = s.tx(table);
  return s.tx`(${p}.include_id is null or not exists (select from includes i where i.id = ${p}.include_id and i.removed_at is not null))`;
}

/** A change or removal waits only while its rule is still there; one whose rule was removed has nothing left to decide. */
/** Sharing a task waits only while the task is still the person's own and open; once shared or done, there's nothing to decide. */
function taskStands(s: Session, table: string) {
  const p = s.tx(table);
  return s.tx`(${p}.task_id is null or exists (
    select from tasks t where t.id = ${p}.task_id and t.private_to is not null and t.done_at is null
  ))`;
}

/**
 * Archiving a space waits only while it's open, and while nothing archived or reopened it, or a
 * space above it, since it was proposed: archived another way, there's nothing to decide, and
 * reopened again, it doesn't come back.
 */
function spaceOpen(s: Session, table: string) {
  const p = s.tx(table);
  return s.tx`(${p}.action <> 'archive space' or (
      not exists (select from archived_since(${p}.space_id))
      and coalesce(archive_changed(${p}.space_id) <= ${p}.created_at, true)
    ))
    and (${p}.action <> 'share space' or (
      exists (select from spaces x where x.id = ${p}.space_id and x.private_to is not null)
      and not exists (select from archived_since(${p}.space_id))
    ))`;
}

/**
 * Archiving or reopening a page waits only while the person sees it, it isn't archived, or open,
 * already, and nobody archived or reopened it since it was proposed, so it never comes back.
 */
function pageStands(s: Session, table: string) {
  const p = s.tx(table);
  return s.tx`(${p}.page_id is null or exists (
    select from pages pg where pg.id = ${p}.page_id and (not pg.archived) = (${p}.action = 'archive page')
      and exists (select from content c where c.page_id = pg.id and ${visible(s, 'c')})
      and not exists (select from page_archives l where l.page_id = pg.id and l.at > ${p}.created_at and ${archivesSeen(s, 'l')})
  ))`;
}

/** Whether archiving a space still stands: nothing archived or reopened it, or a space above it, since it was proposed. */
async function spaceStands(s: Session, proposal: Pick<Proposal, 'id' | 'spaceId'>): Promise<boolean> {
  const [{ stands }] = await s.tx<{ stands: boolean }[]>`
    select coalesce(archive_changed(${proposal.spaceId}::uuid) <= (select created_at from proposals where id = ${proposal.id}::uuid), true) as stands
  `;
  return stands;
}

function ruleStands(s: Session, table: string) {
  const p = s.tx(table);
  return s.tx`(${p}.item_id is null or exists (
    select from content rule where rule.id = ${p}.item_id and ${visible(s, 'rule')} and ${current(s, 'rule')}
  ))`;
}

/**
 * Approves or rejects a proposal, once. Approving makes exactly the change
 * that was shown, as the person deciding, so it needs their rights at that
 * moment. A change or removal names the rule's text as it was shown, and if
 * the rule has changed since, nothing happens and it must be shown again.
 * A new rule can be kept to its space while approving it. A decision made
 * on a card in an assistant names it.
 *
 * For a request, the member who asked approves sending it, which changes
 * nothing yet, and then any admin of the space decides it the same way.
 * Returns undefined when there is no such proposal for this person.
 */
export async function decide(
  s: Session,
  proposalId: string,
  decision: {
    approve: boolean;
    shown?: string;
    onlyHere?: boolean;
    decidedIn?: string;
    space?: Partial<SpaceChange>;
    /** For sharing a space: where it goes, whether it's closed there, and what becomes of its rules, as the person set them. */
    share?: { in: string | null; closed: boolean; rules: RulesLeaving };
    findAccount?: FindAccount;
  },
): Promise<ProposalView | undefined> {
  const [proposal] = await s.tx<Proposal[]>`
    select ${columns(s)} from proposals where id = ${proposalId}::uuid and ${seen(s)} for update
  `;
  if (!proposal) return undefined;
  if (proposal.state === 'expired') throw new Undecidable('expired', 'This request has expired, so nothing changed.');
  const sending = proposal.request && proposal.state === 'open';
  if (proposal.state === 'withdrawn') throw new Undecidable('decided', 'It was withdrawn, so there’s nothing to decide.');
  if (proposal.state !== 'open' && proposal.state !== 'requested') throw new Undecidable('decided', 'This request was already decided.');
  if (proposal.state === 'requested' && proposal.privateTo === personOf(s.principal)) {
    throw new Undecidable('decided', 'You sent this request, so one of the space’s admins decides it.');
  }

  // What waits to be sent goes only by approving it as sending.ts does, never as part of another decision, and a tool is run only as running.ts does.
  if (proposal.action === 'send' && decision.approve) throw new Undecidable('changed', 'Send it from its own card or page.');
  if (proposal.action === 'run tool' && decision.approve) throw new Undecidable('changed', 'Run it from its own card or page.');
  const state = decision.approve ? (sending ? 'requested' : 'approved') : 'rejected';
  // The decision is recorded as the person, while they can see it, in the transaction that makes the
  // change: nothing is made without it.
  const settle = async (spaceCreated: string | null) => {
    const [settled] = await s.tx<{ id: string }[]>`
      update proposals set state = ${state}, decided_in = ${decision.decidedIn ?? null}, space_created = ${spaceCreated}::uuid
      where id = ${proposalId}::uuid and ${seen(s)}
      returning id
    `;
    if (!settled) throw new Undecidable('changed', 'You can’t decide this anymore, so nothing changed.');
  };
  let created: string | null = null;
  let left: ProposalView | undefined;
  if (decision.approve && !sending) {
    const { change } = proposal;
    if (proposal.action === 'publish') {
      // Approving shares exactly the text that was shown, in the space it was shown for, checked
      // again as it's shared: if the item changed since, it's shown again, and one that moved says where it is.
      const publication = await publicationOf(s, proposal.itemId!);
      if (!publication?.current) throw new Undecidable('changed', 'This was changed or replaced after you opened this page, so there’s nothing to share.');
      const shared = decision.shown !== undefined && (await publishItem(s, proposal.itemId!, proposal.spaceId, decision.shown).catch(changedSince));
      if (!shared) {
        throw new Undecidable('changed', 'This changed after you opened this page. Check it again before sharing it.');
      }
    } else if (proposal.action === 'share space') {
      if (!decision.share) throw new Undecidable('changed', 'Choose where it goes and what becomes of its rules.');
      const conversion = await conversionOf(s, proposal.spaceId);
      if (!conversion || conversion.space.archived) throw new Undecidable('changed', 'It was shared or archived after you opened this page, so there’s nothing to decide.');
      if (decision.shown !== rulesShown(conversion.rulesLeaving)) {
        throw new Undecidable('changed', 'The rules that stop applying in it changed after you opened this page. Check them again before sharing it.');
      }
      // Checked again as it moves, as in Settings: where it may go, the name there, and the rules leaving.
      await makeCollaborative(s, proposal.spaceId, { in: decision.share.in ?? undefined, closed: decision.share.closed, rules: decision.share.rules });
    } else if (proposal.action === 'move space') {
      // Held to the end, so what's checked here still holds as it moves: where it goes, as one of the
      // admins of both, and what it does, which must be what was proposed and shown.
      await s.tx`select pg_advisory_xact_lock(hashtext('homing.space_access'))`;
      const { into, from, effects } = change as MoveChange;
      const now = await moveNow(s, proposal);
      if (now.problem) throw new Undecidable('changed', `${now.problem} Nothing moved.`);
      if (decision.shown !== moveShown(from, into, effects)) throw new Undecidable('changed', 'It changed after you opened this. Check it again before moving it.');
      await moveSpace(s, proposal.spaceId, into).catch(changedSince);
    } else if (proposal.action === 'archive space') {
      // As one of its admins, now, and with the spaces in it that were shown; a space archived
      // meanwhile has nothing left to archive.
      const spaces = await listSpaces(s);
      const space = spaces.find((candidate) => candidate.id === proposal.spaceId);
      if (space?.archived) throw new Undecidable('changed', 'It was archived after you opened this page, so there’s nothing to decide.');
      if (!(await spaceStands(s, proposal))) throw new Undecidable('changed', 'It was archived and reopened since this was proposed, so there’s nothing to decide.');
      if (decision.shown !== String(spaces.filter((inside) => isInside(inside, proposal.spaceId, spaces)).length)) {
        throw new Undecidable('changed', 'Spaces went in or out of it after you opened this page. Check it again before archiving it.');
      }
      // Someone else may have archived it while this waited: then nothing changes.
      if (!(await archiveSpace(s, proposal.spaceId, true)).changed) throw new Undecidable('changed', 'It was archived after you opened this page, so there’s nothing to decide.');
    } else if (proposal.action === 'archive page' || proposal.action === 'reopen page') {
      // As the person, directly, on the page as it was shown: one archived or reopened meanwhile, or
      // that they can no longer see, has nothing left to decide.
      const archive = proposal.action === 'archive page';
      const page = await pageNow(s, proposal);
      const already = `It was ${archive ? 'archived' : 'reopened'} after you opened this, so there’s nothing to decide.`;
      if (!page) throw new Undecidable('changed', 'You can’t see this page anymore, so there’s nothing to decide.');
      if (page.archived === archive) throw new Undecidable('changed', already);
      if (!page.stands) throw new Undecidable('changed', `It was ${archive ? 'archived and reopened' : 'reopened and archived again'} since this was proposed, so there’s nothing to decide.`);
      if (decision.shown !== page.shown) throw new Undecidable('changed', `The page changed after you opened this. Check it again before ${archive ? 'archiving' : 'reopening'} it.`);
      // Someone else may have got there first while this waited for the page: then nothing changes.
      if ((await archivePage(s, proposal.pageId!, archive)) !== 'changed') throw new Undecidable('changed', already);
    } else if (proposal.action === 'share task') {
      // Only while it's still the person's own and open, and exactly as it was shown.
      await s.tx`select id from tasks where id = ${proposal.taskId}::uuid for update`;
      const task = await readTask(s, proposal.taskId!);
      if (!task || task.privateTo === null || task.doneAt) throw new Undecidable('changed', 'This task was shared, done or removed after you opened this page, so there’s nothing to share.');
      if (decision.shown !== taskShown(task)) throw new Undecidable('changed', 'This task changed after you opened this page. Check it again before sharing it.');
      if (!(await shareTask(s, proposal.taskId!))) throw new Undecidable('changed', 'This task can’t be shared from here anymore.');
    } else if (proposal.action === 'change members') {
      const space = await spaceView(s, proposal.spaceId);
      if (!space) throw new SpaceRefused('missing', 'There’s no space there that you can open.');
      // Approving runs what was shown: someone the user still shares a space with, or the email's owner.
      if (change.person && !(await peopleNames(s, [change.person])).has(change.person)) {
        throw new SpaceRefused('person', `You no longer share a space with ${change.personName ?? 'them'}, so they can’t be added this way. Ask for their email instead.`);
      }
      if (!space.admin && !(change.member === 'remove' && change.person === personOf(s.principal))) {
        throw new SpaceRefused('admin', `Only ${space.name}’s admins change who’s in it.`);
      }
      const person = change.person ?? (change.email && decision.findAccount ? (await decision.findAccount(change.email))?.id : undefined);
      if (!person) throw new SpaceRefused('person', `No one uses Homing with ${change.email} yet. Once they’re invited to Homing, they can be added.`);
      // Leaving ends the person's access to the space, and to this proposal with it, so it's decided
      // first, while they still can, and what they get back is the proposal as it was decided.
      if (change.member === 'remove' && person === personOf(s.principal)) {
        await settle(null);
        left = await readProposal(s, proposalId, decision.findAccount);
      }
      await changeMember(s, proposal.spaceId, person, change.member!);
    } else if (proposal.action === 'add space') {
      // As suggested, or as the person changed it before creating it, checked again now.
      const set = decision.space ?? {};
      created = (
        await newSpace(s, {
          name: set.name ?? change.name!,
          who: set.who ?? change.who!,
          in: (set.in === undefined ? change.in : set.in) ?? undefined,
          closed: set.closed ?? change.closed,
        })
      ).id;
    } else if (proposal.action === 'plan') {
      // Every change as it was shown, together: if one can't be made, none is.
      created = await approvePlan(s, proposal, decision);
    } else if (proposal.action === 'add include' || proposal.action === 'remove include') {
      // Exactly what was shown: what it brings in, or the include itself. Including needs the person
      // to open it; stopping one an admin can't open is theirs to do too.
      const include = await includeFor(s, proposal);
      if (proposal.action === 'add include' && !include?.open) throw new AccessDenied('You can’t open what this includes, so you can’t approve it.');
      if (!include?.current) throw new Undecidable('changed', 'It isn’t included any more, so there’s nothing to remove.');
      if (decision.shown !== include.shown) throw new Undecidable('changed', 'What it brings in changed after you opened this page. Check it again.');
      try {
        if (proposal.action === 'add include') await addInclude(s, { spaceId: proposal.spaceId, included: proposal.target!, shared: change.shared });
        else if (!(await removeInclude(s, proposal.includeId!, proposal.spaceId))) throw new Undecidable('changed', 'It isn’t included any more, so there’s nothing to remove.');
      } catch (error) {
        if (!(error instanceof IncludeRefused)) throw error;
        if (error.reason === 'admin' || error.reason === 'missing') throw new AccessDenied(error.message);
        throw new Undecidable('changed', error.message);
      }
    } else if (proposal.action === 'add rule') {
      await addRule(s, {
        spaceId: proposal.spaceId,
        kind: change.kind!,
        body: change.text!,
        shared: change.shared,
        onlyHere: decision.onlyHere ?? change.onlyHere,
      });
    } else {
      // Held until this decision is done, so nobody changes the rule between the check and the change.
      await s.tx`select id from content where id = ${proposal.itemId}::uuid and ${visible(s, 'content')} for update`;
      const rule = await ruleFor(s, proposal.itemId!);
      // Only a rule in the request's own space, whatever the proposal row says.
      if (rule && rule.spaceId !== proposal.spaceId) throw new AccessDenied('That rule isn’t in this space.');
      if (!rule?.current || rule.text !== decision.shown) {
        throw new Undecidable('changed', 'This rule changed after you opened this page. Check the change again.');
      }
      if (proposal.action === 'change rule') await editRule(s, rule.id, change.text!);
      else await removeRule(s, rule.id);
    }
  }
  if (left) return left;
  await settle(created);
  return readProposal(s, proposalId, decision.findAccount);
}

/**
 * Withdraws a proposal while it waits, as the person it's for or their assistant (spec §6): it ends,
 * and nothing changes. A request sent to the space's admins is withdrawn the same way.
 * Undefined when there's no such proposal of the person's.
 */
export async function withdraw(s: Session, proposalId: string): Promise<ProposalView | undefined> {
  const [proposal] = await s.tx<Proposal[]>`
    select ${columns(s)} from proposals where id = ${proposalId}::uuid and ${yours(s)} for update
  `;
  if (!proposal) return undefined;
  if (proposal.state === 'expired') throw new Undecidable('expired', 'It had expired already, so nothing changed.');
  if (proposal.state === 'withdrawn') throw new Undecidable('decided', 'It was withdrawn already.');
  if (proposal.state !== 'open' && proposal.state !== 'requested') throw new Undecidable('decided', 'It was decided already, so there’s nothing to withdraw.');
  await s.tx`update proposals set state = 'withdrawn' where id = ${proposalId}::uuid`;
  return readProposal(s, proposalId);
}

/**
 * The person's proposals in a space that ended in the last day: decided, withdrawn, taken over or expired,
 * newest first, so their assistant knows how they ended instead of going by what it said before.
 */
export async function endedLately(s: Session, spaceId: string): Promise<Proposal[]> {
  return s.tx<Proposal[]>`
    select * from (
      select ${columns(s)}, coalesce(decided_at, expires_at) as ended from proposals
      where space_id = ${spaceId}::uuid and ${yours(s)}
        and (decided_at > now() - interval '1 day' or (state in ('open', 'requested') and expires_at <= now() and expires_at > now() - interval '1 day'))
        -- Requests sent to the admins are listed with where they stand already.
        and requested_at is null
    ) ended
    order by ended desc
    limit 20
  `;
}

/** What sharing an item would do, as the decision page, the card and the page itself show it. */
export function publicationData(publication: Publication, audience: { people: number; above: boolean } | null, why: string | null = null) {
  return {
    text: publication.item.body,
    page: publication.pageTitle,
    pageId: publication.item.pageId,
    hidden: publication.hidden.map((source) => (source.space ? { space: source.space, reference: null } : { space: null, reference: source.reference ?? source.excerpt.slice(0, 80) })),
    hiddenUnseen: publication.hiddenUnseen,
    hiddenElsewhere: publication.hiddenElsewhere,
    copy: publication.copy,
    sharesTitle: publication.sharesTitle,
    sharedText: publication.sharedText,
    current: publication.current,
    readFrom: publication.readFrom,
    why,
    audience,
  };
}

/** An action as the app names it. */
export const shortAction = {
  'add rule': 'add', 'change rule': 'change', 'remove rule': 'remove', 'add space': 'space', 'change members': 'members', publish: 'publish', 'share task': 'task',
  'archive space': 'archive', 'share space': 'convert', 'archive page': 'archive page', 'reopen page': 'reopen page',
  'add include': 'include', 'remove include': 'exclude', plan: 'plan', send: 'send', 'run tool': 'run', 'move space': 'move',
} as const;

/** What the decision page and the card show: the exact change, where, and what already applies there. */
export function proposalData(proposal: ProposalView) {
  const action = shortAction[proposal.action];
  const rule = proposal.rule;
  return {
    id: proposal.id,
    assistant: proposal.agent ?? 'Your assistant',
    spaceId: proposal.spaceId,
    space: proposal.space.name,
    personal: proposal.space.personal,
    within: proposal.space.within,
    action,
    kind: proposal.change.kind ?? rule?.kind ?? 'preference',
    // The new rule, or the rule's new wording.
    text: proposal.change.text ?? null,
    // The rule a change or removal is about, as it is now, and whether it still applies.
    rule: rule ? { text: rule.text, current: rule.current } : null,
    shared: proposal.change.shared ?? rule?.shared ?? false,
    onlyHere: proposal.change.onlyHere ?? rule?.onlyHere ?? false,
    state: proposal.state,
    expiresAt: proposal.expiresAt,
    // For a request: who asked, unless it's the reader, why, whether it's sent, and who can decide it.
    request: proposal.request
      ? {
          yours: proposal.yours,
          // Unnamed when it's the reader's, or someone the reader doesn't share a space with.
          by: proposal.yours ? null : proposal.names.proposedTo,
          why: proposal.reason,
          sent: proposal.requestedAt !== null,
          emailed: proposal.adminsEmailed,
          admins: proposal.admins,
        }
      : null,
    // For a rule or an include, why the assistant proposed it. A request says why in its own part.
    why: !proposal.request && ['add rule', 'change rule', 'remove rule', 'add include', 'remove include'].includes(proposal.action) ? proposal.reason : null,
    // Who decided it, when that was someone other than the reader.
    decidedBy: proposal.names.decidedBy,
    // The assistant that withdrew it, if the person didn't themselves, and where it moved the page, if that withdrew it.
    withdrawnBy: proposal.state === 'withdrawn' ? proposal.decidedIn : null,
    movedTo: proposal.change.movedTo ? (proposal.movedTo ? (proposal.movedTo.personal ? 'your personal space' : proposal.movedTo.name) : 'a space you can no longer open') : null,
    // A suggested space: as suggested, why, where it may go instead, and what it became.
    suggestion:
      proposal.action === 'add space'
        ? {
            name: proposal.change.name!,
            who: proposal.change.who!,
            in: proposal.change.in ?? null,
            closed: proposal.change.closed ?? false,
            asked: proposal.change.asked ?? false,
            why: proposal.reason,
            places: proposal.places,
            created: proposal.created,
          }
        : null,
    // A change of members: who, and what changes.
    member: proposal.member,
    // Sharing an item: what it says, on which page, what of it others won't see, and who will see it.
    publication: proposal.publication ? publicationData(proposal.publication, proposal.audience, proposal.reason) : null,
    // Archiving a space: how many spaces in it go with it, who has it, whether it's archived now, and why.
    archive: proposal.archive ? { ...proposal.archive, asked: proposal.change.asked ?? false, why: proposal.reason } : null,
    // Sharing a space from the personal tree: what it would do, while it's there, and why.
    conversion: proposal.conversion ? { ...proposal.conversion, why: proposal.reason } : null,
    // Moving a space: from where to where, what it does, why, and why it can only be declined, if it can.
    move: proposal.move ? { ...proposal.move, why: proposal.reason } : null,
    // Sharing a task: the task as it is now, why, and who will see it.
    task: proposal.task ? { ...proposal.task, why: proposal.reason, audience: proposal.audience } : null,
    // Archiving or reopening a page: the page as it is now, untitled when the reader can't see it anymore, why, and whether the user asked.
    page: proposal.pageId
      ? {
          id: proposal.pageId,
          title: proposal.page?.title ?? null,
          archived: proposal.page?.archived ?? false,
          shared: proposal.page?.shared ?? false,
          stands: proposal.page?.stands ?? false,
          shown: proposal.page?.shown ?? '',
          asked: proposal.change.asked ?? false,
          why: proposal.reason,
        }
      : null,
    // Something to send: exactly what goes, from which account, who's outside its domain, and how it ended.
    send: proposal.action === 'send' ? sendData(proposal) : null,
    // A tool to run: exactly the call, in which service, what its server says of it, and how it ended. Never what the server answered, which is for the assistant.
    run: proposal.action === 'run tool' && proposal.change.tool ? runData(proposal, proposal.change.tool) : null,
    // Including another space's rules or a skill, or no longer: what it brings in for the reader, as it is now.
    include: proposal.include,
    included: proposal.change.what ?? null,
    // A plan: the space it creates, if it does, each change as it is now, and what they add up to.
    plan: proposal.plan
      ? {
          create: proposal.plan.create && { name: proposal.plan.create.name, in: proposal.plan.create.in, people: proposal.plan.create.people, above: proposal.plan.create.above, problem: proposal.plan.create.problem },
          space: proposal.plan.space,
          spaceId: proposal.plan.spaceId,
          steps: proposal.plan.steps.map((step) => ({
            action: shortAction[step.action],
            publication: step.publication ? publicationData(step.publication, null) : null,
            item: step.item,
            task: step.task,
            member: step.member,
            rule: step.rule,
            problem: step.problem,
          })),
          audience: proposal.plan.audience,
          sees: proposal.plan.sees,
          why: proposal.reason,
          shown: proposal.plan.shown,
        }
      : null,
    alreadyApplies: proposal.alreadyApplies.map((applying) => ({
      kind: applying.kind,
      text: applying.body,
      from: applying.personal ? 'your personal space' : (applying.spaceName ?? 'a space above'),
    })),
  };
}

/**
 * Something to send as its card and page show it: what goes, in its kind's words, and once
 * approved, how it ended, and the text the person set, if they changed it. While it waits, why it
 * can't be sent any more, if it can't, and what approving checks it against. One withdrawn for a
 * newer one for the same place says which.
 */
function sendData(proposal: Proposal) {
  const outgoing = outgoingOf(proposal.change);
  if (!outgoing) return null;
  const since = sinceOf(proposal);
  return {
    ...outgoing.words.card(proposal.draft),
    outcome: proposal.outcome,
    endedAt: proposal.outcomeAt,
    // Why it wasn't sent, or can't be: never the reference of what it sent, which is for the assistant.
    problem: proposal.outcome === 'sent' ? null : (cantSend(proposal) ?? proposal.result),
    shown: outgoing.held.shown,
    // What others wrote where it goes since it was proposed, for a kind that says it, while it waits.
    ...(since && { since }),
    // The text the person set on the card as they sent it, for a kind they change there.
    ...(proposal.revised !== null && { revised: proposal.revised }),
    // Withdrawn as a newer one for the same place replaced it: that one, the person's own too.
    ...(proposal.replacedBy !== null && { replaced: proposal.replacedBy }),
  };
}

/** What others wrote where a send goes since it was proposed, as the last look found it, by proposal, the newest so many. */
const seenSince = new Map<string, Since>();
const sinceKept = 1_000;

/** Keeps what a look found others wrote where a send goes since it was proposed, or forgets it once it found nothing. */
export function keepSince(proposalId: string, since: Since | undefined): void {
  seenSince.delete(proposalId);
  if (!since) return;
  if (seenSince.size >= sinceKept) seenSince.delete(seenSince.keys().next().value!);
  seenSince.set(proposalId, since);
}

/** What others wrote where a send that still waits goes since it was proposed, as the last look found it, if it found any. */
export function sinceOf(proposal: Pick<Proposal, 'id' | 'state' | 'outcome' | 'action'>): Since | undefined {
  return proposal.action === 'send' && proposal.state === 'open' && proposal.outcome === null ? seenSince.get(proposal.id) : undefined;
}

/**
 * A tool to run as its card and page show it: the tool and the service, whether its server marks it
 * as only reading, the start of what the server says it does, the arguments exactly as they'd go,
 * whether the service is still connected, and once decided, how it ended, and whether the tool runs
 * at once now. What approving checks it against is the tool's fingerprint as it was listed.
 */
function runData(proposal: ProposalView, tool: ToolRun) {
  return {
    tool: tool.name,
    service: proposal.service ?? 'your service',
    onlyReads: tool.onlyReads,
    said: tool.said || null,
    arguments: tool.arguments,
    removed: proposal.run?.removed ?? false,
    allowed: proposal.run?.allowed ?? false,
    outcome: proposal.outcome,
    endedAt: proposal.outcomeAt,
    result: proposal.result,
    shown: tool.fingerprint,
  };
}

/** Why it can't be sent while Homing can't find it, for a kind that doesn't say it in its own words. */
export const missingPlainly = 'Homing couldn’t find it just now.';

/**
 * Why what a send proposal holds can't be sent, while it waits, or null: for what can't be checked
 * any more, such as an email proposed before Homing kept its draft's fingerprint, that, whatever
 * Homing found before; for a draft Homing couldn't find at its last look, that; otherwise what it
 * found when the person pressed Send, such as that an event was changed meanwhile. A draft they took
 * over in the system's own app ends instead.
 */
export function cantSend(proposal: Pick<Proposal, 'state' | 'result' | 'change' | 'missingSince'>): string | null {
  if (proposal.state !== 'open') return null;
  const words = outgoingOf(proposal.change)?.words;
  if (words?.unchecked) return words.unchecked;
  if (proposal.missingSince) return words?.missing ?? missingPlainly;
  return proposal.result;
}

async function insertProposal(
  s: Session,
  proposal: Pick<Proposal, 'spaceId' | 'action' | 'itemId' | 'change' | 'request' | 'reason'> & { taskId?: string; pageId?: string; includeId?: string; placeId?: string; waits?: number },
): Promise<Proposal> {
  // A send whose kind goes stale sooner expires sooner; anything else waits the 7 days the database gives it.
  const [inserted] = await s.tx<Proposal[]>`
    insert into proposals (space_id, private_to, action, item_id, task_id, page_id, include_id, place_id, change, request, reason, expires_at)
    values (${proposal.spaceId}::uuid, ${personOf(s.principal)!}::uuid, ${proposal.action},
            ${proposal.itemId}::uuid, ${proposal.taskId ?? null}::uuid, ${proposal.pageId ?? null}::uuid, ${proposal.includeId ?? null}::uuid, ${proposal.placeId ?? null}::uuid,
            ${s.tx.json(proposal.change as postgres.JSONValue)}, ${proposal.request}, ${proposal.reason},
            clock_timestamp() + ${proposal.waits ?? null}::integer * interval '1 millisecond')
    returning ${columns(s)}
  `;
  madeHere.getStore()?.push(inserted.id);
  return inserted;
}

/** A rule in a space the person can open, whether or not it still applies. */
async function ruleFor(s: Session, ruleId: string) {
  const [rule] = await s.tx<
    { id: string; spaceId: string; kind: RuleKind; text: string; shared: boolean; onlyHere: boolean; current: boolean }[]
  >`
    select id, space_id, kind, body as text, private_to is null as shared, not reaches_down as only_here,
           ${current(s, 'content')} as current
    from content
    where id = ${ruleId}::uuid and kind in ('requirement', 'preference') and ${visible(s, 'content')}
  `;
  return rule;
}

/** The person's own proposals, in spaces they can still open. */
function yours(s: Session) {
  return s.tx`private_to = ${personOf(s.principal) ?? null}::uuid and space_id in (${accessibleSpaces(s)})`;
}

/** What the person may see: their own, and requests sent to a space they're an admin of. Row-level security applies the same rule. */
function seen(s: Session) {
  return s.tx`((${yours(s)}) or (requested_at is not null and admin_of(space_id)))`;
}

function columns(s: Session) {
  return s.tx`
    id, space_id, private_to, action, item_id, task_id, page_id, include_id, place_id, change, agent, request, reason, outcome, outcome_at, result, draft, missing_since, answer, revised, replaced_by,
    -- A tool's service, by the person's name for it, while they can see its place.
    (select x.name from places x where x.id = proposals.place_id and proposals.action = 'run tool') as service,
    -- What an include points to, only for someone who can open it: a new one's beside the proposal, and one removed says it itself.
    (
      select jsonb_strip_nulls(jsonb_build_object('space', x.space_included, 'skill', x.skill_included)) from (
        select pi.space_included, pi.skill_included from proposal_includes pi where proposals.action = 'add include' and pi.proposal_id = proposals.id
        union all
        select i.space_included, i.skill_included from includes i where proposals.action = 'remove include' and i.id = proposals.include_id
      ) x
      where include_open(x.space_included, x.skill_included)
      limit 1
    ) as target,
    -- Where a share's page moved, which ended it, only for someone who can open that space.
    (
      select jsonb_build_object('name', x.name, 'personal', x.private_to is not null and x.parent_id is null) from spaces x
      where x.id = (proposals.change->>'movedTo')::uuid and x.id in (${accessibleSpaces(s)})
    ) as moved_to,
    case when state in ('open', 'requested') and expires_at <= now() then 'expired' else state end as state,
    created_at, expires_at, requested_at, admins_emailed, decided_by, decided_at, decided_in, space_created
  `;
}
