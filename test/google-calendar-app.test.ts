// Ana's Google calendar (spec §7, §10, guarantees 3 and 5). Ana connected her work Gmail in Acme,
// only for her. Letting Homing act for her asks Google once more, on its own page, and brings her
// Google Calendar wherever her mailbox is. Her assistant then reads her week in her own time zone,
// each occurrence of a series once and an all-day event on its own days, searches it by words, reads
// an event, and hears what waits there: what's left today and the invitations she hasn't answered. A
// private event, and one with someone she never wants read, show only when they are, and Homing
// never asks for their text. Cara, her colleague in Acme, and Cara's assistant learn nothing of it.
// Google is a stand-in that keeps Google's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { acting, calendarEvents, calendarFreeBusy, gmailModify, gmailRead } from '../src/google.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { midnightIn, wallTime } from '../src/times.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, connectionPage, db, member, placesOf, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, type Account } from './google.ts';
import { inTestDatabase } from './reset.ts';

let google: GoogleStandIn;
let homing: Homing;

before(async () => {
  google = await new GoogleStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, google: google.settings(), ...testAssistants });
});

after(async () => {
  await homing.close();
  await google.close();
});

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const cara = { name: 'Cara Lund', address: 'cara@acme.test' };
const ben = { name: 'Ben Ek', address: 'ben@beta.test' };
const oslo = 'Europe/Oslo';
const at = (when: string) => new Date(`${when}Z`);

/** Starts signing in starting in a space, as the app does: Google's page, for this attempt. */
async function start(who: Member, space: string, body: Record<string, unknown> = {}): Promise<string> {
  const started = await startConnecting(who, 'google', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.url as string;
}

/** Google sends the browser back; Homing answers with where to go next. */
async function back(who: Member, callback: string): Promise<string> {
  const url = new URL(callback);
  const answer = await who.browser.fetch(url.pathname + url.search);
  assert.equal(answer.status, 302);
  return answer.headers.get('location')!;
}

/** Someone lets Homing act for them with a connection, from its page, and allows it on Google's page. */
const letAct = async (who: Member, space: string, connection: string, account: Account) => back(who, google.signIn(await start(who, space, { again: connection, act: true }), account));

async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant.open();
}

/** The part of an answer under a heading that starts so, up to the next place's, or empty when there's none. */
function section(text: string, heading: string): string {
  const from = text.indexOf(`\n# ${heading}`);
  if (from < 0) return '';
  const end = text.indexOf('\n\n# ', from + 1);
  return text.slice(from + 1, end < 0 ? undefined : end);
}

/** The agenda a search with days gives, and its lines, one for each event. */
const agendaIn = (text: string) => section(text, "The user's calendar");
const eventsIn = (text: string) => agendaIn(text).split('\n').filter((line) => line.startsWith('- '));

/**
 * Ana and Cara in Acme, Ana in Oslo as the app last saw her, her Gmail connected there only for her,
 * with Homing allowed to act unless said otherwise, and each of them with their assistant.
 */
async function world({ act = true, account = googleAccount('Ana', 'acme.test') }: { act?: boolean; account?: Account } = {}) {
  const [ana, caraMember] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, caraMember.id);
    return acme;
  });
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: oslo })).status, 200);
  assert.equal(await back(ana, google.signIn(await start(ana, acme), account)), `/spaces/${acme}/connections?connection=connected`);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.sub} and revoked_at is null`;
  if (act) assert.equal(await letAct(ana, acme, connection, account), `/connections/${connection}?connection=connected`);
  const placeOf = async (kind: string) => (await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = ${kind} and removed_at is null`)[0]?.id;
  const me = { name: account.name, address: account.address };
  const calendar = await placeOf('calendar');
  return { ana, cara: caraMember, acme, account, me, connection, mailbox: await placeOf('mailbox'), calendar, ref: (id: string) => `google:${calendar}:${id}`, claude: await assistantOf(ana), carasClaude: await assistantOf(caraMember) };
}

type World = Awaited<ReturnType<typeof world>>;
const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

/** Ana's week in Acme, from Monday 4 January 2027, in her own time zone. */
const week = { from: '2027-01-04', until: '2027-01-10' };

/**
 * Her calendar that week, in Oslo, an hour ahead of UTC: a weekly sync she runs, with a Meet link;
 * Gunnar's budget review; a private dentist; a webinar from someone she may never want read; a
 * call in New York's time; her offsite all day Friday and Saturday; and a birthday and where she
 * works on Tuesday, which aren't something to attend, and out of office Thursday afternoon.
 */
