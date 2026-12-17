// Messaging in general, for any connector with a chat (spec §6, §7, §10): how
// Homing words a chat and the messages in it, what it reads of a message as an
// item, what a search found as a found line, what a source keeps of one, and a
// message the person approves: what it holds, which text Homing writes at all,
// where an answer goes, and how it reads to its owner and their assistant.
// What's a system's own, such as its markup and methods, stays in its
// connector, as Slack's does in slack.ts, and what's the same for every
// system, such as finding places and framing, is in places.ts and mcp.ts.

import type { Found, Item, NeverRead, Party, SendAsked, SendWords, Since, Unsent, Words } from './connectors.ts';
import { hides, inList, setApart } from './framing.ts';
import { around } from './knowledge.ts';
import { oneLine, quoted, SourceRefused } from './places.ts';
import { stamped, when } from './times.ts';

/** How Homing words a chat and the messages in it. A message has no title. */
export const chat: Words = {
  place: 'chat',
  places: 'chats',
  item: 'message',
  items: 'messages',
  anItem: 'a message',
  author: 'author',
  related: 'thread',
  mentions: "who's mentioned",
  keeps: 'who wrote it, when, where and the sentences with the words you quote, or its opening',
};

/**
 * The parts of a chat `search` with `in` lists, by the name `in` takes and how Homing says each: the
 * direct messages the chat marks something unread in, and the messages its owner saved for later. A
 * chat has no order across its conversations, so it's listed only by these.
 */
export const chatParts: Record<string, string> = { unread: 'the direct messages with something unread', saved: 'the messages saved for later' };

/** What waits in a chat, as each of its lists is said after how many, one and several. */
export const chatWaits = {
  unread: { one: 'direct message with something unread', many: 'direct messages with something unread' },
  saved: { one: 'message saved for later', many: 'messages saved for later' },
};

/**
 * How a list of what waits says a conversation with people rather than a channel, before who it's
 * with, and one with nobody but its owner, which names nobody: never the owner as who it's with.
 */
export const amongSaid = { 'direct message': 'a direct message with', 'group conversation': 'a group conversation with', own: "the user's direct message with themselves" } as const;

/** How Homing words the conversations it asks a chat about one at a time, each for what's unread in it, when it couldn't ask about them all. */
export const directsSaid = 'direct messages';

/** How a list of what waits marks a saved message whose time to act on it has passed. */
export const overdue = 'overdue';

/**
 * Whether a conversation is on a chat's never-read list, by the system's id. Its connector withholds
 * it wherever it reads the chat: a message there, its thread and those before it, what a message
 * elsewhere shares from it, and what a search finds there.
 */
export function neverReadConversation(conversation: string, never: NeverRead | undefined): boolean {
  return never?.some((entry) => 'conversation' in entry && entry.conversation === conversation) ?? false;
}

/**
 * Where a message is: a channel, by its name, private or not and whether it's shared with another
 * organization; or a direct message or a group conversation, by the people in it besides the chat's
 * owner.
 */
export type Conversation =
  | { sort: 'channel'; name: string | null; private: boolean; shared: boolean }
  | { sort: 'direct message' | 'group conversation'; people: Party[] };

/**
 * Who wrote a message: a person, perhaps one whose name Homing didn't look up this time; an app, by
 * the name it chose, which says nothing of who wrote it; the system itself, as for a line saying who
 * joined; or someone Homing can't name.
 */
export type Writer = { person: Party } | { app: string | null } | 'system' | null;

/** A message as its chat gives it, its text made readable, as its connector reads it. */
export interface Message {
  /** Its id there, the one its reference ends with. */
  id: string;
  /** What it belongs with there: its thread, by the system's id, or null for a message in none. */
  thread: string | null;
  at: Date | null;
  by: Writer;
  /** Its text, readable, with people and conversations by name; empty when it has none. */
  text: string;
  /** Its text is what it attaches, as it has none of its own, such as a message shared into the conversation without a comment. */
  attached?: boolean;
  /** When it was last edited, or null for one that wasn't. */
  edited: Date | null;
  /** The names of its files, which Homing never fetches. */
  files: string[];
  /** A placeholder the chat left where a message with replies was deleted. */
  deleted?: boolean;
  /** How many messages it shares from a conversation on the never-read list, which Homing leaves out. */
  leftOut?: number;
}

