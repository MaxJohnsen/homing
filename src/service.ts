// Services (spec §7): another system reached through its own MCP server, such as Linear's or
// Notion's, which a person connects from Homing's list (catalog.ts) or by the server's address, and
// signs in to on its own page. It's one connector, with one kind of place, a service, whose resource
// is the server's address. What's particular to each server is found by asking it, as the MCP
// specification's authorization says: the 401 that names its protected resource metadata (RFC 9728),
// the authorization server's metadata (RFC 8414 or OpenID Connect discovery), then the authorization
// code flow with PKCE, the resource it's for (RFC 8707) and the issuer it comes back from (RFC 9207).
// Homing introduces itself with a client metadata document at HOMING_URL/oauth/client.json, as a
// public client. A server that takes only clients registered with it, and lets Homing register itself
// (RFC 7591), gets a registration from this Homing, which everyone who connects there uses. One that
// offers neither, such as Asana's, is connected only as a client whoever runs this Homing registered
// there by hand and gave it in its settings, which everyone who connects there uses too, and otherwise
// can't be. That client's secret stays in the settings, never in the database, and a server that
// refuses it is the settings' to fix, never anyone's connection. Every request goes through the
// guarded fetch (guard.ts), the server's own and those to every address its metadata names. An MCP
// server doesn't say which account signed in, so each connection goes by the person's name for it, and
// one more to a server they have is another account there; the same server under another spelling of
// its address is never connected again. Its sign-in page, which the person is shown, its token
// endpoint and where Homing registers must all be on its authorization server's own site, so a code,
// and a secret, go only to whoever runs the site they signed in at. The authorization server a person
// signed in at is kept, with the attempt and then sealed with the tokens: a code is redeemed, and a
// refresh token used, only while the server still names that one, so a server that names another
// meanwhile gets neither, as in a mix-up. So is the client Homing signed in as there, its registration
// or the one from its settings where it has one. probe runs the same checks for the catalog
// (catalog.ts), registering nowhere and signing in nowhere.

