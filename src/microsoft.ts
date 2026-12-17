// Microsoft 365, the first system Homing connects to (spec §7), as a
// connector (connectors.ts). A person signs in on Microsoft's own page and
// allows Homing to read their mail; Homing then reads it as them, with
// delegated permissions only. Letting Homing act for them asks once more, on
// the same page, and brings their calendar. This is the sign-in itself, over
// plain HTTPS: OAuth 2.0's authorization code flow with PKCE and OpenID
// Connect, Homing proving it is its app registration with a certificate, or a
// client secret where a self-hoster has no certificate. Then two calls to
// Microsoft Graph confirm what was connected. Later, Graph searches and reads
// the person's mail and calendar, says what waits in their inbox and calendar,
// and fetches an attachment for Homing to keep, when they ask for it. What's
// about email in general is in mail.ts, and about calendars in calendar.ts.

import { createHash, createPrivateKey, randomUUID, X509Certificate, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeJwt, SignJWT } from 'jose';
import {
  calendar, daysIn, eventFound, eventItem, fingerprintOf, hasChange, shownOf, startPassed, waitingDays, waitsOf,
  type Agenda, type Answer, type CalendarEvent, type EventChange, type OutgoingEvent, type Schedule, type ShowAs, type ShownEvent, type Window,
} from './calendar.ts';
import type { Access, Action, Attached, Connector, Grant, Listed, NeverRead, Nowhere, Party, Sends, Sent, Standing, Taken, Tokens } from './connectors.ts';
import { emailFound, emailItem, htmlOfText, imageTypeOf, mailbox, mailOfText, namesFolders, signatureHtmlLength, signatureImages, signatureLength, withheld, type Attachment, type Compose, type Composed, type Destination, type Draft, type Marks, type OutgoingMail, type Quoting, type SignatureImage, type SignatureSuggested, type Where } from './mail.ts';
import { sharedEnding, signatureOfHtml } from './signature-html.ts';
import { hides, oneLine, quoted, withoutHidden } from './places.ts';
import { isZone, offsetIn, wallTime } from './times.ts';

/** How this Homing signs people in with Microsoft: its app registration in Microsoft Entra ID. */
export interface MicrosoftSettings {
  /** The app's (client) id. */
  clientId: string;
  /** Which accounts may connect: common, organizations, consumers, or one directory's id or domain. */
  tenant: string;
  /** How Homing proves it is the app: a certificate's private key and thumbprint, or a client secret. */
  credential: { key: KeyObject; thumbprint: string } | { secret: string };
  /** Where Microsoft signs people in, and Microsoft Graph. Tests point them at a stand-in. */
  login: string;
  graph: string;
}

/**
 * What connecting asks for: signing in, staying signed in, the person's basic profile, and reading
 * their mail. Nothing more until the person lets Homing act for them.
 */
export const scopes = ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Mail.Read'];

/**
 * What letting Homing act for them asks for, together, on Microsoft's page: organizing mail and
 * writing drafts, sending what they approve, and reading and changing their calendar.
 */
export const acting = ['Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite'];

/** What writing an email and sending it once its owner approves needs. */
const composing = ['Mail.ReadWrite', 'Mail.Send'];

/** The directory of every personal Microsoft account, such as an Outlook.com one. */
const personalAccounts = '9188040d-6c67-4c5b-b112-36a304b66dad';

/** Where Microsoft sends the person back to, the same on every Homing. */
export const callbackPath = '/connections/microsoft/callback';

/**
 * This Homing's Microsoft settings, from MICROSOFT_CLIENT_ID, MICROSOFT_TENANT, and
 * MICROSOFT_CERTIFICATE or MICROSOFT_CLIENT_SECRET. Undefined when Microsoft isn't set up;
 * a setting that can't be used stops Homing from starting, saying which.
 */
export function microsoftFromEnvironment(env: Record<string, string | undefined> = process.env): MicrosoftSettings | undefined {
  const clientId = env.MICROSOFT_CLIENT_ID?.trim();
  if (!clientId) return undefined;
  const tenant = env.MICROSOFT_TENANT?.trim() || 'common';
  if (!/^[\w.-]+$/.test(tenant)) {
    throw new Error('MICROSOFT_TENANT must be common, organizations, consumers, or a directory’s id or domain. See docs/deployment.md.');
  }
  const certificate = env.MICROSOFT_CERTIFICATE?.trim();
  const secret = env.MICROSOFT_CLIENT_SECRET?.trim();
  if (!certificate && !secret) {
    throw new Error('MICROSOFT_CLIENT_ID is set, so Homing needs MICROSOFT_CERTIFICATE, or MICROSOFT_CLIENT_SECRET, to sign in to Microsoft. See docs/deployment.md.');
  }
  return {
    clientId,
    tenant,
    credential: certificate ? certificateCredential(certificate) : { secret: secret! },
    login: 'https://login.microsoftonline.com',
    graph: 'https://graph.microsoft.com',
  };
}

/**
 * A certificate's private key and SHA-256 thumbprint, from one PEM with both, given as the PEM
 * itself or as the path to its file. The key is RSA, as Microsoft asks.
 */
export function certificateCredential(value: string): { key: KeyObject; thumbprint: string } {
  let pem = value;
  if (!value.includes('-----BEGIN')) {
    try {
      pem = readFileSync(value, 'utf8');
    } catch {
      throw new Error('MICROSOFT_CERTIFICATE is neither a PEM nor a file Homing can read. See docs/deployment.md.');
    }
  }
  // A PEM in one line of .env, with \n for its line breaks.
  pem = pem.replaceAll('\\n', '\n');
  const keyBlock = /-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA )?PRIVATE KEY-----/.exec(pem)?.[0];
  const certificateBlock = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)?.[0];
  if (!keyBlock || !certificateBlock) {
    throw new Error('MICROSOFT_CERTIFICATE needs both the private key, unencrypted, and the certificate, in one PEM. See docs/deployment.md.');
  }
  let key: KeyObject;
  let certificate: X509Certificate;
  try {
    key = createPrivateKey(keyBlock);
    certificate = new X509Certificate(certificateBlock);
  } catch {
    throw new Error('MICROSOFT_CERTIFICATE has a private key or certificate Homing can’t read. See docs/deployment.md.');
  }
  if (key.asymmetricKeyType !== 'rsa' || !certificate.checkPrivateKey(key)) {
    throw new Error('MICROSOFT_CERTIFICATE’s private key must be RSA, and the certificate’s. See docs/deployment.md.');
  }
  if (new Date(certificate.validTo).getTime() < Date.now() + 30 * 24 * 60 * 60 * 1000) {
    console.warn(`Microsoft: the certificate in MICROSOFT_CERTIFICATE expires on ${certificate.validTo}. Upload a new one to the app registration, and set it here.`);
  }
  return { key, thumbprint: createHash('sha256').update(certificate.raw).digest('base64url') };
}

/** Microsoft refused, with its error code, such as invalid_grant. Never with a token in it. */
export class MicrosoftRefused extends Error {
  override name = 'MicrosoftRefused';
  readonly code: string;
  /** Microsoft's own number for the reason, such as AADSTS70008, when it gave one. */
  readonly detail?: string;
  constructor(code: string, detail?: string) {
    // Only what Microsoft's codes are made of, so nothing it sent can shape a log line.
    const plain = (text: string) => text.replace(/[^\w.-]/g, '').slice(0, 60);
    super(`Microsoft refused: ${plain(code)}${detail ? ` (${plain(detail)})` : ''}`);
    this.code = plain(code);
    this.detail = detail && plain(detail);
  }

  /**
   * Whether it concerns this account, so it needs its owner to sign in again: their consent was
   * withdrawn or the sign-in expired, or their organization doesn't let Homing in any more,
   * having deleted Homing (AADSTS700016) or turned it off (AADSTS7000112).
   */
  get signInAgain(): boolean {
    if (['invalid_grant', 'interaction_required', 'consent_required', 'login_required', 'unauthorized_client'].includes(this.code)) return true;
    return this.code === 'invalid_client' && (this.detail === 'AADSTS700016' || this.detail === 'AADSTS7000112');
  }

  /** Whether Homing's own settings are wrong, such as a certificate or secret Microsoft doesn't know, which no one person can fix. */
  get homingItself(): boolean {
    return this.code === 'invalid_client' && !this.signInAgain;
  }
}

/** Microsoft didn't answer, or not in time. Trying again later may work. */
export class MicrosoftUnreachable extends Error {
  override name = 'MicrosoftUnreachable';
  /** How many seconds Microsoft asked Homing to wait, when it was asked too often or was busy and said so. */
  readonly retryAfter?: number;
  constructor(what: string, retryAfter?: number) {
    super(`Microsoft didn’t answer ${what}.`);
    this.retryAfter = retryAfter;
  }
}

/**
 * Microsoft 365 as a connector: the account's own mailbox, wherever the connection is used, and,
 * once this Homing is set up for it, the sign-in and Graph. Its account is the directory (tenant) and the
 * object id there.
 */
