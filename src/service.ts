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
// has one connection to each server, however its address is written. Its sign-in page and its token
// endpoint must be on its authorization server's own host, which the person is shown, so a code goes
// only where they signed in. The authorization server a person signed in at is kept, with the
// attempt and then sealed with the tokens: a code is redeemed, and a refresh token used, only while
// the server still names that one, so a server that names another meanwhile gets neither, as in a
// mix-up.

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
  type AuthorizationServerMetadata,
  type CallToolResult,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import type { Access, Answer, Catalog, Connector, Grant, Tokens, Tool } from './connectors.ts';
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
 * can use, takes only registered clients, offers no PKCE with S256, has its sign-in page on Homing
 * itself, or it or its token endpoint elsewhere than its issuer's host, gives no refresh token, came
 * back from another issuer, now names another authorization server than the one the person signed in
 * at, is one the person connected already at another address, refused a token, or refused with an
 * OAuth error, by its code as RFC 6749 and RFC 6750 define them, or other. Never with anything the
 * server wrote.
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

/** The authorization server a person signed in at, for the resource, kept with the attempt and then with the tokens. */
interface SignedInAt {
  issuer: string;
  resource: string;
}

/** How long connecting to a server may take, from asking it to sign in to what it answers with the token. */
const connectTime = 10_000;

/** The OAuth error codes Homing logs as they are (RFC 6749 and RFC 6750). Any other is "other". */
const oauthCodes = new Set([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied',
  'unsupported_response_type', 'server_error', 'temporarily_unavailable', 'invalid_token', 'insufficient_scope',
]);

/**
 * A service as a connector: any MCP server a person adds by its address. Its connection's tenant is
 * the server's address, its account empty, as a person has one for each server, and its one place
 * the server, by the person's own name for it.
 * What it can do, and asking it, come through its kind.
 */
