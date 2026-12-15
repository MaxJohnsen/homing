// Issue #173, piece 3: events, invitations and answers (spec §6, §10, guarantees 1 and 5). Ana
// connected her work account in Acme and let Homing act for her. Her assistant blocks time for her
// at once, changes and deletes her own blocks at once, and accepts an invitation from a colleague at
// once. What others would get waits for her: an invitation, a change or cancellation of a meeting she
// runs, and any other answer show her exactly what goes, and only her Send sends it, once. Cara is
// her colleague in Acme, Ben works for Beta and Gunnar for Northwind, outside Acme. Cara's assistant
// learns nothing of Ana's calendar. Microsoft is a stand-in that keeps Microsoft's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { hasChange, type CalendarEvent } from '../src/calendar.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, startConnecting, placesOf, partsIn, connectedIn } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let homing: Homing;
let n = 0;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, {
    port: 0,
    host: '127.0.0.1',
    authDatabase: inTestDatabase(authDatabaseUrl),
    microsoft: microsoft.settings(),
    cardClients: [assistants.claude.client_id],
    ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

const acmeDirectory = '7d2b1c9e-0000-4000-8000-0000000ac3e0';
/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({ tenant: acmeDirectory, oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });
/** A personal Microsoft account, such as an Outlook.com one. */
const personal = (who: string): Account => ({ tenant: '9188040d-6c67-4c5b-b112-36a304b66dad', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@outlook.test`, name: `${who} Berg` });
/** Someone outside Acme, a new address each time, so what reached them is theirs alone. */
const ben = () => `ben.${++n}@beta.test`;

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const at = (when: string) => new Date(`${when}Z`);

/** Signs in on Microsoft's page starting in a space, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'microsoft-365', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(microsoft.signIn(started.body.url as string, account));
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
 * Ana and Cara in Acme, Ana's work account connected there only for her, with Homing allowed to act,
 * so her calendar is there too, and each of them with their assistant.
 */
async function world({ account = work('Ana') } = {}) {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.oid} and revoked_at is null`;
  await signIn(ana, acme, account, { again: connection, act: true });
  const [{ id: place }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = 'calendar' and removed_at is null`;
  const ref = (id: string) => `microsoft:${place}:${id}`;
  const me = { name: account.name, address: account.address };
  return { ana, cara, acme, account, me, place, ref, claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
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
const doneIn = (place: string) => admin<{ operation: string; agent: string; item: string }[]>`select operation, agent, item from connection_uses where place_id = ${place} and item is not null order by used_at`;

describe('what only Ana gets happens at once', () => {
  test('an event only for the person is made at once', async () => {
    const w = await world();
    const { account, claude, place, ana, acme } = w;
    const changes = microsoft.asked.eventChanges;
    const made = await claude.act('calendar.create', { subject: 'Focus: budget', start: '2027-01-11T09:00:00+01:00', end: '2027-01-11T11:00:00+01:00', showAs: 'busy' });
    assert.ok(!made.failed, made.text);
    const [event] = microsoft.events(account);
    assert.deepEqual([event.subject, event.start.toISOString(), event.end.toISOString(), event.attendees ?? []], ['Focus: budget', '2027-01-11T08:00:00.000Z', '2027-01-11T10:00:00.000Z', []]);
    assert.ok(made.text.startsWith(`Made "Focus: budget", 2027-01-11 08:00 to 10:00 at once in the user's calendar ${account.address}. Nobody's invited, so it went to nobody. It's ${w.ref(event.id)}.`), made.text);
    assert.equal(microsoft.asked.eventChanges, changes + 1);
    assert.equal(proposalIn(made.text), undefined);
    assert.deepEqual((await ana.browser.json('/api/waiting')).body.waiting ?? [], []);

    // All day in Ana's own time zone: Graph doesn't take Europe/Oslo, so it goes as a zone it documents with the same times.
    const away = await claude.act('calendar.create', { subject: 'Away', day: '2027-01-14', days: 2, timeZone: 'Europe/Oslo', showAs: 'oof' });
    assert.ok(!away.failed, away.text);
    const kept = microsoft.events(account).find((one) => one.subject === 'Away')!;
    assert.deepEqual([kept.allDay, kept.zone, kept.start.toISOString(), kept.end.toISOString()], [true, 'Europe/Berlin', '2027-01-14T00:00:00.000Z', '2027-01-16T00:00:00.000Z']);
    assert.ok(away.text.includes('"Away", all day from 2027-01-14 to 2027-01-15'), away.text);
    // Nobody is invited by an address with characters that hide or turn text around.
    const hidden = await claude.act('calendar.create', { subject: 'Sync', start: '2027-01-11T09:00:00Z', end: '2027-01-11T09:30:00Z', attendees: ['ben@beta.test\u202e'] });
    assert.ok(hidden.failed);
    assert.match(hidden.text, /has characters that hide or turn text around/);
    // An all-day event without its time zone, or a series, isn't made.
    assert.match((await claude.act('calendar.create', { subject: 'Away', day: '2027-01-20' })).text, /An all-day event needs its time zone/);
    assert.ok((await claude.act('calendar.create', { subject: 'Standup', start: '2027-01-11T09:00:00+01:00', end: '2027-01-11T09:15:00+01:00', recurrence: 'weekly' })).failed);

    // Each is recorded with Claude and the event, and Ana sees them under her calendar in Connections.
    assert.deepEqual((await doneIn(place)).map((use) => [use.operation, use.agent, use.item]), [['calendar.create', 'Claude', event.id], ['calendar.create', 'Claude', kept.id]]);
    const listed = await partsIn(ana, acme);
    const done = listed.find((one) => one.kind === 'calendar')!.done;
    assert.deepEqual(done.map((one) => one.operation), ['calendar.create', 'calendar.create']);
    assert.ok(done.every((one) => one.link?.startsWith('https://outlook.office365.com/')));
    await close(w);
  });

  test('changing a meeting with attendees waits and changing one’s own block doesn’t', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const block = microsoft.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const meeting = microsoft.schedule(account, { subject: 'Workshop planning', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }] });

    const moved = await claude.act('calendar.update', { event: ref(block), start: '2027-01-11T13:00:00Z', end: '2027-01-11T15:00:00Z' });
    assert.ok(moved.text.startsWith('Changed "Focus", 2027-01-11 13:00 to 15:00 (its own time zone: "W. Europe Standard Time") at once'), moved.text);
    // Moved without a time zone, it keeps its own.
    assert.deepEqual([microsoft.event(account, block)!.start.toISOString(), microsoft.event(account, block)!.zone], ['2027-01-11T13:00:00.000Z', 'W. Europe Standard Time']);

    const proposed = await claude.act('calendar.update', { event: ref(meeting), start: '2027-01-12T13:00:00Z', end: '2027-01-12T14:00:00Z', text: 'Moved to the afternoon.' });
    assert.ok(!proposed.failed, proposed.text);
    assert.match(proposed.text, /The change waits for the user to send it, since others get it \(proposal:[0-9a-f-]{36}\)/);
    const id = proposalIn(proposed.text)!;
    assert.equal(microsoft.event(account, meeting)!.start.toISOString(), '2027-01-12T09:00:00.000Z', 'nothing changed yet');
    assert.deepEqual(microsoft.deliveredTo(someone), []);
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.what, shown.start, shown.changes, shown.attendees], ['update', '2027-01-12T13:00:00.000Z', ['time', 'text'], [{ name: 'Ben Ek', address: someone, outside: true }]]);

    const sent = await sendOnCard(w, id);
    assert.ok(!sent.failed, sent.text);
    assert.deepEqual([sent.proposal!.state, sent.proposal!.send.outcome], ['approved', 'sent']);
    assert.equal(microsoft.event(account, meeting)!.start.toISOString(), '2027-01-12T13:00:00.000Z');
    assert.deepEqual(microsoft.deliveredTo(someone).map((one) => [one.meeting, one.subject]), [['update', 'Updated: Workshop planning']]);
    assert.ok((await claude.call('read', { ref: `proposal:${id}` })).text.includes(`the change was made and sent to those invited. The event is ${ref(meeting)}`));

    // A meeting changed in Outlook after Claude proposed a change is never overwritten.
    const again = proposalIn((await claude.act('calendar.update', { event: ref(meeting), where: 'Room 4' })).text)!;
    microsoft.changeInOutlook(account, meeting, { subject: 'Workshop planning, moved' });
    const refused = await sendOnCard(w, again);
    assert.ok(refused.failed);
    assert.match(refused.text, /It changed in Outlook after Claude proposed this, so Homing won’t send it/);
    assert.deepEqual([(await stateOf(again)).state, microsoft.event(account, meeting)!.where], ['open', undefined]);
    assert.equal(microsoft.deliveredTo(someone).length, 1);
    await close(w);
  });
});