function calendarOf(account: Account) {
  const me = { name: account.name, address: account.address };
  return {
    sync: google.schedule(account, {
      subject: 'Weekly sync', start: at('2027-01-04T08:00:00'), end: at('2027-01-04T08:30:00'), where: 'Room 4', organizer: me, meet: true, weekly: 6,
      attendees: [{ ...cara, answer: 'accepted' }, { ...ben, answer: 'tentative' }, { ...gunnar }],
    }),
    review: google.schedule(account, {
      subject: 'Northwind budget review', start: at('2027-01-05T10:00:00'), end: at('2027-01-05T11:00:00'), where: 'Northwind, floor 3', organizer: gunnar,
      attendees: [{ ...me, answer: 'accepted' }, { ...cara, answer: 'declined' }],
      html: '<p>Hi all,</p><p>We agree the Northwind budget for 2027 stays at NOK 2 million unless the board says otherwise.</p>',
    }),
    dentist: google.schedule(account, { subject: 'Dentist, root canal', start: at('2027-01-06T14:00:00'), end: at('2027-01-06T15:00:00'), organizer: me, private: true, text: 'Dr. Hansen' }),
    webinar: google.schedule(account, { subject: 'Growth hacking webinar', start: at('2027-01-07T11:00:00'), end: at('2027-01-07T12:00:00'), organizer: { name: 'Spammy News', address: 'news@spam.test' }, text: 'Join us to learn growth hacking.' }),
    away: google.schedule(account, { subject: 'Out of office', start: at('2027-01-07T13:00:00'), end: at('2027-01-07T16:00:00'), organizer: me, type: 'outOfOffice' }),
    call: google.schedule(account, { subject: 'Call with the New York office', start: at('2027-01-07T16:00:00'), end: at('2027-01-07T16:30:00'), zone: 'America/New_York', organizer: me }),
    offsite: google.schedule(account, { subject: 'Team offsite', start: at('2027-01-08T00:00:00'), end: at('2027-01-10T00:00:00'), allDay: true, organizer: me }),
    birthday: google.schedule(account, { subject: 'Ben’s birthday', start: at('2027-01-06T00:00:00'), end: at('2027-01-07T00:00:00'), organizer: me, type: 'birthday' }),
    office: google.schedule(account, { subject: 'Office', start: at('2027-01-05T00:00:00'), end: at('2027-01-06T00:00:00'), allDay: true, organizer: me, type: 'workingLocation' }),
  };
}

describe('letting Homing act brings her calendar', () => {
  test('asks Google for her calendar together with acting in her mail, and brings it wherever her mailbox is', async () => {
    const w = await world({ act: false });
    const { ana, acme, connection, account, claude } = w;
    assert.deepEqual((await placesOf(ana, acme)).map((place) => place.kind), ['mailbox']);
    const address = new URL(await start(ana, acme, { again: connection, act: true }));
    assert.equal(address.searchParams.get('scope'), `openid email profile ${gmailRead} ${gmailModify} ${calendarEvents} ${calendarFreeBusy}`);
    assert.deepEqual(acting, [gmailModify, calendarEvents, calendarFreeBusy]);
    // Unticking her calendar on Google's page lets Homing act in nothing.
    assert.equal(await back(ana, google.signIn(address.toString(), account, { only: [gmailRead, gmailModify] })), `/connections/${connection}?connection=not-allowed`);
    assert.deepEqual((await placesOf(ana, acme)).map((place) => [place.kind, place.connection.acting]), [['mailbox', false]]);

    assert.equal(await letAct(ana, acme, connection, account), `/connections/${connection}?connection=connected`);
    assert.deepEqual((await placesOf(ana, acme)).map((place) => [place.kind, place.connection.acting]), [['mailbox', true], ['calendar', true]]);
    const context = (await claude.call('context', { request: 'My week', space: `space:${acme}` })).text;
    assert.ok(
      context.includes(
        `The user's calendar ${account.address} in Acme (space:${acme}) is connected to Homing: \`search\` here also searches it live, and with \`from\` and \`until\` gives its agenda between two days, \`read\` opens an event by its google:… reference, \`remember\` keeps what one says, cited by that reference, and \`act\` calendar.free shows when people in the user's organization are busy;`,
      ),
      context,
    );
    await close(w);
  });

  test('a connection that acted for her mail alone keeps her mail, and her calendar waits until she allows acting again', async () => {
    const w = await world({ act: false });
    const { ana, acme, connection, account, mailbox, claude } = w;
    // As letting Homing act asked before Homing reached calendars: organizing her mail alone, which Google granted.
    await back(ana, google.signIn(await start(ana, acme, { again: connection, act: true }), account, { only: [gmailRead, gmailModify] }));
    await admin`update connections set scopes = array_append(scopes, ${gmailModify}) where id = ${connection}`;
    google.expireAccess();
    const link = await connectionPage(homing.url, mailbox);
    const email = google.deliver(account, { from: gunnar, to: [w.me], subject: 'Northwind budget 2027', html: '<p>Here it is.</p>', at: at('2026-12-01T09:00:00') });
    assert.ok(!(await claude.call('act', { action: 'mail.mark', input: { emails: [`google:${mailbox}:${email}`], read: true } })).failed);

    const context = (await claude.call('context', { request: 'My week', space: `space:${acme}` })).text;
    assert.ok(context.includes(`Homing can't act for the user with ${account.address} yet, or reach its calendar: they allow that in Homing, at ${link}, with Let Homing act for you.`), context);
    const reads = google.asked.calendar;
    const tried = await claude.call('search', week);
    assert.ok(tried.text.endsWith(`\n\nHoming can't reach the calendar of ${account.address} yet: the user allows that in Homing, at ${link}, with Let Homing act for you.`), tried.text);
    assert.equal(google.asked.calendar, reads, 'Google wasn’t asked for her calendar');

    assert.equal(await letAct(ana, acme, connection, account), `/connections/${connection}?connection=connected`);
    calendarOf(account);
    assert.equal(eventsIn((await claude.call('search', week)).text).length, 7);
    await close(w);
  });
});

