// Google, for a person's Gmail (spec §7), as a connector (connectors.ts). A
// person signs in on Google's own page, with a Google Workspace account or a
// personal one, and allows Homing to read their mail; Homing then reads it as
// them, with what they allowed only. This is the sign-in itself, over plain
// HTTPS: OAuth 2.0's authorization code flow with PKCE and OpenID Connect,
// Homing proving it is its OAuth client with the client's secret. Then two
// calls confirm what was connected. Later, the Gmail API searches and reads
// the person's mail, and fetches an attachment for Homing to keep, when they
// ask for it. Gmail keeps labels where Outlook keeps folders, and an email's
// conversation as its thread, which Homing reads whole, in batches. What's
// about email in general is in mail.ts.

import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeJwt } from 'jose';
import type { Access, Attached, Connector, Grant, NeverRead, Party, Standing, Tokens } from './connectors.ts';
import { emailFound, emailItem, mailbox, textOf, withheld, type Email, type EmailSummary, type Where } from './mail.ts';
import { oneLine, withoutHidden } from './places.ts';

/** How this Homing signs people in with Google: its OAuth client, a web application in Google Cloud. */
export interface GoogleSettings {
  /** The client's id and secret, which Google's web clients prove themselves with. */
  clientId: string;
  secret: string;
  /** Where Google signs people in, gives tokens and says who signed in, and the Gmail API. Tests point them at a stand-in. */
  accounts: string;
  token: string;
  userinfo: string;
  api: string;
}

/** Reading mail, as Google names it. */
export const gmailRead = 'https://www.googleapis.com/auth/gmail.readonly';

/** What connecting asks for: signing in, the person's address and name, and reading their mail. */
export const scopes = ['openid', 'email', 'profile', gmailRead];

/** Where Google sends the person back to, the same on every Homing. */
export const callbackPath = '/connections/google/callback';

/**
 * The directory of a personal Google account, such as a gmail.com one, which belongs to no Workspace
 * organization. An organization's is its domain, which always has a dot, so the two never meet.
 */
export const personalAccounts = 'personal';

/**
 * This Homing's Google settings, from GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. Undefined when
 * Google isn't set up; a setting that can't be used stops Homing from starting, saying which.
 */
export function googleFromEnvironment(env: Record<string, string | undefined> = process.env): GoogleSettings | undefined {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) return undefined;
  if (!/^[\w.-]+$/.test(clientId)) {
    throw new Error('GOOGLE_CLIENT_ID must be the client ID of a web application’s OAuth client in Google Cloud, such as 1234-abcd.apps.googleusercontent.com. See docs/deployment.md.');
  }
  const secret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!secret) throw new Error('GOOGLE_CLIENT_ID is set, so Homing needs GOOGLE_CLIENT_SECRET, its client secret, to sign in to Google. See docs/deployment.md.');
  return {
    clientId,
    secret,
    accounts: 'https://accounts.google.com',
    token: 'https://oauth2.googleapis.com',
    userinfo: 'https://openidconnect.googleapis.com',
    api: 'https://gmail.googleapis.com',
  };
}

/** Google refused, with its error code, such as invalid_grant, and of the Gmail API, its reason and the status it answered with. Never with a token in it. */
export class GoogleRefused extends Error {
  override name = 'GoogleRefused';
  readonly code: string;
  /** Google's own reason, such as insufficientPermissions, when it gave one. */
  readonly detail?: string;
  /** The HTTP status the Gmail API answered with. */
  readonly status?: number;
  constructor(code: string, detail?: string, status?: number) {
    // Only what Google's codes are made of, so nothing it sent can shape a log line.
    const plain = (text: string) => text.replace(/[^\w.-]/g, '').slice(0, 60);
    super(`Google refused: ${plain(code)}${detail ? ` (${plain(detail)})` : ''}`);
    this.code = plain(code);
    this.detail = detail && plain(detail);
    this.status = status;
  }

  /**
   * Whether it concerns this account, so it needs its owner to sign in again: the sign-in was revoked,
   * unused for six months, ended by a new password or by Google's limit on sign-ins for one client,
   * or the person's organization stopped Homing.
   */
  get signInAgain(): boolean {
    return this.code === 'invalid_grant' || this.code === 'admin_policy_enforced';
  }

  /** Whether Homing's own settings are wrong, such as a client or secret Google doesn't know, which no one person can fix. */
  get homingItself(): boolean {
    return ['invalid_client', 'unauthorized_client', 'deleted_client', 'redirect_uri_mismatch'].includes(this.code);
  }
}

/** Google didn't answer, or not in time, or not as it documents. Trying again later may work. */
export class GoogleUnreachable extends Error {
  override name = 'GoogleUnreachable';
  /** How many seconds Google asked Homing to wait, when it was asked too often or was busy and said so. */
  readonly retryAfter?: number;
  constructor(what: string, retryAfter?: number) {
    super(`Google didn’t answer ${what}.`);
    this.retryAfter = retryAfter;
  }
}

