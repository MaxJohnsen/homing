// A stand-in for Google's sign-in, its token endpoint, OpenID Connect's
// userinfo and the Gmail API, which are outside Homing. It keeps Google's side
// of the rules Homing relies on: a code works once, for a few minutes, only
// with the PKCE verifier it was issued for, the client's secret and the
// address it was issued to. A refresh gives no new refresh token. A person may
// untick a permission on Google's page, so a sign-in grants less than it asked
// for, and Google remembers what each account granted, which a sign-in that
// includes what was granted before gives again. Each token carries what was
// granted, and Gmail refuses a call it doesn't cover (403
// insufficientPermissions): reading takes any of Gmail's permissions to read,
// and a change takes gmail.modify or the whole mailbox's. It counts what it's
// asked, in requests and in Google's quota units, every change it's asked for
// too, and holds each account to the units Google gives a person in a minute.
//
// Gmail keeps a mailbox for each account: the labels Gmail makes and the
// owner's own, nested by /, and emails in threads, each with its labels,
// drafts among them, and a MIME body: plain text, HTML or both, in a character
// set of its own, with attachments, images shown in the text and emails
// attached whole. It lists a mailbox's emails as messages.list does: newest
// first, ids and thread ids only, a page at a time with a token for the next,
// by the operators of Gmail's search Homing sends in q, by labels, and without
// spam and trash unless asked. It gives an email as metadata, with only the
// headers asked for, or whole, with its MIME tree, in which each file, and
// text when told to, is kept apart by an id that differs in every answer; a
// thread with every email in it, spam and trash too; what was kept apart, by
// that id; the mailbox's labels, its profile, and the addresses it sends as,
// each with its signature. It takes a batch of up to 100 of those reads,
// answered in an order of its own. It changes an email's labels, puts it in
// Trash and takes it out again, one email at a time. Its headers can come as
// RFC 2047's encoded words. It can be told to answer badly, slowly, or with
// rate limits, to do a change and lose its answer on the way back, and to
// refuse refreshing an account's sign-in.

import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
import type { GoogleSettings } from '../src/google.ts';

/** Someone's Google account: one in a Workspace organization, by its domain, or a personal one. */
export interface Account {
  sub: string;
  address: string;
  name: string;
  /** Its organization's domain, for a Workspace account; none for a personal one. */
  hd?: string;
  /** An account without Gmail, such as one for Google's other services only. */
  noMailbox?: boolean;
}

/** Someone an email is from or to. */
export interface Person {
  name: string;
  address: string;
}

/** An email, as someone sends it to an account, or as the account keeps one of its own. */
export interface Email {
  from: Person;
  to?: Person[];
  cc?: Person[];
  bcc?: Person[];
  subject: string;
  /** Its text, as plain text, HTML, or both as a choice of forms. */
  text?: string;
  html?: string;
  at: Date;
  /** Its thread, by the thread's id, by default one of its own, whose id is the email's, as Gmail's first email's is. */
  thread?: string;
  /**
   * Its labels: by Gmail's id for one it makes, such as SENT, SPAM or CATEGORY_PROMOTIONS, or by the
   * name of one of its owner's, such as Clients/Acme, made when it's new. By default the inbox's, as
   * a new email has them: INBOX, UNREAD and CATEGORY_PERSONAL.
   */
  labels?: string[];
  /** A draft, not sent: labeled DRAFT, with an id of its own as a draft. */
  draft?: boolean;
  attachments?: Attachment[];
  /** The character set its text is in, UTF-8 by default. */
  charset?: 'utf-8' | 'iso-8859-1';
  /** Its names and subject as RFC 2047's encoded words, as a mail program may write any that isn't plain ASCII. */
  encoded?: boolean;
}

/** Something attached to an email. */
export interface Attachment {
  name: string;
  /** Its bytes, by default 2,048 of them. */
  content?: string | Uint8Array;
  /** Its size as Gmail gives it, when it says something else than its bytes. */
  size?: number;
  type?: string;
  /** For an image shown in the text, the content id its HTML names it by. */
  contentId?: string;
  /** An email attached whole, message/rfc822. */
  email?: boolean;
}

/** An email in a mailbox: its id, its thread's, its labels by id, when Gmail received it, and its id as a draft. */
export interface Kept extends Email {
  id: string;
  threadId: string;
  labelIds: string[];
  draftId?: string;
}

/** A label as Gmail lists it. */
interface Label {
  id: string;
  name: string;
  type: 'system' | 'user';
}

/** An address an account sends as, as Gmail's settings list it, with the signature its own app adds to new mail, as HTML. */
interface SendAs {
  sendAsEmail: string;
  displayName: string;
  replyToAddress: string;
  signature: string;
  isPrimary: boolean;
  isDefault: boolean;
}

/** A mailbox's labels and emails. */
interface Mailbox {
  labels: Label[];
  emails: Kept[];
}

/** A part of an email's MIME tree, before Gmail gives it: its type, file name, headers, and its bytes or the parts it holds. */
interface Built {
  mimeType: string;
  filename: string;
  headers: { name: string; value: string }[];
  bytes?: Buffer;
  parts?: Built[];
  /** Kept apart, by an id Gmail gives in each answer, as a file is. */
  apart?: boolean;
}