test('a week in her own time zone: each occurrence of a series once, an all-day event on its own days, and no birthday or working location', async () => {
  const w = await world();
  const { acme, account, ref, claude } = w;
  const events = calendarOf(account);
  const lists = google.asked.eventLists;
  const agenda = await claude.call('search', week);
  assert.ok(!agenda.failed, agenda.text);
  assert.equal(google.asked.eventLists - lists, 1);
  const [sync] = google.occurrences(account, events.sync);
  assert.deepEqual(eventsIn(agenda.text), [
    `- 2027-01-04 09:00 to 09:30: "Weekly sync", at "Room 4", organized by "Ana Berg" <${account.address}>, 3 invited, the user organizes it, with a Meet link, id ${sync}`,
    `- 2027-01-05 11:00 to 12:00: "Northwind budget review", at "Northwind, floor 3", organized by "Gunnar Lie" <gunnar@northwind.test>, 2 invited, the user accepted, id ${events.review}`,
    `- 2027-01-06 15:00 to 16:00: private, id ${events.dentist}`,
    `- 2027-01-07 12:00 to 13:00: "Growth hacking webinar", organized by "Spammy News" <news@spam.test>, 1 invited, the user hasn't answered, id ${events.webinar}`,
    `- 2027-01-07 14:00 to 17:00: "Out of office", organized by "Ana Berg" <${account.address}>, nobody invited, the user organizes it, id ${events.away}`,
    `- 2027-01-07 17:00 to 17:30 (its own time zone: "America/New_York"): "Call with the New York office", organized by "Ana Berg" <${account.address}>, nobody invited, the user organizes it, id ${events.call}`,
    `- all day from 2027-01-08 to 2027-01-09: "Team offsite", organized by "Ana Berg" <${account.address}>, nobody invited, the user organizes it, id ${events.offsite}`,
  ]);
  assert.ok(agendaIn(agenda.text).startsWith(`# The user's calendar ${account.address} in Acme (space:${acme}), from 2027-01-04 to 2027-01-10\nIt lists 7 events`), agenda.text);
  assert.ok(agenda.text.includes(`\`read\` opens an event by google:${w.calendar}: and its id.`), agenda.text);
  // Asked of Google as an agenda is: each occurrence on its own, by start, of the kinds people attend, never anyone's text.
  const asked = google.lastEventList!;
  assert.deepEqual([asked.get('singleEvents'), asked.get('orderBy'), asked.getAll('eventTypes')], ['true', 'startTime', ['default', 'outOfOffice', 'focusTime', 'fromGmail']]);
  assert.deepEqual(google.textsGiven, []);

  // The week after: the sync's next occurrence alone, the offsite having ended as Sunday began.
  const next = await claude.call('search', { from: '2027-01-10', until: '2027-01-16' });
  assert.deepEqual(eventsIn(next.text).map((line) => line.split(', id ')[1]), [google.occurrences(account, events.sync)[1]]);
  // An occurrence reads by its own reference, as part of its series.
  assert.match((await claude.call('read', { ref: ref(sync) })).text, /^Subject: "Weekly sync"$/m);
  await close(w);
});