/** The Gmail API's reasons for refusing what the account doesn't allow Homing, such as a permission its owner withdrew, or one their organization doesn't. */
const notAllowed = new Set(['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'domainPolicy']);
/** Its reasons for being asked too often, which it answers with 403, as well as with 429. */
const rateLimited = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED']);

/**
 * Google as a connector: the account's own mailbox, wherever the connection is used, and, once this
 * Homing is set up for it, the sign-in and the Gmail API. Its account is the Workspace domain, or
 * personal, and the account's id at Google.
 */
export function googleConnector(settings?: GoogleSettings): Connector {
  const set = (): GoogleSettings => {
    if (!settings) throw new Error('Google isn’t set up on this Homing.');
    return settings;
  };
  const memory: Memory = { labels: new Map(), threads: new Map() };
  // Once, that an email carried a label Homing couldn't place it by.
  let said = false;
  const unplaced = () => {
    if (!said) console.warn('google: an email carried a label its mailbox’s labels didn’t list, so Homing withheld it. If this keeps happening, Gmail’s ids for an email’s labels may not be its labels’ own. Said once.');
    said = true;
  };
  const boxOf = (access: Access) => mailboxOf(set(), access, memory, unplaced);
  return {
    id: 'google',
    name: 'Google',
    vendor: 'Google',
    ready: settings !== undefined,
    settings: 'Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, and the OAuth client in Google Cloud. See docs/deployment.md.',
    ids: gmailIds,
    abilities: { 'read mail': [gmailRead] },
    auth: {
      callback: callbackPath,
      scopes,
      signIn: (attempt) => signInAddress(set(), attempt),
      redeem: (answer) => redeem(set(), answer),
      account: async (grant) => {
        const account = await whoIs(set(), grant.tokens.access);
        const address = account.address ?? grant.username;
        if (!address) throw new GoogleRefused('no_address');
        return { address, name: account.name };
      },
      // The account's mailbox, which is what reading mail reaches.
      own: ({ account }) => [{ kind: 'mailbox', resource: account }],
      refresh: (kept) => refresh(set(), kept),
      notice: (error) => {
        if (!(error instanceof GoogleRefused)) return undefined;
        // A code used before, or one that expired, as when the page is opened again.
        if (error.code === 'invalid_grant') return 'expired';
        if (error.code === 'no_mailbox') return 'no-mailbox';
        // The person unticked reading their mail on Google's page.
        if (error.code === 'scopes_not_granted') return 'declined';
        return undefined;
      },
    },
    kinds: {
      mailbox: {
        // An email's id lasts while its labels change, so it never moves anywhere it isn't found.
        words: mailbox,
        search: async (access, words, limit) => ({ found: (await searchMail(await boxOf(access), words, limit)).map(emailFound) }),
        read: async (access, id, { related }) => {
          const read = await readMail(await boxOf(access), id, { thread: related });
          return read === 'withheld' ? read : read && emailItem(read.mail, read.thread, read.moreInThread, read.standing);
        },
        file: async (access, id, name, most) => attachedFile(await boxOf(access), id, name, most),
        neverRead: { takes: ['sender', 'folder'], standard },
      },
    },
    refused: (error) => {
      if (error instanceof GoogleUnreachable) return 'try later';
      if (!(error instanceof GoogleRefused)) return undefined;
      if (error.signInAgain) return 'sign in again';
      if (error.homingItself) return 'homing settings';
      // Gmail refused a token before it expired, such as after the person revoked Homing's access.
      if (error.code === 'api_refused' && error.status === 401) return 'renew';
      // The account doesn't allow what was asked, such as a permission its owner withdrew.
      if (error.code === 'api_refused' && notAllowed.has(error.detail ?? '')) return 'not allowed';
      return 'refused';
    },
  };
}

/**
 * Google's sign-in page, asking the person to allow Homing what it needs: what connecting asks for,
 * unless the attempt asks for more. The state ties the answer to this attempt, the PKCE challenge to
 * the code it brings back, and the nonce to the ID token. Google gives a refresh token only where the
 * person was asked for their consent, so it asks every time, and lets someone with several accounts
 * pick which one to connect.
 */
export function signInAddress(
  settings: GoogleSettings,
  input: { redirectUri: string; state: string; challenge: string; nonce: string; loginHint?: string; scopes?: string[] },
): URL {
  const url = new URL(`${settings.accounts}/o/oauth2/v2/auth`);
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    response_type: 'code',
    redirect_uri: input.redirectUri,
    scope: (input.scopes ?? scopes).join(' '),
    state: input.state,
    nonce: input.nonce,
    code_challenge: input.challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    ...(input.loginHint && { login_hint: input.loginHint }),
  }).toString();
  return url;
}

/**
 * The account behind a code Google sent back, and its tokens. The ID token comes straight from
 * Google's token endpoint over HTTPS, which vouches for who issued it (OpenID Connect Core 3.1.3.7),
 * and is checked for this client, this attempt's nonce, and its issuer. Google refuses a code used
 * before, one that expired, or one without this attempt's PKCE verifier and the client's secret. A
 * person may untick reading their mail on Google's page, and without it nothing is connected.
 */
export async function redeem(settings: GoogleSettings, input: { code: string; verifier: string; redirectUri: string; nonce: string }): Promise<Grant> {
  const answer = await token(settings, { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier });
  const tokens = tokensOf(answer);
  const claims = idTokenClaims(settings, answer.id_token, input.nonce);
  const granted = grantedScopes(answer.scope);
  if (!granted.includes(gmailRead)) throw new GoogleRefused('scopes_not_granted');
  return { tenant: claims.domain ?? personalAccounts, account: claims.sub, username: claims.email, scopes: granted, tokens };
}

/**
 * New tokens for an account, with the one Homing kept, for what Google granted it before. Google
 * gives no new refresh token, so Homing keeps the one it has.
 */
export async function refresh(settings: GoogleSettings, refreshToken: string): Promise<Tokens> {
  return tokensOf(await token(settings, { grant_type: 'refresh_token', refresh_token: refreshToken }), refreshToken);
}

/**
 * Who the account is: its mailbox's address, as Gmail says, which also shows Homing can reach it,
 * and its name, as Google says. It reads nothing in the mailbox. A name Google doesn't give is none.
 */
export async function whoIs(settings: GoogleSettings, access: string): Promise<{ address: string | null; name: string | null }> {
  const profile = await gmail(settings, access, profilePath);
  const me = await userinfo(settings, access).catch((error: unknown) => (error instanceof GoogleRefused ? {} : Promise.reject(error)));
  return { address: textIn(profile.emailAddress), name: textIn((me as Record<string, unknown>).name) };
}

/** A value as text, when it's text with more than spaces in it, or null. */
const textIn = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Gmail's ids for emails and threads, which are hex and stay the same while an email's labels change. */
const gmailIds = /^[0-9a-f]{1,32}$/;

/** What Homing reads of the account's own mailbox: its paths in the Gmail API, and nothing else there. */
const ownPath = '/gmail/v1/users/me/';
const profilePath = '/gmail/v1/users/me/profile';
const messagesPath = '/gmail/v1/users/me/messages';

/** What the never-read list goes by, besides labels: who an email is from and to. A list asks for these too, and its subject. */
const placingHeaders = ['From', 'To', 'Cc', 'Bcc', 'Subject'];
const metadataHeaders = placingHeaders.map((name) => `metadataHeaders=${name}`).join('&');

/** An email as a list shows it, with its labels, time, first words and the headers above, never its text. */
const metadataPath = (id: string) => `${messagesPath}/${encodeURIComponent(id)}?format=metadata&${metadataHeaders}`;
/** An email whole, with its MIME tree, its text in it and its attachments by id. */
const fullPath = (id: string) => `${messagesPath}/${encodeURIComponent(id)}?format=full`;
/** Every email of a thread, each as a list shows it. */
const threadPath = (id: string) => `/gmail/v1/users/me/threads/${encodeURIComponent(id)}?format=metadata&${metadataHeaders}`;
/** One part of an email's MIME tree that Gmail keeps apart, by the id it gave it in that email. */
const attachmentPath = (id: string, attachment: string) => `${messagesPath}/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachment)}`;

/** How many emails of a thread on each side of the one read, itself among those before, and how many of a search's a page asks for, Homing reads. */
const listLength = 25;

/** The labels Gmail makes that the never-read list starts with, by Homing's name for each, and Gmail's English name for each. */
const standard: Record<string, string> = { spam: 'Spam', trash: 'Trash', drafts: 'Drafts' };
/** Those labels by Gmail's ids for them. */
const standardLabels: Record<string, string> = { SPAM: 'spam', TRASH: 'trash', DRAFT: 'drafts' };
/** The categories Gmail sorts the inbox into besides Primary, by their ids, and the names they show under. */
const categories: [string, string][] = [['CATEGORY_PROMOTIONS', 'Promotions'], ['CATEGORY_SOCIAL', 'Social'], ['CATEGORY_UPDATES', 'Updates'], ['CATEGORY_FORUMS', 'Forums']];
/** The labels Gmail makes in every mailbox, by their ids, which Homing places an email by without reading the mailbox's labels. */
const systemLabels = new Set([
  'INBOX', 'SENT', 'DRAFT', 'SPAM', 'TRASH', 'UNREAD', 'STARRED', 'IMPORTANT', 'CHAT',
  'CATEGORY_PERSONAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS',
]);