/** The labels Gmail makes in every mailbox. */
const systemLabels = ['INBOX', 'SENT', 'DRAFT', 'SPAM', 'TRASH', 'UNREAD', 'STARRED', 'IMPORTANT', 'CHAT', 'CATEGORY_PERSONAL', 'CATEGORY_SOCIAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];

/** Gmail's permissions for reading mail, any of which reads it. */
const reading = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/'];

/** Permissions about signing in, which a person can't untick on Google's page. */
const signingIn = new Set(['openid', 'email', 'profile']);

/** How Google names email and profile in its token's answer. */
const answered: Record<string, string> = { email: 'https://www.googleapis.com/auth/userinfo.email', profile: 'https://www.googleapis.com/auth/userinfo.profile' };

/** How Gmail answers a request badly, with a 200 all the same. */
export type Badly = 'cut short' | 'not JSON' | 'not what Google documents';

/** Gmail's permissions for changing mail, either of which changes it. */
const modifying = ['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/'];

/** What each call costs in Google's quota units, as Google lists them since 1 May 2026. */
function unitsOf(path: string, format: string | null, method = 'GET'): number {
  if (method === 'POST') return /\/trash$/.test(path) ? 20 : 5;
  if (/^\/gmail\/v1\/users\/me\/messages$/.test(path)) return 5;
  if (/^\/gmail\/v1\/users\/me\/messages\/[^/]+$/.test(path)) return format === 'full' || format === 'raw' || format === null ? 60 : 20;
  if (/^\/gmail\/v1\/users\/me\/threads\/[^/]+$/.test(path)) return format === 'full' || format === null ? 120 : 40;
  if (/^\/gmail\/v1\/users\/me\/messages\/[^/]+\/attachments\/[^/]+$/.test(path)) return 20;
  if (/^\/gmail\/v1\/users\/me\/threads$/.test(path)) return 10;
  return 1;
}

/** Google's error, as its APIs give one. */
function failure(code: number, status: string, reason: string, message: string, details?: unknown[]) {
  return { error: { code, message, errors: [{ message, domain: 'global', reason }], status, ...(details && { details }) } };
}

const notFound = { status: 404, body: failure(404, 'NOT_FOUND', 'notFound', 'Requested entity was not found.') };
const badRequest = (message = 'Invalid argument') => ({ status: 400, body: failure(400, 'INVALID_ARGUMENT', 'invalidArgument', message) });

/** Gmail's answer to a call the token's permissions don't cover. */
const insufficient = {
  status: 403,
  body: failure(403, 'PERMISSION_DENIED', 'insufficientPermissions', 'Request had insufficient authentication scopes.', [
    { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', domain: 'googleapis.com' },
  ]),
};

/** Its answer once an account spent the units Google gives it in a minute. */
const quotaExceeded = { status: 429, body: failure(429, 'RESOURCE_EXHAUSTED', 'rateLimitExceeded', 'Quota exceeded for quota metric \'Queries\' per minute per user.') };

/** Its answer while it can't serve a mailbox: the status, or a 403 for being asked too often, saying how long to wait or not. */
function outageAnswer(outage: { status: number | 'rate limited'; retryAfter?: number }) {
  const headers = outage.retryAfter !== undefined ? { 'retry-after': String(outage.retryAfter) } : undefined;
  if (outage.status === 'rate limited') return { status: 403, body: failure(403, 'PERMISSION_DENIED', 'userRateLimitExceeded', 'User-rate limit exceeded.'), headers };
  return { status: outage.status, body: failure(outage.status, outage.status === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE', outage.status === 429 ? 'rateLimitExceeded' : 'backendError', 'Try again later.'), headers };
}

/** Text as Gmail's first words of an email give it: HTML's characters as entities. */
const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** HTML as the plain words in it, for Gmail's search and first words. */
const wordsOfHtml = (html: string) => html.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** A name or subject as RFC 2047's encoded word, in UTF-8 and base64. */
const encodedWord = (text: string) => `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;

/** A Gmail id: 16 hex digits. */
const hexId = () => randomBytes(8).toString('hex');

export class GoogleStandIn {
  readonly clientId = `${randomBytes(6).toString('hex')}-homing.apps.googleusercontent.test`;
  readonly secret = `GOCSPX-${randomBytes(18).toString('base64url')}`;
  /**
   * What it was asked: codes redeemed, refreshes, who signed in, and of Gmail, its requests, a batch
   * counting as one, its calls, each call in a batch counting on its own, the quota units they cost,
   * and lists, emails read as metadata and whole, threads, what was kept apart, labels, profiles,
   * addresses to send as and batches, and every change, whether it was made or not.
   */
  readonly asked = { codes: 0, refreshes: 0, userinfo: 0, requests: 0, calls: 0, units: 0, lists: 0, metadata: 0, full: 0, threads: 0, apart: 0, labels: 0, profiles: 0, sendAs: 0, batches: 0, changes: 0 };
  /** Every call to Gmail, a batch's on their own, by the account it was for, its method and path, and what it cost. */
  readonly called: { account: string; path: string; units: number }[] = [];
  /** What Homing searched for last, as Gmail got its q, and everything its last list asked. */
  lastSearch?: string;
  lastList?: URLSearchParams;
  /** What Homing asked for when it signed in last, as Google got it, and what it sent its last refresh. */
  lastSignIn?: URLSearchParams;
  lastRefresh?: URLSearchParams;
  /** Every token it handed out, so tests can look for them where they mustn't be. */
  readonly issued: string[] = [];
  /** How many units Google gives one person in a minute. */
  perMinute = 6_000;
  private readonly signing = generateKeyPairSync('rsa', { modulusLength: 2048 });
  private readonly codes = new Map<string, { account: Account; redirectUri: string; challenge: string; claims: Record<string, unknown>; scopes: string[]; expiresAt: number; used: boolean }>();
  private readonly refreshTokens = new Map<string, Account>();
  private readonly accessTokens = new Map<string, { account: Account; expiresAt: number; scopes: Set<string> }>();
  /** What each account granted Homing, by its id. */
  private readonly consent = new Map<string, Set<string>>();
  /** Accounts whose refresh tokens Google refuses, with its error, such as invalid_grant. */
  private readonly refusals = new Map<string, string>();
  private readonly mailboxes = new Map<string, Mailbox>();
  /** What's kept apart in an email, by the id Gmail gave it in one answer. */
  private readonly apart = new Map<string, { email: string; bytes: Buffer }>();
  /** Whether Gmail keeps an email's text apart too, as it may for a long one. */
  private textApart = false;
  /** Whether after: and before: take in the second they name, which Gmail doesn't document, rather than leave it out. */
  private datesInclude = false;
  /** The units each account spent, by when. */
  private readonly spent = new Map<string, { at: number; units: number }[]>();
  /** Accounts Gmail can't serve for now: the status, or a 403 for being asked too often, how long it says to wait, for which calls, and how many more times. */
  private readonly outages = new Map<string, { status: number | 'rate limited'; retryAfter?: number; only: RegExp; times: number }>();
  private readonly slowness = new Map<string, number>();
  private readonly badly = new Map<string, { how: Badly; only: RegExp }>();
  /** Accounts whose changes that match are made, and their answers lost on the way back, so many more times. */
  private readonly losing = new Map<string, { only: RegExp; times: number }>();
  /** The addresses each account sends as, by its id, as Gmail's settings list them. */
  private readonly aliases = new Map<string, SendAs[]>();
  /** How the ID token's issuer is written, as Google writes it either way. */
  private issuerAs: 'url' | 'host' = 'url';
  private refreshDelay = 0;
  private server?: Server;
  url!: string;

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ({ status, body, headers = {}, badly, text, lost }) => {
          // Done, and the connection dropped before a word of the answer.
          if (lost) return res.destroy();
          if (text !== undefined) return res.writeHead(status, headers).end(text);
          const json = JSON.stringify(badly === 'not what Google documents' ? { value: {} } : body);
          if (badly === 'not JSON') return res.writeHead(status, { 'content-type': 'text/html' }).end('<html><body>Something went wrong</body></html>');
          if (badly !== 'cut short') return res.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', ...headers }).end(json);
          // The whole length promised, half of it sent, and the connection dropped.
          res.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', 'content-length': String(Buffer.byteLength(json)) });
          res.write(json.slice(0, Math.floor(json.length / 2)));
          setTimeout(() => res.destroy(), 20);
        },
        () => res.writeHead(500).end(),
      );
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  close() {
    this.server?.closeAllConnections();
    return new Promise((resolve) => this.server?.close(resolve));
  }

  /** Homing's settings for this stand-in. */
  settings(): GoogleSettings {
    return { clientId: this.clientId, secret: this.secret, accounts: this.url, token: this.url, userinfo: this.url, api: this.url };
  }

  /**
   * The person signs in on Google's page at this address with an account, and allows Homing what it
   * asks for, or, with only, just those of it besides signing in, as when they untick reading their
   * mail: where Google sends their browser back to, with a code and the state.
   */
  signIn(address: string, account: Account, { only, expired = false, claims = {} }: { only?: string[]; expired?: boolean; claims?: Record<string, unknown> } = {}): string {
    const asked = new URL(address).searchParams;
    if (asked.get('response_type') !== 'code' || asked.get('code_challenge_method') !== 'S256' || asked.get('client_id') !== this.clientId || !asked.get('redirect_uri')) {
      throw new Error(`Google wouldn't sign in for ${address}`);
    }
    this.lastSignIn = asked;
    this.mailboxOf(account);
    const wanted = (asked.get('scope') ?? '').split(' ').filter(Boolean);
    const allowed = wanted.filter((scope) => signingIn.has(scope) || !only || only.includes(scope));
    // With what the account granted before, where the sign-in asks for that.
    const granted = new Set([...allowed, ...(asked.get('include_granted_scopes') === 'true' ? (this.consent.get(account.sub) ?? []) : [])]);
    this.consent.set(account.sub, new Set([...(this.consent.get(account.sub) ?? []), ...allowed]));
    const code = `4/0${randomBytes(24).toString('base64url')}`;
    this.codes.set(code, {
      account,
      redirectUri: asked.get('redirect_uri')!,
      challenge: asked.get('code_challenge')!,
      claims: { nonce: asked.get('nonce'), ...claims },
      scopes: [...granted],
      expiresAt: Date.now() + (expired ? -1000 : 10 * 60_000),
      used: false,
    });
    const back = new URL(asked.get('redirect_uri')!);
    back.search = new URLSearchParams({ state: asked.get('state')!, code, scope: [...granted].map((scope) => answered[scope] ?? scope).join(' '), authuser: '0', prompt: 'consent' }).toString();
    return back.toString();
  }

  /** The person says no on Google's page. */
  decline(address: string): string {
    const asked = new URL(address).searchParams;
    const back = new URL(asked.get('redirect_uri')!);
    back.search = new URLSearchParams({ error: 'access_denied', state: asked.get('state')! }).toString();
    return back.toString();
  }

  /** Google writes the ID token's issuer as its address, https:// and all, or as its host alone, as it does either way. */
  writeIssuerAs(how: 'url' | 'host') {
    this.issuerAs = how;
  }

  /** Google refuses the account's refresh tokens from now on, by default because the person revoked Homing's access. */
  refuse(account: Account, error = 'invalid_grant') {
    this.refusals.set(account.sub, error);
  }

  /** Google takes the account's refresh tokens again. */
  allow(account: Account) {
    this.refusals.delete(account.sub);
  }

  /** The account's owner withdraws some of what they granted Homing, and Gmail refuses it from then on, with tokens given before too. */
  withdraw(account: Account, scopes: string[]) {
    this.consent.set(account.sub, new Set([...(this.consent.get(account.sub) ?? [])].filter((scope) => !scopes.includes(scope))));
    for (const token of this.accessTokens.values()) if (token.account.sub === account.sub) for (const scope of scopes) token.scopes.delete(scope);
  }

  /** Expires every access token, so the next use needs a refresh. */
  expireAccess() {
    for (const token of this.accessTokens.values()) token.expiresAt = Date.now() - 1000;
  }

  /** Refreshing a sign-in takes this many milliseconds from now on, or no time again with 0. */
  slowRefresh(milliseconds: number) {
    this.refreshDelay = milliseconds;
  }

  /**
   * Someone sends the account an email, or it's in the account's mailbox already, such as one it sent
   * or a draft. Returns its id.
   */
  deliver(account: Account, email: Email): string {
    const mailbox = this.mailboxOf(account);
    const id = hexId();
    const labelIds = (email.labels ?? (email.draft ? ['DRAFT'] : ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'])).map((label) => this.labelOf(mailbox, label).id);
    if (email.draft && !labelIds.includes('DRAFT')) labelIds.push('DRAFT');
    mailbox.emails.push({ ...email, id, threadId: email.thread ?? id, labelIds, ...(email.draft && { draftId: `r${BigInt(`0x${randomBytes(8).toString('hex')}`)}` }) });
    return id;
  }

  /** An email in the account's mailbox as it is now, with its labels by name, or undefined once it's gone. */
  email(account: Account, id: string): (Kept & { labelNames: string[] }) | undefined {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((one) => one.id === id);
    return email && { ...email, labelNames: email.labelIds.map((label) => mailbox.labels.find((one) => one.id === label)?.name ?? label) };
  }

  /** The account's owner labels an email in Gmail, by the labels' ids or names, adding some and taking some off. Its id stays. */
  relabel(account: Account, id: string, add: string[], remove: string[] = []) {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((one) => one.id === id);
    if (!email) return;
    const removed = new Set(remove.map((label) => this.labelOf(mailbox, label).id));
    email.labelIds = [...new Set([...email.labelIds.filter((label) => !removed.has(label)), ...add.map((label) => this.labelOf(mailbox, label).id)])];
  }

  /** The account's owner deletes an email for good, past the trash. */
  deleteForGood(account: Account, id: string) {
    const mailbox = this.mailboxOf(account);
    mailbox.emails = mailbox.emails.filter((one) => one.id !== id);
  }

  /** Gmail keeps an email's text apart from now on, as it may for a long one, so it's asked for by its id, or in the email again. */
  keepTextApart(on = true) {
    this.textApart = on;
  }

  /** Gmail's after: and before: take in the second each names from now on, or leave it out again with false, as Google documents neither. */
  includeDateEnds(on = true) {
    this.datesInclude = on;
  }

  /**
   * Gmail can't serve the account's mailbox for now, for the calls that match, as "GET
   * /gmail/v1/users/me/threads/…", "POST /gmail/v1/users/me/messages/…/modify" or "POST
   * /batch/gmail/v1": with a status, such as 503 or 429, or a 403 for being asked too often, saying
   * how long to wait or not, so many times. Or serves it again with 0.
   */
  outage(account: Account, status: number | 'rate limited' = 503, retryAfter?: number, { only = /./, times = Infinity }: { only?: RegExp; times?: number } = {}) {
    if (status) this.outages.set(account.sub, { status, retryAfter, only, times });
    else this.outages.delete(account.sub);
  }

  /** The account's mailbox answers after this many milliseconds, or at once again with 0. */
  slow(account: Account, milliseconds: number) {
    this.slowness.set(account.sub, milliseconds);
  }

  /** The account's mailbox answers the calls that match with a 200 that's no answer, or as it should again without how. */
  answerBadly(account: Account, how?: Badly, only = /./) {
    if (how) this.badly.set(account.sub, { how, only });
    else this.badly.delete(account.sub);
  }

  /**
   * Gmail makes the changes to the account's mailbox that match, as "POST
   * /gmail/v1/users/me/messages/…/modify", and loses each answer on the way back, so many times.
   */
  loseAnswer(account: Account, only: RegExp = /./, times = 1) {
    this.losing.set(account.sub, { only, times });
  }

  /**
   * The addresses the account sends as, in Gmail's settings: its own, with its signature, as HTML, and
   * others besides, each with theirs. Its own is the default unless another is said to be.
   */
  sendAs(account: Account, { signature = '', others = [] }: { signature?: string; others?: { address: string; name?: string; signature?: string; default?: boolean }[] } = {}) {
    const fallback = !others.some((one) => one.default);
    this.aliases.set(account.sub, [
      { sendAsEmail: account.address, displayName: account.name, replyToAddress: '', signature, isPrimary: true, isDefault: fallback },
      ...others.map((one) => ({ sendAsEmail: one.address, displayName: one.name ?? '', replyToAddress: '', signature: one.signature ?? '', isPrimary: false, isDefault: one.default === true })),
    ]);
  }

  /** The calls made to Gmail for an account, as "GET /gmail/v1/users/me/messages/…" or "POST …/modify", a batch's on their own. */
  callsOf(account: Account): string[] {
    return this.called.filter((one) => one.account === account.sub).map((one) => one.path);
  }

  /** The quota units spent on an account's mailbox so far. */
  unitsSpent(account: Account): number {
    return this.called.filter((one) => one.account === account.sub).reduce((sum, one) => sum + one.units, 0);
  }

  private mailboxOf(account: Account): Mailbox {
    let mailbox = this.mailboxes.get(account.sub);
    if (!mailbox) {
      mailbox = { labels: systemLabels.map((id) => ({ id, name: id, type: 'system' as const })), emails: [] };
      this.mailboxes.set(account.sub, mailbox);
    }
    return mailbox;
  }

  /** A label by its id or its name, made as one of the owner's when it's new. */
  private labelOf(mailbox: Mailbox, named: string): Label {
    let label = mailbox.labels.find((one) => one.id === named || one.name === named);
    if (!label) {
      label = { id: `Label_${mailbox.labels.length + 1}${randomBytes(2).toString('hex')}`, name: named, type: 'user' };
      mailbox.labels.push(label);
    }
    return label;
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly; text?: string; lost?: boolean }> {
    const url = new URL(req.url ?? '/', this.url);
    const method = req.method ?? 'GET';
    let text = '';
    if (method === 'POST') for await (const chunk of req) text += chunk;
    if (method === 'POST' && url.pathname === '/token') return this.token(new URLSearchParams(text));
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const held = bearer ? this.accessTokens.get(bearer) : undefined;
    const unauthenticated = { status: 401, body: failure(401, 'UNAUTHENTICATED', 'authError', 'Request had invalid authentication credentials.') };
    if (method === 'GET' && url.pathname === '/v1/userinfo') {
      this.asked.userinfo++;
      if (!held || held.expiresAt < Date.now()) return unauthenticated;
      const { account } = held;
      return { status: 200, body: { sub: account.sub, name: account.name, given_name: account.name.split(' ')[0], email: account.address, email_verified: true, ...(account.hd && { hd: account.hd }) } };
    }
    const batching = method === 'POST' && url.pathname === '/batch/gmail/v1';
    const changing = method === 'POST' && !batching && url.pathname.startsWith('/gmail/v1/');
    if (!batching && !changing && !(method === 'GET' && url.pathname.startsWith('/gmail/v1/'))) return { status: 404, body: notFound.body };
    this.asked.requests++;
    if (changing) this.asked.changes++;
    if (!held || held.expiresAt < Date.now()) return unauthenticated;
    const delay = this.slowness.get(held.account.sub) ?? 0;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (batching) return this.batch(held, url, String(req.headers['content-type'] ?? ''), text);
    if (changing) return this.change(held, url, text);
    return this.call(held, `${url.pathname}${url.search}`);
  }

  /**
   * One change to a mailbox, as the token's account: refused when the token's permissions don't cover
   * it, when Gmail can't serve the mailbox, or once the account spent the units Google gives it in a
   * minute; otherwise made, and counted, and answered, unless its answer is lost on the way back.
   */
  private change(held: { account: Account; scopes: Set<string> }, url: URL, text: string): { status: number; body?: unknown; headers?: Record<string, string>; lost?: boolean } {
    const { account } = held;
    const path = url.pathname;
    if (!modifying.some((scope) => held.scopes.has(scope))) return insufficient;
    const outage = this.outages.get(account.sub);
    if (outage?.only.test(`POST ${path}`)) {
      if (--outage.times <= 0) this.outages.delete(account.sub);
      return outageAnswer(outage);
    }
    const units = unitsOf(path, null, 'POST');
    if (!this.spend(account, units)) return quotaExceeded;
    this.asked.calls++;
    this.asked.units += units;
    this.called.push({ account: account.sub, path: `POST ${path}`, units });
    const answer = this.changed(account, path, text);
    const losing = this.losing.get(account.sub);
    if (answer.status !== 200 || !losing?.only.test(`POST ${path}`)) return answer;
    if (--losing.times <= 0) this.losing.delete(account.sub);
    return { ...answer, lost: true };
  }

  /**
   * Gmail's changes to an email, as far as Homing makes them, by its id: its labels changed, those
   * asked for added and taken away, each a label the mailbox has, never what was sent or a draft, nor
   * any label of a draft; or put in Trash, its other labels kept, or taken out of it.
   */
  private changed(account: Account, path: string, text: string): { status: number; body: unknown } {
    const mailbox = this.mailboxOf(account);
    const found = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/(modify|trash|untrash)$/.exec(path);
    if (!found) return notFound;
    const id = decodeURIComponent(found[1]);
    if (!/^[0-9a-f]{1,32}$/.test(id)) return badRequest('Invalid id value');
    const email = mailbox.emails.find((one) => one.id === id);
    if (!email) return notFound;
    if (found[2] === 'trash') email.labelIds = [...new Set([...email.labelIds, 'TRASH'])];
    else if (found[2] === 'untrash') email.labelIds = email.labelIds.filter((label) => label !== 'TRASH');
    else {
      let asked: { addLabelIds?: unknown; removeLabelIds?: unknown };
      try {
        asked = JSON.parse(text);
      } catch {
        return badRequest('Invalid JSON payload received.');
      }
      const ids = (list: unknown) => (Array.isArray(list) && list.every((one) => typeof one === 'string') ? (list as string[]) : list === undefined ? [] : undefined);
      const [add, remove] = [ids(asked.addLabelIds), ids(asked.removeLabelIds)];
      if (!add || !remove) return badRequest('Invalid value at label ids');
      if ([...add, ...remove].some((label) => label === 'SENT' || label === 'DRAFT' || !mailbox.labels.some((one) => one.id === label))) return badRequest('Invalid label');
      if (email.labelIds.includes('DRAFT')) return badRequest('Labels can’t be applied to a draft');
      email.labelIds = [...new Set([...email.labelIds.filter((label) => !remove.includes(label)), ...add])];
    }
    return { status: 200, body: { id: email.id, threadId: email.threadId, labelIds: [...email.labelIds] } };
  }

  /** Whether the account has the units a call costs left in this minute, which it then spends. */
  private spend(account: Account, units: number): boolean {
    const now = Date.now();
    const lately = (this.spent.get(account.sub) ?? []).filter((one) => one.at > now - 60_000);
    if (lately.reduce((sum, one) => sum + one.units, 0) + units > this.perMinute) return false;
    this.spent.set(account.sub, [...lately, { at: now, units }]);
    return true;
  }

  /**
   * One call to Gmail, on its own or in a batch, as the token's account: refused when the token's
   * permissions don't cover it, when Gmail can't serve the mailbox, or once the account spent the
   * units Google gives it in a minute; otherwise answered, and counted.
   */
  private call(held: { account: Account; scopes: Set<string> }, asked: string): { status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly } {
    const url = new URL(asked, this.url);
    const { account } = held;
    if (!reading.some((scope) => held.scopes.has(scope))) return insufficient;
    const outage = this.outages.get(account.sub);
    if (outage?.only.test(`GET ${url.pathname}`)) {
      if (--outage.times <= 0) this.outages.delete(account.sub);
      return outageAnswer(outage);
    }
    const units = unitsOf(url.pathname, url.searchParams.get('format'));
    if (!this.spend(account, units)) return quotaExceeded;
    this.asked.calls++;
    this.asked.units += units;
    this.called.push({ account: account.sub, path: `GET ${url.pathname}`, units });
    const answer = this.gmail(account, url);
    const bad = this.badly.get(account.sub);
    return answer.status === 200 && bad?.only.test(`GET ${url.pathname}`) ? { ...answer, badly: bad.how } : answer;
  }

  /** Gmail's reads of a mailbox, as far as Homing uses them. */
  private gmail(account: Account, url: URL): { status: number; body: unknown } {
    const path = url.pathname;
    if (!path.startsWith('/gmail/v1/users/me/')) return { status: 403, body: failure(403, 'PERMISSION_DENIED', 'forbidden', 'Delegation denied.') };
    if (account.noMailbox) return { status: 400, body: failure(400, 'FAILED_PRECONDITION', 'failedPrecondition', 'Mail service not enabled') };
    const mailbox = this.mailboxOf(account);
    if (path === '/gmail/v1/users/me/profile') {
      this.asked.profiles++;
      return { status: 200, body: { emailAddress: account.address, messagesTotal: mailbox.emails.length, threadsTotal: new Set(mailbox.emails.map((one) => one.threadId)).size, historyId: '1000' } };
    }
    if (path === '/gmail/v1/users/me/settings/sendAs') {
      this.asked.sendAs++;
      const own: SendAs = { sendAsEmail: account.address, displayName: account.name, replyToAddress: '', signature: '', isPrimary: true, isDefault: true };
      return { status: 200, body: { sendAs: this.aliases.get(account.sub) ?? [own] } };
    }
    if (path === '/gmail/v1/users/me/labels') {
      this.asked.labels++;
      return { status: 200, body: { labels: mailbox.labels.map(({ id, name, type }) => ({ id, name, type, ...(type === 'user' && { messageListVisibility: 'show', labelListVisibility: 'labelShow' }) })) } };
    }
    if (path === '/gmail/v1/users/me/messages') return this.list(mailbox, url);
    const apart = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
    if (apart) {
      const kept = this.apart.get(decodeURIComponent(apart[2]));
      if (!mailbox.emails.some((one) => one.id === decodeURIComponent(apart[1])) || kept?.email !== decodeURIComponent(apart[1])) return notFound;
      this.asked.apart++;
      return { status: 200, body: { size: kept.bytes.length, data: kept.bytes.toString('base64url') } };
    }
    const format = url.searchParams.get('format') ?? 'full';
    if (!['full', 'metadata', 'minimal'].includes(format)) return badRequest('Homing never asks for that format');
    const headers = url.searchParams.getAll('metadataHeaders');
    const message = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/.exec(path);
    if (message) {
      const id = decodeURIComponent(message[1]);
      if (!/^[0-9a-f]{1,32}$/.test(id)) return badRequest('Invalid id value');
      const email = mailbox.emails.find((one) => one.id === id);
      if (!email) return notFound;
      this.asked[format === 'full' ? 'full' : 'metadata']++;
      return { status: 200, body: this.messageOf(mailbox, email, format, headers) };
    }
    const thread = /^\/gmail\/v1\/users\/me\/threads\/([^/]+)$/.exec(path);
    if (thread) {
      const id = decodeURIComponent(thread[1]);
      if (!/^[0-9a-f]{1,32}$/.test(id)) return badRequest('Invalid id value');
      // Every email of the thread, oldest first, in spam and trash too, each with its labels.
      const emails = mailbox.emails.filter((one) => one.threadId === id).sort((a, b) => a.at.getTime() - b.at.getTime());
      if (emails.length === 0) return notFound;
      this.asked.threads++;
      return { status: 200, body: { id, historyId: '1000', messages: emails.map((one) => this.messageOf(mailbox, one, format, headers)) } };
    }
    return notFound;
  }

  /**
   * A page of the mailbox's emails as messages.list gives it: newest first, each by its id and its
   * thread's, those that every label asked for and the search match, without spam and trash unless
   * asked for them, at most 500 to a page, with a token for the next page while there's more.
   */
  private list(mailbox: Mailbox, url: URL): { status: number; body: unknown } {
    const most = Number(url.searchParams.get('maxResults') ?? 100);
    if (!Number.isInteger(most) || most < 1 || most > 500) return badRequest('Invalid maxResults');
    const q = url.searchParams.get('q') ?? '';
    this.lastSearch = q;
    this.lastList = url.searchParams;
    this.asked.lists++;
    const search = this.searchOf(mailbox, q);
    if (!search) return badRequest('Invalid query');
    const labels = url.searchParams.getAll('labelIds');
    const spamAndTrash = url.searchParams.get('includeSpamTrash') === 'true' || search.anywhere;
    const found = mailbox.emails
      .filter((email) => labels.every((label) => email.labelIds.includes(label)))
      .filter((email) => spamAndTrash || !email.labelIds.some((label) => label === 'SPAM' || label === 'TRASH'))
      .filter(search.matches)
      .sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
    const token = url.searchParams.get('pageToken');
    const from = token ? Number(Buffer.from(token, 'base64url').toString()) : 0;
    if (!Number.isInteger(from) || from < 0) return badRequest('Invalid pageToken');
    const page = found.slice(from, from + most);
    const more = from + most < found.length;
    return {
      status: 200,
      body: {
        ...(page.length && { messages: page.map((email) => ({ id: email.id, threadId: email.threadId })) }),
        ...(more && { nextPageToken: Buffer.from(String(from + most)).toString('base64url') }),
        resultSizeEstimate: found.length,
      },
    };
  }

  /**
   * Gmail's search, as far as Homing sends it: words, each anywhere in who an email is from and to,
   * its subject, its text and its files' names, whatever their case, OR between two of them meaning
   * either, words in quotes together, and parentheses only grouping; after: and before: with seconds
   * since 1970, each leaving out that second itself, or, when told to, taking it in, since Gmail
   * doesn't document which end counts;
   * in:, label: by a label's name, with / or -, category:, is:, from:, to:, subject: and has:attachment,
   * each of them with - before it for not. Whether it asks for spam and trash too, by in:. Undefined
   * for what Gmail wouldn't take.
   */
  private searchOf(mailbox: Mailbox, q: string): { matches: (email: Kept) => boolean; anywhere: boolean } | undefined {
    const terms = q.replace(/[()]/g, ' ').match(/-?[a-z]+:(?:"[^"]*"|\S+)|"[^"]*"|\S+/gi) ?? [];
    const tests: ((email: Kept) => boolean)[] = [];
    const words: string[][] = [];
    let anywhere = false;
    let either = false;
    const textOf = (email: Kept) => {
      const people = [email.from, ...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])].map((one) => `${one.name} ${one.address}`).join(' ');
      return `${people} ${email.subject} ${email.text ?? ''} ${wordsOfHtml(email.html ?? '')} ${(email.attachments ?? []).map((one) => one.name).join(' ')}`.toLowerCase();
    };
    const labeled = (name: string) => {
      const label = mailbox.labels.find((one) => one.type === 'user' && [one.name.toLowerCase(), one.name.toLowerCase().replace(/[/ ]/g, '-')].includes(name.toLowerCase()));
      return (email: Kept) => Boolean(label && email.labelIds.includes(label.id));
    };
    for (const term of terms) {
      if (term === 'OR') {
        either = words.length > 0;
        continue;
      }
      const operator = /^(-?)([a-z]+):(.+)$/i.exec(term);
      const [not, name, value] = operator ? [operator[1] === '-', operator[2].toLowerCase(), operator[3].replace(/^"|"$/g, '').toLowerCase()] : [false, '', ''];
      let test: ((email: Kept) => boolean) | undefined;
      if (name === 'after' || name === 'before') {
        if (!/^\d+$/.test(value)) return undefined;
        // When it received the email, to the second, compared with the second named, which counts or not.
        const second = Number(value) * 1000;
        const ends = this.datesInclude ? 0 : 1000;
        test = name === 'after' ? (email) => email.at.getTime() >= second + ends : (email) => email.at.getTime() < second + 1000 - ends;
      } else if (name === 'in') {
        const ids: Record<string, string> = { inbox: 'INBOX', sent: 'SENT', drafts: 'DRAFT', draft: 'DRAFT', spam: 'SPAM', trash: 'TRASH', chats: 'CHAT', chat: 'CHAT', starred: 'STARRED', important: 'IMPORTANT' };
        if (value === 'anywhere') {
          anywhere = true;
          continue;
        }
        if (value === 'spam' || value === 'trash') anywhere = true;
        test = ids[value] ? (email) => email.labelIds.includes(ids[value]) : labeled(value);
      } else if (name === 'label') test = labeled(value);
      else if (name === 'category') test = (email) => email.labelIds.includes(`CATEGORY_${value === 'primary' ? 'PERSONAL' : value.toUpperCase()}`);
      else if (name === 'is') {
        const ids: Record<string, string> = { unread: 'UNREAD', starred: 'STARRED', important: 'IMPORTANT' };
        test = value === 'read' ? (email) => !email.labelIds.includes('UNREAD') : (email) => email.labelIds.includes(ids[value] ?? value.toUpperCase());
      } else if (name === 'from') test = (email) => `${email.from.name} ${email.from.address}`.toLowerCase().includes(value);
      else if (name === 'to') test = (email) => [...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])].some((one) => `${one.name} ${one.address}`.toLowerCase().includes(value));
      else if (name === 'subject') test = (email) => email.subject.toLowerCase().includes(value);
      else if (name === 'has' && value === 'attachment') test = (email) => (email.attachments ?? []).some((one) => !one.contentId);
      if (test) {
        const holds = test;
        tests.push(not ? (email) => !holds(email) : holds);
        continue;
      }
      const word = term.replace(/^"|"$/g, '').toLowerCase();
      if (either) words.at(-1)!.push(word);
      else words.push([word]);
      either = false;
    }
    return { matches: (email) => tests.every((test) => test(email)) && words.every((choice) => choice.some((word) => textOf(email).includes(word))), anywhere };
  }

  /**
   * An email as Gmail gives it: its ids, labels, first words, when Gmail received it and its size, and
   * for metadata, its headers, only those named where some are, or for full, its whole MIME tree, each
   * file in it kept apart by an id of this answer's own.
   */
  private messageOf(mailbox: Mailbox, email: Kept, format: string, named: string[]): Record<string, unknown> {
    const built = this.builtOf(email);
    const plain = email.text ?? wordsOfHtml(email.html ?? '');
    const base = {
      id: email.id,
      threadId: email.threadId,
      // Gmail leaves out an email's labels where it has none.
      ...(email.labelIds.length && { labelIds: [...email.labelIds] }),
      snippet: escaped(plain.replace(/\s+/g, ' ').trim().slice(0, 200)),
      historyId: '1000',
      internalDate: String(email.at.getTime()),
      sizeEstimate: 1024 + (email.attachments ?? []).reduce((sum, one) => sum + (one.size ?? 2048), 0),
    };
    if (format === 'minimal') return base;
    if (format === 'metadata') {
      const headers = named.length ? built.headers.filter((header) => named.some((name) => name.toLowerCase() === header.name.toLowerCase())) : built.headers;
      return { ...base, payload: { partId: '', mimeType: built.mimeType, filename: '', headers } };
    }
    return { ...base, payload: this.rendered(email, built, '') };
  }

  /** A part of the MIME tree as Gmail gives it: what it holds in it, or kept apart by a new id. */
  private rendered(email: Kept, part: Built, partId: string): Record<string, unknown> {
    let body: Record<string, unknown> = { size: 0 };
    if (part.bytes) {
      const keptApart = part.apart || (this.textApart && part.mimeType.startsWith('text/'));
      if (keptApart) {
        const id = `ANGjdJ${randomBytes(30).toString('base64url')}`;
        this.apart.set(id, { email: email.id, bytes: part.bytes });
        body = { attachmentId: id, size: part.bytes.length };
      } else body = { size: part.bytes.length, data: part.bytes.toString('base64url') };
    }
    const size = (email.attachments ?? []).find((one) => one.name === part.filename)?.size;
    if (size !== undefined && part.filename) body.size = size;
    return {
      partId,
      mimeType: part.mimeType,
      filename: part.filename,
      headers: part.headers,
      body,
      ...(part.parts && { parts: part.parts.map((child, at) => this.rendered(email, child, partId ? `${partId}.${at}` : String(at))) }),
    };
  }

  /**
   * An email's MIME tree: its text as plain text, HTML, or both as a choice of forms, with the images
   * its text shows beside it, and its files after that, each attached. The top holds its headers.
   */
  private builtOf(email: Kept): Built {
    const charset = email.charset ?? 'utf-8';
    const bytes = (text: string) => Buffer.from(text, charset === 'iso-8859-1' ? 'latin1' : 'utf8');
    const textPart = (type: string, text: string): Built => ({
      mimeType: type,
      filename: '',
      headers: [{ name: 'Content-Type', value: `${type}; charset="${charset.toUpperCase()}"` }, { name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
      bytes: bytes(text),
    });
    const forms = [...(email.text !== undefined ? [textPart('text/plain', email.text)] : []), ...(email.html !== undefined ? [textPart('text/html', email.html)] : [])];
    let body: Built = forms.length === 1 ? forms[0] : { mimeType: 'multipart/alternative', filename: '', headers: [{ name: 'Content-Type', value: 'multipart/alternative; boundary="alt"' }], parts: forms.length ? forms : [textPart('text/plain', '')] };
    const file = (one: Attachment): Built => {
      const type = one.email ? 'message/rfc822' : (one.type ?? 'application/octet-stream');
      const content = one.content === undefined ? Buffer.alloc(2048, 'a') : Buffer.from(one.content);
      return {
        mimeType: type,
        filename: one.name,
        headers: [
          { name: 'Content-Type', value: `${type}; name="${one.name}"` },
          { name: 'Content-Disposition', value: `${one.contentId ? 'inline' : 'attachment'}; filename="${one.name}"` },
          { name: 'Content-Transfer-Encoding', value: 'base64' },
          ...(one.contentId ? [{ name: 'Content-ID', value: `<${one.contentId}>` }, { name: 'X-Attachment-Id', value: one.contentId }] : [{ name: 'X-Attachment-Id', value: `f_${randomBytes(4).toString('hex')}` }]),
        ],
        bytes: content,
        apart: true,
        // An email attached whole, with its own text inside, which belongs to it.
        ...(one.email && { parts: [textPart('text/plain', content.toString())] }),
      };
    };
    const inline = (email.attachments ?? []).filter((one) => one.contentId);
    const files = (email.attachments ?? []).filter((one) => !one.contentId);
    if (inline.length) body = { mimeType: 'multipart/related', filename: '', headers: [{ name: 'Content-Type', value: 'multipart/related; boundary="rel"' }], parts: [body, ...inline.map(file)] };
    if (files.length) body = { mimeType: 'multipart/mixed', filename: '', headers: [{ name: 'Content-Type', value: 'multipart/mixed; boundary="mix"' }], parts: [body, ...files.map(file)] };
    const said = (text: string) => (email.encoded && /[^\x20-\x7e]/.test(text) ? encodedWord(text) : text);
    const people = (list: Person[]) => list.map((one) => `${email.encoded ? said(one.name) : `"${one.name.replace(/["\\]/g, '\\$&')}"`} <${one.address}>`).join(', ');
    const top = [
      { name: 'MIME-Version', value: '1.0' },
      { name: 'Date', value: email.at.toUTCString().replace('GMT', '+0000') },
      { name: 'Message-ID', value: `<${email.id}@mail.test>` },
      { name: 'Subject', value: said(email.subject) },
      { name: 'From', value: people([email.from]) },
      ...(email.to?.length ? [{ name: 'To', value: people(email.to) }] : []),
      ...(email.cc?.length ? [{ name: 'Cc', value: people(email.cc) }] : []),
      ...(email.bcc?.length ? [{ name: 'Bcc', value: people(email.bcc) }] : []),
    ];
    return { ...body, headers: [...top, ...body.headers] };
  }

  /**
   * A batch, as Google takes one: multipart/mixed, 1 to 100 parts, each an HTTP request, a read of
   * the mailbox, by an id of its own, with the batch's token. Answered as multipart/mixed, each part
   * an HTTP answer, by the id of the request it answers, in an order of Google's.
   */
  private batch(held: { account: Account; scopes: Set<string> }, url: URL, type: string, text: string): { status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly; text?: string } {
    this.asked.batches++;
    const outage = this.outages.get(held.account.sub);
    if (outage?.only.test(`POST ${url.pathname}`)) {
      if (--outage.times <= 0) this.outages.delete(held.account.sub);
      const status = outage.status === 'rate limited' ? 403 : outage.status;
      const reason = outage.status === 'rate limited' ? 'userRateLimitExceeded' : status === 429 ? 'rateLimitExceeded' : 'backendError';
      return { status, body: failure(status, status === 503 ? 'UNAVAILABLE' : 'RESOURCE_EXHAUSTED', reason, 'Try again later.'), ...(outage.retryAfter !== undefined && { headers: { 'retry-after': String(outage.retryAfter) } }) };
    }
    const boundary = /^multipart\/mixed;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type);
    if (!boundary) return badRequest('A batch is multipart/mixed');
    const parts = text.split(`--${boundary[1] ?? boundary[2]}`).slice(1).filter((part) => !part.startsWith('--'));
    if (parts.length < 1 || parts.length > 100) return badRequest('A batch holds 1 to 100 requests');
    const answers: string[] = [];
    for (const part of parts) {
      const [head, request = ''] = part.replace(/^\r\n/, '').split('\r\n\r\n');
      const id = /^content-id:\s*<([^>]+)>\s*$/im.exec(head)?.[1];
      const line = /^GET (\S+)(?: HTTP\/1\.1)?$/m.exec(request)?.[1];
      if (!id || !/^content-type:\s*application\/http\s*$/im.test(head)) return badRequest('Each part of a batch is an HTTP request with an id');
      const answer: { status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly } = line && line.startsWith('/gmail/v1/') ? this.call(held, line) : badRequest('Only reads of the mailbox');
      const bad = answer.badly;
      const json = bad === 'not JSON' ? '<html>Something went wrong</html>' : JSON.stringify(bad === 'not what Google documents' ? { value: {} } : answer.body);
      const said = answer.status === 200 ? 'OK' : 'Error';
      const extra = Object.entries(answer.headers ?? {}).map(([name, value]) => `${name}: ${value}\r\n`).join('');
      answers.push(`Content-Type: application/http\r\nContent-ID: <response-${id}>\r\n\r\nHTTP/1.1 ${answer.status} ${said}\r\nContent-Type: application/json; charset=UTF-8\r\n${extra}Vary: Origin\r\n\r\n${json}\r\n`);
    }
    const mark = `batch_${randomBytes(9).toString('base64url')}`;
    const body = `${answers.reverse().map((answer) => `--${mark}\r\n${answer}`).join('')}--${mark}--\r\n`;
    const bad = this.badly.get(held.account.sub);
    if (bad?.only.test(`POST ${url.pathname}`)) {
      if (bad.how === 'not JSON') return { status: 200, headers: { 'content-type': 'text/html' }, text: '<html><body>Something went wrong</body></html>' };
      if (bad.how === 'cut short') return { status: 200, headers: { 'content-type': `multipart/mixed; boundary=${mark}` }, text: body.slice(0, Math.floor(body.length / 2)) };
    }
    return { status: 200, headers: { 'content-type': `multipart/mixed; boundary=${mark}` }, text: body };
  }

  private async token(form: URLSearchParams): Promise<{ status: number; body: unknown }> {
    const refuse = (error: string, description: string, status = 400) => ({ status, body: { error, error_description: description } });
    if (form.get('client_id') !== this.clientId || form.get('client_secret') !== this.secret) return refuse('invalid_client', 'The OAuth client was not found.', 401);
    if (form.get('grant_type') === 'authorization_code') {
      this.asked.codes++;
      const code = this.codes.get(form.get('code') ?? '');
      if (!code || code.used || code.expiresAt < Date.now()) return refuse('invalid_grant', 'Malformed auth code.');
      if (code.redirectUri !== form.get('redirect_uri')) return refuse('redirect_uri_mismatch', 'Bad Request');
      if (createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== code.challenge) return refuse('invalid_grant', 'Invalid code verifier.');
      code.used = true;
      return { status: 200, body: await this.tokensFor(code.account, code.scopes, code.claims, true) };
    }
    if (form.get('grant_type') === 'refresh_token') {
      this.asked.refreshes++;
      this.lastRefresh = form;
      if (this.refreshDelay) await new Promise((resolve) => setTimeout(resolve, this.refreshDelay));
      const account = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (!account) return refuse('invalid_grant', 'Token has been expired or revoked.');
      const refusal = this.refusals.get(account.sub);
      if (refusal) return refuse(refusal, 'Refused.', refusal === 'invalid_client' ? 401 : 400);
      // What the account granted, as it stands now; Google gives no new refresh token.
      return { status: 200, body: await this.tokensFor(account, [...(this.consent.get(account.sub) ?? [])], {}, false) };
    }
    return refuse('unsupported_grant_type', 'Invalid grant_type.');
  }

  private async tokensFor(account: Account, scopes: string[], claims: Record<string, unknown>, withRefresh: boolean) {
    const access = `ya29.${randomBytes(30).toString('base64url')}`;
    this.accessTokens.set(access, { account, expiresAt: Date.now() + 3600_000, scopes: new Set(scopes) });
    this.issued.push(access);
    let refresh: string | undefined;
    if (withRefresh) {
      refresh = `1//0${randomBytes(30).toString('base64url')}`;
      this.refreshTokens.set(refresh, account);
      this.issued.push(refresh);
    }
    const issuer = this.issuerAs === 'host' ? new URL(this.url).host : this.url;
    const { nonce, audience = this.clientId, issuer: givenIssuer = issuer, ...rest } = claims as { nonce?: string; audience?: string; issuer?: string };
    const idToken = await new SignJWT({ sub: account.sub, email: account.address, email_verified: true, name: account.name, azp: this.clientId, ...(account.hd && { hd: account.hd }), ...(nonce && { nonce }), ...rest })
      .setProtectedHeader({ alg: 'RS256', kid: 'stand-in', typ: 'JWT' })
      .setIssuer(givenIssuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(this.signing.privateKey);
    return {
      access_token: access,
      expires_in: 3599,
      scope: scopes.map((scope) => answered[scope] ?? scope).join(' '),
      token_type: 'Bearer',
      id_token: idToken,
      ...(refresh && { refresh_token: refresh }),
    };
  }
}

/** A new Google account: in a Workspace organization, by its domain, or a personal one without. */
export function googleAccount(who: string, domain?: string): Account {
  const n = randomUUID().slice(0, 8);
  return { sub: String(BigInt(`0x${randomBytes(8).toString('hex')}`)), address: `${who.toLowerCase()}.${n}@${domain ?? 'gmail.test'}`, name: `${who} Berg`, ...(domain && { hd: domain }) };
}