/**
 * A message as a list of them gives it, such as its thread: who wrote it, when, and its words. A
 * placeholder says it was deleted. The system and someone Homing can't name are no one it names
 * there: reading the message says which. A line the system wrote shows no words, and nor does a
 * message whose text may be someone else's, so they're never taken for its author's: reading it
 * says why.
 */
export function messageFound(message: Message): Found {
  const words = message.deleted || message.by === 'system' || othersWords(message) ? undefined : message.text;
  return {
    id: message.id,
    title: null,
    at: message.at,
    author: writerOf(message.by),
    audience: 'unknown',
    conversation: message.thread,
    ...(words !== undefined && { preview: words }),
    ...(message.deleted && { deleted: true }),
  };
}

/**
 * A message a search found, as far as the search's answer says, which is all Homing has of it, since
 * nothing more is asked: its id, its thread, when, who wrote it, where, and its words, readable. A
 * conversation is a channel by its name, or a direct message or a group conversation, or null when
 * the answer didn't say which.
 */
export interface Hit {
  id: string;
  thread: string | null;
  at: Date | null;
  by: { person: Party } | { app: string | null };
  where: { sort: 'channel'; name: string } | { sort: 'direct message' | 'group conversation' } | null;
  text: string;
}

/** A message a search found, as a search lists it: who wrote it, when, in which conversation, and its words. */
export function hitFound(hit: Hit): Found {
  const { where } = hit;
  return {
    id: hit.id,
    title: null,
    at: hit.at,
    author: writerOf(hit.by),
    audience: 'unknown',
    conversation: hit.thread,
    within: where?.sort === 'channel' ? { name: where.name } : { said: where ? `a ${where.sort}` : 'a conversation the search didn’t name' },
    ...(hit.text.trim() ? { preview: hit.text } : {}),
  };
}

/** Who wrote a message, a person or an app, or null for anyone else. */
function writerOf(by: Writer): Party | null {
  if (!by || by === 'system') return null;
  return 'person' in by ? by.person : { name: by.app, address: null, app: true };
}

/**
 * A message as Homing reads it: who wrote it, when, where, when it was edited, its files by name, its
 * text, and what it's read with, its thread or the messages just before it. Who could see it is
 * unknown to Homing. A placeholder for a deleted message says so, and shows only its thread; a line
 * the system wrote says so too, as does a message whose text may be someone else's words. A source
 * keeps nothing of any of them.
 */
export function messageItem(message: Message, where: Conversation, related: Message[], more: Item['moreRelated']): Item {
  const fields: Item['fields'] = [];
  const by = message.by;
  if (by !== 'system' && !(by === null && message.deleted)) fields.push(['From', { party: writerOf(by) }]);
  fields.push(['Date', { at: message.at }], whereField(where));
  if (message.edited) fields.push(['Edited', { at: message.edited }]);
  if (message.files.length) fields.push(['Files, by name only', { texts: message.files }]);
  return {
    envelope: { id: message.id, title: null, at: message.at, author: writerOf(by), audience: 'unknown', conversation: message.thread },
    fields,
    text: message.deleted ? null : message.text,
    related: related.map(messageFound),
    moreRelated: more,
    ...(withheldOf(message) && { withheld: withheldOf(message) }),
    ...(onlyNeverRead(message) && { onlyNeverRead: onlyNeverReadSaid }),
    excerpt: (words) => messageExcerpt(message, where, words),
  };
}

/**
 * What Homing says of a message before anything from it: that it was deleted, that the system wrote
 * it, or that its text is only what it attaches; and that it leaves out what it shares from a
 * conversation on the never-read list.
 */
function withheldOf(message: Message): string | undefined {
  const said = message.deleted
    ? 'The message was deleted, so only its thread is left.'
    : message.by === 'system'
      ? 'The system wrote it itself, such as a line saying who joined, so it isn’t anyone’s message.'
      : othersWords(message) ? 'The message has no text of its own, only what it attaches, such as another message shared into it: the text below is that, not what its author wrote.' : undefined;
  const left = message.leftOut ? `It shares ${message.leftOut === 1 ? 'a message' : `${message.leftOut} messages`} from a conversation on the user's never-read list, which Homing leaves out.` : undefined;
  return [said, left].filter(Boolean).join(' ') || undefined;
}