/**
 * How many requests one use of a mailbox makes to Gmail at most, a batch counting as one, and how
 * many of Google's quota units it spends at most, each call in a batch counting on its own, so each
 * use, such as a search or reading an email, stays well under a minute and within the 6,000 units a
 * minute Google gives each person, with room for another use beside it. How long it asks for more is
 * Homing's to say, by its time limit.
 */
export const mostRequests = 40;
export const unitsAtMost = 4_000;

/** What each call costs in Google's quota units, as Google lists them since 1 May 2026. */
const cost = { list: 5, metadata: 20, full: 60, thread: 40, attachment: 20, labels: 1, profile: 1 } as const;

/** How many calls one of Google's batches holds: 100 at most, and Google recommends 50. */
const batchMost = 50;

/** One use of a mailbox has asked Gmail as much as it may. */
class AskedEnough extends Error {}

/** An email, or a thread, as Gmail gives it: plain JSON, read only through the functions below. */
type Message = Record<string, unknown>;

/** What one call in a batch got: its answer, gone where Gmail doesn't have it, or why Gmail didn't give it. */
type Answered = Record<string, unknown> | 'gone' | GoogleRefused | GoogleUnreachable;

/** One use of the account's mailbox: the Gmail API as its owner, within Homing's time limit, at most so many requests and units. */
interface Asking {
  /** Reads something of the account's own mailbox, at a path of its own, for so many units. */
  get(path: string, units: number): Promise<Record<string, unknown>>;
  /** Reads several things at once, in one of Google's batches, for so many units each: what each got, in the order asked. */
  batch(paths: string[], units: number): Promise<Answered[]>;
}

/** One use of the account's mailbox: what's never read there, its labels and its threads. */
interface Mailbox extends Asking {
  never: NeverRead;
  /** Whether a list asks Gmail for spam and trash too: only while they aren't both on the never-read list, which would withhold them all the same. */
  spamAndTrash: boolean;
  /**
   * The mailbox's labels by id, read once while they're remembered, or, once in a use, read again,
   * when an email carries one they don't list, such as one made since.
   */
  labels(again?: boolean): Promise<Map<string, Label>>;
  /**
   * Threads by their ids, each with every email in it, as a list shows each, or gone where Gmail
   * doesn't have it: those remembered for the connection, unless asked fresh, and the rest asked for
   * in batches of fifty, then remembered for half a minute. A thread whose answer isn't one is
   * left out, and so are those Homing had no requests or units left for, once it has some. When
   * none came at all, it's no answer.
   */
  threads(ids: string[], fresh?: boolean): Promise<Map<string, Message[] | 'gone'>>;
  /** Says, once, that an email carried a label the mailbox's labels didn't list. */
  unplaced(): void;
}

/** A label as Gmail lists it: its name, with / between the labels it's nested in, and whether its owner made it. */
interface Label {
  name: string;
  own: boolean;
}

/**
 * What Homing remembers of each connection's mailbox, in memory: its labels for ten minutes, so it
 * reads them once in that time, not for each email or use, and each thread a list read for half a
 * minute, so saying where its conversations stand right after asks Gmail nothing more. Reading an
 * email always asks for its thread afresh, since that's how an assistant sees whether its owner
 * answered meanwhile. A label renamed meanwhile shows once it's forgotten. Of a hundred mailboxes at
 * most, the oldest forgotten first, a thousand threads each.
 */
interface Memory {
  labels: Map<string, { until: number; labels: Promise<Map<string, Label>> }>;
  threads: Map<string, Map<string, { until: number; messages: Message[] }>>;
}
const labelsKnownFor = 10 * 60_000;
const threadsKeptFor = 30_000;
const mailboxesKnown = 100;
const threadsKept = 1_000;

/** A connection's place in one of Homing's memories, made when it has none, the oldest forgotten first when it's full. */
function memoryOf<T>(memories: Map<string, T>, connection: string, made: () => T): T {
  let held = memories.get(connection);
  if (held === undefined) {
    if (memories.size >= mailboxesKnown) memories.delete(memories.keys().next().value!);
    held = made();
    memories.set(connection, held);
  }
  return held;
}

/**
 * The longest Google may ask Homing to wait, in seconds, for Homing to wait and ask once more itself,
 * and how much of the use's time limit, in milliseconds, it leaves the request after the wait.
 */
const waitsAtMost = 10;
const leftToAsk = 2_000;

/**
 * The Gmail API as the place's owner, for one use, which asks at most so many times, for so many
 * units. When Google asks Homing to wait a few seconds and the use's time limit holds the wait and
 * the request, Homing waits and asks once more, which counts too.
 */
async function asking(settings: GoogleSettings, access: Access): Promise<Asking> {
  const token = await access.token();
  let requests = 0;
  let units = 0;
  const spend = (calls: number, each: number) => {
    if (requests + 1 > mostRequests || units + calls * each > unitsAtMost) throw new AskedEnough();
    requests++;
    units += calls * each;
  };
  const again = async <T>(ask: () => Promise<T>, calls: number, each: number): Promise<T> => {
    try {
      return await ask();
    } catch (error) {
      const wait = error instanceof GoogleUnreachable ? error.retryAfter : undefined;
      if (!wait || wait > waitsAtMost || access.left() < wait * 1000 + leftToAsk) throw error;
      await delay(wait * 1000, undefined, { signal: access.signal }).catch(() => Promise.reject(error));
      try {
        spend(calls, each);
      } catch {
        throw error;
      }
      return ask();
    }
  };
  const get = async (path: string, each: number) => {
    spend(1, each);
    return again(() => gmail(settings, token, path, access.signal), 1, each);
  };
  const batch = async (paths: string[], each: number): Promise<Answered[]> => {
    if (paths.length === 0) return [];
    if (paths.length === 1) return [await get(paths[0], each).catch(answeredOf)];
    spend(paths.length, each);
    return again(() => batched(settings, token, paths, access.signal), paths.length, each);
  };
  return { get, batch };
}

/** What a call that failed got, as a batch gives it, or the error again when it isn't Google's. */
function answeredOf(error: unknown): Answered {
  if (gone(error)) return 'gone';
  if (error instanceof GoogleRefused || error instanceof GoogleUnreachable) return error;
  throw error;
}

/** Gmail doesn't have it: an email, a thread or an attachment, such as one deleted for good. */
const gone = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && error.status === 404;

/** Gmail took an email's id for none it could have, which names nothing in the mailbox. */
const notAnId = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && error.status === 400 && error.detail === 'invalidArgument';

