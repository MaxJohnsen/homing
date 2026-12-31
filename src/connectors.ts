// Connectors (spec §7): the code for each outside system Homing reaches, one
// module for each, listed in the map below. Homing standardizes how it
// reaches and uses a system, not how that system works. A connector never
// touches the database or stored credentials: connecting, Homing hands it
// the code to redeem, and using a place, an Access with the place's resource,
// a token and Homing's time limit. Everything it gives back is outside
// content, which Homing frames itself, so nothing in it passes for Homing's
// own words. A kind may also be read in order, oldest first, by its owner's
// assistant, or newest first between two moments for a search by days, as a
// calendar gives its agenda then and a repository its commits, or in one part
// of a place, such as a mailbox's inbox, with how the system marks each item,
// may say what waits for its owner there, as the system has it, and has
// actions, each with the permissions it needs, which Homing checks before it
// asks the system anything. A kind where Homing does what others would get,
// such as a mailbox's drafts, a calendar's invitations or a chat's messages,
// says how to send what its owner approved.

import type { Agenda, CalendarApp, ShownEvent } from './calendar.ts';
import type { Destination, Marks, SignatureSuggested } from './mail.ts';
import { githubConnector, type GitHubSettings } from './github.ts';
import { googleConnector, type GoogleSettings } from './google.ts';
import { microsoftConnector, type MicrosoftSettings } from './microsoft.ts';
import { serviceConnector, type ServiceSettings } from './service.ts';
import { slackConnector } from './slack.ts';

/** A system Homing connects to, as a module in Homing's code. */
export interface Connector {
  /** As a connection's provider has it, and the start of its references, such as microsoft. */
  id: string;
  /** As people see the system, such as Microsoft 365. */
  name: string;
  /** Who answers for it, in a sentence such as "Microsoft didn't answer". */
  vendor: string;
  /** Whether this Homing is set up to reach it. What people connected stays as it is while it isn't. */
  ready: boolean;
  /** What whoever runs Homing checks when the system refuses Homing itself. */
  settings: string;
  /**
   * What the ids of its items are made of, so a reference is told apart before anything is asked.
   * Never #, which starts a place in an item's text after its id. Every id it gives back is one of
   * these: one the system gives that isn't is no answer, for its item or for all the system gave.
   */
  ids: RegExp;
  /** What Homing may do through an account, by every permission it takes, once the system granted them all, such as "read mail" by Mail.Read. */
  abilities: Record<string, string[]>;
  /**
   * The permissions a person grants when they let Homing act for them, which connecting doesn't ask
   * for: Homing asks for them together, on the system's own page, only when the person asks it to.
   */
  acting?: string[];
  /** What letting Homing act for them allows, in a sentence for the person, such as that it sends only what they approve. */
  actingSaid?: string;
  /** How a person connects an account, on the system's own page. */
  auth: OAuth;
  /** What an account there can reach, by kind of place, such as a mailbox. */
  kinds: Record<string, PlaceKind>;
  /**
   * What an error from any of the above means, when it's the system's refusal or silence; undefined
   * when it isn't. An error may also carry retryAfter, how many seconds the system asked Homing to
   * wait, or, paced, until the account has room again, and one that's too large, tooMuch, what the
   * place holds too much of.
   */
  refused(error: unknown): Refusal | undefined;
}

/**
 * What a refusal means for Homing. The account needs its owner to sign in again, such as after
 * withdrawing consent; a token was refused before it expired, so one new sign-in finds out whether
 * it still works; Homing's own settings are wrong, which nobody's connection is to blame for; the
 * system didn't answer, or not in time; Homing asked as much as the system allows for the account
 * in a while, so nothing was done, by the system's refusal or before asking; the account doesn't
 * allow what was asked, such as a permission its owner withdrew; the words were too long for the
 * system's search, which fewer words fix; the place holds more than Homing searches by words, which
 * reading by reference still opens; or it simply refused.
 */
export type Refusal = 'sign in again' | 'renew' | 'homing settings' | 'try later' | 'paced' | 'not allowed' | 'too long' | 'too large' | 'refused';

/**
 * What a place holds too much of for Homing to search it by words: text; bytes as a whole, as the
 * system gives them, such as a repository's archive; bytes Homing would have to unpack to find its
 * text; or files.
 */
export type TooMuch = 'text' | 'archive' | 'unpacked' | 'files';

