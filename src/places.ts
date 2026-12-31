// Finding and reading what a person's places hold, for them, the same for
// every system (spec §7, §10, guarantees 3 and 5). Their assistant asks
// Homing, and Homing searches or reads live, as the person, through their own
// connection: the token is taken in a transaction of the person's own, never
// their assistant's, used by the connector in the server and never handed
// on. Each use records which connection and place it used. Only the owner's
// own places lead anywhere, so for anyone else there is nothing to find, not
// even that it's there.

import { createHash } from 'node:crypto';
import type { AgentPrincipal } from './assistants.ts';
import type { Refusal } from './calls.ts';
import type { Agenda } from './calendar.ts';
import { ConnectionUnusable, kindOf, messageOf, placesWithReadings, timeLimit, Unanswered, using, type Broker, type TimeLimit, type Use } from './connections.ts';
import type { Access, Answer, AskedAbout, Attached, Audience, Catalog, Connector, Connectors, Dated, Found, InOrder, Item, Listed, NeverRead, Nowhere, PlaceKind, Standing, TooMuch, Tool, Value, Waits, Words } from './connectors.ts';
import { personOf, withPrincipal, type Principal, type Session } from './db.ts';
import { passageIn, quotable } from './documents.ts';
import { hides, oneLine, quoted, withoutHidden } from './framing.ts';
import { accessibleSpaces, spaceView } from './spaces.ts';
import { stamped } from './times.ts';

/** One of the person's places, and the connection that reaches it. */
export interface Place {
  place: string;
  space: string;
  connection: string;
  /** Its system's connector, and the kind of place it is there, such as microsoft and mailbox. */
  connector: string;
  kind: string;
  /** What it is there, such as the account's id for its mailbox. */
  resource: string;
  /** Its name there, for one the person chose, or null for the account's own, such as its mailbox, which goes by the account's address. */
  name: string | null;
  address: string;
  status: 'connected' | 'needs attention';
  /** What the system granted the connection, such as Mail.Read, and the account's directory there. */
  scopes: string[];
  tenant: string;
  /** Its own guidance for assistants, such as a repository's AGENTS.md, by the ids of what it has, as Homing last read it. */
  guidance: string[];
  /**
   * For a service, what runs without asking, kept with its connection, so every place of it has it: its owner's choice, null until they
   * first choose or change anything there; whether it covers tools the server adds or changes later; the tools they allowed, each as it was
   * then; the names of those they took back; and what Homing saw the server add or change while later tools were let in.
   */
  unasked: Choice | null;
  later: boolean;
  accepted: Accepted[];
  asksFirst: string[];
  noticed: Noticed[];
  /**
   * For a kind read in order, as only its owner sees it: where reading began and the place reached,
   * null before it begins; the stretch handed out now, its token, end and when the hand-out lapses;
   * and what's never read there, null for as its kind starts it.
   */
  began: Date | null;
  reached: Date | null;
  token: string | null;
  stretchEnds: Date | null;
  lapsesAt: Date | null;
  neverRead: NeverRead | null;
}

/** What a place is, with its connection and its reading, as Homing reads it from placesWithReadings. */
const placeColumns = (s: Session) => s.tx`
  p.id as place, p.space_id as space, c.id as connection, c.provider as connector, p.kind, p.resource, p.name, c.address, c.status, c.scopes, c.tenant, p.guidance,
  c.unasked, c.later, c.accepted, c.asks_first, c.noticed,
  r.began, r.reached, r.token, r.stretch_ends, r.lapses_at, r.never_read
`;

/** What runs without asking in a service, as its owner chose: nothing, what its server marks as only reading, or everything. */
export type Choice = 'nothing' | 'reads' | 'everything';

/** The choices in order, the one that lets least run first. */
export const choices: readonly Choice[] = ['nothing', 'reads', 'everything'];

/**
 * A tool of a service that runs without asking because its owner allowed it, or chose what covers it,
 * by its name and its fingerprint as they saw it, and by whether the server marked it as only reading
 * then.
 */
export interface Accepted {
  name: string;
  fingerprint: string;
  runs: 'reads' | 'changes';
}

/** A tool Homing saw the server add or change while later tools were let in, as it was then, and when Homing first saw it. */
export interface Noticed {
  name: string;
  fingerprint: string;
  what: 'added' | 'changed';
  at: string;
}

/** What decides whether a tool runs without asking in a place. */
type Deciding = Pick<Place, 'unasked' | 'later' | 'accepted' | 'asksFirst'>;

/** Whether a choice covers a tool, by the mark the server gives it now. */
export const covers = (choice: Choice | null, tool: Pick<Tool, 'onlyReads'>) => choice === 'everything' || (choice === 'reads' && tool.onlyReads);

/**
 * Whether a tool runs without asking in a place, the one rule that decides it: never one its owner took
 * back; with later tools let in, any the choice covers, however the server lists it now; otherwise only
 * one they allowed or chose exactly as the system lists it now, so the choice alone lets nothing run.
 */
export const runsAtOnce = (place: Deciding, tool: Pick<Tool, 'name' | 'fingerprint' | 'onlyReads'>) =>
  !place.asksFirst.includes(tool.name) && ((place.later && covers(place.unasked, tool)) || place.accepted.some((one) => one.name === tool.name && one.fingerprint === tool.fingerprint));

/** Why a tool that asks first does, when it isn't the choice or its owner taking it back: it changed, it lost its only-reads mark, or the server added it. */
export type Why = 'changed' | 'unmarked' | 'added';

/** How a tool stands in a place: whether it runs without asking, whether it's set apart from the choice, and why it asks first again, if it does. */
export interface ToolStanding {
  runs: boolean;
  apart: boolean;
  why: Why | null;
}

/**
 * How a tool stands in a place under a choice, by default its owner's. Set apart: taken back where the
 * choice covers it, or running where it doesn't. Before they first choose, a tool the choice covers
 * that they never allowed is set apart too, asking first, rather than added since a choice they never made.
 */
export function standingOf(place: Deciding, tool: Pick<Tool, 'name' | 'fingerprint' | 'onlyReads'>, choice: Choice = place.unasked ?? 'nothing'): ToolStanding {
  const runs = runsAtOnce(place, tool);
  const covered = covers(choice, tool);
  const back = place.asksFirst.includes(tool.name);
  const entry = place.accepted.find((one) => one.name === tool.name);
  const apart = (back && covered) || (runs && !covered) || (place.unasked === null && covered && !entry && !runs);
  let why: Why | null = null;
  if (!runs && !back && entry && entry.fingerprint !== tool.fingerprint) why = entry.runs === 'reads' && !tool.onlyReads ? 'unmarked' : 'changed';
  else if (!runs && !back && !entry && covered && place.unasked !== null) why = 'added';
  return { runs, apart, why };
}

/** Whether a tool asks first again because the system changed it since its owner allowed it, mark and all. */
export const changedSince = (place: Deciding, tool: Pick<Tool, 'name' | 'fingerprint' | 'onlyReads'>) => {
  const { why } = standingOf(place, tool);
  return why === 'changed' || why === 'unmarked';
};

/** The choice a place stands under: its owner's, or before they first choose, the one that fits what runs now with the fewest tools set apart. */
export function choiceOf(place: Deciding, tools: Tool[]): Choice {
  if (place.unasked) return place.unasked;
  const apart = (choice: Choice) => tools.filter((tool) => standingOf(place, tool, choice).apart).length;
  return choices.reduce((best, choice) => (apart(choice) < apart(best) ? choice : best));
}

/**
 * What Homing keeps the first time the person changes anything in a place before they chose: the
 * choice it stands under, and the tools that covers which they never allowed, so those still ask first,
 * set apart. Undefined once they chose.
 */
export function settling(place: Deciding, tools: Tool[]): { choice: Choice; asks: string[] } | undefined {
  if (place.unasked) return undefined;
  const choice = choiceOf(place, tools);
  return { choice, asks: tools.filter((tool) => covers(choice, tool) && !runsAtOnce(place, tool) && !place.accepted.some((one) => one.name === tool.name)).map((tool) => tool.name) };
}

/** What stands for a list of tools as it's shown: a digest of their names and fingerprints, in order. */
export const listedOf = (tools: Pick<Tool, 'name' | 'fingerprint'>[]) => createHash('sha256').update(JSON.stringify(tools.map((tool) => [tool.name, tool.fingerprint]))).digest('hex');

/** How long Homing says what a server added or changed. */
const noticedFor = 30 * 24 * 60 * 60_000;