/** One use of the account's mailbox, with what Homing remembers of it for the connection. */
async function mailboxOf(settings: GoogleSettings, access: Access, memory: Memory, unplaced: () => void): Promise<Mailbox> {
  const { get, batch } = await asking(settings, access);
  const never = access.neverRead ?? [];
  const spamAndTrash = !(['spam', 'trash'] as const).every((name) => never.some((entry) => 'standard' in entry && entry.standard === name));
  let relabeled = false;
  const labels = (again = false) => {
    let known = memory.labels.get(access.connection);
    if (known && (known.until < Date.now() || (again && !relabeled))) {
      relabeled ||= again;
      memory.labels.delete(access.connection);
      known = undefined;
    }
    if (!known) {
      const read = get('/gmail/v1/users/me/labels', cost.labels).then(labelsIn);
      const held = memoryOf(memory.labels, access.connection, () => ({ until: Date.now() + labelsKnownFor, labels: read }));
      // Forgotten if it fails, so the next use asks again.
      read.catch(() => memory.labels.get(access.connection) === held && memory.labels.delete(access.connection));
      known = held;
    }
    return known.labels;
  };
  const threads = async (ids: string[], fresh = false) => {
    const held = memoryOf(memory.threads, access.connection, () => new Map<string, { until: number; messages: Message[] }>());
    for (const [id, thread] of held) if (thread.until < Date.now()) held.delete(id);
    const found = new Map<string, Message[] | 'gone'>();
    const asked = [...new Set(ids)].filter((id) => {
      const thread = fresh ? undefined : held.get(id);
      if (thread) found.set(id, thread.messages);
      return !thread;
    });
    const failed: Error[] = [];
    for (let at = 0; at < asked.length; at += batchMost) {
      const some = asked.slice(at, at + batchMost);
      let answers: Answered[];
      try {
        answers = await batch(some.map(threadPath), cost.thread);
      } catch (error) {
        if (error instanceof AskedEnough && found.size > 0) break;
        throw error;
      }
      for (const [n, answer] of answers.entries()) {
        const id = some[n];
        if (answer === 'gone') {
          held.delete(id);
          found.set(id, 'gone');
          continue;
        }
        const messages = answer instanceof Error ? undefined : threadIn(answer, id);
        if (!messages) {
          failed.push(answer instanceof Error ? answer : new GoogleUnreachable('Gmail'));
          continue;
        }
        found.set(id, messages);
        held.delete(id);
        if (held.size >= threadsKept) held.delete(held.keys().next().value!);
        held.set(id, { until: Date.now() + threadsKeptFor, messages });
      }
    }
    if (found.size === 0 && failed.length > 0) throw failed[0];
    return found;
  };
  return { get, batch, never, spamAndTrash, labels, threads, unplaced };
}

/** The labels Gmail lists, by id, or it's no answer. A label without a name has an empty one. */
function labelsIn(body: Record<string, unknown>): Map<string, Label> {
  if (!Array.isArray(body.labels)) throw new GoogleUnreachable('Gmail');
  const labels = new Map<string, Label>();
  for (const label of body.labels as unknown[]) {
    const { id, name, type } = (label ?? {}) as { id?: unknown; name?: unknown; type?: unknown };
    if (typeof id !== 'string') throw new GoogleUnreachable('Gmail');
    labels.set(id, { name: typeof name === 'string' ? name : '', own: type === 'user' });
  }
  return labels;
}

/** A thread's emails as Gmail gives it, each one an email of that thread, or undefined for anything else. */
function threadIn(body: Record<string, unknown>, id: string): Message[] | undefined {
  if (body.id !== id || !Array.isArray(body.messages)) return undefined;
  const messages = body.messages as unknown[];
  return messages.every((message) => isMessage(message) && message.threadId === id) ? (messages as Message[]) : undefined;
}

/** Whether it's an email as Gmail gives one: an object with an id and a thread's id, both Gmail's. */
function isMessage(value: unknown): value is Message {
  const { id, threadId } = (value ?? {}) as { id?: unknown; threadId?: unknown };
  return typeof value === 'object' && value !== null && typeof id === 'string' && gmailIds.test(id) && typeof threadId === 'string' && gmailIds.test(threadId);
}

/** One email as Gmail gives it, the one asked for, or it's no answer. */
function messageIn(body: Record<string, unknown>, id: string): Message {
  if (!isMessage(body) || body.id !== id) throw new GoogleUnreachable('Gmail');
  return body;
}

/** An email's labels, by Gmail's ids. One without any has none in Gmail's answer. */
function labelIdsOf(message: Message): string[] {
  return Array.isArray(message.labelIds) ? (message.labelIds as unknown[]).filter((id): id is string => typeof id === 'string') : [];
}

/**
 * Where an email is, by its labels, and whether every one of them is a label Homing knows. First the
 * one place a list shows: its owner's own labels, up to three, or else Trash, Spam, Drafts, Inbox,
 * Sent, or Archive when it has none of those, with its category after it, other than Primary. Then
 * every name it's in: that place, each of its own labels, each label it's nested in, by the name
 * of each and the path to it, so Clients/Acme is in Clients/Acme, Acme and Clients, and its
 * category. And the labels the never-read list starts with that it has. Without the mailbox's
 * labels, only those Gmail makes in every mailbox count.
 */
function whereOf(ids: string[], labels?: Map<string, Label>): { where: Where; complete: boolean } {
  const has = (id: string) => ids.includes(id);
  const own: string[] = [];
  let complete = true;
  for (const id of ids) {
    if (systemLabels.has(id)) continue;
    const label = labels?.get(id);
    if (!label) complete = false;
    else if (label.own && label.name.trim()) own.push(label.name.trim());
  }
  const place = has('TRASH') ? 'Trash' : has('SPAM') ? 'Spam' : has('DRAFT') ? 'Drafts' : has('INBOX') ? 'Inbox' : has('SENT') ? 'Sent' : 'Archive';
  const category = categories.find(([id]) => has(id))?.[1];
  const line = [...(own.length ? own.slice(0, 3) : [place]), ...(category ? [category] : [])].join(', ');
  const within = own.flatMap((name) => {
    const path = name.split('/').map((part) => part.trim()).filter(Boolean);
    return path.flatMap((part, at) => [part, path.slice(0, at + 1).join('/')]);
  });
  const names = [...new Set([line, place, ...(has('INBOX') ? ['Inbox'] : []), ...(has('SENT') ? ['Sent'] : []), ...(category ? [category] : []), ...own, ...within])];
  const standard = Object.entries(standardLabels).flatMap(([id, name]) => (has(id) ? [name] : []));
  return { where: { names, standard }, complete };
}

/** An email keptOf kept: where it is, where Homing placed it, and whether its owner sent it or it's their draft. */
type Kept = { message: Message; where: Where | null; own?: 'sent' | 'draft' };

/**
 * The one place Homing reads mail for anyone: every email Gmail gives goes through it before anything
 * else sees it, and what's never read is left out here, as the never-read list says, by its labels
 * and who it's from and to. Its labels are placed by the mailbox's own, read once while they're
 * remembered, where the list names a folder or a list shows where each is, and otherwise by those
 * Gmail makes in every mailbox alone. An email with a label the mailbox's labels don't list, even
 * read again, can't be placed, and is withheld where the list names a folder of the owner's. Emails
 * it had no requests left to place, a list in order stops before; anything else leaves them out, and
 * counts them as unsure, since it can't tell whether they're never read. Whether its owner sent it,
 * or it's their draft, comes from Gmail's labels for those, never from who it says it's from. A chat
 * is never mail, and one whose ids aren't Gmail's is no answer, and both are left out.
 */