/** OAuth 2.0's authorization code flow with PKCE, on the system's own page. */
export interface OAuth {
  /** Where the system sends the person back to, as its app registration has it. */
  callback: string;
  /** The permissions connecting asks for, such as reading mail. */
  scopes: string[];
  /**
   * For a system the person names by its address, such as a service's MCP server: its sign-in page is
   * found by asking it there, the address is its connection's tenant, and since it doesn't say which
   * account signed in, each connection to it goes by the name the person gives it, and one more to
   * the same address is another account there. Every use of its sign-in gets the address as at.
   */
  addressed?: boolean;
  /**
   * For one the person names by its address: the services in Homing's list (catalog.ts), by their id
   * there, whose authorization server takes only a client registered by hand, that this Homing's
   * settings give one for.
   */
  given?: ReadonlySet<string>;
  /**
   * For a system where a person registers the app Homing signs in as, in their own workspace or
   * organization: the system's page that makes one for this Homing, with what to fill in already
   * filled in; what they paste back, in the system's words, and what each must look like; where they
   * find it there; and what one is made in, such as a workspace. Every sign-in then gets the
   * registration as client.
   */
  byPerson?: {
    page(home: URL): URL;
    id: { label: string; shape: RegExp };
    secret: { label: string; shape: RegExp };
    where: string;
    tenant: { one: string; many: string };
  };
  /**
   * The system's sign-in page, for this attempt only, asking for these permissions, and for one found
   * by asking it, what redeeming the code must hold to, such as where the page is, kept with the attempt.
   * For one the person names by its address, whether Homing may ask it once more for them, beyond
   * finding its page, as when it registers with the system first. For one where a person registers
   * the app, the registration's client and workspace, never its secret.
   */
  signIn(attempt: { redirectUri: string; state: string; challenge: string; nonce: string; loginHint?: string; scopes: string[]; at?: string; askAgain?: () => boolean; client?: Omit<Client, 'secret'> }): URL | Promise<URL | { page: URL; kept: string }>;
  /**
   * The account behind the code that came back, and its sign-in, for the permissions the attempt
   * asked for. With the issuer the system's page said it came back from, where it says (RFC 9207),
   * what signing in kept with the attempt, for a system the person names by its address, the
   * addresses of their other connections to it, which it mustn't connect again under another, and for
   * one where a person registers the app, the registration it signed in with.
   */
  redeem(answer: { code: string; verifier: string; redirectUri: string; nonce: string; scopes: string[]; at?: string; issuer?: string | null; kept?: string; taken?: string[]; client?: Client }): Promise<Grant>;
  /**
   * Who the account is, as the system names it, and whether it reaches none of the places a person
   * chooses there yet, such as no repository the app was installed on, so connecting goes on to where
   * they let Homing reach some.
   */
  account(grant: Grant): Promise<{ address: string; name: string | null; reachesNone?: boolean }>;
  /**
   * The account's own places, by what the system granted, which Homing adds wherever the connection is
   * used: such as its mailbox, and its calendar once acting is allowed. Asks the system nothing, so
   * using a connection in another space needs no signing in. None for a system whose places are all
   * chosen, such as repositories.
   */
  own(connection: { tenant: string; account: string; scopes: string[] }): { kind: string; resource: string }[];
  /** New tokens, with the refresh token Homing kept, for exactly the permissions the system granted, since asking for more is refused. */
  refresh(kept: string, scopes: string[], at?: string): Promise<Tokens>;
  /**
   * What the person is told when the system refused connecting, by its error or, sent back from its
   * page, its code, where it's more than that it failed, such as expired.
   */
  notice?(error: unknown): string | undefined;
  /** Why the system can't be connected, in plain words for the person, when it refused before its page, such as an address Homing doesn't reach. */
  why?(error: unknown): string | undefined;
}

/** The registration a sign-in uses, opened in the server for that one step: its client, and its workspace once a sign-in showed it. */
export interface Client {
  id: string;
  secret: string;
  tenant: string | null;
}

/** What an account's sign-in holds for Homing: a token to use, and one to get new ones with. */
export interface Tokens {
  access: string;
  refresh: string;
  expiresAt: Date;
}

/** An account someone signed in with, by the ids the system keeps for good. */
export interface Grant {
  /** The system's directory or workspace, and the account's id there. */
  tenant: string;
  account: string;
  /** Its address, as the person signed in with it. */
  username: string | null;
  /** What the system allowed Homing, such as Mail.Read. */
  scopes: string[];
  tokens: Tokens;
}

