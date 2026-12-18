// A calendar in general, for any connector with one (spec §7, §10): how
// Homing words a calendar, what it reads of an event as an item, who could see
// it, what it withholds and what a source keeps of one, and what Homing does in
// it for the person: what goes at once and what waits for them, since others
// get it, and how what waits reads to them and their assistant (spec §6).
// What's Microsoft's own, such as Graph, stays in microsoft.ts, and how an
// agenda reads to an assistant is in mcp.ts.

import { createHash } from 'node:crypto';
import type { Audience, Envelope, Found, Item, NeverRead, Party, SendAsked, SendWords, Waits, Words } from './connectors.ts';
import { inList, peopleLine, recipientLine, setApart } from './framing.ts';
import { neverReadSender, outside, outsideAsked, recipientAsked } from './mail.ts';
import { oneLine, quoted, SourceRefused } from './places.ts';
import { answerZone, isZone, offsetIn, stamped, wallTime, when } from './times.ts';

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

/** The days an all-day event takes: its first, YYYY-MM-DD, and how many. */
export interface Days {
  first: string;
  count: number;
}

/** An event as its calendar gives it, each occurrence of a series on its own. */
export interface CalendarEvent {
  id: string;
  subject: string | null;
  /** When it starts and ends. For an all-day event, the start of its first day and of the day after its last, in its own time zone. */
  start: Date | null;
  end: Date | null;
  allDay: boolean;
  /** For an all-day event, its days, as its own time zone has them. */
  days: Days | null;
  /** Its own time zone, as the system names it, such as W. Europe Standard Time, and by its IANA name, where Homing knows it. */
  zone: string | null;
  iana?: string | null;
  where: string | null;
  organizer: Party | null;
  /** Who's invited, with their answers, whether each is only optional, and the rooms booked for it, which are invited as resources. */
  attendees: (Party & { answer: Answer; optional?: boolean; room?: boolean })[];
  /** How the person shows meanwhile, where it was read. */
  showAs: ShowAs | null;
  /** The account's own answer, or that it organizes it. */
  answer: Answer;
  /** Its online meeting's link, and whether it's a Teams meeting, or a Meet one. */
  join: { link: string; teams: boolean; meet?: boolean } | null;
  /** Its text, never its HTML, where it was read with it. */
  text: string | null;
  /** Its first words, as the calendar gives them. */
  preview: string;
  /** Whether its owner marked it private. */
  private: boolean;
  /** Whether it's a whole series rather than one event or one occurrence of one. */
  series: boolean;
  /** For one occurrence of a series, the series, by its id, where the calendar says. */
  occurrenceOf: string | null;
  /** Whether its organizer cancelled it, while it's still in the calendar. */
  cancelled: boolean;
  /** Where it opens in the calendar's own app, if it says. */
  link: string | null;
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
  const { id, start, end, allDay, days, zone, iana, series, occurrenceOf, cancelled } = event;
  return { id, start, end, allDay, days, zone, iana, series, occurrenceOf, cancelled, subject: null, where: null, organizer: null, attendees: [], showAs: null, answer: 'none', join: null, text: null, preview: '', private: !busy, link: null, shown: busy ? 'busy' : 'private' };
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

/** How many days on from now what waits in a calendar looks for invitations. */
export const waitingDays = 14;

/**
 * What waits for a calendar's owner, from its agenda from now until 14 days on, the same for any
 * calendar, never judged, leaving out what its organizer cancelled: the events left today, on
 * between now and the end of the owner's day, all day ones by their own days, as Homing shows them,
 * so a private one only as private and one with someone never read only as busy, those still to
 * start first, soonest first, then those already on and all-day ones, so a long one never hides the
 * next meeting; and the invitations its owner hasn't answered, among those shown whole that someone
 * else organizes, so neither of those is ever one, and a series once, by its first occurrence. Each
 * at most most, saying whether there's more. When the agenda had more than Homing read, the
 * invitations reach as far as it read, and events left today may go on past it only when it read
 * nothing after today.
 */
export function waitsOf(agenda: Agenda, { now, today, dayEnds, most }: { now: Date; today: string; dayEnds: Date; most: number }): Waits[] {
  const timed = agenda.events.filter((event) => event.start !== null && !event.cancelled);
  const lastDay = (days: Days) => new Date(Date.parse(days.first) + (days.count - 1) * dayLength).toISOString().slice(0, 10);
  const on = timed.filter((event) =>
    event.allDay && event.days ? event.days.first <= today && lastDay(event.days) >= today : (event.end ?? event.start!) > now && event.start! < dayEnds,
  );
  const coming = (event: ShownEvent) => !event.allDay && event.start! >= now;
  const leftToday = [...on.filter(coming), ...on.filter((event) => !coming(event) && !event.allDay), ...on.filter((event) => event.allDay)];
  const series = new Set<string>();
  const unanswered = timed.filter((event) => {
    if (event.shown !== 'whole' || event.answer !== 'none' || !event.organizer) return false;
    if (!event.occurrenceOf) return true;
    if (series.has(event.occurrenceOf)) return false;
    series.add(event.occurrenceOf);
    return true;
  });
  const read = agenda.more ? timed.at(-1)?.start : undefined;
  const until = read ?? new Date(now.getTime() + waitingDays * dayLength);
  return [
    { what: { one: 'event left today', many: 'events left today' }, events: leftToday.slice(0, most), more: leftToday.length > most || (agenda.more && (!read || read < dayEnds)), rest: { until: dayEnds } },
    { what: { one: "invitation the user hasn't answered", many: "invitations the user hasn't answered" }, events: unanswered.slice(0, most), more: unanswered.length > most, rest: { until } },
  ];
}

/**
 * Whether an event, as Homing shows it, has every word in its subject, where it is, or the name or
 * address of its organizer or anyone invited, whatever their case. One Homing withholds shows none
 * of those, so it never matches: not even that it would is told.
 */
export function eventHas(event: ShownEvent, words: string): boolean {
  const flat = (value: string) => value.normalize('NFC').toLowerCase();
  const people = [event.organizer, ...event.attendees].flatMap((party) => (party ? [party.name, party.address] : []));
  const shown = flat([event.subject, event.where, ...people].filter((value) => value !== null).join('\n'));
  const each = flat(words).split(/\s+/).filter(Boolean);
  return event.shown === 'whole' && each.length > 0 && each.every((word) => shown.includes(word));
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

/** A day, in milliseconds. */
const dayLength = 24 * 60 * 60 * 1000;

/**
 * The days an all-day event takes, from when it starts and ends: by the dates in its own time zone,
 * given by its IANA name, or without one, by the nearest midnights in UTC, which holds for every zone
 * within twelve hours of it.
 */
export function daysIn(start: Date, end: Date | null, zone: string | null): Days {
  const date = (at: Date) => (zone ? wallTime(at, zone) : new Date(Math.round(at.getTime() / dayLength) * dayLength).toISOString()).slice(0, 10);
  const first = date(start);
  return { first, count: end ? Math.max(1, Math.round((Date.parse(date(end)) - Date.parse(first)) / dayLength)) : 1 };
}

/** The days an all-day event takes, as YYYY-MM-DD: "2026-12-08", or "2026-12-08 to 2026-12-10". */
export function daysOf(event: { start: Date | null; end: Date | null; days?: Days | null }): string {
  const days = event.days ?? (event.start ? daysIn(event.start, event.end, null) : null);
  if (!days) return 'unknown';
  const last = new Date(Date.parse(days.first) + (days.count - 1) * dayLength).toISOString().slice(0, 10);
  return days.count > 1 ? `${days.first} to ${last}` : days.first;
}

/** What Homing says of an event whose time it couldn't read, as when the calendar gave it in another zone. */
export const unknownTime = "at a time Homing couldn't read";

/** When an event is, and its own time zone, by the calendar's name for it and by its IANA name where Homing knows it. */
type Timed = Pick<CalendarEvent, 'start' | 'end' | 'allDay' | 'zone'> & { days?: Days | null; iana?: string | null };

/**
 * Whether an event's own time zone tells its times otherwise than the zone of the answer it's in,
 * at its start or end, or Homing can't tell which zone it is, so it's named beside them.
 */
export function ownZoneDiffers(event: Timed): boolean {
  if (!event.zone || !event.start) return false;
  const own = event.iana ?? (utcNamed(event.zone) ? 'UTC' : isZone(event.zone) ? event.zone : null);
  const { zone } = answerZone();
  return own === null || [event.start, event.end ?? event.start].some((at) => offsetIn(own, at) !== offsetIn(zone, at));
}

/** Whether a calendar's name for a time zone is UTC's. */
const utcNamed = (zone: string) => /^(UTC|Etc\/UTC|tzone:\/\/Microsoft\/Utc)$/i.test(zone);

/**
 * When an event is, as Homing says it: in the time zone of the answer it's in, to the minute, with
 * its own time zone only where that differs, or all day on its own days: "2026-12-08 09:00 to 10:00",
 * "2026-12-08 08:00 to 09:00 (its own time zone: "GMT Standard Time")", "all day on 2026-12-08".
 * Kept, in text kept beyond the answer, it's in UTC, named, with its own time zone unless that's
 * UTC, the same whoever keeps it (`stamped`): "2026-12-08 08:00 to 09:00 UTC (its own time zone: …)".
 */
export function whenOf(event: Timed, { kept = false } = {}): string {
  if (!event.start) return unknownTime;
  if (event.allDay) return `all day ${daysOf(event).includes(' to ') ? 'from' : 'on'} ${daysOf(event)}`;
  const moment = (at: Date) => (kept ? stamped(at).slice(0, -' UTC'.length) : when(at));
  const start = moment(event.start);
  const end = event.end ? moment(event.end) : undefined;
  const to = end === undefined ? '' : end.slice(0, 10) === start.slice(0, 10) ? ` to ${end.slice(11)}` : ` to ${end}`;
  const own = kept ? Boolean(event.zone) && !utcNamed(event.zone!) : ownZoneDiffers(event);
  // Its time zone is the calendar's word for it, quoted like everything else from the calendar.
  return `${start}${to}${kept ? ' UTC' : ''}${own ? ` (its own time zone: ${quoted(event.zone!, 60)})` : ''}`;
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
    : [['Starts', { at: event.start }], ['Ends', { at: event.end }], ...(ownZoneDiffers(event) ? [['Its own time zone', { text: event.zone }] as Item['fields'][number]] : [])];
  if (event.shown !== 'whole') {
    return { envelope: envelopeOf(event), fields: timing, text: null, related: [], moreRelated: { earlier: false, later: false }, withheld: withheldSaid[event.shown], excerpt: () => eventExcerpt(event) };
  }
  const fields: Item['fields'] = [['Subject', { text: event.subject ?? '' }], ...timing];
  if (event.where) fields.push(['Where', { text: event.where }]);
  fields.push(['Organizer', { party: event.organizer }]);
  const answers: [Answer, string][] = [['accepted', 'Accepted'], ['tentative', 'Tentatively accepted'], ['declined', 'Declined'], ['none', 'Not answered']];
  for (const [answer, label] of answers) {
    const these = event.attendees.filter((attendee) => !attendee.room && attendee.answer === answer).map(({ name, address }) => ({ name, address }));
    if (these.length) fields.push([label, { parties: these }]);
  }
  const rooms = event.attendees.filter((attendee) => attendee.room).map(({ name, address }) => ({ name, address }));
  if (rooms.length) fields.push(['Rooms', { parties: rooms }]);
  fields.push(["The user's answer", { text: answered[event.answer] }]);
  if (event.join) fields.push([event.join.teams ? 'Teams link' : event.join.meet ? 'Meet link' : 'Online meeting link', { text: event.join.link }]);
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
    if (words?.trim()) throw new SourceRefused(`Nothing was saved: ${withheldSaid[event.shown]} Leave out the excerpt to keep when it is.`, event.shown === 'private' ? 'not allowed' : 'never read');
    return [`When: ${whenOf(event, { kept: true })}`, event.shown === 'private' ? 'Private' : 'Busy'].join('\n');
  }
  const lines = [`Subject: ${oneLine(event.subject ?? '')}`, `When: ${whenOf(event, { kept: true })}`, ...(event.where ? [`Where: ${oneLine(event.where)}`] : []), `Organizer: ${partyLine(event.organizer)}`];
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

/** How the person shows in their calendar while an event is on. */
export type ShowAs = 'free' | 'tentative' | 'busy' | 'oof' | 'workingElsewhere';

/**
 * A calendar's own app where it isn't Outlook, and what it takes otherwise than Outlook does: its
 * name, as what Homing says of the calendar names it, such as Google Calendar; the online meeting it
 * adds a link for, by the input that asks for one; how its owner can show while an event Homing makes
 * or changes is on; whether a cancellation it sends carries a message; and what it does with an event
 * deleted there, as a clause. A calendar without one is Outlook's.
 */
export interface CalendarApp {
  name: string;
  meeting: 'meet';
  shows: ShowAs[];
  cancellationText: boolean;
  deleted: string;
}

/**
 * What an assistant asks to make or change in an event, each part left out staying as it is: its
 * subject; when it is, from one moment until another, in UTC, or all day, from midnight to midnight in
 * its own time zone; its own time zone, by its IANA name; where; its text, as plain text; whether it
 * has a Teams link, or in a calendar that makes Meet's, a Meet link; who's invited, by address alone,
 * which replaces everyone invited before; and how the person shows meanwhile. Rooms aren't the
 * assistant's to give: when who's invited changes, Homing keeps the rooms booked for it as they are.
 */
export interface EventChange {
  subject?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  zone?: string;
  where?: string;
  text?: string;
  teams?: boolean;
  meet?: boolean;
  attendees?: string[];
  optional?: string[];
  rooms?: string[];
  showAs?: ShowAs;
}

/** How someone answers an invitation through Homing. */
export type Reply = 'accept' | 'tentative' | 'decline';

/**
 * Something Homing does in a calendar for its owner, as it goes at once or as a send proposal holds
 * it, for them to approve: a new event, an invitation once anyone is invited; a change to one; its
 * cancellation; or an answer to an invitation. It holds the account it goes from, the event by its id
 * once there is one, what approving checks it against (for a new event, the id Homing makes it with
 * once, and otherwise the event as it was shown), the event as it will be, everyone it reaches, the
 * text that goes with it, what changes, the answer, and where it opens.
 */
export interface OutgoingEvent {
  what: 'invitation' | 'update' | 'cancellation' | 'answer';
  from: string;
  /** A personal account, which belongs to no organization: everyone but itself is outside. */
  personal: boolean;
  event: string | null;
  shown: string;
  subject: string | null;
  start: string | null;
  end: string | null;
  allDay: boolean;
  /** For all day, its days, as its own time zone has them, which is how they're shown. */
  days: Days | null;
  /** Its own time zone, as the calendar names it or the assistant gave it, and by its IANA name, where Homing knows it. */
  zone: string | null;
  iana?: string | null;
  where: string | null;
  teams: boolean;
  /** For a calendar that makes Meet links rather than Teams ones, whether it has one. */
  meet?: boolean;
  /** The calendar's own app, by its name, where it isn't Outlook, as every event proposed before Homing kept it is. */
  app?: string;
  organizer: Party | null;
  attendees: Party[];
  optional: Party[];
  /** The rooms booked for it, which aren't people invited. */
  rooms: Party[];
  /** For a change, those it no longer invites, required or optional, who are told it's cancelled for them. */
  removed: Party[];
  text: string;
  change: EventChange | null;
  answer: Reply | null;
  link: string | null;
}

/** An answer to an invitation, as Homing says it. */
export const answerSaid: Record<Reply, string> = { accept: 'accepting', tentative: 'tentatively accepting', decline: 'declining' };

/** When an event that waits or went is, as whenOf takes it: an all-day one by its days, as its own time zone has them. */
export const timesOf = (event: Pick<OutgoingEvent, 'start' | 'end' | 'allDay' | 'days' | 'zone' | 'iana'>) => {
  const at = (value: string | null) => (value === null ? null : new Date(value));
  return { start: at(event.start), end: at(event.end), allDay: event.allDay, days: event.days, zone: event.zone, iana: event.iana };
};

/** What goes from a calendar, as what waits for the user names it: an invitation. */
export const eventSorts: Record<OutgoingEvent['what'], string> = {
  invitation: 'an invitation',
  update: 'a change to an event',
  cancellation: 'a cancellation of an event',
  answer: 'an answer to an invitation',
};

/**
 * How Homing words what waits to go from a calendar (spec §6), in its own app's words, Outlook's
 * unless it says another. The card and the page show what it is, the account it goes from and
 * whether it's a personal one, the event as it will be, when in UTC, for the card to show in the
 * reader's own time zone, or for all day its days, where, whether it has a Teams link, or a Meet
 * one, everyone it reaches by address, marked when they're outside the account's organization, those
 * a change no longer invites, the rooms booked, the text that goes with it, what a change changes,
 * and the answer. Nothing of it waits anywhere before it's sent.
 */
export function eventWords(event: OutgoingEvent): SendWords {
  return {
    card: () => eventCard(event),
    said: (recipientsAtMost = Infinity) => {
      const who = peopleLine([...event.attendees, ...event.optional], recipientsAtMost);
      const at = whenOf(timesOf(event));
      if (event.what === 'answer') return `Send the user's answer, ${answerSaid[event.answer ?? 'accept']}, to ${event.organizer ? recipientLine(event.organizer) : 'its organizer'}, for ${quoted(event.subject ?? '')}, ${at}${event.text ? ', with a message' : ''}`;
      const what = { invitation: 'an invitation', update: 'a change', cancellation: 'a cancellation' }[event.what];
      const removed = event.removed.length ? `, and a cancellation to ${peopleLine(event.removed, recipientsAtMost)}, no longer invited` : '';
      const rooms = event.rooms.length ? `, with the room ${peopleLine(event.rooms, recipientsAtMost)}` : '';
      return `Send ${what} from ${oneLine(event.from)} to ${who || 'nobody'}${removed}, for ${quoted(event.subject ?? '')}, ${at}${rooms}`;
    },
    waiting: 'Nothing has been sent.',
    unsent: () => 'Nothing was sent.',
    // The event it made, changed or answered, by its reference, and a cancelled one by nothing.
    went: (named) => {
      if (event.what === 'invitation') return `the event was made and the invitations sent.${named('event')}`;
      if (event.what === 'update') return `the change was made and sent to those invited${event.removed.length ? ', and those no longer invited were told it’s cancelled for them' : ''}.${named('event')}`;
      if (event.what === 'cancellation') return 'the meeting was cancelled, and those invited were told.';
      return `the answer, ${answerSaid[event.answer ?? 'accept']}, went to its organizer.${named('event')}`;
    },
    refused: "Tell the user; don't propose it again unless they ask.",
    lookIn: `their calendar in ${event.app ?? 'Outlook'}`,
  };
}

/** What goes from a calendar as its card and page show it. */
function eventCard(event: OutgoingEvent) {
  const person = (party: Party) => ({ name: party.name, address: party.address, outside: outside(party.address, event.from, event.personal) });
  const change = event.change ?? {};
  const changes = [
    change.subject !== undefined && 'subject',
    (change.start !== undefined || change.allDay !== undefined) && 'time',
    change.where !== undefined && 'where',
    change.teams !== undefined && 'teams',
    change.meet !== undefined && 'meet',
    (change.attendees !== undefined || change.optional !== undefined) && 'invited',
    change.text !== undefined && 'text',
  ].filter((one): one is 'subject' | 'time' | 'where' | 'teams' | 'meet' | 'invited' | 'text' => Boolean(one));
  return {
    what: event.what,
    from: event.from,
    personal: event.personal,
    subject: event.subject,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    days: event.days,
    zone: event.zone,
    where: event.where,
    teams: event.teams,
    // Only from a calendar that makes Meet links, and in its own app.
    ...(event.meet !== undefined && { meet: event.meet }),
    ...(event.app && { app: event.app }),
    organizer: event.organizer && person(event.organizer),
    attendees: event.attendees.map(person),
    optional: event.optional.map(person),
    removed: event.removed.map(person),
    rooms: event.rooms.map(person),
    text: event.text,
    changes: event.what === 'update' ? changes : [],
    answer: event.answer,
    link: event.link,
  };
}

/** What goes from a calendar, as its card shows it. */
export type EventCard = ReturnType<typeof eventCard>;

/** What a change to a meeting changes, as the page says it. */
const changesSaid = { subject: 'its subject', time: 'when it is', where: 'where it is', teams: 'its Teams link', meet: 'its Meet link', invited: 'who’s invited', text: 'its text' } as const;

/**
 * How Homing asks the person in the conversation to send what goes from a calendar (spec §6), from
 * what its card shows, as its decision page says it: the question, who prepared it as what, from
 * whom to whom, when in their own time zone, where, the rooms, whether it has a Teams link, or for a
 * calendar that makes Meet links, a Meet one, its subject and the text that goes with it.
 */
export function eventAsked(send: EventCard, assistant: string, zone: string): SendAsked {
  const changes = send.changes.map((change) => changesSaid[change]);
  const what =
    send.what === 'invitation' ? 'an invitation to a new meeting'
    : send.what === 'update' ? `a change to a meeting you organize${changes.length ? `: it changes ${inList(changes)}` : ''}`
    : send.what === 'cancellation' ? 'cancelling a meeting you organize'
    : 'your answer to an invitation';
  const outside = outsideAsked(send);
  const rows = [
    `From: ${send.from}`,
    ...(send.what === 'answer' && send.organizer ? [`To: ${recipientAsked(send.organizer, outside)}`] : []),
    `When: ${askedWhen(send, zone)}`,
    ...(send.where ? [`Where: ${send.where}`] : []),
    ...send.rooms.map((room) => `${send.rooms.length === 1 ? 'Room' : 'Rooms'}: ${recipientAsked(room, outside)}`),
    send.meet === undefined ? `Teams: ${send.teams ? 'With a Teams link' : 'No Teams link'}` : `Meet: ${send.meet ? 'With a Meet link' : 'No Meet link'}`,
    ...send.attendees.map((person) => `${send.what === 'invitation' ? 'To' : 'Invited'}: ${recipientAsked(person, outside)}`),
    ...send.optional.map((person) => `Optional: ${recipientAsked(person, outside)}`),
    ...send.removed.map((person) => `No longer invited: ${recipientAsked(person, outside)}`),
  ];
  return {
    question: questionAsked(send),
    details: [
      `${assistant} prepared it for you as ${what}.`,
      rows.join('\n'),
      send.removed.length ? 'Those no longer invited are told it’s cancelled for them.' : undefined,
      `Subject: ${send.subject ?? '(no subject)'}`,
      send.text ? setApart(send.what === 'answer' ? 'Your message to its organizer' : send.what === 'cancellation' ? 'Your message to everyone invited' : 'Its text', send.text) : undefined,
    ].filter((part): part is string => Boolean(part)),
  };
}

/** The question, as the card asks it: "Send this invitation from ana@acme.no?" */
function questionAsked(send: EventCard): string {
  if (send.what === 'invitation') return `Send this invitation from ${send.from}?`;
  if (send.what === 'update') return send.removed.length ? 'Send this change to everyone it reaches?' : 'Send this change to everyone invited?';
  if (send.what === 'cancellation') return 'Send this cancellation to everyone invited?';
  const answer = { accept: 'Accept', tentative: 'Tentatively accept', decline: 'Decline' }[send.answer ?? 'accept'];
  return send.organizer?.address ? `${answer} this invitation from ${send.organizer.address}?` : `${answer} this invitation?`;
}

/**
 * When an event is, in the person's own time zone, as the decision page says it: "Tue, Jan 12,
 * 10:00 AM – 11:00 AM GMT+1", or for one all day, its days as its calendar has them.
 */
function askedWhen(event: Pick<EventCard, 'start' | 'end' | 'allDay' | 'days'>, zone: string): string {
  if (!event.start) return 'At a time Homing couldn’t read';
  const dayAndTime = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
  const timeAndZone = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: zone });
  const wholeDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const dayIn = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone });
  const [start, end] = [new Date(event.start), event.end ? new Date(event.end) : null];
  if (event.allDay) {
    const dayLength = 24 * 60 * 60 * 1000;
    const first = event.days ? new Date(`${event.days.first}T00:00:00Z`) : new Date(Math.round(start.getTime() / dayLength) * dayLength);
    const last = event.days ? new Date(first.getTime() + (event.days.count - 1) * dayLength) : end ? new Date(Math.round(end.getTime() / dayLength) * dayLength - dayLength) : first;
    return last > first ? `${wholeDay.format(first)} – ${wholeDay.format(last)}, all day` : `${wholeDay.format(first)}, all day`;
  }
  if (!end) return dayAndTime.format(start);
  const zoneName = timeAndZone.formatToParts(end).find((part) => part.type === 'timeZoneName')?.value ?? '';
  return dayIn.format(start) === dayIn.format(end) ? `${dayAndTime.format(start)} – ${timeAndZone.format(end)}` : `${dayAndTime.format(start)} – ${dayAndTime.format(end)} ${zoneName}`.trim();
}