async function keptOf(box: Mailbox, messages: Message[], { names = false, stop = false }: { names?: boolean; stop?: boolean } = {}): Promise<{ kept: Kept[]; stoppedAt?: Message; unsure: Set<Message> }> {
  const folders = box.never.some((entry) => 'folder' in entry);
  const asked = (error: unknown) => (error instanceof AskedEnough ? ('asked enough' as const) : Promise.reject(error));
  let labels: Map<string, Label> | 'asked enough' | undefined;
  if ((names || folders) && messages.length > 0) {
    labels = await box.labels().catch(asked);
    const known = labels;
    if (known !== 'asked enough' && messages.some((message) => labelIdsOf(message).some((id) => !systemLabels.has(id) && !known.has(id)))) labels = await box.labels(true).catch(asked);
  }
  const kept: Kept[] = [];
  const unsure = new Set<Message>();
  for (const message of messages) {
    if (!isMessage(message)) continue;
    const ids = labelIdsOf(message);
    if (ids.includes('CHAT')) continue;
    if (labels === 'asked enough' && stop) return { kept, stoppedAt: message, unsure };
    const placed = labels === 'asked enough' ? undefined : whereOf(ids, labels);
    if (placed && !placed.complete && folders) box.unplaced();
    const where = !placed || (!placed.complete && folders) ? null : placed.where;
    const parties = ['From', 'To', 'Cc', 'Bcc'].flatMap((name) => partiesIn(headerOf(message, name)));
    if (withheld({ parties, where }, box.never)) {
      if (labels === 'asked enough') unsure.add(message);
      continue;
    }
    const own = ids.includes('DRAFT') ? 'draft' : ids.includes('SENT') ? 'sent' : undefined;
    kept.push({ message, where, ...(own && { own }) });
  }
  return { kept, unsure };
}

/** An email as a list of them shows it, with its thread as its conversation and its first words as Gmail gives them. */
function summaryOf(message: Message): EmailSummary & { conversation: string } {
  const at = Number(message.internalDate);
  const subject = headerOf(message, 'Subject');
  return {
    id: String(message.id),
    conversation: String(message.threadId),
    subject: subject !== undefined && subject.trim() ? wordsIn(subject) : null,
    from: partiesIn(headerOf(message, 'From'))[0] ?? null,
    at: Number.isFinite(at) && at > 0 ? new Date(at) : null,
    preview: typeof message.snippet === 'string' ? entitiesIn(message.snippet) : '',
  };
}

const newestFirst = (a: { at: Date | null }, b: { at: Date | null }) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0);

/** The headers that name people, which may come more than once, each with more of them. */
const peopleHeaders = new Set(['to', 'cc', 'bcc']);

/**
 * A header of an email, or of a part of one, as Gmail gives it, by its name in any case, on one line:
 * the first of that name, or for one that names people, every one, as To may come more than once.
 * Undefined when there's none.
 */
function headerOf(of: Record<string, unknown>, name: string): string | undefined {
  const headers = ((of.payload ?? of) as { headers?: unknown }).headers;
  if (!Array.isArray(headers)) return undefined;
  const values = (headers as { name?: unknown; value?: unknown }[])
    .filter((header) => typeof header?.name === 'string' && header.name.toLowerCase() === name.toLowerCase() && typeof header.value === 'string')
    .map((header) => (header.value as string).replace(/\r?\n[ \t]+/g, ' '));
  if (values.length === 0) return undefined;
  return (peopleHeaders.has(name.toLowerCase()) ? values.join(', ') : values[0]).trim() || undefined;
}

/**
 * Text as a header may carry it, with words encoded as RFC 2047 has them, such as =?UTF-8?B?…?=,
 * decoded, in the character set each names, and the space between two of them left out, as that
 * RFC says. One in a character set Homing doesn't know stays as it is.
 */
export function wordsIn(value: string): string {
  return value.replace(/=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=(?:\s+(?==\?[^?\s]+\?[BbQq]\?))?/g, (whole, charset: string, how: string, text: string) => {
    try {
      const bytes = how.toUpperCase() === 'B'
        ? Buffer.from(text, 'base64')
        : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
      return new TextDecoder(charset.split('*')[0], { fatal: true }).decode(bytes);
    } catch {
      return whole;
    }
  });
}