import { createHash } from 'node:crypto';
import {
  checkResourceAllowed,
  Client,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  isInputRequiredResult,
  IssuerMismatchError,
  OAuthError,
  ProtocolError,
  refreshAuthorization,
  StreamableHTTPClientTransport,
  type AddClientAuthentication,
  type AuthorizationServerMetadata,
  type CallToolResult,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import { getDomain } from 'tldts';
import type { Access, Answer, Catalog, Connector, Grant, Tokens, Tool } from './connectors.ts';
import type { Sql } from './db.ts';
import { guardedFetch, Unguarded, type Guard } from './guard.ts';
import { SealBroken, type Vault } from './vault.ts';

/**
 * How this Homing reaches services: its own address, which servers send people back to, how the
 * guarded fetch checks addresses, where it keeps its registrations with servers, their secrets
 * sealed, and the clients its settings give for servers that take only one registered by hand.
 */
export interface ServiceSettings {
  home: () => URL;
  guard?: Guard;
  sql: Sql;
  vault: Vault;
  clients?: GivenClient[];
}

/**
 * A client whoever runs this Homing registered by hand with an authorization server that takes no
 * other, and gave Homing in its settings: the catalog entry it's for, the one server it signs people
 * in to, the issuer it's a client at, its id and secret, how it proves itself at the token endpoint,
 * and the names of the settings it came from, which the log gives when the server refuses it. It's
 * never used for another server that names the same issuer, which would get the person's token for
 * the service, signed in as an app they trust as Homing's.
 */
export interface GivenClient {
  entry: string;
  server: string;
  issuer: string;
  id: string;
  secret: string;
  method: 'client_secret_post' | 'client_secret_basic';
  settings: string[];
}

/**
 * The services whose authorization server takes only a client registered there by hand, by the
 * settings that give this Homing's: Asana's, whose MCP app is made in its developer console and
 * proves itself with its secret in the form.
 */
export const clientSettings = [
  { entry: 'asana', server: 'https://mcp.asana.com/v2/mcp', issuer: 'https://app.asana.com', id: 'ASANA_CLIENT_ID', secret: 'ASANA_CLIENT_SECRET', method: 'client_secret_post' },
] as const;

/**
 * The clients this Homing's settings give, each from its two settings, or none where neither is set.
 * One without the other stops Homing from starting, saying which.
 */
export function clientsFromEnvironment(env: Record<string, string | undefined> = process.env): GivenClient[] {
  return clientSettings.flatMap(({ entry, server, issuer, id: idSetting, secret: secretSetting, method }) => {
    const [id, secret] = [env[idSetting]?.trim(), env[secretSetting]?.trim()];
    if (!id && !secret) return [];
    if (!id || !secret) throw new Error(`${idSetting} and ${secretSetting} go together: set both, or neither. See docs/deployment.md.`);
    return [{ entry, server, issuer, id, secret, method, settings: [idSetting, secretSetting] }];
  });
}

/** Where a service's sign-in page sends the person back to, and where Homing's client metadata document is, on every Homing. */
export const serviceCallback = '/connections/service/callback';
export const clientDocumentPath = '/oauth/client.json';

/**
 * Homing as a client of other MCP servers (Client ID Metadata Document): a public client, with its
 * address as its id, that comes back to one callback, for every service.
 */
export function clientDocument(home: URL) {
  return {
    client_id: new URL(clientDocumentPath, home).toString(),
    client_name: 'Homing',
    client_uri: new URL('/', home).toString(),
    redirect_uris: [new URL(serviceCallback, home).toString()],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

/** What the person is told when Homing asked servers for them as often as it does in an hour. */
export const tooOften = 'You tried to connect a service ten times in the last hour, which is as often as Homing asks servers for you. Try again later.';

/**
 * A server's address as a person gave it, made plain: https, with no account in it, no fragment and
 * no empty query, and at most 500 characters, or undefined for one that isn't a web address at all.
 * Its path stays as given, since some servers answer only with a trailing slash and others only
 * without; sameServer finds it under either. A plain-http one stays as it is, for the guarded fetch
 * to refuse with its reason.
 */
export function serviceAddress(given: string): string | undefined {
  let url: URL;
  try {
    url = new URL(given.trim());
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined;
  url.hash = '';
  // A lone ? is no query: setting it empty drops it.
  if (!url.search) url.search = '';
  return url.href.length > 500 ? undefined : url.href;
}

/** Whether two server addresses, each as serviceAddress made it, are the same but for a trailing slash on the path. */
export function sameServer(one: string, other: string): boolean {
  const plain = (address: string) => {
    const url = new URL(address);
    url.pathname = url.pathname.replace(/(.)\/$/, '$1');
    return url.href;
  };
  return plain(one) === plain(other);
}

/** How a server's address shows to people: its host and path, without https://. */
export const shownAddress = (address: string) => {
  const url = new URL(address);
  return `${url.host}${url.pathname === '/' ? '' : url.pathname}${url.search}`;
};

/**
 * A server refused, or isn't one Homing can sign in to, by Homing's own word for why: it asks no
 * sign-in, isn't an MCP server, names a resource other than its own address, has no metadata Homing
 * can use, takes only clients registered in advance, offers no PKCE with S256, has its sign-in page
 * on Homing itself, has it, its token endpoint or where Homing registers on another site than its
 * issuer's, gives no refresh token, came back from another issuer,
 * now names another authorization server than the one the person signed in at, is one the person
 * connected already at another address, would be asked more often than Homing asks servers for the
 * person, refused a token, or refused with an OAuth error, by its code as RFC 6749 and RFC 6750
 * define them, or other. Never with anything the server wrote.
 */
export class ServiceRefused extends Error {
  override name = 'ServiceRefused';
  readonly code: string;
  constructor(code: string) {
    const plain = code.replace(/[^\w. -]/g, '').slice(0, 60);
    super(`The service refused: ${plain}`);
    this.code = plain;
  }
}

/**
 * A server refused the client this Homing's settings give for it, by the OAuth code it answered with:
 * whoever runs Homing fixes that, in the settings it names, and nobody's connection is to blame.
 */
export class ClientRefused extends Error {
  override name = 'ClientRefused';
  constructor(given: GivenClient, code: string) {
    super(`${new URL(given.issuer).host} refused the client in ${given.settings.join(' and ')} (${code})`);
  }
}

/** A server didn't answer, not in time, or not as MCP says. Trying again later may work. */
export class ServiceUnreachable extends Error {
  override name = 'ServiceUnreachable';
  constructor() {
    super('The service didn’t answer.');
  }
}

/** What a server's metadata says about signing in to it, as Homing found it. */
interface Found {
  /** The resource it names as its own, and the authorization server it trusts with it. */
  resource: string;
  issuer: string;
  metadata: AuthorizationServerMetadata;
  /** What to ask for: the scopes its challenge names, or else those the resource lists. */
  scope?: string;
}

/**
 * The authorization server a person signed in at, for the resource, kept with the attempt and then
 * with the tokens, and the client Homing signed in as there, where it's its registration or one from
 * its settings rather than its client metadata document.
 */
interface SignedInAt {
  issuer: string;
  resource: string;
  client?: string;
}

/** How Homing proves it's the client it registered as, at the token endpoint, as the server registered it. */
const authMethods = ['none', 'client_secret_post', 'client_secret_basic'] as const;
type AuthMethod = (typeof authMethods)[number];

/** Homing's registration with an authorization server, as it made it. */
interface Registration {
  client: string;
  method: AuthMethod;
  secret?: string;
  /** When its secret runs out, where it does. */
  until?: Date;
}

/** Where a registration's client secret is sealed, which it's bound to: the issuer and the client. */
const sealedFor = (issuer: string, client: string) => `service registration ${issuer} client ${client} secret`;

/** How long connecting to a server may take, from asking it to sign in to what it answers with the token. */
const connectTime = 10_000;

/** How long an attempt to sign in lasts, which a registration's secret must outlast for a sign-in to use it. */
const attemptTime = 10 * 60_000;

/** The OAuth error codes Homing logs as they are (RFC 6749 and RFC 6750). Any other is "other". */
const oauthCodes = new Set([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied',
  'unsupported_response_type', 'server_error', 'temporarily_unavailable', 'invalid_token', 'insufficient_scope',
]);

/**
 * A service as a connector: any MCP server a person connects. Its connection's tenant is the server's
 * address, its account empty for a person's first there and a random word for each after (Homing's
 * shared code tells them apart), and its one place the server, by the person's own name for it.
 * What it can do, and asking it, come through its kind.
 */
export function serviceConnector(settings: ServiceSettings): Connector {
  const fetch = guardedFetch(settings.guard);
  const document = () => new URL(clientDocumentPath, settings.home()).toString();
  // Using a service: a call may take longer than signing in, up to the call's own time.
  const using = guardedFetch({ ...settings.guard, time: Math.min(settings.guard?.time ?? callTime, callTime) });
  /** Each connection's list of tools, while it's held. */
  const held = new Map<string, { until: number; catalog: Catalog }>();
  const hold = (access: Access, catalog: Catalog, ttl: number | undefined) => {
    for (const [key, one] of held) if (one.until <= Date.now()) held.delete(key);
    held.set(`${access.connection} ${access.resource}`, { until: Date.now() + Math.max(0, Math.min(ttl ?? catalogHeld, catalogHeld)), catalog });
  };

  /** What a server's metadata says, asked anew each time, so nobody else's sign-in changes what anyone's uses. */
  const found = (server: string) => translated(() => discover(fetch, server, settings.home()));

  /**
   * What a server's metadata says now, only while it still names the authorization server the
   * person signed in at, for the same resource: otherwise neither a code nor a refresh token goes
   * anywhere, and the person signs in again, where they see where.
   */
  const stillAt = async (server: string, at: SignedInAt | undefined): Promise<Found> => {
    const now = await found(server);
    if (!at || now.issuer !== at.issuer || now.resource !== at.resource) throw new ServiceRefused('another issuer');
    return now;
  };

  /**
   * The client this Homing's settings give for a server, at the issuer it names, however either
   * address ends, and given a client's id, only that one. None for any other server, whatever issuer
   * it names.
   */
  const givenAt = (server: string, issuer: string, client?: string) =>
    settings.clients?.find((one) => sameServer(one.server, server) && sameServer(one.issuer, issuer) && (client === undefined || one.id === client));

  /** Homing's registration with an issuer as a client, or without one, its newest there, as it's kept, or none. */
  const heldAt = async (issuer: string, client?: string) => {
    const [held] = await settings.sql<{ clientId: string; authMethod: AuthMethod; clientSecret: Uint8Array | null; secretExpiresAt: Date | null; forgotten: boolean }[]>`
      select * from service_registration(${issuer}, ${client ?? null})
    `;
    return held;
  };

  /**
   * The client Homing signs in as at a server that doesn't take its client metadata document, and
   * that its settings give no client for: its newest registration with the issuer, which everyone
   * who signs in there uses. Without one, or
   * with one the server refused as unknown, or whose secret runs out within the time an attempt
   * takes, Homing registers once, which counts as asking the server once more for the person. Only
   * then does where it registers matter (registersAt).
   */
  const registered = async (metadata: AuthorizationServerMetadata, askAgain?: () => boolean): Promise<string> => {
    const { issuer } = metadata;
    const newest = await heldAt(issuer);
    if (newest && !newest.forgotten && !(newest.secretExpiresAt && newest.secretExpiresAt.getTime() < Date.now() + attemptTime)) return newest.clientId;
    const endpoint = registersAt(metadata);
    if (askAgain?.() === false) throw new ServiceRefused('too often');
    const made = await register(fetch, endpoint, metadata, settings.home());
    const secret = made.secret === undefined ? null : settings.vault.seal(made.secret, sealedFor(issuer, made.client));
    const [kept] = await settings.sql<{ clientId: string }[]>`
      select keep_service_registration(${issuer}, ${made.client}, ${made.method}, ${secret}, ${made.until ?? null}, ${newest?.clientId ?? null}) as client_id
    `;
    // Only the registration kept is said: one made at the same time as another, which won, is never used.
    if (kept.clientId === made.client) {
      const host = new URL(issuer).host;
      console.log(newest ? `connections: registered with ${host} again, since ${newest.forgotten ? 'it no longer knew Homing’s registration there' : 'Homing’s secret there runs out'}` : `connections: registered with ${host}, which takes only registered clients`);
    }
    return kept.clientId;
  };

  /**
   * How Homing proves who it is at the issuer's token endpoint (provedAs): as the client the person
   * signed in as, with the secret this Homing's settings give for it, or of that registration where
   * it has one, or as its client metadata document.
   */
  const provenAt = async (server: string, metadata: AuthorizationServerMetadata, client: string | undefined) => {
    const given = client === undefined ? undefined : givenAt(server, metadata.issuer, client);
    // A client from the settings has its secret there, and nothing in the database.
    let secret: Secret | undefined = given && { secret: given.secret, method: given.method };
    const registration = client && !given ? await heldAt(metadata.issuer, client) : undefined;
    if (registration?.clientSecret && registration.authMethod !== 'none') {
      try {
        secret = { secret: settings.vault.open(registration.clientSecret, sealedFor(metadata.issuer, registration.clientId)), method: registration.authMethod };
      } catch (error) {
        // One that doesn't open is refused by the server, which registers Homing again at the next sign-in.
        if (!(error instanceof SealBroken)) throw error;
      }
    }
    const id = client ?? document();
    return { clientInformation: { client_id: id }, addClientAuthentication: provedAs(metadata, id, secret) };
  };

  /**
   * Runs fn at the issuer's token endpoint, as the client the person signed in as there. When the
   * server refuses the client this Homing's settings give, as one it doesn't know, or, as a code is
   * redeemed, as one it doesn't allow that, the settings are wrong, which ClientRefused says, and
   * nothing is forgotten. When it answers that it doesn't know a client Homing registered as there,
   * Homing forgets that client, so the next sign-in there registers again. Connections made with
   * another of its registrations there keep theirs.
   */
  const knownAt = async <T>(server: string, issuer: string, client: string | undefined, fn: () => Promise<T>, { redeeming = false } = {}): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (!client || !(error instanceof ServiceRefused)) throw error;
      const given = givenAt(server, issuer, client);
      if (given) {
        if (error.code === 'oauth invalid_client' || (redeeming && error.code === 'oauth unauthorized_client')) throw new ClientRefused(given, error.code);
      } else if (error.code === 'oauth invalid_client') {
        const [{ forgot }] = await settings.sql<{ forgot: boolean }[]>`select forget_service_registration(${issuer}, ${client}) as forgot`;
        if (forgot) console.error(`connections: ${new URL(issuer).host} no longer knows one of Homing’s registrations there, so the next sign-in there registers again`);
      }
      throw error;
    }
  };

  return {
    id: 'service',
    name: 'MCP server',
    vendor: 'its MCP server',
    ready: true,
    // Said only when a server refuses a client from this Homing's settings, which the refusal names.
    settings: 'Check those settings, and the app they’re for at the service, whose redirect URL is HOMING_URL followed by /connections/service/callback. See docs/deployment.md.',
    // A tool by its name, and a call by its name and its arguments, as JSON in base64url: up to 2,000 characters of four bytes each.
    ids: new RegExp(`^[A-Za-z0-9_.-]{1,128}(?::[A-Za-z0-9_-]{1,${Math.ceil((argumentsMost * 4 * 4) / 3)}})?$`),
    abilities: {},
    auth: {
      callback: serviceCallback,
      scopes: [],
      addressed: true,
      given: new Set((settings.clients ?? []).map((one) => one.entry)),
      signIn: async ({ redirectUri, state, challenge, at, askAgain }) => {
        if (!at) throw new ServiceRefused('no address');
        const now = await found(at);
        const { metadata, resource, issuer, scope } = now;
        // Homing's client metadata document where the server takes it, then the client this Homing's settings give for this server,
        // and only otherwise a registration (RFC 7591), as the MCP specification orders the first and the last.
        const client = metadata.client_id_metadata_document_supported === true ? undefined : (givenAt(at, metadata.issuer)?.id ?? (await registered(metadata, askAgain)));
        const page = new URL(metadata.authorization_endpoint);
        page.search = new URLSearchParams({
          ...Object.fromEntries(page.searchParams),
          response_type: 'code',
          client_id: client ?? document(),
          redirect_uri: redirectUri,
          state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          resource,
          ...(scope && { scope }),
        }).toString();
        const signedIn: SignedInAt = { issuer, resource, ...(client && { client }) };
        return { page, kept: JSON.stringify(signedIn) };
      },
      redeem: async ({ code, verifier, redirectUri, at, issuer, kept, taken = [] }): Promise<Grant> => {
        if (!at) throw new ServiceRefused('no address');
        const held = keptAt(kept);
        const now = await stillAt(at, held);
        // None for a resource the person has under another spelling of its address, such as with a query.
        if (taken.some((address) => checkResourceAllowed({ requestedResource: address, configuredResource: now.resource }))) throw new ServiceRefused('connected already');
        const signedIn: SignedInAt = { issuer: now.issuer, resource: now.resource, ...(held?.client && { client: held.client }) };
        const proven = await provenAt(at, now.metadata, signedIn.client);
        const tokens = await knownAt(
          at,
          now.metadata.issuer,
          signedIn.client,
          () =>
            translated(() =>
              exchangeAuthorization(now.issuer, { metadata: now.metadata, ...proven, authorizationCode: code, iss: issuer ?? undefined, codeVerifier: verifier, redirectUri, resource: now.resource, fetchFn: fetch }),
            ),
          { redeeming: true },
        );
        // The server doesn't say which account signed in, so which connection it is comes from what the person started.
        return { tenant: at, account: '', username: null, scopes: [], tokens: tokensOf(tokens, signedIn) };
      },
      account: async (grant) => {
        // Speaking MCP to it with the token, in either era, shows it's the server it says.
        await translated(() => speaks(fetch, grant.tenant, grant.tokens.access));
        return { address: shownAddress(grant.tenant), name: null };
      },
      own: ({ tenant }) => [{ kind: 'service', resource: tenant }],
      refresh: async (kept, _scopes, at) => {
        if (!at) throw new ServiceRefused('no address');
        // The refresh token, the authorization server it's for, which it goes only to, and the client it was issued to.
        const held = keptAt(kept);
        const refreshToken = held?.token ?? '';
        const now = await stillAt(at, refreshToken ? held : undefined);
        const signedIn: SignedInAt = { issuer: now.issuer, resource: now.resource, ...(held?.client && { client: held.client }) };
        const proven = await provenAt(at, now.metadata, signedIn.client);
        return tokensOf(
          await knownAt(at, now.metadata.issuer, signedIn.client, () => translated(() => refreshAuthorization(now.issuer, { metadata: now.metadata, ...proven, refreshToken, resource: now.resource, fetchFn: fetch }))),
          signedIn,
        );
      },
      // A code used before, or one that expired, as when the page is opened again.
      notice: (error) => (error instanceof ServiceRefused && error.code === 'oauth invalid_grant' ? 'expired' : undefined),
      why: (error) => whyNot(error),
    },
    kinds: {
      service: {
        words: { place: 'service', places: 'services', item: 'answer', items: 'answers', anItem: 'an answer' },
        catalog: async (access, { fresh = false, asking } = {}) => {
          // The token first, even for a list held: it's only the person's own connection's, and it records the use.
          const token = await access.token();
          const kept = held.get(`${access.connection} ${access.resource}`);
          if (!fresh && kept && kept.until > Date.now()) return kept.catalog;
          asking?.();
          const { catalog, ttl } = await translated(async () => session(using, access, token, (client) => listed(client, access.signal)));
          hold(access, catalog, ttl);
          return catalog;
        },
        // Listed fresh, and run only as runs takes the tool as it's listed now, in one session.
        call: async (access, name, args, runs) => {
          const token = await access.token();
          return answered(access.signal, () =>
            session(using, access, token, async (client): Promise<Answer> => {
              const { catalog, ttl } = await listed(client, access.signal);
              hold(access, catalog, ttl);
              const tool = catalog.tools.find((one) => one.name === name);
              if (!tool) return { problem: 'not listed' };
              if (!(await runs(tool))) return { problem: 'changed' };
              let result;
              try {
                result = await client.callTool(
                  { name, arguments: args },
                  { toolDefinition: { name, inputSchema: tool.input as { type: 'object' } }, allowInputRequired: true, signal: access.signal, timeout: callTime },
                );
              } catch (error) {
                // An error the server answered the call with, such as for arguments it doesn't take, in its own words. Not -32021, its
                // refusal for a capability Homing didn't declare, which is the server asking for input.
                if (error instanceof ProtocolError && error.code !== -32021) return { refused: refusalOf(error) };
                throw error;
              }
              if (isInputRequiredResult(result)) return { problem: 'input required' };
              if (Buffer.byteLength(JSON.stringify(result)) > answerMost) return { problem: 'too large' };
              return { text: textOf(result as CallToolResult), failed: (result as CallToolResult).isError === true };
            }),
          );
        },
      },
    },
    refused: (error) => {
      if (error instanceof ServiceUnreachable) return 'try later';
      if (error instanceof Unguarded) return error.why === 'too slow' ? 'try later' : 'refused';
      if (error instanceof ClientRefused) return 'homing settings';
      if (!(error instanceof ServiceRefused)) return undefined;
      // The person withdrew Homing's access there, the sign-in ended, the server no longer takes Homing's client document or registration,
      // the connection's client is one the settings no longer give, or the server names another authorization server.
      if (['oauth invalid_grant', 'oauth invalid_client', 'oauth unauthorized_client', 'another issuer'].includes(error.code)) return 'sign in again';
      if (error.code === 'unauthorized' || error.code === 'oauth invalid_token') return 'renew';
      return 'refused';
    },
  };
}

/** What was kept of where the person signed in, with the attempt or sealed with the tokens, or undefined for nothing Homing can read. */
function keptAt(kept: string | undefined): (SignedInAt & { token?: string }) | undefined {
  try {
    const held = JSON.parse(kept ?? '') as { issuer?: unknown; resource?: unknown; client?: unknown; token?: unknown };
    if (typeof held.issuer !== 'string' || typeof held.resource !== 'string') return undefined;
    return {
      issuer: held.issuer,
      resource: held.resource,
      ...(typeof held.client === 'string' && { client: held.client }),
      ...(typeof held.token === 'string' && { token: held.token }),
    };
  } catch {
    return undefined;
  }
}

/** Whether an address a server's metadata names is https on its usual port, the only kind Homing uses. */
const httpsOnly = (address: string) => {
  const url = new URL(address);
  return url.protocol === 'https:' && !url.port;
};

/**
 * Where Homing would register with an authorization server that takes only registered clients: its
 * registration endpoint, https on its usual port, on the issuer's own site, so a registration, and
 * the secret it may bring, is only ever the issuer's.
 */
function registersAt(metadata: AuthorizationServerMetadata): string {
  const endpoint = metadata.registration_endpoint;
  if (!endpoint) throw new ServiceRefused('registered clients only');
  if (!httpsOnly(endpoint)) throw new Unguarded('not https');
  if (!sameSite(new URL(endpoint).hostname, new URL(metadata.issuer).hostname)) throw new ServiceRefused('elsewhere');
  return endpoint;
}

/** A registration's client secret, and how the server registered Homing to prove itself with it. */
interface Secret {
  secret: string;
  method: Exclude<AuthMethod, 'none'>;
}

/**
 * How Homing proves it's a client at an authorization server's token endpoint, always as it was
 * registered there and never by what the metadata lists: as the client, with its registration's
 * secret where it has one, by the way the server registered it. Only toward the token endpoint the
 * metadata names, on the issuer's own site, so a secret goes nowhere else.
 */
export function provedAs(metadata: Pick<AuthorizationServerMetadata, 'issuer' | 'token_endpoint'>, client: string, secret?: Secret): AddClientAuthentication {
  return (headers, params, url) => {
    const to = new URL(url);
    if (to.href !== new URL(metadata.token_endpoint).href || !sameSite(to.hostname, new URL(metadata.issuer).hostname)) throw new ServiceRefused('elsewhere');
    if (secret?.method === 'client_secret_basic') {
      headers.set('authorization', `Basic ${Buffer.from(`${client}:${secret.secret}`).toString('base64')}`);
      return;
    }
    params.set('client_id', client);
    if (secret) params.set('client_secret', secret.secret);
  };
}

/**
 * Asks a server, without a token, as an MCP client starts, and follows what its 401 names: its
 * protected resource metadata, which must name its own address as the resource, and the first
 * authorization server it trusts, whose metadata must offer PKCE with S256, and name its sign-in page
 * and its token endpoint as https addresses on their usual port, both on its own site, and the page
 * not on Homing. Whether it takes Homing as a client is for signing in to find.
 */
async function discover(fetch: ReturnType<typeof guardedFetch>, server: string, home: URL): Promise<Found> {
  const asked = await fetch(server, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Homing', version: process.env.HOMING_VERSION ?? 'dev' } } }),
    signal: AbortSignal.timeout(connectTime),
  });
  await asked.body?.cancel();
  if (asked.status >= 500 || asked.status === 429) throw new ServiceUnreachable();
  if (asked.status !== 401) throw new ServiceRefused(asked.ok ? 'no sign-in' : 'not mcp');
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(asked);
  const resource = await discoverOAuthProtectedResourceMetadata(server, { resourceMetadataUrl }, fetch);
  if (!checkResourceAllowed({ requestedResource: server, configuredResource: resource.resource })) throw new ServiceRefused('resource');
  const issuer = resource.authorization_servers?.[0];
  if (!issuer) throw new ServiceRefused('no metadata');
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: fetch });
  if (!metadata) throw new ServiceRefused('no metadata');
  if (!metadata.code_challenge_methods_supported?.includes('S256')) throw new ServiceRefused('no pkce');
  if (![metadata.authorization_endpoint, metadata.token_endpoint].every(httpsOnly)) throw new Unguarded('not https');
  const page = new URL(metadata.authorization_endpoint);
  // A sign-in page on Homing itself would have the person act in Homing while they think they're signing in elsewhere.
  if (page.hostname === home.hostname) throw new ServiceRefused('sign-in on homing');
  // The sign-in page, whose host the person is shown, and the token endpoint, where the code goes, both on the issuer's own
  // site: so a code goes only to whoever runs the site they signed in at, even from a server whose metadata names another's
  // page as its own.
  const at = new URL(issuer);
  if (!sameSite(page.hostname, at.hostname) || !sameSite(new URL(metadata.token_endpoint).hostname, at.hostname)) throw new ServiceRefused('elsewhere');
  return { resource: resource.resource, issuer, metadata, scope: scope ?? resource.scopes_supported?.join(' ') };
}

