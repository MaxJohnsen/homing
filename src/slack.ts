// Slack, as a chat (spec §7), as a connector (connectors.ts). Each person sets up
// a Slack app of their own, inside the workspace they connect, from the
// manifest Homing fills in, which keeps Slack's limits for internal apps: an
// app installed outside the workspace it was made in gets one request a
// minute. They paste back its Client ID and Client Secret, which Homing keeps
// sealed (connections.ts). A person signs in on Slack's own page and allows it
// to read as them, with user scopes only: no bot, no events, and nothing that
// writes until they let Homing act for them, which lets it post a message they
// approve, once. The sign-in is OAuth v2 without PKCE or token rotation, so its token
// lasts until the person removes the app; Homing keeps it as both of a
// sign-in's tokens, good for a day, and asks Slack whether it still works once
// a day and whenever Slack refuses it, which needs nothing of the app. Then
// Slack's Web API reads a message with its thread, or with the ten before it,
// its markup made readable and people and conversations by name, which Homing
// remembers for a while, withholds the conversations on the person's
// never-read list, finds messages by words with Slack's search for assistants,
// which Homing shows and forgets, and posts what the person approved, escaped
// so it mentions nobody, in a channel, in answer to a message, or to someone
// by their name, opening the direct message with them only then, looking for
// it after an answer that never came rather than posting again. What waits to
// be posted waits a day, and ends sooner once the person wrote there
// themselves or the message it answers changed, which a look tells on Slack's
// own clock, counting what others wrote there meanwhile. What waits for the
// person there is what Slack itself marks, in the two lists it documents for a
// user token: the direct messages it marks something unread in, each asked for
// its read state, since no list of them gives it, within a share of Slack's
// limit that leaves most of it to reading and sending, and never marked read;
// and the messages they saved for later, soonest due first. What's about
// messaging in general is in chat.ts.

import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { addresseeSaid, amongSaid, answerLands, chat, chatParts, chatWaits, directsSaid, hitFound, messageFound, messageItem, messageRefused, messageRevised, messageWaits, neverReadConversation, openingOf, overdue, type Addressee, type Conversation, type Hit, type Message, type MessageAsked, type OutgoingMessage, type Writer } from './chat.ts';
import type { Access, Action, AskedAbout, Client, Connector, Found, Grant, Item, Listed as Entry, NeverRead, Nowhere, Party, Sends, Sent, Since, Taken, Tokens, Waits } from './connectors.ts';
import { oneLine, quoted } from './places.ts';
import { stamped } from './times.ts';

/**
 * The user scopes reading a message needs, which every use of a chat needs and a sign-in must grant:
 * the history of every sort of conversation, what each is, and people's names.
 */
export const readingScopes = [
  'channels:history', 'groups:history', 'im:history', 'mpim:history',
  'channels:read', 'groups:read', 'im:read', 'mpim:read',
  'users:read',
];

/** What lets Homing see what the person saved for later, which connecting asks for besides, though not every workspace has it, so a sign-in without it still connects. */
export const savedScope = 'todos:read';

/**
 * The user scopes finding messages by words needs, one for each sort of conversation, all of them, so
 * Homing searches, and says it may, only with every one. A sign-in from before Homing searched lacks
 * them, as one Slack granted fewer may, and connects all the same, reading without searching.
 */
export const searchScopes = ['search:read.public', 'search:read.private', 'search:read.im', 'search:read.mpim'];

/**
 * What connecting asks for, besides what the person saved for later: reading and searching. Nothing
 * that writes. The manifest holds acting's too, so a person is asked only for what they allow, and
 * nobody has to change their app when they let Homing act.
 */
export const scopes = [...readingScopes, ...searchScopes];

/**
 * What letting Homing act for them asks for besides, which connecting doesn't: posting as the person,
 * and opening a direct message with someone, so a person changes their app once for both.
 */
export const acting = ['chat:write', 'im:write'];

/** The most characters Slack takes in an app's description. */
const descriptionLength = 140;

/**
 * The manifest of a Slack app for this Homing, as YAML: user scopes only, those acting asks for
 * among them, no bot, no events, no token rotation, an install for one workspace, Homing's callback
 * as its one redirect, and a description naming this Homing's host, so a workspace's owners
 * reviewing a request see which Homing it's for.
 */
export function manifestFor(home: URL): string {
  const named = `Lets my own assistant read Slack as me, and send what I approve, through Homing at ${home.host}.`;
  return stringify({
    display_information: { name: 'Homing', description: named.length <= descriptionLength ? named : 'Lets my own assistant read Slack as me, and send what I approve, through Homing.' },
    oauth_config: { redirect_urls: [new URL('/connections/slack/callback', home).toString()], scopes: { user: [...readingScopes, ...acting, ...searchScopes, savedScope] } },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  });
}

/** Slack's page for creating an app, with this Homing's manifest filled in (Sharing manifests). */
export function setUpPage(home: URL): URL {
  return new URL(`https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(manifestFor(home))}`);
}

/** Only what Slack's codes and Homing's method names are made of, so nothing Slack sent can shape a log line. */
const plain = (text: string) => text.replace(/[^\w.-]/g, '').slice(0, 60);

/** Slack refused, with its error code, such as channel_not_found, and the method it refused. Never with a token in it. */
export class SlackRefused extends Error {
  override name = 'SlackRefused';
  readonly code: string;
  /** Whether the check of a sign-in failed, so it needs its owner to sign in again. */
  readonly signInAgain: boolean;
  constructor(method: string, code: string, { signInAgain = false } = {}) {
    super(`Slack refused ${plain(method)}: ${plain(code)}`);
    this.code = plain(code);
    this.signInAgain = signInAgain;
  }
}

/** Slack didn't answer, or not as it documents, or not in time, or was asked too often. Trying again later may work. */
export class SlackUnreachable extends Error {
  override name = 'SlackUnreachable';
  /** How many seconds Slack asked Homing to wait, when it was asked too often and said so. */
  readonly retryAfter?: number;
  /** Whether it was a 429, Slack saying it was asked too often, which did nothing. */
  readonly limited: boolean;
  constructor(method: string, retryAfter?: number, limited = false) {
    super(`Slack didn’t answer ${plain(method)}.`);
    this.retryAfter = retryAfter;
    this.limited = limited;
  }
}

/**
 * Homing was about to ask Slack for the messages of a conversation on the person's never-read list,
 * or to post in one, which it never does: what asked answers that it's on the list.
 */
export class SlackWithheld extends Error {
  override name = 'SlackWithheld';
  constructor(method: string) {
    super(`Homing never asks Slack ${plain(method)} of a conversation on the never-read list.`);
  }
}

/** What reading answers when it asked for a conversation on the never-read list: that it's withheld. */
const withheldWhenAsked = (error: unknown): 'withheld' => {
  if (error instanceof SlackWithheld) return 'withheld';
  throw error;
};

/**
 * Slack's methods that give a conversation's messages, or post one there, which are never asked for
 * one on the never-read list. One added later that does either goes here too.
 */
const readsMessages = new Set(['conversations.history', 'conversations.replies', 'chat.postMessage']);

/**
 * Slack's methods that find messages across conversations, whose answer holds what each was found in.
 * Slack's search takes no conversations to leave out, so what it found in one on the never-read list
 * is taken out of its answer before anything else reads it, and nothing of it is counted.
 */
const searchesMessages = new Set(['assistant.search.context']);

/**
 * A search's answer without what it found in a conversation on the never-read list, by the id each hit
 * says it's in. While the list isn't empty, a hit that doesn't say which conversation it's in, as
 * Slack shapes an id, may be from one on it, so it goes too, and isn't counted either.
 */
function withoutListed(body: Record<string, unknown>, never: NeverRead | undefined): Record<string, unknown> {
  const results = body.results as { messages?: unknown } | null | undefined;
  if (!never?.length || typeof results !== 'object' || results === null || !Array.isArray(results.messages)) return body;
  const messages = results.messages.filter((hit: unknown) => {
    const conversation = (hit as { channel_id?: unknown } | null)?.channel_id;
    return typeof conversation === 'string' && conversationShape.test(conversation) && !neverReadConversation(conversation, never);
  });
  return { ...body, results: { ...results, messages } };
}

/** Slack refusing a token, before it says why: one new check of the sign-in finds out whether it still works. */
const tokenRefused = new Set(['token_revoked', 'invalid_auth', 'account_inactive', 'not_authed', 'token_expired']);
/** Slack refusing the app, or Homing refusing what the app's settings give, such as a token that rotates. */
const settingsRefused = new Set(['invalid_client_id', 'bad_client_secret', 'invalid_client', 'bad_redirect_uri', 'invalid_grant_type', 'oauth_authorization_url_mismatch', 'token_rotation']);
/** The account isn't allowed what was asked, such as a scope Slack doesn't grant it, or something its workspace forbids. */
const notAllowed = new Set(['missing_scope', 'no_permission', 'restricted_action', 'not_allowed_token_type', 'ekm_access_denied', 'team_access_not_granted', 'app_access_restricted', 'access_denied']);
/** Slack asking Homing to wait, as it says it with a 200, perhaps saying how long. */
const waitFor = new Set(['ratelimited', 'rate_limited']);
/** Slack's own trouble, as it says it with a 200: no answer, never a refusal. */
const trouble = new Set([...waitFor, 'internal_error', 'fatal_error', 'service_unavailable', 'request_timeout', 'assistant_search_context_disabled']);
/** What isn't there, or isn't there for the person, which Slack says the same way, and a ts Slack can't have, such as an invented one. */
const notThere = new Set(['channel_not_found', 'thread_not_found', 'message_not_found', 'invalid_ts_latest', 'invalid_ts_oldest']);

/** How long a token Slack gave counts as current, before Homing asks Slack whether it still works. */
const dayLong = 24 * 60 * 60 * 1000;

/** Slack's token as both of a sign-in's tokens, since it has no end, good for a day. */
const forADay = (token: string): Tokens => ({ access: token, refresh: token, expiresAt: new Date(Date.now() + dayLong) });

/**
 * Slack as a connector: the account's own chat, which connecting adds, the sign-in with the app the
 * person set up, and the Web API, at Slack itself, or where a test points it. Its account is the
 * workspace's id and the user's id there. Nothing about any app is kept here, so the apps of every
 * workspace share it.
 */
export function slackConnector(site = 'https://slack.com'): Connector {
  // The names of people and conversations Homing remembers, for each connection, and what it keeps of Slack's limits, for each workspace.
  const memory = new Map<string, Known>();
  const workspaces = new Map<string, Limits>();
  // For a message to someone by their name, by what sending it checks it against: the direct message Send's look read, or
  // null for none, which each such look sets afresh before the post; and the direct message Slack opened for it, which a look
  // after no answer looks in.
  const looked = new Map<string, string | null>();
  const opened = new Map<string, string>();
  return {
    id: 'slack',
    name: 'Slack',
    vendor: 'Slack',
    ready: true,
    settings: 'Each person sets up the Slack app they sign in with, when they add Slack in Connections. See docs/deployment.md.',
    ids: slackIds,
    abilities: { 'read messages': readingScopes, 'search messages': searchScopes, 'send messages you approve': ['chat:write'] },
    acting,
    actingSaid: 'Homing may then send messages as you, only after you approve each one.',
    auth: {
      callback: '/connections/slack/callback',
      scopes: [...scopes, savedScope],
      byPerson: {
        page: setUpPage,
        // As Slack shows them under Basic Information, which no page of Slack's describes: its id is digits around a dot in
        // every example Slack gives, and its secret printable characters without spaces.
        id: { label: 'Client ID', shape: /^\d{1,30}\.\d{1,30}$/ },
        secret: { label: 'Client Secret', shape: /^[\x21-\x7e]{16,200}$/ },
        where: 'Basic Information, App Credentials',
        tenant: { one: 'workspace', many: 'workspaces' },
      },
      signIn: (attempt) => signInAddress(site, attempt),
      redeem: (answer) => redeem(site, answer),
      account: (grant) => accountOf(site, grant),
      // The account's chat: everything it reaches there.
      own: ({ account }) => [{ kind: 'chat', resource: account }],
      refresh: (kept) => refresh(site, kept),
      notice: (error) => {
        // An app made in another workspace than the account's, which Slack doesn't let in.
        if (error === 'invalid_team_for_non_distributed_app') return 'another-workspace';
        if (!(error instanceof SlackRefused)) return undefined;
        // A code used before, or one that expired, as when the page is opened again.
        if (error.code === 'invalid_code') return 'expired';
        if (error.code === 'enterprise_install') return 'organization';
        return undefined;
      },
    },
    kinds: {
      chat: {
        words: chat,
        needs: readingScopes,
        search: (access, words, limit) => searchMessages(site, access, words, limit, memory, workspaces),
        searchNeeds: searchScopes,
        read: async (access, item, { related }) => readMessage(await usingSlack(site, access, memory, workspaces), item, { related, never: access.neverRead }).catch(withheldWhenAsked),
        // Listed only a part at a time, since a chat has no order across its conversations: what Slack marks unread, and what's saved for later.
        inOrder: {
          parts: chatParts,
          partsOnly: true,
          list: async (access, window) => chatListed(await usingSlack(site, access, memory, workspaces, { waits: true }), access, window),
        },
        // What waits for the person there, as Slack marks it, never judged.
        waiting: async (access, asked) => chatWaiting(await usingSlack(site, access, memory, workspaces, { waits: true }), access, asked),
        waitsIn: Object.keys(chatParts),
        // What the person never wants read there: conversations, by Slack's id, nothing to start with.
        neverRead: {
          takes: ['conversation'],
          conversationOf: (item) => idParts.exec(item)?.[1],
          conversations: async (access, named) => conversationsOf(await usingSlack(site, access, memory, workspaces), named),
        },
        actions: {
          // What a message would be, as the person approves it: Slack is asked only what reading asks, and nothing is posted.
          send: { needs: ['chat:write'], run: async (access, asked) => toSend(site, access, memory, workspaces, asked) } satisfies Action<ToSend, MessageAsked | 'withheld'>,
        },
        // Posting what the person approved, once, after looking where it goes as they approve it, and looking for it when Slack
        // didn't answer. A message waits a day, and ends sooner once its owner wrote there or the message it answers changed.
        sends: {
          needs: ['chat:write'],
          waits: messageWaits,
          personal: () => false,
          taken: async (access, held, sending) => takenWhere(await usingSlack(site, access, memory, workspaces), access.resource, held, sending, looked),
          check: async (access, held) => stillThere(await usingSlack(site, access, memory, workspaces), held),
          // Slack has no drafts Homing can write, so the person changes the text on the card, and it's checked as the assistant's was.
          revise: (held, text) => {
            const refused = messageRevised(text, escaped(text));
            return refused ? { refused } : { ...held, text };
          },
          send: async (access, held) => post(site, access, memory, workspaces, held, looked, opened),
          went: async (access, held) => wentWhere(await usingSlack(site, access, memory, workspaces), access.resource, held, opened),
          refusal: postRefusal,
        } satisfies Sends<OutgoingMessage>,
      },
    },
    refused: (error) => {
      if (error instanceof SlackUnreachable) return 'try later';
      if (!(error instanceof SlackRefused)) return undefined;
      if (error.signInAgain) return 'sign in again';
      if (tokenRefused.has(error.code)) return 'renew';
      if (settingsRefused.has(error.code)) return 'homing settings';
      if (notAllowed.has(error.code)) return 'not allowed';
      // A search with fewer words passes.
      if (error.code === 'query_too_long') return 'too long';
      return 'refused';
    },
  };
}

/**
 * Slack's sign-in page, asking the person to allow the app they set up what connecting asks for, as
 * user scopes, with no bot, and once a sign-in showed the app's workspace, naming it, which Slack
 * takes as a hint. The state ties the answer to this attempt. Slack's apps without PKCE take no
 * challenge, and Slack's sign-in no nonce, so neither is sent: the state, which works once for one
 * person and session, and the client secret protect the code.
 */
export function signInAddress(site: string, input: { redirectUri: string; state: string; scopes?: string[]; client?: Omit<Client, 'secret'> }): URL {
  if (!input.client) throw new Error('Slack signs in only with an app someone set up.');
  const url = new URL('/oauth/v2/authorize', site);
  url.search = new URLSearchParams({
    client_id: input.client.id,
    user_scope: (input.scopes ?? scopes).join(','),
    redirect_uri: input.redirectUri,
    state: input.state,
    ...(input.client.tenant && { team: input.client.tenant }),
  }).toString();
  return url;
}