describe('what others get waits for Ana', () => {
  test('an invitation waits for the card and attendees get it only after approval', async () => {
    const w = await world();
    const { account, claude, ana, place, ref } = w;
    const someone = ben();
    const changes = microsoft.asked.eventChanges;
    const proposed = await claude.act('calendar.create', {
      subject: 'Workshop planning',
      start: '2027-01-12T10:00:00+01:00',
      end: '2027-01-12T11:00:00+01:00',
      timeZone: 'Europe/Oslo',
      where: 'Room 4',
      teams: true,
      attendees: [someone],
      optional: ['cara@acme.test'],
      text: 'Hi Ben,\n\nLet’s plan the workshop.\n\nAna',
    });
    assert.ok(!proposed.failed, proposed.text);
    assert.ok(proposed.text.includes(`: Send an invitation from ${account.address} to <${someone}>, <cara@acme.test>, for "Workshop planning", 2027-01-12 09:00 to 10:00 (its own time zone: "Europe/Oslo"). Nothing has been sent, and nothing in the calendar changed.`), proposed.text);
    const id = proposalIn(proposed.text)!;
    // It waits the 7 days any proposal waits, not a message's day.
    const [{ waits }] = await admin<{ waits: string }[]>`select (expires_at - created_at)::text as waits from proposals where id = ${id}`;
    assert.match(waits, /^7 days/);
    assert.equal(microsoft.asked.eventChanges, changes, 'nothing was asked of Microsoft');
    assert.deepEqual(microsoft.events(account), []);
    assert.deepEqual(microsoft.deliveredTo(someone), []);

    // The card shows exactly what goes, with whoever's outside Acme marked.
    const shown = (await claude.card('approval', { proposal: id })).proposal!;
    assert.deepEqual(
      { what: shown.send.what, from: shown.send.from, start: shown.send.start, end: shown.send.end, where: shown.send.where, teams: shown.send.teams, attendees: shown.send.attendees, optional: shown.send.optional, text: shown.send.text },
      {
        what: 'invitation', from: account.address, start: '2027-01-12T09:00:00.000Z', end: '2027-01-12T10:00:00.000Z', where: 'Room 4', teams: true,
        attendees: [{ name: null, address: someone, outside: true }], optional: [{ name: null, address: 'cara@acme.test', outside: false }], text: 'Hi Ben,\n\nLet’s plan the workshop.\n\nAna',
      },
    );
    const waiting = (await ana.browser.json('/api/waiting')).body.waiting as { action: string; sends: string; text: string }[];
    assert.deepEqual(waiting.map((one) => [one.action, one.sends, one.text]), [['send', 'invitation', 'Workshop planning']]);

    const sent = await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
    assert.ok(!sent.failed, sent.text);
    assert.deepEqual([sent.proposal!.state, sent.proposal!.send.outcome], ['approved', 'sent']);
    const [event] = microsoft.events(account);
    assert.deepEqual([event.subject, event.teams, event.zone, event.start.toISOString(), event.attendees?.map((one) => [one.address, Boolean(one.optional)])], ['Workshop planning', true, 'Europe/Berlin', '2027-01-12T09:00:00.000Z', [[someone, false], ['cara@acme.test', true]]]);
    assert.deepEqual(microsoft.deliveredTo(someone).map((one) => [one.meeting, one.subject]), [['invitation', 'Workshop planning']]);
    assert.match(microsoft.deliveredTo(someone)[0].html, /Let’s plan the workshop\./);
    assert.ok((await claude.call('read', { ref: `proposal:${id}` })).text.includes(`the event was made and the invitations sent. The event is ${ref(event.id)}, which \`read\` opens.`));
    // Pressing Send again sends nothing more.
    assert.ok((await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown })).failed);
    assert.equal(microsoft.events(account).length, 1);
    assert.equal(microsoft.deliveredTo(someone).length, 1);
    assert.deepEqual((await doneIn(place)).map((use) => [use.operation, use.agent, use.item]), [['send', 'Claude', event.id]]);
    await close(w);
  });

  test('an invitation is made once even if Microsoft’s answer is lost', async () => {
    const w = await world();
    const { account, claude, ref } = w;
    const someone = ben();
    const id = proposalIn((await claude.act('calendar.create', { subject: 'Kickoff', start: '2027-02-01T09:00:00Z', end: '2027-02-01T10:00:00Z', attendees: [someone] })).text)!;
    microsoft.loseAnswerAfterSending();
    const sent = await sendOnCard(w, id);
    assert.ok(!sent.failed, sent.text);
    assert.equal(sent.proposal!.send.outcome, 'sent');
    const made = microsoft.events(account);
    assert.equal(made.length, 1);
    assert.equal(made[0].transactionId, sent.proposal!.send.shown);
    assert.deepEqual((await stateOf(id)).result, ref(made[0].id));
    assert.equal(microsoft.deliveredTo(someone).length, 1);
    await close(w);
  });

  test('an invitation Graph makes with an id that isn’t one of its own is recorded as sent, by no reference, and never sent again', async () => {
    const w = await world();
    const { account, claude, place } = w;
    const someone = ben();
    const id = proposalIn((await claude.act('calendar.create', { subject: 'Board dinner', start: '2027-02-02T17:00:00Z', end: '2027-02-02T19:00:00Z', attendees: [someone] })).text)!;
    microsoft.giveOddIds();
    const sent = await sendOnCard(w, id);
    microsoft.giveOddIds(false);
    assert.ok(!sent.failed, sent.text);
    const [made] = microsoft.events(account);
    assert.ok(made.id.includes('#'));
    assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'sent', result: null });
    const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
    assert.ok(read.includes('and the event was made and the invitations sent.'), read);
    assert.ok(!read.includes(made.id) && !read.includes('microsoft:'), read);
    // Nothing more goes, however often it's read or Send is pressed again, and no item names it.
    assert.ok((await claude.card('decide', { proposal: id, approve: true, shown: sent.proposal!.send.shown })).failed);
    await claude.call('read', { ref: `proposal:${id}` });
    assert.equal(microsoft.events(account).length, 1);
    assert.equal(microsoft.deliveredTo(someone).length, 1);
    assert.deepEqual((await doneIn(place)).map((use) => use.item), []);
    await close(w);
  });

  test('cancelling a meeting sends the cancellation only once approved', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const block = microsoft.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const meeting = microsoft.schedule(account, { subject: 'Workshop planning', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }] });
    const review = microsoft.schedule(account, { subject: 'Northwind budget review', start: at('2027-01-13T10:00:00'), end: at('2027-01-13T11:00:00'), organizer: gunnar, attendees: [{ ...me, answer: 'accepted' }], answer: 'accepted' });

    // Her own block is deleted at once, into Deleted Items.
    const deleted = await claude.act('calendar.cancel', { event: ref(block) });
    assert.ok(deleted.text.startsWith('Deleted "Focus", 2027-01-11 08:00 to 10:00 (its own time zone: "W. Europe Standard Time") at once from the user\'s calendar'), deleted.text);
    assert.equal(microsoft.event(account, block), undefined);
    assert.ok(microsoft.deletedEvents.some((one) => one.subject === 'Focus'));

    // Gunnar's meeting is his to cancel: Ana answers it.
    const theirs = await claude.act('calendar.cancel', { event: ref(review) });
    assert.match(theirs.text, /The user is invited to that event, not its organizer, so only its organizer cancels it\. Answer it with calendar\.respond instead/);

    const id = proposalIn((await claude.act('calendar.cancel', { event: ref(meeting), text: 'We’ll plan it by email instead.' })).text)!;
    assert.ok(microsoft.event(account, meeting), 'still there');
    assert.deepEqual(microsoft.deliveredTo(someone), []);
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.what, shown.text, shown.attendees.map((one: { address: string }) => one.address)], ['cancellation', 'We’ll plan it by email instead.', [someone]]);
    const sent = await sendOnCard(w, id);
    assert.equal(sent.proposal!.send.outcome, 'sent', sent.text);
    assert.equal(microsoft.event(account, meeting), undefined);
    assert.deepEqual(microsoft.deliveredTo(someone).map((one) => [one.meeting, one.html]), [['cancellation', 'We’ll plan it by email instead.']]);
    await close(w);
  });

  test('accepting an internal invitation happens at once, an outside organizer’s waits, declining or answering with a message waits', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const cara = work('Cara');
    const caras = microsoft.schedule(cara, { subject: 'Team lunch', start: at('2027-01-14T11:00:00'), end: at('2027-01-14T12:00:00'), organizer: { name: cara.name, address: cara.address }, attendees: [{ ...me }] });
    const invite = (subject: string, organizer: { name: string; address: string }) =>
      microsoft.schedule(account, { subject, start: at('2027-01-14T11:00:00'), end: at('2027-01-14T12:00:00'), organizer, attendees: [{ ...me }], meeting: organizer.address === cara.address ? caras : undefined });
    const lunch = invite('Team lunch', { name: cara.name, address: cara.address });
    const changes = microsoft.asked.eventChanges;

    const accepted = await claude.act('calendar.respond', { event: ref(lunch), answer: 'accept' });
    assert.ok(accepted.text.startsWith(`Answered at once, accepting "Team lunch", 2027-01-14 11:00 to 12:00 (its own time zone: "W. Europe Standard Time"): its organizer, "${cara.name}" <${cara.address}>, was told.`), accepted.text);
    assert.equal(microsoft.event(account, lunch)!.answer, 'accepted');
    assert.deepEqual(microsoft.deliveredTo(cara.address).map((one) => one.meeting), ['accepted']);
    assert.equal(microsoft.event(cara, caras)!.attendees![0].answer, 'accepted');
    assert.equal(microsoft.asked.eventChanges, changes + 1);

    // An outside organizer's, a decline, and any answer with a message wait.
    const review = invite('Northwind budget review', gunnar);
    const workshop = invite('Workshop', { name: cara.name, address: cara.address });
    const offsite = invite('Offsite', { name: cara.name, address: cara.address });
    const waits = [
      await claude.act('calendar.respond', { event: ref(review), answer: 'accept' }),
      await claude.act('calendar.respond', { event: ref(workshop), answer: 'decline' }),
      await claude.act('calendar.respond', { event: ref(offsite), answer: 'tentative', text: 'I may be late.' }),
    ];
    for (const one of waits) assert.match(one.text, /^The answer waits for the user to send it, since others get it \(proposal:/);
    assert.equal(microsoft.asked.eventChanges, changes + 1, 'nothing more was asked of Microsoft');
    assert.deepEqual(microsoft.deliveredTo(gunnar.address).filter((one) => one.meeting), []);

    const decline = proposalIn(waits[1].text)!;
    const shown = (await claude.card('approval', { proposal: decline })).proposal!.send;
    assert.deepEqual([shown.what, shown.answer, shown.organizer, shown.attendees], ['answer', 'decline', { name: cara.name, address: cara.address, outside: false }, []]);
    assert.equal((await sendOnCard(w, decline)).proposal!.send.outcome, 'sent');
    assert.deepEqual(microsoft.deliveredTo(cara.address).map((one) => one.meeting), ['accepted', 'declined']);

    const outside = proposalIn(waits[0].text)!;
    assert.equal((await claude.card('approval', { proposal: outside })).proposal!.send.organizer.outside, true);
    // Organizing it herself, there's nothing to answer.
    const own = microsoft.schedule(account, { subject: 'Weekly sync', start: at('2027-01-15T08:00:00'), end: at('2027-01-15T08:30:00'), organizer: me, attendees: [{ name: cara.name, address: cara.address }] });
    assert.match((await claude.act('calendar.respond', { event: ref(own), answer: 'accept' })).text, /The user organizes that event, so there is no invitation to answer/);
    await close(w);
  });

  test('an event whose time passed before approval isn’t made', async () => {
    const w = await world();
    const { account, claude } = w;
    const someone = ben();
    const soon = new Date(Date.now() + 1500);
    const id = proposalIn((await claude.act('calendar.create', { subject: 'Quick call', start: soon.toISOString(), end: new Date(soon.getTime() + 30 * 60_000).toISOString(), attendees: [someone] })).text)!;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const late = await sendOnCard(w, id);
    assert.ok(late.failed);
    assert.match(late.text, /Its start passed before you approved it, so Homing didn’t make it, and nobody was invited\./);
    assert.deepEqual([(await stateOf(id)).state, microsoft.events(account), microsoft.deliveredTo(someone)], ['open', [], []]);
    // It can only be declined.
    assert.equal((await claude.card('approval', { proposal: id })).proposal!.send.problem, 'Its start passed before you approved it, so Homing didn’t make it, and nobody was invited.');
    await close(w);
  });
});