/** What probe finds of a server: its issuer and resource, the host of its sign-in page, and how Homing would be a client there. */
export interface Probed {
  issuer: string;
  resource: string;
  signIn: string;
  client: 'metadata-document' | 'registration' | 'settings';
}

/**
 * Homing's own checks for a server, as connecting runs them before anyone signs in: what discover
 * asks and checks, and how Homing would be a client there, by its client metadata document, or else
 * by registering where registersAt allows, or else, for a server a Homing's settings may give a
 * client for (given), as that client, which needs nothing more. It registers nowhere and signs in
 * nowhere, and throws as starting to connect would.
 */
export async function probe(address: string, { guard, home, given = false }: { guard?: Guard; home: URL; given?: boolean }): Promise<Probed> {
  const { issuer, resource, metadata } = await translated(() => discover(guardedFetch(guard), address, home));
  const found = { issuer, resource, signIn: new URL(metadata.authorization_endpoint).host };
  if (metadata.client_id_metadata_document_supported === true) return { ...found, client: 'metadata-document' };
  try {
    registersAt(metadata);
  } catch (error) {
    // Signing in as a client from the settings never looks at where Homing would register.
    if (given) return { ...found, client: 'settings' };
    throw error;
  }
  return { ...found, client: 'registration' };
}

/**
 * Whether a host a server's metadata names, for its sign-in page, its token endpoint or where Homing
 * registers, is the issuer's own, or another on the same site: under the same registrable domain,
 * such as www.figma.com for api.figma.com, as the public suffix list has them, its
 * private part included, so that one customer's host on a shared one, such as an app's on
 * vercel.app, is never another's site.
 */
