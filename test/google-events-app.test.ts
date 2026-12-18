// Acting in Ana's Google calendar (spec §6, §10, guarantees 1 and 5). Ana connected her work Gmail in
// Acme and let Homing act for her, which brought her Google Calendar. Her assistant blocks time for
// her, changes and deletes her own blocks, and accepts her colleague Cara's invitation, all at once.
// What others get waits for her: an invitation, with a Meet link if she wants one, a change or
// cancellation of a meeting she runs, and any other answer show her exactly what goes, and only her
// Send sends it, once, even when Google's answer is lost, and never over a change made in Google
// Calendar meanwhile. Ben works for Beta, outside Acme; Gunnar for Northwind. What Google Calendar
// can't do, such as a Teams link or a message with a cancellation, is refused before Google is asked.
// Google and Microsoft are stand-ins that keep their side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eventAsked } from '../src/calendar.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { calendarEvents } from '../src/google.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, connectedIn, connectionPage, db, member, partsIn, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, type Account } from './google.ts';
import { MicrosoftStandIn } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let google: GoogleStandIn;
let microsoft: MicrosoftStandIn;
let homing: Homing;

before(async () => {
  google = await new GoogleStandIn().start();
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, {
    port: 0,
    host: '127.0.0.1',
    authDatabase: inTestDatabase(authDatabaseUrl),
    microsoft: microsoft.settings(),
    google: google.settings(),
    cardClients: [assistants.claude.client_id],
    ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await google.close();
  await microsoft.close();
});

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const oslo = 'Europe/Oslo';
const at = (when: string) => new Date(`${when}Z`);

/** Signs in on Google's page starting in a space, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'google', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(google.signIn(started.body.url as string, account));
  const answer = await who.browser.fetch(back.pathname + back.search);
  assert.equal(answer.headers.get('location'), connectedIn(space, body));
}

type Card = { failed: boolean; text: string; proposal?: Record<string, any> };

/** Someone's assistant, Claude, which shows the approval card, and calls the card's own tools the way the card does when they press a button. */
async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url, assistants.claude);
  await assistant.connect(who.browser);
  const session = await assistant.open();
  const act = (action: string, input: Record<string, unknown>) => session.call('act', { action, input });
  const card = async (name: 'approval' | 'decide', args: Record<string, unknown>): Promise<Card> => {
    const result = await session.client.callTool({ name, arguments: args });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
    return { failed: Boolean(result.isError), text, proposal: (result.structuredContent as { proposal?: Record<string, any> } | undefined)?.proposal };
  };
  return { ...session, act, card };
}

/**
 * Ana and Cara in Acme, Ana in Oslo, her Gmail connected there only for her, with Homing allowed to
 * act unless said otherwise, so her calendar is there too. Cara and Ben have Google accounts here
 * too, Cara's in Acme's organization, so what Ana sends them reaches their calendars.
 */
async function world({ account = googleAccount('Ana', 'acme.test'), act = true }: { account?: Account; act?: boolean } = {}) {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: oslo })).status, 200);
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.sub} and revoked_at is null`;
  if (act) await signIn(ana, acme, account, { again: connection, act: true });
  const placeOf = async (kind: string) => (await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = ${kind} and removed_at is null`)[0]?.id;
  const [place, mailbox] = [await placeOf('calendar'), await placeOf('mailbox')];
  const [caraAccount, benAccount] = [googleAccount('Cara', 'acme.test'), googleAccount('Ben', 'beta.test')];
  google.open(caraAccount);
  google.open(benAccount);
  return {
    ana, cara, acme, account, connection, place, mailbox, caraAccount, benAccount,
    me: { name: account.name, address: account.address },
    ref: (id: string) => `google:${place}:${id}`,
    claude: await assistantOf(ana),
    carasClaude: await assistantOf(cara),
  };
}

type World = Awaited<ReturnType<typeof world>>;
const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

/** Ana presses Send on the card, with what it showed her. */
async function sendOnCard(w: World, id: string): Promise<Card> {
  const shown = (await w.claude.card('approval', { proposal: id })).proposal!;
  return w.claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
}

/** The proposal's state and how sending it ended. */
const stateOf = async (id: string) => (await admin<{ state: string; outcome: string | null; result: string | null }[]>`select state, outcome, result from proposals where id = ${id}`)[0];

/** What Homing recorded doing in the calendar, with an item. */
const doneIn = (place: string) => admin<{ operation: string; agent: string; item: string; link: string | null }[]>`select operation, agent, item, link from connection_uses where place_id = ${place} and item is not null order by used_at`;

/** An event as Google gives it, its start and end as Google keeps them. */
type Given = Record<string, any>;
const eventOf = (account: Account, id: string) => google.event(account, id) as Given;