/**
 * What approving a change to an event checks it against: the event as it was shown, by what others
 * see of it, so a change made in the calendar meanwhile is never overwritten: its subject, times,
 * where, organizer, who's invited and the rooms booked, its Teams link and a hash of its text, such as
 * an agenda edited since, and a Meet link where it has one, so an event without stands as it stood
 * before Homing knew them. Its attendees' answers and the person's own aren't part of it, since they
 * come in all the time.
 */
export function fingerprintOf(event: CalendarEvent): string {
  const invited = (attendee: CalendarEvent['attendees'][number]) => `${attendee.room ? '#' : attendee.optional ? '?' : ''}${attendee.address?.toLowerCase() ?? ''}`;
  const shown = [
    event.subject, event.start?.toISOString() ?? null, event.end?.toISOString() ?? null, event.allDay, event.where,
    event.organizer?.address?.toLowerCase() ?? null, event.attendees.map(invited).sort(), Boolean(event.join?.teams), textHash(event.text),
    ...(event.join?.meet ? ['meet'] : []),
  ];
  return createHash('sha256').update(JSON.stringify(shown)).digest('base64url').slice(0, 22);
}

/** A hash of an event's text by its words alone, so the same text compares the same however the calendar spaces it, or null without one. */
export function textHash(text: string | null): string | null {
  return text === null ? null : createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('base64url').slice(0, 22);
}