export function microsoftConnector(settings?: MicrosoftSettings): Connector {
  const set = (): MicrosoftSettings => {
    if (!settings) throw new Error('Microsoft 365 isn’t set up on this Homing.');
    return settings;
  };
  // What Homing remembers of mailboxes' folders, and, once, that it couldn't place an email in them.
  const memory = new Map<string, Known>();
  let said = false;
  const unplaced = () => {
    if (!said) console.warn('microsoft: an email’s folder didn’t match its mailbox’s folders, so Homing withholds it. If this keeps happening, Graph’s ids for emails’ folders may not be its folders’ own. Said once.');
    said = true;
  };
  // And, once, that Graph didn't translate the ids of what a search found, saying how without ids or anything a person wrote.
  let told = false;
  const untranslated = (how: string) => {
    if (!told) console.warn(`microsoft: Graph didn’t translate the ids of emails or events a search found into immutable ones (${how}), so Homing left those out. Said once.`);
    told = true;
  };
  // And, once for a list and once for a search, that Graph refused Outlook's last-verb mark beside it, with Graph's code and nothing else.
  const refusedBeside = new Set<Beside>();
  const unmarked = (beside: Beside, code: string) => {
    if (!refusedBeside.has(beside)) console.warn(`microsoft: Graph refused Outlook’s mark for replied to and forwarded beside ${beside === 'list' ? 'a list of a folder’s emails' : 'a search in a folder'} (${code}), so Homing lists them without it. Said once.`);
    refusedBeside.add(beside);
  };
  const boxOf = (access: Access) => mailboxOf(set(), access, memory, { unplaced, untranslated, unmarked });
  const calendarOf = async (access: Access): Promise<Calendar> => ({ ...(await asking(set(), access)), never: access.neverRead ?? [], untranslated, acted: access.acted });
  return {
    id: 'microsoft',
    name: 'Microsoft 365',
    vendor: 'Microsoft',
    ready: settings !== undefined,
    settings: 'Check MICROSOFT_CLIENT_ID, MICROSOFT_TENANT, and MICROSOFT_CERTIFICATE or MICROSOFT_CLIENT_SECRET, and the app registration. See docs/deployment.md.',
    ids: graphIds,
    abilities: {
      'read mail': ['Mail.Read'],
      'organize mail and write drafts': ['Mail.ReadWrite'],
      'send mail and invitations you approve': ['Mail.Send'],
      'read and change your calendar': ['Calendars.ReadWrite'],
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
        if (!address) throw new MicrosoftRefused('no_address');
        return { address, name: account.name };
      },
      // The account's mailbox, and its calendar once the person let Homing act for them, which is what reaches it.
      own: ({ account, scopes }) => [{ kind: 'mailbox', resource: account }, ...(scopes.includes('Calendars.ReadWrite') ? [{ kind: 'calendar', resource: account }] : [])],
      refresh: (kept, granted) => refresh(set(), kept, granted),
      notice: (error) => {
        if (!(error instanceof MicrosoftRefused)) return undefined;
        // A code used before, or one that expired, as when the page is opened again.
        if (error.code === 'invalid_grant') return 'expired';
        if (error.code === 'no_mailbox') return 'no-mailbox';
        return undefined;
      },
    },
    kinds: {
      mailbox: {
        // An immutable id lasts while an email moves between folders, though not to an archive mailbox.
        words: { ...mailbox, lost: 'or it moved to an archive' },
        search: async (access, words, limit) => ({ found: (await searchMail(await boxOf(access), words, limit)).map(emailFound) }),
        read: async (access, id, { related }) => {
          const read = await readMail(await boxOf(access), id, { thread: related });
          return read === 'withheld' ? read : read && emailItem(read.mail, read.thread, read.moreInThread, read.standing);
        },
        file: async (access, id, name, most) => attachedFile(await boxOf(access), id, name, most),
        signature: async (access) => ownSignature(await boxOf(access)),
        neverRead: { takes: ['sender', 'folder'], standard },
        inOrder: {
          parts: partsSaid,
          list: async (access, window) => listMail(await boxOf(access), window),
          search: async (access, words, options) => searchInOrder(await boxOf(access), words, options),
          standing: async (access, conversations) => standings(await boxOf(access), conversations),
        },
        // What waits in it: its inbox, listed by where, newest first, a page of one more than it lists, which says whether there's more.
        waiting: async (access, { now, most, asking }) => {
          const from = new Date(0);
          const inbox = await listMail(await boxOf(access), { from, until: new Date(Math.ceil(now.getTime() / 1000) * 1000), most, asking, newest: true, where: 'inbox', page: most + 1, waiting: true });
          if ('nowhere' in inbox) return [];
          return [{ what: { one: 'email in its inbox', many: 'emails in its inbox' }, listed: inbox.listed.slice(0, most), more: inbox.through > from || inbox.listed.length > most, rest: { in: 'inbox' } }];
        },
        waitsIn: ['inbox'],
        // Writing drafts and organizing mail, at once, and sending what its owner approves.
        actions: {
          send: { needs: composing, run: async (access, input) => compose(await boxOf(access), input) } satisfies Action<Compose, Composed | 'withheld' | undefined>,
          reply: { needs: composing, run: async (access, input) => compose(await boxOf(access), input) } satisfies Action<Compose, Composed | 'withheld' | undefined>,
          forward: { needs: composing, run: async (access, input) => compose(await boxOf(access), input) } satisfies Action<Compose, Composed | 'withheld' | undefined>,
          move: { needs: ['Mail.ReadWrite'], run: async (access, input) => moveMail(await boxOf(access), input) } satisfies Action<{ email: string; to: Destination }, unknown>,
          // What a move takes along, found before anything moves; each of them is then moved on its own.
          thread: { needs: ['Mail.ReadWrite'], run: async (access, email) => restOfThread(await boxOf(access), email) } satisfies Action<string, unknown>,
          mark: { needs: ['Mail.ReadWrite'], run: async (access, input) => markMail(await boxOf(access), input) } satisfies Action<{ email: string } & Marks, unknown>,
        },
        sends: {
          needs: composing,
          personal: (tenant) => tenant.toLowerCase() === personalAccounts,
          taken: async (access, mail) => takenOf(await checkDraft(await boxOf(access), mail.draft, mail.from), mail),
          send: async (access, mail) => {
            await (await asking(set(), access)).change('POST', `/v1.0/me/messages/${encodeURIComponent(mail.draft)}/send`);
            // The sent copy keeps the draft's immutable id.
            return { id: mail.draft, link: null };
          },
          went: async (access, mail) => {
            const now = await checkDraft(await boxOf(access), mail.draft, mail.from);
            if (!now) return undefined;
            if (!now.draft) return { id: mail.draft, link: null };
            // A draft still where drafts wait wasn't sent; one elsewhere, such as in the Outbox, may still go.
            return { waiting: now.folder === 'drafts' ? 'it was still in your Drafts an hour after you approved it, so Homing didn’t send it' : null };
          },
          refusal: sendRefusal,
          // Once it won't be sent: to Deleted Items, while it's a draft in Drafts as Homing wrote it, never one its owner changed, sent or is sending.
          // Graph can't make a move depend on that, so it's read once more after: one sent or changed meanwhile goes back where it was.
          // What it finds first is said as a look at one that waits says it, and one Graph doesn't have now is gone.
          discard: async (access, mail) => {
            const use = await boxOf(access);
            const before = await checkDraft(use, mail.draft, mail.from);
            const taken = takenOf(before, mail);
            if (taken) return taken === 'missing' ? 'gone' : taken;
            const move = (to: string) => use.change('POST', `/v1.0/me/messages/${encodeURIComponent(mail.draft)}/move`, { destinationId: to }).catch(gone);
            const moved = await move('deleteditems');
            const after = moved && (await checkDraft(use, mail.draft, mail.from));
            if (!moved || !after) return 'gone';
            if (!after.draft || after.shown !== mail.shown) {
              await move(after.draft ? 'drafts' : 'sentitems');
              return after.draft ? 'kept' : 'sent';
            }
            await access.acted(typeof moved.id === 'string' && graphIds.test(moved.id) ? moved.id : mail.draft, outlookLink(moved.webLink));
            return 'discarded';
          },
        } satisfies Sends<OutgoingMail>,
      },
      calendar: {
        words: calendar,
        needs: ['Calendars.ReadWrite'],
        // The Search API finds events only in work and school accounts.
        search: async (access, words, limit) => ({ found: (await searchEvents(await calendarOf(access), words, limit)).map(eventFound) }),
        searchesIn: (tenant) => tenant.toLowerCase() !== personalAccounts,
        // Someone never read in the account's mailbox is never read in its calendar either.
        withholdsAs: 'mailbox',
        read: async (access, id) => {
          const event = await readEvent(await calendarOf(access), id);
          return event && eventItem(event);
        },
        // Personal accounts too, since the calendar view isn't the Search API.
        agenda: async (access, window) => listEvents(await calendarOf(access), window),
        // What waits in it, from its agenda from now until 14 days on, as for any calendar.
        waiting: async (access, { now, today, dayEnds, most, asking }) =>
          waitsOf(await listEvents(await calendarOf(access), { from: now, until: new Date(now.getTime() + waitingDays * dayLength) }, asking), { now, today, dayEnds, most }),
        actions: {
          free: { needs: ['Calendars.ReadWrite'], run: async (access, asked) => freeBusy(await calendarOf(access), asked) } satisfies Action<{ people: string[] } & Window, Schedule[]>,
          // The event an action is about, as Homing shows it, and what it checks a change against.
          event: { needs: ['Calendars.ReadWrite'], run: async (access, id) => eventToActOn(await calendarOf(access), id) } satisfies Action<string, unknown>,
          // What only the person gets, done at once: their own event, a change to it, deleting it, or an answer only they decide.
          create: { needs: ['Calendars.ReadWrite'], run: async (access, held) => actAtOnce(await calendarOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
          update: { needs: ['Calendars.ReadWrite'], run: async (access, held) => actAtOnce(await calendarOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
          cancel: { needs: ['Calendars.ReadWrite'], run: async (access, held) => actAtOnce(await calendarOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
          respond: { needs: ['Calendars.ReadWrite'], run: async (access, held) => actAtOnce(await calendarOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
        },
        // What others get, once its owner approved it.
        sends: {
          needs: ['Calendars.ReadWrite'],
          // Free and busy times, and Teams links, are only for an organization's accounts.
          personal: (tenant) => tenant.toLowerCase() === personalAccounts,
          check: async (access, held, assistant) => checkEvent(await calendarOf(access), held, assistant),
          send: async (access, held) => sendEvent(await calendarOf(access), held),
          went: async (access, held) => wentEvent(await calendarOf(access), held),
          refusal: eventRefusal,
        } satisfies Sends<OutgoingEvent>,
      },
    },
    refused: (error) => {
      if (error instanceof MicrosoftUnreachable) return 'try later';
      if (!(error instanceof MicrosoftRefused)) return undefined;
      if (error.signInAgain) return 'sign in again';
      if (error.homingItself) return 'homing settings';
      // Graph refused a token before it expired, such as after the person withdrew their consent.
      if (error.detail === 'InvalidAuthenticationToken') return 'renew';
      // The account doesn't allow what was asked, such as a permission its owner withdrew.
      if (error.detail === 'ErrorAccessDenied') return 'not allowed';
      return 'refused';
    },
  };
}

/**
 * Microsoft's sign-in page, asking the person to allow Homing what it needs: what connecting asks
 * for, unless the attempt asks for more. The state ties the answer to this attempt, the PKCE
 * challenge to the code it brings back, and the nonce to the ID token.
 */
export function signInAddress(
  settings: MicrosoftSettings,
  input: { redirectUri: string; state: string; challenge: string; nonce: string; loginHint?: string; scopes?: string[] },
): URL {
  const url = new URL(`${settings.login}/${encodeURIComponent(settings.tenant)}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    response_type: 'code',
    redirect_uri: input.redirectUri,
    response_mode: 'query',
    scope: (input.scopes ?? scopes).join(' '),
    state: input.state,
    nonce: input.nonce,
    code_challenge: input.challenge,
    code_challenge_method: 'S256',
    // Someone with a work and a personal account picks which one to connect.
    prompt: 'select_account',
    ...(input.loginHint && { login_hint: input.loginHint }),
  }).toString();
  return url;
}

/**
 * The account behind a code Microsoft sent back, and its tokens. The ID token comes straight from
 * Microsoft's token endpoint over HTTPS, which vouches for who issued it (OpenID Connect Core
 * 3.1.3.7), and is checked for this app, this attempt's nonce, and its issuer. Microsoft refuses a
 * code used before, one that expired, or one without this attempt's PKCE verifier.
 */
export async function redeem(settings: MicrosoftSettings, input: { code: string; verifier: string; redirectUri: string; nonce: string; scopes?: string[] }): Promise<Grant> {
  const answer = await token(settings, {
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
    scope: (input.scopes ?? scopes).join(' '),
  });
  const tokens = tokensOf(answer);
  const claims = idTokenClaims(settings, answer.id_token, input.nonce);
  const granted = grantedScopes(answer.scope);
  // Homing asked for both; without them it would connect something it can't use.
  if (!granted.includes('User.Read') || !granted.includes('Mail.Read')) throw new MicrosoftRefused('scopes_not_granted');
  return { tenant: claims.tid, account: claims.oid, username: claims.username, scopes: granted, tokens };
}

/**
 * New tokens for an account, with the one Homing kept, for exactly the permissions Microsoft granted
 * it, and staying signed in: asking for one never granted would be refused as consent that's missing,
 * which isn't the account's sign-in failing. Microsoft gives a new refresh token each time.
 */
export async function refresh(settings: MicrosoftSettings, refreshToken: string, granted: string[]): Promise<Tokens> {
  const asked = granted.length ? ['offline_access', ...granted.filter((scope) => scope !== 'offline_access')] : scopes;
  const answer = await token(settings, { grant_type: 'refresh_token', refresh_token: refreshToken, scope: asked.join(' ') });
  return tokensOf(answer, refreshToken);
}

/**
 * Who the account is, as Microsoft Graph says, after checking that Homing can reach its mailbox.
 * It reads the mailbox's id, never anything in it.
 */
export async function whoIs(settings: MicrosoftSettings, access: string): Promise<{ address: string | null; name: string | null }> {
  const me = await graph(settings, access, '/v1.0/me?$select=id,displayName,mail,userPrincipalName');
  await graph(settings, access, '/v1.0/me/mailFolders/inbox?$select=id');
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return { address: text(me.mail) ?? text(me.userPrincipalName), name: text(me.displayName) };
}

/** An email in a mailbox, as a list of them shows it. Its id is its immutable id, which stays while it's in the mailbox. */
export interface MailSummary {
  id: string;
  conversation: string | null;
  subject: string | null;
  from: Party | null;
  /** When the mailbox received it, or sent it. */
  at: Date | null;
  /** Its first words, as Microsoft gives them. */
  preview: string;
  /** Sent by the mailbox's owner, kept in Sent Items, or their draft, where Homing asked. */
  own?: 'sent' | 'draft';
}

/** An email to read: who it's from and to, its text, and the names of its attachments. */
export interface Mail extends MailSummary {
  to: Party[];
  cc: Party[];
  /** Its text, never its HTML. */
  body: string;
  /** The part of its text that's its own, without what it quotes from earlier emails, as Exchange tells them apart. Null when it doesn't say. */
  unique: string | null;
  attachments: string[];
}

/** An email with its thread around it, oldest first, as far as Homing reads it, and where its conversation stands, where Homing could tell. */
export interface MailWithThread {
  mail: Mail;
  thread: MailSummary[];
  /** Whether the thread holds emails that arrived before what Homing read of it, and after. */
  moreInThread: { earlier: boolean; later: boolean };
  standing?: Standing;
}

/** Ids that stay the same when an email moves to another folder, so a reference to it keeps working. */
const immutableIds = 'IdType="ImmutableId"';
/** Graph's ids, immutable ones included, are URL-safe base64. */
const graphIds = /^[A-Za-z0-9_=-]{1,1024}$/;
const summaryFields = 'id,conversationId,subject,from,receivedDateTime,sentDateTime,bodyPreview';
/** What the never-read list goes by: where an email is, and who it's from and to. */
const placingFields = 'parentFolderId,isDraft,from,toRecipients,ccRecipients,bccRecipients';
/** What a thread lists of each email, never its text. The mailbox in order adds its first words. */
const lineFields = `id,conversationId,subject,receivedDateTime,sentDateTime,${placingFields}`;
/** How many emails of a thread on each side of the one read, itself among those before, and how many attachments of an email to a page, Homing reads. */
const listLength = 25;

/** The folders Outlook makes that the never-read list starts with, by their well-known names, and Outlook's English name for each. */
const standard: Record<string, string> = { junkemail: 'Junk Email', deleteditems: 'Deleted Items', drafts: 'Drafts', outbox: 'Outbox' };

/** The parts every mailbox has, which a list by where names, by their well-known names, and how Homing says each. */
const parts = { inbox: 'inbox', archive: 'archive', sent: 'sentitems' } as const;
const partsSaid: Record<keyof typeof parts, string> = { inbox: 'the inbox', archive: 'the archive', sent: 'the sent folder' };

/**
 * What a list by where asks of each email besides what a list selects: whether it's read and its
 * flag, which are ordinary properties, and, in the same request, Outlook's own mark for what its owner
 * last did with it, PidTagLastVerbExecuted, as an extended property, and what Homing calls each of its
 * values. Graph documents expanding an extended property for one email, not for a list of them, so
 * where it refuses that beside a list's filter or a search, the list goes on without it.
 */
const markFields = ',isRead,flag';
const lastVerb = `&$expand=${encodeURIComponent("singleValueExtendedProperties($filter=id eq 'Integer 0x1081')")}`;
const lastVerbs: Record<string, string> = { '102': 'replied to', '103': 'replied to', '104': 'forwarded' };

/** What Outlook's last-verb mark is asked for beside: a list of a folder's emails by when they arrived, or a search in a folder. */
type Beside = 'list' | 'search';

/**
 * How many requests one use of a mailbox makes to Graph at most, such as one stretch of it in
 * order, a search or reading an email, so each stays well under a minute; how many at once, as
 * Graph takes them for one mailbox; how many emails a page of the mailbox in order holds; and how
 * many pages one stretch asks for at most, so it ends well within its time limit however much of
 * the mail is never read. How long it asks for more is Homing's to say, by its time limit.
 */
export const mostRequests = 40;
const atOnce = 4;
const pageSize = 250;
export const pagesAtMost = 10;

/** One use of a mailbox has asked Graph as much as it may. */
class AskedEnough extends Error {}

/** One use of a place of the account's: Graph as its owner, within Homing's time limit, at most so many requests. */
interface Asking {
  get(path: string, prefer?: string[]): Promise<Record<string, unknown>>;
  /** Asks Graph something that changes nothing, such as translating ids or searching, with what to ask in a body. */
  post(path: string, body: unknown): Promise<Record<string, unknown>>;
  /** Changes something in the account's own place, at a path of its own, with immutable ids. */
  change(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<Record<string, unknown>>;
}

/** One use of the account's mailbox: what's never read there, where its emails are, and the folder of what its owner sent. */
interface Mailbox extends Asking {
  never: NeverRead;
  /** Where an email is, its own folder's name first, or undefined when Homing can't tell. */
  where(message: Record<string, unknown>): Promise<Where | undefined>;
  /** The id of the folder Outlook keeps what its owner sent in, Sent Items in any language, or null when it has none. */
  sent(): Promise<string | null>;
  /** The ids of the folders drafts wait in and go out from, Drafts and the Outbox; MicrosoftUnreachable when Graph doesn't give them. */
  draftFolders(): Promise<{ drafts: string; outbox: string }>;
  /** The ids of the folders Homing never moves an email into, those of them the mailbox has. */
  closed(): Promise<Set<string>>;
  /**
   * A folder by its well-known name or its id, with its name, or undefined when Graph doesn't have
   * it: read once, and remembered by its id while the mailbox's folders are, so placing an email in
   * it asks nothing more.
   */
  folder(name: string): Promise<{ id: string; name: string } | undefined>;
  /** Says, once, that Graph didn't translate ids a search found, and how. */
  untranslated(how: string): void;
  /** Says, once, that an email's folder didn't match the mailbox's folders. */
  unplaced(): void;
  /**
   * What Graph refused Outlook's last-verb mark beside, while the mailbox's folders are remembered,
   * and how to say, once, that it did, with Graph's code.
   */
  unmarked: { beside: Set<Beside>; say(beside: Beside, code: string): void };
  /** Records the email an action acted on, once Graph did it. */
  acted: Access['acted'];
}

/** One use of the account's calendar, with its mailbox's never-read list. */
interface Calendar extends Asking {
  never: NeverRead;
  untranslated(how: string): void;
  /** Records the event an action acted on, once Graph did it. */
  acted: Access['acted'];
}

/** A mailbox's folder, as Graph gives it: its name, the folder it's in, and the well-known name of one the never-read list starts with. */
interface Folder {
  name: string;
  parent: string | null;
  standard?: string;
}

/**
 * What Homing remembers of a mailbox's folders for ten minutes, so it reads each once in that time,
 * not for each email or use: each folder by its id, the top of the mailbox, which the four the
 * never-read list starts with are in, with their names, the folder of what its owner sent, the
 * folders drafts wait in and go out from, those Homing never moves an email into, and what Graph
 * refused Outlook's last-verb mark beside, so it's asked for once in that time. A folder renamed or
 * moved meanwhile shows once it's forgotten. Of a hundred mailboxes at most, the oldest forgotten
 * first, 2,000 folders each.
 */
interface Known {
  until: number;
  top?: Promise<{ id: string | null; names: Set<string> }>;
  sent?: Promise<string | null>;
  /** The ids of Drafts and the Outbox, which never change, as a draft is checked against them. */
  where?: Promise<{ drafts: string; outbox: string }>;
  /** The ids of the folders Homing never moves an email into, which never change either, as a move is checked against them. */
  closed?: Promise<Set<string>>;
  folders: Map<string, Promise<Folder | undefined>>;
  unmarked: Set<Beside>;
}
const knownFor = 10 * 60_000;
const mailboxesKnown = 100;
const foldersKnown = 2_000;

/** What Homing remembers of the folders of the mailbox a connection reaches, afresh once it's due. */
function knownOf(memory: Map<string, Known>, connection: string): Known {
  let known = memory.get(connection);
  if (!known || known.until < Date.now()) {
    memory.delete(connection);
    if (memory.size >= mailboxesKnown) memory.delete(memory.keys().next().value!);
    known = { until: Date.now() + knownFor, folders: new Map(), unmarked: new Set() };
    memory.set(connection, known);
  }
  return known;
}

/**
 * The longest Graph may ask Homing to wait, in seconds, for Homing to wait and ask once more itself,
 * and how much of the use's time limit, in milliseconds, it leaves the request after the wait.
 */
const waitsAtMost = 10;
const leftToAsk = 2_000;

/**
 * Graph as the place's owner, for one use, which asks at most so many times. When Graph asks Homing
 * to wait a few seconds before asking something that changes nothing, and the use's time limit holds
 * the wait and the request, Homing waits and asks once more. A change is never asked twice.
 */
async function asking(settings: MicrosoftSettings, access: Access): Promise<Asking> {
  const token = await access.token();
  let asked = 0;
  const again = async (ask: () => Promise<Record<string, unknown>>) => {
    try {
      return await ask();
    } catch (error) {
      const wait = error instanceof MicrosoftUnreachable ? error.retryAfter : undefined;
      if (!wait || wait > waitsAtMost || access.left() < wait * 1000 + leftToAsk) throw error;
      await delay(wait * 1000, undefined, { signal: access.signal }).catch(() => Promise.reject(error));
      if (++asked > mostRequests) throw error;
      return ask();
    }
  };
  const get = async (path: string, prefer: string[] = [immutableIds]) => {
    if (++asked > mostRequests) throw new AskedEnough();
    return again(() => graph(settings, token, path, { prefer, signal: access.signal }));
  };
  const post = async (path: string, body: unknown) => {
    if (++asked > mostRequests) throw new AskedEnough();
    return again(() => graph(settings, token, path, { body, signal: access.signal }));
  };
  const change = async (method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
    if (++asked > mostRequests) throw new AskedEnough();
    return graph(settings, token, path, { change: method, body, prefer: [immutableIds], signal: access.signal });
  };
  return { get, post, change };
}

async function mailboxOf(
  settings: MicrosoftSettings,
  access: Access,
  memory: Map<string, Known>,
  { unplaced, untranslated, unmarked }: { unplaced: () => void; untranslated: (how: string) => void; unmarked: (beside: Beside, code: string) => void },
): Promise<Mailbox> {
  const { get, post, change } = await asking(settings, access);
  const never = access.neverRead ?? [];
  const known = knownOf(memory, access.connection);
  // The folder of what its owner sent, by its well-known name, read once while it's remembered.
  const sent = () =>
    (known.sent ??= get('/v1.0/me/mailFolders/sentitems?$select=id').then((body) => (typeof body.id === 'string' ? body.id : null), (error) => gone(error) ?? null));
  // Drafts and the Outbox, read once while they're remembered. Every mailbox has both, so Graph not giving one is no answer.
  const draftFolders = () =>
    (known.where ??= Promise.all(['drafts', 'outbox'].map(async (name) => {
      const body = await get(`/v1.0/me/mailFolders/${name}?$select=id`).catch(gone);
      if (typeof body?.id !== 'string') throw new MicrosoftUnreachable('Graph');
      return body.id;
    })).then(([drafts, outbox]) => ({ drafts, outbox })));
  // Drafts, the Outbox and Junk Email, read once while they're remembered, as many as the mailbox has.
  const closed = () =>
    (known.closed ??= Promise.all(neverInto.map((name) => get(`/v1.0/me/mailFolders/${name}?$select=id`).catch(gone))).then(
      (shut) => new Set(shut.flatMap((folder) => (typeof folder?.id === 'string' ? [folder.id] : []))),
    ));
  return {
    get,
    post,
    change,
    never,
    where: whereIn(get, known, namesFolders(never), unplaced),
    sent: () => sent().catch((error) => ((known.sent = undefined), Promise.reject(error))),
    draftFolders: () => draftFolders().catch((error) => ((known.where = undefined), Promise.reject(error))),
    closed: () => closed().catch((error) => ((known.closed = undefined), Promise.reject(error))),
    folder: async (name) => {
      const body = await get(`/v1.0/me/mailFolders/${encodeURIComponent(name)}?$select=id,displayName,parentFolderId`).catch(gone);
      if (!body) return undefined;
      const found = folderIn(body);
      // As the folders an email is placed by are remembered; one the never-read list starts with is remembered as such by the top of the mailbox.
      if (!known.folders.has(body.id as string) && known.folders.size < foldersKnown) known.folders.set(body.id as string, Promise.resolve(found));
      return { id: body.id as string, name: found.name };
    },
    untranslated,
    unplaced,
    unmarked: { beside: known.unmarked, say: unmarked },
    acted: access.acted,
  };
}

/** Graph doesn't have it: an item, or a folder, such as a well-known one a mailbox never made, as Exchange may say for an archive. */
const gone = (error: unknown) => {
  if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorFolderNotFound', 'http_404'].includes(error.detail ?? '')) return undefined;
  throw error;
};

/**
 * Where a mailbox's emails are, from its folders, each read once while it's remembered, with the
 * folder it's in. Without folders on the never-read list, only an email's own folder matters, for
 * its name. With them, every folder it's in, up to one the list starts with or the top of the
 * mailbox, and an email that doesn't lead there can't be placed: Graph doesn't have its folder, or,
 * at the top, a folder has the name of one the list starts with but isn't it, so Graph's ids for
 * emails' folders don't match its folders' own. A draft counts as in Drafts wherever it is.
 */
function whereIn(get: Mailbox['get'], known: Known, up: boolean, unplaced: () => void): Mailbox['where'] {
  /** Remembers what's under way, and forgets it if it fails. */
  const remember = <T>(work: Promise<T>, forget: () => void) => (work.catch(forget), work);
  const folder = (id: string) => {
    let found = known.folders.get(id);
    if (!found) {
      found = remember(get(`/v1.0/me/mailFolders/${encodeURIComponent(id)}?$select=id,displayName,parentFolderId`).then(folderIn, gone), () => known.folders.delete(id));
      if (known.folders.size < foldersKnown) known.folders.set(id, found);
    }
    return found;
  };
  const top = () =>
    (known.top ??= remember(
      (async () => {
        const four = await Promise.all(Object.keys(standard).map(async (name) => [name, await get(`/v1.0/me/mailFolders/${name}?$select=id,displayName,parentFolderId`).catch(gone)] as const));
        let id: string | null = null;
        const names = new Set<string>();
        for (const [name, body] of four) {
          if (!body) continue;
          const found = { ...folderIn(body), standard: name };
          known.folders.set(body.id as string, Promise.resolve(found));
          names.add(found.name.toLowerCase());
          id = found.parent;
        }
        return { id, names };
      })(),
      () => (known.top = undefined),
    ));
  return async (message) => {
    const where: Where = { names: [], standard: message.isDraft === true ? ['drafts'] : [] };
    const above = up ? await top() : undefined;
    for (let at = typeof message.parentFolderId === 'string' ? message.parentFolderId : null, depth = 0; at && depth < 20; depth++) {
      if (at === above?.id) return where;
      const found = await folder(at);
      if (!found) break;
      where.names.push(found.name);
      if (found.standard) where.standard.push(found.standard);
      if (!up || found.standard) return where;
      if (found.parent === above?.id && above.names.has(found.name.toLowerCase())) break;
      at = found.parent;
    }
    if (up) unplaced();
    return undefined;
  };
}

/** An email keptOf kept: its folder's name, where Homing asked, and whether its owner sent it or it's their draft. */
type Kept = { message: Record<string, unknown>; folder: string | null; own?: 'sent' | 'draft' };

/**
 * The one place Homing reads mail for anyone: every email Graph gives goes through it before
 * anything else sees it, and what's never read is left out here, as the never-read list says, by
 * where it is and who it's from and to. Where each is, Homing finds out in their order, as many at
 * once as Graph takes, with its folder's name, and, with that or when asked, whether it's in the
 * folder of what its owner sent. A draft says so wherever it is. Emails it has no requests left to
 * place, a list in order stops before; anything else leaves them out, and counts them as unsure,
 * since it can't tell whether they're never read, and every one too when it was asked whether its
 * owner sent them and couldn't find that folder. One whose id isn't one of Graph's is no answer,
 * and left out too.
 */
async function keptOf(
  box: Mailbox,
  messages: Record<string, unknown>[],
  { names = false, stop = false, sent: own = names }: { names?: boolean; stop?: boolean; sent?: boolean } = {},
): Promise<{ kept: Kept[]; stoppedAt?: Record<string, unknown>; unsure: Set<Record<string, unknown>> }> {
  const asked = (error: unknown) => (error instanceof AskedEnough ? 'asked enough' as const : Promise.reject(error));
  const sent = own && messages.length ? await box.sent().catch(asked) : null;
  const placed = names || namesFolders(box.never) ? await inTurn(messages, (message) => box.where(message).catch(asked)) : [];
  const kept: Kept[] = [];
  const unsure = new Set(own && typeof sent !== 'string' ? messages : []);
  for (const [index, message] of messages.entries()) {
    const where = placed[index] ?? null;
    if (where === 'asked enough' && stop) return { kept, stoppedAt: message, unsure };
    const parties = [...addressesOf([message.from]), ...addressesOf(message.toRecipients), ...addressesOf(message.ccRecipients), ...addressesOf(message.bccRecipients)];
    if (typeof message.id !== 'string' || !graphIds.test(message.id)) continue;
    if (withheld({ parties, where: where === 'asked enough' ? null : where }, box.never)) {
      if (where === 'asked enough') unsure.add(message);
      continue;
    }
    const mine = message.isDraft === true ? 'draft' : typeof sent === 'string' && message.parentFolderId === sent ? 'sent' : undefined;
    kept.push({ message, folder: (where !== 'asked enough' && where?.names[0]) || null, ...(mine && { own: mine }) });
  }
  return { kept, unsure };
}

/** fn for each item, in their order, as many at once as Graph takes for one mailbox, and none more once one fails. */
async function inTurn<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  let next = 0;
  const one = async (): Promise<void> => {
    for (let at = next++; at < items.length; at = next++) done[at] = await fn(items[at]).catch((error) => ((next = items.length), Promise.reject(error)));
  };
  await Promise.all(Array.from({ length: atOnce }, one));
  return done;
}

/** How many of the newest emails in Sent Items a signature is looked for in, and how many attachments of the one it's taken from Homing fetches at most for its images. */
const signatureFrom = 10;
const signatureFetches = 10;

/**
 * The signature the account's owner's newest emails in Sent Items share, with its images, as a
 * suggestion, or why there's none: the newest ten of the last year, in one request, each with
 * Graph's part of it that's its own, as HTML, without meetings' messages, such as a Teams
 * invitation, or what's on the never-read list, and each conversation once, by its newest, so a
 * thread whose replies all quote the same message counts once. When Graph gives none of them their
 * own part in a list, each is read on its own. Then the signature their own parts end with
 * (`sharedEnding`). Its images come from the email ending with it that has the fewest attachments,
 * by their content ids: its attachments listed, and each file that may be an image, by its type,
 * fetched when Graph's size for it is within the most an image may be, ten at most, whether or not
 * Graph says it's shown in the text, as it doesn't always for Outlook's own. One larger, past the
 * most a signature shows, or not found, as when Homing asked Graph all it may, is left out, and
 * counted.
 */
async function ownSignature(box: Mailbox): Promise<SignatureSuggested | 'none shared' | 'too long'> {
  const filter = `receivedDateTime ge ${graphTime(new Date(Date.now() - 365 * 24 * 60 * 60 * 1000))}`;
  const { value } = pageOf(await box.get(`/v1.0/me/mailFolders/sentitems/messages?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent('receivedDateTime desc')}&$top=${signatureFrom}&$select=${lineFields},uniqueBody`, [immutableIds]));
  const meeting = (message: Record<string, unknown>) => /^#?microsoft\.graph\.eventMessage/.test(String(message['@odata.type'] ?? ''));
  const conversations = new Set<string>();
  const emails = (await keptOf(box, value.filter((message) => !meeting(message)))).kept.map(({ message }) => message).filter((message) => {
    const conversation = typeof message.conversationId === 'string' ? message.conversationId : undefined;
    if (conversation !== undefined && conversations.has(conversation)) return false;
    if (conversation !== undefined) conversations.add(conversation);
    return true;
  });
  const htmlIn = (body: unknown) => {
    const { contentType, content } = (body ?? {}) as { contentType?: unknown; content?: unknown };
    return typeof content !== 'string' ? '' : contentType === 'html' ? content : htmlOfText(content);
  };
  // Graph may leave the part that's its own out of a list; it gives it for one email.
  const own = emails.some((message) => message.uniqueBody !== undefined) ? emails.map((message) => message.uniqueBody)
    : await inTurn(emails, async (message) => emailIn(await box.get(`/v1.0/me/messages/${encodeURIComponent(message.id as string)}?$select=id,uniqueBody`, [immutableIds])).uniqueBody);
  const endings = sharedEnding(own.map(htmlIn), { text: signatureLength, html: signatureHtmlLength });
  if (endings === null) return 'none shared';
  if (endings === 'too long') return endings;
  // The content ids of the images an ending shows, each once, and those Homing looks for, the first five.
  const shownIn = (ending: (typeof endings)[number]) => [...new Set(ending.images.map((id) => id.toLowerCase()))];
  let found = endings[0];
  const images = new Map<string, SignatureImage>();
  // Those found larger than an image may be, and those Graph's size says are, which are never fetched.
  let large = 0;
  let unfetched = 0;
  try {
    if (shownIn(found).length) {
      // The email ending with it that has the fewest attachments, newest first: one with no more than it shows has as few as any.
      let attachments: Record<string, unknown>[] | undefined;
      for (const ending of endings) {
        const { value } = await attachmentsOn(box, `/v1.0/me/messages/${encodeURIComponent(emails[ending.email].id as string)}`);
        if (!attachments || value.length < attachments.length) [found, attachments] = [ending, value];
        if (value.length <= shownIn(ending).length) break;
      }
      const wanted = new Set(shownIn(found).slice(0, signatureImages.most));
      const path = `/v1.0/me/messages/${encodeURIComponent(emails[found.email].id as string)}`;
      let fetches = 0;
      for (const listed of attachments!) {
        if (images.size + large === wanted.size || fetches === signatureFetches) break;
        // Only a file that may be an image, by its type where Graph says it.
        if ((typeOf(listed) !== undefined && typeOf(listed) !== fileAttachment) || (typeof listed.contentType === 'string' && !/^image\//i.test(listed.contentType))) continue;
        if (typeof listed.id !== 'string' || !graphIds.test(listed.id) || typeof listed.size !== 'number') continue;
        if (listed.size > signatureImages.bytes + sizeMargin) {
          unfetched++;
          continue;
        }
        fetches++;
        const file = await box.get(`${path}/attachments/${encodeURIComponent(listed.id)}`);
        const id = typeof file.contentId === 'string' ? file.contentId.replace(/^<|>$/g, '') : '';
        if (!wanted.has(id.toLowerCase()) || images.has(id.toLowerCase()) || typeof file.contentBytes !== 'string') continue;
        const bytes = Buffer.from(file.contentBytes, 'base64');
        const type = imageTypeOf(bytes);
        if (bytes.length > signatureImages.bytes) large++;
        else if (type) images.set(id.toLowerCase(), { id, type, bytes });
      }
    }
  } catch (error) {
    // Once Homing asked Graph all it may, it suggests the signature with the images it has.
    if (!(error instanceof AskedEnough)) throw error;
  }
  const signature = signatureOfHtml(found.html, (id) => (images.has(id.toLowerCase()) ? `cid:${images.get(id.toLowerCase())!.id}` : null));
  const shown = shownIn(found).length;
  const missing = Math.min(shown, signatureImages.most) - images.size;
  const tooLarge = Math.min(missing, large + unfetched);
  return {
    text: signature.text,
    html: signature.html,
    images: [...images.values()],
    left: { large: tooLarge, many: Math.max(0, shown - signatureImages.most), missing: missing - tooLarge + found.dropped },
  };
}

/**
 * Searches the account's mailbox as Outlook does, in the sender, subject and text of its emails,
 * newest first, for at most a few, without what's never read. The words are Outlook's search
 * syntax, quoted as one search.
 */
export async function searchMail(box: Mailbox, words: string, top: number): Promise<MailSummary[]> {
  const search = searchOf(words);
  if (!search) return [];
  // A few more than shown, since what's never read is left out.
  const { value } = await searchPage(box, `/v1.0/me/messages?$search=${search}&$top=${Math.min(top * 3, listLength)}&$select=${summaryFields},${placingFields}`);
  return (await keptOf(box, value)).kept.slice(0, top).map(({ message, own }) => ({ ...summaryOf(message), own }));
}

/**
 * A page of the mailbox's own search, each email with its immutable id, as everything else Homing
 * reads gives it. Graph's search gives ordinary ids, which change when an email moves, whatever it's
 * asked to prefer, so Homing asks for those and has Graph translate them, in one more request, before
 * anything else sees them, in Graph's answer by the id asked for. A page holds far fewer than the
 * 1,000 one translation takes. An email whose id doesn't translate, such as one deleted since, is
 * left out, and so is one whose translation isn't an id, and Homing says so once. A page of which
 * none translates is no answer, never nothing found, and so is anything else that isn't what Graph
 * documents. How many emails Graph gave, the ones left out too, comes along.
 */
async function searchPage(box: Mailbox, link: string, marked?: Beside): Promise<{ value: Record<string, unknown>[]; next?: string; given: number }> {
  const page = pageOf(await (marked ? markedFirst(box, marked, link, (asked) => box.get(asked, [])) : box.get(link, [])));
  return { value: await immutable(box, page.value), next: page.next, given: page.value.length };
}

/**
 * The first page of a folder's emails, listed or searched, with Outlook's last-verb mark, or, where
 * Graph refuses that beside it, without: asked once more, which the mailbox remembers while it
 * remembers its folders, so later uses ask without it, and says once in the log, with Graph's code.
 * The pages after it follow Graph's own link, which asks as the first did.
 */
async function markedFirst(box: Mailbox, beside: Beside, link: string, ask: (link: string) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  if (box.unmarked.beside.has(beside)) return ask(link);
  try {
    return await ask(`${link}${lastVerb}`);
  } catch (error) {
    if (!(error instanceof MicrosoftRefused) || error.code !== 'graph_refused') throw error;
    const page = await ask(link);
    box.unmarked.beside.add(beside);
    box.unmarked.say(beside, error.detail ?? 'without a code');
    return page;
  }
}

/**
 * What a search found, each with its immutable id instead of its ordinary one, translated by Graph
 * in one request, in Graph's answer by the id asked for. A page holds far fewer than the 1,000 one
 * translation takes. One whose id doesn't translate, such as one deleted since, is left out, and so
 * is one whose translation isn't an id, and Homing says so once. When none translates, it's no
 * answer, never nothing found, and so is anything else that isn't what Graph documents.
 */
async function immutable(use: Asking & { untranslated(how: string): void }, found: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  if (!found.every((one) => typeof one.id === 'string' && one.id)) throw new MicrosoftUnreachable('Graph');
  if (found.length === 0) return [];
  const inputIds = [...new Set(found.map((one) => one.id as string))];
  const translated = pageOf(await use.post('/v1.0/me/translateExchangeIds', { inputIds, sourceIdType: 'restId', targetIdType: 'restImmutableEntryId' }));
  const ids = new Map<string, string>();
  let how: string | undefined;
  for (const { sourceId, targetId, errorDetails } of translated.value) {
    if (typeof sourceId === 'string' && typeof targetId === 'string' && graphIds.test(targetId)) ids.set(sourceId, targetId);
    // Graph's own code for why, with only what its codes are made of, or what was wrong with the translation.
    else how ??= typeof targetId === 'string' ? 'a translation that isn’t an id' : String((errorDetails as { code?: unknown } | null)?.code ?? 'no translation').replace(/[^\w.-]/g, '').slice(0, 60);
  }
  const value = found.flatMap((one) => {
    const id = ids.get(one.id as string);
    return id ? [{ ...one, id }] : [];
  });
  if (value.length < found.length) use.untranslated(`${found.length - value.length} of ${found.length}: ${how ?? 'not in the answer'}`);
  if (value.length === 0) throw new MicrosoftUnreachable('Graph');
  return value;
}

/**
 * Words as one search in Outlook's syntax, quoted and encoded for a request, or undefined when
 * nothing's left of them. Within days, KQL's received from one day to another, both whole, and the
 * words in parentheses after AND, without any of their own, so an OR among them can't reach past
 * those days.
 */
function searchOf(words: string, received?: { first: string; last: string }): string | undefined {
  // Whole characters, so an emoji is never cut in half, which no address can carry.
  const plain = received ? words.replace(/[()]/g, ' ') : words;
  const search = Array.from(plain.toWellFormed().replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 255).join('');
  const kql = received ? `received:${received.first}..${received.last} AND (${search})` : search;
  return search ? encodeURIComponent(`"${kql.replace(/[\\"]/g, '\\$&')}"`) : undefined;
}

/** How many emails Graph's search of a mailbox gives at most, however many match. */
export const searchGives = 1_000;

/**
 * Every email the mailbox's own search finds for some words, as the mailbox in order lists them,
 * without what's never read, so one subject can be followed forward, or, from one moment until
 * another, so a search by days finds them then. Graph sorts what it finds by when each was sent, in
 * an order it doesn't document, so the caller puts them in order. It gives a thousand at most, and
 * Graph's own next link leads on, within the same bounds as the mailbox in order: when Homing stops
 * before Graph gave all it found, or Graph gave as many as it gives, it says so, since more may
 * match. Within moments, KQL's received takes whole days, which Exchange may read in the mailbox's
 * own time zone, so it asks for the days those moments are on in any time zone, 12 hours behind UTC
 * to 14 ahead, and keeps only what arrived within the moments asked for, or before the one moment
 * given. With where, only that folder's own emails, as a list by where finds it, each with its marks.
 */
export async function searchInOrder(
  box: Mailbox,
  words: string,
  { asking, from, until, where }: { asking: number; from?: Date; until?: Date; where?: string },
): Promise<{ listed: Listed[]; capped?: number; stopped?: boolean; where?: string } | Nowhere> {
  const folder = where === undefined ? undefined : await folderAt(box, where);
  if (folder && 'nowhere' in folder) return folder;
  const named = folder && { where: folder.name };
  const day = (at: Date, hours: number) => new Date(at.getTime() + hours * 60 * 60_000).toISOString().slice(0, 10);
  const search = searchOf(words, from && until && { first: day(from, -12), last: day(until, 14) });
  if (!search) return { listed: [], ...named };
  let link: string | undefined = `${messagesIn(folder)}?$search=${search}&$top=${pageSize}&$select=${lineFields},bodyPreview${folder ? markFields : ''}`;
  const listed: Listed[] = [];
  const started = Date.now();
  let given = 0;
  const within = (found: Listed[]) => found.filter((email) => (!from || email.at! >= from) && (!until || email.at! < until));
  for (let pages = 1; link; pages++) {
    let page: Awaited<ReturnType<typeof searchPage>>;
    try {
      page = await searchPage(box, link, folder && pages === 1 ? 'search' : undefined);
    } catch (error) {
      if (error instanceof AskedEnough) return { listed, stopped: true, ...named };
      throw error;
    }
    if (page.value.map(summaryOf).some((summary) => !summary.at)) throw new MicrosoftUnreachable('Graph');
    given += page.given;
    // In a folder, only its own emails: Graph doesn't document that a search there leaves out the folders in it.
    const { kept, stoppedAt } = await keptOf(box, folder ? page.value.filter((message) => message.parentFolderId === folder.id) : page.value, { names: true, stop: true });
    listed.push(...within(kept.map((one) => listedOf(one, Boolean(folder)))));
    if (stoppedAt) return { listed, stopped: true, ...named };
    link = page.next;
    if (link && (pages >= pagesAtMost || Date.now() - started > asking)) return { listed, stopped: true, ...named };
  }
  return given >= searchGives ? { listed, capped: searchGives, ...named } : { listed, ...named };
}

/**
 * An email as the mailbox in order lists it: its envelope, with its To and Cc and whether its owner
 * sent it or it's their draft, its first words, its folder by name, and, listed by where, its marks.
 */
function listedOf({ message, folder, own }: Kept, marked = false): Listed {
  return {
    ...emailFound({ ...summaryOf(message), own }),
    audience: { people: [...addressesOf(message.toRecipients), ...addressesOf(message.ccRecipients)], more: 0 },
    where: folder,
    ...(marked && { marks: marksOf(message) }),
  };
}

/**
 * How Outlook marks an email for its owner, as Graph gives it on a list, in Homing's fixed words for
 * Outlook's, as mail.mark says them: unread, flagged or marked done, and replied to or forwarded,
 * whichever its owner did last. Whatever Graph doesn't give, or gives otherwise, is no mark.
 */
function marksOf(message: Record<string, unknown>): string[] {
  const flag = (message.flag as { flagStatus?: unknown } | null | undefined)?.flagStatus;
  const extended = Array.isArray(message.singleValueExtendedProperties) ? (message.singleValueExtendedProperties as ({ id?: unknown; value?: unknown } | null)[]) : [];
  const verb = extended.find((property) => typeof property?.id === 'string' && property.id.toLowerCase() === 'integer 0x1081')?.value;
  return [
    ...(message.isRead === false ? ['unread'] : []),
    ...(flag === 'flagged' ? ['flagged'] : flag === 'complete' ? ['marked done'] : []),
    ...(typeof verb === 'string' && Object.hasOwn(lastVerbs, verb) ? [lastVerbs[verb]] : []),
  ];
}

/** Where Graph lists a mailbox's emails: every folder's, or one folder's alone, not the folders in it. */
const messagesIn = (folder?: { id: string }) => (folder ? `/v1.0/me/mailFolders/${encodeURIComponent(folder.id)}/messages` : '/v1.0/me/messages');

/**
 * The folder a list by where lists, with its name there, or the names on its path: one of the parts
 * every mailbox has, by its well-known name, or one of the owner's own by its path, from the top of
 * the mailbox by name, as mail.move walks it, or, when no folder at the top has the name it starts
 * with and that's a part's, from that part, so inbox/Offers is found in a mailbox whose inbox is
 * Innboks. Or that it isn't there, or is never read: each folder on the way is placed as an email in
 * it would be, and at the first that's never read, Homing says so and asks nothing within it, so
 * whether a folder is there inside one never shows.
 */
async function folderAt(box: Mailbox, where: string): Promise<{ id: string; name: string } | Nowhere> {
  const path = where.split('/').map((name) => name.trim()).filter(Boolean);
  const named = path[0]?.toLowerCase();
  const part = named !== undefined && Object.hasOwn(parts, named) ? parts[named as keyof typeof parts] : undefined;
  const neverRead = async (folder: { id: string }) => withheld({ parties: [], where: (await box.where({ parentFolderId: folder.id })) ?? null }, box.never);
  const wellKnown = (name: string) => box.folder(name);
  // A part alone is that part; a path starts at the top by name, or at a part where no folder at the top has its first name.
  let start: { id: string; name: string } | undefined;
  if (part && path.length === 1) start = await wellKnown(part);
  else if (path.length) start = (await childNamed(box, 'msgfolderroot', path[0])) ?? (part && (await wellKnown(part)));
  if (!start) return { nowhere: 'missing' };
  if (await neverRead(start)) return { nowhere: 'never read' };
  const { on, missing, stopped } = await walk(box, path.slice(1), { within: start.id, stop: neverRead });
  if (stopped) return { nowhere: 'never read' };
  if (missing) return { nowhere: 'missing' };
  const all = [start, ...on];
  return { id: all.at(-1)!.id, name: all.map((folder) => folder.name).join('/') };
}

/**
 * Reads one email in the account's mailbox by its immutable id, with its text and, unless left
 * out, the names of its attachments and its thread around it, without what's never read. Undefined
 * when it isn't in the mailbox any more, and withheld when it's never read, whose text Homing
 * doesn't ask for. The thread is the nearest emails of its conversation that arrived up to the
 * same second as this one, itself among them, and the nearest that arrived after, each side by when
 * they arrived, as Graph orders it only with that first in the filter, and whether there's more on
 * each side. An email without the time it arrived has no thread listed. Each says whether its owner
 * sent it or it's their draft, and where its conversation stands comes along: from its thread, when
 * that reaches the newest email, or else from its newest emails, asked for.
 */
export async function readMail(box: Mailbox, id: string, { thread: withThread = true }: { thread?: boolean } = {}): Promise<MailWithThread | 'withheld' | undefined> {
  const path = `/v1.0/me/messages/${encodeURIComponent(id)}`;
  let message: Record<string, unknown>;
  let own: Kept['own'];
  try {
    const placing = emailIn(await box.get(`${path}?$select=id,${placingFields}`));
    const [itself] = (await keptOf(box, [placing], { sent: true })).kept;
    if (!itself) return 'withheld';
    own = itself.own;
    // Microsoft turns the HTML into text, so nothing in it is fetched or run.
    message = emailIn(await box.get(`${path}?$select=${summaryFields},toRecipients,ccRecipients,body,uniqueBody,hasAttachments`, [immutableIds, 'outlook.body-content-type="text"']));
  } catch (error) {
    if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorInvalidIdMalformed', 'http_404'].includes(error.detail ?? '')) return undefined;
    throw error;
  }
  const summary = { ...summaryOf(message), own };
  const conversation = withThread && summary.at ? summary.conversation : null;
  const side = (compared: 'le' | 'gt', order: 'desc' | 'asc') => {
    const filter = `receivedDateTime ${compared} ${graphTime(summary.at!)} and conversationId eq '${conversation!.replace(/'/g, "''")}'`;
    return box.get(`/v1.0/me/messages?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent(`receivedDateTime ${order}`)}&$top=${listLength}&$select=${lineFields}`).then(pageOf);
  };
  const [before, after, attachments] = await Promise.all([
    conversation ? side('le', 'desc') : undefined,
    conversation ? side('gt', 'asc') : undefined,
    withThread && message.hasAttachments === true ? attachmentsOn(box, path) : undefined,
  ]);
  const { kept, unsure } = await keptOf(box, [...(before?.value ?? []).reverse(), ...(after?.value ?? [])], { sent: true });
  const thread = kept.map(({ message, own }) => ({ ...summaryOf(message), own }));
  // Itself, even when more of its thread arrived in that same second than Homing reads.
  if (conversation && !thread.some((one) => one.id === summary.id)) thread.push(summary);
  const standing = !conversation ? undefined
    : after!.next === undefined ? (unsure.size ? undefined : standingOf(kept, before!.next !== undefined))
    : await standingOfOne(box, conversation);
  // As text, as Microsoft was asked, or else turned into text here.
  const textIn = (body: unknown) => {
    const { contentType, content } = (body ?? {}) as { contentType?: unknown; content?: unknown };
    if (typeof content !== 'string') return null;
    return contentType === 'html' ? textOf(content) : content;
  };
  return {
    mail: {
      ...summary,
      to: addressesOf(message.toRecipients),
      cc: addressesOf(message.ccRecipients),
      body: textIn(message.body) ?? '',
      unique: textIn(message.uniqueBody),
      attachments: (attachments?.value ?? [])
        .filter((attachment) => attachment.isInline !== true)
        .flatMap((attachment) => (typeof attachment.name === 'string' && attachment.name.trim() ? [attachment.name.trim()] : [])),
    },
    thread: thread.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0)),
    moreInThread: { earlier: before?.next !== undefined, later: after?.next !== undefined },
    ...(standing && { standing }),
  };
}

/** How many of a conversation's newest emails tell where it stands, and how many conversations one of Graph's batches asks about, as many requests as it takes. */
const standingFrom = 10;
const batchMost = 20;

/**
 * How Homing asks for a conversation's newest emails, in every folder, drafts too, newest first,
 * as Graph orders them only with when they arrived first in the filter, selecting what a thread
 * lists of each: a path within version 1.0, as a batch takes it.
 */
function newestIn(conversation: string): string {
  const filter = `receivedDateTime ge ${graphTime(new Date(0))} and conversationId eq '${conversation.replace(/'/g, "''")}'`;
  return `/me/messages?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent('receivedDateTime desc')}&$top=${standingFrom}&$select=${lineFields}`;
}

/**
 * Where each of these conversations stands now (connectors.ts), from its newest emails: one request
 * for each conversation, twenty to one of Graph's batches, a batch at a time, since Graph sends a
 * mailbox four of a batch's requests at once, as many as it takes. Each batch's emails go through
 * keptOf before the next is asked. A conversation whose answer isn't one, such as one Graph was
 * asked too often for, or with an email Homing couldn't place, is left out, and so is every one when
 * Homing can't find which folder holds what its owner sent. Once Graph doesn't answer or refuses, or
 * time or requests run out, so are the rest.
 */
async function standings(box: Mailbox, conversations: string[]): Promise<Map<string, Standing>> {
  const told = new Map<string, Standing>();
  try {
    for (let at = 0; at < conversations.length; at += batchMost) {
      const asked = new Map(conversations.slice(at, at + batchMost).map((conversation, index) => [String(index), conversation]));
      const answer = await box.post('/v1.0/$batch', { requests: [...asked].map(([id, conversation]) => ({ id, method: 'GET', url: newestIn(conversation), headers: { Prefer: immutableIds } })) });
      if (!Array.isArray(answer.responses)) throw new MicrosoftUnreachable('Graph');
      const pages = new Map<string, ReturnType<typeof pageOf>>();
      for (const response of answer.responses as unknown[]) {
        const { id, status, body } = (response ?? {}) as { id?: unknown; status?: unknown; body?: unknown };
        const conversation = typeof id === 'string' ? asked.get(id) : undefined;
        const page = conversation !== undefined && status === 200 ? pageIn(body) : undefined;
        if (page?.value.every((message) => message.conversationId === conversation)) pages.set(conversation!, page);
      }
      const { kept, unsure } = await keptOf(box, [...pages.values()].flatMap((page) => page.value), { sent: true });
      for (const [conversation, page] of pages) {
        if (page.value.some((message) => unsure.has(message))) continue;
        const its = new Set(page.value);
        const standing = standingOf(kept.filter((one) => its.has(one.message)), page.next !== undefined);
        if (standing) told.set(conversation, standing);
      }
    }
  } catch (error) {
    if (!(error instanceof AskedEnough || error instanceof MicrosoftUnreachable || error instanceof MicrosoftRefused)) throw error;
  }
  return told;
}

/** Where one conversation stands, from its newest emails, asked for on their own, as reading an email asks, or undefined when Homing can't tell. */
async function standingOfOne(box: Mailbox, conversation: string): Promise<Standing | undefined> {
  try {
    const page = pageOf(await box.get(`/v1.0${newestIn(conversation)}`));
    const { kept, unsure } = await keptOf(box, page.value, { sent: true });
    return unsure.size ? undefined : standingOf(kept, page.next !== undefined);
  } catch (error) {
    if (error instanceof AskedEnough || error instanceof MicrosoftUnreachable || error instanceof MicrosoftRefused) return undefined;
    throw error;
  }
}

/**
 * Where a conversation stands, from emails of it that keptOf kept: the newest that isn't a draft,
 * and the newest draft. Nothing when there's neither, or only drafts while earlier emails went
 * unread, which may hold the newest that isn't one.
 */
function standingOf(kept: Kept[], more: boolean): Standing | undefined {
  const found = kept.map(({ message, own }) => emailFound({ ...summaryOf(message), own })).sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
  const newest = found.find((one) => one.own !== 'draft');
  const draft = found.find((one) => one.own === 'draft');
  if (!newest && (more || !draft)) return undefined;
  return { ...(newest && { newest }), ...(draft && { draft }) };
}

/** How many pages of an email's attachments Homing lists at most, 25 to a page. */
const attachmentPages = 4;

/**
 * An email's attachments, as Graph lists them, for `read` and for keeping one alike: by id, name,
 * size, whether it's shown in the text and, where Graph says so, what it is, never their content,
 * which a list without a selection gives. Graph's own next link leads on, for a few pages, within the
 * requests one use makes; whether Homing stopped with more to list comes along.
 */
async function attachmentsOn(box: Mailbox, path: string): Promise<{ value: Record<string, unknown>[]; more: boolean }> {
  let link: string | undefined = `${path}/attachments?$select=id,name,size,isInline,contentType&$top=${listLength}`;
  const value: Record<string, unknown>[] = [];
  for (let pages = 0; link && pages < attachmentPages; pages++) {
    let page: ReturnType<typeof pageOf>;
    try {
      page = pageOf(await box.get(link));
    } catch (error) {
      if (error instanceof AskedEnough && pages > 0) break;
      throw error;
    }
    value.push(...page.value);
    link = page.next;
  }
  return { value, more: link !== undefined };
}

/** What Graph calls an attachment that's a file, as against an attached email, contact or event, or a link to a file kept elsewhere. */
const fileAttachment = 'microsoft.graph.fileAttachment';
/** What Graph says an attachment is, with its leading # or without, or undefined when it doesn't say. */
const typeOf = (attachment: Record<string, unknown>) => (typeof attachment['@odata.type'] === 'string' ? attachment['@odata.type'].replace(/^#/, '') : undefined);
/** How much more than a file's own bytes Graph's size for it may count, so a file of the most Homing keeps is fetched, and its exact size decides. */
const sizeMargin = 64 * 1024;

/**
 * One file attached to an email, by its name as `read` gives it, for Homing to keep: the email is
 * placed as reading places it first, so nothing of one on the never-read list is asked for. Then its
 * attachments are listed as `read` lists them, and an image in the text isn't one, as `read` leaves it
 * out. One Graph says is something else, such as an attached email, isn't a file, and nor is one
 * fetched without its content. Only once Graph's size for it is within most and a little more is the
 * one file asked for, by its id, and its exact size, counted before it's decoded, decides. Undefined
 * when the email isn't in the mailbox, or went meanwhile.
 */
async function attachedFile(box: Mailbox, id: string, name: string, most: number): Promise<Attached | 'withheld' | undefined> {
  const path = `/v1.0/me/messages/${encodeURIComponent(id)}`;
  const shown = (value: unknown) => (typeof value === 'string' ? oneLine(value).normalize('NFC') : '');
  try {
    const placing = emailIn(await box.get(`${path}?$select=id,${placingFields}`));
    if ((await keptOf(box, [placing])).kept.length === 0) return 'withheld';
    const { value, more } = await attachmentsOn(box, path);
    const listed = value.filter((one) => one.isInline !== true && shown(one.name));
    const named = listed.filter((one) => shown(one.name) === shown(name));
    if (named.length === 0) return { none: listed.map((one) => (one.name as string).trim()), ...(more && { looked: value.length }) };
    if (named.length > 1) return { several: named.length };
    const [found] = named;
    if (typeOf(found) !== undefined && typeOf(found) !== fileAttachment) return { notFile: true };
    if (typeof found.id !== 'string' || !graphIds.test(found.id) || typeof found.size !== 'number') throw new MicrosoftUnreachable('Graph');
    if (found.size > most + sizeMargin) return { larger: found.size };
    const file = await box.get(`${path}/attachments/${encodeURIComponent(found.id)}`);
    const content = file.contentBytes;
    if (typeof content !== 'string' || (typeOf(file) !== undefined && typeOf(file) !== fileAttachment)) return { notFile: true };
    if (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw new MicrosoftUnreachable('Graph');
    // Three bytes for each four characters of base64, less its padding, so one larger than Graph said is never decoded.
    const size = (content.length / 4) * 3 - (content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0);
    return size > most ? { larger: size } : { bytes: Buffer.from(content, 'base64') };
  } catch (error) {
    if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorInvalidIdMalformed', 'http_404'].includes(error.detail ?? '')) return undefined;
    throw error;
  }
}

/** A moment to the whole second before it, as Graph keeps when an email arrived. */
const second = (at: Date) => new Date(Math.floor(at.getTime() / 1000) * 1000);
/** A moment as Graph's filters take it. */
const graphTime = (at: Date) => at.toISOString().replace(/\.\d+Z$/, 'Z');

/**
 * The mailbox in order (connectors.ts): every email in every folder, what its owner sent too, by
 * when it arrived, oldest first, or newest first, from one moment until another, without what's
 * never read. Each comes with who it's from and to, its subject, when it arrived, its conversation,
 * its folder by name, whether it's in the folder of what its owner sent, and its first words, as
 * Graph previews them, and never its text. Graph gives the first words of what's never read too, as
 * it does for search, and they're left out with the email. Graph's own next link leads on, as its
 * documentation asks, since a page may hold fewer than asked for. It stops once it has more than
 * most, past the first second, or, so each use gets further however much of the mail is never read,
 * after so many pages or as long as it may ask, or at the most requests one use makes. Then it got
 * through to the second of the last email it looked at, since more may have arrived in that same
 * second. When that's the second it began at and that second alone filled the pages it asks for, it
 * got through that second, partly. When time or requests ran out there, it's no answer: nothing
 * moves, and the next use tries again. Newest first, it gets back to the second after the last it
 * looked at, the same way. With where, only the emails in that folder itself, as Graph lists one
 * folder's, each with its marks, and the folder's name. A page holds 250 emails, or as many as asked
 * for, such as one more than most, where a few are all that's needed. For what waits, a part alone
 * is listed by its well-known name at once, beside the part itself, so a first use takes two rounds
 * of requests, the second for the folders the never-read list starts with, and a later one takes
 * one; nothing is asked for an email but what the never-read list goes by, and no first words.
 */
export async function listMail(
  box: Mailbox,
  { from, until, most, asking, newest = false, where, page: size = pageSize, waiting = false }: { from: Date; until: Date; most: number; asking: number; newest?: boolean; where?: string; page?: number; waiting?: boolean },
): Promise<{ listed: Listed[]; through: Date; partly?: boolean; where?: string } | Nowhere> {
  const filter = `receivedDateTime ge ${graphTime(from)} and receivedDateTime lt ${graphTime(until)}`;
  const query = (marked: boolean) =>
    `?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent(`receivedDateTime ${newest ? 'desc' : 'asc'}`)}&$top=${size}&$select=${lineFields}${waiting ? '' : ',bodyPreview'}${marked ? markFields : ''}`;
  const part = waiting && where !== undefined && Object.hasOwn(parts, where) ? parts[where as keyof typeof parts] : undefined;
  // Its emails beside the part itself, which is placed as before: whatever came is left unread when the part is never read.
  const early = part && markedFirst(box, 'list', `/v1.0/me/mailFolders/${part}/messages${query(true)}`, (asked) => box.get(asked));
  early?.catch(() => {});
  const folder = where === undefined ? undefined : await folderAt(box, where);
  if (folder && 'nowhere' in folder) return folder;
  const named = folder && { where: folder.name };
  let link: string | undefined = early ? '' : `${messagesIn(folder)}${query(Boolean(folder))}`;
  const listed: Listed[] = [];
  const started = Date.now();
  let last: Date | undefined;
  const after = (at: Date) => new Date(second(at).getTime() + 1000);
  const stop = (at: Date | undefined, crowded = false) => {
    // Pages without a single email, which Graph doesn't give, are no answer.
    if (!at) throw new MicrosoftUnreachable('Graph');
    // Every email but those of the second of the last one looked at, which may go on.
    const through = newest ? after(at) : second(at);
    if (newest ? through < until : through > from) return { listed: listed.filter((line) => (newest ? line.at! >= through : line.at! < through)), through, ...named };
    if (!crowded) throw new MicrosoftUnreachable('in time');
    return { listed, through: newest ? second(at) : after(at), partly: true, ...named };
  };
  for (let pages = 1; link !== undefined; pages++) {
    let page: ReturnType<typeof pageOf>;
    try {
      page = pageOf(await (early && pages === 1 ? early : folder && pages === 1 ? markedFirst(box, 'list', link, (asked) => box.get(asked)) : box.get(link)));
    } catch (error) {
      if (error instanceof AskedEnough) return stop(last);
      throw error;
    }
    // Every one an email, with its id and when it arrived, or it's no answer.
    const summaries = page.value.map(summaryOf);
    if (summaries.some((summary) => !summary.id || !summary.at)) throw new MicrosoftUnreachable('Graph');
    // In a folder, only its own emails, as Graph lists them: one that says it's in another, Homing can't place.
    const own = folder ? page.value.filter((message) => message.parentFolderId === folder.id) : page.value;
    if (own.length < page.value.length) box.unplaced();
    const { kept, stoppedAt } = await keptOf(box, own, { names: !waiting, stop: true });
    for (const one of kept) listed.push(listedOf(one, Boolean(folder)));
    if (stoppedAt) return stop(summaryOf(stoppedAt).at!);
    // What's left out still counts for where the list got to.
    last = summaries.at(-1)?.at ?? last;
    if (listed.length > most && last && second(last).getTime() !== second(listed[0].at!).getTime()) return stop(last);
    link = page.next;
    if (link && pages >= pagesAtMost) return stop(last, true);
    if (link && Date.now() - started > asking) return stop(last);
  }
  return { listed, through: newest ? from : until, ...named };
}

/**
 * How Homing reads a draft it wrote: where it is, who it's from and to, its subject and link, its
 * text, only to fingerprint it, with Microsoft turning it into text, and the attachments it takes
 * along by name and size, never the files.
 */
const readDraft = (id: string) => `/v1.0/me/messages/${encodeURIComponent(id)}?$select=id,isDraft,parentFolderId,from,replyTo,toRecipients,ccRecipients,bccRecipients,subject,body,webLink&$expand=attachments($select=name,isInline,size)`;

/** How Homing asks for the attachments an email takes along: their names only, never the files. */
const attachmentNames = '$expand=attachments($select=name,isInline)';

/**
 * An email an action is about, placed as reading places it, so one on the never-read list is
 * withheld and nothing is done with it, whatever the action: who it's from, when it came and its
 * subject, which a reply or forward quotes, without characters that hide or turn text around, and
 * for a forward, the names of its attachments that have such characters. Undefined when it isn't in
 * the mailbox. A draft counts as in Drafts, which the list starts with, so Homing never acts on one.
 */
async function toActOn(box: Mailbox, id: string, { attachments = false } = {}): Promise<(Quoting & { hidden: string[] }) | 'withheld' | undefined> {
  let placing: Record<string, unknown>;
  try {
    placing = emailIn(await box.get(`/v1.0/me/messages/${encodeURIComponent(id)}?$select=id,subject,receivedDateTime,sentDateTime,${placingFields}${attachments ? `&${attachmentNames}` : ''}`));
  } catch (error) {
    if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorInvalidIdMalformed', 'http_404'].includes(error.detail ?? '')) return undefined;
    throw error;
  }
  if ((await keptOf(box, [placing])).kept.length === 0) return 'withheld';
  const { from, at, subject } = summaryOf(placing);
  return { from, at, subject: subject && oneLine(subject), hidden: attachmentsOf(placing).hidden };
}

/** People as Graph takes recipients. */
const recipients = (parties: Party[]) => parties.map(({ name, address }) => ({ emailAddress: { ...(name && { name }), address } }));
const addressed = (addresses: string[]) => recipients(addresses.map((address) => ({ name: null, address })));

/**
 * Writes an email as a draft in the mailbox, never sending it: a new one, or a reply or forward of
 * an email that isn't on the never-read list, which Exchange makes with the thread quoted below the
 * text. The text goes as HTML in the one font Homing writes mail in, every character of it escaped
 * and laid out only as mail-format.ts reads it, with the mailbox's signature below it, if it gets one, and the images it shows as images
 * in the text: a new email's in the request that makes it, a reply's or forward's right after. Those
 * added on Cc or Bcc join whoever the draft has, and whom a reply is to go to instead take the place
 * of whom Exchange gave it, in one change. When either fails, the draft is
 * deleted, as far as Graph lets it, so none is left half written. Then Homing reads back its own draft: its recipients, subject, link and the attachments it takes along, and the
 * fingerprint sending checks it against, never keeping its text. A forward of an email with an
 * attachment whose name hides characters isn't written at all.
 */
async function compose(box: Mailbox, input: Compose): Promise<Composed | 'withheld' | undefined> {
  let quoting: Quoting | null = null;
  // The signature's images, shown in its HTML by their content ids, as images in the text.
  const images = (input.signature?.html ? input.signature.images : []).map((image, at) => ({
    '@odata.type': `#${fileAttachment}`,
    name: `signature-${at + 1}.${image.type.slice('image/'.length).replace('jpeg', 'jpg')}`,
    contentType: image.type,
    contentBytes: image.bytes.toString('base64'),
    contentId: image.id,
    isInline: true,
  }));
  let created: Record<string, unknown>;
  if (input.kind === 'new') {
    created = await box.change('POST', '/v1.0/me/messages', {
      subject: input.subject,
      body: { contentType: 'HTML', content: mailOfText(input.text, input.signature) },
      toRecipients: addressed(input.to),
      ccRecipients: addressed(input.cc),
      bccRecipients: addressed(input.bcc),
      // The signature's images with it, so the draft is never without them.
      ...(images.length && { attachments: images }),
    });
  } else {
    const found = await toActOn(box, input.email, { attachments: input.kind === 'forward' });
    if (found === undefined || found === 'withheld') return found;
    if (found.hidden.length) return { hidden: found.hidden };
    quoting = { from: found.from, at: found.at, subject: found.subject };
    const how = { reply: 'createReply', 'reply all': 'createReplyAll', forward: 'createForward' }[input.kind];
    created = await box.change('POST', `/v1.0/me/messages/${encodeURIComponent(input.email)}/${how}`, {
      comment: mailOfText(input.text, input.signature),
      ...(input.kind === 'forward' && { toRecipients: addressed(input.to) }),
    });
  }
  const id = created.id;
  if (typeof id !== 'string' || !graphIds.test(id)) throw new MicrosoftUnreachable('Graph');
  const path = `/v1.0/me/messages/${encodeURIComponent(id)}`;
  try {
    // A reply or forward takes only a comment as it's made, so the signature's images follow, one by one.
    if (input.kind !== 'new') for (const image of images) await box.change('POST', `${path}/attachments`, image);
    // A reply goes to whom the assistant names, when it names anyone, in place of whom Exchange gave it.
    const instead = input.kind !== 'new' && input.kind !== 'forward' && input.to.length > 0;
    if (input.kind !== 'new' && (instead || input.cc.length || input.bcc.length)) {
      // Whoever else the draft has stays exactly as Exchange gave them.
      const already = (value: unknown) => (Array.isArray(value) ? value : []);
      await box.change('PATCH', path, {
        ...(instead && { toRecipients: addressed(input.to) }),
        ccRecipients: [...already(created.ccRecipients), ...addressed(input.cc)],
        bccRecipients: [...already(created.bccRecipients), ...addressed(input.bcc)],
      });
    }
  } catch (error) {
    // A draft without its images or recipients isn't the email that was asked for: it goes, as far as Graph lets it.
    await box.change('DELETE', path).catch(() => undefined);
    throw error;
  }
  const draft = draftOf(await box.get(readDraft(id), [immutableIds, textBody]), input.from);
  await box.acted(draft.id, draft.link);
  return { draft, quoting };
}

/**
 * A draft as Graph gives it back, with its id and fingerprint, never its text, or it's no answer.
 * Names and its subject come without characters that hide or turn text around, as reading gives
 * them, and an address or file name that has them is said, since it wouldn't go as shown.
 */
function draftOf(body: Record<string, unknown>, account: string): Draft {
  if (typeof body.id !== 'string' || !graphIds.test(body.id)) throw new MicrosoftUnreachable('Graph');
  const attachments = attachmentsOf(body);
  const addresses = [body.toRecipients, body.ccRecipients, body.bccRecipients].flatMap((value) => (Array.isArray(value) ? value : []))
    .map((recipient) => (recipient as { emailAddress?: { address?: unknown } } | null)?.emailAddress?.address)
    .filter((address): address is string => typeof address === 'string' && hides(address))
    .map((address) => `the address <${oneLine(address)}>`);
  return {
    id: body.id,
    shown: fingerprintOfDraft(body, account),
    to: addressesOf(body.toRecipients),
    cc: addressesOf(body.ccRecipients),
    bcc: addressesOf(body.bccRecipients),
    subject: typeof body.subject === 'string' ? oneLine(body.subject) : null,
    attachments: attachments.all,
    link: outlookLink(body.webLink),
    hidden: [...addresses, ...attachments.hidden],
  };
}

/** The parts of what a draft's recipients would get, in the order its fingerprint has them. */
const draftParts = ['recipients', 'sender', 'subject', 'text', 'attachments'] as const;

/**
 * A draft's fingerprint: what its recipients would get, each part a SHA-256 hash of its own, so a
 * change in Outlook is told apart from Exchange or Outlook saving the draft again as it was, which
 * moves its change key: who it goes to, on To, Cc and Bcc, by address in any order or case; who it's
 * from, the account itself when it doesn't say, and who answers go to; its subject and its text by
 * their words, however they're spaced; and its files by name and size, with how many images are in
 * its text, not their names, sizes or placeholders in the text, which Outlook renames and re-encodes
 * whenever it saves a draft. Graph's answer without any of them is no answer. Its text is only
 * hashed, never kept.
 */
function fingerprintOfDraft(body: Record<string, unknown>, account: string): string {
  const text = body.body as { content?: unknown; contentType?: unknown } | null | undefined;
  const lists = [body.toRecipients, body.ccRecipients, body.bccRecipients, body.replyTo, body.attachments];
  const type = String(text?.contentType).toLowerCase();
  if (typeof text?.content !== 'string' || (type !== 'text' && type !== 'html') || !lists.every(Array.isArray)) throw new MicrosoftUnreachable('Graph');
  // Asked for as text; given as HTML all the same, it's compared by its words.
  const content = type === 'html' ? textOf(text.content) : text.content;
  const addressOf = (party: unknown) => {
    const address = (party as { emailAddress?: { address?: unknown } } | null)?.emailAddress?.address;
    if (typeof address !== 'string') throw new MicrosoftUnreachable('Graph');
    return address.toLowerCase();
  };
  const addresses = (value: unknown) => (value as unknown[]).map(addressOf).sort();
  const words = (value: string) => value.replace(/\s+/g, ' ').trim();
  const attachments = body.attachments as ({ name?: unknown; size?: unknown; isInline?: unknown } | null)[];
  const parts = [
    [addresses(body.toRecipients), addresses(body.ccRecipients), addresses(body.bccRecipients)],
    [body.from ? addressOf(body.from) : account.toLowerCase(), addresses(body.replyTo)],
    typeof body.subject === 'string' ? words(body.subject) : null,
    words(content.replace(/\[cid:[^\]]*\]/gi, ' ')),
    {
      files: attachments.filter((one) => one?.isInline !== true).map((one) => JSON.stringify([one?.name ?? null, one?.size ?? null])).sort(),
      images: attachments.filter((one) => one?.isInline === true).length,
    },
  ];
  return parts.map((part) => createHash('sha256').update(JSON.stringify(part)).digest('base64url').slice(0, 22)).join('.');
}

/** The parts two fingerprints of a draft differ in, by name, such as text. */
const changedIn = (was: string, now: string) => draftParts.filter((_, at) => was.split('.')[at] !== now.split('.')[at]);

/**
 * The attachments an email takes along, as Graph gives them when asked: each file by its name,
 * without characters that hide or turn text around, or without a name, and the names that have such
 * characters; and each image shown in its text, never by its name, which Outlook makes up.
 */
function attachmentsOf(body: Record<string, unknown>): { all: Attachment[]; hidden: string[] } {
  const given = Array.isArray(body.attachments) ? (body.attachments as ({ name?: unknown; isInline?: unknown } | null)[]) : [];
  const all: Attachment[] = [];
  const hidden: string[] = [];
  for (const one of given) {
    if (one?.isInline === true) {
      all.push({ name: null, inline: true });
      continue;
    }
    const name = typeof one?.name === 'string' ? one.name.trim() : '';
    if (hides(name)) hidden.push(`the attachment ${quoted(name)}`);
    all.push({ name: oneLine(name) || null, inline: false });
  }
  return { all, hidden };
}

/** A link Graph gave to an item in Outlook on the web, only when it's Outlook's own. */
function outlookLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /(^|\.)(outlook\.office\.com|outlook\.office365\.com|outlook\.live\.com)$/i.test(url.hostname) ? value : null;
  } catch {
    return null;
  }
}

/** The folders every mailbox has that mail.move files into, by their well-known names. */
const destinations = { archive: 'archive', inbox: 'inbox', deleted: 'deleteditems' } as const;
/** The folders Homing never moves an email into, by their well-known names: what's never sent, what's waiting to be, and junk. */
const neverInto = ['drafts', 'outbox', 'junkemail'];

/**
 * The folder an email is filed into: one every mailbox has, or one of the person's own by its path
 * from the top of the mailbox, each folder in it by its name. Never Drafts, Outbox or Junk Email, or
 * a folder in them, and never one that isn't there, since Homing doesn't make folders.
 */
async function folderTo(box: Mailbox, to: Destination): Promise<{ id: string; name: string } | { refused: string }> {
  if (typeof to === 'string') {
    const folder = await box.get(`/v1.0/me/mailFolders/${destinations[to]}?$select=id,displayName,parentFolderId`).catch(gone);
    if (!folder || typeof folder.id !== 'string') return { refused: `the mailbox has no ${to === 'deleted' ? 'Deleted Items' : to === 'archive' ? 'Archive' : 'Inbox'} folder` };
    return { id: folder.id, name: folderIn(folder).name };
  }
  const closed = await box.closed();
  const { on, missing } = await walk(box, to.path);
  if (on.some((folder) => closed.has(folder.id))) return { refused: 'Homing never moves an email into Drafts, Outbox or Junk Email, or a folder in them' };
  if (missing || !on.length) return { refused: `there's no folder ${quoted(to.path.join('/'))} in the mailbox, and Homing doesn't make folders` };
  return on.at(-1)!;
}

/**
 * The folders on a path from the top of the mailbox, or from within a folder, in turn: all of them,
 * or those before the first that isn't there, saying so, or those up to the first that stops it,
 * saying so, without asking for anything within that one.
 */
async function walk(
  box: Mailbox,
  path: string[],
  { within = 'msgfolderroot', stop }: { within?: string; stop?: (folder: { id: string }) => Promise<boolean> } = {},
): Promise<{ on: { id: string; name: string }[]; missing: boolean; stopped?: boolean }> {
  const on: { id: string; name: string }[] = [];
  for (const name of path) {
    const folder = await childNamed(box, on.at(-1)?.id ?? within, name);
    if (!folder) return { on, missing: true };
    on.push(folder);
    if (await stop?.(folder)) return { on, missing: false, stopped: true };
  }
  return { on, missing: false };
}

/** The folder of a name in another, by its name whatever its case, as Exchange matches it, or undefined when there's none. */
async function childNamed(box: Mailbox, within: string, name: string): Promise<{ id: string; name: string } | undefined> {
  const filter = encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`);
  const [folder] = pageOf(await box.get(`/v1.0/me/mailFolders/${encodeURIComponent(within)}/childFolders?$filter=${filter}&$select=id,displayName,parentFolderId`)).value;
  return folder && typeof folder.id === 'string' ? { id: folder.id, name: folderIn(folder).name } : undefined;
}

/**
 * Files an email that isn't on the never-read list into a folder, as its owner would. Its immutable
 * id stays the same in the folder it goes to. The folder's name, or why it can't go there.
 */
async function moveMail(box: Mailbox, { email, to }: { email: string; to: Destination }): Promise<{ folder: string } | { refused: string } | 'withheld' | undefined> {
  const found = await toActOn(box, email);
  if (found === undefined || found === 'withheld') return found;
  const folder = await folderTo(box, to);
  if ('refused' in folder) return folder;
  const moved = await box.change('POST', `/v1.0/me/messages/${encodeURIComponent(email)}/move`, { destinationId: folder.id });
  await box.acted(typeof moved.id === 'string' && graphIds.test(moved.id) ? moved.id : email, outlookLink(moved.webLink));
  return { folder: folder.name };
}

/** How many more of an email's conversation one move takes along at most. */
const takenAlong = 50;

/**
 * The rest of an email's conversation in the same folder as it now, which a move takes along: the
 * folder's name, the ids of the other emails of its conversation there that keptOf keeps, newest
 * first, as many as a move takes along, how many it left out as never read, and whether the folder
 * holds more of it than that. Graph lists the folder's own emails by their conversationId, with when
 * they arrived first in the filter, as it orders them only that way, following its next link within
 * the requests one use makes. Withheld when the email is never read, whose conversation Homing
 * doesn't look at, and undefined when it isn't in the mailbox.
 */
async function restOfThread(box: Mailbox, email: string): Promise<{ folder: string; others: string[]; withheld: number; more: boolean } | 'withheld' | undefined> {
  let placing: Record<string, unknown>;
  try {
    placing = emailIn(await box.get(`/v1.0/me/messages/${encodeURIComponent(email)}?$select=id,conversationId,${placingFields}`));
  } catch (error) {
    if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorInvalidIdMalformed', 'http_404'].includes(error.detail ?? '')) return undefined;
    throw error;
  }
  const [itself] = (await keptOf(box, [placing], { names: true, sent: false })).kept;
  if (!itself) return 'withheld';
  const { parentFolderId: folder, conversationId: conversation } = placing;
  const none = { folder: itself.folder ?? '', others: [], withheld: 0, more: false };
  if (typeof folder !== 'string' || typeof conversation !== 'string') return none;
  const filter = `receivedDateTime ge ${graphTime(new Date(0))} and conversationId eq '${conversation.replace(/'/g, "''")}'`;
  let link: string | undefined = `${messagesIn({ id: folder })}?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent('receivedDateTime desc')}&$top=${takenAlong + 1}&$select=${lineFields}`;
  const listed: Record<string, unknown>[] = [];
  while (link && listed.length <= takenAlong) {
    let page: ReturnType<typeof pageOf>;
    try {
      page = pageOf(await box.get(link));
    } catch (error) {
      if (error instanceof AskedEnough && listed.length) break;
      throw error;
    }
    // Only the folder's own, as Graph lists them, and never the email itself.
    listed.push(...page.value.filter((one) => one.parentFolderId === folder && one.id !== placing.id && one.id !== email));
    link = page.next;
  }
  const looked = listed.slice(0, takenAlong);
  const { kept } = await keptOf(box, looked);
  return { ...none, others: kept.map(({ message }) => message.id as string), withheld: looked.length - kept.length, more: listed.length > takenAlong || link !== undefined };
}