/** What Homing saw the server add or change in the last 30 days, of the tools as it lists them now, newest first: nothing while later tools ask first. */
export function noticedNow(place: Pick<Place, 'later' | 'noticed'>, tools: Tool[], now = Date.now()): Noticed[] {
  if (!place.later) return [];
  return place.noticed
    .filter((one) => now - new Date(one.at).getTime() < noticedFor && tools.some((tool) => tool.name === one.name && tool.fingerprint === one.fingerprint))
    .toSorted((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

/**
 * The tools that have some of the words, best first, every one: those with more of them, and in their
 * names, first, by their whole descriptions too.
 */
export function toolsWith(tools: Tool[], query: string): Tool[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tools
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const said = (tool.description ?? '').toLowerCase();
      return { tool, score: words.reduce((sum, word) => sum + (name.includes(word) ? 2 : 0) + (said.includes(word) ? 1 : 0), 0) };
    })
    .filter((one) => one.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((one) => one.tool);
}

/**
 * Notes, for the person, what the system added or changed among a place's tools while later tools are
 * let in: each the choice covers, not taken back, that they never allowed as it is now and Homing hasn't
 * noted as it is now, as added when they never allowed a tool by its name, else changed. Never throws.
 */
async function notice(broker: Broker, person: string, place: Place, tools: Tool[]): Promise<void> {
  if (!place.later) return;
  const seen = (tool: Tool) => place.accepted.some((one) => one.name === tool.name && one.fingerprint === tool.fingerprint) || place.noticed.some((one) => one.name === tool.name && one.fingerprint === tool.fingerprint);
  const fresh = tools.filter((tool) => covers(place.unasked, tool) && !place.asksFirst.includes(tool.name) && !seen(tool));
  if (fresh.length === 0) return;
  const whats = fresh.map((tool): Noticed['what'] => (place.accepted.some((one) => one.name === tool.name) ? 'changed' : 'added'));
  try {
    await withPrincipal(broker.sql, { person }, (s) => s.tx`
      select notice_tools(${place.place}::uuid, ${s.tx.array(fresh.map((tool) => tool.name))}::text[], ${s.tx.array(fresh.map((tool) => tool.fingerprint))}::text[], ${s.tx.array(whats)}::text[])
    `);
  } catch (error) {
    console.error(error);
  }
}

/**
 * The start of what a system says a tool does, as people see it: its first line, on one line, at
 * most 200 characters. A longer one ends with the last sentence that fits, or, when its first
 * sentence is longer than that, with its last whole word and an ellipsis, never in the middle of a word.
 */
export function toolSaid(tool: Pick<Tool, 'description'>): string {
  const line = Array.from(oneLine(tool.description?.split(/\n\s*\n|\r?\n/).find((one) => one.trim()) ?? ''));
  if (line.length <= 200) return line.join('');
  const start = line.slice(0, 200).join('');
  const sentences = /^.*[.!?](?=\s)/.exec(line.slice(0, 201).join(''))?.[0];
  return sentences ?? `${start.replace(/\s*\S*$/, '') || start}…`;
}

/** What's never read in a place: as its owner left it, or as its kind starts it, or nothing for a kind without the list. */
export function neverReadIn(connectors: Connectors, place: Pick<Place, 'connector' | 'kind' | 'neverRead'>): NeverRead | undefined {
  const never = kindOf(connectors.get(place.connector), place.kind)?.neverRead;
  return never && (place.neverRead ?? Object.keys(never.standard ?? {}).map((name) => ({ standard: name })));
}

/**
 * An entry of what's never read in a place as people see it: a sender, a folder by its name, one the
 * system makes, by Homing's name for it, or a conversation by its name, on one line.
 */
export function entryName(connectors: Connectors, place: Pick<Place, 'connector' | 'kind'>, entry: NeverRead[number] | { conversation: string; name?: string }): string {
  if ('sender' in entry) return entry.sender;
  if ('folder' in entry) return entry.folder;
  if ('conversation' in entry) return oneLine(entry.name ?? entry.conversation);
  const standard = kindOf(connectors.get(place.connector), place.kind)?.neverRead?.standard ?? {};
  return Object.hasOwn(standard, entry.standard) ? standard[entry.standard] : entry.standard;
}

/**
 * A place as Homing names it to an assistant, in a sentence of its own: the account's address on
 * one line, or the name the system gave a place the person chose, quoted, since it's outside content.
 */
export const placeName = (place: Pick<Place, 'name' | 'address'>) => (place.name === null ? oneLine(place.address) : quoted(place.name));

/** How long a search waits for a place, so a slow one never holds up the rest of the answer. */
export const searchTimeLimit = 2_500;
/** How long reading one item may take, and listing a place by days, which may take a few requests in turn. */
export const readTimeLimit = 10_000;
/** How long listing a place by days keeps asking the system for more, so it answers within its time limit. */
const daysAsking = 6_000;
/** How many items a search shows from each place. */
const shown = 5;

/**
 * The person's own places that a request in a space reaches: those added in it, in a space above
 * it, whose context it's in, or in a space below it, which search looks in too. Without a space, all
 * of them. One for each thing a connection reaches, at the place in the space itself if there is
 * one, or else the first added. Never anyone else's: Homing asks only for the person's, and
 * row-level security shows them nothing more. With an id, only that place, as its reference names it.
 */
export async function placesFor(s: Session, spaceId?: string, placeId?: string): Promise<Place[]> {
  const person = personOf(s.principal);
  if (!person) return [];
  const places = await s.tx<Place[]>`
    select * from (
      select distinct on (c.id, p.kind, p.resource) ${placeColumns(s)}
      from ${placesWithReadings(s)}
      where p.private_to = ${person}::uuid and p.removed_at is null and c.revoked_at is null
        and p.space_id in (${accessibleSpaces(s)})
        ${spaceId
          ? s.tx`and (p.space_id in (select space_subtree(${spaceId}::uuid)) or p.space_id in (select id from spaces_above(${spaceId}::uuid)))`
          : s.tx``}
        ${placeId ? s.tx`and p.id = ${placeId}::uuid` : s.tx``}
      order by c.id, p.kind, p.resource, p.space_id = ${spaceId ?? null}::uuid desc nulls last, p.added_at, p.id
    ) places
    order by coalesce(name, address), connection, kind, resource
  `;
  return [...places];
}

/** How long listing the places an account reaches may take. */
const discoverTimeLimit = 10_000;

/**
 * The places of a kind that the person's account reaches, for them to choose from, as the system
 * lists them now, by its names for them, and whether there are more than it lists at once; with a
 * resource, only that one, if the account reaches it. Undefined when the connection isn't theirs,
 * or the kind's places aren't chosen.
 */
export async function placesToChoose(broker: Broker, principal: Principal, connectionId: string, kind: string, resource?: string): Promise<{ places: { resource: string; name: string }[]; cut?: boolean } | undefined> {
  const person = personOf(principal);
  if (!person) return undefined;
  const [connection] = await withPrincipal(broker.sql, principal, (s) => s.tx<{ provider: string; account: string }[]>`
    select provider, account from connections where id = ${connectionId}::uuid and person_id = ${person}::uuid and revoked_at is null
  `);
  const connector = connection && broker.connectors.get(connection.provider);
  const discover = kindOf(connector, kind)?.discover;
  if (!connector || !discover) return undefined;
  if (!connector.ready) throw new ConnectionUnusable('not set up');
  return using(broker, connector, person, { connection: connectionId, resource: connection.account }, undefined, timeLimit(discoverTimeLimit), (access) => discover(access, resource));
}

/** The most characters of a chosen place's name Homing keeps. */
const nameLength = 200;

/**
 * Adds a place the person chose in a space, on their private side there: one their account
 * reaches now, as the system lists them, with its name there on one line, and which of its own
 * guidance for assistants it has. As whoever asks, so only the person themselves in Homing's own
 * app adds one, which the database checks. The place's id, or undefined when the space isn't one
 * they can open, or the place isn't one they can choose.
 */
export async function choosePlace(broker: Broker, principal: Principal, spaceId: string, connectionId: string, kind: string, resource: string): Promise<string | undefined> {
  if (!(await withPrincipal(broker.sql, principal, (s) => spaceView(s, spaceId)))) return undefined;
  const chosen = (await placesToChoose(broker, principal, connectionId, kind, resource))?.places.find((place) => place.resource === resource);
  if (!chosen) return undefined;
  const name = Array.from(oneLine(chosen.name)).slice(0, nameLength).join('') || null;
  const id = await withPrincipal(broker.sql, principal, async (s) => {
    const [{ id }] = await s.tx<{ id: string }[]>`select add_place(${spaceId}::uuid, ${connectionId}::uuid, ${kind}, ${chosen.resource}, ${name}) as id`;
    return id;
  });
  // Its own guidance for assistants, as it is now, as part of choosing it, so context names it without asking the system. Without an answer, the next search finds it.
  const place = await withPrincipal(broker.sql, principal, (s) => placeById(s, id));
  const connector = place && broker.connectors.get(place.connector);
  const guidance = connector && kindOf(connector, kind)?.guidance;
  if (place && guidance) {
    const found = await using(broker, connector, personOf(principal)!, { connection: place.connection, resource: place.resource }, undefined, timeLimit(readTimeLimit), guidance).catch(() => undefined);
    await keepGuidance(broker, principal, place, found);
  }
  return id;
}

/**
 * Keeps which of its own guidance for assistants a place has now, as its connector found it, such as
 * a repository's AGENTS.md, when that changed, as whoever asked, the person or their assistant, on
 * each of their places for the same thing. Never throws, so it never breaks what it follows.
 */
async function keepGuidance(broker: Broker, principal: Principal, place: Place, guidance: string[] | undefined): Promise<void> {
  if (!guidance || (guidance.length === place.guidance.length && guidance.every((id, n) => id === place.guidance[n]))) return;
  try {
    await withPrincipal(broker.sql, principal, (s) => s.tx`select set_guidance(${place.place}::uuid, ${s.tx.array(guidance)}::text[])`);
  } catch (error) {
    console.error(error);
  }
}

/**
 * An item's reference: its connector, the place it's in, and its id there, such as microsoft:…:….
 * A place in its text follows as # and a number, which no connector's ids hold, since each gives only
 * ids its own rule takes.
 */
export const referenceTo = (place: Pick<Place, 'connector' | 'place'>, id: string) => `${place.connector}:${place.place}:${id}`;

/**
 * What a reference to an item in a place looks like: its connector's id, in lower case, the place,
 * and the item's id there. Anything else, such as "Microsoft: Azure pricing" as an assistant cites
 * it, is a citation of the assistant's own, never a reference of Homing's.
 */
const referenceShape = /^([a-z][a-z0-9]*):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):(.+)$/s;

/**
 * The connector whose reference a value is, when it's shaped like one. Email's references started
 * mail: before connectors had their own, and only Microsoft mailboxes had them, so those still lead
 * there.
 */
export function connectorOf(connectors: Connectors, value: string | undefined): Connector | undefined {
  const start = referenceShape.exec(value?.trim() ?? '')?.[1];
  return start ? connectors.get(start === 'mail' ? 'microsoft' : start) : undefined;
}

/** What a reference names: the connector, the place, and the item's id there, and where in its text, when it names a place in it. */
export interface Reference {
  connector: string;
  place: string;
  id: string;
  at?: number;
}

/**
 * The connector, place and item a reference names, and the place in its text after # and a number,
 * or undefined when it isn't one. No id holds #, so anything else with # in it is no reference.
 */
export function parseReference(connectors: Connectors, value: string): Reference | undefined {
  const connector = connectorOf(connectors, value);
  const [, , place, named] = referenceShape.exec(value.trim()) ?? [];
  const [, id, at] = /^([^#]+)(?:#(\d{1,9}))?$/.exec(named ?? '') ?? [];
  // Only an id made of nothing but what the system's ids are made of.
  if (!connector || !id || connector.ids.exec(id)?.[0] !== id) return undefined;
  return { connector: connector.id, place: place.toLowerCase(), id, ...(at !== undefined && { at: Number(at) }) };
}

/**
 * How a connector's items are worded where its kind of place isn't known: by its only kind, or by all
 * of them, such as "an email or event", or plainly.
 */
export function wordsOf(connector: Connector | undefined, kind?: string): Words {
  const kinds = connector ? Object.values(connector.kinds).map((one) => one.words) : [];
  const known = kind === undefined ? undefined : kindOf(connector, kind)?.words;
  if (known || kinds.length === 1) return known ?? kinds[0];
  if (kinds.length === 0) return plainWords;
  const either = (field: 'place' | 'places' | 'item' | 'items') => kinds.map((words) => words[field]).join(' or ');
  return { ...plainWords, place: either('place'), places: either('places'), item: either('item'), items: either('items'), anItem: `${kinds[0].anItem} or ${kinds.slice(1).map((words) => words.item).join(' or ')}` };
}

const plainWords: Words = { place: 'place', places: 'places', item: 'item', items: 'items', anItem: 'an item', title: 'title', keeps: 'its fields, and of one with text, the sentences with the words you quote' };

/**
 * Why Homing couldn't search or read a place, for its owner only: among them, that the system hasn't
 * granted what it needs there, which Homing knows before it asks, or refused it as not allowed, as
 * when its owner withdrew a permission; that the sign-in lacks what this use needs besides, which
 * connecting the account again adds; that Homing asked the system as much as it allows for the
 * account in a while; that the words were too long for the system's search; or that the place
 * holds more than Homing searches by words.
 */
export type Problem = 'needs attention' | 'not set up' | 'not allowed' | 'withdrawn' | 'connect again' | 'slow' | 'unreachable' | 'paced' | 'too long' | 'too large' | 'refused' | 'failed';

/** Why reading, listing or acting in a place didn't happen, by its refusal's name, for the record of an assistant's call. */
export const problemRefusal = (problem: Problem | 'removed' | 'not there' | 'not kept' | 'never read'): Refusal =>
  ({
    'needs attention': 'needs attention',
    'not set up': 'unreachable',
    'not allowed': 'needs permission',
    withdrawn: 'needs permission',
    'connect again': 'needs permission',
    slow: 'unreachable',
    unreachable: 'unreachable',
    paced: 'too much',
    'too long': 'too much',
    'too large': 'too much',
    refused: 'refused there',
    failed: 'refused there',
    removed: 'not found',
    'not there': 'not found',
    'not kept': 'not found',
    'never read': 'never read',
  } as const)[problem];

/** Whether the system granted a connection every permission something needs. */
export const grants = (place: Pick<Place, 'scopes'>, needs: string[] | undefined) => (needs ?? []).every((scope) => place.scopes.includes(scope));

/** Whether a place's kind is searched live, for the account it's in. */
export const searchable = (kind: PlaceKind | undefined, place: Pick<Place, 'tenant'>) => Boolean(kind?.search) && (kind?.searchesIn?.(place.tenant) ?? true);

/**
 * What searching one place found, and how many more match than it gives, and how many more the
 * system found without what a reference needs, or why it couldn't, with how long the system asked
 * Homing to wait, and what it holds too much of when it's too large.
 */
export type FoundIn = { place: Place; found: Found[]; more?: number; leftOut?: number } | { place: Place; problem: Problem; tooMuch?: TooMuch; retryAfter?: number };

/**
 * Searches the person's places live, those whose kind searches, each under the time limit, all at
 * once. A place that's slow, unreachable or waiting for its owner to sign in again gives its reason
 * instead, as does one whose sign-in lacks what searching needs, which its owner adds by connecting
 * the account again, and one revoked meanwhile gives nothing. What a search read also tells which of
 * its own guidance for assistants a place has now, and a place too large to search is asked, which
 * is kept when it changed. Never throws, so it never breaks the rest of an answer.
 */
export async function searchPlaces(broker: Broker, principal: AgentPrincipal, places: Place[], query: string): Promise<FoundIn[]> {
  const found = await Promise.all(
    places.map(async (place): Promise<FoundIn | undefined> => {
      const connector = broker.connectors.get(place.connector);
      const kind = kindOf(connector, place.kind);
      const search = kind?.search;
      if (!search || !searchable(kind, place)) return undefined;
      // Which of its own guidance for assistants it has, from what the search read, or, for one too
      // large to search, asked on its own; a failure to tell leaves it as it was.
      let guidance: string[] | undefined;
      const told = async (access: Access) => {
        guidance = await kind.guidance?.(access).catch(() => undefined);
      };
      const searched = await inTime(
        broker,
        principal,
        place,
        async (access) => {
          try {
            const done = await search(access, query, shown);
            await told(access);
            return done;
          } catch (error) {
            if (connector?.refused(error) === 'too large') await told(access);
            throw error;
          }
        },
        searchTimeLimit,
        kind.searchNeeds,
      );
      if (searched && ('done' in searched || searched.problem === 'too large')) await keepGuidance(broker, principal, place, guidance);
      if (!searched || 'problem' in searched) return searched && { place, ...searched };
      return { place, ...searched.done };
    }),
  );
  return found.filter((one) => one !== undefined);
}

/**
 * What a place read in order gave a search with days, newest first: its items from the whole second
 * it got back to, through, until the end, or, partly, of the second it got back to, or with words,
 * what the system's own search found then, in any order, and whether that's all it found.
 */
export type Between = { listed: Listed[]; through: Date; partly?: boolean; asked?: AskedAbout } | { listed: Listed[]; words: string; capped?: number; stopped?: boolean };

/**
 * What a place gave a search with days: a calendar's agenda, what was in a place read in order, such
 * as a mailbox, the items of a kind whose items each have a moment, such as a repository's commits,
 * or why it gave nothing.
 */
export type FoundBetween = { place: Place; agenda: Agenda } | { place: Place; between: Between } | { place: Place; dated: Dated } | { place: Place; problem: Problem; retryAfter?: number };

/** Whether a kind is read in order, such as a mailbox, rather than only a part at a time, as a chat is listed by where. */
export const readInOrder = (kind: PlaceKind | undefined) => Boolean(kind?.inOrder && !kind.inOrder.partsOnly);

/** Whether a kind gives what's in it by days: a calendar's agenda, a kind read in order, or one whose items each have a moment. */
export const byDays = (kind: PlaceKind | undefined) => Boolean(kind?.agenda || readInOrder(kind) || kind?.between);

/**
 * Lists the person's places from one moment until another, those whose kind gives what's in it by
 * days: a calendar's agenda, in any account, a kind read in order, such as a mailbox, newest first,
 * at most so many, or with words what its own search finds then, and a kind whose items each have a
 * moment, such as a repository's commits, newest first, at most so many, or with words those that
 * have them. Each as searchPlaces does, all at once, within the time reading an item has, since
 * listing may take a few requests in turn.
 */
export async function searchDays(broker: Broker, principal: AgentPrincipal, places: Place[], window: { from: Date; until: Date }, { words, most }: { words?: string; most: number }): Promise<FoundBetween[]> {
  const found = await Promise.all(
    places.map(async (place): Promise<FoundBetween | undefined> => {
      const kind = kindOf(broker.connectors.get(place.connector), place.kind);
      const { agenda, between } = kind ?? {};
      const inOrder = readInOrder(kind) ? kind!.inOrder : undefined;
      if (agenda) {
        const listed = await inTime(broker, principal, place, (access) => agenda(access, window), readTimeLimit);
        return listed && ('problem' in listed ? { place, problem: listed.problem } : { place, agenda: listed.done });
      }
      if (between) {
        const listed = await inTime(broker, principal, place, (access) => between(access, { ...window, most }, words), readTimeLimit);
        // How long the system asked Homing to wait, which only this list says so far.
        return listed && ('problem' in listed ? { place, problem: listed.problem, retryAfter: listed.retryAfter } : { place, dated: listed.done });
      }
      if (!inOrder || (words !== undefined && !inOrder.search)) return undefined;
      const asking = { ...window, asking: daysAsking };
      const listed = await inTime<Between>(
        broker,
        principal,
        place,
        async (access) => (words === undefined ? everywhere(await inOrder.list(access, { ...asking, most, newest: true })) : { ...everywhere(await inOrder.search!(access, words, asking)), words }),
        readTimeLimit,
      );
      return listed && ('problem' in listed ? { place, problem: listed.problem } : { place, between: listed.done });
    }),
  );
  return found.filter((one) => one !== undefined);
}

/** What a list without where gives: never nowhere, which only a list by where answers. */
function everywhere<T extends object>(got: T | Nowhere): T {
  if ('nowhere' in got) throw new Error('A list without where answered as a list by where.');
  return got;
}

/** Where a list by where without days begins: before anything any system keeps. */
export const fromTheStart = new Date(0);

/**
 * What a place gave a list by where: what's in that part of it, by the part's own name there if it
 * says, or that the part isn't there or is on its never-read list, or why it gave nothing.
 */
export type FoundWhere = { place: Place; between: Between; where?: string } | { place: Place; nowhere: Nowhere['nowhere'] } | { place: Place; problem: Problem };

/**
 * Lists one part of the person's places, such as a mailbox's inbox or a folder by its path, in those
 * whose kind has parts: what's in it newest first, from a moment, or else from the start, until
 * another, at most so many, or with words what its own search finds there. Each as searchDays does,
 * all at once, within the time reading an item has. Any other kind gives nothing.
 */
export async function searchWhere(broker: Broker, principal: AgentPrincipal, places: Place[], where: string, window: { from?: Date; until: Date }, { words, most }: { words?: string; most: number }): Promise<FoundWhere[]> {
  const found = await Promise.all(
    places.map(async (place): Promise<FoundWhere | undefined> => {
      const inOrder = kindOf(broker.connectors.get(place.connector), place.kind)?.inOrder;
      if (!inOrder?.parts || (words !== undefined && !inOrder.search)) return undefined;
      const asking = { until: window.until, asking: daysAsking, where };
      const listed = await inTime(
        broker,
        principal,
        place,
        async (access): Promise<(Between & { where?: string }) | Nowhere> => {
          if (words === undefined) return inOrder.list(access, { ...asking, from: window.from ?? fromTheStart, most, newest: true });
          const got = await inOrder.search!(access, words, { ...asking, from: window.from });
          return 'nowhere' in got ? got : { ...got, words };
        },
        readTimeLimit,
      );
      if (!listed) return undefined;
      if ('problem' in listed) return { place, problem: listed.problem };
      if ('nowhere' in listed.done) return { place, nowhere: listed.done.nowhere };
      const { where: named, ...between } = listed.done;
      return { place, between, where: named };
    }),
  );
  return found.filter((one) => one !== undefined);
}

/** What a place said waits there for its owner, or why it couldn't. */
export type WaitingIn = { place: Place; waits: Waits[] } | { place: Place; problem: Problem };

/**
 * How many of each list a place gives of what waits there, how many `context` shows, and how long it
 * asks for more, within the time a search gives it.
 */
export const waitingMost = 25;
export const waitingShown = 3;
const waitingAsking = 1_500;

/**
 * What waits for the person in each of their own places whose kind says, wherever each is connected:
 * asked live, as the person, all at once, each within the time a search gives a place, the token
 * included, and recorded as a search, so a slow one gives that it was slow and never holds up the
 * rest. Someone with no such places causes no outside request. Never throws.
 */
export async function waitingIn(broker: Broker, principal: AgentPrincipal, asked: { now: Date; today: string; dayEnds: Date }): Promise<WaitingIn[]> {
  const places = await withPrincipal(broker.sql, principal, (s) => placesFor(s)).catch((error: unknown) => (console.error(error), [] as Place[]));
  const found = await Promise.all(
    places.map(async (place): Promise<WaitingIn | undefined> => {
      const waiting = kindOf(broker.connectors.get(place.connector), place.kind)?.waiting;
      if (!waiting) return undefined;
      const got = await inTime(broker, principal, place, (access) => waiting(access, { ...asked, most: waitingMost, shown: waitingShown, asking: waitingAsking }));
      return got && ('problem' in got ? { place, problem: got.problem } : { place, waits: got.done });
    }),
  );
  return found.filter((one) => one !== undefined);
}

/**
 * One search of a place, as its owner, recorded as a search, within the time limit: what it gave,
 * or why it gave nothing, such as that it was slow, unreachable or waiting for its owner to sign in
 * again, or that the sign-in lacks what this use also needs, with how long the system asked Homing
 * to wait, or undefined when it was revoked meanwhile. Never throws.
 */
async function inTime<T>(
  broker: Broker,
  principal: AgentPrincipal,
  place: Place,
  fn: (access: Access) => Promise<T>,
  limit = searchTimeLimit,
  alsoNeeds?: string[],
): Promise<{ done: T } | { problem: Problem; tooMuch?: TooMuch; retryAfter?: number } | undefined> {
  const connector = broker.connectors.get(place.connector);
  if (!connector) return undefined;
  if (place.status === 'needs attention') return { problem: 'needs attention' };
  if (!connector.ready) return { problem: 'not set up' };
  if (!grants(place, kindOf(connector, place.kind)?.needs)) return { problem: 'not allowed' };
  // Connecting again asks for everything Homing uses there, and the account's connection keeps what comes back.
  if (!grants(place, alsoNeeds)) return { problem: 'connect again' };
  const deadline = timeLimit(limit);
  const work = asOwner(broker, connector, principal, place, 'search', deadline, fn);
  const late = new Promise<'late'>((resolve) => deadline.signal.addEventListener('abort', () => resolve('late'), { once: true }));
  try {
    const result = await Promise.race([work, late]);
    if (result === 'late') {
      // What was under way finishes on its own, such as a refresh, whose new sign-in is kept.
      work.catch(() => {});
      return { problem: 'slow' };
    }
    return { done: result };
  } catch (error) {
    const problem = problemOf(connector, place, error);
    const tooMuch = (error as { tooMuch?: TooMuch } | undefined)?.tooMuch;
    const retryAfter = (error as { retryAfter?: number } | undefined)?.retryAfter;
    return problem === 'gone' ? undefined : { problem, ...(problem === 'too large' && tooMuch && { tooMuch }), ...(retryAfter && { retryAfter }) };
  }
}

/**
 * What reading an item by its reference gives the person: the item, or why it can't be read, such as
 * that the system doesn't keep the version its reference is pinned to, with how long the system
 * asked Homing to wait.
 */
export type Read = { place: Place; item: Item } | { place: Place; problem: Problem | 'removed' | 'not there' | 'not kept' | 'never read'; retryAfter?: number };

/**
 * Reads an item by its reference, for the person whose place it's in. Undefined when the reference
 * names no place of theirs, whether it's someone else's or doesn't exist, so the answer is the same
 * either way, and comes before anything is asked of the system.
 */
export async function readFor(broker: Broker, principal: AgentPrincipal, ref: Reference, { related = true } = {}): Promise<Read | undefined> {
  const place = await withPrincipal(broker.sql, principal, (s) => placeOf(s, ref));
  if (!place) return undefined;
  if (place.removed) return { place, problem: 'removed' };
  if (place.status === 'needs attention') return { place, problem: 'needs attention' };
  const connector = broker.connectors.get(place.connector);
  const kind = kindOf(connector, place.kind);
  if (!connector?.ready || !kind) return { place, problem: 'not set up' };
  // A kind with nothing read by reference, whose connector's ids name nothing, never gets here.
  if (!kind.read) return { place, problem: 'not there' };
  if (!grants(place, kind.needs)) return { place, problem: 'not allowed' };
  try {
    const deadline = timeLimit(readTimeLimit);
    const item = await asOwner(broker, connector, principal, place, 'read', deadline, (access) => kind.read!(access, ref.id, { related }));
    if (item === 'withheld') return { place, problem: 'never read' };
    if (item === 'not kept') return { place, problem: 'not kept' };
    return item ? { place, item } : { place, problem: 'not there' };
  } catch (error) {
    const problem = problemOf(connector, place, error);
    return { place, problem: problem === 'gone' ? 'removed' : problem, retryAfter: (error as { retryAfter?: number } | undefined)?.retryAfter };
  }
}

/** What fetching a file attached to an item gives the person: what the connector found, or why it can't be fetched. */
export type Fetched = { place: Place; file: Attached } | { place: Place; problem: Problem | 'removed' | 'not there' | 'never read' };

/**
 * Fetches a file attached to an item by its reference, such as an email's attachment, by its name,
 * for the person whose place it's in, as reading does, and records it as a read, within the time a
 * stretch has, since a file takes longer than an email. Undefined when the reference names no place
 * of theirs, or one whose kind has no files, so the answer is the same whoever's it is, and comes
 * before anything is asked of the system. A file larger than most is never fetched.
 */
export async function fileFor(broker: Broker, principal: AgentPrincipal, ref: Reference, name: string, most: number): Promise<Fetched | undefined> {
  const place = await withPrincipal(broker.sql, principal, (s) => placeOf(s, ref));
  const connector = place && broker.connectors.get(place.connector);
  const kind = place && kindOf(connector, place.kind);
  if (!place || !connector || !kind?.file) return undefined;
  if (place.removed) return { place, problem: 'removed' };
  if (place.status === 'needs attention') return { place, problem: 'needs attention' };
  if (!connector.ready) return { place, problem: 'not set up' };
  if (!grants(place, kind.needs)) return { place, problem: 'not allowed' };
  try {
    const found = await asOwner(broker, connector, principal, place, 'read', timeLimit(listTimeLimit), (access) => kind.file!(access, ref.id, name, most));
    if (found === 'withheld') return { place, problem: 'never read' };
    return found ? { place, file: found } : { place, problem: 'not there' };
  } catch (error) {
    const problem = problemOf(connector, place, error);
    return { place, problem: problem === 'gone' ? 'removed' : problem };
  }
}

/**
 * The person's own place a reference names, as reading finds it, for their assistant to act on what
 * it names, or undefined when it names no place of theirs, whoever's it is.
 */
export function placeNamed(broker: Broker, principal: AgentPrincipal, ref: Reference): Promise<(Place & { removed: boolean }) | undefined> {
  return withPrincipal(broker.sql, principal, (s) => placeOf(s, ref));
}

/** One of the person's own places by its id, whether or not it's still in use, or undefined when it isn't theirs. */
export async function placeById(s: Session, placeId: string): Promise<(Place & { removed: boolean }) | undefined> {
  const person = personOf(s.principal);
  if (!person) return undefined;
  const [place] = await s.tx<(Place & { removed: boolean })[]>`
    select ${placeColumns(s)}, p.removed_at is not null or c.revoked_at is not null as removed
    from ${placesWithReadings(s)}
    where p.id = ${placeId}::uuid and p.private_to = ${person}::uuid and c.person_id = ${person}::uuid
  `;
  return place;
}

/**
 * One of the person's own places, in a space they can open, through a connection of the
 * reference's connector, whether or not it's still in use. Once it's gone, their place for the
 * same account, kind and resource in the same space stands for it, if they connected it there
 * again, since the item's id is the same there.
 */
async function placeOf(s: Session, ref: Reference): Promise<(Place & { removed: boolean }) | undefined> {
  const person = personOf(s.principal);
  if (!person) return undefined;
  const [named] = await s.tx<(Place & { removed: boolean; account: string })[]>`
    select ${placeColumns(s)}, c.account, p.removed_at is not null or c.revoked_at is not null as removed
    from ${placesWithReadings(s)}
    where p.id = ${ref.place}::uuid and p.private_to = ${person}::uuid and c.person_id = ${person}::uuid and c.provider = ${ref.connector}
      and p.space_id in (${accessibleSpaces(s)})
  `;
  if (!named) return undefined;
  const { account, ...place } = named;
  if (!place.removed) return place;
  const [again] = await s.tx<Place[]>`
    select ${placeColumns(s)}
    from ${placesWithReadings(s)}
    where p.space_id = ${place.space}::uuid and p.private_to = ${person}::uuid and p.kind = ${place.kind} and p.resource = ${place.resource} and p.removed_at is null
      and c.person_id = ${person}::uuid and c.revoked_at is null and c.provider = ${place.connector} and c.tenant = ${place.tenant} and c.account = ${account}
    order by p.added_at desc
    limit 1
  `;
  return again ? { ...again, removed: false } : place;
}

/**
 * Uses the place as its owner, recording the use, for the assistant it's for, with what's never
 * read there: its own list, or, for a kind that follows another's, such as a calendar its mailbox's,
 * that one's, as it stands for the same account.
 */
export async function asOwner<T>(
  broker: Broker,
  connector: Connector,
  principal: AgentPrincipal | { person: string; agent?: undefined },
  place: Place,
  operation: Use['operation'],
  limit: TimeLimit,
  fn: (access: Access) => Promise<T>,
  agent = principal.agent,
): Promise<T> {
  const follows = kindOf(connector, place.kind)?.withholdsAs;
  const neverRead = follows
    ? neverReadIn(broker.connectors, { connector: place.connector, kind: follows, neverRead: await withPrincipal(broker.sql, principal, (s) => neverReadOf(s, place, follows)) })
    : neverReadIn(broker.connectors, place);
  return using(broker, connector, principal.person, { ...place, neverRead }, { place: place.place, space: place.space, operation, agent }, limit, fn);
}

/** What's never read in the place of another kind of the same account and resource, such as its mailbox, as its owner left it, or null for as that kind starts it. */
async function neverReadOf(s: Session, place: Place, kind: string): Promise<NeverRead | null> {
  const [row] = await s.tx<{ neverRead: NeverRead | null }[]>`
    select r.never_read from readings r join connections c on (c.provider, c.tenant, c.account) = (r.provider, r.tenant, r.account)
    where c.id = ${place.connection}::uuid and r.private_to = ${personOf(s.principal) ?? null}::uuid and r.kind = ${kind} and r.resource = ${place.resource}
  `;
  return row?.neverRead ?? null;
}

/** What asking a place for its conversations gave: those found, by name, and whether there are more, or why it couldn't. */
export type ConversationsFound = { conversations: { id: string; name: string }[]; cut?: boolean } | { problem: Problem };

/**
 * Conversations of one of the person's places whose never-read list takes them, such as a chat's, for
 * them or their assistant, as its owner: those the account is in, or those whose name holds some
 * words, for them to choose from, recorded as listing it, or one by its id or a channel's name,
 * recorded as a read, as the system has it now. Or why the system couldn't be asked.
 */
export async function conversationsFor(
  broker: Broker,
  principal: AgentPrincipal | { person: string; agent?: undefined },
  place: Place,
  named?: { id: string } | { channel: string } | { matching: string },
): Promise<ConversationsFound> {
  const connector = broker.connectors.get(place.connector);
  const kind = kindOf(connector, place.kind);
  const conversations = kind?.neverRead?.conversations;
  if (place.status === 'needs attention') return { problem: 'needs attention' };
  if (!connector?.ready || !conversations) return { problem: 'not set up' };
  if (!grants(place, kind?.needs)) return { problem: 'not allowed' };
  try {
    return await asOwner(broker, connector, principal, place, named && !('matching' in named) ? 'read' : 'list', timeLimit(discoverTimeLimit), (access) => conversations(access, named));
  } catch (error) {
    const problem = problemOf(connector, place, error);
    return { problem: problem === 'gone' ? 'failed' : problem };
  }
}

/**
 * Why Homing didn't ask one of the person's services for them now: it asked it as often as it does in
 * an hour, and how long, in milliseconds, until it asks again.
 */
export interface Busy {
  problem: 'busy';
  wait: number;
}

/** Homing would ask a service more often than it does in an hour, so it doesn't. */
class AskedTooOften extends Error {
  readonly wait: number;
  constructor(wait: number) {
    super('asked a service as often as Homing does in an hour');
    this.wait = wait;
  }
}

/** What a place can do, as the system lists it, or why Homing couldn't ask. */
export type Offered = { place: Place; catalog: Catalog } | { place: Place; problem: Problem } | ({ place: Place } & Busy);

/**
 * What one of the person's places can do, as its system lists it, held for a while unless asked
 * fresh, for them or their assistant, as its owner, recorded as a read, noting for them what the
 * system added or changed while later tools are let in. Asking the system counts toward how often
 * Homing asks that service for the person, but a list held doesn't, nor one looked at again, such as
 * to explain what was just asked.
 */
export async function catalogFor(
  broker: Broker,
  principal: AgentPrincipal | { person: string; agent?: undefined },
  place: Place,
  { fresh = false, again = false }: { fresh?: boolean; again?: boolean } = {},
): Promise<Offered> {
  const connector = broker.connectors.get(place.connector);
  const catalog = kindOf(connector, place.kind)?.catalog;
  if (place.status === 'needs attention') return { place, problem: 'needs attention' };
  if (!connector?.ready || !catalog) return { place, problem: 'not set up' };
  // Once, also where a token refused early has it listed again.
  let counted = again;
  const asking = () => {
    if (counted) return;
    const wait = broker.asks?.(place.connection) ?? 0;
    if (wait > 0) throw new AskedTooOften(wait);
    counted = true;
  };
  try {
    const listed = await asOwner(broker, connector, principal, place, 'read', timeLimit(readTimeLimit), (access) => catalog(access, { fresh, asking }));
    await notice(broker, principal.person, place, listed.tools);
    return { place, catalog: listed };
  } catch (error) {
    if (error instanceof AskedTooOften) return { place, problem: 'busy', wait: error.wait };
    const problem = problemOf(connector, place, error);
    return { place, problem: problem === 'gone' ? 'failed' : problem };
  }
}

/** How long asking a tool of a place may take, longer than the call itself, which the connector bounds. */
const askTimeLimit = 30_000;

/** What asking a tool gave: what the system answered, or that it refused the call, or why there's nothing to show. */
export type Asked =
  | { place: Place; answer: { text: string; failed: boolean } | { refused: string } }
  | { place: Place; problem: Problem | Extract<Answer, { problem: string }>['problem'] }
  | ({ place: Place } & Busy);

/**
 * Asks one of the person's places, as its owner, for their assistant, to run a tool with these
 * arguments, once: only a tool that runs without asking as the system lists it now, or as runs takes
 * it, such as the person deciding to run what they were shown, which the system is asked for fresh
 * first, in the same session, noting it for them first if it's one later tools let in. The use is the
 * assistant's, or the one given.
 */
export async function askTool(
  broker: Broker,
  principal: AgentPrincipal | { person: string; agent?: undefined },
  place: Place,
  name: string,
  args: Record<string, unknown>,
  { runs = (tool) => runsAtOnce(place, tool), agent = principal.agent }: { runs?: (tool: Tool) => boolean | Promise<boolean>; agent?: string } = {},
): Promise<Asked> {
  const connector = broker.connectors.get(place.connector);
  const call = kindOf(connector, place.kind)?.call;
  if (place.status === 'needs attention') return { place, problem: 'needs attention' };
  if (!connector?.ready || !call) return { place, problem: 'not set up' };
  const wait = broker.asks?.(place.connection) ?? 0;
  if (wait > 0) return { place, problem: 'busy', wait };
  try {
    const gate = async (tool: Tool) => {
      await notice(broker, principal.person, place, [tool]);
      return runs(tool);
    };
    const answer = await asOwner(broker, connector, principal, place, 'read', timeLimit(askTimeLimit), (access) => call(access, name, args, gate), agent);
    return 'problem' in answer ? { place, problem: answer.problem } : { place, answer };
  } catch (error) {
    const problem = problemOf(connector, place, error);
    return { place, problem: problem === 'gone' ? 'failed' : problem };
  }
}

/** How long listing one stretch of a place in order, or searching it to follow a subject, may take, and how long either keeps asking the system for more. */
export const listTimeLimit = 40_000;
const listAsking = 25_000;

/** What listing a place in order gave: its items and how far it got, or why it couldn't, with how long the system asked Homing to wait. */
export type ListedIn = { listed: Listed[]; through: Date; partly?: boolean } | { problem: Problem; retryAfter?: number };

/** Lists one of the person's places in order, from one moment until another, for their assistant, as searching and reading do. */
export function listPlace(broker: Broker, principal: AgentPrincipal, place: Place, window: { from: Date; until: Date; most: number }): Promise<ListedIn> {
  return inOrder(broker, principal, place, 'list', (kind) => async (access) => everywhere(await kind.list(access, { ...window, asking: listAsking })));
}

/** What the system's own search found in a place to list in order, and whether that's all, or why it couldn't search. */
export type SearchedIn = { listed: Listed[]; capped?: number; stopped?: boolean } | { problem: Problem; retryAfter?: number };

/** Everything the system's own search finds for some words in one of the person's places, as listing it in order gives it, for their assistant. */
export function searchInOrder(broker: Broker, principal: AgentPrincipal, place: Place, words: string): Promise<SearchedIn> {
  return inOrder(broker, principal, place, 'search', ({ search }) => search && (async (access) => everywhere(await search(access, words, { asking: listAsking }))));
}

/** How long Homing looks at where a list's conversations stand, so it never holds up the list for long. */
const standingTimeLimit = 3_000;

/**
 * Where each of these conversations in one of the person's places read in order stands now
 * (InOrder.standing), for their assistant, as a use of its own, recorded as the list it's for, within
 * a few seconds: those it could tell by then, by conversation. Never throws: a place that can't tell,
 * or doesn't in time, tells nothing, and the list goes on without it.
 */
export async function standingsIn(broker: Broker, principal: AgentPrincipal, place: Place, conversations: string[], operation: Use['operation']): Promise<Map<string, Standing>> {
  const connector = broker.connectors.get(place.connector);
  const standing = kindOf(connector, place.kind)?.inOrder?.standing;
  if (!connector?.ready || !standing || !conversations.length || place.status === 'needs attention' || !grants(place, kindOf(connector, place.kind)?.needs)) return new Map();
  try {
    return await asOwner(broker, connector, principal, place, operation, timeLimit(standingTimeLimit), (access) => standing(access, [...new Set(conversations)]));
  } catch (error) {
    // Logged as any use's would be, where it's something to look into.
    problemOf(connector, place, error);
    return new Map();
  }
}

/** Uses one of the person's places of a kind listed in order, as its owner, for their assistant, within the time a stretch has. */
async function inOrder<T>(
  broker: Broker,
  principal: AgentPrincipal,
  place: Place,
  operation: Use['operation'],
  use: (kind: InOrder) => ((access: Access) => Promise<T>) | undefined,
): Promise<T | { problem: Problem; retryAfter?: number }> {
  const connector = broker.connectors.get(place.connector);
  const kind = readInOrder(kindOf(connector, place.kind)) ? kindOf(connector, place.kind)!.inOrder : undefined;
  const fn = kind && use(kind);
  if (place.status === 'needs attention') return { problem: 'needs attention' };
  if (!connector?.ready || !fn) return { problem: 'not set up' };
  if (!grants(place, kindOf(connector, place.kind)?.needs)) return { problem: 'not allowed' };
  try {
    return await asOwner(broker, connector, principal, place, operation, timeLimit(listTimeLimit), fn);
  } catch (error) {
    const problem = problemOf(connector, place, error);
    return { problem: problem === 'gone' ? 'failed' : problem, retryAfter: (error as { retryAfter?: number } | undefined)?.retryAfter };
  }
}

/**
 * The user's place where an action of a kind is done, such as their calendar for calendar.free, by
 * its address, or their only one. Without any, the space of a place of theirs where they'd allow it,
 * through a connection to a system that has the kind, such as their mailbox's, if there is one.
 */
export async function placeToAct(s: Session, connectors: Connectors, kind: string, action: string, named: string | undefined): Promise<Place | { refused: string; refusal: Refusal; allowIn?: Place }> {
  const all = await placesFor(s);
  const places = all.filter((place) => place.kind === kind && Object.hasOwn(kindOf(connectors.get(place.connector), kind)?.actions ?? {}, action));
  const words = wordsOf([...connectors.values()].find((connector) => kindOf(connector, kind)), kind);
  if (named !== undefined) {
    const wanted = named.trim().toLowerCase();
    const found = places.find((place) => place.address.toLowerCase() === wanted);
    return found ?? { refused: `There is no ${words.place} with that address that you can see. Name it by its address, as \`context\` gives it.`, refusal: 'not found' };
  }
  if (places.length === 1) return places[0];
  if (places.length > 1) return { refused: `The user has ${places.length} ${words.places} connected: ${places.map((place) => oneLine(place.address)).join(', ')}. Name one by its address.`, refusal: 'bad input' };
  const allowIn = all.find((place) => kindOf(connectors.get(place.connector), kind) && connectors.get(place.connector)?.acting?.some((scope) => !place.scopes.includes(scope)));
  return { refused: `The user has no ${words.place} connected to Homing.`, refusal: allowIn ? 'needs permission' : 'not found', allowIn };
}

/** What an action gave, or why Homing couldn't do it, with how long the system asked Homing to wait. */
export type Acted<T> = { done: T } | { problem: Problem; retryAfter?: number };

/**
 * Does one of a kind's actions in one of the person's places, for their assistant, as its owner,
 * recording the use, within the time a stretch has: only once the system granted every permission it
 * needs, which Homing checks before it asks the system anything.
 */
export async function actIn<I, O>(broker: Broker, principal: AgentPrincipal, place: Place, action: string, input: I, operation: Use['operation']): Promise<Acted<O>> {
  const connector = broker.connectors.get(place.connector);
  const actions = kindOf(connector, place.kind)?.actions ?? {};
  const run = Object.hasOwn(actions, action) ? actions[action] : undefined;
  if (place.status === 'needs attention') return { problem: 'needs attention' };
  if (!connector?.ready || !run) return { problem: 'not set up' };
  if (!grants(place, run.needs)) return { problem: 'not allowed' };
  try {
    return { done: await asOwner(broker, connector, principal, place, operation, timeLimit(listTimeLimit), (access) => (run.run as (access: Access, input: I) => Promise<O>)(access, input)) };
  } catch (error) {
    return actingFailed(connector, place, error);
  }
}

/** Why acting in a place didn't happen, from the error it ended in, with how long to wait when that's known. */
export function actingFailed(connector: Connector, place: Place, error: unknown): { problem: Problem; retryAfter?: number } {
  const problem = problemOf(connector, place, error);
  return { problem: problem === 'gone' ? 'failed' : problem, retryAfter: (error as { retryAfter?: number } | undefined)?.retryAfter };
}

export function problemOf(connector: Connector, place: Place, error: unknown): Problem | 'gone' {
  if (error instanceof ConnectionUnusable) return error.reason;
  if (error instanceof Unanswered) return 'unreachable';
  const meaning = connector.refused(error);
  if (meaning === 'try later') return 'unreachable';
  if (meaning === 'paced') return 'paced';
  if (meaning === 'not allowed') return 'withdrawn';
  if (meaning === 'too long') return 'too long';
  if (meaning === 'too large') return 'too large';
  if (meaning) {
    console.error(`places: ${connector.vendor} refused reading a ${wordsOf(connector, place.kind).place} (${messageOf(error)})`);
    return 'refused';
  }
  console.error(error);
  return 'failed';
}

/** The answer for a reference that names nothing the person can read, whoever's it is. */
export function noItem(words: Words): string {
  return `There is no ${words.item} with that reference that you can see.`;
}

/**
 * Why a place couldn't be searched or read, in a sentence for its owner's assistant, with where
 * they sign in again, or add the system again in the catalog, when that's what it needs. Only ever
 * said about the person's own place. An item that isn't there at the version its id is pinned to,
 * such as a file's at a commit, or whose version the system doesn't keep, may be there as it is now,
 * which says how to read it. A place too large to search by words says what it holds too much of.
 */
export function problemText(
  connectors: Connectors,
  place: Place,
  problem: Problem | 'removed' | 'not there' | 'not kept' | 'never read',
  doing: 'searching' | 'reading' | 'listing' | 'acting',
  signIn?: string,
  id?: string,
  tooMuch?: TooMuch,
): string {
  const connector = connectors.get(place.connector);
  const kind = kindOf(connector, place.kind);
  const words = wordsOf(connector, place.kind);
  const vendor = connector?.vendor ?? place.connector;
  const box = `the user's ${words.place} ${placeName(place)}`;
  const left = doing === 'searching' ? ', so this leaves it out' : '';
  const verb = { searching: 'search', reading: 'read', listing: 'list', acting: 'act in' }[doing];
  // What came of it: searching goes on without the place, and nothing else changed.
  const outcome = left || ', so nothing changed';
  // Letting Homing act asks for everything Homing may need there, on the system's own page, so it's where the person allows acting, a use
  // that takes one of acting's permissions, such as reading a calendar, and one of a kind that names no permissions, such as a mailbox. A
  // use that takes only permissions connecting asks for, such as reading or searching a chat, isn't acting: the system itself allows it again.
  const acting = connector?.acting ?? [];
  const takes = doing === 'acting' ? undefined : doing === 'searching' ? (kind?.searchNeeds ?? kind?.needs) : kind?.needs;
  const allow = acting.length && (takes === undefined || takes.some((scope) => acting.includes(scope)))
    ? `in Homing${signIn ? `, at ${signIn},` : ''} with Let Homing act for you`
    : `in ${vendor}`;
  switch (problem) {
    case 'needs attention':
      return `${box} needs them to sign in to ${vendor} again in Homing${signIn ? `, at ${signIn},` : ''} before Homing can ${verb} it.`;
    case 'connect again': {
      // A connection that works has no Sign in again on its page: adding the system again from the catalog, with the app the person
      // signs in with where they set one up, signs in to the same account and adds what's missing.
      const name = connector?.name ?? vendor;
      const byPerson = connector?.auth.byPerson;
      const app = byPerson ? `, signing in with the ${name} app they use for that ${byPerson.tenant.one}` : '';
      return `Homing can't ${verb} ${box} until the user connects ${name} again in Homing, under Add a connection${signIn ? `, at ${signIn}` : ''}${app}: connecting again signs in to the same account and adds what's missing.`;
    }
    case 'not allowed':
      return `${vendor} hasn't allowed Homing to ${verb} ${box}${outcome}. The user allows it ${allow}.`;
    case 'withdrawn':
      return `${vendor} didn't let Homing ${verb} ${box}${outcome}: the permission it needs may have been withdrawn. The user can allow it again ${allow}.`;
    case 'never read':
      // A kind without a never-read list withholds by a fixed rule, such as a repository's files that may hold a secret.
      return kind?.neverRead || kind?.withholdsAs ? `that ${words.item} is on the never-read list of ${box}.` : `that ${words.item} is one Homing never reads in ${box}, for anyone, since it may hold a secret.`;
    case 'removed':
      return `that ${words.item} is in ${box}, which isn't connected there any more. The user can connect it again in Homing.`;
    case 'not there':
    case 'not kept': {
      // Asked for at a version, such as a file at a commit: it isn't there then, or the system doesn't keep that version, as after a rewritten history.
      const pin = id === undefined ? undefined : kind?.pinned?.(id);
      const now = pin?.now === undefined ? '' : ` \`read\` by its ${words.title ?? 'reference'} alone shows the ${words.item} as it is now: ${referenceTo(place, pin.now)}.`;
      if (problem === 'not kept') return `${box} doesn't keep that ${pin?.to ?? 'version'} any more, or never had it.${now}`;
      if (pin) return `that ${words.item} isn't in ${box} at that ${pin.to}.${now}`;
      // Searching again finds only what moved, and so has a new id.
      return `that ${words.item} isn't in ${box} any more${words.lost ? `, ${words.lost}.${searchable(kind, place) ? ' Search for it again.' : ''}` : '.'}`;
    }
    case 'not set up':
      return `this Homing isn't set up to reach ${connector?.name ?? place.connector} any more${left}. Tell the user.`;
    case 'slow':
      return `${box} didn't answer within ${searchTimeLimit / 1000} seconds${left}. Try again in a moment.`;
    case 'unreachable':
      return `${vendor} didn't answer for ${box}${left}. Try again later.`;
    case 'paced':
      return `Homing has asked ${vendor} as much as ${vendor} allows for ${box} in a minute${left}.`;
    case 'too long':
      return `the words were too long for ${vendor} to ${verb} ${box}${left}. Ask again with fewer words.`;
    case 'too large':
      return `Homing doesn't ${verb} ${box} by words: ${(tooMuch && words.tooMuch?.[tooMuch]) ?? 'it holds more than Homing searches'}. \`read\` still opens ${words.anItem} by its ${words.title ?? 'reference'}.`;
    case 'refused':
      return `${vendor} refused ${doing === 'acting' ? 'what Homing asked of' : doing} ${box}${left}. Tell the user if it keeps happening.`;
    case 'failed':
      return `something went wrong ${doing === 'acting' ? 'in' : doing} ${box}${left}. Try again later.`;
  }
}

/** A source Homing made from an item it read itself, to keep on the person's private side where its place is. */
export interface KeptSource {
  spaceId: string;
  reference: string;
  excerpt: string;
  /** The connection Homing read it through. */
  connection: string;
  /** Who could see it there, as Homing read it, or null when that's unknown. */
  audience: Exclude<Audience, 'unknown'> | null;
  /** What it belongs with there, such as an email's conversation, where its kind has that. */
  conversation: string | null;
  words: Words;
}

/** Why Homing can't keep an item as a source, for the assistant to tell the person. */
export class SourceRefused extends Error {
  override name = 'SourceRefused';
  /** Which refusal it is, for the record of an assistant's call. */
  readonly refusal: Refusal;

  constructor(message: string, refusal: Refusal = 'bad input') {
    super(message);
    this.refusal = refusal;
  }
}

/**
 * Reads an item for the person and makes the source that keeps it: its reference, what its kind
 * keeps of it with the words given, and who could see it there. So what's kept is what Homing read,
 * never what an assistant said it says. A passage of an item's text, such as a file's, is cited by
 * the id Homing read it at, such as a file's pinned to its commit, ending at the line the words begin on.
 */
export async function keepSource(broker: Broker, principal: AgentPrincipal, reference: string, words?: string): Promise<KeptSource> {
  const connector = connectorOf(broker.connectors, reference);
  const named = wordsOf(connector);
  if (!connector) throw new SourceRefused(noItem(named), 'not found');
  const ref = parseReference(broker.connectors, reference);
  if (!ref) throw new SourceRefused(`"${reference.trim()}" isn't ${named.anItem}'s reference. They look like ${connector.id}:…:…, as \`search\` and \`read\` give them.`);
  // Nothing is kept of a kind whose items aren't sources, by the place's own kind, and the system isn't asked.
  const cited = await placeNamed(broker, principal, ref);
  if (!cited) throw new SourceRefused(noItem(named), 'not found');
  const its = wordsOf(connector, cited.kind);
  if (!its.keeps) throw new SourceRefused(`Nothing was saved: Homing doesn't keep ${its.anItem} as a source. Save what the user wants kept without it.`);
  const read = await readFor(broker, principal, ref, { related: false });
  if (!read) throw new SourceRefused(noItem(named), 'not found');
  if ('problem' in read) throw new SourceRefused(`Nothing was saved: ${problemText(broker.connectors, read.place, read.problem, 'reading', undefined, ref.id)}`, problemRefusal(read.problem));
  const { item, place } = read;
  // A name Homing didn't look up this time would be kept as nobody's, so nothing is kept until it has them all.
  const unnamed = item.namesNotLookedUp ?? 0;
  if (unnamed) throw new SourceRefused(`Nothing was saved: Homing didn't look up ${unnamed} ${unnamed === 1 ? 'name' : 'names'} in the ${its.item} this time. Try again in a moment.`, 'unreachable');
  // As this item is worded, for a kind with more than one sort, such as a folder beside files, which isn't kept.
  const itself = { ...its, ...item.envelope.words };
  const nothing = nothingKept(item, itself);
  if (nothing) throw new SourceRefused(`Nothing was saved: ${nothing}`, item.onlyNeverRead ? 'never read' : 'bad input');
  const kept: { excerpt: string; at?: number } = item.excerpt
    ? { excerpt: item.excerpt(words) }
    : item.text === null ? { excerpt: fieldsExcerpt(item, itself, words) } : passageKept(item, item.text, itself, ref.at ?? 0, words);
  return {
    spaceId: place.space,
    reference: `${referenceTo(place, item.envelope.id || ref.id)}${kept.at === undefined ? '' : `#${kept.at}`}`,
    excerpt: kept.excerpt,
    connection: place.connection,
    audience: item.envelope.audience === 'unknown' ? null : item.envelope.audience,
    conversation: item.envelope.conversation ?? null,
    words: wordsOf(connector, place.kind),
  };
}

/**
 * Why a source keeps nothing of an item, whatever words are given, or undefined when the right words
 * keep something: an item all of whose words the never-read list withholds, an item whose text
 * Homing doesn't read, saying why, a sort of item that isn't kept, such as a folder, or one whose
 * text has too few words to quote, such as an empty file. `read` offers `remember` only where this
 * is undefined, so it never offers what `remember` refuses.
 */
export function nothingKept(item: Item, words: Words): string | undefined {
  if (item.onlyNeverRead) return item.onlyNeverRead;
  if (item.unread) return `Homing doesn’t read that ${words.item}’s text, so it keeps nothing of it. ${item.unread}`;
  if (!words.keeps) return `Homing doesn't keep ${words.anItem} as a source. Save what the user wants kept without it.`;
  if (!item.excerpt && item.text !== null && !quotable(item.text)) return `that ${words.item} has too few words to quote, so Homing keeps nothing of it.`;
  return undefined;
}

/** An item's fields as a source keeps them, one on each line. */
const fieldLines = (item: Item) => item.fields.map(([label, value]) => `${oneLine(label)}: ${plainValue(value)}`).join('\n');

/** What a source keeps of an item of fields, all of them, once the words given are found among them. */
function fieldsExcerpt(item: Item, words: Words, quoted?: string): string {
  const kept = fieldLines(item);
  if (quoted?.trim() && !oneLine(kept.normalize('NFC')).includes(oneLine(quoted.normalize('NFC')))) {
    throw new SourceRefused(`Nothing was saved: those words aren’t in the ${words.item} as Homing reads it. Quote them exactly as \`read\` shows them, or leave out the excerpt to keep all of it.`);
  }
  return kept;
}

/**
 * What a source keeps of an item with text, whose kind keeps nothing its own way, such as a file: its
 * fields, then the words given, found by Homing in its text as `read` shows it, from the line holding
 * the point given or else from its start, with what's around them, as a passage of a document is
 * (`passageIn`), and where the line they begin on starts, so the citation opens at its line. Without
 * words it keeps nothing, since its fields say nothing of what it says.
 */
function passageKept(item: Item, text: string, words: Words, point: number, quoted?: string): { excerpt: string; at: number } {
  const found = quoted?.trim() ? passageIn(text, point, quoted) : 'length';
  if (found === 'length') {
    throw new SourceRefused(`Nothing was saved: citing ${words.anItem} needs the words the knowledge rests on as its excerpt, 12 to 600 characters quoted exactly as \`read\` shows them.`);
  }
  if (found === 'missing') throw new SourceRefused(`Nothing was saved: those words aren’t in the ${words.item} as Homing reads it. Quote them exactly as \`read\` shows them, with the reference it gave.`);
  return { excerpt: `${fieldLines(item)}\n\n${found.words}`, at: found.at };
}

/** A field's value as a source keeps it, on one line. */
function plainValue(value: Value): string {
  if ('text' in value) return value.text === null ? 'unknown' : oneLine(value.text);
  if ('texts' in value) return value.texts.map(oneLine).join(', ') + (value.more || value.over ? ` and ${value.over ? 'over ' : ''}${value.more} more` : '');
  if ('at' in value) return value.at ? stamped(value.at) : 'unknown';
  const party = ({ name, address }: { name: string | null; address: string | null }) => [name && oneLine(name), address && `<${oneLine(address)}>`].filter(Boolean).join(' ') || 'unknown';
  if ('party' in value) return value.party ? party(value.party) : 'unknown';
  return value.parties.map(party).join(', ');
}

// How text from outside Homing is shown, which documents use too.
export { hides, oneLine, quoted, withoutHidden };
