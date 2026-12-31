// Google, for a person's Gmail and Google Calendar (spec §7), as a connector
// (connectors.ts). A person signs in on Google's own page, with a Google
// Workspace account or a personal one, and allows Homing to read their mail;
// Homing then reads it as them, with what they allowed only. Letting Homing act
// for them asks once more, on the same page, and brings their calendar, which
// is in google-calendar.ts. This is the sign-in itself, over plain HTTPS: OAuth
// 2.0's authorization code flow with PKCE and OpenID Connect, Homing proving it
// is its OAuth client with the client's secret. Then two calls confirm what
// was connected. Later, the Gmail API searches and reads the person's mail,
// and fetches an attachment for Homing to keep, when they ask for it. It lists
// the mailbox in order, for an assistant reading it from its oldest mail, by
// days, by where, and what waits in its inbox. Acting, it files and marks
// emails as the person would, many at once, and writes drafts, as MIME Homing
// writes whole, which it sends only once the person approves each. Gmail keeps
// labels where Outlook keeps folders, and an email's conversation as its
// thread, which Homing reads whole, in batches. Gmail lists only newest first,
// so oldest first is read in windows of time. Google allows each person only
// so much a minute, which Homing keeps within by its own count. What's about
// email in general is in mail.ts, and the MIME itself in mime.ts.

import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeJwt } from 'jose';
import type { Access, Action, Attached, Connector, Grant, Listed, NeverRead, Nowhere, Organize, Organized, Outcome, Party, Sends, Sent, Standing, Taken, Tokens, Unsent, Waits } from './connectors.ts';
import { googleCalendar } from './google-calendar.ts';
import {
  emailFound, emailItem, htmlOfText, mailbox, mailOfText, signatureHtmlLength, signatureLength, signed, textOf, withheld,
  type Attachment, type Compose, type Composed, type Destination, type Draft, type Email, type EmailSummary, type Marks, type OutgoingMail, type Quoting, type SignatureSuggested, type Where,
} from './mail.ts';
import { mimeOf, messageIdIn, messageIdsIn, NotWritable, writableAddress, type Carried, type Mailbox as Addressed } from './mime.ts';
import { hides, oneLine, quoted, withoutHidden } from './places.ts';
import { signatureOfHtml } from './signature-html.ts';
import { answerZone } from './times.ts';

/** How this Homing signs people in with Google: its OAuth client, a web application in Google Cloud. */
export interface GoogleSettings {
  /** The client's id and secret, which Google's web clients prove themselves with. */
  clientId: string;
  secret: string;
  /** Where Google signs people in, gives tokens and says who signed in, the Gmail API, and the Calendar API. Tests point them at a stand-in. */
  accounts: string;
  token: string;
  userinfo: string;
  api: string;
  calendar: string;
  /** What time it is for Google's limits on each minute, in milliseconds since the epoch: the stand-in's own in tests, which they move on. */
  clock?: () => number;
}

/** Reading mail, as Google names it. */
export const gmailRead = 'https://www.googleapis.com/auth/gmail.readonly';

/** What connecting asks for: signing in, the person's address and name, and reading their mail. */
export const scopes = ['openid', 'email', 'profile', gmailRead];

/** Organizing mail, as Google names it, which Google's page says also writes and sends it. */
export const gmailModify = 'https://www.googleapis.com/auth/gmail.modify';

/** Seeing and changing events in the person's calendars, as Google names it, which is what reading and acting in their calendar takes. */
export const calendarEvents = 'https://www.googleapis.com/auth/calendar.events';

/**
 * Seeing when the calendars the account has access to are busy, as Google names it: the narrowest
 * permission free and busy times take that seeing and changing events doesn't cover.
 */
export const calendarFreeBusy = 'https://www.googleapis.com/auth/calendar.events.freebusy';

/**
 * What letting Homing act for them asks for, on Google's page, together: organizing their mail, seeing
 * and changing the events in their calendar, and seeing when colleagues are busy. Nothing more until
 * the person asks for that.
 */
export const acting = [gmailModify, calendarEvents, calendarFreeBusy];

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
    calendar: 'https://www.googleapis.com',
  };
}

/** Google refused, with its error code, such as invalid_grant, and of its APIs, its reason and the status it answered with. Never with a token in it. */
export class GoogleRefused extends Error {
  override name = 'GoogleRefused';
  readonly code: string;
  /** Google's own reason, such as insufficientPermissions, when it gave one. */
  readonly detail?: string;
  /** The HTTP status Google's API answered with. */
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
  /**
   * Whether Google said Homing asked too often, or the account sent as much mail as it may for now,
   * which it says instead of doing what was asked, so nothing was done.
   */
  readonly limited: boolean;
  /** The status Google answered with, and its reason, where it answered at all, for the log. */
  readonly answered?: { status: number; reason?: string };
  constructor(what: string, retryAfter?: number, limited = false, answered?: { status: number; reason?: string }) {
    super(`Google didn’t answer ${what}.`);
    this.retryAfter = retryAfter;
    this.limited = limited;
    this.answered = answered && { status: answered.status, ...(answered.reason && { reason: answered.reason.replace(/[^\w.-]/g, '').slice(0, 60) }) };
  }
}

/**
 * Homing asked as much as Google allows the account in a minute, so nothing was done: by its own
 * count, before asking, or as Google refused it without saying how long to wait. There's room again
 * in retryAfter seconds, by Homing's count.
 */
export class GooglePaced extends GoogleUnreachable {
  override name = 'GooglePaced';
  declare readonly retryAfter: number;
  constructor(what: string, seconds: number, answered?: { status: number; reason?: string }) {
    super(what, seconds, true, answered);
    this.message = `Homing kept within Google’s limit for ${what} in a minute.`;
  }
}

