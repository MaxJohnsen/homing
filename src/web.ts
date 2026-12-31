import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { isAPIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import type { Pool } from 'pg';
import postgres from 'postgres';
import { connectedAssistants, disconnectAssistant } from './assistants.ts';
import { clientAddressHeader, joinWithPassword, mcpResource, saveTicket, signedInRecently, type Auth } from './auth.ts';
import { AccessDenied, withPrincipal, type Principal, type Sql } from './db.ts';
import { emails, type Mailer } from './email.ts';
import { createInvite, findInvite, newTicket } from './invites.ts';
import { handleAppApi } from './app-api.ts';
import type { Catalog } from './catalog.ts';
import type { Connectors } from './connectors.ts';
import { addDocument, alreadySaid, documentBytes, DocumentRefused, fileText, problemSaid, type Problem, type Uploads } from './documents.ts';
import { quoted } from './framing.ts';
import type { Model } from './model.ts';
import { afterDecision } from './notify.ts';
import { decide, proposalData, readProposal, Undecidable, withdraw } from './proposals.ts';
import { approveRun, settleRun } from './running.ts';
import { approveSend, discardUnsent, lookAtSend, settleSend, TextRefused } from './sending.ts';
import { accountFinder } from './people.ts';
import { accessibleSpaces, SpaceRefused, type Who } from './spaces.ts';
import type { Vault } from './vault.ts';

/** What the web app's requests need from the server. */
export interface App {
  sql: Sql;
  auth: Auth;
  /** Sign-in's own connection, as homing_auth. */
  authPool: Pool;
  url: URL;
  /** Sends email, if Homing has a way to. */
  mailer?: Mailer;
  /** Whether a client address may try once more, for endpoints that could be tried over and over. */
  limit: (address: string) => boolean;
  /** Seals and opens the credentials of connections. */
  vault: Vault;
  /** The systems people connect to, such as Microsoft 365, set up or not. */
  connectors: Connectors;
  /** The services Homing offers by name, each reached by a connector of its own or its MCP server. */
  catalog: Catalog;
  /** Homing's own model, for learning, if it has one. */
  model?: Model;
  /** Links to send a document's file to, once each. */
  uploads: Uploads;
  /**
   * Whether a client address may send one more file to a link, apart from joining, generous enough
   * for a folder of transcripts, so an office's uploads never keep anyone from joining.
   */
  uploadLimit: (address: string) => boolean;
  /** Whether a person may have Homing ask a service's server once more, adding it or signing in to it, which Homing limits to ten times an hour. */
  serviceLimit: (person: string) => boolean;
  /** How long a person waits before Homing asks one of their services, by its connection, once more, lists and calls, 600 an hour, or 0 for now. */
  asks: (connection: string) => number;
}

// One plain address, nothing a mail program could read as a name and another address.
const emailPattern = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

/** Homing's own endpoints for its pages. Sign-in itself is Better Auth's, under /api/auth. */
export async function handleApi(app: App, req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const headers = fromNodeHeaders(req.headers);

  // A document's file, sent to the link Homing gave for it, by an assistant or the app: no cookie.
  const document = /^\/api\/documents\/([\w-]+)$/.exec(path);
  if (document && req.method === 'PUT') return receiveDocument(app, req, res, document[1]);

  if (req.method === 'POST' && headers.get('origin') !== app.url.origin) {
    return json(res, 403, { message: 'Requests must come from Homing itself.' });
  }

  if (req.method === 'POST' && path === '/api/invite') {
    const { token } = await readJson(req);
    const invite = typeof token === 'string' ? await findInvite(app.sql, token) : undefined;
    if (!invite) return json(res, 410, { message: 'This invite has expired or was already used.' });
    return json(res, 200, invite);
  }

  if (req.method === 'POST' && path.startsWith('/api/join') && !app.limit(String(req.headers[clientAddressHeader] ?? ''))) {
    return json(res, 429, { message: 'Too many tries. Wait a few minutes and try again.' });
  }

  if (req.method === 'POST' && path === '/api/join') {
    const body = await readJson(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const token = typeof body.token === 'string' ? body.token : '';
    if (await app.auth.api.getSession({ headers })) {
      return json(res, 409, { code: 'SIGNED_IN', message: 'Sign out first to create a new account with this invite.' });
    }
    const invite = await findInvite(app.sql, token);
    if (!invite) return json(res, 410, { message: 'This invite has expired or was already used.' });
    if (!name || name.length > 200) return json(res, 400, { field: 'name', message: 'Enter your name.' });
    if (!emailPattern.test(email)) return json(res, 400, { field: 'email', message: 'Enter an email address, like ana@example.com.' });
    const context = await app.auth.$context;
    if (await context.internalAdapter.findUserByEmail(email)) {
      return json(res, 409, { field: 'email', message: 'There is already an account with this email. Sign in instead.' });
    }
    return json(res, 200, { ticket: await saveTicket(app.auth, newTicket(invite, { token, name, email })) });
  }

  if (req.method === 'POST' && path === '/api/join/password' && passwords(app)) {
    const { ticket, password } = await readJson(req);
    if (typeof ticket !== 'string' || typeof password !== 'string') return json(res, 400, { message: 'Enter a password.' });
    try {
      const joined = await joinWithPassword(app.auth, app.authPool, app.sql, ticket, password);
      const signedIn = await app.auth.api.signInEmail({ body: { email: joined.email, password }, headers, asResponse: true });
      res.setHeader('set-cookie', signedIn.headers.getSetCookie());
      return json(res, signedIn.status, {});
    } catch (error) {
      return refused(res, error, 'password');
    }
  }

  if (req.method === 'GET' && path === '/api/sign-in-options') {
    // Without email, whoever runs Homing gives people a sign-in link when they need one.
    return json(res, 200, { passwords: passwords(app), recovery: app.mailer ? 'email' : 'operator' });
  }

  if (req.method === 'GET' && path === '/api/me') {
    const session = await app.auth.api.getSession({ headers });
    if (!session) return json(res, 401, { message: 'Sign in first.' });
    const [person] = await withPrincipal(app.sql, { person: session.user.id }, ({ tx }) => tx<{ name: string; instanceAdmin: boolean }[]>`
      select name, instance_admin from people where id = ${session.user.id}::uuid
    `);
    const passkeys = await app.auth.api.listPasskeys({ headers });
    const accounts = await app.auth.api.listUserAccounts({ headers });
    return json(res, 200, {
      name: person?.name ?? session.user.name,
      email: session.user.email,
      emailVerified: session.user.emailVerified,
      canEmail: Boolean(app.mailer),
      instanceAdmin: person?.instanceAdmin ?? false,
      passwords: passwords(app),
      password: accounts.some((account) => account.providerId === 'credential'),
      passkeys: passkeys.map(({ id, name, createdAt }) => ({ id, name: name ?? null, createdAt })),
      assistants: await connectedAssistants(app.authPool, session.user.id),
      mcpUrl: mcpResource(app.url),
    });
  }

  if (req.method === 'POST' && path === '/api/account/password' && passwords(app)) {
    const session = await app.auth.api.getSession({ headers });
    if (!session) return json(res, 401, { message: 'Sign in first.' });
    const [person] = await withPrincipal(app.sql, { person: session.user.id }, ({ tx }) => tx<{ instanceAdmin: boolean }[]>`
      select instance_admin from people where id = ${session.user.id}::uuid
    `);
    if (person?.instanceAdmin) {
      return json(res, 403, { message: 'The account that looks after Homing signs in only with passkeys.' });
    }
    if (!signedInRecently(session.session)) return json(res, 403, { code: 'SIGN_IN_AGAIN', message: 'Sign in again first.' });
    const { password } = await readJson(req);
    if (typeof password !== 'string') return json(res, 400, { field: 'password', message: 'Enter a password.' });
    try {
      await app.auth.api.setPassword({ body: { newPassword: password }, headers });
      return json(res, 200, {});
    } catch (error) {
      return refused(res, error, 'password');
    }
  }

  if (req.method === 'POST' && path === '/api/invites') {
    const session = await app.auth.api.getSession({ headers });
    if (!session) return json(res, 401, { message: 'Sign in first.' });
    const { email } = await readJson(req);
    const address = typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : undefined;
    if (address && !emailPattern.test(address)) return json(res, 400, { field: 'email', message: 'Enter an email address, like ana@example.com.' });
    if (address && !app.mailer) return json(res, 400, { field: 'email', message: 'Homing can’t send email. Copy the link instead.' });
    try {
      const invite = await withPrincipal(app.sql, { person: session.user.id, direct: true }, (s) => createInvite(s, app.url, address));
      if (!address) return json(res, 200, { ...invite, emailed: false });
      // An emailed invite verifies the address it is accepted with, so its link
      // goes only to that address, not to whoever sent it.
      await app.mailer!(emails.invite(address, invite.link, session.user.name));
      return json(res, 200, { expiresAt: invite.expiresAt, emailed: true, to: address });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') {
        return json(res, 403, { message: 'Only the person who looks after Homing invites people.' });
      }
      throw error;
    }
  }

  if (req.method === 'POST' && path === '/api/assistants/disconnect') {
    const session = await app.auth.api.getSession({ headers });
    if (!session) return json(res, 401, { message: 'Sign in first.' });
    const { clientId } = await readJson(req);
    if (typeof clientId !== 'string' || !(await disconnectAssistant(app.authPool, session.user.id, clientId))) {
      return json(res, 404, { message: 'That assistant isn’t connected.' });
    }
    return json(res, 200, {});
  }

  if (await handleAppApi(app, req, res, path, headers)) return;

  const withdrawing = /^\/api\/proposals\/([0-9a-f-]{36})\/withdraw$/i.exec(path);
  if (withdrawing && req.method === 'POST') {
    const session = await app.auth.api.getSession({ headers });
    if (!session) return json(res, 401, { message: 'Sign in first.' });
    const person = session.user.id;
    try {
      // The person themselves, directly: withdrawing ends it and never decides it.
      const id = withdrawing[1].toLowerCase();
      const withdrawn = await withPrincipal(app.sql, { person, direct: true }, (s) => withdraw(s, id));
      if (!withdrawn) return json(res, 404, { message: 'There’s nothing of yours to withdraw here.' });
      // An email that waited leaves no draft behind, once the withdrawal holds.
      await discardUnsent(app, person, id).catch((error: unknown) => console.error(error));
      const now = await withPrincipal(app.sql, { person }, (s) => readProposal(s, id));
      return json(res, 200, { person: session.user.name, proposal: proposalData(now ?? withdrawn) });
    } catch (error) {
      if (error instanceof Undecidable) return json(res, error.reason === 'expired' ? 410 : 409, { code: error.reason.toUpperCase(), message: error.message });
      throw error;
    }
  }

  const proposal = /^\/api\/proposals\/([0-9a-f-]{36})(\/decide)?$/i.exec(path);
  if (proposal && (req.method === 'GET' ? !proposal[2] : req.method === 'POST' && proposal[2])) {
    const session = await app.auth.api.getSession({ headers });
    if (!session) return json(res, 401, { message: 'Sign in first.' });
    const person = session.user.id;
    const id = proposal[1].toLowerCase();
    const missing = { message: 'There’s nothing for you to decide here.' };

    if (req.method === 'GET') {
      // A send is settled first, as it ended: what the person took over ends, such as an email changed in Outlook or a message they
      // answered themselves, one left unsettled is settled by checking,
      // never by sending, and one that won't go leaves no draft.
      await lookAtSend(app, person, id);
      await settleSend(app, person, id).catch((error: unknown) => console.error(error));
      await settleRun(app, person, id).catch((error: unknown) => console.error(error));
      await discardUnsent(app, person, id).catch((error: unknown) => console.error(error));
      // Signed in, the person deciding sees whether an email has an account (spec §1, #31).
      const found = await withPrincipal(app.sql, { person }, (s) => readProposal(s, id, accountFinder(app.authPool)));
      return found ? json(res, 200, { person: session.user.name, proposal: proposalData(found) }) : json(res, 404, missing);
    }

    const body = await readJson(req);
    if (typeof body.approve !== 'boolean') return json(res, 400, { message: 'Approve or reject it.' });
    try {
      // Deciding is a person acting directly, never their assistant. An email is sent, and a tool run, outside any transaction.
      const shown = typeof body.shown === 'string' ? body.shown : undefined;
      // For a message, the text as the person set it on the page, which is what goes.
      const text = typeof body.text === 'string' ? body.text : undefined;
      const sent = body.approve === true ? await approveSend(app, person, id, { shown, text }) : 'not a send';
      const ran = body.approve === true && sent === 'not a send' ? await approveRun(app, person, id, { shown, always: body.always === true }) : 'not a run';
      const decided = sent !== 'not a send' ? sent : ran !== 'not a run' ? ran : await withPrincipal(app.sql, { person, direct: true }, (s) =>
        decide(s, id, {
          approve: body.approve as boolean,
          shown: typeof body.shown === 'string' ? body.shown : undefined,
          onlyHere: typeof body.onlyHere === 'boolean' ? body.onlyHere : undefined,
          space: spaceAsSet(body.space),
          share: shareAsSet(body.share),
          findAccount: accountFinder(app.authPool),
        }),
      );
      if (!decided) return json(res, 404, missing);
      // Emailing the admins about a sent request, or the member about the outcome, comes after the decision holds,
      // and so does an email declined leaving no draft behind.
      await afterDecision(app, person, decided);
      await discardUnsent(app, person, id).catch((error: unknown) => console.error(error));
      const now = await withPrincipal(app.sql, { person }, (s) => readProposal(s, id, accountFinder(app.authPool)));
      return json(res, 200, { person: session.user.name, proposal: proposalData(now ?? decided) });
    } catch (error) {
      // A text the person set that can't go is said under its field.
      if (error instanceof TextRefused) return json(res, 400, { field: 'text', message: error.message });
      if (error instanceof Undecidable) return json(res, error.reason === 'expired' ? 410 : 409, { code: error.reason.toUpperCase(), message: error.message });
      if (error instanceof SpaceRefused) return json(res, error.status, { field: error.field, message: error.message });
      if (error instanceof AccessDenied || (error instanceof postgres.PostgresError && error.code === '42501')) {
        return json(res, 403, { message: 'You can’t make this change any more, so nothing changed.' });
      }
      throw error;
    }
  }

  return json(res, 404, { message: 'Not found.' });
}

/** A suggested space as the person set it before creating it, or undefined to create it as suggested. */
/** Where a shared space goes and what becomes of its rules, as the person set them on the decision page. */
function shareAsSet(value: unknown): { in: string | null; closed: boolean; rules: 'keep' | 'share' | 'drop' } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const share = value as Record<string, unknown>;
  const rules = (['keep', 'share', 'drop'] as const).find((choice) => choice === share.rules);
  if (!rules) throw new SpaceRefused('where', 'Choose what becomes of the rules that stop applying.');
  if (share.in !== null && (typeof share.in !== 'string' || !/^[0-9a-f-]{36}$/i.test(share.in))) throw new SpaceRefused('where', 'Choose where the space goes.');
  return { in: share.in === null ? null : (share.in as string).toLowerCase(), closed: share.closed === true, rules };
}