describe('what only Ana gets happens at once', () => {
  test('her own event is made at once in her own time zone, and an all-day one on its own days', async () => {
    const w = await world();
    const { account, claude, place, ana, acme } = w;
    const changes = google.asked.eventChanges;
    const made = await claude.act('calendar.create', { subject: 'Focus: budget', start: '2027-01-11T09:00:00+01:00', end: '2027-01-11T11:00:00+01:00', timeZone: oslo, showAs: 'busy' });
    assert.ok(!made.failed, made.text);
    const [event] = google.events(account) as Given[];
    assert.deepEqual([event.summary, event.start, event.end, event.transparency, event.attendees], ['Focus: budget', { dateTime: '2027-01-11T09:00:00+01:00', timeZone: oslo }, { dateTime: '2027-01-11T11:00:00+01:00', timeZone: oslo }, 'opaque', undefined]);
    assert.ok(made.text.startsWith(`Made "Focus: budget", 2027-01-11 09:00 to 11:00 at once in the user's calendar ${account.address}. Nobody's invited, so it went to nobody. It's ${w.ref(event.id)}.`), made.text);
    assert.equal(google.asked.eventChanges, changes + 1);
    assert.equal(proposalIn(made.text), undefined);
    assert.deepEqual((await ana.browser.json('/api/waiting')).body.waiting ?? [], []);

    const away = await claude.act('calendar.create', { subject: 'Away', day: '2027-01-14', days: 2, timeZone: oslo, showAs: 'free' });
    assert.ok(away.text.includes('"Away", all day from 2027-01-14 to 2027-01-15'), away.text);
    const kept = (google.events(account) as Given[]).find((one) => one.summary === 'Away')!;
    assert.deepEqual([kept.start, kept.end, kept.transparency], [{ date: '2027-01-14' }, { date: '2027-01-16' }, 'transparent']);

    // Each is recorded with Claude and the event, and its link in Google Calendar, and Ana sees them under her calendar in Connections.
    const done = await doneIn(place);
    assert.deepEqual(done.map((use) => [use.operation, use.agent, use.item]), [['calendar.create', 'Claude', event.id], ['calendar.create', 'Claude', kept.id]]);
    assert.ok(done.every((use) => use.link?.startsWith('https://www.google.com/calendar/event?eid=')), JSON.stringify(done));
    assert.deepEqual((await partsIn(ana, acme)).find((one) => one.kind === 'calendar')!.done.map((one) => one.operation), ['calendar.create', 'calendar.create']);
    await close(w);
  });

  test('moving, making all day and deleting her own block happen at once, and Google Calendar keeps what’s deleted in its trash', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const block = google.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const moved = await claude.act('calendar.update', { event: ref(block), start: '2027-01-11T13:00:00Z', end: '2027-01-11T15:00:00Z' });
    assert.ok(moved.text.startsWith('Changed "Focus", 2027-01-11 14:00 to 16:00 at once'), moved.text);
    // Moved without a time zone, it keeps its own.
    assert.deepEqual(eventOf(account, block).start, { dateTime: '2027-01-11T14:00:00+01:00', timeZone: oslo });
    // All day, and back to a time, each time leaving nothing of how it was.
    assert.ok((await claude.act('calendar.update', { event: ref(block), day: '2027-01-12', timeZone: oslo })).text.startsWith('Changed "Focus", all day on 2027-01-12 at once'));
    assert.deepEqual([eventOf(account, block).start, eventOf(account, block).end], [{ date: '2027-01-12' }, { date: '2027-01-13' }]);
    assert.ok(!(await claude.act('calendar.update', { event: ref(block), start: '2027-01-12T09:00:00+01:00', end: '2027-01-12T10:00:00+01:00', timeZone: oslo })).failed);
    assert.deepEqual(eventOf(account, block).start, { dateTime: '2027-01-12T09:00:00+01:00', timeZone: oslo });

    const deleted = await claude.act('calendar.cancel', { event: ref(block) });
    assert.equal(deleted.text, `Deleted "Focus", 2027-01-12 09:00 to 10:00 at once from the user's calendar ${account.address}; Google Calendar keeps it in its trash for 30 days. Nobody was invited, so nobody was told. Recorded for the user with you as the assistant.`);
    assert.equal(eventOf(account, block).status, 'cancelled');
    await close(w);
  });
});

