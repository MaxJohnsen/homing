import { createServer, type IncomingMessage, type Server } from 'node:http';
import { BlockList, isIP, type AddressInfo } from 'node:net';
import { hostHeaderValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { getUiCapability, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, createMcpHandler, localhostAllowedHostnames, type AuthInfo, type ClientCapabilities } from '@modelcontextprotocol/server';
import { toNodeHandler as authHandler } from 'better-auth/node';
import { Pool } from 'pg';
import { questionState } from './asking.ts';
import { tokenVerifier, type AgentPrincipal } from './assistants.ts';
import { authEndpoints, clientAddressHeader, createAuth, type Auth, type AuthSettings } from './auth.ts';
import { callRecorder, callRecordsFromEnvironment, type CallRecords } from './calls.ts';
import { catalog, type Catalog } from './catalog.ts';
import { finishConnecting, finishMore, goMore } from './connections.ts';
import { connectorsFor, type Connector } from './connectors.ts';
import { uploads } from './documents.ts';
import { authDatabaseUrl, connect, type Sql } from './db.ts';
import { smtpMailer, type Mailer } from './email.ts';
import { keepTidy } from './import.ts';
import { setupLink } from './invites.ts';
import { approvalCard, askedOf, mcpServer } from './mcp.ts';
import { githubFromEnvironment, type GitHubSettings } from './github.ts';
import { googleFromEnvironment, type GoogleSettings } from './google.ts';
import { microsoftFromEnvironment, type MicrosoftSettings } from './microsoft.ts';
import { modelFromEnvironment, modelOf, type ModelSettings } from './model.ts';
import type { Guard } from './guard.ts';
import { clientDocument, clientDocumentPath, clientsFromEnvironment, type GivenClient } from './service.ts';
import { vault } from './vault.ts';
import { handleApi, serveApp, type App } from './web.ts';

export interface ServerOptions {
  port: number;
  host?: string;
  /** Where Homing is reached. By default HOMING_URL, or localhost at the port it listens on. */
  url?: URL;
  /** Signs sessions. By default HOMING_SECRET, which only a server reachable from this machine alone may leave out. */
  secret?: string;
  /** Sign-in's own database connection, as homing_auth. */
  authDatabase?: string;
  /** Proxies whose X-Forwarded-For Homing believes, as addresses or ranges. By default HOMING_TRUSTED_PROXIES. */
  trustedProxies?: string;
  /** Whether sign-in, and sending files to links, limit how often each client tries. By default on, except for a local install. */
  rateLimit?: boolean;
  /** Fetches assistants' client metadata documents. Tests replace it. */
  fetchClientMetadata?: AuthSettings['fetchClientMetadata'];
  /** The sites whose assistants may connect. By default HOMING_ASSISTANT_SITES, or Claude's and ChatGPT's. */
  assistantSites?: string[];
  /** The assistants, by client id, that get the approval card when they say they show MCP Apps. By default those checked to keep the model from pressing it. */
  cardClients?: string[];
  /** The assistants, by client id and the name they give, that Homing asks in the conversation when they say they take its questions. By default those checked to put them before the person. */
  askClients?: Asker[];
  /** Sends email. By default from SMTP_URL, if it's set. */
  mailer?: Mailer;
  /** Whether people may sign in with a password. On unless HOMING_PASSWORDS is off. */
  passwords?: boolean;
  /** Whether to log what assistants ask for. On by default. */
  logRequests?: boolean;
  /** What Homing keeps of each call an assistant makes: its shape, everything, or nothing. By default ASSISTANT_CALLS, or shape. */
  assistantCalls?: CallRecords;
  /** Where those records are written: the database Homing uses, unless a test points them at one that fails or hangs. */
  recordsTo?: Sql;
  /** How a record shapes what was asked: askedOf, unless a test gives one that goes wrong. */
  shapeCalls?: typeof askedOf;
  /** How people connect Microsoft 365. By default from MICROSOFT_CLIENT_ID and the settings beside it; null for none. */
  microsoft?: MicrosoftSettings | null;
  /** How people connect Google. By default from GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET; null for none. */
  google?: GoogleSettings | null;
  /** Where Slack is: slack.com, unless a test points it at a stand-in. Each person sets up the app they sign in with. */
  slackSite?: string;
  /** How people connect GitHub. By default from GITHUB_CLIENT_ID and the settings beside it; null for none. */
  github?: GitHubSettings | null;
  /** The clients Homing is given for services that take only one registered by hand, such as Asana's. By default from ASANA_CLIENT_ID and ASANA_CLIENT_SECRET; empty for none. */
  serviceClients?: GivenClient[];
  /** Systems to connect to beside Homing's own connectors. Tests add stand-ins. */
  connectors?: Connector[];
  /** The services Homing offers by name: src/catalog.json, unless a test lists its stand-ins. */
  catalog?: Catalog;
  /** How requests to a service's MCP server, and the addresses it names, are checked. By default only public addresses, which tests widen to their stand-in. */
  guard?: Guard;
  /** How many times an hour Homing asks each of a person's services for them, lists and calls together: 600, fewer in tests. */
  serviceAsks?: number;
  /** Homing's own model, for learning. By default from the model settings in the environment; null for none. */
  model?: ModelSettings | null;
}

export interface Homing {
  url: URL;
  auth: Auth;
  server: Server;
  close(): Promise<void>;
}

/** Serves the web app, sign-in, and MCP at /mcp for signed-in assistants. */
export async function startServer(sql: Sql, options: ServerOptions): Promise<Homing> {
  const records = options.assistantCalls ?? callRecordsFromEnvironment();
  const configured = options.url ?? configuredUrl;
  const secret = options.secret ?? secretFor(configured, options.host);
  const proxies = trustedProxies(options.trustedProxies ?? process.env.HOMING_TRUSTED_PROXIES);
  const microsoft = options.microsoft === undefined ? microsoftFromEnvironment() : (options.microsoft ?? undefined);
  const google = options.google === undefined ? googleFromEnvironment() : (options.google ?? undefined);
  const github = options.github === undefined ? githubFromEnvironment() : (options.github ?? undefined);
  const clients = options.serviceClients ?? clientsFromEnvironment();
  // Services read Homing's address once it listens, as their sign-in needs it.
  const sealing = vault(secret);
  const connectors = connectorsFor({ microsoft, google, slack: options.slackSite, github, service: { home: () => app!.url, guard: options.guard, sql, vault: sealing, clients } }, options.connectors);
  // Where each system sends people back after they sign in there, as its app registration has it.
  const callbacks = new Map([...connectors.values()].map((connector) => [connector.auth.callback, connector]));
  // Where a person sets out to let Homing reach more there, such as installing GitHub's app on more repositories, and where it sends them back, its Setup URL.
  const reaching = [...connectors.values()].filter((connector) => Object.values(connector.kinds).some((kind) => kind.more));
  const outs = new Map(reaching.map((connector) => [`/connections/${connector.id}/more`, connector]));
  const backs = new Map(reaching.flatMap((connector) => Object.values(connector.kinds).flatMap((kind) => (kind.more ? [[kind.more.back, connector] as const] : []))));
  const modelSettings = options.model === undefined ? modelFromEnvironment() : (options.model ?? undefined);
  let app: App | undefined;
  let mcp: ReturnType<typeof toNodeHandler>;
  let auth: ReturnType<typeof authHandler>;
  let verifyToken: ReturnType<typeof tokenVerifier>;
  let validateHost: ReturnType<typeof hostHeaderValidation>;

  const server = createServer(async (req, res) => {
    try {
      if (!app) {
        res.writeHead(503).end();
        return;
      }
      if (!validateHost(req, res)) return;
      // Sign-in's rate limits go by this address, never by one the client claims.
      req.headers[clientAddressHeader] = clientAddress(req, proxies);
      const path = new URL(req.url ?? '/', app.url).pathname;
      if (path === '/mcp') {
        const dpop = req.headers.dpop;
        const principal = await verifyToken({ authorization: req.headers.authorization, dpop: typeof dpop === 'string' ? dpop : undefined, method: req.method ?? 'GET' });
        if (!principal) {
          // Tells the assistant where to sign the person in (RFC 9728).
          const metadata = new URL('/.well-known/oauth-protected-resource/mcp', app.url);
          const challenge = `Bearer resource_metadata="${metadata}"${req.headers.authorization ? ', error="invalid_token"' : ''}`;
          res.writeHead(401, { 'www-authenticate': challenge, 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Sign in to Homing to connect.' }, id: null }));
          return;
        }
        const info: AuthInfo = { token: principal.token, clientId: principal.agent, scopes: [], extra: { principal } };
        await mcp(Object.assign(req, { auth: info }) as IncomingMessage & { auth: AuthInfo }, res);
      } else if (path === clientDocumentPath) {
        // How Homing introduces itself to a service's MCP server, which reads it while someone signs in there.
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' }).end(JSON.stringify(clientDocument(app.url)));
      } else if (path.startsWith('/api/auth/') || path.startsWith('/.well-known/')) {
        if (authEndpoints.has(`${req.method} ${path}`)) await auth(req, res);
        else res.writeHead(404).end();
      } else if (callbacks.has(path)) {
        await finishConnecting(app, callbacks.get(path)!, req, res);
      } else if (outs.has(path)) {
        await goMore(app, outs.get(path)!, req, res);
      } else if (backs.has(path)) {
        await finishMore(app, backs.get(path)!, req, res);
      } else if (path.startsWith('/api/')) {
        await handleApi(app, req, res, path);
      } else {
        await serveApp(app, req, res, path);
      }
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  await new Promise<void>((resolve) => server.listen(options.port, options.host, resolve));
  const url = configured ?? new URL(`http://localhost:${(server.address() as AddressInfo).port}`);
  if (url.protocol !== 'https:' && !isLocal(url)) {
    server.close();
    throw new Error('HOMING_URL must use https, unless it is localhost: passkeys and assistants need it.');
  }
  const mailer = 'mailer' in options ? options.mailer : smtpMailer();
  const pool = new Pool({ connectionString: options.authDatabase ?? authDatabaseUrl, options: '-c search_path=auth' });
  const rateLimit = options.rateLimit ?? !isLocal(url);
  const homingAuth = createAuth(sql, pool, {
    url,
    secret,
    passwords: options.passwords ?? process.env.HOMING_PASSWORDS !== 'off',
    rateLimit,
    fetchClientMetadata: options.fetchClientMetadata,
    assistantSites: options.assistantSites ?? assistantSites,
    mailer,
  });
  verifyToken = tokenVerifier(homingAuth, pool, url);

  const cards = new Set(options.cardClients ?? cardClients);
  const askers = options.askClients ?? askClients;
  // The card, for an assistant checked to keep the model from pressing it, unless this request says it doesn't show MCP Apps.
  const cardFor = (principal: AgentPrincipal, declared: Declared | undefined) =>
    cards.has(principal.clientId) && (!declared || getUiCapability(declared.capabilities)?.mimeTypes?.includes(RESOURCE_MIME_TYPE) === true);
  // Asking in the conversation, on the protocol that carries a question within a call, for an assistant checked to put it before
  // the person, which this request says takes questions as forms, and which doesn't show the card.
  const questions = questionState(secret);
  const askFor = (principal: AgentPrincipal, declared: Declared | undefined, era: 'legacy' | 'modern') =>
    era === 'modern' && !cardFor(principal, declared) && takesForms(declared) && askers.some((asker) => asker.client === principal.clientId && asker.name === declared?.name) ? questions : undefined;
  const calls = records === 'off' ? undefined : callRecorder({ sql: options.recordsTo ?? sql, mode: records, shape: options.shapeCalls ?? ((name, input) => askedOf(name, input, connectors)) });
  if (records === 'full') {
    console.log('ASSISTANT_CALLS is full: Homing keeps what assistants ask and what it answers, such as email text and document passages, with each call for 30 days.');
  }
  const logging = options.logRequests ?? true;
  // What reading a person's places for them, such as their mailbox, needs: their sealed sign-in, opened only in the server.
  // The lists and calls each of a person's services was asked for, by its connection, counted in the process: room for an
  // assistant working through many small lookups, and a stop for one that repeats itself.
  const asks = waiting(options.serviceAsks ?? 600, 60 * 60_000);
  const broker = { sql, vault: sealing, connectors, asks };
  // Links to send a document's file to, kept in sign-in's own store.
  const links = uploads({ authPool: pool, url });
  const handler = createMcpHandler(({ authInfo, era }) => {
    const principal = authInfo?.extra?.principal as AgentPrincipal;
    const declared = authInfo?.extra?.declared as Declared | undefined;
    return mcpServer(sql, principal, url, { card: cardFor(principal, declared), ask: askFor(principal, declared, era), notifier: { sql, authPool: pool, url, mailer }, broker, uploads: links });
  });
  mcp = toNodeHandler({
    fetch: async (request, given) => {
      const principal = given?.authInfo?.extra?.principal as AgentPrincipal;
      const sent = parsed(await request.clone().text());
      const declared = declaredIn(sent);
      const context = { ...given, authInfo: { ...given!.authInfo!, extra: { ...given!.authInfo!.extra, declared } } };
      if (!logging && !calls) return handler.fetch(request, context);
      const asked = logging ? askedFor(sent, principal.agent) : undefined;
      // A tool call is answered within its record, which is kept once the answer is sent, never in its way.
      const call = calls && recording(() => calls.begin(principal, sent, cardFor(principal, declared)));
      if (!asked && !call) return handler.fetch(request, context);
      const began = performance.now();
      const response = call ? await call.run(() => handler.fetch(request, context)) : await handler.fetch(request, context);
      return measured(response, request.signal, (bytes, cancelled) => {
        const ms = Math.round(performance.now() - began);
        if (asked) console.log(`${asked}, ${ms} ms, ${bytes} bytes`);
        if (call) recording(() => call.end(ms, bytes, cancelled));
      });
    },
  });
  auth = authHandler(homingAuth);
  // Refuses requests addressed to other host names, which protects a local install from DNS rebinding.
  validateHost = hostHeaderValidation(isLocal(url) ? localhostAllowedHostnames() : [url.hostname]);
  const model = modelSettings && modelOf(modelSettings);
  app = {
    sql, auth: homingAuth, authPool: pool, url, mailer, limit: rateLimit ? limiter(20, 10 * 60_000) : () => true, vault: broker.vault, connectors, catalog: options.catalog ?? catalog, model,
    uploads: links, uploadLimit: rateLimit ? limiter(200, 10 * 60_000) : () => true,
    // On every Homing, local ones too, since it limits what Homing asks other servers, not sign-in.
    serviceLimit: limiter(10, 60 * 60_000),
    asks,
  };
  // What imports left on the way, when Homing stopped during one, goes, and keeps going.
  const stopTidying = keepTidy(sql);

  return {
    url,
    auth: homingAuth,
    server,
    close: async () => {
      stopTidying();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await calls?.settle();
      await pool.end();
    },
  };
}

/** The sites whose assistants may connect: Claude (claude.ai and Claude Code) and ChatGPT, unless set. */
const assistantSites = (process.env.HOMING_ASSISTANT_SITES || 'claude.ai,chatgpt.com').split(',').map((site) => site.trim()).filter(Boolean);

/**
 * The assistants that show the approval card, and that were checked to keep
 * the model from seeing the card's tools, so only the person can press its
 * buttons. Every other assistant gives the person a link instead, or asks
 * them in the conversation.
 */
const cardClients = ['https://claude.ai/oauth/mcp-oauth-client-metadata'];

/** An assistant by its client id and the name it gives in what it declares. */
interface Asker {
  client: string;
  name: string;
}

/**
 * The assistants that put Homing's questions before the person, so only the
 * person answers them. Claude Code shows each one with the server's name, and
 * the person answers or declines it; its model can't answer one, though a
 * person's own Elicitation hook can
 * (https://code.claude.com/docs/en/mcp#respond-to-mcp-elicitation-requests).
 * It reaches Homing through a connector added in claude.ai, so it signs in as
 * claude.ai's client and tells itself apart by name.
 */
const askClients: Asker[] = [{ client: 'https://claude.ai/oauth/mcp-oauth-client-metadata', name: 'claude-code' }];

/** What a client declares with a request: its name and capabilities. */
interface Declared {
  name?: string;
  capabilities?: ClientCapabilities;
}

/**
 * What a request declares of its client: on the 2026-07-28 protocol, in each
 * request's `_meta`, and before it, only in `initialize`, so another request
 * on an earlier protocol declares nothing.
 */
function declaredIn(sent: unknown): Declared | undefined {
  const message = sent as { method?: unknown; params?: { _meta?: Record<string, unknown>; capabilities?: unknown; clientInfo?: unknown } } | null | undefined;
  const meta = message?.params?._meta;
  const [info, capabilities] =
    meta && (meta[CLIENT_INFO_META_KEY] !== undefined || meta[CLIENT_CAPABILITIES_META_KEY] !== undefined)
      ? [meta[CLIENT_INFO_META_KEY], meta[CLIENT_CAPABILITIES_META_KEY]]
      : message?.method === 'initialize'
        ? [message.params?.clientInfo, message.params?.capabilities]
        : [undefined, undefined];
  if (info === undefined && capabilities === undefined) return undefined;
  const name = (info as { name?: unknown } | null | undefined)?.name;
  return { name: typeof name === 'string' ? name : undefined, capabilities: typeof capabilities === 'object' && capabilities !== null ? (capabilities as ClientCapabilities) : undefined };
}

/** Whether a client says it takes questions as forms: elicitation with form, or with no mode, which means form. */
function takesForms(declared: Declared | undefined): boolean {
  const elicitation = declared?.capabilities?.elicitation as { form?: unknown; url?: unknown } | undefined;
  return typeof elicitation === 'object' && elicitation !== null && (elicitation.form !== undefined || elicitation.url === undefined);
}

/** A request's body as JSON, or undefined when it isn't. */
function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/**
 * What an assistant asked for, as the log says it, such as `mcp: Claude
 * tools/call act`: the method, and the tool when it's a plain name, never the
 * arguments or anything else a person wrote. An address can hold a skill's
 * name or a file's path, so it's only `skill` or `resource`, unless it's
 * Homing's own approval card, and what's asked of skills is only `skill`.
 * Undefined for what isn't logged.
 */
function askedFor(sent: unknown, assistant: string): string | undefined {
  const message = sent as { method?: unknown; params?: { name?: unknown; uri?: unknown } } | null | undefined;
  const plain = (value: unknown): value is string => typeof value === 'string' && /^[\w:/.-]{1,200}$/.test(value);
  if (!plain(message?.method) || message.method.startsWith('notifications/')) return undefined;
  const { name, uri } = message.params ?? {};
  const what =
    message.method === 'tools/call'
      ? plain(name) && name
      : message.method.startsWith('skills/')
        ? (name !== undefined || uri !== undefined) && 'skill'
        : uri !== undefined && (uri === approvalCard ? approvalCard : typeof uri === 'string' && /^skill:/i.test(uri) ? 'skill' : 'resource');
  return `mcp: ${assistant} ${message.method}${what ? ` ${what}` : ''}`;
}

/**
 * A response as it was, which tells, once, how many bytes its answer held when
 * Homing has handed all of it over, or its reader stopped: how long Homing
 * took over a request and how large its answer was, without looking at any of
 * it. Cancelled says the answer never reached the client: its reader stopped,
 * or the request's signal says the client went away.
 */
function measured(response: Response, signal: AbortSignal, tell: (bytes: number, cancelled: boolean) => void): Response {
  if (!response.body) {
    tell(0, signal.aborted);
    return response;
  }
  let bytes = 0;
  let told = false;
  const done = (stopped: boolean) => {
    if (!told) tell(bytes, stopped || signal.aborted);
    told = true;
  };
  const reader = response.body.getReader();
  const counted = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done: ended, value } = await reader.read();
      if (ended) {
        done(false);
        return controller.close();
      }
      bytes += value.byteLength;
      controller.enqueue(value);
    },
    cancel(reason) {
      done(true);
      return reader.cancel(reason);
    },
  });
  return new Response(counted, response);
}

/**
 * Runs a step in keeping a call's record, so that nothing going wrong there
 * ever fails or changes the call: it says so in one line, by the error's kind
 * alone, and the record is dropped.
 */
function recording<T>(step: () => T): T | undefined {
  try {
    return step();
  } catch (error) {
    console.error(`Keeping the record of an assistant’s call went wrong, so it was dropped: ${error instanceof Error ? error.name : typeof error}`);
    return undefined;
  }
}

/** Where Homing is reached, which decides the host names it answers to. */
export const configuredUrl = process.env.HOMING_URL ? new URL(process.env.HOMING_URL) : undefined;

function isLocal(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

// Anyone could sign sessions with this one, so only a server that is reached
// at localhost and listens there alone may use it, as when developing Homing.
export const developmentSecret = 'homing-development-secret-for-localhost-only';

function secretFor(url: URL | undefined, host: string | undefined): string {
  const secret = process.env.HOMING_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (!secret && (!url || isLocal(url)) && ['127.0.0.1', 'localhost', '::1'].includes(host ?? '')) return developmentSecret;
  throw new Error(
    'Homing needs a secret of its own to sign people in. Set HOMING_SECRET to at least 32 random characters, ' +
      'such as the output of `openssl rand -base64 32`, and keep it. See docs/deployment.md.',
  );
}

/** The proxies whose X-Forwarded-For Homing believes, from addresses and ranges like `10.0.0.0/8`. */
function trustedProxies(list = ''): BlockList {
  const trusted = new BlockList();
  for (const entry of list.split(',').map((item) => item.trim()).filter(Boolean)) {
    const [address, prefix] = entry.split('/');
    const version = isIP(address);
    if (!version) throw new Error(`HOMING_TRUSTED_PROXIES has ${entry}, which isn't an IP address or range.`);
    if (prefix) trusted.addSubnet(address, Number(prefix), version === 6 ? 'ipv6' : 'ipv4');
    else trusted.addAddress(address, version === 6 ? 'ipv6' : 'ipv4');
  }
  return trusted;
}

/**
 * Who a request comes from: the address of the connection, or, when that is
 * a proxy Homing trusts, the address the proxy says it forwarded for.
 */
function clientAddress(req: IncomingMessage, trusted: BlockList): string {
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  const plain = (address?: string) => address?.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  const isTrusted = (address: string) => isIP(address) > 0 && trusted.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
  let address = plain(req.socket.remoteAddress);
  while (address && isTrusted(address) && forwarded.length) address = plain(forwarded.pop());
  return address && isIP(address) ? address : '';
}

// Migrations run as a separate step before this, so the server never holds the admin role.
if (import.meta.main) {
  const sql = connect();
  const port = Number(process.env.PORT ?? 4100);
  const homing = await startServer(sql, { port, host: process.env.HOST ?? '127.0.0.1' });
  console.log(`Homing is running at ${homing.url}, with MCP at ${new URL('/mcp', homing.url)}`);
  if (process.env.SLACK_CLIENT_ID?.trim()) {
    console.log('SLACK_CLIENT_ID isn’t used any more: each person sets up Slack for their workspace when they add Slack in Connections. Connections made with it keep working. See docs/deployment.md.');
  }
  const link = await setupLink(sql, homing.url);
  if (link) {
    console.log(`\nCreate the first account with this link. It also looks after this Homing, and works for an hour:\n\n  ${link}\n\nRestart Homing for a new link.\n`);
  }
}

/**
 * At most this many tries from one address in a window, such as joining with an invite, so an
 * invite link can't be used to check many email addresses for accounts, or sending files to links.
 */
function limiter(tries: number, windowMs: number): (address: string) => boolean {
  const wait = waiting(tries, windowMs);
  return (address) => wait(address) === 0;
}

/** How long one waits before trying once more, in milliseconds, at most so many tries in the window, or 0 for now, which counts the try. */
function waiting(tries: number, windowMs: number): (key: string) => number {
  const seen = new Map<string, number[]>();
  return (key) => {
    const now = Date.now();
    const recent = (seen.get(key) ?? []).filter((at) => now - at < windowMs);
    if (recent.length >= tries) return recent[0] + windowMs - now;
    recent.push(now);
    seen.set(key, recent);
    if (seen.size > 10_000) seen.delete(seen.keys().next().value!);
    return 0;
  };
}