export function sameSite(host: string, issuerHost: string): boolean {
  if (host === issuerHost) return true;
  const siteOf = (one: string) => getDomain(one, { allowPrivateDomains: true });
  const site = siteOf(issuerHost);
  return site !== null && siteOf(host) === site;
}

/**
 * Registers Homing with an authorization server (RFC 7591), as what its client metadata document
 * says: a public client, for the web, with its one redirect, its name and site, signing in with a
 * code and keeping access with a refresh token, for the scopes the server lists, the same whichever
 * of its servers someone connects, or none. A server that refuses that, or registers something else,
 * such as another redirect or a way to prove itself Homing doesn't have, takes only clients
 * registered in advance. A secret the server insists on is used as it says, at its token endpoint.
 */
async function register(fetch: ReturnType<typeof guardedFetch>, endpoint: string, metadata: AuthorizationServerMetadata, home: URL): Promise<Registration> {
  const { client_id: _, ...asked } = clientDocument(home);
  const scope = metadata.scopes_supported?.join(' ');
  const answer = await translated(() =>
    fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ...asked, application_type: 'web', ...(scope && { scope }) }),
      signal: AbortSignal.timeout(connectTime),
    }),
  );
  if (answer.status >= 500 || answer.status === 429) {
    await answer.body?.cancel();
    throw new ServiceUnreachable();
  }
  if (!answer.ok) {
    await answer.body?.cancel();
    throw new ServiceRefused('registered clients only');
  }
  let made: Record<string, unknown> | null;
  try {
    made = (await answer.json()) as Record<string, unknown> | null;
  } catch (error) {
    // Too large, or too slow, as the guard says, or else not JSON.
    if (error instanceof Unguarded) throw error;
    throw new ServiceRefused('no metadata');
  }
  if (typeof made !== 'object' || made === null) throw new ServiceRefused('no metadata');
  const { client_id: client, client_secret: secret, client_secret_expires_at: until, redirect_uris: redirects, grant_types: grants } = made;
  if (!vschar(client)) throw new ServiceRefused('no metadata');
  // A server that leaves out how Homing proves itself, while issuing a secret, means HTTP Basic, as RFC 7591 says.
  const method = made.token_endpoint_auth_method ?? (secret === undefined ? 'none' : 'client_secret_basic');
  if (!authMethods.includes(method as AuthMethod)) throw new ServiceRefused('registered clients only');
  if (method !== 'none' && !vschar(secret)) throw new ServiceRefused('registered clients only');
  // What it registered, where it says: Homing's one redirect only, and both ways of getting a token.
  if (redirects !== undefined && !(Array.isArray(redirects) && redirects.length === 1 && redirects[0] === asked.redirect_uris[0])) throw new ServiceRefused('registered clients only');
  if (grants !== undefined && !(Array.isArray(grants) && grants.includes('authorization_code') && grants.includes('refresh_token'))) throw new ServiceRefused('registered clients only');
  if (method === 'none') return { client, method };
  // When the secret runs out, in seconds, where that's a time Homing can keep: otherwise, as with 0, never.
  const lasts = typeof until === 'number' && Number.isSafeInteger(until) && until > 0 && until * 1000 < Date.now() + 100 * 365 * 24 * 3600_000;
  return { client, method: method as AuthMethod, secret: secret as string, ...(lasts && { until: new Date(until * 1000) }) };
}

