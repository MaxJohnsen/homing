// A stand-in for Microsoft's sign-in and Microsoft Graph, which are outside
// Homing. It keeps Microsoft's side of the rules Homing relies on: a code works
// once, for a few minutes, only with the PKCE verifier it was issued for and
// only for the app and address it was issued to, and the app proves who it is
// with an assertion signed by its certificate. It counts what it's asked.
// Graph also keeps a mailbox for each account, with folders, which it
// searches and reads as Outlook does, with ids that change when an email
// moves, and immutable ones that don't, for whoever asks for those, except
// that a search gives ordinary ids whatever it's asked for, and an email read by
// its ordinary id gives that id back, as Graph did on a real mailbox. It
// translates ordinary ids into immutable ones when asked. It lists
// a mailbox's emails by when they arrived, a conversation's, and one
// folder's own, not those in the folders within it, as Graph documents it: in order only with a filter on the same field first, at most
// 1,000 to a page, a page that may hold fewer than asked for, and a next link
// to follow, whose $skip counts items that aren't emails too, so only the
// link leads on. A search gives its newest 1,000 at most, in pages with a next
// link too, takes KQL's received from one day to another, AND words in
// parentheses, among which OR means either, and refuses a filter or an order
// beside it, which Graph documents for neither, so Homing is sure to send
// neither. An email's attachments are listed by what's selected, each saying
// what it is, unless told to leave that out or give it without its #, in pages
// with a next link too, never with their content, which Graph gives only for
// one file fetched by its id, in base64, with its type, and for an image in
// the text, the content id its HTML names it by. An email gives its own part,
// uniqueBody, as Exchange gave it, which may be all of it, quoted message and
// all, or none. An email says whether it's read,
// its flag and, asked for as an extended property, what its owner last did
// with it in Outlook, which Exchange gives only where it's set. Where Graph's
// documentation leaves it open, it can be told to refuse that property beside
// a list or a search, and to give the emails of the folders within a folder
// with its own. Its folders go by their well-known names in any language, and
// a mailbox may lack one, such as an archive, which it answers for as told.
// When it's asked too
// often, or is down, it says how long to wait, and it can answer badly: a
// body cut short, one that isn't JSON, or one that isn't what Graph
// documents. It counts every change it's asked for: translating ids and
// searching change nothing. It takes a batch of up to 20 reads of a mailbox's
// emails, each with its own headers, as Graph's JSON batching does, answers
// them in an order of its own, and counts a batch as four requests under way
// at once, as Graph sends a mailbox four of a batch's at a time.
//
// A mailbox can be written to, with Mail.ReadWrite: a draft, made as plain
// text or HTML, with attachments or without, which a draft also takes one by
// one, or as a reply, reply to all or forward, which quotes the
// thread below the comment above it and takes that comment as HTML, as Exchange does;
// changes to an email's recipients, read state and flag; and moves. Every
// change gives an email a new change key, as its owner's changes in Outlook
// do. Sending a draft, with Mail.Send, moves it to Sent Items with the same
// immutable id, no longer a draft, delivers it once to each recipient, and
// answers 202 with nothing, unless its answer is lost on the way back.
//
// Microsoft remembers what each account allowed Homing, and a sign-in gives
// all of it, as Microsoft does once someone consented. A refresh that asks
// for a permission never allowed is refused as missing consent (AADSTS65001).
// Each token carries the permissions it was given, and Graph refuses a call
// a token's permissions don't cover (403 ErrorAccessDenied). Graph also keeps
// a calendar for each account, with single events and weekly and daily
// series, some cancelled by their organizer, which it lists as its calendar
// view does, each occurrence on its own, reads by
// id, and searches with the Search API, only in work and school accounts. It
// gives an all-day event from midnight to midnight in its own time zone, as
// Graph does, and can give an event's times badly, there and in free and busy
// times. It gives the free and busy times of accounts in the same
// organization, never to a personal account. A room is invited as a resource.
//
// A calendar can be written to, with Calendars.ReadWrite: an event made, once
// for each transactionId, in UTC, a Windows time zone or one of the IANA ones
// Graph documents, never another; changed, deleted, or cancelled by its
// organizer; or an invitation answered. Invitations, changes and
// cancellations reach everyone invited, and a change everyone it leaves out,
// and their calendars when they're accounts here; answers reach the organizer, and the organizer's event. The
// answer to a change can be lost on the way back, as a send's can.

import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeProtectedHeader, jwtVerify, SignJWT } from 'jose';
import { certificateCredential, type MicrosoftSettings } from '../src/microsoft.ts';

/** Someone's Microsoft account: a work account in a directory, or a personal one. */
export interface Account {
  tenant: string;
  oid: string;
  address: string;
  name: string;
  /** An account without a mailbox, such as one only for signing in. */
  noMailbox?: boolean;
  /** The language of its mailbox, which Outlook names its folders in. English by default. */
  language?: 'en' | 'nb';
  /** A mailbox whose emails give their folder's id in another form than its folders do, which a folder read by that form gives back. */
  otherFolderIds?: boolean;
}

/** An email, as someone sends it to an account. */
export interface Email {
  from: { name: string; address: string };
  to?: { name: string; address: string }[];
  cc?: { name: string; address: string }[];
  subject: string;
  /** Its text as HTML, as most emails come. */
  html: string;
  at: Date;
  /** The thread it's in, by default one of its own. */
  conversation?: string;
  /**
   * The part of its HTML that's its own, as Exchange gives it: by default all of it, as for an
   * email that quotes nothing, or null when Exchange gives none.
   */
  unique?: string | null;
  /**
   * Its attachments, by name, or without one, whether each is shown in its text, such as an image, and
   * its size, by default 2,048 bytes, or a little more than its content, as Graph counts it. Each is a
   * file, unless it's another email attached or a link to a file kept elsewhere, and a file may have
   * content, which Graph gives in base64.
   */
  attachments?: Attachment[];
  bcc?: { name: string; address: string }[];
  /** Where answers go, when it says. */
  replyTo?: { name: string; address: string }[];
  /** The folder it's in: a well-known one, such as sentitems or junkemail, or one of the owner's own by its path, such as Clients/Northwind, where an empty name is a folder without one. By default the inbox. */
  folder?: string;
  /** A draft, not sent. */
  draft?: boolean;
  /** Read already. */
  read?: boolean;
  /** Its flag, as Outlook keeps it. */
  flag?: 'flagged' | 'complete' | 'notFlagged';
  /** What its owner last did with it in Outlook, which Exchange keeps as PidTagLastVerbExecuted. */
  lastVerb?: 'replied' | 'replied all' | 'forwarded';
  /** A meeting's invitation, sent from the calendar, such as a Teams meeting's, which Graph lists among emails as an eventMessageRequest. */
  invitation?: boolean;
}

/** Something attached to an email. */
export interface Attachment {
  name: string | null;
  inline?: boolean;
  size?: number;
  kind?: 'file' | 'item' | 'reference';
  content?: string | Uint8Array;
  /** For an image shown in the text, the content id its HTML names it by, as in src="cid:…", and its type. */
  contentId?: string;
  contentType?: string;
}

/** An email in a mailbox: its immutable id, the folder it's in, by its id, which its ordinary id depends on, and what changes whenever it does. */
export interface Kept extends Email {
  id: string;
  folder: string;
  conversation: string;
  changeKey: string;
  /** A draft made through Graph, which, as Graph may give it, says no From until Outlook saves it or it's sent. */
  noFrom?: boolean;
}

/** An email as it reached someone, once sent: who sent it, its recipients, subject, text as HTML and attachments. */
export interface Delivered {
  from: { name: string; address: string };
  to: { name?: string; address: string }[];
  cc: { name?: string; address: string }[];
  subject: string;
  html: string;
  attachments: string[];
  /** For a meeting's message, what it is; none for an email. */
  meeting?: MeetingMessage;
}

/** A folder in a mailbox: its name, the folder it's in, and the well-known name of one Outlook makes. */
interface Folder {
  id: string;
  name: string;
  parent: string | null;
  wellKnown?: string;
}

/** A mailbox's folders, its emails, and the items in it that aren't emails, such as a contact, which a list goes past. */
interface Mailbox {
  folders: Folder[];
  emails: Kept[];
  others: { at: Date; folder: string; id: string }[];
  /** The most emails, or attachments, a page of a list holds, whatever was asked for. */
  pageCap?: number;
  /** The well-known folders it lacks, each with the code Graph answers asking for one with. */
  lacks?: Map<string, string>;
  /** The well-known folders Graph answers a lookup of as if it had none, though it has them. */
  misplaced?: Set<string>;
}

/** How Homing asks for the one extended property it reads, what an email's owner last did with it in Outlook. */
const lastVerbExpand = "singleValueExtendedProperties($filter=id eq 'Integer 0x1081')";

/** The folders Outlook makes in every mailbox, by their well-known names, with their names in English and Norwegian. */
const wellKnown: [string, string, string][] = [
  ['inbox', 'Inbox', 'Innboks'], ['sentitems', 'Sent Items', 'Sendte elementer'], ['drafts', 'Drafts', 'Kladd'], ['deleteditems', 'Deleted Items', 'Slettede elementer'],
  ['junkemail', 'Junk Email', 'Søppelpost'], ['outbox', 'Outbox', 'Utboks'], ['archive', 'Archive', 'Arkiv'],
];

/** An event, as someone puts it in an account's calendar. */
export interface CalendarEntry {
  subject: string;
  start: Date;
  end: Date;
  /**
   * All day: from the start of its first day until the start of the day after its last, given in
   * UTC. Graph keeps it as midnight in its own time zone, so it gives 2027-01-07T23:00Z for 8 January
   * in W. Europe, as it does.
   */
  allDay?: boolean;
  /** Its own time zone, as Outlook names it. W. Europe Standard Time by default. */
  zone?: string;
  where?: string;
  organizer: { name: string; address: string };
  /** Who's invited, each with their answer, as optional, or as a room booked for it. */
  attendees?: { name: string; address: string; answer?: 'accepted' | 'tentativelyAccepted' | 'declined' | 'none'; optional?: boolean; room?: boolean }[];
  /** The account's own answer: organizer by default when it organizes it, and otherwise not answered, or none, as Graph may say of one made with nobody invited. */
  answer?: 'organizer' | 'accepted' | 'tentativelyAccepted' | 'declined' | 'notResponded' | 'none';
  /** A Teams meeting, with its link. */
  teams?: boolean;
  private?: boolean;
  /** Its text as HTML. */
  html?: string;
  /** A series, once a week this many times from its start, or once a day. */
  weekly?: number;
  daily?: number;
  /** Its organizer cancelled it, and it's still in the calendar, as Outlook keeps one until its owner removes it. */
  cancelled?: boolean;
  /** Graph gives its times badly: what isn't a time, or a time in another zone than asked for. */
  badTime?: 'not a time' | 'another zone';
  /** How its owner shows meanwhile. Busy by default. */
  showAs?: string;
}

/** An event in a calendar, by its immutable id, with the id its maker gave it to make it once, and the meeting it's a copy of in an attendee's calendar. */
interface KeptEvent extends CalendarEntry {
  id: string;
  transactionId?: string;
  meeting?: string;
}

/** What reached someone about a meeting: an invitation, a change or a cancellation from its organizer, or an answer to it. */
export type MeetingMessage = 'invitation' | 'update' | 'cancellation' | 'accepted' | 'tentative' | 'declined';

/** The directory of every personal Microsoft account. */
const personalAccounts = '9188040d-6c67-4c5b-b112-36a304b66dad';

/** Permissions that are about signing in, which Graph doesn't check. */
const signingIn = new Set(['openid', 'profile', 'email', 'offline_access']);

/** How Graph answers a request badly, with a 200 all the same. */
export type Badly = 'cut short' | 'not JSON' | 'not what Graph documents';

/** An email's ordinary id, which changes when it moves to another folder. */
const ordinaryId = (email: Kept) => `AAMk${email.folder}-${email.id.slice(6)}`;
/** An event's ordinary id. */
const ordinaryEventId = (id: string) => `AAMkE-${id.slice(6)}`;
/** A time as Graph gives an event's, in UTC. */
const graphDateTime = (at: Date) => ({ dateTime: at.toISOString().replace(/\.\d+Z$/, '.0000000').replace('Z', ''), timeZone: 'UTC' });