/**
 * Whether all a message says of its own is gone with what it shared from a conversation on the
 * never-read list: it has no text of its own, or only someone else's words, and something was left
 * out. A comment beside what was left out is its own.
 */
const onlyNeverRead = (message: Message) => Boolean(message.leftOut) && (!message.text.trim() || othersWords(message));
const onlyNeverReadSaid = 'the message has no text of its own, only what it shares from a conversation on the user’s never-read list, which Homing leaves out.';

/**
 * Whether a message's text may be someone else's words: what it attaches, as it has none of its own,
 * from anyone but an app, whose attachments are its own.
 */
function othersWords(message: Message): boolean {
  return message.attached === true && !(typeof message.by === 'object' && message.by !== null && 'app' in message.by);
}

/** Where a message is, as a field: a channel by its name, or a conversation by the people in it. */
function whereField(where: Conversation): Item['fields'][number] {
  if (where.sort !== 'channel') return [`In a ${where.sort} with`, { parties: where.people }];
  return [`In the ${where.private ? 'private ' : ''}channel${where.shared ? ', shared with another organization' : ''}`, { text: where.name }];
}

/** The fewest and most characters an assistant may quote from a message for a source, and what a source keeps of one when no words are given: its opening. */
const quoteLength = { least: 12, most: 600 };
const openingLength = 500;
/** How many of the people in a conversation a source names. */
const peopleKept = 20;

/**
 * What a source keeps of a message Homing read: who wrote it, when, when it was edited if it was by
 * then, where it is, by the conversation's name and what sort it is, and the words given with what's
 * around them in their paragraph, or else its opening. The words are looked for in its text as
 * Homing shows it, its markup made readable. Every name is quoted on one line, without characters
 * that hide or turn text around, as `read` shows it, and nothing else of the message is kept: not
 * its files, its thread or what came before it. A placeholder for a deleted message, a line the
 * system wrote, and a message whose text is only what it attaches, from anyone but an app, keep
 * nothing; nor does one with no text of its own beside what it shares from a conversation on the
 * never-read list, which is refused as never read. So what's kept is what Homing read, never what an
 * assistant said it says.
 */
export function messageExcerpt(message: Message, where: Conversation, words?: string): string {
  if (onlyNeverRead(message)) throw new SourceRefused(`Nothing was saved: ${onlyNeverReadSaid}`, 'never read');
  if (message.deleted) throw new SourceRefused('Nothing was saved: the message was deleted, and only its thread is left. Cite one of its replies instead, or save what the user wants kept without it.', 'not found');
  if (message.by === 'system') throw new SourceRefused('Nothing was saved: the system wrote that line itself, such as one saying who joined, so it isn’t anyone’s message to cite.');
  if (othersWords(message)) throw new SourceRefused('Nothing was saved: the message has no text of its own, only what it attaches, such as another message shared into it. Cite the original instead, where Homing can read it.');
  const text = paragraphs(message.text);
  let kept: string;
  if (words?.trim()) {
    const wanted = flat(words);
    if (wanted.length < quoteLength.least || wanted.length > quoteLength.most) {
      throw new SourceRefused(`Nothing was saved: quote ${quoteLength.least} to ${quoteLength.most} characters of the message as its excerpt, the words the knowledge rests on, or leave it out to keep the message's opening.`);
    }
    const found = around(text, wanted);
    if (!found) throw new SourceRefused('Nothing was saved: those words aren’t in the message as Homing reads it. Quote them exactly as `read` shows them, or leave out the excerpt to keep its opening.');
    kept = found;
  } else {
    const opening = text.join(' ');
    const cut = opening.lastIndexOf(' ', openingLength);
    kept = opening.length > openingLength ? `${opening.slice(0, cut > 0 ? cut : openingLength)}…` : opening;
  }
  const [label, value] = whereField(where);
  const named = 'parties' in value
    ? value.parties.slice(0, peopleKept).map(nameOf).join(', ') + (value.parties.length > peopleKept ? `, and ${value.parties.length - peopleKept} more` : '')
    : 'text' in value && value.text !== null ? quoted(value.text) : 'unknown';
  return [
    `From: ${nameOf(writerOf(message.by))}`,
    `Date: ${message.at ? stamped(message.at) : 'unknown'}`,
    ...(message.edited ? [`Edited: ${stamped(message.edited)}`] : []),
    `${label}: ${named}`,
    '',
    kept || '(no text)',
  ].join('\n');
}

