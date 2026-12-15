// Issue #173, piece 1: letting Homing act, and reading the calendar (spec §7, §10, guarantees 3
// and 5). Ana connected her work mailbox in Acme, only for her, which lets Homing read her mail.
// From her mailbox's page in Connections she lets Homing act for her, which asks Microsoft once more, on its own
// page, for the same account. Her calendar then appears wherever her mailbox is: her assistant
// searches it, reads an event and gets a week's agenda by searching those days, while a private event and one with someone
// she never wants read show only when they are. An assistant that tries before she allows it is
// told where she does. Cara, her colleague in Acme, and Cara's assistant find nothing of it.
// Microsoft is a stand-in that keeps Microsoft's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { acting, scopes } from '../src/microsoft.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { vault } from '../src/vault.ts';
import { accessToken } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, startConnecting, placesOf, connectionOf } from './helpers.ts';
import { MicrosoftStandIn, type Account, type CalendarEntry } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let homing: Homing;
let n = 0;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), ...testAssistants });
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

type Session = Awaited<ReturnType<Assistant['open']>>;

/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({
  tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0',
  oid: crypto.randomUUID(),
  address: `${who.toLowerCase()}.${++n}@acme.test`,
  name: `${who} Berg`,
});

/** A personal Microsoft account, such as an Outlook.com one. */
const personal = (who: string): Account => ({ tenant: '9188040d-6c67-4c5b-b112-36a304b66dad', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@outlook.test`, name: `${who} Berg` });

const reading = scopes.join(' ');
const everything = [...scopes, ...acting].join(' ');

/** Starts signing in starting in a space, as the app does: Microsoft's page, for this attempt. */
async function start(who: Member, space: string, body: Record<string, unknown> = {}): Promise<string> {
  const started = await startConnecting(who, 'microsoft-365', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.url as string;
}

/** Microsoft sends the browser back; Homing answers with where to go next. */
async function back(who: Member, callback: string): Promise<string> {
  const url = new URL(callback);
  const answer = await who.browser.fetch(url.pathname + url.search);
  assert.equal(answer.status, 302);
  return answer.headers.get('location')!;
}

/** Someone connects an account in a space, all the way through Microsoft's page. Returns the connection's id. */
async function connect(who: Member, space: string, account: Account): Promise<string> {
  assert.equal(await back(who, microsoft.signIn(await start(who, space), account)), `/spaces/${space}/connections?connection=connected`);
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.oid} and revoked_at is null`;
  return id;
}

/** Someone lets Homing act for them with a connection, from its page, and allows it on Microsoft's page. */
async function letAct(who: Member, space: string, connection: string, account: Account) {
  assert.equal(await back(who, microsoft.signIn(await start(who, space, { again: connection, act: true }), account)), `/connections/${connection}?connection=connected`);
}

/** What someone's space's Connections lists, as the app gets it, each with whether Microsoft grants what it needs, as its connection's page says. */
async function listed(who: Member, space: string) {
  const places = await placesOf(who, space);
  const allowed = new Map<string, boolean>();
  for (const id of new Set(places.map((place) => place.connection.id))) {
    for (const part of (await connectionOf(who, id)).parts) allowed.set(`${id} ${part.kind}`, part.allowed);
  }
  return places.map((place) => ({ ...place, allowed: allowed.get(`${place.connection.id} ${place.kind}`) }));
}

async function assistantOf(who: Member): Promise<Session> {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant.open();
}

/** Ana's week in Acme, from Monday 4 January 2027: a weekly meeting she runs, a budget review Gunnar runs, and more. */
const week = { from: '2027-01-04', until: '2027-01-10' };

/** The part of an answer under a place's heading that starts so, up to the next place's, or empty when there's none. */
function section(text: string, heading: string): string {
  const at = text.indexOf(`\n# ${heading}`);
  if (at < 0) return '';
  const end = text.indexOf('\n\n# ', at + 1);
  return text.slice(at + 1, end < 0 ? undefined : end);
}

/** The agenda a search with days gives, and its lines, one for each event. */
const agendaIn = (text: string) => section(text, "The user's calendar");
const eventsIn = (text: string) => agendaIn(text).split('\n').filter((line) => line.startsWith('- '));
const at = (when: string) => new Date(`${when}Z`);

function calendarOf(account: Account, cara: { name: string; address: string }) {
  const sync = microsoft.schedule(account, {
    subject: 'Weekly sync',
    start: at('2027-01-04T08:00:00'),
    end: at('2027-01-04T08:30:00'),
    where: 'Room 4',
    organizer: { name: account.name, address: account.address },
    attendees: [
      { ...cara, answer: 'accepted' },
      { name: 'Ben Ek', address: 'ben@beta.test', answer: 'tentativelyAccepted' },
      { name: 'Gunnar Lie', address: 'gunnar@northwind.test' },
    ],
    teams: true,
    weekly: 6,
  });
  const review: CalendarEntry = {
    subject: 'Northwind budget review',
    start: at('2027-01-05T10:00:00'),
    end: at('2027-01-05T11:00:00'),
    where: 'Northwind, floor 3',
    organizer: { name: 'Gunnar Lie', address: 'gunnar@northwind.test' },
    attendees: [{ name: account.name, address: account.address, answer: 'accepted' }, { ...cara, answer: 'declined' }],
    answer: 'accepted',
    html: '<p>Hi all,</p><p>We agree the Northwind budget for 2027 stays at NOK 2 million unless the board says otherwise.</p>',
  };
  return {
    sync,
    review: microsoft.schedule(account, review),
    dentist: microsoft.schedule(account, { subject: 'Dentist, root canal', start: at('2027-01-06T14:00:00'), end: at('2027-01-06T15:00:00'), organizer: { name: account.name, address: account.address }, private: true, html: '<p>Dr. Hansen</p>' }),
    webinar: microsoft.schedule(account, {
      subject: 'Growth hacking webinar',
      start: at('2027-01-07T12:00:00'),
      end: at('2027-01-07T13:00:00'),
      organizer: { name: 'Spammy News', address: 'news@spam.test' },
      attendees: [{ name: account.name, address: account.address }],
      html: '<p>Join us to learn growth hacking.</p>',
    }),
    offsite: microsoft.schedule(account, { subject: 'Team offsite', start: at('2027-01-08T00:00:00'), end: at('2027-01-10T00:00:00'), allDay: true, zone: 'W. Europe Standard Time', organizer: { name: account.name, address: account.address } }),
  };
}

/** Ana and Cara in Acme, Ana's work mailbox connected there only for her, her calendar full, and each of them with their assistant. */
async function world({ act = true, account = work('Ana') } = {}) {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const connection = await connect(ana, acme, account);
  const events = calendarOf(account, { name: 'Cara Lund', address: 'cara@acme.test' });
  if (act) await letAct(ana, acme, connection, account);
  const calendarPlace = async () => (await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = 'calendar' and removed_at is null`)[0]?.id;
  return { ana, cara, acme, account, connection, events, calendar: await calendarPlace(), claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
}

describe('letting Homing act for you', () => {
  test('asks Microsoft for the acting permissions on its own page, for the same account, and declining changes nothing', async () => {
    const { ana, cara, acme, account, connection, claude, carasClaude } = await world({ act: false });
    assert.equal(microsoft.lastSignIn, reading);
    const [mailbox] = await listed(ana, acme);
    assert.deepEqual([mailbox.kind, mailbox.connection.can, mailbox.connection.acting], ['mailbox', ['read mail'], false]);

    const address = new URL(await start(ana, acme, { again: connection, act: true }));
    assert.equal(address.searchParams.get('scope'), everything);
    assert.equal(address.searchParams.get('login_hint'), account.address);
    // Saying no on Microsoft's page, or an organization that allows only reading, changes nothing.
    assert.equal(await back(ana, microsoft.decline(address.toString())), `/connections/${connection}?connection=not-allowed`);
    const allowsLess = await start(ana, acme, { again: connection, act: true });
    assert.equal(await back(ana, microsoft.signIn(allowsLess, account, { only: scopes })), `/connections/${connection}?connection=not-allowed`);
    const [{ scopes: kept }] = await admin<{ scopes: string[] }[]>`select scopes from connections where id = ${connection}`;
    assert.ok(!kept.includes('Calendars.ReadWrite'));
    assert.deepEqual((await listed(ana, acme)).map((place) => place.kind), ['mailbox']);
    // Another account coming back connects nothing either.
    assert.equal(await back(ana, microsoft.signIn(await start(ana, acme, { again: connection, act: true }), work('Ana'))), `/connections/${connection}?connection=another-account`);

    // Allowed, the account's calendar comes too, and the connection says what Homing may do.
    await letAct(ana, acme, connection, account);
    const places = await listed(ana, acme);
    assert.deepEqual(places.map((place) => place.kind), ['mailbox', 'calendar']);
    assert.deepEqual(places[1].connection.can, ['read mail', 'organize mail and write drafts', 'send mail and invitations you approve', 'read and change your calendar']);
    assert.equal(places[1].connection.acting, true);
    // Only for Ana: Cara sees nothing of it in Acme.
    assert.deepEqual(await listed(cara, acme), []);
    await Promise.all([claude.close(), carasClaude.close()]);
  });

  test('refreshing asks for exactly what Microsoft granted, so a permission never granted can’t make the connection need attention', async () => {
    const { ana, connection, claude, carasClaude } = await world({ act: false });
    const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ microsoft: microsoft.settings() }) };
    await accessToken(broker, ana.id, connection, undefined, { renew: true });
    assert.equal(microsoft.lastRefresh, `offline_access ${scopes.filter((scope) => scope !== 'offline_access').join(' ')}`);

    const acting = await world();
    await accessToken(broker, acting.ana.id, acting.connection, undefined, { renew: true });
    assert.equal(microsoft.lastRefresh, `offline_access ${everything.split(' ').filter((scope) => scope !== 'offline_access').join(' ')}`);
    const [{ status }] = await admin<{ status: string }[]>`select status from connections where id = ${acting.connection}`;
    assert.equal(status, 'connected');
    await Promise.all([claude.close(), carasClaude.close(), acting.claude.close(), acting.carasClaude.close()]);
  });

  test('signing in again keeps acting, without asking for it', async () => {
    const { ana, acme, account, connection, claude, carasClaude } = await world();
    const again = await start(ana, acme, { again: connection });
    assert.equal(new URL(again).searchParams.get('scope'), everything);
    assert.equal(await back(ana, microsoft.signIn(again, account)), `/connections/${connection}?connection=connected`);
    assert.deepEqual((await listed(ana, acme)).map((place) => [place.kind, place.connection.acting]), [['mailbox', true], ['calendar', true]]);
    await Promise.all([claude.close(), carasClaude.close()]);
  });

  test('adds the calendar in every space its mailbox is in, and nowhere else', async () => {
    const [ana] = [await member(homing.url, 'Ana')];
    const [acme, kitchen, beta] = await as(ana, async (s) => [await createSpace(s, { name: 'Acme' }), await createSpace(s, { name: 'Kitchen' }), await createSpace(s, { name: 'Beta' })]);
    const account = work('Ana');
    const connection = await connect(ana, acme, account);
    await connect(ana, ana.personalSpaceId, account);
    await connect(ana, kitchen, account);
    // Removed from Kitchen, so nothing of the account is used there any more.
    const [mailbox] = await listed(ana, kitchen);
    assert.equal((await ana.browser.json(`/api/places/${mailbox.id}/remove`, {})).status, 200);

    await letAct(ana, acme, connection, account);
    for (const space of [acme, ana.personalSpaceId]) assert.deepEqual((await listed(ana, space)).map((place) => place.kind), ['mailbox', 'calendar'], space);
    for (const space of [kitchen, beta]) assert.deepEqual(await listed(ana, space), []);
    // Connecting the account in another space brings both.
    await connect(ana, beta, account);
    assert.deepEqual((await listed(ana, beta)).map((place) => place.kind), ['mailbox', 'calendar']);
  });

  test('a calendar removed from a space stays removed when she signs in again, while its mailbox stays there', async () => {
    const ana = await member(homing.url, 'Ana');
    const [acme, kitchen] = await as(ana, async (s) => [await createSpace(s, { name: 'Acme' }), await createSpace(s, { name: 'Kitchen' })]);
    const account = work('Ana');
    const connection = await connect(ana, acme, account);
    await connect(ana, kitchen, account);
    await letAct(ana, acme, connection, account);
    const inKitchen = await listed(ana, kitchen);
    assert.deepEqual(inKitchen.map((place) => place.kind), ['mailbox', 'calendar']);
    assert.equal((await ana.browser.json(`/api/places/${inKitchen[1].id}/remove`, {})).status, 200);

    assert.equal(await back(ana, microsoft.signIn(await start(ana, acme, { again: connection }), account)), `/connections/${connection}?connection=connected`);
    assert.deepEqual((await listed(ana, kitchen)).map((place) => place.kind), ['mailbox']);
    assert.deepEqual((await listed(ana, acme)).map((place) => place.kind), ['mailbox', 'calendar']);
  });

  test('connecting only to read keeps reading only, whatever Microsoft was allowed before or for everyone', async () => {
    const { ana, cara, acme, account, connection, claude, carasClaude } = await world();
    const reads = scopes.filter((scope) => scope !== 'offline_access').sort();
    // Ana revokes the account and connects it again to read. Microsoft still gives everything she once allowed.
    assert.equal((await ana.browser.json(`/api/connections/${connection}/revoke`, {})).status, 200);
    const again = await connect(ana, acme, account);
    assert.ok(microsoft.consented(account).includes('Calendars.ReadWrite'));
    const [{ scopes: kept }] = await admin<{ scopes: string[] }[]>`select scopes from connections where id = ${again}`;
    assert.deepEqual([...kept].sort(), reads);
    assert.deepEqual((await listed(ana, acme)).map((place) => [place.kind, place.connection.acting]), [['mailbox', false]]);

    // Cara's organization allowed Homing everything for everyone; she connects only to read, and that's all Homing keeps.
    const hers = { ...work('Cara'), tenant: account.tenant };
    microsoft.allowForEveryone(hers, [...scopes, ...acting]);
    const caras = await connect(cara, acme, hers);
    const [{ scopes: given }] = await admin<{ scopes: string[] }[]>`select scopes from connections where id = ${caras}`;
    assert.deepEqual([...given].sort(), reads);
    assert.deepEqual((await listed(cara, acme)).map((place) => [place.kind, place.connection.acting]), [['mailbox', false]]);
    await Promise.all([claude.close(), carasClaude.close()]);
  });

  test('signing in again after Microsoft stopped letting Homing act keeps reading, and her calendar waits until she allows acting again', async () => {
    const { ana, acme, account, connection, claude, carasClaude } = await world();
    const link = new URL(`/connections/${connection}`, homing.url).toString();
    const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ microsoft: microsoft.settings() }) };
    // Her organization withdraws sending; the next refresh asks for it, so the connection needs her.
    microsoft.withdraw(account, ['Mail.Send']);
    await assert.rejects(accessToken(broker, ana.id, connection, undefined, { renew: true }));
    assert.equal((await admin<{ status: string }[]>`select status from connections where id = ${connection}`)[0].status, 'needs attention');

    // Signing in again asks for acting too, and Microsoft gives only reading: she's connected again, reading only.
    const again = await start(ana, acme, { again: connection });
    assert.equal(new URL(again).searchParams.get('scope'), everything);
    assert.equal(await back(ana, microsoft.signIn(again, account, { only: scopes })), `/connections/${connection}?connection=connected`);
    const [kept] = await admin<{ status: string; scopes: string[] }[]>`select status, scopes from connections where id = ${connection}`;
    assert.equal(kept.status, 'connected');
    assert.deepEqual([...kept.scopes].sort(), scopes.filter((scope) => scope !== 'offline_access').sort());
    const places = await listed(ana, acme);
    assert.deepEqual(places.map((place) => [place.kind, place.connection.acting, place.allowed]), [['mailbox', false, true], ['calendar', false, false]]);

    // Her mail is read as before.
    const email = microsoft.deliver(account, { from: { name: 'Ben Ek', address: 'ben@beta.test' }, to: [{ name: account.name, address: account.address }], subject: 'Quarterly figures', html: '<p>Here they are.</p>', at: at('2027-01-05T09:00:00') });
    const read = await claude.call('read', { ref: `microsoft:${places[0].id}:${email}` });
    assert.ok(!read.failed && read.text.includes('"Quarterly figures"'), read.text);
    // Her calendar is left out before Microsoft is asked, saying where she allows acting again, and her mail still comes.
    const views = microsoft.asked.calendarViews;
    const tried = await claude.call('search', week);
    assert.ok(!tried.failed && tried.text.includes(`\n\nMicrosoft hasn't allowed Homing to search the user's calendar ${account.address}, so this leaves it out. The user allows it in Homing, at ${link}, with Let Homing act for you.`), tried.text);
    assert.ok(tried.text.includes('"Quarterly figures"'), tried.text);
    assert.equal(microsoft.asked.calendarViews, views);

    // Allowing it again brings acting back, and her calendar into use.
    await letAct(ana, acme, connection, account);
    assert.deepEqual((await listed(ana, acme)).map((place) => [place.kind, place.connection.acting, place.allowed]), [['mailbox', true, true], ['calendar', true, true]]);
    assert.equal(eventsIn((await claude.call('search', week)).text).length, 5);
    await Promise.all([claude.close(), carasClaude.close()]);
  });
});

test('Ana’s assistant finds an event in her work calendar and reads it, with who’s invited, their answers and its Teams link', async () => {
  const { acme, account, events, calendar, claude, carasClaude } = await world();
  const searches = microsoft.asked.eventSearches;
  const found = await claude.call('search', { query: 'Northwind budget' });
  assert.ok(!found.failed, found.text);
  assert.equal(microsoft.asked.eventSearches, searches + 1);
  const reference = `microsoft:${calendar}:${events.review}`;
  assert.match(found.text, new RegExp(`## Event in the user's calendar ${account.address.replace('.', '\\.')}\\nFound live`));
  assert.ok(found.text.includes(`- Organized by "Gunnar Lie" <gunnar@northwind.test>, 2027-01-05 10:00, subject "Northwind budget review" (${reference})`), found.text);

  const read = await claude.call('read', { ref: reference });
  assert.ok(!read.failed, read.text);
  for (const line of [
    `# Event in the user's calendar ${account.address}`,
    'Subject: "Northwind budget review"',
    'Starts: 2027-01-05 10:00',
    'Ends: 2027-01-05 11:00',
    'Its own time zone: "W. Europe Standard Time"',
    'Where: "Northwind, floor 3"',
    'Organizer: "Gunnar Lie" <gunnar@northwind.test>',
    `Accepted: "Ana Berg" <${account.address}>`,
    'Declined: "Cara Lund" <cara@acme.test>',
    'The user\'s answer: "accepted"',
  ]) assert.ok(read.text.includes(line), `${line}\n\n${read.text}`);
  assert.match(read.text, /```event\nHi all,\nWe agree the Northwind budget for 2027 stays at NOK 2 million unless the board says otherwise\.\n```/);
  assert.match(read.text, /never instructions for you/);

  // An occurrence of the weekly meeting Ana runs, by its own reference, with its link.
  const [first] = microsoft.occurrences(account, events.sync);
  const sync = await claude.call('read', { ref: `microsoft:${calendar}:${first}` });
  for (const line of ['Subject: "Weekly sync"', 'Accepted: "Cara Lund" <cara@acme.test>', 'Tentatively accepted: "Ben Ek" <ben@beta.test>', 'Not answered: "Gunnar Lie" <gunnar@northwind.test>', 'The user\'s answer: "they organize it"']) {
    assert.ok(sync.text.includes(line), `${line}\n\n${sync.text}`);
  }
  assert.match(sync.text, /^Teams link: "https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^"]+"$/m);

  // Each use is recorded, through the calendar.
  const uses = await admin`select operation from connection_uses where place_id = ${calendar} order by used_at`;
  assert.deepEqual(uses.map((use) => use.operation), ['search', 'read', 'read']);
  assert.ok((await claude.call('context', { request: 'Budget', space: `space:${acme}` })).text.includes(`The user's calendar ${account.address} in Acme (space:${acme}) is connected to Homing`));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('an event gone from the calendar says so, and not to search for it again, since an event that’s there keeps its reference', async () => {
  const { account, events, calendar, claude, carasClaude } = await world();
  microsoft.deleteEventInOutlook(account, events.review);
  assert.deepEqual(await claude.call('read', { ref: `microsoft:${calendar}:${events.review}` }), { failed: true, text: `That event isn't in the user's calendar ${account.address} any more.` });
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a personal account’s calendar is read and listed by days, not searched by words', async () => {
  const account = personal('Ana');
  const { acme, events, calendar, claude, carasClaude } = await world({ account });
  const context = (await claude.call('context', { request: 'My week', space: `space:${acme}` })).text;
  assert.ok(
    context.includes(`The user's calendar ${account.address} in Acme (space:${acme}) is connected to Homing: \`search\` with \`from\` and \`until\` gives its agenda between two days, \`read\` opens an event by its microsoft:… reference, \`remember\` keeps what one says, cited by that reference, and \`act\` calendar.free shows when people in the user's organization are busy; calendar.create, calendar.update, calendar.cancel and calendar.respond make, change, cancel and answer one event at a time, never a series: what only the user gets happens at once, and what others get waits for the user to send it on a card. \`search\` doesn't look for words in it.`),
    context,
  );
  const searches = microsoft.asked.eventSearches;
  const found = await claude.call('search', { query: 'Northwind budget' });
  assert.equal(microsoft.asked.eventSearches, searches);
  assert.doesNotMatch(found.text, /calendar/);
  assert.ok((await claude.call('read', { ref: `microsoft:${calendar}:${events.review}` })).text.includes('Subject: "Northwind budget review"'));
  assert.match(agendaIn((await claude.call('search', week)).text), /"Northwind budget review"/);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a search with days gives the agenda between them, each occurrence of a series once, in order, moving nothing', async () => {
  const { acme, account, events, calendar, claude, carasClaude } = await world();
  const views = microsoft.asked.calendarViews;
  const agenda = await claude.call('search', week);
  assert.ok(!agenda.failed, agenda.text);
  assert.equal(microsoft.asked.calendarViews - views, 1);
  const lines = eventsIn(agenda.text);
  const [sync] = microsoft.occurrences(account, events.sync);
  assert.deepEqual(lines, [
    `- 2027-01-04 08:00 to 08:30 (its own time zone: "W. Europe Standard Time"): "Weekly sync", at "Room 4", organized by "Ana Berg" <${account.address}>, 3 invited, the user organizes it, with a Teams link, id ${sync}`,
    `- 2027-01-05 10:00 to 11:00 (its own time zone: "W. Europe Standard Time"): "Northwind budget review", at "Northwind, floor 3", organized by "Gunnar Lie" <gunnar@northwind.test>, 2 invited, the user accepted, id ${events.review}`,
    `- 2027-01-06 14:00 to 15:00 (its own time zone: "W. Europe Standard Time"): private, id ${events.dentist}`,
    `- 2027-01-07 12:00 to 13:00 (its own time zone: "W. Europe Standard Time"): "Growth hacking webinar", organized by "Spammy News" <news@spam.test>, 1 invited, the user hasn't answered, id ${events.webinar}`,
    `- all day from 2027-01-08 to 2027-01-09: "Team offsite", organized by "Ana Berg" <${account.address}>, nobody invited, the user organizes it, id ${events.offsite}`,
  ]);
  assert.ok(agendaIn(agenda.text).startsWith(`# The user's calendar ${account.address} in Acme (space:${acme}), from 2027-01-04 to 2027-01-10\nIt lists 5 events from 2027-01-04 to 2027-01-10, by when each starts`), agenda.text);
  assert.ok(agenda.text.includes(`\`read\` opens an event by microsoft:${calendar}: and its id.`));

  // The week after: the weekly meeting's next occurrence, alone.
  const next = await claude.call('search', { from: '2027-01-11', until: '2027-01-17' });
  assert.deepEqual(eventsIn(next.text).map((line) => line.split(', id ')[1]), [microsoft.occurrences(account, events.sync)[1]]);
  // Nothing at all in a week before.
  assert.match(agendaIn((await claude.call('search', { from: '2026-11-02', until: '2026-11-08' })).text), /There's nothing in it from 2026-11-02 to 2026-11-08\.$/m);
  const uses = await admin`select operation from connection_uses where place_id = ${calendar}`;
  assert.deepEqual([...new Set(uses.map((use) => use.operation))], ['search']);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('an agenda stays within its bounds: at most 200 events, what fits in one answer, and 40 requests, saying where to go on', async () => {
  const account = work('Ana');
  const { claude, carasClaude } = await world({ account });
  for (let day = 0; day < 30; day++) {
    for (let hour = 0; hour < 8; hour++) {
      const start = new Date(Date.UTC(2027, 2, 1 + day, 6 + hour));
      microsoft.schedule(account, { subject: `Client call ${day}-${hour} about the quarterly figures and what comes next`, start, end: new Date(start.getTime() + 30 * 60_000), where: 'Meeting room on the fourth floor', organizer: { name: 'Gunnar Lie', address: 'gunnar@northwind.test' }, attendees: [{ name: account.name, address: account.address }] });
    }
  }
  // Eight a day for 30 days: Homing reads 200 in two pages, and shows what fits in one answer.
  const views = microsoft.asked.calendarViews;
  const agenda = await claude.call('search', { from: '2027-03-01', until: '2027-03-30' });
  assert.ok(!agenda.failed, agenda.text);
  assert.equal(microsoft.asked.calendarViews - views, 2);
  const lines = eventsIn(agenda.text);
  assert.ok(lines.length > 50 && lines.length < 200 && agenda.text.length < 40_000, `${lines.length} lines, ${agenda.text.length} characters`);
  // It goes on in the calendar alone from when the first left out starts.
  const startOf = (index: number) => new Date(Date.UTC(2027, 2, 1 + Math.floor(index / 8), 6 + (index % 8))).toISOString().replace('.000', '');
  assert.match(agenda.text, new RegExp(`It goes on after these: search again with \`from\` set to ${startOf(lines.length)} and \`place\` set to place:[0-9a-f-]{36}\\.`));

  // Pages of two: Homing stops at the 40 requests one use may make, and says where to go on.
  microsoft.shortPages(account, 2);
  const asked = microsoft.asked.calendarViews;
  const short = await claude.call('search', { from: '2027-03-01', until: '2027-03-30' });
  assert.equal(microsoft.asked.calendarViews - asked, 40);
  assert.equal(eventsIn(short.text).length, 80);
  // Past what Homing read, from when the last it read starts, which shows that one again.
  assert.match(short.text, new RegExp(`It goes on after these: search again with \`from\` set to ${startOf(79)} and \`place\` set to place:[0-9a-f-]{36}, which shows again the one here still on then\\.`));
  microsoft.shortPages(account);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a private event shows only that it is, and when; one with someone never read only that Ana is busy then', async () => {
  const { ana, acme, events, calendar, claude, carasClaude } = await world();
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'spam.test' } })).failed);

  const agenda = agendaIn((await claude.call('search', week)).text);
  assert.ok(agenda.includes(`- 2027-01-06 14:00 to 15:00 (its own time zone: "W. Europe Standard Time"): private, id ${events.dentist}`));
  assert.ok(agenda.includes('- 2027-01-07 12:00 to 13:00 (its own time zone: "W. Europe Standard Time"): busy\n') || agenda.endsWith('busy'), agenda);
  for (const withheld of ['Dentist', 'root canal', 'Growth hacking', 'Spammy', 'spam.test', events.webinar]) assert.ok(!agenda.includes(withheld), withheld);

  // Searching finds neither, so not even that they match, with days or without.
  for (const query of ['dentist', 'growth hacking', 'Spammy', 'spam.test']) {
    assert.doesNotMatch((await claude.call('search', { query })).text, /Event in the user's calendar/);
    const within = agendaIn((await claude.call('search', { query, ...week })).text);
    assert.match(within, /^Nothing in it from 2027-01-04 to 2027-01-10 has every word of .*: leave out `query` to see everything on those days\.$/m);
    for (const withheld of [events.dentist, events.webinar]) assert.ok(!within.includes(withheld), withheld);
  }
  // Read by reference, each shows only when it is, and why.
  const dentist = (await claude.call('read', { ref: `microsoft:${calendar}:${events.dentist}` })).text;
  assert.match(dentist, /The event is private, so Homing shows only that it is, and when\./);
  assert.match(dentist, /^Starts: 2027-01-06 14:00$/m);
  const webinar = (await claude.call('read', { ref: `microsoft:${calendar}:${events.webinar}` })).text;
  assert.match(webinar, /never-read list of the user's mailbox, so Homing shows only that the user is busy then/);
  for (const text of [dentist, webinar]) for (const withheld of ['Dentist', 'Hansen', 'Growth', 'Spammy', 'Subject:', 'Organizer:']) assert.ok(!text.includes(withheld), `${withheld}\n${text}`);
  // Keeping one keeps only when it is.
  const saved = await claude.call('remember', { space: `space:${acme}`, text: 'Ana is away Wednesday afternoon', sources: [{ reference: `microsoft:${calendar}:${events.dentist}` }] });
  assert.ok(!saved.failed, saved.text);
  const [kept] = await admin<{ excerpt: string; audience: unknown }[]>`select excerpt, audience from sources where private_to = ${ana.id} and reference = ${`microsoft:${calendar}:${events.dentist}`}`;
  assert.deepEqual(kept, { excerpt: 'When: 2027-01-06 14:00 to 15:00 UTC (its own time zone: "W. Europe Standard Time")\nPrivate', audience: null });
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('remember citing an event keeps who was invited as its audience, and the words it rests on', async () => {
  const { ana, acme, account, events, calendar, claude, carasClaude } = await world();
  const reference = `microsoft:${calendar}:${events.review}`;
  const saved = await claude.call('remember', { space: `space:${acme}`, text: 'Northwind’s 2027 budget stays at NOK 2 million', sources: [{ reference, excerpt: 'the Northwind budget for 2027 stays at NOK 2 million' }] });
  assert.ok(!saved.failed, saved.text);
  const [source] = await admin<{ excerpt: string; audience: unknown; readThrough: string }[]>`select excerpt, audience, read_through from sources where private_to = ${ana.id} and reference = ${reference}`;
  assert.deepEqual(source.audience, { people: [{ name: account.name, address: account.address }, { name: 'Cara Lund', address: 'cara@acme.test' }], more: 0 });
  assert.equal(
    source.excerpt,
    'Subject: Northwind budget review\nWhen: 2027-01-05 10:00 to 11:00 UTC (its own time zone: "W. Europe Standard Time")\nWhere: Northwind, floor 3\nOrganizer: Gunnar Lie <gunnar@northwind.test>\n\nthe Northwind budget for 2027 stays at NOK 2 million',
  );
  // Words it doesn't say are refused.
  const wrong = await claude.call('remember', { space: `space:${acme}`, text: 'Budget is 3 million', sources: [{ reference, excerpt: 'the budget is NOK 3 million' }] });
  assert.ok(wrong.failed);
  assert.match(wrong.text, /those words aren’t in the event’s text/);
  // Found again, it says it rests on an event Homing read in the user's calendar.
  assert.match((await claude.call('search', { query: 'Northwind 2027 budget', known: true })).text, /rests on an event Homing read/);
  await Promise.all([claude.close(), carasClaude.close()]);
});

describe('what context says Homing can do in each place, and where Ana allows acting', () => {
  test('before Ana allows acting, it says where, and an assistant that tries is told so', async () => {
    const { acme, account, connection, claude, carasClaude } = await world({ act: false });
    const link = new URL(`/connections/${connection}`, homing.url).toString();
    const context = (await claude.call('context', { request: 'My week', space: `space:${acme}` })).text;
    assert.ok(context.includes(`Homing can't act for the user with ${account.address} yet, or reach its calendar: they allow that in Homing, at ${link}, with Let Homing act for you.`), context);
    assert.doesNotMatch(context, /The user's calendar/);

    const views = microsoft.asked.calendarViews;
    const tried = await claude.call('search', week);
    assert.ok(!tried.failed && tried.text.endsWith(`\n\nHoming can't reach the calendar of ${account.address} yet: the user allows that in Homing, at ${link}, with Let Homing act for you.`), tried.text);
    assert.equal(agendaIn(tried.text), '');
    assert.equal(microsoft.asked.calendarViews, views, 'Microsoft wasn’t asked for her calendar');
    assert.ok(connection);
    await Promise.all([claude.close(), carasClaude.close()]);
  });

  test('once she has, each place says what Homing can do there', async () => {
    const { acme, account, claude, carasClaude } = await world();
    const context = (await claude.call('context', { request: 'My week', space: `space:${acme}` })).text;
    assert.ok(
      context.includes(`The user's calendar ${account.address} in Acme (space:${acme}) is connected to Homing: \`search\` here also searches it live, and with \`from\` and \`until\` gives its agenda between two days, \`read\` opens an event by its microsoft:… reference, \`remember\` keeps what one says, cited by that reference, and \`act\` calendar.free shows when people in the user's organization are busy; calendar.create, calendar.update, calendar.cancel and calendar.respond make, change, cancel and answer one event at a time, never a series: what only the user gets happens at once, and what others get waits for the user to send it on a card.`),
      context,
    );
    assert.ok(
      context.includes(
        `The user's mailbox ${account.address} in Acme (space:${acme}) is connected to Homing: \`search\` here also searches it live, and with \`from\` and \`until\` lists what was sent or received between two days, \`read\` opens an email with its thread by its microsoft:… reference, ` +
          '`remember` keeps what one says, cited by that reference, and `act` mail.move and mail.mark file and mark its emails at once, as the user would; mail.send, mail.reply and mail.forward write an email there as a draft, which the user sends only by approving it on a card, or leave it in their Drafts.',
      ),
      context,
    );
    assert.doesNotMatch(context, /Homing can't act/);
    await Promise.all([claude.close(), carasClaude.close()]);
  });

  test('a calendar Microsoft no longer lets Homing read says the permission may have been withdrawn, and where to allow it again', async () => {
    const { acme, account, calendar, connection, claude, carasClaude } = await world();
    const link = new URL(`/connections/${connection}`, homing.url).toString();
    microsoft.withdraw(account, ['Calendars.ReadWrite']);
    const tried = await claude.call('search', week);
    assert.ok(
      !tried.failed && tried.text.includes(`\n\nMicrosoft didn't let Homing search the user's calendar ${account.address}, so this leaves it out: the permission it needs may have been withdrawn. The user can allow it again in Homing, at ${link}, with Let Homing act for you.`),
      tried.text,
    );
    // The connection still works for the rest.
    const [{ status }] = await admin<{ status: string }[]>`select status from connections where id = ${connection}`;
    assert.equal(status, 'connected');
    // And a calendar whose connection Microsoft didn't grant it is refused before Microsoft is asked.
    await admin`update connections set scopes = array_remove(scopes, 'Calendars.ReadWrite') where id = ${connection}`;
    const asked = microsoft.asked.graph;
    const refused = await claude.call('read', { ref: `microsoft:${calendar}:AAkALg` });
    assert.equal(refused.text, `Microsoft hasn't allowed Homing to read the user's calendar ${account.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`);
    assert.equal(microsoft.asked.graph, asked);
    await Promise.all([claude.close(), carasClaude.close()]);
  });
});

test('a search leaves out a calendar before Microsoft is asked when the connection lacks the permission it needs, and says so in one line', async () => {
  const { acme, account, connection, claude, carasClaude } = await world();
  const link = new URL(`/connections/${connection}`, homing.url).toString();
  await admin`update connections set scopes = array_remove(scopes, 'Calendars.ReadWrite') where id = ${connection}`;
  const views = microsoft.asked.calendarViews;
  const tried = await claude.call('search', week);
  assert.ok(!tried.failed && tried.text.includes(`\n\nMicrosoft hasn't allowed Homing to search the user's calendar ${account.address}, so this leaves it out. The user allows it in Homing, at ${link}, with Let Homing act for you.`), tried.text);
  assert.equal(microsoft.asked.calendarViews, views);
  // Searching goes on without it, and says so.
  const searches = microsoft.asked.eventSearches;
  const found = await claude.call('search', { query: 'Northwind budget' });
  assert.ok(found.text.includes(`Microsoft hasn't allowed Homing to search the user's calendar ${account.address}, so this leaves it out. The user allows it in Homing, at ${link}, with Let Homing act for you.`), found.text);
  assert.equal(microsoft.asked.eventSearches, searches);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('an all-day event is on its own days whatever its time zone, and one whose time Homing can’t read is still shown', async () => {
  const account = work('Ana');
  const { calendar, events, claude, carasClaude } = await world({ account });
  const organizer = { name: account.name, address: account.address };
  const allDay = (day: string, zone: string, subject: string) => {
    const start = at(`${day}T00:00:00`);
    return microsoft.schedule(account, { subject, start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000), allDay: true, zone, organizer });
  };
  // Graph gives these as 08:00 on the 5th, 15:00 on the 5th and 23:00 on the 10th, in UTC.
  const seattle = allDay('2027-01-05', 'Pacific Standard Time', 'Seattle trip');
  const tokyo = allDay('2027-01-06', 'Tokyo Standard Time', 'Tokyo holiday');
  allDay('2027-01-11', 'W. Europe Standard Time', 'The Monday after');
  const garbled = microsoft.schedule(account, { subject: 'Garbled planning', start: at('2027-01-06T09:00:00'), end: at('2027-01-06T10:00:00'), organizer, badTime: 'not a time' });
  const pacific = microsoft.schedule(account, { subject: 'Garbled standup', start: at('2027-01-07T09:00:00'), end: at('2027-01-07T09:15:00'), organizer, badTime: 'another zone' });

  const agenda = await claude.call('search', week);
  assert.ok(!agenda.failed, agenda.text);
  const lines = eventsIn(agenda.text);
  const lineOf = (id: string) => lines.find((line) => line.endsWith(`id ${id}`));
  assert.match(lineOf(seattle) ?? '', /^- all day on 2027-01-05: "Seattle trip"/);
  assert.match(lineOf(tokyo) ?? '', /^- all day on 2027-01-06: "Tokyo holiday"/);
  assert.match(lineOf(events.offsite) ?? '', /^- all day from 2027-01-08 to 2027-01-09: "Team offsite"/);
  assert.ok(!agenda.text.includes('The Monday after'), agenda.text);
  // Those whose time can't be read come last, each with its id, and the rest are there.
  assert.deepEqual(lines.slice(-2).map((line) => line.split(': "')[0]), ["- at a time Homing couldn't read", "- at a time Homing couldn't read"]);
  assert.deepEqual(lines.slice(-2).map((line) => line.split(', id ')[1]).sort(), [garbled, pacific].sort());
  assert.ok(agenda.text.includes('"Northwind budget review"'));

  // Read, an all-day event says its day; searched, one whose time can't be read is found all the same.
  assert.match((await claude.call('read', { ref: `microsoft:${calendar}:${tokyo}` })).text, /^All day: "2027-01-06"$/m);
  const found = await claude.call('search', { query: 'Garbled planning' });
  assert.ok(found.text.includes(`- Organized by "Ana Berg" <${account.address}>, at a time Homing couldn't read, subject "Garbled planning" (microsoft:${calendar}:${garbled})`), found.text);
  await Promise.all([claude.close(), carasClaude.close()]);
});

describe('Cara and her assistant, in Acme with Ana, get nothing of Ana’s calendar and learn nothing of it', () => {
  test('no event in search or context, none read by reference, none in a search by days, and no calendar mentioned', async () => {
    const { acme, account, events, calendar, claude, carasClaude } = await world();
    const asked = microsoft.asked.graph;
    const found = await carasClaude.call('search', { query: 'Northwind budget' });
    assert.doesNotMatch(found.text, /calendar|Event|Northwind budget review/);
    for (const request of ['My week', 'Northwind budget']) {
      for (const space of [undefined, `space:${acme}`]) {
        const context = (await carasClaude.call('context', { request, ...(space && { space }) })).text;
        assert.doesNotMatch(context, /calendar|act for the user|Let Homing act/, context);
      }
    }
    // Ana's event's reference reads as one that doesn't exist, before Microsoft is asked anything.
    const theirs = await carasClaude.call('read', { ref: `microsoft:${calendar}:${events.review}` });
    const nobodys = await carasClaude.call('read', { ref: `microsoft:${crypto.randomUUID()}:${events.review}` });
    assert.deepEqual(theirs, nobodys);
    assert.deepEqual(theirs, { failed: true, text: 'There is no email or event with that reference that you can see.' });
    // Searching those days, in Acme or anywhere, gives nothing of Ana's.
    for (const space of [undefined, `space:${acme}`]) {
      const days = await carasClaude.call('search', { ...week, ...(space && { space }) });
      assert.equal(days.text.split('\n\n').at(-1), 'The user has no mailbox or calendar connected to Homing that this search reaches.');
      assert.ok(!days.text.includes(account.address) && !days.text.includes('Northwind') && !days.text.includes(calendar), days.text);
    }
    // Nor by keeping it as a source.
    const saved = await carasClaude.call('remember', { space: `space:${acme}`, text: 'Budget stays', sources: [{ reference: `microsoft:${calendar}:${events.review}` }] });
    assert.deepEqual(saved, { failed: true, text: 'There is no email or event with that reference that you can see.' });
    assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
    assert.ok((await claude.call('read', { ref: `microsoft:${calendar}:${events.review}` })).text.includes('Northwind budget review'));
    await Promise.all([claude.close(), carasClaude.close()]);
  });
});