/** A kind of place an account reaches, such as a mailbox, and what Homing can do with it. */
export interface PlaceKind {
  words: Words;
  /** The permissions any use of it needs, such as reading a calendar, which Homing checks before it asks the system. */
  needs?: string[];
  /**
   * The places of this kind the account reaches, in any order, for the person to choose from, which
   * the app lists by name, and whether there are more than one use lists. With a resource, only that
   * one, if the account reaches it, which a system may tell without listing them all. A kind without
   * it is the account's own (`own`).
   */
  discover?(access: Access, resource?: string): Promise<{ places: { resource: string; name: string }[]; cut?: boolean }>;
  /**
   * For a kind whose places are chosen: letting Homing reach more of them on the system's own page,
   * such as installing its app on another repository. The page, for this trip only, which sends the
   * person back to Homing at its path with the state, as the system's app registration has it, and
   * whether what they did there became a request for someone else to approve, such as an
   * organization's owners. What the system sends back says nothing more to Homing: what the account
   * reaches is asked of the system itself.
   */
  more?: { page(state: string): URL; back: string; requested(answer: URLSearchParams): boolean };
  /**
   * Live search, newest first, or best first for a kind found by words in long texts, such as files,
   * saying how many more match than it gives, where it makes sense, and how many more the system
   * found without what a reference needs, which Homing leaves out rather than guess. A kind without
   * it is still read by reference.
   */
  search?(access: Access, words: string, limit: number): Promise<{ found: Found[]; more?: number; leftOut?: number }>;
  /** Whether a place of this kind is searched live in an account of this directory, where that depends on the account, such as a personal one. */
  searchesIn?(tenant: string): boolean;
  /** For a kind with a never-read list of its own (spec §8): what goes on it, and what it starts with. */
  neverRead?: NeverReads;
  /**
   * The permissions searching it needs besides those any use needs, such as a chat's search, which a
   * sign-in from before Homing searched there lacks. Homing checks them before it asks the system, and
   * without them says its owner connects the account again, which adds what's missing.
   */
  searchNeeds?: string[];
  /**
   * Another kind of the same account whose never-read list applies here too, such as a calendar
   * following its mailbox's, so someone never read in one is never read in the other. The connector
   * withholds by it wherever it reads the place.
   */
  withholdsAs?: string;
  /**
   * One item by its id, with what it's read with unless left out, or undefined when it isn't there
   * any more, withheld when it's on the place's never-read list, or, for an id pinned to a version or
   * naming one, such as a commit, not kept when the system doesn't keep that version, or never did.
   * A kind without it has nothing Homing reads by reference, as a service has none yet.
   */
  read?(access: Access, id: string, options: { related: boolean }): Promise<Item | 'withheld' | 'not kept' | undefined>;
  /**
   * For a kind whose ids can pin an item to a version of it, such as a file's to a commit, or name a
   * version itself, such as a commit, which opens nothing once the system no longer keeps that
   * version: what an id is pinned to, such as commit, and the id of the item as it is now, for one
   * that has it. Undefined for an id that isn't pinned. So reading a pinned one that finds nothing
   * says whether the item or the version is gone, which `read` tells apart, and what opens the item
   * as it is now.
   */
  pinned?(id: string): { to: string; now?: string } | undefined;
  /**
   * For a kind whose items have files attached, such as an email's attachments: one of an item's
   * files, by its name as `read` gives it, with its bytes once it's no larger than most, for Homing to
   * read, or keep as a document. Undefined when the item isn't there any more, and withheld when it's on the
   * place's never-read list, whose files Homing never asks for.
   */
  file?(access: Access, id: string, name: string, most: number): Promise<Attached | 'withheld' | undefined>;
  /** For a kind whose items can be read in the order they came, such as a mailbox by when each email arrived. */
  inOrder?: InOrder;
  /**
   * For `search` with days, in a calendar: its events from one moment until another, each occurrence
   * of a series once, by when each starts, without anyone's text, within the bounds of one use. A
   * kind read in order gives what's in it by days through that instead, newest first.
   */
  agenda?(access: Access, window: { from: Date; until: Date }): Promise<Agenda>;
  /**
   * For a calendar whose own app isn't Outlook: its app, and what Homing takes for an event there
   * otherwise than Outlook takes it, which Homing checks before it asks the system anything.
   */
  calendarApp?: CalendarApp;
  /**
   * For `search` with days, in a kind whose items each have a moment, such as a repository's commits
   * or a chat's messages: its items from one moment until another, newest first, at most so many,
   * each with what names it, its title, or else its first words (`Found.preview`) or the words around
   * a match (`Found.snippet`), and a few things it says (`Found.fields`), and, with words, only those
   * that have every one of them where `Words.matches` says. Every one from the whole second it got
   * back to, through, which is from when nothing more came after it, until until, so a list goes on
   * before through with nothing skipped or twice. When the newest second alone holds more than most,
   * or more than it gets through at once, it gives the first of them, through that second, partly.
   * Unordered when the system listed them out of the order of their moments and the list didn't get
   * to the end, so it may leave some out. Empty when the place holds nothing at all yet, such as a
   * repository without commits.
   */
  between?(access: Access, window: { from: Date; until: Date; most: number }, words?: string): Promise<Dated>;
  /**
   * For a kind whose places can have their own guidance for assistants, such as a repository's
   * AGENTS.md at its root: the ids of what it has, as it is now, from what the connector holds of the
   * place after a search, or else asked. Homing asks when the place is added and after each search,
   * one too large to search included, and keeps them on the place, so context names them without
   * asking the system.
   */
  guidance?(access: Access): Promise<string[]>;
  /**
   * What waits for its owner in the place, as the system itself has it, never judged: each list named
   * in the connector's own words, newest or soonest first, at most most, without what's never read,
   * with whether there's more and how `search` lists them all. Asked live for `context`, within the
   * time a search gives a place, so it stops asking for more after asking, in milliseconds. Now, the
   * owner's day, as YYYY-MM-DD, and the moment it ends, as Homing tells them, and how many of each
   * list Homing shows, for a kind that asks the system more for each one shown, such as who wrote a
   * saved message, and gives the rest without it.
   */
  waiting?(access: Access, asked: { now: Date; today: string; dayEnds: Date; most: number; shown: number; asking: number }): Promise<Waits[]>;
  /**
   * The parts of the place, as `in` names them, that `waiting` lists, where it lists any, such as a
   * mailbox's inbox, so a place that doesn't answer in time can still say how `search` reaches them.
   */
  waitsIn?: string[];
  /**
   * For a mailbox: the signature to suggest, with the images it shows, or why there's none. Either
   * what its owner's newest sent emails that aren't withheld share at the end of what they wrote,
   * which may be none, or, where the mailbox's own app keeps the owner's signature, as Gmail does,
   * that one, which may not be saved; and either may be too long for a signature.
   */
  signature?(access: Access): Promise<SignatureSuggested | 'none shared' | 'none saved' | 'too long'>;
  /**
   * For a kind whose tools Homing's code doesn't know, such as a service: what the place can do, as
   * the system itself lists it now, held for a while unless asked fresh, and how many it listed that
   * Homing leaves out. It says when it's about to ask the system, never for a list held, which throws
   * when Homing asked it too often.
   */
  catalog?(access: Access, options?: { fresh?: boolean; asking?: () => void }): Promise<Catalog>;
  /**
   * For a kind with a catalog: runs one of its tools once, with these arguments, as the system lists
   * it fresh, only if runs says so of the tool as it's listed then, and gives what the system answered.
   */
  call?(access: Access, name: string, args: Record<string, unknown>, runs: (tool: Tool) => boolean | Promise<boolean>): Promise<Answer>;
  /** What else Homing does there, through `act`, by the action's name after the kind's, such as free for calendar.free. */
  actions?: Record<string, Action>;
  /** For a kind whose actions others would get, such as a mailbox's drafts, a calendar's invitations or a chat's messages: sending what its owner approved. */
  sends?: Sends;
}