/** Marks an email that isn't on the never-read list as read or unread, and flags it, marks its flag done, or clears it. */
async function markMail(box: Mailbox, { email, ...marks }: { email: string } & Marks): Promise<{ marked: Marks } | 'withheld' | undefined> {
  const found = await toActOn(box, email);
  if (found === undefined || found === 'withheld') return found;
  const marked = await box.change('PATCH', `/v1.0/me/messages/${encodeURIComponent(email)}`, {
    ...(marks.read !== undefined && { isRead: marks.read }),
    ...(marks.flag && { flag: { flagStatus: { flagged: 'flagged', done: 'complete', none: 'notFlagged' }[marks.flag] } }),
  });
  await box.acted(email, outlookLink(marked.webLink));
  return { marked: marks };
}

/**
 * A draft as it is now, never its text: its fingerprint, whether it's still a draft, and if so,
 * where: in Drafts, where it waits for nothing, in the Outbox, where it's on its way, or elsewhere.
 * By its immutable id, which a sent copy keeps, so one sent is found in Sent Items. Undefined when
 * Graph doesn't have it.
 */
async function checkDraft(box: Mailbox, id: string, account: string): Promise<{ shown: string; draft: boolean; folder: 'drafts' | 'outbox' | 'elsewhere' } | undefined> {
  const found = await box.get(readDraft(id), [immutableIds, textBody]).catch(gone);
  if (!found) return undefined;
  if (typeof found.isDraft !== 'boolean' || (found.isDraft && typeof found.parentFolderId !== 'string')) throw new MicrosoftUnreachable('Graph');
  // Only those folders' own ids count; a folder Graph names another way is somewhere else.
  const folders = found.isDraft ? await box.draftFolders() : undefined;
  const folder = found.parentFolderId === folders?.drafts ? 'drafts' : found.parentFolderId === folders?.outbox ? 'outbox' : 'elsewhere';
  return { shown: fingerprintOfDraft(found, account), draft: found.isDraft, folder };
}

