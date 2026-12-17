// The record of each call an assistant makes (spec §10), so how assistants use Homing can be
// studied. It's its person's own, kept for 90 days, and by default holds the call's shape, never
// its words: which tool and action, how long it took and how large its answer was, which inputs
// were given and how long each was, how it ended, by a fixed name for each refusal, and how much
// the answer held of each kind. Whoever runs a Homing can keep the inputs and answers too, which go
// after 30 days.
//
// The handlers say what they know as they answer, through the call's note (holds and the rest,
// below), and the server writes the record once the answer is sent, outside the call's transaction,
// through a queue that never holds a call up and drops the oldest when the database falls behind.

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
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
  // A refused answer made without a name, which a test checks no call Homing refuses ends in.
  'other',
] as const;

export type Refusal = (typeof refusals)[number];

/** How a call ended: answered, refused on purpose, failed in Homing, or unanswered, when the assistant went away before its answer. */
export type Outcome = 'answered' | 'refused' | 'failed' | 'unanswered';

/** What an answer can hold, counted by kind. */
export type Section = 'knowledge' | 'sources' | 'documents' | 'emails' | 'events' | 'messages' | 'files' | 'commits' | 'tasks' | 'proposals';

/**
 * How much an answer held of each kind it looked in, whether it was cut short, saying how to go on,
 * and, for what waits in the person's places, asked live: how many places, how many of them didn't
 * answer in time, and how long that took, in milliseconds.
 */
export type Held = Partial<Record<Section, number>> & { cut?: true; live?: { places: number; late: number; ms: number } };

/** What a call's handlers note as they answer it, for its record. */
interface Note {
  spaceId?: string;
  held: Held;
  /** What's counted by its id, by section, so something an answer shows twice, such as a task due in the space asked about, counts once. */
  counted?: Map<Section, Set<string>>;
  refusal?: Refusal;
  failed?: true;
  outcome?: Exclude<Outcome, 'unanswered'>;
  answer?: { type: string; text?: string }[];
}

/** A JSON-RPC request's id. */
type Id = string | number;

/** The notes of the tool calls one request holds, by their ids: one, or each of a batch's. */
const requests = new AsyncLocalStorage<Map<Id, Note>>();
/** The note of the call whose handler is running. */
const notes = new AsyncLocalStorage<Note>();

/**
 * Counts what an answer holds of a kind, such as the emails a search found, 0 for none, adding to
 * what's counted already: so many, or, by their ids, each once however often the answer shows it.
 */
export function holds(section: Section, count: number | string[]): void {
  const note = notes.getStore();
  if (!note) return;
  let added = typeof count === 'number' ? count : 0;
  if (typeof count !== 'number') {
    const seen = (note.counted ??= new Map()).get(section) ?? new Set<string>();
    note.counted.set(section, seen);
    for (const id of count) if (!seen.has(id)) (seen.add(id), added++);
  }
  note.held[section] = (note.held[section] ?? 0) + added;
}

/** The answer was cut short and says how to go on. */
export function cutShort(): void {
  const note = notes.getStore();
  if (note) note.held.cut = true;
}

/** What waits in the person's places was asked live: of so many places, so many didn't answer in time, in so many milliseconds. */
export function askedLive(places: number, late: number, ms: number): void {
  const note = notes.getStore();
  if (note) note.held.live = { places, late, ms };
}

/**
 * Notes the space the call works in, as given or as Homing resolved it; the last one noted is the one
 * it acted in. Its record keeps it only when it's a space the user can open, as it's written.
 */
