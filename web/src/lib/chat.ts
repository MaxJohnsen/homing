import type { Sending, SendWords } from './proposals.ts';

/** Someone in a chat, as the card names them: by name, or an app said to be one. */
export interface ChatPerson {
  name: string | null;
  address: string | null;
  app?: boolean;
}

/**
 * Where a message goes: a channel, by its name, private or not, and whether it's shared with another
 * organization; or a direct message or a group conversation, by the people in it besides you.
 */
export type ChatWhere = { sort: 'channel'; name: string | null; private: boolean; shared: boolean } | { sort: 'direct message' | 'group conversation'; people: ChatPerson[] };

/**
 * A message waiting for you to send it, as the decision page and the card show it: the chat it goes
 * from and that system's own app, by name, where it goes, about how many people are in it, or who, for
 * a message to someone by their name, the message it answers and where in that it goes, its text, and
 * how sending it ended.
 */
export interface MessageSendData extends Sending {
  what: 'message';
  app: string;
  where: ChatWhere;
  people: number | null;
  /** The message it answers, as Homing read it: who wrote it, when, whether it was edited, whether it's a reply in a thread, and its opening. */
  answers: { by: ChatPerson | null; at: string | null; edited: boolean; reply: boolean; text: string } | null;
  /** Where in the conversation it goes: in the thread under the message it answers, in that message's thread, or outside any thread. */
  goes: 'under it' | 'its thread' | 'conversation';
  /** For a message to someone by their name: who, their full name where it's another, their title, whether they're from another organization, and whether it starts your first conversation with them. */
  person: { name: string; full: string | null; title: string | null; external: boolean; starts: boolean } | null;
  text: string;
  /** Once you sent it: the text you set on the card or the page, when you changed it. */
  revised?: string;
  /** Once it ended because you wrote there yourself (sent), or the message it answers was changed (kept) or deleted (gone); null otherwise. */
  draft: 'sent' | 'kept' | 'gone' | null;
  /** While it waits: what others wrote there since it was proposed, as Homing last looked, how many, at least, and the newest, by who and when. */
  since?: { count: number; more: boolean; latest: { by: ChatPerson | null; at: string } };
}

/** Someone in a chat by name, an app said to be one, or someone. */
export const personOf = (someone: ChatPerson | null) => (someone?.app ? `${someone.name ?? 'an app'}, an app` : (someone?.name ?? 'someone'));

/** "Cara Lund and Ben Moe". */
const inList = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? 'nobody else'));

/** Where a message goes, in a few words: in acme-launch, or to Cara Lund. */
export function goesTo(where: ChatWhere): string {
  return where.sort === 'channel' ? `in ${where.name ?? 'a channel without a name'}` : `to ${inList(where.people.map(personOf))}`;
}

/** Where a message went, once sent: "to acme-launch, in Cara Lund’s thread". */
function sentTo(send: MessageSendData): string {
  const to = send.where.sort === 'channel' ? `to ${send.where.name ?? 'a channel without a name'}` : `to your ${send.where.sort} with ${inList(send.where.people.map(personOf))}`;
  if (send.goes === 'conversation') return to;
  const who = send.answers?.by ? personOf(send.answers.by) : 'someone';
  return send.goes === 'under it' ? `${to}, in ${who}’s thread` : `${to}, in the thread of ${who}’s message`;
}

/** How the card and the page word a message waiting for you to send it. Nothing of it is in the chat before. */
export const messageSends: SendWords<MessageSendData> = {
  sorts: { message: 'a message' },
  left: (send) => `It isn’t in ${send.app}.`,
  // Ended by itself while it waited, as Homing found: it would no longer answer what it did.
  takenOver: (send) => ({
    status: 'Ended',
    heading: 'Ended',
    detail: send.draft === 'sent' ? 'You wrote there yourself, so Homing won’t send it.' : 'The message it answers was changed or deleted, so Homing won’t send it.',
  }),
  went: (send) => `Sent ${sentTo(send)}.`,
  notSent: () => 'it wasn’t posted',
  lookIn: (send) => `${send.where.sort === 'channel' ? (send.where.name ?? 'the channel') : `your ${send.where.sort} with ${inList(send.where.people.map(personOf))}`} in ${send.app}`,
  instead: (_send, assistant) => `Ask ${assistant} again`,
};

/** When a message that waits expires, in your own time zone: "today at 2:10 PM", "tomorrow at 2:10 PM" or "on Dec 4 at 2:10 PM". */
export function expiresSaid(at: Date): string {
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(at);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (at.toDateString() === new Date().toDateString()) return `today at ${time}`;
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `on ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(at)} at ${time}`;
}

/** What others wrote where a message goes since it was proposed, in your own time zone: "2 new messages there since", "Ben Moe", "at 2:32 PM" or "on Dec 4 at 2:32 PM". */
export function sinceSaid(since: NonNullable<MessageSendData['since']>): { many: string; latest: string; at: string } {
  const many = `${since.more ? 'More than ' : ''}${since.count.toLocaleString('en-US')} new ${since.count === 1 && !since.more ? 'message' : 'messages'} there since`;
  // Within the day a message waits: the time alone today, and with its day before.
  const latest = new Date(since.latest.at);
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(latest);
  const at = latest.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(latest)} at ${time}`;
  return { many, latest: personOf(since.latest.by), at };
}