test('her assistant finds an event by words, and reads it with who’s invited, their answers, its Meet link and its text', async () => {
  const w = await world();
  const { account, ref, claude, calendar } = w;
  const events = calendarOf(account);
  const found = await claude.call('search', { query: 'Northwind budget' });
  assert.ok(!found.failed, found.text);
  assert.match(found.text, new RegExp(`## Event in the user's calendar ${account.address.replace(/\./g, '\\.')}\\nFound live`));
  assert.ok(found.text.includes(`- Organized by "Gunnar Lie" <gunnar@northwind.test>, 2027-01-05 11:00, subject "Northwind budget review" (${ref(events.review)})`), found.text);

  const read = await claude.call('read', { ref: ref(events.review) });
  for (const line of [
    `# Event in the user's calendar ${account.address}`,
    'Subject: "Northwind budget review"',
    'Starts: 2027-01-05 11:00',
    'Ends: 2027-01-05 12:00',
    'Where: "Northwind, floor 3"',
    'Organizer: "Gunnar Lie" <gunnar@northwind.test>',
    `Accepted: "Ana Berg" <${account.address}>`,
    'Declined: "Cara Lund" <cara@acme.test>',
    'The user\'s answer: "accepted"',
  ]) assert.ok(read.text.includes(line), `${line}\n\n${read.text}`);
  assert.doesNotMatch(read.text, /Its own time zone/);
  // Google Calendar keeps its text as HTML, which Homing reads as text.
  assert.match(read.text, /```event\nHi all,\nWe agree the Northwind budget for 2027 stays at NOK 2 million unless the board says otherwise\.\n```/);

  const [first] = google.occurrences(account, events.sync);
  const sync = (await claude.call('read', { ref: ref(first) })).text;
  for (const line of ['Accepted: "Cara Lund" <cara@acme.test>', 'Tentatively accepted: "Ben Ek" <ben@beta.test>', 'Not answered: "Gunnar Lie" <gunnar@northwind.test>', 'The user\'s answer: "they organize it"']) {
    assert.ok(sync.includes(line), `${line}\n\n${sync}`);
  }
  assert.match(sync, /^Meet link: "https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}"$/m);
  // Each use is recorded, through the calendar.
  const uses = await admin`select operation from connection_uses where place_id = ${calendar} order by used_at`;
  assert.deepEqual(uses.map((use) => use.operation), ['search', 'read', 'read']);
  // Gone from her calendar, as Google still gives one deleted, it reads as gone.
  google.deleteInCalendar(account, events.call);
  assert.deepEqual(await claude.call('read', { ref: ref(events.call) }), { failed: true, text: `That event isn't in the user's calendar ${account.address} any more.` });
  await close(w);
});

