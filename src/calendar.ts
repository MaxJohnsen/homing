// A calendar in general, for any connector with one (spec §7, §10): how
// Homing words a calendar, what it reads of an event as an item, who could see
// it, what it withholds and what a source keeps of one. What's Microsoft's own,
// such as Graph, stays in microsoft.ts, and how an agenda reads to an
// assistant is in mcp.ts.

import type { Audience, Envelope, Found, Item, NeverRead, Party, Words } from './connectors.ts';
import { neverReadSender } from './mail.ts';
import { oneLine, quoted, SourceRefused, when } from './places.ts';

/** How Homing words a calendar and the events in it. */
export const calendar: Words = {
  place: 'calendar',
  places: 'calendars',
  item: 'event',
  items: 'events',
  anItem: 'an event',
  title: 'subject',
  author: 'organizer',
  by: 'Organized by',
  keeps: 'its subject, when it is, where and its organizer, and the words you quote from its text; of one it withholds, only when it is',
};

/** How someone answered an invitation, or that they organize it. */
export type Answer = 'organizer' | 'accepted' | 'tentative' | 'declined' | 'none';

/** An event as its calendar gives it, each occurrence of a series on its own. */
export interface CalendarEvent {
  id: string;
  subject: string | null;
  /** When it starts and ends. For an all-day event, the start of its first day and of the day after its last, in UTC. */
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  /** Its own time zone, as the system names it, such as W. Europe Standard Time. */
  zone: string | null;
  where: string | null;
  organizer: Party | null;
  attendees: (Party & { answer: Answer })[];
  /** The account's own answer, or that it organizes it. */
  answer: Answer;
  /** Its online meeting's link, and whether it's a Teams meeting. */
  join: { link: string; teams: boolean } | null;
  /** Its text, never its HTML, where it was read with it. */
  text: string | null;
  /** Its first words, as the calendar gives them. */
  preview: string;
  /** Whether its owner marked it private. */
  private: boolean;
}

/**
 * An event as Homing shows it: whole, or private, or only busy. One it withholds keeps nothing but
 * its id and when it is.
 */
export type ShownEvent = CalendarEvent & { shown: 'whole' | 'private' | 'busy' };

/**
 * The one place an event is withheld, for every connector with a calendar: one organized by or with
 * a sender on the never-read list shows only as busy, from when to when, and a private one only that
 * it's private, and when. Only who's on it and whether it's private decide, never what it says.
 */
export function shownOf(event: CalendarEvent, never: NeverRead): ShownEvent {
  const busy = neverReadSender([event.organizer, ...event.attendees].filter((party) => party !== null), never);
  if (!busy && !event.private) return { ...event, shown: 'whole' };
  const { id, start, end, allDay, zone } = event;
  return { id, start, end, allDay, zone, subject: null, where: null, organizer: null, attendees: [], answer: 'none', join: null, text: null, preview: '', private: !busy, shown: busy ? 'busy' : 'private' };
}

/** From one moment until another, such as the days of an agenda. */
export interface Window {
  from: Date;
  until: Date;
}

/** A calendar's events from one moment until another, in order, and whether there are more than Homing read at once. */
export interface Agenda {
  events: ShownEvent[];
  more: boolean;
}

/** How many of an event's attendees its audience keeps. */
const audienceKept = 100;

function envelopeOf(event: ShownEvent): Envelope {
  // Who could see it are those invited, as an email's are its To and Cc.
  const audience: Audience = event.attendees.length
    ? { people: event.attendees.slice(0, audienceKept).map(({ name, address }) => ({ name, address })), more: Math.max(0, event.attendees.length - audienceKept) }
    : 'unknown';
  return { id: event.id, title: event.subject, at: event.start, author: event.organizer, audience, conversation: null };
}

/** An event a search found, with its first words. */
export function eventFound(event: ShownEvent): Found {
  return { ...envelopeOf(event), preview: event.preview };
}

/** The days an all-day event takes, as YYYY-MM-DD: "2026-12-08", or "2026-12-08 to 2026-12-10". */
export function daysOf(event: Pick<CalendarEvent, 'start' | 'end'>): string {
  if (!event.start) return 'unknown';
  const first = event.start.toISOString().slice(0, 10);
  const last = event.end && event.end > event.start ? new Date(event.end.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10) : first;
  return last > first ? `${first} to ${last}` : first;
}

/** What Homing says of an event whose time it couldn't read, as when the calendar gave it in another zone. */
export const unknownTime = "at a time Homing couldn't read";

/**
 * When an event is, as Homing says it: in UTC to the minute, with its own time zone, or all day:
 * "2026-12-08 08:00 to 09:00 UTC (its own time zone: W. Europe Standard Time)", "all day on 2026-12-08".
 */
