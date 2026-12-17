// A stand-in for Slack's sign-in and Web API, which are outside Homing. It keeps
// Slack's side of the rules Homing relies on, kind or not, as Slack documents
// them and as others saw them on real workspaces. It holds several apps, each
// made in one workspace from the manifest in the link Homing gives, with its
// own client id and secret, whose redirect addresses and user scopes are all a
// sign-in may use. An app that isn't distributed is authorized only in its own
// workspace: anywhere else Slack sends the person back with
// invalid_team_for_non_distributed_app, unless the stand-in is lenient, which
// lets one through as an install outside its workspace, so Homing's own check
// is tested. Where a workspace approves apps first, a sign-in with an app its
// owners haven't approved becomes a request and gives no code. A code works
// once, for ten minutes, for the address it was issued to, and only with its
// app's client id and secret: regenerating the secret refuses the old one, and
// deleting the app refuses its id and revokes every token it gave. A sign-in
// gives a user's token for one workspace, with what that account allowed
// before and now, which never ends unless the app's token rotation was turned
// on, until the person removes the app. It can be an install for a whole
// Enterprise organization instead.
//
// Every method takes a form, and those Slack lists only with forms ignore a
// JSON body, answering as if nothing was sent. A token goes in the
// Authorization header or the form, never the query string. Slack refuses with
// a 200 and ok false: missing_scope says what was needed and what the token
// has, checked for each method and each sort of conversation; channel_not_found
// is also what a private conversation the person isn't in answers. Each method
// has its limit a minute for each workspace, as Slack's tiers have it, lower for
// history and replies when the app is installed outside the workspace it was
// made in, which also gives at most 15 messages a request: over it, a 429 with
// Retry-After. When Slack is down it answers 503 with an HTML page, and it can
// answer badly, with a 200 that isn't JSON, or ok true without what the method
// documents, or refuse one method for reasons of its own.
//
// A conversation's history is newest first, without replies, except one also
// sent to the channel, or, made to, pages forward from oldest, which Slack
// doesn't document either way, and ends without response_metadata; its cursor names
// where it goes on, a garbled one is refused, and one cut short answers an empty
// success. Asked for the newest message up to a ts that isn't there, it gives
// the nearest older one, and a bound with more than six digits after the second
// is refused. A thread is the message that began it, then its replies, oldest
// first, whichever of its messages it's asked by; a page after the first starts
// with a reply, which Slack doesn't document either way. Lists end with an
// empty cursor, and a page may be empty with a cursor still set, which history
// and a thread can be made to give too. Two messages can share a second. An edit keeps
// the ts and no old text; a deleted message with replies leaves a placeholder
// until its last reply goes; a link preview arrives later without an edit; a
// message shared without a comment has no text of its own, only the one it
// attaches. Text
// is kept as Slack keeps it, escaped, with mentions, conversations, links and
// dates in angle brackets. Some messages have no text, no user, or a subtype
// nobody knows. Names can be empty, hold characters that hide or turn text
// around, belong to someone in another organization, or be someone Slack won't
// show. It counts what it's asked, by method, and the most it answered at once,
// records each request with a token, by its method, the conversation it names
// and whose token it was, and who each search it ran was made as.
//
// Its search for assistants takes a user token without an action token, and
// searches as the token's owner, by keyword, in the sorts of conversation asked
// for, public channels unless others are, each needing its own scope: the
// public channels of the workspace and the conversations the person is in,
// replies too, apps' messages only when asked. A hit has the fields Slack's pages
// show, and some of them only sometimes: a direct message's name is the other
// person's id, as Slack's older search gives it, and a reply's hit carries its
// thread. At most 20 a page, and after a few pages it stops, saying so. Its
// limit is ten a minute for one person.
//
// Posting, with chat.postMessage, takes a form or JSON and a user token with
// chat:write, and answers with the message it stored, which carries the
// person's user and the app's bot_id and app_id, and thread_ts for a reply. On
// the way in, whitespace stays, a bare link is wrapped in angle brackets, an
// emoji becomes its :name:, a typed <@U…> becomes a mention and <!channel>
// notifies, which it records. Empty text is no_text; over 4,000 characters it
// stores several messages and answers with the first, without msg_too_long. A
// reply sent with a reply's ts starts a thread under that reply. It refuses,
// storing nothing, a conversation the person isn't in, an archived one, what a
// workspace or a thread forbids, a message nobody can answer, and a missing
// scope, and gives a 429 past one post a second in a channel. Its answer can be
// lost after it stored the message, or before, as a dropped connection, an
// HTML 503, fatal_error, or ok true without a ts. A second identical post makes a second message. An
// app's manifest can gain a scope later; a token keeps what it had until its
// person signs in again.
//
// Opening a direct message, with conversations.open and im:write, gives the
// one two people have, or starts one, which both then list; it refuses someone
// it doesn't know, can't show or who is deactivated. A test can have its next
// answer give another conversation. The workspace's list of people holds
// deactivated accounts, bots, apps' users and Slackbot too, as Slack's does,
// Slackbot as USLACKBOT and not a bot; a test can lower how many a page holds.
//
// Each person has a read mark in each conversation, which moves when they post
// there, or mark it read in Slack, or with conversations.mark, and nothing else:
// reading never moves it. conversations.info gives a direct message's read state
// as Slack's example has it, last_read, latest, unread_count, and
// unread_count_display, which leaves out lines Slack wrote itself, and the
// person's own messages; no list of conversations gives it. Slack documents it
// for direct messages only, so a group conversation gives none. Until real
// Slack shows what it gives an app, a test can have a direct message give only
// its read mark and newest message, or nothing, and leave latest out, as
// Slack's field description allows for an app. A direct message with someone
// deactivated says is_user_deleted, as Slack's example has it. What someone saved for later
// comes from todos.list, with todos:read, their pending to-dos by default,
// soonest due first, those without a time last, in pages of up to 50, each
// message's with its conversation, ts and link, a reply's link naming its
// thread, and only while the person can still reach the message; a manual
// to-do has none of those. A cursor works only with the status and order it
// came with. A workspace without to-dos answers feature_not_enabled.

import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parse } from 'yaml';
import type { Browser } from './browser.ts';

/** A workspace: its id, and its address's first part, such as acme for acme.slack.com. */
export interface Workspace {
  id: string;
  domain: string;
}

/** Someone in a workspace, as users.info gives them. */
export interface Person {
  id: string;
  workspace: Workspace;
  /** The name they chose to show, which may be empty, null or not there at all. */
  displayName?: string | null;
  realName?: string | null;
  bot?: boolean;
  /** Someone of another organization, in a channel shared with it, of whom Slack gives little. */
  stranger?: boolean;
  /** Someone Slack won't show the person asking (user_not_visible). */
  hidden?: boolean;
  /** A deactivated account, which users.list still lists. */
  deleted?: boolean;
  /** An app's user, as an app with a user of its own has. */
  app?: boolean;
  title?: string;
}

/** A conversation: a channel, public or private, perhaps shared with another organization, a direct message or a group conversation, and who's in it. */
interface Kept {
  id: string;
  workspace: Workspace;
  sort: 'public' | 'private' | 'im' | 'mpim';
  name?: string;
  shared?: boolean;
  archived?: boolean;
  members: Set<string>;
  /** Its messages as Slack keeps them, replies too, in the order of their ts. */
  messages: Raw[];
}

/** A message as Slack keeps it. */
export type Raw = Record<string, unknown> & { ts: string };

/** What someone posts: who, its text as Slack keeps it, when, the thread it answers, and anything else on a message. */
export interface Post {
  user?: Person;
  text?: string;
  at?: Date;
  /** Another message in the same second as the one before. */
  sameSecond?: boolean;
  /** The ts of the message that began the thread it answers. */
  thread?: string;
  /** A reply also sent to the channel. */
  broadcast?: boolean;
  /** Anything else on the message, as Slack gives it, such as subtype, files, bot_id or username. */
  more?: Record<string, unknown>;
}

/** An app someone made in a workspace, with what its Basic Information shows. */
export interface App {
  clientId: string;
  clientSecret: string;
  workspace: Workspace;
  /** Its manifest's user scopes and redirect addresses, which are all a sign-in with it may use. */
  scopes: string[];
  redirects: string[];
  /** Whether its token rotation was turned on, which can't be undone. */
  rotates: boolean;
  deleted: boolean;
}

/**
 * How Slack answers a request badly, with a 200 all the same: not as JSON, without what the method
 * documents, or, for history and a thread, with no message on a page that goes on, or, for a
 * search, saying it couldn't search messages, which are then missing, not none.
 */
export type Badly = 'not JSON' | 'not what Slack documents' | 'empty with a cursor' | 'messages failed';

/** The method of Slack's search, the one Homing uses, by which tests count and refuse it, whichever it is. */
export const searchMethod = 'assistant.search.context';

/** How an answer to a post is lost: the connection dropped, an HTML 503, fatal_error, or ok true without a ts, after Slack stored the message or before. */
export interface Lost {
  how: 'dropped' | '503' | 'fatal_error' | 'without ts';
  stored: boolean;
}