test('a personal account’s calendar is searched by words too', async () => {
  const account = googleAccount('Ana');
  const w = await world({ account });
  const events = calendarOf(account);
  const context = (await w.claude.call('context', { request: 'My week', space: `space:${w.acme}` })).text;
  assert.ok(context.includes(`The user's calendar ${account.address} in Acme (space:${w.acme}) is connected to Homing: \`search\` here also searches it live`), context);
  assert.doesNotMatch(context, /doesn't look for words in it/);
  const found = await w.claude.call('search', { query: 'Northwind budget' });
  assert.ok(found.text.includes(`subject "Northwind budget review" (${w.ref(events.review)})`), found.text);
  assert.match(agendaIn((await w.claude.call('search', week)).text), /"Northwind budget review"/);
  await close(w);
});

test('a private event shows only that it is, and when; one with someone never read only that Ana is busy; Google never gives Homing their text', async () => {
  const w = await world();
  const { ana, acme, account, ref, claude } = w;
  const events = calendarOf(account);
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'spam.test' } })).failed);

  const agenda = agendaIn((await claude.call('search', week)).text);
  assert.ok(agenda.includes(`- 2027-01-06 15:00 to 16:00: private, id ${events.dentist}`), agenda);
  assert.ok(agenda.includes('- 2027-01-07 12:00 to 13:00: busy\n'), agenda);
  for (const withheld of ['Dentist', 'root canal', 'Growth hacking', 'Spammy', 'spam.test', events.webinar]) assert.ok(!agenda.includes(withheld), withheld);
  // Searching finds neither, so not even that they match, with days or without.
  for (const query of ['dentist', 'growth hacking', 'Spammy']) {
    assert.doesNotMatch((await claude.call('search', { query })).text, /Event in the user's calendar/);
    assert.match(agendaIn((await claude.call('search', { query, ...week })).text), /^Nothing in it from 2027-01-04 to 2027-01-10 has every word of /m);
  }
  // Read by reference, each shows only when it is, and why.
  const dentist = (await claude.call('read', { ref: ref(events.dentist) })).text;
  assert.match(dentist, /The event is private, so Homing shows only that it is, and when\./);
  assert.match(dentist, /^Starts: 2027-01-06 15:00$/m);
  const webinar = (await claude.call('read', { ref: ref(events.webinar) })).text;
  assert.match(webinar, /never-read list of the user's mailbox, so Homing shows only that the user is busy then/);
  for (const text of [dentist, webinar]) for (const withheld of ['Dentist', 'Hansen', 'Growth', 'Spammy', 'Subject:', 'Organizer:']) assert.ok(!text.includes(withheld), `${withheld}\n${text}`);
  // Homing never asked Google for the text of either.
  assert.ok(!google.textsGiven.includes(events.dentist) && !google.textsGiven.includes(events.webinar), JSON.stringify(google.textsGiven));
  // Keeping one keeps only when it is.
  assert.ok(!(await claude.call('remember', { space: `space:${acme}`, text: 'Ana is away Wednesday afternoon', sources: [{ reference: ref(events.dentist) }] })).failed);
  const [kept] = await admin<{ excerpt: string }[]>`select excerpt from sources where private_to = ${ana.id} and reference = ${ref(events.dentist)}`;
  assert.equal(kept.excerpt, 'When: 2027-01-06 14:00 to 15:00 UTC (its own time zone: "Europe/Oslo")\nPrivate');
  await close(w);
});

describe('what waits in her calendar', () => {
  test('what’s left today and the invitations she hasn’t answered, a series once, never her own or one its organizer cancelled', async () => {
    const w = await world();
    const { account, me, calendar, claude } = w;
    const benAccount = googleAccount('Ben', 'beta.test');
    google.open(benAccount);
    const now = Date.now();
    const today = wallTime(new Date(now), oslo).slice(0, 10);
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const [dayEnds, half] = [midnightIn(tomorrow, oslo).getTime(), midnightIn(tomorrow, oslo).getTime() + 8.5 * 3_600_000];
    const minutes = (n: number) => n * 60_000;
    // Her own block, on now, and a private appointment; the rest of today until midnight; a daily standup from tomorrow and a
    // kickoff Ben invited her to; a review Cara invited her to, then cancelled; and her own meeting with Cara.
    google.schedule(account, { subject: 'Work on the Beta offer', start: new Date(now - minutes(30)), end: new Date(Math.min(now + minutes(60), dayEnds)), organizer: me });
    google.schedule(account, { subject: 'Doctor', start: new Date(now - minutes(10)), end: new Date(Math.min(now + minutes(20), dayEnds)), organizer: me, private: true });
    google.invite(benAccount, { subject: 'Daily standup', start: new Date(half), end: new Date(half + minutes(15)), attendees: [{ ...me }], daily: 10 });
    google.invite(benAccount, { subject: 'Kickoff planning', start: new Date(half + minutes(48 * 60)), end: new Date(half + minutes(49 * 60)), attendees: [{ ...me }] });
    const review = google.invite(benAccount, { subject: 'Launch review', start: new Date(half + minutes(72 * 60)), end: new Date(half + minutes(73 * 60)), attendees: [{ ...me }] });
    google.deleteInCalendar(benAccount, review);
    assert.equal(google.event(account, review)!.status, 'cancelled');
    google.schedule(account, { subject: 'One-to-one with Cara', start: new Date(half + minutes(24 * 60)), end: new Date(half + minutes(25 * 60)), organizer: me, attendees: [{ ...cara }] });

    const context = (await claude.call('context', { request: 'What is waiting for me?' })).text;
    const line = context.split('\n').find((one) => one.startsWith(`- Calendar ${account.address} in Acme:`))!;
    assert.ok(line, context);
    assert.match(line, /: 2 events left today: /);
    assert.ok(line.includes('"Work on the Beta offer", nobody invited; ') && / private\. /.test(line), line);
    assert.ok(line.includes(`\`search\` with \`from\` set to ${today} and \`place\` set to place:${calendar} lists everything in it then, with ids. 2 invitations the user hasn't answered`), line);
    assert.ok(line.includes(`"Daily standup", organized by "Ben Berg" <${benAccount.address}>, recurring; `) && line.includes(`"Kickoff planning", organized by "Ben Berg" <${benAccount.address}>.`), line);
    for (const left of ['Doctor', 'Launch review', 'One-to-one']) assert.ok(!line.includes(left), `${left}\n${line}`);
    // What's on today, as a search lists it, in her own time zone.
    const onToday = eventsIn((await claude.call('search', { from: today })).text);
    assert.equal(onToday.length, 2, onToday.join('\n'));
    assert.ok(onToday.some((one) => one.includes('"Work on the Beta offer"')) && onToday.some((one) => one.includes(': private, id ')), onToday.join('\n'));
    await close(w);
  });
});

