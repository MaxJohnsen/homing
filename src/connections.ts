// Connections and places (spec §7, guarantee 5). A person connects an
// account once, from Connections, their own list: Homing sends them to sign
// in on the system's own page, and keeps the account's sign-in sealed with
// the vault, apart, where only its owner's own use reaches it, never their
// assistant's. They choose the spaces it's used in, and each gets a place on
// their private side there, such as their mailbox, or one they choose of
// those the account reaches. Disconnecting an account stops it everywhere at
// once; removing it from a space stops it there. What's particular to each
// system is its connector's (connectors.ts); this is the same for all of them.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fromNodeHeaders } from 'better-auth/node';
import postgres from 'postgres';
import type { Access, Client, Connector, Connectors, NeverRead, PlaceKind, Tokens } from './connectors.ts';
import { sameServer } from './service.ts';
import { personOf, withPrincipal, type Session, type Sql } from './db.ts';
import { accessibleSpaces, spaceView } from './spaces.ts';
import { SealBroken, type Vault } from './vault.ts';
import type { App } from './web.ts';

/** A connection, as its owner sees it. Never with its credentials. */
export interface Connection {
  id: string;
  /** The system's connector, such as microsoft, and the account's directory or workspace there, which for a service is its server's address. */
  provider: string;
  tenant: string;
  /** The account's address and name, as the system gives them, or for a service, the person's name for it. */
  address: string;
  name: string | null;
  /** What the system allowed Homing, such as Mail.Read. */
  scopes: string[];
  status: 'connected' | 'needs attention';
  connectedAt: Date;
  refreshedAt: Date;
}

/** A place on the person's private side of a space, and the connection that reaches it. */
export interface PlaceInSpace {
  id: string;
  /** What kind of place it is, such as a mailbox. */
  kind: string;
  /** What it is there, such as a repository's id, and its name there, for one the person chose, as the system named it then, or null for the account's own. */
  resource: string;
  name: string | null;
  addedAt: Date;
  connection: Connection;
  /** The other spaces the person uses the same connection in, of those they can open. */
  elsewhere: { id: string; name: string; personal: boolean }[];
  /** For a kind read in order: where reading began and the place it reached, null before it begins, and what's never read there, null for as its kind starts it. */
  began: Date | null;
  reached: Date | null;
  neverRead: NeverRead | null;
  /** What Homing did there for the person lately, newest first: the action, the assistant it was for, when, and a link to what it acted on, if there is one. */
  done: Done[];
}

/** Something Homing did in a place for its owner, as its record keeps it. */
export interface Done {
  operation: string;
  agent: string | null;
  at: Date;
  link: string | null;
}

/** How many of what Homing did in a place its owner sees. */
const doneShown = 20;

/**
 * Places, p, with their connections, c, and the person's reading of each, r, which only they see:
 * one for each place their account reaches, whichever connection to it they use now.
 */
export const placesWithReadings = (s: Session) => s.tx`
  places p join connections c on c.id = p.connection_id
  left join readings r on (r.private_to, r.provider, r.tenant, r.account, r.kind, r.resource) = (p.private_to, c.provider, c.tenant, c.account, p.kind, p.resource)
`;

interface ConnectionRow {
  connectionId: string;
  provider: string;
  tenant: string;
  address: string;
  name: string | null;
  scopes: string[];
  status: Connection['status'];
  connectedAt: Date;
  refreshedAt: Date;
}

function connectionOf(row: ConnectionRow): Connection {
  const { connectionId, provider, tenant, address, name, scopes, status, connectedAt, refreshedAt } = row;
  return { id: connectionId, provider, tenant, address, name, scopes, status, connectedAt, refreshedAt };
}

/** What Homing may do with a connection, by what the system allowed it, as its connector words it: "read mail". */
export function abilitiesOf(connectors: Connectors, connection: Pick<Connection, 'provider' | 'scopes'>): string[] {
  const abilities = connectors.get(connection.provider)?.abilities ?? {};
  return Object.entries(abilities).flatMap(([can, needs]) => (needs.every((scope) => connection.scopes.includes(scope)) ? [can] : []));
}

/** A kind of place of the connector's, by its name, which comes from the database. */
export function kindOf(connector: Connector | undefined, kind: string): PlaceKind | undefined {
  return connector && Object.hasOwn(connector.kinds, kind) ? connector.kinds[kind] : undefined;
}

/**
 * The person's own places in a space, with their connections. Never anyone else's: Homing asks
 * only for the person's, and row-level security shows them nothing more.
 */
export async function placesIn(s: Session, spaceId: string): Promise<PlaceInSpace[]> {
  const person = personOf(s.principal);
  if (!person) return [];
  const rows = await s.tx<(ConnectionRow & Pick<PlaceInSpace, 'id' | 'kind' | 'resource' | 'addedAt' | 'began' | 'reached' | 'neverRead'> & { placeName: string | null })[]>`
    select p.id, p.kind, p.resource, p.name as place_name, p.added_at, c.id as connection_id, c.provider, c.tenant, c.address, c.name, c.scopes, c.status, c.connected_at, c.refreshed_at,
           r.began, r.reached, r.never_read
    from ${placesWithReadings(s)}
    where p.space_id = ${spaceId}::uuid and p.private_to = ${person}::uuid and p.removed_at is null and c.revoked_at is null
    order by p.added_at, p.id
  `;
  if (rows.length === 0) return [];
  // Where else the person uses each connection: only their own places, in spaces they can open.
  const others = await s.tx<{ connectionId: string; id: string; name: string; personal: boolean }[]>`
    select o.connection_id, sp.id, sp.name, sp.private_to is not null and sp.parent_id is null as personal
    from places o join spaces sp on sp.id = o.space_id
    where o.connection_id in ${s.tx(rows.map((row) => row.connectionId))} and o.private_to = ${person}::uuid and o.removed_at is null
      and o.space_id <> ${spaceId}::uuid and o.space_id in (${accessibleSpaces(s)})
    order by o.added_at, o.id
  `;
  // What Homing did in each, with the item it acted on, for the person alone.
  const done = await s.tx<(Done & { placeId: string })[]>`
    select place_id, operation, agent, at, link from (
      select u.place_id, u.operation, u.agent, u.used_at as at, u.link, row_number() over (partition by u.place_id order by u.used_at desc) as n
      from connection_uses u
      where u.place_id in ${s.tx(rows.map((row) => row.id))} and u.private_to = ${person}::uuid and u.item is not null
    ) lately
    where n <= ${doneShown}
    order by at desc
  `;
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    resource: row.resource,
    name: row.placeName,
    addedAt: row.addedAt,
    connection: connectionOf(row),
    elsewhere: others.filter((other) => other.connectionId === row.connectionId).map(({ id, name, personal }) => ({ id, name, personal })),
    began: row.began,
    reached: row.reached,
    neverRead: row.neverRead,
    done: done.filter((one) => one.placeId === row.id).map(({ operation, agent, at, link }) => ({ operation, agent, at, link })),
  }));
}