/** Outlook's names for the time zones tests use, as IANA names them. */
const zones: Record<string, string> = { 'W. Europe Standard Time': 'Europe/Berlin', 'Pacific Standard Time': 'America/Los_Angeles', 'Tokyo Standard Time': 'Asia/Tokyo', UTC: 'UTC' };
/** Some of the IANA time zones Graph documents for an event's times, one for each Windows zone, which it takes as they are. It refuses others, such as Europe/Oslo. */
const documented = new Set(['Europe/Berlin', 'Europe/London', 'Europe/Paris', 'Europe/Warsaw', 'Africa/Lagos', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Auckland', 'Etc/GMT']);

/** How many minutes a time zone, by its IANA name, is ahead of UTC at a moment. */
function offsetIn(zone: string, at: Date): number {
  const named = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const [, sign, hours, minutes] = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(named) ?? [];
  return sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}

/** A time as Graph takes an event's, its wall time in a zone Graph knows, as a moment, or undefined for a zone Graph doesn't take. */
function momentOf(value: unknown): Date | undefined {
  const { dateTime, timeZone } = (value ?? {}) as { dateTime?: unknown; timeZone?: unknown };
  if (typeof dateTime !== 'string' || typeof timeZone !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(dateTime)) return undefined;
  const zone = zones[timeZone] ?? (documented.has(timeZone) ? timeZone : undefined);
  if (!zone) return undefined;
  const wall = Date.parse(`${dateTime}Z`);
  const first = wall - offsetIn(zone, new Date(wall)) * 60_000;
  return new Date(wall - offsetIn(zone, new Date(first)) * 60_000);
}

/** The start of a day, given at midnight in UTC, at midnight in a time zone instead, as a moment. */
function midnightIn(day: Date, zone: string): Date {
  return new Date(day.getTime() - offsetIn(zones[zone] ?? (documented.has(zone) ? zone : 'UTC'), day) * 60_000);
}

/** When an event is, as Graph keeps it: an all-day one from midnight to midnight in its own time zone. */
const timesOf = (event: CalendarEntry) => {
  const zone = event.zone ?? 'W. Europe Standard Time';
  return event.allDay ? { start: midnightIn(event.start, zone), end: midnightIn(event.end, zone) } : { start: event.start, end: event.end };
};

/** What the ID token says, which a test can change to see Homing refuse it. */
export interface IdTokenClaims {
  nonce?: string;
  audience: string;
  issuer: string;
  tid: string;
  oid: string;
}

/** A certificate and its private key in one PEM, made the way docs/deployment.md says, with openssl. */
export function makeCertificate(): string {
  const folder = mkdtempSync(join(tmpdir(), 'homing-certificate-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '730', '-subj', '/CN=Homing test',
      '-keyout', join(folder, 'key.pem'), '-out', join(folder, 'certificate.pem'),
    ], { stdio: 'ignore' });
    return readFileSync(join(folder, 'key.pem'), 'utf8') + readFileSync(join(folder, 'certificate.pem'), 'utf8');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A new change key, as Exchange gives an email each time it changes. */
const changeKey = () => `CQAAAB${randomBytes(9).toString('base64url')}`;

/** How Graph says what an attachment is: as it documents it, without the leading #, or, in a list, not at all. */
export type AttachmentTypes = 'as documented' | 'without #' | 'left out';

/**
 * Something attached to an email as Graph says it, without its content: what it is, its id, its name,
 * its size, which for a file counts a little more than its content, as Graph's does, and whether it's
 * shown in the email's text.
 */
function attachmentOf(email: Kept, attachment: Attachment, index: number, types: AttachmentTypes = 'as documented'): Record<string, unknown> {
  const kind = attachment.kind ?? 'file';
  return {
    '@odata.type': `${types === 'without #' ? '' : '#'}microsoft.graph.${{ file: 'fileAttachment', item: 'itemAttachment', reference: 'referenceAttachment' }[kind]}`,
    id: `${email.id.replace(/=+$/, '')}AAABEgAQ${index}`,
    name: attachment.name,
    size: attachment.size ?? (attachment.content === undefined ? 2048 : Buffer.from(attachment.content).length + 140),
    // As Graph is reported to say of the images Outlook embeds in a signature, named Outlook-…: not in the text, though they are.
    isInline: /^Outlook-/.test(attachment.name ?? '') ? false : (attachment.inline ?? false),
    contentType: attachment.contentType ?? (kind === 'file' ? 'application/octet-stream' : null),
  };
}

/**
 * An email's HTML as text, the way Microsoft gives it when asked: without tags, scripts or styles,
 * an image in it as its content id, a link as its text with its address after it in angle
 * brackets, and a table's cells with a tab after each.
 */
function textOf(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<img\b[^>]*\bsrc="cid:([^"]*)"[^>]*>/gi, '[cid:$1]')
    .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2<$1>')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

/** A JSON object, as a request's body holds one, or undefined for anything else. */
function objectOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export class MicrosoftStandIn {
  readonly clientId: string = randomUUID();
  readonly pem = makeCertificate();
  readonly certificate = new X509Certificate(/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.exec(this.pem)![0]);
  /**
   * What it was asked: codes redeemed, refreshes, calls to Graph, and assertions it accepted, and of
   * Graph, searches, emails read, pages of a mailbox by when its emails arrived, translations of ids,
   * lists of an email's attachments and attachments fetched with their content, attachments added
   * to drafts, emails deleted, and anything that would change a mailbox, which it refuses.
   */
  readonly asked = {
    codes: 0, refreshes: 0, graph: 0, assertions: 0, searches: 0, reads: 0, listed: 0, translations: 0, attachments: 0, fetched: 0, attachmentsAdded: 0,
    changes: 0, sends: 0, deletes: 0, eventSearches: 0, eventReads: 0, calendarViews: 0, schedules: 0, eventChanges: 0, lastVerbs: 0,
  };
  /** How many of Graph's answers to one account's mailbox were under way at once, at most, by account, as Outlook limits it. */
  readonly atOnce = new Map<string, number>();
  /** How many of Graph's answers to a mailbox are under way now. */
  answering = 0;
  private readonly underWay = new Map<string, number>();
  /** What Homing searched for last, as Graph got it. */
  lastSearch?: string;
  /** What Homing asked for in its last refresh, and when it signed in last, as Microsoft got them. */
  lastRefresh?: string;
  lastSignIn?: string;
  /** Every token it handed out, so tests can look for them where they mustn't be. */
  readonly issued: string[] = [];
  private readonly signing = generateKeyPairSync('rsa', { modulusLength: 2048 });
  private readonly codes = new Map<string, { account: Account; redirectUri: string; challenge: string; idToken: IdTokenClaims; expiresAt: number; used: boolean }>();
  private readonly refreshTokens = new Map<string, Account>();
  private readonly accessTokens = new Map<string, { account: Account; expiresAt: number; scopes: Set<string> }>();
  /** What each account allowed Homing, by its object id, in the order it allowed it. */
  private readonly consent = new Map<string, string[]>();
  /** Each account's calendar, by its object id. */
  private readonly calendars = new Map<string, KeptEvent[]>();
  /**
   * Accounts whose refresh tokens Microsoft refuses, with how: consent revoked or the sign-in
   * expired (invalid_grant), or their organization deleted or disabled Homing's enterprise app.
   */
  private readonly refusals = new Map<string, { error: string; number: number }>();
  /** Each account's mailbox, by the account's object id. */
  private readonly mailboxes = new Map<string, Mailbox>();
  /** Accounts whose mailbox Graph can't serve for now, by the status it answers with, how long it says to wait, to which requests, and how many more times. */
  private readonly outages = new Map<string, { status: number; retryAfter?: number; only: RegExp; times: number }>();
  /** Accounts whose mailbox answers slowly, by how many milliseconds. */
  private readonly slowness = new Map<string, number>();
  /** Accounts whose mailbox answers badly, how, and to which requests. */
  private readonly badly = new Map<string, { how: Badly; only: RegExp }>();
  /** Emails whose ids Graph doesn't translate, by their immutable ids, as for one deleted since a search found it, or translates into something that isn't an id. */
  private readonly untranslatable = new Map<string, 'not found' | 'not an id'>();
  /** How many milliseconds refreshing a sign-in takes. */
  private refreshDelay = 0;
  /** Accounts by their address, so an email sent to one reaches its inbox. */
  private readonly addresses = new Map<string, Account>();
  /** Every email sent, as each recipient got it, by their address. */
  private readonly deliveries = new Map<string, Delivered[]>();
  /** Whether the answer to Homing's next send is lost on the way back, after the email went. */
  private loseSendAnswer = false;
  /** Whether Graph leaves emails' text out of its answers. */
  private bodiesLeftOut = false;
  /** Whether Graph gives emails' text as HTML even when asked for it as text. */
  private bodiesAsHtml = false;
  /** How Graph says what each attachment is. */
  private attachmentTypes: AttachmentTypes = 'as documented';
  /** Whether a list of emails gives each one's own part, uniqueBody, as a read of one email does. */
  private uniqueInLists = true;
  /** Accounts whose drafts Graph won't add an attachment to, with its code for why. */
  private readonly attachingRefusals = new Map<string, string>();
  /** What happens the next time Homing fetches an attachment's content, before Graph answers. */
  private onFetch?: () => Promise<void>;
  /** Who waits for Homing to ask Graph something, by what. */
  private arrivals: { asked: RegExp; resolve: () => void }[] = [];
  /** Events deleted or cancelled, which Outlook keeps in Deleted Items. */
  readonly deletedEvents: CalendarEntry[] = [];
  /** Accounts whose sends Graph refuses, with its code for why. */
  private readonly sendRefusals = new Map<string, string>();
  /** Whether what's delivered, scheduled or made gets an id holding #, which none of Graph's does. */
  private oddIds = false;
  private server?: Server;
  url!: string;

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      void this.handle(req.method ?? 'GET', new URL(req.url ?? '/', this.url), req).then(
        ({ status, body, headers, badly, lost }) => {
          // Done, and the connection dropped before the answer.
          if (lost) return res.destroy();
          if (body === undefined) return res.writeHead(status).end();
          const text = JSON.stringify(badly === 'not what Graph documents' ? { value: {} } : body);
          if (badly === 'not JSON') return res.writeHead(status, { 'content-type': 'text/html' }).end('<html><body>Something went wrong</body></html>');
          if (badly !== 'cut short') return res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(text);
          // The whole length promised, half of it sent, and the connection dropped.
          res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) });
          res.write(text.slice(0, Math.floor(text.length / 2)));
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

  /** Homing's settings for this stand-in, with the certificate as a PEM. */
  settings(): MicrosoftSettings {
    return { clientId: this.clientId, tenant: 'common', credential: certificateCredential(this.pem), login: this.url, graph: this.url };
  }

  /**
   * The person signs in on Microsoft's page at this address with an account, and allows Homing what
   * it asks for, or, with only, just those of it, as when their organization approves apps first:
   * where Microsoft sends their browser back to, with a code and the state.
   */
  signIn(address: string, account: Account, { expired = false, idToken = {}, only }: { expired?: boolean; idToken?: Partial<IdTokenClaims>; only?: string[] } = {}): string {
    const asked = new URL(address).searchParams;
    if (asked.get('response_type') !== 'code' || asked.get('code_challenge_method') !== 'S256' || asked.get('client_id') !== this.clientId) {
      throw new Error(`Microsoft wouldn't sign in for ${address}`);
    }
    this.lastSignIn = asked.get('scope')!;
    this.addresses.set(account.address.toLowerCase(), account);
    const allowed = this.lastSignIn.split(' ').filter((scope) => !only || only.includes(scope));
    this.consent.set(account.oid, [...new Set([...(this.consent.get(account.oid) ?? []), ...allowed])]);
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, {
      account,
      redirectUri: asked.get('redirect_uri')!,
      challenge: asked.get('code_challenge')!,
      idToken: { nonce: asked.get('nonce')!, audience: this.clientId, issuer: `${this.url}/${account.tenant}/v2.0`, tid: account.tenant, oid: account.oid, ...idToken },
      expiresAt: Date.now() + (expired ? -1000 : 10 * 60_000),
      used: false,
    });
    const back = new URL(asked.get('redirect_uri')!);
    back.search = new URLSearchParams({ code, state: asked.get('state')! }).toString();
    return back.toString();
  }

  /** The person says no on Microsoft's page. */
  decline(address: string): string {
    const asked = new URL(address).searchParams;
    const back = new URL(asked.get('redirect_uri')!);
    back.search = new URLSearchParams({ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent.', state: asked.get('state')! }).toString();
    return back.toString();
  }

  /** Microsoft refuses the account's refresh tokens from now on, by default because its consent was revoked. */
  refuse(account: Account, error = 'invalid_grant', number = 50173) {
    this.refusals.set(account.oid, { error, number });
  }

  /** Microsoft takes the account's refresh tokens again. */
  allow(account: Account) {
    this.refusals.delete(account.oid);
  }

  /** What the account allowed Homing, as Microsoft remembers it. */
  consented(account: Account): string[] {
    return [...(this.consent.get(account.oid) ?? [])];
  }

  /** The account's organization allows Homing these for everyone in it, as an admin's consent does, so a sign-in gives them unasked. */
  allowForEveryone(account: Account, scopes: string[]) {
    this.consent.set(account.oid, [...new Set([...this.consented(account), ...scopes])]);
  }

  /** The account's owner, or their organization, withdraws some of what they allowed Homing, and Graph refuses it from then on, with tokens given before too. */
  withdraw(account: Account, scopes: string[]) {
    this.consent.set(account.oid, this.consented(account).filter((scope) => !scopes.includes(scope)));
    for (const token of this.accessTokens.values()) if (token.account.oid === account.oid) for (const scope of scopes) token.scopes.delete(scope);
  }

  /** Someone puts an event in the account's calendar. Returns its immutable id; a series' occurrences have their own. */
  schedule(account: Account, entry: CalendarEntry & { meeting?: string }): string {
    const id = this.idFor(`AAkALgAAAAAAHYQDEapmEc2byACqAC-EvE0A${randomBytes(24).toString('base64url')}`);
    this.addresses.set(account.address.toLowerCase(), account);
    this.calendarOf(account).push({ ...entry, id });
    return id;
  }

  /** An event in the account's calendar as it is now, or undefined once it's gone. */
  event(account: Account, id: string): (CalendarEntry & { transactionId?: string }) | undefined {
    return this.calendarOf(account).find((event) => event.id === id);
  }

  /** Every event in the account's calendar now, series once. */
  events(account: Account): (CalendarEntry & { id: string; transactionId?: string })[] {
    return [...this.calendarOf(account)];
  }

  /** The account's owner changes an event in Outlook, such as its time. */
  changeInOutlook(account: Account, id: string, change: Partial<CalendarEntry>) {
    const event = this.calendarOf(account).find((one) => one.id === id);
    if (event) Object.assign(event, change);
  }

  /** The account's owner deletes an event in Outlook. */
  deleteEventInOutlook(account: Account, id: string) {
    this.calendars.set(account.oid, this.calendarOf(account).filter((one) => one.id !== id));
  }

  /** The immutable ids of a series' occurrences, in order. */
  occurrences(account: Account, series: string): string[] {
    return this.expanded(account).filter((event) => event.series === series).map((event) => event.id);
  }

  private calendarOf(account: Account): KeptEvent[] {
    let calendar = this.calendars.get(account.oid);
    if (!calendar) this.calendars.set(account.oid, (calendar = []));
    return calendar;
  }

  /** Every event, each occurrence of a series on its own, with the series it's of. */
  private expanded(account: Account): (KeptEvent & { series?: string })[] {
    const week = 7 * 24 * 60 * 60 * 1000;
    const day = 24 * 60 * 60 * 1000;
    return this.calendarOf(account).flatMap((event) => {
      const times = event.weekly ?? event.daily;
      const every = event.weekly ? week : day;
      return times
        ? Array.from({ length: times }, (_, n) => ({ ...event, id: `${event.id}Occ${n}`, start: new Date(event.start.getTime() + n * every), end: new Date(event.end.getTime() + n * every), weekly: undefined, daily: undefined, series: event.id }))
        : [event];
    });
  }

  /** Someone sends the account an email, or it's in the account's mailbox already, such as one it sent. Returns its immutable id, as long as Graph's. */
  deliver(account: Account, email: Email): string {
    const id = this.idFor(`AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A${randomBytes(24).toString('base64url')}=`);
    const mailbox = this.mailboxOf(account);
    mailbox.emails.push({ ...email, id, folder: this.folderOf(mailbox, email.folder ?? 'inbox').id, conversation: email.conversation ?? `AAQk${randomBytes(12).toString('base64url')}=`, changeKey: changeKey() });
    return id;
  }

  /** An email in the account's mailbox as it is now, with the name of the folder it's in, or undefined once it's gone. */
  email(account: Account, id: string): (Kept & { folderName: string; wellKnown?: string }) | undefined {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((kept) => kept.id === id);
    const folder = email && mailbox.folders.find((one) => one.id === email.folder);
    return email && { ...email, folderName: folder?.name ?? '', wellKnown: folder?.wellKnown };
  }

  /** The account's owner changes an email in Outlook, by default a draft's text, or its subject, who it's from or to, where answers go, or its attachments, which gives it a new change key. */
  editInOutlook(account: Account, id: string, change: Partial<Pick<Email, 'html' | 'subject' | 'from' | 'to' | 'cc' | 'bcc' | 'replyTo' | 'attachments'>> = { html: '<p>Edited in Outlook.</p>' }) {
    const email = this.mailboxOf(account).emails.find((kept) => kept.id === id);
    if (email) Object.assign(email, change, { changeKey: changeKey() }, change.from && { noFrom: false });
  }

  /** Graph leaves emails' text out of its answers, as an answer cut short might, or gives it again. */
  leaveOutBodies(leftOut = true) {
    this.bodiesLeftOut = leftOut;
  }

  /** A list of emails leaves out each one's own part, uniqueBody, which only a read of one email gives, or gives it again. */
  leaveOutUniqueInLists(leftOut = true) {
    this.uniqueInLists = !leftOut;
  }

  /** Graph refuses to add an attachment to the account's drafts, with its code for why, or adds them again without one. */
  refuseAttaching(account: Account, code?: string) {
    if (code) this.attachingRefusals.set(account.oid, code);
    else this.attachingRefusals.delete(account.oid);
  }

  /** Graph gives emails' text as HTML however it's asked for, or as asked again. */
  giveBodiesAsHtml(html = true) {
    this.bodiesAsHtml = html;
  }

  /**
   * Graph says what each attachment is another way from now on: without the # its documentation
   * shows, or, in a list of them, not at all, as a list may when it isn't selected. Or as documented again.
   */
  sayAttachmentTypes(how: AttachmentTypes = 'as documented') {
    this.attachmentTypes = how;
  }

  /** Runs this once, the next time Homing fetches an attachment's content, before Graph answers, as when something changes meanwhile. */
  whenFetched(what: () => Promise<void>) {
    this.onFetch = what;
  }

  /**
   * Resolves the next time Homing asks Graph something that matches, as "POST /v1.0/me/messages/…/move",
   * as it arrives, before Graph answers it: with a slow mailbox, there's time to change something meanwhile.
   */
  arrival(asked: RegExp): Promise<void> {
    return new Promise((resolve) => this.arrivals.push({ asked, resolve }));
  }

  /**
   * Outlook saves an email again without anyone changing what it says, as when the owner opens a
   * draft: other HTML around the same words, spaced and broken into lines its own way, recipients
   * and attachments in another order, the recipients named and cased as the directory has them, its
   * From filled in with the account itself, the images in its text renamed, re-encoded to another
   * size and given new content ids, and a new change key.
   */
  touchInOutlook(account: Account, id: string) {
    const email = this.mailboxOf(account).emails.find((kept) => kept.id === id);
    if (!email) return;
    let images = 0;
    const html = email.html
      .replace(/ /g, '  ').replace(/<p>/g, '<div class="MsoNormal">').replace(/<\/p>/g, '</div>\r\n<div>&nbsp;</div>\r\n').replace(/<br>/g, '<br />\r\n')
      .replace(/cid:[^"]*/g, () => `cid:image${String(++images).padStart(3, '0')}.png@01DB${randomBytes(4).toString('hex').toUpperCase()}`);
    const resolved = (people?: { name: string; address: string }[]) => people?.map(({ name, address }) => ({ name: name.toUpperCase(), address: address.replace(/^./, (first) => first.toUpperCase()) })).reverse();
    let image = 0;
    const saved = (one: NonNullable<Email['attachments']>[number]) => (one.inline ? { ...one, name: `image${String(++image).padStart(3, '0')}.png`, size: (one.size ?? 2048) + 731 } : one);
    Object.assign(email, {
      html: `<html><head><meta charset="utf-8"></head><body>\r\n${html}\r\n<br><br></body></html>`,
      to: resolved(email.to),
      cc: resolved(email.cc),
      bcc: resolved(email.bcc),
      attachments: email.attachments && email.attachments.map(saved).reverse(),
      noFrom: false,
      changeKey: changeKey(),
    });
  }

  /** The account's owner deletes an email in Outlook, for good. */
  deleteInOutlook(account: Account, id: string) {
    const mailbox = this.mailboxOf(account);
    mailbox.emails = mailbox.emails.filter((kept) => kept.id !== id);
  }

  /** The account's owner sends a draft from Outlook. */
  sendFromOutlook(account: Account, id: string) {
    const email = this.mailboxOf(account).emails.find((kept) => kept.id === id);
    if (email) this.sent(account, email);
  }

  /**
   * The account's owner sends a draft from Outlook, which takes a while: as Microsoft documents,
   * Graph doesn't have it until its copy is in Sent Items, with the same immutable id. Gives what
   * puts it there.
   */
  sendingFromOutlook(account: Account, id: string): () => void {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((kept) => kept.id === id);
    mailbox.emails = mailbox.emails.filter((kept) => kept !== email);
    return () => {
      if (!email) return;
      mailbox.emails.push(email);
      this.sent(account, email);
    };
  }

  /** Graph answers a lookup of the account's folder of this well-known name as if it had none, while its emails stay in it, or answers it again. */
  misplaceFolder(account: Account, wellKnown: string, misplaced = true) {
    const mailbox = this.mailboxOf(account);
    if (misplaced) (mailbox.misplaced ??= new Set()).add(wellKnown);
    else mailbox.misplaced?.delete(wellKnown);
  }

  /** The answer to Homing's next send, or change to a calendar, is lost on the way back, after it was done. */
  loseAnswerAfterSending() {
    this.loseSendAnswer = true;
  }

  /** Graph refuses the account's sends with its code for why, such as ErrorSubmissionQuotaExceeded, or takes them again without one. */
  refuseSending(account: Account, code?: string) {
    if (code) this.sendRefusals.set(account.oid, code);
    else this.sendRefusals.delete(account.oid);
  }

  /** What reached an address, once for each time it was sent. */
  deliveredTo(address: string): Delivered[] {
    return [...(this.deliveries.get(address.toLowerCase()) ?? [])];
  }

  /** Sends a draft: to Sent Items, with the same immutable id, no longer a draft, and to each recipient once. */
  private sent(account: Account, email: Kept) {
    const mailbox = this.mailboxOf(account);
    Object.assign(email, { draft: false, folder: this.folderOf(mailbox, 'sentitems').id, at: new Date(), changeKey: changeKey(), noFrom: false });
    const from = { name: account.name, address: account.address };
    for (const recipient of [...(email.to ?? []), ...(email.cc ?? []), ...(email.bcc ?? [])]) {
      const address = recipient.address.toLowerCase();
      const delivered: Delivered = { from, to: email.to ?? [], cc: email.cc ?? [], subject: email.subject, html: email.html, attachments: (email.attachments ?? []).map((attachment) => attachment.name ?? '') };
      this.deliveries.set(address, [...(this.deliveries.get(address) ?? []), delivered]);
      const them = this.addresses.get(address);
      if (them) this.deliver(them, { from, to: email.to, cc: email.cc, subject: email.subject, html: email.html, at: new Date(), conversation: email.conversation, attachments: email.attachments });
    }
  }

  /** The account's owner moves an email to another folder, by its well-known name or its path, which changes its ordinary id but not its immutable one. */
  move(account: Account, id: string, folder: string) {
    const mailbox = this.mailboxOf(account);
    const email = mailbox.emails.find((kept) => kept.id === id);
    if (email) email.folder = this.folderOf(mailbox, folder).id;
  }

  /** The account's mailbox holds an item that isn't an email at this time, such as a contact or a meeting's answer, which a list of its emails goes past. */
  other(account: Account, at: Date, folder = 'inbox') {
    const mailbox = this.mailboxOf(account);
    mailbox.others.push({ at, folder: this.folderOf(mailbox, folder).id, id: `AAkOther${randomBytes(9).toString('base64url')}` });
  }

  /** A page of the mailbox's lists, of emails or of an email's attachments, holds at most so many, with a link to the next when there are more, or as many as asked for again without a number. */
  shortPages(account: Account, most?: number) {
    this.mailboxOf(account).pageCap = most;
  }

  /**
   * Graph can't serve the account's mailbox for now, as in an outage, or when it's asked too often, or
   * serves it again with 0: for the requests that match, as "POST /v1.0/me/messages/…/move", so many
   * times, and then serves it again.
   */
  outage(account: Account, status = 503, retryAfter?: number, { only = /./, times = Infinity }: { only?: RegExp; times?: number } = {}) {
    if (status) this.outages.set(account.oid, { status, retryAfter, only, times });
    else this.outages.delete(account.oid);
  }

  /** What Homing asked of a mailbox by when its emails arrived, as Graph got each filter. */
  readonly listings: string[] = [];
  /** The folders whose own emails Homing listed or searched, by well-known name or else by name. */
  readonly foldersListed: string[] = [];
  /** Every request to Graph, by the token it came with, as each arrived. */
  readonly requested: { token: string; method: string; path: string }[] = [];
  /** Every request a batch held, by its URL within version 1.0, as each arrived. */
  readonly batched: string[] = [];
  /** The paths of the requests to Graph made for an account, as each arrived. */
  requestsOf(account: Account): string[] {
    return this.requested.filter((one) => this.accessTokens.get(one.token)?.account.oid === account.oid).map((one) => `${one.method} ${one.path}`);
  }

  /** The folders Homing asked for the folders in, by well-known name or else by name. */
  readonly childFoldersAsked: string[] = [];
  /** What Graph refuses Outlook's last-verb mark beside, and gives the emails of the folders within a folder with its own beside. */
  private readonly lastVerbRefused = new Set<'list' | 'search'>();
  private readonly foldersWithin = new Set<'list' | 'search'>();

  /** Graph refuses expanding what an email's owner last did with it beside a list of a folder's emails by when they arrived, or a search in one, or neither again with none. */
  refuseLastVerb(...beside: ('list' | 'search')[]) {
    this.lastVerbRefused.clear();
    for (const one of beside) this.lastVerbRefused.add(one);
  }

  /** A list of a folder's emails by when they arrived, or a search in one, gives the emails of the folders within it too, or neither again with none. */
  giveFoldersWithin(...beside: ('list' | 'search')[]) {
    this.foldersWithin.clear();
    for (const one of beside) this.foldersWithin.add(one);
  }

  /** The account's mailbox has no folder of this well-known name, such as an archive Outlook never made, and Graph answers asking for it with this code. */
  lack(account: Account, wellKnown: string, code: 'ErrorFolderNotFound' | 'ErrorItemNotFound' = 'ErrorFolderNotFound') {
    const mailbox = this.mailboxOf(account);
    mailbox.folders = mailbox.folders.filter((folder) => folder.wellKnown !== wellKnown);
    (mailbox.lacks ??= new Map()).set(wellKnown, code);
  }

  /** Graph's answer for a folder it doesn't have, by the code for a well-known one the mailbox lacks. */
  private noFolder(mailbox: Mailbox, named: string): { status: number; body: unknown } {
    return { status: 404, body: { error: { code: mailbox.lacks?.get(named) ?? 'ErrorItemNotFound' } } };
  }

  /** The account's owner answers an email in Outlook: replies, to everyone or not, or forwards it, which Exchange marks it with. */
  answerInOutlook(account: Account, id: string, verb: NonNullable<Email['lastVerb']>) {
    const email = this.mailboxOf(account).emails.find((kept) => kept.id === id);
    if (email) Object.assign(email, { lastVerb: verb, changeKey: changeKey() });
  }

  private mailboxOf(account: Account): Mailbox {
    let mailbox = this.mailboxes.get(account.oid);
    this.addresses.set(account.address.toLowerCase(), account);
    if (!mailbox) {
      const root: Folder = { id: `AAMkF${randomBytes(9).toString('base64url')}`, name: 'Top of Information Store', parent: `AAMkF${randomBytes(9).toString('base64url')}`, wellKnown: 'msgfolderroot' };
      const named = (english: string, norwegian: string) => (account.language === 'nb' ? norwegian : english);
      mailbox = {
        folders: [root, ...wellKnown.map(([known, english, norwegian]) => ({ id: `AAMkF${randomBytes(9).toString('base64url')}`, name: named(english, norwegian), parent: root.id, wellKnown: known }))],
        emails: [],
        others: [],
      };
      this.mailboxes.set(account.oid, mailbox);
    }
    return mailbox;
  }

  /** A folder by its well-known name or its id, or else by its path, such as Clients/Northwind or deleteditems/2024, made when it's new. */
  private folderOf(mailbox: Mailbox, named: string): Folder {
    const found = mailbox.folders.find((folder) => folder.wellKnown === named || folder.id === named);
    if (found) return found;
    const root = mailbox.folders.find((folder) => folder.wellKnown === 'msgfolderroot')!;
    let parent = root.id;
    let folder: Folder | undefined;
    for (const name of named.split('/')) {
      const within = parent;
      folder = mailbox.folders.find((one) => one.parent === within && (one.name === name || one.wellKnown === name));
      if (!folder) {
        folder = { id: `AAMkF${randomBytes(9).toString('base64url')}`, name, parent: within };
        mailbox.folders.push(folder);
      }
      parent = folder.id;
    }
    return folder!;
  }

  /** The account's mailbox answers its requests that match with a 200 that's no answer, or as it should again without how. */
  answerBadly(account: Account, how?: Badly, only = /./) {
    if (how) this.badly.set(account.oid, { how, only });
    else this.badly.delete(account.oid);
  }

  /** Graph gives what's delivered, scheduled or made from now on an id holding #, which none of its own ever does, or ids as it should again. */
  giveOddIds(odd = true) {
    this.oddIds = odd;
  }

  /** An id as Graph gives it, or one holding # when it gives odd ones. */
  private idFor(id: string): string {
    return this.oddIds ? `${id}#7` : id;
  }

  /** Graph doesn't translate this email's ordinary id from now on, as for one deleted since a search found it, or translates it into something that isn't an id. */
  cantTranslate(id: string, how: 'not found' | 'not an id' = 'not found') {
    this.untranslatable.set(id, how);
  }

  /** The account's mailbox answers after this many milliseconds, or at once again with 0. */
  slow(account: Account, milliseconds: number) {
    this.slowness.set(account.oid, milliseconds);
  }

  /** Refreshing a sign-in takes this many milliseconds from now on, or no time again with 0. */
  slowRefresh(milliseconds: number) {
    this.refreshDelay = milliseconds;
  }

  /** Expires an account's access tokens, so the next use needs a refresh. */
  expireAccess() {
    for (const token of this.accessTokens.values()) token.expiresAt = Date.now() - 1000;
  }

  private async handle(method: string, url: URL, req: import('node:http').IncomingMessage): Promise<{ status: number; body: unknown; headers?: Record<string, string>; badly?: Badly; lost?: boolean }> {
    if (method === 'POST' && /^\/[\w.-]+\/oauth2\/v2\.0\/token$/.test(url.pathname)) {
      let text = '';
      for await (const chunk of req) text += chunk;
      return this.token(url, new URLSearchParams(text));
    }
    // Translating ids, searching, asking for free and busy times and a batch of reads change nothing; any other post, a patch or a delete changes a mailbox or a calendar, and is counted.
    const translating = method === 'POST' && url.pathname === '/v1.0/me/translateExchangeIds';
    const searching = method === 'POST' && url.pathname === '/v1.0/search/query';
    const scheduling = method === 'POST' && url.pathname === '/v1.0/me/calendar/getSchedule';
    const batching = method === 'POST' && url.pathname === '/v1.0/$batch';
    const writing = (method === 'POST' || method === 'PATCH' || method === 'DELETE') && !translating && !searching && !scheduling && !batching;
    if (method !== 'GET' && !translating && !searching && !scheduling && !batching && !writing && url.pathname.startsWith('/v1.0/')) {
      this.asked.changes++;
      return { status: 405, body: { error: { code: 'ErrorInvalidRequest' } } };
    }
    if ((method === 'GET' || translating || searching || scheduling || batching || writing) && url.pathname.startsWith('/v1.0/')) {
      this.asked.graph++;
      this.requested.push({ token: String(req.headers.authorization ?? '').replace(/^Bearer /, ''), method, path: url.pathname });
      if (writing) this.asked.changes++;
      const arrived = this.arrivals.filter((one) => one.asked.test(`${method} ${url.pathname}`));
      this.arrivals = this.arrivals.filter((one) => !arrived.includes(one));
      for (const one of arrived) one.resolve();
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
      const held = bearer ? this.accessTokens.get(bearer) : undefined;
      if (!held || held.expiresAt < Date.now()) return { status: 401, body: { error: { code: 'InvalidAuthenticationToken' } } };
      // Only what the token's permissions cover: the calendar takes Calendars.ReadWrite, reading the mailbox Mail.Read or Mail.ReadWrite,
      // changing it Mail.ReadWrite, sending Mail.Send, and the account itself User.Read.
      const calendarPath = searching || /^\/v1\.0\/me\/(events|calendarView|calendar)\b/.test(url.pathname);
      const needs = url.pathname === '/v1.0/me'
        ? ['User.Read']
        : calendarPath
          ? ['Calendars.ReadWrite']
          : translating
            ? ['Mail.Read', 'Mail.ReadWrite', 'Calendars.ReadWrite']
            : writing
              ? [/\/send$/.test(url.pathname) ? 'Mail.Send' : 'Mail.ReadWrite']
              : ['Mail.Read', 'Mail.ReadWrite'];
      if (!needs.some((scope) => held.scopes.has(scope))) return { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.' } } };
      if (url.pathname === '/v1.0/me') {
        return { status: 200, body: { id: held.account.oid, displayName: held.account.name, mail: held.account.address, userPrincipalName: held.account.address } };
      }
      const outage = this.outages.get(held.account.oid);
      if (outage?.only.test(`${method} ${url.pathname}`)) {
        if (--outage.times <= 0) this.outages.delete(held.account.oid);
        return {
          status: outage.status,
          body: { error: { code: outage.status === 429 ? 'TooManyRequests' : 'ServiceUnavailable' } },
          ...(outage.retryAfter !== undefined && { headers: { 'retry-after': String(outage.retryAfter) } }),
        };
      }
      if (calendarPath) {
        let text = '';
        if (searching || scheduling || writing) for await (const chunk of req) text += chunk;
        const prefer = [req.headers.prefer ?? ''].flat().join(', ');
        if (writing) return this.writeCalendar(held.account, method, url, text, prefer);
        const answer = searching ? this.searchEvents(held.account, text) : scheduling ? this.freeBusy(held.account, text) : this.calendar(held.account, url, prefer);
        const bad = this.badly.get(held.account.oid);
        return answer.status === 200 && bad?.only.test(decodeURIComponent(url.pathname + url.search)) ? { ...answer, badly: bad.how } : answer;
      }
      // A folder's own emails are listed as the mailbox's are; anything else under a folder is the folder.
      const folders = url.pathname.startsWith('/v1.0/me/mailFolders/') && !/^\/v1\.0\/me\/mailFolders\/[^/]+\/messages$/.test(url.pathname);
      if (folders || translating || batching || url.pathname.startsWith('/v1.0/me/messages') || url.pathname.startsWith('/v1.0/me/mailFolders/')) {
        if ((folders || translating) && held.account.noMailbox) return { status: 404, body: { error: { code: 'MailboxNotEnabledForRESTAPI' } } };
        const { oid } = held.account;
        let text = '';
        if (translating || batching || writing) for await (const chunk of req) text += chunk;
        // As Graph, which sends a mailbox four of a batch's requests at once.
        const weight = batching ? Math.min(4, Math.max(1, (objectOf(text)?.requests as unknown[] | undefined)?.length ?? 1)) : 1;
        this.underWay.set(oid, (this.underWay.get(oid) ?? 0) + weight);
        this.atOnce.set(oid, Math.max(this.atOnce.get(oid) ?? 0, this.underWay.get(oid)!));
        this.answering++;
        // Under way while it's slow; it answers at once after that.
        const delay = this.slowness.get(oid) ?? 0;
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        this.underWay.set(oid, this.underWay.get(oid)! - weight);
        this.answering--;
        const prefer = [req.headers.prefer ?? ''].flat().join(', ');
        if (writing) return this.write(held.account, method, url, text, prefer);
        if (batching) {
          const answer = this.batch(held.account, text);
          const bad = this.badly.get(held.account.oid);
          return answer.status === 200 && bad?.only.test(url.pathname) ? { ...answer, badly: bad.how } : answer;
        }
        if (this.onFetch && /^\/v1\.0\/me\/messages\/[^/]+\/attachments\/[^/]+$/.test(url.pathname)) {
          const what = this.onFetch;
          this.onFetch = undefined;
          await what();
        }
        const answer = translating
          ? this.translate(held.account, String(req.headers['content-type'] ?? ''), text)
          : folders
            ? this.folder(held.account, url)
            : this.mail(held.account, url, prefer);
        const bad = this.badly.get(held.account.oid);
        return answer.status === 200 && bad?.only.test(decodeURIComponent(url.pathname + url.search)) ? { ...answer, badly: bad.how } : answer;
      }
    }
    return { status: 404, body: {} };
  }

  /** A folder, by its id or its well-known name: its name and the folder it's in. Or the folders in one, by name, as a filter on displayName finds them. */
  private folder(account: Account, url: URL): { status: number; body: unknown } {
    const mailbox = this.mailboxOf(account);
    const children = /^\/v1\.0\/me\/mailFolders\/([^/]+)\/childFolders$/.exec(url.pathname);
    if (children) {
      const parentNamed = decodeURIComponent(children[1]);
      const parent = mailbox.folders.find((one) => one.id === parentNamed || one.wellKnown === parentNamed);
      if (!parent) return this.noFolder(mailbox, parentNamed);
      const named = /^displayName eq '((?:[^']|'')*)'$/.exec(url.searchParams.get('$filter') ?? '')?.[1].replace(/''/g, "'");
      if (named === undefined) return { status: 400, body: { error: { code: 'BadRequest' } } };
      this.childFoldersAsked.push(parent.wellKnown ?? parent.name);
      // As Exchange, whatever its case.
      const found = mailbox.folders.filter((one) => one.parent === parent.id && one.name.toLowerCase() === named.toLowerCase());
      return { status: 200, body: { value: found.map((one) => ({ id: one.id, displayName: one.name, parentFolderId: one.parent })) } };
    }
    const path = /^\/v1\.0\/me\/mailFolders\/([^/]+)$/.exec(url.pathname);
    const named = path && decodeURIComponent(path[1]);
    if (named && mailbox.misplaced?.has(named)) return this.noFolder(mailbox, named);
    const folder = named && mailbox.folders.find((one) => one.id === named || one.wellKnown === named || `AAkF${one.id}` === named);
    if (!folder) return this.noFolder(mailbox, named || '');
    // A folder without a name has none in Graph's answer.
    const all: Record<string, unknown> = { id: named.startsWith('AAkF') ? named : folder.id, displayName: folder.name || null, parentFolderId: folder.parent };
    const select = (url.searchParams.get('$select') ?? '').split(',').filter(Boolean);
    return { status: 200, body: Object.fromEntries(Object.entries(all).filter(([name]) => select.length === 0 || name === 'id' || select.includes(name))) };
  }

  /**
   * Translates emails' ordinary ids into their immutable ones, as Graph's translateExchangeIds does:
   * up to 1,000 at once, each with its translation, or the reason it has none, in an order of its
   * own. Homing asks only for that, and never with none.
   */
  private translate(account: Account, type: string, text: string): { status: number; body: unknown } {
    const bad = { status: 400, body: { error: { code: 'BadRequest' } } };
    if (!/^application\/json\b/.test(type)) return { status: 415, body: { error: { code: 'UnsupportedMediaType' } } };
    let asked: { inputIds?: unknown; sourceIdType?: unknown; targetIdType?: unknown };
    try {
      asked = JSON.parse(text);
    } catch {
      return bad;
    }
    const ids = asked.inputIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 1000 || !ids.every((id) => typeof id === 'string')) return bad;
    if (asked.sourceIdType !== 'restId' || asked.targetIdType !== 'restImmutableEntryId') return bad;
    this.asked.translations++;
    const mailbox = this.mailboxOf(account);
    return {
      status: 200,
      body: {
        value: ids
          .map((sourceId) => {
            const email = mailbox.emails.find((one) => ordinaryId(one) === sourceId);
            const event = this.calendarOf(account).find((one) => ordinaryEventId(one.id) === sourceId);
            const id = email?.id ?? event?.id;
            const how = id && this.untranslatable.get(id);
            if (!id || how === 'not found') return { sourceId, errorDetails: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } };
            return { sourceId, targetId: how === 'not an id' ? `${id}/` : id };
          })
          .reverse(),
      },
    };
  }

  /**
   * A batch of requests, as Graph's JSON batching takes one: 1 to 20, each with an id of its own, a
   * method, a URL within version 1.0 and its own headers, answered in an order of Graph's, each by its
   * id with its status and body. Homing asks only to read its mailbox's emails this way.
   */
  private batch(account: Account, text: string): { status: number; body: unknown } {
    const bad = { status: 400, body: { error: { code: 'BadRequest' } } };
    const requests = objectOf(text)?.requests;
    if (!Array.isArray(requests) || requests.length < 1 || requests.length > 20) return bad;
    const ids = new Set<string>();
    const responses: { id: string; status: number; headers: Record<string, string>; body: unknown }[] = [];
    for (const request of requests as ({ id?: unknown; method?: unknown; url?: unknown; headers?: Record<string, unknown> } | null)[]) {
      if (typeof request?.id !== 'string' || ids.has(request.id) || typeof request.url !== 'string' || !request.url.startsWith('/')) return bad;
      ids.add(request.id);
      this.batched.push(request.url);
      const answer = request.method === 'GET' && request.url.startsWith('/me/messages')
        ? this.mail(account, new URL(`/v1.0${request.url}`, this.url), String(request.headers?.Prefer ?? request.headers?.prefer ?? ''))
        : bad;
      responses.push({ id: request.id, status: answer.status, headers: { 'content-type': 'application/json' }, body: answer.body });
    }
    return { status: 200, body: { responses: responses.reverse() } };
  }

  /** Graph's messages, as far as Homing uses them: search, one email, its thread, its attachments' names, and the mailbox by when its emails arrived. */
  private mail(account: Account, url: URL, prefer: string): { status: number; body: unknown } {
    if (account.noMailbox) return { status: 404, body: { error: { code: 'MailboxNotEnabledForRESTAPI' } } };
    const mailbox = this.mailboxOf(account);
    // As Graph on a real mailbox: a search gives ordinary ids, whatever it's asked for.
    const immutable = /IdType="ImmutableId"/.test(prefer) && !url.searchParams.has('$search');
    const select = (url.searchParams.get('$select') ?? '').split(',').filter(Boolean);
    const expand = url.searchParams.get('$expand');
    // Attachments by name, and for a draft Homing checks, by size too, never the files themselves.
    const expanded = ({ 'attachments($select=name,isInline,contentType)': ['name', 'isInline', 'contentType'], 'attachments($select=name,isInline,size,contentType)': ['name', 'isInline', 'size', 'contentType'] } as Record<string, string[]>)[expand ?? ''];
    // Or the one extended property Homing asks for, what its owner last did with it, which Exchange gives only where it's set.
    const lastVerb = expand === lastVerbExpand;
    const fields = (email: Kept) => this.fieldsOf(account, email, { immutable, prefer, select, attachments: expanded, lastVerb });
    const found = (id: string) => mailbox.emails.find((email) => email.id === id || ordinaryId(email) === id);
    const notFound = { status: 404, body: { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } } };
    const bad = { status: 400, body: { error: { code: 'BadRequest' } } };
    if (expand !== null && !expanded && !lastVerb) return bad;

    const attachments = /^\/v1\.0\/me\/messages\/([^/]+)\/attachments$/.exec(url.pathname);
    if (attachments) {
      const email = found(decodeURIComponent(attachments[1]));
      if (!email) return notFound;
      // Homing lists them by what it selects, never with the files themselves, which a list without a selection would give.
      if (!select.includes('name') || select.includes('contentBytes')) return bad;
      this.asked.attachments++;
      // Pages that may hold fewer than asked for, and a next link of its own to follow.
      const top = Number(url.searchParams.get('$top') ?? 1000);
      const skip = Number(url.searchParams.get('$skip') ?? 0);
      const end = skip + Math.min(top, mailbox.pageCap ?? top);
      const all = email.attachments ?? [];
      const value = all.slice(skip, end).map((attachment, at) => {
        const { '@odata.type': type, ...rest } = attachmentOf(email, attachment, skip + at, this.attachmentTypes);
        // As Graph: what each is comes along whatever is selected, since a list of attachments holds files, emails and links.
        return { ...(this.attachmentTypes !== 'left out' && { '@odata.type': type }), ...Object.fromEntries(Object.entries(rest).filter(([name]) => select.includes(name))) };
      });
      const next = new URL(url);
      next.searchParams.set('$skip', String(end));
      return { status: 200, body: { value, ...(end < all.length && { '@odata.nextLink': next.toString() }) } };
    }
    const attachment = /^\/v1\.0\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(url.pathname);
    if (attachment) {
      const email = found(decodeURIComponent(attachment[1]));
      const index = (email?.attachments ?? []).findIndex((one, at) => attachmentOf(email!, one, at).id === decodeURIComponent(attachment[2]));
      if (!email || index < 0) return notFound;
      this.asked.fetched++;
      const one = email.attachments![index];
      const content = one.content === undefined ? undefined : Buffer.from(one.content);
      // A file with its content in base64; an attached email or a link to a file kept elsewhere without.
      const typed = attachmentOf(email, one, index, this.attachmentTypes === 'without #' ? 'without #' : 'as documented');
      // A file's content id and type come along, as Graph gives a file attachment.
      const file = { contentBytes: (content ?? Buffer.alloc(one.size ?? 2048, 'a')).toString('base64'), contentType: one.contentType ?? 'application/octet-stream', contentId: one.contentId ?? null };
      return { status: 200, body: { ...typed, ...((one.kind ?? 'file') === 'file' && file) } };
    }
    const one = /^\/v1\.0\/me\/messages\/([^/]+)$/.exec(url.pathname);
    if (one) {
      this.asked.reads++;
      const id = decodeURIComponent(one[1]);
      const email = found(id);
      // As Exchange: a draft's change key moves without anyone changing what it says, as when the
      // server goes over a new draft or Outlook opens it, so it differs on every read.
      if (email && (email.draft || email.folder === this.folderOf(mailbox, 'drafts').id)) email.changeKey = changeKey();
      // As Graph on a real mailbox: an email read by its ordinary id gives that id back, whatever it's asked for.
      return email ? { status: 200, body: { ...fields(email), ...(id !== email.id && { id }) } } : notFound;
    }
    // A list may leave out each email's own part.
    return this.list(account, url, (email) => {
      const { uniqueBody, ...rest } = fields(email);
      return this.uniqueInLists ? { ...rest, ...(uniqueBody !== undefined && { uniqueBody }) } : rest;
    });
  }

  /** An email as Graph gives it, with the fields selected, or all of them, its attachments' fields selected when they're expanded, and its id as asked for. */
  private fieldsOf(
    account: Account,
    email: Kept,
    { immutable, prefer, select = [], attachments, lastVerb = false }: { immutable: boolean; prefer: string; select?: string[]; attachments?: string[]; lastVerb?: boolean },
  ): Record<string, unknown> {
    const mailbox = this.mailboxOf(account);
    const content = (html: string) => (/outlook\.body-content-type="text"/.test(prefer) && !this.bodiesAsHtml ? { contentType: 'text', content: textOf(html) } : { contentType: 'html', content: html });
    const drafts = mailbox.folders.find((folder) => folder.wellKnown === 'drafts')!;
    {
      const all: Record<string, unknown> = {
        id: immutable ? email.id : ordinaryId(email),
        conversationId: email.conversation,
        subject: email.subject,
        from: email.noFrom ? null : { emailAddress: email.from },
        replyTo: (email.replyTo ?? []).map((emailAddress) => ({ emailAddress })),
        toRecipients: (email.to ?? []).map((emailAddress) => ({ emailAddress })),
        ccRecipients: (email.cc ?? []).map((emailAddress) => ({ emailAddress })),
        bccRecipients: (email.bcc ?? []).map((emailAddress) => ({ emailAddress })),
        receivedDateTime: email.at.toISOString().replace(/\.\d+Z$/, 'Z'),
        sentDateTime: email.at.toISOString().replace(/\.\d+Z$/, 'Z'),
        // Its first 255 characters as text, line breaks and all, as Graph previews an email.
        bodyPreview: textOf(email.html).replace(/\n/g, '\r\n').slice(0, 255),
        hasAttachments: (email.attachments ?? []).some((attachment) => !attachment.inline),
        parentFolderId: account.otherFolderIds ? `AAkF${email.folder}` : email.folder,
        isDraft: email.draft === true || email.folder === drafts.id,
        // Microsoft gives the text when asked to, and the HTML otherwise.
        ...(!this.bodiesLeftOut && { body: content(email.html) }),
        ...(email.unique !== null && !this.bodiesLeftOut && { uniqueBody: content(email.unique ?? email.html) }),
        changeKey: email.changeKey,
        isRead: email.read ?? false,
        flag: { flagStatus: email.flag ?? 'notFlagged' },
        webLink: `https://outlook.office365.com/owa/?ItemID=${encodeURIComponent(email.id)}&exvsurl=1&viewmodel=ReadMessageItem`,
      };
      const chosen = Object.fromEntries(Object.entries(all).filter(([name]) => select.length === 0 || name === 'id' || select.includes(name)));
      // As Graph: a meeting's message says what it is, whatever is selected.
      if (email.invitation) chosen['@odata.type'] = '#microsoft.graph.eventMessageRequest';
      if (lastVerb && email.lastVerb) chosen.singleValueExtendedProperties = [{ id: 'Integer 0x1081', value: { replied: '102', 'replied all': '103', forwarded: '104' }[email.lastVerb] }];
      const attachment = (one: NonNullable<Email['attachments']>[number]): Record<string, unknown> => ({ name: one.name, isInline: one.inline ?? false, size: one.size ?? 2048, contentType: one.contentType ?? 'application/octet-stream' });
      return attachments ? { ...chosen, attachments: (email.attachments ?? []).map((one) => Object.fromEntries(Object.entries(attachment(one)).filter(([name]) => attachments.includes(name)))) } : chosen;
    }
  }

  /** A search of the mailbox, or its emails by when they arrived, as Graph lists them, or of one folder, by its id or well-known name, not the folders in it. */
  private list(account: Account, url: URL, fields: (email: Kept) => Record<string, unknown>): { status: number; body: unknown } {
    const mailbox = this.mailboxOf(account);
    const bad = { status: 400, body: { error: { code: 'BadRequest' } } };
    const ofFolder = /^\/v1\.0\/me\/mailFolders\/([^/]+)\/messages$/.exec(url.pathname);
    if (url.pathname !== '/v1.0/me/messages' && !ofFolder) return { status: 404, body: {} };
    const named = ofFolder && decodeURIComponent(ofFolder[1]);
    const folder = named && mailbox.folders.find((one) => one.id === named || one.wellKnown === named || `AAkF${one.id}` === named);
    if (named && !folder) return this.noFolder(mailbox, named);
    const search = url.searchParams.get('$search');
    const beside = search === null ? 'list' : 'search';
    // Counting each list of a folder's emails that asks for the one extended property Homing reads, and refusing it, when told to, as Graph might beside a list or a search.
    if (folder && url.searchParams.get('$expand') === lastVerbExpand) this.asked.lastVerbs++;
    if (folder && url.searchParams.get('$expand') === lastVerbExpand && this.lastVerbRefused.has(beside)) {
      return { status: 400, body: { error: { code: 'ErrorInvalidRequest', message: 'Expanding extended properties is not supported on this request.' } } };
    }
    // A folder's own emails, or, when told to, those of the folders within it too.
    const inside = (id: string, depth = 0): boolean => {
      const at = mailbox.folders.find((one) => one.id === id);
      return Boolean(at && folder && depth < 20 && (at.id === folder.id || inside(at.parent ?? '', depth + 1)));
    };
    const inIt = (item: { folder: string }) => !folder || item.folder === folder.id || (this.foldersWithin.has(beside) && inside(item.folder));
    if (folder) this.foldersListed.push(folder.wellKnown ?? folder.name);

    const filter = url.searchParams.get('$filter');
    const order = url.searchParams.get('$orderby');
    const top = Number(url.searchParams.get('$top') ?? 10);
    // As Graph: a page holds 1 to 1,000.
    if (!Number.isInteger(top) || top < 1 || top > 1000) return bad;
    if (search !== null) {
      // A search is one quoted string; Graph documents no filter or order beside it, so none is taken.
      if (filter !== null || order !== null || !/^".*"$/s.test(search)) return bad;
      this.asked.searches++;
      const words = search.slice(1, -1).replace(/\\(.)/g, '$1');
      this.lastSearch = words;
      // KQL's received, from one day to another, both whole, as the days are in UTC, AND the words in
      // parentheses; without it, the words alone. Among the words, OR means either side.
      const received = /^received:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2}) AND \((.*)\)$/s.exec(words);
      if (!received && /\breceived:/.test(words)) return bad;
      const days = received && { from: Date.parse(`${received[1]}T00:00:00Z`), until: Date.parse(`${received[2]}T00:00:00Z`) + 24 * 60 * 60 * 1000 };
      if (days && (Number.isNaN(days.from) || Number.isNaN(days.until))) return bad;
      const either = (received ? received[3] : words).split(/\s+OR\s+/).map((side) => side.toLowerCase().split(/\s+/).filter(Boolean));
      const matches = mailbox.emails
        .filter(inIt)
        .filter((email) => {
          const text = `${email.from.name} ${email.from.address} ${email.subject} ${textOf(email.html)}`.toLowerCase();
          return either.some((terms) => terms.every((term) => text.includes(term))) && (!days || (email.at.getTime() >= days.from && email.at.getTime() < days.until));
        })
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        // As Graph: a search gives 1,000 at most, however many match.
        .slice(0, 1000);
      // Pages that may hold fewer than asked for, and a next link of its own to follow.
      const skip = Number(url.searchParams.get('$skip') ?? 0);
      const end = skip + Math.min(top, mailbox.pageCap ?? top);
      const next = new URL(url);
      next.searchParams.set('$skip', String(end));
      return { status: 200, body: { value: matches.slice(skip, end).map(fields), ...(end < matches.length && { '@odata.nextLink': next.toString() }) } };
    }
    // Emails by when they arrived, to the second, as Graph keeps that, and by their conversation, each
    // clause as Graph filters it, and all of them at once.
    if (filter === null) return bad;
    type Listable = { at: Date; conversation?: string };
    const second = (at: Date) => Math.floor(at.getTime() / 1000);
    const compare: Record<string, (seconds: number, than: number) => boolean> = { ge: (a, b) => a >= b, gt: (a, b) => a > b, le: (a, b) => a <= b, lt: (a, b) => a < b };
    const clauses = filter.split(' and ').map((clause) => {
      const dated = /^receivedDateTime (ge|gt|le|lt) (\S+)$/.exec(clause);
      if (dated) {
        const than = Date.parse(dated[2]) / 1000;
        return Number.isNaN(than) ? undefined : { field: 'receivedDateTime', holds: (item: Listable) => compare[dated[1]](second(item.at), than) };
      }
      const conversation = /^conversationId eq '((?:[^']|'')*)'$/.exec(clause)?.[1].replace(/''/g, "'");
      return conversation === undefined ? undefined : { field: 'conversationId', holds: (item: Listable) => item.conversation === conversation };
    });
    if (!clauses.every((clause) => clause !== undefined)) return bad;
    // As Graph: what a list is ordered by must come first in its filter.
    if (order !== null && (!['receivedDateTime asc', 'receivedDateTime desc'].includes(order) || clauses[0].field !== 'receivedDateTime')) {
      return { status: 400, body: { error: { code: 'InefficientFilter', message: 'The restriction or sort order is too complex for this operation.' } } };
    }
    // The mailbox in order, not a thread.
    if (clauses.every((clause) => clause.field === 'receivedDateTime')) {
      this.asked.listed++;
      this.listings.push(filter);
    }
    // With the items that aren't emails among them, which $skip counts too.
    const within = (item: Listable) => clauses.every((clause) => clause.holds(item));
    const items = [
      ...mailbox.emails.filter((email) => inIt(email) && within(email)).map((email) => ({ at: email.at, id: email.id, email })),
      ...mailbox.others.filter((other) => inIt(other) && within(other)).map((other) => ({ at: other.at, id: other.id, email: undefined })),
    ];
    if (order) items.sort((a, b) => (order.endsWith('desc') ? -1 : 1) * (second(a.at) - second(b.at)) || a.id.localeCompare(b.id));
    const skip = Number(url.searchParams.get('$skip') ?? 0);
    const size = Math.min(top, mailbox.pageCap ?? top);
    const page: Kept[] = [];
    let at = skip;
    for (; at < items.length && page.length < size; at++) if (items[at].email) page.push(items[at].email!);
    const next = new URL(url);
    next.searchParams.set('$skip', String(at));
    return { status: 200, body: { value: page.map(fields), ...(at < items.length && { '@odata.nextLink': next.toString() }) } };
  }

  /**
   * Changes to a mailbox, as Graph makes them, each giving the email a new change key: a new draft as
   * plain text or HTML, a reply, reply to all or forward, which quotes the thread below its comment and takes
   * that comment as HTML, as Exchange does, a change to recipients, read state or flag, a move to a
   * folder, deleting an email, which goes to Deleted Items, and sending a draft, which answers with nothing.
   */
  private write(account: Account, method: string, url: URL, text: string, prefer: string): { status: number; body: unknown; lost?: boolean } {
    const mailbox = this.mailboxOf(account);
    const bad = { status: 400, body: { error: { code: 'ErrorInvalidRequest' } } };
    const notFound = { status: 404, body: { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } } };
    let asked: Record<string, unknown> = {};
    if (text) {
      try {
        asked = JSON.parse(text);
      } catch {
        return bad;
      }
    }
    const immutable = /IdType="ImmutableId"/.test(prefer);
    const message = (email: Kept, status = 200) => ({ status, body: this.fieldsOf(account, email, { immutable, prefer }) });
    const people = (value: unknown) =>
      (Array.isArray(value) ? value : []).map((recipient) => {
        const { name, address } = (recipient as { emailAddress?: { name?: string; address?: string } }).emailAddress ?? {};
        return { name: name ?? address ?? '', address: address ?? '' };
      });
    const found = (id: string) => mailbox.emails.find((email) => email.id === id || ordinaryId(email) === id);
    const newDraft = (draft: Omit<Kept, 'id' | 'folder' | 'changeKey' | 'conversation'> & { conversation?: string }) => {
      const id = `AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A${randomBytes(24).toString('base64url')}=`;
      const kept: Kept = { ...draft, id, folder: this.folderOf(mailbox, 'drafts').id, conversation: draft.conversation ?? `AAQk${randomBytes(12).toString('base64url')}=`, changeKey: changeKey(), draft: true, noFrom: true };
      mailbox.emails.push(kept);
      return kept;
    };
    const escaped = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const me = { name: account.name, address: account.address };
    const notMe = (who: { address: string }) => who.address.toLowerCase() !== account.address.toLowerCase();

    // A file attachment as Graph takes one: its type, name and content in base64, and for an image in the text, its content id.
    const attached = (value: unknown): Attachment | undefined => {
      const one = value as { '@odata.type'?: unknown; name?: unknown; contentBytes?: unknown; contentType?: unknown; contentId?: unknown; isInline?: unknown } | null;
      if (one?.['@odata.type'] !== '#microsoft.graph.fileAttachment' || typeof one.name !== 'string' || typeof one.contentBytes !== 'string') return undefined;
      const content = Buffer.from(one.contentBytes, 'base64');
      return { name: one.name, content, size: content.length + 140, inline: one.isInline === true, ...(typeof one.contentId === 'string' && { contentId: one.contentId }), ...(typeof one.contentType === 'string' && { contentType: one.contentType }) };
    };
    if (method === 'POST' && url.pathname === '/v1.0/me/messages') {
      const body = asked.body as { contentType?: string; content?: string } | undefined;
      if (typeof asked.subject !== 'string' || typeof body?.content !== 'string') return bad;
      // A text body is kept as text, which reads back as exactly what was written.
      const html = body.contentType?.toLowerCase() === 'text' ? `<p>${escaped(body.content).replace(/\n/g, '<br>')}</p>` : body.content;
      // As Graph: attachments may come with the draft that's made.
      const attachments = asked.attachments === undefined ? undefined : Array.isArray(asked.attachments) ? asked.attachments.map(attached) : [undefined];
      if (attachments?.some((one) => !one)) return bad;
      this.asked.attachmentsAdded += attachments?.length ?? 0;
      return message(newDraft({ from: me, to: people(asked.toRecipients), cc: people(asked.ccRecipients), bcc: people(asked.bccRecipients), subject: asked.subject, html, at: new Date(), attachments: attachments as Attachment[] | undefined }), 201);
    }
    const adding = /^\/v1\.0\/me\/messages\/([^/]+)\/attachments$/.exec(url.pathname);
    if (method === 'POST' && adding) {
      const draft = found(decodeURIComponent(adding[1]));
      if (!draft) return notFound;
      const refusal = this.attachingRefusals.get(account.oid);
      if (refusal) return { status: 403, body: { error: { code: refusal } } };
      const one = attached(asked);
      if (!one || (!draft.draft && draft.folder !== this.folderOf(mailbox, 'drafts').id)) return bad;
      this.asked.attachmentsAdded++;
      draft.attachments = [...(draft.attachments ?? []), one];
      draft.changeKey = changeKey();
      return { status: 201, body: attachmentOf(draft, one, draft.attachments.length - 1) };
    }
    const acting = /^\/v1\.0\/me\/messages\/([^/]+)(?:\/(createReply|createReplyAll|createForward|move|send))?$/.exec(url.pathname);
    const email = acting && found(decodeURIComponent(acting[1]));
    if (!acting) return { status: 404, body: {} };
    if (!email) return notFound;
    const how = acting[2];
    if (method === 'PATCH' && !how) {
      // Only what Homing changes: recipients, read state and flag.
      if (Object.keys(asked).some((field) => !['toRecipients', 'ccRecipients', 'bccRecipients', 'isRead', 'flag'].includes(field))) return bad;
      if ('toRecipients' in asked) email.to = people(asked.toRecipients);
      if ('ccRecipients' in asked) email.cc = people(asked.ccRecipients);
      if ('bccRecipients' in asked) email.bcc = people(asked.bccRecipients);
      if (typeof asked.isRead === 'boolean') email.read = asked.isRead;
      const status = (asked.flag as { flagStatus?: unknown } | undefined)?.flagStatus;
      if (status !== undefined) {
        if (status !== 'flagged' && status !== 'complete' && status !== 'notFlagged') return bad;
        email.flag = status;
      }
      email.changeKey = changeKey();
      return message(email);
    }
    if (method === 'DELETE' && !how) {
      // As Exchange: a deleted email goes to Deleted Items.
      Object.assign(email, { folder: this.folderOf(mailbox, 'deleteditems').id, draft: false, changeKey: changeKey() });
      this.asked.deletes++;
      return { status: 204, body: undefined };
    }
    if (method !== 'POST' || !how) return bad;
    if (how === 'move') {
      const folder = mailbox.folders.find((one) => one.id === asked.destinationId || one.wellKnown === asked.destinationId);
      if (!folder) return notFound;
      Object.assign(email, { folder: folder.id, changeKey: changeKey() });
      return message(email, 201);
    }
    if (how === 'send') {
      if (!email.draft && email.folder !== this.folderOf(mailbox, 'drafts').id) return { status: 400, body: { error: { code: 'ErrorInvalidOperation' } } };
      const refusal = this.sendRefusals.get(account.oid);
      if (refusal) return { status: 403, body: { error: { code: refusal } } };
      this.asked.sends++;
      this.sent(account, email);
      const lost = this.loseSendAnswer;
      this.loseSendAnswer = false;
      return { status: 202, body: undefined, lost };
    }
    // A reply or forward: Exchange takes the comment as HTML, and quotes the thread below it.
    if (typeof asked.comment !== 'string') return bad;
    const quoted =
      `<hr><div><b>From:</b> ${escaped(email.from.name)} &lt;${escaped(email.from.address)}&gt;<br><b>Sent:</b> ${email.at.toUTCString()}<br><b>Subject:</b> ${escaped(email.subject)}</div>` +
      email.html;
    const forward = how === 'createForward';
    const all = how === 'createReplyAll';
    const draft = newDraft({
      from: me,
      to: forward ? people(asked.toRecipients) : [email.from, ...(all ? (email.to ?? []) : [])].filter(notMe),
      cc: all ? (email.cc ?? []).filter(notMe) : [],
      subject: `${forward ? 'FW' : 'RE'}: ${email.subject}`,
      html: `${asked.comment}${quoted}`,
      at: new Date(),
      conversation: email.conversation,
      attachments: forward ? email.attachments : undefined,
    });
    return message(draft, 201);
  }

  /**
   * The Search API, for events only, in work and school accounts: what matches every word in an
   * event's subject, place, organizer or text, newest first, each series once, by ordinary id.
   */
  private searchEvents(account: Account, text: string): { status: number; body: unknown } {
    const bad = { status: 400, body: { error: { code: 'BadRequest' } } };
    let asked: { requests?: { entityTypes?: unknown; query?: { queryString?: unknown }; from?: unknown; size?: unknown }[] };
    try {
      asked = JSON.parse(text);
    } catch {
      return bad;
    }
    const [request] = asked.requests ?? [];
    if (asked.requests?.length !== 1 || JSON.stringify(request.entityTypes) !== '["event"]' || typeof request.query?.queryString !== 'string') return bad;
    // As Graph: the Search API doesn't search a personal account's calendar.
    if (account.tenant === personalAccounts) return bad;
    this.asked.eventSearches++;
    this.lastSearch = request.query.queryString;
    const terms = request.query.queryString.toLowerCase().split(/\s+/).filter(Boolean);
    const size = typeof request.size === 'number' ? request.size : 25;
    const hits = this.calendarOf(account)
      .filter((event) => {
        const words = `${event.subject} ${event.where ?? ''} ${event.organizer.name} ${event.organizer.address} ${textOf(event.html ?? '')}`.toLowerCase();
        return terms.every((term) => words.includes(term));
      })
      .sort((a, b) => b.start.getTime() - a.start.getTime())
      .slice(0, size)
      .map((event, rank) => ({ hitId: ordinaryEventId(event.id), rank: rank + 1, summary: event.subject, resource: { '@odata.type': '#microsoft.graph.event', subject: event.subject } }));
    return { status: 200, body: { value: [{ searchTerms: terms, hitsContainers: [{ hits, total: hits.length, moreResultsAvailable: false }] }] } };
  }

  /** An event as Graph gives it, with only the fields selected, if any, and its text as asked for. */
  private eventFields(account: Account, event: KeptEvent & { series?: string }, { id = event.id, select = [], prefer = '' }: { id?: string; select?: string[]; prefer?: string }): Record<string, unknown> {
    const content = (html: string) => (/outlook\.body-content-type="text"/.test(prefer) ? { contentType: 'text', content: textOf(html) } : { contentType: 'html', content: html });
    const organizes = event.organizer.address === account.address;
    const all: Record<string, unknown> = {
      id,
      subject: event.subject,
      ...(() => {
        const { start, end } = timesOf(event);
        if (event.badTime === 'not a time') return { start: { dateTime: 'soon', timeZone: 'UTC' }, end: { dateTime: 'later', timeZone: 'UTC' } };
        if (event.badTime === 'another zone') return { start: { ...graphDateTime(start), timeZone: 'Pacific Standard Time' }, end: { ...graphDateTime(end), timeZone: 'Pacific Standard Time' } };
        return { start: graphDateTime(start), end: graphDateTime(end) };
      })(),
      isAllDay: event.allDay === true,
      originalStartTimeZone: event.zone ?? 'W. Europe Standard Time',
      location: { displayName: event.where ?? '' },
      organizer: { emailAddress: event.organizer },
      isOrganizer: organizes,
      attendees: (event.attendees ?? []).map(({ answer, optional, room, ...emailAddress }) => ({ type: room ? 'resource' : optional ? 'optional' : 'required', status: { response: answer ?? 'none', time: '0001-01-01T00:00:00Z' }, emailAddress })),
      responseStatus: { response: event.answer ?? (organizes ? 'organizer' : 'notResponded'), time: '0001-01-01T00:00:00Z' },
      sensitivity: event.private ? 'private' : 'normal',
      showAs: event.showAs ?? 'busy',
      isOnlineMeeting: event.teams === true,
      onlineMeetingProvider: event.teams ? 'teamsForBusiness' : 'unknown',
      onlineMeeting: event.teams ? { joinUrl: `https://teams.microsoft.com/l/meetup-join/${event.id.slice(-12)}` } : null,
      bodyPreview: textOf(event.html ?? '').slice(0, 255),
      body: content(event.html ?? ''),
      isCancelled: event.cancelled === true,
      type: event.series ? 'occurrence' : event.weekly || event.daily ? 'seriesMaster' : 'singleInstance',
      ...(event.series && { seriesMasterId: event.series }),
      webLink: `https://outlook.office365.com/calendar/item/${encodeURIComponent(id)}`,
      ...(event.transactionId && { transactionId: event.transactionId }),
    };
    return Object.fromEntries(Object.entries(all).filter(([name]) => select.length === 0 || name === 'id' || select.includes(name)));
  }

  /** Something about a meeting reaches someone: once, as what it is, with its subject and the text that goes with it, and in their calendar when they're an account here. */
  private tell(from: Account, to: string, meeting: MeetingMessage, event: KeptEvent, text = event.html ?? '') {
    const address = to.toLowerCase();
    const prefix = { invitation: '', update: 'Updated: ', cancellation: 'Canceled: ', accepted: 'Accepted: ', tentative: 'Tentative: ', declined: 'Declined: ' }[meeting];
    const delivered: Delivered = { from: { name: from.name, address: from.address }, to: [{ address: to }], cc: [], subject: `${prefix}${event.subject}`, html: text, attachments: [], meeting };
    this.deliveries.set(address, [...(this.deliveries.get(address) ?? []), delivered]);
    const them = this.addresses.get(address);
    if (!them) return;
    const theirs = this.calendarOf(them);
    const copy = theirs.find((one) => one.meeting === (event.meeting ?? event.id) || one.id === event.meeting);
    if (meeting === 'invitation' && !copy) this.schedule(them, { ...event, meeting: event.id, answer: undefined, transactionId: undefined } as CalendarEntry & { meeting: string });
    else if (meeting === 'update' && copy) Object.assign(copy, { subject: event.subject, start: event.start, end: event.end, allDay: event.allDay, zone: event.zone, where: event.where, attendees: event.attendees, teams: event.teams, html: event.html });
    else if (meeting === 'cancellation' && copy) theirs.splice(theirs.indexOf(copy), 1);
    else if (['accepted', 'tentative', 'declined'].includes(meeting) && copy) {
      const attendee = copy.attendees?.find((one) => one.address.toLowerCase() === from.address.toLowerCase());
      if (attendee) attendee.answer = { accepted: 'accepted', tentative: 'tentativelyAccepted', declined: 'declined' }[meeting as 'accepted'] as 'accepted';
    }
  }

  /**
   * A change to the account's calendar, as Graph takes it: an event made, once for each transactionId,
   * changed, deleted, or cancelled by its organizer, or an invitation answered. Each tells whoever it
   * reaches. Only single events: a change to an occurrence is refused here.
   */
  private writeCalendar(account: Account, method: string, url: URL, text: string, prefer: string): { status: number; body: unknown; lost?: boolean } {
    const bad = (code = 'ErrorInvalidRequest') => ({ status: 400, body: { error: { code } } });
    const notFound = { status: 404, body: { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } } };
    let asked: Record<string, unknown> = {};
    if (text) {
      try {
        asked = JSON.parse(text);
      } catch {
        return bad();
      }
    }
    const calendar = this.calendarOf(account);
    const me = { name: account.name, address: account.address };
    const done = <T extends { status: number; body: unknown }>(answer: T) => {
      this.asked.eventChanges++;
      const lost = this.loseSendAnswer;
      this.loseSendAnswer = false;
      return { ...answer, lost };
    };
    const fields = (event: KeptEvent) => this.eventFields(account, event, { prefer });
    const invitedOf = (value: unknown) =>
      (Array.isArray(value) ? value : []).map((one) => {
        const { emailAddress, type } = one as { emailAddress?: { name?: string; address?: string }; type?: string };
        return { name: emailAddress?.name ?? emailAddress?.address ?? '', address: emailAddress?.address ?? '', ...(type === 'optional' && { optional: true }), ...(type === 'resource' && { room: true }) };
      });
    /** What the body says of an event, onto it, or why Graph refuses it. */
    const apply = (event: Partial<KeptEvent>): string | undefined => {
      if ('subject' in asked) event.subject = String(asked.subject);
      if ('start' in asked || 'end' in asked) {
        const [start, end] = [momentOf(asked.start), momentOf(asked.end)];
        if (!start || !end) return 'TimeZoneNotSupportedException';
        const allDay = asked.isAllDay === true;
        const zone = String((asked.start as { timeZone: string }).timeZone);
        // An all-day event is kept by its days, as tests give them, from midnight in UTC.
        const dayOf = (value: unknown) => new Date(`${String((value as { dateTime: string }).dateTime).slice(0, 10)}T00:00:00Z`);
        Object.assign(event, allDay ? { start: dayOf(asked.start), end: dayOf(asked.end), allDay, zone } : { start, end, allDay, zone });
      }
      if ('location' in asked) event.where = String((asked.location as { displayName?: string }).displayName ?? '');
      if ('body' in asked) {
        const body = asked.body as { contentType?: string; content?: string };
        event.html = body.contentType?.toLowerCase() === 'text' ? `<p>${String(body.content).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>` : String(body.content);
      }
      if ('isOnlineMeeting' in asked) {
        if (asked.isOnlineMeeting === true && account.tenant === personalAccounts) return 'ErrorOnlineMeetingNotSupported';
        event.teams = asked.isOnlineMeeting === true;
      }
      if ('attendees' in asked) event.attendees = invitedOf(asked.attendees);
      if ('showAs' in asked) event.showAs = String(asked.showAs);
      return undefined;
    };

    if (method === 'POST' && url.pathname === '/v1.0/me/events') {
      // As Graph: one event for each transactionId, however often it's asked for.
      const made = typeof asked.transactionId === 'string' && calendar.find((event) => event.transactionId === asked.transactionId);
      if (made) return done({ status: 201, body: fields(made) });
      if (typeof asked.subject !== 'string' || !asked.start || !asked.end) return bad();
      const event: KeptEvent = { id: this.idFor(`AAkALgAAAAAAHYQDEapmEc2byACqAC-EvE0A${randomBytes(24).toString('base64url')}`), subject: '', start: new Date(), end: new Date(), organizer: me, ...(typeof asked.transactionId === 'string' && { transactionId: asked.transactionId }) };
      const refused = apply(event);
      if (refused) return bad(refused);
      calendar.push(event);
      for (const attendee of event.attendees ?? []) this.tell(account, attendee.address, 'invitation', event);
      return done({ status: 201, body: fields(event) });
    }
    const acting = /^\/v1\.0\/me\/events\/([^/]+)(?:\/(cancel|accept|tentativelyAccept|decline))?$/.exec(url.pathname);
    if (!acting) return { status: 404, body: {} };
    const event = calendar.find((one) => one.id === decodeURIComponent(acting[1]));
    if (!event) return notFound;
    const organizes = event.organizer.address.toLowerCase() === account.address.toLowerCase();
    const how = acting[2];
    if (method === 'PATCH' && !how) {
      const before = [...(event.attendees ?? [])];
      const refused = apply(event);
      if (refused) return bad(refused);
      if (organizes) {
        for (const attendee of event.attendees ?? []) this.tell(account, attendee.address, 'update', event);
        for (const gone of before.filter((one) => !(event.attendees ?? []).some((now) => now.address === one.address))) this.tell(account, gone.address, 'cancellation', event);
      }
      return done({ status: 200, body: fields(event) });
    }
    if (method === 'DELETE' && !how) {
      calendar.splice(calendar.indexOf(event), 1);
      this.deletedEvents.push(event);
      // As Graph: deleting a meeting its organizer has tells those invited.
      if (organizes) for (const attendee of event.attendees ?? []) this.tell(account, attendee.address, 'cancellation', event);
      return done({ status: 204, body: undefined });
    }
    if (method !== 'POST' || !how) return bad();
    const comment = typeof asked.comment === 'string' ? asked.comment : '';
    if (how === 'cancel') {
      if (!organizes) return bad('ErrorAccessDenied');
      if (!event.attendees?.length) return bad();
      calendar.splice(calendar.indexOf(event), 1);
      this.deletedEvents.push(event);
      for (const attendee of event.attendees) this.tell(account, attendee.address, 'cancellation', event, comment);
      return done({ status: 202, body: undefined });
    }
    if (organizes) return bad();
    const answer = ({ accept: 'accepted', tentativelyAccept: 'tentativelyAccepted', decline: 'declined' } as const)[how as 'accept'];
    event.answer = answer;
    if (asked.sendResponse !== false) this.tell(account, event.organizer.address, ({ accept: 'accepted', tentativelyAccept: 'tentative', decline: 'declined' } as const)[how as 'accept'], event, comment);
    return done({ status: 202, body: undefined });
  }

  /**
   * Free and busy times, as Graph gives them to an account in an organization, in UTC: for each
   * address, its owner's events from one moment until another, with their subjects and where, if it's
   * an account here in the same organization, and otherwise an error. A personal account gets none.
   */
  private freeBusy(account: Account, text: string): { status: number; body: unknown } {
    const bad = { status: 400, body: { error: { code: 'ErrorInvalidRequest' } } };
    let asked: { schedules?: unknown; startTime?: { dateTime?: string; timeZone?: string }; endTime?: { dateTime?: string; timeZone?: string } };
    try {
      asked = JSON.parse(text);
    } catch {
      return bad;
    }
    if (account.tenant === personalAccounts) return { status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Not supported for personal accounts.' } } };
    const [from, until] = [momentOf(asked.startTime), momentOf(asked.endTime)];
    if (!Array.isArray(asked.schedules) || asked.schedules.length < 1 || asked.schedules.length > 20 || !from || !until) return bad;
    this.asked.schedules++;
    return {
      status: 200,
      body: {
        value: asked.schedules.map((address: string) => {
          const them = this.addresses.get(String(address).toLowerCase());
          if (!them || them.tenant !== account.tenant) return { scheduleId: address, availabilityView: '', scheduleItems: [], error: { message: 'The user could not be found.', responseCode: 'ErrorMailRecipientNotFound' } };
          const items = this.expanded(them)
            .filter((event) => timesOf(event).end > from && timesOf(event).start < until && event.answer !== 'declined')
            .map((event) => ({
              isPrivate: event.private === true,
              status: event.showAs ?? (event.answer === 'tentativelyAccepted' ? 'tentative' : 'busy'),
              subject: event.subject,
              location: event.where ?? '',
              // An event whose times Graph gives badly here gives them badly in free and busy times too.
              start: event.badTime === 'not a time' ? { dateTime: 'soon', timeZone: 'UTC' } : { ...graphDateTime(timesOf(event).start), ...(event.badTime === 'another zone' && { timeZone: 'Pacific Standard Time' }) },
              end: event.badTime === 'not a time' ? { dateTime: 'later', timeZone: 'UTC' } : { ...graphDateTime(timesOf(event).end), ...(event.badTime === 'another zone' && { timeZone: 'Pacific Standard Time' }) },
            }));
          return { scheduleId: address, availabilityView: '', scheduleItems: items, workingHours: { daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'], startTime: '08:00:00.0000000', endTime: '17:00:00.0000000', timeZone: { name: 'W. Europe Standard Time' } } };
        }),
      },
    };
  }

  /** The calendar as Homing reads it: one event by its id, and the calendar view between two moments. */
  private calendar(account: Account, url: URL, prefer: string): { status: number; body: unknown } {
    const select = (url.searchParams.get('$select') ?? '').split(',').filter(Boolean);
    const fields = (event: KeptEvent & { series?: string }, id = event.id) => this.eventFields(account, event, { id, select, prefer });
    const one = /^\/v1\.0\/me\/events\/([^/]+)$/.exec(url.pathname);
    if (one) {
      this.asked.eventReads++;
      const id = decodeURIComponent(one[1]);
      const event = [...this.calendarOf(account), ...this.expanded(account)].find((candidate) => candidate.id === id || ordinaryEventId(candidate.id) === id);
      return event ? { status: 200, body: fields(event, id) } : { status: 404, body: { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } } };
    }
    if (url.pathname !== '/v1.0/me/calendarView') return { status: 404, body: {} };
    const [from, until] = [Date.parse(url.searchParams.get('startDateTime') ?? ''), Date.parse(url.searchParams.get('endDateTime') ?? '')];
    const top = Number(url.searchParams.get('$top') ?? 10);
    // As Graph: a calendar view needs both ends, and a page holds 1 to 1,000.
    if (Number.isNaN(from) || Number.isNaN(until) || !Number.isInteger(top) || top < 1 || top > 1000) return { status: 400, body: { error: { code: 'ErrorInvalidParameter' } } };
    this.asked.calendarViews++;
    const within = this.expanded(account)
      .filter((event) => timesOf(event).end.getTime() > from && timesOf(event).start.getTime() < until)
      .sort((a, b) => timesOf(a).start.getTime() - timesOf(b).start.getTime() || a.id.localeCompare(b.id));
    const skip = Number(url.searchParams.get('$skip') ?? 0);
    const end = skip + Math.min(top, this.mailboxOf(account).pageCap ?? top);
    const next = new URL(url);
    next.searchParams.set('$skip', String(end));
    return { status: 200, body: { value: within.slice(skip, end).map((event) => fields(event)), ...(end < within.length && { '@odata.nextLink': next.toString() }) } };
  }

  private async token(url: URL, form: URLSearchParams): Promise<{ status: number; body: unknown }> {
    const refuse = (error: string, number: number) => ({ status: 400, body: { error, error_description: `AADSTS${number}: refused.`, error_codes: [number] } });
    // The app proves who it is with a fresh assertion signed by its certificate, for this endpoint.
    try {
      if (form.get('client_id') !== this.clientId) throw new Error('another app');
      if (form.get('client_assertion_type') !== 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer') throw new Error('no assertion');
      const assertion = form.get('client_assertion') ?? '';
      const header = decodeProtectedHeader(assertion);
      if (header['x5t#S256'] !== createHash('sha256').update(this.certificate.raw).digest('base64url')) throw new Error('another certificate');
      await jwtVerify(assertion, this.certificate.publicKey, { algorithms: ['PS256'], issuer: this.clientId, subject: this.clientId, audience: `${this.url}${url.pathname}`, maxTokenAge: '10m' });
      this.asked.assertions++;
    } catch {
      return { status: 401, body: { error: 'invalid_client', error_codes: [700027] } };
    }

    if (form.get('grant_type') === 'authorization_code') {
      this.asked.codes++;
      const code = this.codes.get(form.get('code') ?? '');
      if (!code || code.used) return refuse('invalid_grant', 54005);
      if (code.expiresAt < Date.now()) return refuse('invalid_grant', 70008);
      if (code.redirectUri !== form.get('redirect_uri')) return refuse('invalid_grant', 50011);
      const verifier = form.get('code_verifier') ?? '';
      if (createHash('sha256').update(verifier).digest('base64url') !== code.challenge) return refuse('invalid_grant', 501481);
      code.used = true;
      // As Microsoft once someone consented: everything the account allowed Homing, what this sign-in asked for and before.
      return { status: 200, body: await this.tokensFor(code.account, this.consented(code.account), code.idToken) };
    }
    if (form.get('grant_type') === 'refresh_token') {
      this.asked.refreshes++;
      this.lastRefresh = form.get('scope') ?? '';
      if (this.refreshDelay) await new Promise((resolve) => setTimeout(resolve, this.refreshDelay));
      const account = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (!account) return refuse('invalid_grant', 9002313);
      const refusal = this.refusals.get(account.oid);
      if (refusal) return { ...refuse(refusal.error, refusal.number), status: refusal.error === 'invalid_client' ? 401 : 400 };
      // Asking for a permission the account never allowed is refused as missing consent.
      const asked = this.lastRefresh.split(' ').filter(Boolean);
      if (asked.some((scope) => !signingIn.has(scope) && !this.consented(account).includes(scope))) return refuse('invalid_grant', 65001);
      return { status: 200, body: await this.tokensFor(account, asked) };
    }
    return refuse('unsupported_grant_type', 70003);
  }

  private async tokensFor(account: Account, scopes: string[], claims?: IdTokenClaims) {
    const access = `access-${randomBytes(24).toString('base64url')}`;
    const refresh = `refresh-${randomBytes(24).toString('base64url')}`;
    this.accessTokens.set(access, { account, expiresAt: Date.now() + 3600_000, scopes: new Set(scopes) });
    this.refreshTokens.set(refresh, account);
    this.issued.push(access, refresh);
    const { nonce, audience, issuer, tid, oid } = claims ?? { audience: this.clientId, issuer: `${this.url}/${account.tenant}/v2.0`, tid: account.tenant, oid: account.oid };
    const idToken = await new SignJWT({ tid, oid, preferred_username: account.address, name: account.name, ...(nonce && { nonce }) })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(this.signing.privateKey);
    // Microsoft names Graph's permissions without Graph's address, and leaves offline_access out.
    const granted = scopes.filter((name) => name !== 'offline_access').join(' ');
    return { token_type: 'Bearer', scope: granted, expires_in: 3599, access_token: access, refresh_token: refresh, id_token: idToken };
  }
}