/**
 * The account behind a code Slack sent back, and its token, which isn't kept unless it's what this
 * Homing takes: a user's token for one workspace, which doesn't rotate, with every scope reading
 * needs, and whichever of searching's Slack granted. A token that rotates means the app's token
 * rotation was turned on, which is the app's settings to fix; an install for a whole Enterprise
 * organization is refused too. Redeeming proves it's the app with its Client ID and Client Secret,
 * with HTTP Basic, as Slack recommends.
 */
export async function redeem(site: string, input: { code: string; redirectUri: string; client?: Client }): Promise<Grant> {
  const method = 'oauth.v2.access';
  if (!input.client) throw new Error('Slack signs in only with an app someone set up.');
  const answer = await call(site, method, { code: input.code, redirect_uri: input.redirectUri }, { client: input.client });
  if (answer.is_enterprise_install === true) throw new SlackRefused(method, 'enterprise_install');
  const user = answer.authed_user;
  const team = (answer.team as { id?: unknown } | null | undefined)?.id;
  if (typeof user !== 'object' || user === null) throw new SlackUnreachable(method);
  const { access_token: token, refresh_token: refreshes, expires_in: expires, id: account, scope } = user as Record<string, unknown>;
  if (refreshes !== undefined || expires !== undefined || (typeof token === 'string' && token.startsWith('xoxe.'))) throw new SlackRefused(method, 'token_rotation');
  if (typeof token !== 'string' || !token || typeof account !== 'string' || !account || typeof team !== 'string' || !team) throw new SlackUnreachable(method);
  const granted = typeof scope === 'string' ? scope.split(',').map((one) => one.trim()).filter(Boolean) : [];
  // Homing asked for them; without them it would connect something it can't use. Without searching's, it reads.
  if (!readingScopes.every((one) => granted.includes(one))) throw new SlackRefused(method, 'scopes_not_granted');
  return { tenant: team, account, username: null, scopes: granted, tokens: forADay(token) };
}

/**
 * Whether the token Homing kept still works, as Slack says, and the same token for another day. Any
 * refusal means the account needs its owner to sign in again, such as once they removed the app.
 */
export async function refresh(site: string, kept: string): Promise<Tokens> {
  try {
    await call(site, 'auth.test', {}, { token: kept });
  } catch (error) {
    if (error instanceof SlackRefused) throw new SlackRefused('auth.test', error.code, { signInAgain: true });
    throw error;
  }
  return forADay(kept);
}

/** A workspace's host as Slack gives it, such as acme.slack.com: only ASCII letters, digits, dots and hyphens, ending in slack.com. */
const slackHost = /^(?:[a-z0-9-]+\.)+slack\.com$/;

/**
 * Who the account is, as Slack says: its workspace's host as its address, such as acme.slack.com, and
 * the person's name, once one list of their conversations shows reading works. It reads no message. A
 * host that isn't one of Slack's own is no answer.
 */
