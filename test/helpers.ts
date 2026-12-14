import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after } from 'node:test';
import { catalog, type Catalog } from '../src/catalog.ts';
import { adminUrl, authDatabaseUrl, connect, databaseUrl, withPrincipal, type Principal, type Session } from '../src/db.ts';
import { publishItem } from '../src/knowledge.ts';
import { createPerson } from '../src/spaces.ts';
import { Browser } from './browser.ts';
import { inTestDatabase } from './reset.ts';

/** Homing's connection, as the restricted role. */
export const db = connect(inTestDatabase(databaseUrl));

/** The admin role, which row-level security doesn't apply to. */
export const admin = connect(inTestDatabase(adminUrl));

/** Sign-in's own role, which Better Auth uses. */
export const authDb = connect(inTestDatabase(authDatabaseUrl));

after(() => Promise.all([db.end(), admin.end(), authDb.end()]));

/** Runs fn as a person or a space, the way Homing does. */
export function as<T>(principal: Principal, fn: (s: Session) => Promise<T>, sql = db): Promise<T> {
  return withPrincipal(sql, principal, fn);
}

/**
 * Creates a person, who can also act as a principal. Every test creates its
 * own people, so tests never see each other's data.
 */
export async function person(name: string) {
  const { id, personalSpaceId } = await createPerson(admin, name);
  return { name, id, personalSpaceId, person: id };
}

export type Person = Awaited<ReturnType<typeof person>>;

/** How PostgreSQL refuses an operation: insufficient privilege. */
export const refused = { code: '42501' };

/** A new invite, made the way the instance admin will. */
export async function invite(options: { expired?: boolean; email?: string } = {}): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  await admin`
    insert into invites (hash, expires_at, email)
    values (${hash}, now() + ${options.expired ? '-1 minute' : '1 hour'}::interval, ${options.email ?? null})
  `;
  return token;
}

/**
 * Someone who joined Homing through an invite with a passkey, and is signed
 * in to their own browser. They can also act as a principal. The invite went
 * to their email, which verifies it, unless they joined with another one.
 */
export async function member(url: URL, name: string, { verified = true }: { verified?: boolean } = {}) {
  const browser = new Browser(url);
  const email = `${name.toLowerCase()}-${randomBytes(4).toString('hex')}@example.test`;
  const joined = await browser.join(await invite({ email: verified ? email : undefined }), { name, email });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const id = joined.body.user.id as string;
  const [{ personalSpaceId }] = await admin`select id as personal_space_id from spaces where private_to = ${id} and parent_id is null`;
  return { name, id, email, person: id, personalSpaceId: personalSpaceId as string, browser };
}

export type Member = Awaited<ReturnType<typeof member>>;

/**
 * Starts connecting as the app does, from Homing's list or Use a connection here in a space: a
 * service by its id in the list, such as microsoft-365, or none with an address, or with again, one
 * of the person's connections again. Answers as Homing does, with the system's page to go to.
 */
export function startConnecting(who: { browser: Browser }, entry: string, space?: string, body: Record<string, unknown> = {}) {
  return who.browser.json('/api/connections/start', { ...(entry && body.again === undefined && { entry }), ...(space && { space }), ...body });
}

/** Where coming back connected lands: on the connection's page after signing in to it again, and otherwise in the space it started in. */
export const connectedIn = (space: string, body: Record<string, unknown> = {}) =>
  typeof body.again === 'string' ? `/connections/${body.again}?connection=connected` : `/spaces/${space}/connections?connection=connected`;

/** The address of a connection's own page in Connections, where Homing sends the person, by one of its places. */
export async function connectionPage(homing: URL, place: string): Promise<string> {
  const [{ id }] = await admin<{ id: string }[]>`select connection_id as id from places where id = ${place}`;
  return new URL(`/connections/${id}`, homing).toString();
}

/**
 * A person's places in a space, as its Connections lists them, such as their mailbox and its
 * calendar, each with the connection it's of.
 */