/** A tool a place offers, in the system's own words. All of it is outside content. */
export interface Tool {
  /** Only A-Z, a-z, 0-9, _, . and -, 1 to 128 of them. */
  name: string;
  description: string | null;
  /** Its input as the system gives it, a JSON Schema, never resolved or followed. */
  input: unknown;
  /** The system's own mark that it only reads: a hint, never a fact. */
  onlyReads: boolean;
  /** What stands for it as it is now: a digest of its name, description, input and mark. */
  fingerprint: string;
}

/** What a place can do, as the system lists it, and how many tools it listed that Homing leaves out, by a name it doesn't take or an input too large. */
export interface Catalog {
  tools: Tool[];
  leftOut: number;
}

/**
 * What the system answered a call: its text, as Homing reads it, and whether it said the call
 * failed; that it refused the call, in its own words, as for an input it doesn't take; or why
 * there's no answer to show: it's larger than Homing reads, it came too late, it wasn't an answer as
 * MCP has one, the system asked for input Homing doesn't give, or the tool isn't listed, or not as
 * runs takes it, so it wasn't run. Whatever the system wrote is outside content.
 */
export type Answer = { text: string; failed: boolean } | { refused: string } | { problem: 'too large' | 'too slow' | 'not mcp' | 'input required' | 'not listed' | 'changed' };

/**
 * Something Homing does in a place for its owner's assistant, besides finding and reading: the
 * permissions it needs, which Homing checks against what the system granted before it asks the
 * system anything, and the work itself, whose input and answer are the action's own.
 */
export interface Action<Input = never, Output = unknown> {
  needs: string[];
  run(access: Access, input: Input): Promise<Output>;
}

/**
 * Filing or marking several emails of a mailbox at once, as its action `organize`, for a system
 * that changes many in one call, such as Gmail: in one use, as `thread`, `move` and `mark` would do
 * them one at a time, through the same checks, the emails named each once, as `to` and `thread`
 * say for mail.move, or `marks` for mail.mark. A mailbox without it is organized one email at a
 * time, with its thread found first.
 */
export interface Organize {
  emails: string[];
  to?: Destination;
  thread?: boolean;
  marks?: Marks;
}

/**
 * What came of one email `organize` named: with its thread, what `thread` would give of it; and of
 * each of the rest of its conversation taken along, then of itself, last, as `move` or `mark` gives
 * it. One found for two goes with the first, and one named goes as itself. Each is what the system
 * did, or the error it answered instead, or nothing, for one Homing didn't get to, since the use
 * had asked as much as it may.
 */
export interface Organized {
  thread?: Outcome;
  done: (Outcome | undefined)[];
}
export type Outcome = { done: unknown } | { failed: unknown };

/**
 * Sending what its owner approved (spec §6): an email Homing wrote as a draft, a change in a
 * calendar others get, such as an invitation or an answer, or a message in a chat, as its send
 * proposal holds it. What it needs, which Homing checks before it asks the system anything; whether
 * an account is a personal one; whether it can still go as it was shown; sending it, once; and, when
 * the system didn't answer, whether it went, by looking, never by sending again. Homing never learns
 * what a draft says once the person changed it in the system's own app: it reads the text only to
 * tell whether it changed, and keeps only a fingerprint.
 */
export interface Sends<Held = never> {
  needs: string[];
  /** How long, in milliseconds, what's proposed waits before it expires, for a kind that goes stale sooner than the 7 days any proposal waits, such as a message. */
  waits?: number;
  /** Whether an account of this directory is a personal one, which belongs to no organization, so everyone but the account itself is outside, and it has no colleagues' free and busy times or Teams links. */
  personal(tenant: string): boolean;
  /**
   * Why it can't go as it was shown any more, in plain words for its owner, such as that it was changed
   * meanwhile, or undefined when it can, asked as they approve it, after `taken` looked, just before
   * it's marked sending. Not for what waits as a draft, which `taken` looks at.
   */
  check?(access: Access, held: Held, assistant: string): Promise<string | undefined>;
  /**
   * Whether its owner took over what waits, by looking, never changing anything, in what the kind
   * says that means. For an email's draft: sent from the system's own app or on its way, changed
   * there, or moved out of where drafts wait; missing when the system doesn't have it just now, as
   * while it's being sent, or since it was deleted. For a message: its owner wrote where it goes
   * themselves since it was proposed, or the message it answers was changed or deleted. Undefined
   * while it still waits as Homing wrote it, or, for a kind that says it, what others added where it
   * goes since it was proposed, which ends nothing. Sending, as its owner presses Send, a kind may look
   * further, and say why it can't go when it still couldn't see all it must, so it waits only to be
   * declined.
   */
  taken?(access: Access, held: Held, sending?: boolean): Promise<Taken | 'missing' | { since: Since } | { cant: string } | undefined>;
  /**
   * For a kind whose owner can't change what waits in the system's own app, such as a message in a
   * chat, which has no drafts Homing can write: what waits with the text they set on Homing's card
   * instead, or why that text can't go, in plain words for them, by the same checks the assistant's
   * text passed. Asks the system nothing. A kind without it, such as an email, whose draft its owner
   * changes in the system's own app, goes only as it was shown.
   */
  revise?<H extends Held>(held: H, text: string): H | { refused: string };
  /** Sends it as it is, once, and resolves with what it sent or changed there, by its id, and a link to it in the system's own app, if there is one. */
  send(access: Access, held: Held): Promise<Sent>;
  /**
   * Whether it went, by looking: what it sent once it shows; while it shows it didn't, why it counts as
   * not sent if it still hasn't an hour after its owner approved it, or null when even then Homing
   * can't tell, as for a draft on its way in the Outbox; or undefined when Homing can't tell now, as
   * when it's gone. With when its owner approved it, which a look may start from.
   */
  went(access: Access, held: Held, approved: Date): Promise<Sent | { waiting: string | null } | undefined>;
  /** Why the system refused to send it, in plain words, or undefined when it didn't refuse, as when it didn't answer. */
  refusal(error: unknown): string | undefined;
  /**
   * For what waits as a draft, such as an email: once it won't be sent, moves the draft where its
   * owner can get it back, such as Deleted Items, if it's still a draft as Homing wrote it, waiting
   * where drafts wait, and says what it found.
   */
  discard?(access: Access, held: Held): Promise<Unsent>;
}