describe('a change reaches everyone it touches', () => {
  test('replacing who’s invited tells whoever is left out, and a room stays a room', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const [someone, dora] = [ben(), `dora.${++n}@acme.test`];
    const room = { name: 'Room 4', address: `room4.${n}@acme.test`, room: true };
    const meeting = microsoft.schedule(account, {
      subject: 'Workshop planning', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me,
      attendees: [{ name: 'Ben Ek', address: someone }, { name: 'Cara Lund', address: 'cara@acme.test', optional: true }, room],
    });
    const proposed = await claude.act('calendar.update', { event: ref(meeting), attendees: [dora] });
    assert.ok(proposed.text.includes(`: Send a change from ${account.address} to <${dora}>, "Cara Lund" <cara@acme.test>, and a cancellation to "Ben Ek" <${someone}>, no longer invited, for "Workshop planning"`), proposed.text);
    const id = proposalIn(proposed.text)!;
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual(
      { attendees: shown.attendees, optional: shown.optional, removed: shown.removed, rooms: shown.rooms, changes: shown.changes },
      {
        attendees: [{ name: null, address: dora, outside: false }],
        optional: [{ name: 'Cara Lund', address: 'cara@acme.test', outside: false }],
        removed: [{ name: 'Ben Ek', address: someone, outside: true }],
        rooms: [{ name: 'Room 4', address: room.address, outside: false }],
        changes: ['invited'],
      },
    );
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    assert.deepEqual(microsoft.deliveredTo(someone).map((one) => one.meeting), ['cancellation']);
    // The room is still booked as a room, never invited as a person, and wasn't told anything was cancelled.
    assert.deepEqual(microsoft.event(account, meeting)!.attendees!.map((one) => [one.address, Boolean(one.optional), Boolean(one.room)]), [[dora, false, false], ['cara@acme.test', true, false], [room.address, false, true]]);
    assert.ok(!microsoft.deliveredTo(room.address).some((one) => one.meeting === 'cancellation'));
    assert.ok((await claude.call('read', { ref: `proposal:${id}` })).text.includes('and those no longer invited were told it’s cancelled for them'));
    await close(w);
  });

  test('inviting nobody any more waits, and the card shows who’s left out', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const meeting = microsoft.schedule(account, { subject: 'Kickoff', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }] });
    const id = proposalIn((await claude.act('calendar.update', { event: ref(meeting), attendees: [] })).text)!;
    assert.ok(id, 'it waits');
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.attendees, shown.optional, shown.removed.map((one: { address: string }) => one.address)], [[], [], [someone]]);
    assert.deepEqual(microsoft.deliveredTo(someone), []);
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    assert.deepEqual(microsoft.deliveredTo(someone).map((one) => one.meeting), ['cancellation']);
    await close(w);
  });

  test('a meeting with only optional people waits to be changed or cancelled', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const meeting = microsoft.schedule(account, { subject: 'Coffee', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T09:30:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone, optional: true }] });
    const changes = microsoft.asked.eventChanges;
    assert.match((await claude.act('calendar.update', { event: ref(meeting), where: 'Café' })).text, /^The change waits for the user to send it/);
    assert.match((await claude.act('calendar.cancel', { event: ref(meeting) })).text, /^The cancellation waits for the user to send it/);
    assert.equal(microsoft.asked.eventChanges, changes, 'nothing was changed');
    assert.deepEqual(microsoft.deliveredTo(someone), []);
    await close(w);
  });
});

