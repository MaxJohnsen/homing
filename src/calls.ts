// The record of each call an assistant makes (spec §10), so how assistants use Homing can be
// studied. It's its person's own, kept for 90 days, and by default holds the call's shape, never
// its words: which tool and action, how long it took and how large its answer was, which inputs
// were given and how long each was, how it ended, by a fixed name for each refusal, and how much
// the answer held of each kind. Whoever runs a Homing can keep the inputs and answers too.
//
// The handlers say what they know as they answer, through the call's note (holds and the rest,
// below), and the server writes the record once the answer is sent, outside the call's transaction,
// through a queue that never holds a call up and drops the oldest when the database falls behind.

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { AgentPrincipal } from './assistants.ts';
import { withPrincipal, type Sql } from './db.ts';

/** What Homing keeps of each call: its shape, by default, everything, or nothing. */
export type CallRecords = 'shape' | 'full' | 'off';

/** ASSISTANT_CALLS, or shape. Homing won't start with anything else. */
export function callRecordsFromEnvironment(env: Record<string, string | undefined> = process.env): CallRecords {
  const value = env.ASSISTANT_CALLS?.trim() || 'shape';
  if (value === 'shape' || value === 'full' || value === 'off') return value;
  throw new Error('ASSISTANT_CALLS must be shape, full or off. See docs/deployment.md.');
}

/**
 * Why Homing refused a call, by a short fixed name, given where it says why, so refusals can be
 * counted by kind. Each name, and what it covers:
 */
export const refusals = [
  // What was given doesn't fit: a field missing, left over or malformed, or two that don't go together.
  'bad input',
  // Nothing the user can see by that reference, name or address, which is said the same as nothing at all.
  'not found',
  // Neither the user's assistant nor, perhaps, the user may do it: guidance, what someone else wrote, an admin's change.
  'not allowed',
  // It's done or there already, such as a rule with that text or a space with that name.
  'already',
  // What it acts on changed or ended since the assistant saw it, such as a replaced item or a decided proposal.
  'changed',
  // Over a limit: a text's length, a file's size, how many days.
  'too much',
  // The user decides or does something first, such as a suggestion that already waits, or reopening what's archived.
  'waiting for the user',
  // The user said no to it before, so Homing doesn't suggest it again.
  'declined',
  // The system hasn't let Homing do this for the user yet, or no longer does.
  'needs permission',
  // The user's connection needs them to sign in again.
  'needs attention',
  // It's on the place's never-read list.
  'never read',
  // The system didn't answer in time, or this Homing isn't set up to reach it.
  'unreachable',
  // The system refused or failed what Homing asked of it.
  'refused there',
  // Not named yet: each place that says so is listed in test/assistant-calls-app.test.ts, to name later.
  'other',
] as const;

export type Refusal = (typeof refusals)[number];

/** How a call ended: answered, refused on purpose, or failed in Homing. */
export type Outcome = 'answered' | 'refused' | 'failed';

/** What an answer can hold, counted by kind. */
export type Section = 'knowledge' | 'sources' | 'documents' | 'emails' | 'events' | 'tasks' | 'proposals';

/** How much an answer held of each kind it looked in, and whether it was cut short, saying how to go on. */
export type Held = Partial<Record<Section, number>> & { cut?: true };

/** What a call's handlers note as they answer it, for its record. */
interface Note {
  spaceId?: string;
  held: Held;
  refusal?: Refusal;
  failed?: true;
  outcome?: Outcome;
  answer?: { type: string; text?: string }[];
}

const notes = new AsyncLocalStorage<Note>();

/** Counts what an answer holds of a kind, such as the emails a search found, 0 for none, adding to what's counted already. */
export function holds(section: Section, count: number): void {
  const note = notes.getStore();
  if (note) note.held[section] = (note.held[section] ?? 0) + count;
}

/** The answer was cut short and says how to go on. */
export function cutShort(): void {
  const note = notes.getStore();
  if (note) note.held.cut = true;
}

/** The space the call works in, as Homing resolved it; the last one resolved is the one it acted in. */
export function inSpace(spaceId: string): void {
  const note = notes.getStore();
  if (note) note.spaceId = spaceId;
}

/** Why the call is being refused. */
export function refusedAs(refusal: Refusal): void {
  const note = notes.getStore();
  if (note) note.refusal = refusal;
}

/** Homing failed the call, as when something went wrong it didn't mean to refuse. */
export function wentWrong(): void {
  const note = notes.getStore();
  if (note) note.failed = true;
}