/** Text with HTML's entities in it, as Gmail gives an email's first words, such as &#39; and &amp;, as the characters they stand for. */
function entitiesIn(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return named[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/**
 * The people a header such as To names, as RFC 5322 writes them: each by the name before their
 * address, quoted or not, with its encoded words decoded, and the address in angle brackets, or an
 * address alone. Groups count as the people in them, comments as nothing, and a name or address is
 * without characters that hide or turn text around, as reading gives them.
 */
export function partiesIn(value: string | undefined): Party[] {
  if (!value) return [];
  const parties: Party[] = [];
  let phrase = '';
  let angle: string | null = null;
  let inAngle = false;
  let quoting = false;
  let comment = 0;
  const plain = (text: string) => withoutHidden(text).replace(/\s+/g, ' ').trim() || null;
  const end = () => {
    const words = phrase.trim();
    const address = angle !== null ? plain(angle) : words.includes('@') ? plain(words) : null;
    const name = angle !== null || !words.includes('@') ? plain(wordsIn(words)) : null;
    if (address || name) parties.push({ name, address });
    phrase = '';
    angle = null;
  };
  for (let at = 0; at < value.length; at++) {
    const c = value[at];
    if (quoting) {
      if (c === '\\' && at + 1 < value.length) phrase += value[++at];
      else if (c === '"') quoting = false;
      else phrase += c;
    } else if (comment > 0) {
      if (c === '\\') at++;
      else if (c === '(') comment++;
      else if (c === ')') comment--;
    } else if (inAngle) {
      if (c === '>') inAngle = false;
      else angle += c;
    } else if (c === '"') quoting = true;
    else if (c === '(') comment = 1;
    else if (c === '<') {
      inAngle = true;
      angle = '';
    }
    // A group's name, before the people in it.
    else if (c === ':' && angle === null && !phrase.includes('@')) phrase = '';
    else if (c === ',' || c === ';') end();
    // After someone's address, nothing more is theirs until the next comma.
    else if (angle === null) phrase += c;
  }
  end();
  return parties;
}

/** Words as one search in Gmail's syntax, as the person would type them there, or undefined when nothing's left of them. */
function queryOf(words: string): string | undefined {
  // Whole characters, so an emoji is never cut in half.
  const query = Array.from(words.toWellFormed().replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 255).join('');
  return query || undefined;
}

/** The emails a list of Gmail's names, each with its thread, as the list gives them: those whose ids are Gmail's. None is an empty list, which Gmail leaves out. */
function listedIn(body: Record<string, unknown>): { id: string; threadId: string }[] {
  if (body.messages === undefined) return [];
  if (!Array.isArray(body.messages)) throw new GoogleUnreachable('Gmail');
  return (body.messages as unknown[]).filter(isMessage).map((one) => ({ id: one.id as string, threadId: one.threadId as string }));
}

/**
 * Emails by their ids, each as a list shows it, in one batch for every fifty, in the order asked:
 * those Gmail doesn't have any more are left out. Any other that Gmail didn't give makes it no answer.
 */
async function metadataOf(box: Mailbox, ids: string[]): Promise<Message[]> {
  const found: Message[] = [];
  for (let at = 0; at < ids.length; at += batchMost) {
    const some = ids.slice(at, at + batchMost);
    for (const [n, answer] of (await box.batch(some.map(metadataPath), cost.metadata)).entries()) {
      if (answer === 'gone') continue;
      if (answer instanceof Error) throw answer;
      found.push(messageIn(answer, some[n]));
    }
  }
  return found;
}

/**
 * Searches the account's mailbox as Gmail does, with its own syntax, for at most a few, newest first,
 * without what's never read: a page of a few more than shown, since what's never read is left out,
 * each email then asked for as a list shows it, in one batch, and placed. Spam and trash are searched
 * only while they aren't both on the never-read list.
 */
export async function searchMail(box: Mailbox, words: string, top: number): Promise<EmailSummary[]> {
  const q = queryOf(words);
  if (!q) return [];
  const query = new URLSearchParams({ q, maxResults: String(Math.min(top * 3, listLength)), ...(box.spamAndTrash && { includeSpamTrash: 'true' }) });
  const listed = listedIn(await box.get(`${messagesPath}?${query}`, cost.list));
  const { kept } = await keptOf(box, await metadataOf(box, listed.map((one) => one.id)));
  return kept.map(({ message, own }) => ({ ...summaryOf(message), own })).sort(newestFirst).slice(0, top);
}

/** An email to read: who it's from and to, its text, the names of its attachments, and its thread. */
export type GoogleMail = Email & { conversation: string };

/** An email with its thread around it, oldest first, as far as Homing reads it, and where its conversation stands, where Homing could tell. */
export interface MailWithThread {
  mail: GoogleMail;
  thread: EmailSummary[];
  /** Whether the thread holds emails before what Homing read of it, and after. */
  moreInThread: { earlier: boolean; later: boolean };
  standing?: Standing;
}

/**
 * Reads one email in the account's mailbox by its id, with its text and the names of its
 * attachments, and, unless left out, its thread around it, without what's never read. Undefined when
 * it isn't in the mailbox any more, and withheld when it's never read, whose text Homing doesn't ask
 * for: it's asked for as a list shows it first, and placed. Its thread, every email in it as a list
 * shows each, is asked for afresh every time, never taken from what Homing remembers, so where the
 * conversation stands is as Gmail has it now. It lists the nearest of them by when
 * each came, up to 25 up to this one, itself among them, and 25 after, and whether there's more on
 * each side. Where its conversation stands comes from the whole thread, unless Homing couldn't place
 * one of its emails.
 */
export async function readMail(box: Mailbox, id: string, { thread: withThread = true }: { thread?: boolean } = {}): Promise<MailWithThread | 'withheld' | undefined> {
  let placing: Message;
  try {
    placing = messageIn(await box.get(metadataPath(id), cost.metadata), id);
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
  const [itself] = (await keptOf(box, [placing])).kept;
  if (!itself) return 'withheld';
  const conversation = String(placing.threadId);
  const threadOf = async () => {
    if (!withThread) return undefined;
    const found = (await box.threads([conversation], true)).get(conversation);
    return Array.isArray(found) ? found : undefined;
  };
  let whole: Message;
  let thread: Message[] | undefined;
  try {
    [whole, thread] = await Promise.all([box.get(fullPath(id), cost.full).then((body) => messageIn(body, id)), threadOf()]);
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
  const summary = { ...summaryOf(whole), own: itself.own };
  const mail: GoogleMail = {
    ...summary,
    to: partiesIn(headerOf(whole, 'To')),
    cc: partiesIn(headerOf(whole, 'Cc')),
    body: await bodyOf(box, id, whole.payload),
    // Gmail doesn't tell what an email quotes apart from what its sender wrote.
    unique: null,
    attachments: attachmentsIn(whole.payload).flatMap((part) => (filenameOf(part).trim() ? [filenameOf(part).trim()] : [])),
  };
  if (!thread) return { mail, thread: [], moreInThread: { earlier: false, later: false } };
  const { kept, unsure } = await keptOf(box, thread);
  const all = kept.map(({ message, own }) => ({ ...summaryOf(message), own }));
  // Itself, even when the thread Gmail gave was from before it came.
  if (!all.some((one) => one.id === id)) all.push(summary);
  all.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0) || a.id.localeCompare(b.id));
  const at = all.findIndex((one) => one.id === id);
  const standing = unsure.size ? undefined : standingOf(kept);
  return {
    mail,
    thread: all.slice(Math.max(0, at + 1 - listLength), at + 1 + listLength),
    moreInThread: { earlier: at + 1 > listLength, later: all.length > at + 1 + listLength },
    ...(standing && { standing }),
  };
}

/** Where a conversation stands, from every email of it that keptOf kept: the newest that isn't a draft, and the newest draft. Nothing when there's neither. */
function standingOf(kept: Kept[]): Standing | undefined {
  const found = kept.map(({ message, own }) => emailFound({ ...summaryOf(message), own })).sort(newestFirst);
  const newest = found.find((one) => one.own !== 'draft');
  const draft = found.find((one) => one.own === 'draft');
  if (!newest && !draft) return undefined;
  return { ...(newest && { newest }), ...(draft && { draft }) };
}

/** A part of an email's MIME tree, as Gmail gives it. */
type Part = Record<string, unknown>;

/** A part's type, in lower case, such as text/plain, or empty when Gmail doesn't say. */
const typeOf = (part: Part) => (typeof part.mimeType === 'string' ? part.mimeType.toLowerCase() : '');
/** The parts a part holds, those that are parts. */
const partsOf = (part: Part) => (Array.isArray(part.parts) ? (part.parts as unknown[]).filter((one): one is Part => typeof one === 'object' && one !== null) : []);
/** A part's file name, as Gmail gives it, with its encoded words decoded, or empty for none. */
const filenameOf = (part: Part) => (typeof part.filename === 'string' ? wordsIn(part.filename) : '');
/** What a part's body holds, as Gmail gives it: its size, and its data, or the id Gmail keeps it apart by. */
const bodyIn = (part: Part) => (part.body ?? {}) as { size?: unknown; data?: unknown; attachmentId?: unknown };
/** How a part says it's shown: attachment, inline, or empty. */
const dispositionOf = (part: Part) => (headerOf(part, 'Content-Disposition') ?? '').split(';')[0].trim().toLowerCase();

/**
 * Whether a part is attached to its email rather than its text: one with a file name, but an image
 * shown in the text, which has a content id and isn't marked as an attachment, or one marked as an
 * attachment, with a name or without.
 */
function attached(part: Part): boolean {
  if (dispositionOf(part) === 'attachment') return true;
  return Boolean(filenameOf(part).trim()) && headerOf(part, 'Content-ID') === undefined;
}

/**
 * The files attached to an email, as its MIME tree has them: each part attached to it, never one
 * inside an email attached to it, which belongs to that email, and never an image shown in its text.
 */
function attachmentsIn(part: unknown, depth = 0): Part[] {
  if (typeof part !== 'object' || part === null || depth > 20) return [];
  const one = part as Part;
  if (attached(one)) return [one];
  if (typeOf(one) === 'message/rfc822') return [];
  return partsOf(one).flatMap((child) => attachmentsIn(child, depth + 1));
}

/**
 * The parts of an email's MIME tree that are its text, never one attached to it or inside an email
 * attached to it: of each choice of forms, its plain text, or else the last form that has text, such
 * as its HTML, and of anything else that holds parts, the text of each, in order.
 */
function textParts(part: unknown, depth = 0): Part[] {
  if (typeof part !== 'object' || part === null || depth > 20) return [];
  const one = part as Part;
  const type = typeOf(one);
  if (attached(one) || type === 'message/rfc822') return [];
  if (type === 'multipart/alternative') {
    const forms = partsOf(one);
    const plain = forms.find((form) => typeOf(form) === 'text/plain' && !attached(form));
    if (plain) return [plain];
    for (const form of [...forms].reverse()) {
      const found = textParts(form, depth + 1);
      if (found.length) return found;
    }
    return [];
  }
  if (type.startsWith('multipart/')) return partsOf(one).flatMap((child) => textParts(child, depth + 1));
  return type === 'text/plain' || type === 'text/html' ? [one] : [];
}

/**
 * An email's text, never its HTML: each part of its text, its plain text as it is, without the line
 * breaks and spaces it ends with, and HTML turned into text, in the character set it names, or UTF-8
 * where it names none Homing knows, one after another.
 * A part Gmail keeps apart is asked for by its id. Empty for an email without text.
 */
async function bodyOf(box: Mailbox, id: string, payload: unknown): Promise<string> {
  const texts = await Promise.all(
    textParts(payload).map(async (part) => {
      const bytes = await bytesOf(box, id, part);
      if (!bytes) return '';
      const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(headerOf(part, 'Content-Type') ?? '')?.[1];
      let text: string;
      try {
        text = new TextDecoder(charset ?? 'utf-8').decode(bytes);
      } catch {
        text = new TextDecoder().decode(bytes);
      }
      return typeOf(part) === 'text/html' ? textOf(text) : text.replace(/\s+$/, '');
    }),
  );
  return texts.filter((text) => text.trim()).join('\n\n');
}

/** A part's bytes, as Gmail gives them in base64url, in the part or asked for by the id it keeps them apart by, or undefined for a part without a body. */
async function bytesOf(box: Mailbox, id: string, part: Part): Promise<Buffer | undefined> {
  const body = bodyIn(part);
  const data = typeof body.data === 'string' ? body.data : typeof body.attachmentId === 'string' ? dataIn(await box.get(attachmentPath(id, body.attachmentId), cost.attachment)) : undefined;
  return data === undefined ? undefined : Buffer.from(data, 'base64url');
}

/** The data of a part Gmail kept apart, in base64url, or it's no answer. */
function dataIn(body: Record<string, unknown>): string {
  if (typeof body.data !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(body.data)) throw new GoogleUnreachable('Gmail');
  return body.data;
}

/**
 * One file attached to an email, by its name as `read` gives it, for Homing to keep: the email is
 * placed as reading places it first, so nothing of one on the never-read list is asked for. Then its
 * MIME tree is read, its files listed as `read` lists them, and an attached email isn't a file. Only
 * once Gmail's size for the file is within most are its bytes asked for, by the id Gmail keeps them
 * by in this answer, which differs from one answer to the next, and its size from its base64url,
 * counted before it's decoded, decides. Undefined when the email isn't in the mailbox, or went meanwhile.
 */
async function attachedFile(box: Mailbox, id: string, name: string, most: number): Promise<Attached | 'withheld' | undefined> {
  const shown = (value: string) => oneLine(value).normalize('NFC');
  try {
    const placing = messageIn(await box.get(metadataPath(id), cost.metadata), id);
    if ((await keptOf(box, [placing])).kept.length === 0) return 'withheld';
    const whole = messageIn(await box.get(fullPath(id), cost.full), id);
    const listed = attachmentsIn(whole.payload).filter((part) => shown(filenameOf(part)));
    const named = listed.filter((part) => shown(filenameOf(part)) === shown(name));
    if (named.length === 0) return { none: listed.map((part) => filenameOf(part).trim()) };
    if (named.length > 1) return { several: named.length };
    const [found] = named;
    if (typeOf(found) === 'message/rfc822') return { notFile: true };
    const body = bodyIn(found);
    if (typeof body.size === 'number' && body.size > most) return { larger: body.size };
    if (typeof body.data !== 'string' && typeof body.attachmentId !== 'string') {
      // A file without a byte in it, which Gmail gives no data for.
      if (body.size === 0) return { bytes: new Uint8Array() };
      throw new GoogleUnreachable('Gmail');
    }
    const data = typeof body.data === 'string' ? body.data : dataIn(await box.get(attachmentPath(id, body.attachmentId as string), cost.attachment));
    if (!/^[A-Za-z0-9_-]*={0,2}$/.test(data)) throw new GoogleUnreachable('Gmail');
    // Three bytes for each four characters, less what a last group lacks, so one larger than Gmail said is never decoded.
    const characters = data.replace(/=+$/, '').length;
    const size = Math.floor((characters * 3) / 4);
    return size > most ? { larger: size } : { bytes: Buffer.from(data, 'base64url') };
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
}

/** Gmail's answer to a call within Homing's time limit and fifteen seconds. */
const within = (signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000));

/**
 * Calls the Gmail API with the account's token, at a path of the account's own mailbox only, so the
 * token never goes anywhere else, to read what's there.
 */
async function gmail(settings: GoogleSettings, token: string, path: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (!path.startsWith(ownPath)) throw new GoogleRefused('api_refused', 'not_own');
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${settings.api}${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: within(signal) });
    text = await response.text();
  } catch {
    throw new GoogleUnreachable('Gmail');
  }
  return answerOf(response.status, response.headers.get('retry-after'), text, path);
}