describe('approving checks the event is still as it was shown', () => {
  test('Send sends only what was shown: an invitation decided without it, or with another’s, isn’t made', async () => {
    const w = await world();
    const { account, ana, claude } = w;
    const someone = ben();
    const invite = (subject: string) => claude.act('calendar.create', { subject, start: '2027-03-01T09:00:00Z', end: '2027-03-01T10:00:00Z', attendees: [someone] });
    const id = proposalIn((await invite('Shown')).text)!;
    const other = proposalIn((await invite('Other')).text)!;
    const otherShown = (await claude.card('approval', { proposal: other })).proposal!.send.shown as string;
    const changes = microsoft.asked.eventChanges;
    for (const shown of [undefined, otherShown]) {
      const onPage = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, ...(shown && { shown }) });
      assert.deepEqual([onPage.status, onPage.body.message], [409, 'This changed after you opened it. Check it again before sending it.']);
      const onCard = await claude.card('decide', { proposal: id, approve: true, ...(shown && { shown }) });
      assert.deepEqual([onCard.failed, onCard.text], [true, 'This changed after you opened it. Check it again before sending it.']);
    }
    assert.equal(microsoft.asked.eventChanges, changes, 'nothing was asked of Microsoft');
    assert.deepEqual([microsoft.events(account), microsoft.deliveredTo(someone)], [[], []]);
    assert.equal((await stateOf(id)).state, 'open');
    await close(w);
  });

  test('an attendee added, or the agenda edited, in Outlook since stops the change', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const meeting = () => microsoft.schedule(account, { subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }], html: '<p>Agenda: the budget.</p>' });
    const joined = meeting();
    const added = proposalIn((await claude.act('calendar.update', { event: ref(joined), where: 'Room 4' })).text)!;
    microsoft.changeInOutlook(account, joined, { attendees: [{ name: 'Ben Ek', address: someone }, { name: 'Dora Moe', address: 'dora@acme.test' }] });
    const edited = meeting();
    const agenda = proposalIn((await claude.act('calendar.update', { event: ref(edited), where: 'Room 4' })).text)!;
    microsoft.changeInOutlook(account, edited, { html: '<p>Agenda: the budget, and hiring.</p>' });
    for (const id of [added, agenda]) {
      const refused = await sendOnCard(w, id);
      assert.ok(refused.failed);
      assert.match(refused.text, /It changed in Outlook after Claude proposed this, so Homing won’t send it/);
      assert.equal((await stateOf(id)).state, 'open');
    }
    assert.deepEqual([microsoft.event(account, joined)!.where, microsoft.event(account, edited)!.where], [undefined, undefined]);
    assert.deepEqual(microsoft.deliveredTo(someone), []);
    await close(w);
  });

  test('an event that became private, or organized by someone never read, is refused at approval', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const meeting = microsoft.schedule(account, { subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }] });
    const change = proposalIn((await claude.act('calendar.update', { event: ref(meeting), where: 'Room 4' })).text)!;
    microsoft.changeInOutlook(account, meeting, { private: true });
    const invite = microsoft.schedule(account, { subject: 'Partner lunch', start: at('2027-01-13T11:00:00'), end: at('2027-01-13T12:00:00'), organizer: { name: 'Pia Nord', address: 'pia@partner.test' }, attendees: [{ ...me }] });
    const decline = proposalIn((await claude.act('calendar.respond', { event: ref(invite), answer: 'decline' })).text)!;
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'partner.test' })).failed);
    const changes = microsoft.asked.eventChanges;
    for (const id of [change, decline]) {
      const refused = await sendOnCard(w, id);
      assert.ok(refused.failed);
      assert.match(refused.text, /It’s private now, or organized by or with someone on your never-read list, so Homing won’t change or answer it\. Nothing was sent\./);
      assert.equal((await stateOf(id)).state, 'open');
    }
    assert.equal(microsoft.asked.eventChanges, changes, 'nothing was changed');
    assert.deepEqual([microsoft.deliveredTo(someone), microsoft.deliveredTo('pia@partner.test')], [[], []]);
    await close(w);
  });
});