function spaceAsSet(value: unknown): { name?: string; who?: Who; in?: string | null; closed?: boolean } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const space = value as Record<string, unknown>;
  const set: { name?: string; who?: Who; in?: string | null; closed?: boolean } = {};
  if (typeof space.name === 'string') set.name = space.name;
  if (space.who === 'just me' || space.who === 'with others') set.who = space.who;
  if (space.in === null) set.in = null;
  else if (space.in !== undefined) {
    if (typeof space.in !== 'string' || !/^[0-9a-f-]{36}$/i.test(space.in)) throw new SpaceRefused('where', 'Choose where the space goes.');
    set.in = space.in.toLowerCase();
  }
  if (typeof space.closed === 'boolean') set.closed = space.closed;
  return set;
}

const dist = new URL('../web/dist/app/', import.meta.url);

/**
 * The pages outside the app, and the app's own screens. Each one loads the same single-page app.
 * Connections has the person's own list, adding one, from Homing's list of services or by address,
 * each connection's page, and where it's used.
 */
const pages = new Set(['/sign-in', '/setup', '/join', '/connect', '/recover', '/', '/waiting', '/account', '/admin']);
const screens = /^\/(search|changes|spaces\/new|spaces\/import|spaces\/[0-9a-f-]{36}(\/(pages|collections|sources|rules|skills|tasks|members|connections|settings))?|(pages|sources|proposals|skills)\/[0-9a-f-]{36}|connections(\/add(\/[a-z0-9-]+)?|\/[0-9a-f-]{36}(\/where)?)?)$/i;