/**
 * What became of the draft of a send that won't go: moved where its owner can get it back, kept
 * as it is since it was changed in the system's own app, sent from there or on its way, or gone,
 * deleted or moved out of where drafts wait.
 */
export type Unsent = 'discarded' | 'kept' | 'sent' | 'gone';

/**
 * How its owner took over what waited, in what its kind says: for an email's draft, sent it, changed
 * it and kept it where drafts wait, or deleted or moved it out of there; for a message, wrote where it
 * goes themselves, or the message it answers was changed, or deleted.
 */
export type Taken = Exclude<Unsent, 'discarded'>;

/**
 * What others wrote where a message goes since it was proposed, as a look found it: how many, at
 * least, whether there were more than a look reads, and the newest, by who wrote it and when.
 */
export interface Since {
  count: number;
  more: boolean;
  latest: { by: Party | null; at: string };
}

/**
 * What Homing sent or changed in a place, by its id there, or null when the system gave one that isn't
 * one of its ids, which names nothing, and a link to it in the system's own app, if there is one.
 */
export interface Sent {
  id: string | null;
  link: string | null;
}

/**
 * How Homing words one thing that waits to be sent, such as an email or what goes from a calendar,
 * made for what its send proposal holds: what it is, where it waits, why it can't go, what became of
 * it once it ended and where to look when Homing can't tell. The code every send shares says only
 * these, so it names no system, and each kind says its own.
 */
export interface SendWords {
  /** What the card and the page show of it, besides how sending it ended, with what became of its draft, if it has one. */
  card(draft: Unsent | null): object;
  /** For its owner: why it can't be sent, when what it holds can't be checked any more, such as a draft proposed before Homing kept its fingerprint. */
  unchecked?: string;
  /** For its owner, of what waits as a draft: why it can't be sent while Homing can't find the draft in the system. Without it, Homing says so plainly. */
  missing?: string;
  /** For its owner: why pressing Send sends nothing once they took it over, by how, such as a draft they changed in the system's own app. Without it, Homing says so plainly. */
  taken?: Record<Taken, string>;
  /** For an assistant, in one line: what goes, from where, to the first so many it reaches. */
  said(recipientsAtMost?: number): string;
  /** For an assistant, while it waits: that nothing has been sent, and where it waits meanwhile. */
  waiting: string;
  /** For an assistant reading it while it waits, what it says that waits nowhere else, set apart as on its card, such as a message's text. */
  shows?: string;
  /** For an assistant, once it ended without going: that nothing was sent, and what became of its draft, if it has one. */
  unsent(draft: Unsent | null): string;
  /** For an assistant: how its owner took it over, after "Homing found on Dec 4, 2026 that", such as a draft they changed in the system's own app. Without it, Homing says so plainly. */
  takenOver?: Record<Taken, string>;
  /** For an assistant, while it waits: what others wrote where it goes since it was proposed, as a look found it, in a sentence. */
  since?(since: Since): string;
  /** For an assistant, once it went: what went, after "and", with a sentence naming it by its reference, which `named` gives for what it is. */
  went(named: (what: string) => string): string;
  /** For an assistant, once the system refused it: what's left of it, and what to do. */
  refused: string;
  /** For an assistant, when Homing can't tell whether it went: where the user looks. */
  lookIn: string;
  /** For an assistant, of what waits as a draft: why Homing hasn't moved the draft of one that ended, as it was too slow or by a problem in words. */
  undiscarded?: { slow(seconds: number): string; problem(problem: string): string };
}

/**
 * How Homing asks the person in the conversation to send something that waits, in its kind's words,
 * from what its card shows (spec §6): the question, and what goes, as its decision page says it.
 */
export interface SendAsked {
  question: string;
  details: string[];
}

/**
 * A kind of place listed in order, oldest first, for its owner's assistant to read through (spec
 * §8), or newest first, for a search by days or by where (§10). Homing keeps where reading began,
 * the place it reached and what is never read; the connector lists, and withholds what's never read
 * wherever it reads the place.
 */