/**
 * Whether what Homing does in a calendar reaches anyone but its owner, so it waits for them to
 * approve it (spec §6): an event anyone is or was invited to, required, optional or as a room, and
 * an answer that declines, says something, or goes to an organizer outside the account's own domain,
 * since even an accept tells them the address is real, and for a personal account, anyone else is
 * outside. What only the person gets happens at once.
 */
export function reachesOthers(outgoing: OutgoingEvent, before: Pick<CalendarEvent, 'attendees'> | null): boolean {
  if (outgoing.what === 'answer') return outgoing.answer === 'decline' || outgoing.text.trim() !== '' || outside(outgoing.organizer?.address ?? null, outgoing.from, outgoing.personal);
  return outgoing.attendees.length + outgoing.optional.length + outgoing.rooms.length + outgoing.removed.length + (before?.attendees.length ?? 0) > 0;
}

/** Whether a new event's start has passed, so an invitation can't be approved any more. */
export const startPassed = (outgoing: Pick<OutgoingEvent, 'what' | 'start'>) => outgoing.what === 'invitation' && outgoing.start !== null && Date.parse(outgoing.start) <= Date.now();

/**
 * Whether an event now has what a change asked of it, so Homing knows the change was made when the
 * system didn't answer: its subject, when it is, all-day ones by their days, where, its Teams or Meet
 * link, who's invited and the rooms, how the person shows, and its text, by its words. False when a part
 * plainly isn't so; undefined when the rest is but a part can't be compared, as when the calendar gave
 * no text or put the text in its own form, so Homing can't tell.
 */