describe('what others get waits for Ana', () => {
  test('an invitation with people and a Meet link waits for her approval, then arrives once in Ben’s calendar exactly as shown', async () => {
    const w = await world();
    const { account, claude, ana, place, ref, benAccount, caraAccount } = w;
    const changes = google.asked.eventChanges;
    const proposed = await claude.act('calendar.create', {
      subject: 'Workshop planning', start: '2027-01-12T10:00:00+01:00', end: '2027-01-12T11:00:00+01:00', timeZone: oslo, where: 'Room 4', meet: true,
      attendees: [benAccount.address], optional: [caraAccount.address], text: 'Hi Ben,\n\nLet’s plan the workshop.\n\nAna',
    });
    assert.ok(proposed.text.includes(`: Send an invitation from ${account.address} to <${benAccount.address}>, <${caraAccount.address}>, for "Workshop planning", 2027-01-12 10:00 to 11:00. Nothing has been sent, and nothing in the calendar changed.`), proposed.text);
    const id = proposalIn(proposed.text)!;
    assert.equal(google.asked.eventChanges, changes, 'nothing was asked of Google');
    assert.deepEqual([google.events(account), google.events(benAccount), google.noticesTo(benAccount.address)], [[], [], []]);

    // The card shows exactly what goes, in Google Calendar's words, with whoever's outside Acme marked.
    const shown = (await claude.card('approval', { proposal: id })).proposal!;
    const { what, from, start, end, where, teams, meet, app, attendees, optional, text } = shown.send;
    assert.deepEqual(
      { what, from, start, end, where, teams, meet, app, attendees, optional, text },
      {
        what: 'invitation', from: account.address, start: '2027-01-12T09:00:00.000Z', end: '2027-01-12T10:00:00.000Z', where: 'Room 4', teams: false, meet: true, app: 'Google Calendar',
        attendees: [{ name: null, address: benAccount.address, outside: true }], optional: [{ name: null, address: caraAccount.address, outside: false }], text: 'Hi Ben,\n\nLet’s plan the workshop.\n\nAna',
      },
    );
    assert.ok(eventAsked(shown.send, 'Claude', oslo).details.some((part) => part.includes('Meet: With a Meet link') && !part.includes('Teams')), JSON.stringify(eventAsked(shown.send, 'Claude', oslo)));

    const sent = await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
    assert.ok(!sent.failed, sent.text);
    assert.deepEqual([sent.proposal!.state, sent.proposal!.send.outcome], ['approved', 'sent']);
    // Made with the id Homing made it with, and in Ben's calendar by the same, as it was shown.
    const [made] = google.events(account) as Given[];
    assert.equal(made.id, shown.send.shown.replace(/-/g, ''));
    const theirs = eventOf(benAccount, made.id);
    for (const event of [made, theirs]) {
      assert.deepEqual(
        [event.summary, event.start, event.location, event.description, event.attendees.filter((one: Given) => !one.organizer).map((one: Given) => [one.email, Boolean(one.optional), one.responseStatus])],
        ['Workshop planning', { dateTime: '2027-01-12T10:00:00+01:00', timeZone: oslo }, 'Room 4', 'Hi Ben,\n\nLet’s plan the workshop.\n\nAna', [[benAccount.address, false, 'needsAction'], [caraAccount.address, true, 'needsAction']]],
      );
      assert.match(event.hangoutLink, /^https:\/\/meet\.google\.com\//);
    }
    assert.deepEqual(google.noticesTo(benAccount.address).map((one) => [one.meeting, one.subject, one.meet]), [['invitation', 'Workshop planning', made.hangoutLink]]);
    assert.deepEqual(google.noticesTo(caraAccount.address).map((one) => one.meeting), ['invitation']);
    assert.ok((await claude.call('read', { ref: `proposal:${id}` })).text.includes(`the event was made and the invitations sent. The event is ${ref(made.id)}, which \`read\` opens.`));
    assert.match((await claude.call('read', { ref: ref(made.id) })).text, /^Meet link: "https:\/\/meet\.google\.com\/[^"]+"$/m);
    // Pressing Send again sends nothing more.
    assert.ok((await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown })).failed);
    assert.deepEqual([google.events(account).length, google.noticesTo(benAccount.address).length], [1, 1]);
    assert.deepEqual((await doneIn(place)).map((use) => [use.operation, use.agent, use.item]), [['send', 'Claude', made.id]]);
    const waiting = (await ana.browser.json('/api/waiting')).body.waiting as unknown[] | undefined;
    assert.deepEqual(waiting ?? [], []);
    await close(w);
  });

  test('an invitation is made once when Google’s answer is lost, and counts as made when Google already has it', async () => {
    const w = await world();
    const { account, claude, ref, benAccount, me } = w;
    const invite = async (subject: string) => proposalIn((await claude.act('calendar.create', { subject, start: '2027-02-01T09:00:00Z', end: '2027-02-01T10:00:00Z', attendees: [benAccount.address] })).text)!;
    const lost = await invite('Kickoff');
    google.loseAnswer(account, /^POST \/calendar\/v3\/calendars\/primary\/events$/);
    const sent = await sendOnCard(w, lost);
    assert.equal(sent.proposal!.send.outcome, 'sent', sent.text);
    const [made] = google.events(account) as Given[];
    assert.equal((await stateOf(lost)).result, ref(made.id));
    assert.deepEqual([google.events(account).length, google.events(benAccount).length, google.noticesTo(benAccount.address).length], [1, 1, 1]);

    // Google has an event with the id Homing makes this one with, as when its answer was lost before: it counts as made, and nothing is made again.
    const again = await invite('Kickoff, again');
    const shown = (await claude.card('approval', { proposal: again })).proposal!.send.shown as string;
    const id = google.schedule(account, { id: shown.replace(/-/g, ''), subject: 'Kickoff, again', start: at('2027-02-01T09:00:00'), end: at('2027-02-01T10:00:00'), organizer: me });
    const changes = google.asked.eventChanges;
    assert.equal((await sendOnCard(w, again)).proposal!.send.outcome, 'sent');
    assert.equal(google.asked.eventChanges, changes + 1, 'asked once, and refused as Google has it');
    assert.equal((await stateOf(again)).result, ref(id));
    assert.deepEqual([google.events(account).length, google.noticesTo(benAccount.address).length], [2, 1]);
    await close(w);
  });

  test('changing and cancelling a meeting with people waits, and each reaches Ben once approved, his answer and Cara’s kept', async () => {
    const w = await world();
    const { account, claude, ref, benAccount, caraAccount } = w;
    const meeting = google.invite(account, {
      subject: 'Workshop planning', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'),
      attendees: [{ name: benAccount.name, address: benAccount.address, answer: 'accepted' }, { name: caraAccount.name, address: caraAccount.address, answer: 'tentative', optional: true }],
    });
    const changes = google.asked.eventChanges;
    const proposed = await claude.act('calendar.update', { event: ref(meeting), start: '2027-01-12T13:00:00Z', end: '2027-01-12T14:00:00Z', text: 'Moved to the afternoon.', meet: true });
    assert.match(proposed.text, /The change waits for the user to send it, since others get it \(proposal:[0-9a-f-]{36}\)/);
    const id = proposalIn(proposed.text)!;
    assert.equal(google.asked.eventChanges, changes);
    assert.equal(eventOf(account, meeting).start.dateTime, '2027-01-12T10:00:00+01:00', 'nothing changed yet');
    const card = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([card.what, card.start, card.changes, card.meet, card.teams], ['update', '2027-01-12T13:00:00.000Z', ['time', 'meet', 'text'], true, false]);

    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    for (const who of [account, benAccount]) {
      const event = eventOf(who, meeting);
      assert.deepEqual([event.start.dateTime, event.description], ['2027-01-12T14:00:00+01:00', 'Moved to the afternoon.']);
      assert.match(event.hangoutLink, /^https:\/\/meet\.google\.com\//);
    }
    assert.deepEqual(google.noticesTo(benAccount.address).map((one) => one.meeting), ['update']);
    assert.ok((await claude.call('read', { ref: `proposal:${id}` })).text.includes(`the change was made and sent to those invited. The event is ${ref(meeting)}`));

    // Inviting Dora in Cara's place tells Cara it's cancelled for her; Ben's answer stays his.
    const dora = googleAccount('Dora', 'acme.test');
    google.open(dora);
    const replaced = proposalIn((await claude.act('calendar.update', { event: ref(meeting), attendees: [benAccount.address, dora.address], optional: [] })).text)!;
    assert.deepEqual((await claude.card('approval', { proposal: replaced })).proposal!.send.removed.map((one: Given) => one.address), [caraAccount.address]);
    assert.equal((await sendOnCard(w, replaced)).proposal!.send.outcome, 'sent');
    const invited = eventOf(account, meeting).attendees.filter((one: Given) => !one.organizer).map((one: Given) => [one.email, one.responseStatus]);
    assert.deepEqual(invited, [[benAccount.address, 'accepted'], [dora.address, 'needsAction']]);
    assert.deepEqual([google.noticesTo(caraAccount.address).at(-1)!.meeting, eventOf(caraAccount, meeting).status], ['cancellation', 'cancelled']);
    assert.deepEqual(google.noticesTo(dora.address).map((one) => one.meeting), ['invitation']);

    // Cancelled once approved: gone from her calendar and Ben's, and Ben told.
    const cancelled = proposalIn((await claude.act('calendar.cancel', { event: ref(meeting) })).text)!;
    assert.equal(eventOf(benAccount, meeting).status, 'confirmed', 'still there');
    assert.equal((await sendOnCard(w, cancelled)).proposal!.send.outcome, 'sent');
    assert.deepEqual([eventOf(account, meeting).status, eventOf(benAccount, meeting).status, google.noticesTo(benAccount.address).at(-1)!.meeting], ['cancelled', 'cancelled', 'cancellation']);
    assert.ok((await claude.call('read', { ref: `proposal:${cancelled}` })).text.includes('the meeting was cancelled, and those invited were told.'));
    await close(w);
  });
});