export async function placesOf(who: { browser: Browser }, space: string) {
  const answer = await who.browser.json(`/api/spaces/${space}/connections`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  type Row = { id: string; provider: string; address: string; name: string | null; status: string; can: string[]; acting: boolean | null; service: string; vendor: string; places: { id: string; kind: string; name: string | null }[] };
  return (answer.body.connections as Row[]).flatMap(({ places, ...connection }) => places.map((place) => ({ ...place, connection })));
}

/** One of a person's connections, as its page has it: its parts by kind, each with what Homing did there lately, what's never read and how far reading has come. */
export async function connectionOf(who: { browser: Browser }, connection: string) {
  const answer = await who.browser.json(`/api/connections/${connection}`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body as { id: string; parts: Part[]; spaces: { id: string; name: string; personal: boolean }[] };
}

type Part = {
  kind: string;
  via: string;
  allowed: boolean;
  reading: { began: string; reached: string } | null;
  neverRead: { sender?: string; folder?: string; by?: string | null; at?: string }[] | null;
  done: { operation: string; agent: string; at: string; link: string }[];
  signature?: unknown;
};

/** The parts of a person's connections used in a space, such as a mailbox and its calendar, as each connection's page has them. */
export async function partsIn(who: { browser: Browser }, space: string): Promise<Part[]> {
  const ids = [...new Set((await placesOf(who, space)).map((place) => place.connection.id))];
  return (await Promise.all(ids.map((id) => connectionOf(who, id)))).flatMap((page) => page.parts);
}

/** Homing's list with a service of its own for each of these test connectors, such as ledger, as if Homing came with them. */
export function listingWith(...connectors: { id: string; name: string }[]): Catalog {
  return { ...catalog, entries: [...catalog.entries, ...connectors.map(({ id, name }) => ({ id, name, kind: 'more', what: name, native: id, docs: null, mark: null }))] };
}

/** Imports an export as the app does: sends it to be previewed, imports that, and waits until it's in. Returns the new space. */
export async function importAgain(who: Member, zip: Uint8Array<ArrayBuffer>, name: string): Promise<string> {
  const previewed = await who.browser.fetch('/api/import/preview', { method: 'POST', body: zip, headers: { 'content-type': 'application/zip' } });
  const { hash } = (await previewed.json()) as { hash: string };
  assert.equal(previewed.status, 200);
  const started = await who.browser.fetch(`/api/import?${new URLSearchParams({ name, hash })}`, { method: 'POST' });
  assert.equal(started.status, 202);
  for (;;) {
    const { body } = await who.browser.json('/api/import');
    if (body.state === 'failed') throw new Error(body.message);
    if (body.state === 'done') return body.id as string;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Shares one of the person's own items as they do in Homing: directly, exactly as it is, with its
 * page's title if the page has none for everyone yet. So what their assistant wrote is shared the
 * only way it can be, still written by the assistant. Returns what everyone sees.
 */
export async function share(who: { id: string }, itemId: string): Promise<string> {
  return as({ person: who.id, direct: true }, async (s) => {
    const [{ body, spaceId }] = await s.tx<{ body: string; spaceId: string }[]>`select body, space_id from content where id = ${itemId}::uuid`;
    const shared = await publishItem(s, itemId, spaceId, body);
    assert.ok(shared, 'it was shared');
    return shared;
  });
}

/** Waits until the condition holds, such as another request waiting on a lock, checking at most so many times, 20 ms apart. */
export async function until(condition: () => Promise<boolean>, most = 100) {
  for (let tries = 0; !(await condition()); tries++) {
    if (tries > most) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Writes an import the way Homing does, straight against the store, in the session's transaction:
 * its spaces first, then everything else in one batch, then what it includes.
 */
export async function importInto(s: Session, bundle: { from: unknown; spaces: unknown[]; includes?: unknown[] } & Record<string, unknown>) {
  const { from, spaces, includes = [], ...rows } = bundle;
  const [{ id }] = await s.tx<{ id: string }[]>`select import_begin(${s.tx.json({ from, spaces } as never)}) as id`;
  await s.tx`select import_load(${id}::uuid, ${s.tx.json(rows as never)})`;
  const [{ space }] = await s.tx<{ space: string }[]>`select import_finish(${id}::uuid, ${s.tx.json({ includes } as never)}) as space`;
  return space;
}
