// Connections and places (spec §7, guarantee 5). A person connects an
// account where it belongs, from inside a space: Homing sends them to sign
// in on the system's own page, and the space gets a place on their private
// side, such as their mailbox, or one they choose of those the account
// reaches. The account's sign-in is sealed with the vault and kept apart,
// where only its owner's own use reaches it, never their assistant's.
// Revoking an account stops it everywhere at once; removing a place stops it
// in one space. What's particular to each system is its connector's
// (connectors.ts); this is the same for all of them.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fromNodeHeaders } from 'better-auth/node';
import postgres from 'postgres';
import type { Access, Client, Connector, Connectors, NeverRead, PlaceKind, Tokens } from './connectors.ts';
import { personOf, withPrincipal, type Session, type Sql } from './db.ts';
import { accessibleSpaces, spaceView } from './spaces.ts';
import { SealBroken, type Vault } from './vault.ts';
import type { App } from './web.ts';

/** A connection, as its owner sees it. Never with its credentials. */
export interface Connection {
  id: string;
  /** The system's connector, such as microsoft. */
  provider: string;
  /** The account's address and name, as the system gives them. */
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
  address: string;
  name: string | null;
  scopes: string[];
  status: Connection['status'];
  connectedAt: Date;
  refreshedAt: Date;
}

function connectionOf(row: ConnectionRow): Connection {
  const { connectionId, provider, address, name, scopes, status, connectedAt, refreshedAt } = row;
  return { id: connectionId, provider, address, name, scopes, status, connectedAt, refreshedAt };
}