export function hasChange(event: CalendarEvent, change: EventChange): boolean | undefined {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((one) => b.includes(one));
  const invited = (kind: 'required' | 'optional' | 'room') => event.attendees.filter((attendee) => (attendee.room ? 'room' : attendee.optional ? 'optional' : 'required') === kind).map((attendee) => attendee.address?.toLowerCase() ?? '');
  const lower = (addresses: string[]) => addresses.map((one) => one.toLowerCase());
  const timing = () => {
    if (change.start === undefined || change.end === undefined) return true;
    if (!change.allDay) return !event.allDay && event.start?.getTime() === Date.parse(change.start) && event.end?.getTime() === Date.parse(change.end);
    const days = daysIn(new Date(change.start), new Date(change.end), change.zone ?? null);
    return event.allDay && event.days?.first === days.first && event.days.count === days.count;
  };
  const seen =
    (change.subject === undefined || event.subject === (change.subject.trim() || null)) &&
    timing() &&
    (change.where === undefined || (event.where ?? '') === change.where.trim()) &&
    (change.teams === undefined || Boolean(event.join?.teams) === change.teams) &&
    (change.meet === undefined || Boolean(event.join?.meet) === change.meet) &&
    (change.attendees === undefined || same(invited('required'), lower(change.attendees))) &&
    (change.optional === undefined || same(invited('optional'), lower(change.optional))) &&
    (change.rooms === undefined || same(invited('room'), lower(change.rooms))) &&
    (change.showAs === undefined || event.showAs === null || event.showAs === change.showAs);
  if (!seen) return false;
  if (change.showAs !== undefined && event.showAs === null) return undefined;
  // The calendar keeps text in its own form, so text that differs may still be what was sent.
  if (change.text !== undefined && (event.text === null || textHash(event.text) !== textHash(change.text))) return undefined;
  return true;
}

/**
 * Someone's free and busy times, as their calendar's system gives them to the person's account: when
 * they're busy, tentatively so, away or working elsewhere, by address, or null when it couldn't tell,
 * as for an address outside the organization.
 */
export interface Schedule {
  address: string;
  busy: { status: 'busy' | 'tentative' | 'away' | 'elsewhere'; start: Date; end: Date }[] | null;
}
