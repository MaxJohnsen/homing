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
// too, and holds each account to the units Google gives a person in a minute,
// by a clock of its own, which Homing reads too, and a test moves on.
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
// each with its signature. It takes a batch of up to 100 of those reads, and
// of changes to emails, answered in an order of its own. It changes an email's
// labels, puts it in Trash and takes it out again, one email at a time, and
// changes the labels of many at once, all or none. Its headers can come as
// RFC 2047's encoded words. It can be told to answer badly, slowly, or with
// rate limits, to do a change and lose its answer on the way back, and to
// refuse refreshing an account's sign-in.
//
// Drafts are Gmail's users.drafts: written as MIME through the upload
// endpoint, a draft keeps its id while its email's id changes on every edit
// and again as it's sent, and joins the thread asked for only with what Gmail
// asks for, In-Reply-To, References and a matching subject. Sending one makes
// a new email in its thread, keeping the Message-ID it was written with, and
// delivers it once to each recipient, into the mailbox of each that's an
// account here; a test reads what each got, parsed from the MIME: headers,
// both forms of the text, images in the text and attachments. A test can edit,
// save, send or delete a draft as its owner would in Gmail's own app, which
// writes its own MIME and its own Message-ID when it edits one, and can make
// Gmail refuse to send.
//
// Google Calendar keeps a primary calendar for each account, in a time zone
// of its own: single events and series, whose occurrences it lists one by one
// under ids of their own, all-day events by their days, private ones, out of
// office, working locations and birthdays, and a Meet link made at once when
// asked for as Google documents. It lists events as events.list does, by q,
// timeMin, timeMax, singleEvents, orderBy, the kinds asked for, the fields
// asked for and a page at a time, and gives one, a deleted one too. It makes
// an event once by its id, changes one only at the version If-Match names,
// field by field as patch does, and deletes one into its trash. An organizer's
// event has a copy by the same id in the calendar of each invited who's an
// account here, which its changes and deletion reach, and an answer reaches
// the organizer's; each is told as sendUpdates says. It answers free and busy
// times for its own organization's accounts. A test can change or delete an
// event as its owner would in Google Calendar, even a moment before Homing's
// change reaches it.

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

/**
 * An email in a mailbox: its id, its thread's, its labels by id, when Gmail received it, and its id as
 * a draft. One written as MIME, as Homing writes a draft, keeps that MIME as it came, and parsed; one
 * Gmail's own app wrote keeps its Message-ID and the headers it carries over, such as References.
 */
export interface Kept extends Email {
  id: string;
  threadId: string;
  labelIds: string[];
  draftId?: string;
  raw?: string;
  mime?: Built;
  messageId?: string;
  carried?: { name: string; value: string }[];
}

/**
 * An email as a recipient got it, or as a draft holds it, parsed from its MIME: who it's from and to,
 * its subject, both forms of its text, what it takes along, each image in the text by its content id,
 * its headers as written, and the MIME itself.
 */