/** Someone in a chat as a source names them: by their name, quoted, an app said to be one, or someone unknown. */
function nameOf(someone: Party | null): string {
  const name = someone?.name && oneLine(someone.name) ? quoted(someone.name) : '';
  if (someone?.app) return name ? `${name}, an app` : 'an app';
  return name || 'someone unknown';
}

/** A message's text as paragraphs, one line each: a blank line ends a paragraph. */
function paragraphs(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(flat).filter(Boolean);
}

/** Text as compared and kept: in one form of Unicode, without characters that hide or turn text around, with single spaces. */
const flat = (value: string) => oneLine(value.normalize('NFC'));

/**
 * A message an assistant writes in the person's chat, as a send proposal holds it (spec §6): the chat
 * it goes from, by its address, and the system's own app, by its name, where the person finds it;
 * where it goes, by the system's ids for the conversation and for the thread it goes in, if any, and
 * as Homing words the conversation, with how many people are in it, where the system said; for a
 * message to someone by their name, who, and the conversation is null while they have none yet; for
 * one in a direct message otherwise, the system's id for the other person there; the message it
 * answers, as Homing read it, if it answers one; its text, exactly as it goes; what
 * sending it checks it against; when it was proposed; and the newest message where it goes then, by
 * the system's id, which tells what came there since, by the system's own clock: none in a direct
 * message there was none of yet, where everything came since. A message proposed before Homing kept
 * that has none either, and can't be checked.
 */
export interface OutgoingMessage {
  from: string;
  app: string;
  conversation: string | null;
  thread: string | null;
  where: Conversation;
  people: number | null;
  person?: Addressee;
  other?: string;
  answers: Answered | null;
  text: string;
  shown: string;
  at: string;
  newest?: string;
}

/**
 * Someone a message goes to by their name, in a direct message, as Homing found them when it was
 * proposed: by the system's id, the name the chat shows, their full name where it's another, their
 * title, whether they're from another organization, and whether the person had no conversation with
 * them yet, so sending it starts one. Homing opens the conversation only as it's sent, and the system
 * gives the one there is, if any.
 */
export interface Addressee {
  id: string;
  name: string;
  full: string | null;
  title: string | null;
  external: boolean;
  starts: boolean;
}

/**
 * The message another answers, as Homing read it when it was proposed: who wrote it, when, whether
 * it was edited, whether it's a reply in a thread rather than a message that began one or is in
 * none, and its opening, on one line; and, kept since Homing looks whether it changed, its id in the
 * system and a fingerprint of what it says there, which tells whether it was changed since.
 */
export interface Answered {
  by: Party | null;
  at: string | null;
  edited: boolean;
  reply: boolean;
  text: string;
  id?: string;
  fingerprint?: string;
}

/** What asking a chat for a message to send gave: the message as it would go, or why it can't, and which refusal that is. */
export type MessageAsked = { message: Omit<OutgoingMessage, 'shown' | 'at'> } | { refused: string; refusal: 'bad input' | 'too much' | 'not found' };

/** How long a message waits before it expires: a chat moves on within a day. */
export const messageWaits = 24 * 60 * 60_000;

/** The most characters a message's text may have as it's sent, the chat's own escaping included: a longer one may go as several messages. */
export const messageLength = 4_000;

/**
 * Why Homing doesn't write a message's text at all, for the assistant, or undefined when it does: it's
 * empty or only whitespace; it has characters that hide or turn text around, so the person would
 * approve what they can't see; or, as sent, the chat's own escaping included, it's longer than one
 * message.
 */