/** How a tool's call ended, from its answer and what was noted on the way, which the record keeps. */
export function ended<T extends { isError?: boolean; content: { type: string; text?: string }[] }>(answer: T): T {
  const note = notes.getStore();
  if (!note) return answer;
  note.outcome = !answer.isError ? 'answered' : note.failed ? 'failed' : 'refused';
  note.answer = answer.content;
  return answer;
}

/** The tool's handler threw, so the call failed. */
export function threw(): void {
  const note = notes.getStore();
  if (note) note.outcome = 'failed';
}

/**
 * What was asked, by its shape, never its words: each input by its name, a text by how many
 * characters and words it has, a reference by its kind only, such as item or microsoft, and an id
 * as id. A boolean or a number stays as it is, and so does a value one of the input's choices
 * names, such as add. An input under a name Homing's inputs don't have is only counted, as other.
 */
export type Shape = null | boolean | number | string | { chars: number; words: number } | Shape[] | { [name: string]: Shape };

/** What shaping needs to know of a schema: zod's own description of it. */
interface Described {
  def: {
    type: string;
    innerType?: Described;
    shape?: Record<string, Described>;
    element?: Described;
    valueType?: Described;
    options?: Described[];
    entries?: Record<string, string>;
    values?: unknown[];
  };
}

/** The kinds of reference Homing gives, which are all a record keeps of one. */
const referenceKinds = new Set(['space', 'page', 'item', 'source', 'proposal', 'task', 'place', 'microsoft', 'mail']);
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const reference = new RegExp(`^\\s*([a-z]+):${uuid}(?:[:#]\\S*)?\\s*$`, 'i');
const bareId = new RegExp(`^\\s*${uuid}\\s*$`, 'i');

/** A value's shape, as its schema describes it, and with only the input names in fields kept by name. */
export function shapeOf(value: unknown, schema: unknown, fields: ReadonlySet<string>): Shape {
  let at = schema as Described | undefined;
  while (at && (at.def.type === 'optional' || at.def.type === 'nullable' || at.def.type === 'default') && at.def.innerType) at = at.def.innerType;
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const options = at?.def.type === 'union' ? (at.def.options ?? []) : at ? [at] : [];
    if (options.some((one) => (one.def.type === 'enum' && Object.values(one.def.entries ?? {}).includes(value)) || (one.def.type === 'literal' && one.def.values?.includes(value)))) return value;
    const kind = reference.exec(value)?.[1]?.toLowerCase();
    if (kind && referenceKinds.has(kind)) return kind;
    if (bareId.test(value)) return 'id';
    const trimmed = value.trim();
    return { chars: value.length, words: trimmed ? trimmed.split(/\s+/).length : 0 };
  }
  if (Array.isArray(value)) {
    const element = at?.def.type === 'array' ? at.def.element : at?.def.options?.find((one) => one.def.type === 'array')?.def.element;
    return value.slice(0, 100).map((one) => shapeOf(one, element, fields));
  }
  if (typeof value !== 'object') return null;
  // A union of objects, such as act's inputs, is shaped by the option that names the most of its inputs.
  const objects = at?.def.type === 'union' ? (at.def.options ?? []).filter((one) => one.def.shape) : at?.def.shape ? [at] : [];
  const names = Object.keys(value);
  const object = objects.toSorted((a, b) => names.filter((name) => b.def.shape![name]).length - names.filter((name) => a.def.shape![name]).length)[0];
  const shape: { [name: string]: Shape } = {};
  let other = 0;
  for (const [name, one] of Object.entries(value)) {
    const inner = object?.def.shape?.[name] ?? (at?.def.type === 'record' ? at.def.valueType : undefined);
    if (object?.def.shape?.[name] || fields.has(name)) shape[name] = shapeOf(one, inner, fields);
    else other++;
  }
  if (other) shape.other = other;
  return shape;
}

/** Every input name in these schemas, at any depth, which are the names a record keeps. */
export function fieldsOf(schemas: unknown[]): Set<string> {
  const fields = new Set<string>();
  const seen = new Set<Described>();
  const walk = (schema: Described | undefined) => {
    if (!schema || seen.has(schema)) return;
    seen.add(schema);
    const { def } = schema;
    for (const [name, inner] of Object.entries(def.shape ?? {})) {
      fields.add(name);
      walk(inner);
    }
    [def.innerType, def.element, def.valueType, ...(def.options ?? [])].forEach(walk);
  };
  schemas.forEach((schema) => walk(schema as Described));
  return fields;
}