export interface InOrder {
  /**
   * For a kind listed by where: the parts every place of the kind has, by the name where takes and how
   * Homing says it, such as a mailbox's inbox, the inbox, which a path may also start with. A kind
   * whose places have only parts of their own, by a path, such as a chat's channels, has it with none.
   */
  parts?: Record<string, string>;
  /**
   * For a kind listed only a part at a time, such as a chat, which has no order across its
   * conversations: never read in order or listed by days, and listed only with where, a name from
   * parts, each part as the system marks it now, such as a chat's direct messages with something
   * unread, from one moment until another by when each came.
   */
  partsOnly?: boolean;
  /**
   * The items that came from one moment until another, oldest first, without what's never read:
   * every one up to the whole second it says it got through, which is until when nothing more came
   * before it. It stops once it has more than most, or has asked the system as much as it may at once
   * or for as long as asking says, in milliseconds, so through may be sooner, though always after
   * from: when the second it begins at alone holds more than it ever asks for at once, it gives what
   * it found of that second, through it, partly, and when time or requests ran out there, it fails,
   * so the next tries again. Newest first, the same the other way: every one from the whole second
   * it got back to, which is from when nothing more came after it, until until. With where, a name
   * from parts or a path, only what's in that part itself, not in the parts within it, each with its
   * marks, and the part's own name in the system, such as a mailbox's word for its inbox; or, listing
   * nothing, that the part is missing, or that it's on the never-read list or inside a part that is,
   * whether or not it's there. A part the system is asked for one item at a time, such as a chat's
   * direct messages, says how many it asked about, where it couldn't ask about them all.
   */
  list(access: Access, window: { from: Date; until: Date; most: number; asking: number; newest?: boolean; where?: string }): Promise<{ listed: Listed[]; through: Date; partly?: boolean; where?: string; asked?: AskedAbout } | Nowhere>;
  /**
   * The items the system's own search finds for some words, as a list in order gives them, in any
   * order, without what's never read, so Homing can follow one subject forward, or, from one moment
   * until another, look for them then, or in one part, with where, as list takes it. Whether that's
   * all it found: capped when its search gives so many at most and gave that many, stopped when it had
   * asked the system as much as it may at once, or for as long as asking says. A kind without it is
   * still read in order.
   */
  search?(access: Access, words: string, options: { asking: number; from?: Date; until?: Date; where?: string }): Promise<{ listed: Listed[]; capped?: number; stopped?: boolean; where?: string } | Nowhere>;
  /**
   * Where each of these conversations stands now (`Standing`), by its id, for those it could tell
   * within the bounds of one use: a conversation it couldn't, such as one with an item it couldn't
   * place, is left out, and so are those it didn't get to.
   */
  standing?(access: Access, conversations: string[]): Promise<Map<string, Standing>>;
}

/** What a list by days gives of a kind whose items each have a moment, as `between` says. */
export interface Dated {
  found: Found[];
  through: Date;
  partly?: boolean;
  unordered?: boolean;
  empty?: boolean;
}

/**
 * Why a list by where lists nothing: the part isn't there, it's on the place's never-read list, the
 * system doesn't let Homing see it with what the account granted, which signing in again asks for,
 * such as a chat's saved messages on a connection made before Homing asked for them, or the system
 * doesn't give it to Homing at all, such as to that sort of token or in that workspace.
 */
export type Nowhere = { nowhere: 'missing' | 'never read' | 'not allowed' | 'not given' };

/**
 * One list of what waits for a place's owner, in one of the two shapes Homing already frames: the
 * entries of a list in order, newest first, or soonest due first for what its owner set a time to act
 * on, such as messages saved for later, or a calendar's events, in the order the section shows them,
 * such as those still to start before those already on. What it is, after how many, one and several,
 * in the connector's own words: "email in its inbox", "event left today", "invitation the user hasn't
 * answered". Whether there's more than it lists, which with nothing listed says Homing didn't get
 * through it this time, how many it asked about, where it couldn't ask about them all, and how
 * `search` lists them all: by the part of the place they're in, as `in` names it, or from now until a
 * moment. Each list gets its own hint, and lists by parts share one.
 */
export type Waits = {
  what: { one: string; many: string };
  more: boolean;
  rest: { in?: string; until?: Date };
  asked?: AskedAbout;
} & ({ listed: Listed[] } | { events: ShownEvent[] });

/**
 * Of a list the system is asked for one at a time, such as a chat's direct messages, each for its
 * own read state: how many the system told Homing about, of how many there are, in the connector's
 * own words, where it couldn't tell them all, as when Homing couldn't ask about them all in time, or
 * within what it may ask, or the system answered without saying. None means the system was asked and
 * said nothing of any, so Homing can't tell.
 */
export interface AskedAbout {
  some: number;
  of: number;
  items: string;
}

/**
 * An item as a list in order gives it: its envelope, with what it is for its owner, its first words,
 * and where it is there, such as an email's folder by name, or a channel's. Listed by where, how the
 * system itself marks it for its owner, such as unread, flagged or replied to, which Homing shows as
 * given and never reads anything into. A mark is one of the connector's own fixed words, never text
 * from the system. Where it is with people rather than in a place with a name, such as a chat's
 * group conversation, the connector's own fixed words for that and who it's with besides its owner.
 * For an entry that stands for a conversation, such as a chat's direct message with something
 * unread, how many of its messages the system marks unread, or null where it marks some without
 * saying how many, and, listed with words, who wrote its newest message; and for what its owner set a
 * time to act on, such as a message saved for later, when it's due, or null for no time. Where it is
 * with nobody but its owner, such as a chat's conversation with themselves, `among` has the fixed
 * words for that and nobody in it.
 */
export type Listed = Found & {
  where: string | null;
  marks?: string[];
  among?: { said: string; people: Party[] };
  unread?: number | null;
  newestFrom?: Party | null;
  due?: Date | null;
};

/**
 * Where a conversation stands for the place's owner now, from its newest items anywhere in the
 * place, drafts too, without what's never read: the newest that isn't a draft, which says whether
 * they sent it, and their newest draft in it, not sent. Either may be missing, not both.
 */
export interface Standing {
  newest?: Found;
  draft?: Found;
}

/**
 * What's never read in a place, whoever asks, until its owner takes it off: in a mailbox, senders by
 * an address or a domain, which covers its subdomains, and folders, with every folder in them, by
 * name, or, for one the system makes, by the system's own name for it; in a chat, conversations, by
 * the system's id, with the name Homing read when it was added. Each one the person or their
 * assistant added says who did, their assistant by name or null for the person, and when.
 */
export type NeverRead = (({ sender: string } | { folder: string } | { standard: string } | { conversation: string; name: string }) & { by?: string | null; at?: string })[];

/**
 * What a kind's never-read list takes: the sorts of entry, such as a mailbox's senders and folders, or
 * a chat's conversations, and the folders it starts with, which the system makes itself, by the
 * system's own name for each and how Homing names it, such as a mailbox's junkemail, Junk Email.
 */