const types: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** Serves the built web app, and sends someone who isn't signed in from Home to sign-in. */
export async function serveApp(app: App, req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' }).end();
    return;
  }

  if (path === '/') {
    const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) {
      res.writeHead(302, { location: '/sign-in' }).end();
      return;
    }
  }

  // Built files have a hash in their name, so they never change.
  const asset = /^\/assets\/[\w.-]+$/.test(path) || path === '/favicon.svg';
  const file = asset ? path.slice(1) : 'index.html';
  let body: Buffer;
  try {
    body = await readFile(new URL(file, dist));
  } catch {
    if (asset) {
      res.writeHead(404).end();
    } else {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end('The web app is not built. Run `npm run build:web`.\n');
    }
    return;
  }

  if (asset) {
    res.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'cache-control': path === '/favicon.svg' ? 'public, max-age=86400' : 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
  } else {
    res.writeHead(pages.has(path) || screens.test(path) ? 200 : 404, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
      'content-security-policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
  }
  res.end(req.method === 'HEAD' ? undefined : body);
}

function passwords(app: App): boolean {
  return app.auth.options.emailAndPassword?.enabled ?? false;
}

/** Answers with sign-in's own refusal, such as a password that's too short. */
function refused(res: ServerResponse, error: unknown, field?: string): void {
  if (!isAPIError(error)) throw error;
  const body = error.body as { code?: string; message?: string } | undefined;
  json(res, error.statusCode, {
    code: body?.code,
    message: body?.message ?? 'That didn’t work. Try again.',
    field: body?.code?.startsWith('PASSWORD') ? field : undefined,
  });
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

export async function readJson(req: IncomingMessage, most = 64 * 1024): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > most) throw new Error('request body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** How long a file may take to arrive. */
const arrivalTime = 60_000;

/**
 * A file sent to a link: `PUT /api/documents/<token>`, without a cookie. It's checked in this order:
 * how often the address tries, the size it says it has, which leaves the link unused, then the link
 * is used up, the file is read into memory, never more than one byte past the bound, within a
 * minute, and must be text in UTF-8. Then it's kept as the person, with the assistant that asked, if
 * any, which checks again that they can still open the space. Every answer is one plain sentence,
 * never anything from the file.
 */
async function receiveDocument(app: App, req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
  const say = (status: number, text: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(`${text}\n`);
  };
  if (!app.uploadLimit(String(req.headers[clientAddressHeader] ?? ''))) return say(429, 'Too many tries. Wait a few minutes and try again.');
  const tooLarge = 'That file is larger than Homing keeps as a document, 1 MB. Nothing was kept.';
  if (Number(req.headers['content-length'] ?? 0) > documentBytes) {
    res.setHeader('connection', 'close');
    return say(413, tooLarge);
  }
  const link = await app.uploads.take(token);
  if (!link) {
    res.setHeader('connection', 'close');
    return say(410, 'This link has expired or was already used. Ask for a new one with document.add.');
  }
  const assistant = link.agent !== null;
  const body = await readBody(req);
  if (body === 'gone') return;
  if (body === 'too large' || body === 'too slow') {
    res.setHeader('connection', 'close');
    return body === 'too large' ? say(413, tooLarge) : say(408, 'That file took too long to arrive. Try again on a steadier connection.');
  }
  // Kept exactly as it was sent, a byte order mark too.
  const content = fileText(body);
  if ('refused' in content) {
    return say(422, content.refused === 'empty'
      ? 'That file is empty. Nothing was kept.'
      : 'That isn’t plain text. Homing keeps text files in UTF-8 for now, not PDF, Word or other formats: save its text as .txt, as UTF-8, and ask for a new link. Nothing was kept.');
  }
  const { text } = content;
  const principal: Principal = link.agent ? { person: link.person, agent: link.agent } : { person: link.person };
  const to = assistant ? 'assistant' : 'person';
  type Kept = { where: string } & ({ refused: Problem } | Awaited<ReturnType<typeof addDocument>>);
  const kept = await withPrincipal(app.sql, principal, async (s): Promise<Kept> => {
    const [space] = await s.tx<{ name: string; personal: boolean }[]>`
      select name, private_to is not null and parent_id is null as personal from spaces where id = ${link.space}::uuid and id in (${accessibleSpaces(s)})
    `;
    if (!space) return { refused: { kind: 'space' }, where: '' };
    const where = space.personal ? (assistant ? 'the user’s personal space' : 'your personal space') : space.name;
    try {
      return { where, ...(await addDocument(s, { spaceId: link.space, name: link.name, text, replaces: link.replaces })) };
    } catch (error) {
      if (error instanceof DocumentRefused) return { refused: error.problem, where };
      throw error;
    }
  });
  if ('refused' in kept) {
    const { kind } = kept.refused;
    return say(kind === 'space' ? 403 : kind === 'words' || kind === 'name' || kind === 'type' ? 422 : 409, `${problemSaid(kept.refused, kept.where, to)} Nothing was kept.`);
  }
  const { document, where } = kept;
  const location = { location: `/sources/${document.id}` };
  if (kept.added) {
    return say(201, assistant
      ? `Kept ${quoted(document.name)} in ${where} as source:${document.id}, ${kept.length.toLocaleString('en-US')} characters, private to the user. \`search\` finds what’s in it, and \`read\` opens it.`
      : `Kept ${quoted(document.name)} in ${where}, only for you.`, location);
  }
  return say(document.removedAt ? 409 : 200, alreadySaid(document, where, to), location);
}

/** A request's body in memory, stopping one byte past what a document holds, within a minute, or why not. */
function readBody(req: IncomingMessage): Promise<Buffer | 'too large' | 'too slow' | 'gone'> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = (why: Buffer | 'too large' | 'too slow' | 'gone') => {
      clearTimeout(timer);
      req.off('data', data).off('end', end).off('error', gone);
      if (!Buffer.isBuffer(why)) req.pause();
      resolve(why);
    };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > documentBytes) return stop('too large');
      chunks.push(chunk);
    };
    const end = () => stop(Buffer.concat(chunks));
    const gone = () => stop('gone');
    const timer = setTimeout(() => stop('too slow'), arrivalTime);
    req.on('data', data).once('end', end).once('error', gone);
  });
}