/**
 * Whether the owner took a draft over in Outlook, as it is now: sent, or on its way in the Outbox;
 * moved out of Drafts, Deleted Items included; changed and left in Drafts; or missing when Graph
 * doesn't have it, as while it's being sent, before its copy is in Sent Items. Undefined while it's
 * in Drafts as Homing wrote it.
 */
function takenOf(now: Awaited<ReturnType<typeof checkDraft>>, mail: OutgoingMail): Taken | 'missing' | undefined {
  if (!now) return 'missing';
  if (!now.draft || now.folder === 'outbox') return 'sent';
  if (now.folder === 'elsewhere') return 'gone';
  if (now.shown === mail.shown) return undefined;
  // Which parts, never what they say, so a change nobody made can be told from the journal.
  console.warn(`send: draft changed (${changedIn(mail.shown ?? '', now.shown).join(', ')})`);
  return 'kept';
}

/**
 * Why Graph refused to send a draft, in plain words, by its own code for why. Undefined when it
 * didn't refuse, as when it didn't answer, so whether it sent is checked instead.
 */
function sendRefusal(error: unknown): string | undefined {
  if (!(error instanceof MicrosoftRefused)) return undefined;
  if (error.signInAgain) return 'the account needs its owner to sign in to Microsoft again';
  switch (error.detail) {
    case 'ErrorAccessDenied':
      return 'Microsoft didn’t allow Homing to send from the account: the permission may have been withdrawn';
    case 'ErrorItemNotFound':
    case 'http_404':
      return 'the draft was gone from Outlook';
    case 'ErrorQuotaExceeded':
    case 'ErrorSubmissionQuotaExceeded':
    case 'ErrorMessageSubmissionBlocked':
      return 'Microsoft doesn’t let the account send more mail for now';
    case 'ErrorMessageSizeExceeded':
      return 'it’s larger than Microsoft lets the account send';
    case 'ErrorInvalidRecipients':
      return 'Microsoft found a recipient it can’t send to';
    default:
      return `Microsoft refused it (${error.detail ?? error.code})`;
  }
}