/** One of a connection's places, in a space its owner can open, with how far its reading has come and what's never read there, which only they see. */
export interface PlaceOfConnection {
  id: string;
  spaceId: string;
  kind: string;
  resource: string;
  name: string | null;
  addedAt: Date;
  began: Date | null;
  reached: Date | null;
  neverRead: NeverRead | null;
}

/**
 * The person's own connections, oldest first, or with an id, only that one, each with its places in
 * the spaces they can open, which say where it's used. One used nowhere has none.
 */
export async function connectionsOf(s: Session, id?: string): Promise<(Connection & { places: PlaceOfConnection[] })[]> {
  const person = personOf(s.principal);
  if (!person) return [];
  const connections = await s.tx<ConnectionRow[]>`
    select c.id as connection_id, c.provider, c.tenant, c.address, c.name, c.scopes, c.status, c.connected_at, c.refreshed_at
    from connections c
    where c.person_id = ${person}::uuid and c.revoked_at is null ${id ? s.tx`and c.id = ${id}::uuid` : s.tx``}
    order by c.connected_at, c.id
  `;
  if (connections.length === 0) return [];
  const places = await s.tx<(PlaceOfConnection & { connectionId: string })[]>`
    select p.id, p.connection_id, p.space_id, p.kind, p.resource, p.name, p.added_at, r.began, r.reached, r.never_read
    from ${placesWithReadings(s)}
    where p.private_to = ${person}::uuid and p.removed_at is null and p.space_id in (${accessibleSpaces(s)})
      and p.connection_id in ${s.tx(connections.map((row) => row.connectionId))}
    order by p.added_at, p.id
  `;
  return connections.map((row) => ({
    ...connectionOf(row),
    places: places.filter((place) => place.connectionId === row.connectionId).map(({ connectionId: _, ...place }) => place),
  }));
}

/** What Homing did for the person lately in these places of theirs, together, newest first, as many as they see. */
export async function doneIn(s: Session, placeIds: string[]): Promise<Done[]> {
  const person = personOf(s.principal);
  if (!person || placeIds.length === 0) return [];
  return [...await s.tx<Done[]>`
    select u.operation, u.agent, u.used_at as at, u.link
    from connection_uses u
    where u.place_id in ${s.tx(placeIds)} and u.private_to = ${person}::uuid and u.item is not null
    order by u.used_at desc, u.id
    limit ${doneShown}
  `];
}

/**
 * What a connection needs of its owner, as Homing knows without asking the system: to sign in again,
 * once the system stopped letting Homing in, or to let Homing act again, where a place of it in a
 * space they can open needs permissions the system no longer grants, such as a calendar. Null for
 * nothing.
 */
export function needsOf(connectors: Connectors, connection: Pick<Connection, 'provider' | 'scopes' | 'status'> & { places: Pick<PlaceOfConnection, 'kind'>[] }): 'sign in' | 'acting' | null {
  if (connection.status === 'needs attention') return 'sign in';
  const connector = connectors.get(connection.provider);
  const lost = connection.places.some((place) => !(kindOf(connector, place.kind)?.needs ?? []).every((scope) => connection.scopes.includes(scope)));
  return lost ? 'acting' : null;
}

/**
 * The person's own connections to a system they name by its address, such as a service's MCP
 * server: each with its address, which is its tenant, its account, empty for their first there, and
 * their name for it.
 */
export async function addressedConnections(s: Session, provider: string): Promise<{ id: string; tenant: string; account: string; name: string | null }[]> {
  const person = personOf(s.principal);
  if (!person) return [];
  return [...await s.tx<{ id: string; tenant: string; account: string; name: string | null }[]>`
    select id, tenant, account, name from connections
    where person_id = ${person}::uuid and provider = ${provider} and revoked_at is null
    order by connected_at, id
  `];
}

/**
 * The account's own places, such as its mailbox, by what the system granted it, which Homing adds
 * wherever it's used: for a system the person names by its address, by their name for it.
 */
export function ownPlaces(connector: Connector, connection: { tenant: string; account: string; scopes: string[]; name: string | null }): { kind: string; resource: string; name: string | null }[] {
  return connector.auth.own(connection).map((place) => ({ ...place, name: connector.auth.addressed ? connection.name : null }));
}

/**
 * Uses one of the person's own connections in each of these spaces: adds the account's own places
 * there, on their private side, as only they do in Homing itself. add_place alone decides whether
 * they can open each space, and refuses the whole change for one they can't, as for one that doesn't
 * exist. None, when the connection isn't theirs, or chosen, when its places are ones they choose,
 * such as repositories, or its system isn't one this Homing reaches any more.
 */
export async function useIn(s: Session, connectors: Connectors, connectionId: string, spaces: string[]): Promise<'used' | 'chosen' | 'none'> {
  const person = personOf(s.principal);
  if (!person) return 'none';
  const [connection] = await s.tx<{ provider: string; tenant: string; account: string; scopes: string[]; name: string | null }[]>`
    select provider, tenant, account, scopes, name from connections where id = ${connectionId}::uuid and person_id = ${person}::uuid and revoked_at is null
  `;
  if (!connection) return 'none';
  const connector = connectors.get(connection.provider);
  const own = connector ? ownPlaces(connector, connection) : [];
  if (own.length === 0) return 'chosen';
  for (const space of spaces) {
    for (const place of own) await s.tx`select add_place(${space}::uuid, ${connectionId}::uuid, ${place.kind}, ${place.resource}, ${place.name})`;
  }
  return 'used';
}

/** Stops using one of the person's own connections in a space they can open: removes all its places there. Whether there were any. */
export async function removeFrom(s: Session, connectionId: string, spaceId: string): Promise<boolean> {
  const person = personOf(s.principal);
  if (!person) return false;
  const places = await s.tx<{ id: string }[]>`
    select p.id from places p join connections c on c.id = p.connection_id
    where p.connection_id = ${connectionId}::uuid and p.space_id = ${spaceId}::uuid and p.private_to = ${person}::uuid and c.person_id = ${person}::uuid
      and p.removed_at is null and c.revoked_at is null and p.space_id in (${accessibleSpaces(s)})
  `;
  for (const place of places) await removePlace(s, place.id);
  return places.length > 0;
}

