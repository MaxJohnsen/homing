// Google Calendar, for the account's own primary calendar (spec §6, §7, §10),
// as the calendar kind of Google's connector (google.ts), over the Calendar
// API. It comes once the person lets Homing act for them. Homing reads it as
// they would: what's on between two days, each occurrence of a series once,
// a search by words, an event by its id, and what waits there, never a
// birthday or a working location, which aren't something to attend. A private
// event, and one organized by or with someone the person never reads in
// their mailbox, shows only when it is. What only they get, Homing does at
// once: their own event, a change to it, deleting it, or accepting a
// colleague's invitation. What others get waits for them to approve it, then
// goes once. A new event is made with an id Homing makes once, so asking
// twice makes it once; a change is sent with the event's version, so one made
// in Google Calendar meanwhile refuses it rather than being written over.
// Google has no call to answer an invitation, so Homing changes the account's
// own entry among those invited, and sends no message with a cancellation, so
// Homing takes none. What's about calendars in general is in calendar.ts.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  calendar, daysIn, eventFound, eventItem, fingerprintOf, hasChange, shownOf, startPassed, waitingDays, waitsOf,
  type Agenda, type Answer, type CalendarApp, type CalendarEvent, type EventChange, type OutgoingEvent, type Schedule, type ShownEvent, type Window,
} from './calendar.ts';
import type { Access, Action, NeverRead, PlaceKind, Sends, Sent } from './connectors.ts';
import {
  answerOf, calendarEvents, calendarFreeBusy, eventIds, GoogleRefused, GoogleUnreachable, leftToAsk, mostRequests, notAllowed, objectIn, personalAccounts, reasonsOf, waitsAtMost, within,
  type GoogleMinute, type GoogleSettings,
} from './google.ts';
import { textOf } from './mail.ts';
import { withoutHidden } from './places.ts';
import { isZone, offsetIn, wallTime } from './times.ts';

/** What Homing reads of the account's own calendar: its events, and free and busy times, and nothing else there. */
const eventsPath = '/calendar/v3/calendars/primary/events';
const eventPath = (id: string) => `${eventsPath}/${encodeURIComponent(id)}`;
const freeBusyPath = '/calendar/v3/freeBusy';
const ownPath = (path: string) => path === eventsPath || path.startsWith(`${eventsPath}?`) || path.startsWith(`${eventsPath}/`) || path === freeBusyPath;

/**
 * What the never-read list and privacy go by: who organizes it and who's invited, whether it's
 * private, when it is, and what it is. What an agenda shows, besides, never anyone's text. And an
 * event whole, with its text and its version, which a change is sent with.
 */
const placingFields = 'id,status,start,end,organizer,attendees,visibility,eventType,recurringEventId,recurrence';
const listedFields = `${placingFields},summary,location,transparency,conferenceData,hangoutLink,htmlLink`;
const wholeFields = `${listedFields},description,etag`;

/** The kinds of events Homing lists: what people attend, out of office and focus time, never a birthday or a working location. */
const listedTypes = ['default', 'outOfOffice', 'focusTime', 'fromGmail'];

/** How many events a page of an agenda holds, and how many an agenda gives at most, as Microsoft's. */
const eventPage = 100;
export const eventsAtMost = 200;

/** How far back a search looks for events past, and how many events a page of its looks holds. */
const searchedBack = 365 * 24 * 60 * 60 * 1000;
const searchPage = 250;

/** A day, in milliseconds. */
const dayLength = 24 * 60 * 60 * 1000;

/** Google Calendar's own app, and what Homing takes for an event there otherwise than Outlook takes it. */
const app: CalendarApp = {
  name: 'Google Calendar',
  meeting: 'meet',
  // Google shows the person only as busy or free; out of office is an event of its own kind.
  shows: ['busy', 'free'],
  cancellationText: false,
  deleted: 'Google Calendar keeps it in its trash for 30 days',
};

/** One use of the account's calendar has asked Google as much as it may. */
class AskedEnough extends Error {}

/** One use of the account's calendar: the Calendar API as its owner, within Homing's time limit, at most so many requests, with its mailbox's never-read list. */
interface Calendar {
  /** Reads something of the account's own calendar. */
  get(path: string): Promise<Record<string, unknown>>;
  /** Asks something that changes nothing, with what to ask in a body, such as free and busy times. */
  post(path: string, body: unknown): Promise<Record<string, unknown>>;
  /** Changes something in the account's own calendar, with what to change, only while it's at the version given, if one is. Never asked twice. */
  change(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, version?: string): Promise<Record<string, unknown>>;
  never: NeverRead;
  /** Records the event an action acted on, once Google did it. */
  acted: Access['acted'];
}

/**
 * The account's calendar as its owner, for one use, which asks at most so many times, each request
 * within Google's minute for the account (google.ts GoogleMinute). When Google asks Homing to wait a
 * few seconds before asking something that changes nothing, and the use's time limit holds the wait
 * and the request, Homing waits and asks once more. A change is never asked twice.
 */