export interface Arrived {
  id: string;
  threadId: string;
  from: Person;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  text?: string;
  html?: string;
  attachments: { name: string; type: string; bytes: Buffer; contentId?: string }[];
  headers: { name: string; value: string }[];
  raw?: string;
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
export interface Built {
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
  if (method === 'POST' && /\/drafts\/send$/.test(path)) return 100;
  if (method === 'POST' && /\/drafts$/.test(path)) return 10;
  if (method === 'PUT') return 15;
  if (method === 'DELETE') return 10;
  if (method === 'POST') return /\/trash$/.test(path) ? 20 : /\/batchModify$/.test(path) ? 50 : 5;
  if (/^\/gmail\/v1\/users\/me\/drafts$/.test(path)) return 5;
  if (/^\/gmail\/v1\/users\/me\/drafts\/[^/]+$/.test(path)) return format === 'full' || format === 'raw' || format === null ? 60 : 20;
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

/** How someone answered an invitation, as Google Calendar keeps it. */
export type Response = 'needsAction' | 'accepted' | 'tentative' | 'declined';

/** An event, as someone puts it in an account's calendar. */
export interface CalendarEntry {
  subject: string;
  /** When it starts and ends; for all day, the start of its first day and of the day after its last, given in UTC, whose dates Google keeps. */
  start: Date;
  end: Date;
  allDay?: boolean;
  /** Its own time zone, by its IANA name: its calendar's by default. */
  zone?: string;
  where?: string;
  organizer: Person;
  /** Who's invited, each with their answer, as optional, or as a room booked for it. */
  attendees?: (Person & { answer?: Response; optional?: boolean; room?: boolean; comment?: string })[];
  /** The account's own answer, for one someone else organizes: none yet by default. */
  answer?: Response;
  /** A Google Meet meeting, with its link. */
  meet?: boolean;
  private?: boolean;
  /** Its text, as plain text, or as HTML, as Google Calendar's own app writes it. */
  text?: string;
  html?: string;
  /** A series, once a week this many times from its start, or once a day. */
  weekly?: number;
  daily?: number;
  /** A kind of event other than an ordinary one. */
  type?: 'outOfOffice' | 'workingLocation' | 'birthday' | 'focusTime';
  /** Its owner shows as free meanwhile. */
  free?: boolean;
  /** Its id, when it was made with one, as Homing makes an event's: one of Google's own by default. */
  id?: string;
}

/** When an event starts or ends, as Google keeps it: a day, for all day, or a moment, with the time zone it's in, if it has its own. */
interface Moment {
  date?: string;
  at?: Date;
  timeZone?: string;
}

/** Someone invited, as Google Calendar keeps them. */
interface Invited {
  email: string;
  displayName?: string;
  responseStatus: Response;
  optional?: boolean;
  resource?: boolean;
  organizer?: boolean;
  comment?: string;
}

/**
 * An event as Google Calendar keeps it, in one calendar: a copy of the organizer's in each calendar
 * of those invited, by the same id, and deleted ones kept, as their organizer can restore them. A
 * series by its rule, and an occurrence changed or deleted on its own by its own id.
 */
export interface StoredEvent {
  id: string;
  etag: string;
  status: 'confirmed' | 'cancelled';
  summary?: string;
  description?: string;
  location?: string;
  start: Moment;
  end: Moment;
  organizer: { email: string; displayName?: string };
  attendees?: Invited[];
  visibility?: string;
  transparency?: string;
  eventType: string;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: Moment;
  conferenceData?: Record<string, unknown>;
  hangoutLink?: string;
  created: string;
  updated: string;
  sequence: number;
}

/** What reached someone about an event: an invitation, a change or a cancellation from its organizer, or an answer to it, with what it says. */
export interface Notice {
  meeting: 'invitation' | 'update' | 'cancellation' | 'accepted' | 'tentative' | 'declined';
  from: string;
  subject: string;
  event: string;
  start?: string;
  description?: string;
  comment?: string;
  meet?: string;
}

/** Google Calendar's permissions for reading events, for changing them, and for free and busy times. */
const calendarReading = ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.events.readonly', 'https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events.owned.readonly'];
const calendarChanging = ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.events.owned'];
const freeBusyReading = ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.freebusy', 'https://www.googleapis.com/auth/calendar.events.freebusy'];

/** An id as Google makes an event's: base32hex, lower case letters a to v and digits. */
const eventId = () => Array.from(randomBytes(26), (byte) => '0123456789abcdefghijklmnopqrstuv'[byte % 32]).join('');
/** A version of an event, as Google gives its etag. */
const etag = () => `"${BigInt(`0x${randomBytes(8).toString('hex')}`)}"`;

/** How many minutes a time zone, by its IANA name, is ahead of UTC at a moment. */
function offsetOf(zone: string, at: Date): number {
  const named = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const [, sign, hours, minutes] = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(named) ?? [];
  return sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}

/** Whether a time zone is one, by its IANA name. */
function isIana(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A wall time in a time zone, YYYY-MM-DDTHH:MM:SS, as the moment it is. */
function momentIn(wall: string, zone: string): Date {
  const at = Date.parse(`${wall}Z`);
  const first = at - offsetOf(zone, new Date(at)) * 60_000;
  return new Date(at - offsetOf(zone, new Date(first)) * 60_000);
}

/** A moment as Google gives an event's time: its wall time in a time zone, with that zone's offset, as RFC 3339 has it. */
function rfc3339In(at: Date, zone: string): string {
  const offset = offsetOf(zone, at);
  const wall = new Date(at.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${wall}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** A time as Google takes one in a query or an event: RFC 3339 with its offset, or undefined for anything else. */
function rfc3339(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(value)) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** A day, in milliseconds. */
const dayMs = 24 * 60 * 60 * 1000;

/** What a selector of fields keeps of an answer: names at its top, and of each of a list's items, as Google's fields parameter takes them. */
function selectorOf(fields: string | null): { top: Set<string>; items?: Set<string> } | undefined {
  if (!fields) return undefined;
  const top = new Set<string>();
  let items: Set<string> | undefined;
  for (const part of fields.match(/[A-Za-z]+(\([^)]*\))?/g) ?? []) {
    const nested = /^([A-Za-z]+)\(([^)]*)\)$/.exec(part);
    if (nested) {
      top.add(nested[1]);
      if (nested[1] === 'items') items = new Set(nested[2].split(',').map((one) => one.trim()).filter(Boolean));
    } else top.add(part);
  }
  return { top, items };
}

/** An object with only the fields a selector names, or all of them without one. */
const selected = (value: Record<string, unknown>, names?: Set<string>) => (names ? Object.fromEntries(Object.entries(value).filter(([name]) => names.has(name))) : value);

export class GoogleStandIn {
  readonly clientId = `${randomBytes(6).toString('hex')}-homing.apps.googleusercontent.test`;
  readonly secret = `GOCSPX-${randomBytes(18).toString('base64url')}`;
  /**
   * What it was asked: codes redeemed, refreshes, who signed in, and of Gmail, its requests, a batch
   * counting as one, its calls, each call in a batch counting on its own, the quota units they cost,
   * and lists, emails read as metadata and whole, threads, what was kept apart, labels, profiles,
   * addresses to send as and batches, every change, whether it was made or not, and the calls it
   * refused as past the account's units for the minute.
   */
  readonly asked = {
    codes: 0, refreshes: 0, userinfo: 0, requests: 0, calls: 0, units: 0, lists: 0, metadata: 0, full: 0, threads: 0, apart: 0, labels: 0, profiles: 0, sendAs: 0, batches: 0, changes: 0, sends: 0, overQuota: 0,
    // Of Google Calendar: its requests, lists of events, events read, changes asked for, made or not, and free and busy times.
    calendar: 0, eventLists: 0, eventReads: 0, eventChanges: 0, freeBusy: 0,
  };
  /** Every event whose text Google Calendar gave Homing, by its id. */
  readonly textsGiven: string[] = [];
  /** What Homing asked Google Calendar's list for last. */
  lastEventList?: URLSearchParams;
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
  /** How far its clock is ahead of the real one, in milliseconds, as a test moves it on. */
  private ahead = 0;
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
  /** Every account by its address, so an email sent to one reaches its mailbox. */
  private readonly byAddress = new Map<string, Account>();
  /** Every email sent, as each recipient got it, by their address in lower case. */
  private readonly arrived = new Map<string, Arrived[]>();
  /** Accounts whose sends Gmail refuses: past what the account may send for now, or an email it won't take as it is. */
  private readonly refusingSends = new Map<string, 'limit' | 'invalid'>();
  /** Each account's primary calendar: its time zone, and its events. */
  private readonly calendars = new Map<string, { zone: string; events: StoredEvent[]; pageCap?: number }>();
  /** What reached each address about an event, by the address in lower case. */
  private readonly notices = new Map<string, Notice[]>();
  /** Changes an account's owner makes in Google Calendar just before Homing's next change reaches it, as a race would have it. */
  private readonly meanwhile = new Map<string, Record<string, unknown>>();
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
    return { clientId: this.clientId, secret: this.secret, accounts: this.url, token: this.url, userinfo: this.url, api: this.url, calendar: this.url, clock: () => this.now() };
  }

  /** What time it is by its clock, for each account's minute, in milliseconds since the epoch. */
  now(): number {
    return Date.now() + this.ahead;
  }

  /** Moves its clock on, as if so many milliseconds went by. */
  later(milliseconds: number) {
    this.ahead += milliseconds;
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

  /** The quota units the account spent in the minute up to now, by its clock. */
  unitsThisMinute(account: Account): number {
    return (this.spent.get(account.sub) ?? []).filter((one) => one.at > this.now() - 60_000).reduce((sum, one) => sum + one.units, 0);
  }

  private mailboxOf(account: Account): Mailbox {
    let mailbox = this.mailboxes.get(account.sub);
    if (!mailbox) {
      mailbox = { labels: systemLabels.map((id) => ({ id, name: id, type: 'system' as const })), emails: [] };
      this.mailboxes.set(account.sub, mailbox);
      this.byAddress.set(account.address.toLowerCase(), account);
    }
    return mailbox;
  }

  /** An account has a mailbox here, so mail sent to its address reaches it. */
  open(account: Account): void {
    this.mailboxOf(account);
  }

  /** What was sent to an address, as each email reached them, oldest first, parsed from its MIME. */
  deliveredTo(address: string): Arrived[] {
    return this.arrived.get(address.toLowerCase()) ?? [];
  }

  /** A draft in the account's mailbox by Gmail's id for it, its email as it is now and parsed, or undefined once it's gone. */
  draft(account: Account, draftId: string): (Kept & { arrived: Arrived }) | undefined {
    const email = this.mailboxOf(account).emails.find((one) => one.draftId === draftId);
    return email && { ...email, arrived: this.arrivedOf(email) };
  }

  /** Every email in the account's mailbox now, oldest first. */
  emails(account: Account): Kept[] {
    return [...this.mailboxOf(account).emails].sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  /** The drafts in the account's mailbox now, each by Gmail's id for it, parsed. */
  drafts(account: Account): (Kept & { arrived: Arrived })[] {
    return this.mailboxOf(account).emails.filter((one) => one.draftId !== undefined).map((one) => ({ ...one, arrived: this.arrivedOf(one) }));
  }

  /** An email in the account's mailbox parsed as a recipient would get it, or undefined once it's gone. */
  parsed(account: Account, id: string): Arrived | undefined {
    const email = this.mailboxOf(account).emails.find((one) => one.id === id);
    return email && this.arrivedOf(email);
  }

  /**
   * The account's owner edits a draft in Gmail's own app, which saves it as an email of its own, under
   * a new id, in its own MIME, with a Message-ID of its own, keeping the threading headers. Its id as a
   * draft stays.
   */
  editInGmail(account: Account, draftId: string, change: Partial<Pick<Email, 'to' | 'cc' | 'bcc' | 'subject' | 'text' | 'html' | 'attachments'>>) {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((one) => one.draftId === draftId);
    if (!email) throw new Error('No such draft');
    const kept = this.carriedOver(email);
    const { raw: _raw, mime: _mime, ...rest } = email;
    Object.assign(email, { ...rest, ...change, id: hexId(), messageId: `<${hexId()}@mail.gmail.test>`, carried: kept, at: new Date() });
    delete email.raw;
    delete email.mime;
  }

  /** Gmail saves a draft again as it was, as its own app does when its owner opens it: its email has a new id and Gmail's own MIME, saying the same. */
  saveInGmail(account: Account, draftId: string) {
    const email = this.mailboxOf(account).emails.find((one) => one.draftId === draftId);
    if (!email) throw new Error('No such draft');
    const kept = this.carriedOver(email);
    const messageId = this.messageIdOf(email);
    email.id = hexId();
    email.carried = kept;
    email.messageId = messageId;
    delete email.raw;
    delete email.mime;
  }

  /**
   * The account's owner sends a draft from Gmail's own app, as it is, which Gmail sends as drafts.send
   * does. Later, its sent email shows only once the function given back is called, as while Gmail's
   * Undo send waits, when the draft is gone already.
   */
  sendFromGmail(account: Account, draftId: string, { later = false } = {}): () => void {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((one) => one.draftId === draftId);
    if (!email) throw new Error('No such draft');
    if (!later) {
      this.sent(account, email);
      return () => {};
    }
    mailbox.emails = mailbox.emails.filter((one) => one !== email);
    return () => {
      mailbox.emails.push(email);
      this.sent(account, email);
    };
  }

  /** The account's owner discards a draft in Gmail's own app, which deletes it for good. */
  deleteInGmail(account: Account, draftId: string) {
    const mailbox = this.mailboxOf(account);
    mailbox.emails = mailbox.emails.filter((one) => one.draftId !== draftId);
  }

  /** Gmail refuses the account's sends from now on: past what it may send for now, or an email it won't take as it is; or sends again without how. */
  refuseSending(account: Account, how?: 'limit' | 'invalid') {
    if (how) this.refusingSends.set(account.sub, how);
    else this.refusingSends.delete(account.sub);
  }

  /** An email's Message-ID, as it was written, or as Gmail gives one it wrote itself. */
  private messageIdOf(email: Kept): string {
    return email.messageId ?? headerIn(email.mime?.headers ?? [], 'Message-ID') ?? `<${email.id}@mail.test>`;
  }

  /** The threading headers an email carries, which Gmail's own app keeps when it saves a draft again. */
  private carriedOver(email: Kept): { name: string; value: string }[] {
    if (email.carried) return email.carried;
    return (email.mime?.headers ?? []).filter((one) => /^(in-reply-to|references)$/i.test(one.name));
  }

  /** An email as a recipient gets it, or as a draft holds it, parsed from its MIME as Gmail would give it. */
  private arrivedOf(email: Kept): Arrived {
    const built = this.builtOf(email);
    const top = built.headers;
    return {
      id: email.id,
      threadId: email.threadId,
      from: email.from,
      to: email.to ?? [],
      cc: email.cc ?? [],
      bcc: email.bcc ?? [],
      subject: email.subject,
      ...(email.text !== undefined && { text: email.text }),
      ...(email.html !== undefined && { html: email.html }),
      attachments: (email.attachments ?? []).map((one) => ({ name: one.name, type: one.type ?? 'application/octet-stream', bytes: Buffer.from(one.content ?? ''), ...(one.contentId && { contentId: one.contentId }) })),
      headers: top,
      ...(email.raw && { raw: email.raw }),
    };
  }

  /**
   * Sends a draft as Gmail does: the draft goes, and a new email, sent, under a new id, in its thread,
   * with the Message-ID it was written with, which reaches each recipient once, without Bcc, into the
   * mailbox of each that's an account here. The new email.
   */
  private sent(account: Account, draft: Kept): Kept {
    const mailbox = this.mailboxOf(account);
    mailbox.emails = mailbox.emails.filter((one) => one !== draft);
    const messageId = this.messageIdOf(draft);
    const carried = this.carriedOver(draft);
    const { draftId: _draft, ...rest } = draft;
    const sent: Kept = { ...rest, id: hexId(), labelIds: ['SENT'], messageId, carried, at: new Date() };
    mailbox.emails.push(sent);
    const copy: Kept = { ...sent, bcc: [], ...(sent.mime && { mime: { ...sent.mime, headers: sent.mime.headers.filter((one) => one.name.toLowerCase() !== 'bcc') } }) };
    const addresses = [...new Set([...(draft.to ?? []), ...(draft.cc ?? []), ...(draft.bcc ?? [])].map((one) => one.address.toLowerCase()))];
    for (const address of addresses) {
      this.arrived.set(address, [...(this.arrived.get(address) ?? []), this.arrivedOf(copy)]);
      const recipient = this.byAddress.get(address);
      if (recipient && recipient.sub !== account.sub) {
        const id = hexId();
        this.mailboxOf(recipient).emails.push({ ...copy, id, threadId: id, labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'], at: new Date() });
      }
    }
    return sent;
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

  /** The account's primary calendar tells time in this IANA time zone, Europe/Oslo unless set. */
  calendarZone(account: Account, zone: string) {
    this.calendarOf(account).zone = zone;
  }

  /**
   * Someone puts an event in the account's calendar, as it is there: its organizer's copy, when the
   * account organizes it, or an invited one's, with the account among those invited. Returns its id;
   * a series' occurrences have their own.
   */
  schedule(account: Account, entry: CalendarEntry): string {
    const calendar = this.calendarOf(account);
    const now = new Date().toISOString();
    const me = account.address.toLowerCase();
    const organizes = entry.organizer.address.toLowerCase() === me;
    const zone = entry.zone ?? calendar.zone;
    const day = (at: Date) => at.toISOString().slice(0, 10);
    const birthday = entry.type === 'birthday';
    const invited: Invited[] = (entry.attendees ?? []).map((one) => ({
      email: one.address,
      ...(one.name && { displayName: one.name }),
      responseStatus: one.answer ?? 'needsAction',
      ...(one.optional && { optional: true }),
      ...(one.room && { resource: true }),
      ...(one.comment && { comment: one.comment }),
    }));
    if (organizes && invited.length) invited.unshift({ email: account.address, displayName: account.name, responseStatus: 'accepted', organizer: true });
    if (!organizes) {
      const self = invited.find((one) => one.email.toLowerCase() === me);
      if (self && entry.answer) self.responseStatus = entry.answer;
      if (!self) invited.push({ email: account.address, displayName: account.name, responseStatus: entry.answer ?? 'needsAction' });
    }
    const event: StoredEvent = {
      id: entry.id ?? eventId(),
      etag: etag(),
      status: 'confirmed',
      summary: entry.subject,
      ...((entry.html ?? entry.text) !== undefined && { description: entry.html ?? entry.text }),
      ...(entry.where && { location: entry.where }),
      start: entry.allDay || birthday ? { date: day(entry.start) } : { at: entry.start, timeZone: zone },
      end: entry.allDay || birthday ? { date: day(entry.end) } : { at: entry.end, timeZone: zone },
      organizer: { email: entry.organizer.address, ...(entry.organizer.name && { displayName: entry.organizer.name }) },
      ...(invited.length && { attendees: invited }),
      ...((entry.private || birthday) && { visibility: 'private' }),
      ...(entry.type === 'workingLocation' && { visibility: 'public' }),
      ...((entry.free || birthday || entry.type === 'workingLocation') && { transparency: 'transparent' }),
      eventType: entry.type ?? 'default',
      ...(entry.weekly && { recurrence: [`RRULE:FREQ=WEEKLY;COUNT=${entry.weekly}`] }),
      ...(entry.daily && { recurrence: [`RRULE:FREQ=DAILY;COUNT=${entry.daily}`] }),
      ...(birthday && { recurrence: ['RRULE:FREQ=YEARLY'] }),
      created: now,
      updated: now,
      sequence: 0,
    };
    if (entry.meet) Object.assign(event, this.meeting(randomUUID()));
    calendar.events.push(event);
    return event.id;
  }

  /** Someone who's an account here invites others to an event they organize: in their calendar, and a copy in that of each invited who's an account here, by the same id. Returns its id. */
  invite(organizer: Account, entry: Omit<CalendarEntry, 'organizer'>): string {
    const id = this.schedule(organizer, { ...entry, organizer: { name: organizer.name, address: organizer.address } });
    this.spread(organizer, this.calendarOf(organizer).events.find((one) => one.id === id)!);
    return id;
  }

  /** An event in the account's calendar as Google gives it now, deleted ones too, by its id or an occurrence's, or undefined when it never was. */
  event(account: Account, id: string): Record<string, unknown> | undefined {
    const found = this.storedOf(account, id);
    return found && this.eventAsGiven(account, found);
  }

  /** Every event in the account's calendar now, as Google gives each, a series once, without those deleted. */
  events(account: Account): Record<string, unknown>[] {
    return this.calendarOf(account).events.filter((one) => one.status === 'confirmed' && !one.recurringEventId).map((one) => this.eventAsGiven(account, one));
  }

  /** The ids of a series' occurrences, in order. */
  occurrences(account: Account, series: string): string[] {
    return this.expanded(account).filter((one) => one.recurringEventId === series).map((one) => one.id);
  }

  /** What reached an address about events, once for each time, oldest first. */
  noticesTo(address: string): Notice[] {
    return [...(this.notices.get(address.toLowerCase()) ?? [])];
  }

  /**
   * The account's owner changes an event in Google Calendar, as Google takes such a change, such as
   * { location } or { attendees }: its version changes, and, for its organizer, the copies of those
   * invited, without telling anyone.
   */
  changeInCalendar(account: Account, id: string, change: Record<string, unknown>) {
    const event = this.storedOf(account, id, true);
    if (!event) throw new Error('No such event');
    this.merged(account, event, change, false);
    this.touched(event);
    if (event.organizer.email.toLowerCase() === account.address.toLowerCase()) this.spread(account, event);
  }

  /**
   * The account's owner deletes an event in Google Calendar, which keeps it, deleted, for its
   * organizer to restore, and, for its organizer, takes it out of the calendar of each invited.
   */
  deleteInCalendar(account: Account, id: string) {
    const event = this.storedOf(account, id, true);
    if (!event) throw new Error('No such event');
    event.status = 'cancelled';
    this.touched(event);
    if (event.organizer.email.toLowerCase() === account.address.toLowerCase()) this.spread(account, event);
  }

  /** The account's owner changes the event Homing changes next, in Google Calendar, a moment before Homing's change reaches it. */
  changeBeforeNext(account: Account, change: Record<string, unknown>) {
    this.meanwhile.set(account.sub, change);
  }

  /** A page of the account's events holds at most so many, with a token for the next while there are more, or as many as asked for again without a number. */
  shortPages(account: Account, most?: number) {
    this.calendarOf(account).pageCap = most;
  }

  private calendarOf(account: Account): { zone: string; events: StoredEvent[]; pageCap?: number } {
    let calendar = this.calendars.get(account.sub);
    if (!calendar) {
      calendar = { zone: 'Europe/Oslo', events: [] };
      this.calendars.set(account.sub, calendar);
      this.byAddress.set(account.address.toLowerCase(), account);
    }
    return calendar;
  }

  /** A Meet meeting as Google makes one for an event, at once: its conference, with its link, and its link alone besides. */
  private meeting(requestId: string): { conferenceData: Record<string, unknown>; hangoutLink: string } {
    const letters = (n: number) => Array.from(randomBytes(n), (byte) => 'abcdefghijklmnopqrstuvwxyz'[byte % 26]).join('');
    const code = `${letters(3)}-${letters(4)}-${letters(3)}`;
    const link = `https://meet.google.com/${code}`;
    return {
      conferenceData: {
        createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' }, status: { statusCode: 'success' } },
        entryPoints: [{ entryPointType: 'video', uri: link, label: `meet.google.com/${code}` }],
        conferenceSolution: { key: { type: 'hangoutsMeet' }, name: 'Google Meet' },
        conferenceId: code,
      },
      hangoutLink: link,
    };
  }

  /** When an event starts or ends, as a moment: all day, at midnight in the calendar's time zone. */
  private momentOf(moment: Moment, zone: string): Date {
    return moment.date ? momentIn(`${moment.date}T00:00:00`, zone) : moment.at!;
  }

  /**
   * Every event of the account's calendar, each occurrence of a series on its own, with its own id,
   * the series' and when it would start, unless it's one changed or deleted on its own, which is
   * kept by that id. Deleted ones too.
   */
  private expanded(account: Account): StoredEvent[] {
    const calendar = this.calendarOf(account);
    const own = new Map(calendar.events.filter((one) => one.recurringEventId).map((one) => [one.id, one]));
    return calendar.events.flatMap((event) => {
      if (event.recurringEventId) return [];
      const rule = /FREQ=(WEEKLY|DAILY|YEARLY)(?:;COUNT=(\d+))?/.exec(event.recurrence?.[0] ?? '');
      if (!rule) return [event];
      const every = rule[1] === 'WEEKLY' ? 7 * dayMs : rule[1] === 'DAILY' ? dayMs : 365 * dayMs;
      const times = Number(rule[2] ?? 3);
      const shift = (moment: Moment, n: number): Moment =>
        moment.date ? { date: new Date(Date.parse(moment.date) + n * every).toISOString().slice(0, 10) } : { ...moment, at: new Date(moment.at!.getTime() + n * every) };
      return Array.from({ length: times }, (_, n) => {
        const start = shift(event.start, n);
        const stamp = start.date ? start.date.replace(/-/g, '') : start.at!.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
        const id = `${event.id}_${stamp}`;
        const { recurrence: _rule, ...rest } = event;
        return own.get(id) ?? { ...rest, id, start, end: shift(event.end, n), recurringEventId: event.id, originalStartTime: start };
      });
    });
  }

  /** An event of the account's calendar by its id, or an occurrence's, deleted ones too; an occurrence is kept on its own once it's to change. */
  private storedOf(account: Account, id: string, toChange = false): StoredEvent | undefined {
    const calendar = this.calendarOf(account);
    const kept = calendar.events.find((one) => one.id === id);
    if (kept || !toChange) return kept ?? this.expanded(account).find((one) => one.id === id);
    const occurrence = this.expanded(account).find((one) => one.id === id);
    if (occurrence) calendar.events.push(occurrence);
    return occurrence;
  }

  /** An event as Google gives it to the account, with what's its own marked as self, and a link to it in Google Calendar on the web. */
  private eventAsGiven(account: Account, event: StoredEvent): Record<string, unknown> {
    const calendar = this.calendarOf(account);
    const me = account.address.toLowerCase();
    const time = (moment: Moment) => (moment.date ? { date: moment.date } : { dateTime: rfc3339In(moment.at!, moment.timeZone ?? calendar.zone), ...(moment.timeZone && { timeZone: moment.timeZone }) });
    return {
      kind: 'calendar#event',
      etag: event.etag,
      id: event.id,
      status: event.status,
      htmlLink: `https://www.google.com/calendar/event?eid=${Buffer.from(`${event.id} ${account.address}`).toString('base64url')}`,
      created: event.created,
      updated: event.updated,
      ...(event.summary !== undefined && { summary: event.summary }),
      ...(event.description !== undefined && { description: event.description }),
      ...(event.location !== undefined && { location: event.location }),
      creator: { email: event.organizer.email, ...(event.organizer.email.toLowerCase() === me && { self: true }) },
      organizer: { ...event.organizer, ...(event.organizer.email.toLowerCase() === me && { self: true }) },
      start: time(event.start),
      end: time(event.end),
      ...(event.recurrence && { recurrence: event.recurrence }),
      ...(event.recurringEventId && { recurringEventId: event.recurringEventId, originalStartTime: time(event.originalStartTime!) }),
      ...(event.transparency && { transparency: event.transparency }),
      ...(event.visibility && { visibility: event.visibility }),
      iCalUID: `${event.id.split('_')[0]}@google.com`,
      sequence: event.sequence,
      ...(event.attendees && { attendees: event.attendees.map((one) => ({ ...one, ...(one.email.toLowerCase() === me && { self: true }) })) }),
      ...(event.hangoutLink && { hangoutLink: event.hangoutLink }),
      ...(event.conferenceData && { conferenceData: event.conferenceData }),
      reminders: { useDefault: true },
      eventType: event.eventType,
    };
  }

  /** An event as Google gives it, with only the fields asked for, noting when its text went. */
  private given(account: Account, event: StoredEvent, names?: Set<string>): Record<string, unknown> {
    const answer = selected(this.eventAsGiven(account, event), names);
    if (typeof answer.description === 'string' && answer.description) this.textsGiven.push(event.id);
    return answer;
  }

  /** An event changed: a new version, when, and how many times. */
  private touched(event: StoredEvent) {
    event.etag = etag();
    event.updated = new Date().toISOString();
    event.sequence++;
  }

  /** Something about an event reaches an address, once. */
  private notify(address: string, notice: Notice) {
    const key = address.toLowerCase();
    this.notices.set(key, [...(this.notices.get(key) ?? []), notice]);
  }

  /** Whom Google tells about a change, as sendUpdates says: everyone, only those who aren't Google Calendar's own users, here accounts, or nobody. By default, only those outside. */
  private tells(sendUpdates: string | null, address: string): boolean {
    const how = sendUpdates ?? 'externalOnly';
    return how === 'all' || (how === 'externalOnly' && !this.byAddress.has(address.toLowerCase()));
  }

  /**
   * An organizer's event, as it is now, in the calendar of each invited who's an account here: a copy
   * by the same id, made for one invited since, updated for one invited still, and deleted for one no
   * longer invited, or for everyone once the event is.
   */
  private spread(organizer: Account, event: StoredEvent, before: string[] = []) {
    const invited = (event.attendees ?? []).filter((one) => !one.organizer).map((one) => one.email.toLowerCase());
    for (const address of new Set([...invited, ...before])) {
      const them = this.byAddress.get(address);
      if (!them || them.sub === organizer.sub) continue;
      const theirs = this.calendarOf(them);
      const copy = theirs.events.find((one) => one.id === event.id);
      const keeps = invited.includes(address) && event.status === 'confirmed';
      if (!keeps) {
        if (copy) {
          copy.status = 'cancelled';
          this.touched(copy);
        }
        continue;
      }
      const fresh: StoredEvent = structuredClone({ ...event, transparency: copy?.transparency, etag: etag() });
      if (copy) Object.assign(copy, fresh);
      else theirs.events.push(fresh);
    }
  }

  /**
   * A change to an event as Google takes one: each field given takes the place of what was there, null
   * taking it away, those invited as a whole list, keeping a room a room and its organizer's own entry
   * and making someone new not answered yet, when and where by the fields of each, and with Meet
   * conferences understood, a Meet link made or taken away. Undefined when it holds, or Google's
   * refusal.
   */
  private merged(account: Account, event: StoredEvent, change: Record<string, unknown>, meetings: boolean): { status: number; body: unknown } | undefined {
    const calendar = this.calendarOf(account);
    const raw = (moment: Moment): Record<string, unknown> => (moment.date ? { date: moment.date } : moment.at ? { dateTime: moment.at.toISOString(), ...(moment.timeZone && { timeZone: moment.timeZone }) } : {});
    const parsed = (value: Record<string, unknown>): Moment | undefined => {
      const { date, dateTime, timeZone } = value;
      if (date !== undefined && dateTime !== undefined) return undefined;
      if (typeof date === 'string') return /^\d{4}-\d{2}-\d{2}$/.test(date) ? { date } : undefined;
      if (typeof dateTime !== 'string') return undefined;
      if (timeZone !== undefined && !isIana(timeZone)) return undefined;
      const at = rfc3339(dateTime) ?? (isIana(timeZone) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(dateTime) ? momentIn(dateTime, timeZone) : undefined);
      return at && { at, ...(isIana(timeZone) && { timeZone }) };
    };
    const times: Moment[] = [];
    for (const name of ['start', 'end'] as const) {
      if (change[name] === undefined) {
        times.push(event[name]);
        continue;
      }
      const into = { ...raw(event[name]) };
      for (const [field, value] of Object.entries((change[name] ?? {}) as Record<string, unknown>)) {
        if (value === null) delete into[field];
        else into[field] = value;
      }
      const moment = parsed(into);
      if (!moment) return { status: 400, body: failure(400, 'INVALID_ARGUMENT', 'invalid', `Invalid ${name} time.`) };
      times.push(moment);
    }
    if (Boolean(times[0].date) !== Boolean(times[1].date) || this.momentOf(times[1], calendar.zone) <= this.momentOf(times[0], calendar.zone)) {
      return { status: 400, body: failure(400, 'INVALID_ARGUMENT', 'timeRangeEmpty', 'The specified time range is empty.') };
    }
    [event.start, event.end] = times;
    for (const name of ['summary', 'description', 'location', 'visibility', 'transparency'] as const) {
      if (change[name] === null) delete event[name];
      else if (typeof change[name] === 'string') event[name] = change[name] as string;
    }
    if (Array.isArray(change.attendees)) {
      const before = new Map((event.attendees ?? []).map((one) => [one.email.toLowerCase(), one]));
      const asked = (change.attendees as Record<string, unknown>[]).filter((one) => typeof one?.email === 'string');
      const list: Invited[] = asked.map((one) => {
        const was = before.get(String(one.email).toLowerCase());
        return {
          email: String(one.email),
          ...(typeof one.displayName === 'string' && { displayName: one.displayName }),
          responseStatus: (typeof one.responseStatus === 'string' ? one.responseStatus : 'needsAction') as Response,
          ...(one.optional === true && { optional: true }),
          // A room is one only as it was first invited.
          ...((was ? was.resource : one.resource === true) && { resource: true }),
          ...(was?.organizer && { organizer: true }),
          ...(typeof one.comment === 'string' && { comment: one.comment }),
        };
      });
      const organizer = (event.attendees ?? []).find((one) => one.organizer);
      if (organizer && !list.some((one) => one.organizer)) list.unshift(organizer);
      if (!organizer && list.length && event.organizer.email.toLowerCase() === account.address.toLowerCase()) {
        list.unshift({ email: account.address, displayName: account.name, responseStatus: 'accepted', organizer: true });
      }
      event.attendees = list.filter((one) => !one.organizer || list.length > 1);
      if (event.attendees.length === 0) delete event.attendees;
    }
    if (meetings && change.conferenceData === null) {
      delete event.conferenceData;
      delete event.hangoutLink;
    } else if (meetings && change.conferenceData !== undefined) {
      const asked = (change.conferenceData as { createRequest?: { requestId?: unknown; conferenceSolutionKey?: { type?: unknown } } }).createRequest;
      if (asked?.conferenceSolutionKey?.type !== 'hangoutsMeet' || typeof asked.requestId !== 'string') return { status: 400, body: failure(400, 'INVALID_ARGUMENT', 'invalid', 'Invalid conference type value.') };
      const made = (event.conferenceData?.createRequest as { requestId?: string } | undefined)?.requestId;
      if (made !== asked.requestId) Object.assign(event, this.meeting(asked.requestId));
    }
    return undefined;
  }

  /**
   * One call to Google Calendar, as the token's account: refused when the token's permissions don't
   * cover it, when Google can't serve the account, or, for a change, at a version other than the
   * event's; otherwise answered, and counted, unless a change's answer is lost on the way back.
   */
  private calendarCall(held: { account: Account; scopes: Set<string> }, method: string, url: URL, ifMatch: string | undefined, text: string): { status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly; lost?: boolean } {
    const { account } = held;
    const path = url.pathname;
    const said = `${method} ${path}`;
    const freeBusy = method === 'POST' && path === '/calendar/v3/freeBusy';
    const changing = !freeBusy && method !== 'GET';
    if (changing) this.asked.eventChanges++;
    const scopes = freeBusy ? freeBusyReading : changing ? calendarChanging : calendarReading;
    if (!scopes.some((scope) => held.scopes.has(scope))) return insufficient;
    const outage = this.outages.get(account.sub);
    if (outage?.only.test(said)) {
      if (--outage.times <= 0) this.outages.delete(account.sub);
      return outageAnswer(outage);
    }
    this.called.push({ account: account.sub, path: said, units: 0 });
    let body: Record<string, unknown> = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return badRequest('Invalid JSON payload received.');
      }
    }
    let answer: { status: number; body?: unknown };
    if (freeBusy) answer = this.freeBusy(account, body);
    else {
      const one = /^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/]+))?$/.exec(path);
      if (!one) return notFound;
      const id = one[1] === undefined ? undefined : decodeURIComponent(one[1]);
      if (method === 'GET' && id === undefined) answer = this.listEvents(account, url);
      else if (method === 'GET') {
        this.asked.eventReads++;
        const found = this.storedOf(account, id!);
        answer = found ? { status: 200, body: this.given(account, found, selectorOf(url.searchParams.get('fields'))?.top) } : notFound;
      } else {
        const change = this.meanwhile.get(account.sub);
        if (change && id !== undefined && this.storedOf(account, id)) {
          this.meanwhile.delete(account.sub);
          this.changeInCalendar(account, id, change);
        }
        answer =
          method === 'POST' && id === undefined ? this.insertEvent(account, url, body)
          : method === 'PATCH' && id !== undefined ? this.patchEvent(account, id, url, body, ifMatch)
          : method === 'DELETE' && id !== undefined ? this.deleteEvent(account, id, url, ifMatch)
          : notFound;
      }
    }
    const bad = this.badly.get(account.sub);
    if (answer.status === 200 && bad?.only.test(said)) return { ...answer, badly: bad.how };
    const losing = this.losing.get(account.sub);
    if (!changing || answer.status >= 300 || !losing?.only.test(said)) return answer;
    if (--losing.times <= 0) this.losing.delete(account.sub);
    return { ...answer, lost: true };
  }

  /**
   * A page of the account's events as Google lists them: those whose end is after timeMin and whose
   * start is before timeMax, each occurrence of a series on its own when asked for single events,
   * whose words all match the search, of the kinds asked for, never one deleted, by when each starts
   * when asked, so many to a page, with a token for the next while there are more.
   */
  private listEvents(account: Account, url: URL): { status: number; body: unknown } {
    const asked = url.searchParams;
    this.lastEventList = asked;
    this.asked.eventLists++;
    const calendar = this.calendarOf(account);
    const most = Number(asked.get('maxResults') ?? 250);
    if (!Number.isInteger(most) || most < 1 || most > 2500) return badRequest('Invalid maxResults');
    const single = asked.get('singleEvents') === 'true';
    if (asked.get('orderBy') === 'startTime' && !single) return badRequest('The requested ordering is not available for the particular query.');
    const [from, until] = [asked.get('timeMin'), asked.get('timeMax')].map((value) => (value === null ? null : rfc3339(value)));
    if (from === undefined || until === undefined) return badRequest('Bad time');
    if (from && until && until <= from) return { status: 400, body: failure(400, 'INVALID_ARGUMENT', 'timeRangeEmpty', 'The specified time range is empty.') };
    const types = asked.getAll('eventTypes');
    const words = (asked.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const said = (event: StoredEvent) =>
      [event.summary, wordsOfHtml(event.description ?? ''), event.location, event.organizer.displayName, event.organizer.email, ...(event.attendees ?? []).flatMap((one) => [one.displayName, one.email])]
        .filter(Boolean).join(' ').toLowerCase();
    const found = (single ? this.expanded(account) : calendar.events)
      .filter((event) => event.status === 'confirmed' && (types.length === 0 || types.includes(event.eventType)))
      .filter((event) => (!from || this.momentOf(event.end, calendar.zone) > from) && (!until || this.momentOf(event.start, calendar.zone) < until))
      .filter((event) => words.every((word) => said(event).includes(word)))
      .sort((a, b) => (asked.get('orderBy') === 'startTime' ? this.momentOf(a.start, calendar.zone).getTime() - this.momentOf(b.start, calendar.zone).getTime() : 0) || a.id.localeCompare(b.id));
    const size = Math.min(most, calendar.pageCap ?? most);
    const token = asked.get('pageToken');
    const at = token ? Number(Buffer.from(token, 'base64url').toString()) : 0;
    if (!Number.isInteger(at) || at < 0) return badRequest('Invalid pageToken');
    const page = found.slice(at, at + size);
    const selector = selectorOf(asked.get('fields'));
    const whole = {
      kind: 'calendar#events',
      etag: etag(),
      summary: account.address,
      updated: new Date().toISOString(),
      timeZone: calendar.zone,
      accessRole: 'owner',
      defaultReminders: [],
      items: page.map((event) => this.given(account, event, selector?.items)),
      ...(at + size < found.length && { nextPageToken: Buffer.from(String(at + size)).toString('base64url') }),
    };
    return { status: 200, body: selected(whole, selector?.top) };
  }

  /**
   * A new event in the account's calendar, which it organizes, as Google makes one: with the id asked
   * for, base32hex, never one the calendar has, deleted or not, or one of its own; with a Meet link,
   * once asked for with conferences understood; in the calendar of each invited who's an account here;
   * and told to those sendUpdates says.
   */
  private insertEvent(account: Account, url: URL, body: Record<string, unknown>): { status: number; body: unknown } {
    const calendar = this.calendarOf(account);
    const id = body.id === undefined ? eventId() : body.id;
    if (typeof id !== 'string' || !/^[a-v0-9]{5,1024}$/.test(id)) return badRequest('Invalid resource id value.');
    if (calendar.events.some((one) => one.id === id)) return { status: 409, body: failure(409, 'ALREADY_EXISTS', 'duplicate', 'The requested identifier already exists.') };
    if (typeof body.start !== 'object' || typeof body.end !== 'object') return badRequest('Missing end time.');
    const now = new Date().toISOString();
    const event: StoredEvent = {
      id, etag: etag(), status: 'confirmed', start: {}, end: {}, organizer: { email: account.address, displayName: account.name },
      eventType: 'default', created: now, updated: now, sequence: 0,
    };
    const meetings = url.searchParams.get('conferenceDataVersion') === '1';
    const refused = this.merged(account, event, { ...body, start: { ...(body.start as object) }, end: { ...(body.end as object) } }, meetings);
    if (refused) return refused;
    calendar.events.push(event);
    this.spread(account, event);
    for (const one of (event.attendees ?? []).filter((invited) => !invited.organizer)) {
      if (this.tells(url.searchParams.get('sendUpdates'), one.email)) this.notify(one.email, this.noticeOf('invitation', account, event));
    }
    return { status: 200, body: this.eventAsGiven(account, event) };
  }

  /** What an event's notice says, from someone. */
  private noticeOf(meeting: Notice['meeting'], from: Account, event: StoredEvent, comment?: string): Notice {
    return {
      meeting,
      from: from.address,
      subject: event.summary ?? '',
      event: event.id,
      ...(event.start.at && { start: event.start.at.toISOString() }),
      ...(event.description !== undefined && { description: event.description }),
      ...(comment && { comment }),
      ...(event.hangoutLink && { meet: event.hangoutLink }),
    };
  }

  /**
   * A change to an event of the account's calendar, as Google takes one, only while it's at the
   * version If-Match names, if it names one. Its organizer changes it as a whole: its new version goes
   * to the calendar of each invited who's an account here, those invited since getting it, and those
   * no longer invited losing it, each told as sendUpdates says. Someone invited changes only their own
   * answer, with those invited left out, which goes to its organizer's calendar and is told to its
   * organizer as sendUpdates says.
   */
  private patchEvent(account: Account, id: string, url: URL, body: Record<string, unknown>, ifMatch: string | undefined): { status: number; body: unknown } {
    const event = this.storedOf(account, id, true);
    if (!event || event.status === 'cancelled') return notFound;
    if (ifMatch !== undefined && ifMatch !== event.etag) return { status: 412, body: failure(412, 'FAILED_PRECONDITION', 'conditionNotMet', 'Precondition Failed') };
    const sendUpdates = url.searchParams.get('sendUpdates');
    const me = account.address.toLowerCase();
    if (event.organizer.email.toLowerCase() !== me) {
      if (body.attendeesOmitted !== true || !Array.isArray(body.attendees)) return { status: 403, body: failure(403, 'PERMISSION_DENIED', 'forbiddenForNonOrganizer', 'Shared properties can only be changed by the organizer of the event.') };
      const asked = (body.attendees as Record<string, unknown>[]).find((one) => String(one?.email ?? '').toLowerCase() === me);
      const own = event.attendees?.find((one) => one.email.toLowerCase() === me);
      if (!asked || !own || !['accepted', 'tentative', 'declined', 'needsAction'].includes(String(asked.responseStatus))) return badRequest('Invalid attendee');
      own.responseStatus = asked.responseStatus as Response;
      if (typeof asked.comment === 'string' && asked.comment) own.comment = asked.comment;
      else delete own.comment;
      this.touched(event);
      // Its organizer's copy, and through it everyone's, when they're an account here.
      const organizer = this.byAddress.get(event.organizer.email.toLowerCase());
      const theirs = organizer && this.storedOf(organizer, id, true);
      if (organizer && theirs) {
        const entry = theirs.attendees?.find((one) => one.email.toLowerCase() === me);
        if (entry) Object.assign(entry, { responseStatus: own.responseStatus }, own.comment ? { comment: own.comment } : {});
        if (entry && !own.comment) delete entry.comment;
        this.touched(theirs);
        this.spread(organizer, theirs);
      }
      if (own.responseStatus !== 'needsAction' && this.tells(sendUpdates, event.organizer.email)) this.notify(event.organizer.email, this.noticeOf(own.responseStatus, account, event, own.comment));
      return { status: 200, body: this.eventAsGiven(account, event) };
    }
    const before = (event.attendees ?? []).filter((one) => !one.organizer).map((one) => one.email.toLowerCase());
    const refused = this.merged(account, event, body, url.searchParams.get('conferenceDataVersion') === '1');
    if (refused) return refused;
    this.touched(event);
    this.spread(account, event, before);
    const after = (event.attendees ?? []).filter((one) => !one.organizer).map((one) => one.email);
    for (const address of after) {
      if (this.tells(sendUpdates, address)) this.notify(address, this.noticeOf(before.includes(address.toLowerCase()) ? 'update' : 'invitation', account, event));
    }
    for (const address of before.filter((one) => !after.some((still) => still.toLowerCase() === one))) {
      if (this.tells(sendUpdates, address)) this.notify(address, this.noticeOf('cancellation', account, event));
    }
    return { status: 200, body: this.eventAsGiven(account, event) };
  }

  /**
   * Deletes an event of the account's calendar, only while it's at the version If-Match names, if it
   * names one: its organizer's goes to Google Calendar's trash, deleted, and from the calendar of each
   * invited who's an account here, each told as sendUpdates says. One deleted already is gone.
   */
  private deleteEvent(account: Account, id: string, url: URL, ifMatch: string | undefined): { status: number; body?: unknown } {
    const event = this.storedOf(account, id, true);
    if (!event) return notFound;
    if (event.status === 'cancelled') return { status: 410, body: failure(410, 'NOT_FOUND', 'deleted', 'Resource has been deleted') };
    if (ifMatch !== undefined && ifMatch !== event.etag) return { status: 412, body: failure(412, 'FAILED_PRECONDITION', 'conditionNotMet', 'Precondition Failed') };
    event.status = 'cancelled';
    this.touched(event);
    if (event.organizer.email.toLowerCase() === account.address.toLowerCase()) {
      this.spread(account, event, (event.attendees ?? []).map((one) => one.email.toLowerCase()));
      for (const one of (event.attendees ?? []).filter((invited) => !invited.organizer)) {
        if (this.tells(url.searchParams.get('sendUpdates'), one.email)) this.notify(one.email, this.noticeOf('cancellation', account, event));
      }
    }
    return { status: 204 };
  }

  /**
   * When each calendar asked about is busy, as Google gives them: the account's own, and those of
   * accounts here in its organization, from what's on that blocks their time and they haven't
   * declined, merged; anyone else's not found.
   */
  private freeBusy(account: Account, body: Record<string, unknown>): { status: number; body: unknown } {
    this.asked.freeBusy++;
    const [from, until] = [rfc3339(body.timeMin), rfc3339(body.timeMax)];
    const items = Array.isArray(body.items) ? (body.items as { id?: unknown }[]) : [];
    if (!from || !until || until <= from || items.length < 1 || items.length > 50 || !items.every((one) => typeof one?.id === 'string')) return badRequest('Invalid free/busy request');
    const calendars: Record<string, unknown> = {};
    for (const { id } of items as { id: string }[]) {
      const them = this.byAddress.get(id.toLowerCase());
      if (!them || (them.sub !== account.sub && (!them.hd || them.hd !== account.hd))) {
        calendars[id] = { errors: [{ domain: 'global', reason: 'notFound' }], busy: [] };
        continue;
      }
      const zone = this.calendarOf(them).zone;
      const times = this.expanded(them)
        .filter((event) => event.status === 'confirmed' && event.transparency !== 'transparent')
        .filter((event) => event.attendees?.find((one) => one.email.toLowerCase() === them.address.toLowerCase())?.responseStatus !== 'declined')
        .map((event) => [Math.max(this.momentOf(event.start, zone).getTime(), from.getTime()), Math.min(this.momentOf(event.end, zone).getTime(), until.getTime())])
        .filter(([start, end]) => start < end)
        .sort((a, b) => a[0] - b[0]);
      const merged: number[][] = [];
      for (const [start, end] of times) {
        const last = merged.at(-1);
        if (last && start <= last[1]) last[1] = Math.max(last[1], end);
        else merged.push([start, end]);
      }
      calendars[id] = { busy: merged.map(([start, end]) => ({ start: new Date(start).toISOString().replace('.000', ''), end: new Date(end).toISOString().replace('.000', '') })) };
    }
    return { status: 200, body: { kind: 'calendar#freeBusy', timeMin: body.timeMin, timeMax: body.timeMax, calendars } };
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly; text?: string; lost?: boolean }> {
    const url = new URL(req.url ?? '/', this.url);
    const method = req.method ?? 'GET';
    let text = '';
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      text = Buffer.concat(chunks).toString('utf8');
    }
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
    if (url.pathname.startsWith('/calendar/v3/')) {
      this.asked.calendar++;
      if (!held || held.expiresAt < Date.now()) return unauthenticated;
      const delay = this.slowness.get(held.account.sub) ?? 0;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const ifMatch = req.headers['if-match'];
      return this.calendarCall(held, method, url, typeof ifMatch === 'string' ? ifMatch : undefined, text);
    }
    const batching = method === 'POST' && url.pathname === '/batch/gmail/v1';
    const uploading = (method === 'POST' || method === 'PUT') && url.pathname.startsWith('/upload/gmail/v1/');
    const changing = !batching && (uploading || ((method === 'POST' || method === 'DELETE') && url.pathname.startsWith('/gmail/v1/')));
    if (!batching && !changing && !(method === 'GET' && url.pathname.startsWith('/gmail/v1/'))) return { status: 404, body: notFound.body };
    this.asked.requests++;
    if (changing) this.asked.changes++;
    if (changing && method === 'POST' && url.pathname === '/gmail/v1/users/me/drafts/send') this.asked.sends++;
    if (!held || held.expiresAt < Date.now()) return unauthenticated;
    const delay = this.slowness.get(held.account.sub) ?? 0;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (batching) return this.batch(held, url, String(req.headers['content-type'] ?? ''), text);
    if (changing) return this.change(held, method, url, String(req.headers['content-type'] ?? ''), text);
    return this.call(held, `${url.pathname}${url.search}`);
  }

  /**
   * One change to a mailbox, as the token's account: refused when the token's permissions don't cover
   * it, when Gmail can't serve the mailbox, or once the account spent the units Google gives it in a
   * minute; otherwise made, and counted, and answered, unless its answer is lost on the way back.
   */
  private change(held: { account: Account; scopes: Set<string> }, method: string, url: URL, type: string, text: string): { status: number; body?: unknown; headers?: Record<string, string>; lost?: boolean } {
    const { account } = held;
    const path = url.pathname;
    const said = `${method} ${path}`;
    if (!modifying.some((scope) => held.scopes.has(scope))) return insufficient;
    const outage = this.outages.get(account.sub);
    if (outage?.only.test(said)) {
      if (--outage.times <= 0) this.outages.delete(account.sub);
      return outageAnswer(outage);
    }
    const units = unitsOf(path, null, method);
    if (!this.spend(account, units)) return quotaExceeded;
    this.asked.calls++;
    this.asked.units += units;
    this.called.push({ account: account.sub, path: said, units });
    const answer = path.startsWith('/upload/') || /^\/gmail\/v1\/users\/me\/drafts(\/|$)/.test(path) ? this.drafted(account, method, url, type, text) : this.changed(account, path, text);
    const losing = this.losing.get(account.sub);
    if (answer.status >= 300 || !losing?.only.test(said)) return answer;
    if (--losing.times <= 0) this.losing.delete(account.sub);
    return { ...answer, lost: true };
  }

  /**
   * Gmail's changes to drafts, as far as Homing makes them: a draft written, or written again, as
   * MIME through the upload endpoint, multipart, its metadata naming the thread it's asked to go in;
   * one sent, by its id; one deleted for good, by its id.
   */
  private drafted(account: Account, method: string, url: URL, type: string, text: string): { status: number; body?: unknown; headers?: Record<string, string> } {
    const mailbox = this.mailboxOf(account);
    const path = url.pathname;
    if (method === 'POST' && path === '/gmail/v1/users/me/drafts/send') {
      let asked: { id?: unknown };
      try {
        asked = JSON.parse(text);
      } catch {
        return badRequest('Invalid JSON payload received.');
      }
      const draft = mailbox.emails.find((one) => one.draftId !== undefined && one.draftId === asked.id);
      if (!draft) return notFound;
      const refusing = this.refusingSends.get(account.sub);
      if (refusing === 'limit') return { status: 429, body: failure(429, 'RESOURCE_EXHAUSTED', 'rateLimitExceeded', 'Too many requests: User-rate limit exceeded (Mail sending)'), headers: { 'retry-after': '3600' } };
      if (refusing === 'invalid') return badRequest('Invalid To header');
      if (![...(draft.to ?? []), ...(draft.cc ?? []), ...(draft.bcc ?? [])].length) return badRequest('Recipient address required');
      const sent = this.sent(account, draft);
      return { status: 200, body: { id: sent.id, threadId: sent.threadId, labelIds: [...sent.labelIds] } };
    }
    const one = /^\/gmail\/v1\/users\/me\/drafts\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && one) {
      const id = decodeURIComponent(one[1]);
      if (!mailbox.emails.some((email) => email.draftId === id)) return notFound;
      mailbox.emails = mailbox.emails.filter((email) => email.draftId !== id);
      return { status: 204 };
    }
    const upload = /^\/upload\/gmail\/v1\/users\/me\/drafts(?:\/([^/]+))?$/.exec(path);
    if (!upload || (method === 'POST') === Boolean(upload[1])) return notFound;
    if (url.searchParams.get('uploadType') !== 'multipart') return badRequest('Homing uploads as multipart');
    const whole = entityOf(`Content-Type: ${type}\r\n\r\n${text}`);
    const [meta, message] = whole.parts ?? [];
    if (whole.mimeType !== 'multipart/related' || whole.parts?.length !== 2 || !meta.mimeType.startsWith('application/json') || !message.mimeType.startsWith('message/')) {
      return badRequest('A multipart upload is its metadata as JSON, then the media');
    }
    let metadata: { message?: { threadId?: unknown } };
    try {
      metadata = JSON.parse(meta.bytes!.toString('utf8'));
    } catch {
      return badRequest('Invalid JSON payload received.');
    }
    const raw = message.bytes!.toString('latin1');
    const mime = entityOf(raw.replace(/\r?\n/g, '\r\n'));
    const earlier = upload[1] === undefined ? undefined : mailbox.emails.find((email) => email.draftId === decodeURIComponent(upload[1]));
    if (upload[1] !== undefined && !earlier) return notFound;
    const id = hexId();
    const asked = typeof metadata.message?.threadId === 'string' ? metadata.message.threadId : undefined;
    const draft: Kept = {
      ...emailOfMime(mime),
      id,
      threadId: this.threadFor(mailbox, asked, mime, id),
      labelIds: ['DRAFT'],
      draftId: earlier?.draftId ?? `r${BigInt(`0x${randomBytes(8).toString('hex')}`)}`,
      raw,
      mime,
      at: new Date(),
      // Gmail writes a Message-ID of its own for an email without one.
      ...(headerIn(mime.headers, 'Message-ID') === undefined && { messageId: `<${hexId()}@mail.gmail.test>` }),
    };
    mailbox.emails = mailbox.emails.filter((email) => email !== earlier);
    mailbox.emails.push(draft);
    return { status: 200, body: { id: draft.draftId, message: { id: draft.id, threadId: draft.threadId, labelIds: ['DRAFT'] } } };
  }