export function noteSpace(spaceId: string): void {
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

/**
 * Runs a tool's handler for the call with this id, so what it notes is that call's, even in a batch,
 * and ends the call by its answer: answered, as by asking the person first, refused when it's an
 * error, or failed when Homing didn't mean it or the handler threw.
 */
export async function answering<T extends object>(id: Id, handler: () => T | Promise<T>): Promise<T> {
  const note = requests.getStore()?.get(id);
  if (!note) return handler();
  return notes.run(note, async () => {
    try {
      const answer = await handler();
      const { isError, content } = answer as { isError?: boolean; content?: { type: string; text?: string }[] };
      note.outcome = !isError ? 'answered' : note.failed ? 'failed' : 'refused';
      note.answer = content;
      return answer;
    } catch (error) {
      note.outcome = 'failed';
      throw error;
    }
  });
}

/**
 * What was asked, by its shape, never its words: each input by its name, a text by how many
 * characters and words it has, a reference by its kind only, such as item or microsoft, and an id
 * as id. A boolean stays as it is, and so does a number where the input takes one and it fits,
 * such as lines, and a value one of the input's choices names, such as add. Any other number is
 * number. An input under a name Homing's inputs don't have, or past an object's first 200, is only
 * counted, as other, and what's nested deeper than any of Homing's inputs is too deep.
 */
export type Shape = null | boolean | number | string | { chars: number; words: number } | Shape[] | { [name: string]: Shape };

/** What shaping needs to know of a schema: zod's own description of it, and whether a value fits it. */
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
  safeParse(value: unknown): { success: boolean };
}

/** How deep shaping goes into what was asked, deeper than any of Homing's inputs. */
const deepest = 10;

/** The kinds of reference Homing gives, which are all a record keeps of one. */
const referenceKinds = new Set(['space', 'page', 'item', 'source', 'proposal', 'task', 'place', 'microsoft', 'google', 'slack', 'mail', 'service']);
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const reference = new RegExp(`^\\s*([a-z]+):${uuid}(?:[:#]\\S*)?\\s*$`, 'i');
const bareId = new RegExp(`^\\s*${uuid}\\s*$`, 'i');

