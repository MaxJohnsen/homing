// Services (spec §7): another system reached through its own MCP server, such as Linear's or
// Notion's, which a person adds to a space by the server's address and signs in to on its own page.
// It's one connector, with one kind of place, a service, whose resource is the server's address.
// What's particular to each server is found by asking it, as the MCP specification's authorization
// says: the 401 that names its protected resource metadata (RFC 9728), the authorization server's
// metadata (RFC 8414 or OpenID Connect discovery), then the authorization code flow with PKCE, the
// resource it's for (RFC 8707) and the issuer it comes back from (RFC 9207). Homing introduces itself
// with a client metadata document at HOMING_URL/oauth/client.json, as a public client, so a server
// that takes only clients registered with it in advance can't be connected. Every request goes
// through the guarded fetch (guard.ts), the server's own and those to every address its metadata
// names. An MCP server doesn't say which account signed in, so the person names what they add, and
// each one is a connection of its own.

import {
  checkResourceAllowed,
  Client,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  IssuerMismatchError,
  OAuthError,
  refreshAuthorization,
  StreamableHTTPClientTransport,
  type AuthorizationServerMetadata,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import type { Connector, Grant, Tokens } from './connectors.ts';
import { guardedFetch, Unguarded, type Guard } from './guard.ts';

/** How this Homing reaches services: its own address, which servers send people back to, and how the guarded fetch checks addresses. */
export interface ServiceSettings {
  home: () => URL;
  guard?: Guard;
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

/**
 * A server's address as a person gave it, made plain: https, with no account or fragment in it, and
 * at most 500 characters, or undefined for one that isn't a web address at all. A plain-http one
 * stays as it is, for the guarded fetch to refuse with its reason.
 */
export function serviceAddress(given: string): string | undefined {
  let url: URL;
  try {
    url = new URL(given.trim());
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.href.length > 500) return undefined;
  url.hash = '';
  return url.href;
}

/** How a server's address shows to people: its host and path, without https://. */
export const shownAddress = (address: string) => {
  const url = new URL(address);
  return `${url.host}${url.pathname === '/' ? '' : url.pathname}${url.search}`;
};

/**
 * A server refused, or isn't one Homing can sign in to, by Homing's own word for why: it asks no
 * sign-in, isn't an MCP server, names a resource other than its own address, has no metadata Homing
 * can use, takes only registered clients, offers no PKCE with S256, has a sign-in page that isn't
 * https, gives no refresh token, came back from another issuer, refused a token, or refused with
 * an OAuth error, by its code. Never with anything the server wrote.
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

/** How long Homing remembers what a server's metadata says, between sending someone to sign in and their coming back, and between refreshes. */
const remembered = 10 * 60_000;
/** How long connecting to a server may take, from asking it to sign in to what it answers with the token. */
const connectTime = 10_000;

/**
 * A service as a connector: any MCP server a person adds by its address. Its connection's tenant is
 * the server's address, its account the person's own name for it, and its one place the server.
 * What it can do, and asking it, come through its kind.
 */
export function serviceConnector(settings: ServiceSettings): Connector {
  const fetch = guardedFetch(settings.guard);
  const memory = new Map<string, { until: number; found: Promise<Found> }>();
  const client = () => ({ client_id: new URL(clientDocumentPath, settings.home()).toString() });

  /** What a server's metadata says, found anew or as Homing remembers it for a while. */
  const found = (server: string, anew = false): Promise<Found> => {
    const kept = memory.get(server);
    if (!anew && kept && kept.until > Date.now()) return kept.found;
    for (const [key, value] of memory) if (value.until <= Date.now()) memory.delete(key);
    const finding = discover(fetch, server);
    memory.set(server, { until: Date.now() + remembered, found: finding });
    finding.catch(() => memory.get(server)?.found === finding && memory.delete(server));
    return finding;
  };

  return {
    id: 'service',
    name: 'MCP server',
    vendor: 'its MCP server',
    ready: true,
    settings: 'Check HOMING_URL: services read Homing’s client document there. See docs/deployment.md.',
    // Nothing in a service is read by reference yet, so no reference names anything there.
    ids: /(?!)/,
    abilities: {},
    auth: {
      callback: serviceCallback,
      scopes: [],
      addressed: true,
      signIn: async ({ redirectUri, state, challenge, at }) => {
        if (!at) throw new ServiceRefused('no address');
        const { metadata, resource, scope } = await translated(() => found(at, true));
        const page = new URL(metadata.authorization_endpoint);
        page.search = new URLSearchParams({
          ...Object.fromEntries(page.searchParams),
          response_type: 'code',
          client_id: client().client_id,
          redirect_uri: redirectUri,
          state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          resource,
          ...(scope && { scope }),
        }).toString();
        return page;
      },
      redeem: async ({ code, verifier, redirectUri, at, issuer }): Promise<Grant> => {
        if (!at) throw new ServiceRefused('no address');
        const { metadata, resource, issuer: server } = await translated(() => found(at));
        const tokens = await translated(() =>
          exchangeAuthorization(server, { metadata, clientInformation: client(), authorizationCode: code, iss: issuer ?? undefined, codeVerifier: verifier, redirectUri, resource, fetchFn: fetch }),
        );
        // The server doesn't say which account signed in: the person's own name for it stands for it.
        return { tenant: at, account: '', username: null, scopes: [], tokens: tokensOf(tokens) };
      },
      account: async (grant) => {
        // Speaking MCP to it with the token, in either era, shows it's the server it says.
        await translated(() => speaks(fetch, grant.tenant, grant.tokens.access));
        return { address: shownAddress(grant.tenant), name: null, places: [{ kind: 'service', resource: grant.tenant }] };
      },
      refresh: async (kept, _scopes, at) => {
        if (!at) throw new ServiceRefused('no address');
        const { metadata, resource, issuer } = await translated(() => found(at));
        return tokensOf(await translated(() => refreshAuthorization(issuer, { metadata, clientInformation: client(), refreshToken: kept, resource, fetchFn: fetch })));
      },
      // A code used before, or one that expired, as when the page is opened again.
      notice: (error) => (error instanceof ServiceRefused && error.code === 'oauth invalid_grant' ? 'expired' : undefined),
      why: (error) => whyNot(error),
    },
    kinds: {
      service: {
        words: { place: 'service', places: 'services', item: 'answer', items: 'answers', anItem: 'an answer' },
      },
    },
    refused: (error) => {
      if (error instanceof ServiceUnreachable) return 'try later';
      if (error instanceof Unguarded) return 'refused';
      if (!(error instanceof ServiceRefused)) return undefined;
      // The person withdrew Homing's access there, the sign-in ended, or the server no longer takes Homing's client document.
      if (['oauth invalid_grant', 'oauth invalid_client', 'oauth unauthorized_client'].includes(error.code)) return 'sign in again';
      if (error.code === 'unauthorized' || error.code === 'oauth invalid_token') return 'renew';
      return 'refused';
    },
  };
}

/**
 * Asks a server, without a token, as an MCP client starts, and follows what its 401 names: its
 * protected resource metadata, which must name its own address as the resource, and the first
 * authorization server it trusts, whose metadata must offer PKCE with S256, take Homing's client
 * metadata document, and sign people in on an https page.
 */
async function discover(fetch: ReturnType<typeof guardedFetch>, server: string): Promise<Found> {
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
  if (metadata.client_id_metadata_document_supported !== true) throw new ServiceRefused('registered clients only');
  if (new URL(metadata.authorization_endpoint).protocol !== 'https:') throw new ServiceRefused('page not https');
  return { resource: resource.resource, issuer, metadata, scope: scope ?? resource.scopes_supported?.join(' ') };
}

/** Connects to a server as an MCP client with the token, in whichever era it speaks, and closes again. */
async function speaks(fetch: ReturnType<typeof guardedFetch>, server: string, token: string): Promise<void> {
  const client = new Client({ name: 'Homing', version: process.env.HOMING_VERSION ?? 'dev' }, { versionNegotiation: { mode: 'auto' } });
  const transport = new StreamableHTTPClientTransport(new URL(server), { fetch, authProvider: { token: async () => token } });
  try {
    await client.connect(transport, { timeout: connectTime, signal: AbortSignal.timeout(connectTime) });
  } finally {
    await client.close().catch(() => {});
  }
}

/** Tokens as Homing keeps them: an access token, a refresh token, which signing in again needs, and when the first expires, an hour when the server doesn't say. */
function tokensOf(tokens: OAuthTokens): Tokens {
  if (!tokens.access_token) throw new ServiceUnreachable();
  if (!tokens.refresh_token) throw new ServiceRefused('no refresh token');
  const seconds = typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? tokens.expires_in : 3600;
  return { access: tokens.access_token, refresh: tokens.refresh_token, expiresAt: new Date(Date.now() + seconds * 1000) };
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
    if (error instanceof OAuthError) throw new ServiceRefused(`oauth ${error.code}`);
    const status = (error as { data?: { status?: unknown } } | undefined)?.data?.status;
    if (status === 401 || status === 403) throw new ServiceRefused('unauthorized');
    if (typeof status === 'number' && status >= 400 && status < 500) throw new ServiceRefused('not mcp');
    // Metadata that isn't what the specification says, such as missing endpoints, can't be used.
    if (error instanceof Error && error.name === 'ZodError') throw new ServiceRefused('no metadata');
    throw new ServiceUnreachable();
  }
}

/** Why a server can't be connected, in plain words for the person, when it refused before its own page. */
function whyNot(error: unknown): string | undefined {
  if (error instanceof Unguarded) {
    return {
      'not https': 'Homing connects only to an address that starts with https://.',
      'not public': 'That address is inside a private network, or leads there, and Homing never asks anything there.',
      'not found': 'Homing couldn’t find that address. Check it and try again.',
      redirect: 'That address sends Homing somewhere else, which it never follows. Use the address the service gives for its MCP server.',
      'too large': 'That server answered with far more than Homing reads, so nothing was connected.',
    }[error.why];
  }
  if (error instanceof ServiceUnreachable) return 'Homing couldn’t reach that server. Try again in a moment.';
  if (!(error instanceof ServiceRefused)) return undefined;
  if (error.code === 'no sign-in') return 'That server doesn’t ask you to sign in, and Homing connects only a server you sign in to.';
  if (error.code === 'not mcp') return 'That address doesn’t answer as an MCP server does. Check it and try again.';
  if (error.code === 'registered clients only') return 'That server takes only apps registered with it in advance, so Homing can’t connect to it.';
  return 'That server’s sign-in isn’t one Homing can use, so nothing was connected.';
}