/** A record of one call, as it's kept. */
export interface CallRecord {
  person: string;
  at: Date;
  session: string;
  nth: number;
  client: string | null;
  clientVersion: string | null;
  tool: string;
  action: string | null;
  spaceId: string | null;
  ms: number;
  bytes: number;
  outcome: Outcome;
  refusal: Refusal | null;
  asked: Shape;
  held: Held;
  request: unknown;
  answer: string | null;
}

/** An assistant's name and version, as its client says them in MCP. */
interface ClientInfo {
  name: string | null;
  version: string | null;
}

/** How long an assistant goes without a call before its next one begins a new session. */
const pause = 30 * 60_000;

/**
 * Tells an assistant's sessions apart, as far as Homing can. Homing serves each request on its own,
 * so MCP gives no session: a person's assistant, by its client id, begins a new one when it begins
 * again, with initialize or server/discover, or after half an hour without a call. Each session gets
 * a random id, which holds nothing of the token or anyone, and its calls are numbered in order.
 * Kept in memory only, for so many at most, so a restart begins new ones.
 */
export function sessions(most = 10_000) {
  const open = new Map<string, { id: string; nth: number; last: number; client: ClientInfo | null }>();
  const keep = (key: string, session: { id: string; nth: number; last: number; client: ClientInfo | null }) => {
    open.delete(key);
    open.set(key, session);
    if (open.size > most) open.delete(open.keys().next().value!);
    return session;
  };
  const fresh = (client: ClientInfo | null, now: number) => ({ id: randomUUID(), nth: 0, last: now, client });
  return {
    /** The assistant began again, so its next call begins a new session; one with no call yet carries on. */
    began(key: string, client: ClientInfo | null, now = Date.now()) {
      const session = open.get(key);
      keep(key, session && session.nth === 0 && now - session.last <= pause ? { ...session, last: now, client: client ?? session.client } : fresh(client ?? session?.client ?? null, now));
    },
    /** The session a call is in, its number there, and the client as it last said. */
    next(key: string, client: ClientInfo | null, now = Date.now()) {
      const known = open.get(key);
      const session = keep(key, known && now - known.last <= pause ? known : fresh(known?.client ?? null, now));
      session.nth++;
      session.last = now;
      if (client) session.client = client;
      return { session: session.id, nth: session.nth, client: session.client };
    },
  };
}

/**
 * Keeps records as they come, writing them in turn, never in a call's way. When the database falls
 * behind, so many wait at most, and the oldest goes to make room, which the log says once until it
 * catches up. A write that fails is dropped, which the log says once, without anything it held,
 * until one works again.
 */
export function recorder(write: (records: CallRecord[]) => Promise<void>, { most = 1_000, batch = 100 } = {}) {
  const waiting: CallRecord[] = [];
  let writing: Promise<void> | undefined;
  let dropping = false;
  let failing = false;
  const drain = async () => {
    while (waiting.length) {
      const records = waiting.splice(0, batch);
      try {
        await write(records);
        failing = false;
      } catch (error) {
        if (!failing) {
          const { code, message } = error as { code?: string; message?: string };
          console.error(`Keeping the record of ${records.length === 1 ? 'an assistant’s call' : `${records.length} assistants’ calls`} failed, so it was dropped: ${[code, message].filter(Boolean).join(' ')}`);
        }
        failing = true;
      }
    }
    dropping = false;
    writing = undefined;
  };
  return {
    keep(record: CallRecord) {
      if (waiting.length >= most) {
        waiting.shift();
        if (!dropping) console.error(`The database is behind with the records of assistants’ calls, so Homing drops the oldest of the ${most} waiting until it catches up.`);
        dropping = true;
      }
      waiting.push(record);
      writing ??= drain();
    },
    /** Waits for what's being written, at most so long. */
    async settle(ms = 2_000) {
      if (!writing) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([writing, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
      clearTimeout(timer);
    },
  };
}

/** Writes records as their people, each person's in one transaction, as Homing's role inserts them. */
export async function writeCalls(sql: Sql, records: CallRecord[]): Promise<void> {
  for (const [person, theirs] of Map.groupBy(records, (record) => record.person)) {
    await withPrincipal(sql, { person }, (s) => s.tx`
      insert into assistant_calls ${s.tx(
        theirs.map(({ person: privateTo, held, asked, request, ...record }) => ({
          ...record,
          privateTo,
          asked: s.tx.json(asked as never),
          held: s.tx.json(held as never),
          request: request === null ? null : s.tx.json(request as never),
        })),
      )}
    `);
  }
}

/** What an assistant sent, as JSON-RPC, as far as the record reads it. */
interface Message {
  method?: unknown;
  params?: { name?: unknown; arguments?: unknown; clientInfo?: unknown; _meta?: Record<string, unknown> };
}

/** An assistant's name and version as it gives them, each on one line and short, or null. */
function clientOf(value: unknown): ClientInfo | null {
  if (typeof value !== 'object' || value === null) return null;
  const plain = (one: unknown) => (typeof one === 'string' && /^[^\p{Cc}\p{Cf}]{1,100}$/u.test(one.trim()) ? one.trim() : null);
  const { name, version } = value as { name?: unknown; version?: unknown };
  const client = { name: plain(name), version: plain(version) };
  return client.name || client.version ? client : null;
}

/** A value as PostgreSQL keeps it, which takes no NUL character in text or JSON: each becomes U+FFFD. */
function keepable<T>(value: T): T {
  if (typeof value === 'string') return value.replaceAll('\0', '\uFFFD') as T;
  if (Array.isArray(value)) return value.map(keepable) as T;
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([name, one]) => [keepable(name), keepable(one)])) as T;
  return value;
}