/** What a workspace or a thread forbids, as the post's refusal: restricted_action and its kinds. */
export type Restriction = 'restricted_action' | 'restricted_action_read_only_channel' | 'restricted_action_thread_locked';

/** The names Slack gives emoji it keeps by name, as far as tests use them. */
const emojiNames: Record<string, string> = { '🎉': 'tada', '👍': '+1', '😀': 'grinning', '🚀': 'rocket' };

/** A dropped connection, which the server answers by closing it. */
const dropped = Symbol('dropped');

/** Each method's scopes, and whether it takes JSON as well as a form. */
const methods: Record<string, { json?: boolean }> = {
  'oauth.v2.access': {},
  'auth.test': { json: true },
  'users.info': {},
  'users.list': {},
  'users.conversations': {},
  'conversations.info': {},
  'conversations.members': {},
  'conversations.history': { json: true },
  'conversations.replies': {},
  [searchMethod]: { json: true },
  'chat.postMessage': { json: true },
  'conversations.open': { json: true },
  'conversations.mark': {},
  'todos.list': { json: true },
};

/** How many requests a minute each method takes for one workspace, as Slack's tiers have it, or, for a search, for one person. */
const tiers: Record<string, number> = {
  'oauth.v2.access': 600,
  'auth.test': 300,
  'users.info': 100,
  'users.list': 20,
  'users.conversations': 50,
  'conversations.info': 50,
  'conversations.members': 100,
  'conversations.history': 50,
  'conversations.replies': 50,
  [searchMethod]: 10,
  'chat.postMessage': 600,
  'conversations.open': 50,
  'conversations.mark': 50,
  'todos.list': 50,
};

/** The methods whose limit is for each person rather than each workspace. */
const perPerson = new Set([searchMethod]);

/** The scope each sort of conversation takes to read, to look up, to mark read, and to search. */
const historyScope = { public: 'channels:history', private: 'groups:history', im: 'im:history', mpim: 'mpim:history' } as const;
const readScope = { public: 'channels:read', private: 'groups:read', im: 'im:read', mpim: 'mpim:read' } as const;
const writeScope = { public: 'channels:write', private: 'groups:write', im: 'im:write', mpim: 'mpim:write' } as const;
const searchScope = { public: 'search:read.public', private: 'search:read.private', im: 'search:read.im', mpim: 'search:read.mpim' } as const;

/** Where a read mark starts, before anyone read anything. */
const unreadFromTheStart = '0000000000.000000';

/** Subtypes of a message that matter to someone, which unread_count_display counts; any other is a line Slack wrote itself. */
const mattering = new Set(['thread_broadcast', 'me_message', 'file_share', 'bot_message']);

/** Something someone saved for later, or wrote themselves as a to-do, as todos.list keeps it. */
interface ToDo {
  id: string;
  person: string;
  title: string;
  status: 'pending' | 'completed' | 'snoozed';
  created: number;
  due?: number;
  message?: { conversation: string; ts: string; thread?: string; domain: string };
}

/** What a search may look for, how many hits a page holds at most, and how many pages it gives before it stops. */
const contentTypes = ['messages', 'files', 'channels', 'users'];
const hitsAtMost = 20;
const searchPages = 5;
/** Subtypes of a message a person or an app wrote, which a search finds. */
const searchedSubtypes = new Set(['thread_broadcast', 'me_message', 'file_share', 'bot_message']);
const typeOf = { public_channel: 'public', private_channel: 'private', im: 'im', mpim: 'mpim' } as const;

/** Which of two ts comes first, as Slack orders them. */
const order = (a: string, b: string) => {
  const [as, af] = a.split('.');
  const [bs, bf] = b.split('.');
  return as.length - bs.length || (as < bs ? -1 : as > bs ? 1 : 0) || (af < bf ? -1 : af > bf ? 1 : 0);
};

/** A cursor as Slack makes one, base64 of where it goes on, and what it names, if anything. */
const cursorTo = (ts: string) => Buffer.from(`next_ts:${ts.replace('.', '')}`).toString('base64');
const cursorAt = (cursor: string): string | undefined => /^next_ts:(\d+)$/.exec(Buffer.from(cursor, 'base64').toString('latin1'))?.[1];