/**
 * Calls the Gmail API several times at once, in one of Google's batches, with the account's token:
 * each call a read of the account's own mailbox, answered on its own, by the id it was sent with,
 * which Google's answer may give in any order. A call missing from the answer got none.
 */
async function batched(settings: GoogleSettings, token: string, paths: string[], signal?: AbortSignal): Promise<Answered[]> {
  if (!paths.every((path) => path.startsWith(ownPath))) throw new GoogleRefused('api_refused', 'not_own');
  const boundary = `homing_${randomBytes(12).toString('hex')}`;
  const body = `${paths.map((path, at) => `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <item${at}>\r\n\r\nGET ${path}\r\nAccept: application/json\r\n\r\n`).join('')}--${boundary}--\r\n`;
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${settings.api}/batch/gmail/v1`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/mixed; boundary=${boundary}` },
      body,
      signal: within(signal),
    });
    text = await response.text();
  } catch {
    throw new GoogleUnreachable('Gmail');
  }
  if (!response.ok) answerOf(response.status, response.headers.get('retry-after'), text, '/batch/gmail/v1');
  const answers = answersIn(response.headers.get('content-type'), text);
  if (!answers) throw new GoogleUnreachable('Gmail');
  return paths.map((path, at) => {
    const one = answers.get(`item${at}`);
    if (!one) return new GoogleUnreachable('Gmail');
    try {
      return answerOf(one.status, one.retryAfter, one.body, path);
    } catch (error) {
      return answeredOf(error);
    }
  });
}