/** Homing's tools, which a call names. The card's own are among them, though only some assistants have them. */
const tools = ['context', 'search', 'read', 'remember', 'act', 'approval', 'decide'];
const cardTools = ['approval', 'decide'];

/** A tool call being answered: run its handler within it, so what it notes is the call's, then end it once its answer is sent. */
export interface Call {
  run<T>(answer: () => Promise<T>): Promise<T>;
  end(ms: number, bytes: number): void;
}

/**
 * Records each tool call assistants make, as the mode says, in the database Homing uses. How a call
 * is asked is shaped by shape, from the tool's own schema.
 */
export function callRecorder(options: {
  sql: Sql;
  mode: Exclude<CallRecords, 'off'>;
  shape: (tool: string, input: unknown) => { tool: string; action: string | null; asked: Shape };
  write?: (records: CallRecord[]) => Promise<void>;
}) {
  const { sql, mode, shape } = options;
  const known = sessions();
  const records = recorder(options.write ?? ((rows) => writeCalls(sql, rows)));
  return {
    settle: records.settle,
    /** What an assistant sent: a tool call to record, as a call, while anything else only says whether it began again. */
    begin(principal: AgentPrincipal, sent: unknown, card: boolean): Call | undefined {
      if (typeof sent !== 'object' || sent === null || Array.isArray(sent)) return undefined;
      const { method, params } = sent as Message;
      const key = `${principal.person} ${principal.clientId}`;
      const client = clientOf(params?._meta?.['io.modelcontextprotocol/clientInfo']) ?? (method === 'initialize' ? clientOf(params?.clientInfo) : null);
      if (method === 'initialize' || method === 'server/discover') known.began(key, client);
      if (method !== 'tools/call' || typeof params?.name !== 'string') return undefined;
      const at = new Date();
      const { session, nth, client: said } = known.next(key, client);
      const { tool, action, asked } = shape(params.name, params.arguments);
      const note: Note = { held: {} };
      return {
        run: (answer) => notes.run(note, answer),
        end(ms, bytes) {
          // A call the MCP server refused before Homing's tool saw it, such as one whose input doesn't fit the tool's.
          const outcome = note.outcome ?? 'refused';
          const has = tools.includes(params.name as string) && (card || !cardTools.includes(params.name as string));
          const refusal = outcome !== 'refused' ? null : note.outcome ? (note.refusal ?? 'other') : has ? 'bad input' : 'not found';
          records.keep({
            person: principal.person,
            at,
            session,
            nth,
            client: said?.name ?? Array.from(principal.agent).slice(0, 100).join(''),
            clientVersion: said?.version ?? null,
            tool,
            action,
            spaceId: note.spaceId ?? null,
            ms,
            bytes,
            outcome,
            refusal,
            asked,
            held: note.held,
            request: mode === 'full' ? keepable(params.arguments ?? null) : null,
            answer: mode === 'full' && note.answer ? keepable(note.answer.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('\n')) : null,
          });
        },
      };
    },
  };
}
