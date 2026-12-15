// Messaging in general, for any connector with a chat (spec §7, §10): how
// Homing words a chat and the messages in it, what it reads of a message as an
// item, and what a source keeps of one. What's a system's own, such as its
// markup and methods, stays in its connector, as Slack's does in slack.ts, and
// what's the same for every system, such as finding places and framing, is in
// places.ts and mcp.ts.

import type { Found, Item, NeverRead, Party, Words } from './connectors.ts';
import { around } from './knowledge.ts';
import { oneLine, quoted, SourceRefused } from './places.ts';
import { stamped } from './times.ts';

/** How Homing words a chat and the messages in it. A message has no title. */
export const chat: Words = {
  place: 'chat',
  places: 'chats',
  item: 'message',
  items: 'messages',
  anItem: 'a message',
  author: 'author',
  related: 'thread',
  keeps: 'who wrote it, when, where and the sentences with the words you quote, or its opening',
};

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