describe('a change made in Google Calendar meanwhile is never written over', () => {
  test('one made before she approves stops it, saying so, and one made as Homing sends it refuses the send', async () => {
    const w = await world();
    const { account, claude, ref, benAccount } = w;
    const meeting = () => google.invite(account, { subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), attendees: [{ name: benAccount.name, address: benAccount.address }], text: 'Agenda: the budget.' });
    const renamed = meeting();
    const before = proposalIn((await claude.act('calendar.update', { event: ref(renamed), where: 'Room 4' })).text)!;
    google.changeInCalendar(account, renamed, { description: 'Agenda: the budget, and hiring.' });
    const refused = await sendOnCard(w, before);
    assert.ok(refused.failed);
    assert.match(refused.text, /It changed in Google Calendar after Claude proposed this, so Homing won’t send it\. Ask Claude again if you still want it\./);
    assert.deepEqual([(await stateOf(before)).state, eventOf(account, renamed).location], ['open', undefined]);

    // Ana moves it to the café in Google Calendar the moment Homing goes to change where it is: Google refuses Homing's change, and hers stays.
    const raced = meeting();
    const during = proposalIn((await claude.act('calendar.update', { event: ref(raced), where: 'Room 4' })).text)!;
    google.changeBeforeNext(account, { location: 'Café' });
    const sent = await sendOnCard(w, during);
    assert.deepEqual([sent.proposal!.state, sent.proposal!.send.outcome], ['approved', 'refused']);
    assert.equal((await stateOf(during)).result, 'it changed in Google Calendar as Homing went to send it, so Homing didn’t write over the change');
    assert.equal(eventOf(account, raced).location, 'Café');
    assert.deepEqual(google.noticesTo(benAccount.address).filter((one) => one.meeting === 'update'), []);
    await close(w);
  });
});