  /**
   * The thread an email written as MIME goes in: the one asked for, when the mailbox has it, and it
   * answers an email of that thread by In-Reply-To, which ends its References, and its subject is the
   * thread's, but for Re: and Fwd: before it, as Gmail asks; otherwise one of its own.
   */
  private threadFor(mailbox: Mailbox, asked: string | undefined, mime: Built, id: string): string {
    const thread = mailbox.emails.filter((email) => email.threadId === asked).sort((a, b) => a.at.getTime() - b.at.getTime());
    if (!asked || thread.length === 0) return id;
    const ids = (value: string | undefined) => value?.match(/<[^<>\s]+>/g) ?? [];
    const [answers, ...more] = ids(headerIn(mime.headers, 'In-Reply-To'));
    const references = ids(headerIn(mime.headers, 'References'));
    if (!answers || more.length || references.at(-1) !== answers || !thread.some((email) => this.messageIdOf(email) === answers)) return id;
    const bare = (subject: string) => subject.replace(/^(\s*(re|fwd?|aw|sv|vs)\s*:)+/i, '').replace(/\s+/g, ' ').trim().toLowerCase();
    return bare(decodedWords(headerIn(mime.headers, 'Subject') ?? '')) === bare(thread[0].subject) ? asked : id;
  }

  /**
   * Gmail's changes to an email, as far as Homing makes them, by its id: its labels changed, those
   * asked for added and taken away, each a label the mailbox has, never what was sent or a draft, nor
   * any label of a draft; or put in Trash, its other labels kept, or taken out of it. Or the labels
   * of many emails, up to a thousand, changed so at once, all of them or, for any it can't, none,
   * answered with nothing.
   */
  private changed(account: Account, path: string, text: string): { status: number; body?: unknown } {
    const mailbox = this.mailboxOf(account);
    const found = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/(modify|trash|untrash)$/.exec(path);
    if (!found && path !== '/gmail/v1/users/me/messages/batchModify') return notFound;
    let asked: { ids?: unknown; addLabelIds?: unknown; removeLabelIds?: unknown } = {};
    if (found?.[2] !== 'trash' && found?.[2] !== 'untrash') {
      try {
        asked = JSON.parse(text);
      } catch {
        return badRequest('Invalid JSON payload received.');
      }
    }
    const ids = (list: unknown) => (Array.isArray(list) && list.every((one) => typeof one === 'string') ? (list as string[]) : list === undefined ? [] : undefined);
    const named = found ? [decodeURIComponent(found[1])] : ids(asked.ids);
    if (!named || named.length === 0 || named.length > 1000) return badRequest('Invalid ids');
    if (!named.every((id) => /^[0-9a-f]{1,32}$/.test(id))) return badRequest('Invalid id value');
    const emails = named.map((id) => mailbox.emails.find((one) => one.id === id));
    if (emails.some((email) => !email)) return notFound;
    const [add, remove] = [ids(asked.addLabelIds), ids(asked.removeLabelIds)];
    if (!found || found[2] === 'modify') {
      if (!add || !remove) return badRequest('Invalid value at label ids');
      if ([...add, ...remove].some((label) => label === 'SENT' || label === 'DRAFT' || !mailbox.labels.some((one) => one.id === label))) return badRequest('Invalid label');
      if (emails.some((email) => email!.labelIds.includes('DRAFT'))) return badRequest('Labels can’t be applied to a draft');
    }
    for (const email of emails as Kept[]) {
      if (found?.[2] === 'trash') email.labelIds = [...new Set([...email.labelIds, 'TRASH'])];
      else if (found?.[2] === 'untrash') email.labelIds = email.labelIds.filter((label) => label !== 'TRASH');
      else email.labelIds = [...new Set([...email.labelIds.filter((label) => !remove!.includes(label)), ...add!])];
    }
    if (!found) return { status: 204 };
    const [email] = emails as Kept[];
    return { status: 200, body: { id: email.id, threadId: email.threadId, labelIds: [...email.labelIds] } };
  }