/**
 * Renames one of the person's own connections, and its places in every space, as only they do in
 * Homing itself: taken, when another of theirs at the same system and directory, such as another
 * account at the same MCP server, has that name.
 */
export async function renameConnection(s: Session, connectionId: string, name: string): Promise<'renamed' | 'taken'> {
  try {
    // In a savepoint, so a name that's taken leaves the rest of the transaction usable.
    await s.tx.savepoint((sp) => sp`select rename_connection(${connectionId}::uuid, ${name})`);
    return 'renamed';
  } catch (error) {
    if (error instanceof postgres.PostgresError && error.code === '23505') return 'taken';
    throw error;
  }
}

/**
 * The name for a new connection to a server the person has others at: the one they gave, or with the
 * next number after it that none of the others has, such as Linear 2.
 */
export function nameBeside(name: string, others: (string | null)[]): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name} ${n}`;
    if (!others.includes(candidate)) return candidate;
  }
}

/** Stops using a place in its space. The account stays connected. Whether there was one of the person's to remove. */
export async function removePlace(s: Session, placeId: string): Promise<boolean> {
  const [{ removed }] = await s.tx<{ removed: boolean }[]>`select remove_place(${placeId}::uuid) as removed`;
  return removed;
}

/** Disconnects the person's account: its sign-in is deleted, and everything relying on it stops at once, in every space. */
export async function revokeConnection(s: Session, connectionId: string): Promise<boolean> {
  const [{ revoked }] = await s.tx<{ revoked: boolean }[]>`select revoke_connection(${connectionId}::uuid) as revoked`;
  return revoked;
}

/** Where a sealed credential is kept, which it's bound to: its connection, and which token it is. */
const sealedFor = (connectionId: string, token: 'access' | 'refresh') => `connection ${connectionId} ${token} token`;

/** Seals an account's tokens and keeps them with its connection. */
async function keepTokens(s: Session, vault: Vault, connectionId: string, tokens: Tokens): Promise<void> {
  await s.tx`
    select keep_credentials(
      ${connectionId}::uuid,
      ${vault.seal(tokens.refresh, sealedFor(connectionId, 'refresh'))},
      ${vault.seal(tokens.access, sealedFor(connectionId, 'access'))},
      ${tokens.expiresAt}
    )
  `;
}

/** A connection Homing can't use now: revoked or not the person's, or waiting for them to sign in again. */
export class ConnectionUnusable extends Error {
  override name = 'ConnectionUnusable';
  readonly reason: 'gone' | 'needs attention' | 'not set up';
  constructor(reason: ConnectionUnusable['reason']) {
    super(
      reason === 'gone'
        ? 'There’s no such connection.'
        : reason === 'needs attention'
          ? 'The account needs its owner to sign in again before Homing can use it.'
          : 'This Homing isn’t set up to connect to that system any more.',
    );
    this.reason = reason;
  }
}

/** What using a connection needs from the server. */
export interface Broker {
  sql: Sql;
  vault: Vault;
  connectors: Connectors;
  /**
   * How long a person waits, in milliseconds, before Homing asks one of their services, by its
   * connection, once more for them, or 0 when it asks now, which counts it. Without it, Homing doesn't count.
   */
  asks?: (connection: string) => number;
}

/** One use of a connection, through one of the person's places, recorded as it's made (spec §8). */
export interface Use {
  place: string;
  space: string;
  /**
   * What Homing did there: searched it, read something in it, listed it in order, did an action of
   * its kind's, by the action's name, such as mail.move, sent a draft its owner approved, or
   * discarded one whose send won't go.
   */
  operation: 'search' | 'read' | 'list' | 'send' | 'discard' | `${string}.${string}`;
  /** The assistant it's for, such as Claude. */
  agent?: string;
}

/** The system didn't answer in time, or Homing stopped waiting for it. Trying again later may work. */
export class Unanswered extends Error {
  override name = 'Unanswered';
  constructor() {
    super('The system didn’t answer in time.');
  }
}

type Outcome = { token: string } | { unusable: ConnectionUnusable['reason'] };

/**
 * A current access token for the person's own connection, for Homing's own use on their behalf.
 * It never goes to a model. It runs as the person, never as their assistant, which the database
 * refuses. A use, such as searching their mail, is recorded before the token is handed out, so
 * none goes unrecorded.
 *
 * A stored token with two minutes left is used as it is, from one short transaction. Otherwise
 * Homing refreshes it, and never inside a transaction: the system may take a while, and nothing
 * else should wait on that. Callers in this process that need the same connection meanwhile share
 * one refresh, which finishes even after they stopped waiting, so the next use finds its tokens. The new tokens are kept only
 * while the sign-in is still the one that was refreshed, so a refresh that finished meanwhile, a
 * new sign-in or revoking wins. When the system refuses the refresh, because consent was revoked or
 * the sign-in expired, or the sealed tokens don't open, the connection needs attention, which the
 * person sees, and it isn't tried again until they sign in again. Renewing skips the stored token,
 * for one the system refused before it expired.
 */
export async function accessToken(
  broker: Broker,
  person: string,
  connectionId: string,
  use?: Use,
  { renew = false, signal }: { renew?: boolean; signal?: AbortSignal } = {},
): Promise<string> {
  const held = await withPrincipal(broker.sql, { person }, async (s): Promise<Outcome | { refresh: Uint8Array; provider: string; tenant: string; scopes: string[] }> => {
    // Its connector and what it granted only from a connection of theirs, which credentials_of hands out nothing for otherwise.
    const [held] = await s.tx<{ status: Connection['status']; refreshToken: Uint8Array; accessToken: Uint8Array | null; accessExpiresAt: Date | null; provider: string; tenant: string; scopes: string[] }[]>`
      select k.*, c.provider, c.tenant, c.scopes from credentials_of(${connectionId}::uuid) k join connections c on c.id = ${connectionId}::uuid
    `;
    if (!held) return { unusable: 'gone' };
    if (held.status === 'needs attention') return { unusable: 'needs attention' };
    if (!renew && held.accessToken && held.accessExpiresAt && held.accessExpiresAt.getTime() > Date.now() + 2 * 60_000) {
      try {
        const token = broker.vault.open(held.accessToken, sealedFor(connectionId, 'access'));
        await recordUse(s, connectionId, use);
        return { token };
      } catch (error) {
        // One that doesn't open is refreshed instead, and the sign-in shows whether that opens.
        if (!(error instanceof SealBroken)) throw error;
      }
    }
    return { refresh: held.refreshToken, provider: held.provider, tenant: held.tenant, scopes: held.scopes };
  });
  if ('token' in held) return held.token;
  if ('unusable' in held) throw new ConnectionUnusable(held.unusable);

  const outcome = await sharedRefresh(connectionId, () => refreshed(broker, person, connectionId, held, held.refresh), signal);
  if ('unusable' in outcome) throw new ConnectionUnusable(outcome.unusable);
  try {
    if (use) await withPrincipal(broker.sql, { person }, (s) => recordUse(s, connectionId, use));
  } catch (error) {
    // The place was removed, or the person can't open its space any more, while it refreshed.
    if (error instanceof postgres.PostgresError && error.code === '42501') throw new ConnectionUnusable('gone');
    throw error;
  }
  return outcome.token;
}

async function recordUse(s: Session, connectionId: string, use: (Use & { id?: string }) | undefined) {
  if (!use) return;
  const person = personOf(s.principal) ?? null;
  await s.tx`
    insert into connection_uses (id, connection_id, place_id, space_id, private_to, operation, agent)
    values (${use.id ?? randomUUID()}::uuid, ${connectionId}::uuid, ${use.place}::uuid, ${use.space}::uuid, ${person}::uuid, ${use.operation}, ${use.agent ?? null})
  `;
}

/** Refreshes under way in this process, one for each connection, until they settle. */
const refreshing = new Map<string, Promise<Outcome>>();

/**
 * Waits for the connection's refresh under way, or starts one. A caller whose signal fires stops
 * waiting, and the refresh carries on within the connector's own time limit, so its new tokens are
 * kept for the next use, which joins it meanwhile.
 */
function sharedRefresh(connectionId: string, start: () => Promise<Outcome>, signal?: AbortSignal): Promise<Outcome> {
  let outcome = refreshing.get(connectionId);
  if (!outcome) {
    const started: Promise<Outcome> = start().finally(() => {
      if (refreshing.get(connectionId) === started) refreshing.delete(connectionId);
    });
    // However it ends, even after everyone stopped waiting.
    started.catch(() => {});
    refreshing.set(connectionId, started);
    outcome = started;
  }
  if (!signal) return outcome;
  const settled = outcome;
  return new Promise<Outcome>((resolve, reject) => {
    const gaveUp = () => reject(new Unanswered());
    if (signal.aborted) return gaveUp();
    signal.addEventListener('abort', gaveUp, { once: true });
    settled.then(
      (result) => {
        signal.removeEventListener('abort', gaveUp);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', gaveUp);
        reject(error);
      },
    );
  });
}

/**
 * Refreshes a connection's sign-in, outside any transaction, for exactly what the system granted it,
 * and keeps the new tokens only while the sealed refresh token is still the one used. Refused, it
 * marks the connection as needing attention on the same condition, so it never blames a sign-in that
 * came after.
 */
async function refreshed(broker: Broker, person: string, connectionId: string, { provider, tenant, scopes }: { provider: string; tenant: string; scopes: string[] }, used: Uint8Array): Promise<Outcome> {
  const needsAttention = async (log: string): Promise<Outcome> => {
    let marked: boolean;
    try {
      [{ marked }] = await withPrincipal(broker.sql, { person }, (s) => s.tx<{ marked: boolean }[]>`
        select connection_needs_attention(${connectionId}::uuid, ${used}) as marked
      `);
    } catch (error) {
      // Revoked meanwhile: there's nothing left to mark.
      if (error instanceof postgres.PostgresError && error.code === '42501') return { unusable: 'gone' };
      throw error;
    }
    // Someone signed in again meanwhile, so the next use tries that.
    if (!marked) throw new Unanswered();
    console.error(log);
    return { unusable: 'needs attention' };
  };
  let kept: string;
  try {
    kept = broker.vault.open(used, sealedFor(connectionId, 'refresh'));
  } catch (error) {
    if (!(error instanceof SealBroken)) throw error;
    return needsAttention('connections: a sign-in didn’t open with HOMING_SECRET, so it needs attention');
  }
  const connector = broker.connectors.get(provider);
  if (!connector?.ready) return { unusable: 'not set up' };
  let fresh: Tokens;
  try {
    fresh = await connector.auth.refresh(kept, scopes, connector.auth.addressed ? tenant : undefined);
  } catch (error) {
    const meaning = connector.refused(error);
    if (meaning === 'sign in again') {
      return needsAttention(`connections: ${connector.vendor} refused refreshing a sign-in, so it needs attention (${messageOf(error)})`);
    }
    // Homing's own settings are wrong, which no one person can fix, so their connections stay as they are.
    if (meaning === 'homing settings') console.error(configurationProblem(connector, error));
    throw error;
  }
  try {
    await withPrincipal(broker.sql, { person }, (s) => s.tx`
      select keep_refreshed(
        ${connectionId}::uuid, ${used},
        ${broker.vault.seal(fresh.refresh, sealedFor(connectionId, 'refresh'))},
        ${broker.vault.seal(fresh.access, sealedFor(connectionId, 'access'))},
        ${fresh.expiresAt}
      )
    `);
  } catch (error) {
    // Revoked meanwhile: nothing is kept, and nothing is used.
    if (error instanceof postgres.PostgresError && error.code === '42501') return { unusable: 'gone' };
    throw error;
  }
  // Kept or not, the token the system just gave works.
  return { token: fresh.access };
}

/** Homing's time limit for one use: the signal it ends with, and when, in milliseconds since the epoch. */
export interface TimeLimit {
  signal: AbortSignal;
  ends: number;
}

/** A time limit of so many milliseconds from now. */
export function timeLimit(milliseconds: number): TimeLimit {
  return { signal: AbortSignal.timeout(milliseconds), ends: Date.now() + milliseconds };
}

/**
 * Runs fn with access to the person's own connection, within the time limit: a token, taken when
 * the connector asks for it, after the use is recorded. When the system refuses a token before it
 * expires, such as after the person withdrew their consent, one new sign-in finds out whether it
 * still works, and marks the connection as needing attention if it doesn't. What an action acted on
 * is added to its use once the system did it, and each more it acted on is a use of its own.
 */
export async function using<T>(
  broker: Broker,
  connector: Connector,
  person: string,
  place: { connection: string; resource: string; tenant?: string; neverRead?: NeverRead; scopes?: string[] },
  use: Use | undefined,
  { signal, ends }: TimeLimit,
  fn: (access: Access) => Promise<T>,
): Promise<T> {
  const recorded = use && { ...use, id: randomUUID() };
  let actedOn = false;
  const access = (renew: boolean): Access => {
    let token: Promise<string> | undefined;
    return {
      resource: place.resource,
      connection: place.connection,
      tenant: place.tenant,
      signal,
      left: () => Math.max(0, ends - Date.now()),
      neverRead: place.neverRead,
      scopes: place.scopes,
      // The renewal is part of the same use, which is already recorded.
      token: () => (token ??= accessToken(broker, person, place.connection, renew ? undefined : recorded, { renew, signal })),
      // One item to a use: each after the first is recorded as a use of its own, as acting on each alone would be.
      acted: async (item, link = null) => {
        if (!recorded) return;
        const id = actedOn ? randomUUID() : recorded.id;
        actedOn = true;
        await withPrincipal(broker.sql, { person }, async (s) => {
          if (id !== recorded.id) await recordUse(s, place.connection, { ...recorded, id });
          await s.tx`update connection_uses set item = ${item}, link = ${link} where id = ${id}::uuid and item is null`;
        });
      },
    };
  };
  try {
    return await fn(access(false));
  } catch (error) {
    if (connector.refused(error) !== 'renew') throw error;
    return fn(access(true));
  }
}

/** An error's message for the log. A connector's never holds a token. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** For whoever runs Homing, when the system refuses Homing itself, such as for a certificate it doesn't know. */
function configurationProblem(connector: Connector, error: unknown): string {
  return `connections: ${connector.vendor} refused this Homing itself (${messageOf(error)}). ${connector.settings}`;
}

/** Connecting refused before the system's page, with a message to show. */
export class ConnectRefused extends Error {
  override name = 'ConnectRefused';
}

/** An attempt to connect, between sending the person to the system's page and their coming back. */
interface Attempt {
  person: string;
  /** The sign-in session it started in, which it has to come back to. */
  session: string;
  /**
   * Where it started, which says where it lands, never anything that comes back: the space it was
   * started in, if any, and the service in Homing's list it's for, if it was chosen there.
   */
  space?: string;
  entry?: string;
  /** The system it's for, whose page it has to come back from. */
  connector: string;
  verifier: string;
  nonce: string;
  /** Signing in again for one of their connections, which the same account has to come back for. */
  again?: { connection: string; tenant: string; account: string };
  /**
   * For a system the person names by its address, such as a service: the address, the name they
   * gave it, whether it's another account where they have one, and what finding its sign-in page
   * kept, which redeeming the code holds to.
   */
  at?: string;
  name?: string;
  another?: boolean;
  kept?: string;
  /** For a system where a person registers the app, the registration it signs in with, never its secret, which is asked for again on coming back. */
  registration?: string;
  /** The permissions it asked the system for, and of them, those that let Homing act. */
  scopes: string[];
  acting: string[];
  /**
   * Whether the person asked to let Homing act with a connection that doesn't yet, so acting must
   * all come back or nothing changes. Signing in again for one that acts takes what comes back.
   */
  insists: boolean;
}

const attemptKey = (state: string) => `homing-connect:${state}`;
const attemptMinutes = 10;

/** The errors a sign-in page sends back, as OAuth (RFC 6749) and OpenID Connect define them, which Homing logs as they are. */
const signInErrors = new Set([
  'invalid_request', 'unauthorized_client', 'unsupported_response_type', 'invalid_scope', 'server_error', 'temporarily_unavailable',
  'login_required', 'account_selection_required', 'invalid_request_uri', 'invalid_request_object', 'request_not_supported', 'request_uri_not_supported', 'registration_not_supported',
]);

/** A registration as signing in reads it, for someone who may use it, its secret still sealed for its owner. */
interface Registered {
  provider: string;
  clientId: string;
  clientSecret: Uint8Array;
  tenant: string | null;
  owner: string;
}

/** A registration of the person's, or one they may use, as signing in reads it, or undefined for anything else, as for one that doesn't exist. */
async function registrationFor(s: Session, connector: Connector, id: string): Promise<Registered | undefined> {
  const [found] = await s.tx<Registered[]>`select * from registration_for_sign_in(${id}::uuid)`;
  return found?.provider === connector.id ? found : undefined;
}

/** Where a registration's secret is sealed, which it's bound to: its owner, its system and its client. */
export const registrationSealedFor = (person: string, provider: string, client: string) => `registration ${person} ${provider} ${client} secret`;

/** What starting to connect keeps for where it lands, and for a system the person names by its address, what it's for. */
export interface Starting {
  /** The space it's used in at once, if it starts in one, which the person must be able to open. */
  space?: string;
  /** The service in Homing's list it's for, if it was chosen there. */
  entry?: string;
  /** Signing in again for one of the person's connections to the system. */
  again?: string;
  /** Asking to let Homing act for them too. */
  act?: boolean;
  /** For a system the person names by its address: the address, their name for it, and whether it's another account where they have one. */
  at?: string;
  name?: string;
  another?: boolean;
  /** For a system where a person registers the app, such as Slack, the registration it signs in with, theirs or one offered to them. */
  registration?: string;
}

/**
 * Starts connecting an account, such as a Microsoft 365 mailbox: the address of the system's sign-in
 * page, for this attempt only, or undefined when the person can't open the space it starts in.
 * Signing in again for one of their connections suggests the account, and for any other connection
 * is a sign-in like any other, tied to nothing of anyone's. It asks for what connecting asks for, and
 * for what lets Homing act too when the person asks for that, or signs in again for a connection
 * that has it, so signing in again keeps it wherever the system still grants it. For a system the
 * person names by its address, such as a service, they give the address and their name for it, and
 * signing in again keeps both; finding its sign-in page asks the system, which may refuse with a
 * reason to show them. For one where a person registers the app, such as Slack, it signs in with the
 * registration they chose, or, signing in again, their own for the connection's workspace, or else one
 * offered to them there; without one, it says to set the system up for that workspace again.
 */
export async function startConnecting(app: App, who: { person: string; session: string }, connector: Connector, starting: Starting = {}): Promise<URL | undefined> {
  const { space, again, act = false } = starting;
  const byPerson = connector.auth.byPerson;
  const found = await withPrincipal(app.sql, { person: who.person }, async (s) => {
    if (space && !(await spaceView(s, space))) return undefined;
    const [connection] = again
      ? await s.tx<{ id: string; tenant: string; account: string; address: string; name: string | null; scopes: string[] }[]>`
          select id, tenant, account, address, name, scopes from connections
          where id = ${again}::uuid and person_id = ${who.person}::uuid and provider = ${connector.id} and revoked_at is null
        `
      : [];
    if (!byPerson) return { again: connection };
    // Signing in again uses their own registration for the connection's workspace, or else one offered to them, listed after theirs.
    const chosen = connection
      ? (await s.tx<{ id: string; tenant: string | null }[]>`select id, tenant from registrations_usable(${connector.id})`).find((one) => one.tenant === connection.tenant)?.id
      : starting.registration;
    return { again: connection, registered: chosen ? await registrationFor(s, connector, chosen) : undefined, registration: chosen };
  });
  if (!found) return undefined;
  if (!connector.ready) throw new ConnectRefused(`${connector.name} isn’t set up on this Homing.`);
  if (byPerson && !found.registered) {
    throw new ConnectRefused(found.again
      ? `There’s no ${connector.name} app of yours for ${found.again.address} any more. Set up ${connector.name} for the ${byPerson.tenant.one} again, under Add a connection.`
      : `Choose an app, or set up ${connector.name} for a ${byPerson.tenant.one}.`);
  }
  const addressed = connector.auth.addressed
    ? found.again ? { at: found.again.tenant, name: found.again.name ?? undefined } : { at: starting.at, name: starting.name, another: starting.another }
    : {};
  if (connector.auth.addressed && (!addressed.at || !addressed.name)) throw new ConnectRefused('Give the server’s address and a name for it.');
  const acting = act || connector.acting?.some((scope) => found.again?.scopes.includes(scope)) ? (connector.acting ?? []) : [];
  const scopes = [...new Set([...connector.auth.scopes, ...acting])];
  const insists = act && acting.length > 0 && !acting.every((scope) => found.again?.scopes.includes(scope));

  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const nonce = randomBytes(24).toString('base64url');
  const attempt: Attempt = {
    person: who.person,
    session: who.session,
    ...(space && { space }),
    ...(starting.entry && { entry: starting.entry }),
    connector: connector.id,
    verifier,
    nonce,
    again: found.again && { connection: found.again.id, tenant: found.again.tenant, account: found.again.account },
    ...addressed,
    ...('registration' in found && { registration: found.registration }),
    scopes,
    acting,
    insists,
  };
  let page: URL;
  try {
    const signIn = await connector.auth.signIn({
      redirectUri: callbackAddress(app, connector),
      state,
      challenge: createHash('sha256').update(verifier).digest('base64url'),
      nonce,
      loginHint: connector.auth.addressed ? undefined : found.again?.address,
      scopes,
      at: addressed.at,
      ...(connector.auth.addressed && { askAgain: () => app.serviceLimit(who.person) }),
      ...('registered' in found && found.registered && { client: { id: found.registered.clientId, tenant: found.registered.tenant } }),
    });
    page = signIn instanceof URL ? signIn : signIn.page;
    if (!(signIn instanceof URL)) attempt.kept = signIn.kept;
  } catch (error) {
    const why = connector.auth.why?.(error);
    if (why === undefined) throw error;
    if (connector.refused(error) !== 'try later') console.error(`connections: ${connector.vendor} can’t be connected (${messageOf(error)})`);
    throw new ConnectRefused(why);
  }
  await keep(app, attemptKey(state), attempt, attemptMinutes);
  return page;
}

/** Where the system sends the person back to this Homing, as its app registration has it. */
const callbackAddress = (app: App, connector: Connector) => new URL(connector.auth.callback, app.url).toString();

/** Keeps an attempt, or a trip, under its key for so many minutes. Those nobody came back from go once they've expired. */
async function keep(app: App, key: string, value: Attempt | Trip, minutes: number): Promise<void> {
  await app.authPool.query(`delete from verification where (identifier like 'homing-connect:%' or identifier like 'homing-more:%') and "expiresAt" < now()`);
  await app.authPool.query(`insert into verification (identifier, value, "expiresAt") values ($1, $2, now() + make_interval(mins => $3))`, [key, JSON.stringify(value), minutes]);
}

/** The attempt, or trip, a state names, used up in the same statement that finds it, so coming back works once. */
async function take<T extends Attempt | Trip>(app: App, key: (state: string) => string, state: string): Promise<T | undefined> {
  if (!state || state.length > 200) return undefined;
  const { rows } = await app.authPool.query<{ value: string; current: boolean }>(
    `delete from verification where identifier = $1 returning value, "expiresAt" > now() as current`,
    [key(state)],
  );
  return rows[0]?.current ? (JSON.parse(rows[0].value) as T) : undefined;
}

/** An address in the app, with what happened and what to open, for the page to say and show. */
const withQuery = (path: string, query: Record<string, string | undefined>) => {
  const search = new URLSearchParams(Object.entries(query).filter((pair): pair is [string, string] => pair[1] !== undefined)).toString();
  return search ? `${path}?${search}` : path;
};

/**
 * Where an attempt lands, by where it started, never by anything the system sent: once connected, on
 * the connection's page when its places are chosen there, such as repositories, with the space it
 * started in to choose them for, or when it signed in again, on the space's Connections when it
 * started in one, and otherwise on where the person chooses the spaces it's used in. When nothing was
 * connected, on the connection's page for signing in again, and otherwise where it started, the
 * service in Homing's list or the address, in the space it started in.
 */
function landing(attempt: Attempt, outcome: string, connected?: { id: string; chosen: boolean }): string {
  const said = { connection: outcome };
  if (connected) {
    if (connected.chosen) return withQuery(`/connections/${connected.id}`, { ...said, choose: attempt.space });
    if (attempt.again) return withQuery(`/connections/${connected.id}`, said);
    if (attempt.space) return withQuery(`/spaces/${attempt.space}/connections`, said);
    return `/connections/${connected.id}/where`;
  }
  if (attempt.again) return withQuery(`/connections/${attempt.again.connection}`, said);
  return withQuery(`/connections/add/${attempt.entry ?? 'address'}`, { ...said, space: attempt.space });
}

/**
 * Where the system sends the person back, such as Microsoft. The attempt must be one this person
 * started, in this sign-in session, for this system, in the last ten minutes, and is used up. Then
 * Homing redeems the code with the attempt's PKCE verifier, and the connector checks what it must,
 * such as the ID token, and says who the account is. Of what the system granted, the connection
 * keeps what the attempt asked for and what it held already, since a system such as Microsoft gives
 * every permission the account ever allowed, and acting only whole: granted less of it, signing in
 * again keeps reading, and letting Homing act for a connection that doesn't yet changes nothing.
 * Otherwise Homing keeps the connection and its sealed sign-in in one transaction, with its own
 * places, such as its mailbox, in the attempt's space when it started in one, and a place of a kind
 * the connection didn't reach yet, such as the calendar once acting is allowed, in every space where
 * the connection is used. For a system the person named by its address, such as a service, the
 * connection is the one the attempt stands for: the one signed in to again, or else, by that address,
 * their first there, or another account beside those they have, by their name for it, which its
 * places take too. The person lands where the attempt says, with what happened; nothing the system
 * said goes into the address.
 */
export async function finishConnecting(app: App, connector: Connector, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const go = (to: string) => {
    res.writeHead(302, { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
  };
  if (req.method !== 'GET' || !connector.ready) {
    res.writeHead(404).end();
    return;
  }
  const query = new URL(req.url ?? '/', app.url).searchParams;
  const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  const attempt = await take<Attempt>(app, attemptKey, query.get('state') ?? '');
  // A state that isn't this person's, from this session and for this system, says nothing about where it came from.
  if (!session || !attempt || attempt.connector !== connector.id || attempt.session !== session.session.id || attempt.person !== session.user.id) {
    return go('/connections?connection=expired');
  }
  const back = (outcome: string, connected?: { id: string; chosen: boolean }) => go(landing(attempt, outcome, connected));

  const error = query.get('error');
  if (error) {
    // The person said no on the system's page, or their organization hasn't allowed Homing, or not to act.
    const declined = ['access_denied', 'consent_required', 'interaction_required'].includes(error);
    // Its code, so whoever runs Homing sees a mistake in setting it up, such as redirect_uri_mismatch. From a system at an address
    // someone else chose, only a code OAuth and OpenID Connect define, never other words the system put there.
    const said = connector.auth.addressed ? (signInErrors.has(error) ? error : 'other') : error.replace(/[^\w.-]/g, '').slice(0, 60);
    // One the connector has words for, such as an app made in another workspace than the account's.
    const notice = connector.auth.addressed ? undefined : connector.auth.notice?.(said);
    if (!declined) console.error(`connections: ${connector.vendor} didn’t sign in (${said})`);
    return back(notice ?? (!declined ? 'failed' : attempt.insists ? 'not-allowed' : 'declined'));
  }
  const code = query.get('code');
  if (!code) return back('failed');
  // For a system where a person registers the app, the registration the attempt signs in with, asked for again, as its owner
  // keeps it now: forgotten, or no longer offered to the person, meanwhile, it connects nothing. Its secret is opened here, for redeeming the code alone.
  let client: Client | undefined;
  if (connector.auth.byPerson) {
    const registered = attempt.registration && (await withPrincipal(app.sql, { person: attempt.person }, (s) => registrationFor(s, connector, attempt.registration!)));
    if (!registered) return back('expired');
    try {
      client = { id: registered.clientId, secret: app.vault.open(registered.clientSecret, registrationSealedFor(registered.owner, connector.id, registered.clientId)), tenant: registered.tenant };
    } catch (error) {
      if (!(error instanceof SealBroken)) throw error;
      console.error(`connections: a ${connector.vendor} app someone set up didn’t open with HOMING_SECRET, so it needs pasting again`);
      return back('app');
    }
  }

  try {
    // For a system the person named by its address, their connections to it.
    const others = connector.auth.addressed ? await withPrincipal(app.sql, { person: attempt.person }, (s) => addressedConnections(s, connector.id)) : [];
    const redeemed = await connector.auth.redeem({
      code, verifier: attempt.verifier, redirectUri: callbackAddress(app, connector), nonce: attempt.nonce, scopes: attempt.scopes, at: attempt.at, issuer: query.get('iss'),
      kept: attempt.kept, taken: connector.auth.addressed ? others.map((one) => one.tenant).filter((tenant) => tenant !== attempt.at) : undefined, client,
    });
    // A system that doesn't say which account signed in: the connection the attempt stands for, at the address the person gave.
    const named = connector.auth.addressed && {
      tenant: attempt.at ?? '',
      account: attempt.again?.account ?? (attempt.another ? randomBytes(12).toString('base64url') : ''),
    };
    const grant = named ? { ...redeemed, ...named } : redeemed;
    // An account in another workspace than the app's, which the system should have refused: nothing is kept, and its token is dropped.
    if (client?.tenant != null && grant.tenant !== client.tenant) {
      console.error(`connections: a ${connector.vendor} account came back from another ${connector.auth.byPerson!.tenant.one} than its app’s, so nothing was connected`);
      return back('another-workspace');
    }
    // Signing in again with another account fixes nothing, and connects nothing new either.
    if (attempt.again && (grant.tenant !== attempt.again.tenant || grant.account !== attempt.again.account)) return back('another-account');
    // Only what this attempt asked for, and what the account's connection holds already, as when it signs in again:
    // so a plain sign-in never brings acting allowed before it was disconnected, or by an organization for everyone.
    const [held] = await withPrincipal(app.sql, { person: attempt.person }, (s) => s.tx<{ scopes: string[] }[]>`
      select scopes from connections
      where person_id = ${attempt.person}::uuid and provider = ${connector.id} and tenant = ${grant.tenant} and account = ${grant.account} and revoked_at is null
    `);
    const asked = grant.scopes.filter((scope) => attempt.scopes.includes(scope) || held?.scopes.includes(scope));
    const acting = connector.acting ?? [];
    const acts = acting.length > 0 && acting.every((scope) => asked.includes(scope));
    // Asked to let Homing act, the system allowed less, such as when an organization approves apps first.
    if (attempt.insists && !acts) return back('not-allowed');
    // Acting is whole or not at all: granted less of it, as after part was withdrawn, the connection keeps reading.
    const scopes = acts ? asked : asked.filter((scope) => !acting.includes(scope));
    const account = await connector.auth.account({ ...grant, scopes });
    // A name of the person's own, which differs from those of their other connections to the same server.
    const name = named && !attempt.again
      ? nameBeside(attempt.name ?? '', others.filter((one) => sameServer(one.tenant, named.tenant) && one.account !== named.account).map((one) => one.name))
      : (attempt.name ?? account.name);
    const own = connector.auth.own({ tenant: grant.tenant, account: grant.account, scopes });
    const id = await withPrincipal(app.sql, { person: attempt.person, direct: true }, async (s) => {
      // The registration's workspace, from its first sign-in, which a later one must keep to.
      if (client && attempt.registration) {
        const [{ signedIn }] = await s.tx<{ signedIn: boolean }[]>`select registration_signed_in(${attempt.registration}::uuid, ${grant.tenant}, ${account.address}) as signed_in`;
        if (!signedIn) return undefined;
      }
      const [{ id }] = await s.tx<{ id: string }[]>`
        select connect_account(${connector.id}, ${grant.tenant}, ${grant.account}, ${account.address}, ${name}, ${s.tx.array(scopes)}::text[]) as id
      `;
      // Where the connection is used, in spaces the person can open, and the kinds it reaches already.
      const used = await s.tx<{ spaceId: string; kind: string }[]>`
        select distinct space_id, kind from places
        where connection_id = ${id}::uuid and private_to = ${attempt.person}::uuid and removed_at is null and space_id in (${accessibleSpaces(s)})
      `;
      const reached = new Set(used.map((place) => place.kind));
      const elsewhere = [...new Set(used.map((place) => place.spaceId))].filter((space) => space !== attempt.space);
      for (const place of ownPlaces(connector, { tenant: grant.tenant, account: grant.account, scopes, name })) {
        for (const space of [...(attempt.space ? [attempt.space] : []), ...(reached.has(place.kind) ? [] : elsewhere)]) {
          await s.tx`select add_place(${space}::uuid, ${id}::uuid, ${place.kind}, ${place.resource}, ${place.name})`;
        }
      }
      await keepTokens(s, app.vault, id, grant.tokens);
      return id;
    });
    if (!id) return back('another-workspace');
    const connected = { id, chosen: own.length === 0 };
    // An account that reaches none of the places a person chooses there yet goes on to where they let Homing reach some, and comes back here.
    const kind = Object.entries(connector.kinds).find(([, one]) => one.discover && one.more)?.[0];
    if (account.reachesNone && kind) {
      let page: URL;
      try {
        page = await startTrip(app, { person: attempt.person, session: attempt.session, connection: id, space: attempt.space }, connector, kind, true);
      } catch (error) {
        // It's connected all the same, and the list's own link goes there.
        console.error(`connections: couldn’t send someone on to let Homing reach ${connector.kinds[kind].words.places} (${messageOf(error)})`);
        return back('connected', connected);
      }
      return go(page.toString());
    }
    return back('connected', connected);
  } catch (error) {
    const meaning = connector.refused(error);
    if (meaning === 'try later') return back('unreachable');
    // The app a person set up, which is theirs to fix, never this Homing's settings.
    if (meaning === 'homing settings' && client) {
      console.error(`connections: ${connector.vendor} didn’t accept an app someone set up (${messageOf(error)})`);
      return back('app');
    }
    if (meaning) {
      console.error(meaning === 'homing settings' ? configurationProblem(connector, error) : `connections: connecting a ${connector.vendor} account failed (${messageOf(error)})`);
      return back(connector.auth.notice?.(error) ?? 'failed');
    }
    // The space can't be opened any more.
    if (error instanceof postgres.PostgresError && error.code === '42501') return back('failed');
    throw error;
  }
}

/**
 * A trip to the system's own page to let Homing reach more of a kind of place the person chooses,
 * such as installing GitHub's app on more repositories, between sending them there and their coming
 * back. Like an attempt, it comes back to the sign-in session it started in. It carries no code and
 * connects nothing: coming back only says where to land, on the connection's page, with the space to
 * choose them for, if any.
 */
interface Trip {
  person: string;
  session: string;
  connection: string;
  space?: string;
  connector: string;
  kind: string;
  /** Whether it goes on from connecting an account that reached none, so coming back finishes connecting. */
  connecting: boolean;
}

const tripKey = (state: string) => `homing-more:${state}`;
/** Choosing repositories, or asking an organization's owners, can take a while. */
const tripMinutes = 30;

/** Keeps a trip for this person and session, for a connection of theirs, and gives the system's page for it. */
async function startTrip(app: App, who: Pick<Trip, 'person' | 'session' | 'connection' | 'space'>, connector: Connector, kind: string, connecting: boolean): Promise<URL> {
  const state = randomBytes(24).toString('base64url');
  const trip: Trip = {
    person: who.person,
    session: who.session,
    connection: who.connection,
    ...(who.space && { space: who.space }),
    connector: connector.id,
    kind,
    connecting,
  };
  await keep(app, tripKey(state), trip, tripMinutes);
  return kindOf(connector, kind)!.more!.page(state);
}

const uuidOnly = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Starts letting Homing reach more of a kind of place, such as installing GitHub's app on more
 * repositories, from a connection's page, for one of the person's connections to the system, and a
 * space to choose them for if they name one: sends the person to the system's page, for this trip
 * only. Someone signed out, no connection or one that isn't theirs, a space they can't open or a kind
 * without such a page lands on Homing's start. The trip connects nothing, so a link to it from
 * anywhere does no more than open the system's page.
 */
export async function goMore(app: App, connector: Connector, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const go = (to: string) => {
    res.writeHead(302, { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
  };
  if (req.method !== 'GET' || !connector.ready) {
    res.writeHead(404).end();
    return;
  }
  const query = new URL(req.url ?? '/', app.url).searchParams;
  const [connection, space, kind] = [query.get('connection'), query.get('space'), query.get('kind') ?? ''];
  const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session || !connection || !uuidOnly.test(connection) || (space !== null && !uuidOnly.test(space)) || !kindOf(connector, kind)?.more) return go('/');
  const who = { person: session.user.id, session: session.session.id, connection: connection.toLowerCase(), space: space?.toLowerCase() };
  const allowed = await withPrincipal(app.sql, { person: who.person }, async (s) => {
    if (who.space && !(await spaceView(s, who.space))) return false;
    const [theirs] = await s.tx`select from connections where id = ${who.connection}::uuid and person_id = ${who.person}::uuid and provider = ${connector.id} and revoked_at is null`;
    return Boolean(theirs);
  });
  if (!allowed) return go('/');
  return go((await startTrip(app, who, connector, kind, false)).toString());
}

/**
 * Where the system sends the person back after its page, such as GitHub's Setup URL. The trip must
 * be one this person started, in this sign-in session, for this system, in the last half hour, and is
 * used up; otherwise they land on Homing's start, as when they installed the app from GitHub itself.
 * They land on the connection's page, where the places to choose open by themselves: just connected, more of them, or a request that waits for
 * someone else to approve it. Nothing the system sent goes into the address, and nothing it sent is
 * trusted: what the account reaches is asked of the system when the list opens.
 */
export async function finishMore(app: App, connector: Connector, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const go = (to: string) => {
    res.writeHead(302, { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
  };
  if (req.method !== 'GET' || !connector.ready) {
    res.writeHead(404).end();
    return;
  }
  const query = new URL(req.url ?? '/', app.url).searchParams;
  const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  const trip = await take<Trip>(app, tripKey, query.get('state') ?? '');
  const more = trip && kindOf(connector, trip.kind)?.more;
  if (!session || !trip || !more || trip.connector !== connector.id || trip.session !== session.session.id || trip.person !== session.user.id) return go('/');
  const outcome = more.requested(query) ? 'requested' : trip.connecting ? 'connected' : 'more';
  return go(withQuery(`/connections/${trip.connection}`, { connection: outcome, choose: trip.space }));
}