describe('answering an invitation', () => {
  test('accepting Cara’s happens at once; a tentative answer with a message, a decline and an answer to someone outside wait', async () => {
    const w = await world();
    const { account, me, claude, ref, caraAccount } = w;
    const fromCara = (subject: string) => google.invite(caraAccount, { subject, start: at('2027-01-14T11:00:00'), end: at('2027-01-14T12:00:00'), attendees: [{ ...me }] });
    const lunch = fromCara('Team lunch');
    const changes = google.asked.eventChanges;
    const accepted = await claude.act('calendar.respond', { event: ref(lunch), answer: 'accept' });
    assert.ok(accepted.text.startsWith(`Answered at once, accepting "Team lunch", 2027-01-14 12:00 to 13:00: its organizer, "${caraAccount.name}" <${caraAccount.address}>, was told.`), accepted.text);
    assert.equal(google.asked.eventChanges, changes + 1);
    const ownIn = (who: Account, id: string) => eventOf(who, id).attendees.find((one: Given) => one.email === account.address);
    assert.deepEqual([ownIn(account, lunch).responseStatus, ownIn(caraAccount, lunch).responseStatus], ['accepted', 'accepted']);
    assert.deepEqual(google.noticesTo(caraAccount.address).map((one) => one.meeting), ['accepted']);

    const workshop = fromCara('Workshop');
    const offsite = fromCara('Offsite');
    const review = google.schedule(account, { subject: 'Northwind budget review', start: at('2027-01-15T10:00:00'), end: at('2027-01-15T11:00:00'), organizer: gunnar, attendees: [{ ...me }] });
    const waits = [
      await claude.act('calendar.respond', { event: ref(offsite), answer: 'tentative', text: 'I may be late.' }),
      await claude.act('calendar.respond', { event: ref(workshop), answer: 'decline' }),
      await claude.act('calendar.respond', { event: ref(review), answer: 'accept' }),
    ];
    for (const one of waits) assert.match(one.text, /^The answer waits for the user to send it, since others get it \(proposal:/);
    assert.equal(google.asked.eventChanges, changes + 1, 'nothing more was asked of Google');
    const [tentative, declined, outside] = waits.map((one) => proposalIn(one.text)!);
    assert.equal((await claude.card('approval', { proposal: outside })).proposal!.send.organizer.outside, true);

    assert.equal((await sendOnCard(w, tentative)).proposal!.send.outcome, 'sent');
    assert.deepEqual([ownIn(caraAccount, offsite).responseStatus, ownIn(caraAccount, offsite).comment], ['tentative', 'I may be late.']);
    assert.equal((await sendOnCard(w, declined)).proposal!.send.outcome, 'sent');
    assert.deepEqual([ownIn(caraAccount, workshop).responseStatus, ownIn(caraAccount, workshop).comment], ['declined', undefined]);
    assert.deepEqual(google.noticesTo(caraAccount.address).map((one) => [one.meeting, one.comment]), [['accepted', undefined], ['tentative', 'I may be late.'], ['declined', undefined]]);
    // Only her own answer changed: Cara's event is otherwise as Cara made it.
    assert.deepEqual(eventOf(caraAccount, workshop).attendees.map((one: Given) => one.email), [caraAccount.address, account.address]);
    // Organizing it herself, there's nothing to answer.
    const own = google.invite(account, { subject: 'Weekly sync', start: at('2027-01-15T08:00:00'), end: at('2027-01-15T08:30:00'), attendees: [{ name: caraAccount.name, address: caraAccount.address }] });
    assert.match((await claude.act('calendar.respond', { event: ref(own), answer: 'accept' })).text, /The user organizes that event, so there is no invitation to answer/);
    await close(w);
  });
});

describe('what Homing won’t do in Google Calendar', () => {
  test('free and busy times for colleagues, never what or where, and refused for a personal account', async () => {
    const w = await world();
    const { account, me, claude, caraAccount, benAccount } = w;
    google.schedule(account, { subject: 'Weekly sync', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T08:30:00'), organizer: me });
    const caras = { name: caraAccount.name, address: caraAccount.address };
    google.schedule(caraAccount, { subject: 'Salary talk with HR', where: 'HR office', start: at('2027-01-11T09:00:00'), end: at('2027-01-11T10:00:00'), organizer: caras });
    google.schedule(caraAccount, { subject: 'Lunch walk', start: at('2027-01-11T11:00:00'), end: at('2027-01-11T12:00:00'), organizer: caras, free: true });
    const free = await claude.act('calendar.free', { people: [account.address, caraAccount.address, benAccount.address], from: '2027-01-11', until: '2027-01-11' });
    assert.ok(!free.failed, free.text);
    assert.ok(free.text.includes(`- <${account.address}>: busy 2027-01-11 09:00 to 09:30.`), free.text);
    assert.ok(free.text.includes(`- <${caraAccount.address}>: busy 2027-01-11 10:00 to 11:00.`), free.text);
    assert.ok(free.text.includes(`- <${benAccount.address}>: Homing couldn't tell when they're busy, as for someone outside the user's organization, so don't count them free.`), free.text);
    assert.ok(!/Salary|HR office|Lunch/.test(free.text), free.text);

    const p = await world({ account: googleAccount('Ana') });
    const asked = google.asked.freeBusy;
    assert.deepEqual(await p.claude.act('calendar.free', { people: [caraAccount.address], from: '2027-01-11', until: '2027-01-11' }), {
      failed: true,
      text: `Free and busy times only work in a work or school account, and the user's calendar ${p.account.address} is a personal one. Nothing was asked of Google.`,
    });
    assert.equal(google.asked.freeBusy, asked);
    // A personal account makes Meet links all the same, and everyone else invited is outside.
    const friend = googleAccount('Friend');
    const id = proposalIn((await p.claude.act('calendar.create', { subject: 'Dinner', start: '2027-01-12T17:00:00Z', end: '2027-01-12T19:00:00Z', meet: true, attendees: [friend.address] })).text)!;
    const shown = (await p.claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.personal, shown.meet, shown.attendees], [true, true, [{ name: null, address: friend.address, outside: true }]]);
    await Promise.all([close(w), close(p)]);
  });

  test('a Teams link on a Google calendar, and a Meet link on a Microsoft one, are refused before anything is asked, saying which to use', async () => {
    const w = await world();
    const { claude, ref, account, me } = w;
    const block = google.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const asked = google.asked.calendar;
    const teams = 'Google Calendar adds a Meet link, not a Teams link: give meet instead of teams. Nothing changed.';
    assert.deepEqual(await claude.act('calendar.create', { subject: 'Call', start: '2027-01-11T09:00:00Z', end: '2027-01-11T09:30:00Z', teams: true }), { failed: true, text: teams });
    assert.deepEqual(await claude.act('calendar.update', { event: ref(block), teams: false }), { failed: true, text: teams });
    assert.equal(google.asked.calendar, asked);

    // Ana's Microsoft 365 account, in another space, with Homing allowed to act there too.
    const outlook = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${crypto.randomUUID().slice(0, 8)}@acme.test`, name: 'Ana Berg' };
    const office = await as(w.ana, (s) => createSpace(s, { name: 'Office' }));
    const viaMicrosoft = async (body: Record<string, unknown>) => {
      const started = await startConnecting(w.ana, 'microsoft-365', office, body);
      const back = new URL(microsoft.signIn(started.body.url as string, outlook));
      return (await w.ana.browser.fetch(back.pathname + back.search)).headers.get('location');
    };
    assert.equal(await viaMicrosoft({}), `/spaces/${office}/connections?connection=connected`);
    const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${w.ana.id} and account = ${outlook.oid} and revoked_at is null`;
    assert.equal(await viaMicrosoft({ again: connection, act: true }), `/connections/${connection}?connection=connected`);
    const graph = microsoft.asked.graph;
    assert.deepEqual(await claude.act('calendar.create', { calendar: outlook.address, subject: 'Call', start: '2027-01-11T09:00:00Z', end: '2027-01-11T09:30:00Z', meet: true }), {
      failed: true,
      text: 'Outlook adds a Teams link, not a Meet link: give teams instead of meet. Nothing changed.',
    });
    assert.equal(microsoft.asked.graph, graph);
    await close(w);
  });

  test('a show-as Google Calendar can’t show, and a message with a cancellation, are refused in plain words before Google is asked', async () => {
    const w = await world();
    const { claude, ref, account, me, benAccount } = w;
    const meeting = google.invite(account, { subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), attendees: [{ name: benAccount.name, address: benAccount.address }] });
    const block = google.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const asked = google.asked.calendar;
    const said = (as: string) => `Google Calendar can't show the user as ${as} for an event Homing makes or changes, only as busy or free. Nothing changed.`;
    assert.deepEqual(await claude.act('calendar.create', { subject: 'Maybe', start: '2027-01-11T09:00:00Z', end: '2027-01-11T09:30:00Z', showAs: 'tentative' }), { failed: true, text: said('tentative') });
    assert.deepEqual(await claude.act('calendar.update', { event: ref(block), showAs: 'oof' }), { failed: true, text: said('out of office') });
    assert.deepEqual(await claude.act('calendar.update', { event: ref(block), showAs: 'workingElsewhere' }), { failed: true, text: said('working elsewhere') });
    assert.deepEqual(await claude.act('calendar.cancel', { event: ref(meeting), text: 'We’ll do it by email.' }), {
      failed: true,
      text: "Google Calendar sends no message with a cancellation, so Homing doesn't take one: cancel it without text, and write to those invited by email if they should know why. Nothing changed.",
    });
    assert.equal(google.asked.calendar, asked);
    await close(w);
  });

  test('without the permission to act, everything is refused before Google is asked anything', async () => {
    const w = await world();
    const { claude, ref, account, me, connection, place } = w;
    const block = google.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const link = await connectionPage(homing.url, place);
    // Her organization takes her calendar away on Google's side: Google refuses, and Homing says where she allows it again.
    google.withdraw(account, [calendarEvents]);
    assert.deepEqual(await claude.act('calendar.cancel', { event: ref(block) }), {
      failed: true,
      text: `Google didn't let Homing act in the user's calendar ${account.address}, so nothing changed: the permission it needs may have been withdrawn. The user can allow it again in Homing, at ${link}, with Let Homing act for you.`,
    });
    // Once Homing knows it isn't granted, it asks Google nothing.
    await admin`update connections set scopes = array_remove(scopes, ${calendarEvents}) where id = ${connection}`;
    const asked = google.asked.calendar;
    const refused = `Google hasn't allowed Homing to act in the user's calendar ${account.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`;
    assert.deepEqual(await claude.act('calendar.update', { event: ref(block), subject: 'Focus, moved' }), { failed: true, text: refused });
    assert.deepEqual(await claude.act('calendar.cancel', { event: ref(block) }), { failed: true, text: refused });
    assert.equal((await claude.act('calendar.create', { subject: 'Hi', start: '2027-01-12T09:00:00Z', end: '2027-01-12T10:00:00Z' })).failed, true);
    assert.equal(google.asked.calendar, asked);
    assert.equal(eventOf(account, block).summary, 'Focus');
    await close(w);
  });
});

describe('when Google answers badly, slowly or with a rate limit', () => {
  test('nothing is made or changed twice, and Homing says what it knows', async () => {
    const w = await world();
    const { account, me, claude, ref, benAccount } = w;
    // Asked too often, Google made nothing, and Homing doesn't claim it did, so the assistant looks before asking again.
    const unanswered = `Google didn't answer for the user's calendar ${account.address}, so Homing can't tell whether it was done. Look with \`search\` on its day, or \`read\`, before asking again.`;
    google.outage(account, 429, 30, { only: /^POST \/calendar\// });
    assert.deepEqual(await claude.act('calendar.create', { subject: 'Focus', start: '2027-01-11T09:00:00Z', end: '2027-01-11T10:00:00Z' }), { failed: true, text: unanswered });
    google.outage(account, 0);
    assert.deepEqual(google.events(account), []);

    // Its answer lost, a change made at once is found made by looking, never made again.
    const block = google.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    google.loseAnswer(account, /^PATCH /);
    const changes = google.asked.eventChanges;
    assert.ok((await claude.act('calendar.update', { event: ref(block), where: 'Library', showAs: 'free' })).text.startsWith('Changed "Focus"'));
    assert.equal(google.asked.eventChanges, changes + 1);
    assert.deepEqual([eventOf(account, block).location, eventOf(account, block).transparency], ['Library', 'transparent']);
    // Google not answering at all, and the change not there when Homing looks, Homing can't tell.
    google.outage(account, 503, undefined, { only: /^PATCH /, times: 1 });
    assert.deepEqual(await claude.act('calendar.update', { event: ref(block), where: 'Room 4' }), { failed: true, text: unanswered });
    assert.equal(eventOf(account, block).location, 'Library');

    // An invitation Google answers with no answer was made all the same: Homing finds it, and sends nothing twice.
    const kickoff = proposalIn((await claude.act('calendar.create', { subject: 'Kickoff', start: '2027-02-01T09:00:00Z', end: '2027-02-01T10:00:00Z', attendees: [benAccount.address] })).text)!;
    google.answerBadly(account, 'not JSON', /^POST \/calendar\//);
    assert.equal((await sendOnCard(w, kickoff)).proposal!.send.outcome, 'sent');
    google.answerBadly(account);
    assert.deepEqual([google.events(benAccount).length, google.noticesTo(benAccount.address).length], [1, 1]);
    // Past what the account may change for now, an invitation isn't made, and says so.
    const limited = proposalIn((await claude.act('calendar.create', { subject: 'Board dinner', start: '2027-02-02T17:00:00Z', end: '2027-02-02T19:00:00Z', attendees: [benAccount.address] })).text)!;
    google.outage(account, 'rate limited', undefined, { only: /^POST \/calendar\//, times: 1 });
    const refused = await sendOnCard(w, limited);
    assert.deepEqual([refused.proposal!.send.outcome, (await stateOf(limited)).result], ['refused', 'Google doesn’t let the account change its calendar more for now']);
    assert.equal(google.noticesTo(benAccount.address).length, 1);
    assert.match((await claude.call('read', { ref: `proposal:${limited}` })).text, /but it wasn't sent: Google doesn’t let the account change its calendar more for now\. Tell the user; don't propose it again unless they ask\./);
    await close(w);
  });
});

test('another person’s assistant can’t act in Ana’s calendar or learn it exists, and Google isn’t asked', async () => {
  const w = await world();
  const { account, me, carasClaude, claude, ref, benAccount } = w;
  const block = google.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
  const id = proposalIn((await claude.act('calendar.create', { subject: 'Workshop', start: '2027-01-12T09:00:00Z', end: '2027-01-12T10:00:00Z', attendees: [benAccount.address] })).text)!;
  const asked = google.asked.calendar;
  for (const [action, input] of [
    ['calendar.update', (event: string) => ({ event, subject: 'Mine now' })],
    ['calendar.cancel', (event: string) => ({ event })],
    ['calendar.respond', (event: string) => ({ event, answer: 'decline' })],
  ] as const) {
    const theirs = await carasClaude.act(action, input(ref(block)));
    assert.deepEqual(theirs, await carasClaude.act(action, input(`google:${crypto.randomUUID()}:${block}`)));
    assert.deepEqual(theirs, { failed: true, text: 'There is no event with that reference that you can see.' });
  }
  assert.deepEqual(await carasClaude.act('calendar.free', { people: [account.address], from: '2027-01-11', until: '2027-01-11' }), { failed: true, text: 'The user has no calendar connected to Homing.' });
  assert.deepEqual(await carasClaude.call('read', { ref: `proposal:${id}` }), { failed: true, text: 'There is no proposal with that reference that you can see.' });
  assert.equal((await carasClaude.card('decide', { proposal: id, approve: true, shown: 'x' })).failed, true);
  assert.equal(google.asked.calendar, asked, 'Google wasn’t asked anything');
  assert.deepEqual([(await stateOf(id)).state, eventOf(account, block).summary], ['open', 'Focus']);
  await close(w);
});