  /** Whether the account has the units a call costs left in this minute, which it then spends. */
  private spend(account: Account, units: number): boolean {
    const now = this.now();
    const lately = (this.spent.get(account.sub) ?? []).filter((one) => one.at > now - 60_000);
    if (lately.reduce((sum, one) => sum + one.units, 0) + units > this.perMinute) {
      this.asked.overQuota++;
      return false;
    }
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
    if (path === '/gmail/v1/users/me/drafts') {
      // Its drafts that match the search, newest first, each by its id and its email's ids alone.
      const search = this.searchOf(mailbox, url.searchParams.get('q') ?? '');
      if (!search) return badRequest('Invalid query');
      const most = Number(url.searchParams.get('maxResults') ?? 100);
      const spamAndTrash = url.searchParams.get('includeSpamTrash') === 'true';
      const drafts = mailbox.emails
        .filter((email) => email.draftId !== undefined && (spamAndTrash || !email.labelIds.some((label) => label === 'SPAM' || label === 'TRASH')) && search.matches(email))
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, most);
      return { status: 200, body: { ...(drafts.length && { drafts: drafts.map((email) => ({ id: email.draftId, message: { id: email.id, threadId: email.threadId } })) }), resultSizeEstimate: drafts.length } };
    }
    const draft = /^\/gmail\/v1\/users\/me\/drafts\/([^/]+)$/.exec(path);
    if (draft) {
      const email = mailbox.emails.find((one) => one.draftId === decodeURIComponent(draft[1]));
      const format = url.searchParams.get('format') ?? 'full';
      if (!['full', 'metadata', 'minimal'].includes(format)) return badRequest('Homing never asks for that format');
      if (!email) return notFound;
      return { status: 200, body: { id: email.draftId, message: this.messageOf(mailbox, email, format, url.searchParams.getAll('metadataHeaders')) } };
    }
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
    const terms = q.replace(/[()]/g, ' ').match(/-?[a-z][a-z0-9]*:(?:"[^"]*"|\S+)|"[^"]*"|\S+/gi) ?? [];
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
      const operator = /^(-?)([a-z][a-z0-9]*):(.+)$/i.exec(term);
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
      // An email by its Message-ID, with its angle brackets or without.
      else if (name === 'rfc822msgid') test = (email) => this.messageIdOf(email).toLowerCase().replace(/^<|>$/g, '') === value.replace(/^<|>$/g, '');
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
    if (email.mime) return email.mime;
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
      { name: 'Message-ID', value: this.messageIdOf(email) },
      { name: 'Subject', value: said(email.subject) },
      { name: 'From', value: people([email.from]) },
      ...(email.to?.length ? [{ name: 'To', value: people(email.to) }] : []),
      ...(email.cc?.length ? [{ name: 'Cc', value: people(email.cc) }] : []),
      ...(email.bcc?.length ? [{ name: 'Bcc', value: people(email.bcc) }] : []),
      ...(email.carried ?? []),
    ];
    return { ...body, headers: [...top, ...body.headers] };
  }