async function accountOf(site: string, grant: Grant): Promise<{ address: string; name: string | null }> {
  const token = grant.tokens.access;
  const who = await call(site, 'auth.test', {}, { token });
  if (who.team_id !== grant.tenant || who.user_id !== grant.account) throw new SlackUnreachable('auth.test');
  const host = typeof who.url === 'string' ? /^https:\/\/([^/?#]+)\/?$/.exec(who.url)?.[1]?.toLowerCase() : undefined;
  if (!host || !slackHost.test(host) || host.length > 253) throw new SlackUnreachable('auth.test');
  const [me] = await Promise.all([
    call(site, 'users.info', { user: grant.account }, { token }),
    call(site, 'users.conversations', { types: 'public_channel,private_channel,mpim,im', limit: '1' }, { token }).then((body) => {
      if (!Array.isArray(body.channels)) throw new SlackUnreachable('users.conversations');
    }),
  ]);
  return { address: host, name: personIn(me.user)?.name ?? null };
}

/** A message's id in Homing: its conversation, and its ts, after its thread's for a reply, such as C07A1B2C3/1796389320.000100. */
export const slackIds = /^[A-Z][A-Z0-9]{1,40}\/\d{1,12}\.\d{1,8}(?:\/\d{1,12}\.\d{1,8})?$/;
const idParts = /^([A-Z][A-Z0-9]{1,40})\/(\d{1,12}\.\d{1,8})(?:\/(\d{1,12}\.\d{1,8}))?$/;
/** A conversation's id, as a message's id begins with it. */
const conversationShape = /^[A-Z][A-Z0-9]{1,40}$/;
/** A ts as Slack gives one: an id that looks like a time, kept and sent as the string it came as. */
const tsShape = /^\d{1,12}\.\d{1,8}$/;

/**
 * Which of two ts comes first: by the seconds they start with, then by what follows, never as
 * numbers, which would round them, so two messages in one second keep their order.
 */
function order(a: string, b: string): number {
  const [aSeconds, aRest] = a.split('.');
  const [bSeconds, bRest] = b.split('.');
  const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return aSeconds.length - bSeconds.length || compare(aSeconds, bSeconds) || compare(aRest.padEnd(8, '0'), bRest.padEnd(8, '0'));
}

/** When a message was written, from its ts, to the second. */
const timeOf = (ts: string) => new Date(Number(ts.split('.')[0]) * 1000);

/**
 * How many requests one use of a chat makes to Slack at most, and how many at once, so it stays
 * within its time limit and Slack's limits for each method.
 */
const mostRequests = 40;
const atOnce = 4;

/** One use of a chat has asked Slack as much as it may. */
class AskedEnough extends Error {}

/** A person as Homing names them: their name in Slack, or null when they have none or Slack won't show them, and whether they're an app's. */
interface Person {
  name: string | null;
  bot: boolean;
}

/**
 * A conversation as Homing remembers it: where it is as chat.ts words it, by the ids of the people in
 * it besides the chat's owner, and for a channel, how many are in it, where Slack said.
 */
type Remembered = { sort: 'channel'; name: string | null; private: boolean; shared: boolean; members: number | null } | { sort: 'direct message' | 'group conversation'; people: string[] };

/**
 * What Homing remembers of a connection's people and conversations, by their ids, for ten minutes,
 * so it asks Slack for each once in that time, not for each message or use: a name changed meanwhile
 * shows once it's forgotten. Of a hundred connections at most, the oldest forgotten first, 2,000 of
 * each. Someone Slack refuses to show is remembered too, as someone unknown. A conversation a message
 * mentions that Slack refuses to show, or says isn't there, is remembered apart as not there, for
 * mentions only: the conversation being read is always asked, since it may be there for the person a
 * moment later, once they joined it.
 */
interface Known {
  until: number;
  people: Map<string, Person>;
  conversations: Map<string, Remembered>;
  absent: Set<string>;
  directory?: Directory;
}
const knownFor = 10 * 60_000;
const connectionsKnown = 100;
const namesKnown = 2_000;

/** What Homing remembers of a connection, afresh once it's due. */
function knownOf(memory: Map<string, Known>, connection: string): Known {
  let known = memory.get(connection);
  if (!known || known.until < Date.now()) {
    memory.delete(connection);
    if (memory.size >= connectionsKnown) memory.delete(memory.keys().next().value!);
    known = { until: Date.now() + knownFor, people: new Map(), conversations: new Map(), absent: new Set() };
    memory.set(connection, known);
  }
  return known;
}

/** How many conversations a message mentions Homing asks Slack about in one use, besides those it remembers. */
const mentionsLookedUp = 10;

/**
 * What Homing keeps of Slack's limits for a workspace, which Slack counts for each method, app and
 * workspace, so everyone there who signs in with the same app shares them: until when Slack asked
 * Homing to wait before asking each method again, by its Retry-After, and when what waits asked
 * conversations.info for a direct message's read state in the last minute. Slack counts its search
 * for each person instead, so a wait it asked for there is kept for that person alone. Of a hundred
 * workspaces at most, the oldest forgotten first.
 */
interface Limits {
  waits: Map<string, number>;
  asked: number[];
}
const workspacesKept = 100;

/** What Homing keeps of Slack's limits for a workspace, or for a connection whose workspace it isn't told. */
function limitsOf(workspaces: Map<string, Limits>, workspace: string): Limits {
  let limits = workspaces.get(workspace);
  if (!limits) {
    if (workspaces.size >= workspacesKept) workspaces.delete(workspaces.keys().next().value!);
    limits = { waits: new Map(), asked: [] };
    workspaces.set(workspace, limits);
  }
  return limits;
}

/** Slack's methods whose limit it counts for each person rather than for each app and workspace: its search, about ten a minute. */
const limitedPerPerson = new Set(['assistant.search.context']);

/**
 * How many direct messages Homing asks Slack about at most, each for its read state with
 * conversations.info, which reading and sending need too: in one use, and for what waits in
 * `context`, in a minute, for everyone in the workspace, so most of what Slack allows that method
 * there is left to them.
 */
const directsAsked = 15;

/**
 * One use of the account's chat: Slack as its owner, whose id is the account's, at most so many
 * requests, and who's who there. A conversation may come with what a list of them said of it, which
 * Homing then needn't ask for, and many people's names may be asked for at once. What waits in
 * `context` takes its requests for a direct message's read state from the workspace's share for the
 * minute, one at a time (`spare`).
 */
interface Using {
  account: string;
  call(method: string, args: Record<string, string>, options?: { reads?: boolean }): Promise<Record<string, unknown>>;
  person(id: string): Promise<Person | null>;
  people(ids: string[]): Promise<void>;
  conversation(id: string, listed?: Record<string, unknown>): Promise<Remembered | null>;
  counted(id: string): Promise<Remembered | null>;
  mention(id: string): Promise<Remembered | null>;
  everyone(): Promise<Directory>;
  spare(): boolean;
}

/** How many are in a channel, as conversations.info with include_num_members says, or null where it doesn't. */
const membersIn = (channel: Record<string, unknown>) =>
  typeof channel.num_members === 'number' && Number.isInteger(channel.num_members) && channel.num_members >= 0 ? channel.num_members : null;

/**
 * Slack for one use of the account's chat, with what Homing remembers of the connection and keeps of
 * Slack's limits for each workspace: a use for what waits, in `context` or listed with `in`, asks
 * nothing Slack asked Homing to wait for there, whoever's use it asked in, until that passes, since
 * Slack would only refuse it, and nor does a search Slack asked the person to wait for.
 */
export async function usingSlack(site: string, access: Access, memory: Map<string, Known>, workspaces = new Map<string, Limits>(), { waits = false } = {}): Promise<Using> {
  const token = await access.token();
  const limits = limitsOf(workspaces, access.tenant ?? access.connection);
  // Every request of the use goes through here: never for the messages of a conversation on the never-read list, whatever
  // asks, or anything else that reads them, such as its newest message and read state, nor anything a search found in one, at
  // most so many, and so many at once, each waiting for its turn. Slack asking Homing to wait before asking a method again holds
  // for the whole workspace, or, for its search, for the person.
  let asked = 0;
  let running = 0;
  const waiting: (() => void)[] = [];
  const ask = async (method: string, args: Record<string, string>, { reads = false }: { reads?: boolean } = {}) => {
    if ((reads || readsMessages.has(method)) && neverReadConversation(args.channel ?? '', access.neverRead)) throw new SlackWithheld(method);
    const kept = limitedPerPerson.has(method) ? `${method} ${access.resource}` : method;
    const until = limits.waits.get(kept) ?? 0;
    if ((waits || limitedPerPerson.has(method)) && until > Date.now()) throw new SlackUnreachable(method, Math.ceil((until - Date.now()) / 1000), true);
    if (++asked > mostRequests) throw new AskedEnough();
    if (running < atOnce) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      const body = await call(site, method, args, { token, signal: access.signal });
      return searchesMessages.has(method) ? withoutListed(body, access.neverRead) : body;
    } catch (error) {
      // A 429, or ok false saying it's rate limited with how long.
      if (error instanceof SlackUnreachable && (error.limited || error.retryAfter !== undefined)) limits.waits.set(kept, Math.max(limits.waits.get(kept) ?? 0, Date.now() + (error.retryAfter ?? 60) * 1000));
      throw error;
    } finally {
      // The turn goes to whoever waits longest, or is free again.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
  const known = knownOf(memory, access.connection);
  // Within the use, each id is asked for once, whatever Slack said.
  const asking = { people: new Map<string, Promise<Person | null>>(), conversations: new Map<string, Promise<Remembered | null>>() };
  /** What Homing remembers of an id, or what Slack says of it, asked once in this use; anything but null is remembered. */
  const remembered = <T>(kept: Map<string, T>, now: Map<string, Promise<T | null>>, id: string, work: () => Promise<T | null>): Promise<T | null> => {
    const found = kept.get(id);
    if (found) return Promise.resolve(found);
    let answer = now.get(id);
    if (!answer) {
      answer = work().then((value) => {
        if (value && kept.size < namesKnown) kept.set(id, value);
        return value;
      });
      now.set(id, answer);
    }
    return answer;
  };
  // Who Slack won't show, or doesn't have, is someone unknown, remembered as anyone it found is, so asking again doesn't use up
  // what a use may ask; a token it refuses is everyone's problem.
  const unknown = (error: unknown): Person => {
    if (error instanceof SlackRefused && !tokenRefused.has(error.code)) return { name: null, bot: false };
    throw error;
  };
  const person = (id: string) =>
    remembered(known.people, asking.people, id, () => ask('users.info', { user: id }).then((body) => personIn(body.user) ?? Promise.reject(new SlackUnreachable('users.info')), unknown));
  const conversation = (id: string, listed?: Record<string, unknown>) =>
    remembered(known.conversations, asking.conversations, id, async (): Promise<Remembered | null> => {
      // What a list said of it, unless it left out who a direct message is with, or else what Slack says of it alone.
      let channel = listed && !(listed.is_im === true && typeof listed.user !== 'string') ? listed : undefined;
      if (!channel) {
        let body: Record<string, unknown>;
        try {
          body = await ask('conversations.info', { channel: id, include_num_members: 'true' });
        } catch (error) {
          if (error instanceof SlackRefused && notThere.has(error.code)) return null;
          throw error;
        }
        channel = body.channel as Record<string, unknown> | undefined;
      }
      if (typeof channel !== 'object' || channel === null) throw new SlackUnreachable('conversations.info');
      // Its flags, never its id's first letter, say what it is.
      if (channel.is_im === true) return { sort: 'direct message' as const, people: typeof channel.user === 'string' ? [channel.user] : [] };
      if (channel.is_mpim === true) {
        const members = (await ask('conversations.members', { channel: id, limit: '20' })).members;
        if (!Array.isArray(members) || !members.every((member) => typeof member === 'string')) throw new SlackUnreachable('conversations.members');
        return { sort: 'group conversation' as const, people: members.filter((member) => member !== access.resource) };
      }
      const name = typeof channel.name === 'string' ? oneLine(channel.name) : '';
      return { sort: 'channel' as const, name: name || null, private: channel.is_private === true || channel.is_group === true, shared: channel.is_ext_shared === true || channel.is_pending_ext_shared === true, members: membersIn(channel) };
    });
  // A conversation with how many are in it, for a channel Homing remembers without, as from a list of conversations, which
  // doesn't say: conversations.info is asked once more, and the count remembered with it.
  const counted = async (id: string): Promise<Remembered | null> => {
    const where = await conversation(id);
    if (where?.sort !== 'channel' || where.members !== null) return where;
    const channel = (await ask('conversations.info', { channel: id, include_num_members: 'true' })).channel;
    if (typeof channel !== 'object' || channel === null) throw new SlackUnreachable('conversations.info');
    const members = membersIn(channel as Record<string, unknown>);
    if (members === null) return where;
    const now = { ...where, members };
    if (known.conversations.get(id) === where) known.conversations.set(id, now);
    return now;
  };
  // A conversation a message mentions, which anyone posting through Slack's API may make up: one Slack refuses to show, for
  // whatever reason, as people are, is remembered as not there, and at most so many others are asked for, so mentions can't
  // use up what a use may ask. A token it refuses is everyone's problem.
  let mentionsAsked = 0;
  const mention = async (id: string): Promise<Remembered | null> => {
    const found = known.conversations.get(id);
    if (found) return found;
    if (known.absent.has(id)) return null;
    if (++mentionsAsked > mentionsLookedUp) throw new AskedEnough();
    const answer = await conversation(id).catch((error: unknown) => {
      if (error instanceof SlackRefused && !tokenRefused.has(error.code)) return null;
      throw error;
    });
    if (answer === null && known.absent.size < namesKnown) known.absent.add(id);
    return answer;
  };
  // Many people's names at once, when more than a few aren't remembered: from the workspace's list of people, a page at a time,
  // until it has them all, so one request names up to a page of them. Those it doesn't find are asked for one by one.
  const people = async (ids: string[]) => {
    const wanted = new Set(ids.filter((id) => !known.people.has(id)));
    if (wanted.size <= fewPeople) return;
    let cursor: string | undefined;
    for (let page = 0; page < pagesListed && wanted.size; page++) {
      const body = await ask('users.list', { limit: String(pageLength), ...(cursor && { cursor }) });
      if (!Array.isArray(body.members)) throw new SlackUnreachable('users.list');
      for (const member of body.members as unknown[]) {
        const id = (member as { id?: unknown } | null)?.id;
        const found = personIn(member);
        if (typeof id !== 'string' || !found || !wanted.delete(id)) continue;
        if (known.people.size < namesKnown) known.people.set(id, found);
      }
      cursor = cursorIn(body);
      if (!cursor) break;
    }
  };
  // Everyone a message can go to by their name, from the workspace's list of people, a page at a time, as many as Homing
  // looks through, remembered as names are, and asked once in a use.
  let listing: Promise<Directory> | undefined;
  const everyone = () => {
    if (known.directory) return Promise.resolve(known.directory);
    listing ??= (async () => {
      const members: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      let cut = false;
      for (let page = 0; ; page++) {
        if (page === directoryPages) {
          cut = true;
          break;
        }
        const body = await ask('users.list', { limit: String(directoryPage), ...(cursor && { cursor }) });
        if (!Array.isArray(body.members)) throw new SlackUnreachable('users.list');
        members.push(...(body.members as unknown[]).filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null));
        cursor = cursorIn(body);
        if (!cursor) break;
      }
      const directory = { people: writable(members, access.resource), cut };
      known.directory = directory;
      return directory;
    })();
    return listing;
  };
  // One of what waits' requests for a direct message's read state this minute, for everyone in the workspace, if any is left.
  const spare = () => {
    const now = Date.now();
    limits.asked = limits.asked.filter((at) => at > now - 60_000);
    if (limits.asked.length >= directsAsked) return false;
    limits.asked.push(now);
    return true;
  };
  return { account: access.resource, call: ask, person, people, conversation, counted, mention, everyone, spare };
}

/**
 * Someone in the workspace a message can go to by their name, as users.list gives them: by Slack's
 * id, the name they chose to show and their full name, as Slack keeps them, their title, and whether
 * they're from another organization.
 */
interface Listed {
  id: string;
  display: string;
  full: string;
  title: string | null;
  external: boolean;
}

/** Everyone in the workspace a message can go to by their name, and whether there were more than Homing looks through. */
interface Directory {
  people: Listed[];
  cut: boolean;
}

/** How many pages of the workspace's people Homing looks through at most for someone by their name, and how many each holds. */
const directoryPages = 10;
const directoryPage = 999;

/** The organization someone belongs to, as users.list says: their Enterprise organization, or else their workspace. */
const organizationOf = (member: Record<string, unknown>) => {
  const enterprise = (member.enterprise_user as { enterprise_id?: unknown } | undefined)?.enterprise_id;
  return typeof enterprise === 'string' && enterprise ? enterprise : typeof member.team_id === 'string' && member.team_id ? member.team_id : undefined;
};

/**
 * Those of the workspace's people a message can go to by their name: people whose account works, as
 * Slack says plainly, never an app, a bot, Slackbot, a deactivated account, the person themselves or
 * anyone without a name; each with their names as Slack keeps them, and whether they're from another
 * organization than the person.
 */
function writable(members: Record<string, unknown>[], me: string): Listed[] {
  const mine = members.find((member) => member.id === me);
  const organization = mine && organizationOf(mine);
  return members.flatMap((member): Listed[] => {
    const one = addressable(member);
    if (!one || one.id === me) return [];
    const theirs = organizationOf(member);
    return [{ ...one, external: member.is_stranger === true || Boolean(organization && theirs && theirs !== organization) }];
  });
}

/**
 * Someone as users.list or users.info gives them, if a message can go to them by their name: an
 * account that works, as Slack says plainly, never an app, a bot, Slackbot or anyone without a name;
 * by Slack's id, their names as Slack keeps them and their title.
 */
function addressable(member: Record<string, unknown>): Omit<Listed, 'external'> | null {
  const { id, deleted, is_bot: bot, is_app_user: app, profile, real_name: realName } = member;
  if (typeof id !== 'string' || !/^[UW][A-Z0-9]{1,40}$/.test(id) || id === 'USLACKBOT') return null;
  if (deleted !== false || bot === true || app === true) return null;
  const { display_name: display, real_name: full, title } = (typeof profile === 'object' && profile !== null ? profile : {}) as Record<string, unknown>;
  const names = { display: typeof display === 'string' ? display : '', full: typeof full === 'string' && full ? full : typeof realName === 'string' ? realName : '' };
  if (!oneLine(names.display) && !oneLine(names.full)) return null;
  return { id, ...names, title: typeof title === 'string' ? shortLine(title) || null : null };
}

/** A name, or a title, on one line, without characters that hide or turn text around, at most so long. */
const shortLine = (value: string) => Array.from(oneLine(value)).slice(0, nameLength).join('');

/**
 * Someone by the names the chat shows: the one they chose, or else their full name; and their full
 * name beside it, where it's another under the fold, or null.
 */
function shownOf(one: Pick<Listed, 'display' | 'full'>): { name: string; full: string | null } {
  const name = shortLine(one.display) || shortLine(one.full);
  const full = shortLine(one.full);
  return { name, full: full && folded(full) !== folded(name) ? full : null };
}

/**
 * A name as Homing matches it, as someone says it, by voice too: in one Unicode form, compatible
 * characters as their plain ones, in lower case, without joiners or other characters that hide or
 * turn text around, with single spaces. Names that are the same under it are one name, so one that
 * only looks like another is the same name; a letter from another script that looks the same isn't.
 */
export const folded = (name: string) => oneLine(oneLine(name.replace(/[\u200c\u200d]/g, '')).normalize('NFKC')).toLowerCase();

/** Where a list goes on, as Slack documents it: only its cursor says there's more. */
function cursorIn(body: Record<string, unknown>): string | undefined {
  const cursor = (body.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
  return typeof cursor === 'string' && cursor ? cursor : undefined;
}

/** How many pages of a list of conversations, or of people, one use asks Slack for at most, and how many each holds. */
const pagesListed = 5;
const pageLength = 200;
/** How many people Homing doesn't remember it asks for one by one, rather than in the workspace's list of people. */
const fewPeople = 5;

/**
 * The conversations the person is in, for them to choose from for the never-read list, by name as
 * Homing reads it: a channel as # and its name, a direct message by the other person's name, and a
 * group conversation by the names of the people in it besides them. Archived ones are left out. It
 * asks as little as it can: the list a page at a time, the names of people Homing doesn't remember
 * from the workspace's list of people, and each group conversation's members. One it couldn't name
 * within what one use may ask is left out, and the list says it's cut, as it does past five pages.
 * With words, only those whose name holds them, in any case. With an id, only that conversation, as
 * Slack says it is, which needn't be one the person is in, such as a public channel. With a channel's
 * name, without #, the person's channel by Slack's own name for it, in any case, never once hidden
 * characters are taken out, so one that only looks like it isn't it; and with it, any other that
 * shows as the same name, which leaves the person unable to tell them apart.
 */
export async function conversationsOf(use: Using, named?: { id: string } | { channel: string } | { matching: string }): Promise<{ conversations: { id: string; name: string }[]; cut?: boolean }> {
  if (named && 'id' in named) {
    const one = conversationShape.test(named.id) ? await use.conversation(named.id) : null;
    return { conversations: one ? [{ id: named.id, name: await conversationName(use, one) }] : [] };
  }
  const channel = named && 'channel' in named ? named.channel.trim().replace(/^#/, '').toLowerCase() : undefined;
  const method = 'users.conversations';
  const listed: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  let cut = false;
  for (let page = 0; ; page++) {
    if (page === pagesListed) {
      cut = true;
      break;
    }
    const body = await use.call(method, { types: channel === undefined ? 'public_channel,private_channel,mpim,im' : 'public_channel,private_channel', exclude_archived: 'true', limit: String(pageLength), ...(cursor && { cursor }) });
    const { channels } = body;
    if (!Array.isArray(channels) || !channels.every((one) => typeof one === 'object' && one !== null && typeof one.id === 'string' && conversationShape.test(one.id))) throw new SlackUnreachable(method);
    listed.push(...(channels as Record<string, unknown>[]));
    cursor = cursorIn(body);
    if (!cursor) break;
  }
  if (channel !== undefined) {
    const channels = listed.flatMap((one) => (typeof one.name === 'string' && one.is_im !== true && one.is_mpim !== true ? [{ id: one.id as string, name: one.name }] : []));
    const found = channels.find((one) => one.name.toLowerCase() === channel);
    const shown = (one: { name: string }) => oneLine(one.name).toLowerCase();
    const alike = found ? [found, ...channels.filter((one) => one !== found && shown(one) === shown(found))] : [];
    return { conversations: alike.map((one) => ({ id: one.id, name: `#${oneLine(one.name)}` })), ...(cut && { cut: true }) };
  }
  // What Homing didn't get to name within what one use may ask, or because Slack didn't answer, which leaves it out this time.
  const unnamed = (error: unknown): typeof notLookedUp => {
    if (error instanceof AskedEnough || error instanceof SlackUnreachable) return notLookedUp;
    throw error;
  };
  const groups = listed.filter((one) => one.is_mpim === true);
  const others = listed.filter((one) => one.is_mpim !== true);
  // First what the list says itself, then everyone in a direct message at once, then each group conversation's members, then names.
  const known = new Map<string, Remembered | null | typeof notLookedUp>();
  for (const [at, one] of (await Promise.all(others.map((one) => use.conversation(one.id as string, one).catch(unnamed)))).entries()) known.set(others[at].id as string, one);
  await use.people([...known.values()].flatMap((one) => (one && one !== notLookedUp && 'people' in one ? one.people : []))).catch(unnamed);
  for (const [at, one] of (await Promise.all(groups.map((one) => use.conversation(one.id as string, one).catch(unnamed)))).entries()) known.set(groups[at].id as string, one);
  const names = await Promise.all(listed.map((one) => {
    const where = known.get(one.id as string);
    return where && where !== notLookedUp ? conversationName(use, where).catch(unnamed) : where;
  }));
  const words = named && 'matching' in named ? oneLine(named.matching).toLowerCase() : '';
  const conversations = listed.flatMap((one, at) => {
    const name = names[at];
    return typeof name === 'string' && name.toLowerCase().includes(words) ? [{ id: one.id as string, name }] : [];
  });
  return { conversations, ...((cut || names.includes(notLookedUp)) && { cut: true }) };
}

/** A conversation by name as Homing reads it: a channel as # and its name, and any other by the people in it besides the person, or someone unknown. */
async function conversationName(use: Using, where: Remembered): Promise<string> {
  if (where.sort === 'channel') return where.name ? `#${where.name}` : '#a channel without a name';
  const names = await Promise.all(where.people.map(async (id) => (await use.person(id))?.name ?? 'someone unknown'));
  return names.join(', ') || 'someone unknown';
}

/** The most characters of a name Homing keeps. */
const nameLength = 100;

/**
 * A person as Slack's users.info gives them, by the name they chose to show, or else their full
 * name, on one line, without characters that hide or turn text around: the first of those that's
 * anything once they're gone. Undefined when it isn't a person as Slack documents one.
 */
function personIn(user: unknown): Person | undefined {
  if (typeof user !== 'object' || user === null) return undefined;
  const { profile, real_name: realName, is_bot: bot } = user as Record<string, unknown>;
  const { display_name: display, real_name: full } = (typeof profile === 'object' && profile !== null ? profile : {}) as Record<string, unknown>;
  const name = [display, full, realName].map((value) => (typeof value === 'string' ? Array.from(oneLine(value)).slice(0, nameLength).join('') : '')).find(Boolean);
  return { name: name ?? null, bot: bot === true };
}

/** A message as Slack gives it, with its ts, and how many messages Homing took out of what it shares, if any. */
type Raw = Record<string, unknown> & { ts: string; [leftOut]?: number };

/** A page of messages as Slack documents it: each an object with its ts, and the cursor to the next, if there is one. Anything else is no answer. */
function messagesIn(method: string, body: Record<string, unknown>): { messages: Raw[]; next?: string } {
  const { messages } = body;
  if (!Array.isArray(messages) || !messages.every((one) => typeof one === 'object' && one !== null && typeof one.ts === 'string' && tsShape.test(one.ts))) {
    throw new SlackUnreachable(method);
  }
  // Only the cursor says there's more: never how long a page is, nor has_more, nor whether response_metadata is there.
  const cursor = (body.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
  return { messages, next: typeof cursor === 'string' && cursor ? cursor : undefined };
}

/** What isn't there, or isn't there for the person, is nothing; anything else is what it is. */
const absent = (error: unknown) => {
  if (error instanceof SlackRefused && notThere.has(error.code)) return undefined;
  throw error;
};

/** A message found, with what it's read with, oldest first, and whether there's more of that. */
interface Located {
  message: Raw;
  related: Raw[];
  more: Item['moreRelated'];
}

/** How many messages of a thread Homing reads at once, and how many before a message outside one. */
const threadLength = 100;
const before = 10;

/**
 * A name Homing didn't look up this time, since Slack didn't answer for it or asked Homing to wait, or
 * the use had asked as much as it may, or, for a channel mentioned, had asked about as many mentioned
 * as it may: never someone or a channel Slack won't show.
 */
const notLookedUp = Symbol('not looked up');

/**
 * Reads a message by its id: in its conversation, as the newest of the eleven up to it, or, in a
 * thread, through the thread, which is the only way Slack gives a reply. Slack answers a ts that isn't
 * there with the nearest older message, so the ts it gives is compared, as a string, with the one
 * asked for, and anything else is not there: nothing is ever read from a neighbor. A message with
 * replies reads with its thread, and one outside any with those before it, without lines the system
 * wrote itself. People and conversations are named, as Homing remembers them, within the requests one
 * use may make, who the conversation is named by and who wrote what it shows first, and the answer
 * says how many it didn't look up. Undefined when it isn't there, or the conversation isn't, for the
 * person.
 */
export async function readMessage(use: Using, id: string, { related, never }: { related: boolean; never?: NeverRead }): Promise<Item | 'withheld' | undefined> {
  const [, conversation, first, second] = idParts.exec(id) ?? [];
  if (!conversation || first === second) return undefined;
  // A conversation on the never-read list is never asked for, whatever the rest of the id says.
  if (neverReadConversation(conversation, never)) return 'withheld';
  const [found, where] = await Promise.all([second ? inThread(use, conversation, first, second) : onItsOwn(use, conversation, first, related), use.conversation(conversation)]);
  if (!found) return undefined;
  // Slack just gave the conversation's messages, so it's there: saying next that it isn't is no answer.
  if (!where) throw new SlackUnreachable('conversations.info');
  const writers = (raw: Raw) => (writerKind(raw) === 'person' && typeof raw.user === 'string' ? [raw.user] : []);
  // Nothing a message shares from a conversation on the never-read list is shown, nor its people looked up.
  const message = withoutNeverRead(found.message, never);
  const kept = related ? found.related.map((raw) => (raw === found.message ? message : withoutNeverRead(raw, never))) : [];
  const shown = [message, ...kept];
  // Everyone Homing names, as few times as it can, in this order, so what a message says can't keep its authors from being
  // named: who the conversation is named by, who wrote what it shows, and then who's mentioned there.
  const people = [...new Set([...('people' in where ? where.people : []), ...shown.flatMap(writers), ...shown.flatMap((raw) => mentioned(raw).people)])];
  const channels = [...new Set(shown.flatMap((raw) => mentioned(raw).channels))].filter((channel) => channel !== conversation);
  // What Homing didn't look up this time: the use had asked as much as it may, or about as many channels mentioned, or Slack
  // didn't answer, or asked Homing to wait. What Slack refuses to show is no one it names, and a token it refuses everyone's problem.
  const unanswered = (error: unknown) => error instanceof AskedEnough || error instanceof SlackUnreachable;
  const lookUp = async <T>(ids: string[], one: (id: string) => Promise<T | null>): Promise<Map<string, T | null | typeof notLookedUp>> => {
    const all = await Promise.all(ids.map((id) => one(id).catch((error: unknown) => (unanswered(error) ? notLookedUp : Promise.reject(error)))));
    return new Map(ids.map((id, at) => [id, all[at]] as const));
  };
  const [named, channelNames] = await Promise.all([lookUp(people, use.person), lookUp(channels, use.mention)]);
  const names: Names = {
    person: (person) => {
      const one = named.get(person);
      return one === notLookedUp ? undefined : (one?.name ?? null);
    },
    channel: (channel) => {
      const known = channel === conversation ? where : channelNames.get(channel);
      if (known === notLookedUp) return undefined;
      return known && known.sort === 'channel' ? known.name : null;
    },
  };
  const messageOf = (raw: Raw) => messageIn(raw, conversation, names, (person) => named.get(person), use.account);
  const party = (person: string): Party => (named.get(person) === notLookedUp ? { name: null, address: null, notLookedUp: true } : { name: names.person(person) ?? null, address: null });
  const at: Conversation = where.sort === 'channel' ? channelOf(where) : { sort: where.sort, people: where.people.map(party) };
  const item = messageItem(messageOf(message), at, kept.map(messageOf), related ? found.more : { earlier: false, later: false });
  const unnamed = [...named.values(), ...channelNames.values()].filter((one) => one === notLookedUp).length;
  // What it says as Slack keeps it, for a message proposed in answer to it, which never goes beyond this file.
  return Object.assign(unnamed ? { ...item, namesNotLookedUp: unnamed } : item, { [keptText]: typeof message.text === 'string' ? message.text : '' });
}

/** A message's text as Slack keeps it, beside what reading it gives. */
const keptText = Symbol('kept text');

/**
 * A fingerprint of what a message says, as Slack keeps it, with people, conversations and groups by
 * their ids, never the names Slack may show beside them, which change when they're renamed: the same
 * as long as nobody changed what it says, whatever else changed about it.
 */
export function saidPrint(text: string): string {
  const byIds = text.replace(/<([@#][A-Z0-9]+|!subteam\^[A-Z0-9]+)\|[^<>]*>/g, '<$1>');
  return createHash('sha256').update(byIds.normalize('NFC')).digest('base64url');
}

/** A channel as chat.ts words it. */
const channelOf = ({ name, private: closed, shared }: Extract<Remembered, { sort: 'channel' }>): Conversation => ({ sort: 'channel', name, private: closed, shared });

/** How many messages a message shared from a conversation on the never-read list, which Homing took out of it. */
const leftOut = Symbol('left out');

/**
 * A message without what it attaches from a conversation on the never-read list: a message shared
 * from there, or a link to one there that Slack previewed, each by the conversation Slack says it's
 * from or either of its links names; and, while anything is on the list, a message shared or
 * previewed whose source Slack doesn't say. Saying how many it took out.
 */
function withoutNeverRead(raw: Raw, never: NeverRead | undefined): Raw {
  if (!never?.length || !Array.isArray(raw.attachments)) return raw;
  const fromNeverRead = (attachment: unknown) => {
    const { channel_id: channel, from_url: from, original_url: original, is_share: share, is_msg_unfurl: unfurl } = (typeof attachment === 'object' && attachment !== null ? attachment : {}) as Record<string, unknown>;
    const linked = [from, original].map((link) => (typeof link === 'string' ? /\/archives\/([A-Z][A-Z0-9]{1,40})(?:[/?#]|$)/.exec(link)?.[1] : undefined));
    const sources = [channel, ...linked].filter((one) => typeof one === 'string');
    // A message shared, or previewed, from somewhere Slack doesn't say may be from there, so it's left out too.
    if ((share === true || unfurl === true) && !sources.length) return true;
    return sources.some((one) => neverReadConversation(one, never));
  };
  const attachments = (raw.attachments as unknown[]).filter((one) => !fromNeverRead(one));
  return attachments.length === raw.attachments.length ? raw : { ...raw, attachments, [leftOut]: raw.attachments.length - attachments.length };
}

/** Whether a message began a thread or is in one, so it reads with its thread. */
const inAThread = (raw: Raw) => typeof raw.thread_ts === 'string' || Number(raw.reply_count) > 0;

/** Messages as Homing lists them, without lines the system wrote itself, except those asked for. */
const listedOf = (messages: Raw[], ...asked: string[]) => messages.filter((raw) => asked.includes(raw.ts) || writerKind(raw) !== 'system');

/**
 * A message outside a thread, or one that began one, by its ts in its conversation's history, with
 * the ten before it, as what it was said after, and nothing more. One that began a thread reads with
 * its thread instead, and a reply also sent to the channel as the reply it is.
 */
async function onItsOwn(use: Using, conversation: string, ts: string, related: boolean): Promise<Located | undefined> {
  const method = 'conversations.history';
  let page: ReturnType<typeof messagesIn>;
  try {
    page = messagesIn(method, await use.call(method, { channel: conversation, latest: ts, inclusive: 'true', limit: String(related ? before + 1 : 1) }));
  } catch (error) {
    return absent(error);
  }
  const [message] = page.messages;
  // Nothing on a page that goes on is no answer; Slack's nearest older message, when ts isn't there, is not this one.
  if (!message && page.next !== undefined) throw new SlackUnreachable(method);
  if (message?.ts !== ts) return undefined;
  const thread = typeof message.thread_ts === 'string' ? message.thread_ts : undefined;
  if (thread !== undefined && thread !== ts) return inThread(use, conversation, thread, ts);
  if (!related) return { message, related: [], more: { earlier: false, later: false } };
  if (inAThread(message)) {
    const replies = await threadFrom(use, conversation, ts);
    return replies && { message: replies.messages[0], related: listedOf(replies.messages, ts), more: { earlier: false, later: replies.next !== undefined } };
  }
  return { message, related: listedOf([...page.messages].reverse(), ts), more: { earlier: false, later: false } };
}

/** A thread from its beginning, up to a hundred of its messages, the one that began it first, or undefined when there's no thread by that ts. */
async function threadFrom(use: Using, conversation: string, thread: string): Promise<ReturnType<typeof messagesIn> | undefined> {
  const method = 'conversations.replies';
  let page: ReturnType<typeof messagesIn>;
  try {
    page = messagesIn(method, await use.call(method, { channel: conversation, ts: thread, limit: String(threadLength) }));
  } catch (error) {
    return absent(error);
  }
  // Nothing on a page that goes on is no answer. Slack documents the message that began it first, so any other, as when
  // the ts is a reply's, whose thread Slack gives, means there's no thread by that ts.
  if (!page.messages.length && page.next !== undefined) throw new SlackUnreachable(method);
  if (page.messages[0]?.ts !== thread) return undefined;
  return page;
}

/**
 * A reply, through its thread: within the thread's first hundred, with them, or, further on, or as the
 * last of them, with the message that began the thread and the hundred from the reply on, so reading
 * the newest one listed goes on, and none is skipped or read twice, however many share a second.
 */
async function inThread(use: Using, conversation: string, thread: string, ts: string): Promise<Located | undefined> {
  const first = await threadFrom(use, conversation, thread);
  if (!first) return undefined;
  const listed = listedOf(first.messages, thread, ts);
  const at = listed.findIndex((message) => message.ts === ts);
  if (at > 0 && (at < listed.length - 1 || first.next === undefined)) {
    return { message: listed[at], related: listed, more: { earlier: false, later: first.next !== undefined } };
  }
  if (first.next === undefined) return undefined;
  const method = 'conversations.replies';
  let page: ReturnType<typeof messagesIn>;
  try {
    page = messagesIn(method, await use.call(method, { channel: conversation, ts: thread, oldest: ts, inclusive: 'true', limit: String(threadLength) }));
  } catch (error) {
    return absent(error);
  }
  const from = listedOf(page.messages, ts).filter((message) => message.ts !== thread && order(message.ts, ts) >= 0);
  // Nothing on a page that goes on is no answer; the nearest later reply, when ts isn't there, is not this one.
  if (!from.length && page.next !== undefined) throw new SlackUnreachable(method);
  if (from[0]?.ts !== ts) return undefined;
  return { message: from[0], related: [listed[0], ...from], more: { earlier: at !== 1, later: page.next !== undefined } };
}

/** Subtypes of a message a person wrote. Any other, known or not, is a line the system wrote, except an app's and the placeholder of a deleted one. */
const peoples = new Set(['thread_broadcast', 'me_message', 'file_share']);

/** Who wrote a message, by what it says of itself: a person or an app by its user, an app, the system, or the placeholder of a deleted message. */
function writerKind(raw: Raw): 'person' | 'app' | 'system' | 'deleted' | 'unknown' {
  const subtype = typeof raw.subtype === 'string' ? raw.subtype : undefined;
  if (subtype === 'tombstone') return 'deleted';
  if (subtype === 'bot_message') return 'app';
  if (subtype !== undefined && !peoples.has(subtype)) return 'system';
  if (typeof raw.user === 'string') return 'person';
  return typeof raw.bot_id === 'string' ? 'app' : 'unknown';
}

/** The people and conversations a message's text names by id, without a name of their own. */
function mentioned(raw: Raw): { people: string[]; channels: string[] } {
  const text = textIn(raw);
  return {
    people: [...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^<>]*)?>/g)].map((match) => match[1]),
    channels: [...text.matchAll(/<#([CGD][A-Z0-9]+)\|?>/g)].map((match) => match[1]),
  };
}

/** A message's own text as Slack keeps it, or nothing for one without. */
const ownText = (raw: Raw) => (typeof raw.text === 'string' && raw.text.trim() ? raw.text : '');

/**
 * A message's text as Slack keeps it: its own, or, for one without, its attachments' text, as an
 * app's may be, or a message shared into the conversation without a comment.
 */
function textIn(raw: Raw): string {
  return ownText(raw) || attachedText(raw);
}

/** The text of what a message attaches, such as an app's, or a message shared into the conversation. */
function attachedText(raw: Raw): string {
  if (!Array.isArray(raw.attachments)) return '';
  return raw.attachments
    .flatMap((attachment: unknown) => {
      const { fallback, text } = (typeof attachment === 'object' && attachment !== null ? attachment : {}) as Record<string, unknown>;
      return [typeof text === 'string' && text.trim() ? text : typeof fallback === 'string' ? fallback : ''].filter(Boolean);
    })
    .join('\n');
}

/** How Homing names people and conversations in a message, by their ids: null for one it can't, and undefined for one it didn't look up this time. */
interface Names {
  person(id: string): string | null | undefined;
  channel(id: string): string | null | undefined;
}

/** The name an app chose for a message it wrote, on one line, cut to nameLength, or null for none. */
function appNameOf(raw: Raw): string | null {
  const chosen = [raw.username, (raw.bot_profile as { name?: unknown } | undefined)?.name].find((value) => typeof value === 'string' && oneLine(value));
  return typeof chosen === 'string' ? Array.from(oneLine(chosen)).slice(0, nameLength).join('') : null;
}

/**
 * A message as chat.ts takes it: its id, thread, time, who wrote it, the account's own person by
 * their id, its text made readable, when it was edited and its files by name.
 */
function messageIn(raw: Raw, conversation: string, names: Names, personOf: (id: string) => Person | null | typeof notLookedUp | undefined, account: string): Message {
  const thread = typeof raw.thread_ts === 'string' && tsShape.test(raw.thread_ts) ? raw.thread_ts : undefined;
  const began = thread === raw.ts || (thread === undefined && Number(raw.reply_count) > 0);
  const kind = writerKind(raw);
  let by: Writer = null;
  if (kind === 'system') by = 'system';
  else if (kind === 'app') by = { app: appNameOf(raw) };
  else if (kind === 'person') {
    const person = personOf(raw.user as string);
    // The account's own person, by their id, and their name, which a source keeps, as far as Homing has it.
    if (raw.user === account) by = { person: { name: person && person !== notLookedUp ? person.name : null, address: null, user: true } };
    else if (person === notLookedUp) by = { person: { name: null, address: null, notLookedUp: true } };
    // A person's user that's an app's, whose name says nothing of who wrote it.
    else by = person?.bot ? { app: person.name ?? appNameOf(raw) } : person ? { person: { name: person.name, address: null } } : null;
  }
  const edited = (raw.edited as { ts?: unknown } | undefined)?.ts;
  const files = Array.isArray(raw.files)
    ? raw.files.flatMap((file: unknown) => {
        const { name, title, mode } = (typeof file === 'object' && file !== null ? file : {}) as Record<string, unknown>;
        const named = [name, title].find((value) => typeof value === 'string' && oneLine(value));
        return mode !== 'tombstone' && typeof named === 'string' ? [oneLine(named)] : [];
      })
    : [];
  const own = ownText(raw);
  const text = own || attachedText(raw);
  return {
    id: thread !== undefined && thread !== raw.ts ? `${conversation}/${thread}/${raw.ts}` : `${conversation}/${raw.ts}`,
    thread: began ? `${conversation}/${raw.ts}` : thread !== undefined ? `${conversation}/${thread}` : null,
    at: timeOf(raw.ts),
    by,
    text: readable(text, names),
    // Without text of its own, what it says is what it attaches, which chat.ts says.
    ...(!own && text !== '' && { attached: true }),
    edited: typeof edited === 'string' && tsShape.test(edited) ? timeOf(edited) : null,
    files,
    ...(kind === 'deleted' && { deleted: true }),
    ...(raw[leftOut] && { leftOut: raw[leftOut] }),
  };
}

/** The sorts of conversation a search looks in: every one the person is in, and the public channels they can open. */
const searchedIn = 'public_channel,private_channel,mpim,im';

/**
 * Finds messages by words with Slack's search for assistants, the one search Homing uses there: one
 * request, as the account's owner, in every sort of conversation, at most so many, newest first, which
 * also keeps it by keyword alone, since Slack's answers from its semantic search are left to Slack's
 * own connector. The words go to Slack as given. Nothing else is asked, not a name, a conversation or
 * a thread, so a slow Slack costs one request's time: each found shows who wrote it and where by what
 * the answer itself says, every name on one line without characters that hide or turn text around,
 * and a mention by the name Homing remembers from reading, or as someone. One without what a reference
 * needs, a conversation's id and a ts, and for a reply its thread's ts before its own, each as Slack
 * shapes them, is left out and counted, never guessed. An answer without the list the method
 * documents, or saying it couldn't search messages, is no answer, never nothing found. Slack's guide
 * forbids storing or copying what it returns, so nothing of it outlives the answer: it isn't logged,
 * and teaches the names Homing remembers nothing. Once Slack asks the person to wait before searching
 * again, a search asks nothing until then, saying how long is left.
 */
async function searchMessages(site: string, access: Access, words: string, limit: number, memory: Map<string, Known>, workspaces: Map<string, Limits>): Promise<{ found: Found[]; leftOut?: number }> {
  const method = 'assistant.search.context';
  // Through the use's one point of asking, which takes out what was found in a conversation on the never-read list, and keeps
  // how long Slack asked the person to wait.
  const use = await usingSlack(site, access, memory, workspaces);
  const body = await use.call(method, {
    query: words,
    content_types: 'messages',
    channel_types: searchedIn,
    include_bots: 'true',
    sort: 'timestamp',
    sort_dir: 'desc',
    disable_semantic_search: 'true',
    limit: String(limit),
  });
  const results = body.results as { messages?: unknown } | null | undefined;
  const messages = typeof results === 'object' && results !== null ? results.messages : undefined;
  if (!Array.isArray(messages) || failedFor(body)) throw new SlackUnreachable(method);
  // What Homing remembers from reading, as it is, neither kept longer nor added to. Nobody a hit mentions is looked up, so
  // one it doesn't remember reads @someone or #a channel, which claims nothing of them.
  const kept = memory.get(access.connection);
  const known = kept && kept.until >= Date.now() ? kept : undefined;
  const names: Names = {
    person: (id) => known?.people.get(id)?.name ?? null,
    channel: (id) => {
      const where = known?.conversations.get(id);
      if (where) return where.sort === 'channel' ? where.name : null;
      return known?.absent.has(id) ? null : 'a channel';
    },
  };
  const hits = messages.slice(0, limit).map((raw) => hitIn(raw, access.resource, names));
  const found = hits.filter((hit) => hit !== undefined).map(hitFound);
  const leftOut = hits.length - found.length;
  return leftOut ? { found, leftOut } : { found };
}

/** Whether Slack's search says it couldn't search messages, which means they're missing, not that none matched. */
function failedFor(body: Record<string, unknown>): boolean {
  const metadata = body.response_metadata as { warnings?: unknown } | null | undefined;
  const warnings = [body.warning, ...(Array.isArray(metadata?.warnings) ? metadata.warnings : [])].flatMap((warning) => (typeof warning === 'string' ? warning.split(',') : []));
  return warnings.some((warning) => warning.trim() === 'content_type_search_failed') || (Array.isArray(body.failed_content_types) && body.failed_content_types.includes('messages'));
}

/** What looks like an id of Slack's rather than a name, such as a conversation's or a person's: its shape, with a digit in it, unlike an app named JENKINS. */
const idShape = /^(?=.*\d)[A-Z][A-Z0-9]{6,40}$/;

/**
 * A message Slack's search found, as its answer says it, or undefined for one without what its
 * reference needs, each part as Slack shapes it. Its author and conversation are named only by what
 * the answer carries, and not by an id: the account's own person is the user, by their id; an app
 * says it's one; a direct message, whose id begins with D, is one, as is a group conversation, named
 * by Slack as mpdm-, and anything else is a channel by its name, or one the search didn't name. A
 * mention is by the name Homing already has, or of someone.
 */
function hitIn(raw: unknown, account: string, names: Names): Hit | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { channel_id: conversation, message_ts: ts, thread_ts: thread, author_user_id: author, author_name: by, is_author_bot: bot, channel_name: name, content } = raw as Record<string, unknown>;
  // Each part on its own, before they make a reference, so a conversation's id can't bring a ts of its own.
  if (typeof conversation !== 'string' || !conversationShape.test(conversation) || typeof ts !== 'string' || !tsShape.test(ts)) return undefined;
  // A reply's reference names its thread, which began before it: one Homing can't tell is no reference.
  if (thread != null && (typeof thread !== 'string' || !tsShape.test(thread) || order(thread, ts) > 0)) return undefined;
  const reply = typeof thread === 'string' && thread !== ts;
  const line = (value: unknown) => (typeof value === 'string' ? Array.from(oneLine(value)).slice(0, nameLength).join('') : '');
  const named = line(by);
  const writer = named && named !== author && !idShape.test(named) ? named : null;
  const channel = line(name);
  const text = typeof content === 'string' ? readable(content, names) : '';
  const person: Party = author === account ? { name: writer, address: null, user: true } : writer ? { name: writer, address: null } : { name: null, address: null, notLookedUp: true };
  return {
    id: reply ? `${conversation}/${thread}/${ts}` : `${conversation}/${ts}`,
    thread: typeof thread === 'string' ? `${conversation}/${thread}` : null,
    at: timeOf(ts),
    by: bot === true ? { app: writer } : { person },
    where: conversation.startsWith('D')
      ? { sort: 'direct message' }
      : channel.startsWith('mpdm-') ? { sort: 'group conversation' } : channel && !idShape.test(channel) ? { sort: 'channel', name: channel } : null,
    text,
  };
}

/**
 * Slack's markup as plain text: a mention as @ and the person's name, or @someone for one Slack won't
 * show; a conversation as # and its name, or #a private channel for one Slack won't show; either
 * saying when Homing didn't look it up this time; @here, @channel and @everyone as they are; a user
 * group by its handle; a date as Slack's own words for it; and a link as its label and its address.
 * Then the three characters Slack escapes, and only those, as what they stand for. Anything else in
 * angle brackets is read as a link, as Slack documents.
 */
export function readable(text: string, names: Names): string {
  const decoded = (value: string) => value.replace(/&(amp|lt|gt);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>' })[entity]!);
  const token = (inner: string) => {
    const bar = inner.indexOf('|');
    const target = bar < 0 ? inner : inner.slice(0, bar);
    const label = bar < 0 ? undefined : decoded(inner.slice(bar + 1));
    if (/^@[UW][A-Z0-9]+$/.test(target)) {
      const name = names.person(target.slice(1));
      return name === undefined ? "@someone Homing didn't look up" : `@${name ?? 'someone'}`;
    }
    if (/^#[CGD][A-Z0-9]+$/.test(target)) {
      if (label) return `#${label}`;
      const name = names.channel(target.slice(1));
      return name === undefined ? "#a channel Homing didn't look up" : `#${name || 'a private channel'}`;
    }
    if (/^!(here|channel|everyone)$/.test(target)) return `@${target.slice(1)}`;
    if (target.startsWith('!subteam^')) return label ? `@${label.replace(/^@/, '')}` : '@a group';
    if (target.startsWith('!date^')) {
      const seconds = Number(target.split('^')[1]);
      return label || (Number.isFinite(seconds) ? stamped(new Date(seconds * 1000)) : 'a date');
    }
    if (target.startsWith('!')) return label || target.slice(1);
    const address = decoded(target);
    return label && label !== address && `mailto:${label}` !== address ? `${label} (${address})` : address;
  };
  let read = '';
  let last = 0;
  for (const match of text.matchAll(/<([^<>]*)>/g)) {
    read += decoded(text.slice(last, match.index)) + token(match[1]);
    last = match.index + match[0].length;
  }
  return read + decoded(text.slice(last));
}

/** What a use that may name, or read, only so much gave up on: the use had asked as much as it may, or Slack didn't answer, or asked Homing to wait. */
const unanswered = (error: unknown) => error instanceof AskedEnough || error instanceof SlackUnreachable;

/** Someone Homing didn't name this time. */
const unnamed: Party = { name: null, address: null, notLookedUp: true };

/** A direct message as the list of them gives it: its id, who it's with, where the list says, and what the list said of it. */
interface Direct {
  id: string;
  with?: string;
  listed: Record<string, unknown>;
}

/**
 * The person's direct messages, as the list of them gives them, five pages of 200 at most, in
 * Slack's order: without those on the never-read list, which are never asked about or counted, one
 * with only themselves, where nobody else writes, and one with someone whose account Slack says is
 * deleted. Group conversations aren't among them until Slack shows it gives their read state, which
 * it documents for direct messages only.
 */
async function directsOf(use: Using, me: string, never: NeverRead | undefined): Promise<Direct[]> {
  const method = 'users.conversations';
  const listed: Direct[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < pagesListed; page++) {
    const body = await use.call(method, { types: 'im', exclude_archived: 'true', limit: String(pageLength), ...(cursor && { cursor }) });
    if (!Array.isArray(body.channels)) throw new SlackUnreachable(method);
    for (const one of body.channels as unknown[]) {
      if (typeof one !== 'object' || one === null) continue;
      const channel = one as Record<string, unknown>;
      const { id, is_im: direct, user } = channel;
      if (typeof id !== 'string' || !conversationShape.test(id) || direct !== true) continue;
      if (neverReadConversation(id, never) || user === me || channel.is_user_deleted === true) continue;
      listed.push({ id, ...(typeof user === 'string' && { with: user }), listed: channel });
    }
    cursor = cursorIn(body);
    if (!cursor) break;
  }
  return listed;
}

/**
 * What Slack says of a direct message's read state, by what conversations.info gives it: how many
 * messages that matter to the person they haven't read, as unread_count_display, or, where it gives
 * no count, that its newest message is after their read mark and someone else's, without how many;
 * none, for nothing unread; or undefined where Slack doesn't say, as without a count, a read mark or
 * a newest message.
 */
function unreadOf(channel: Record<string, unknown>, me: string): { count: number | null } | 'none' | undefined {
  const count = channel.unread_count_display;
  if (typeof count === 'number' && Number.isInteger(count) && count >= 0) return count > 0 ? { count } : 'none';
  const mark = channel.last_read;
  const newest = newestOf(channel);
  if (typeof mark !== 'string' || !tsShape.test(mark) || !newest) return undefined;
  // The person's own message is never unread for them, wherever their read mark is.
  return order(newest.ts, mark) > 0 && newest.user !== me ? { count: null } : 'none';
}

/** The newest message conversations.info gives of a conversation, if it gives one as Slack documents a message. */
function newestOf(channel: Record<string, unknown>): Raw | undefined {
  const latest = channel.latest;
  return typeof latest === 'object' && latest !== null && typeof (latest as Raw).ts === 'string' && tsShape.test((latest as Raw).ts) ? (latest as Raw) : undefined;
}

/** A direct message Slack marks something unread in: what conversations.info said of it, how many unread, or null, and its newest message. */
interface Unread {
  direct: Direct;
  channel: Record<string, unknown>;
  count: number | null;
  newest?: Raw;
}

/**
 * Of the person's direct messages, those Slack marks something unread in, from each one's read
 * state, which conversations.info gives and no list of them does: the first directsAsked as Slack
 * lists them, four at a time, while asking lasts, and, rationed, as for what waits in `context`, only
 * while the workspace's share for the minute lasts. How many Slack answered for, and of those, how
 * many it told the read state of: one Slack no longer finds has nothing unread, and one it gives no
 * read state for isn't told. What conversations.info said of each is remembered, so reading it later
 * needn't ask. Once the use has asked as much as it may, or Slack doesn't answer or asks Homing to
 * wait, it asks no more; and it answers nothing when it got no answer at all. It moves no read mark.
 */
async function unreadAmong(use: Using, directs: Direct[], { me, stops, rationed }: { me: string; stops: number; rationed: boolean }): Promise<{ unread: Unread[]; told: number }> {
  const unread: Unread[] = [];
  const most = Math.min(directs.length, directsAsked);
  let answered = 0;
  let told = 0;
  let stopped: unknown;
  let next = 0;
  while (next < most && stopped === undefined && Date.now() < stops) {
    const round: Direct[] = [];
    while (round.length < atOnce && next < most && (!rationed || use.spare())) round.push(directs[next++]);
    // The workspace's share for the minute is used up.
    if (!round.length) {
      stopped = new AskedEnough();
      break;
    }
    const answers = await Promise.all(round.map(async (direct) => {
      try {
        const channel = (await use.call('conversations.info', { channel: direct.id }, { reads: true })).channel;
        if (typeof channel !== 'object' || channel === null) throw new SlackUnreachable('conversations.info');
        const said = channel as Record<string, unknown>;
        // Remembered as asking for the conversation would, which a direct message's answer does without asking; only remembered.
        if (said.is_im === true && typeof said.user === 'string') await use.conversation(direct.id, said).catch(() => undefined);
        return { direct, channel: said };
      } catch (error) {
        if (error instanceof SlackRefused && notThere.has(error.code)) return { direct };
        if (!unanswered(error)) throw error;
        stopped ??= error;
        return undefined;
      }
    }));
    for (const answer of answers) {
      if (!answer) continue;
      answered++;
      const state = answer.channel ? unreadOf(answer.channel, me) : 'none';
      if (state === undefined) continue;
      told++;
      if (state !== 'none') unread.push({ direct: answer.direct, channel: answer.channel!, count: state.count, newest: newestOf(answer.channel!) });
    }
  }
  if (!answered && most) throw stopped ?? new SlackUnreachable('conversations.info');
  return { unread, told };
}

/** A conversation's newest message, as its history gives it, which Homing asks for only where the count said something is unread and conversations.info gave no newest message. */
async function newestIn(use: Using, conversation: string): Promise<Raw | undefined> {
  const method = 'conversations.history';
  return messagesIn(method, await use.call(method, { channel: conversation, limit: '1' })).messages[0];
}

/** A message's id in Homing, from its ts and its thread's. */
const idOf = (conversation: string, raw: Raw) =>
  typeof raw.thread_ts === 'string' && tsShape.test(raw.thread_ts) && raw.thread_ts !== raw.ts ? `${conversation}/${raw.thread_ts}/${raw.ts}` : `${conversation}/${raw.ts}`;

/**
 * Who someone in a chat is, as a list of what waits names them: by their name, as Homing remembers it
 * or Slack says, an app's said to be one, someone Slack won't show unnamed, and someone Homing didn't
 * look up within what a use may ask said so.
 */
async function partyOf(use: Using, id: string): Promise<Party> {
  try {
    const person = await use.person(id);
    return { name: person?.name ?? null, address: null, ...(person?.bot && { app: true }) };
  } catch (error) {
    if (unanswered(error)) return unnamed;
    throw error;
  }
}

/**
 * Who a direct message or group conversation is with besides the person, by name, from what the list
 * or conversations.info said of it, and for a group conversation, its members; or that it's the
 * person's direct message with themselves, with nobody else; or the channel it is. Never the person.
 * Where Homing didn't get to ask within what a use may, someone it didn't name, for one said to be a
 * direct message or group conversation, and nobody, as for one that isn't there, for anything else.
 */
async function withWhom(use: Using, me: string, conversation: string, said?: Record<string, unknown>): Promise<{ group: boolean; people: Party[] } | { own: true } | { channel: string | null }> {
  let where: Remembered | null;
  try {
    where = await use.conversation(conversation, said);
  } catch (error) {
    if (unanswered(error)) return said?.is_im === true || said?.is_mpim === true ? { group: said.is_mpim === true, people: [unnamed] } : { group: false, people: [] };
    throw error;
  }
  if (!where) return { group: false, people: [] };
  if (where.sort === 'channel') return { channel: where.name };
  const others = where.people.filter((id) => id !== me);
  if (where.sort === 'direct message' && !others.length) return { own: true };
  return { group: where.sort === 'group conversation', people: await Promise.all(others.map((id) => partyOf(use, id))) };
}

/**
 * A message as a list of what waits shows it, without what it's read with: who wrote it, named as
 * reading names them, and with words, its words made readable, people and channels it mentions by
 * name, unless they may be someone else's or it's a line the system wrote, without anything it
 * shares from a conversation on the never-read list. A name Homing didn't look up within what a use
 * may ask says so.
 */
async function messageShown(use: Using, conversation: string, raw: Raw, never: NeverRead | undefined, words: boolean): Promise<{ by: Party | null; words?: string }> {
  const message = withoutNeverRead(raw, never);
  const writer = writerKind(message) === 'person' && typeof message.user === 'string' ? [message.user] : [];
  const mentions = words ? mentioned(message) : { people: [], channels: [] };
  const lookUp = async <T>(ids: string[], one: (id: string) => Promise<T | null>): Promise<Map<string, T | null | typeof notLookedUp>> => {
    const all = await Promise.all(ids.map((id) => one(id).catch((error: unknown) => (unanswered(error) ? notLookedUp : Promise.reject(error)))));
    return new Map(ids.map((id, at) => [id, all[at]] as const));
  };
  const [people, channels] = await Promise.all([lookUp([...new Set([...writer, ...mentions.people])], use.person), lookUp([...new Set(mentions.channels)], use.mention)]);
  const names: Names = {
    person: (id) => {
      const one = people.get(id);
      return one === notLookedUp ? undefined : (one?.name ?? null);
    },
    channel: (id) => {
      const one = channels.get(id);
      if (one === notLookedUp) return undefined;
      return one && one.sort === 'channel' ? one.name : null;
    },
  };
  const found = messageFound(messageIn(message, conversation, names, (id) => people.get(id), use.account));
  return { by: found.author, ...(words && found.preview !== undefined && { words: found.preview }) };
}

/**
 * The person's direct messages Slack marks something unread in, newest first, at most most, each by
 * its newest message's id and time, with how many unread; and, for the first shown, who it's with,
 * by name, and with words, its newest message, by who wrote it and its words. Whether there were more
 * than most, and how many Slack told the read state of, of how many there are, where it didn't tell
 * them all. Rationed, as for what waits in `context`, it asks only within the workspace's share for
 * the minute.
 */
async function unreadIn(use: Using, access: Access, { most, shown, stops, words, rationed }: { most: number; shown: number; stops: number; words: boolean; rationed: boolean }): Promise<{ listed: Entry[]; more: boolean; asked?: AskedAbout }> {
  const directs = await directsOf(use, access.resource, access.neverRead);
  const { unread, told } = await unreadAmong(use, directs, { me: access.resource, stops, rationed });
  // The newest message, where the count said something is unread and conversations.info gave none, which only the history then tells.
  await Promise.all(unread.filter((one) => !one.newest).map(async (one) => {
    one.newest = await newestIn(use, one.direct.id).catch((error: unknown) => (unanswered(error) ? undefined : Promise.reject(error)));
  }));
  const newestFirst = [...unread].sort((a, b) => order(b.newest?.ts ?? '0.000000', a.newest?.ts ?? '0.000000'));
  const kept = newestFirst.slice(0, most);
  const named = kept.slice(0, shown);
  // Everyone the first are with, at once where there are many, then each.
  await use.people(named.flatMap((one) => (one.direct.with ? [one.direct.with] : []))).catch((error: unknown) => (unanswered(error) ? undefined : Promise.reject(error)));
  const listed = await Promise.all(kept.map(async (one, at): Promise<Entry> => {
    const id = one.newest ? idOf(one.direct.id, one.newest) : one.direct.id;
    const whom = at < shown ? await withWhom(use, access.resource, one.direct.id, one.channel) : { group: false, people: [unnamed] };
    const newest = words && one.newest ? await messageShown(use, one.direct.id, one.newest, access.neverRead, true).catch((error: unknown) => (unanswered(error) ? undefined : Promise.reject(error))) : undefined;
    return {
      id,
      title: null,
      at: one.newest ? timeOf(one.newest.ts) : null,
      author: 'people' in whom ? (whom.people[0] ?? null) : null,
      audience: 'unknown',
      where: null,
      unread: one.count,
      ...(newest && { newestFrom: newest.by, ...(newest.words !== undefined && { preview: newest.words }) }),
    };
  }));
  return { listed, more: unread.length > most, ...(told < directs.length && { asked: { some: told, of: directs.length, items: directsSaid } }) };
}

/** A message the person saved for later, as todos.list gives it: where, its ts, its thread's for a reply, as its link says, and when it's due, or null for no time. */
interface Saved {
  conversation: string;
  ts: string;
  thread?: string;
  due: Date | null;
}

/** How many to-dos a page of todos.list holds at most, as Slack documents it, and how many pages Homing asks for at most. */
const savedPage = 50;
const savedPages = 4;

/**
 * Slack saying the person's saved items aren't there for Homing to give, each of which says nothing
 * of them in `context`: the workspace doesn't keep them; the token lacks the permission, which
 * signing in again asks for; or Slack doesn't give them to that sort of token, or in that workspace,
 * whatever the person allows.
 */
const savedOff = { feature_not_enabled: undefined, missing_scope: 'not allowed', not_allowed_token_type: 'not given', enterprise_is_restricted: 'not given' } as const;

/**
 * A saved message as todos.list gives one: only one saved from a message, still pending, with its
 * conversation and ts as Slack documents them, and its thread's ts from its link, for a reply, or
 * undefined for anything else, such as a to-do someone wrote themselves, or a file.
 */
function savedOf(todo: unknown): Saved | undefined {
  if (typeof todo !== 'object' || todo === null) return undefined;
  const { source_type: source, status, channel_id: conversation, message_ts: ts, date_due: due, permalink } = todo as Record<string, unknown>;
  if (source !== 'message' || (status !== undefined && status !== 'pending')) return undefined;
  if (typeof conversation !== 'string' || !conversationShape.test(conversation) || typeof ts !== 'string' || !tsShape.test(ts)) return undefined;
  let thread: string | null = null;
  try {
    thread = typeof permalink === 'string' ? new URL(permalink).searchParams.get('thread_ts') : null;
  } catch {
    thread = null;
  }
  return { conversation, ts, ...(thread && tsShape.test(thread) && thread !== ts && { thread }), due: typeof due === 'number' && Number.isFinite(due) && due > 0 ? new Date(due * 1000) : null };
}

/**
 * The messages the person saved for later, as todos.list gives their pending to-dos, soonest due
 * first and those without a time last, at most most, without any in a conversation on the never-read
 * list, which is never asked about or counted: each by its id, when it's due and whether that has
 * passed; and, for the first shown, who wrote it and where, and with words, its words. Whether there
 * were more than most, or more pages than Homing asked for. Undefined in a workspace that doesn't
 * keep them; not allowed without the permission, which then asks Slack nothing, or when Slack says
 * the token lacks it; and not given where Slack doesn't give them to Homing at all.
 */
async function savedIn(use: Using, access: Access, { now, most, shown, stops, words }: { now: Date; most: number; shown: number; stops: number; words: boolean }): Promise<{ listed: Entry[]; more: boolean } | 'not allowed' | 'not given' | undefined> {
  const method = 'todos.list';
  if (!access.scopes?.includes(savedScope)) return 'not allowed';
  const saved: Saved[] = [];
  let cursor: string | undefined;
  let more = false;
  for (let page = 0; ; page++) {
    let body: Record<string, unknown>;
    try {
      body = await use.call(method, { status: 'pending', sort_by: 'date_due', sort_direction: 'asc', limit: String(Math.min(savedPage, most + 1)), ...(cursor && { cursor }) });
    } catch (error) {
      if (page === 0 && error instanceof SlackRefused && Object.hasOwn(savedOff, error.code)) return savedOff[error.code as keyof typeof savedOff];
      throw error;
    }
    if (!Array.isArray(body.todos)) throw new SlackUnreachable(method);
    for (const todo of body.todos as unknown[]) {
      const one = savedOf(todo);
      if (one && !neverReadConversation(one.conversation, access.neverRead)) saved.push(one);
    }
    cursor = cursorIn(body);
    if (!cursor) break;
    if (saved.length > most || page + 1 === savedPages || Date.now() >= stops) {
      more = true;
      break;
    }
  }
  const soonest = saved.map((one, at) => ({ one, at })).sort((a, b) => {
    const [x, y] = [a.one.due?.getTime() ?? Infinity, b.one.due?.getTime() ?? Infinity];
    return x === y ? a.at - b.at : x - y;
  }).map(({ one }) => one);
  const kept = soonest.slice(0, most);
  const listed = await Promise.all(kept.map(async (one, at): Promise<Entry> => {
    const id = one.thread ? `${one.conversation}/${one.thread}/${one.ts}` : `${one.conversation}/${one.ts}`;
    const marks = one.due && one.due.getTime() <= now.getTime() ? [overdue] : [];
    const entry: Entry = { id, title: null, at: timeOf(one.ts), author: unnamed, audience: 'unknown', where: null, due: one.due, marks };
    if (at >= shown) return entry;
    const [message, whom] = await Promise.all([savedMessage(use, one, access.neverRead, words), withWhom(use, access.resource, one.conversation)]);
    const preview = message?.words;
    const among = 'own' in whom ? { said: amongSaid.own, people: [] } : 'people' in whom && whom.people.length ? { said: amongSaid[whom.group ? 'group conversation' : 'direct message'], people: whom.people } : undefined;
    return {
      ...entry,
      author: message ? message.by : unnamed,
      ...('channel' in whom ? { where: whom.channel } : among && { among }),
      ...(preview !== undefined && { preview }),
    };
  }));
  return { listed, more: more || saved.length > most };
}

/**
 * A saved message, found where it is, in its thread for a reply, without what it's read with: who
 * wrote it, and with words, its words, as a list of what waits shows them; nobody when it isn't
 * there; or undefined when Homing didn't get to it within what a use may ask.
 */
async function savedMessage(use: Using, saved: Saved, never: NeverRead | undefined, words: boolean): Promise<{ by: Party | null; words?: string } | undefined> {
  try {
    const found = saved.thread ? await inThread(use, saved.conversation, saved.thread, saved.ts) : await onItsOwn(use, saved.conversation, saved.ts, false);
    return found ? await messageShown(use, saved.conversation, found.message, never, words) : { by: null };
  } catch (error) {
    if (unanswered(error)) return undefined;
    throw error;
  }
}

/**
 * What waits for the person in their chat (spec §7), as Slack marks it, never judged: their direct
 * messages with something unread, asked within the workspace's share for the minute, and the
 * messages they saved for later, each list as a part `in` names, asked for at once, within the time
 * a search gives a place, asking for no more after asking. A list Slack doesn't answer for, or asks
 * Homing to wait for, or that asked as much as it may, says Homing didn't get through it this time,
 * and the other comes whole; both not answering is Slack not answering. Saved messages say nothing
 * where Slack has nothing to say of them, or doesn't let Homing see them.
 */
async function chatWaiting(use: Using, access: Access, { now, most, shown, asking }: { now: Date; most: number; shown: number; asking: number }): Promise<Waits[]> {
  const stops = Date.now() + asking;
  const [unread, saved] = await Promise.allSettled([
    unreadIn(use, access, { most, shown, stops, words: false, rationed: true }),
    savedIn(use, access, { now, most, shown, stops, words: false }),
  ]);
  // A list that failed on its own, as for a refusal of that list alone; a token Slack refused, or anything else, is the place's.
  const alone = (error: unknown) => unanswered(error) || (error instanceof SlackRefused && !tokenRefused.has(error.code));
  const failed = [unread, saved].flatMap((one) => (one.status === 'rejected' ? [one.reason as unknown] : []));
  const whole = failed.find((error) => !alone(error));
  if (whole !== undefined) throw whole;
  if (failed.length === 2) throw failed[0];
  const notThrough = { listed: [], more: true };
  return [
    { what: chatWaits.unread, rest: { in: 'unread' }, ...(unread.status === 'fulfilled' ? unread.value : notThrough) },
    ...(saved.status === 'rejected' ? [{ what: chatWaits.saved, rest: { in: 'saved' }, ...notThrough }]
      : typeof saved.value === 'object' ? [{ what: chatWaits.saved, rest: { in: 'saved' }, ...saved.value }] : []),
  ];
}

/**
 * One part of the person's chat, as `search` with `in` lists it: their direct messages with something
 * unread, newest first, or the messages they saved for later, soonest due first, each with its
 * words, by when each came, from one moment until another, within the requests one use may make, as
 * long as asking says; with how many Slack told the read state of, of how many there are, where it
 * didn't tell them all. Any other part isn't there. A chat is never listed but a part at a time.
 */
async function chatListed(use: Using, access: Access, window: { from: Date; until: Date; most: number; asking: number; where?: string }): Promise<{ listed: Entry[]; through: Date; where: string; asked?: AskedAbout; partly?: boolean } | Nowhere> {
  const where = window.where?.trim().toLowerCase();
  if (where === undefined) throw new Error('A chat is listed only a part at a time.');
  if (!Object.hasOwn(chatParts, where)) return { nowhere: 'missing' };
  const stops = Date.now() + window.asking;
  const then = (entry: Entry) => entry.at === null || (entry.at >= window.from && entry.at < window.until);
  if (where === 'unread') {
    const { listed, more, asked } = await unreadIn(use, access, { most: window.most, shown: window.most, stops, words: true, rationed: false });
    return { listed: listed.filter(then), through: window.from, where, ...(asked && { asked }), ...(more && { partly: true }) };
  }
  const saved = await savedIn(use, access, { now: new Date(), most: window.most, shown: window.most, stops, words: true });
  if (typeof saved === 'string') return { nowhere: saved };
  return { listed: (saved?.listed ?? []).filter(then), through: window.from, where, ...(saved?.more && { partly: true }) };
}

/** What message.send asks of a chat: where the message goes, a message by its id, or a channel or someone by their name, and its text. */
export interface ToSend {
  to: { message: string } | { name: string };
  text: string;
  from: string;
}

/** How many of the person's channels Homing looks through at most for one by its name, in pages of so many. */
const channelPages = 10;
const channelPage = 999;

/**
 * A message as it would go, for the person to approve (spec §6), asking Slack only what reading asks,
 * and writing nothing: with a name, the channels the person is in and the workspace's people, and
 * then that channel, with how many are in it, or whether the person has a direct message with
 * that someone, which Homing opens only as it's sent; with a message's id, the message, its
 * conversation and who it names, as `read` asks. A text Homing doesn't write is refused before Slack
 * is asked anything, and a conversation on the person's never-read list is withheld, as reading it is.
 */
async function toSend(site: string, access: Access, memory: Map<string, Known>, workspaces: Map<string, Limits>, asked: ToSend): Promise<MessageAsked | 'withheld'> {
  const refused = messageRefused(asked.text, escaped(asked.text));
  if (refused) return refused;
  const use = await usingSlack(site, access, memory, workspaces);
  let conversation: string;
  let thread: string | null = null;
  let answers: OutgoingMessage['answers'] = null;
  let found: Item | undefined;
  if ('name' in asked.to) {
    const named = await placeNamed(use, asked.to.name, asked.from);
    if ('refused' in named) return named;
    if ('person' in named) return toPerson(use, access, asked, named.person);
    // A conversation on the never-read list is never written to, and nothing more is asked of it.
    if (neverReadConversation(named.channel, access.neverRead)) return 'withheld';
    conversation = named.channel;
  } else {
    const read = await readMessage(use, asked.to.message, { related: false, never: access.neverRead });
    if (read === 'withheld') return read;
    if (!read) return { refused: 'There is no message with that reference that you can see.', refusal: 'not found' };
    found = read;
    conversation = idParts.exec(found.envelope.id)![1];
  }
  const where = await use.counted(conversation);
  // Slack just answered for the conversation, so it's there: saying next that it isn't is no answer.
  if (!where) throw new SlackUnreachable('conversations.info');
  const people = 'people' in where ? await Promise.all(where.people.map(async (id): Promise<Party> => {
    const person = await use.person(id);
    return { name: person?.name ?? null, address: null, ...(person?.bot && { app: true }) };
  })) : [];
  const at: Conversation = where.sort === 'channel' ? channelOf(where) : { sort: where.sort, people };
  if (found) {
    const message = { id: found.envelope.id, thread: found.envelope.conversation ?? null };
    thread = answerLands(at, message)?.split('/')[1] ?? null;
    answers = {
      by: found.envelope.author,
      at: found.envelope.at?.toISOString() ?? null,
      edited: found.fields.some(([label]) => label === 'Edited'),
      reply: found.envelope.id.split('/').length === 3,
      text: openingOf(found.text ?? ''),
      id: found.envelope.id.split('/').at(-1)!,
      fingerprint: saidPrint((found as Item & { [keptText]?: string })[keptText] ?? ''),
    };
  }
  // The newest message where it goes now, by Slack's own clock, so a look later tells what came there since.
  const newest = await newestWhere(use, conversation, thread);
  return {
    message: {
      from: asked.from,
      app: 'Slack',
      conversation,
      thread,
      where: at,
      people: where.sort === 'channel' ? where.members : people.length + 1,
      // In a direct message, the other person there, so one to them by their name goes to the same place.
      ...(where.sort === 'direct message' && where.people[0] && { other: where.people[0] }),
      answers,
      text: asked.text,
      newest,
    },
  };
}

/** Why Homing won't write a message, for the assistant, and which refusal that is. */
type Refusal = Extract<MessageAsked, { refused: string }>;

/**
 * A message to someone by their name, as it would go: in the direct message the person has with them,
 * if Slack lists one, or in a new one, which Homing opens only as it's sent. One on the person's
 * never-read list is withheld. Nothing is written.
 */
async function toPerson(use: Using, access: Access, asked: ToSend, person: Listed): Promise<MessageAsked | 'withheld'> {
  const { name, full } = shownOf(person);
  const direct = await directWith(use, person.id);
  if (direct === 'cut') {
    return {
      refused: `Homing couldn't look through all the user's direct messages in ${asked.from}, as there are more than it lists at once, so it can't tell whether they have one with ${quoted(name)}. Nothing waits.`,
      refusal: 'not found',
    };
  }
  if (direct && neverReadConversation(direct, access.neverRead)) return 'withheld';
  return {
    message: {
      from: asked.from,
      app: 'Slack',
      conversation: direct,
      thread: null,
      where: { sort: 'direct message', people: [{ name, address: null }] },
      people: 2,
      person: { id: person.id, name, full, title: person.title, external: person.external, starts: direct === null },
      answers: null,
      text: asked.text,
      // The newest message there now, so a look later tells what came since; a direct message there's none of yet has none.
      ...(direct !== null && { newest: await newestWhere(use, direct, null) }),
    },
  };
}

/**
 * The direct message the person has with someone, by its id, as the list of their direct messages
 * says, which opens nothing: null when there's none, and cut when they have more than Homing looks
 * through.
 */
async function directWith(use: Using, person: string): Promise<string | null | 'cut'> {
  const method = 'users.conversations';
  let cursor: string | undefined;
  for (let page = 0; page < channelPages; page++) {
    const body = await use.call(method, { types: 'im', limit: String(channelPage), ...(cursor && { cursor }) });
    if (!Array.isArray(body.channels)) throw new SlackUnreachable(method);
    for (const one of body.channels as unknown[]) {
      const { id, user, is_im: direct } = (typeof one === 'object' && one !== null ? one : {}) as Record<string, unknown>;
      if (typeof id === 'string' && conversationShape.test(id) && direct === true && user === person) return id;
    }
    cursor = cursorIn(body);
    if (!cursor) return null;
  }
  return 'cut';
}

/**
 * Where a name points: a channel the person is in, by its name exactly as Slack shows it, or someone
 * in the workspace, by their name under the fold or their id; only a channel with # before it, and
 * only someone with @. Or why Homing won't write there: nothing has that name, or both a channel and
 * someone do, or more than one channel or person shows it, or there are more of either than Homing
 * looks through.
 */
async function placeNamed(use: Using, name: string, from: string): Promise<{ channel: string } | { person: Listed } | Refusal> {
  const only = name.startsWith('#') ? 'channel' : name.startsWith('@') ? 'person' : undefined;
  const wanted = only ? name.slice(1) : name;
  const shown = JSON.stringify(oneLine(wanted));
  const channel = only === 'person' ? 'none' : await channelNamed(use, wanted, from);
  let person = only === 'channel' ? 'none' : await personNamed(use, wanted, from);
  // Nobody among the people Homing looked through, when there are more: nobody, beside a channel by that name, and otherwise can't tell.
  if (person === 'cut') {
    if (channel !== 'none') person = 'none';
    else {
      return {
        refused: `Homing couldn't look through everyone in ${from}, as there are more people than it lists at once, so it can't tell who shows the name ${shown}, or that only one does. Nothing waits.`,
        refusal: 'not found',
      };
    }
  }
  // A channel and someone by that name, each found; when either can't be told, why it can't.
  if (channel !== 'none' && person !== 'none') {
    if (typeof channel !== 'string') return channel;
    if ('refused' in person) return person;
    return { refused: `Both a channel and someone in ${from} show the name ${shown}. Write ${JSON.stringify(`#${oneLine(wanted)}`)} for the channel, or ${JSON.stringify(`@${oneLine(wanted)}`)} for the person. Nothing waits.`, refusal: 'bad input' };
  }
  if (channel !== 'none') return typeof channel === 'string' ? { channel } : channel;
  if (person !== 'none') return 'refused' in person ? person : { person };
  if (only === 'channel') {
    return { refused: `The user isn't in a channel called ${shown} in ${from}. Give its name exactly as Slack shows it, without characters that hide text, or answer a message by its reference. Nothing waits.`, refusal: 'not found' };
  }
  if (only === 'person') {
    return { refused: `Nobody Homing can write to in ${from} shows the name ${shown}. Give the name they show in Slack, or their full name. Nothing waits.`, refusal: 'not found' };
  }
  return {
    refused: `The user isn't in a channel called ${shown} in ${from}, and nobody Homing can write to there shows that name. Give a channel's name exactly as Slack shows it, without characters that hide text, a person's name as Slack shows it or their full name, or answer a message by its reference. Nothing waits.`,
    refusal: 'not found',
  };
}

/**
 * Someone in the workspace a message can go to: by Slack's id for them, first and only; or by the
 * name they chose to show or their full name, under the fold, so a name that differs only in case,
 * form or a hidden character is theirs too. Or none, or cut when there's nobody by it among more
 * people than Homing looks through; or why Homing won't write to them: several show that name, which
 * it lists with what tells them apart, or with nothing that does, or there may be another past those
 * it looked through.
 */
async function personNamed(use: Using, wanted: string, from: string): Promise<Listed | 'none' | 'cut' | Refusal> {
  const { people, cut } = await use.everyone();
  const byId = people.find((one) => one.id === wanted);
  if (byId) return byId;
  const name = folded(wanted);
  const all = name ? people.filter((one) => [one.display, one.full].some((named) => named && folded(named) === name)) : [];
  if (!all.length) return cut ? 'cut' : 'none';
  const shown = JSON.stringify(oneLine(wanted));
  if (cut) {
    return {
      refused: `Homing couldn't look through everyone in ${from}, as there are more people than it lists at once, so it can't tell that only one shows the name ${shown}. Nothing waits.`,
      refusal: 'bad input',
    };
  }
  if (all.length === 1) return all[0];
  // What the user is told them apart by: their names, title and organization, under the fold, so two that only look different aren't.
  const told = all.map((one) => {
    const { name, full } = shownOf(one);
    return { one, said: { name, full, title: one.title, external: one.external }, by: JSON.stringify([folded(name), folded(full ?? ''), folded(one.title ?? ''), one.external]) };
  });
  if (new Set(told.map((one) => one.by)).size < told.length) {
    return {
      refused: `${all.length} people in ${from} show the name ${shown}, and some of them have the same name, full name, title and organization, so Homing can't tell them apart: the user can write to them in Slack. Nothing waits.`,
      refusal: 'bad input',
    };
  }
  const lines = told.map(({ one, said }) => `- ${addresseeSaid(said)}${one.title ? '' : ', without a title'}: to "@${one.id}"`);
  return {
    refused: `${all.length} people in ${from} show the name ${shown}, so Homing can't tell which one is meant:\n${lines.join('\n')}\nAsk the user which one they mean, then write to that one by what follows "to". Nothing waits.`,
    refusal: 'bad input',
  };
}

/**
 * A channel the person is in, by its name exactly as Slack names it, never one that differs by a
 * character that hides or turns text around: or none, when no channel has that name; or why Homing
 * won't post there, as another shows the same, or the person is in more channels than Homing looks
 * through, where another may show the same.
 */
async function channelNamed(use: Using, wanted: string, from: string): Promise<string | 'none' | Refusal> {
  const exact: string[] = [];
  let alike = 0;
  let cursor: string | undefined;
  const method = 'users.conversations';
  for (let page = 0; ; page++) {
    if (page === channelPages) {
      return {
        refused: `Homing couldn't look through all the channels the user is in in ${from}, as there are more than it lists at once, so it can't tell that only one shows the name ${JSON.stringify(oneLine(wanted))}. Answer a message there by its reference, as \`read\` gives it, instead. Nothing waits.`,
        refusal: 'not found',
      };
    }
    const body = await use.call(method, { types: 'public_channel,private_channel', limit: String(channelPage), ...(cursor && { cursor }) });
    if (!Array.isArray(body.channels)) throw new SlackUnreachable(method);
    for (const one of body.channels as unknown[]) {
      const { id, name: named } = (typeof one === 'object' && one !== null ? one : {}) as Record<string, unknown>;
      if (typeof id !== 'string' || !/^[A-Z][A-Z0-9]{1,40}$/.test(id) || typeof named !== 'string') continue;
      if (named === wanted) exact.push(id);
      else if (oneLine(named) === oneLine(wanted)) alike++;
    }
    const next = (body.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    cursor = typeof next === 'string' && next ? next : undefined;
    if (!cursor) break;
  }
  const shown = JSON.stringify(oneLine(wanted));
  if (exact.length === 1 && alike === 0) return exact[0];
  if (exact.length) {
    return { refused: `More than one channel the user is in in ${from} shows the name ${shown}, so Homing can't tell which one is meant. Answer a message there by its reference instead. Nothing waits.`, refusal: 'bad input' };
  }
  return 'none';
}

/** Text as Slack takes it to show as it is: &, < and > escaped, so nothing in it becomes a mention, a link's label or a date. */
export const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Nothing was posted: Slack didn't answer for the token Homing took just before the post, or for the
 * read before it, or opened another conversation than the one Send's look read, which says why.
 */
class NotPosted extends Error {
  override name = 'NotPosted';
  readonly why?: string;
  constructor(why?: string) {
    super('Nothing was posted.');
    this.why = why;
  }
}

/** Slack didn't open the direct message a message goes in, refusing with its code, or not answering, so nothing was posted. */
class NotOpened extends Error {
  override name = 'NotOpened';
  readonly code?: string;
  constructor(code?: string) {
    super('Slack didn’t open the direct message.');
    this.code = code;
  }
}

/** The most messages whose direct message Send's look read, or Slack opened, Homing remembers. */
const postsKept = 1_000;

/** Why a message to someone isn't posted in the direct message Slack opened: it isn't the one Send's look read. */
const notLookedAt = (name: string) => `Slack opened another conversation with ${name} than the one Homing checked, so it wasn’t posted`;

/** Remembers what's kept by a message Homing posts, at most so many, the oldest forgotten first. */
function keep<T>(kept: Map<string, T>, shown: string, value: T) {
  kept.delete(shown);
  if (kept.size >= postsKept) kept.delete(kept.keys().next().value!);
  kept.set(shown, value);
}

/**
 * As the person approves a message, after Homing looked whether they answered there themselves (spec
 * §6): why it can't go, when Slack says the message it answers is gone, or no longer finds the
 * conversation for the person, or the conversation is on their never-read list, said as it was when
 * they pressed Send, since Homing never checks it again; so is why it can't go to someone by their
 * name, as Slack says of them then. The conversation is the one it was proposed for, or, for a
 * message to someone the person had none with then, the direct message they have now, as the list of
 * their direct messages says, or none yet, which opens nothing. Slack not answering, or asking Homing to wait, throws, so the message
 * still waits and nothing was posted; so does a token Slack refused, which is renewed and asked again.
 */
async function stillThere(use: Using, held: OutgoingMessage): Promise<string | undefined> {
  if (held.person) {
    const gone = await personGone(use, held.person);
    if (gone) return gone;
  }
  try {
    // The conversation it was proposed for, or, to someone there was none with then, the one they have now, if any.
    let conversation = held.conversation;
    if (conversation === null && held.person) {
      const direct = await directWith(use, held.person.id);
      if (direct !== 'cut') conversation = direct;
    }
    if (conversation !== null) await newestWhere(use, conversation, held.thread);
  } catch (error) {
    if (error instanceof SlackWithheld) return 'When you pressed Send, the conversation was on your never-read list, so Homing sent nothing there.';
    if (error instanceof SlackRefused && error.code === 'thread_not_found') return 'When you pressed Send, the message it answers was gone from Slack, so nothing was sent.';
    if (error instanceof SlackRefused && error.code === 'channel_not_found') return 'When you pressed Send, Slack couldn’t find that conversation for you, so nothing was sent.';
    throw error;
  }
  return undefined;
}

/**
 * Why a message can't go to someone by their name any more, as Slack says of them as the person
 * presses Send, asked then and never from what Homing remembers: their account is gone or deactivated,
 * Slack no longer shows them, they're not someone Homing writes to, or they show another name, full
 * name or title than the message showed. Undefined when they're as it showed them.
 */
async function personGone(use: Using, person: Addressee): Promise<string | undefined> {
  const method = 'users.info';
  let body: Record<string, unknown>;
  try {
    body = await use.call(method, { user: person.id });
  } catch (error) {
    if (error instanceof SlackRefused && (error.code === 'user_not_found' || error.code === 'user_not_visible')) return `When you pressed Send, Slack no longer showed you ${person.name}, so nothing was sent.`;
    throw error;
  }
  const user = body.user;
  if (typeof user !== 'object' || user === null || (user as { id?: unknown }).id !== person.id) throw new SlackUnreachable(method);
  if ((user as { deleted?: unknown }).deleted === true) return `When you pressed Send, ${person.name}’s account in Slack was deactivated, so nothing was sent.`;
  const now = addressable(user as Record<string, unknown>);
  if (!now) return `When you pressed Send, Slack no longer said ${person.name} was someone Homing writes to, so nothing was sent.`;
  const shown = shownOf(now);
  if (shown.name !== person.name || shown.full !== person.full || now.title !== person.title) return `When you pressed Send, ${person.name} showed another name or title in Slack than this message did, so nothing was sent.`;
  return undefined;
}

/**
 * Posts what the person approved, once (spec §6), the last thing it asks Slack, since a token Slack
 * refuses runs it all again once renewed. For a message to someone by their name, Slack first opens
 * the direct message with them, which gives the one there is, or a new one, and is safe to ask again;
 * it's posted only in the conversation Send's look read: the one it was proposed for, or, when there
 * was none then, the one the look found, or, when it found none, a new one with nothing in it yet,
 * which Homing reads to tell. Anything else posts nothing, and says why. It goes escaped, so it
 * mentions nobody, in its thread or the conversation, and never also to the channel. Slack not
 * answering for the token, the opening or the read before the post means nothing was posted. Once
 * Slack answers, what it stored is compared with what was sent, and a difference is logged, without
 * either.
 */
async function post(site: string, access: Access, memory: Map<string, Known>, workspaces: Map<string, Limits>, held: OutgoingMessage, looked: Map<string, string | null>, opened: Map<string, string>): Promise<Sent> {
  // Nothing was posted yet: any trouble but a token Slack refused, or a conversation on the never-read list, means it wasn't.
  const before = <T>(work: () => Promise<T>) =>
    work().catch((error: unknown) => {
      if (error instanceof SlackUnreachable || error instanceof AskedEnough || (error instanceof SlackRefused && !tokenRefused.has(error.code))) throw new NotPosted();
      throw error;
    });
  const use = await before(() => usingSlack(site, access, memory, workspaces));
  let conversation = held.conversation;
  if (held.person) {
    // What Send's look just read: none means it didn't look, so nothing is posted.
    const read = held.conversation ?? looked.get(held.shown);
    if (read === undefined) throw new NotPosted();
    const direct = await openWith(use, held.person.id);
    if (read !== null ? direct !== read : (await before(() => newestWhere(use, direct, null))) !== noneYet) throw new NotPosted(notLookedAt(held.person.name));
    keep(opened, held.shown, direct);
    conversation = direct;
  }
  if (conversation === null) throw new NotPosted();
  const method = 'chat.postMessage';
  const answer = await use.call(method, { channel: conversation, text: escaped(held.text), ...(held.thread !== null && { thread_ts: held.thread }) });
  // Posted, as far as Slack says, only with the ts of what it posted: without one, it's no answer.
  if (typeof answer.ts !== 'string' || !tsShape.test(answer.ts)) throw new SlackUnreachable(method);
  const stored = (answer.message as { text?: unknown } | undefined)?.text;
  if (typeof stored !== 'string' || !sameText(held.text, stored)) console.error('slack: what Slack stored of a message Homing posted differs from what it sent');
  return sentAs(conversation, held.thread, answer.ts);
}

/**
 * Opens the direct message with someone, as conversations.open does, which gives the one the person
 * has with them, or starts one: its id, once Slack says it's a direct message with them. Anything
 * else, a refusal or no answer, means nothing was posted, except a token Slack refused, which is
 * renewed and asked again.
 */
async function openWith(use: Using, person: string): Promise<string> {
  let body: Record<string, unknown>;
  try {
    body = await use.call('conversations.open', { users: person, return_im: 'true' });
  } catch (error) {
    if (error instanceof SlackRefused && tokenRefused.has(error.code)) throw error;
    throw new NotOpened(error instanceof SlackRefused ? error.code : undefined);
  }
  const { id, is_im: direct, user } = (typeof body.channel === 'object' && body.channel !== null ? body.channel : {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !conversationShape.test(id) || direct !== true || user !== person) throw new NotOpened();
  return id;
}

/** What Homing posted, by its id, in its thread or the conversation, and no link. */
function sentAs(conversation: string, thread: string | null, ts: string): Sent {
  const id = thread !== null && thread !== ts ? `${conversation}/${thread}/${ts}` : `${conversation}/${ts}`;
  return { id: slackIds.test(id) ? id : null, link: null };
}

/** The newest message where a message goes, by its ts, as Slack has it now: in its thread, or in the conversation outside threads, or none. */
async function newestWhere(use: Using, conversation: string, thread: string | null): Promise<string> {
  if (thread !== null) {
    const method = 'conversations.replies';
    const first = messagesIn(method, await use.call(method, { channel: conversation, ts: thread, limit: '1' })).messages[0];
    if (first?.ts !== thread) throw new SlackUnreachable(method);
    return typeof first.latest_reply === 'string' && tsShape.test(first.latest_reply) && order(first.latest_reply, first.ts) > 0 ? first.latest_reply : first.ts;
  }
  const method = 'conversations.history';
  const page = messagesIn(method, await use.call(method, { channel: conversation, limit: '1' }));
  if (!page.messages.length && page.next !== undefined) throw new SlackUnreachable(method);
  return page.messages[0]?.ts ?? '0.000000';
}

/** How many messages a page of a look holds. */
const lookedAt = 100;

/**
 * Whether a message Homing posted went, by looking once where it goes, never by posting again. For a
 * message to someone by their name, that's the direct message Slack opened for it, or, once Homing no
 * longer knows that, the one the person has with them, as the list of their direct messages says; with
 * none, Homing can't tell. It looks from the newest message there when it was proposed, which the
 * proposal keeps, or from the start of a direct message there was none of then. Homing posts only in
 * the conversation it was proposed for, when there was one, so in another it can't tell.
 */
async function wentWhere(use: Using, me: string, held: OutgoingMessage, opened: Map<string, string>): Promise<Sent | undefined> {
  let conversation = opened.get(held.shown) ?? held.conversation;
  if (conversation === null && held.person) {
    const direct = await directWith(use, held.person.id);
    conversation = direct === 'cut' ? null : direct;
  }
  if (conversation === null) return undefined;
  const from = conversation === held.conversation ? held.newest : held.conversation === null ? noneYet : undefined;
  return from === undefined ? undefined : lookFor(use, me, conversation, held.thread, held.text, from);
}

/** Where a look starts in a direct message there was none of when a message to someone was proposed: before anything in it. */
const noneYet = '0.000000';

/**
 * Whether a message Homing posted went, by looking once where it goes, never by posting again (spec
 * §6): a message there by the person, newer than from, the newest there when it was proposed, in that
 * thread, or outside any thread, whose text is the text sent, as Slack stores it. Pressing Send looked
 * first that the person wrote nothing there since, so one of theirs is what Homing posted. The oldest
 * of those, since Homing posts once and a later one is the person's own; undefined when there's none,
 * as Homing can't tell.
 */
async function lookFor(use: Using, me: string, conversation: string, thread: string | null, text: string, from: string): Promise<Sent | undefined> {
  const method = thread !== null ? 'conversations.replies' : 'conversations.history';
  const page = messagesIn(method, await use.call(method, { channel: conversation, ...(thread !== null && { ts: thread }), oldest: from, limit: String(lookedAt) }));
  const [first] = page.messages
    .filter((raw) => order(raw.ts, from) > 0 && raw.user === me && writerKind(raw) === 'person')
    .filter((raw) => whereItGoes(raw, thread))
    .filter((raw) => typeof raw.text === 'string' && sameText(text, raw.text))
    .sort((a, b) => order(a.ts, b.ts));
  return first && sentAs(conversation, thread, first.ts);
}

/** Whether a message is where a message Homing posts goes: in its thread, but not the message that began it, or outside any thread. */
const whereItGoes = (raw: Raw, thread: string | null) => (thread !== null ? raw.thread_ts === thread && raw.ts !== thread : raw.thread_ts === undefined || raw.thread_ts === raw.ts);

/** How many pages of what came where a message goes a look reads, at most, as the person presses Send. */
const pagesAtSend = 5;

/** Why a message can't go once a look as the person pressed Send couldn't read all that came where it goes since it was proposed. */
const tooMuchSince = 'So much was written there since that Homing couldn’t check whether you answered yourself, so nothing was sent.';

/**
 * Whether the person answered where a message of theirs waits to go, by looking, never changing
 * anything (spec §6), on Slack's own clock. In its thread, from the message it answers on, and from
 * the newest there when it was proposed once a page from the message it answers doesn't reach that
 * far. In the conversation, what came after the newest there when it was proposed, in whatever order
 * Slack gives its pages, and the message it answers asked for by itself. Sent when they wrote there
 * themselves since, in that thread, or outside any thread; kept when the message it answers says
 * something else than it did, its mentions and conversations by id; gone when it was deleted.
 * Otherwise what others wrote there since, how many and the newest, by who and when, which ends
 * nothing, or undefined for nothing. Where Slack won't say, as for a conversation on the never-read
 * list, or one it no longer finds for the person, it says nothing either: Send then says why. A look
 * reads one page, and says there's more beyond it; as the person presses Send, it reads on, up to
 * pagesAtSend pages, and says why it can't go when its pages still didn't end. For a message to
 * someone the person had no direct message with when it was proposed, there's nothing to look at
 * until there's one, as the list of their direct messages says, and then all of it came since; as
 * they press Send, it keeps which one it read, or that there was none, which is all the post takes.
 */
async function takenWhere(use: Using, me: string, held: OutgoingMessage, sending = false, looked?: Map<string, string | null>): Promise<Taken | { since: Since } | { cant: string } | undefined> {
  const { thread, answers } = held;
  let { conversation, newest } = held;
  if (conversation === null) {
    if (!held.person) return undefined;
    // Afresh for each look as the person presses Send, so the post never takes what an earlier one read.
    if (sending) looked?.delete(held.shown);
    let direct: string | null | 'cut';
    try {
      direct = await directWith(use, held.person.id);
    } catch (error) {
      if (error instanceof SlackRefused && error.code === 'channel_not_found') return undefined;
      throw error;
    }
    if (direct === 'cut') return sending ? { cant: `Homing couldn’t look through all your direct messages to check whether you wrote to ${held.person.name} yourself, so nothing was sent.` } : undefined;
    if (sending && looked) keep(looked, held.shown, direct);
    if (direct === null) return undefined;
    conversation = direct;
    newest = noneYet;
  }
  if (!newest) return undefined;
  // The message it answers, when Homing kept what it says, and isn't the thread's first, which a thread always gives.
  const answered = answers?.id && answers.fingerprint !== undefined ? answers.id : undefined;
  const method = thread !== null ? 'conversations.replies' : 'conversations.history';
  // A page from where the look starts, or on from a cursor; a thread's first page starts with its first message, whatever else it holds.
  const pageFrom = async (from: Record<string, string>) => {
    const page = messagesIn(method, await use.call(method, { channel: conversation, ...(thread !== null && { ts: thread }), ...from, limit: String(lookedAt) }));
    if (thread !== null && from.cursor === undefined && page.messages[0]?.ts !== thread) throw new SlackUnreachable(method);
    return page;
  };
  const sinceProposed = (raw: Raw) => order(raw.ts, newest) > 0;
  const mine = (raw: Raw) => raw.user === me && writerKind(raw) === 'person';
  const read = new Map<string, Raw>();
  let next: string | undefined;
  // The message it answers as Slack has it now, or undefined once it's gone.
  let found: Raw | undefined;
  try {
    let from: Record<string, string> = thread !== null && answered !== undefined && answered !== thread ? { oldest: answered, inclusive: 'true' } : { oldest: newest };
    let page = await pageFrom(from);
    for (const raw of page.messages) read.set(raw.ts, raw);
    // A thread is oldest first: from the message it answers, a page that goes on without reaching past newest is asked again from there.
    if (thread !== null && page.next !== undefined && from.inclusive && !page.messages.some(sinceProposed)) {
      from = { oldest: newest };
      page = await pageFrom(from);
      for (const raw of page.messages) read.set(raw.ts, raw);
    }
    for (let pages = 1; sending && page.next !== undefined && pages < pagesAtSend; pages++) {
      page = await pageFrom({ ...from, cursor: page.next });
      for (const raw of page.messages) read.set(raw.ts, raw);
    }
    next = page.next;
    if (thread !== null) found = answered !== undefined ? read.get(answered) : undefined;
    // In a conversation, the message it answers by itself, unless the person wrote there since, which ends it anyway.
    else if (answered !== undefined && ![...read.values()].some((raw) => sinceProposed(raw) && whereItGoes(raw, null) && mine(raw))) {
      const one = messagesIn(method, await use.call(method, { channel: conversation, oldest: answered, latest: answered, inclusive: 'true', limit: '1' }));
      found = one.messages.find((raw) => raw.ts === answered);
    }
  } catch (error) {
    // No thread by its first message any more: the message it answers, or the thread it's in, was deleted.
    if (error instanceof SlackRefused && error.code === 'thread_not_found') return answered !== undefined ? 'gone' : undefined;
    if (error instanceof SlackWithheld || (error instanceof SlackRefused && error.code === 'channel_not_found')) return undefined;
    throw error;
  }
  const since = [...read.values()].filter((raw) => sinceProposed(raw) && whereItGoes(raw, thread));
  if (since.some(mine)) return 'sent';
  if (answered !== undefined) {
    if (!found || writerKind(found) === 'deleted') return 'gone';
    if (saidPrint(typeof found.text === 'string' ? found.text : '') !== answers!.fingerprint) return 'kept';
  }
  // All that came since was read only once the pages ended, whatever order Slack gave them in.
  const all = next === undefined;
  if (sending && !all) return { cant: tooMuchSince };
  // The newest by when it was written, among what was read, never by where it was on a page.
  const others = since.filter((raw) => raw.user !== me && (writerKind(raw) === 'person' || writerKind(raw) === 'app')).sort((a, b) => order(a.ts, b.ts));
  const latest = others.at(-1);
  if (!latest) return undefined;
  return { since: { count: others.length, more: !all, latest: { by: await writerOf(use, latest), at: timeOf(latest.ts).toISOString() } } };
}

/** Who wrote a message, as a look says it: a person by their name, as Homing remembers it or Slack says, or an app by the name it chose. */
async function writerOf(use: Using, raw: Raw): Promise<Party | null> {
  if (writerKind(raw) === 'app') return { name: appNameOf(raw), address: null, app: true };
  // A name Slack doesn't give now is someone Homing doesn't name.
  const person = await use.person(raw.user as string).catch(() => null);
  return person?.bot ? { name: person.name, address: null, app: true } : { name: person?.name ?? null, address: null };
}

/** Whether a grapheme is an emoji, which Slack keeps by its name. */
const isEmoji = (grapheme: string) => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(grapheme);

const graphemesOf = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * Whether a message's text, as Slack stores it, is the text Homing sent: once each link Slack wrapped
 * in angle brackets is what it shows, and &, < and > are what Slack's escaping stands for, it's the
 * same, with each run of emoji in what was sent standing for one or more of those emoji or of the
 * names Slack gives them, such as :tada: or :+1::skin-tone-4:. Anything else in angle brackets is a
 * mention, a conversation or a date, which Homing never sends, so a message with one isn't it.
 * Nothing else is undone, so anything else Slack changed isn't the same.
 *
 * It cuts each text into graphemes once and reads the stored text once, from the start, never going
 * back: a run of emoji takes as many of the stored text's graphemes as are among its emoji, each
 * looked up once in the run's set, and as many names as follow, each read once; what was sent after
 * it has to follow that. So its time is linear in the length of the two texts, however they're made.
 * What reads as not the same though it is, an emoji's name typed right after an emoji, such as
 * "🎉:tada:", or a run's emoji that join into another grapheme side by side, such as two regional
 * indicators, only makes Homing say it can't tell.
 */
export function sameText(sent: string, stored: string): boolean {
  const unwrapped = stored.replace(/<([a-z][a-z0-9+.-]*:[^<>|]*)(?:\|([^<>]*))?>/gi, (_, target: string, label: string | undefined) => label ?? target);
  if (/[<>]/.test(unwrapped)) return false;
  const shown = unwrapped.replace(/&(amp|lt|gt);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>' })[entity]!);
  const graphemes = Array.from(graphemesOf.segment(sent.replace(/\r\n?/g, '\n')), (one) => one.segment);
  // Where the stored text's grapheme that starts at each place ends, or 0 where none starts.
  const ends = new Uint32Array(shown.length + 1);
  for (const one of graphemesOf.segment(shown)) ends[one.index] = one.index + one.segment.length;
  let at = 0;
  for (let next = 0; next < graphemes.length; ) {
    if (!isEmoji(graphemes[next])) {
      const one = graphemes[next++];
      if (!shown.startsWith(one, at)) return false;
      at += one.length;
      continue;
    }
    const run = new Set<string>();
    for (; next < graphemes.length && isEmoji(graphemes[next]); next++) run.add(graphemes[next]);
    let taken = 0;
    for (let after = emojiAt(shown, at, ends, run); after !== undefined; after = emojiAt(shown, at, ends, run)) {
      at = after;
      taken++;
    }
    if (!taken) return false;
  }
  return at === shown.length;
}

/** Where one of a run's emoji, as the grapheme that starts there, or an emoji's name, such as :tada:, ends in a text, if one starts there. */
function emojiAt(text: string, at: number, ends: Uint32Array, run: Set<string>): number | undefined {
  if (text[at] === ':') {
    let end = at + 1;
    while (end < text.length && /[a-z0-9_+'-]/.test(text[end])) end++;
    return end > at + 1 && text[end] === ':' ? end + 1 : undefined;
  }
  return ends[at] && run.has(text.slice(at, ends[at])) ? ends[at] : undefined;
}

/** Slack's refusals of a post, which mean nothing was posted, in plain words, besides the kinds of restricted_action and a token Slack refused. */
const refusedPosts: Record<string, string> = {
  not_in_channel: 'you’re not in that channel any more',
  channel_not_found: 'Slack couldn’t find that conversation for you',
  is_archived: 'the channel is archived',
  restricted_action: 'a setting of the workspace doesn’t let you post there',
  restricted_action_read_only_channel: 'only some people may post in that channel',
  restricted_action_thread_locked: 'the thread is locked',
  restricted_action_thread_only_channel: 'that channel takes messages only in threads',
  restricted_action_non_threadable_channel: 'that channel takes no replies in threads',
  cannot_reply_to_message: 'Slack takes no replies to that message',
  no_text: 'Slack found nothing in it to post',
  missing_scope: 'Slack hasn’t allowed Homing to send as you: let Homing act for you in Connections, in Homing',
  message_limit_exceeded: 'the workspace has sent as many messages as its plan allows for now',
};

/** What Slack's refusal of a post means, by its code, or undefined for a code Homing doesn't know means nothing was posted. */
function refusedPost(code: string): string | undefined {
  if (tokenRefused.has(code)) return 'Slack refused Homing’s sign-in, so it wasn’t posted';
  if (Object.hasOwn(refusedPosts, code)) return refusedPosts[code];
  return code.startsWith('restricted_action_') ? refusedPosts.restricted_action : undefined;
}

/** Slack's refusals to open a direct message, in plain words, besides the kinds of restricted_action; any other, or none, is said plainly. */
const refusedOpens: Record<string, string> = {
  user_not_found: 'Slack no longer finds that person for you',
  user_disabled: 'that person’s account is deactivated',
  user_not_visible: 'Slack doesn’t let you see that person',
  invalid_user_combination: 'Slack lets you write to someone from another organization only once you share a channel with them',
  missing_scope: 'Slack hasn’t allowed Homing to start a conversation as you: let Homing act for you in Connections, in Homing',
};

/** Why the direct message wasn't opened, by Slack's code for it, so nothing was posted. */
function openRefusal(code: string | undefined): string {
  if (code !== undefined && Object.hasOwn(refusedOpens, code)) return refusedOpens[code];
  if (code !== undefined && (code === 'restricted_action' || code.startsWith('restricted_action_'))) return refusedPosts.restricted_action;
  return 'Slack didn’t open the conversation with them, so it wasn’t posted';
}

/**
 * Why Slack didn't post a message, in plain words, only for what Homing knows means nothing was
 * posted: a refusal it documents as one, a token it refused, a 429, no answer for the token, the
 * opening of a direct message or the read before the post, or a conversation on the never-read list,
 * which Homing refuses before asking Slack.
 * Undefined for anything else, such as fatal_error, a 5xx, an error Homing doesn't know or no answer
 * in time, which Homing looks for instead.
 */
function postRefusal(error: unknown): string | undefined {
  // Refused before Slack was asked anything.
  if (error instanceof SlackWithheld) return 'the conversation is on your never-read list, so Homing sends nothing there';
  if (error instanceof NotPosted) return error.why ?? 'Slack didn’t answer just before Homing would have posted it, so it wasn’t posted';
  if (error instanceof NotOpened) return openRefusal(error.code);
  if (error instanceof SlackUnreachable) return error.limited ? 'Slack asked Homing to wait before posting more, so it wasn’t posted' : undefined;
  return error instanceof SlackRefused ? refusedPost(error.code) : undefined;
}

/**
 * Calls one of Slack's Web API methods, as the account with its token, or as an app with its client
 * id and secret. Arguments go as a form, which every method takes, since some take nothing else and
 * ignore a JSON body. Slack refuses with a 200 and ok false. A 429, or ok false saying it's rate
 * limited, says how long to wait where Slack does; anything else but a 200, such as an HTML page with
 * a 5xx, a body that isn't a JSON object, or ok false with an error of Slack's own trouble, is no
 * answer, never a refusal or an empty list. Its answer is never logged, and nor is the request.
 */
async function call(site: string, method: string, args: Record<string, string>, { token, client, signal }: { token?: string; client?: Client; signal?: AbortSignal }): Promise<Record<string, unknown>> {
  let response: Response;
  let text: string;
  try {
    const authorization = token ? `Bearer ${token}` : `Basic ${Buffer.from(`${encodeURIComponent(client?.id ?? '')}:${encodeURIComponent(client?.secret ?? '')}`).toString('base64')}`;
    // The whole answer, within Homing's time limit and ten seconds.
    response = await fetch(new URL(`/api/${method}`, site), {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(args),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    });
    text = await response.text();
  } catch {
    throw new SlackUnreachable(method);
  }
  const wait = () => {
    const seconds = Number(response.headers.get('retry-after'));
    return seconds > 0 ? Math.min(Math.ceil(seconds), 3600) : undefined;
  };
  // A 429 did nothing, which posting tells from no answer.
  if (response.status === 429) throw new SlackUnreachable(method, wait(), true);
  const body = response.status === 200 ? objectIn(text) : undefined;
  if (!body) throw new SlackUnreachable(method);
  if (body.ok === true) return body;
  const error = typeof body.error === 'string' ? body.error : '';
  if (!error || trouble.has(error)) throw new SlackUnreachable(method, waitFor.has(error) ? wait() : undefined);
  throw new SlackRefused(method, error);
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