async function calendarOf(settings: GoogleSettings, access: Access, minute: GoogleMinute): Promise<Calendar> {
  const token = await access.token();
  let asked = 0;
  const again = async (ask: () => Promise<Record<string, unknown>>) => {
    try {
      return await ask();
    } catch (error) {
      const wait = error instanceof GoogleUnreachable ? error.retryAfter : undefined;
      if (!wait || wait > waitsAtMost || access.left() < wait * 1000 + leftToAsk) throw error;
      await delay(wait * 1000, undefined, { signal: access.signal }).catch(() => Promise.reject(error));
      if (++asked > mostRequests) throw error;
      return ask();
    }
  };
  const count = () => {
    if (++asked > mostRequests) throw new AskedEnough();
  };
  const paced = (request: () => Promise<Record<string, unknown>>) => minute.ask(access, 1, request);
  return {
    get: async (path) => (count(), again(() => paced(() => calendarApi(settings, token, path, { signal: access.signal })))),
    post: async (path, body) => (count(), again(() => paced(() => calendarApi(settings, token, path, { method: 'POST', body, signal: access.signal })))),
    change: async (method, path, body, version) => (count(), paced(() => calendarApi(settings, token, path, { method, body, version, signal: access.signal }))),
    never: access.neverRead ?? [],
    acted: access.acted,
  };
}

/**
 * Calls the Calendar API with the account's token, at a path of the account's own calendar, or free
 * and busy times, only, so the token never goes anywhere else: to read, or to ask with a body as
 * JSON, or to change, only while what's changed is at the version given, if one is. A change's answer
 * with nothing in it, as to deleting, is an empty one. Google's limits on how much one account changes
 * in its calendar are its asking Homing to wait.
 */