export function serviceConnector(settings: ServiceSettings): Connector {
  const fetch = guardedFetch(settings.guard);
  // Using a service: a call may take longer than signing in, up to the call's own time.
  const using = guardedFetch({ ...settings.guard, time: Math.min(settings.guard?.time ?? callTime, callTime) });
  /** Each connection's list of tools, while it's held. */
  const held = new Map<string, { until: number; catalog: Catalog }>();
  const hold = (access: Access, catalog: Catalog, ttl: number | undefined) => {
    for (const [key, one] of held) if (one.until <= Date.now()) held.delete(key);
    held.set(`${access.connection} ${access.resource}`, { until: Date.now() + Math.max(0, Math.min(ttl ?? catalogHeld, catalogHeld)), catalog });
  };
  const client = () => ({ client_id: new URL(clientDocumentPath, settings.home()).toString() });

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

  return {
    id: 'service',
    name: 'MCP server',
    vendor: 'its MCP server',
    ready: true,
    settings: 'Check HOMING_URL: services read Homing’s client document there. See docs/deployment.md.',
    // A tool by its name, and a call by its name and its arguments, as JSON in base64url: up to 2,000 characters of four bytes each.
    ids: new RegExp(`^[A-Za-z0-9_.-]{1,128}(?::[A-Za-z0-9_-]{1,${Math.ceil((argumentsMost * 4 * 4) / 3)}})?$`),
    abilities: {},
    auth: {
      callback: serviceCallback,
      scopes: [],
      addressed: true,
      signIn: async ({ redirectUri, state, challenge, at }) => {
        if (!at) throw new ServiceRefused('no address');
        const { metadata, resource, issuer, scope } = await found(at);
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
        const signedIn: SignedInAt = { issuer, resource };
        return { page, kept: JSON.stringify(signedIn) };
      },
      redeem: async ({ code, verifier, redirectUri, at, issuer, kept, taken = [] }): Promise<Grant> => {
        if (!at) throw new ServiceRefused('no address');
        const now = await stillAt(at, keptAt(kept));
        // One connection to each server: none for a resource the person has under another spelling of its address, such as with a query.
        if (taken.some((address) => checkResourceAllowed({ requestedResource: address, configuredResource: now.resource }))) throw new ServiceRefused('connected already');
        const tokens = await translated(() =>
          exchangeAuthorization(now.issuer, { metadata: now.metadata, clientInformation: client(), authorizationCode: code, iss: issuer ?? undefined, codeVerifier: verifier, redirectUri, resource: now.resource, fetchFn: fetch }),
        );
        // The server doesn't say which account signed in: the person has one connection to each server's address.
        return { tenant: at, account: '', username: null, scopes: [], tokens: tokensOf(tokens, now) };
      },
      account: async (grant) => {
        // Speaking MCP to it with the token, in either era, shows it's the server it says.
        await translated(() => speaks(fetch, grant.tenant, grant.tokens.access));
        return { address: shownAddress(grant.tenant), name: null, places: [{ kind: 'service', resource: grant.tenant }] };
      },
      refresh: async (kept, _scopes, at) => {
        if (!at) throw new ServiceRefused('no address');
        // The refresh token, and the authorization server it's for, which it goes only to.
        const held = keptAt(kept);
        const refreshToken = held?.token ?? '';
        const now = await stillAt(at, refreshToken ? held : undefined);
        return tokensOf(await translated(() => refreshAuthorization(now.issuer, { metadata: now.metadata, clientInformation: client(), refreshToken, resource: now.resource, fetchFn: fetch })), now);
      },
      // A code used before, or one that expired, as when the page is opened again.
      notice: (error) => (error instanceof ServiceRefused && error.code === 'oauth invalid_grant' ? 'expired' : undefined),
      why: (error) => whyNot(error),
    },
    kinds: {
      service: {
        words: { place: 'service', places: 'services', item: 'answer', items: 'answers', anItem: 'an answer' },
        catalog: async (access, fresh = false) => {
          // The token first, even for a list held: it's only the person's own connection's, and it records the use.
          const token = await access.token();
          const kept = held.get(`${access.connection} ${access.resource}`);
          if (!fresh && kept && kept.until > Date.now()) return kept.catalog;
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
              if (!runs(tool)) return { problem: 'changed' };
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
      if (!(error instanceof ServiceRefused)) return undefined;
      // The person withdrew Homing's access there, the sign-in ended, the server no longer takes Homing's client document, or it names another authorization server.
      if (['oauth invalid_grant', 'oauth invalid_client', 'oauth unauthorized_client', 'another issuer'].includes(error.code)) return 'sign in again';
      if (error.code === 'unauthorized' || error.code === 'oauth invalid_token') return 'renew';
      return 'refused';
    },
  };
}

/** What was kept of where the person signed in, with the attempt or sealed with the tokens, or undefined for nothing Homing can read. */
function keptAt(kept: string | undefined): (SignedInAt & { token?: string }) | undefined {
  try {
    const held = JSON.parse(kept ?? '') as Partial<SignedInAt> & { token?: unknown };
    if (typeof held.issuer !== 'string' || typeof held.resource !== 'string') return undefined;
    return { issuer: held.issuer, resource: held.resource, ...(typeof held.token === 'string' && { token: held.token }) };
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
 * Asks a server, without a token, as an MCP client starts, and follows what its 401 names: its
 * protected resource metadata, which must name its own address as the resource, and the first
 * authorization server it trusts, whose metadata must offer PKCE with S256, take Homing's client
 * metadata document, and name its sign-in page and token endpoint as https addresses on their usual
 * port, on its own host, the page not on Homing.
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
  if (metadata.client_id_metadata_document_supported !== true) throw new ServiceRefused('registered clients only');
  if (![metadata.authorization_endpoint, metadata.token_endpoint].every(httpsOnly)) throw new Unguarded('not https');
  // A sign-in page on Homing itself would have the person act in Homing while they think they're signing in elsewhere.
  if (new URL(metadata.authorization_endpoint).hostname === home.hostname) throw new ServiceRefused('sign-in on homing');
  // The sign-in page, whose host the person is shown, and the token endpoint, where the code goes, both on the issuer's own
  // host: so a code goes only where they signed in, even from a server whose metadata names another's page as its own.
  const host = new URL(issuer).host;
  if (![metadata.authorization_endpoint, metadata.token_endpoint].every((address) => new URL(address).host === host)) throw new ServiceRefused('elsewhere');
  return { resource: resource.resource, issuer, metadata, scope: scope ?? resource.scopes_supported?.join(' ') };
}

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
  const refresh = JSON.stringify({ issuer: at.issuer, resource: at.resource, token: tokens.refresh_token });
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
  if (error.code === 'sign-in on homing') return 'That server names a page on Homing itself as its sign-in, so nothing was connected.';
  return 'That server’s sign-in isn’t one Homing can use, so nothing was connected.';
}