export interface NeverReads {
  takes: ('sender' | 'folder' | 'conversation')[];
  standard?: Record<string, string>;
  /**
   * For a list that takes conversations: the conversation an item is in, by the item's id, or
   * undefined for an id that names none.
   */
  conversationOf?(item: string): string | undefined;
  /**
   * For a list that takes conversations: those the account is in, by name as Homing reads it, on one
   * line, for its owner to choose from, or only those whose name holds the words given, and whether
   * the system couldn't list them all; or, by its id, only that one, if the account reaches it; or a
   * channel by the system's own name for it, with any other that shows as the same name, and whether
   * the list was cut before it was looked through.
   */
  conversations?(access: Access, named?: { id: string } | { channel: string } | { matching: string }): Promise<{ conversations: { id: string; name: string }[]; cut?: boolean }>;
}

/** What Homing hands a connector for one use of a place. */
export interface Access {
  /** The place's resource, such as the account's id, and the connection it's used through, for what a connector remembers of the system for a while. */
  resource: string;
  connection: string;
  /**
   * The account's tenant, such as a Slack workspace, for what a connector keeps across everyone's
   * accounts there, such as how much of a limit the system sets for all of them it has used.
   */
  tenant?: string;
  /** A current token. Homing records the use before the first, and refreshes it when it needs to. */
  token(): Promise<string>;
  /** Homing's time limit, which the connector stops at, and how many milliseconds of it are left. */
  signal: AbortSignal;
  left(): number;
  /** What's never read in the place, for a kind that has the list, which the connector withholds wherever it reads it. */
  neverRead?: NeverRead;
  /**
   * What the system granted the account, for a kind that asks for something connecting asks for but
   * doesn't need, such as a chat's saved messages, which not every workspace has: without it, the
   * connector asks nothing of it.
   */
  scopes?: string[];
  /**
   * Records the item an action acted on there, once the system did it, and a link to it in the
   * system's own app, if there is one. One that acts on several, such as organizing many emails at
   * once, records each, every one after the first as a use of its own.
   */
  acted(item: string, link?: string | null): Promise<void>;
}

/** How Homing words a kind of place and what's in it, to people and assistants. */
export interface Words {
  /** The place, one and several: mailbox, mailboxes. */
  place: string;
  places: string;
  /** What's in it, one and several, and one with its article: email, emails, an email. */
  item: string;
  items: string;
  anItem: string;
  /** What names an item there: subject. A kind whose items have no title, such as a message, leaves it out. */
  title?: string;
  /** Who writes one: sender. */
  author?: string;
  /** How a list says who made one, before their name, where it isn't From: Organized by. */
  by?: string;
  /** What an item is read with, itself among them: thread. */
  related?: string;
  /** Who an item may name that `read` looks up and a search doesn't: who's mentioned. */
  mentions?: string;
  /**
   * Why an item may not be there any more, besides being gone: or it moved to an archive. Only an
   * item that can move has one, so only for one that has it does Homing say to search for it again.
   */
  lost?: string;
  /** For a kind whose places may hold more than Homing searches by words, why a place isn't searched, by what it holds too much of: it holds more text than Homing searches, 8 MB. */
  tooMuch?: Record<TooMuch, string>;
  /** What a source keeps of an item, as an assistant is told. A kind whose items Homing doesn't keep as sources leaves it out. */
  keeps?: string;
  /** For a kind listed by days, where words match in a list with words: text or sender. Unless it's said, an item's title or author. */
  matches?: string;
  /**
   * For a kind whose list by days gives another sort of item than search finds by words, such as a
   * repository's commits beside its files: how Homing words them, where in the place they're from,
   * such as on its default branch, and where words match in them.
   */
  between?: NonNullable<Envelope['words']> & Pick<Words, 'matches'> & { where?: string };
}

/** Someone in an outside system: their name, as they or the system chose it, and how the system knows them, such as an email address. */
export interface Party {
  name: string | null;
  address: string | null;
  /** An app, such as one posting in a chat, whose name says nothing of who wrote what it posted. */
  app?: boolean;
  /** Someone whose name Homing didn't look up this time, as when one use had asked the system as much as it may. */
  notLookedUp?: boolean;
  /** The account's own person, whom Homing calls the user wherever it frames what they wrote; a source still names them, since it outlives the conversation. */
  user?: boolean;
}

/** Who could see an item where it lives, as Homing read it: people, such as an email's To and Cc, or unknown. */
export type Audience = { people: Party[]; more: number } | 'unknown';

/** What Homing handles the same way for every system. Every part but the id may be unknown. */
export interface Envelope {
  /** Its id there, the one that best survives moves. */
  id: string;
  title: string | null;
  /** When it was made or last changed there. */
  at: Date | null;
  author: Party | null;
  audience: Audience;
  /** What it belongs with there, such as an email's conversation, by the system's id, where the kind has that. */
  conversation?: string | null;
  /**
   * What it is for the place's owner, where the system tells: sent by them, as the system keeps what
   * they sent, never by who it says it's from, which anyone can write, or their draft, not sent.
   */
  own?: 'sent' | 'draft';
  /** How Homing words it, for a kind with more than one sort of item, such as a folder beside files. */
  words?: Pick<Words, 'item' | 'items' | 'anItem' | 'title' | 'author' | 'by' | 'keeps'>;
}

/**
 * An item a search found, with its first words, as the system gives them, or a placeholder the
 * system left where one was deleted, such as a message a thread began with. For a kind whose items
 * are in several places within it, such as a chat's conversations, where it is: by its name there,
 * which is outside content, or in the kind's own words, such as a direct message. Found by words in
 * a long text, such as a file, the words around the match instead, and where in its text to read
 * from to see it. Listed by days, a few things it says, in fields as an item has them, such as the
 * files a commit touched.
 */