export function messageRefused(text: string, sent: string): { refused: string; refusal: 'bad input' | 'too much' } | undefined {
  if (!text.trim()) return { refused: 'That text is empty, or only spaces, so there is nothing to send. Nothing waits.', refusal: 'bad input' };
  if (hides(text)) {
    return { refused: 'That text has characters that hide or turn text around, which would send something other than what the user sees. Write it again without them. Nothing waits.', refusal: 'bad input' };
  }
  if (sent.length > messageLength) {
    return {
      refused: `That text is longer than one message: at most ${messageLength.toLocaleString('en-US')} characters as the chat counts them, where &, < and > count as several. Make it shorter, or write it as two messages. Nothing waits.`,
      refusal: 'too much',
    };
  }
  return undefined;
}

/**
 * Why the text the person set on a message's card doesn't go, in words for them, by the same checks
 * as the assistant's (messageRefused), or undefined when it does. Nothing is sent.
 */
export function messageRevised(text: string, sent: string): string | undefined {
  if (!text.trim()) return 'There’s nothing to send: the text is empty. Nothing was sent.';
  if (hides(text)) return 'The text has characters that hide or turn text around, so it could say something other than what you see. Type it again without them. Nothing was sent.';
  if (sent.length > messageLength) return `The text is longer than one message: at most ${messageLength.toLocaleString('en-US')} characters, where &, < and > count as several. Make it shorter. Nothing was sent.`;
  return undefined;
}

/**
 * Where a message goes, as two messages for the same place share it (spec §6): its thread, or the
 * conversation outside threads, and for one in a direct message outside threads, the other person
 * there, whether it goes to them by their name, before or after they had a conversation, or answers
 * them there. A new one for any of these replaces one that waits there.
 */
export function placesOf(message: OutgoingMessage): string[] {
  const where = message.conversation === null ? [] : [message.thread === null ? message.conversation : `${message.conversation}/${message.thread}`];
  const other = message.thread === null ? (message.person?.id ?? message.other) : undefined;
  return other ? [...where, `@${other}`] : where;
}

/**
 * Where an answer to a message goes (spec §6): in a channel, in the message's thread, which the answer
 * begins if it's in none; in a direct message or a group conversation, in the conversation itself,
 * unless the message is in a thread there. The thread by the id of the message that began it, as
 * messages give it, or null for the conversation itself.
 */
export function answerLands(where: Conversation, message: Pick<Message, 'id' | 'thread'>): string | null {
  return message.thread ?? (where.sort === 'channel' ? message.id : null);
}

/** How many characters of the message it answers a proposal keeps, as its opening. */
const answeredLength = 160;

/** The opening of a message's text, on one line, cut at a word and saying so, as a proposal keeps the message it answers. */
export function openingOf(text: string): string {
  const line = oneLine(text);
  if (line.length <= answeredLength) return line;
  const cut = line.lastIndexOf(' ', answeredLength);
  return `${line.slice(0, cut > 0 ? cut : answeredLength)} …`;
}

/** A message that waits to be sent, as what waits for the user names it. */
export const messageSorts = { message: 'a message' };

/** Where a message goes, for an assistant: in the channel "acme-launch", in a direct message with "Cara Lund". */
function whereSaid(where: Conversation): string {
  if (where.sort === 'channel') return `in the ${where.private ? 'private ' : ''}channel ${where.name === null ? 'without a name' : quoted(where.name)}`;
  return `in a ${where.sort} with ${inList(where.people.map(nameOf)) || 'nobody else'}`;
}

/** Someone a message goes to by their name, for an assistant: "Ben" (full name "Ben Moe", title "Designer"), of another organization. */
export function addresseeSaid(person: Pick<Addressee, 'name' | 'full' | 'title' | 'external'>): string {
  const more = [person.full && `full name ${quoted(person.full)}`, person.title && `title ${quoted(person.title)}`].filter(Boolean);
  return `${quoted(person.name)}${more.length ? ` (${more.join(', ')})` : ''}${person.external ? ', of another organization' : ''}`;
}

/**
 * Where a message waiting to be sent goes, for an assistant: to someone by their name, in a new
 * direct message or the one they have; or the conversation, and the thread under the message it
 * answers, or in that message's thread, or outside any thread, with when that message was written,
 * in the answer's time zone.
 */