/** What Homing may do with a connection, by what the system allowed it, as its connector words it: "read mail". */
export function abilitiesOf(connectors: Connectors, connection: Pick<Connection, 'provider' | 'scopes'>): string[] {
  const abilities = connectors.get(connection.provider)?.abilities ?? {};
  return connection.scopes.flatMap((scope) => (Object.hasOwn(abilities, scope) ? [abilities[scope]] : []));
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
    select p.id, p.kind, p.resource, p.name as place_name, p.added_at, c.id as connection_id, c.provider, c.address, c.name, c.scopes, c.status, c.connected_at, c.refreshed_at,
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

/** The person's accounts, each with the spaces it's used in that they can open. */
export async function connectionsOf(s: Session): Promise<(Connection & { places: { id: string; spaceId: string }[] })[]> {
  const person = personOf(s.principal);
  if (!person) return [];
  const connections = await s.tx<ConnectionRow[]>`
    select c.id as connection_id, c.provider, c.address, c.name, c.scopes, c.status, c.connected_at, c.refreshed_at
    from connections c
    where c.person_id = ${person}::uuid and c.revoked_at is null
    order by c.connected_at, c.id
  `;
  if (connections.length === 0) return [];
  const places = await s.tx<{ id: string; connectionId: string; spaceId: string }[]>`
    select p.id, p.connection_id, p.space_id from places p
    where p.private_to = ${person}::uuid and p.removed_at is null
      and p.connection_id in ${s.tx(connections.map((row) => row.connectionId))}
    order by p.added_at, p.id
  `;
  return connections.map((row) => ({
    ...connectionOf(row),
    places: places.filter((place) => place.connectionId === row.connectionId).map(({ id, spaceId }) => ({ id, spaceId })),
  }));
}

/**
 * The person's own connections to a system they name by its address, such as a service's MCP
 * server: each with its address, which is its tenant, and their name for it.
 */
export async function addressedConnections(s: Session, provider: string): Promise<{ id: string; tenant: string; name: string | null }[]> {
  const person = personOf(s.principal);
  if (!person) return [];
  return [...await s.tx<{ id: string; tenant: string; name: string | null }[]>`
    select id, tenant, name from connections
    where person_id = ${person}::uuid and provider = ${provider} and revoked_at is null
    order by connected_at, id
  `];
}

/** Stops using a place in its space. The account stays connected. Whether there was one of the person's to remove. */
export async function removePlace(s: Session, placeId: string): Promise<boolean> {
  const [{ removed }] = await s.tx<{ removed: boolean }[]>`select remove_place(${placeId}::uuid) as removed`;
  return removed;
}

/** Revokes the person's account: its sign-in is deleted, and everything relying on it stops at once. */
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
   * How long a person waits, in milliseconds, before Homing asks one of their services once more for
   * them, or 0 when it asks now, which counts it. Without it, Homing doesn't count.
   */
  asks?: (person: string) => number;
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

/**
 * Runs fn with access to the person's own connection: a token, taken when the connector asks for
 * it, after the use is recorded. When the system refuses a token before it expires, such as after
 * the person withdrew their consent, one new sign-in finds out whether it still works, and marks
 * the connection as needing attention if it doesn't. What an action acted on is added to its use
 * once the system did it.
 */
export async function using<T>(
  broker: Broker,
  connector: Connector,
  person: string,
  place: { connection: string; resource: string; neverRead?: NeverRead },
  use: Use | undefined,
  signal: AbortSignal,
  fn: (access: Access) => Promise<T>,
): Promise<T> {
  const recorded = use && { ...use, id: randomUUID() };
  const access = (renew: boolean): Access => {
    let token: Promise<string> | undefined;
    return {
      resource: place.resource,
      connection: place.connection,
      signal,
      neverRead: place.neverRead,
      // The renewal is part of the same use, which is already recorded.
      token: () => (token ??= accessToken(broker, person, place.connection, renew ? undefined : recorded, { renew, signal })),
      acted: async (item, link = null) => {
        if (!recorded) return;
        await withPrincipal(broker.sql, { person }, (s) => s.tx`update connection_uses set item = ${item}, link = ${link} where id = ${recorded.id}::uuid and item is null`);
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
  space: string;
  /** The system it's for, whose page it has to come back from. */
  connector: string;
  verifier: string;
  nonce: string;
  /** Signing in again for one of their connections, which the same account has to come back for. */
  again?: { connection: string; tenant: string; account: string };
  /**
   * For a system the person names by its address, such as a service: the address, the name they
   * gave it, and what finding its sign-in page kept, which redeeming the code holds to.
   */
  at?: string;
  name?: string;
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

/** A registration as signing in reads it, for its owner alone, its secret still sealed. */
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

/**
 * Starts connecting an account in a space, such as a Microsoft 365 mailbox: the address of the
 * system's sign-in page, for this attempt only, or undefined when the person can't open the space.
 * Signing in again for a connection of theirs suggests its account. It asks for what connecting
 * asks for, and for what lets Homing act too when the person asks for that, or signs in again for a
 * connection that has it, so signing in again keeps it wherever the system still grants it. For a
 * system the person names by its address, such as a service, they give the address and their name
 * for it, and signing in again keeps both; finding its sign-in page asks the system, which may refuse
 * with a reason to show them. For one where a person registers the app, such as Slack, it signs in
 * with the registration they chose, or, signing in again, their own for the connection's workspace;
 * without one, it says to set the system up for that workspace again.
 */
export async function startConnecting(
  app: App,
  who: { person: string; session: string },
  spaceId: string,
  connector: Connector,
  { again, act = false, at, name, registration }: { again?: string; act?: boolean; at?: string; name?: string; registration?: string } = {},
): Promise<URL | undefined> {
  const byPerson = connector.auth.byPerson;
  const found = await withPrincipal(app.sql, { person: who.person }, async (s) => {
    if (!(await spaceView(s, spaceId))) return undefined;
    const [connection] = again
      ? await s.tx<{ id: string; tenant: string; account: string; address: string; name: string | null; scopes: string[] }[]>`
          select id, tenant, account, address, name, scopes from connections
          where id = ${again}::uuid and person_id = ${who.person}::uuid and provider = ${connector.id} and revoked_at is null
        `
      : [];
    if (!byPerson) return { again: connection };
    // Signing in again uses their own registration for the connection's workspace.
    const chosen = connection
      ? (await s.tx<{ id: string; tenant: string | null }[]>`select id, tenant from registrations_usable(${connector.id})`).find((one) => one.tenant === connection.tenant)?.id
      : registration;
    return { again: connection, registered: chosen ? await registrationFor(s, connector, chosen) : undefined, registration: chosen };
  });
  if (!found) return undefined;
  if (!connector.ready) throw new ConnectRefused(`${connector.name} isn’t set up on this Homing.`);
  if (byPerson && !found.registered) {
    throw new ConnectRefused(found.again
      ? `There’s no ${connector.name} app of yours for ${found.again.address} any more. Set up ${connector.name} for the ${byPerson.tenant.one} again, under Connect ${connector.name}.`
      : `Choose an app, or set up ${connector.name} for a ${byPerson.tenant.one}.`);
  }
  const addressed = connector.auth.addressed ? (found.again ? { at: found.again.tenant, name: found.again.name ?? undefined } : { at, name }) : {};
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
    space: spaceId,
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

/**
 * Where the system sends the person back, such as Microsoft. The attempt must be one this person
 * started, in this sign-in session, for this system, in the last ten minutes, and is used up. Then
 * Homing redeems the code with the attempt's PKCE verifier, and the connector checks what it must,
 * such as the ID token, and says who the account is and which places connecting adds, such as its
 * mailbox, once it can reach them. Of what the system granted, the connection keeps what the attempt
 * asked for and what it held already, since a system such as Microsoft gives every permission the
 * account ever allowed, and acting only whole: granted less of it, signing in again keeps reading, and
 * letting Homing act for a connection that doesn't yet changes nothing. Otherwise Homing keeps the
 * connection, its places by what it keeps, and the sealed sign-in, in one transaction: the places in
 * the attempt's space, and a place of a kind the connection didn't reach yet, such as the calendar
 * once acting is allowed, also in every other space where the connection is used. For a system the
 * person named by its address, such as a service, the connection is the one the attempt stands for,
 * by that address and the person's name for it, which its place takes too. The person lands back on
 * the space's Connections, with what happened; nothing the system said goes into the address.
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
    return go('/account?connection=expired');
  }
  const back = (outcome: string) => go(`/spaces/${attempt.space}/connections?connection=${outcome}`);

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
  // keeps it now: forgotten meanwhile, it connects nothing. Its secret is opened here, for redeeming the code alone.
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
    // For a system the person named by its address, the addresses of their other connections to it.
    const taken = connector.auth.addressed
      ? (await withPrincipal(app.sql, { person: attempt.person }, (s) => addressedConnections(s, connector.id))).map((one) => one.tenant).filter((tenant) => tenant !== attempt.at)
      : undefined;
    const redeemed = await connector.auth.redeem({
      code, verifier: attempt.verifier, redirectUri: callbackAddress(app, connector), nonce: attempt.nonce, scopes: attempt.scopes, at: attempt.at, issuer: query.get('iss'), kept: attempt.kept, taken, client,
    });
    // A system that doesn't say which account signed in: the one the person added, by its address.
    const grant = connector.auth.addressed ? { ...redeemed, tenant: attempt.at ?? '' } : redeemed;
    // An account in another workspace than the app's, which the system should have refused: nothing is kept, and its token is dropped.
    if (client?.tenant != null && grant.tenant !== client.tenant) {
      console.error(`connections: a ${connector.vendor} account came back from another ${connector.auth.byPerson!.tenant.one} than its app’s, so nothing was connected`);
      return back('another-workspace');
    }
    // Signing in again with another account fixes nothing, and connects nothing new either.
    if (attempt.again && (grant.tenant !== attempt.again.tenant || grant.account !== attempt.again.account)) return back('another-account');
    // Only what this attempt asked for, and what the account's connection holds already, as when it's connected in
    // another space: so a plain sign-in never brings acting allowed before it was revoked, or by an organization for everyone.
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
    const kept = await withPrincipal(app.sql, { person: attempt.person, direct: true }, async (s) => {
      // The registration's workspace, from its first sign-in, which a later one must keep to.
      if (client && attempt.registration) {
        const [{ signedIn }] = await s.tx<{ signedIn: boolean }[]>`select registration_signed_in(${attempt.registration}::uuid, ${grant.tenant}, ${account.address}) as signed_in`;
        if (!signedIn) return false;
      }
      const [{ id }] = await s.tx<{ id: string }[]>`
        select connect_account(
          ${attempt.space}::uuid, ${connector.id}, ${grant.tenant}, ${grant.account}, ${account.address}, ${attempt.name ?? account.name}, ${s.tx.array(scopes)}::text[]
        ) as id
      `;
      // Where the connection is used, in spaces the person can open, and the kinds it reaches already.
      const used = await s.tx<{ spaceId: string; kind: string }[]>`
        select distinct space_id, kind from places where connection_id = ${id}::uuid and removed_at is null
      `;
      const reached = new Set(used.map((place) => place.kind));
      const elsewhere = [...new Set(used.map((place) => place.spaceId))].filter((space) => space !== attempt.space);
      for (const place of account.places) {
        for (const space of [attempt.space, ...(reached.has(place.kind) ? [] : elsewhere)]) {
          await s.tx`select add_place(${space}::uuid, ${id}::uuid, ${place.kind}, ${place.resource}, ${attempt.name ?? null})`;
        }
      }
      await keepTokens(s, app.vault, id, grant.tokens);
      return true;
    });
    if (!kept) return back('another-workspace');
    // An account that reaches none of the places a person chooses there yet goes on to where they let Homing reach some, and comes back here.
    const kind = Object.entries(connector.kinds).find(([, one]) => one.discover && one.more)?.[0];
    if (account.reachesNone && kind) {
      let page: URL;
      try {
        page = await startTrip(app, attempt, connector, kind, true);
      } catch (error) {
        // It's connected all the same, and the list's own link goes there.
        console.error(`connections: couldn’t send someone on to let Homing reach ${connector.kinds[kind].words.places} (${messageOf(error)})`);
        return back('connected');
      }
      return go(page.toString());
    }
    return back('connected');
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
 * connects nothing: coming back only says where to land.
 */
interface Trip {
  person: string;
  session: string;
  space: string;
  connector: string;
  kind: string;
  /** Whether it goes on from connecting an account that reached none, so coming back finishes connecting. */
  connecting: boolean;
}

const tripKey = (state: string) => `homing-more:${state}`;
/** Choosing repositories, or asking an organization's owners, can take a while. */
const tripMinutes = 30;

/** Keeps a trip for this person, session and space, and gives the system's page for it. */
async function startTrip(app: App, who: { person: string; session: string; space: string }, connector: Connector, kind: string, connecting: boolean): Promise<URL> {
  const state = randomBytes(24).toString('base64url');
  const trip: Trip = { person: who.person, session: who.session, space: who.space, connector: connector.id, kind, connecting };
  await keep(app, tripKey(state), trip, tripMinutes);
  return kindOf(connector, kind)!.more!.page(state);
}

/**
 * Starts letting Homing reach more of a kind of place in a space, from its Connections, such as
 * installing GitHub's app on more repositories: sends the person to the system's page, for this trip
 * only. Someone signed out, or a space they can't open or a kind without such a page, lands on
 * Homing's start. The trip connects nothing, so a link to it from anywhere does no more than open the
 * system's page.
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
  const space = query.get('space') ?? '';
  const kind = query.get('kind') ?? '';
  const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(space) || !kindOf(connector, kind)?.more) return go('/');
  const who = { person: session.user.id, session: session.session.id, space: space.toLowerCase() };
  if (!(await withPrincipal(app.sql, { person: who.person }, (s) => spaceView(s, who.space)))) return go('/');
  return go((await startTrip(app, who, connector, kind, false)).toString());
}

/**
 * Where the system sends the person back after its page, such as GitHub's Setup URL. The trip must
 * be one this person started, in this sign-in session, for this system, in the last half hour, and is
 * used up; otherwise they land on Homing's start, as when they installed the app from GitHub itself.
 * They land back on the space's Connections, where the places to choose open by themselves: just
 * connected, more of them, or a request that waits for someone else to approve it. Nothing the system
 * sent goes into the address, and nothing it sent is trusted: what the account reaches is asked of
 * the system when the list opens.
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
  return go(`/spaces/${trip.space}/connections?connection=${outcome}`);
}
