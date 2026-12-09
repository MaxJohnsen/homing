// Issue #184: every time Homing shows an assistant is in the user's own time zone (spec §10). Ana
// opens Homing in Oslo, so her assistant gets every day and time in Europe/Oslo, named once at the
// top of each answer that has any, and an event's own time zone only where it differs. A
// conversation that touches every tool, from reading her week and keeping what Gunnar wrote to
// moving a meeting, finding free time and reading her mailbox in order, never shows her a time in
// UTC. Cara is her colleague in Acme; Gunnar works for Northwind, outside it. Microsoft is a
// stand-in that keeps Microsoft's side of the rules.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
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

/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });

/** Someone connects an account in a space through Microsoft's page, then lets Homing act for them, which brings its calendar. */
async function connect(who: Member, space: string, account: Account): Promise<string> {
  const back = async (body: Record<string, unknown>) => {
    const started = await who.browser.json(`/api/spaces/${space}/connections/microsoft`, body);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const callback = new URL(microsoft.signIn(started.body.url as string, account));
    assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  };
  await back({});
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.oid} and revoked_at is null`;
  await back({ again: id, act: true });
  return id;
}

const at = (when: string) => new Date(`${when}Z`);
const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const oslo = "Days and times here are in Europe/Oslo, the user's own time zone, as Homing last saw it in the app.";

test('a conversation that touches every tool tells Ana’s assistant every day and time in Europe/Oslo, named once at the top, and none in UTC', async () => {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  // Ana opens Homing in Oslo, an hour ahead of UTC in January.
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Europe/Oslo' })).status, 200);
  const account = work('Ana');
  const colleague = work('Cara');
  const connection = await connect(ana, acme, account);
  const places = Object.fromEntries((await admin<{ kind: string; id: string }[]>`select kind, id from places where connection_id = ${connection} and removed_at is null`).map((place) => [place.kind, place.id]));
  const me = { name: account.name, address: account.address };
  // Gunnar's budget review on Tuesday 5 January at 10:00 UTC, in W. Europe, which tells time as Oslo does, and his email before it, at 09:12 UTC on 1 December.
  const review = microsoft.schedule(account, { subject: 'Northwind budget review', start: at('2027-01-05T10:00:00'), end: at('2027-01-05T11:00:00'), organizer: gunnar, attendees: [{ ...me, answer: 'none' }] });
  const late = microsoft.deliver(account, {
    from: gunnar,
    to: [me],
    subject: 'Northwind budget, the numbers',
    html: '<p>Before our meeting: the budget is NOK 2 million.</p>',
    at: at('2026-12-01T09:12:00'),
    attachments: [{ name: 'transcript.txt', content: 'Gunnar: the budget is NOK 2 million.\nAna: Agreed.\n' }],
  });
  microsoft.schedule(colleague, { subject: 'Dentist', start: at('2027-01-12T08:00:00'), end: at('2027-01-12T09:00:00'), organizer: { name: colleague.name, address: colleague.address } });

  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const claude = await assistant.open();
  const answers: { asked: string; text: string }[] = [];
  /** One call of the conversation, which must work, kept for the end. */
  const ask = async (tool: string, args: Record<string, unknown>) => {
    const { text, failed } = await claude.answer(tool, args);
    const asked = `${tool} ${JSON.stringify(args)}`;
    assert.ok(!failed, `${asked}\n${text}`);
    answers.push({ asked, text });
    return text;
  };
  const act = (action: string, input: Record<string, unknown>) => ask('act', { action, input });
  const ref = (kind: 'mailbox' | 'calendar', id: string) => `microsoft:${places[kind]}:${id}`;
  const idIn = (text: string, kind: string) => new RegExp(`${kind}:([0-9a-f-]{36})`).exec(text)?.[1];
  const eventIn = (text: string) => new RegExp(`microsoft:${places.calendar}:([A-Za-z0-9_=-]+)`).exec(text)?.[1];

  // Her week, by words and by days, and the meeting and the email themselves.
  await ask('context', { request: 'Where does the Northwind budget stand?' });
  const found = await ask('search', { query: 'Northwind budget' });
  assert.ok(found.includes(', 2026-12-01 10:12, subject "Northwind budget, the numbers"') && found.includes(', 2027-01-05 11:00, subject "Northwind budget review"'), found);
  const tuesday = await ask('search', { from: '2027-01-05' });
  assert.ok(tuesday.includes('- 2027-01-05 11:00 to 12:00: "Northwind budget review"'), tuesday);
  const meeting = await ask('read', { ref: ref('calendar', review) });
  assert.match(meeting, /^Starts: 2027-01-05 11:00$/m);
  assert.doesNotMatch(meeting, /Its own time zone/);
  assert.match(await ask('read', { ref: ref('mailbox', late) }), /^Date: 2026-12-01 10:12$/m);

  // What Gunnar wrote is kept with its source, which names Oslo beside its time, since it outlives the answer.
  const kept = await ask('remember', { space: `space:${acme}`, page: 'Northwind budget', text: 'The 2027 budget is NOK 2 million.', sources: [{ reference: ref('mailbox', late), excerpt: 'the budget is NOK 2 million' }] });
  const item = await ask('read', { ref: `item:${idIn(kept, 'item')}` });
  assert.ok(item.includes('Date: 2026-12-01 10:12 Europe/Oslo'), item);
  await ask('read', { ref: `page:${idIn(item, 'page')}` });
  const task = idIn(await ask('remember', { space: `space:${acme}`, task: { title: 'Send Gunnar the signed budget', due: '2027-01-08' } }), 'task');
  await ask('remember', { task: { ref: `task:${task}`, done: true } });
  await ask('read', { ref: `task:${task}` });

  // Her calendar: a block of her own at once, moved and deleted; an invitation and an answer that wait; and free time.
  const made = await act('calendar.create', { subject: 'Focus', start: '2027-01-11T09:00:00+01:00', end: '2027-01-11T11:00:00+01:00', timeZone: 'Europe/Oslo' });
  assert.ok(made.includes('Made "Focus", 2027-01-11 09:00 to 11:00 at once'), made);
  const focus = ref('calendar', eventIn(made)!);
  assert.ok((await act('calendar.update', { event: focus, start: '2027-01-11T14:00:00+01:00', end: '2027-01-11T16:00:00+01:00' })).includes('Changed "Focus", 2027-01-11 14:00 to 16:00 at once'));
  const invitation = await act('calendar.create', { subject: 'Budget workshop', start: '2027-01-12T09:00:00+01:00', end: '2027-01-12T10:00:00+01:00', timeZone: 'Europe/Oslo', attendees: [colleague.address] });
  assert.ok(invitation.includes('for "Budget workshop", 2027-01-12 09:00 to 10:00.'), invitation);
  assert.ok((await act('calendar.respond', { event: ref('calendar', review), answer: 'tentative' })).includes('for "Northwind budget review", 2027-01-05 11:00 to 12:00'));
  const free = await act('calendar.free', { people: [colleague.address], from: '2027-01-12', until: '2027-01-12' });
  assert.ok(free.includes('# When they\'re busy, on 2027-01-12') && free.includes(`- <${colleague.address}>: busy 2027-01-12 09:00 to 10:00.`), free);
  await ask('read', { ref: `proposal:${idIn(invitation, 'proposal')}` });
  assert.ok((await act('calendar.cancel', { event: focus })).includes('Deleted "Focus", 2027-01-11 14:00 to 16:00 at once'));

  // Her mail: a reply that waits, withdrawn; marking; reading in order from a Monday, as her day has it; a look at one subject; a transcript kept.
  const reply = idIn(await act('mail.reply', { email: ref('mailbox', late), text: 'Thanks, see you at eleven.' }), 'proposal');
  await act('proposal.withdraw', { proposal: `proposal:${reply}` });
  await act('mail.mark', { emails: [ref('mailbox', late)], read: true });
  const stretch = await act('mailbox.list', { begin: '2026-11-30' });
  assert.ok(stretch.includes('Reading began from 2026-11-30 and has reached 2026-11-30 00:00.') && stretch.includes('- arrived 2026-12-01 10:12 from "Gunnar Lie"'), stretch);
  await act('mailbox.list', { about: 'Northwind budget' });
  const transcript = await act('document.keep', { email: ref('mailbox', late), attachment: 'transcript.txt', space: `space:${acme}`, name: 'Budget meeting.txt' });
  await ask('read', { ref: `source:${idIn(transcript, 'source')}` });
  const context = await ask('context', { request: 'Where does the Northwind budget stand?', space: `space:${acme}` });
  assert.ok(context.includes('in order began from 2026-11-30 and has reached'), context);

  // Not one answer shows a time in UTC, and each that tells a time names Oslo once, at its top, but
  // for what a source kept, which names it beside its time.
  assert.ok(answers.length > 25, `${answers.length} answers`);
  for (const { asked, text } of answers) {
    assert.doesNotMatch(text, /UTC/, `${asked}\n${text}`);
    const told = text.replace(/\d{4}-\d\d-\d\d \d\d:\d\d(?: to (?:\d{4}-\d\d-\d\d )?\d\d:\d\d)? Europe\/Oslo/g, '');
    if (/\d{4}-\d\d-\d\d \d\d:\d\d/.test(told)) assert.ok(text.startsWith(`${oslo}\n\n`), `${asked}\n${text}`);
    assert.ok(text.split(oslo).length <= 2, `${asked}\n${text}`);
  }
  await claude.close();
});