/** A client id or secret as OAuth allows them (RFC 6749, appendix A), printable ASCII, of a length Homing keeps. */
const vschar = (value: unknown): value is string => typeof value === 'string' && /^[\x20-\x7E]{1,1000}$/.test(value);

/** Connects to a server as an MCP client with the token, in whichever era it speaks, and closes again. */
async function speaks(fetch: ReturnType<typeof guardedFetch>, server: string, token: string): Promise<void> {
  await session(fetch, { resource: server, signal: AbortSignal.timeout(connectTime) }, token, async () => {});
}

/**
 * Connects to a server as an MCP client with the place's token, in whichever era it speaks, does
 * what's asked, and closes again. Homing declares no capabilities, so a server must not ask it for
 * anything, and an answer that asks for input ends the call. The token is got before, outside what
 * translates a server's failures, so a sign-in that ended says so.
 */
async function session<T>(fetch: ReturnType<typeof guardedFetch>, access: Pick<Access, 'resource' | 'signal'>, token: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'Homing', version: process.env.HOMING_VERSION ?? 'dev' }, { versionNegotiation: { mode: 'auto' }, inputRequired: { autoFulfill: false } });
  const transport = new StreamableHTTPClientTransport(new URL(access.resource), { fetch, authProvider: { token: async () => token } });
  try {
    await client.connect(transport, { timeout: connectTime, signal: access.signal });
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

/** How long Homing holds a server's list of tools, unless the server says it goes stale sooner. */
const catalogHeld = 5 * 60_000;
/**
 * A list's bounds, every page together: how long it may take, how large it may be, in bytes, how many
 * tools it may have, and how long one tool's input and description may be, in characters.
 */
const listTime = 10_000;
const listMost = 2 * 1024 * 1024;
const toolsMost = 1_000;
const inputMost = 20_000;
const describedMost = 100_000;
/**
 * A call's bounds: how long it may take, the most of its answer Homing reads, in bytes, and the most
 * of its arguments, in characters as JSON, for one that runs at once.
 */
export const callTime = 20_000;
const answerMost = 1024 * 1024;
export const argumentsMost = 2_000;

/** The names Homing takes for a tool, as the MCP specification says names should be. */
const toolName = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * The server's list of tools, every page, as Homing takes them, with how long the server says it
 * stays fresh, if it says. Asked page by page, so nothing is left out or logged by the client. A
 * name listed more than once is left out each time, since the server decides which of them runs;
 * names that differ only in case are different names.
 */
async function listed(client: Client, signal: AbortSignal): Promise<{ catalog: Catalog; ttl?: number }> {
  const within = AbortSignal.any([signal, AbortSignal.timeout(listTime)]);
  const tools: Tool[] = [];
  const named = new Map<string, number>();
  let [seen, size, ttl, cursor] = [0, 0, undefined as number | undefined, undefined as string | undefined];
  for (let page = 0; page === 0 || cursor; page++) {
    if (page >= 100) throw new ServiceRefused('too many tools');
    const got = (await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, { signal: within, timeout: listTime })) as { tools?: unknown[]; nextCursor?: unknown; ttlMs?: unknown };
    size += Buffer.byteLength(JSON.stringify(got));
    if (size > listMost) throw new ServiceRefused('list too large');
    if (page === 0 && typeof got.ttlMs === 'number') ttl = got.ttlMs;
    for (const raw of got.tools ?? []) {
      if (++seen > toolsMost) throw new ServiceRefused('too many tools');
      const name = (raw as { name?: unknown } | null)?.name;
      if (typeof name === 'string') named.set(name, (named.get(name) ?? 0) + 1);
      const tool = toolOf(raw);
      if (tool) tools.push(tool);
    }
    cursor = typeof got.nextCursor === 'string' && got.nextCursor ? got.nextCursor : undefined;
  }
  const kept = tools.filter((tool) => named.get(tool.name) === 1);
  return { catalog: { tools: kept, leftOut: seen - kept.length }, ttl };
}