export function messageGoes(message: OutgoingMessage): string {
  const { answers, person } = message;
  if (person) return `to ${addresseeSaid(person)}, ${person.starts ? 'in a new direct message, which sending it starts' : 'in the direct message the user has with them'}`;
  const of = answers && `${nameOf(answers.by)}'s message${answers.at ? ` of ${when(new Date(answers.at))}` : ''}`;
  const thread = !answers ? ', outside any thread' : message.thread === null ? `, in answer to ${of}, outside any thread` : answers.reply ? `, in the thread of ${of}` : `, in the thread under ${of}`;
  return `${whereSaid(message.where)}${thread}`;
}

/**
 * How Homing words a message that waits to be sent (spec §6), in words for a chat in general, with
 * the system's own app by name where the person finds it. The card and the page show the chat it goes
 * from, where it goes, by name, what sort of conversation that is, about how many people are in it
 * and whether some are from another organization, the message it answers and where in it it goes, and
 * its text.
 */
export function messageWords(message: OutgoingMessage): SendWords {
  // Ended because the message it answers changed or went: either way, it no longer answers what it did.
  const answered = 'The message it answers was changed or deleted, so Homing won’t send it.';
  const answeredOver = "the message it answers was changed or deleted since it was proposed, so it ended, and Homing sent nothing. Don't write it again unless the user asks.";
  return {
    card: (draft) => messageCard(message, draft),
    // Proposed before Homing kept the newest message where it goes, there's nothing to tell what came since by, but in a direct message there was none of.
    unchecked: message.newest || message.conversation === null ? undefined : 'Homing can’t check this message any more, so it won’t send it. Ask your assistant to write it again.',
    taken: { sent: 'You wrote there yourself, so Homing won’t send it.', kept: answered, gone: answered },
    takenOver: {
      sent: "the user wrote there themselves since it was proposed, so it ended, and Homing sent nothing. Don't write it again unless the user asks.",
      kept: answeredOver,
      gone: answeredOver,
    },
    since: (since) => `${messageSince(since)}.`,
    said: () => `Send a message as the user in their chat ${oneLine(message.from)}, ${messageGoes(message)}`,
    waiting: 'Nothing has been posted.',
    // A chat keeps no draft of it, so a later conversation learns what waits only from here.
    shows: setApart('Its text', message.text),
    unsent: () => 'Nothing was posted.',
    went: (named) => `it was posted, once.${named('message')}`,
    refused: "Nothing was posted. Tell the user; don't write it again unless they ask.",
    lookIn: `${message.where.sort === 'channel' ? 'the channel' : `their ${message.where.sort}`} ${placeSaid(message.where)} in ${message.app}`,
  };
}

/** A conversation by its name, quoted, or by the people in it besides the chat's owner. */
const placeSaid = (where: Conversation) =>
  where.sort === 'channel' ? (where.name === null ? 'without a name' : quoted(where.name)) : `with ${inList(where.people.map(nameOf)) || 'nobody else'}`;

/**
 * What others wrote where a message goes since it was proposed, for an assistant, as a look found it:
 * "2 new messages there since, the latest from "Ben Moe" at 2026-12-04 14:32". It ends nothing.
 */
export function messageSince({ count, more, latest }: Since): string {
  const many = `${more ? 'More than ' : ''}${count.toLocaleString('en-US')} new ${count === 1 && !more ? 'message' : 'messages'} there since`;
  return `${many}, the latest from ${nameOf(latest.by)} at ${when(new Date(latest.at))}`;
}

/** A message that waits to be sent as its card and page show it: where it goes, what it answers and where in that, and its text, and once its owner took it over, how. */
function messageCard(message: OutgoingMessage, draft: Unsent | null) {
  return {
    what: 'message' as const,
    draft,
    from: message.from,
    personal: false,
    link: null,
    app: message.app,
    where: message.where,
    people: message.people,
    // What it's checked against stays with the proposal.
    answers: message.answers && { by: message.answers.by, at: message.answers.at, edited: message.answers.edited, reply: message.answers.reply, text: message.answers.text },
    goes: (message.thread === null ? 'conversation' : message.answers?.reply ? 'its thread' : 'under it') as 'conversation' | 'its thread' | 'under it',
    person: message.person ? { name: message.person.name, full: message.person.full, title: message.person.title, external: message.person.external, starts: message.person.starts } : null,
    text: message.text,
  };
}