export class SlackStandIn {
  /** What it was asked, by method, and codes redeemed. */
  readonly asked: Record<string, number> = {};
  /** Every token, code and client secret it handed out, so tests can look for them where they mustn't be. */
  readonly issued: string[] = [];
  /** Whether an app may be authorized outside the workspace it was made in, which Slack refuses. */
  lenient = false;
  private readonly apps = new Map<string, App>();
  /** Workspaces that approve apps first, with the apps their owners approved. */
  private readonly approving = new Map<string, Set<string>>();
  private readonly codes = new Map<string, { app: App; person: Person; redirectUri: string; scopes: string[]; expiresAt: number; used: boolean; enterprise: boolean }>();
  /** Each token, with the app that gave it, if any, and whether that app was outside the person's workspace, which lowers Slack's limits. */
  private readonly tokens = new Map<string, { person: Person; scopes: string[]; revoked: boolean; app?: App; unlisted: boolean }>();
  /** What each person allowed the app, which adds up across sign-ins. */
  private readonly consent = new Map<string, string[]>();
  private readonly people = new Map<string, Person>();
  private readonly conversations = new Map<string, Kept>();
  /** Each workspace's requests to each method in the last minute, by when. */
  private readonly recent = new Map<string, number[]>();
  /** Limits a minute, by method, in place of Slack's, as a test sets them. */
  readonly limits: Record<string, number> = {};
  /** Workspaces Slack can't serve for now, by the status it answers with. */
  private readonly outages = new Map<string, number>();
  /** Workspaces it answers badly, how, and for which methods. */
  private readonly badly = new Map<string, { how: Badly; only: RegExp }>();
  /** Methods it refuses for a workspace, by `<workspace> <method>`, with the error it gives, and whether only once. */
  private readonly refusals = new Map<string, { error: string; once: boolean }>();
  /** The direct messages conversations.open started, by id, in order. */
  readonly opened: string[] = [];
  /** A conversation the next conversations.open answers with, whoever it was asked for. */
  openNextAs?: string;
  /** What happens in Slack just before the next conversations.open answers, such as someone writing meanwhile. */
  beforeNextOpen?: () => void;
  /**
   * Whether history asked from oldest, with no latest, pages forward from there, the messages just
   * after it first, each page newest first, which Slack doesn't document either way.
   */
  historyForward = false;
  /** The most a page of the workspace's list of people holds, which a test can lower. */
  peoplePage = 999;
  /** Posts it stored, in order, with who posted, where, and what they notified: mentions and @channel, @here or @everyone. */
  readonly posted: { conversation: string; ts: string; text: string; notified: string[] }[] = [];
  /** What a conversation, or a thread in one by `<conversation> <ts>`, forbids posting. */
  private readonly restrictions = new Map<string, Restriction>();
  /** The next post's answer, lost as it says. */
  private lost?: Lost;
  /** When each conversation last took a post, for one a second. */
  private readonly lastPost = new Map<string, number>();
  /** Each person's read mark in each conversation, by `<conversation> <person>`. */
  private readonly marks = new Map<string, string>();
  /** Whether conversations.info gives a direct message's newest message, as latest. */
  latestGiven = true;
  /** What conversations.info gives of a direct message's read state: its counts too, as Slack documents it, only its read mark and newest message, or nothing. */
  directReadState: 'counts' | 'mark' | 'none' = 'counts';
  /** What people saved for later, or wrote as to-dos, in the order they did. */
  private readonly toDos: ToDo[] = [];
  /** Workspaces without to-dos, which answer feature_not_enabled. */
  private readonly withoutToDos = new Set<string>();
  /** Every request with a token, in order: the method, the conversation it names, if any, and whose token it was. */
  readonly requests: { method: string; channel?: string; person: string }[] = [];
  /** Whether a GET with a body is refused, as it is from 17 February 2027. */
  refusesGetBodies = true;
  /** Who each search was made as, by their id, in order. */
  readonly searchedAs: string[] = [];
  /** How a test has Slack shape the hits of a search otherwise, such as without a field it doesn't always give. */
  reshapeHits?: (hit: Record<string, unknown>) => Record<string, unknown>;
  /** How long each answer takes, in milliseconds, so requests at the same time overlap. */
  delay = 0;
  /** The most requests it was answering at once, since a test last set it to 0. */
  mostAtOnce = 0;
  private answering = 0;
  private second = Math.floor(Date.UTC(2026, 11, 1, 9) / 1000);
  private sequence = 100;
  private server?: Server;
  url!: string;

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ({ status, body, headers = {} }) => {
          if (body === dropped) return res.socket?.destroy();
          if (typeof body === 'string') return res.writeHead(status, { 'content-type': 'text/html', ...headers }).end(body);
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers }).end(JSON.stringify(body));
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

  /**
   * Someone opens the page Homing links to, chooses this workspace and presses Create: an app made
   * from the manifest in the link, as YAML, with its user scopes and redirect addresses, and token
   * rotation as the manifest has it, unless they turned it on after. Its Client ID and Client Secret,
   * as Basic Information shows them.
   */
  createApp(workspace: Workspace, page: string, { rotates = false }: { rotates?: boolean } = {}): App {
    const link = new URL(page);
    if (link.origin !== 'https://api.slack.com' || link.pathname !== '/apps' || link.searchParams.get('new_app') !== '1') throw new Error(`That isn't Slack's page for a new app: ${page}`);
    const manifest = parse(link.searchParams.get('manifest_yaml') ?? '') as { oauth_config?: { redirect_urls?: string[]; scopes?: { user?: string[]; bot?: string[] } }; settings?: { token_rotation_enabled?: boolean } };
    if (manifest.oauth_config?.scopes?.bot?.length) throw new Error('The manifest asks for a bot.');
    const app: App = {
      clientId: `${randomDigits(13)}.${randomDigits(13)}`,
      clientSecret: randomBytes(16).toString('hex'),
      workspace,
      scopes: manifest.oauth_config?.scopes?.user ?? [],
      redirects: manifest.oauth_config?.redirect_urls ?? [],
      rotates: rotates || manifest.settings?.token_rotation_enabled === true,
      deleted: false,
    };
    this.apps.set(app.clientId, app);
    this.issued.push(app.clientSecret);
    return app;
  }

  /** The app's creator regenerates its Client Secret: the old one is refused from then on. Returns the new one. */
  regenerate(app: App): string {
    app.clientSecret = randomBytes(16).toString('hex');
    this.issued.push(app.clientSecret);
    return app.clientSecret;
  }

  /** The app's creator deletes it: its id is refused, and every token it gave is revoked. */
  deleteApp(app: App) {
    app.deleted = true;
    for (const token of this.tokens.values()) if (token.app === app) token.revoked = true;
  }

  /** A workspace's owners turn on approving apps first, so members' sign-ins with an app they haven't approved become requests. */
  approvesApps(workspace: Workspace) {
    this.approving.set(workspace.id, this.approving.get(workspace.id) ?? new Set());
  }

  /** A workspace's owners approve an app someone requested. */
  approve(workspace: Workspace, app: App) {
    this.approving.get(workspace.id)?.add(app.clientId);
  }

  /** A workspace, such as acme for acme.slack.com. */
  workspace(domain: string): Workspace {
    return { id: `T${randomId()}`, domain };
  }

  /** Someone in a workspace, by the name they show, or with what else their profile says. */
  person(workspace: Workspace, displayName: string | null | undefined, more: Partial<Omit<Person, 'id' | 'workspace'>> = {}): Person {
    const person: Person = { id: `U${randomId()}`, workspace, displayName, ...more };
    this.people.set(person.id, person);
    return person;
  }

  /** A channel, public unless it's private, perhaps shared with another organization, with these people in it. Returns its id. */
  channel(workspace: Workspace, name: string, members: Person[], { private: closed = false, shared = false } = {}): string {
    return this.keep({ id: `C${randomId()}`, workspace, sort: closed ? 'private' : 'public', name, shared, members: new Set(members.map((member) => member.id)), messages: [] });
  }

  /** A direct message between two people. Returns its id. */
  direct(a: Person, b: Person): string {
    return this.keep({ id: `D${randomId()}`, workspace: a.workspace, sort: 'im', members: new Set([a.id, b.id]), messages: [] });
  }

  /** The direct message two people have, by its id, if they have one. */
  directBetween(a: Person, b: Person): string | undefined {
    return [...this.conversations.values()].find((one) => one.sort === 'im' && one.members.has(a.id) && one.members.has(b.id))?.id;
  }

  /** A group conversation of these people. Returns its id. */
  group(people: Person[]): string {
    const name = `mpdm-${people.map((one) => one.id.toLowerCase()).join('--')}-1`;
    return this.keep({ id: `G${randomId()}`, workspace: people[0].workspace, sort: 'mpim', name, members: new Set(people.map((one) => one.id)), messages: [] });
  }

  /** A channel is archived, which a list leaves out when asked to, after it pages. */
  archive(conversation: string) {
    this.conversations.get(conversation)!.archived = true;
  }

  /** Someone leaves a conversation. */
  leave(conversation: string, person: Person) {
    this.conversations.get(conversation)!.members.delete(person.id);
  }

  /** A workspace's setting or a channel's, or one thread's, forbids posting there, or allows it again without restriction. */
  restrict(conversation: string, restriction?: Restriction, thread?: string) {
    const key = thread ? `${conversation} ${thread}` : conversation;
    if (restriction) this.restrictions.set(key, restriction);
    else this.restrictions.delete(key);
  }

  /** The next post's answer is lost, after Slack stored the message or before. */
  loseNextAnswer(lost: Lost) {
    this.lost = lost;
  }

  /** The app's creator adds a scope to its manifest: sign-ins may ask for it from then on, and tokens keep what they had. */
  addScope(app: App, scope: string) {
    if (!app.scopes.includes(scope)) app.scopes.push(scope);
  }

  /** A conversation's messages as Slack keeps them, oldest first, for a test to look at. */
  messagesIn(conversation: string): Raw[] {
    return [...this.conversations.get(conversation)!.messages];
  }

  /** Someone is added to a conversation. */
  join(conversation: string, person: Person) {
    this.conversations.get(conversation)!.members.add(person.id);
  }

  private keep(conversation: Kept): string {
    this.conversations.set(conversation.id, conversation);
    return conversation.id;
  }

  /** Someone posts in a conversation, or the system or an app writes there. Returns the message's ts. */
  post(conversation: string, post: Post): string {
    const kept = this.conversations.get(conversation)!;
    if (!post.sameSecond) this.second = Math.max(this.second + 60, post.at ? Math.floor(post.at.getTime() / 1000) : 0);
    const ts = `${this.second}.${String(++this.sequence).padStart(6, '0')}`;
    const message: Raw = {
      type: 'message',
      ts,
      ...(post.user && { user: post.user.id, team: post.user.workspace.id, client_msg_id: crypto.randomUUID() }),
      ...(post.text !== undefined && { text: post.text }),
      ...(post.thread && { thread_ts: post.thread, parent_user_id: this.messageIn(kept, post.thread)?.user }),
      ...(post.broadcast && { subtype: 'thread_broadcast' }),
      ...post.more,
    };
    kept.messages.push(message);
    kept.messages.sort((a, b) => order(a.ts, b.ts));
    // Writing in a conversation, outside a thread, reads it up to there.
    if (post.user && (!post.thread || post.broadcast)) this.marks.set(`${conversation} ${post.user.id}`, ts);
    return ts;
  }

  /** Someone reads a conversation in Slack up to a message, by default its newest: their read mark moves there. */
  markRead(conversation: string, person: Person, ts?: string) {
    this.marks.set(`${conversation} ${person.id}`, ts ?? this.conversations.get(conversation)!.messages.at(-1)?.ts ?? unreadFromTheStart);
  }

  /** Someone's read state in a conversation, as Slack keeps it: their read mark, and how many messages after it, as conversations.info counts them. */
  readState(conversation: string, person: Person): { lastRead: string; count: number; display: number } {
    const { lastRead, after, display } = this.stateIn(this.conversations.get(conversation)!, person.id);
    return { lastRead, count: after.length, display: display.length };
  }

  private stateIn(kept: Kept, person: string): { lastRead: string; after: Raw[]; display: Raw[]; newest?: Raw } {
    const lastRead = this.marks.get(`${kept.id} ${person}`) ?? unreadFromTheStart;
    const own = kept.messages.filter((message) => message.thread_ts === undefined || message.thread_ts === message.ts || message.subtype === 'thread_broadcast');
    const after = own.filter((message) => order(message.ts, lastRead) > 0 && message.user !== person);
    const display = after.filter((message) => message.subtype === undefined || mattering.has(String(message.subtype)));
    return { lastRead, after, display, newest: own.at(-1) };
  }

  /** Someone saves a message for later in Slack, perhaps with a time to act on it. Returns the to-do's id. */
  saveForLater(person: Person, conversation: string, ts: string, { due, title = 'Saved message' }: { due?: Date; title?: string } = {}): string {
    const message = this.messageIn(this.conversations.get(conversation)!, ts)!;
    const thread = typeof message.thread_ts === 'string' && message.thread_ts !== ts ? message.thread_ts : undefined;
    return this.toDo(person, title, due, { conversation, ts, ...(thread && { thread }), domain: person.workspace.domain });
  }

  /** Someone writes a to-do of their own in Slack, perhaps with a time. Returns its id. */
  writeToDo(person: Person, title: string, { due }: { due?: Date } = {}): string {
    return this.toDo(person, title, due);
  }

  /** Someone marks a to-do done. */
  completeToDo(id: string) {
    this.toDos.find((todo) => todo.id === id)!.status = 'completed';
  }

  /** A workspace doesn't have to-dos, so todos.list answers feature_not_enabled there. */
  noToDos(workspace: Workspace) {
    this.withoutToDos.add(workspace.id);
  }

  private toDo(person: Person, title: string, due: Date | undefined, message?: ToDo['message']): string {
    const id = `Td${randomBytes(12).toString('hex')}`;
    this.toDos.push({ id, person: person.id, title, status: 'pending', created: Math.floor(Date.now() / 1000), ...(due && { due: Math.floor(due.getTime() / 1000) }), ...(message && { message }) });
    return id;
  }

  /** The author edits a message: the same ts, the new text, and no trace of the old one but that it was edited. */
  edit(conversation: string, ts: string, text: string) {
    const message = this.messageIn(this.conversations.get(conversation)!, ts)!;
    this.second += 60;
    Object.assign(message, { text, edited: { user: message.user, ts: `${this.second}.000000` } });
  }

  /**
   * A message is deleted: gone without a trace, unless it began a thread that still has replies, which
   * leaves a placeholder, as Slack does, until its last reply goes too.
   */
  remove(conversation: string, ts: string) {
    const kept = this.conversations.get(conversation)!;
    const message = this.messageIn(kept, ts);
    if (!message) return;
    const replies = kept.messages.filter((one) => one.thread_ts === ts && one.ts !== ts);
    if (replies.length) {
      kept.messages[kept.messages.indexOf(message)] = { type: 'message', subtype: 'tombstone', text: 'This message was deleted.', user: 'USLACKBOT', hidden: true, ts, thread_ts: ts };
      return;
    }
    kept.messages = kept.messages.filter((one) => one !== message);
    const parent = typeof message.thread_ts === 'string' && message.thread_ts !== ts ? this.messageIn(kept, message.thread_ts) : undefined;
    if (parent?.subtype === 'tombstone' && !kept.messages.some((one) => one.thread_ts === parent.ts && one.ts !== parent.ts)) kept.messages = kept.messages.filter((one) => one !== parent);
  }

  /**
   * Someone shares a message into a conversation without a comment: a message of theirs with no text
   * of its own, attaching the one shared, with its author, text and where it's from, as others saw
   * Slack's own app share one. Returns the new message's ts.
   */
  share(conversation: string, by: Person, from: string, ts: string): string {
    const shared = this.messageIn(this.conversations.get(from)!, ts)!;
    const author = typeof shared.user === 'string' ? this.people.get(shared.user) : undefined;
    const link = `https://${by.workspace.domain}.slack.com/archives/${from}/p${ts.replace('.', '')}`;
    return this.post(conversation, {
      user: by,
      text: '',
      more: {
        attachments: [{
          id: 1, is_share: true, is_msg_unfurl: true, ts, channel_id: from, author_id: shared.user, author_subname: author?.displayName ?? '',
          text: shared.text, fallback: `[${ts}] ${author?.displayName ?? ''}: ${String(shared.text ?? '')}`, from_url: link, original_url: link, mrkdwn_in: ['text'],
        }],
      },
    });
  }

  /** A link preview arrives a moment after a message was posted: attachments, and no edit. */
  unfurl(conversation: string, ts: string, link: string) {
    Object.assign(this.messageIn(this.conversations.get(conversation)!, ts)!, { attachments: [{ from_url: link, title: 'A page', text: 'What the page says', fallback: 'A page' }] });
  }

  /** The person removes the app, or a workspace owner does, and Slack refuses the account's tokens from then on. */
  revoke(person: Person) {
    for (const token of this.tokens.values()) if (token.person.id === person.id) token.revoked = true;
  }

  /** Slack can't serve a workspace for now, by default with a 503 and an HTML page, or serves it again with 0. */
  outage(workspace: Workspace, status = 503) {
    if (status) this.outages.set(workspace.id, status);
    else this.outages.delete(workspace.id);
  }

  /** Slack answers a workspace's requests to the methods that match with a 200 that's no answer, or as it should again without how. */
  answerBadly(workspace: Workspace, how?: Badly, only = /./) {
    if (how) this.badly.set(workspace.id, { how, only });
    else this.badly.delete(workspace.id);
  }

  /**
   * Slack refuses a workspace's requests to one method with this error, as a 200 with ok false, for
   * whatever reason it has, such as one conversation saying another thing than the next, or only the
   * next request, such as a token refused once; or answers them again without an error.
   */
  refuse(workspace: Workspace, method: string, error?: string, { once = false } = {}) {
    if (error) this.refusals.set(`${workspace.id} ${method}`, { error, once });
    else this.refusals.delete(`${workspace.id} ${method}`);
  }

  /**
   * The person signs in on Slack's page at this address and allows the app what it asks for, adding to
   * what they allowed it before, or, with enterprise, installs it for their whole Enterprise
   * organization: where Slack sends their browser back to, with a code and the state. With without,
   * Slack grants less than was asked for. An app made in another workspace sends them back with
   * invalid_team_for_non_distributed_app, unless the stand-in is lenient. Where the workspace approves
   * apps first and its owners haven't approved this one, the person sends them a request instead, and
   * nothing comes back to Homing: that throws.
   */
  signIn(address: string, person: Person, { enterprise = false, expired = false, without = [] }: { enterprise?: boolean; expired?: boolean; without?: string[] } = {}): string {
    const asked = new URL(address).searchParams;
    const scopes = (asked.get('user_scope') ?? '').split(',').filter(Boolean);
    const app = this.apps.get(asked.get('client_id') ?? '');
    const redirect = asked.get('redirect_uri') ?? '';
    if (new URL(address).pathname !== '/oauth/v2/authorize' || !app || app.deleted || !app.redirects.includes(redirect) || asked.has('scope') || scopes.some((scope) => !app.scopes.includes(scope))) {
      throw new Error(`Slack wouldn't sign in for ${address}`);
    }
    const back = new URL(redirect);
    if (app.workspace.id !== person.workspace.id && !this.lenient) {
      back.search = new URLSearchParams({ error: 'invalid_team_for_non_distributed_app', state: asked.get('state')! }).toString();
      return back.toString();
    }
    if (this.approving.get(person.workspace.id)?.has(app.clientId) === false) throw new Error('Slack sent the workspace’s owners a request to approve the app.');
    const allowed = [...new Set([...(this.consent.get(`${app.clientId} ${person.id}`) ?? []), ...scopes])].filter((scope) => !without.includes(scope));
    this.consent.set(`${app.clientId} ${person.id}`, allowed);
    const code = `${randomDigits(10)}.${randomDigits(12)}.${randomBytes(16).toString('hex')}`;
    this.issued.push(code);
    this.codes.set(code, { app, person, redirectUri: redirect, scopes: allowed, expiresAt: Date.now() + (expired ? -1000 : 10 * 60_000), used: false, enterprise });
    back.search = new URLSearchParams({ code, state: asked.get('state')! }).toString();
    return back.toString();
  }

  /** The person says no on Slack's page. */
  decline(address: string): string {
    const asked = new URL(address).searchParams;
    const back = new URL(asked.get('redirect_uri')!);
    back.search = new URLSearchParams({ error: 'access_denied', state: asked.get('state')! }).toString();
    return back.toString();
  }

  /** A token for the person, as an app's Install App page gives its creator one, by default with every scope of Homing's manifest. */
  tokenFor(person: Person, scopes = defaultManifest): string {
    const token = `xoxp-${randomDigits(12)}-${randomDigits(12)}-${randomBytes(16).toString('hex')}`;
    this.issued.push(token);
    this.tokens.set(token, { person, scopes: [...scopes], revoked: false, unlisted: false });
    return token;
  }

  private messageIn(kept: Kept, ts: string): Raw | undefined {
    return kept.messages.find((message) => message.ts === ts);
  }

  /** A request, answered after the delay, counting how many it answers at once. */
  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
    this.mostAtOnce = Math.max(this.mostAtOnce, ++this.answering);
    try {
      if (this.delay) await new Promise((resolve) => setTimeout(resolve, this.delay));
      return await this.request(req);
    } finally {
      this.answering--;
    }
  }

  private async request(req: IncomingMessage): Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
    const url = new URL(req.url ?? '/', this.url);
    let text = '';
    for await (const chunk of req) text += chunk;
    if (req.method === 'GET' && text && this.refusesGetBodies) return { status: 400, body: '<html><body>Bad Request</body></html>' };
    const method = /^\/api\/([\w.]+)$/.exec(url.pathname)?.[1];
    if (!method) return { status: 404, body: '<html><body>Not Found</body></html>' };
    this.asked[method] = (this.asked[method] ?? 0) + 1;
    if (!Object.hasOwn(methods, method)) return { status: 200, body: { ok: false, error: 'unknown_method' } };
    // A form, which every method takes; JSON only where the method lists it, and anything else is ignored.
    const type = String(req.headers['content-type'] ?? '');
    let args: Record<string, string> = Object.fromEntries(url.searchParams);
    if (type.startsWith('application/x-www-form-urlencoded')) args = { ...args, ...Object.fromEntries(new URLSearchParams(text)) };
    else if (type.startsWith('application/json') && methods[method].json) {
      try {
        args = { ...args, ...Object.fromEntries(Object.entries(JSON.parse(text)).map(([key, value]) => [key, String(value)])) };
      } catch {
        return { status: 200, body: { ok: false, error: 'invalid_json' } };
      }
    }
    if (method === 'oauth.v2.access') return { status: 200, body: this.access(req, args) };
    if (url.searchParams.has('token')) return { status: 200, body: { ok: false, error: 'invalid_auth' } };
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? args.token;
    const held = bearer ? this.tokens.get(bearer) : undefined;
    if (!bearer) return { status: 200, body: { ok: false, error: 'not_authed' } };
    if (!held) return { status: 200, body: { ok: false, error: 'invalid_auth' } };
    if (held.revoked) return { status: 200, body: { ok: false, error: 'token_revoked' } };
    this.requests.push({ method, ...(args.channel !== undefined && { channel: args.channel }), person: held.person.id });
    const workspace = held.person.workspace;
    const headers = { 'x-oauth-scopes': held.scopes.join(',') };
    const outage = this.outages.get(workspace.id);
    if (outage) return { status: outage, body: '<html><body><h1>Service Unavailable</h1></body></html>' };
    // Each method's limit a minute for the workspace, or for a search the person, lower for history and replies outside the app's own workspace.
    const key = `${workspace.id} ${method}`;
    const counted = perPerson.has(method) ? `${held.person.id} ${method}` : key;
    const now = Date.now();
    const recent = (this.recent.get(counted) ?? []).filter((at) => at > now - 60_000);
    const most = this.limits[method] ?? (held.unlisted && /^conversations\.(history|replies)$/.test(method) ? 1 : tiers[method]);
    if (recent.length >= most) return { status: 429, body: { ok: false, error: 'ratelimited' }, headers: { ...headers, 'retry-after': String(Math.max(1, Math.ceil(((recent[0] ?? now) + 60_000 - now) / 1000))) } };
    this.recent.set(counted, [...recent, now]);
    const refused = this.refusals.get(key);
    if (refused?.once) this.refusals.delete(key);
    // Rate limited with a 200, Slack says how long to wait as a 429 does.
    if (refused) return { status: 200, body: { ok: false, error: refused.error }, headers: /^rate_?limited$/.test(refused.error) ? { ...headers, 'retry-after': '30' } : headers };
    if (method === 'chat.postMessage') {
      // One post a second in a conversation.
      const last = this.lastPost.get(args.channel ?? '');
      if (last !== undefined && now - last < 1000) return { status: 429, body: { ok: false, error: 'ratelimited' }, headers: { ...headers, 'retry-after': '1' } };
      // An answer lost before Slack stored anything stores nothing.
      const lost = this.lost;
      this.lost = undefined;
      if (lost && !lost.stored) return this.lostAnswer(lost, headers);
      const answer = this.answer(method, held, args);
      if (answer.ok === true) this.lastPost.set(args.channel ?? '', now);
      return lost ? this.lostAnswer(lost, headers, answer) : { status: 200, body: answer, headers };
    }
    const answer = this.answer(method, held, args);
    const bad = this.badly.get(workspace.id);
    if (answer.ok === true && bad?.only.test(method)) {
      if (bad.how === 'not JSON') return { status: 200, body: '<html><body>Something went wrong</body></html>', headers };
      if (bad.how === 'empty with a cursor') return { status: 200, body: { ...answer, messages: [], has_more: true, response_metadata: { next_cursor: cursorTo(`${this.second}.000000`) } }, headers };
      if (bad.how === 'messages failed') {
        return { status: 200, body: { ...answer, results: { messages: [] }, warning: 'content_type_search_failed', failed_content_types: ['messages'], response_metadata: { next_cursor: '', warnings: ['content_type_search_failed'] } }, headers };
      }
      const documented = { 'conversations.history': 'messages', 'conversations.replies': 'messages', 'conversations.info': 'channel', 'users.info': 'user', 'users.list': 'members', 'users.conversations': 'channels', [searchMethod]: 'results' }[method];
      if (documented) delete answer[documented];
    }
    return { status: 200, body: answer, headers };
  }

  /** An answer to a post, lost as it says. */
  private lostAnswer(lost: Lost, headers: Record<string, string>, answer?: Record<string, unknown>): { status: number; body: unknown; headers?: Record<string, string> } {
    if (lost.how === 'dropped') return { status: 200, body: dropped };
    if (lost.how === '503') return { status: 503, body: '<html><body><h1>Service Unavailable</h1></body></html>' };
    if (lost.how === 'without ts') return { status: 200, body: { ok: true, ...(answer?.channel !== undefined && { channel: answer.channel }) }, headers };
    return { status: 200, body: { ok: false, error: 'fatal_error' }, headers };
  }

  /**
   * chat.postMessage, as the token's person: into a conversation they're in, or a thread there, what
   * Slack makes of the text on the way in, stored as several messages over 4,000 characters, with the
   * app's bot_id and app_id, answered with the first.
   */
  private postMessage(me: Person, args: Record<string, string>): Record<string, unknown> {
    // as_user false is refused with a user token, and nothing is posted.
    if (args.as_user === 'false') return { ok: false, error: 'invalid_arguments', deprecated_argument: 'as_user' };
    const kept = this.conversations.get(args.channel ?? '');
    if (!kept || kept.workspace.id !== me.workspace.id || (kept.sort !== 'public' && !kept.members.has(me.id))) return { ok: false, error: 'channel_not_found' };
    if (!kept.members.has(me.id)) return { ok: false, error: 'not_in_channel' };
    if (kept.archived) return { ok: false, error: 'is_archived' };
    const restricted = this.restrictions.get(kept.id) ?? (args.thread_ts ? this.restrictions.get(`${kept.id} ${args.thread_ts}`) : undefined);
    if (restricted) return { ok: false, error: restricted };
    if (args.thread_ts) {
      const parent = this.messageIn(kept, args.thread_ts);
      if (!parent || parent.subtype === 'channel_join' || parent.subtype === 'channel_leave') return { ok: false, error: 'cannot_reply_to_message' };
    }
    const text = args.text ?? '';
    if (!text) return { ok: false, error: 'no_text' };
    const notified = [...text.matchAll(/<(@[UW][A-Z0-9]+|!channel|!here|!everyone)(?:\|[^<>]*)?>/g)].map((match) => match[1]);
    const stored = inbound(text);
    const parts: string[] = [];
    for (let at = 0; at < stored.length; at += 4_000) parts.push(stored.slice(at, at + 4_000));
    const posts = parts.map((part) => {
      const ts = this.post(kept.id, { user: me, text: part, thread: args.thread_ts, broadcast: args.reply_broadcast === 'true', more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING' } });
      this.posted.push({ conversation: kept.id, ts, text: part, notified });
      return ts;
    });
    const message = this.messageIn(kept, posts[0])!;
    const { client_msg_id: _, ...shown } = message;
    return { ok: true, channel: kept.id, ts: posts[0], message: shown };
  }

  /**
   * conversations.open, for one other person: the direct message the two have, or a new one, by its id,
   * or, with return_im, as a list gives it, saying who it's with.
   */
  private open(me: Person, args: Record<string, string>): Record<string, unknown> {
    if (args.channel) return { ok: false, error: 'invalid_arguments' };
    const users = (args.users ?? '').split(',').filter(Boolean);
    if (!users.length) return { ok: false, error: 'users_list_not_supplied' };
    if (users.length > 1) return { ok: false, error: 'invalid_arguments' };
    const other = this.people.get(users[0]);
    if (!other || other.workspace.id !== me.workspace.id) return { ok: false, error: 'user_not_found' };
    if (other.id === me.id) return { ok: false, error: 'not_enough_users' };
    if (other.hidden) return { ok: false, error: 'user_not_visible' };
    if (other.deleted) return { ok: false, error: 'user_disabled' };
    const meanwhile = this.beforeNextOpen;
    this.beforeNextOpen = undefined;
    meanwhile?.();
    const instead = this.openNextAs && this.conversations.get(this.openNextAs);
    this.openNextAs = undefined;
    if (instead) return { ok: true, no_op: true, already_open: true, channel: { ...conversationOf(instead), user: [...instead.members].find((id) => id !== me.id) ?? me.id, is_open: true } };
    const existing = [...this.conversations.values()].find((one) => one.sort === 'im' && one.members.has(me.id) && one.members.has(other.id));
    const id = existing?.id ?? this.direct(me, other);
    if (!existing) this.opened.push(id);
    const channel = args.return_im === 'true' ? { ...conversationOf(this.conversations.get(id)!), user: other.id, is_open: true } : { id };
    return { ok: true, ...(existing && { no_op: true, already_open: true }), channel };
  }

  /** oauth.v2.access: a code, used up, for the app it was issued for, with that app's client id and secret, and the address it was issued to. */
  private access(req: IncomingMessage, args: Record<string, string>): Record<string, unknown> {
    const basic = /^Basic (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const [id, secret] = basic ? Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent) : [args.client_id, args.client_secret];
    const app = this.apps.get(id ?? '');
    if (!app || app.deleted) return { ok: false, error: 'invalid_client_id' };
    if (secret !== app.clientSecret) return { ok: false, error: 'bad_client_secret' };
    const code = this.codes.get(args.code ?? '');
    if (!code || code.used || code.expiresAt < Date.now() || code.app !== app) return { ok: false, error: 'invalid_code' };
    code.used = true;
    if (args.redirect_uri !== code.redirectUri) return { ok: false, error: 'bad_redirect_uri' };
    const rotating = app.rotates ? 'xoxe.' : '';
    const token = `${rotating}xoxp-${randomDigits(12)}-${randomDigits(12)}-${randomBytes(16).toString('hex')}`;
    this.issued.push(token);
    this.tokens.set(token, { person: code.person, scopes: code.scopes, revoked: false, app, unlisted: app.workspace.id !== code.person.workspace.id });
    const user = {
      id: code.person.id,
      scope: code.scopes.join(','),
      access_token: token,
      token_type: 'user',
      ...(app.rotates && { refresh_token: `xoxe-1-${randomBytes(16).toString('hex')}`, expires_in: 43200 }),
    };
    if (code.enterprise) return { ok: true, app_id: 'A0HOMING', authed_user: user, team: null, enterprise: { id: `E${randomId()}` }, is_enterprise_install: true };
    return { ok: true, app_id: 'A0HOMING', authed_user: user, team: { id: code.person.workspace.id }, enterprise: null, is_enterprise_install: false };
  }

  /** A method's answer for the token's person, or its refusal, as Slack gives it with a 200. */
  private answer(method: string, held: { person: Person; scopes: string[]; unlisted: boolean }, args: Record<string, string>): Record<string, unknown> {
    const me = held.person;
    const missing = (needed: string) => ({ ok: false, error: 'missing_scope', needed, provided: held.scopes.join(',') });
    const has = (scope: string) => held.scopes.includes(scope);
    switch (method) {
      case 'auth.test':
        return { ok: true, url: `https://${me.workspace.domain}.slack.com/`, team: `${me.workspace.domain} workspace`, user: me.id.toLowerCase(), team_id: me.workspace.id, user_id: me.id };
      case 'users.info': {
        if (!has('users:read')) return missing('users:read');
        if (!args.user) return { ok: false, error: 'invalid_arguments', response_metadata: { messages: ['[ERROR] missing required field: user'] } };
        const person = this.people.get(args.user);
        if (!person || args.user === 'UREVOKEDU') return { ok: false, error: 'user_not_found' };
        if (person.hidden) return { ok: false, error: 'user_not_visible' };
        return { ok: true, user: userOf(person) };
      }
      case 'users.list': {
        if (!has('users:read')) return missing('users:read');
        const everyone: (Person | 'slackbot')[] = ['slackbot', ...[...this.people.values()].filter((one) => one.workspace.id === me.workspace.id && !one.hidden)];
        const limit = String(Math.min(Number(args.limit) || 100, this.peoplePage));
        return this.page('members', everyone, { ...args, limit }, (one) => (one === 'slackbot' ? slackbotIn(me.workspace) : userOf(one)));
      }
      case 'users.conversations': {
        const types = (args.types ?? 'public_channel').split(',');
        for (const type of types) {
          const sort = typeOf[type as keyof typeof typeOf];
          if (!sort) return { ok: false, error: 'invalid_types' };
          if (!has(readScope[sort])) return missing(readScope[sort]);
        }
        const mine = [...this.conversations.values()].filter((one) => one.workspace.id === me.workspace.id && one.members.has(me.id) && types.some((type) => typeOf[type as keyof typeof typeOf] === one.sort));
        // A direct message in a list says who it's with, and whether their account is deleted, as Slack's own examples show it.
        const listed = (one: Kept) => ({ ...conversationOf(one), ...this.withWhom(one, me) });
        return this.page('channels', mine, args, listed, (one) => !(args.exclude_archived === 'true' && one.archived));
      }
      case 'chat.postMessage':
        return has('chat:write') ? this.postMessage(me, args) : missing('chat:write');
      case 'conversations.open':
        return has('im:write') ? this.open(me, args) : missing('im:write');
      case 'todos.list':
        return has('todos:read') ? this.listToDos(me, args) : missing('todos:read');
      case 'conversations.mark':
      case 'conversations.info':
      case 'conversations.members':
      case 'conversations.history':
      case 'conversations.replies': {
        if (!args.channel) return { ok: false, error: 'invalid_arguments', response_metadata: { messages: ['[ERROR] missing required field: channel'] } };
        const kept = this.conversations.get(args.channel);
        // A private one the person isn't in, as one that doesn't exist; a public one is open to them.
        if (!kept || kept.workspace.id !== me.workspace.id || (kept.sort !== 'public' && !kept.members.has(me.id))) return { ok: false, error: 'channel_not_found' };
        const reading = method === 'conversations.history' || method === 'conversations.replies';
        const needed = reading ? historyScope[kept.sort] : method === 'conversations.mark' ? writeScope[kept.sort] : readScope[kept.sort];
        if (!has(needed)) return missing(needed);
        if (method === 'conversations.mark') {
          if (!args.ts || !this.messageIn(kept, args.ts)) return { ok: false, error: 'invalid_timestamp' };
          this.marks.set(`${kept.id} ${me.id}`, args.ts);
          return { ok: true };
        }
        if (method === 'conversations.info') {
          const counted = args.include_num_members === 'true' && kept.sort !== 'im' ? { num_members: kept.members.size } : {};
          return { ok: true, channel: { ...conversationOf(kept), ...counted, ...this.withWhom(kept, me), ...this.readStateOf(kept, me) } };
        }
        if (method === 'conversations.members') return this.page('members', [...kept.members], args, (id) => id);
        // A bound that isn't a time as Slack keeps one, to the millionth of a second at most.
        for (const bound of ['latest', 'oldest'] as const) if (args[bound] !== undefined && !/^\d+(\.\d{1,6})?$/.test(args[bound])) return { ok: false, error: `invalid_ts_${bound}` };
        return method === 'conversations.history' ? this.history(kept, args, held.unlisted) : this.replies(kept, args, held.unlisted);
      }
      case searchMethod: {
        // A user token needs no action token, and one from anywhere else isn't this app's.
        if (args.action_token !== undefined) return { ok: false, error: 'invalid_action_token' };
        if (!has('search:read.public')) return missing('search:read.public');
        if (args.query === undefined) return { ok: false, error: 'missing_argument', arg: 'query' };
        if (!args.query.trim()) return { ok: false, error: 'missing_query' };
        const listed = (value: string | undefined, fallback: string) => (value ?? fallback).split(',').map((one) => one.trim()).filter(Boolean);
        const sorts = new Set<Kept['sort']>();
        for (const type of listed(args.channel_types, 'public_channel')) {
          const sort = typeOf[type as keyof typeof typeOf];
          if (!sort) return { ok: false, error: 'invalid_array_arg' };
          if (!has(searchScope[sort])) return missing(searchScope[sort]);
          sorts.add(sort);
        }
        const contents = listed(args.content_types, 'messages');
        if (contents.some((one) => !contentTypes.includes(one))) return { ok: false, error: 'invalid_array_arg' };
        const limit = args.limit === undefined ? hitsAtMost : Number(args.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > hitsAtMost) return { ok: false, error: 'invalid_arguments' };
        this.searchedAs.push(me.id);
        return this.search(me, sorts, contents, limit, args);
      }
    }
    return { ok: false, error: 'unknown_method' };
  }

  /** Who a direct message is with besides the token's person, or the person alone, and whether that someone's account is deleted. */
  private withWhom(kept: Kept, me: Person): Record<string, unknown> {
    if (kept.sort !== 'im') return {};
    const other = [...kept.members].find((id) => id !== me.id) ?? me.id;
    return { user: other, is_user_deleted: this.people.get(other)?.deleted === true };
  }

  /**
   * A direct message's read state, as conversations.info gives it for the token's person, or as much
   * of it as a test has it give, with is_open and priority as Slack's example shows them.
   */
  private readStateOf(kept: Kept, me: Person): Record<string, unknown> {
    if (kept.sort !== 'im' || this.directReadState === 'none') return {};
    const { lastRead, after, display, newest } = this.stateIn(kept, me.id);
    const counts = this.directReadState === 'counts';
    return {
      is_open: true,
      priority: 0,
      last_read: lastRead,
      ...(this.latestGiven && { latest: newest ? this.shown(kept, newest) : null }),
      ...(counts && { unread_count: after.length, unread_count_display: display.length }),
    };
  }

  /**
   * todos.list for the token's person: their to-dos of a status, pending by default, soonest due first
   * by default, those without a time last, or by when they were made, in pages of 1 to 50, 20 by
   * default, a message's only while they can still reach it, each field there only where it applies.
   */
  private listToDos(me: Person, args: Record<string, string>): Record<string, unknown> {
    if (this.withoutToDos.has(me.workspace.id)) return { ok: false, error: 'feature_not_enabled' };
    const [status, by, direction] = [args.status ?? 'pending', args.sort_by ?? 'date_due', args.sort_direction ?? 'asc'];
    const limit = args.limit === undefined ? 20 : Number(args.limit);
    if (!['pending', 'completed', 'snoozed', 'all'].includes(status) || !['date_due', 'date_created'].includes(by) || !['asc', 'desc'].includes(direction) || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      return { ok: false, error: 'invalid_arguments' };
    }
    const asked = `${status} ${by} ${direction}`;
    let from = 0;
    if (args.cursor) {
      const [, kept, offset] = /^(.+) offset:(\d+)$/.exec(Buffer.from(args.cursor, 'base64').toString('latin1')) ?? [];
      if (kept !== asked) return { ok: false, error: 'invalid_cursor' };
      from = Number(offset);
    }
    const reachable = (todo: ToDo) => {
      if (!todo.message) return true;
      const kept = this.conversations.get(todo.message.conversation);
      return Boolean(kept && kept.workspace.id === me.workspace.id && (kept.sort === 'public' || kept.members.has(me.id)) && this.messageIn(kept, todo.message.ts));
    };
    const key = (todo: ToDo) => (by === 'date_due' ? todo.due : todo.created);
    const mine = this.toDos.filter((todo) => todo.person === me.id && (status === 'all' || todo.status === status) && reachable(todo))
      .map((todo, at) => ({ todo, at }))
      .sort((a, b) => {
        const [x, y] = [key(a.todo), key(b.todo)];
        if (x === undefined || y === undefined) return x === y ? a.at - b.at : x === undefined ? 1 : -1;
        return (direction === 'asc' ? x - y : y - x) || a.at - b.at;
      })
      .map(({ todo }) => todo);
    const next = from + limit < mine.length ? Buffer.from(`${asked} offset:${from + limit}`).toString('base64') : '';
    const todos = mine.slice(from, from + limit).map(({ id, title, status: state, created, due, message }) => ({
      id, title, status: state, date_created: created, ...(due !== undefined && { date_due: due }),
      source_type: message ? 'message' : 'manual',
      ...(message && {
        channel_id: message.conversation,
        message_ts: message.ts,
        permalink: `https://${message.domain}.slack.com/archives/${message.conversation}/p${message.ts.replace('.', '')}${message.thread ? `?thread_ts=${message.thread}&cid=${message.conversation}` : ''}`,
      }),
    }));
    return { ok: true, todos, response_metadata: { next_cursor: next } };
  }

  /**
   * A search for assistants, as the person: by keyword, each word of the query in a message's text, as
   * Slack keeps it, at the start of one of its words, in every conversation of the sorts asked for that
   * the person can open, replies too, and apps' messages when asked for them. By how often the words
   * come, newest first among equals, or by time; a page at a time from where a cursor names, until it
   * stops after a few, saying more are left.
   */
  private search(me: Person, sorts: Set<Kept['sort']>, contents: string[], limit: number, args: Record<string, string>): Record<string, unknown> {
    const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const terms = words(args.query);
    const yes = (value: string | undefined) => value === 'true' || value === '1';
    const found: { kept: Kept; message: Raw; score: number }[] = [];
    for (const kept of this.conversations.values()) {
      if (kept.workspace.id !== me.workspace.id || !sorts.has(kept.sort) || (kept.sort !== 'public' && !kept.members.has(me.id))) continue;
      if (kept.archived && !yes(args.include_archived_channels)) continue;
      for (const message of kept.messages) {
        if (typeof message.subtype === 'string' && !searchedSubtypes.has(message.subtype)) continue;
        if (this.byApp(message) && !yes(args.include_bots)) continue;
        const said = words(String(message.text ?? ''));
        if (!terms.every((term) => said.some((word) => word.startsWith(term)))) continue;
        found.push({ kept, message, score: said.filter((word) => terms.some((term) => word.startsWith(term))).length });
      }
    }
    const newest = (a: { message: Raw }, b: { message: Raw }) => order(b.message.ts, a.message.ts);
    found.sort(args.sort === 'timestamp' ? (args.sort_dir === 'asc' ? (a, b) => -newest(a, b) : newest) : (a, b) => b.score - a.score || newest(a, b));
    const page = args.cursor ? Number(/^page:(\d+)$/.exec(Buffer.from(args.cursor, 'base64').toString('latin1'))?.[1]) : 0;
    if (!Number.isInteger(page)) return { ok: false, error: 'invalid_cursor' };
    const shown = found.slice(page * limit, (page + 1) * limit).map(({ kept, message }) => this.hitOf(me, kept, message, yes(args.include_context_messages)));
    const more = found.length > (page + 1) * limit;
    const stops = more && page + 1 >= searchPages;
    return {
      ok: true,
      results: {
        messages: this.reshapeHits ? shown.map(this.reshapeHits) : shown,
        ...(contents.includes('files') && { files: [] }),
        ...(contents.includes('channels') && { channels: [] }),
      },
      ...(stops && { page_limit_reached: true, warning: 'search_page_limit_reached' }),
      response_metadata: { next_cursor: more && !stops ? Buffer.from(`page:${page + 1}`).toString('base64') : '', ...(stops && { warnings: ['search_page_limit_reached'] }) },
    };
  }

  /** Whether an app wrote a message: one of an app's own, or by a person's user that's an app's. */
  private byApp(message: Raw): boolean {
    const author = typeof message.user === 'string' ? this.people.get(message.user) : undefined;
    return message.subtype === 'bot_message' || author?.bot === true || (typeof message.bot_id === 'string' && author === undefined);
  }

  /**
   * A message as a search gives it to the person: who wrote it, by their name when they show one,
   * where, by the conversation's name, which for a direct message is the other person's id, its thread
   * when it's a reply or began one, its text as Slack keeps it, and a link to it. With the messages
   * around it, in its thread or its conversation, when asked.
   */
  private hitOf(me: Person, kept: Kept, message: Raw, context: boolean): Record<string, unknown> {
    const author = typeof message.user === 'string' ? this.people.get(message.user) : undefined;
    const app = this.byApp(message);
    const profile = message.bot_profile as { name?: unknown; user_id?: unknown } | undefined;
    const appName = [message.username, profile?.name, author?.displayName, author?.realName].find((value) => typeof value === 'string' && value);
    const personName = author && !author.hidden ? [author.displayName, author.realName].find((value) => typeof value === 'string' && value) : undefined;
    const name = app ? appName : personName;
    const replies = kept.messages.some((one) => one.thread_ts === message.ts && one.ts !== message.ts);
    const thread = typeof message.thread_ts === 'string' ? message.thread_ts : replies ? message.ts : undefined;
    const channelName = kept.sort === 'im' ? ([...kept.members].find((id) => id !== me.id) ?? me.id) : kept.name;
    const link = `https://${kept.workspace.domain}.slack.com/archives/${kept.id}/p${message.ts.replace('.', '')}`;
    const around = (messages: Raw[]) => messages.map((one) => ({ text: String(one.text ?? ''), user_id: one.user ?? '', ts: one.ts }));
    const near = kept.messages.filter((one) => (thread ? one.thread_ts === thread || one.ts === thread : one.thread_ts === undefined || one.thread_ts === one.ts));
    const at = near.indexOf(message);
    return {
      author_user_id: typeof message.user === 'string' ? message.user : typeof profile?.user_id === 'string' ? profile.user_id : '',
      ...(typeof name === 'string' && { author_name: name }),
      team_id: kept.workspace.id,
      channel_id: kept.id,
      ...(typeof channelName === 'string' && { channel_name: channelName }),
      message_ts: message.ts,
      ...(thread && { thread_ts: thread }),
      content: String(message.text ?? ''),
      is_author_bot: app,
      permalink: thread && thread !== message.ts ? `${link}?thread_ts=${thread}&cid=${kept.id}` : link,
      ...(context && { context_messages: { before: around(near.slice(Math.max(0, at - 2), at)), after: around(near.slice(at + 1, at + 3)) } }),
    };
  }

  /**
   * A page of a list, by a cursor naming where it goes on, ending with an empty cursor. Slack filters
   * after it pages, so a page may be shorter than asked for, or empty, with a cursor all the same.
   */
  private page<T>(key: string, all: T[], args: Record<string, string>, shape: (one: T) => unknown, keep: (one: T) => boolean = () => true): Record<string, unknown> {
    const limit = Math.min(Math.max(Number(args.limit) || 100, 1), 999);
    const from = args.cursor ? Number(/^offset:(\d+)$/.exec(Buffer.from(args.cursor, 'base64').toString('latin1'))?.[1]) : 0;
    if (!Number.isInteger(from)) return { ok: false, error: 'invalid_cursor' };
    const next = from + limit < all.length ? Buffer.from(`offset:${from + limit}`).toString('base64') : '';
    return { ok: true, [key]: all.slice(from, from + limit).filter(keep).map(shape), response_metadata: { next_cursor: next } };
  }

  /**
   * A conversation's history: newest first, without replies, except one also sent to the channel,
   * between oldest and latest, each left out unless inclusive, from where a cursor names; or, made to
   * page forward from oldest, its pages from there on, each newest first. The last
   * page has no response_metadata; a cursor cut short gives an empty page; a garbled one is refused.
   */
  private history(kept: Kept, args: Record<string, string>, unlisted: boolean): Record<string, unknown> {
    const own = kept.messages.filter((message) => message.thread_ts === undefined || message.thread_ts === message.ts || message.subtype === 'thread_broadcast');
    const forward = this.historyForward && Boolean(args.oldest) && !args.latest;
    let listed = forward ? this.window(own, args) : this.window(own, args).reverse();
    if (args.cursor) {
      const at = cursorAt(args.cursor);
      if (at === undefined) return { ok: false, error: 'invalid_cursor' };
      const start = listed.findIndex((message) => message.ts.replace('.', '') === at);
      listed = start < 0 ? [] : listed.slice(start);
    }
    const limit = this.limited(args.limit, 100, 999, unlisted);
    const page = listed.slice(0, limit).map((message) => this.shown(kept, message));
    if (forward) page.reverse();
    const next = listed[limit];
    return { ok: true, messages: page, has_more: next !== undefined, pin_count: 0, ...(args.latest && { latest: args.latest }), ...(next && { response_metadata: { next_cursor: cursorTo(next.ts) } }) };
  }

  /**
   * A thread: the message that began it first, then its replies, oldest first, between oldest and
   * latest, from where a cursor names. A ts that's a reply gives its thread. A ts that isn't there,
   * or a line nobody can answer, such as who joined, is thread_not_found.
   */
  private replies(kept: Kept, args: Record<string, string>, unlisted: boolean): Record<string, unknown> {
    const asked = this.messageIn(kept, args.ts ?? '');
    if (!asked || asked.subtype === 'channel_join' || asked.subtype === 'channel_leave') return { ok: false, error: 'thread_not_found' };
    const thread = typeof asked.thread_ts === 'string' ? asked.thread_ts : asked.ts;
    const parent = this.messageIn(kept, thread);
    if (!parent) return { ok: false, error: 'thread_not_found' };
    let replies = this.window(kept.messages.filter((message) => message.thread_ts === thread && message.ts !== thread), args);
    if (args.cursor) {
      const at = cursorAt(args.cursor);
      if (at === undefined) return { ok: false, error: 'invalid_cursor' };
      const start = replies.findIndex((message) => message.ts.replace('.', '') === at);
      replies = start < 0 ? [] : replies.slice(start);
    }
    const limit = this.limited(args.limit, 1000, 1000, unlisted);
    const listed = [...(args.cursor ? [] : [parent]), ...replies];
    const page = listed.slice(0, limit).map((message) => this.shown(kept, message));
    const next = listed[limit];
    return { ok: true, messages: page, has_more: next !== undefined, ...(next && { response_metadata: { next_cursor: cursorTo(next.ts) } }) };
  }

  /** Messages between oldest and latest, each bound left out unless inclusive, in order. */
  private window(messages: Raw[], args: Record<string, string>): Raw[] {
    const inclusive = args.inclusive === 'true' || args.inclusive === '1';
    return messages.filter((message) => {
      if (args.oldest) {
        const compared = order(message.ts, args.oldest);
        if (compared < 0 || (compared === 0 && !inclusive)) return false;
      }
      if (args.latest) {
        const compared = order(message.ts, args.latest);
        if (compared > 0 || (compared === 0 && !inclusive)) return false;
      }
      return true;
    });
  }

  /** How many a page holds: as asked within Slack's bounds, or its default, and at most 15 outside the app's own workspace. */
  private limited(asked: string | undefined, fallback: number, most: number, unlisted: boolean): number {
    const limit = Number(asked) > 0 && Number(asked) <= most ? Number(asked) : fallback;
    return unlisted ? Math.min(limit, 15) : limit;
  }

  /** A message as Slack gives it, with what it says of its thread when it began one. */
  private shown(kept: Kept, message: Raw): Raw {
    const replies = kept.messages.filter((one) => one.thread_ts === message.ts && one.ts !== message.ts);
    if (!replies.length) return { ...message };
    return { ...message, thread_ts: message.ts, reply_count: replies.length, reply_users_count: new Set(replies.map((one) => one.user)).size, latest_reply: replies.at(-1)!.ts };
  }
}

/**
 * Someone sets up Slack for a workspace from Homing's list, as Homing guides them, in a space if
 * they started in one: they open the page Homing links to, create the app there, paste its Client ID
 * and Client Secret, and go to sign in, all in one request. The app, and the address of Slack's
 * sign-in page Homing sends them to.
 */
export async function setUpSlack(slack: SlackStandIn, browser: Browser, space: string | undefined, workspace: Workspace, options: { rotates?: boolean } = {}): Promise<{ app: App; url: string }> {
  const { body } = await browser.json('/api/catalog');
  const page = (body.entries as { id: string; byPerson: { setUp: { page: string } } | null }[]).find((entry) => entry.id === 'slack')?.byPerson?.setUp.page;
  if (!page) throw new Error('Homing’s list offers no way to set up Slack.');
  const app = slack.createApp(workspace, page, options);
  const started = await browser.json('/api/connections/start', { entry: 'slack', ...(space && { space }), clientId: app.clientId, clientSecret: app.clientSecret });
  if (started.status !== 200) throw new Error(`Setting up Slack failed: ${JSON.stringify(started.body)}`);
  return { app, url: started.body.url as string };
}

/** The user scopes of Homing's manifest. */
const defaultManifest = [
  'channels:history', 'groups:history', 'im:history', 'mpim:history', 'channels:read', 'groups:read', 'im:read', 'mpim:read', 'users:read',
  'chat:write', 'im:write', 'search:read.public', 'search:read.private', 'search:read.im', 'search:read.mpim', 'todos:read',
];

/**
 * What Slack makes of a post's text on the way in: whitespace as it is, a bare link wrapped in angle
 * brackets, and an emoji as its :name:, the rest as sent.
 */
function inbound(text: string): string {
  const linked = text.replace(/<[^<>]*>|(https?:\/\/[^\s<>]+)/g, (whole: string, link: string | undefined) => (link ? `<${link}>` : whole));
  return linked.replace(/\p{Extended_Pictographic}(?:\ufe0f)?/gu, (emoji) => `:${emojiNames[emoji.replace('\ufe0f', '')] ?? 'emoji'}:`);
}

/** Slackbot as Slack lists it in a workspace's people: USLACKBOT, which Slack doesn't call a bot. */
function slackbotIn(workspace: Workspace): Record<string, unknown> {
  return { id: 'USLACKBOT', team_id: workspace.id, name: 'slackbot', deleted: false, real_name: 'Slackbot', is_bot: false, is_app_user: false, profile: { real_name: 'Slackbot', display_name: 'Slackbot' } };
}

/** Someone as users.info gives them: only what their profile has, and, for someone of another organization, little. */
function userOf(person: Person): Record<string, unknown> {
  const profile = { ...(person.displayName !== undefined && { display_name: person.displayName }), ...(person.realName !== undefined && { real_name: person.realName }) };
  if (person.stranger) return { id: person.id, team_id: `T${randomId()}`, name: person.id.toLowerCase(), deleted: false, real_name: person.realName ?? '', profile: { display_name: person.displayName ?? '', ...(person.title !== undefined && { title: person.title }) }, is_stranger: true };
  return {
    id: person.id, team_id: person.workspace.id, name: person.id.toLowerCase(), deleted: person.deleted === true,
    ...(person.realName !== undefined && { real_name: person.realName }), is_bot: person.bot === true, is_app_user: person.app === true,
    profile: { ...profile, ...(person.title !== undefined && { title: person.title }) },
  };
}

/** A conversation as Slack's lists and conversations.info give it, by its flags; a direct message has hardly any. */
function conversationOf(kept: Kept): Record<string, unknown> {
  if (kept.sort === 'im') return { id: kept.id, created: 1498500348, is_im: true, is_org_shared: false, is_user_deleted: false, priority: 0 };
  return {
    id: kept.id,
    name: kept.name,
    is_channel: kept.sort !== 'mpim',
    is_group: kept.sort === 'mpim',
    is_im: false,
    is_mpim: kept.sort === 'mpim',
    is_private: kept.sort !== 'public',
    is_archived: kept.archived === true,
    is_shared: kept.shared === true,
    is_ext_shared: kept.shared === true,
    is_org_shared: false,
    created: 1498500348,
    updated: 1678229664302,
  };
}

const randomId = () => randomBytes(6).toString('hex').toUpperCase().slice(0, 10);
const randomDigits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