/**
 * A tool as the server lists it, as Homing takes it, or null for one it leaves out: a name it
 * doesn't take, an input over 20,000 characters, a description over 100,000, or one whose headers
 * break the specification's rules.
 */
export function toolOf(raw: unknown): Tool | null {
  const { name, description, inputSchema, annotations } = (raw ?? {}) as { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?: { readOnlyHint?: unknown } };
  if (typeof name !== 'string' || !toolName.test(name)) return null;
  if (typeof description === 'string' && description.length > describedMost) return null;
  const input = inputSchema ?? null;
  if (JSON.stringify(input).length > inputMost || !headersKept(input)) return null;
  const tool = { name, description: typeof description === 'string' ? description : null, input, onlyReads: annotations?.readOnlyHint === true };
  return { ...tool, fingerprint: createHash('sha256').update(canonical([tool.name, tool.description, tool.input, tool.onlyReads])).digest('hex') };
}

/** JSON with every object's keys in order, so the same value always reads the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, one]) => one !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, one]) => `${JSON.stringify(key)}:${canonical(one)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Whether a tool's x-mcp-header marks keep the specification's rules: each on a property reached
 * through properties alone, a token of its own, unique whatever its case, on a string, integer or
 * boolean. A tool that breaks them is left out, as the specification requires.
 */