/** A page of a list as Graph documents it: its entries, each an object, and the link to the next, if there is one. Anything else is no answer. */
function pageOf(body: Record<string, unknown>): { value: Record<string, unknown>[]; next?: string } {
  const { value, '@odata.nextLink': next } = body;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'object' && entry !== null) || (next !== undefined && typeof next !== 'string')) {
    throw new MicrosoftUnreachable('Graph');
  }
  return { value, next };
}

/** A page of a list, as pageOf takes it, or undefined for anything else, such as one answer of a batch that isn't one. */
function pageIn(body: unknown): ReturnType<typeof pageOf> | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  try {
    return pageOf(body as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

/** One email as Graph gives it, with its id, one of Graph's, or it's no answer. */
function emailIn(body: Record<string, unknown>): Record<string, unknown> {
  if (typeof body.id !== 'string' || !graphIds.test(body.id)) throw new MicrosoftUnreachable('Graph');
  return body;
}

/** One folder as Graph gives it, with its id, or it's no answer. A folder without a name has an empty one. */
function folderIn(body: Record<string, unknown>): Folder {
  if (typeof body.id !== 'string') throw new MicrosoftUnreachable('Graph');
  return { name: typeof body.displayName === 'string' ? body.displayName : '', parent: typeof body.parentFolderId === 'string' ? body.parentFolderId : null };
}

function summaryOf(message: Record<string, unknown>): MailSummary {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
  const at = text(message.receivedDateTime) ?? text(message.sentDateTime);
  return {
    id: String(message.id ?? ''),
    conversation: text(message.conversationId),
    subject: text(message.subject),
    from: addressesOf([message.from])[0] ?? null,
    at: at && !Number.isNaN(Date.parse(at)) ? new Date(at) : null,
    preview: text(message.bodyPreview) ?? '',
  };
}

/** People as Graph gives them, each by name and address, without characters that hide or turn text around, as reading gives them. */
function addressesOf(recipients: unknown): Party[] {
  if (!Array.isArray(recipients)) return [];
  const plain = (value: unknown) => (typeof value === 'string' ? withoutHidden(value).trim() || null : null);
  return recipients.flatMap((recipient) => {
    const email = (recipient as { emailAddress?: { name?: unknown; address?: unknown } } | null)?.emailAddress;
    if (!email) return [];
    const name = plain(email.name);
    const address = plain(email.address);
    return name || address ? [{ name, address }] : [];
  });
}

/** What Homing reads of an event, never its text but where it's read, and when it is as Graph gives it in UTC. */
const eventFields = 'id,subject,start,end,isAllDay,originalStartTimeZone,location,organizer,isOrganizer,attendees,responseStatus,sensitivity,onlineMeeting,onlineMeetingProvider,bodyPreview,type,seriesMasterId,isCancelled,webLink';
/** What the never-read list and privacy go by: who organizes it and who's invited, whether it's private, and when it is. */
const eventPlacing = 'id,start,end,isAllDay,originalStartTimeZone,organizer,attendees,sensitivity,type';
/** Times in UTC, whatever the calendar's own time zone. */
const inUtc = 'outlook.timezone="UTC"';
/** An event's or a draft's text as Microsoft turns its HTML into text. */
const textBody = 'outlook.body-content-type="text"';
/** How many events a page of an agenda holds, and how many an agenda gives at most. */
const eventPage = 100;
export const eventsAtMost = 200;

/**
 * Searches the account's calendar with Microsoft's Search API, which finds events only in work and
 * school accounts, in its own order, for at most a few, without what's withheld: an event with
 * someone never read, or a private one, is left out, since even that it matches would say something
 * of it. Graph gives ordinary ids, translated as a mailbox search's are, then reads each found event
 * for who's on it, four at once. The words are the Search API's query language.
 */
export async function searchEvents(use: Calendar, words: string, top: number): Promise<ShownEvent[]> {
  const queryString = Array.from(words.toWellFormed().replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 255).join('');
  if (!queryString) return [];
  // A few more than shown, since what's withheld is left out.
  const answer = await use.post('/v1.0/search/query', { requests: [{ entityTypes: ['event'], query: { queryString }, from: 0, size: Math.min(top * 3, listLength) }] });
  const [found] = Array.isArray(answer.value) ? answer.value : [];
  const containers = (found as { hitsContainers?: unknown } | undefined)?.hitsContainers;
  if (!Array.isArray(containers)) throw new MicrosoftUnreachable('Graph');
  const hits = containers.flatMap((container) => {
    const listed = (container as { hits?: unknown } | null)?.hits;
    return Array.isArray(listed) ? listed : [];
  });
  const ids = await immutable(use, hits.map((hit) => ({ id: (hit as { hitId?: unknown } | null)?.hitId })));
  const events = await inTurn(ids, (one) => use.get(`/v1.0/me/events/${encodeURIComponent(one.id as string)}?$select=${eventFields}`, [immutableIds, inUtc]).then(eventIn, gone));
  return events.flatMap((event) => (event ? [shownOf(eventOf(event), use.never)] : [])).filter((event) => event.shown === 'whole').slice(0, top);
}

/**
 * Reads one event in the account's calendar by its immutable id, with its text, or undefined when
 * it isn't there any more. One with someone never read shows only as busy and a private one only
 * that it's private, and Homing doesn't ask for the text of either: who's on it comes first.
 */
export async function readEvent(use: Calendar, id: string): Promise<ShownEvent | undefined> {
  const path = `/v1.0/me/events/${encodeURIComponent(id)}`;
  try {
    const placing = shownOf(eventOf(eventIn(await use.get(`${path}?$select=${eventPlacing}`, [immutableIds, inUtc]))), use.never);
    if (placing.shown !== 'whole') return placing;
    // Microsoft turns the HTML into text, so nothing in it is fetched or run.
    return shownOf(eventOf(eventIn(await use.get(`${path}?$select=${eventFields},body`, [immutableIds, inUtc, textBody]))), use.never);
  } catch (error) {
    if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorInvalidIdMalformed', 'http_404'].includes(error.detail ?? '')) return undefined;
    throw error;
  }
}

/**
 * The account's agenda from one moment until another: Graph's calendar view, each occurrence of a
 * series on its own, by when it starts, without anyone's text, following Graph's own next link.
 * Each event once, at most so many, within the requests one use makes; when there are more than
 * that, it says so. What's withheld shows only when it is, and one whose time Homing can't read
 * comes last. An all-day event comes for the hours it reaches into those moments, whatever its
 * days, which Homing compares with the days asked about in their own time zone. Asking for less time
 * than one use has, in milliseconds, it asks for no page after that, and says there's more.
 */
export async function listEvents(use: Calendar, { from, until }: Window, asking = Infinity): Promise<Agenda> {
  const query = `startDateTime=${graphTime(from)}&endDateTime=${graphTime(until)}&$orderby=${encodeURIComponent('start/dateTime')}&$top=${eventPage}&$select=${eventFields}`;
  let link: string | undefined = `/v1.0/me/calendarView?${query}`;
  const events = new Map<string, ShownEvent>();
  let more = false;
  const started = Date.now();
  while (link) {
    if (events.size && Date.now() - started > asking) {
      more = true;
      break;
    }
    let page: ReturnType<typeof pageOf>;
    try {
      page = pageOf(await use.get(link, [immutableIds, inUtc]));
    } catch (error) {
      if (!(error instanceof AskedEnough)) throw error;
      more = true;
      break;
    }
    for (const entry of page.value) {
      // Every one an event, or it's no answer. One whose time Homing can't read is still one, shown last.
      // One whose id isn't one of Graph's is no answer, and left out, as a mailbox leaves out such an email.
      if (typeof entry.id === 'string' && !graphIds.test(entry.id)) continue;
      const event = eventOf(eventIn(entry));
      if (!events.has(event.id)) events.set(event.id, shownOf(event, use.never));
    }
    link = page.next;
    if (events.size >= eventsAtMost) {
      more = events.size > eventsAtMost || link !== undefined;
      break;
    }
  }
  const startOf = (event: ShownEvent) => event.start?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...events.values()].sort((a, b) => startOf(a) - startOf(b));
  return { events: ordered.slice(0, eventsAtMost), more };
}

/** One event as Graph gives it, with its id, or it's no answer. */
const eventIn = emailIn;

/**
 * Windows' time zones, by the names Graph gives and takes for them, each with the one IANA time zone
 * Graph documents beside it, which creating and changing an event take too
 * (https://learn.microsoft.com/graph/api/resources/datetimetimezone). Graph says those may not take
 * every zone, so Homing names only these, or UTC.
 */
const windowsZones: Record<string, string> = {
  'Dateline Standard Time': 'Etc/GMT+12', 'UTC-11': 'Etc/GMT+11', 'Hawaiian Standard Time': 'Pacific/Honolulu', 'Alaskan Standard Time': 'America/Anchorage',
  'Pacific Standard Time (Mexico)': 'America/Santa_Isabel', 'Pacific Standard Time': 'America/Los_Angeles', 'US Mountain Standard Time': 'America/Phoenix',
  'Mountain Standard Time (Mexico)': 'America/Chihuahua', 'Mountain Standard Time': 'America/Denver', 'Central America Standard Time': 'America/Guatemala',
  'Central Standard Time': 'America/Chicago', 'Central Standard Time (Mexico)': 'America/Mexico_City', 'Canada Central Standard Time': 'America/Regina',
  'SA Pacific Standard Time': 'America/Bogota', 'Eastern Standard Time': 'America/New_York', 'US Eastern Standard Time': 'America/Indiana/Indianapolis',
  'Venezuela Standard Time': 'America/Caracas', 'Paraguay Standard Time': 'America/Asuncion', 'Atlantic Standard Time': 'America/Halifax',
  'Central Brazilian Standard Time': 'America/Cuiaba', 'SA Western Standard Time': 'America/La_Paz', 'Pacific SA Standard Time': 'America/Santiago',
  'Newfoundland Standard Time': 'America/St_Johns', 'E. South America Standard Time': 'America/Sao_Paulo', 'Argentina Standard Time': 'America/Argentina/Buenos_Aires',
  'SA Eastern Standard Time': 'America/Cayenne', 'Greenland Standard Time': 'America/Godthab', 'Montevideo Standard Time': 'America/Montevideo',
  'Bahia Standard Time': 'America/Bahia', 'UTC-02': 'Etc/GMT+2', 'Azores Standard Time': 'Atlantic/Azores', 'Cape Verde Standard Time': 'Atlantic/Cape_Verde',
  'Morocco Standard Time': 'Africa/Casablanca', UTC: 'Etc/GMT', 'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin', 'Central Europe Standard Time': 'Europe/Budapest', 'Romance Standard Time': 'Europe/Paris',
  'Central European Standard Time': 'Europe/Warsaw', 'W. Central Africa Standard Time': 'Africa/Lagos', 'Namibia Standard Time': 'Africa/Windhoek',
  'GTB Standard Time': 'Europe/Bucharest', 'Middle East Standard Time': 'Asia/Beirut', 'Egypt Standard Time': 'Africa/Cairo', 'Syria Standard Time': 'Asia/Damascus',
  'South Africa Standard Time': 'Africa/Johannesburg', 'FLE Standard Time': 'Europe/Kyiv', 'Turkey Standard Time': 'Europe/Istanbul', 'Israel Standard Time': 'Asia/Jerusalem',
  'Jordan Standard Time': 'Asia/Amman', 'Arabic Standard Time': 'Asia/Baghdad', 'Kaliningrad Standard Time': 'Europe/Kaliningrad', 'Arab Standard Time': 'Asia/Riyadh',
  'E. Africa Standard Time': 'Africa/Nairobi', 'Iran Standard Time': 'Asia/Tehran', 'Arabian Standard Time': 'Asia/Dubai', 'Azerbaijan Standard Time': 'Asia/Baku',
  'Russian Standard Time': 'Europe/Moscow', 'Mauritius Standard Time': 'Indian/Mauritius', 'Georgian Standard Time': 'Asia/Tbilisi', 'Caucasus Standard Time': 'Asia/Yerevan',
  'Afghanistan Standard Time': 'Asia/Kabul', 'Pakistan Standard Time': 'Asia/Karachi', 'India Standard Time': 'Asia/Kolkata', 'Sri Lanka Standard Time': 'Asia/Colombo',
  'Nepal Standard Time': 'Asia/Kathmandu', 'Bangladesh Standard Time': 'Asia/Dhaka', 'Ekaterinburg Standard Time': 'Asia/Yekaterinburg', 'SE Asia Standard Time': 'Asia/Bangkok',
  'N. Central Asia Standard Time': 'Asia/Novosibirsk', 'China Standard Time': 'Asia/Shanghai', 'North Asia Standard Time': 'Asia/Krasnoyarsk',
  'Singapore Standard Time': 'Asia/Singapore', 'W. Australia Standard Time': 'Australia/Perth', 'Taipei Standard Time': 'Asia/Taipei',
  'Ulaanbaatar Standard Time': 'Asia/Ulaanbaatar', 'North Asia East Standard Time': 'Asia/Irkutsk', 'Tokyo Standard Time': 'Asia/Tokyo', 'Korea Standard Time': 'Asia/Seoul',
  'Cen. Australia Standard Time': 'Australia/Adelaide', 'AUS Central Standard Time': 'Australia/Darwin', 'E. Australia Standard Time': 'Australia/Brisbane',
  'AUS Eastern Standard Time': 'Australia/Sydney', 'West Pacific Standard Time': 'Pacific/Port_Moresby', 'Tasmania Standard Time': 'Australia/Hobart',
  'Yakutsk Standard Time': 'Asia/Yakutsk', 'Central Pacific Standard Time': 'Pacific/Guadalcanal', 'Vladivostok Standard Time': 'Asia/Vladivostok',
  'New Zealand Standard Time': 'Pacific/Auckland', 'UTC+12': 'Etc/GMT-12', 'Fiji Standard Time': 'Pacific/Fiji', 'Magadan Standard Time': 'Asia/Magadan',
  'Tonga Standard Time': 'Pacific/Tongatapu', 'Samoa Standard Time': 'Pacific/Apia', 'Line Islands Standard Time': 'Pacific/Kiritimati',
};
const graphZones = Object.values(windowsZones).filter(isZone);

/** A time zone as Graph names an event's, Windows' name or an IANA one, by its IANA name, or null when Homing doesn't know it. */
function ianaOf(zone: string | null): string | null {
  if (!zone) return null;
  if (/^(tzone:\/\/Microsoft\/Utc|Etc\/UTC)$/i.test(zone)) return 'UTC';
  const named = windowsZones[zone] ?? zone;
  return isZone(named) ? named : null;
}

/**
 * The time zone Homing names to Graph for an event in a zone: the zone itself where Graph documents
 * it, and otherwise one Graph documents that's as far from UTC at the event's start and end, so its
 * times and days are the same: first one that's so in winter and summer too, such as Europe/Berlin
 * for Europe/Oslo, then any. UTC without one.
 */
export function graphZone(zone: string | undefined, start: Date, end: Date): string {
  if (!zone) return 'UTC';
  if (graphZones.includes(zone)) return zone;
  const year = start.getUTCFullYear();
  const always = [start, end, new Date(Date.UTC(year, 0, 15)), new Date(Date.UTC(year, 6, 15))];
  const same = (other: string, moments: Date[]) => moments.every((at) => offsetIn(other, at) === offsetIn(zone, at));
  return graphZones.find((other) => same(other, always)) ?? graphZones.find((other) => same(other, [start, end])) ?? 'UTC';
}

/**
 * An event as Graph takes it, made or changed: what the change says, each part left out staying as
 * it is. Its times as their wall time in the zone the change names, or else in the event's own, as
 * Graph named it, so moving a meeting keeps its zone, or in UTC; its text as plain text, which goes as
 * written; everyone invited by address alone, with the rooms booked kept as rooms; and a Teams link as
 * Graph makes one.
 */
function eventBody(change: EventChange, own: string | null = null): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (change.subject !== undefined) body.subject = change.subject;
  if (change.start !== undefined && change.end !== undefined) {
    const [start, end] = [new Date(change.start), new Date(change.end)];
    const kept = change.zone ? null : ianaOf(own);
    let named = graphZone(change.zone ?? kept ?? undefined, start, end);
    let zone = named;
    // Graph takes Windows' names as they are, so an event keeps its own by name, with the wall time in the IANA zone beside it.
    if (kept && own && windowsZones[own]) [named, zone] = [own, kept];
    body.start = { dateTime: wallTime(start, zone), timeZone: named };
    body.end = { dateTime: wallTime(end, zone), timeZone: named };
    body.isAllDay = change.allDay === true;
  }
  if (change.where !== undefined) body.location = { displayName: change.where };
  if (change.text !== undefined) body.body = { contentType: 'text', content: change.text };
  if (change.teams !== undefined) Object.assign(body, { isOnlineMeeting: change.teams }, change.teams && { onlineMeetingProvider: 'teamsForBusiness' });
  if (change.attendees !== undefined || change.optional !== undefined) {
    const invited = (addresses: string[] | undefined, type: 'required' | 'optional' | 'resource') => (addresses ?? []).map((address) => ({ emailAddress: { address }, type }));
    body.attendees = [...invited(change.attendees, 'required'), ...invited(change.optional, 'optional'), ...invited(change.rooms, 'resource')];
  }
  if (change.showAs !== undefined) body.showAs = change.showAs;
  return body;
}