describe('how a change ended is never claimed without knowing', () => {
  test('a change to the text or how Ana shows is checked by looking when the answer is lost', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const someone = ben();
    const meeting = microsoft.schedule(account, { subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }], html: '<p>Agenda: the budget.</p>' });
    const id = proposalIn((await claude.act('calendar.update', { event: ref(meeting), text: 'Agenda:\n- the budget\n- hiring' })).text)!;
    microsoft.loseAnswerAfterSending();
    const sent = await sendOnCard(w, id);
    assert.equal(sent.proposal!.send.outcome, 'sent', sent.text);
    assert.match(microsoft.event(account, meeting)!.html!, /hiring/);
    assert.equal(microsoft.deliveredTo(someone).length, 1);

    const block = microsoft.schedule(account, { subject: 'Focus', start: at('2027-01-13T08:00:00'), end: at('2027-01-13T10:00:00'), organizer: me });
    microsoft.loseAnswerAfterSending();
    const shown = await claude.act('calendar.update', { event: ref(block), showAs: 'oof' });
    assert.ok(shown.text.startsWith('Changed "Focus"'), shown.text);
    assert.equal(microsoft.event(account, block)!.showAs, 'oof');
    await close(w);
  });

  test('whether a change shows is only yes when every part can be compared', () => {
    const event: CalendarEvent = {
      id: 'e', subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), allDay: false, days: null, zone: null, where: null,
      organizer: null, attendees: [], showAs: 'busy', answer: 'organizer', join: null, text: 'Agenda:\r\n- the budget', preview: '', private: false, series: false, occurrenceOf: null, cancelled: false, link: null,
    };
    assert.equal(hasChange(event, { text: 'Agenda:\n- the budget' }), true, 'the same words, spaced otherwise');
    assert.equal(hasChange(event, { text: 'Agenda: hiring' }), undefined, 'text that differs may be the calendar’s own form of it');
    assert.equal(hasChange({ ...event, text: null }, { text: 'Agenda' }), undefined, 'text Homing didn’t get');
    assert.equal(hasChange({ ...event, showAs: null }, { showAs: 'oof' }), undefined);
    assert.equal(hasChange(event, { showAs: 'oof' }), false);
    assert.equal(hasChange(event, { subject: 'Hiring', text: 'Agenda: hiring' }), false, 'a part that plainly isn’t so');
  });

  test('an invitation, change or answer Homing can’t find is settled as unknown, never as not sent', async () => {
    const w = await world();
    const { account, me, ana, claude, ref } = w;
    const someone = ben();
    const meeting = microsoft.schedule(account, { subject: 'Budget', start: at('2027-01-12T09:00:00'), end: at('2027-01-12T10:00:00'), organizer: me, attendees: [{ name: 'Ben Ek', address: someone }] });
    const invite = microsoft.schedule(account, { subject: 'Partner lunch', start: at('2027-01-13T11:00:00'), end: at('2027-01-13T12:00:00'), organizer: gunnar, attendees: [{ ...me }] });
    const ids = [
      proposalIn((await claude.act('calendar.create', { subject: 'Kickoff', start: '2027-02-01T09:00:00Z', end: '2027-02-01T10:00:00Z', attendees: [someone] })).text)!,
      proposalIn((await claude.act('calendar.update', { event: ref(meeting), where: 'Room 4' })).text)!,
      proposalIn((await claude.act('calendar.cancel', { event: ref(meeting) })).text)!,
      proposalIn((await claude.act('calendar.respond', { event: ref(invite), answer: 'decline' })).text)!,
    ];
    const changes = microsoft.asked.eventChanges;
    for (const id of ids) {
      // Ana approved it, and Homing stopped before it sent anything.
      await as({ person: ana.id, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`);
      await admin`update proposals set outcome_at = now() - interval '3 minutes' where id = ${id}`;
      assert.equal((await claude.card('approval', { proposal: id })).proposal!.send.outcome, 'sending');
      await admin`update proposals set outcome_at = now() - interval '61 minutes' where id = ${id}`;
      assert.equal((await claude.card('approval', { proposal: id })).proposal!.send.outcome, 'unknown');
      assert.deepEqual([(await stateOf(id)).outcome, (await stateOf(id)).result], ['unknown', null]);
    }
    assert.equal(microsoft.asked.eventChanges, changes, 'Homing never sent any itself');
    await close(w);
  });

  test('an invitation whose answer is lost is found past the first page of the calendar', async () => {
    const w = await world();
    const { account, me, claude } = w;
    const someone = ben();
    for (let one = 0; one < 5; one++) microsoft.schedule(account, { subject: `Busy ${one}`, start: at('2027-02-01T08:30:00'), end: at('2027-02-01T11:00:00'), organizer: me });
    microsoft.shortPages(account, 2);
    const id = proposalIn((await claude.act('calendar.create', { subject: 'Kickoff', start: '2027-02-01T09:00:00Z', end: '2027-02-01T10:00:00Z', attendees: [someone] })).text)!;
    microsoft.loseAnswerAfterSending();
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    assert.equal(microsoft.events(account).filter((one) => one.subject === 'Kickoff').length, 1);
    await close(w);
  });
});

describe('all-day events keep their own days', () => {
  test('in Pacific/Auckland in January, thirteen hours ahead of UTC', async () => {
    const w = await world();
    const { account, claude } = w;
    const auckland = { day: '2027-01-08', timeZone: 'Pacific/Auckland' };
    const away = await claude.act('calendar.create', { subject: 'Away', ...auckland, showAs: 'oof' });
    assert.ok(away.text.startsWith(`Made "Away", all day on 2027-01-08 at once`), away.text);
    const kept = microsoft.events(account).find((one) => one.subject === 'Away')!;
    assert.deepEqual([kept.allDay, kept.zone, kept.start.toISOString(), kept.end.toISOString()], [true, 'Pacific/Auckland', '2027-01-08T00:00:00.000Z', '2027-01-09T00:00:00.000Z']);
    assert.match((await claude.call('search', { from: '2027-01-08' })).text, /all day on 2027-01-08/);

    // Moved a day on, with Microsoft's answer lost, it's checked by its days there.
    microsoft.loseAnswerAfterSending();
    const moved = await claude.act('calendar.update', { event: w.ref(kept.id), ...auckland, day: '2027-01-09' });
    assert.ok(moved.text.startsWith('Changed "Away", all day on 2027-01-09'), moved.text);

    const id = proposalIn((await claude.act('calendar.create', { subject: 'Offsite', ...auckland, days: 2, attendees: [ben()] })).text)!;
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.allDay, shown.days], [true, { first: '2027-01-08', count: 2 }]);
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /all day from 2027-01-08 to 2027-01-09/);
    await close(w);
  });
});

describe('what Homing won’t do', () => {
  test('calendar.free finds a time for work accounts and is refused for personal', async () => {
    const w = await world();
    const { account, me, claude } = w;
    const cara = work('Cara');
    microsoft.schedule(account, { subject: 'Weekly sync', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T08:30:00'), organizer: me });
    microsoft.schedule(cara, { subject: 'Salary talk with HR', where: 'HR office', start: at('2027-01-11T09:00:00'), end: at('2027-01-11T10:00:00'), organizer: { name: cara.name, address: cara.address } });
    microsoft.schedule(cara, { subject: 'Maybe gym', start: at('2027-01-11T15:00:00'), end: at('2027-01-11T16:00:00'), organizer: gunnar, answer: 'tentativelyAccepted' });
    const someone = ben();
    const free = await claude.act('calendar.free', { people: [account.address, cara.address, someone], from: '2027-01-11', until: '2027-01-11' });
    assert.ok(!free.failed, free.text);
    assert.ok(free.text.includes(`- <${account.address}>: busy 2027-01-11 08:00 to 08:30.`), free.text);
    assert.ok(free.text.includes(`- <${cara.address}>: busy 2027-01-11 09:00 to 10:00; tentative 2027-01-11 15:00 to 16:00.`), free.text);
    assert.ok(free.text.includes(`- <${someone}>: Homing couldn't tell when they're busy, as for someone outside the user's organization, so don't count them free.`), free.text);
    // Never what or where.
    assert.ok(!/Salary|HR office|gym/.test(free.text), free.text);
    assert.match((await claude.act('calendar.free', { people: [cara.address], from: '2027-01-01', until: '2027-01-31' })).text, /free and busy times cover at most 14 at once/);

    // A busy time Homing can't read, or one in another zone than asked, never makes someone look free.
    for (const badTime of ['another zone', 'not a time'] as const) {
      const dora = work('Dora');
      microsoft.schedule(dora, { subject: 'Board meeting', start: at('2027-01-11T09:00:00'), end: at('2027-01-11T10:00:00'), organizer: { name: dora.name, address: dora.address }, badTime });
      microsoft.schedule(dora, { subject: 'Lunch', start: at('2027-01-11T11:00:00'), end: at('2027-01-11T12:00:00'), organizer: { name: dora.name, address: dora.address } });
      const unread = await claude.act('calendar.free', { people: [dora.address], from: '2027-01-11', until: '2027-01-11' });
      assert.ok(unread.text.includes(`- <${dora.address}>: Homing couldn't tell when they're busy`), unread.text);
    }

    const p = await world({ account: personal('Ana') });
    const schedules = microsoft.asked.schedules;
    const refused = await p.claude.act('calendar.free', { people: [cara.address], from: '2027-01-11', until: '2027-01-11' });
    assert.deepEqual(refused, { failed: true, text: `Free and busy times only work in a work or school account, and the user's calendar ${p.account.address} is a personal one. Nothing was asked of Microsoft.` });
    assert.equal(microsoft.asked.schedules, schedules);
    await Promise.all([close(w), close(p)]);
  });

  test('a Teams link on a personal account is refused before Microsoft is asked', async () => {
    const w = await world({ account: personal('Ana') });
    const graph = microsoft.asked.graph;
    for (const attendees of [[], [ben()]]) {
      const tried = await w.claude.act('calendar.create', { subject: 'Call', start: '2027-01-11T09:00:00Z', end: '2027-01-11T09:30:00Z', teams: true, attendees });
      assert.deepEqual(tried, { failed: true, text: `Teams links only work in a work or school account, and the user's calendar ${w.account.address} is a personal one. Nothing was asked of Microsoft.` });
    }
    assert.equal(microsoft.asked.graph, graph);
    // Without one, it's made as usual. A personal account belongs to no organization, so everyone else invited is outside.
    assert.ok(!(await w.claude.act('calendar.create', { subject: 'Call', start: '2027-01-11T09:00:00Z', end: '2027-01-11T09:30:00Z' })).failed);
    const friend = `friend.${++n}@outlook.test`;
    const id = proposalIn((await w.claude.act('calendar.create', { subject: 'Dinner', start: '2027-01-12T17:00:00Z', end: '2027-01-12T19:00:00Z', attendees: [friend] })).text)!;
    const shown = (await w.claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.personal, shown.attendees], [true, [{ name: null, address: friend, outside: true }]]);
    await close(w);
  });

  test('a withheld event can’t be changed or answered, and a series isn’t changed', async () => {
    const w = await world();
    const { account, me, claude, ref } = w;
    const dentist = microsoft.schedule(account, { subject: 'Dentist', start: at('2027-01-13T14:00:00'), end: at('2027-01-13T15:00:00'), organizer: me, private: true });
    const webinar = microsoft.schedule(account, { subject: 'Growth hacking webinar', start: at('2027-01-14T12:00:00'), end: at('2027-01-14T13:00:00'), organizer: { name: 'Spammy News', address: 'news@spam.test' }, attendees: [{ ...me }] });
    const sync = microsoft.schedule(account, { subject: 'Weekly sync', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T08:30:00'), organizer: me, weekly: 4 });
    // The mailbox's never-read list holds for its calendar too.
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'spam.test' })).failed);
    const changes = microsoft.asked.eventChanges;
    const privateSaid = 'That event is private, so Homing doesn\'t change, cancel or answer it. The user can, in Outlook. Nothing changed.';
    assert.deepEqual(await claude.act('calendar.update', { event: ref(dentist), subject: 'Dentist, moved' }), { failed: true, text: privateSaid });
    assert.deepEqual(await claude.act('calendar.cancel', { event: ref(dentist) }), { failed: true, text: privateSaid });
    const busySaid = "That event is organized by or with someone on the never-read list of the user's mailbox, so Homing doesn't change, cancel or answer it. The user can, in Outlook. Nothing changed.";
    assert.deepEqual(await claude.act('calendar.respond', { event: ref(webinar), answer: 'decline' }), { failed: true, text: busySaid });
    assert.match((await claude.act('calendar.update', { event: ref(sync), subject: 'Sync' })).text, /^That is a whole series, and Homing changes, cancels or answers one event or one occurrence at a time/);
    assert.equal(microsoft.asked.eventChanges, changes, 'nothing was changed');
    assert.deepEqual([microsoft.event(account, dentist)!.subject, microsoft.event(account, sync)!.subject], ['Dentist', 'Weekly sync']);
    await close(w);
  });

  test('another person’s assistant can’t act in Ana’s calendar or learn it exists', async () => {
    const w = await world();
    const { account, me, carasClaude, claude, cara, ref } = w;
    const block = microsoft.schedule(account, { subject: 'Focus', start: at('2027-01-11T08:00:00'), end: at('2027-01-11T10:00:00'), organizer: me });
    const id = proposalIn((await claude.act('calendar.create', { subject: 'Workshop', start: '2027-01-12T09:00:00Z', end: '2027-01-12T10:00:00Z', attendees: [ben()] })).text)!;
    const graph = microsoft.asked.graph;
    const nobodys = `microsoft:${crypto.randomUUID()}:${block}`;
    for (const [action, input] of [
      ['calendar.update', (event: string) => ({ event, subject: 'Mine now' })],
      ['calendar.cancel', (event: string) => ({ event })],
      ['calendar.respond', (event: string) => ({ event, answer: 'decline' })],
    ] as const) {
      const theirs = await carasClaude.act(action, input(ref(block)));
      assert.deepEqual(theirs, await carasClaude.act(action, input(nobodys)));
      assert.deepEqual(theirs, { failed: true, text: 'There is no event with that reference that you can see.' });
    }
    // Naming Ana's calendar reads as naming one that doesn't exist.
    const named = await carasClaude.act('calendar.create', { calendar: account.address, subject: 'Hi', start: '2027-01-12T09:00:00Z', end: '2027-01-12T10:00:00Z' });
    assert.deepEqual(named, await carasClaude.act('calendar.create', { calendar: 'nobody@acme.test', subject: 'Hi', start: '2027-01-12T09:00:00Z', end: '2027-01-12T10:00:00Z' }));
    assert.deepEqual(await carasClaude.act('calendar.free', { people: [account.address], from: '2027-01-11', until: '2027-01-11' }), { failed: true, text: 'The user has no calendar connected to Homing.' });
    // Ana's invitation is nothing to Cara, her assistant or her card.
    assert.deepEqual(await carasClaude.call('read', { ref: `proposal:${id}` }), { failed: true, text: 'There is no proposal with that reference that you can see.' });
    assert.equal((await carasClaude.card('decide', { proposal: id, approve: true, shown: 'x' })).failed, true);
    assert.equal((await cara.browser.json(`/api/proposals/${id}/decide`, { approve: true })).status, 404);
    assert.equal(microsoft.asked.graph, graph, 'Microsoft wasn’t asked anything');
    assert.deepEqual([(await stateOf(id)).state, microsoft.event(account, block)!.subject], ['open', 'Focus']);
    await close(w);
  });

  test('act’s description stays within 4,096 characters, with the calendar actions and document.add in its schema', async () => {
    const w = await world();
    const { tools } = await w.claude.client.listTools();
    const act = tools.find((tool) => tool.name === 'act')!;
    assert.ok((act.description ?? '').length <= 4096, `${act.description?.length} characters`);
    const actions = (act.inputSchema.properties as { action: { enum: string[] } }).action.enum;
    for (const action of ['calendar.free', 'calendar.create', 'calendar.update', 'calendar.cancel', 'calendar.respond', 'document.add']) assert.ok(actions.includes(action), action);
    await close(w);
  });
});