/** A message that waits to be sent, as its card shows it. */
export type MessageCard = ReturnType<typeof messageCard>;

/**
 * How Homing asks the person in the conversation to send a message that waits (spec §6), from what
 * its card shows, as its decision page says it: who wrote it as what, where it goes, about how many
 * are in it, the message it answers, when in their own time zone, and where in it it goes, and its text.
 */
export function messageAsked(send: MessageCard, assistant: string, zone: string): SendAsked {
  const answered = send.answers;
  return {
    question: `Send this message as you in ${send.from}?`,
    details: [
      `${assistant} wrote it for you as ${answered ? 'a reply' : 'a new message'}.`,
      `To: ${toAsked(send)}`,
      // To someone by their name, the conversation is theirs, outside any thread.
      ...(answered ? [`In answer to: ${answeredAsked(answered, zone)} ${goesAsked(send)}`] : send.person ? [] : [goesAsked(send)]),
      setApart('Its text', send.text),
      `It isn’t in ${send.app} until you send it.`,
    ],
  };
}

/**
 * Where a message goes, as the question says it: "“acme-launch”, a private channel. About 40 people
 * are in it, some from another organization."; or to someone by their name, with their full name
 * where it's another, their title and where they are: "Ben (Ben Moe), Designer, in acme.slack.com.
 * You have no conversation with Ben yet: this starts one."
 */
function toAsked(send: MessageCard): string {
  const { where, person } = send;
  if (person) {
    const who = `${person.name}${person.full ? ` (${person.full})` : ''}${person.title ? `, ${person.title}` : ''}${person.external ? ', from another organization' : `, in ${send.from}`}`;
    return person.starts ? `${who}. You have no conversation with ${person.name} yet: this starts one.` : `your direct message with ${who}.`;
  }
  if (where.sort !== 'channel') return `your ${where.sort} with ${inList(where.people.map(personAsked)) || 'nobody else'}.`;
  const name = where.name === null ? 'A channel without a name' : `“${where.name}”, a ${where.private ? 'private ' : ''}channel`;
  return `${name}.${peopleIn(send.people, where.shared)}`;
}

/** How many are in a channel, about, and whether some are from another organization: " About 40 people are in it, some from another organization." */
export function peopleIn(people: number | null, shared: boolean): string {
  const others = shared ? ', some from another organization' : '';
  if (people === null) return shared ? ' Some people in it are from another organization.' : '';
  if (people <= 1) return ` Only you are in it${others}.`;
  return people <= 20 ? ` ${people} people are in it${others}.` : ` About ${(Math.round(people / 10) * 10).toLocaleString('en-US')} people are in it${others}.`;
}

/** Someone in a chat as the question names them: by name, an app said to be one, or someone. */
const personAsked = (someone: Party | null) => (someone?.app ? `${someone.name ?? 'an app'}, an app` : (someone?.name ?? 'someone'));

/** The message another answers, as the question says it: "Cara Lund, Dec 4, 2:02 PM, edited: “Review moved to 19 December. …”" */
function answeredAsked(answered: Answered, zone: string): string {
  const at = answered.at ? `, ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone }).format(new Date(answered.at))}` : '';
  return `${personAsked(answered.by)}${at}${answered.edited ? ', edited' : ''}: ${answered.text ? `“${answered.text}”` : 'without text'}.`;
}

/** Where in the conversation a message goes, as the question says it. */
function goesAsked(send: MessageCard): string {
  if (send.goes === 'under it') return 'It goes in the thread under it.';
  if (send.goes === 'its thread') return 'It goes in its thread.';
  return send.where.sort === 'channel' ? 'It goes in the channel, not in a thread.' : 'It goes in the conversation, not in a thread.';
}

/** Where a message goes, in a few words, as a list of what waits says it: in "acme-launch", or to "Cara Lund". */
export function goesTo(where: Conversation): string {
  return where.sort === 'channel' ? `in ${where.name === null ? 'a channel without a name' : quoted(where.name)}` : `to ${inList(where.people.map(nameOf)) || 'nobody else'}`;
}