function headersKept(input: unknown): boolean {
  const names = new Set<string>();
  const visit = (node: unknown, depth: number, reachable: boolean): boolean => {
    if (node === null || typeof node !== 'object') return true;
    const schema = node as Record<string, unknown>;
    if ('x-mcp-header' in schema) {
      const header = schema['x-mcp-header'];
      if (!reachable || depth === 0 || typeof header !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header)) return false;
      if (!['string', 'integer', 'boolean'].includes(schema.type as string) || names.has(header.toLowerCase())) return false;
      names.add(header.toLowerCase());
    }
    for (const [key, child] of Object.entries(schema)) {
      if (key === 'properties' && child && typeof child === 'object') {
        if (!Object.values(child).every((one) => visit(one, depth + 1, reachable))) return false;
      } else if (child && typeof child === 'object' && !visit(child, depth + 1, false)) return false;
    }
    return true;
  };
  return visit(input, 0, true);
}

/** What an answer says, as text: its text, a link as text, never followed, and what else it holds by its kind, which Homing doesn't show. */
function textOf(result: CallToolResult): string {
  const parts = (result.content ?? []).map((block) => {
    if (block.type === 'text') return block.text;
    if (block.type === 'resource_link') return `${block.uri}`;
    if (block.type === 'resource' && 'text' in block.resource) return block.resource.text;
    return `(${block.type === 'image' ? 'an image' : block.type === 'audio' ? 'audio' : 'something'} Homing doesn't show)`;
  });
  if (parts.length === 0 && result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return parts.join('\n\n');
}

/** What a server answered when it refused a call, its message and any data, which are its own words: outside content, never logged. */
function refusalOf(error: ProtocolError): string {
  const data = error.data === undefined ? '' : `\n${JSON.stringify(error.data) ?? ''}`;
  return `${error.message}${data}`.slice(0, 100_000);
}

/**
 * Runs a call, saying in Homing's own words why there's no answer to show: too large, too late, not
 * as MCP has it. Whatever needs signing in again, or didn't reach the server, it throws, as
 * translated does.
 */
async function answered(signal: AbortSignal, fn: () => Promise<Answer>): Promise<Answer> {
  try {
    return await fn();
  } catch (error) {
    // An answer that isn't what MCP says one is.
    const failed = failure(error, signal) ?? ((error as { name?: unknown } | undefined)?.name === 'ZodError' ? 'not mcp' : undefined);
    if (failed === 'too large' || failed === 'too slow' || failed === 'not mcp' || failed === 'input required') return { problem: failed };
    return translated(() => Promise.reject(error));
  }
}

/**
 * What went wrong using a server, by its causes: an answer too large or too slow, a sign-in refused,
 * one that wasn't MCP, or that it needs input from a capability Homing doesn't declare.
 */
function failure(error: unknown, signal?: AbortSignal): 'too large' | 'too slow' | 'unauthorized' | 'not mcp' | 'input required' | undefined {
  for (let at = error, depth = 0; at && depth < 10; at = (at as { cause?: unknown }).cause, depth++) {
    if (at instanceof Unguarded) return at.why === 'too large' ? 'too large' : at.why === 'too slow' ? 'too slow' : undefined;
    if (at instanceof ServiceRefused || at instanceof ServiceUnreachable) return undefined;
    const { code, data, name } = at as { code?: unknown; data?: { status?: unknown }; name?: unknown };
    if (code === 'REQUEST_TIMEOUT' || name === 'TimeoutError') return 'too slow';
    // MCP's error for a request that needs a capability the client didn't declare, such as elicitation.
    if (code === -32021) return 'input required';
    const status = data?.status;
    if (status === 401 || status === 403) return 'unauthorized';
    if (typeof status === 'number' && status >= 400 && status < 500) return 'not mcp';
    if (code === 'CLIENT_HTTP_UNEXPECTED_CONTENT' || code === 'INVALID_RESULT' || name === 'SyntaxError') return 'not mcp';
  }
  if (signal?.aborted) return 'too slow';
  return undefined;
}

/**
 * Tokens as Homing keeps them: an access token, a refresh token, which signing in again needs, with
 * the authorization server it's for, sealed together, and when the first expires, an hour when the
 * server doesn't say.
 */
function tokensOf(tokens: OAuthTokens, at: SignedInAt): Tokens {
  if (!tokens.access_token) throw new ServiceUnreachable();
  if (!tokens.refresh_token) throw new ServiceRefused('no refresh token');
  const seconds = typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? tokens.expires_in : 3600;
  const refresh = JSON.stringify({ issuer: at.issuer, resource: at.resource, ...(at.client && { client: at.client }), token: tokens.refresh_token });
  return { access: tokens.access_token, refresh, expiresAt: new Date(Date.now() + seconds * 1000) };
}

/**
 * Runs fn, saying what went wrong in Homing's own words, never the server's: the guard's refusal as
 * it is, an OAuth error by its code, another issuer, a token refused, or else that it didn't answer.
 */
async function translated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Unguarded || error instanceof ServiceRefused || error instanceof ServiceUnreachable) throw error;
    if (error instanceof IssuerMismatchError) throw new ServiceRefused('issuer');
    // The code as the RFCs define it, never other words a server put there.
    if (error instanceof OAuthError) throw new ServiceRefused(`oauth ${oauthCodes.has(error.code) ? error.code : 'other'}`);
    const failed = failure(error);
    if (failed === 'unauthorized') throw new ServiceRefused('unauthorized');
    if (failed === 'not mcp') throw new ServiceRefused('not mcp');
    // Metadata that isn't what the specification says, such as missing endpoints, can't be used.
    if (error instanceof Error && error.name === 'ZodError') throw new ServiceRefused('no metadata');
    throw new ServiceUnreachable();
  }
}

/**
 * Why a server can't be connected, in plain words for the person, when it refused before its own
 * page. Whatever kept Homing from reaching an MCP server there, it's said the same way, so what's
 * said never shows what listens where.
 */
function whyNot(error: unknown): string | undefined {
  const unreached = 'Homing couldn’t reach an MCP server at that address. Check it and try again.';
  if (error instanceof Unguarded) return error.why === 'not https' ? 'Homing connects only to an address that starts with https:// and has no port number.' : unreached;
  if (error instanceof ServiceUnreachable) return unreached;
  if (!(error instanceof ServiceRefused)) return undefined;
  if (error.code === 'not mcp') return unreached;
  if (error.code === 'no sign-in') return 'That server doesn’t ask you to sign in, and Homing connects only a server you sign in to.';
  if (error.code === 'registered clients only') return 'That server takes only apps registered with it in advance, so Homing can’t connect to it.';
  if (error.code === 'too often') return tooOften;
  if (error.code === 'sign-in on homing') return 'That server names a page on Homing itself as its sign-in, so nothing was connected.';
  return 'That server’s sign-in isn’t one Homing can use, so nothing was connected.';
}