const eventPath = (id: string) => `/v1.0/me/events/${encodeURIComponent(id)}`;

/**
 * An event as it is now, read for acting on it, with its text and how the person shows, or undefined
 * when it isn't there. Who's on it and whether it's private come first, as for `read`: of one Homing
 * withholds, it reads nothing more.
 */
async function eventNow(use: Calendar, id: string): Promise<CalendarEvent | undefined> {
  try {
    const placing = eventOf(eventIn(await use.get(`${eventPath(id)}?$select=${eventPlacing}`, [immutableIds, inUtc])));
    if (shownOf(placing, use.never).shown !== 'whole') return placing;
    return eventOf(eventIn(await use.get(`${eventPath(id)}?$select=${eventFields},showAs,body`, [immutableIds, inUtc, textBody])));
  } catch (error) {
    if (error instanceof MicrosoftRefused && ['ErrorItemNotFound', 'ErrorInvalidIdMalformed', 'http_404'].includes(error.detail ?? '')) return undefined;
    throw error;
  }
}

/**
 * The event an action is about, as Homing shows it, so one withheld shows only when it is and nothing
 * is done with it, and what approving a change to it checks against. Undefined when it isn't there.
 */
async function eventToActOn(use: Calendar, id: string): Promise<{ event: ShownEvent; shown: string } | undefined> {
  const event = await eventNow(use, id);
  return event && { event: shownOf(event, use.never), shown: fingerprintOf(event) };
}