  /**
   * A batch, as Google takes one: multipart/mixed, 1 to 100 parts, each an HTTP request, a read of
   * the mailbox, by an id of its own, with the batch's token. Answered as multipart/mixed, each part
   * an HTTP answer, by the id of the request it answers, in an order of Google's.
   */
  private batch(held: { account: Account; scopes: Set<string> }, url: URL, type: string, text: string): { status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly; text?: string; lost?: boolean } {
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
    let lost = false;
    for (const part of parts) {
      const [head, request = '', ...posted] = part.replace(/^\r\n/, '').split('\r\n\r\n');
      const id = /^content-id:\s*<([^>]+)>\s*$/im.exec(head)?.[1];
      const line = /^GET (\S+)(?: HTTP\/1\.1)?$/m.exec(request)?.[1];
      // A change of an email, posted with what to change, if anything, as JSON.
      const change = /^POST (\/gmail\/v1\/users\/me\/messages\/[^/\s]+\/(?:modify|trash))(?: HTTP\/1\.1)?$/m.exec(request)?.[1];
      if (!id || !/^content-type:\s*application\/http\s*$/im.test(head)) return badRequest('Each part of a batch is an HTTP request with an id');
      let answer: { status: number; body?: unknown; headers?: Record<string, string>; badly?: Badly; lost?: boolean };
      if (change) {
        this.asked.changes++;
        answer = this.change(held, 'POST', new URL(change, this.url), 'application/json', posted.join('\r\n\r\n').trim());
        lost ||= answer.lost === true;
      } else answer = line && line.startsWith('/gmail/v1/') ? this.call(held, line) : badRequest('Only reads of the mailbox and changes of its emails');
      const bad = answer.badly;
      const json = bad === 'not JSON' ? '<html>Something went wrong</html>' : JSON.stringify(bad === 'not what Google documents' ? { value: {} } : answer.body);
      const said = answer.status === 200 ? 'OK' : 'Error';
      const extra = Object.entries(answer.headers ?? {}).map(([name, value]) => `${name}: ${value}\r\n`).join('');
      answers.push(`Content-Type: application/http\r\nContent-ID: <response-${id}>\r\n\r\nHTTP/1.1 ${answer.status} ${said}\r\nContent-Type: application/json; charset=UTF-8\r\n${extra}Vary: Origin\r\n\r\n${json}\r\n`);
    }
    // A change made whose answer is lost loses the whole batch's.
    if (lost) return { status: 200, lost: true };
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

/** A header's value, the first of that name in any case, as written, or undefined. */
export function headerIn(headers: { name: string; value: string }[], name: string): string | undefined {
  return headers.find((one) => one.name.toLowerCase() === name.toLowerCase())?.value;
}

/** Text with RFC 2047's encoded words decoded, B and Q, in UTF-8 or Latin-1, and the space between two of them left out. */
export function decodedWords(value: string): string {
  return value.replace(/=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=(?:\s+(?==\?[^?\s]+\?[BbQq]\?))?/g, (_, charset: string, how: string, text: string) => {
    const bytes = how.toUpperCase() === 'B'
      ? Buffer.from(text, 'base64')
      : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (__, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
    return new TextDecoder(/utf-?8/i.test(charset) ? 'utf-8' : 'latin1').decode(bytes);
  });
}

/** A header's value split where a character is, outside quotes and angle brackets. */
function splitOutside(value: string, at: string): string[] {
  const pieces: string[] = [];
  let piece = '';
  let quoting = false;
  let angle = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoting && c === '\\') {
      piece += c + (value[++i] ?? '');
      continue;
    }
    if (c === '"') quoting = !quoting;
    else if (!quoting && c === '<') angle = true;
    else if (!quoting && c === '>') angle = false;
    if (c === at && !quoting && !angle) {
      pieces.push(piece);
      piece = '';
    } else piece += c;
  }
  return [...pieces, piece];
}

/** A quoted string as it reads, or what isn't one as it is. */
const unquoted = (value: string) => (/^".*"$/s.test(value.trim()) ? value.trim().slice(1, -1).replace(/\\(.)/g, '$1') : value.trim());

/** The people an address header names, each by their name, decoded, and their address. */
function peopleIn(value: string | undefined): Person[] {
  if (!value) return [];
  return splitOutside(value, ',').flatMap((one) => {
    const angled = /^(.*)<([^<>]*)>\s*$/s.exec(one);
    if (angled) return [{ name: decodedWords(unquoted(angled[1])), address: angled[2].trim() }];
    return one.trim() ? [{ name: '', address: one.trim() }] : [];
  });
}

/**
 * A header such as Content-Type: its value, in lower case, and its parameters by name, quoted ones
 * as they read, encoded words decoded, and RFC 2231's in UTF-8, continued over several, put together.
 */
function paramsOf(value: string): { value: string; params: Record<string, string> } {
  const [first, ...rest] = splitOutside(value, ';');
  const params: Record<string, string> = {};
  const pieces: Record<string, [number, string, boolean][]> = {};
  for (const one of rest) {
    const found = /^\s*([^=*\s]+)(?:\*(\d+))?(\*)?\s*=\s*(.*)$/s.exec(one);
    if (!found) continue;
    const [, name, at, encoded, raw] = found;
    (pieces[name.toLowerCase()] ??= []).push([Number(at ?? 0), unquoted(raw), Boolean(encoded)]);
  }
  for (const [name, parts] of Object.entries(pieces)) {
    const sorted = parts.sort((a, b) => a[0] - b[0]);
    if (!sorted.some(([, , encoded]) => encoded)) {
      params[name] = decodedWords(sorted.map(([, text]) => text).join(''));
      continue;
    }
    const joined = sorted.map(([, text], index) => (index === 0 ? text.replace(/^[^']*'[^']*'/, '') : text)).join('');
    params[name] = Buffer.from(joined.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString('utf8');
  }
  return { value: first.trim().toLowerCase(), params };
}

/** Quoted-printable as its bytes: its soft line breaks taken out and each =XX the byte it stands for. */
function quotedPrintableBytes(body: string): Buffer {
  const text = body.replace(/=\r\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(text.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

/**
 * An email or one of its parts, as MIME writes it with CRLF between its lines, as Gmail parses it: its
 * headers as written, unfolded; for one holding parts, each of them; otherwise its bytes, as its
 * transfer encoding gives them. A file or an image in the text is kept apart, as Gmail keeps them.
 */
export function entityOf(text: string): Built {
  const blank = text.indexOf('\r\n\r\n');
  const head = blank < 0 ? text : text.slice(0, blank);
  const body = blank < 0 ? '' : text.slice(blank + 4);
  const headers = head.replace(/\r\n(?=[ \t])/g, '').split('\r\n').filter(Boolean).flatMap((line) => {
    const colon = line.indexOf(':');
    return colon > 0 ? [{ name: line.slice(0, colon), value: line.slice(colon + 1).replace(/^[ \t]/, '') }] : [];
  });
  const type = paramsOf(headerIn(headers, 'Content-Type') ?? 'text/plain; charset=us-ascii');
  const disposition = paramsOf(headerIn(headers, 'Content-Disposition') ?? '');
  const filename = disposition.params.filename ?? type.params.name ?? '';
  if (type.value.startsWith('multipart/')) {
    const pieces = `\r\n${body}`.split(`\r\n--${type.params.boundary}`).slice(1);
    const parts: Built[] = [];
    for (const piece of pieces) {
      if (piece.startsWith('--')) break;
      parts.push(entityOf(piece.replace(/^[ \t]*\r\n/, '')));
    }
    return { mimeType: type.value, filename, headers, parts };
  }
  const encoding = (headerIn(headers, 'Content-Transfer-Encoding') ?? '7bit').trim().toLowerCase();
  const bytes = encoding === 'base64' ? Buffer.from(body.replace(/\s+/g, ''), 'base64') : encoding === 'quoted-printable' ? quotedPrintableBytes(body) : Buffer.from(body, 'latin1');
  return { mimeType: type.value, filename, headers, bytes, apart: Boolean(filename) || headerIn(headers, 'Content-ID') !== undefined };
}

/**
 * An email as its MIME says it: who it's from and to, its subject, each decoded, its text in each
 * form, in UTF-8, the first of each that isn't a file, and every file and image in the text, by its
 * name and content id. When Gmail received it isn't in it.
 */
export function emailOfMime(mime: Built): Omit<Email, 'at'> {
  const leaves: Built[] = [];
  const walk = (part: Built) => (part.parts ? part.parts.forEach(walk) : leaves.push(part));
  walk(mime);
  const isFile = (part: Built) => part.apart || /^attachment/i.test(headerIn(part.headers, 'Content-Disposition') ?? '');
  const text = leaves.find((part) => part.mimeType === 'text/plain' && !isFile(part));
  const html = leaves.find((part) => part.mimeType === 'text/html' && !isFile(part));
  const from = peopleIn(headerIn(mime.headers, 'From'))[0] ?? { name: '', address: '' };
  return {
    from,
    to: peopleIn(headerIn(mime.headers, 'To')),
    cc: peopleIn(headerIn(mime.headers, 'Cc')),
    bcc: peopleIn(headerIn(mime.headers, 'Bcc')),
    subject: decodedWords(headerIn(mime.headers, 'Subject') ?? ''),
    ...(text && { text: text.bytes!.toString('utf8') }),
    ...(html && { html: html.bytes!.toString('utf8') }),
    attachments: leaves.filter(isFile).map((part) => {
      const id = /^<(.*)>$/.exec(headerIn(part.headers, 'Content-ID')?.trim() ?? '')?.[1];
      return { name: part.filename, content: part.bytes, type: part.mimeType, ...(id && { contentId: id }) };
    }),
  };
}

/** A new Google account: in a Workspace organization, by its domain, or a personal one without. */
export function googleAccount(who: string, domain?: string): Account {
  const n = randomUUID().slice(0, 8);
  return { sub: String(BigInt(`0x${randomBytes(8).toString('hex')}`)), address: `${who.toLowerCase()}.${n}@${domain ?? 'gmail.test'}`, name: `${who} Berg`, ...(domain && { hd: domain }) };
}
