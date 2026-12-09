// Messaging in general, for any connector with a chat (spec §7, §10): how
// Homing words a chat and the messages in it, and what it reads of a message
// as an item. What's a system's own, such as its markup and methods, stays in
// its connector, as Slack's does in slack.ts, and what's the same for every
// system, such as finding places and framing, is in places.ts and mcp.ts.

import type { Found, Item, Party, Words } from './connectors.ts';

/** How Homing words a chat and the messages in it. A message has no title, and Homing doesn't keep one as a source. */
export const chat: Words = {
  place: 'chat',
  places: 'chats',
  item: 'message',
  items: 'messages',
  anItem: 'a message',
  author: 'author',
  related: 'thread',
};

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
  /** When it was last edited, or null for one that wasn't. */
  edited: Date | null;
  /** The names of its files, which Homing never fetches. */
  files: string[];
  /** A placeholder the chat left where a message with replies was deleted. */
  deleted?: boolean;
}

/**
 * A message as a list of them gives it, such as its thread: who wrote it, when, and its words. A
 * placeholder says it was deleted. The system and someone Homing can't name are no one it names
 * there: reading the message says which.
 */
export function messageFound(message: Message): Found {
  const words = message.deleted || message.by === 'system' ? undefined : message.text;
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
 * the system wrote says so too.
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
    ...(message.deleted
      ? { withheld: 'The message was deleted, so only its thread is left.' }
      : by === 'system' && { withheld: 'The system wrote it itself, such as a line saying who joined, so it isn’t anyone’s message.' }),
  };
}

/** Where a message is, as a field: a channel by its name, or a conversation by the people in it. */
function whereField(where: Conversation): Item['fields'][number] {
  if (where.sort !== 'channel') return [`In a ${where.sort} with`, { parties: where.people }];
  return [`In the ${where.private ? 'private ' : ''}channel${where.shared ? ', shared with another organization' : ''}`, { text: where.name }];
}