/**
 * Makes, changes, cancels or answers an event, once: a new one with the id Homing made it with, which
 * Graph also takes as a promise to make it once; a change; a cancellation, which tells those invited,
 * or, for an event nobody's invited to, deleting it, which Outlook keeps in Deleted Items; or an
 * answer, which goes to its organizer.
 */
async function sendEvent(use: Calendar, held: OutgoingEvent): Promise<Sent> {
  if (held.what === 'invitation') {
    const made = await use.change('POST', '/v1.0/me/events', { ...eventBody(held.change ?? {}), transactionId: held.shown });
    if (typeof made.id !== 'string' || !made.id) throw new MicrosoftUnreachable('Graph');
    // Made all the same with an id that isn't one of Graph's, which names nothing.
    return { id: graphIds.test(made.id) ? made.id : null, link: outlookLink(made.webLink) };
  }
  const id = held.event ?? '';
  if (!graphIds.test(id)) throw new MicrosoftRefused('graph_refused', 'ErrorInvalidIdMalformed');
  if (held.what === 'update') {
    const changed = await use.change('PATCH', eventPath(id), eventBody(held.change ?? {}, held.zone));
    return { id, link: outlookLink(changed.webLink) ?? held.link };
  }
  if (held.what === 'cancellation') {
    if (held.attendees.length + held.optional.length + held.rooms.length > 0) await use.change('POST', `${eventPath(id)}/cancel`, { comment: held.text });
    else await use.change('DELETE', eventPath(id));
    return { id, link: null };
  }
  const how = { accept: 'accept', tentative: 'tentativelyAccept', decline: 'decline' }[held.answer ?? 'accept'];
  await use.change('POST', `${eventPath(id)}/${how}`, { comment: held.text, sendResponse: true });
  return { id, link: held.link };
}

/**
 * Whether what Homing sent shows in the calendar, by looking, never by sending again: a new event by
 * the id Homing made it with, in a calendar view around when it is, page by page up to a bound; a
 * change once the event has it; a cancellation once the event's gone; an answer once it's the
 * person's. While it doesn't show, Homing waits and then can't tell, never counting it as not sent,
 * since a calendar may show what was sent late, or not as it went. Undefined when Homing can't tell
 * now, as when the event it changed or answered is gone, or a change has a part it can't compare.
 */