/**
 * The answers in a batch's answer, as Google gives them: multipart/mixed, each part an HTTP answer,
 * by the id of the call it answers, with its status, how long it asks Homing to wait, and its body.
 * Undefined for anything else.
 */
function answersIn(type: string | null, text: string): Map<string, { status: number; retryAfter: string | null; body: string }> | undefined {
  const boundary = /^multipart\/mixed\s*;.*\bboundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type ?? '');
  if (!boundary) return undefined;
  const split = (value: string) => {
    const blank = /\r?\n\r?\n/.exec(value);
    return blank ? [value.slice(0, blank.index), value.slice(blank.index + blank[0].length)] : [value, ''];
  };
  const answers = new Map<string, { status: number; retryAfter: string | null; body: string }>();
  for (const part of text.split(`--${boundary[1] ?? boundary[2]}`).slice(1)) {
    if (part.startsWith('--')) break;
    const [head, answer] = split(part.replace(/^\r?\n/, ''));
    const id = /^content-id:\s*<?response-([^>\s]+)>?\s*$/im.exec(head)?.[1];
    const [status, body] = split(answer);
    const code = /^HTTP\/[\d.]+\s+(\d{3})\b/.exec(status)?.[1];
    if (id === undefined || code === undefined) continue;
    answers.set(id, { status: Number(code), retryAfter: /^retry-after:\s*(.+?)\s*$/im.exec(status)?.[1] ?? null, body: body.replace(/\s+$/, '') });
  }
  return answers;
}

/**
 * What Google's answer to a call means: its body, a JSON object, or, for anything else, why not. A
 * status of 5xx or 429, or a 403 for being asked too often, is Google not answering, with how long it
 * asked Homing to wait, and an answer cut short, or that isn't JSON, is no answer. Every other is a
 * refusal, by Google's reason for it, and for the mailbox's profile, one that says the account has
 * no Gmail, that it has no mailbox.
 */
function answerOf(status: number, retryAfter: string | null, text: string, path: string): Record<string, unknown> {
  const body = objectIn(text);
  if (status >= 200 && status < 300) {
    if (!body) throw new GoogleUnreachable('Gmail');
    return body;
  }
  const wait = Number(retryAfter);
  const waiting = wait > 0 ? Math.min(Math.ceil(wait), 3600) : undefined;
  if (status >= 500 || status === 429) throw new GoogleUnreachable('Gmail', waiting);
  const reasons = reasonsOf(body);
  if (status === 403 && reasons.some((reason) => rateLimited.has(reason))) throw new GoogleUnreachable('Gmail', waiting);
  if (path === profilePath && reasons.includes('failedPrecondition')) throw new GoogleRefused('no_mailbox', 'failedPrecondition');
  throw new GoogleRefused('api_refused', reasons.find((reason) => notAllowed.has(reason)) ?? reasons[0] ?? `http_${status}`, status);
}

/** Google's reasons in an error it answered with: each of its errors', those of its details, then its status. */
function reasonsOf(body: Record<string, unknown> | undefined): string[] {
  const error = (body?.error ?? {}) as { errors?: unknown; details?: unknown; status?: unknown };
  const reasons = (list: unknown) => (Array.isArray(list) ? list.flatMap((one) => (typeof one?.reason === 'string' ? [one.reason as string] : [])) : []);
  return [...reasons(error.errors), ...reasons(error.details), ...(typeof error.status === 'string' ? [error.status] : [])];
}

/** A JSON object, or undefined for anything else. */
function objectIn(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Who signed in, as Google's OpenID Connect says, with the account's token: its name, where it gives one. */
async function userinfo(settings: GoogleSettings, token: string): Promise<Record<string, unknown>> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${settings.userinfo}/v1/userinfo`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: within() });
    text = await response.text();
  } catch {
    throw new GoogleUnreachable('signing in');
  }
  return answerOf(response.status, response.headers.get('retry-after'), text, '/v1/userinfo');
}

interface TokenAnswer {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  id_token?: unknown;
  scope?: unknown;
}

/** Calls Google's token endpoint as this client, with its secret. Its answer is never logged, and nor is the request. */
async function token(settings: GoogleSettings, body: Record<string, string>): Promise<TokenAnswer> {
  const form = new URLSearchParams({ client_id: settings.clientId, client_secret: settings.secret, ...body });
  let response: Response;
  try {
    response = await fetch(`${settings.token}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new GoogleUnreachable('signing in');
  }
  const answer = (await response.json().catch(() => ({}))) as TokenAnswer & { error?: unknown };
  if (response.ok) return answer;
  if (response.status >= 500 || response.status === 429) throw new GoogleUnreachable('signing in');
  throw new GoogleRefused(typeof answer.error === 'string' ? answer.error : `http_${response.status}`);
}

function tokensOf(answer: TokenAnswer, previousRefresh?: string): Tokens {
  const refresh = typeof answer.refresh_token === 'string' && answer.refresh_token ? answer.refresh_token : previousRefresh;
  if (typeof answer.access_token !== 'string' || !answer.access_token || !refresh) throw new GoogleRefused('no_tokens');
  const seconds = typeof answer.expires_in === 'number' ? answer.expires_in : Number(answer.expires_in);
  return { access: answer.access_token, refresh, expiresAt: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000) };
}

/** A Workspace domain, as the ID token's hd claim gives it: letters, digits and hyphens, with a dot. */
const domainShape = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/**
 * The ID token's claims, once they're shown to be for this client, this attempt, and from Google,
 * which writes its issuer with https:// or without: the account's id, its Workspace domain, in lower
 * case, where it's in one, and its address.
 */
function idTokenClaims(settings: GoogleSettings, idToken: unknown, nonce: string): { sub: string; domain: string | null; email: string | null } {
  let claims: Record<string, unknown>;
  try {
    claims = decodeJwt(String(idToken));
  } catch {
    throw new GoogleRefused('invalid_id_token');
  }
  const { aud, iss, sub, exp, hd, email } = claims;
  const domain = typeof hd === 'string' ? hd.trim().toLowerCase() : null;
  const fits =
    aud === settings.clientId &&
    claims.nonce === nonce &&
    (iss === settings.accounts || iss === new URL(settings.accounts).host) &&
    typeof sub === 'string' && /^[\w-]{1,255}$/.test(sub) &&
    typeof exp === 'number' && exp * 1000 > Date.now() - 5 * 60_000 &&
    (hd === undefined || (domain !== null && domainShape.test(domain)));
  if (!fits) throw new GoogleRefused('invalid_id_token');
  return { sub, domain, email: textIn(email) };
}

/** The permissions Google granted, as Homing names them: email and profile rather than their addresses, which Google answers with. */
function grantedScopes(scope: unknown): string[] {
  const named: Record<string, string> = { 'https://www.googleapis.com/auth/userinfo.email': 'email', 'https://www.googleapis.com/auth/userinfo.profile': 'profile' };
  return [...new Set(String(scope ?? '').split(/\s+/).filter(Boolean).map((value) => named[value] ?? value))];
}