/** Google's APIs' reasons for refusing what the account doesn't allow Homing, such as a permission its owner withdrew, or one their organization doesn't. */
export const notAllowed = new Set(['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'domainPolicy']);
/** Its reasons for being asked too often, which it answers with 403, as well as with 429. */
const rateLimited = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED']);

/**
 * Google as a connector: the account's own mailbox, wherever the connection is used, and its calendar
 * once the person lets Homing act for them, and, once this Homing is set up for it, the sign-in, the
 * Gmail API and the Calendar API. Its account is the Workspace domain, or personal, and the account's
 * id at Google.
 */
export function googleConnector(settings?: GoogleSettings): Connector {
  const set = (): GoogleSettings => {
    if (!settings) throw new Error('Google isn’t set up on this Homing.');
    return settings;
  };
  const memory: Memory = { labels: new Map(), threads: new Map(), windows: new Map(), addresses: new Map(), conversations: new Map() };
  // Google's minute for each account, for Gmail in its quota units and for Google Calendar in requests.
  const clock = settings?.clock ?? Date.now;
  const minutes = { gmail: new GoogleMinute('Gmail', 6_000, 'units', clock), calendar: new GoogleMinute('Google Calendar', 600, 'requests', clock) };
  // Once, that an email carried a label Homing couldn't place it by.
  let said = false;
  const unplaced = () => {
    if (!said) console.warn('google: an email carried a label its mailbox’s labels didn’t list, so Homing withheld it. If this keeps happening, Gmail’s ids for an email’s labels may not be its labels’ own. Said once.');
    said = true;
  };
  const boxOf = (access: Access) => mailboxOf(set(), access, memory, minutes.gmail, unplaced);
  return {
    id: 'google',
    name: 'Google',
    vendor: 'Google',
    ready: settings !== undefined,
    settings: 'Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, and the OAuth client in Google Cloud. See docs/deployment.md.',
    ids: googleIds,
    // Google's page says organizing mail writes drafts and sends them too.
    abilities: {
      'read mail': [gmailRead],
      'organize mail and write drafts': [gmailModify],
      'send mail and invitations you approve': [gmailModify, calendarEvents],
      'read and change your calendar': [calendarEvents, calendarFreeBusy],
    },
    acting,
    actingSaid: 'Homing may then search and read your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one.',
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
      // The account's mailbox, and its calendar once the person let Homing act for them, which is what reaches it.
      own: ({ account, scopes }) => [{ kind: 'mailbox', resource: account }, ...(scopes.includes(calendarEvents) ? [{ kind: 'calendar', resource: account }] : [])],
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
        // Reading mail reads its settings, so suggesting it needs nothing more.
        signature: async (access) => ownSignature(await boxOf(access)),
        neverRead: { takes: ['sender', 'folder'], standard },
        inOrder: {
          parts: partsSaid,
          list: async (access, window) => listMail(await boxOf(access), window),
          search: async (access, words, options) => searchInOrder(await boxOf(access), words, options),
          standing: async (access, conversations) => standings(await boxOf(access), conversations),
        },
        waiting: async (access, { now, most, asking }) => waitingIn(await boxOf(access), { now, most, asking }),
        waitsIn: ['inbox'],
        // Writing drafts and organizing mail, at once, as its owner would, and sending what its owner approves.
        actions: {
          send: { needs: [gmailModify], run: async (access, input) => compose(await boxOf(access), input) } satisfies Action<Compose, Composed | 'withheld' | undefined>,
          reply: { needs: [gmailModify], run: async (access, input) => compose(await boxOf(access), input) } satisfies Action<Compose, Composed | 'withheld' | undefined>,
          forward: { needs: [gmailModify], run: async (access, input) => compose(await boxOf(access), input) } satisfies Action<Compose, Composed | 'withheld' | undefined>,
          // Filing and marking many emails at once, in batches.
          organize: { needs: [gmailModify], run: async (access, input) => organizeMail(await boxOf(access), input) } satisfies Action<Organize, Organized[]>,
        },
        sends: {
          needs: [gmailModify],
          personal: (tenant) => tenant.toLowerCase() === personalAccounts,
          taken: async (access, mail) => takenOf(await checkDraft(await boxOf(access), mail), mail),
          send: async (access, mail) => sendDraft(await boxOf(access), mail),
          went: async (access, mail) => wentDraft(await boxOf(access), mail),
          refusal: sendRefusal,
          discard: async (access, mail) => discardDraft(await boxOf(access), mail),
        } satisfies Sends<OutgoingMail>,
      },
      calendar: googleCalendar(set, minutes.calendar),
    },
    refused: (error) => {
      if (error instanceof GooglePaced) return 'paced';
      if (error instanceof GoogleUnreachable) return 'try later';
      // An email Homing can't write as MIME, such as to an address that isn't plain ASCII, which nothing asked of Google can change.
      if (error instanceof NotWritable) return 'refused';
      if (!(error instanceof GoogleRefused)) return undefined;
      if (error.signInAgain) return 'sign in again';
      if (error.homingItself) return 'homing settings';
      // Google refused a token before it expired, such as after the person revoked Homing's access.
      if (renewing(error)) return 'renew';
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

/**
 * Google's ids for events: lower case letters and digits, from 5 to 1,024 of them, with _ in those
 * Google makes for events that came from elsewhere, and for one occurrence of a series, the series'
 * id, _ and when it would start, its day, and for one at a time, its time in UTC, such as
 * 20270104T080000Z.
 */
export const eventIds = /^[a-z0-9_]{5,1024}(?:_\d{8}(?:T\d{6}Z)?)?$/;

/** The ids of the account's items: an email's, as Gmail gives them, or an event's, as Google Calendar does. */
const googleIds = /^(?:[0-9a-f]{1,32}|[a-z0-9_]{5,1024}(?:_\d{8}(?:T\d{6}Z)?)?)$/;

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
/** Changing an email's labels, and putting it in Gmail's Trash. */
const modifyPath = (id: string) => `${messagesPath}/${encodeURIComponent(id)}/modify`;
const trashPath = (id: string) => `${messagesPath}/${encodeURIComponent(id)}/trash`;
/** The addresses the account sends as, each with the signature Gmail adds to what's written in its own app. */
const sendAsPath = '/gmail/v1/users/me/settings/sendAs';
/**
 * Where Gmail takes what's uploaded to the account's own mailbox, as an email whole for a draft, which
 * only a change goes to; its drafts, one of them by Gmail's id for the draft, with its email as a list
 * shows it, whole, or only its id and labels; and sending one.
 */
const uploadPath = '/upload/gmail/v1/users/me/';
const draftUpload = '/upload/gmail/v1/users/me/drafts?uploadType=multipart';
const draftsPath = '/gmail/v1/users/me/drafts';
const draftPath = (id: string, format?: 'full' | 'minimal') => `${draftsPath}/${encodeURIComponent(id)}${format ? `?format=${format}` : ''}`;
const sendPath = '/gmail/v1/users/me/drafts/send';
/** An email, and every email of a thread, with only its Message-ID, by which Homing finds what it sent. */
const sentIdPath = (id: string) => `${messagesPath}/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID`;
const sentThreadPath = (id: string) => `/gmail/v1/users/me/threads/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID`;
/** Gmail's id for a draft, which isn't its email's: such as r-5367958493047234561. */
const draftIds = /^[\w-]{1,100}$/;
/** The most an email Gmail takes through its upload endpoint may be, in bytes, as its reference says. */
const uploadMost = 36_700_160;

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
 * minute Google gives each person, with room for another use beside it; uses one after another keep
 * within it too (GoogleMinute). How long it asks for more is Homing's to say, by its time limit.
 */
export const mostRequests = 40;
export const unitsAtMost = 4_000;

/** What each call costs in Google's quota units, as Google lists them since 1 May 2026. */
const cost = {
  list: 5, metadata: 20, full: 60, thread: 40, attachment: 20, labels: 1, profile: 1, sendAs: 1, modify: 5, bulkModify: 50, trash: 20,
  draftCreate: 10, draftDelete: 10, draftGet: 20, draftFull: 60, draftList: 5, send: 100,
} as const;

/** How many calls one of Google's batches holds: 100 at most, and Google recommends 50. */
const batchMost = 50;

/** One use of a mailbox has asked Gmail as much as it may. */
class AskedEnough extends Error {}

/** How long Google's limits count what an account asked: a minute. */
const minuteLength = 60_000;

/** How many accounts Homing counts Google's minute for at once, and how many lines it keeps from saying twice in a minute, the oldest forgotten first. */
const accountsCounted = 1_000;

/**
 * Google's limit on what each account asks of one of its APIs in a minute, as Homing counts it: in
 * memory, across uses, by the account, what each request cost and when, in what Google counts. Of
 * Gmail, 6,000 quota units a minute for each person, and of Google Calendar, 600 requests. Homing
 * asks for nine tenths of that at most, so Google counting a little differently still leaves room.
 * Before each request it has room for what that costs, or waits while the use's time limit
 * holds the wait, as it does for a short wait Google asks for, or else asks nothing and says how
 * long until there's room. What Google answers instead of doing what was asked is a line for
 * whoever runs Homing, never with a token, an id or anything from the account, and so is Homing
 * holding back, each at most once a minute for an account and reason, so a burst doesn't flood the
 * log. Google refusing for the minute without saying how long to wait waits until what Homing
 * counted first ages out, or a minute when it counted nothing.
 */
export class GoogleMinute {
  readonly api: string;
  readonly allows: number;
  readonly unit: string;
  private readonly clock: () => number;
  private readonly spent = new Map<string, { at: number; units: number }[]>();
  private readonly said = new Map<string, number>();
  constructor(api: string, allows: number, unit: string, clock: () => number = Date.now) {
    this.api = api;
    this.allows = allows;
    this.unit = unit;
    this.clock = clock;
  }

  /** What Homing asks of an account in a minute at most. */
  get most(): number {
    return Math.floor(this.allows * 0.9);
  }

  /** What the account spent in the minute up to now, oldest first. */
  private lately(account: string, now: number): { at: number; units: number }[] {
    const spent = (this.spent.get(account) ?? []).filter((one) => one.at > now - minuteLength);
    if (spent.length) this.spent.set(account, spent);
    else this.spent.delete(account);
    return spent;
  }

  /** How many milliseconds until the account has room for so much more, or none when it has. */
  wait(account: string, units: number): number {
    const now = this.clock();
    const spent = this.lately(account, now);
    let total = spent.reduce((sum, one) => sum + one.units, 0);
    if (total + units <= this.most) return 0;
    for (const one of spent) {
      total -= one.units;
      if (total + units <= this.most) return one.at + minuteLength - now;
    }
    return minuteLength;
  }

  /** Counts what a request costs the account, as it's asked. */
  spend(account: string, units: number): void {
    const now = this.clock();
    const spent = this.lately(account, now);
    if (!this.spent.has(account) && this.spent.size >= accountsCounted) this.spent.delete(this.spent.keys().next().value!);
    this.spent.set(account, [...spent, { at: now, units }]);
  }

  /** How many seconds until what the account spent first in the minute ages out, or a minute when Homing counted nothing. */
  untilOldest(account: string): number {
    const now = this.clock();
    const [oldest] = this.lately(account, now);
    return oldest ? Math.max(1, Math.ceil((oldest.at + minuteLength - now) / 1000)) : minuteLength / 1000;
  }

  /** A line for whoever runs Homing, unless it said the same of the account in the last minute. */
  say(account: string, reason: string, line: string): void {
    const now = this.clock();
    const key = `${account} ${reason}`;
    if ((this.said.get(key) ?? -Infinity) > now - minuteLength) return;
    this.said.delete(key);
    if (this.said.size >= accountsCounted) this.said.delete(this.said.keys().next().value!);
    this.said.set(key, now);
    console.warn(line);
  }

  /**
   * What Google answered instead of doing what was asked, said for whoever runs Homing: the API, the
   * status and Google's reason, and how long to wait, where that's known. A refusal for the minute
   * without a wait said is Homing's pacing, with how long until what it counted first ages out.
   */
  heard(account: string, error: unknown): unknown {
    if (error instanceof GooglePaced) return error;
    const seconds = (wait: number) => `${wait} ${wait === 1 ? 'second' : 'seconds'}`;
    if (error instanceof GoogleUnreachable) {
      const { status, reason } = error.answered ?? {};
      const minute = error.limited && (status === 429 || rateLimited.has(reason ?? ''));
      const wait = error.retryAfter ?? (minute ? this.untilOldest(account) : undefined);
      const what = status === undefined
        ? 'didn’t answer'
        : status < 300
          ? `gave an answer Homing couldn’t read (${status})`
          : `${error.limited ? 'refused for quota' : 'didn’t answer'} (${status}${reason ? ` ${reason}` : ''})`;
      this.say(account, `${status} ${reason}`, `google: ${this.api} ${what}${wait ? `, asked to wait ${seconds(wait)}` : ''}`);
      return minute && error.retryAfter === undefined ? new GooglePaced(this.api, wait!, error.answered) : error;
    }
    // What isn't there, and a token Google refused before it expired, which a new one settles, are no news.
    if (error instanceof GoogleRefused && error.status !== undefined && ![401, 404, 410].includes(error.status)) {
      this.say(account, `${error.status} ${error.detail}`, `google: ${this.api} refused (${error.status}${error.detail ? ` ${error.detail}` : ''})`);
    }
    return error;
  }

  /**
   * Asks for an account within the minute, as the class says, for what the request costs: the
   * request itself, waiting for room first, and what it got, or why not. Never asked twice.
   */
  async ask<T>(access: Access, units: number, request: () => Promise<T>): Promise<T> {
    for (;;) {
      const wait = this.wait(access.resource, units);
      if (wait <= 0) break;
      const seconds = Math.ceil(wait / 1000);
      const holds = seconds <= waitsAtMost && access.left() >= wait + leftToAsk;
      const near = `${this.allows.toLocaleString('en-US')} ${this.unit} a minute`;
      this.say(access.resource, 'paced', `google: Homing held back from ${this.api} for an account near Google’s limit of ${near}, and ${holds ? 'waited' : 'asked to wait'} ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);
      if (!holds) throw new GooglePaced(this.api, seconds);
      await delay(wait, undefined, { signal: access.signal }).catch(() => Promise.reject(new GooglePaced(this.api, seconds)));
    }
    this.spend(access.resource, units);
    try {
      return await request();
    } catch (error) {
      throw this.heard(access.resource, error);
    }
  }
}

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
  /**
   * Changes something in the account's own mailbox, at a path of its own, with what to change, if
   * anything, as JSON or as it is uploaded, for so many units, by posting it, or deleting what's
   * there. Never asked twice.
   */
  change(path: string, body: unknown, units: number, method?: 'POST' | 'DELETE'): Promise<Record<string, unknown>>;
  /** Changes several things at once, each by posting what to change, if anything, as JSON, in one of Google's batches, for so many units each: what each got, in the order asked. Never asked twice. */
  changes(calls: { path: string; body?: unknown }[], units: number): Promise<Answered[]>;
  /** How many requests and units the use has left. */
  left(): { requests: number; units: number };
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
   * in batches of fifty, or as many as the use has units left for, then remembered for half a
   * minute. A thread whose answer isn't one is left out, and so are those Homing had no requests or
   * units left for, once it has some. When none came at all, it's no answer.
   */
  threads(ids: string[], fresh?: boolean): Promise<Map<string, Message[] | 'gone'>>;
  /** Forgets a thread Homing remembers, once something in it changed. */
  forget(thread: string): void;
  /** The conversation Homing last saw an email in, as it remembers for the connection, and remembering one it keeps. */
  conversationOf(email: string): string | undefined;
  saw(message: Message): void;
  /** The account's own address, as Gmail says, read once and remembered for the connection. */
  address(): Promise<string | null>;
  /** Records the email an action acted on, once Gmail did it. */
  acted: Access['acted'];
  /** Says, once, that an email carried a label the mailbox's labels didn't list. */
  unplaced(): void;
  /** How long a window of the mailbox in order last held some of its emails without filling a page, as Homing remembers for the connection, and remembering a new one. */
  window(): number | undefined;
  keepWindow(length: number): void;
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
 * most, the oldest forgotten first, a thousand threads each. And how long a window of the mailbox in
 * order last was that held some of its emails, so the next stretch starts from it, and the account's
 * own address, which never changes, for a link to an email Homing acted on. And, by their ids alone,
 * the conversation of each email it kept, for ten minutes, two thousand of them, so organizing those
 * a list showed reads their threads without reading each email first.
 */
interface Memory {
  labels: Map<string, { until: number; labels: Promise<Map<string, Label>> }>;
  threads: Map<string, Map<string, { until: number; messages: Message[] }>>;
  windows: Map<string, number>;
  addresses: Map<string, string>;
  conversations: Map<string, Map<string, { until: number; conversation: string }>>;
}
const labelsKnownFor = 10 * 60_000;
const threadsKeptFor = 30_000;
const mailboxesKnown = 100;
const threadsKept = 1_000;
const conversationsKnownFor = 10 * 60_000;
const conversationsKept = 2_000;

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
export const waitsAtMost = 10;
export const leftToAsk = 2_000;

/**
 * The Gmail API as the place's owner, for one use, which asks at most so many times, for so many
 * units, each request within Google's minute for the account (GoogleMinute). When Google asks Homing
 * to wait a few seconds before reading something, and the use's time limit holds the wait and the
 * request, Homing waits and asks once more, which counts too. A change is never asked twice.
 */
async function asking(settings: GoogleSettings, access: Access, minute: GoogleMinute): Promise<Asking> {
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
  // A batch's calls are answered each on its own, and so is what Google answered instead for each.
  const inBatch = (calls: Call[]) => async () => (await batched(settings, token, calls, access.signal)).map((one) => (one instanceof Error ? (minute.heard(access.resource, one) as Answered) : one));
  const get = async (path: string, each: number) => {
    spend(1, each);
    return again(() => minute.ask(access, each, () => gmail(settings, token, path, { signal: access.signal })), 1, each);
  };
  const batch = async (paths: string[], each: number): Promise<Answered[]> => {
    if (paths.length === 0) return [];
    if (paths.length === 1) return [await get(paths[0], each).catch(answeredOf)];
    spend(paths.length, each);
    return again(() => minute.ask(access, paths.length * each, inBatch(paths)), paths.length, each);
  };
  const change = async (path: string, body: unknown, each: number, method: 'POST' | 'DELETE' = 'POST') => {
    spend(1, each);
    return minute.ask(access, each, () => gmail(settings, token, path, { signal: access.signal, change: { body, method } }));
  };
  const changes = async (calls: { path: string; body?: unknown }[], each: number): Promise<Answered[]> => {
    if (calls.length === 0) return [];
    if (calls.length === 1) return [await change(calls[0].path, calls[0].body, each).catch(answeredOf)];
    spend(calls.length, each);
    return minute.ask(access, calls.length * each, inBatch(calls));
  };
  return { get, batch, change, changes, left: () => ({ requests: mostRequests - requests, units: unitsAtMost - units }) };
}

/** What a call that failed got, as a batch gives it, or the error again when it isn't Google's. */
function answeredOf(error: unknown): Answered {
  if (gone(error)) return 'gone';
  if (error instanceof GoogleRefused || error instanceof GoogleUnreachable) return error;
  throw error;
}

/** Gmail doesn't have it: an email, a thread or an attachment, such as one deleted for good. */
const gone = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && error.status === 404;

/** Google refused the token before it expired, which a new one may settle, so the whole use is asked again with it. */
const renewing = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && error.status === 401;

/** Gmail took an email's id for none it could have, which names nothing in the mailbox. */
const notAnId = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && error.status === 400 && error.detail === 'invalidArgument';

/** One use of the account's mailbox, with what Homing remembers of it for the connection. */
async function mailboxOf(settings: GoogleSettings, access: Access, memory: Memory, minute: GoogleMinute, unplaced: () => void): Promise<Mailbox> {
  const { get, batch, change, changes, left } = await asking(settings, access, minute);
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
    for (let at = 0; at < asked.length; ) {
      // As many as the use has units left for, so the last batch isn't refused whole.
      const some = asked.slice(at, at + Math.max(1, Math.min(batchMost, Math.floor(left().units / cost.thread))));
      at += some.length;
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
  const keepWindow = (length: number) => {
    memory.windows.delete(access.connection);
    if (memory.windows.size >= mailboxesKnown) memory.windows.delete(memory.windows.keys().next().value!);
    memory.windows.set(access.connection, length);
  };
  const address = async () => {
    const known = memory.addresses.get(access.connection);
    if (known) return known;
    const found = textIn((await get(profilePath, cost.profile)).emailAddress);
    if (found) memoryOf(memory.addresses, access.connection, () => found);
    return found;
  };
  const conversations = () => memoryOf(memory.conversations, access.connection, () => new Map<string, { until: number; conversation: string }>());
  const conversationOf = (email: string) => {
    const known = conversations().get(email);
    return known && known.until > Date.now() ? known.conversation : undefined;
  };
  const saw = (message: Message) => {
    const held = conversations();
    held.delete(String(message.id));
    if (held.size >= conversationsKept) held.delete(held.keys().next().value!);
    held.set(String(message.id), { until: Date.now() + conversationsKnownFor, conversation: String(message.threadId) });
  };
  return {
    get, batch, change, changes, left, never, spamAndTrash, labels, threads, unplaced, keepWindow, address, conversationOf, saw,
    window: () => memory.windows.get(access.connection),
    forget: (thread) => void memory.threads.get(access.connection)?.delete(thread),
    acted: access.acted,
  };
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

/** The one place Gmail itself has an email in, by its labels: Trash, Spam, Drafts, Inbox, Sent, or Archive when it has none of those. */
function placeOf(ids: string[]): string {
  const has = (id: string) => ids.includes(id);
  return has('TRASH') ? 'Trash' : has('SPAM') ? 'Spam' : has('DRAFT') ? 'Drafts' : has('INBOX') ? 'Inbox' : has('SENT') ? 'Sent' : 'Archive';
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
  const place = placeOf(ids);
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
 * is never mail, and one whose ids aren't Gmail's is no answer, and both are left out. The
 * conversation of each one kept is remembered, by ids alone.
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
    box.saw(message);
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
 * without characters that hide or turn text around, as reading gives them, unless they're kept, so
 * what has them can be told.
 */
export function partiesIn(value: string | undefined, { hidden = false }: { hidden?: boolean } = {}): Party[] {
  if (!value) return [];
  const parties: Party[] = [];
  let phrase = '';
  let angle: string | null = null;
  let inAngle = false;
  let quoting = false;
  let comment = 0;
  const plain = (text: string) => (hidden ? text : withoutHidden(text)).replace(/\s+/g, ' ').trim() || null;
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
      const text = decodedIn(part, bytes);
      return typeOf(part) === 'text/html' ? textOf(text) : text.replace(/\s+$/, '');
    }),
  );
  return texts.filter((text) => text.trim()).join('\n\n');
}

/** A part's text, in the character set it names, or UTF-8 where it names none Homing knows. */
function decodedIn(part: Part, bytes: Buffer): string {
  const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(headerOf(part, 'Content-Type') ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/**
 * The part of an email's MIME tree that's its text as HTML, never one attached to it or inside an
 * email attached to it: of a choice of forms, its HTML. Undefined for an email without HTML.
 */
function htmlPartIn(part: unknown, depth = 0): Part | undefined {
  if (typeof part !== 'object' || part === null || depth > 20) return undefined;
  const one = part as Part;
  if (attached(one) || typeOf(one) === 'message/rfc822') return undefined;
  if (typeOf(one) === 'text/html') return one;
  for (const child of partsOf(one)) {
    const found = htmlPartIn(child, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** An email's text as HTML, its part asked for by its id where Gmail keeps it apart, or null for an email without HTML. */
async function htmlOf(box: Mailbox, id: string, payload: unknown): Promise<string | null> {
  const part = htmlPartIn(payload);
  if (!part) return null;
  const bytes = await bytesOf(box, id, part);
  return bytes ? decodedIn(part, bytes) : '';
}

/**
 * The images an email's text shows, as its MIME tree has them: each part with a content id that
 * isn't attached and isn't text, never one inside an email attached to it.
 */
function imagesIn(part: unknown, depth = 0): Part[] {
  if (typeof part !== 'object' || part === null || depth > 20) return [];
  const one = part as Part;
  const type = typeOf(one);
  if (type === 'message/rfc822') return [];
  if (!type.startsWith('multipart/')) return contentIdOf(one) && !attached(one) && !type.startsWith('text/') ? [one] : [];
  return partsOf(one).flatMap((child) => imagesIn(child, depth + 1));
}

/** A part's content id, as its HTML names it, without its angle brackets, or undefined for none. */
const contentIdOf = (part: Part) => /^\s*<?([^<>\s]{1,250})>?\s*$/.exec(headerOf(part, 'Content-ID') ?? '')?.[1];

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
 * One file attached to an email, by its name as `read` gives it, for Homing to read or keep: the email is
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

/** The parts every mailbox has, which a list by where names, and how Homing says each. */
const partsSaid = { inbox: 'the inbox', archive: 'the archive', sent: 'the sent folder' };

/**
 * Which emails a list in order asks Gmail for and keeps to: by Gmail's labels and more of its
 * search, and, since a list isn't trusted to, a test of the labels of each email it gives. Whether
 * Gmail is asked for spam and trash too, the part's own name in Gmail, for a list by where, and
 * whether each email comes with its marks.
 */
interface Filter {
  labelIds: string[];
  q: string[];
  holds(labels: string[]): boolean;
  spamAndTrash: boolean;
  name?: string;
  marked: boolean;
}

/** Every email, as the never-read list leaves Gmail to give spam and trash or not. */
const everything = (box: Mailbox): Filter => ({ labelIds: [], q: [], holds: () => true, spamAndTrash: box.spamAndTrash, marked: false });

/** Outside spam and trash, as Gmail's own view of a label lists it. */
const outsideSpamAndTrash = (labels: string[]) => !labels.includes('SPAM') && !labels.includes('TRASH');

/**
 * The parts a list by where takes, as Gmail's own views of them list them, never spam or trash: the
 * inbox and what was sent by their labels, and the archive, which is neither, nor a draft. Gmail's
 * search leaves out the inbox and sent mail of the archive, and the test the rest.
 */
const parts: Record<keyof typeof partsSaid, Omit<Filter, 'spamAndTrash' | 'marked'>> = {
  inbox: { labelIds: ['INBOX'], q: [], holds: (labels) => labels.includes('INBOX') && outsideSpamAndTrash(labels), name: 'Inbox' },
  sent: { labelIds: ['SENT'], q: [], holds: (labels) => labels.includes('SENT') && outsideSpamAndTrash(labels), name: 'Sent' },
  archive: { labelIds: [], q: ['-in:inbox', '-in:sent'], holds: (labels) => !['INBOX', 'SENT', 'DRAFT', 'SPAM', 'TRASH'].some((id) => labels.includes(id)), name: 'Archive' },
};

/** What waits for a mailbox's owner: its inbox, outside the categories Promotions and Social. */
const waits: Filter = {
  labelIds: ['INBOX'],
  q: ['-category:promotions', '-category:social'],
  holds: (labels) => labels.includes('INBOX') && !labels.includes('CATEGORY_PROMOTIONS') && !labels.includes('CATEGORY_SOCIAL') && outsideSpamAndTrash(labels),
  spamAndTrash: false,
  marked: true,
};

/** A label's name as a path, each label on it without the spaces around it. */
const pathOf = (name: string) => name.split('/').map((part) => part.trim()).filter(Boolean).join('/');

/**
 * What a list by where lists: one of the parts every mailbox has, or one of the owner's own labels
 * by its full name, in any case, only that label itself. Or that it's never read: a part, or the
 * label or one above it, by name, whether or not it's there, so whether a label is there under one
 * that's never read never shows; Gmail's own Spam, Trash and Drafts by Homing's name for them too,
 * which a list by where doesn't take. Or that it isn't there.
 */
async function partAt(box: Mailbox, where: string): Promise<Filter | Nowhere> {
  const path = pathOf(where);
  const never = (names: string[], standard: string[] = []) => withheld({ parties: [], where: { names, standard } }, box.never);
  const part = Object.hasOwn(parts, path.toLowerCase()) ? parts[path.toLowerCase() as keyof typeof parts] : undefined;
  if (part) return never([part.name!]) ? { nowhere: 'never read' } : { ...part, spamAndTrash: false, marked: true };
  if (!path) return { nowhere: 'missing' };
  const names = path.split('/').flatMap((name, at, all) => [name, all.slice(0, at + 1).join('/')]);
  if (never(names)) return { nowhere: 'never read' };
  const found = await ownLabel(box, path);
  if (!found) {
    const made = Object.keys(standard).find((name) => standard[name].toLowerCase() === path.toLowerCase());
    return made && never([], [made]) ? { nowhere: 'never read' } : { nowhere: 'missing' };
  }
  const { id, name } = found;
  return { labelIds: [id], q: [], holds: (labels) => labels.includes(id) && outsideSpamAndTrash(labels), name, spamAndTrash: false, marked: true };
}

/** One of the owner's own labels by its full name as a path, in any case, with its id, or undefined when there's none: of those remembered, or read again. */
async function ownLabel(box: Mailbox, path: string, again = false): Promise<{ id: string; name: string } | undefined> {
  const found = [...(await box.labels(again))].find(([, label]) => label.own && pathOf(label.name).toLowerCase() === pathOf(path).toLowerCase());
  return found && { id: found[0], name: found[1].name };
}

/**
 * An email as the mailbox in order lists it: its envelope, with its To and Cc and whether its owner
 * sent it or it's their draft, its first words, where it is, and, listed by where, its marks.
 */
function listedOf({ message, where, own }: Kept, marked: boolean): Listed {
  return {
    ...emailFound({ ...summaryOf(message), own }),
    audience: { people: [...partiesIn(headerOf(message, 'To')), ...partiesIn(headerOf(message, 'Cc'))], more: 0 },
    where: where?.names[0] ?? null,
    ...(marked && { marks: marksOf(message) }),
  };
}

/** How Gmail marks an email for its owner, in the fixed words Homing uses for Outlook's marks too: unread, and starred as flagged. Gmail has no mark for replied to. */
function marksOf(message: Message): string[] {
  const labels = labelIdsOf(message);
  return [...(labels.includes('UNREAD') ? ['unread'] : []), ...(labels.includes('STARRED') ? ['flagged'] : [])];
}

/** A moment to the whole second it's in, in milliseconds. */
const wholeSecond = (at: number) => Math.floor(at / 1000) * 1000;

/** When Gmail received an email, in milliseconds, or undefined where it doesn't say so as it documents. */
function timeOf(message: Message): number | undefined {
  const { internalDate } = message;
  const at = typeof internalDate === 'string' || typeof internalDate === 'number' ? Number(internalDate) : NaN;
  return Number.isSafeInteger(at) && at > 0 ? at : undefined;
}

/** Emails by when Gmail received them, oldest first, and by id within the same moment. */
const byTime = (a: Message, b: Message) => timeOf(a)! - timeOf(b)! || String(a.id).localeCompare(String(b.id));

/** An email as Gmail's list gives it: its id and its thread's. */
type Ided = { id: string; threadId: string };

/** How many emails a page of Gmail's list holds at most, and how many emails a list in order asks for at least at once. */
const pageMost = 500;
const fewestAsked = 10;
/** How long the first window of the mailbox in order is, before Homing knows how much mail it holds. */
const firstWindow = 24 * 60 * 60_000;

/** Why a list in order stopped before its end: it asked as much as one use may, it asked for as long as it may, or Gmail didn't give all it asked for. */
type Stop = 'asked enough' | 'time' | 'failed';

/**
 * Where Gmail lists the mailbox's emails as a filter takes them, with the words of a search, from one
 * moment until another, a second wider on each side, since Gmail doesn't document whether either end
 * counts, or which of an email's moments it compares: so many to a page, from a page's token.
 */
function listPath(filter: Filter, { from, until, words, size = pageMost, page }: { from?: number; until?: number; words?: string; size?: number; page?: string }): string {
  const q = [
    ...(words === undefined ? [] : [`(${words})`]),
    ...filter.q,
    ...(from !== undefined && Number.isFinite(from) && from >= 1000 ? [`after:${Math.floor(from / 1000) - 1}`] : []),
    ...(until !== undefined && Number.isFinite(until) ? [`before:${Math.ceil(until / 1000) + 1}`] : []),
  ].join(' ');
  const query = new URLSearchParams({ ...(q && { q }), maxResults: String(size), ...(filter.spamAndTrash && { includeSpamTrash: 'true' }), ...(page && { pageToken: page }) });
  for (const id of filter.labelIds) query.append('labelIds', id);
  return `${messagesPath}?${query}`;
}

/** A page of Gmail's list: its emails, newest first, and its token for the next page while there's more. */
async function listPage(box: Mailbox, path: string): Promise<{ ids: Ided[]; next?: string }> {
  const body = await box.get(path, cost.list);
  const { nextPageToken: next } = body;
  if (next !== undefined && (typeof next !== 'string' || !next)) throw new GoogleUnreachable('Gmail');
  return { ids: listedIn(body), ...(next && { next }) };
}

/**
 * Fetches the first of the emails a list in order waits for, in the order given: by thread, which
 * gives every email of it, or each on its own as a list shows it. As many as the use has requests
 * and units for, keeping one request and the units to read the labels again, fifty at most, and
 * at most so many. Each one asked for is then fetched, as Gmail gave it, or gone; one whose answer
 * isn't one, or doesn't say when Gmail received it, isn't, and makes it failed. When none came at
 * all, it's no answer.
 */
async function fetchSome(box: Mailbox, waiting: Ided[], most: number, byThread: boolean, got: Map<string, Message | 'gone'>): Promise<{ fetched: Message[]; failed: boolean }> {
  const { requests, units } = box.left();
  const count = Math.min(batchMost, most, requests > 1 ? Math.floor((units - cost.labels) / (byThread ? cost.thread : cost.metadata)) : 0);
  if (count < 1) throw new AskedEnough();
  const fetched: Message[] = [];
  let failed = false;
  const found = (one: Ided, message: Message | undefined) => {
    if (message && timeOf(message) === undefined) {
      failed = true;
      return;
    }
    got.set(one.id, message ?? 'gone');
    if (message) fetched.push(message);
  };
  if (byThread) {
    const threads = [...new Set(waiting.map((one) => one.threadId))].slice(0, count);
    const answers = await box.threads(threads, true);
    const asked = new Set(threads);
    for (const one of waiting) {
      if (!asked.has(one.threadId)) continue;
      const thread = answers.get(one.threadId);
      if (thread === undefined) failed = true;
      else found(one, thread === 'gone' ? undefined : thread.find((message) => message.id === one.id));
    }
    return { fetched, failed };
  }
  const some = waiting.slice(0, count);
  const errors: Error[] = [];
  for (const [n, answer] of (await box.batch(some.map((one) => metadataPath(one.id)), cost.metadata)).entries()) {
    if (answer === 'gone') found(some[n], undefined);
    else if (answer instanceof Error || !isMessage(answer) || answer.id !== some[n].id) errors.push(answer instanceof Error ? answer : new GoogleUnreachable('Gmail'));
    else found(some[n], answer);
  }
  if (errors.length === some.length) throw errors[0];
  return { fetched, failed: failed || errors.length > 0 };
}

/**
 * The mailbox in order (connectors.ts): every email, what its owner sent and their drafts too, by
 * when Gmail received it, oldest first or newest first, from one moment until another, without
 * what's never read, each as listedOf shows it. With where, only what's in that part itself, each
 * with its marks, and the part's own name in Gmail; or, listing nothing, that it's missing or
 * never read.
 */
export async function listMail(
  box: Mailbox,
  { from, until, most, asking, newest = false, where }: { from: Date; until: Date; most: number; asking: number; newest?: boolean; where?: string },
): Promise<{ listed: Listed[]; through: Date; partly?: boolean; where?: string } | Nowhere> {
  const filter = where === undefined ? everything(box) : await partAt(box, where);
  if ('nowhere' in filter) return filter;
  const got = newest ? await listNewest(box, filter, { from, until, most, asking }) : await listOldest(box, filter, { from, until, most, asking });
  return { ...got, ...(filter.name !== undefined && { where: filter.name }) };
}

/**
 * The mailbox oldest first. Gmail lists only newest first, so Homing lists it in windows of time,
 * one after another from the start: a window's emails by id and thread in one page, or, where they
 * fill it, the window halved and asked again, down to one second, whose pages are then followed to
 * its end. After a window that held nothing comes one eight times as long, after one that held some
 * one twice as long, and the next stretch starts from the last that held some without filling a
 * page, as Homing remembers for the connection. Once more are listed than most, their threads are
 * fetched, oldest first, which gives when Gmail received each email and where it is, and remembers
 * them for where their conversations stand. An email is kept only when Gmail received it within the
 * moments asked for, once, and as the keeper says. It goes on while it has kept no more than most,
 * or those all came within one second, until it reaches until, has asked as much as one use may or
 * for as long as asking says, or Gmail didn't give a thread. It got through to the whole second
 * before the first email it can't tell it has: one it didn't fetch came no sooner than its window
 * began, nor than any it fetched after it on that window's list, which Gmail gives newest first.
 * When that's the second it begins at and it stopped as it asked as much as one use may, that second
 * alone holds more than one use fetches, and it gives what it fetched of it, partly; otherwise it's
 * no answer, so nothing moves.
 */
async function listOldest(box: Mailbox, filter: Filter, { from, until, most, asking }: { from: Date; until: Date; most: number; asking: number }): Promise<{ listed: Listed[]; through: Date; partly?: boolean }> {
  const started = Date.now();
  const [start, end] = [from.getTime(), until.getTime()];
  const lists: { ids: Ided[]; start: number }[] = [];
  const order: Ided[] = [];
  const seen = new Set<string>();
  const got = new Map<string, Message | 'gone'>();
  const kept: Kept[] = [];
  let listedTo = start;
  let window = box.window() ?? firstWindow;
  let unplaced = Infinity;
  let stop: Stop | undefined;
  let failure: unknown;
  // Read beside the first list, as the keeper needs them to place each email.
  box.labels().catch(() => {});

  /** Before when every email is known, and whether that's when one came, rather than where a window began or listing reached. */
  const reach = () => {
    let bound = Math.min(listedTo, unplaced);
    let email = unplaced <= listedTo;
    for (const list of lists) {
      let floor = list.start;
      let byEmail = false;
      for (let at = list.ids.length - 1; at >= 0; at--) {
        const one = got.get(list.ids[at].id);
        if (one === undefined) {
          if (floor < bound) [bound, email] = [floor, byEmail];
          break;
        }
        const time = one === 'gone' ? undefined : timeOf(one);
        if (time !== undefined && time > floor) [floor, byEmail] = [time, true];
      }
    }
    return { bound, email };
  };

  const listWindow = async () => {
    for (;;) {
      const to = Math.min(wholeSecond(listedTo) + window, end);
      const first = await listPage(box, listPath(filter, { from: listedTo, until: to }));
      if (first.next && to - wholeSecond(listedTo) > 1000) {
        window = Math.max(1000, wholeSecond((to - wholeSecond(listedTo)) / 2));
        continue;
      }
      const ids = [...first.ids];
      // One second that alone fills a page: all of its pages, so its oldest are known.
      for (let next = first.next; next; ) {
        const page = await listPage(box, listPath(filter, { from: listedTo, until: to, page: next }));
        ids.push(...page.ids);
        next = page.next;
      }
      lists.push({ ids, start: listedTo });
      for (const one of ids.toReversed()) {
        if (seen.has(one.id)) continue;
        seen.add(one.id);
        order.push(one);
      }
      const length = to - wholeSecond(listedTo);
      if (ids.length && to < end) box.keepWindow(length);
      window = length * (ids.length ? 2 : 8);
      listedTo = to;
      return;
    }
  };

  const place = async (fetched: Message[]) => {
    const within = fetched.filter((message) => timeOf(message)! >= start && timeOf(message)! < end && filter.holds(labelIdsOf(message)));
    const placed = await keptOf(box, within.sort(byTime), { names: true, stop: true });
    kept.push(...placed.kept);
    if (placed.stoppedAt) unplaced = Math.min(unplaced, timeOf(placed.stoppedAt)!);
    return !placed.stoppedAt;
  };

  for (;;) {
    const { bound } = reach();
    const before = kept.map(({ message }) => timeOf(message)!).filter((time) => time < bound);
    if (before.length > most && wholeSecond(Math.min(...before)) !== wholeSecond(Math.max(...before))) break;
    const waiting = order.filter((one) => !got.has(one.id));
    const listing = listedTo < end && (waiting.length === 0 || kept.length + waiting.length <= most);
    if (!listing && waiting.length === 0) break;
    if (Date.now() - started > asking) {
      stop = 'time';
      break;
    }
    try {
      if (listing) await listWindow();
      else {
        const { fetched, failed } = await fetchSome(box, waiting, before.length > most ? batchMost : Math.max(fewestAsked, most + 1 - before.length), true, got);
        stop = !(await place(fetched)) ? 'asked enough' : failed ? 'failed' : undefined;
        if (stop) break;
      }
    } catch (error) {
      if (error instanceof AskedEnough) stop = 'asked enough';
      else if (error instanceof GoogleUnreachable && got.size > 0) [stop, failure] = ['failed', error];
      else throw error;
      break;
    }
  }

  const { bound, email } = reach();
  const through = bound >= end ? end : wholeSecond(bound);
  const shown = (before: number) => kept.filter(({ message }) => timeOf(message)! < before).sort((a, b) => byTime(a.message, b.message)).map((one) => listedOf(one, filter.marked));
  if (through > start) return { listed: shown(through), through: new Date(through) };
  if (stop === 'asked enough' && email) {
    const after = wholeSecond(start) + 1000;
    return { listed: shown(after), through: new Date(after), partly: true };
  }
  throw failure ?? new GoogleUnreachable('in time');
}

/**
 * The mailbox newest first, as Gmail lists it, from one moment until another, or with no end, with
 * the words of a search, a page at a time, so many to a page, and so many pages at most. Each page's
 * emails are fetched in its order, by thread, which also remembers them for where their
 * conversations stand, or each on its own, before the next page is asked for. An email is kept only
 * when Gmail received it within the moments asked for, once, and as the keeper says. It goes on while
 * it has kept no more than most, or those all came within one second, until Gmail's list ends, it has
 * asked as much as one use may, or for as long as asking says, or Gmail didn't give an email. What it
 * kept, and from when every email is known: after the oldest it fetched before the first it didn't,
 * as Gmail lists them newest first, and whether that's when one came; and why it stopped first.
 */
async function gatherNewest(
  box: Mailbox,
  filter: Filter,
  { from, until, most, asking, words, size = pageMost, pages = Infinity, byThread = true }: { from?: Date; until?: Date; most: number; asking: number; words?: string; size?: number; pages?: number; byThread?: boolean },
): Promise<{ kept: Kept[]; bound: number; email: boolean; stop?: Stop; failure?: unknown }> {
  const started = Date.now();
  const [start, end] = [from?.getTime() ?? -Infinity, until?.getTime() ?? Infinity];
  const ids: Ided[] = [];
  const seen = new Set<string>();
  const got = new Map<string, Message | 'gone'>();
  const kept: Kept[] = [];
  let next: string | undefined;
  let asked = 0;
  let unplaced = -Infinity;
  let stop: Stop | undefined;
  let failure: unknown;
  // A search lists the next page only once it fetched what came on the last.
  const ahead = Number.isFinite(most) ? most : 0;
  box.labels().catch(() => {});

  const reach = () => {
    let bound = end;
    let email = false;
    let whole = asked > 0 && next === undefined;
    for (const one of ids) {
      const found = got.get(one.id);
      if (found === undefined) {
        whole = false;
        break;
      }
      const time = found === 'gone' ? undefined : timeOf(found);
      if (time !== undefined && time < bound) [bound, email] = [time, true];
    }
    if (whole) [bound, email] = [-Infinity, false];
    if (unplaced > bound) [bound, email] = [unplaced, true];
    return { bound, email };
  };

  const place = async (fetched: Message[]) => {
    const within = fetched.filter((message) => timeOf(message)! >= start && timeOf(message)! < end && filter.holds(labelIdsOf(message)));
    const placed = await keptOf(box, within.sort((a, b) => byTime(b, a)), { names: true, stop: true });
    kept.push(...placed.kept);
    if (placed.stoppedAt) unplaced = Math.max(unplaced, timeOf(placed.stoppedAt)!);
    return !placed.stoppedAt;
  };

  for (;;) {
    const { bound } = reach();
    const through = bound === -Infinity ? start : wholeSecond(bound) + 1000;
    const after = kept.map(({ message }) => timeOf(message)!).filter((time) => time >= through);
    if (after.length > most && wholeSecond(Math.min(...after)) !== wholeSecond(Math.max(...after))) break;
    const waiting = ids.filter((one) => !got.has(one.id));
    const more = asked === 0 || next !== undefined;
    const listing = more && asked < pages && (waiting.length === 0 || kept.length + waiting.length <= ahead);
    if (!listing && waiting.length === 0) {
      // As many pages as it lists at once, with more after them.
      if (more) stop = 'asked enough';
      break;
    }
    if (Date.now() - started > asking) {
      stop = 'time';
      break;
    }
    try {
      if (listing) {
        const page = await listPage(box, listPath(filter, { from: start, until: end, words, size, page: next }));
        asked++;
        next = page.next;
        for (const one of page.ids) {
          if (seen.has(one.id)) continue;
          seen.add(one.id);
          ids.push(one);
        }
      } else {
        const { fetched, failed } = await fetchSome(box, waiting, after.length > most || !Number.isFinite(most) ? batchMost : Math.max(fewestAsked, most + 1 - after.length), byThread, got);
        stop = !(await place(fetched)) ? 'asked enough' : failed ? 'failed' : undefined;
        if (stop) break;
      }
    } catch (error) {
      if (error instanceof AskedEnough) stop = 'asked enough';
      else if (error instanceof GoogleUnreachable && got.size > 0) [stop, failure] = ['failed', error];
      else throw error;
      break;
    }
  }
  return { kept, ...reach(), stop, failure };
}

/**
 * The mailbox newest first (connectors.ts), as gatherNewest gives it: every email from the whole
 * second after the oldest it can't tell it has, until until. When that's the second it ends in and
 * it stopped as it asked as much as one use may, that second alone holds more than one use fetches,
 * and it gives what it fetched of it, partly; otherwise it's no answer.
 */
async function listNewest(box: Mailbox, filter: Filter, options: { from: Date; until: Date; most: number; asking: number; size?: number; pages?: number; byThread?: boolean }): Promise<{ listed: Listed[]; through: Date; partly?: boolean }> {
  const { kept, bound, email, stop, failure } = await gatherNewest(box, filter, options);
  const [start, end] = [options.from.getTime(), options.until.getTime()];
  const through = bound === -Infinity ? start : Math.max(start, wholeSecond(bound) + 1000);
  const shown = (after: number) => kept.filter(({ message }) => timeOf(message)! >= after).sort((a, b) => byTime(b.message, a.message)).map((one) => listedOf(one, filter.marked));
  if (through < end) return { listed: shown(through), through: new Date(through) };
  if (stop === 'asked enough' && email) return { listed: shown(wholeSecond(bound)), through: new Date(wholeSecond(bound)), partly: true };
  throw failure ?? new GoogleUnreachable('in time');
}

/**
 * Every email Gmail's own search finds for some words, as the mailbox in order lists them, without
 * what's never read, so one subject can be followed forward, or, from one moment until another, a
 * search by days finds them then, or, with where, in one part, each with its marks. The words go in
 * parentheses, without any of their own, so an OR among them can't reach past the rest of the
 * search. Google documents no limit on how many it gives, so it says it stopped only when Homing
 * did, as one use asks only so much, newest first.
 */
export async function searchInOrder(
  box: Mailbox,
  words: string,
  { asking, from, until, where }: { asking: number; from?: Date; until?: Date; where?: string },
): Promise<{ listed: Listed[]; stopped?: boolean; where?: string } | Nowhere> {
  const filter = where === undefined ? everything(box) : await partAt(box, where);
  if ('nowhere' in filter) return filter;
  const named = filter.name !== undefined && { where: filter.name };
  const q = queryOf(words.replace(/[()]/g, ' '));
  if (!q) return { listed: [], ...named };
  const { kept, stop } = await gatherNewest(box, filter, { from, until, most: Infinity, asking, words: q });
  return { listed: kept.map((one) => listedOf(one, filter.marked)), ...(stop && { stopped: true }), ...named };
}

/**
 * Where each of these conversations stands now (connectors.ts), from its whole thread, which Gmail
 * gives with every email in it, sent mail and drafts too: those a list fetched moments ago as Homing
 * remembers them, so right after a list it asks Gmail nothing, and the rest asked for, as far as one
 * use goes. A conversation with an email Homing couldn't place is left out, and so are those it
 * didn't get to.
 */
async function standings(box: Mailbox, conversations: string[]): Promise<Map<string, Standing>> {
  const told = new Map<string, Standing>();
  try {
    for (const [id, thread] of await box.threads(conversations.filter((one) => gmailIds.test(one)))) {
      if (thread === 'gone') continue;
      const { kept, unsure } = await keptOf(box, thread);
      const standing = unsure.size ? undefined : standingOf(kept);
      if (standing) told.set(id, standing);
    }
  } catch (error) {
    if (!(error instanceof AskedEnough || error instanceof GoogleUnreachable || error instanceof GoogleRefused)) throw error;
  }
  return told;
}

/**
 * What waits for the mailbox's owner (connectors.ts): its inbox outside Promotions and Social, newest
 * first, in one page of one more than it lists, each email on its own as a list shows it, with its
 * marks, since nothing asks where its conversation stands. Whether there's more: past that page, or
 * more than it lists. Nothing when the inbox is never read.
 */
async function waitingIn(box: Mailbox, { now, most, asking }: { now: Date; most: number; asking: number }): Promise<Waits[]> {
  if (withheld({ parties: [], where: { names: [parts.inbox.name!], standard: [] } }, box.never)) return [];
  const from = new Date(0);
  const inbox = await listNewest(box, waits, { from, until: new Date(Math.ceil(now.getTime() / 1000) * 1000), most, asking, size: most + 1, pages: 1, byThread: false });
  return [{
    what: { one: 'email in its inbox outside Promotions and Social', many: 'emails in its inbox outside Promotions and Social' },
    listed: inbox.listed.slice(0, most),
    more: inbox.through > from || inbox.listed.length > most,
    rest: { in: 'inbox' },
  }];
}

/**
 * An email an action is about, as a list shows it, with its labels and its thread, placed as reading
 * places it, so one on the never-read list is withheld and nothing is done with it, whatever the
 * action. Undefined when it isn't in the mailbox. A draft is in Drafts, which the list starts with.
 */
async function toActOn(box: Mailbox, id: string): Promise<Message | 'withheld' | undefined> {
  let placing: Message;
  try {
    placing = messageIn(await box.get(metadataPath(id), cost.metadata), id);
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
  return (await keptOf(box, [placing])).kept.length ? placing : 'withheld';
}

/**
 * Where an email is in Gmail on the web, by its thread, for the account's own address, or null when
 * Homing couldn't tell the address. Google documents no link to an email for the API, so this is the
 * form Gmail's own pages use.
 */
async function gmailLink(box: Mailbox, thread: string): Promise<string | null> {
  const address = await box.address().catch(() => null);
  return address && `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}#all/${encodeURIComponent(thread)}`;
}

/** Gmail's own places Homing never files an email into, by their names in any case: what's never sent, and spam. */
const neverInto = new Set(['drafts', 'draft', 'spam']);

/**
 * What filing an email changes, as Gmail's own Move to does, by labels: to the archive, it's out of
 * the inbox; to the inbox, in it; to one of the owner's own labels, by its full name as a path in any
 * case, in that label and out of the inbox. Each is out of Trash and Spam too, so it's where it went,
 * and its other labels stay. Deleted is Gmail's Trash. Never Drafts or Spam, and never a label that
 * isn't there once the mailbox's labels are read again, since Homing doesn't make labels. With the
 * name Gmail shows it under, or why it can't go there.
 */
async function destinationOf(box: Mailbox, to: Destination): Promise<{ name: string; add: string[]; remove: string[] } | { name: string; trash: true } | { refused: string }> {
  const out = ['TRASH', 'SPAM'];
  if (to === 'deleted') return { name: 'Trash', trash: true };
  if (to === 'archive') return { name: 'Archive', add: [], remove: ['INBOX', ...out] };
  if (to === 'inbox') return { name: 'Inbox', add: ['INBOX'], remove: out };
  const path = pathOf(to.path.join('/'));
  if (neverInto.has(path.toLowerCase())) return { refused: 'Homing never moves an email into Drafts or Spam' };
  const label = path ? ((await ownLabel(box, path)) ?? (await ownLabel(box, path, true))) : undefined;
  if (!label) return { refused: `there's no label ${quoted(path)} in the mailbox, and Homing doesn't make labels` };
  return { name: label.name, add: [label.id], remove: ['INBOX', ...out] };
}

/** Once Gmail changed an email: its thread, as Homing remembers it, is forgotten, and what the action acted on is recorded, with where it is in Gmail. */
async function done(box: Mailbox, message: Message): Promise<void> {
  const thread = String(message.threadId);
  box.forget(thread);
  await box.acted(String(message.id), await gmailLink(box, thread));
}

/** How many more of an email's thread one move takes along at most. */
const takenAlong = 50;

/** How many emails one bulk change of labels takes at most, as Google documents messages.batchModify, and where it's asked. */
const bulkMost = 1_000;
const bulkPath = `${messagesPath}/batchModify`;

/**
 * The rest of an email's thread that's where it is now, which a move takes along: Gmail's own place
 * for it (placeOf), the ids of the other emails of its thread there that keptOf keeps, newest first,
 * as many as a move takes along, how many it left out as never read, and whether there's more of it
 * there than that.
 */
type Rest = { folder: string; others: string[]; withheld: number; more: boolean };

/**
 * What marking an email changes of its labels: read or unread, and starred or not, and what it's
 * marked as then. Gmail's star has no done, so one marked done loses its star, as its owner would
 * take it away, and says so.
 */
function marksChange(marks: Marks): { change: { addLabelIds: string[]; removeLabelIds: string[] }; marked: Marks } {
  const starred = marks.flag === 'flagged';
  return {
    change: {
      addLabelIds: [...(marks.read === false ? ['UNREAD'] : []), ...(starred ? ['STARRED'] : [])],
      removeLabelIds: [...(marks.read === true ? ['UNREAD'] : []), ...(marks.flag && !starred ? ['STARRED'] : [])],
    },
    marked: { ...marks, ...(marks.flag === 'done' && { flag: 'none' as const }) },
  };
}

/**
 * Files or marks emails of the mailbox at once (connectors.ts Organize), as its owner would, each
 * through the checks filing or marking one alone has, in batches. Each email named is placed as a
 * list shows it: with its thread, by the fresh thread of the conversation Homing last saw it in,
 * which gives every email of it with its labels and headers, and otherwise by itself, and then, kept,
 * by its thread, read afresh. One on the never-read list is left as it is, as keptOf has it, and so
 * is the rest of its thread; placed by itself, its thread isn't read. Of the others, the rest of the
 * thread that's where each is now goes along, as Rest has it. Then what changes is asked once, for
 * all of it: their labels in one bulk change, or, for fewer emails than that costs, each on its own,
 * in one batch; Trash each on its own, as Google documents nothing else for it, fifty to a batch. An
 * email's id stays the same wherever it goes. Each email Gmail changed is recorded, with where it is
 * in Gmail. Once the use asked as much as it may, the rest gets nothing, and once Homing held back
 * for Google's minute, the rest isn't asked.
 */
async function organizeMail(box: Mailbox, { emails, to, thread = false, marks = {} }: Organize): Promise<Organized[]> {
  const ids = [...new Set(emails)].filter((id) => gmailIds.test(id));
  // Each email named as Gmail gave it, or why it didn't, and each thread asked for; one that isn't there has nothing.
  const placed = new Map<string, Message | Error>();
  const threads = new Map<string, Message[] | 'gone' | Error>();
  const fetchEmails = async (some: string[]) => {
    for (let at = 0; at < some.length; at += batchMost) {
      const chunk = some.slice(at, at + batchMost);
      for (const [n, answer] of (await box.batch(chunk.map(metadataPath), cost.metadata)).entries()) {
        if (renewing(answer)) throw answer;
        if (answer === 'gone' || notAnId(answer)) continue;
        placed.set(chunk[n], answer instanceof Error ? answer : isMessage(answer) && answer.id === chunk[n] ? answer : new GoogleUnreachable('Gmail'));
      }
    }
  };
  const fetchThreads = async (conversations: string[]) => {
    const some = [...new Set(conversations)].filter((one) => !threads.has(one));
    for (let at = 0; at < some.length; at += batchMost) {
      const chunk = some.slice(at, at + batchMost);
      for (const [n, answer] of (await box.batch(chunk.map(threadPath), cost.thread)).entries()) {
        if (renewing(answer)) throw answer;
        threads.set(chunk[n], answer === 'gone' || answer instanceof Error ? answer : (threadIn(answer, chunk[n]) ?? new GoogleUnreachable('Gmail')));
      }
    }
  };
  const remembered = new Map(thread ? ids.flatMap((id) => (box.conversationOf(id) ? [[id, box.conversationOf(id)!] as const] : [])) : []);
  await fetchThreads([...remembered.values()]);
  for (const [id, conversation] of remembered) {
    const got = threads.get(conversation);
    const message = Array.isArray(got) ? got.find((one) => one.id === id) : undefined;
    if (message) placed.set(id, message);
    else if (got instanceof Error) placed.set(id, got);
  }
  await fetchEmails(ids.filter((id) => !placed.has(id)));
  const named = ids.flatMap((id) => {
    const one = placed.get(id);
    return one && !(one instanceof Error) ? [one] : [];
  });
  const keeps = new Set((await keptOf(box, named)).kept.map(({ message }) => String(message.id)));
  // The threads of those kept, read afresh, never one of an email that's never read.
  if (thread) await fetchThreads(named.flatMap((message) => (keeps.has(String(message.id)) ? [String(message.threadId)] : [])));
  // Every email that may change, by its id, and the rest of each one's thread where it is.
  const messages = new Map(named.map((message) => [String(message.id), message]));
  const rests = new Map<string, Rest | Error>();
  for (const message of thread ? named : []) {
    const id = String(message.id);
    if (!keeps.has(id)) continue;
    const folder = placeOf(labelIdsOf(message));
    const got = threads.get(String(message.threadId));
    if (got instanceof Error) {
      rests.set(id, got);
      continue;
    }
    if (!Array.isArray(got)) {
      rests.set(id, { folder, others: [], withheld: 0, more: false });
      continue;
    }
    // Only those where it is, never itself, and never a chat, which isn't mail.
    const there = got.filter((one) => one.id !== id && !labelIdsOf(one).includes('CHAT') && placeOf(labelIdsOf(one)) === folder).sort((a, b) => byTime(b, a));
    const looked = there.slice(0, takenAlong);
    const { kept } = await keptOf(box, looked);
    for (const { message: one } of kept) messages.set(String(one.id), one);
    rests.set(id, { folder, others: kept.map(({ message: one }) => String(one.id)), withheld: looked.length - kept.length, more: there.length > takenAlong });
  }

  // What changes, in turn: the rest of each one's conversation, then the email itself. One found for two goes with the first, and one named goes as itself.
  const asNamed = new Set(ids);
  const taken = new Set<string>();
  const along = new Map<string, string[]>();
  const work: string[] = [];
  for (const id of ids) {
    const rest = rests.get(id);
    if (!keeps.has(id) || (thread && !(rest && !(rest instanceof Error)))) continue;
    const its = (rest && !(rest instanceof Error) ? rest.others : []).filter((one) => !asNamed.has(one) && !taken.has(one));
    for (const one of its) taken.add(one);
    along.set(id, its);
    work.push(...its, id);
  }
  const going = to && work.length ? await destinationOf(box, to) : undefined;
  const outcomes = new Map<string, Outcome>();
  if (work.length && !(going && 'refused' in going)) {
    const { change, marked } = marksChange(marks);
    const gave = going ? { folder: going.name } : { marked };
    const labels = going && 'add' in going ? { addLabelIds: going.add, removeLabelIds: going.remove } : change;
    const each = going && 'trash' in going ? { path: trashPath, units: cost.trash } : work.length * cost.modify < cost.bulkModify ? { path: modifyPath, body: labels, units: cost.modify } : undefined;
    let stop: unknown;
    for (let at = 0; at < work.length; at += each ? batchMost : bulkMost) {
      const some = work.slice(at, at + (each ? batchMost : bulkMost));
      if (stop) {
        for (const id of some) outcomes.set(id, { failed: stop });
        continue;
      }
      let answers: Answered[];
      try {
        answers = each ? await box.changes(some.map((id) => ({ path: each.path(id), body: each.body })), each.units) : [await box.change(bulkPath, { ids: some, ...labels }, cost.bulkModify)];
      } catch (error) {
        // Nothing more is asked once the use asked as much as it may, or Homing held back for Google's minute.
        if (error instanceof AskedEnough) break;
        if (renewing(error) || !(error instanceof GoogleRefused || error instanceof GoogleUnreachable)) throw error;
        if (error instanceof GooglePaced) stop = error;
        for (const id of some) outcomes.set(id, { failed: error });
        continue;
      }
      for (const [n, id] of some.entries()) {
        const answer = answers[each ? n : 0];
        if (renewing(answer)) throw answer;
        if (answer === 'gone') outcomes.set(id, { done: undefined });
        else if (answer instanceof Error) outcomes.set(id, { failed: answer });
        else {
          await done(box, messages.get(id)!);
          outcomes.set(id, { done: gave });
        }
      }
    }
  }

  return emails.map((id): Organized => {
    const one = gmailIds.test(id) ? placed.get(id) : undefined;
    const said = (outcome: Outcome): Organized => (thread ? { thread: outcome, done: [] } : { done: [outcome] });
    if (one === undefined) return said({ done: undefined });
    if (one instanceof Error) return said({ failed: one });
    if (!keeps.has(id)) return said({ done: 'withheld' });
    const rest = rests.get(id);
    if (thread && (!rest || rest instanceof Error)) return said({ failed: rest ?? new GoogleUnreachable('Gmail') });
    const looked = thread ? { thread: { done: rest } } : {};
    if (going && 'refused' in going) return { ...looked, done: [{ done: going }] };
    return { ...looked, done: [...(along.get(id) ?? []), id].map((email) => outcomes.get(email)) };
  });
}

/**
 * The signature Gmail has for the account's default address to send as, which its own app adds to
 * new mail, as a suggestion, or why there's none: none is saved, or it's longer than a signature may
 * be. Kept only as far as a signature keeps it (signature-html.ts): images it shows from the web over
 * https stay, and any other, such as one by a content id, which nothing here carries, is left out and
 * counted. Without a default, the account's own address's.
 */
async function ownSignature(box: Mailbox): Promise<SignatureSuggested | 'none saved' | 'too long'> {
  const aliases = await aliasesOf(box);
  const chosen = aliases.find((one) => one.isDefault) ?? aliases.find((one) => one.isPrimary);
  const found = chosen?.signature != null ? signatureOfHtml(chosen.signature, () => null) : undefined;
  if (!found?.text) return 'none saved';
  if (found.text.length > signatureLength || found.html.length > signatureHtmlLength) return 'too long';
  return { text: found.text, html: found.html, images: [], left: { large: 0, many: 0, missing: found.dropped } };
}

/** An address the account sends as, as Gmail's settings list it: the address, the name mail from it goes with, its signature, and whether it's the default and the account's own. */
interface Alias {
  address: string;
  name: string | null;
  signature: string | null;
  isDefault: boolean;
  isPrimary: boolean;
}

/** Every address the account sends as, as Gmail's settings list them, its own among them, or it's no answer. */
async function aliasesOf(box: Mailbox): Promise<Alias[]> {
  const { sendAs } = await box.get(sendAsPath, cost.sendAs);
  if (!Array.isArray(sendAs)) throw new GoogleUnreachable('Gmail');
  return (sendAs as unknown[])
    .filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null)
    .map((one) => ({
      address: textIn(one.sendAsEmail) ?? '',
      name: textIn(one.displayName) && oneLine(String(one.displayName)),
      signature: typeof one.signature === 'string' ? one.signature : null,
      isDefault: one.isDefault === true,
      isPrimary: one.isPrimary === true,
    }));
}

/**
 * The email a reply or forward is of, as Homing quotes it, as Gmail's own app does: its thread, who
 * it's from, who answers go to and who it went to, when it came, its subject, its Message-ID and those
 * before it, its text, and its text as HTML, kept only as far as a signature keeps HTML, so nothing in
 * it can hide or restyle what's written above it, or its plain text as HTML where it has none; and
 * what goes along with it: the images that HTML shows, and for a forward, the files attached to it.
 */
interface Original {
  thread: string;
  from: Party[];
  replyTo: Party[];
  to: Party[];
  cc: Party[];
  at: Date | null;
  subject: string;
  messageId?: string;
  references: string[];
  text: string;
  html: string;
  files: Carried[];
}

/**
 * The email a reply or forward is of, as reading places it, so one on the never-read list is
 * withheld and nothing more of it is asked for; then whole, with the bytes of what goes along with
 * it, in batches. A forward of an email with a file whose name has characters that hide or turn text
 * around isn't written, naming it. Undefined when it isn't in the mailbox, or went meanwhile.
 */
async function originalOf(box: Mailbox, id: string, forward: boolean): Promise<Original | { hidden: string[] } | 'withheld' | undefined> {
  const found = await toActOn(box, id);
  if (found === undefined || found === 'withheld') return found;
  let whole: Message;
  try {
    whole = messageIn(await box.get(fullPath(id), cost.full), id);
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
  const attachments = forward ? attachmentsIn(whole.payload) : [];
  const hidden = attachments.filter((part) => hides(filenameOf(part))).map((part) => `the attachment ${quoted(filenameOf(part))}`);
  if (hidden.length) return { hidden };
  const images = new Map(imagesIn(whole.payload).map((part) => [contentIdOf(part)!, part]));
  const [html, text] = await Promise.all([htmlOf(box, id, whole.payload), bodyOf(box, id, whole.payload)]);
  const kept = html === null ? undefined : signatureOfHtml(html, (cid) => (images.has(cid) ? `cid:${cid}` : null));
  const shown = [...new Set(kept?.images ?? [])].flatMap((cid): Part[] => (images.has(cid) ? [images.get(cid)!] : []));
  const going: Part[] = [...attachments, ...shown];
  // Gmail takes an email of at most so many bytes, which base64 makes a third larger.
  if (going.reduce((sum, part) => sum + (Number(bodyIn(part).size) || 0), 0) > (uploadMost * 3) / 4) throw new GoogleRefused('api_refused', 'tooLarge', 413);
  const bytes = await bytesOfAll(box, id, going);
  if (!bytes) return undefined;
  const files = going.map((part, at): Carried => {
    const inline = at >= attachments.length ? contentIdOf(part) : undefined;
    const name = oneLine(filenameOf(part)) || `${inline ? 'image' : 'attachment'}-${at + 1}`;
    return { type: typeOf(part) || 'application/octet-stream', name, bytes: bytes[at], ...(inline && { inline }) };
  });
  const references = messageIdsIn(headerOf(whole, 'References') ?? '');
  const summary = summaryOf(whole);
  const messageId = messageIdIn(headerOf(whole, 'Message-ID') ?? '');
  return {
    thread: String(whole.threadId),
    from: partiesIn(headerOf(whole, 'From')),
    replyTo: partiesIn(headerOf(whole, 'Reply-To')),
    to: partiesIn(headerOf(whole, 'To')),
    cc: partiesIn(headerOf(whole, 'Cc')),
    at: summary.at,
    subject: summary.subject ? oneLine(summary.subject) : '',
    ...(messageId && { messageId }),
    // Without References, the one it answered, as RFC 5322 says.
    references: references.length ? references : messageIdsIn(headerOf(whole, 'In-Reply-To') ?? '').slice(0, 1),
    text,
    html: kept?.html ?? htmlOfText(text),
    files,
  };
}

/**
 * The bytes of parts of an email, in the order given: in each part, or asked for by the ids Gmail
 * keeps them apart by in this answer, in batches of fifty. Undefined once the email isn't there.
 */
async function bytesOfAll(box: Mailbox, id: string, parts: Part[]): Promise<Buffer[] | undefined> {
  const bytes = parts.map(() => Buffer.alloc(0));
  const apart: [number, string][] = [];
  for (const [at, part] of parts.entries()) {
    const body = bodyIn(part);
    if (typeof body.data === 'string') bytes[at] = Buffer.from(body.data, 'base64url');
    else if (typeof body.attachmentId === 'string') apart.push([at, body.attachmentId]);
  }
  for (let from = 0; from < apart.length; from += batchMost) {
    const some = apart.slice(from, from + batchMost);
    for (const [n, answer] of (await box.batch(some.map(([, attachment]) => attachmentPath(id, attachment)), cost.attachment)).entries()) {
      if (answer === 'gone') return undefined;
      if (answer instanceof Error) throw answer;
      bytes[some[n][0]] = Buffer.from(dataIn(answer), 'base64url');
    }
  }
  return bytes;
}

/** A subject with Gmail's mark for a reply or a forward before it, unless it has that already, as Gmail's own app writes it. */
const prefixed = (mark: 'Re' | 'Fwd', subject: string) => ((mark === 'Re' ? /^re\s*:/i : /^fwd?\s*:/i).test(subject) ? subject : `${mark}: ${subject}`.trimEnd());

/** Someone as Gmail writes them above what it quotes: "Gunnar Lie <gunnar@northwind.test>". */
const partySaid = (party: Party) => [party.name && party.name !== party.address ? party.name : '', party.address ? `<${party.address}>` : ''].filter(Boolean).join(' ');

/** Text as HTML shows it, every character that means something in HTML escaped. */
const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Someone as Gmail writes them in HTML above what it quotes, their address as a link to write to them. */
const partyHtml = (party: Party) =>
  [party.name && party.name !== party.address ? escaped(party.name) : '', party.address ? `&lt;<a href="mailto:${escaped(party.address)}">${escaped(party.address)}</a>&gt;` : ''].filter(Boolean).join(' ');

/**
 * A moment as Gmail writes it above what it quotes, "Mon, Dec 1, 2026 at 9:00 AM", in the user's own
 * time zone, as Homing last saw it in the app, or in UTC, named, when it doesn't know theirs.
 */
function gmailDate(at: Date | null): string {
  if (!at) return '';
  const { zone, zoneFrom } = answerZone();
  const part = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
      .formatToParts(at)
      .map((one) => [one.type, one.value]),
  );
  return `${part.weekday}, ${part.month} ${part.day}, ${part.year} at ${part.hour}:${part.minute} ${part.dayPeriod}${zoneFrom === 'none' ? ' UTC' : ''}`;
}

/** The style of Gmail's own quote of an email below a reply. */
const quoteStyle = 'margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex';

/**
 * What goes below a reply, as Gmail's own app writes it: who wrote the email it answers, and when,
 * then that email, in plain text each line after "> ", and in HTML set apart as Gmail sets it apart.
 */
function quotedBelow(original: Original): { text: string; html: string } {
  const who = original.from[0];
  const on = `On ${gmailDate(original.at)}`;
  const text = `${on} ${who ? `${partySaid(who)} ` : ''}wrote:\n\n${original.text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}`;
  const html =
    `<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${escaped(on)} ${who ? `${partyHtml(who)} ` : ''}wrote:<br></div>` +
    `<blockquote class="gmail_quote" style="${quoteStyle}">${original.html}</blockquote></div>`;
  return { text, html };
}

/**
 * What goes below a forward, as Gmail's own app writes it: "Forwarded message", who the email is
 * from, when it came, its subject, who it went to, then the email itself.
 */
function forwardedBelow(original: Original): { text: string; html: string } {
  const people = (parties: Party[], said: (party: Party) => string) => parties.map(said).join(', ');
  const lines: [string, string, string][] = [
    ['From', people(original.from, partySaid), original.from.map((party) => `<strong class="gmail_sendername" dir="auto">${escaped(party.name ?? party.address ?? '')}</strong>${party.address ? ` <span dir="auto">&lt;<a href="mailto:${escaped(party.address)}">${escaped(party.address)}</a>&gt;</span>` : ''}`).join(', ')],
    ['Date', gmailDate(original.at), escaped(gmailDate(original.at))],
    ['Subject', original.subject, escaped(original.subject)],
    ['To', people(original.to, partySaid), people(original.to, partyHtml)],
    ...(original.cc.length ? [['Cc', people(original.cc, partySaid), people(original.cc, partyHtml)] as [string, string, string]] : []),
  ];
  const mark = '---------- Forwarded message ---------';
  const text = `${mark}\n${lines.map(([name, said]) => `${name}: ${said}`).join('\n')}\n\n\n${original.text}`;
  const html =
    `<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${mark}<br>${lines.map(([name, , said]) => `${name}: ${said}<br>`).join('')}</div><br><br>` +
    `${original.html}</div>`;
  return { text, html };
}

/**
 * Whom an email goes to. A new one or a forward, to whom the assistant names. A reply, as Gmail's own
 * app builds one: to whom answers to the email go, its Reply-To or else its sender, or, for an email
 * the account itself sent, to whom it went; a reply to all, to everyone on To besides, with its Cc on
 * Cc. Never to the account's own addresses, or one it can't write, each once. Those the assistant
 * names take the place of whom it would go to, and those on Cc and Bcc join them.
 */
function recipientsOf(input: Compose, original: Original | undefined, own: Set<string>): { to: Addressed[]; cc: Addressed[]; bcc: Addressed[] } {
  // One the assistant named that can't be written refuses the email as it's written.
  const named = (addresses: string[]) => addresses.map((address): Addressed => ({ name: null, address: writableAddress(address) ?? address }));
  let [to, cc]: Addressed[][] = [named(input.to), named(input.cc)];
  if (original && input.kind !== 'forward' && input.kind !== 'new') {
    const mine = original.from.some((party) => party.address && own.has(party.address.toLowerCase()));
    const answer = mine ? original.to : original.replyTo.length ? original.replyTo : original.from;
    // One an email gave that can't be written is left out, as are the account's own.
    const theirs = (parties: Party[]) =>
      parties.flatMap((party): Addressed[] => {
        const address = party.address && writableAddress(party.address);
        return address && !own.has(address.toLowerCase()) && !own.has(party.address!.toLowerCase()) ? [{ name: party.name, address }] : [];
      });
    if (!input.to.length) to = theirs(input.kind === 'reply all' && !mine ? [...answer, ...original.to] : answer);
    cc = [...(input.kind === 'reply all' ? theirs(original.cc) : []), ...cc];
  }
  const seen = new Set<string>();
  const once = (people: Addressed[]) => people.filter((person) => !seen.has(person.address.toLowerCase()) && Boolean(seen.add(person.address.toLowerCase())));
  return { to: once(to), cc: once(cc), bcc: once(named(input.bcc)) };
}

/** Message ids a reply or forward names in References: the email's own before it and its own, the first and the newest nineteen of a long one. */
function referencesOf(original: Original): string[] {
  if (!original.messageId) return [];
  const all = [...original.references.filter((id) => id !== original.messageId), original.messageId];
  return all.length > 20 ? [all[0], ...all.slice(-19)] : all;
}

/**
 * Writes an email as a draft in the mailbox, never sending it: a new one, or a reply or forward of an
 * email that isn't on the never-read list, which Homing builds as Gmail's own app does, since Gmail
 * builds none through its API: who it goes to, its subject, the email it answers quoted below the
 * text, or for a forward, its header and the email itself, with its files and the images it shows.
 * A reply or forward goes in the thread of the email it's of, with In-Reply-To and References, which
 * Gmail asks for to put it there. The text goes as HTML in the one font Homing writes mail in, laid
 * out as mail-format.ts reads it, with the mailbox's signature below it, if it gets one, and its
 * images in the text, and beside it the same as plain text, as Homing shows it. From the account's
 * own address, by the name Gmail sends it with, under a Message-ID of Homing's own. One upload to
 * Gmail, as MIME, and then Homing reads back its draft as Gmail keeps it: who it goes to, its subject,
 * what it takes along and the fingerprint sending checks it against, never keeping its text. A draft
 * Homing can't read back goes, as far as Gmail lets it, so none is left half known.
 */
async function compose(box: Mailbox, input: Compose): Promise<Composed | 'withheld' | undefined> {
  let original: Original | undefined;
  if (input.kind !== 'new') {
    const found = await originalOf(box, input.email, input.kind === 'forward');
    if (found === undefined || found === 'withheld' || 'hidden' in found) return found;
    original = found;
  }
  const aliases = await aliasesOf(box);
  const own = new Set([input.from, ...aliases.map((one) => one.address)].filter(Boolean).map((address) => address.toLowerCase()));
  const alias = aliases.find((one) => one.address.toLowerCase() === input.from.toLowerCase()) ?? aliases.find((one) => one.isPrimary);
  const { to, cc, bcc } = recipientsOf(input, original, own);
  const subject = input.kind === 'new' ? input.subject : prefixed(input.kind === 'forward' ? 'Fwd' : 'Re', original!.subject);
  const below = original && (input.kind === 'forward' ? forwardedBelow(original) : quotedBelow(original));
  const plain = input.signature ? signed(input.text, input.signature.text) : input.text;
  const html = mailOfText(input.text, input.signature);
  // The signature's images, shown in its HTML by their content ids, as images in the text.
  const images = (input.signature?.html ? input.signature.images : []).map((image, at): Carried => ({
    type: image.type,
    name: `signature-${at + 1}.${image.type.slice('image/'.length).replace('jpeg', 'jpg')}`,
    bytes: image.bytes,
    inline: image.id,
  }));
  const messageId = `<${randomBytes(16).toString('hex')}@${writableAddress(input.from)?.split('@')[1] ?? 'homing.invalid'}>`;
  const raw = mimeOf({
    from: { name: alias?.name ?? null, address: input.from },
    to,
    cc,
    bcc,
    subject,
    date: new Date(),
    messageId,
    ...(original?.messageId && { inReplyTo: original.messageId, references: referencesOf(original) }),
    text: below ? `${plain}\n\n${below.text}` : plain,
    html: below ? `${html}<br>${below.html}` : html,
    files: [...images, ...(original?.files ?? [])],
  });
  if (raw.length > uploadMost) throw new GoogleRefused('api_refused', 'tooLarge', 413);
  const id = await createDraft(box, raw, original?.thread, messageId);
  let draft: Draft;
  try {
    draft = await draftOf(box, id, input.from, messageId);
  } catch (error) {
    await box.change(draftPath(id), undefined, cost.draftDelete, 'DELETE').catch(() => undefined);
    throw error;
  }
  box.forget(draft.ids!.thread);
  await box.acted(draft.id, draft.link);
  const quoting: Quoting | null = original ? { from: original.from[0] ?? null, at: original.at, subject: original.subject || null } : null;
  return { draft, quoting };
}

/**
 * Uploads an email as a draft, as MIME, in a thread, if it goes in one, and gives Gmail's id for the
 * draft. When Google's answer doesn't come, Gmail may have written it all the same: Homing looks for
 * it once, by the Message-ID it wrote, and never writes it twice.
 */
async function createDraft(box: Mailbox, raw: string, thread: string | undefined, messageId: string): Promise<string> {
  const between = `homing_${randomBytes(16).toString('hex')}`;
  const metadata = JSON.stringify({ message: thread ? { threadId: thread } : {} });
  const body = `--${between}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${between}\r\nContent-Type: message/rfc822\r\n\r\n${raw}\r\n--${between}--\r\n`;
  try {
    const created = await box.change(draftUpload, new Upload(`multipart/related; boundary=${between}`, body), cost.draftCreate);
    if (typeof created.id !== 'string' || !draftIds.test(created.id)) throw new GoogleUnreachable('Gmail');
    return created.id;
  } catch (error) {
    // Asked too often, Gmail wrote nothing.
    if (!(error instanceof GoogleUnreachable) || error.limited) throw error;
    const found = await draftWritten(box, messageId).catch(() => undefined);
    if (!found) throw error;
    return found;
  }
}

/** The draft Gmail has with a Message-ID, by Gmail's id for it, found by Gmail's own search, or undefined when it doesn't find one, alone. */
async function draftWritten(box: Mailbox, messageId: string): Promise<string | undefined> {
  const query = new URLSearchParams({ q: `rfc822msgid:${messageId.slice(1, -1)}`, maxResults: '2' });
  const { drafts } = await box.get(`${draftsPath}?${query}`, cost.draftList);
  if (!Array.isArray(drafts) || drafts.length !== 1) return undefined;
  const id = (drafts[0] as { id?: unknown } | null)?.id;
  return typeof id === 'string' && draftIds.test(id) ? id : undefined;
}

/** Where drafts are in Gmail on the web, for the account's own address, or null when Homing couldn't tell the address. Google documents none for the API, so this is the form Gmail's own pages use. */
async function draftsLink(box: Mailbox): Promise<string | null> {
  const address = await box.address().catch(() => null);
  return address && `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}#drafts`;
}

/**
 * A draft Homing wrote, as Gmail keeps it, never its text: its email's id, which a list and a thread
 * give, its fingerprint, who it goes to, its subject, the files it takes along by name and the images
 * in its text, where drafts open, and Gmail's ids for it: the draft's, its thread's, and its
 * Message-ID. Names and its subject come without characters that hide or turn text around, as
 * reading gives them, and an address or file name that has them is said, since it wouldn't go as shown.
 */
async function draftOf(box: Mailbox, id: string, account: string, messageId: string): Promise<Draft> {
  const { message } = await box.get(draftPath(id, 'full'), cost.draftFull);
  if (!isMessage(message)) throw new GoogleUnreachable('Gmail');
  const files = attachmentsIn(message.payload);
  const hidden = [
    ...['To', 'Cc', 'Bcc'].flatMap((name) => partiesIn(headerOf(message, name), { hidden: true }).flatMap((party) => (party.address && hides(party.address) ? [`the address <${oneLine(party.address)}>`] : []))),
    ...files.flatMap((part) => (hides(filenameOf(part)) ? [`the attachment ${quoted(filenameOf(part))}`] : [])),
  ];
  const subject = headerOf(message, 'Subject');
  return {
    id: String(message.id),
    shown: await fingerprintOf(box, message, account),
    to: partiesIn(headerOf(message, 'To')),
    cc: partiesIn(headerOf(message, 'Cc')),
    bcc: partiesIn(headerOf(message, 'Bcc')),
    subject: subject === undefined ? null : oneLine(wordsIn(subject)),
    attachments: [...files.map((part): Attachment => ({ name: oneLine(filenameOf(part)) || null, inline: false })), ...imagesIn(message.payload).map((): Attachment => ({ name: null, inline: true }))],
    link: await draftsLink(box),
    hidden,
    app: 'Gmail',
    ids: { draft: id, thread: String(message.threadId), message: messageIdIn(headerOf(message, 'Message-ID') ?? '') ?? messageId },
  };
}

/** The parts of what a draft's recipients would get, in the order its fingerprint has them. */
const draftParts = ['recipients', 'sender', 'subject', 'text', 'attachments'] as const;

/**
 * A draft's fingerprint: what its recipients would get, each part a SHA-256 hash of its own, so a
 * change in Gmail is told apart from Gmail saving it again as it was, which gives its email a new id:
 * who it goes to, on To, Cc and Bcc, by address in any order or case; who it's from, the account
 * itself when it doesn't say, and who answers go to; its subject and its text by their words, however
 * they're spaced, the text from its HTML where it has HTML, since Gmail writes its plain form its own
 * way; and its files by name and size, with how many images are in its text. Its text is only hashed,
 * never kept.
 */
async function fingerprintOf(box: Mailbox, message: Message, account: string): Promise<string> {
  const { payload } = message;
  if (typeof payload !== 'object' || payload === null) throw new GoogleUnreachable('Gmail');
  const id = String(message.id);
  const addresses = (name: string) => partiesIn(headerOf(message, name)).map((party) => (party.address ?? '').toLowerCase()).sort();
  const words = (value: string) => value.replace(/\s+/g, ' ').trim();
  const html = await htmlOf(box, id, payload);
  const text = html === null ? await bodyOf(box, id, payload) : textOf(html);
  const subject = headerOf(message, 'Subject');
  const parts = [
    [addresses('To'), addresses('Cc'), addresses('Bcc')],
    [partiesIn(headerOf(message, 'From'))[0]?.address?.toLowerCase() ?? account.toLowerCase(), addresses('Reply-To')],
    subject === undefined ? null : words(wordsIn(subject)),
    words(text),
    {
      files: attachmentsIn(payload).map((part) => JSON.stringify([filenameOf(part).trim() || null, typeof bodyIn(part).size === 'number' ? bodyIn(part).size : null])).sort(),
      images: imagesIn(payload).length,
    },
  ];
  return parts.map((part) => createHash('sha256').update(JSON.stringify(part)).digest('base64url').slice(0, 22)).join('.');
}

/** The parts two fingerprints of a draft differ in, by name, such as text. */
const changedIn = (was: string, now: string) => draftParts.filter((_, at) => was.split('.')[at] !== now.split('.')[at]);

/** Gmail's ids for a draft Homing wrote, as its send proposal holds them, or it's no answer. */
function idsOf(mail: OutgoingMail): { draft: string; thread: string; message: string } {
  const { draft, thread, message } = mail.ids ?? {};
  if (typeof draft !== 'string' || !draftIds.test(draft) || typeof thread !== 'string' || !gmailIds.test(thread) || typeof message !== 'string' || !messageIdIn(message)) {
    throw new GoogleUnreachable('Gmail');
  }
  return { draft, thread, message };
}

/**
 * A draft Homing wrote, as it is now, never its text: its fingerprint, and whether it's in Trash, by
 * Gmail's id for the draft, which stays while its email changes. Once Gmail doesn't have the draft,
 * the email Gmail sent from it, as Homing wrote it, if Homing finds one.
 */
async function checkDraft(box: Mailbox, mail: OutgoingMail): Promise<{ shown: string; trashed: boolean } | { sent: Sent | undefined }> {
  const ids = idsOf(mail);
  let found: Record<string, unknown>;
  try {
    found = await box.get(draftPath(ids.draft, 'full'), cost.draftFull);
  } catch (error) {
    if (!gone(error) && !notAnId(error)) throw error;
    return { sent: await sentFrom(box, ids) };
  }
  const { message } = found;
  if (!isMessage(message)) throw new GoogleUnreachable('Gmail');
  return { shown: await fingerprintOf(box, message, mail.from), trashed: labelIdsOf(message).includes('TRASH') };
}

/**
 * The email Gmail sent from a draft Homing wrote, found by the Message-ID Homing wrote in it: in the
 * draft's thread, where Gmail keeps what it sent from it, or else by Gmail's own search for that id,
 * spam and trash too, one that's sent mail. Undefined when neither holds one, as for a draft deleted,
 * or changed in Gmail before it went, which Homing can't tell apart.
 */
async function sentFrom(box: Mailbox, ids: { thread: string; message: string }): Promise<Sent | undefined> {
  const ours = (message: Message) => {
    const labels = labelIdsOf(message);
    return labels.includes('SENT') && !labels.includes('DRAFT') && messageIdIn(headerOf(message, 'Message-ID') ?? '')?.toLowerCase() === ids.message.toLowerCase();
  };
  let found: Message | undefined;
  try {
    found = threadIn(await box.get(sentThreadPath(ids.thread), cost.thread), ids.thread)?.find(ours);
  } catch (error) {
    if (!gone(error) && !notAnId(error)) throw error;
  }
  if (!found) {
    const query = new URLSearchParams({ q: `rfc822msgid:${ids.message.slice(1, -1)}`, maxResults: '10', includeSpamTrash: 'true' });
    const listed = listedIn(await box.get(`${messagesPath}?${query}`, cost.list));
    for (const [n, answer] of (await box.batch(listed.map((one) => sentIdPath(one.id)), cost.metadata)).entries()) {
      if (answer !== 'gone' && !(answer instanceof Error) && isMessage(answer) && answer.id === listed[n].id && ours(answer)) {
        found = answer;
        break;
      }
    }
  }
  return found && { id: String(found.id), link: await gmailLink(box, String(found.threadId)) };
}

/**
 * Whether the owner took a draft over in Gmail, as it is now: sent, as Homing wrote it, which Gmail
 * shows; in Trash; changed, with a fingerprint other than the one shown; or missing when Gmail doesn't
 * have it and shows no email sent from it, as while it's being sent, or since it was deleted, or
 * changed and sent. Undefined while it's a draft as Homing wrote it.
 */
function takenOf(now: Awaited<ReturnType<typeof checkDraft>>, mail: OutgoingMail): Taken | 'missing' | undefined {
  if ('sent' in now) return now.sent ? 'sent' : 'missing';
  if (now.trashed) return 'gone';
  if (now.shown === mail.shown) return undefined;
  // Which parts, never what they say, so a change nobody made can be told from the journal.
  console.warn(`send: draft changed (${changedIn(mail.shown ?? '', now.shown).join(', ')})`);
  return 'kept';
}

/** Sends a draft Homing wrote, once, as Gmail has it, by Gmail's id for it: the email Gmail sent, under its new id, in the draft's thread. */
async function sendDraft(box: Mailbox, mail: OutgoingMail): Promise<Sent> {
  const sent = await box.change(sendPath, { id: idsOf(mail).draft }, cost.send);
  // An answer that isn't the email sent is no answer, so whether it went is looked for, never asked again.
  if (!isMessage(sent)) throw new GoogleUnreachable('Gmail');
  box.forget(String(sent.threadId));
  return { id: String(sent.id), link: await gmailLink(box, String(sent.threadId)) };
}

/**
 * Whether a draft Homing sent went, by looking: still a draft, it didn't, and an hour on, Homing
 * didn't send it; gone, the email Gmail sent from it, or undefined when Gmail shows none.
 */
async function wentDraft(box: Mailbox, mail: OutgoingMail): Promise<Sent | { waiting: string } | undefined> {
  const ids = idsOf(mail);
  try {
    await box.get(draftPath(ids.draft, 'minimal'), cost.draftGet);
    return { waiting: 'it was still in your Drafts an hour after you approved it, so Homing didn’t send it' };
  } catch (error) {
    if (!gone(error) && !notAnId(error)) throw error;
  }
  return sentFrom(box, ids);
}

/**
 * Once a draft won't be sent: Gmail keeps no deleted draft where its owner gets it back, so Homing
 * deletes its own for good, only while it's a draft as Homing wrote it, never one its owner changed,
 * sent or deleted, which it says as a look at one that waits says it. Gmail can't make deleting
 * depend on that, so a change made in the moment between looking and deleting can't be ruled out.
 */
async function discardDraft(box: Mailbox, mail: OutgoingMail): Promise<Unsent> {
  const taken = takenOf(await checkDraft(box, mail), mail);
  if (taken) return taken === 'missing' ? 'gone' : taken;
  const ids = idsOf(mail);
  try {
    await box.change(draftPath(ids.draft), undefined, cost.draftDelete, 'DELETE');
  } catch (error) {
    // Gone a moment before, sent or deleted in Gmail.
    if (!gone(error) && !notAnId(error)) throw error;
    return (await sentFrom(box, ids)) ? 'sent' : 'gone';
  }
  box.forget(ids.thread);
  await box.acted(mail.draft, null);
  return 'discarded';
}

/**
 * Why Gmail didn't send a draft, in plain words, by its status and reason. Undefined when it didn't
 * say it refused, as when it didn't answer, so whether it went is looked for instead.
 */
function sendRefusal(error: unknown): string | undefined {
  // Asked too often, or past what the account may send for now, Gmail sends nothing.
  if (error instanceof GoogleUnreachable) return error.limited ? 'Google doesn’t let the account send more mail for now' : undefined;
  if (!(error instanceof GoogleRefused)) return undefined;
  if (error.signInAgain) return 'the account needs its owner to sign in to Google again';
  if (notAllowed.has(error.detail ?? '')) return 'Google didn’t allow Homing to send from the account: the permission may have been withdrawn';
  if (error.status === 404) return 'the draft was gone from Gmail';
  if (error.status === 413) return 'it’s larger than Google lets the account send';
  return `Google refused it (${error.detail ?? error.code})`;
}

/** Gmail's answer to a call within Homing's time limit and fifteen seconds. */
export const within = (signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000));

/** What's uploaded to Gmail as it is, rather than as JSON, such as an email as MIME, with its type. */
class Upload {
  readonly type: string;
  readonly text: string;
  constructor(type: string, text: string) {
    this.type = type;
    this.text = text;
  }
}

/**
 * Calls the Gmail API with the account's token, at a path of the account's own mailbox only, so the
 * token never goes anywhere else, to read what's there, or, posted, to change it, with what to change
 * as JSON, or uploaded as it is, where there's anything to say, or to delete it. A change's answer
 * with nothing in it, as to deleting, is an empty one.
 */
async function gmail(
  settings: GoogleSettings,
  token: string,
  path: string,
  { signal, change }: { signal?: AbortSignal; change?: { body: unknown; method?: 'POST' | 'DELETE' } } = {},
): Promise<Record<string, unknown>> {
  if (!path.startsWith(ownPath) && !(change && path.startsWith(uploadPath))) throw new GoogleRefused('api_refused', 'not_own');
  const upload = change?.body instanceof Upload ? change.body : undefined;
  let response: Response;
  let text: string;
  try {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json', ...(change?.body !== undefined && { 'content-type': upload ? upload.type : 'application/json' }) };
    response = await fetch(`${settings.api}${path}`, {
      headers,
      ...(change && { method: change.method ?? 'POST', ...(change.body !== undefined && { body: upload ? upload.text : JSON.stringify(change.body) }) }),
      signal: within(signal),
    });
    text = await response.text();
  } catch {
    throw new GoogleUnreachable('Gmail');
  }
  if (change && response.ok && !text.trim()) return {};
  return answerOf(response.status, response.headers.get('retry-after'), text, path);
}

/** One call in a batch: a read, by its path, or a change, posting what to change, if anything, as JSON. */
type Call = string | { path: string; body?: unknown };

/** A call in a batch as Google takes it: its request line, its headers, and what it posts. */
function requestOf(call: Call): string {
  if (typeof call === 'string') return `GET ${call}\r\nAccept: application/json\r\n\r\n`;
  const json = call.body === undefined ? undefined : JSON.stringify(call.body);
  return `POST ${call.path}\r\nAccept: application/json\r\n${json === undefined ? '' : `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(json)}\r\n`}\r\n${json ?? ''}\r\n`;
}

/**
 * Calls the Gmail API several times at once, in one of Google's batches, with the account's token:
 * each call a read or a change of the account's own mailbox, answered on its own, by the id it was
 * sent with, which Google's answer may give in any order. A call missing from the answer got none,
 * and a change answered with nothing in it is an empty answer.
 */
async function batched(settings: GoogleSettings, token: string, calls: Call[], signal?: AbortSignal): Promise<Answered[]> {
  const paths = calls.map((call) => (typeof call === 'string' ? call : call.path));
  if (!paths.every((path) => path.startsWith(ownPath))) throw new GoogleRefused('api_refused', 'not_own');
  const boundary = `homing_${randomBytes(12).toString('hex')}`;
  const body = `${calls.map((call, at) => `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <item${at}>\r\n\r\n${requestOf(call)}`).join('')}--${boundary}--\r\n`;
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
    if (typeof calls[at] !== 'string' && one.status >= 200 && one.status < 300 && !one.body.trim()) return {};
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
 * asked Homing to wait, and an answer cut short, or that isn't JSON, is no answer, from what was
 * asked, Gmail unless it says. Every other is a refusal, by Google's reason for it, and for the
 * mailbox's profile, one that says the account has no Gmail, that it has no mailbox.
 */
export function answerOf(status: number, retryAfter: string | null, text: string, path: string, what = 'Gmail'): Record<string, unknown> {
  const body = objectIn(text);
  if (status >= 200 && status < 300) {
    if (!body) throw new GoogleUnreachable(what, undefined, false, { status });
    return body;
  }
  const wait = Number(retryAfter);
  const waiting = wait > 0 ? Math.min(Math.ceil(wait), 3600) : undefined;
  const reasons = reasonsOf(body);
  const answered = { status, reason: reasons[0] };
  if (status >= 500) throw new GoogleUnreachable(what, waiting, false, answered);
  if (status === 429) throw new GoogleUnreachable(what, waiting, true, answered);
  if (status === 403 && reasons.some((reason) => rateLimited.has(reason))) throw new GoogleUnreachable(what, waiting, true, { status, reason: reasons.find((reason) => rateLimited.has(reason)) });
  if (path === profilePath && reasons.includes('failedPrecondition')) throw new GoogleRefused('no_mailbox', 'failedPrecondition');
  throw new GoogleRefused('api_refused', reasons.find((reason) => notAllowed.has(reason)) ?? reasons[0] ?? `http_${status}`, status);
}

/** Google's reasons in an error it answered with: each of its errors', those of its details, then its status. */
export function reasonsOf(body: Record<string, unknown> | undefined): string[] {
  const error = (body?.error ?? {}) as { errors?: unknown; details?: unknown; status?: unknown };
  const reasons = (list: unknown) => (Array.isArray(list) ? list.flatMap((one) => (typeof one?.reason === 'string' ? [one.reason as string] : [])) : []);
  return [...reasons(error.errors), ...reasons(error.details), ...(typeof error.status === 'string' ? [error.status] : [])];
}

/** A JSON object, or undefined for anything else. */
export function objectIn(text: string): Record<string, unknown> | undefined {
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