async function wentEvent(use: Calendar, held: OutgoingEvent): Promise<Sent | { waiting: null } | undefined> {
  const notYet = { waiting: null };
  if (held.what === 'invitation') {
    if (!held.start || !held.end) return undefined;
    const [from, until] = [new Date(Date.parse(held.start) - 60_000), new Date(Date.parse(held.end) + 60_000)];
    let link: string | undefined = `/v1.0/me/calendarView?startDateTime=${graphTime(from)}&endDateTime=${graphTime(until)}&$top=${eventPage}&$select=id,transactionId,webLink`;
    for (let pages = 0; link; pages++) {
      if (pages === pagesAtMost) return undefined;
      let page: ReturnType<typeof pageOf>;
      try {
        page = pageOf(await use.get(link, [immutableIds, inUtc]));
      } catch (error) {
        if (error instanceof AskedEnough) return undefined;
        throw error;
      }
      const made = page.value.find((event) => event.transactionId === held.shown && typeof event.id === 'string' && event.id);
      if (made) return { id: graphIds.test(made.id as string) ? (made.id as string) : null, link: outlookLink(made.webLink) };
      link = page.next;
    }
    return notYet;
  }
  const id = held.event ?? '';
  const now = await eventNow(use, id);
  if (!now) return held.what === 'cancellation' || held.answer === 'decline' ? { id, link: null } : undefined;
  if (held.what === 'update') {
    const changed = hasChange(now, held.change ?? {});
    return changed === undefined ? undefined : changed ? { id, link: now.link } : notYet;
  }
  if (held.what === 'cancellation') return notYet;
  const answered: Record<string, Answer> = { accept: 'accepted', tentative: 'tentative', decline: 'declined' };
  return now.answer === answered[held.answer ?? 'accept'] ? { id, link: now.link } : notYet;
}

/**
 * Why what waits can't go as it was shown, in plain words for the person: an invitation whose start
 * passed, or an event that's gone, withheld now, or changed since in what others see of it.
 */
async function checkEvent(use: Calendar, held: OutgoingEvent, assistant: string): Promise<string | undefined> {
  if (held.what === 'invitation') return startPassed(held) ? 'Its start passed before you approved it, so Homing didn’t make it, and nobody was invited.' : undefined;
  const now = await eventNow(use, held.event ?? '');
  if (!now) return 'It isn’t in your calendar any more, so nothing was sent.';
  if (shownOf(now, use.never).shown !== 'whole') return 'It’s private now, or organized by or with someone on your never-read list, so Homing won’t change or answer it. Nothing was sent.';
  if (fingerprintOf(now) !== held.shown) return `It changed in Outlook after ${assistant} proposed this, so Homing won’t send it. Ask ${assistant} again if you still want it.`;
  return undefined;
}

/** Why Graph refused a change to the calendar, in plain words, or undefined when it didn't refuse, as when it didn't answer. */
function eventRefusal(error: unknown): string | undefined {
  if (!(error instanceof MicrosoftRefused)) return undefined;
  if (error.signInAgain) return 'the account needs its owner to sign in to Microsoft again';
  switch (error.detail) {
    case 'ErrorAccessDenied':
      return 'Microsoft didn’t allow Homing to change the calendar: the permission may have been withdrawn';
    case 'ErrorItemNotFound':
    case 'http_404':
      return 'the event was gone from the calendar';
    case 'ErrorInvalidRecipients':
      return 'Microsoft found someone invited it can’t send to';
    default:
      return `Microsoft refused it (${error.detail ?? error.code})`;
  }
}

/**
 * Does at once, as one use, what only the person gets: makes, changes or deletes their own event, or
 * answers an invitation only they decide. When Graph didn't answer, it looks once whether it was done,
 * never doing it again. Records the event it acted on.
 */
async function actAtOnce(use: Calendar, held: OutgoingEvent): Promise<Sent> {
  let done: Sent;
  try {
    done = await sendEvent(use, held);
  } catch (error) {
    if (!(error instanceof MicrosoftUnreachable)) throw error;
    const went = await wentEvent(use, held).catch(() => undefined);
    if (!went || 'waiting' in went) throw error;
    done = went;
  }
  if (done.id !== null) await use.acted(done.id, done.link);
  return done;
}

/**
 * The free and busy times of up to 20 people, as their organization's calendars give them to the
 * account, in UTC: when each is busy, tentatively, away or working elsewhere, never what or where,
 * even when Graph gives that. Someone it can't tell about, such as an address outside the
 * organization, has none, and so has someone with any time Homing can't read as one in UTC, or any
 * status but those and free, so nobody shows as free when they may not be.
 */
async function freeBusy(use: Calendar, { people, from, until }: { people: string[] } & Window): Promise<Schedule[]> {
  const answer = await use.post('/v1.0/me/calendar/getSchedule', {
    schedules: people,
    startTime: { dateTime: wallTime(from, 'UTC'), timeZone: 'UTC' },
    endTime: { dateTime: wallTime(until, 'UTC'), timeZone: 'UTC' },
    availabilityViewInterval: 30,
  });
  if (!Array.isArray(answer.value)) throw new MicrosoftUnreachable('Graph');
  const statuses: Record<string, NonNullable<Schedule['busy']>[number]['status']> = { busy: 'busy', tentative: 'tentative', oof: 'away', workingElsewhere: 'elsewhere' };
  const at = (value: unknown) => {
    const { dateTime, timeZone } = (value ?? {}) as { dateTime?: unknown; timeZone?: unknown };
    const parsed = typeof dateTime === 'string' && timeZone === 'UTC' ? new Date(`${dateTime.replace(/Z$/, '')}Z`) : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
  };
  return people.map((address) => {
    const found = (answer.value as Record<string, unknown>[]).find((one) => typeof one?.scheduleId === 'string' && one.scheduleId.toLowerCase() === address.toLowerCase());
    if (!found || found.error || !Array.isArray(found.scheduleItems)) return { address, busy: null };
    const items = (found.scheduleItems as Record<string, unknown>[]).filter((item) => item?.status !== 'free');
    const busy = items.flatMap((item) => {
      const status = typeof item?.status === 'string' ? statuses[item.status] : undefined;
      const [start, end] = [at(item?.start), at(item?.end)];
      return status && start && end ? [{ status, start, end }] : [];
    });
    // One busy time Homing can't read and they may be busy whenever: it can't tell.
    if (busy.length < items.length) return { address, busy: null };
    return { address, busy: busy.sort((a, b) => a.start.getTime() - b.start.getTime()) };
  });
}

/** A day, in milliseconds. */
const dayLength = 24 * 60 * 60 * 1000;

/**
 * An event as Graph gives it, with its times in UTC, as Homing asks for them, or none where a time
 * isn't one or comes in another zone. Graph gives an all-day event's days as midnight in its own time
 * zone, such as 2027-01-07T23:00Z for 8 January in W. Europe, so its days are the dates there, where
 * Homing knows that zone, and otherwise the nearest midnights in UTC, which holds for every zone within
 * twelve hours of it.
 */
function eventOf(body: Record<string, unknown>): CalendarEvent {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const allDay = body.isAllDay === true;
  const zone = text(body.originalStartTimeZone);
  const iana = ianaOf(zone);
  const own = allDay ? iana : null;
  const at = (value: unknown) => {
    const { dateTime, timeZone } = (value ?? {}) as { dateTime?: unknown; timeZone?: unknown };
    if (typeof dateTime !== 'string' || timeZone !== 'UTC') return null;
    const parsed = new Date(`${dateTime.replace(/Z$/, '')}Z`);
    if (Number.isNaN(parsed.getTime())) return null;
    return allDay && !own ? new Date(Math.round(parsed.getTime() / dayLength) * dayLength) : parsed;
  };
  const [start, end] = [at(body.start), at(body.end)];
  const answerOf = (value: unknown): Answer => {
    const response = (value as { response?: unknown } | null)?.response;
    return response === 'organizer' ? 'organizer' : response === 'accepted' ? 'accepted' : response === 'tentativelyAccepted' ? 'tentative' : response === 'declined' ? 'declined' : 'none';
  };
  const attendees = Array.isArray(body.attendees) ? body.attendees : [];
  const join = (body.onlineMeeting as { joinUrl?: unknown } | null)?.joinUrl;
  const showAs = ['free', 'tentative', 'busy', 'oof', 'workingElsewhere'].includes(body.showAs as string) ? (body.showAs as ShowAs) : null;
  return {
    id: String(body.id ?? ''),
    subject: text(body.subject),
    start,
    end,
    allDay,
    days: allDay && start ? daysIn(start, end, own) : null,
    zone,
    iana,
    where: text((body.location as { displayName?: unknown } | null)?.displayName),
    organizer: addressesOf([body.organizer])[0] ?? null,
    attendees: attendees.flatMap((attendee) => {
      const type = (attendee as { type?: unknown }).type;
      return addressesOf([attendee]).map((party) => ({ ...party, answer: answerOf((attendee as { status?: unknown }).status), ...(type === 'optional' && { optional: true }), ...(type === 'resource' && { room: true }) }));
    }),
    showAs,
    // Graph may say none of an event its owner made with nobody invited: whoever organizes it decides.
    answer: body.isOrganizer === true ? 'organizer' : answerOf(body.responseStatus),
    join: typeof join === 'string' && /^https:\/\//.test(join) ? { link: join, teams: body.onlineMeetingProvider === 'teamsForBusiness' } : null,
    text: (() => {
      const { contentType, content } = (body.body ?? {}) as { contentType?: unknown; content?: unknown };
      return typeof content !== 'string' ? null : contentType === 'html' ? textOf(content) : content;
    })(),
    preview: text(body.bodyPreview) ?? '',
    // Outlook's private and confidential both keep an event from others who see the calendar.
    private: body.sensitivity === 'private' || body.sensitivity === 'confidential',
    series: body.type === 'seriesMaster',
    occurrenceOf: body.type === 'occurrence' || body.type === 'exception' ? text(body.seriesMasterId) : null,
    cancelled: body.isCancelled === true,
    link: outlookLink(body.webLink),
  };
}

/**
 * HTML as plain text, for an email Microsoft gives as HTML all the same: its words and line breaks,
 * without tags, scripts, styles or anything to fetch.
 */
export function textOf(html: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return html
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== '#') return entities[name.toLowerCase()] ?? whole;
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Calls Microsoft Graph with the account's token, at a path, or at a link Graph gave, such as the
 * next page of a list, only when it's Graph's own, so the token never goes anywhere else. With a
 * body, it posts that as JSON, to ask something that changes nothing, such as translating ids. A
 * change, posted, patched or deleted, goes only to a path of the account's own, /v1.0/me/…, never to
 * a link, and may be answered with nothing, as sending a draft is.
 */
async function graph(
  settings: MicrosoftSettings,
  access: string,
  path: string,
  { prefer = [], body: asked, change, signal }: { prefer?: string[]; body?: unknown; change?: 'POST' | 'PATCH' | 'DELETE'; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  if (!path.startsWith('/') && !path.startsWith(`${settings.graph}/`)) throw new MicrosoftRefused('graph_refused', 'foreign_link');
  if (change && !path.startsWith('/v1.0/me/')) throw new MicrosoftRefused('graph_refused', 'not_own');
  let response: Response;
  let text: string;
  try {
    const headers = new Headers({ authorization: `Bearer ${access}`, accept: 'application/json' });
    for (const preference of prefer) headers.append('prefer', preference);
    if (asked !== undefined) headers.set('content-type', 'application/json');
    // The whole answer, within Homing's time limit and fifteen seconds.
    response = await fetch(path.startsWith('/') ? `${settings.graph}${path}` : path, {
      headers,
      ...((asked !== undefined || change) && { method: change ?? 'POST', ...(asked !== undefined && { body: JSON.stringify(asked) }) }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
    text = await response.text();
  } catch {
    throw new MicrosoftUnreachable('Graph');
  }
  const body = objectIn(text);
  if (response.ok) {
    // A change Graph took without an answer, such as sending a draft.
    if (change && !body && !text.trim()) return {};
    // An answer cut short, or anything but a JSON object, is no answer.
    if (!body) throw new MicrosoftUnreachable('Graph');
    return body;
  }
  const wait = Number(response.headers.get('retry-after'));
  if (response.status >= 500 || response.status === 429) throw new MicrosoftUnreachable('Graph', wait > 0 ? Math.min(Math.ceil(wait), 3600) : undefined);
  const error = body?.error as { code?: unknown } | undefined;
  const code = typeof error?.code === 'string' ? error.code : `http_${response.status}`;
  // An account without an Exchange Online mailbox, such as one only for signing in.
  if (path === '/v1.0/me/mailFolders/inbox?$select=id' && (response.status === 404 || code === 'MailboxNotEnabledForRESTAPI')) throw new MicrosoftRefused('no_mailbox', code);
  throw new MicrosoftRefused('graph_refused', code);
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

interface TokenAnswer {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  id_token?: unknown;
  scope?: unknown;
}

/** Calls Microsoft's token endpoint as this app. Its answer is never logged, and nor is the request. */
async function token(settings: MicrosoftSettings, body: Record<string, string>): Promise<TokenAnswer> {
  const url = `${settings.login}/${encodeURIComponent(settings.tenant)}/oauth2/v2.0/token`;
  const form = new URLSearchParams({ client_id: settings.clientId, ...body, ...(await clientCredential(settings, url)) });
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new MicrosoftUnreachable('signing in');
  }
  const answer = (await response.json().catch(() => ({}))) as TokenAnswer & { error?: unknown; error_codes?: unknown };
  if (response.ok) return answer;
  if (response.status >= 500 || response.status === 429) throw new MicrosoftUnreachable('signing in');
  // Microsoft's own number for the reason, such as AADSTS70008 for an expired code, helps whoever runs Homing.
  const number = Array.isArray(answer.error_codes) && typeof answer.error_codes[0] === 'number' ? `AADSTS${answer.error_codes[0]}` : undefined;
  throw new MicrosoftRefused(typeof answer.error === 'string' ? answer.error : `http_${response.status}`, number);
}

/**
 * How Homing proves it is the app. With a certificate: a short-lived assertion signed with its
 * private key, naming the certificate by its SHA-256 thumbprint, for this token endpoint only.
 */
async function clientCredential(settings: MicrosoftSettings, tokenUrl: string): Promise<Record<string, string>> {
  if ('secret' in settings.credential) return { client_secret: settings.credential.secret };
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: 'PS256', typ: 'JWT', 'x5t#S256': settings.credential.thumbprint })
    .setIssuer(settings.clientId)
    .setSubject(settings.clientId)
    .setAudience(tokenUrl)
    .setJti(randomUUID())
    .setNotBefore(now)
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(settings.credential.key);
  return { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion };
}

function tokensOf(answer: TokenAnswer, previousRefresh?: string): Tokens {
  const refresh = typeof answer.refresh_token === 'string' && answer.refresh_token ? answer.refresh_token : previousRefresh;
  if (typeof answer.access_token !== 'string' || !answer.access_token || !refresh) throw new MicrosoftRefused('no_tokens');
  const seconds = typeof answer.expires_in === 'number' ? answer.expires_in : Number(answer.expires_in);
  return { access: answer.access_token, refresh, expiresAt: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000) };
}

const directoryId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The ID token's claims, once they're shown to be for this app, this attempt, and from Microsoft. */
function idTokenClaims(settings: MicrosoftSettings, idToken: unknown, nonce: string): { tid: string; oid: string; username: string | null } {
  let claims: Record<string, unknown>;
  try {
    claims = decodeJwt(String(idToken));
  } catch {
    throw new MicrosoftRefused('invalid_id_token');
  }
  const { aud, iss, tid, oid, exp } = claims;
  const fits =
    aud === settings.clientId &&
    claims.nonce === nonce &&
    typeof tid === 'string' && directoryId.test(tid) &&
    typeof oid === 'string' && oid.length > 0 &&
    iss === `${settings.login}/${tid}/v2.0` &&
    typeof exp === 'number' && exp * 1000 > Date.now() - 5 * 60_000 &&
    // A Homing set up for one directory takes accounts from that one only.
    (!directoryId.test(settings.tenant) || tid.toLowerCase() === settings.tenant.toLowerCase());
  if (!fits) throw new MicrosoftRefused('invalid_id_token');
  const username = [claims.preferred_username, claims.email].find((value) => typeof value === 'string' && value.trim()) as string | undefined;
  return { tid: tid.toLowerCase(), oid, username: username?.trim() ?? null };
}

/** The permissions Microsoft granted, as Homing names them: Mail.Read rather than its Graph address. */
function grantedScopes(scope: unknown): string[] {
  const named = new Map([...scopes, ...acting].map((name) => [name.toLowerCase(), name]));
  return String(scope ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((value) => value.replace(/^https:\/\/graph\.microsoft\.com\//i, ''))
    .map((value) => named.get(value.toLowerCase()) ?? value);
}