export type Found = Envelope & { preview?: string; deleted?: boolean; within?: { name: string } | { said: string }; snippet?: string; from?: number; fields?: Item['fields'] };

/** An item as Homing reads it. All of it is outside content, which Homing frames. */
export interface Item {
  envelope: Envelope;
  /**
   * What it says in fields, each a label and its value, such as From and To, or Status and Amount.
   * A label is the connector's own word, never the system's, since Homing shows it as its own; the
   * value is outside content, which Homing frames.
   */
  fields: [label: string, value: Value][];
  /**
   * What's so of it only as Homing read it this time, in fields as above, such as that its commit is
   * the newest on the default branch. Shown after its fields, and never kept by a source, where it
   * would go stale.
   */
  now?: [label: string, value: Value][];
  /**
   * Its text, for a kind with prose, such as an email's; null for one of fields only, or one whose text
   * Homing doesn't read, which `unread` says. A place in it counts characters of this text as the
   * connector gives it, in UTF-16 units, before line endings and hidden characters are cleaned for
   * showing, so a connector gives the same text on every read of the same item.
   */
  text: string | null;
  /**
   * What it's read with, oldest first: what it belongs with, by the envelope's conversation, itself
   * among them, such as its thread around it, or, for an item that belongs with none, those just
   * before it, as what it came after. Each may carry its words, so a thread reads in one answer.
   */
  related: Found[];
  /** The names of what's attached to it, for a kind whose `file` fetches one by name, such as an email's attachments. */
  files?: string[];
  /** Whether there's more of what it belongs with than Homing read, before what it read and after. Nothing goes on from those just before it. */
  moreRelated: { earlier: boolean; later: boolean };
  /** Where what it belongs with stands now, for a kind that tells, such as an email's conversation (`Standing`). */
  standing?: Standing;
  /**
   * What Homing says of it before anything from it, in Homing's own words: what it leaves out and why,
   * such as that it's private, so only when it is shows, or that what it says isn't its author's own.
   */
  withheld?: string;
  /**
   * Why Homing doesn't read its text, for an item that has text, such as a file over 1 MB, in Homing's
   * own words. Said before anything from it, and a source keeps nothing of it.
   */
  unread?: string;
  /**
   * Why a source keeps nothing of it, as all it says is withheld by the place's never-read list, such
   * as a message that only shares one from a conversation there, in Homing's own words. Citing it is
   * refused as never read, and `read` doesn't offer it.
   */
  onlyNeverRead?: string;
  /**
   * That it's the place's own guidance for assistants, such as a repository's AGENTS.md, which `read`
   * frames as the place's, never Homing's. Still outside content.
   */
  guidance?: boolean;
  /** How many names of people and places in it Homing didn't look up this time, which reading it again may find. */
  namesNotLookedUp?: number;
  /**
   * What a source keeps of it, with the words given, the kind's own way. By default, its fields, and
   * for an item with text, then the words given, found in it, with what's around them.
   */
  excerpt?(words?: string): string;
}

/**
 * A file attached to an item, as `file` gives it: its bytes, once it's a file no larger than asked
 * for, or else why not: how large it is, by the system's own count when that's well over, before it's
 * fetched, or else by its bytes; that it isn't a file but another item, or a link to a file kept
 * elsewhere; how many attached things have that name; or, when none has, the names of what is
 * attached, and, when Homing stopped before the end of the list, how many it looked at.
 */
export type Attached = { bytes: Uint8Array } | { larger: number } | { notFile: true } | { several: number } | { none: string[]; looked?: number };

/**
 * A field's value, by what it holds, so Homing frames each the right way. Of several texts, how many
 * more there are than it gives, or, over, more than that many, where the system didn't say how many.
 */
export type Value = { text: string | null } | { texts: string[]; more?: number; over?: boolean } | { party: Party | null } | { parties: Party[] } | { at: Date | null };

/** The connectors this Homing has, by id. */
export type Connectors = ReadonlyMap<string, Connector>;

/**
 * Homing's own reference words, email's before connectors had their own, and add, Connections' page
 * for adding one beside each connector's own addresses there, none of which a connector's id may be.
 */
const reserved = new Set(['space', 'page', 'item', 'source', 'proposal', 'task', 'connection', 'place', 'mail', 'add']);

/**
 * The connectors this Homing has: each system's module, set up from its settings, such as
 * MICROSOFT_CLIENT_ID or GOOGLE_CLIENT_ID, or there but not ready without them. GitHub is there only
 * once it's set up, so nothing about it shows on a Homing that isn't. Slack needs nothing, since each
 * person sets up its app, and is reached where the tests point it. Services, any system's own MCP
 * server, are there once Homing knows its own address, which every Homing does. Tests add stand-ins
 * of their own.
 */
export function connectorsFor(settings: { microsoft?: MicrosoftSettings; google?: GoogleSettings; slack?: string; github?: GitHubSettings; service?: ServiceSettings }, more: Connector[] = []): Connectors {
  const all = [
    microsoftConnector(settings.microsoft),
    googleConnector(settings.google),
    slackConnector(settings.slack),
    ...(settings.github ? [githubConnector(settings.github)] : []),
    ...(settings.service ? [serviceConnector(settings.service)] : []),
    ...more,
  ];
  for (const connector of all) {
    if (reserved.has(connector.id) || !/^[a-z][a-z0-9]{1,30}$/.test(connector.id) || all.filter((other) => other.id === connector.id).length > 1) {
      throw new Error(`A connector can't be called ${connector.id}.`);
    }
  }
  return new Map(all.map((connector) => [connector.id, connector]));
}