describe('when Google answers badly, slowly or not at all', () => {
  test('an agenda says Google didn’t answer, never what it may have given, and her mail still comes', async () => {
    const w = await world();
    const { account, claude } = w;
    calendarOf(account);
    google.deliver(account, { from: gunnar, to: [w.me], subject: 'Northwind week', html: '<p>See you.</p>', at: at('2027-01-05T09:00:00') });
    for (const how of ['not JSON', 'cut short', 'not what Google documents'] as const) {
      google.answerBadly(account, how, /^GET \/calendar\//);
      const tried = await claude.call('search', week);
      assert.ok(!tried.failed, tried.text);
      assert.match(tried.text, new RegExp(`Google didn't answer for the user's calendar ${account.address.replace(/\./g, '\\.')}`), `${how}\n${tried.text}`);
      assert.doesNotMatch(tried.text, /Weekly sync/);
      assert.match(tried.text, /"Northwind week"/);
    }
    google.answerBadly(account);

    // Asked to wait longer than Homing waits, a search says how long.
    google.outage(account, 429, 30, { only: /^GET \/calendar\// });
    const limited = await claude.call('search', { query: 'Northwind' });
    assert.ok(limited.text.includes(`Google didn't answer for the user's calendar ${account.address}, so this leaves it out. Try again later. Google asked Homing to wait 30 seconds, so ask again after that.`), limited.text);
    // Asked to wait a moment, an agenda, which has the time for it, waits and asks once more.
    google.outage(account, 'rate limited', 1, { only: /^GET \/calendar\//, times: 1 });
    assert.equal(eventsIn((await claude.call('search', week)).text).length, 7);
    google.outage(account, 0);

    // Slower than a search gives a place, it's left out, saying how to reach it with more time.
    google.slow(account, 3_000);
    const slow = await claude.call('search', { query: 'Northwind' });
    const waiting = (await claude.call('context', { request: 'What is waiting for me?' })).text;
    google.slow(account, 0);
    assert.ok(slow.text.includes(`The user's calendar ${account.address} didn't answer within 2.5 seconds, so this leaves it out. Try again in a moment.`), slow.text);
    assert.ok(waiting.includes(`- Calendar ${account.address} in Acme didn't answer within 2.5 seconds, so this leaves it out: \`search\` with \`from\` set to `), waiting);
    await close(w);
  });
});

test('Cara and her assistant get nothing of Ana’s calendar, and Google isn’t asked', async () => {
  const w = await world();
  const { acme, account, ref, carasClaude, claude } = w;
  const events = calendarOf(account);
  const asked = google.asked.calendar;
  assert.doesNotMatch((await carasClaude.call('search', { query: 'Northwind budget' })).text, /calendar|Northwind budget review/);
  for (const space of [undefined, `space:${acme}`]) assert.doesNotMatch((await carasClaude.call('context', { request: 'My week', ...(space && { space }) })).text, /calendar|act for the user/);
  const theirs = await carasClaude.call('read', { ref: ref(events.review) });
  assert.deepEqual(theirs, await carasClaude.call('read', { ref: `google:${crypto.randomUUID()}:${events.review}` }));
  assert.deepEqual(theirs, { failed: true, text: 'There is no email or event with that reference that you can see.' });
  const days = await carasClaude.call('search', { ...week, space: `space:${acme}` });
  assert.ok(!days.text.includes(account.address) && !days.text.includes('Northwind'), days.text);
  assert.equal(google.asked.calendar, asked, 'Google wasn’t asked anything');
  assert.ok((await claude.call('read', { ref: ref(events.review) })).text.includes('Northwind budget review'));
  await close(w);
});