async function calendarApi(
  settings: GoogleSettings,
  token: string,
  path: string,
  { method = 'GET', body, version, signal }: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; version?: string; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  if (!ownPath(path)) throw new GoogleRefused('api_refused', 'not_own');
  let response: Response;
  let text: string;
  try {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(version && { 'if-match': version }),
    };
    response = await fetch(`${settings.calendar}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }), signal: within(signal) });
    text = await response.text();
  } catch {
    throw new GoogleUnreachable('the calendar');
  }
  if (method !== 'GET' && response.ok && !text.trim()) return {};
  // Calendar usage limits exceeded: Google did nothing, and takes more from the account later.
  if (response.status === 403 && reasonsOf(objectIn(text)).includes('quotaExceeded')) throw new GoogleUnreachable('the calendar', undefined, true, { status: 403, reason: 'quotaExceeded' });
  return answerOf(response.status, response.headers.get('retry-after'), text, path, 'the calendar');
}

/** Google doesn't have it, or not any more: an event deleted, or one never made. */
const gone = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && (error.status === 404 || error.status === 410);
/** Google took an event's id for none it could have. */
const notAnId = (error: unknown) => error instanceof GoogleRefused && error.code === 'api_refused' && error.status === 400;

/**
 * An event as Google gives it: as Homing reads it, the version a change to it is sent with, the
 * account's own address among those invited, as Google gives it, those invited as Google gives them,
 * whether it's deleted, as Google still gives one it keeps, and its kind.
 */
interface GoogleEvent {
  event: CalendarEvent;
  version: string | null;
  self: string | null;
  invited: Record<string, unknown>[];
  deleted: boolean;
  type: string;
}

/**
 * An event as Google gives it, or it's no answer, with its times as moments. Google gives a time
 * with its offset, and the time zone it's in beside it, its own, or its calendar's, which a list
 * gives. An all-day event comes by its days, the day after its last ending it, which stand as they
 * are: Homing takes its start as midnight in UTC of its first, so its days are the same however the
 * calendar is read. A time that isn't one is unknown.
 */
function eventOf(body: Record<string, unknown>, calendarZone: string | null = null): GoogleEvent {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const plain = (value: unknown) => (typeof value === 'string' ? withoutHidden(value).trim() || null : null);
  if (typeof body.id !== 'string' || !eventIds.test(body.id)) throw new GoogleUnreachable('the calendar');
  const [start, end] = [body.start, body.end].map((one) => (typeof one === 'object' && one !== null ? (one as Record<string, unknown>) : {}));
  const allDay = typeof start.date === 'string';
  const zone = text(start.timeZone) ?? calendarZone;
  let [from, until]: (Date | null)[] = [null, null];
  let days: CalendarEvent['days'] = null;
  if (allDay) {
    const [first, after] = [dayIn(start.date), dayIn(end.date)];
    if (first) {
      const count = after ? Math.max(1, Math.round((Date.parse(after) - Date.parse(first)) / dayLength)) : 1;
      days = { first, count };
      from = new Date(`${first}T00:00:00Z`);
      until = new Date(from.getTime() + count * dayLength);
    }
  } else [from, until] = [momentOf(start, zone), momentOf(end, zone)];
  const organizer = (typeof body.organizer === 'object' && body.organizer !== null ? body.organizer : {}) as Record<string, unknown>;
  const invited = (Array.isArray(body.attendees) ? body.attendees : []).filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null);
  const answerOf = (value: unknown): Answer => (value === 'accepted' ? 'accepted' : value === 'tentative' ? 'tentative' : value === 'declined' ? 'declined' : 'none');
  const self = invited.find((one) => one.self === true);
  const type = text(body.eventType) ?? 'default';
  return {
    event: {
      id: body.id,
      subject: text(body.summary),
      start: from,
      end: until,
      allDay,
      days,
      zone,
      iana: zone && isZone(zone) ? zone : null,
      where: text(body.location),
      organizer: plain(organizer.displayName) || plain(organizer.email) ? { name: plain(organizer.displayName), address: plain(organizer.email) } : null,
      // Its organizer, among those invited too in Google's answer, is its organizer, as Outlook gives one.
      attendees: invited.filter((one) => one.organizer !== true).flatMap((one) => {
        const [name, address] = [plain(one.displayName), plain(one.email)];
        if (!name && !address) return [];
        return [{ name, address, answer: answerOf(one.responseStatus), ...(one.optional === true && { optional: true }), ...(one.resource === true && { room: true }) }];
      }),
      showAs: type === 'outOfOffice' ? 'oof' : body.transparency === 'transparent' ? 'free' : 'busy',
      answer: organizer.self === true ? 'organizer' : answerOf(self?.responseStatus),
      join: joinOf(body),
      text: typeof body.description === 'string' ? textIn(body.description) : null,
      // Google gives no first words of an event's text, and Homing reads no one's text in a list.
      preview: '',
      // Private and confidential both keep an event from others who see the calendar.
      private: body.visibility === 'private' || body.visibility === 'confidential',
      series: Array.isArray(body.recurrence) && body.recurrence.length > 0,
      occurrenceOf: text(body.recurringEventId),
      // Google takes what its organizer cancelled out of the calendar, so one that's in it isn't.
      cancelled: false,
      link: calendarLink(body.htmlLink),
    },
    version: text(body.etag),
    self: plain(self?.email),
    invited,
    deleted: body.status === 'cancelled',
    type,
  };
}

/** A day as Google gives an all-day event's, YYYY-MM-DD, or undefined for anything else. */
function dayIn(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value) ? value : undefined;
}

/**
 * A moment as Google gives an event's: a time with its offset, as RFC 3339 has it, or, without one,
 * its wall time in the time zone beside it, or its calendar's; null for anything else.
 */
function momentOf(value: Record<string, unknown>, zone: string | null): Date | null {
  const { dateTime } = value;
  if (typeof dateTime !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(dateTime)) {
    const at = new Date(dateTime);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  const own = typeof value.timeZone === 'string' && isZone(value.timeZone) ? value.timeZone : zone && isZone(zone) ? zone : null;
  if (!own || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(dateTime)) return null;
  const wall = Date.parse(`${dateTime}Z`);
  if (Number.isNaN(wall)) return null;
  // Twice, since the offset at the wall time in UTC may differ from the one at the moment itself.
  const first = wall - offsetIn(own, new Date(wall)) * 60_000;
  return new Date(wall - offsetIn(own, new Date(first)) * 60_000);
}

/**
 * Its online meeting's link, as Google gives it: the video entry point of its conference over
 * HTTPS, or its Meet link alone, and whether it's a Meet meeting. None while Google is still making
 * one, which has no link yet.
 */
function joinOf(body: Record<string, unknown>): CalendarEvent['join'] {
  const conference = (typeof body.conferenceData === 'object' && body.conferenceData !== null ? body.conferenceData : {}) as { entryPoints?: unknown; conferenceSolution?: { key?: { type?: unknown } } };
  const video = (Array.isArray(conference.entryPoints) ? conference.entryPoints : []).find((one) => (one as { entryPointType?: unknown } | null)?.entryPointType === 'video') as { uri?: unknown } | undefined;
  const link = [video?.uri, body.hangoutLink].find((one): one is string => typeof one === 'string' && /^https:\/\/\S+$/.test(one) && one.length <= 2048);
  if (!link) return null;
  const meet = conference.conferenceSolution?.key?.type === 'hangoutsMeet' || (conference.conferenceSolution === undefined && link === body.hangoutLink);
  return { link, teams: false, meet };
}

/** An event's text as Homing reads it: its HTML, as Google Calendar's own app writes it, as text, and plain text as it is. */
function textIn(description: string): string {
  return /<\/?[a-z][a-z0-9]*(\s[^<>]*)?\/?>/i.test(description) ? textOf(description) : description;
}

/** A link Google gave to an event in Google Calendar on the web, only when it's Google's own. */
function calendarLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /(^|\.)google\.com$/i.test(url.hostname) ? value : null;
  } catch {
    return null;
  }
}

/** A moment as Google takes one in a query, RFC 3339 in UTC. */
const googleTime = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Words as one search in Google Calendar, or undefined when nothing's left of them. */
function queryOf(words: string): string | undefined {
  const query = Array.from(words.toWellFormed().replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 255).join('');
  return query || undefined;
}

/** Where Google lists the account's events as an agenda has them: each occurrence of a series on its own, by when each starts, of the kinds Homing lists, without anyone's text. */
function listPath({ from, until, words, size, page }: { from?: Date; until?: Date; words?: string; size: number; page?: string }): string {
  const query = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(size),
    fields: `nextPageToken,timeZone,items(${listedFields})`,
    ...(from && { timeMin: googleTime(from) }),
    ...(until && { timeMax: googleTime(until) }),
    ...(words && { q: words }),
    ...(page && { pageToken: page }),
  });
  for (const type of listedTypes) query.append('eventTypes', type);
  return `${eventsPath}?${query}`;
}

/** A page of Google's list: its events as Homing reads them, those deleted and those of kinds Homing doesn't list left out, and its token for the next page while there's more. Anything else is no answer. */
function pageOf(body: Record<string, unknown>): { events: GoogleEvent[]; next?: string } {
  const { items, nextPageToken: next, timeZone } = body;
  if (!Array.isArray(items) || (next !== undefined && (typeof next !== 'string' || !next))) throw new GoogleUnreachable('the calendar');
  const zone = typeof timeZone === 'string' && isZone(timeZone) ? timeZone : null;
  const events = (items as unknown[]).flatMap((item) => {
    if (typeof item !== 'object' || item === null) throw new GoogleUnreachable('the calendar');
    // One whose id isn't one of Google's is left out, as a mailbox leaves out such an email.
    if (typeof (item as { id?: unknown }).id === 'string' && !eventIds.test((item as { id: string }).id)) return [];
    const found = eventOf(item as Record<string, unknown>, zone);
    return found.deleted || !listedTypes.includes(found.type) ? [] : [found];
  });
  return { events, ...(next && { next }) };
}

/**
 * The account's agenda from one moment until another: Google's list of its events then, each
 * occurrence of a series on its own, by when it starts, without anyone's text, a page at a time.
 * Each event once, at most so many, within the requests one use makes; when there are more than
 * that, it says so. What's withheld shows only when it is, and one whose time Homing can't read
 * comes last. An all-day event comes for the hours it reaches into those moments in its calendar's
 * time zone, whatever its days, which Homing compares with the days asked about in their own. Asking
 * for less time than one use has, in milliseconds, it asks for no page after that, and says there's
 * more.
 */
export async function listEvents(use: Calendar, { from, until }: Window, asking = Infinity): Promise<Agenda> {
  const events = new Map<string, ShownEvent>();
  let page: string | undefined;
  let more = false;
  const started = Date.now();
  for (let first = true; first || page; first = false) {
    if (events.size && Date.now() - started > asking) {
      more = true;
      break;
    }
    let got: ReturnType<typeof pageOf>;
    try {
      got = pageOf(await use.get(listPath({ from, until, size: eventPage, page })));
    } catch (error) {
      if (!(error instanceof AskedEnough)) throw error;
      more = true;
      break;
    }
    for (const { event } of got.events) if (!events.has(event.id)) events.set(event.id, shownOf(event, use.never));
    page = got.next;
    if (events.size >= eventsAtMost) {
      more = events.size > eventsAtMost || page !== undefined;
      break;
    }
  }
  const startOf = (event: ShownEvent) => event.start?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...events.values()].sort((a, b) => startOf(a) - startOf(b));
  return { events: ordered.slice(0, eventsAtMost), more };
}

/**
 * Searches the account's calendar by Google's own search of its events, which works for personal
 * accounts too, for at most a few, without what's withheld: an event with someone never read, or a
 * private one, is left out, since even that it matches would say something of it. Google can only
 * list them by when they start, soonest first, so Homing looks forward from now and back a year, a
 * page at a time, within what one use asks, and keeps those nearest now, a series by its occurrence
 * nearest now, newest first, as a search shows them.
 */
export async function searchEvents(use: Calendar, words: string, top: number, now = new Date()): Promise<ShownEvent[]> {
  const q = queryOf(words);
  if (!q) return [];
  const pages = async (window: { from: Date; until?: Date }, most: number) => {
    const found: GoogleEvent[] = [];
    let page: string | undefined;
    for (let first = true; (first || page) && found.length < most; first = false) {
      let got: ReturnType<typeof pageOf>;
      try {
        got = pageOf(await use.get(listPath({ ...window, words: q, size: searchPage, page })));
      } catch (error) {
        if (error instanceof AskedEnough && found.length) break;
        throw error;
      }
      found.push(...got.events);
      page = got.next;
    }
    return found;
  };
  // Forward, the first pages are the soonest; back, the last are the latest.
  const [coming, past] = await Promise.all([pages({ from: now }, top * 3), pages({ from: new Date(now.getTime() - searchedBack), until: now }, Infinity)]);
  const distance = (event: CalendarEvent) => (event.start ? Math.abs(event.start.getTime() - now.getTime()) : Infinity);
  const nearest = new Map<string, ShownEvent>();
  for (const { event } of [...coming, ...past]) {
    const shown = shownOf(event, use.never);
    if (shown.shown !== 'whole') continue;
    const key = event.occurrenceOf ?? event.id;
    const kept = nearest.get(key);
    if (!kept || distance(event) < distance(kept)) nearest.set(key, shown);
  }
  const newestFirst = (a: ShownEvent, b: ShownEvent) => (b.start?.getTime() ?? -Infinity) - (a.start?.getTime() ?? -Infinity);
  return [...nearest.values()].sort((a, b) => distance(a) - distance(b)).slice(0, top).sort(newestFirst);
}

/**
 * An event in the account's calendar as it is now, by its id, or undefined when it isn't there any
 * more, as when it was deleted, which Google still gives. Who's on it and whether it's private come
 * first: of one Homing withholds, it reads nothing more. Of one it doesn't, it reads it whole, with
 * its text and its version.
 */
async function eventNow(use: Calendar, id: string): Promise<GoogleEvent | undefined> {
  if (!eventIds.test(id)) return undefined;
  try {
    const placing = eventOf(await use.get(`${eventPath(id)}?fields=${placingFields}`));
    if (placing.deleted || placing.event.id !== id) return undefined;
    if (shownOf(placing.event, use.never).shown !== 'whole') return placing;
    const whole = eventOf(await use.get(`${eventPath(id)}?fields=${encodeURIComponent(wholeFields)}`));
    return whole.deleted || whole.event.id !== id ? undefined : whole;
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
}

/**
 * Reads one event in the account's calendar by its id, with its text, or undefined when it isn't
 * there any more. One with someone never read shows only as busy and a private one only that it's
 * private, and Homing doesn't ask for the text of either: who's on it comes first.
 */
export async function readEvent(use: Calendar, id: string): Promise<ShownEvent | undefined> {
  const found = await eventNow(use, id);
  return found && shownOf(found.event, use.never);
}

/**
 * The event an action is about, as Homing shows it, so one withheld shows only when it is and nothing
 * is done with it, and what approving a change to it checks against. Undefined when it isn't there.
 */
async function eventToActOn(use: Calendar, id: string): Promise<{ event: ShownEvent; shown: string } | undefined> {
  const found = await eventNow(use, id);
  return found && { event: shownOf(found.event, use.never), shown: fingerprintOf(found.event) };
}

/** The id Homing makes a new event with, from what its send proposal holds, once: its UUID's hex digits, which Google takes as an event's. */
function madeAs(held: OutgoingEvent): string {
  const id = held.shown.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(id)) throw new GoogleRefused('api_refused', 'invalid_id', 400);
  return id;
}

/** A query of what to send with a change: who Google tells, all invited, and that Homing makes or takes away a Meet link, where it does. */
const told = (meet: boolean) => new URLSearchParams({ sendUpdates: 'all', ...(meet && { conferenceDataVersion: '1' }) }).toString();

/**
 * An event as Google takes it, made or changed: what the change says, each part left out staying as
 * it is. Its times as their wall time in the zone the change names, or else in the event's own, so
 * moving a meeting keeps its zone, or in UTC; all day by its days, as Google keeps them, a change
 * clearing whichever Google kept before. Its text as plain text, which goes as written. Everyone
 * invited by address, those invited before with their answers and names as they are, its organizer's
 * own entry, and the rooms booked kept as rooms. How the person shows, as busy or free. And a Meet
 * link as Google makes one, once, or none.
 */
function eventBody(change: EventChange, now?: GoogleEvent): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const changing = now !== undefined;
  if (change.subject !== undefined) body.summary = change.subject;
  if (change.start !== undefined && change.end !== undefined) {
    if (change.allDay) {
      const days = daysIn(new Date(change.start), new Date(change.end), change.zone ?? null);
      const after = new Date(Date.parse(days.first) + days.count * dayLength).toISOString().slice(0, 10);
      const cleared = changing ? { dateTime: null, timeZone: null } : {};
      Object.assign(body, { start: { date: days.first, ...cleared }, end: { date: after, ...cleared } });
    } else {
      const zone = change.zone ?? now?.event.iana ?? null;
      const at = (value: string) => ({
        ...(zone ? { dateTime: wallTime(new Date(value), zone), timeZone: zone } : { dateTime: googleTime(new Date(value)), ...(changing && { timeZone: null }) }),
        ...(changing && { date: null }),
      });
      Object.assign(body, { start: at(change.start), end: at(change.end) });
    }
  }
  if (change.where !== undefined) body.location = change.where;
  if (change.text !== undefined) body.description = change.text;
  if (change.attendees !== undefined || change.optional !== undefined) {
    const before = new Map((now?.invited ?? []).map((one) => [String(one.email ?? '').toLowerCase(), one]));
    const entry = (address: string, kind: 'required' | 'optional' | 'room') => {
      const was = before.get(address.toLowerCase());
      return {
        email: address,
        ...(typeof was?.displayName === 'string' && { displayName: was.displayName }),
        ...(typeof was?.responseStatus === 'string' && { responseStatus: was.responseStatus }),
        ...(typeof was?.comment === 'string' && { comment: was.comment }),
        ...(kind === 'optional' && { optional: true }),
        ...(kind === 'room' && { resource: true }),
      };
    };
    body.attendees = [
      ...(now?.invited ?? []).filter((one) => one.organizer === true),
      ...(change.attendees ?? []).map((address) => entry(address, 'required')),
      ...(change.optional ?? []).map((address) => entry(address, 'optional')),
      ...(change.rooms ?? []).map((address) => entry(address, 'room')),
    ];
  }
  if (change.showAs !== undefined) {
    // What Google Calendar can't show was refused before anything was asked.
    if (!app.shows.includes(change.showAs)) throw new GoogleRefused('api_refused', 'show_as', 400);
    body.transparency = change.showAs === 'free' ? 'transparent' : 'opaque';
  }
  if (meetChanges(change, now)) body.conferenceData = change.meet ? { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } : null;
  return body;
}

/** Whether a change makes a Meet link or takes one away: one asked for that the event doesn't have, or one it has asked away. */
const meetChanges = (change: EventChange, now?: GoogleEvent) => change.meet !== undefined && change.meet !== Boolean(now?.event.join?.meet);

/**
 * The event a change, cancellation or answer is about, as it is now, still as it was shown: there,
 * not withheld, and with the same fingerprint, with the version the change goes with. Otherwise it's
 * refused, saying why, and nothing is asked of Google.
 */
async function stillShown(use: Calendar, held: OutgoingEvent): Promise<GoogleEvent & { version: string }> {
  const now = await eventNow(use, held.event ?? '');
  if (!now) throw new GoogleRefused('api_refused', 'notFound', 404);
  if (shownOf(now.event, use.never).shown !== 'whole') throw new GoogleRefused('api_refused', 'withheld', 403);
  if (fingerprintOf(now.event) !== held.shown) throw new GoogleRefused('api_refused', 'conditionNotMet', 412);
  if (!now.version) throw new GoogleUnreachable('the calendar');
  return now as GoogleEvent & { version: string };
}

/**
 * Makes, changes, cancels or answers an event, once, telling everyone invited: a new one with the id
 * Homing makes from what its proposal holds, which Google makes once, so one it already has was made
 * before, its answer lost; a change, and a cancellation, which Google Calendar keeps in its trash,
 * only while the event is at the version Homing just read and as it was shown, so one changed in
 * Google Calendar meanwhile is never written over; or an answer, which changes the account's own
 * entry among those invited, and goes to its organizer.
 */
async function sendEvent(use: Calendar, held: OutgoingEvent): Promise<Sent> {
  const change = held.change ?? {};
  if (held.what === 'invitation') {
    const id = madeAs(held);
    let made: Record<string, unknown>;
    try {
      made = await use.change('POST', `${eventsPath}?${told(change.meet === true)}`, { id, ...eventBody(change) });
    } catch (error) {
      if (!(error instanceof GoogleRefused && error.status === 409)) throw error;
      const went = await madeWith(use, id);
      if (!went) throw error;
      return went;
    }
    if (typeof made.id !== 'string' || !made.id) throw new GoogleUnreachable('the calendar');
    // Made all the same with an id that isn't one of Google's, which names nothing.
    return { id: made.id === id ? id : null, link: calendarLink(made.htmlLink) };
  }
  const id = held.event ?? '';
  if (!eventIds.test(id)) throw new GoogleRefused('api_refused', 'notFound', 404);
  const now = await stillShown(use, held);
  if (held.what === 'update') {
    const changed = await use.change('PATCH', `${eventPath(id)}?${told(meetChanges(change, now))}`, eventBody(change, now), now.version);
    return { id, link: calendarLink(changed.htmlLink) ?? held.link };
  }
  if (held.what === 'cancellation') {
    try {
      await use.change('DELETE', `${eventPath(id)}?${told(false)}`, undefined, now.version);
    } catch (error) {
      // Deleted a moment before, as its answer was lost.
      if (!(error instanceof GoogleRefused && error.status === 410)) throw error;
    }
    return { id, link: null };
  }
  const answer = { accept: 'accepted', tentative: 'tentative', decline: 'declined' }[held.answer ?? 'accept'];
  const self = now.self ?? held.from;
  // Only the account's own entry, with Google told the rest were left out, so nobody else's changes.
  await use.change('PATCH', `${eventPath(id)}?${told(false)}`, { attendeesOmitted: true, attendees: [{ email: self, responseStatus: answer, comment: held.text }] }, now.version);
  return { id, link: now.event.link ?? held.link };
}

/** The event Homing made with an id, as Google has it, or undefined when it has none. */
async function madeWith(use: Calendar, id: string): Promise<Sent | undefined> {
  try {
    const made = await use.get(`${eventPath(id)}?fields=id,status,htmlLink`);
    return made.id === id ? { id, link: calendarLink(made.htmlLink) } : undefined;
  } catch (error) {
    if (gone(error) || notAnId(error)) return undefined;
    throw error;
  }
}

/**
 * Whether what Homing sent shows in the calendar, by looking, never by sending again: a new event by
 * the id Homing made it with, deleted since or not; a change once the event has it; a cancellation
 * once the event's gone; an answer once it's the person's. While it doesn't show, Homing waits and
 * then can't tell, never counting it as not sent, since what Google made may show late. Undefined
 * when Homing can't tell now, as when the event it changed or answered is gone, or a change has a
 * part it can't compare.
 */
async function wentEvent(use: Calendar, held: OutgoingEvent): Promise<Sent | { waiting: null } | undefined> {
  const notYet = { waiting: null };
  if (held.what === 'invitation') {
    try {
      return (await madeWith(use, madeAs(held))) ?? notYet;
    } catch (error) {
      if (error instanceof AskedEnough) return undefined;
      throw error;
    }
  }
  const id = held.event ?? '';
  const now = await eventNow(use, id);
  if (!now) return held.what === 'cancellation' || held.answer === 'decline' ? { id, link: null } : undefined;
  if (held.what === 'update') {
    const changed = hasChange(now.event, held.change ?? {});
    return changed === undefined ? undefined : changed ? { id, link: now.event.link } : notYet;
  }
  if (held.what === 'cancellation') return notYet;
  const answered: Record<string, Answer> = { accept: 'accepted', tentative: 'tentative', decline: 'declined' };
  return now.event.answer === answered[held.answer ?? 'accept'] ? { id, link: now.event.link } : notYet;
}

/**
 * Why what waits can't go as it was shown, in plain words for the person: an invitation whose start
 * passed, or an event that's gone, withheld now, or changed since in what others see of it.
 */
async function checkEvent(use: Calendar, held: OutgoingEvent, assistant: string): Promise<string | undefined> {
  if (held.what === 'invitation') return startPassed(held) ? 'Its start passed before you approved it, so Homing didn’t make it, and nobody was invited.' : undefined;
  const now = await eventNow(use, held.event ?? '');
  if (!now) return 'It isn’t in your calendar any more, so nothing was sent.';
  if (shownOf(now.event, use.never).shown !== 'whole') return 'It’s private now, or organized by or with someone on your never-read list, so Homing won’t change or answer it. Nothing was sent.';
  if (fingerprintOf(now.event) !== held.shown) return `It changed in Google Calendar after ${assistant} proposed this, so Homing won’t send it. Ask ${assistant} again if you still want it.`;
  return undefined;
}

/** Why Google refused a change to the calendar, in plain words, or undefined when it didn't refuse, as when it didn't answer. */
function eventRefusal(error: unknown): string | undefined {
  // Asked too often, or past what the account may change for now, Google did nothing.
  if (error instanceof GoogleUnreachable) return error.limited ? 'Google doesn’t let the account change its calendar more for now' : undefined;
  if (!(error instanceof GoogleRefused)) return undefined;
  if (error.signInAgain) return 'the account needs its owner to sign in to Google again';
  if (notAllowed.has(error.detail ?? '')) return 'Google didn’t allow Homing to change the calendar: the permission may have been withdrawn';
  if (error.status === 404 || error.status === 410) return 'the event was gone from the calendar';
  if (error.status === 412) return 'it changed in Google Calendar as Homing went to send it, so Homing didn’t write over the change';
  if (error.detail === 'withheld') return 'it’s private now, or organized by or with someone on the user’s never-read list';
  return `Google refused it (${error.detail ?? error.code})`;
}

/**
 * Does at once, as one use, what only the person gets: makes, changes or deletes their own event, or
 * answers an invitation only they decide. When Google didn't answer, it looks once whether it was
 * done, never doing it again; when it said it was asked too often, nothing was done. Records the
 * event it acted on.
 */
async function actAtOnce(use: Calendar, held: OutgoingEvent): Promise<Sent> {
  let done: Sent;
  try {
    done = await sendEvent(use, held);
  } catch (error) {
    if (!(error instanceof GoogleUnreachable) || error.limited) throw error;
    const went = await wentEvent(use, held).catch(() => undefined);
    if (!went || 'waiting' in went) throw error;
    done = went;
  }
  if (done.id !== null) await use.acted(done.id, done.link);
  return done;
}

/**
 * The free and busy times of up to 20 people, as their organization's calendars give them to the
 * account, in UTC: when each is busy, never what or where. Google gives no more than busy. Someone it
 * can't tell about, such as an address outside the organization, has none, and so has someone with
 * any time Homing can't read, so nobody shows as free when they may not be.
 */
async function freeBusy(use: Calendar, { people, from, until }: { people: string[] } & Window): Promise<Schedule[]> {
  const answer = await use.post(freeBusyPath, { timeMin: googleTime(from), timeMax: googleTime(until), items: people.map((id) => ({ id })) });
  const calendars = answer.calendars;
  if (typeof calendars !== 'object' || calendars === null || Array.isArray(calendars)) throw new GoogleUnreachable('the calendar');
  const at = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(value) ? new Date(value) : null);
  return people.map((address) => {
    const found = Object.entries(calendars).find(([id]) => id.toLowerCase() === address.toLowerCase())?.[1] as { errors?: unknown; busy?: unknown } | undefined;
    if (!found || (Array.isArray(found.errors) && found.errors.length) || !Array.isArray(found.busy)) return { address, busy: null };
    const busy = (found.busy as { start?: unknown; end?: unknown }[]).map((one) => ({ status: 'busy' as const, start: at(one?.start), end: at(one?.end) }));
    // One busy time Homing can't read and they may be busy whenever: it can't tell.
    if (busy.some((one) => !one.start || !one.end || Number.isNaN(one.start.getTime()) || Number.isNaN(one.end.getTime()))) return { address, busy: null };
    return { address, busy: (busy as NonNullable<Schedule['busy']>).sort((a, b) => a.start.getTime() - b.start.getTime()) };
  });
}

/**
 * The account's own primary calendar, as the calendar kind of Google's connector: reached once the
 * person lets Homing act for them, and withholding by its mailbox's never-read list.
 */
export function googleCalendar(settings: () => GoogleSettings, minute: GoogleMinute): PlaceKind {
  const useOf = (access: Access) => calendarOf(settings(), access, minute);
  return {
    words: calendar,
    needs: [calendarEvents],
    // Google's own search, for personal accounts too.
    search: async (access, words, limit) => ({ found: (await searchEvents(await useOf(access), words, limit)).map(eventFound) }),
    // Someone never read in the account's mailbox is never read in its calendar either.
    withholdsAs: 'mailbox',
    read: async (access, id) => {
      const event = await readEvent(await useOf(access), id);
      return event && eventItem(event);
    },
    agenda: async (access, window) => listEvents(await useOf(access), window),
    // What waits in it, from its agenda from now until 14 days on, as for any calendar.
    waiting: async (access, { now, today, dayEnds, most, asking }) =>
      waitsOf(await listEvents(await useOf(access), { from: now, until: new Date(now.getTime() + waitingDays * dayLength) }, asking), { now, today, dayEnds, most }),
    calendarApp: app,
    actions: {
      free: { needs: [calendarFreeBusy], run: async (access, asked) => freeBusy(await useOf(access), asked) } satisfies Action<{ people: string[] } & Window, Schedule[]>,
      // The event an action is about, as Homing shows it, and what it checks a change against.
      event: { needs: [calendarEvents], run: async (access, id) => eventToActOn(await useOf(access), id) } satisfies Action<string, unknown>,
      // What only the person gets, done at once: their own event, a change to it, deleting it, or an answer only they decide.
      create: { needs: [calendarEvents], run: async (access, held) => actAtOnce(await useOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
      update: { needs: [calendarEvents], run: async (access, held) => actAtOnce(await useOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
      cancel: { needs: [calendarEvents], run: async (access, held) => actAtOnce(await useOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
      respond: { needs: [calendarEvents], run: async (access, held) => actAtOnce(await useOf(access), held) } satisfies Action<OutgoingEvent, Sent>,
    },
    // What others get, once its owner approved it.
    sends: {
      needs: [calendarEvents],
      // Free and busy times are only for an organization's accounts.
      personal: (tenant) => tenant.toLowerCase() === personalAccounts,
      check: async (access, held, assistant) => checkEvent(await useOf(access), held, assistant),
      send: async (access, held) => sendEvent(await useOf(access), held),
      went: async (access, held) => wentEvent(await useOf(access), held),
      refusal: eventRefusal,
    } satisfies Sends<OutgoingEvent>,
  };
}