export function whenOf(event: Pick<CalendarEvent, 'start' | 'end' | 'allDay' | 'zone'>): string {
  if (!event.start) return unknownTime;
  if (event.allDay) return `all day ${daysOf(event).includes(' to ') ? 'from' : 'on'} ${daysOf(event)}`;
  const start = when(event.start).replace(' UTC', '');
  const end = event.end ? when(event.end).replace(' UTC', '') : undefined;
  const to = end === undefined ? '' : end.slice(0, 10) === start.slice(0, 10) ? ` to ${end.slice(11)}` : ` to ${end}`;
  // Its time zone is the calendar's word for it, quoted like everything else from the calendar.
  return `${start}${to} UTC${event.zone && !/^(UTC|Etc\/UTC|tzone:\/\/Microsoft\/Utc)$/i.test(event.zone) ? ` (its own time zone: ${quoted(event.zone, 60)})` : ''}`;
}

/** How the user's own answer reads: "accepted", "they organize it". */
export const answered: Record<Answer, string> = { organizer: 'they organize it', accepted: 'accepted', tentative: 'tentatively accepted', declined: 'declined', none: 'not answered' };

/** What Homing says it leaves out of an event it withholds. */
export const withheldSaid: Record<'private' | 'busy', string> = {
  private: 'The event is private, so Homing shows only that it is, and when.',
  busy: "It's organized by or with someone on the never-read list of the user's mailbox, so Homing shows only that the user is busy then.",
};

/**
 * An event as Homing reads it: when it is, where, who organizes it, who's invited with their
 * answers, the user's own, its online meeting's link and its text. Who could see it are those
 * invited. One it withholds shows only when it is, and says why.
 */
export function eventItem(event: ShownEvent): Item {
  const timing: Item['fields'] = event.allDay
    ? [['All day', { text: daysOf(event) }]]
    : [['Starts', { at: event.start }], ['Ends', { at: event.end }], ...(event.zone ? [['Its own time zone', { text: event.zone }] as Item['fields'][number]] : [])];
  if (event.shown !== 'whole') {
    return { envelope: envelopeOf(event), fields: timing, text: null, related: [], moreRelated: { earlier: false, later: false }, withheld: withheldSaid[event.shown], excerpt: () => eventExcerpt(event) };
  }
  const fields: Item['fields'] = [['Subject', { text: event.subject ?? '' }], ...timing];
  if (event.where) fields.push(['Where', { text: event.where }]);
  fields.push(['Organizer', { party: event.organizer }]);
  const answers: [Answer, string][] = [['accepted', 'Accepted'], ['tentative', 'Tentatively accepted'], ['declined', 'Declined'], ['none', 'Not answered']];
  for (const [answer, label] of answers) {
    const these = event.attendees.filter((attendee) => attendee.answer === answer).map(({ name, address }) => ({ name, address }));
    if (these.length) fields.push([label, { parties: these }]);
  }
  fields.push(["The user's answer", { text: answered[event.answer] }]);
  if (event.join) fields.push([event.join.teams ? 'Teams link' : 'Online meeting link', { text: event.join.link }]);
  return {
    envelope: envelopeOf(event),
    fields,
    text: event.text ?? '',
    related: [],
    moreRelated: { earlier: false, later: false },
    excerpt: (words) => eventExcerpt(event, words),
  };
}

/** The fewest and most characters an assistant may quote from an event for a source. */
const quoteLength = { least: 12, most: 600 };

/**
 * What a source keeps of an event Homing read: its subject, when it is, where and its organizer,
 * and the words given, found in its text. Of one it withholds, only when it is, and no words, since
 * Homing doesn't read the rest. So what's kept is what Homing read, never what an assistant said it says.
 */
export function eventExcerpt(event: ShownEvent, words?: string): string {
  const flat = (value: string) => oneLine(value.normalize('NFC'));
  if (event.shown !== 'whole') {
    if (words?.trim()) throw new SourceRefused(`Nothing was saved: ${withheldSaid[event.shown]} Leave out the excerpt to keep when it is.`);
    return [`When: ${whenOf(event)}`, event.shown === 'private' ? 'Private' : 'Busy'].join('\n');
  }
  const lines = [`Subject: ${oneLine(event.subject ?? '')}`, `When: ${whenOf(event)}`, ...(event.where ? [`Where: ${oneLine(event.where)}`] : []), `Organizer: ${partyLine(event.organizer)}`];
  if (!words?.trim()) return lines.join('\n');
  const wanted = flat(words);
  if (wanted.length < quoteLength.least || wanted.length > quoteLength.most) {
    throw new SourceRefused(`Nothing was saved: quote ${quoteLength.least} to ${quoteLength.most} characters of the event as its excerpt, the words the knowledge rests on.`);
  }
  if (!flat(event.text ?? '').includes(wanted)) {
    throw new SourceRefused('Nothing was saved: those words aren’t in the event’s text as Homing reads it. Quote them exactly as `read` shows them, or leave out the excerpt to keep when and where it is.');
  }
  return [...lines, '', wanted].join('\n');
}

/** "Ben Ek <ben@beta.test>", or whichever of the two there is. */
function partyLine(someone: Party | null): string {
  if (!someone) return 'unknown';
  const name = someone.name && oneLine(someone.name);
  const at = someone.address && oneLine(someone.address);
  return name && at && name !== at ? `${name} <${at}>` : (name || at || 'unknown');
}