/** A value's shape, as its schema describes it, and with only the input names in fields kept by name. */
export function shapeOf(value: unknown, schema: unknown, fields: ReadonlySet<string>, depth = 0): Shape {
  let at = schema as Described | undefined;
  while (at && (at.def.type === 'optional' || at.def.type === 'nullable' || at.def.type === 'default') && at.def.innerType) at = at.def.innerType;
  const options = at?.def.type === 'union' ? (at.def.options ?? []) : at ? [at] : [];
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return options.some((one) => one.def.type === 'number' && one.safeParse(value).success) ? value : 'number';
  if (typeof value === 'string') {
    if (options.some((one) => (one.def.type === 'enum' && Object.values(one.def.entries ?? {}).includes(value)) || (one.def.type === 'literal' && one.def.values?.includes(value)))) return value;
    const kind = reference.exec(value)?.[1]?.toLowerCase();
    if (kind && referenceKinds.has(kind)) return kind;
    if (bareId.test(value)) return 'id';
    const trimmed = value.trim();
    return { chars: value.length, words: trimmed ? trimmed.split(/\s+/).length : 0 };
  }
  if (typeof value !== 'object') return null;
  if (depth >= deepest) return 'too deep';
  if (Array.isArray(value)) {
    const element = options.find((one) => one.def.type === 'array')?.def.element;
    return value.slice(0, 100).map((one) => shapeOf(one, element, fields, depth + 1));
  }
  // An object's first 200 inputs are shaped, and the rest only counted, as other.
  const names = Object.keys(value);
  const walked = names.slice(0, 200);
  // A union of objects, such as act's inputs, is shaped by the option that names the most of them.
  let object: Described | undefined;
  let most = -1;
  for (const option of options) {
    const named = option.def.shape ? walked.filter((name) => Object.hasOwn(option.def.shape!, name)).length : -1;
    if (named > most) [object, most] = [option, named];
  }
  const shape: { [name: string]: Shape } = {};
  let other = names.length - walked.length;
  for (const name of walked) {
    const own = object && Object.hasOwn(object.def.shape!, name) ? object.def.shape![name] : undefined;
    if (own || fields.has(name)) shape[name] = shapeOf((value as Record<string, unknown>)[name], own ?? (at?.def.type === 'record' ? at.def.valueType : undefined), fields, depth + 1);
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

/** The most a record keeps, in bytes: of what was asked, by its shape, and, with everything kept, of the request and of the answer. */
export const keptAtMost = { asked: 16 * 1024, request: 200 * 1024, answer: 200 * 1024 };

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
  /** The request's arguments, with everything kept. */
  request: unknown;
  answer: string | null;
  /** The full size in bytes of the request and of the answer, of each that was cut to fit. */
  cutFrom: { request?: number; answer?: number } | null;
}

/** An assistant's name and version, as its client says them in MCP. */
interface ClientInfo {
  name: string | null;
  version: string | null;
}

/** How long an assistant goes without a call before its next one begins a new session. */
const pause = 10 * 60_000;

/**
 * Tells an assistant's sessions apart, as far as Homing can. Homing serves each request on its own,
 * so MCP gives no session: a person's assistant, by its client id, begins a new one when it begins
 * again with initialize, or after 10 minutes without a call. Each session gets a random id, which
 * holds nothing of the token or anyone, and its calls are numbered in order. Kept in memory only,
 * for so many at most, so a restart begins new ones.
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
 * until one works again. A write that drops only some, as dropped says, is always said.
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
        const { code, message, dropped = records.length } = error as { code?: string; message?: string; dropped?: number };
        if (!failing || dropped < records.length) {
          console.error(`Keeping the record of ${dropped === 1 ? 'an assistant’s call' : `${dropped} assistants’ calls`} failed, so it was dropped: ${[code, message].filter(Boolean).join(' ')}`);
        }
        failing = dropped === records.length;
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

/**
 * Writes records as their people, each person's in one transaction, as Homing's role inserts them.
 * A record keeps its space only when it's one its person can open, as row-level security shows them
 * the spaces. When the database refuses one, the rest of that person's are written each on its own,
 * so it loses only itself. Once all are tried, it throws if any was dropped, saying how many.
 */
export async function writeCalls(sql: Sql, records: CallRecord[]): Promise<void> {
  let dropped = 0;
  let first: unknown;
  const insert = async (person: string, rows: CallRecord[]): Promise<void> => {
    try {
      await withPrincipal(sql, { person }, (s) => s.tx`
        insert into assistant_calls ${s.tx(
          rows.map(({ person: privateTo, spaceId, held, asked, request, cutFrom, ...record }) => ({
            ...record,
            privateTo,
            // postgres.js takes a query as a value here, though its types don't say so.
            spaceId: (spaceId && s.tx`(select id from spaces where id = ${spaceId}::uuid)`) as never,
            asked: s.tx.json(asked as never),
            held: s.tx.json(held as never),
            request: request === null ? null : s.tx.json(request as never),
            cutFrom: cutFrom && s.tx.json(cutFrom),
          })),
        )}
      `);
    } catch (error) {
      // Refused by the database, rather than not reached, which would fail each of them the same.
      if (error instanceof postgres.PostgresError && rows.length > 1) {
        for (const one of rows) await insert(person, [one]);
        return;
      }
      first ??= error;
      dropped += rows.length;
    }
  };
  for (const [person, theirs] of Map.groupBy(records, (record) => record.person)) await insert(person, theirs);
  if (dropped) throw Object.assign(first as Error, { dropped });
}

/** What an assistant sent, as JSON-RPC, as far as the record reads it. */
interface Message {
  id?: unknown;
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

/** A text as PostgreSQL keeps it, which takes no NUL character and no lone surrogate: each becomes U+FFFD. */
function keepable(text: string): string {
  return text.toWellFormed().replaceAll('\0', '\uFFFD');
}

/** A value's JSON as PostgreSQL keeps it, each NUL character and lone surrogate as U+FFFD. */
function keepableJson(value: unknown): string {
  // JSON.stringify writes those as escapes, \u0000 and \ud800 to \udfff, in lowercase, and no other character so.
  return JSON.stringify(value).replace(/\\\\|\\u(?:0000|d[89a-f][0-9a-f]{2})/g, (escape) => (escape === '\\\\' ? escape : '\\ufffd'));
}

/** A text, or, when it's larger than so many bytes, its start, cut where a character begins, and its full size. */
function cut(text: string, most: number): { text: string; size?: number } {
  const size = Buffer.byteLength(text);
  if (size <= most) return { text };
  const encoded = Buffer.from(text);
  let end = most;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end--;
  return { text: encoded.subarray(0, end).toString(), size };
}

/** What was asked, or, when its shape is larger than a record keeps, how large it was. */
function fitted(asked: Shape): Shape {
  const bytes = Buffer.byteLength(JSON.stringify(asked) ?? '');
  return bytes > keptAtMost.asked ? { 'too large': bytes } : asked;
}

/** Whether a value is nested more than so many levels deep, which a record keeps as text, so it can always be read back. */
function deeperThan(value: unknown, levels: number): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return levels === 0 || Object.values(value).some((one) => deeperThan(one, levels - 1));
}

/** Homing's tools, which a call names. The card's own are among them, though only some assistants have them. */
const tools = ['context', 'search', 'read', 'remember', 'act', 'approval', 'decide'];
const cardTools = ['approval', 'decide'];

/** A request's tool calls being answered: run the request within them, so what each notes is its own, then end them once its answer is sent, or the assistant went away. */
export interface Call {
  run<T>(answer: () => Promise<T>): Promise<T>;
  end(ms: number, bytes: number, cancelled: boolean): void;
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
    /**
     * What an assistant sent, alone or in a batch: its tool calls to record, as a call, while
     * initialize only says it began again. A batch of more than 100 is refused whole, unread.
     */
    begin(principal: AgentPrincipal, sent: unknown, card: boolean): Call | undefined {
      const messages = Array.isArray(sent) ? sent : [sent];
      if (messages.length > 100) return undefined;
      const key = `${principal.person} ${principal.clientId}`;
      const at = new Date();
      const byId = new Map<Id, Note>();
      const calls: { session: string; nth: number; client: ClientInfo | null; tool: string; action: string | null; asked: Shape; has: boolean; arguments: unknown; note: Note }[] = [];
      for (const message of messages) {
        if (typeof message !== 'object' || message === null) continue;
        const { id, method, params } = message as Message;
        const client = clientOf(params?._meta?.['io.modelcontextprotocol/clientInfo']) ?? (method === 'initialize' ? clientOf(params?.clientInfo) : null);
        if (method === 'initialize') known.began(key, client);
        if (method !== 'tools/call' || typeof params?.name !== 'string' || (typeof id !== 'string' && typeof id !== 'number')) continue;
        const { session, nth, client: said } = known.next(key, client);
        // A call that leaves out its arguments, or gives them as null, asks with none.
        const { tool, action, asked } = shape(params.name, params.arguments ?? {});
        // Calls that share an id, which JSON-RPC doesn't allow, share a note too.
        const note = byId.get(id) ?? { held: {} };
        byId.set(id, note);
        const has = tools.includes(params.name) && (card || !cardTools.includes(params.name));
        calls.push({ session, nth, client: said, tool, action, asked, has, arguments: params.arguments, note });
      }
      if (!calls.length) return undefined;
      return {
        run: (answer) => requests.run(byId, answer),
        end(ms, bytes, cancelled) {
          for (const { session, nth, client, tool, action, asked, has, arguments: given, note } of calls) {
            // The assistant went away before its answer, whatever the tool did; or the answer went out in
            // full without the tool's, as when the MCP server refused an input that doesn't fit the tool.
            const outcome = cancelled ? 'unanswered' : (note.outcome ?? 'refused');
            const refusal = outcome !== 'refused' ? null : note.outcome ? (note.refusal ?? 'other') : has ? 'bad input' : 'not found';
            const request = mode === 'full' && given !== undefined && given !== null ? cut(keepableJson(given), keptAtMost.request) : undefined;
            const answer = mode === 'full' && note.answer ? cut(keepable(note.answer.map((one) => (one.type === 'text' ? (one.text ?? '') : '')).join('\n')), keptAtMost.answer) : undefined;
            records.keep({
              person: principal.person,
              at,
              session,
              nth,
              client: client?.name ?? Array.from(principal.agent).slice(0, 100).join(''),
              clientVersion: client?.version ?? null,
              tool,
              action,
              spaceId: note.spaceId ?? null,
              ms,
              bytes,
              outcome,
              refusal,
              asked: fitted(asked),
              held: { ...note.held },
              // A request cut to fit, or nested more than 100 levels deep, is kept as its JSON, as text.
              request: !request ? null : request.size || deeperThan(given, 100) ? request.text : JSON.parse(request.text),
              answer: answer?.text ?? null,
              cutFrom: request?.size || answer?.size ? { request: request?.size, answer: answer?.size } : null,
            });
          }
        },
      };
    },
  };
}
